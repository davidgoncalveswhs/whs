// WHS WebView: Issuing passes and student passes.
// Files load in order (see index.html) and share one global scope.
// Teachers' browsers used to keep student codes to finish locking older passes. That's no longer
// needed, so clear anything an earlier version saved.
try { localStorage.removeItem("whsPassWebKeys"); } catch (_) {}
function dropPassFieldCache() {
  try {
    const drop = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const name = localStorage.key(i);
      if (name && name.indexOf("whsPassCache:") === 0) drop.push(name);
    }
    drop.forEach((name) => localStorage.removeItem(name));
  } catch (_) {}
}
dropPassFieldCache();
async function revealStudentPasses(records, code) {
  const key = usableCode(code);
  if (!isUsableCode(key)) return;
  for (const record of records || []) {
    for (const field of ["studentName", "destination", "dates", "teacherName"]) {
      const raw = String(fieldValue(record, field) || "");
      if (!isSealed(raw)) continue;
      const open = await openSeal(key, raw, passRecordName(record), field);
      if (!open) continue;
      record.fields = record.fields || {};
      record.fields[field] = { value: open };
    }
  }
}
async function readAsSignedIn(name) {
  if (!ckWebAuthToken() || !name) return null;
  try {
    const response = await cloudFetch(restPublicUrl("records/lookup", false), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ records: [{ recordName: name }] })
    });
    const payload = await response.json();
    const wanted = String(name).toLowerCase();
    return recordsFrom(payload).filter(usableRecord).find((item) => String(item.recordName || "").toLowerCase() === wanted) || null;
  } catch (_) {
    return null;
  }
}
async function readExact(name) {
  try {
    if (ckWebAuthToken()) {
      const signed = await readAsSignedIn(name);
      if (signed) return signed;
    }
    return (await restLookupExact([name]))[0] || null;
  } catch (_) { return null; }
}
function indexIDs(record) {
  // A list that staff didn't make is ignored (see isStaffMadeRecord).
  return record && isStaffMadeRecord(record) ? parsePassIDs(fieldValue(record, "passIDs")) : [];
}
// Looks records up by exact name and keeps three answers apart: there, not there, and couldn't
// tell. `ok` is false when any name couldn't be checked, so a dropped connection never reads as
// "not there". `records` maps each name that exists to its record.
async function lookupNamed(names) {
  const unique = [...new Set((names || []).map((name) => String(name || "").trim()).filter(Boolean))];
  const out = { ok: !!schoolToken(), records: new Map() };
  for (let start = 0; start < unique.length && out.ok; start += 150) {
    const slice = unique.slice(start, start + 150);
    let rows = null;
    for (let attempt = 0; attempt < 2 && !rows; attempt += 1) {
      try {
        const response = await cloudFetch(restUrl("lookup"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ records: slice.map((recordName) => ({ recordName })) })
        });
        const payload = await response.json();
        if (payload && Array.isArray(payload.records)) rows = payload.records;
      } catch (_) {}
    }
    if (!rows) { out.ok = false; break; }
    slice.forEach((name) => {
      const row = rows.find((item) => String((item && item.recordName) || "") === name);
      const code = String((row && row.serverErrorCode) || "");
      if (!row || (code && !/NOT_FOUND|UNKNOWN_ITEM/i.test(code))) out.ok = false;
      else if (!code && row.recordType) out.records.set(name, row);
    });
  }
  return out;
}
async function campusHiddenFromWorld(name) {
  const token = schoolToken();
  if (!token) return false;
  try {
    const response = await cloudFetch(restPublicUrl("records/lookup", true), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ records: [{ recordName: name }] })
    });
    const payload = await response.json();
    const row = (payload.records || []).find((item) => String(item.recordName || "").toLowerCase() === String(name || "").toLowerCase());
    if (!row) return false;
    const err = String(row.serverErrorCode || row.reason || "").toUpperCase();
    if (/NOT_FOUND|ACCESS_DENIED|PERMISSION|AUTHENTICATION|UNAUTHORIZED/.test(err)) return true;
    if (fieldValue(row, "kind") || fieldValue(row, "passIDs")) return false;
    return !!err;
  } catch (_) {
    return false;
  }
}
async function writeIndexRecord(type, name, kind, ids, merge) {
  const staffOnly = type === CAMPUS_TYPE;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const existing = await readExact(name);
    const record = {
      recordType: type,
      recordName: name,
      fields: {
        kind: { value: kind },
        passIDs: { value: (merge ? [...new Set((ids || []).concat(indexIDs(existing)))].slice(0, 500) : (ids || [])).join(",") }
      }
    };
    if (existing && existing.recordChangeTag) record.recordChangeTag = existing.recordChangeTag;
    try {
      if (existing && existing.recordChangeTag) {
        try {
          await restModify(record, "update");
          return true;
        } catch (error) {
          if (isConflictError(error)) continue;
        }
      }
      if (!staffOnly) {
        try {
          await restModifySchool(record, existing ? "forceUpdate" : "create");
          return true;
        } catch (error) {
          if (isConflictError(error)) continue;
        }
      }
      try {
        await restModify(record, existing ? "forceUpdate" : "create");
        return true;
      } catch (error) {
        if (isConflictError(error)) continue;
      }
      if (await ckCreateRecords([record])) return true;
    } catch (error) {
      if (isConflictError(error) && attempt < 5) continue;
      return false;
    }
  }
  return false;
}
async function storePassIndex(privateName, publicName, kind, ids, merge) {
  const capped = (ids || []).slice(0, 500);
  const privateOK = await writeIndexRecord(CAMPUS_TYPE, privateName, kind, capped, !!merge);
  const hide = privateOK && await campusHiddenFromWorld(privateName);
  const publicIDs = hide ? [] : capped;
  if (!publicIDs.length) {
    const existing = await readExact(publicName);
    if (!existing || !indexIDs(existing).length) return privateOK;
  }
  await writeIndexRecord(PASS_TYPE, publicName, kind, publicIDs, hide ? false : !!merge);
  return privateOK;
}
// Each student has 160 inbox slots, named from their derived tag (see deriveCodeKeys).
function privateInboxNames(tag) {
  const code = String(tag || "").trim().toLowerCase();
  if (code.length !== 32) return [];
  const names = [];
  for (let i = 0; i < 160; i += 1) names.push("inbox.v2." + code + "." + i);
  return names;
}
async function studentInboxNames(key) {
  return privateInboxNames(await privateCodeTag(key));
}
// ---- Pass address (student ID). See js/address.js and WHSPassAddress.swift. ----
function addressSchoolPublic(record) {
  if (!record || String(record.recordType || "") !== PASS_TYPE) return null;
  if (String(fieldValue(record, "kind") || "").toLowerCase() !== ADDR_SCHOOL_KEY_KIND) return null;
  const encryption = addrFromBase64(fieldValue(record, "destination"));
  const signing = addrFromBase64(fieldValue(record, "teacherName"));
  if (!encryption || encryption.length !== 65 || !signing || signing.length !== 65) return null;
  return { encryption, signing };
}
// The record under the school key's name, or null when there is none. Throws when that couldn't
// be checked, so a dropped connection is never taken for "no school key yet".
async function addressSchoolRecord() {
  const looked = await lookupNamed([ADDR_SCHOOL_KEY_NAME]);
  if (!looked.ok) throw Object.assign(new Error("FAIL"), { reason: "lookup" });
  return looked.records.get(ADDR_SCHOOL_KEY_NAME) || null;
}
// A record of another type under the school key's name isn't the school's: only staff can make
// WHSTeacherPass records. Staff can't replace it from here, so they are told what to delete.
function requireSchoolKeyType(record) {
  if (record && String(record.recordType || "") !== PASS_TYPE) throw Object.assign(new Error("FAIL"), { reason: "addrkey-type" });
}
// Both school key pairs, for staff. The first staff device to need them creates them; the private
// halves are stored encrypted with the staff key, so only enrolled staff can use them.
// They are kept for a few minutes only, so a replaced key is picked up; `refetch` reads them again now.
const ADDR_SCHOOL_KEYS_KEPT_MS = 10 * 60 * 1000;
async function addressSchoolKeys(refetch) {
  const kept = window._addrSchoolKeys;
  if (!refetch && kept && Date.now() - kept.at < ADDR_SCHOOL_KEYS_KEPT_MS) return kept.keys;
  window._addrSchoolKeys = null;
  const session = profileSession;
  let record = await addressSchoolRecord();
  requireSchoolKeyType(record);
  if (!record) {
    const fresh = await addrNewSchoolKeys();
    const sealed = await sealStaffBody(addrSchoolSecretsJSON(fresh), ADDR_SCHOOL_KEY_NAME, "dates");
    if (!sealed) return null;
    try {
      await createPassRecord({
        recordType: PASS_TYPE,
        recordName: ADDR_SCHOOL_KEY_NAME,
        fields: {
          kind: { value: ADDR_SCHOOL_KEY_KIND },
          destination: { value: addrToBase64(fresh.encryption.publicKey) },
          teacherName: { value: addrToBase64(fresh.signing.publicKey) },
          dates: { value: sealed },
          studentName: { value: "whs0." }
        }
      }, "create");
    } catch (error) {
      if (isAuthError(error)) throw error;
    }
    // Read it back either way: if another staff device made the keys first, use theirs.
    record = await addressSchoolRecord();
    requireSchoolKeyType(record);
  }
  // The record is there and staff-made, so from here a failure is about the keys, not about who
  // is signed in: say so, rather than telling a real staff member they are not staff.
  const unusable = () => Object.assign(new Error("FAIL"), { reason: "addrkey-open" });
  const shown = addressSchoolPublic(record);
  if (!shown) throw unusable();
  const secrets = await openStaffBody(fieldValue(record, "dates"), ADDR_SCHOOL_KEY_NAME, "dates");
  if (!secrets) throw unusable();
  const keys = await addrSchoolKeysFrom(secrets, shown.encryption, shown.signing);
  if (!keys) throw unusable();
  // Not kept when the person signed out while this was loading.
  if (keys && sameSession(session)) window._addrSchoolKeys = { keys, at: Date.now() };
  return keys;
}
// The block list an administrator's removals leave behind: [{ u: account, i: ID }]. It is sealed with
// the staff key, so only staff can read which IDs are on it. A list counts only when CloudKit shows
// administrators alone wrote it, as in the app: any teacher account could save a record under its
// name. Empty when there is none, it isn't trusted, or it no longer opens. Null when that couldn't
// be checked, which callers treat as "don't go ahead".
async function addressBlocks() {
  const list = await addressBlockList();
  return list ? list.blocks : null;
}
// The block list with the record it came from: { record, blocks, stale }. `record` is the trusted
// list as CloudKit holds it, or null when there is none. `stale` is a record under the list's
// name that can't be trusted (not written by administrators alone, or not a block list): it holds
// no blocks, and is deleted before a new list is saved. Null overall when that couldn't be checked.
const ADDR_BLOCK_LIMIT = 400;
async function addressBlockList() {
  const looked = await lookupNamed([ADDR_BLOCKS_NAME]);
  if (!looked.ok) return null;
  const record = looked.records.get(ADDR_BLOCKS_NAME);
  if (!record) return { record: null, blocks: [], stale: null };
  const untrusted = { record: null, blocks: [], stale: record };
  if (String(record.recordType || "") !== PASS_TYPE) return untrusted;
  if (String(fieldValue(record, "kind") || "").toLowerCase() !== ADDR_BLOCK_KIND) return untrusted;
  const writers = [record.created && record.created.userRecordName, record.modified && record.modified.userRecordName]
    .map((user) => String(user || "")).filter(Boolean);
  if (!writers.length) return null;
  for (const user of [...new Set(writers)]) {
    const role = await fetchStaffRole(user);
    if (role.state === "error") return null;
    if (role.state !== "staff" || role.role !== "administrator") return untrusted;
  }
  const stored = String(fieldValue(record, "dates") || "");
  if (!isStaffSealed(stored)) return untrusted;
  return { record, blocks: addrBlocksFrom(await openStaffBody(stored, ADDR_BLOCKS_NAME, "dates")), stale: null };
}
// How many accounts are blocked from registering this ID. Null when that couldn't be checked.
async function addressBlockCount(rawID) {
  const list = await addressBlockList();
  return list ? addrBlockedUsers(rawID, list.blocks).length : null;
}
// Saves `blocks` over the list that was read, or deletes the list when none are left. Same as
// saveBlocks in the app. A save names the version that was read, so it fails if another
// administrator changed the list meanwhile and no entry is lost. True when it is saved.
async function saveAddressBlocks(list, blocks) {
  const done = (response) => {
    const row = response && Array.isArray(response.records) ? response.records[0] : null;
    // Sign in with Apple ran out: the callers ask for it again rather than saying "try later".
    if (isAuthError(null, row) || isAuthError(null, response)) throw Object.assign(new Error("APPLE"), { apple: true });
    return !!row && !row.serverErrorCode;
  };
  if (list.stale) {
    // It would never be trusted, even after this save, because its creator stays the same.
    if (!(await deleteOwnRecords([ADDR_BLOCKS_NAME]))) return false;
  }
  const tag = list.record ? String(list.record.recordChangeTag || "") : "";
  if (list.record && !tag) return false;
  if (!blocks.length) {
    if (!list.record) return true;
    return done(await restModifyOps([{ operationType: "delete", record: { recordName: ADDR_BLOCKS_NAME, recordChangeTag: tag } }]));
  }
  const sealed = await sealStaffBody(JSON.stringify(blocks.slice(-ADDR_BLOCK_LIMIT)), ADDR_BLOCKS_NAME, "dates");
  if (sealed.indexOf(STAFF_BODY_PREFIX) !== 0) return false;
  const fields = { kind: { value: ADDR_BLOCK_KIND }, dates: { value: sealed } };
  if (list.record) {
    return done(await restModifyOps([{ operationType: "update", record: { recordType: PASS_TYPE, recordName: ADDR_BLOCKS_NAME, recordChangeTag: tag, fields } }]));
  }
  fields.studentName = { value: "whs0." };
  return done(await restModifyOps([{ operationType: "create", record: { recordType: PASS_TYPE, recordName: ADDR_BLOCKS_NAME, fields } }]));
}
// Asked of CloudKit now, not taken from what this page remembers: "ok", "notAdmin" or "unavailable".
async function confirmAdministrator() {
  const role = await fetchStaffRole();
  if (role.state === "error") return "unavailable";
  return role.state === "staff" && role.role === "administrator" ? "ok" : "notAdmin";
}
// Takes this ID's entries off the block list, so the accounts removed from it count again.
// Administrators only; CloudKit enforces that too. Same as WHSPassAddressCloud.adminLiftBlock.
// Returns "lifted", "none" (nothing was blocked), "invalid", "needsApple", "notAdmin" or "unavailable".
async function liftAddressBlock(rawID) {
  const id = addrCompactID(rawID);
  if (!addrValidID(id)) return "invalid";
  if (!ckWebAuthToken()) return "needsApple";
  try {
    const allowed = await confirmAdministrator();
    if (allowed !== "ok") return allowed;
    const list = await addressBlockList();
    if (!list) return "unavailable";
    const left = list.blocks.filter((item) => item.i !== id);
    if (left.length === list.blocks.length) return "none";
    if (!(await saveAddressBlocks(list, left))) return "unavailable";
    auditLog("lift_address_block", [], 1);
    return "lifted";
  } catch (error) {
    if (error && (error.apple || isAuthError(error))) return "needsApple";
    return "unavailable";
  }
}
// Deletes a registration, for when the wrong person registered an ID number. CloudKit only lets
// administrators delete a record someone else made. The account that made it is first written to
// the block list, so a card it publishes for this ID again is ignored. A card a staff member made
// for a website-only student is just deleted: blocking would stop that teacher from registering
// this ID for anyone. Same as WHSPassAddressCloud.adminRemove.
// Returns { state: "removed", blocked } or { state: "invalid" | "needsApple" | "notAdmin" | "unavailable" }.
async function adminRemoveAddress(tag, rawID) {
  const id = addrCompactID(rawID);
  const name = addrCardRecordName(tag);
  if (!name || !addrValidID(id)) return { state: "invalid" };
  if (!ckWebAuthToken()) return { state: "needsApple" };
  try {
    const allowed = await confirmAdministrator();
    if (allowed !== "ok") return { state: allowed };
    const looked = await lookupNamed([name]);
    if (!looked.ok) return { state: "unavailable" };
    const card = looked.records.get(name);
    // The slot may be empty or hold someone else's card by now; only the card that was looked up is removed.
    const read = card && String(card.recordType || "") === "WHSWebProfile" ? await addrReadSlotCard(fieldValue(card, "nameSeal"), name) : null;
    if (!read || read.t !== tag) {
      window._addrDirectory = null;
      return { state: "removed", blocked: false };
    }
    const creator = String((card.created && card.created.userRecordName) || "");
    const cardVersion = String(card.recordChangeTag || "");
    if (!creator || !cardVersion) return { state: "unavailable" };
    const maker = await fetchStaffRole(creator);
    if (maker.state === "error") return { state: "unavailable" };
    const blocked = maker.state !== "staff";
    if (blocked) {
      const list = await addressBlockList();
      if (!list) return { state: "unavailable" };
      if (!list.blocks.some((item) => item.u === creator && item.i === id)) {
        if (!(await saveAddressBlocks(list, list.blocks.concat([{ u: creator, i: id }])))) return { state: "unavailable" };
      }
    }
    const response = await restModifyOps([{ operationType: "delete", record: { recordName: name, recordChangeTag: cardVersion } }]);
    const row = response && Array.isArray(response.records) ? response.records[0] : null;
    const code = String((row && row.serverErrorCode) || "").toUpperCase();
    // Already gone is fine: the block is in place.
    if (!row || (code && code !== "NOT_FOUND" && code !== "UNKNOWN_ITEM")) return { state: "unavailable" };
    window._addrDirectory = null;
    auditLog("remove_address", ["addr." + tag], 1);
    return { state: "removed", blocked };
  } catch (error) {
    if (error && (error.apple || isAuthError(error))) return { state: "needsApple" };
    return { state: "unavailable" };
  }
}
// Every card staff can open, by ID number: Map of ID -> [{ record, card, name, creator, createdAt }].
// Reading it means fetching every slot, so it is kept for a few minutes (in memory only, and
// dropped at sign-out). Null when any slot couldn't be read.
const ADDR_DIRECTORY_KEPT_MS = 5 * 60 * 1000;
async function readAddressDirectory(school) {
  const session = profileSession;
  const names = addrAllCardRecordNames();
  const chunks = [];
  for (let start = 0; start < names.length; start += 150) chunks.push(names.slice(start, start + 150));
  const parts = await Promise.all(chunks.map((chunk) => lookupNamed(chunk)));
  if (parts.some((part) => !part.ok)) return null;
  const records = parts.flatMap((part) => [...part.records.entries()]);
  const entries = await Promise.all(records.map(async ([name, record]) => {
    if (String(record.recordType || "") !== "WHSWebProfile") return null;
    if (String(fieldValue(record, "role") || "").toLowerCase() !== ADDR_CARD_ROLE) return null;
    const card = await addrReadSlotCard(fieldValue(record, "nameSeal"), name);
    const who = card ? await addrOpenWho(card.who, card.t, school) : null;
    if (!who) return null;
    return {
      record, card, id: who.id, name: who.name,
      creator: String((record.created && record.created.userRecordName) || ""),
      // CloudKit sets the creation time, so whoever registered the ID can't change it.
      createdAt: Number(record.created && record.created.timestamp) || Number.MAX_SAFE_INTEGER
    };
  }));
  const byID = new Map();
  entries.filter(Boolean).forEach((entry) => {
    if (!byID.has(entry.id)) byID.set(entry.id, []);
    byID.get(entry.id).push(entry);
  });
  if (sameSession(session)) window._addrDirectory = { byID, at: Date.now() };
  return byID;
}
// The cards claiming this ID. A miss is checked against a list no more than a few seconds old, so
// a student who registered a moment ago is found. Null when it couldn't be read.
async function addressClaims(rawID, school, fresh) {
  const id = addrCompactID(rawID);
  const kept = window._addrDirectory;
  const age = kept ? Date.now() - kept.at : Infinity;
  if (!fresh && kept && age < ADDR_DIRECTORY_KEPT_MS && (kept.byID.get(id) || []).length) return kept.byID.get(id);
  if (!fresh && kept && age < 15000) return kept.byID.get(id) || [];
  const read = await readAddressDirectory(school);
  return read ? (read.get(id) || []) : null;
}
function addressClaimList(entries) {
  return entries.map((entry) => ({ tag: entry.card.t, creator: entry.creator, createdAt: entry.createdAt }));
}
// A new tag whose card slot is empty. "" when none was found or it couldn't be checked.
async function addrFreeTag() {
  for (let round = 0; round < 4; round += 1) {
    const tags = new Map();
    for (let i = 0; i < 24; i += 1) {
      const tag = addrNewTag();
      tags.set(addrCardRecordName(tag), tag);
    }
    const looked = await lookupNamed([...tags.keys()]);
    if (!looked.ok) return "";
    for (const [name, tag] of tags) {
      if (!looked.records.has(name)) return tag;
    }
  }
  return "";
}
function addrNameWords(text) {
  return String(text || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}
// True when two names have no word in common ("Ana Ruiz" and "Ruiz, Ana M." have two). Accents,
// capitals and order don't count, and a short form matches its long form ("Alex", "Alexander").
function addrNamesDiffer(first, second) {
  const a = addrNameWords(first);
  const b = addrNameWords(second);
  if (!a.length || !b.length) return false;
  return !a.some((x) => b.some((y) => x === y || (Math.min(x.length, y.length) >= 3 && (x.startsWith(y) || y.startsWith(x)))));
}
// What the teacher is asked before a pass is sent: the name the ID was registered as, when it was
// registered (with a caution for the first week, as in the app), and a warning when the
// registration has no name or the name isn't the one the teacher typed.
const ADDR_RECENT_MS = 7 * 24 * 3600 * 1000;
function issuePassConfirmText(c, found, typedName, now) {
  const name = addrCleanName(found && found.name);
  const typed = addrCleanName(typedName);
  const lines = [name ? c.issuePassConfirmName.replace("{name}", () => name) : c.issuePassConfirmNoName];
  const registeredAt = Number(found && found.registeredAt) || 0;
  if (registeredAt) {
    const recent = (now || Date.now()) - registeredAt < ADDR_RECENT_MS;
    const format = recent ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" };
    const day = new Date(registeredAt).toLocaleDateString(lang === "es" ? "es-US" : "en-US", format);
    lines.push((recent ? c.issuePassRegisteredRecently : c.issuePassRegisteredOn).replace("{date}", () => day));
  }
  if (found && found.staffMade) lines.push(c.issuePassStaffMade);
  if (found && found.otherClaims > 0) lines.push(c.issuePassOtherClaims);
  if (!name) lines.push(c.issuePassWarnNoName);
  else if (addrNamesDiffer(name, typed)) {
    lines.push(c.issuePassWarnNameDiffers.replace("{typed}", () => typed).replace("{name}", () => name));
  }
  lines.push(c.issuePassConfirmAsk);
  return lines.join("\n\n");
}
// Finds the card passes for this ID number go to. Staff only: it takes the school's keys to read
// which card claims which ID. The name comes from the card; the teacher checks it before the pass
// is sent. When several accounts claim one ID the earliest registration is used (see addrWinner).
async function lookupPassAddress(studentID) {
  if (!addrValidID(studentID)) return { state: "invalid" };
  const id = addrCompactID(studentID);
  const kept = !!window._addrSchoolKeys;
  let school = await addressSchoolKeys();
  if (!school) return { state: "error" };
  // "error" means it couldn't be checked, which is not the same as nobody having registered the ID.
  let claims = await addressClaims(id, school, false);
  if (claims && !claims.length && kept) {
    // The school's keys may have been replaced since this page read them: read them again once.
    const again = await addressSchoolKeys(true);
    if (again && addrToBase64(again.encryption.publicKey) !== addrToBase64(school.encryption.publicKey)) {
      school = again;
      claims = await addressClaims(id, school, true);
    }
  }
  if (!claims) return { state: "error" };
  if (!claims.length) return { state: "missing" };
  // An administrator removed an account's registration of this ID: that account's cards for it
  // don't count, even when it publishes one again.
  const blocks = await addressBlocks();
  if (!blocks) return { state: "error", reason: "blocked-unknown" };
  const blocked = addrBlockedUsers(id, blocks);
  // Without the creator there is no telling whether a card is the blocked registration, so don't send.
  if (blocked.length && claims.some((entry) => !entry.creator)) return { state: "error", reason: "blocked-unknown" };
  const winner = addrWinner(addressClaimList(claims), blocked);
  const entry = winner ? claims.find((item) => item.card.t === winner.claim.tag) : null;
  if (!entry) return { state: "missing" };
  const registeredAt = entry.createdAt === Number.MAX_SAFE_INTEGER ? 0 : entry.createdAt;
  // A staff account made this card for a student who uses the website. Its key lives only in that
  // student's browser, so staff are told: if the browser was cleared, passes go nowhere.
  let staffMade = false;
  if (entry.creator) { try { staffMade = (await fetchStaffRole(entry.creator)).state === "staff"; } catch (_) { staffMade = false; } }
  return {
    state: "found", tag: entry.card.t, encryptionKey: entry.card.encryptionKey, name: addrCleanName(entry.name),
    registeredAt, staffMade, otherClaims: winner.others
  };
}
// The inbox slots whose pass is revoked, cleared, or no longer there, so their place can go to a
// new pass. A slot is only offered when that is known for sure; if it can't be checked, none are.
async function reusableInboxSlots(slots) {
  const passOf = (slot) => parsePassIDs(fieldValue(slot, "passIDs"))[0] || "";
  const ids = [...new Set(slots.map(passOf).filter(Boolean))];
  const looked = await lookupNamed(ids.concat(ids.flatMap((id) => [revokedName(id), tombstoneName(id)]), [CLEARED]));
  if (!looked.ok) return [];
  const records = [...looked.records.values()];
  const staffList = await readExact(CAMPUS_CLEARED);
  if (staffList) records.push(staffList);
  const ended = collectRevokedIDs(records);
  return slots.filter((slot) => {
    const id = passOf(slot);
    if (!id || ended.has(id.toLowerCase())) return true;
    const pass = looked.records.get(id);
    return !pass || String(pass.recordType || "") !== PASS_TYPE;
  });
}
// Leaves the pass's ticket in one of the student's inbox slots. A slot holds only the pass ID, its
// key encrypted to the student, and the school's signature: nothing personal.
// Returns "sent", "full" (every slot holds a pass that may still be wanted, or one this account
// isn't allowed to replace), or "failed".
async function deliverPassTicket(passId, tag, ticket) {
  const names = addrInboxNames(tag);
  if (!names.length || !ticket) return "failed";
  const looked = await lookupNamed(names);
  const taken = new Set([...looked.records.keys()].map((name) => name.toLowerCase()));
  const fields = {
    kind: { value: "inbox" },
    passIDs: { value: passId },
    destination: { value: tag },
    dates: { value: ticket.sealedKey },
    teacherName: { value: ticket.signature }
  };
  for (const name of names) {
    if (taken.has(name.toLowerCase())) continue;
    try {
      await createPassRecord({ recordType: PASS_TYPE, recordName: name, fields }, "create");
      return "sent";
    } catch (error) {
      taken.add(name.toLowerCase());
      if (isAuthError(error)) throw error;
      // Not allowed to create inbox records at all: the other names would fail the same way.
      if (/ACCESS_DENIED|PERMISSION/i.test([error && error.code, error && error.message].join(" "))) return "failed";
    }
  }
  if (!looked.ok) return "failed";
  // Every slot name is used. A slot is never overwritten while its pass may still be wanted: only
  // one whose pass is revoked, cleared, or gone is reused. A name held by a record of another type
  // (not made by staff) can't be used at all, so it is skipped rather than written to.
  const slots = names.map((name) => looked.records.get(name))
    .filter((slot) => slot && String(slot.recordType || "") === PASS_TYPE);
  for (const slot of await reusableInboxSlots(slots)) {
    const record = { recordType: PASS_TYPE, recordName: slot.recordName, fields };
    // The change tag makes this fail, not overwrite, if someone else reused the slot a moment ago.
    if (slot.recordChangeTag) record.recordChangeTag = slot.recordChangeTag;
    try {
      await createPassRecord(record, slot.recordChangeTag ? "update" : "forceUpdate");
      return "sent";
    } catch (error) {
      if (isAuthError(error)) throw error;
    }
  }
  return "full";
}
// A pass that was saved but couldn't be delivered is taken back: deleted, or marked revoked when
// it can't be deleted. If neither worked (no connection), it is tried again before the next pass.
const unsentPassIDs = [];
async function removeUnsentPass(id) {
  let gone = false;
  try {
    const payload = await restModifyOps([id, "body." + id].map((recordName) => ({ operationType: "forceDelete", record: { recordName } })));
    const row = ((payload && payload.records) || []).find((item) => String((item && item.recordName) || "") === id);
    gone = !!row && (!row.serverErrorCode || /NOT_FOUND|UNKNOWN_ITEM/i.test(String(row.serverErrorCode)));
  } catch (_) {}
  if (!gone) {
    try { gone = !!(await markPassesRevoked([id])); } catch (_) {}
  }
  if (!gone && !unsentPassIDs.includes(id)) unsentPassIDs.push(id);
  return gone;
}
// What the student's own profile holds for opening passes sent to their ID number. It is locked
// with their web code, read fresh each time, and never saved in the browser.
async function studentAddressAccess(record, code) {
  try {
    const names = JSON.parse((await openSeal(code, fieldValue(record, "nameSeal"), record.recordName, "nameSeal")) || "null");
    const access = addrAccessFrom(names);
    if (!access) return null;
    return { tag: access.tag, id: access.id, privateKey: access.privateKey, publicKey: access.publicKey, ns: access.ns, names };
  } catch (_) {
    return null;
  }
}
// ---- Registering an ID number from the website (students who don't use the iPhone app) ----
// The app does this in WHSPassAddressCloud.register; the card and the profile entry made here are
// the same ones, so teachers and the app need to know nothing about where a student registered.
function addrAccessFrom(names) {
  const access = names && names.addr;
  if (!access || !addrIsTag(access.tag)) return null;
  const privateKey = addrFromBase64(access.key);
  const publicKey = addrFromBase64(access.pub);
  if (!privateKey || privateKey.length !== 32 || !publicKey || publicKey.length !== 65) return null;
  // The ID is there only when this website registered it; the app keeps the ID on the phone.
  const id = addrValidID(access.id) ? addrCompactID(access.id) : "";
  return { tag: access.tag, id, key: String(access.key), pub: String(access.pub), ns: String(access.ns || ""), privateKey, publicKey };
}
// The student's own profile record with what is sealed in it. Null when there is none; throws
// when that couldn't be checked or the profile can't be opened with this code.
async function ownAddressProfile(code) {
  const profileName = await profileRecordName(code);
  const looked = await lookupNamed([profileName]);
  if (!profileName || !looked.ok) throw Object.assign(new Error("FAIL"), { reason: "lookup" });
  const record = looked.records.get(profileName);
  if (!record) return null;
  let names = null;
  try { names = JSON.parse((await openSeal(code, fieldValue(record, "nameSeal"), profileName, "nameSeal")) || "null"); } catch (_) { names = null; }
  if (!names || typeof names !== "object") throw Object.assign(new Error("FAIL"), { reason: "sealed" });
  return { recordName: profileName, names, access: addrAccessFrom(names) };
}
async function saveOwnAddressAccess(code, own, access) {
  const names = { displayName: String(own.names.displayName || ""), firstName: String(own.names.firstName || "") };
  if (access) names.addr = { tag: access.tag, id: String(access.id || ""), key: access.key, pub: access.pub, ns: String(access.ns || "") };
  const sealed = await sealText(code, JSON.stringify(names), own.recordName, "nameSeal");
  if (String(sealed).indexOf(SEAL_PREFIX) !== 0) throw Object.assign(new Error("FAIL"), { reason: "seal" });
  await restModify({ recordType: "WHSWebProfile", recordName: own.recordName, fields: { nameSeal: { value: sealed } } }, "forceUpdate");
}
// True when every name is gone (deleted now, or was never there).
async function deleteOwnRecords(names) {
  const list = (names || []).filter(Boolean);
  if (!list.length) return true;
  let response = null;
  try { response = await restModifyOps(list.map((recordName) => ({ operationType: "forceDelete", record: { recordName } }))); } catch (_) { return false; }
  const rows = response && Array.isArray(response.records) ? response.records : null;
  if (!rows) return false;
  return list.every((name, index) => {
    const row = rows.find((item) => String((item && item.recordName) || "") === name) || rows[index];
    const code = String((row && row.serverErrorCode) || "").toUpperCase();
    return !!row && (!code || code === "NOT_FOUND" || code === "UNKNOWN_ITEM");
  });
}
// Publishes this student's card and puts the key that opens its passes in their profile. The
// profile is saved first, so a card is never published with a key nobody holds.
// The same ID keeps its tag (and so its inbox); `wantedTag` keeps a tag across a web code reset.
// `freshKey` replaces the key even when this ID is already registered (after a web code reset).
// Returns "registered", "needsApple" or "unavailable". It never says an ID is already claimed:
// that answer would tell anyone who asks which IDs are in use. Staff see it instead.
async function publishWebAddress(code, rawID, wantedTag, freshKey) {
  const id = addrCompactID(rawID);
  if (!ckWebAuthToken()) return "needsApple";
  if (!addrValidID(id)) return "unavailable";
  const session = profileSession;
  let own = null;
  try { own = await ownAddressProfile(code); } catch (_) { return "unavailable"; }
  if (!own) return "unavailable";
  const previous = own.access;
  let tag = addrIsTag(wantedTag) ? wantedTag : (previous && previous.id === id ? previous.tag : "");
  let existing = null;
  let oldCard = null;
  if (tag) {
    const cardName = addrCardRecordName(tag);
    const looked = await lookupNamed([cardName]);
    if (!looked.ok) return "unavailable";
    const found = looked.records.get(cardName) || null;
    if (found) {
      let me = "";
      try { me = await ckUserRecordName(); } catch (_) { me = ""; }
      const creator = String((found.created && found.created.userRecordName) || "");
      const card = String(found.recordType || "") === "WHSWebProfile" ? await addrReadCard(fieldValue(found, "nameSeal"), tag) : null;
      // Only the Apple Account that made a card can change it. If the slot now holds someone
      // else's card (an administrator removed this one), start again under a new tag.
      if (card && (!creator || !me || creator === me)) { existing = found; oldCard = card; } else tag = "";
    }
  }
  // The same key is kept while the tag stays the same, so passes already waiting still open.
  const keepKey = !freshKey && !!previous && !!tag && previous.tag === tag;
  const encryption = keepKey
    ? { privateKey: previous.privateKey, publicKey: previous.publicKey }
    : await addrNewKeyPair(false);
  const signing = await addrNewKeyPair(true);
  // Without the school's key the ID and name can't be sealed; what the card already holds is left as it is.
  let school = null;
  try { school = addressSchoolPublic(await addressSchoolRecord()); } catch (_) { school = null; }
  const displayName = addrCleanName(own.names.displayName || own.names.firstName || "");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (!tag) tag = await addrFreeTag();
    if (!tag) return "unavailable";
    let sealedWho = oldCard && oldCard.t === tag ? oldCard.who : "";
    let stamp = keepKey ? previous.ns : "";
    if (school) {
      const sealed = await addrSealWho(id, displayName, tag, school.encryption);
      if (sealed) { sealedWho = sealed; stamp = await addrWhoStamp(id, displayName, tag, school.encryption); }
    }
    const card = await addrMakeCard(tag, encryption.publicKey, signing, sealedWho);
    if (!card || !sameSession(session)) return "unavailable";
    const access = { tag, id, key: addrToBase64(encryption.privateKey), pub: addrToBase64(encryption.publicKey), ns: stamp };
    try {
      await saveOwnAddressAccess(code, own, access);
    } catch (error) {
      return error && (error.apple || isAuthError(error)) ? "needsApple" : "unavailable";
    }
    try {
      await restModify({ recordType: "WHSWebProfile", recordName: addrCardRecordName(tag),
        fields: { role: { value: ADDR_CARD_ROLE }, nameSeal: { value: card } } }, existing ? "forceUpdate" : "create");
    } catch (error) {
      // The profile goes back to what it held, so it never names a key no card was published for.
      try { await saveOwnAddressAccess(code, own, previous); } catch (_) {}
      if (error && (error.apple || isAuthError(error))) return "needsApple";
      const text = [error && error.code, error && error.message, error && error.reason].filter(Boolean).join(" ");
      // Someone took the slot between the check and the save: try another.
      if (!existing && /EXISTS|CONFLICT|ACCESS_DENIED|PERMISSION|NOT_AUTHORIZED|FORBIDDEN/i.test(text)) { tag = ""; continue; }
      return "unavailable";
    }
    // The card this student used before is given up only now that the new one is published.
    if (previous && previous.tag !== tag) await deleteOwnRecords([addrCardRecordName(previous.tag)]);
    return "registered";
  }
  return "unavailable";
}
// Returns "registered", "invalid", "needsApple", "localOnly" or "unavailable".
async function registerWebStudentID(rawID) {
  if (!isGuestStudent() || !hasWebKey()) return "unavailable";
  if (!addrValidID(rawID)) return "invalid";
  if (!ckWebAuthToken()) return "needsApple";
  if (!profile.cloudSaved) return "localOnly";
  try { await ensureCloud(); } catch (_) {}
  try {
    return await publishWebAddress(usableCode(profile.key), rawID, "", false);
  } catch (_) {
    return "unavailable";
  }
}
// Takes the card down first, then forgets the key. Returns "removed", "needsApple" or "unavailable".
async function removeWebStudentID() {
  if (!isGuestStudent() || !hasWebKey()) return "unavailable";
  if (!ckWebAuthToken()) return "needsApple";
  try {
    const code = usableCode(profile.key);
    const own = await ownAddressProfile(code);
    if (!own || !own.access) return "removed";
    if (!(await deleteOwnRecords([addrCardRecordName(own.access.tag)]))) return "unavailable";
    await saveOwnAddressAccess(code, own, null);
    return "removed";
  } catch (error) {
    return error && (error.apple || isAuthError(error)) ? "needsApple" : "unavailable";
  }
}
// "registered", "none", or "unknown" when it couldn't be checked.
async function webStudentIDState() {
  const local = localAddressAccess();
  if (local) {
    // An administrator may have removed the registration since: then the key is no use.
    let matches = null;
    try { matches = await addressCardMatches(local); } catch (_) { matches = null; }
    if (matches === false) forgetLocalAddress();
    else return "registered";
  }
  if (!isGuestStudent() || !hasWebKey() || !profile.cloudSaved) return "none";
  try {
    const own = await ownAddressProfile(usableCode(profile.key));
    return own && own.access ? "registered" : "none";
  } catch (_) {
    return "unknown";
  }
}
// After a web code reset: the registration moves to the new code with a new key, because whoever
// saw the old code may hold the old one. If it can't be moved the card is taken down, so no card
// stays published with a key the old code unlocks. Returns "none", "moved", "removed" or "left".
async function moveWebAddress(oldCode, newCode) {
  let tag = "";
  let id = "";
  try {
    const old = await ownAddressProfile(oldCode);
    tag = old && old.access ? old.access.tag : "";
    id = old && old.access ? old.access.id : "";
  } catch (_) { return "left"; }
  if (!tag) return "none";
  let moved = "unavailable";
  // Without the ID (the app registered it, and keeps the ID on the phone) the card can't be made
  // again here, so it is taken down; the app publishes it again the next time it opens.
  if (id) { try { moved = await publishWebAddress(newCode, id, tag, true); } catch (_) { moved = "unavailable"; } }
  if (moved === "registered") return "moved";
  return (await deleteOwnRecords([addrCardRecordName(tag)])) ? "removed" : "left";
}
// The sealed ID and name on the card go stale when the school replaces its keys or the card was made
// before the school had any, and staff can't find the card until they are sealed again. That is
// done quietly when this browser is signed in with Apple and this website registered the ID.
async function refreshWebAddressName(access, sealedNames, school) {
  try {
    if (!access || !access.id || !school || !isGuestStudent() || !ckWebAuthToken() || window._addrRefreshBusy) return;
    const name = addrCleanName((sealedNames && (sealedNames.displayName || sealedNames.firstName)) || "");
    if ((await addrWhoStamp(access.id, name, access.tag, school.encryption)) === String(access.ns || "")) return;
    window._addrRefreshBusy = true;
    await publishWebAddress(usableCode(profile.key), access.id, access.tag, false);
  } catch (_) {
  } finally {
    window._addrRefreshBusy = false;
  }
}
// ---- Registration by staff, for students who don't sign in with Apple ----
// Only a signed-in Apple Account can save to the school database, so a student without one can't
// publish an address card. A staff member does it for them: they check the student's ID card, make
// the student's key pair, publish the card, and leave the private key in a "grant" record locked
// with a one-time setup code shown on the student's screen. The student's browser reads the grant
// (reading needs no sign-in), keeps the key inside its locally sealed profile, and the staff
// device deletes the grant a few minutes later. WHSPassAddressCloud.staffRegister is the app's side.
// How long the student's key waits in the school database. The student's browser looks every few
// seconds, so this only needs to cover a slow connection; anyone else who saw the setup code has
// the same short time.
const ADDR_GRANT_KEPT_MS = 90 * 1000;
async function addrGrantRecordName(setupCode) {
  const tag = await privateCodeTag(normalizeCode(setupCode));
  return tag ? "addrgrant.v1." + tag : "";
}
// The key this browser was given by staff, from the locally sealed profile. Null when there is none.
function localAddressAccess() {
  if (!profile || !isGuestStudent()) return null;
  return addrAccessFrom({ addr: profile.passAddress });
}
function forgetLocalAddress() {
  if (!profile || !profile.passAddress) return;
  delete profile.passAddress;
  storeProfile();
}
// True when the published card for `access` carries its key. Null when that couldn't be checked.
async function addressCardMatches(access) {
  const cardName = addrCardRecordName(access.tag);
  const looked = await lookupNamed([cardName]);
  if (!looked.ok) return null;
  const record = looked.records.get(cardName);
  if (!record || String(record.recordType || "") !== "WHSWebProfile") return false;
  const card = await addrReadCard(fieldValue(record, "nameSeal"), access.tag);
  return !!card && card.enc === access.pub;
}
// The student's side: looks for the grant staff left under this setup code and keeps its key.
// Returns "claimed", "waiting" (nothing there yet) or "unavailable" (couldn't check).
async function claimAddressGrant(setupCode) {
  const code = normalizeCode(setupCode);
  const owner = profile;
  const session = profileSession;
  if (!owner || code.length !== 10) return "waiting";
  try {
    const name = await addrGrantRecordName(code);
    const looked = await lookupNamed([name]);
    if (!looked.ok) return "unavailable";
    const record = looked.records.get(name);
    // Only staff can make WHSTeacherPass records, so anything else under this name is ignored.
    if (!record || String(record.recordType || "") !== PASS_TYPE) return "waiting";
    if (String(fieldValue(record, "kind") || "").toLowerCase() !== ADDR_GRANT_KIND) return "waiting";
    const sealed = String(fieldValue(record, "dates") || "");
    if (!isSealed(sealed)) return "waiting";
    let access = null;
    try { access = addrAccessFrom({ addr: JSON.parse((await openSeal(code, sealed, name, "dates")) || "null") }); } catch (_) { access = null; }
    if (!access) return "waiting";
    // The key is only kept once the card teachers will find really carries it.
    const matches = await addressCardMatches(access);
    if (matches === null) return "unavailable";
    if (!matches) return "waiting";
    if (!sameSession(session) || profile !== owner) return "waiting";
    profile.passAddress = { tag: access.tag, key: access.key, pub: access.pub };
    await storeProfile();
    forgetCodeKey(code);
    return "claimed";
  } catch (_) {
    return "unavailable";
  }
}
// Grants this staff browser wrote and hasn't deleted yet: [{ name, at }].
function pendingAddressGrants() {
  try {
    const list = JSON.parse(localStorage.getItem("whsAddrGrants") || "[]");
    return Array.isArray(list) ? list.filter((item) => item && typeof item.name === "string" && Number(item.at) > 0) : [];
  } catch (_) { return []; }
}
function storePendingAddressGrants(list) {
  try {
    if (list.length) localStorage.setItem("whsAddrGrants", JSON.stringify(list.slice(-40)));
    else localStorage.removeItem("whsAddrGrants");
  } catch (_) {}
}
// Deletes the grants that have had their ten minutes. A grant holds a student's key locked with a
// short code that was shown on a screen, so it is never left in the database.
async function cleanUpAddressGrants(all) {
  if (!ckWebAuthToken()) return;
  const list = pendingAddressGrants();
  const due = list.filter((item) => all || Date.now() - item.at >= ADDR_GRANT_KEPT_MS);
  if (!due.length) return;
  const gone = (await deleteOwnRecords(due.map((item) => item.name))) ? due : [];
  storePendingAddressGrants(pendingAddressGrants().filter((item) => !gone.some((done) => done.name === item.name)));
}
// The staff side. Returns { state }, one of "registered", "invalid", "taken" (someone else
// registered this ID; an administrator removes it in the app), "blocked", "needsApple",
// "notStaff", "noKeys" or "unavailable".
async function staffRegisterStudentID(rawID, studentName, setupCode) {
  const code = normalizeCode(setupCode);
  const name = addrCleanName(studentName);
  if (!canIssuePass() || !addrValidID(rawID) || code.length !== 10 || !name) return { state: "invalid" };
  if (!ckWebAuthToken()) return { state: "needsApple" };
  const session = profileSession;
  try {
    let myRole = "";
    try { myRole = await requireEnrolledStaff(); } catch (error) {
      return { state: error && error.apple ? "needsApple" : error && error.staff ? "notStaff" : "unavailable" };
    }
    await cleanUpAddressGrants(false);
    const id = addrCompactID(rawID);
    const grantName = await addrGrantRecordName(code);
    if (!grantName) return { state: "invalid" };
    let me = "";
    try { me = await ckUserRecordName(); } catch (_) { me = ""; }
    if (!me) return { state: "unavailable" };
    const blocks = await addressBlocks();
    if (!blocks) return { state: "unavailable" };
    const blocked = addrBlockedUsers(id, blocks);
    if (blocked.includes(me)) return { state: "blocked" };
    let school = null;
    try { school = await addressSchoolKeys(); } catch (_) { school = null; }
    if (!school) return { state: "noKeys" };
    // Read now, not from a list a few minutes old: this decides whose card is replaced.
    const claims = await addressClaims(id, school, true);
    const grantLooked = await lookupNamed([grantName]);
    if (!claims || !grantLooked.ok) return { state: "unavailable" };
    const winner = addrWinner(addressClaimList(claims), blocked);
    const found = winner ? claims.find((entry) => entry.card.t === winner.claim.tag) : null;
    let tag = "";
    let existing = false;
    let replacedOther = false;
    if (found && found.creator === me) {
      // Registering the same student again: the same card and inbox, with a new key.
      tag = found.card.t;
      existing = true;
    } else if (found) {
      // CloudKit lets only its creator change a card. An administrator may delete one that another
      // staff member made for a website student and start again, so the office can re-register a
      // student whoever did it first. A card a student's own account made is never replaced here.
      if (myRole !== "administrator" || !found.creator) return { state: "taken" };
      const made = await fetchStaffRole(found.creator);
      if (made.state === "error") return { state: "unavailable" };
      if (made.state !== "staff") return { state: "taken" };
      if (!sameSession(session) || !(await deleteOwnRecords([found.record.recordName]))) return { state: "unavailable" };
      replacedOther = true;
    }
    window._addrDirectory = null;
    if (!tag) tag = await addrFreeTag();
    if (!tag) return { state: "unavailable" };
    const cardName = addrCardRecordName(tag);
    const encryption = await addrNewKeyPair(false);
    const signing = await addrNewKeyPair(true);
    const sealedWho = await addrSealWho(id, name, tag, school.encryption.publicKey);
    const card = sealedWho ? await addrMakeCard(tag, encryption.publicKey, signing, sealedWho) : "";
    const grant = await sealText(code, JSON.stringify({
      tag, key: addrToBase64(encryption.privateKey), pub: addrToBase64(encryption.publicKey)
    }), grantName, "dates");
    forgetCodeKey(code);
    if (!card || String(grant).indexOf(SEAL_PREFIX) !== 0 || !sameSession(session)) return { state: "unavailable" };
    await restModify({ recordType: "WHSWebProfile", recordName: cardName,
      fields: { role: { value: ADDR_CARD_ROLE }, nameSeal: { value: card } } }, existing ? "forceUpdate" : "create");
    // Noted before it is written, so it is cleaned up even if this page closes right after.
    storePendingAddressGrants(pendingAddressGrants().filter((item) => item.name !== grantName).concat([{ name: grantName, at: Date.now() }]));
    await restModify({ recordType: PASS_TYPE, recordName: grantName,
      fields: { kind: { value: ADDR_GRANT_KIND }, dates: { value: grant } } }, grantLooked.records.has(grantName) ? "forceUpdate" : "create");
    setTimeout(() => { cleanUpAddressGrants(false); }, ADDR_GRANT_KEPT_MS + 5000);
    if (replacedOther) auditLog("remove_address", ["addr." + tag], 1);
    auditLog("register_address", ["addr." + tag], 1);
    return { state: "registered" };
  } catch (error) {
    if (error && (error.apple || isAuthError(error))) return { state: "needsApple" };
    // A slot taken a moment ago, or a card removed meanwhile: the staff member tries again.
    return { state: "unavailable" };
  }
}
// Pass IDs sent to this student's address, each with the one-time keys that opened for it.
// A ticket counts only when the school's key signed it and this student's key opens it.
async function addressedPassKeys(access) {
  const keys = new Map();
  if (!access) return keys;
  // The app trusts the school key record only when an enrolled staff account created or last
  // changed it. The website can't copy that check: a student here isn't signed in to iCloud, and
  // without that CloudKit doesn't let them read the staff list. What is checked is the record type:
  // only staff can create WHSTeacherPass records, and no other record can take this name.
  let school = null;
  try { school = addressSchoolPublic(await addressSchoolRecord()); } catch (_) { school = null; }
  if (!school) return keys;
  // Not waited for: passes show without it.
  refreshWebAddressName(access, access.names, school);
  let slots = [];
  try { slots = await restLookupExact(addrInboxNames(access.tag)); } catch (_) { slots = []; }
  for (const slot of slots) {
    if (String(slot.recordType || "") !== PASS_TYPE) continue;
    const id = parsePassIDs(fieldValue(slot, "passIDs"))[0];
    if (!id) continue;
    const key = await addrOpenTicket(
      { sealedKey: String(fieldValue(slot, "dates") || ""), signature: String(fieldValue(slot, "teacherName") || "") },
      id, access.tag, access.privateKey, access.publicKey, school.signing);
    if (!key) continue;
    const lower = id.toLowerCase();
    if (!keys.has(lower)) keys.set(lower, { id, keys: [] });
    keys.get(lower).keys.push(key);
  }
  return keys;
}
async function revealAddressedPass(record, candidates) {
  for (const key of candidates) {
    // One-time pass keys have their own cache, so they don't push out the student's own code key.
    await rememberPassKey(key);
    const opened = {};
    let any = false;
    for (const field of ["studentName", "destination", "dates", "teacherName"]) {
      const raw = String(fieldValue(record, field) || "");
      if (!isSealed(raw)) continue;
      const open = await openSeal(key, raw, passRecordName(record), field);
      if (open) { opened[field] = open; any = true; }
    }
    if (!any) { forgetCodeKey(key); continue; }
    record.fields = record.fields || {};
    Object.keys(opened).forEach((field) => { record.fields[field] = { value: opened[field] }; });
    record._sealKey = key;
    return true;
  }
  return false;
}
async function attachPassIcon(recordName, file, onProgress, sealCode) {
  if (!recordName || !file) return;
  const note = (value) => { if (typeof onProgress === "function") onProgress(value); };
  try {
    const dataUrl = await compressPassSignature(file);
    note(0.12);
    const parts = chunkNewsImage(dataUrl, 200);
    const code = normalizeCode(sealCode || "");
    const records = [];
    for (let i = 0; i < parts.length; i += 1) {
      const chunk = await sealText(code, parts[i], "passimg." + recordName + "." + i, "destination");
      if (chunk.indexOf(SEAL_PREFIX) !== 0) return;
      records.push({
        recordType: PASS_TYPE,
        recordName: "passimg." + recordName + "." + i,
        fields: {
          kind: { value: "passimg" },
          studentName: { value: recordName },
          destination: { value: chunk },
          dates: { value: String(parts.length) }
        }
      });
    }
    const db = cloudDb();
    if (db && typeof db.newRecordsBatch === "function") {
      const batch = db.newRecordsBatch();
      records.forEach((record) => { batch.create(record); });
      note(0.35);
      const result = await batch.commit();
      if (!(result && result.hasErrors)) {
        note(1);
        return;
      }
    }
    for (let i = 0; i < records.length; i += 1) {
      try { await ckCreateNews(records[i]); } catch (_) {
        try { await restModify(records[i], "forceUpdate"); } catch (_) {
          try { await restModifySchool(records[i], "create"); } catch (_) {}
        }
      }
      note(0.35 + ((i + 1) / Math.max(records.length, 1)) * 0.65);
    }
    note(1);
  } catch (_) {}
}
function newPassRecordName() {
  if (crypto.randomUUID) return crypto.randomUUID().toUpperCase();
  const bytes = new Uint8Array(16);
  if (crypto.getRandomValues) crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-").toUpperCase();
}
async function issuePassFromWeb() {
  if (!canIssuePass() || window._issuePassSending) return;
  const c = t();
  const studentName = String((document.getElementById("issueStudent") || {}).value || "").trim();
  const destination = String((document.getElementById("issueDestination") || {}).value || "").trim();
  const dates = String((document.getElementById("issueDates") || {}).value || "").trim();
  const studentID = String((document.getElementById("issueStudentID") || {}).value || "").trim();
  const signature = passSignatureFile();
  const kind = window._issuePassKind === "hallway" ? "hallway" : "flex";
  // Each pass is locked with its own one-time key. Nobody types it and the student's web code is never used.
  const passKey = addrNewPassKey();
  if (!studentName || !destination || !dates || !signature || !addrValidID(studentID)) {
    setIssuePassError(c.issuePassNeedFields);
    return;
  }
  const renewWindow = window._appleReady && !window._appleNeedsRenew ? null : window.open("", "whsAppleRenew", "width=640,height=720");
  // The pass ID once anything has been saved for it, until its ticket is delivered.
  let unsent = "";
  const sendTicket = {};
  window._issuePassSending = sendTicket;
  window._pendingIssuePass = false;
  const button = document.getElementById("issuePassBtn");
  if (button) button.disabled = true;
  setIssuePassError("");
  window._issuePassBusy = true;
  try {
    showWorkProgress(8, c.issuePassWorking, c.issuePassStepSave, "", false, "finishIssuePass");
    await ensureCloud();
    try { await restoreStaffCloudSession(); } catch (_) {}
    if (window._appleNeedsRenew || !ckWebAuthToken()) {
      showWorkProgress(12, c.issuePassWorking, c.issuePassNeedApple, "", false, "finishIssuePass");
      const renewed = await renewAppleForSend(renewWindow);
      if (!renewed) throw Object.assign(new Error("APPLE"), { apple: true });
    } else if (renewWindow && !renewWindow.closed) {
      renewWindow.close();
    }
    if (!ckWebAuthToken()) throw Object.assign(new Error("APPLE"), { apple: true });
    window._issuePassAwaitingApple = false;
    window._pendingIssuePass = false;
    keepAppleSessionFresh();
    await requireEnrolledStaff();
    for (const id of unsentPassIDs.splice(0)) await removeUnsentPass(id);
    const found = await lookupPassAddress(studentID);
    if (found.state === "missing" || found.state === "invalid") throw Object.assign(new Error("CODE"), { code: "CODE" });
    if (found.state !== "found") throw Object.assign(new Error("FAIL"), { reason: found.reason === "blocked-unknown" ? "blocked-unknown" : "lookup" });
    // The teacher confirms who the ID was registered as before anything is sent.
    if (!(await askSheet(c.issuePassConfirmTitle, issuePassConfirmText(c, found, studentName), c.issuePassConfirmSend))) throw Object.assign(new Error("STOP"), { stopped: true });
    let school = await addressSchoolKeys();
    if (!school) throw Object.assign(new Error("STAFF"), { staff: true });
    const recordName = newPassRecordName();
    const teacherName = (profile && (profile.displayName || profile.firstName)) || "WHS";
    const code = passKey;
    showWorkProgress(22, c.issuePassWorking, c.issuePassStepSave, "", false, "finishIssuePass");
    // Everything that can fail on its own is done before anything is saved: the ticket is built and
    // checked and the pass is locked first, so no pass is stored that can't be delivered.
    let ticket = await addrMakeTicket(recordName, found.tag, passKey, found.encryptionKey, school);
    if (!ticket) {
      // The school's keys may have been replaced since this page read them: read them again once.
      school = await addressSchoolKeys(true);
      ticket = school ? await addrMakeTicket(recordName, found.tag, passKey, found.encryptionKey, school) : null;
    }
    if (!ticket) throw Object.assign(new Error("FAIL"), { reason: "ticket" });
    const dataUrl = await compressPassSignature(signature);
    const fields = {
      kind: { value: kind },
      // Same marker the app writes, so revoking the pass can find and free its inbox slot.
      passIDs: { value: "addr." + found.tag },
      studentName: { value: await sealText(code, studentName, recordName, "studentName") },
      destination: { value: await sealText(code, destination, recordName, "destination") },
      dates: { value: await sealText(code, dates, recordName, "dates") },
      teacherName: { value: await sealText(code, teacherName, recordName, "teacherName") }
    };
    if (["studentName", "destination", "dates", "teacherName"].some((key) => String(fields[key].value).indexOf(SEAL_PREFIX) !== 0)) {
      throw Object.assign(new Error("FAIL"), { reason: "seal" });
    }
    unsent = recordName;
    const bodyOK = await saveStaffPassBody(recordName, { studentName, destination, dates, teacherName, kind, signature: dataUrl });
    if (!bodyOK) throw Object.assign(new Error("FAIL"), { reason: "body" });
    let saved = await createPassRecord({ recordType: PASS_TYPE, recordName, fields }, "create");
    if (!saved) {
      try { saved = (await fetchByNames(cloudDb(), [recordName]))[0] || null; } catch (_) {}
    }
    if (!saved) throw Object.assign(new Error("FAIL"), { reason: "create" });
    showWorkProgress(40, c.issuePassWorking, c.issuePassStepSave, "", false, "finishIssuePass");
    showWorkProgress(55, c.issuePassWorking, c.issuePassStepStudent, "", false, "finishIssuePass");
    const delivery = await deliverPassTicket(recordName, found.tag, ticket);
    if (delivery !== "sent") throw Object.assign(new Error("FAIL"), { reason: delivery === "full" ? "inbox-full" : "ticket" });
    unsent = "";
    // Logged only once the student has the pass, so the audit log never lists a pass that wasn't sent.
    auditLog("issue_pass", [recordName]);
    const sealIcon = true;
    showWorkProgress(68, c.issuePassWorking, c.issuePassStepSignature, "", false, "finishIssuePass");
    try {
      await attachPassIcon(recordName, signature, (part) => {
        showWorkProgress(68 + Math.round(part * 28), c.issuePassWorking, c.issuePassStepSignature, "", false, "finishIssuePass");
      }, sealIcon ? passKey : "");
    } catch (_) {}
    window._pendingIssuePass = false;
    window._appleReady = true;
    window._appleNeedsRenew = false;
    const ok = document.getElementById("issuePassOk");
    if (ok) {
      ok.textContent = c.issuePassDone;
      ok.classList.remove("hidden");
    }
    const student = document.getElementById("issueStudent");
    const dest = document.getElementById("issueDestination");
    const codeInput = document.getElementById("issueStudentID");
    if (student) student.value = "";
    if (dest) dest.value = "";
    if (codeInput) codeInput.value = "";
    bindPassSignaturePad();
    window._issuePassBusy = false;
    showWorkProgress(100, c.issuePassDone, "", "", true, "finishIssuePass");
  } catch (error) {
    // Saved but not delivered: take the pass back so nothing is left that the student never got.
    if (unsent) await removeUnsentPass(unsent);
    window._issuePassBusy = false;
    const apple = (error && error.apple) || error.message === "APPLE" || isAuthError(error);
    window._pendingIssuePass = !!apple;
    if (apple && window._applePopupBlocked) showAppleStep();
    const staff = error && (error.staff || error.message === "STAFF");
    const badCode = error && (error.code === "CODE" || error.message === "CODE");
    const stopped = error && error.stopped;
    // A failed send reads the school's keys again next time, in case they were replaced.
    if (!stopped) { window._addrSchoolKeys = null; window._addrDirectory = null; }
    const reasonMessage = ({ lookup: c.issuePassLookupFail, "addrkey-type": c.issuePassKeyWrongType, "addrkey-open": c.issuePassKeyUnreadable, "blocked-unknown": c.issuePassBlockUnknown, "inbox-full": c.issuePassInboxFull })[error && error.reason];
    const message = stopped ? c.issuePassStopped : (apple ? c.issuePassNeedApple : (staff ? c.issuePassNeedStaff : (badCode ? c.issuePassBadCode : (reasonMessage || c.issuePassFail))));
    setIssuePassError(message);
    showWorkProgress(100, message, "", "", true, "finishIssuePass");
  } finally {
    // The teacher's browser doesn't keep the pass's key once the pass is sent.
    forgetCodeKey(passKey);
    if (window._issuePassSending === sendTicket) window._issuePassSending = null;
    const again = document.getElementById("issuePassBtn");
    if (again) again.disabled = false;
  }
}

function passSignatureSrc(record) {
  const icon = String((record && record._passIcon) || "");
  if (icon.indexOf("data:") === 0) return icon;
  const direct = String(fieldValue(record, "signature") || "");
  if (direct.indexOf("data:") === 0) return direct;
  return icon;
}
function passPaper(record, enlarged) {
  const c = t();
  const kind = fieldValue(record, "kind") === "flex" ? c.flex : c.hallway;
  const signature = passSignatureSrc(record);
  return `<article class="paper${enlarged ? " big" : ""}">
    <div class="paper-head"><img class="paper-w-img" src="./WHSBlockW.png" alt=""><div class="paper-title">${kind}</div></div>
    <div class="paper-field"><div class="lab">${c.studentNameLabel}</div><div class="val">${escapeHtml(fieldValue(record, "studentName"))}</div></div>
    <div class="paper-field"><div class="lab">${c.destinationLabel}</div><div class="val">${escapeHtml(fieldValue(record, "destination"))}</div></div>
    <div class="paper-field"><div class="lab">${c.datesLabel}</div><div class="val">${escapeHtml(fieldValue(record, "dates"))}</div></div>
    <div class="paper-sign">
      <div class="lab">${c.signature}</div>
      ${signature ? `<img alt="" src="${escapeHtml(signature)}">` : ""}
      <div class="s">${escapeHtml(fieldValue(record, "teacherName"))}</div>
    </div>
  </article>`;
}

function paintStudentPasses(usable) {
  const c = t();
  const list = document.getElementById("view-mypasses");
  const tileSub = document.getElementById("passTileSub");
  window._studentPassUsable = usable || [];
  // A dot on the Home tile until the student has opened the list with these passes in it.
  const ids = (usable || []).map((record) => String(record.recordName || "")).filter(Boolean);
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem("whsSeenPasses") || "[]"); } catch (_) { seen = []; }
  if (!Array.isArray(seen)) seen = [];
  if (view === "mypasses") {
    seen = ids;
    try { localStorage.setItem("whsSeenPasses", JSON.stringify(seen.slice(0, 200))); } catch (_) {}
  }
  const fresh = ids.some((id) => !seen.includes(id));
  const dot = document.getElementById("passTileDot");
  if (dot) {
    dot.classList.toggle("hidden", !fresh);
    dot.setAttribute("aria-label", fresh ? c.newPass : "");
  }
  if (tileSub) {
    if (!usable.length) tileSub.textContent = c.noneYet;
    else {
      const first = usable[0];
      const teacher = fieldValue(first, "teacherName");
      const dest = fieldValue(first, "destination");
      tileSub.textContent = dest ? `${teacher} · ${dest}` : (teacher || c.yourPasses);
    }
  }
  if (!(list && view === "mypasses")) return;
  if (!usable.length) {
    list.innerHTML = `${backBar()}${emptyNote(c.noStudentPassesTitle, c.noStudentPasses)}`;
    return;
  }
  window._passRecords = window._passRecords || {};
  list.innerHTML = backBar() + usable.map((record) => {
    const id = record.recordName || fieldValue(record, "recordName") || String(Math.random());
    window._passRecords[id] = record;
    return `<button type="button" class="action" style="margin-bottom:12px;max-width:560px;" data-action="openPass" data-pass-id="${escapeHtml(id)}">${passPaper(record, false)}</button>`;
  }).join("");
}
async function loadStudentPasses() {
  const c = t();
  const list = document.getElementById("view-mypasses");
  if (!canSeeOwnPasses()) return;
  if (window._studentPassUsable && window._studentPassUsable.length) paintStudentPasses(window._studentPassUsable);
  else if (list && view === "mypasses") list.innerHTML = `${backBar()}<p class="muted">${c.loadingShort}</p>`;
  if (!schoolToken()) {
    paintStudentPasses([]);
    return;
  }
  try { await ensureCloud(); } catch (_) {}
  try {
    const key = usableCode(profile.key);
    const profileName = await profileRecordName(key);
    const profiles = await restLookupExact([profileName, await webPassLinkName(key)].concat(await studentInboxNames(key)));
    // Passes sent to the student's ID number, plus any older ones that were locked with the web code.
    const ownProfile = profiles.find((record) => String(record.recordName || "") === profileName);
    // The key is in the profile on the school site, or (registered by staff) in this browser.
    const addressed = await addressedPassKeys((ownProfile ? await studentAddressAccess(ownProfile, key) : null) || localAddressAccess());
    // Inbox slots and pass links count only when staff made them (their record type shows that).
    const ids = [...new Set(profiles.filter((record) => record === ownProfile || String(record.recordType || "") === PASS_TYPE)
      .flatMap((record) => parsePassIDs(fieldValue(record, "passIDs")))
      .concat([...addressed.values()].map((entry) => entry.id)))];
    const packed = await fetchByNames(cloudDb(), ids.concat(ids.flatMap((id) => [revokedName(id), tombstoneName(id)]), [CLEARED]));
    const byName = new Map(packed.map((record) => [String(record.recordName || "").toLowerCase(), record]));
    window._revokedPassIDs = collectRevokedIDs(packed);
    const usable = ids.map((id) => byName.get(id.toLowerCase())).filter((record) => {
      if (!(record && (fieldValue(record, "studentName") || fieldValue(record, "teacherName")))) return false;
      if (String(record.recordType || "") !== PASS_TYPE) return false;
      if (isPassMarker(record) || passIsRevoked(record)) return false;
      return true;
    });
    for (const record of usable) {
      const entry = addressed.get(String(record.recordName || "").toLowerCase());
      if (entry) await revealAddressedPass(record, entry.keys);
    }
    await revealStudentPasses(usable.filter((record) => !record._sealKey), key);
    paintStudentPasses(usable);
    await applyPassIcons(usable);
    dropPassFieldCache();
    paintStudentPasses(usable);
  } catch (error) {
    if (list && view === "mypasses" && !(window._studentPassUsable && window._studentPassUsable.length)) {
      list.innerHTML = `${backBar()}<div class="card wide"><p class="error" role="alert" style="margin:0;">${t().loadFail}</p></div>`;
    }
  }
}

function openPass(id) {
  const record = window._passRecords && window._passRecords[id];
  if (!record) return;
  const c = t();
  const revoked = passIsRevoked(record);
  let extra = "";
  if (view === "passes" && canRevokePass()) {
    extra = revoked
      ? `<p class="muted" style="margin-top:12px;">${c.revokePassDone}</p>`
      : `<button class="ghost" type="button" data-action="askRevokePass" data-pass-id="${escapeHtml(id)}" style="width:100%;margin-top:12px;color:var(--danger);">${c.revokePass}</button>`;
  }
  if (view === "passes" && canClearPassLog()) {
    extra += `<button class="ghost stack danger" type="button" data-action="askDeletePass" data-pass-id="${escapeHtml(id)}">${c.deletePass}</button>`;
  }
  openSheet(`
    <div class="card-title"><button type="button" data-action="closeSheet">${c.close}</button></div>
    ${passPaper(record, true)}
    ${extra}`);
}

function newsHeading(record) {
  return lang === "es"
    ? (fieldValue(record, "titleES") || fieldValue(record, "titleEN"))
    : (fieldValue(record, "titleEN") || fieldValue(record, "titleES"));
}
function newsBody(record) {
  return lang === "es"
    ? (fieldValue(record, "subtitleES") || fieldValue(record, "subtitleEN"))
    : (fieldValue(record, "subtitleEN") || fieldValue(record, "subtitleES"));
}
function newsStamp(record) {
  const raw = record && record.fields && record.fields.postedAt && record.fields.postedAt.value;
  const value = typeof raw === "number" ? raw : Date.parse(fieldValue(record, "postedAt"));
  if (!value) return 0;
  return value;
}
