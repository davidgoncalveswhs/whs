// WHS WebView: Audit log, clearing the pass log, and the web code.
// Files load in order (see index.html) and share one global scope.
// Staff activity log for school audits. Each entry is a WHSAuditLog record: what was done, which pass
// IDs, and from where. CloudKit stamps who created it and when. Entries hold no student names, and
// staff can't change or delete them (Create-only in CloudKit Dashboard).
const AUDIT_TYPE = "WHSAuditLog";
let lastAuditLogView = 0;
async function auditLog(action, passIDs, count) {
  try {
    if (!verifiedStaffRole() || !ckWebAuthToken()) return;
    if (action === "view_log") {
      if (Date.now() - lastAuditLogView < 10 * 60 * 1000) return;
      lastAuditLogView = Date.now();
    }
    const ids = (passIDs || []).map((id) => String(id || "").trim()).filter(Boolean);
    const actor = String((profile && (profile.displayName || profile.firstName)) || "").slice(0, 80);
    const happened = new Date().toISOString();
    const send = (late) => restModify({
      recordType: AUDIT_TYPE,
      recordName: "audit." + crypto.randomUUID(),
      fields: {
        action: { value: action },
        passIDs: { value: ids.slice(0, 60).join(",") },
        count: { value: Number.isFinite(count) ? count : ids.length },
        actor: { value: actor },
        platform: { value: late ? "web, sent late, happened " + happened : "web" }
      }
    }, "create");
    try {
      await send(false);
    } catch (_) {
      // One dropped connection shouldn't leave a hole in the log: try again shortly.
      await new Promise((resolve) => setTimeout(resolve, 4000));
      await send(true);
    }
  } catch (_) {}
}
// Audit log viewer (administrators only). Entries come straight from CloudKit with the admin's own
// Apple sign-in; anyone without the WHSAdmin role gets ACCESS_DENIED from CloudKit.
// Every value is escaped before display. The "who" line shows the Apple ID CloudKit recorded,
// because the typed staff name in an entry could be anything.
function renderAuditLog() {
  const c = t();
  const node = document.getElementById("view-audit");
  if (!node) return;
  // Laid out like the pass log: Back and Refresh together, then the search box, then the list.
  node.innerHTML = `<div class="toolbar"><button class="ghost" type="button" data-view="more">${escapeHtml(c.back)}</button><button class="ghost" type="button" data-action="auditRefresh">${escapeHtml(c.refresh)}</button></div>
    <input class="search" id="auditQuery" aria-label="${escapeHtml(c.auditSearch)}" placeholder="${escapeHtml(c.auditSearch)}" autocomplete="off" spellcheck="false">
    <p class="muted plan-foot" style="margin-bottom:14px;">${escapeHtml(c.auditIntro)}</p>
    <div id="auditList"><p class="muted">${escapeHtml(c.auditLoading)}</p></div>`;
  auditLog("view_audit");
  loadAuditLog(true);
}
async function loadAuditLog(reset) {
  if (!canSeeAuditLog() || window._auditBusy) return;
  const c = t();
  if (reset) { window._auditEntries = []; window._auditMarker = null; }
  if (!reset && !window._auditMarker) return;
  window._auditBusy = true;
  let message = "";
  try {
    if (!ckWebAuthToken()) throw Object.assign(new Error("APPLE"), { code: "APPLE" });
    const body = {
      query: { recordType: AUDIT_TYPE, sortBy: [{ systemFieldName: "createdTimestamp", ascending: false }] },
      resultsLimit: 100,
      desiredKeys: ["action", "passIDs", "count", "actor", "platform"]
    };
    if (window._auditMarker) body.continuationMarker = window._auditMarker;
    const response = await cloudFetch(restPublicUrl("records/query", false), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const payload = await response.json().catch(() => ({}));
    const code = String(payload.serverErrorCode || "");
    if (code) throw Object.assign(new Error(code), { code });
    (payload.records || []).forEach((record) => {
      if (!record || record.recordType !== AUDIT_TYPE) return;
      window._auditEntries.push({
        when: Number((record.created && record.created.timestamp) || 0),
        who: String((record.created && record.created.userRecordName) || ""),
        action: String(fieldValue(record, "action") || ""),
        passIDs: String(fieldValue(record, "passIDs") || ""),
        count: Number(fieldValue(record, "count") || 0),
        actor: String(fieldValue(record, "actor") || ""),
        platform: String(fieldValue(record, "platform") || "")
      });
    });
    window._auditMarker = payload.continuationMarker || null;
  } catch (error) {
    const code = String((error && error.code) || "");
    if (code === "APPLE" || /AUTHENTICATION/.test(code)) message = c.auditNeedApple;
    else if (/ACCESS_DENIED|PERMISSION/.test(code)) message = c.auditDenied;
    else if (/BAD_REQUEST/.test(code)) message = c.auditNeedIndex;
    else message = c.auditFail;
  } finally {
    window._auditBusy = false;
  }
  paintAuditLog(message);
}
function auditActionLabel(action) {
  const c = t();
  return ({
    view_log: c.auditViewLog,
    issue_pass: c.auditIssue,
    revoke_pass: c.auditRevoke,
    clear_log: c.auditClear,
    view_audit: c.auditViewAudit,
    delete_pass: c.auditDelete,
    remove_address: c.auditRemoveAddress,
    register_address: c.auditRegisterAddress,
    lift_address_block: c.auditLiftAddressBlock
  })[action] || action;
}
function paintAuditLog(message) {
  const c = t();
  const list = document.getElementById("auditList");
  if (!list || view !== "audit") return;
  if (message) {
    list.innerHTML = `<div class="card wide"><p class="error" style="margin:0;">${escapeHtml(message)}</p></div>`;
    return;
  }
  const q = String((document.getElementById("auditQuery") || {}).value || "").trim().toLowerCase();
  const entries = (window._auditEntries || []).filter((entry) => {
    if (!q) return true;
    return [auditActionLabel(entry.action), entry.actor, entry.who, entry.platform, entry.passIDs].join(" ").toLowerCase().includes(q);
  });
  if (!entries.length) {
    list.innerHTML = `<div class="card wide"><p class="muted" style="margin:0;">${escapeHtml(c.auditEmpty)}</p></div>`;
    return;
  }
  const rows = entries.map((entry) => {
    const when = entry.when ? new Date(entry.when).toLocaleString(lang === "es" ? "es-US" : "en-US", { dateStyle: "medium", timeStyle: "short" }) : "";
    const ids = entry.passIDs.split(",").map((id) => id.trim()).filter(Boolean);
    const shownIDs = ids.slice(0, 3).map((id) => id.slice(0, 8)).join(", ") + (ids.length > 3 ? ` +${ids.length - 3}` : "");
    const appleID = entry.who ? `${c.auditAppleID} …${entry.who.slice(-8)}` : "";
    return `<div class="card wide" style="padding:12px 16px;margin-top:8px;">
        <div style="display:flex;justify-content:space-between;gap:4px 12px;flex-wrap:wrap;">
          <b>${escapeHtml(auditActionLabel(entry.action))}</b>
          <span class="muted">${escapeHtml(when)}</span>
        </div>
        <div class="s">${escapeHtml(entry.actor || c.auditUnknown)}${appleID ? " · " + escapeHtml(appleID) : ""}${entry.platform ? " · " + escapeHtml(entry.platform) : ""}</div>
        ${entry.count ? `<div class="s">${escapeHtml(c.auditPasses)}: ${escapeHtml(String(entry.count))}${shownIDs ? " · " + escapeHtml(shownIDs) : ""}</div>` : ""}
      </div>`;
  }).join("");
  const more = window._auditMarker ? `<button class="ghost stack" type="button" data-action="auditMore">${escapeHtml(c.auditMore)}</button>` : "";
  list.innerHTML = rows + more;
}
async function revokePassRecord(id) {
  const unique = String(id || "").trim();
  if (!unique || unique === MANIFEST || unique === CLEARED) return;
  watchAppleSignIn();
  auditLog("revoke_pass", [unique]);
  const existing = (window._passRecords || {})[unique];
  const patch = {
    recordType: PASS_TYPE,
    recordName: unique,
    fields: { revoked: { value: 1 } }
  };
  if (existing && existing.recordChangeTag) patch.recordChangeTag = existing.recordChangeTag;
  try {
    await ckCreateRecords([patch]);
  } catch (error) {
    if (isAuthError(error) && !ckWebAuthToken()) throw Object.assign(new Error("APPLE"), { apple: true });
  }
  try {
    await restModify(patch, "forceUpdate");
  } catch (error) {
    if (isAuthError(error) && !ckWebAuthToken()) throw Object.assign(new Error("APPLE"), { apple: true });
  }
  if (!(await markPassesRevoked([unique]))) {
    throw Object.assign(new Error(ckWebAuthToken() ? "FAIL" : "APPLE"), { apple: !ckWebAuthToken() });
  }
}
async function handleRevokePass(id) {
  if (!canRevokePass()) return;
  try {
    await ensureCloud();
    watchAppleSignIn();
    if (!(await ensureSavedStaffSession())) throw Object.assign(new Error("APPLE"), { apple: true });
    await requireEnrolledStaff();
    await revokePassRecord(id);
    closeSheet();
    if (view === "passes") await loadPasses();
  } catch (error) {
    window._pendingRevokeId = id;
    const apple = (error && error.apple) || error.message === "APPLE" || isAuthError(error);
    showRevokePassError(apple ? "APPLE" : "FAIL");
  }
}
function setPassWipeError(message) {
  const err = document.getElementById("passWipeError");
  const ok = document.getElementById("passWipeOk");
  if (err) err.textContent = message || "";
  if (ok) ok.classList.toggle("hidden", !!message);
}
async function confirmClearPassLog() {
  if (!canClearPassLog()) return;
  const c = t();
  const typed = String((document.getElementById("passWipeCode") || {}).value || "").trim().toUpperCase();
  if (typed !== "CLEAR") {
    setPassWipeError(c.adminPassWipeBadCode);
    return;
  }
  setPassWipeError("");
  openSheet(`
    <div class="card-title"><b>${c.adminPassWipeConfirmTitle}</b><button type="button" data-action="closeSheet">${c.close}</button></div>
    <p>${c.adminPassWipeConfirmBody}</p>
    <p class="muted">${c.adminPassWipeBody}</p>
    <button class="primary" type="button" data-action="closeSheet">${c.adminPassWipeCancel}</button>
    <button class="ghost stack danger" type="button" data-action="clearPassLog">${c.adminPassWipeConfirm}</button>`);
}
function showWorkProgress(percent, title, step, detail, finished, closeAction) {
  const c = t();
  const pct = Math.max(0, Math.min(100, Math.round(percent || 0)));
  const action = closeAction || "closeSheet";
  const close = finished
    ? `<button type="button" data-action="${action}">${c.close}</button>`
    : `<span class="wipe-pct">${pct}%</span>`;
  openSheet(`
    <div class="card-title"><b>${title}</b>${close}</div>
    <p class="muted">${step || ""}</p>
    <div class="wipe-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div class="wipe-fill" style="width:${pct}%"></div></div>
    <p class="wipe-pct">${pct}%</p>
    ${detail ? `<p class="muted">${escapeHtml(detail)}</p>` : ""}
    ${finished ? `<button class="primary" type="button" data-action="${action}" style="width:100%;margin-top:8px;">${c.close}</button>` : ""}`);
}
function showPassWipeProgress(percent, step, detail, finished, failed) {
  const c = t();
  showWorkProgress(percent, finished ? (failed ? c.adminPassWipeFail : c.adminPassWipeDone) : c.adminPassWipeWorking, step, detail, finished, "finishPassWipe");
}
async function emptyPassManifest() {
  await storePassIndex(CAMPUS_LOG, MANIFEST, "manifest", [], false);
}
async function saveClearedPassIDs(ids) {
  const unique = [...new Set((ids || []).map((id) => String(id || "").trim()).filter(Boolean))];
  const existing = await readExact(CAMPUS_CLEARED) || await readExact(CLEARED);
  const merged = [...new Set(indexIDs(existing).concat(unique))];
  await storePassIndex(CAMPUS_CLEARED, CLEARED, "cleared", merged, true);
}
// Pass IDs from the staff copies of passes, newest first. This replaces the shared list every
// teacher used to edit, so teachers only create records and only admins change other people's.
// Needs Queryable "kind" and Sortable "createdTimestamp" indexes on WHSCampusLog. Only staff can
// read those records. Returns null when CloudKit can't run the query.
async function queryStaffPassIDs(maxCount) {
  if (!ckWebAuthToken()) return null;
  for (const sorted of [true, false]) {
    const ids = [];
    let marker = null;
    let ok = true;
    for (let page = 0; page < 200 && ids.length < maxCount; page += 1) {
      const query = {
        recordType: CAMPUS_TYPE,
        filterBy: [{ fieldName: "kind", comparator: "EQUALS", fieldValue: { value: "body" } }]
      };
      if (sorted) query.sortBy = [{ systemFieldName: "createdTimestamp", ascending: false }];
      const body = { query, resultsLimit: Math.min(200, maxCount - ids.length), desiredKeys: ["kind"] };
      if (marker) body.continuationMarker = marker;
      let payload = {};
      try {
        const response = await cloudFetch(restPublicUrl("records/query", false), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body)
        });
        payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.serverErrorCode) { ok = page > 0; break; }
      } catch (_) { ok = page > 0; break; }
      (payload.records || []).forEach((record) => {
        const name = String(record.recordName || "");
        if (name.indexOf("body.") === 0) ids.push(name.slice(5));
      });
      marker = payload.continuationMarker;
      if (!marker) break;
    }
    if (ok) return ids.slice(0, maxCount);
  }
  return null;
}
async function collectCampusPassIDs() {
  const names = new Set();
  ((await queryStaffPassIDs(20000)) || []).forEach((id) => names.add(id));
  try { indexIDs(await readExact(CAMPUS_ARCHIVE)).forEach((id) => names.add(id)); } catch (_) {}
  (window._passLogList || []).forEach((record) => {
    const id = passRecordName(record);
    if (id) names.add(id);
  });
  return [...names].filter((id) => {
    if (!id || id === MANIFEST || id === CLEARED || isGateRecordName(id)) return false;
    return true;
  });
}
// Clearing means deleting: remove each pass, its staff copy, and its images.
// Only the empty "revoked." markers stay, so student devices drop their copies.
async function deletePassData(ids, clearArchive) {
  const names = [];
  ids.forEach((id) => names.push(id, "body." + id, "seal." + id));
  for (let start = 0; start < ids.length; start += 180) {
    let heads = [];
    try { heads = await restLookupExact(ids.slice(start, start + 180).map((id) => "passimg." + id + ".0")); } catch (_) {}
    heads.forEach((record) => {
      const base = passRecordName(record).replace(/\.0$/, "");
      if (!base) return;
      const count = Math.min(Math.max(parseInt(fieldValue(record, "dates"), 10) || 1, 1), 200);
      for (let i = 0; i < count; i += 1) names.push(base + "." + i);
    });
  }
  if (clearArchive) names.push(CAMPUS_ARCHIVE);
  for (let start = 0; start < names.length; start += 40) {
    const ops = names.slice(start, start + 40).map((recordName) => ({ operationType: "forceDelete", record: { recordName } }));
    try { await restModifyOps(ops); } catch (_) {}
  }
}
async function handleClearPassLog() {
  if (!canClearPassLog() || window._passWipeBusy) return;
  const c = t();
  const typed = String((document.getElementById("passWipeCode") || {}).value || "").trim().toUpperCase();
  if (typed !== "CLEAR") {
    window._passWipeBusy = false;
    setPassWipeError(c.adminPassWipeBadCode);
    closeSheet();
    return;
  }
  window._passWipeBusy = true;
  let ids = [];
  try {
    showPassWipeProgress(4, c.adminPassWipeStepCollect, "", false, false);
    await ensureCloud();
    watchAppleSignIn();
    if (!(await ensureSavedStaffSession())) throw Object.assign(new Error("APPLE"), { apple: true });
    const role = await requireEnrolledStaff();
    if (role !== "administrator") throw Object.assign(new Error("FAIL"), { reason: "staff" });
    showPassWipeProgress(10, c.adminPassWipeStepCollect, "", false, false);
    ids = await collectCampusPassIDs();
    await auditLog("clear_log", ids, ids.length);
    if (ids.length) {
      showPassWipeProgress(18, c.adminPassWipeStepRevoke, `${c.adminPassWipeCount} 0 / ${ids.length}`, false, false);
      await markPassesRevoked(ids);
      const patches = ids.map((id) => ({
        recordType: PASS_TYPE,
        recordName: id,
        fields: { revoked: { value: 1 } }
      }));
      for (let i = 0; i < patches.length; i += 40) {
        const slice = patches.slice(i, i + 40);
        try {
          await restModifyOps(slice.map((record) => ({ operationType: "forceUpdate", record })));
        } catch (_) {
          for (const record of slice) {
            try { await revokePassRecord(record.recordName); } catch (_) {}
          }
        }
        const done = Math.min(ids.length, i + slice.length);
        const pct = 18 + Math.round((done / ids.length) * 62);
        showPassWipeProgress(pct, c.adminPassWipeStepRevoke, `${c.adminPassWipeCount} ${done} / ${ids.length}`, false, false);
      }
      showPassWipeProgress(84, c.adminPassWipeStepClear, `${c.adminPassWipeCount} ${ids.length} / ${ids.length}`, false, false);
      await saveClearedPassIDs(ids);
    }
    showPassWipeProgress(92, c.adminPassWipeStepEmpty, "", false, false);
    await emptyPassManifest();
    if (ids.length) await deletePassData(ids, true);
    window._passLogList = [];
    window._revokedPassIDs = new Set(ids.map((id) => id.toLowerCase()));
    window._clearedPassIDs = new Set(ids.map((id) => id.toLowerCase()));
    const ok = document.getElementById("passWipeOk");
    if (ok) {
      ok.textContent = c.adminPassWipeDone;
      ok.classList.remove("hidden");
    }
    setPassWipeError("");
    const code = document.getElementById("passWipeCode");
    if (code) code.value = "";
    window._passWipeProof = "";
    if (view === "passes") await loadPasses();
    window._passWipeBusy = false;
    showPassWipeProgress(100, c.adminPassWipeDone, "", true, false);
  } catch (error) {
    window._passWipeBusy = false;
    const apple = (error && error.apple) || error.message === "APPLE" || isAuthError(error);
    const message = apple ? c.adminPassWipeNeedApple : c.adminPassWipeFail;
    showPassWipeProgress(100, message, "", true, true);
    setPassWipeError(message);
  }
}
function finishPassWipe() {
  window._passWipeBusy = false;
  window._passWipeProof = "";
  closeSheet();
  if (view === "more") renderMore();
}
function finishIssuePass() {
  window._issuePassBusy = false;
  closeSheet();
}
async function allocateGuestStudentKey(person) {
  if (!schoolToken() || !ckWebAuthToken()) return "";
  try { await ensureCloud(); } catch (_) {}
  for (let i = 0; i < 8; i += 1) {
    const key = makeWebUnlockKey();
    const recordName = await profileRecordName(key);
    let existing = [];
    try { existing = await restLookup([recordName]); } catch (_) { existing = []; }
    if (existing.length) continue;
    const sealedGrade = await sealText(key, String(person.grade || ""), recordName, "gradeSeal");
    const sealedNames = await sealProfileNames(key, person.displayName || person.firstName || "Warrior", person.firstName || person.displayName || "", recordName);
    if (sealedNames.indexOf(SEAL_PREFIX) !== 0) return "";
    const fields = {
      nameSeal: { value: sealedNames },
      role: { value: "student" }
    };
    if (String(sealedGrade).indexOf(SEAL_PREFIX) === 0) fields.gradeSeal = { value: sealedGrade };
    try {
      await restModify({
        recordType: "WHSWebProfile",
        recordName,
        fields
      }, "create");
      return key;
    } catch (_) {}
  }
  return "";
}
async function ensureGuestStudentProfile() {
  if (!isGuestStudent() || hasWebKey()) return;
  const key = await allocateGuestStudentKey(profile || {});
  if (!key || !profile) return;
  profile.key = key;
  profile.guest = true;
  if (!profile.role || profile.role === "guest") profile.role = "student";
  await rememberProfileCode(key, profile.keyStored !== false);
}
function askResetWebCode() {
  const c = t();
  openSheet(`
    <div class="card-title"><b>${c.webCodeResetTitle}</b><button type="button" data-action="closeSheet">${c.close}</button></div>
    <p class="muted">${c.webCodeResetBody}</p>
    <p class="error" id="webCodeResetError" role="alert"></p>
    <button class="primary" type="button" data-action="closeSheet">${c.webCodeResetCancel}</button>
    <button class="ghost stack danger" type="button" data-action="confirmResetWebCode" id="confirmResetWebCode">${c.webCodeResetConfirm}</button>`);
}
// Gives a web-only student a new code: saves the profile under the new code, then deletes
// everything stored under the old one. (Students with the iPhone app reset it in the app.)
async function resetWebCode() {
  if (!isGuestStudent() || !hasWebKey() || window._webCodeResetBusy) return;
  const c = t();
  const err = document.getElementById("webCodeResetError");
  const button = document.getElementById("confirmResetWebCode");
  const old = { ...profile };
  if (old.cloudSaved && !ckWebAuthToken()) {
    if (err) err.textContent = c.webCodeResetNeedApple;
    return;
  }
  window._webCodeResetBusy = true;
  if (button) { button.disabled = true; button.textContent = c.webCodeResetWorking; }
  try {
    let next = "";
    if (ckWebAuthToken()) {
      next = await allocateGuestStudentKey({ displayName: old.displayName, firstName: old.firstName, grade: old.grade });
      if (!next) throw new Error("FAIL");
    } else {
      // Never saved to the school site, so the code only lives in this browser.
      do { next = makeWebUnlockKey(); } while (next === normalizeCode(old.key));
    }
    // A saved student ID moves to the new code with a new key. If it couldn't be moved, the
    // erase below takes its card down with the old profile.
    const moved = old.cloudSaved && ckWebAuthToken() ? await moveWebAddress(usableCode(old.key), next) : "none";
    window._webStudentID = null;
    // Sign-in was checked above, so this removes the old profile, passes, and seals.
    const erased = old.cloudSaved ? await eraseOwnedProfileRecords(old, moved === "moved") : true;
    if (erased !== true && erased !== "partial") {
      // Keep the old code; remove the new profile we just made so nothing is left behind.
      if (ckWebAuthToken()) await eraseOwnedProfileRecords({ key: next, cloudSaved: true }).catch(() => {});
      // That took the ID card down with it; the old profile must not go on naming a key for it.
      if (moved !== "none") await removeWebStudentID().catch(() => {});
      throw new Error("ERASE");
    }
    profile.key = next;
    profile.cloudSaved = !!ckWebAuthToken();
    forgetCodeKey(old.key);
    await rememberProfileCode(next, profile.keyStored !== false);
    dropPassFieldCache();
    window._studentPassUsable = [];
    closeSheet();
    renderMore();
    if (erased === "partial") {
      openSheet(`
        <div class="card-title"><b>${c.webCodeTitle}</b><button type="button" data-action="closeSheet">${c.close}</button></div>
        <p class="muted">${c.webCodeResetLeftBehind}</p>
        <button class="primary" type="button" data-action="closeSheet">${c.close}</button>`);
    }
  } catch (_) {
    if (err) err.textContent = c.webCodeResetFail;
    if (button) { button.disabled = false; button.textContent = c.webCodeResetConfirm; }
  } finally {
    window._webCodeResetBusy = false;
  }
}
// The code is a password, so it starts hidden each time the More tab opens. While hidden, the page
// holds only a blurred placeholder, never the real code.
const WEB_CODE_MASK = "XXXXX-XXXXX";
function webCodeValueHTML() {
  const shown = !!window._webCodeShown;
  const label = shown ? "" : ` aria-label="${escapeHtml(t().webCodeHiddenLabel)}"`;
  return `<div class="s web-code${shown ? "" : " is-hidden"}" id="webCodeValue"${label}>${shown ? escapeHtml(formatWebKey(profile.key)) : WEB_CODE_MASK}</div>`;
}
function setWebCodeShown(shown) {
  window._webCodeShown = !!shown;
  const value = document.getElementById("webCodeValue");
  if (value) value.outerHTML = webCodeValueHTML();
  const button = document.getElementById("toggleWebCode");
  if (button) button.textContent = shown ? t().webCodeHide : t().webCodeShow;
}
function guestWebCodeCard() {
  const c = t();
  if (!isGuestStudent() || !hasWebKey()) return "";
  // After the browser closes, only the locked device key is left, so the code can't be shown.
  const kept = !isKeyHandle(profile.key);
  return `<div class="card wide">
      <div class="t">${c.webCodeTitle}</div>
      ${profile.cloudSaved ? "" : `<p class="muted" id="localOnlyNote" style="margin:6px 0 10px;">${c.localOnlyProfile}</p>`}
      ${kept ? webCodeValueHTML() : `<p class="muted" style="margin:6px 0 10px;">${c.webCodeNotKept}</p>`}
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${kept ? `<button class="ghost" type="button" data-action="toggleWebCode" id="toggleWebCode" aria-controls="webCodeValue">${window._webCodeShown ? c.webCodeHide : c.webCodeShow}</button>
        <button class="ghost" type="button" data-action="copyWebCode" id="copyWebCode">${c.webCodeCopy}</button>` : ""}
        <button class="ghost" type="button" data-action="askResetWebCode" style="color:var(--danger);">${c.webCodeReset}</button>
      </div>
    </div>${guestStudentIDCard()}`;
}
// Students who don't use the iPhone app save their ID number here, so teachers can send passes
// to it. The number is never kept by this page: only whether one is saved.
function studentIDStateText(state) {
  const c = t();
  if (state === "registered") return c.studentIdRegistered;
  if (state === "unknown") return c.studentIdUnknown;
  return state === "none" ? c.studentIdNone : "";
}
// Without Apple sign-in a student can't save to the school database, so a staff member registers
// the ID for them using the one-time setup code shown here (see claimAddressGrant in passes.js).
const SETUP_CODE_MINUTES = 15;
function currentSetupCode(fresh) {
  const now = Date.now();
  const kept = window._addrSetup;
  if (!fresh && kept && kept.key === profile.key && now - kept.at < SETUP_CODE_MINUTES * 60 * 1000) return kept.code;
  window._addrSetup = { code: makeWebUnlockKey(), key: profile.key, at: now };
  return window._addrSetup.code;
}
function staffHelpStudentIDCard(known) {
  const c = t();
  const registered = known === "registered";
  const code = registered ? "" : currentSetupCode(false);
  setTimeout(watchSetupCode, 0);
  return `<div class="card wide" id="studentIdSetup">
      <div class="t">${c.studentIdTitle}</div>
      <p class="muted" style="margin:6px 0 10px;">${registered ? c.studentIdRegistered : c.studentIdStaffBody}</p>
      ${profile && profile.keyStored === false ? `<p class="muted" id="studentIdNotKept" style="margin:0 0 10px;color:var(--danger);">${c.studentIdNotKept}</p>` : ""}
      ${registered ? "" : `${qrSVG(qrSetupText(code), c.studentIdQrLabel)}
      <div class="s web-code" id="setupCodeValue" style="margin:0 0 6px;">${escapeHtml(formatWebKey(code))}</div>
      <p class="muted" id="setupCodeState" role="status" style="margin:0 0 4px;">${c.studentIdWaiting}</p>
      <p class="muted" id="setupCodeLeft" style="margin:0 0 10px;"></p>`}
      <p class="error" id="studentIdError" role="alert"></p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${registered
          ? `<button class="ghost" type="button" data-action="newSetupCode">${c.studentIdRegisterAgain}</button>`
          : `<button class="ghost" type="button" data-action="checkSetupCode" id="checkSetupCode">${c.studentIdCheckNow}</button>
        <button class="ghost" type="button" data-action="newSetupCode">${c.studentIdNewCode}</button>`}
      </div>
    </div>`;
}
// Looks for the staff member's answer every few seconds while the code is on screen.
async function checkSetupCode(manual) {
  const setup = window._addrSetup;
  const line = document.getElementById("setupCodeState");
  if (!setup || !profile || setup.key !== profile.key || !line || window._setupCodeBusy) return;
  const c = t();
  if (Date.now() - setup.at >= SETUP_CODE_MINUTES * 60 * 1000) {
    line.textContent = c.studentIdCodeExpired;
    return;
  }
  window._setupCodeBusy = true;
  let result = "unavailable";
  try { result = await claimAddressGrant(setup.code); } catch (_) { result = "unavailable"; }
  window._setupCodeBusy = false;
  if (!profile || window._addrSetup !== setup) return;
  if (result === "claimed") {
    window._addrSetup = null;
    window._webStudentID = { key: profile.key, state: "registered" };
    window._studentPassUsable = [];
    if (view === "more") renderMore();
    return;
  }
  if (document.getElementById("setupCodeState") === line) {
    line.textContent = result === "unavailable" ? c.studentIdUnknown : (manual ? c.studentIdNotYet : c.studentIdWaiting);
  }
}
function paintSetupCodeLeft() {
  const node = document.getElementById("setupCodeLeft");
  const setup = window._addrSetup;
  if (!node || !setup) return;
  const left = SETUP_CODE_MINUTES * 60 * 1000 - (Date.now() - setup.at);
  node.textContent = left > 0 ? t().studentIdCodeLeft(Math.max(1, Math.ceil(left / 60000))) : "";
}
function watchSetupCode() {
  clearInterval(window._setupCodeTimer);
  if (!document.getElementById("setupCodeState")) return;
  window._setupCodeTimer = setInterval(() => {
    if (!document.getElementById("setupCodeState") || !window._addrSetup) { clearInterval(window._setupCodeTimer); return; }
    paintSetupCodeLeft();
    if (!document.hidden) checkSetupCode(false);
  }, 3000);
  paintSetupCodeLeft();
}
function newSetupCode() {
  if (!profile || !isGuestStudent()) return;
  // Asking again gives up the key staff left in this browser: the new registration replaces it.
  forgetLocalAddress();
  window._webStudentID = { key: profile.key, state: "none" };
  currentSetupCode(true);
  if (view === "more") renderMore();
}
function guestStudentIDCard() {
  const c = t();
  if (!isGuestStudent() || !hasWebKey()) return "";
  // Signed in with Apple and saved on the school site: the student registers the ID themself.
  // Otherwise (no Apple Account needed) a staff member does it with the setup code.
  const selfServe = !!ckWebAuthToken() && !!profile.cloudSaved && !localAddressAccess();
  if (!selfServe) {
    const kept = localAddressAccess() ? "registered" : "none";
    if (kept === "registered") setTimeout(paintStudentIDState, 0);
    return staffHelpStudentIDCard(kept);
  }
  const known = window._webStudentID && window._webStudentID.key === profile.key ? window._webStudentID.state : "";
  setTimeout(paintStudentIDState, 0);
  return `<div class="card wide">
      <div class="t">${c.studentIdTitle}</div>
      <p class="muted" style="margin:6px 0 10px;">${c.studentIdBody}</p>
      <p class="muted" id="studentIdState" role="status" style="margin:0 0 10px;">${escapeHtml(studentIDStateText(known))}</p>
      <input id="studentIdInput" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="24"
        placeholder="${escapeHtml(c.studentIdPlaceholder)}" aria-label="${escapeHtml(c.studentIdPlaceholder)}" style="width:100%;margin-bottom:8px;">
      <p class="error" id="studentIdError" role="alert"></p>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="primary" type="button" data-action="saveStudentId" id="saveStudentId">${c.studentIdSave}</button>
        <button class="ghost" type="button" data-action="removeStudentId" id="removeStudentId" style="color:var(--danger);"${known === "registered" ? "" : " hidden"}>${c.studentIdRemove}</button>
      </div>
    </div>`;
}
function showStudentIDState(state) {
  if (profile) window._webStudentID = { key: profile.key, state };
  const line = document.getElementById("studentIdState");
  if (line) line.textContent = studentIDStateText(state);
  const remove = document.getElementById("removeStudentId");
  if (remove) remove.hidden = state !== "registered";
}
async function paintStudentIDState() {
  if (!profile || window._studentIdBusy) return;
  const key = profile.key;
  if (document.getElementById("studentIdSetup")) {
    // Registered by staff: if an administrator has since removed it, go back to showing a code.
    const had = !!localAddressAccess();
    await webStudentIDState();
    if (profile && profile.key === key && had && !localAddressAccess() && view === "more") renderMore();
    return;
  }
  if (!document.getElementById("studentIdState")) return;
  const state = await webStudentIDState();
  if (profile && profile.key === key && !window._studentIdBusy) showStudentIDState(state);
}
// The staff form on the Issue a Pass screen.
function renderRegister() {
  if (!canIssuePass()) return;
  const c = t();
  document.getElementById("view-register").innerHTML = `<div class="dash">
    <div class="toolbar"><button class="ghost" type="button" data-view="more">${c.back}</button><button class="ghost" type="button" data-go="issuepass">${c.issuePass}</button></div>
    ${staffRegisterCard()}
    ${canManageAddresses() ? adminIdCard() : ""}
  </div>`;
  cleanUpAddressGrants(false);
}
function staffRegisterCard() {
  const c = t();
  return `<div class="card wide">
      <p class="muted" style="margin:0 0 12px;">${c.staffRegBody}</p>
      <label class="sheet-field"><span>${c.staffRegID}</span><input id="regStudentID" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="24"></label>
      <label class="sheet-field"><span>${c.staffRegName}</span><input id="regStudentName" autocomplete="off" spellcheck="false" maxlength="80"></label>
      <label class="sheet-field"><span>${c.staffRegCode}</span><input id="regSetupCode" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="14" placeholder="XXXXX-XXXXX"></label>
      <p class="error" id="staffRegError" role="alert"></p>
      <button class="primary" type="button" data-action="staffRegisterId" id="staffRegisterId">${c.staffRegButton}</button>
      <div id="staffRegNext"></div>
    </div>`;
}
// Administrators only (CloudKit enforces it too): look up an ID number, remove a registration made
// by the wrong person, and let removed accounts register again. The app does the same under Student IDs.
function canManageAddresses() {
  return verifiedStaffRole() === "administrator";
}
function adminIdCard() {
  const c = t();
  return `<div class="card wide">
      <b>${c.adminIdTitle}</b>
      <p class="muted" style="margin:6px 0 12px;">${c.adminIdBody}</p>
      <label class="sheet-field"><span>${c.staffRegID}</span><input id="adminLookupID" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="24"></label>
      <button class="ghost" type="button" data-action="adminIdLookup" id="adminIdLookupBtn" style="width:100%;">${c.adminIdCheck}</button>
      <div id="adminIdResult" aria-live="polite"></div>
      <p class="error" id="adminIdError" role="alert"></p>
    </div>`;
}
function adminIdNote(text, good) {
  const err = document.getElementById("adminIdError");
  if (err) { err.className = good ? "ok" : "error"; err.textContent = text || ""; }
}
// What the lookup found, with the buttons that act on it.
function paintAdminId(found, count) {
  const c = t();
  const node = document.getElementById("adminIdResult");
  if (!node) return;
  const lines = [];
  let remove = "";
  if (found.state === "found") {
    lines.push(found.name ? c.issuePassConfirmName.replace("{name}", () => found.name) : c.issuePassConfirmNoName);
    if (found.registeredAt) {
      const day = new Date(found.registeredAt).toLocaleDateString(lang === "es" ? "es-US" : "en-US", { month: "short", day: "numeric", year: "numeric" });
      lines.push(c.issuePassRegisteredOn.replace("{date}", () => day));
    }
    if (found.staffMade) lines.push(c.adminIdStaffMade);
    if (found.otherClaims > 0) lines.push(c.adminIdOthers(found.otherClaims));
    remove = `<button class="ghost stack danger" type="button" data-action="adminRemoveAddress" id="adminRemoveBtn">${c.adminIdRemove}</button>`;
  } else if (found.state === "missing") {
    lines.push(c.adminIdMissing);
  } else {
    lines.push(c.adminIdLookupFail);
  }
  let lift = "";
  if (count > 0) {
    lines.push(c.adminIdBlocked(count));
    lift = `<button class="ghost stack" type="button" data-action="liftAddressBlock" id="liftBlockBtn">${c.liftBlockButton(count)}</button>`;
  }
  node.innerHTML = `<div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--line,#ddd);">${lines.map((line) => `<p class="muted" style="margin:0 0 6px;">${escapeHtml(line)}</p>`).join("")}${remove}${lift}</div>`;
}
// Runs one administrator step with the Apple sign-in in place. `work` returns the message to show.
async function adminIdStep(buttonId, work) {
  if (window._adminIdBusy || !canManageAddresses()) return;
  const c = t();
  const button = document.getElementById(buttonId);
  const label = button ? button.textContent : "";
  // Opened now, while this is still the click, in case Apple has to be asked again.
  const renewWindow = window._appleReady && !window._appleNeedsRenew ? null : window.open("", "whsAppleRenew", "width=640,height=720");
  window._adminIdBusy = true;
  if (button) { button.disabled = true; button.textContent = c.studentIdWorking; }
  adminIdNote("", false);
  let note = { text: c.adminIdLookupFail, good: false };
  try {
    await ensureCloud();
    note = (await ensureSavedStaffSession(renewWindow)) ? await work() : { text: c.staffRegNeedApple, good: false };
  } catch (_) { note = { text: c.adminIdLookupFail, good: false }; }
  window._adminIdBusy = false;
  const still = document.getElementById(buttonId);
  if (still) { still.disabled = false; still.textContent = label; }
  adminIdNote(note.text, note.good);
}
async function adminIdLookupAction() {
  const c = t();
  const input = document.getElementById("adminLookupID");
  const id = String((input && input.value) || "").trim();
  const result = document.getElementById("adminIdResult");
  if (result) result.innerHTML = "";
  window._adminIdFound = null;
  if (!addrValidID(id)) {
    adminIdNote(c.studentIdInvalid, false);
    return;
  }
  await adminIdStep("adminIdLookupBtn", async () => {
    // Read now, not from a list a few minutes old: this decides whose card is removed.
    window._addrDirectory = null;
    const found = await lookupPassAddress(id);
    const count = await addressBlockCount(id);
    if (count === null && found.state !== "found") return { text: c.adminIdLookupFail, good: false };
    window._adminIdFound = { id, found, count: count || 0 };
    paintAdminId(found, count || 0);
    return { text: "", good: true };
  });
}
async function adminRemoveAddressAction() {
  const c = t();
  const kept = window._adminIdFound;
  if (!kept || kept.found.state !== "found") return;
  if (!(await askSheet(c.adminIdRemoveConfirm(kept.found.name), c.adminIdRemoveBody, c.adminIdRemove))) return;
  await adminIdStep("adminRemoveBtn", async () => {
    const done = await adminRemoveAddress(kept.found.tag, kept.id);
    if (done.state !== "removed") {
      return { text: { needsApple: c.staffRegNeedApple, notAdmin: c.adminIdNotAdmin }[done.state] || c.adminIdRemoveFail, good: false };
    }
    window._adminIdFound = null;
    const result = document.getElementById("adminIdResult");
    if (result) result.innerHTML = "";
    return { text: done.blocked ? c.adminIdRemovedBlocked : c.adminIdRemoved, good: true };
  });
}
async function liftAddressBlockAction() {
  const c = t();
  const kept = window._adminIdFound;
  if (!kept || !kept.count) return;
  if (!(await askSheet(c.liftBlockConfirmTitle, c.liftBlockConfirm(kept.count), c.liftBlockButton(kept.count)))) return;
  await adminIdStep("liftBlockBtn", async () => {
    const state = await liftAddressBlock(kept.id);
    if (state !== "lifted" && state !== "none") {
      return { text: { needsApple: c.staffRegNeedApple, notAdmin: c.adminIdNotAdmin }[state] || c.liftBlockFail, good: false };
    }
    window._adminIdFound = null;
    const result = document.getElementById("adminIdResult");
    if (result) result.innerHTML = "";
    return { text: state === "lifted" ? c.liftBlockDone : c.liftBlockNone, good: true };
  });
}
async function staffRegisterAction() {
  if (window._staffRegBusy || !canIssuePass()) return;
  const c = t();
  const value = (id) => String((document.getElementById(id) || {}).value || "").trim();
  const err = document.getElementById("staffRegError");
  const button = document.getElementById("staffRegisterId");
  const show = (text, good) => { if (err) { err.className = good ? "ok" : "error"; err.textContent = text; } };
  if (!addrValidID(value("regStudentID")) || !value("regStudentName") || normalizeCode(value("regSetupCode")).length !== 10) {
    show(c.staffRegNeedFields, false);
    return;
  }
  // A wrong name can't be corrected later without the student and a new code, so it is read back.
  if (!(await askSheet(c.staffRegConfirmTitle, c.staffRegConfirm(value("regStudentID"), addrCleanName(value("regStudentName"))), c.staffRegButton))) return;
  // Opened now, while this is still the click, in case Apple has to be asked again.
  const renewWindow = window._appleReady && !window._appleNeedsRenew ? null : window.open("", "whsAppleRenew", "width=640,height=720");
  window._staffRegBusy = true;
  if (button) { button.disabled = true; button.textContent = c.studentIdWorking; }
  show("", false);
  const next = document.getElementById("staffRegNext");
  if (next) next.innerHTML = "";
  const entered = { id: value("regStudentID"), name: value("regStudentName") };
  let result = { state: "unavailable" };
  try {
    await ensureCloud();
    result = (await ensureSavedStaffSession(renewWindow))
      ? await staffRegisterStudentID(value("regStudentID"), value("regStudentName"), value("regSetupCode"))
      : { state: "needsApple" };
  } catch (_) { result = { state: "unavailable" }; }
  window._staffRegBusy = false;
  if (button) { button.disabled = false; button.textContent = c.staffRegButton; }
  const done = result.state === "registered";
  if (done) ["regStudentID", "regStudentName", "regSetupCode"].forEach((id) => { const node = document.getElementById(id); if (node) node.value = ""; });
  // The usual next step: a pass for the student just registered, with their details filled in.
  if (done && document.getElementById("staffRegNext")) {
    window._passPrefill = entered;
    document.getElementById("staffRegNext").innerHTML = `<button class="ghost" type="button" data-go="issuepass" id="staffRegSendPass" style="width:100%;margin-top:10px;">${escapeHtml(c.staffRegSendPass(entered.name))}</button>`;
  } else {
    window._passPrefill = null;
  }
  show({
    registered: c.staffRegDone, invalid: c.staffRegNeedFields, taken: c.staffRegTaken, blocked: c.staffRegBlocked,
    needsApple: c.staffRegNeedApple, notStaff: c.staffRegNotStaff, noKeys: c.staffRegNoKeys
  }[result.state] || c.staffRegFail, done);
}
async function studentIDAction(remove) {
  if (window._studentIdBusy || !profile) return;
  const c = t();
  const err = document.getElementById("studentIdError");
  const input = document.getElementById("studentIdInput");
  const button = document.getElementById(remove ? "removeStudentId" : "saveStudentId");
  const key = profile.key;
  if (err) { err.className = "error"; err.textContent = ""; }
  if (!remove && !addrValidID(input && input.value)) {
    if (err) err.textContent = c.studentIdInvalid;
    return;
  }
  window._studentIdBusy = true;
  const label = button ? button.textContent : "";
  if (button) { button.disabled = true; button.textContent = c.studentIdWorking; }
  let result = "unavailable";
  try {
    result = remove ? await removeWebStudentID() : await registerWebStudentID(input.value);
  } catch (_) { result = "unavailable"; }
  window._studentIdBusy = false;
  if (button) { button.disabled = false; button.textContent = label; }
  // Signed out, or the code changed, while this was running: nothing here is theirs to update.
  if (!profile || profile.key !== key) return;
  const done = result === "registered" || result === "removed";
  if (done) {
    showStudentIDState(result === "registered" ? "registered" : "none");
    if (input) input.value = "";
    window._studentPassUsable = [];
  }
  const message = {
    registered: c.studentIdSaved, removed: c.studentIdRemoved, invalid: c.studentIdInvalid,
    needsApple: c.studentIdNeedApple, localOnly: c.studentIdLocalOnly
  }[result] || (remove ? c.studentIdRemoveFail : c.studentIdUnavailable);
  if (err) { err.className = done ? "muted" : "error"; err.textContent = message; }
}
async function fetchByNames(db, names) {
  try {
    const looked = await restLookupDetailed(names, false);
    if (looked.complete || looked.records.length) return looked.records;
  } catch (_) {}
  const unique = [...new Set(names.filter(Boolean).flatMap(lookupNames))];
  if (!unique.length) return [];
  const found = [];
  const remember = (record) => {
    if (!usableRecord(record)) return;
    const id = record.recordName || "";
    if (id && found.some((item) => item.recordName === id)) return;
    found.push(record);
  };
  if (db && typeof db.fetchRecord === "function") {
    for (const name of unique) {
      try { recordsFrom(await db.fetchRecord(name)).forEach(remember); } catch (_) {}
    }
    if (found.length) return found;
  }
  if (db && typeof db.fetchRecords === "function") {
    const attempts = [unique, unique.map((recordName) => ({ recordName })), { records: unique.map((recordName) => ({ recordName })) }];
    for (const argument of attempts) {
      try { recordsFrom(await db.fetchRecords(argument)).forEach(remember); } catch (_) {}
      if (found.length) return found;
    }
  }
  return found;
}

function showGate() {
  const inProfile = signedIn();
  gate.classList.toggle("hidden", inProfile);
  gate.toggleAttribute("hidden", inProfile);
  if (!inProfile) showPairStep();
  applyChrome();
}

function applyChrome() {
  const c = t();
  const name = profile ? profile.displayName : "";
  // Home greets the person; every other screen is titled with its own name, as in the app.
  const screenTitles = {
    news: c.newsFeed, lunch: c.lunchMenu, contacts: c.contacts, more: c.more, posts: c.postsNav,
    passes: c.openPasses, audit: c.auditTitle, issuepass: c.issuePass, register: c.staffRegTitle, dates: c.importantDates, gpa: c.gpaEstimator, credits: c.creditTracker, capstone: c.capstonePlanner, nextyear: c.nextYearSchedule, locker: c.lockerAndDevice, myagenda: c.myAgenda, planning: c.morePlanning, mypasses: c.passesTile,
    swipe: c.swipe, classes: c.classes, class: ((typeof classById === "function" && classById(window._classID)) || {}).subject || c.classes, study: (typeof window._studyTitle === "function" ? window._studyTitle() : window._studyTitle) || c.classes
  };
  const screenTitle = (signedIn() && screenTitles[view]) || "";
  hello.textContent = screenTitle || greeting(name);
  hello.parentElement.parentElement.classList.toggle("inner", !!screenTitle);
  document.title = screenTitle ? screenTitle + " · WHS" : "WHS";
  dateLine.textContent = new Date().toLocaleDateString(lang === "es" ? "es" : "en", {
    weekday: "long", month: "long", day: "numeric"
  });
  applyAvatar(window._profilePhoto || "");
  const roleText = roleLabel();
  const gradeText = profile && profile.grade ? `${c.grade} ${profile.grade}` : "";
  roleLine.textContent = [roleText, gradeText].filter(Boolean).join(" · ");
  roleLine.classList.toggle("hidden", !roleText);
  if (window._gateStep === "guest") {
    gateTitle.textContent = c.guestStepTitle;
    gateBody.textContent = c.guestBody;
  } else if (window._gateStep === "apple") {
    gateTitle.textContent = c.appleStepTitle;
    gateBody.textContent = c.appleStepBody;
  } else {
    gateTitle.textContent = c.welcome;
    gateBody.textContent = c.gateBody;
  }
  codeLabel.textContent = c.codeLabel;
  document.getElementById("sharedComputerLabel").textContent = c.sharedComputer;
  document.getElementById("sharedComputerHint").textContent = c.sharedComputerHint;
  ["keepSignedInLabel", "guestKeepLabel"].forEach((id) => {
    const node = document.getElementById(id);
    if (node) node.textContent = c.keepSignedIn;
  });
  const keepHint = document.getElementById("guestKeepHint");
  if (keepHint) keepHint.textContent = c.keepSignedInHint;
  const nameLabel = document.getElementById("nameLabel");
  const gradeLabel = document.getElementById("gradeLabel");
  const rolePickLabel = document.getElementById("rolePickLabel");
  const roleOptStudent = document.getElementById("roleOptStudent");
  const roleOptTeacher = document.getElementById("roleOptTeacher");
  const roleOptAdmin = document.getElementById("roleOptAdmin");
  if (nameLabel) nameLabel.textContent = c.nameLabel;
  if (gradeLabel) gradeLabel.textContent = c.gradeLabel;
  if (rolePickLabel) rolePickLabel.textContent = c.role;
  if (roleOptStudent) roleOptStudent.textContent = c.roleStudent;
  if (roleOptTeacher) roleOptTeacher.textContent = c.roleTeacher;
  if (roleOptAdmin) roleOptAdmin.textContent = c.admin;
  syncGuestRoleFields();
  const guestFinish = document.getElementById("guestFinish");
  document.documentElement.lang = lang;
  const gateLang = document.getElementById("gateLang");
  if (gateLang) gateLang.innerHTML = languagePicker();
  const gateBack = document.getElementById("gateBack");
  if (gateBack) {
    gateBack.textContent = c.back;
    gateBack.classList.toggle("hidden", window._gateStep !== "guest" && window._gateStep !== "apple");
  }
  enterSite.textContent = c.enter;
  const skip = document.getElementById("skipSite");
  if (skip) skip.textContent = c.skip;
  const guestTitle = document.getElementById("guestTitle");
  const guestBody = document.getElementById("guestBody");
  if (guestTitle) guestTitle.textContent = c.guestTitle;
  if (guestBody) guestBody.textContent = c.guestBody;
  document.getElementById("bell").innerHTML = icons.bell;
  document.getElementById("bell").setAttribute("aria-label", c.newsFeed);
  document.getElementById("me").setAttribute("aria-label", c.more);
  const booksIco = '<span class="tab-glyph tone" style="--glyph:url(./books-vertical.png)"></span>';
  const contactsIco = '<span class="tab-glyph tone" style="--glyph:url(./person-crop-rectangle-stack.png)"></span>';
  const tabItems = [["home", icons.house, c.home]];
  if (isPairedStudent() || isGuestStudent()) tabItems.push(["classes", booksIco, c.classes]);
  if (canPostNews()) tabItems.push(["posts", icons.mega, c.postsNav]);
  tabItems.push(["contacts", contactsIco, c.contacts], ["more", icons.more, c.more]);
  tabs.classList.toggle("with-classes", tabItems.length > 3);
  // A screen opened from a tab keeps that tab lit, so it is always clear where Back leads.
  const tabHome = {
    class: "classes", study: "classes", gpa: "classes",
    news: "home", lunch: "home", swipe: "home", mypasses: "home",
    passes: "more", issuepass: "more", register: "more", audit: "more", dates: "more",
    planning: "home", credits: "home", capstone: "home", nextyear: "home", locker: "home", myagenda: "home"
  };
  // Screens that open from more than one place light the tab they were opened from.
  const planTab = cameFrom("planning", "home");
  ["planning", "credits", "capstone", "nextyear", "locker", "myagenda"].forEach((id) => { tabHome[id] = planTab; });
  const datesFrom = cameFrom("dates", "more");
  tabHome.dates = datesFrom === "myagenda" ? planTab : datesFrom;
  tabHome.passes = cameFrom("passes", "more");
  const tabOn = (id) => (tabHome[view] || view) === id;
  tabs.innerHTML = `<button type="button" class="web-mark" data-go="home"><img src="./app-icon-192.png" alt=""><span>WHS WebView</span></button>` + tabItems.map(([id, ico, label]) => `<button type="button" data-view="${id}" class="${tabOn(id) ? "on" : ""}"${tabOn(id) ? ' aria-current="page"' : ""}><span class="ico">${ico}</span>${label}</button>`).join("");
}

// Where Back leads from a screen that can be opened from more than one place.
const BACK_CHOICES = { planning: ["home", "more"], dates: ["more", "myagenda", "home"], passes: ["home", "more"] };
function cameFrom(id, fallback) {
  const from = (window._cameFrom || {})[id];
  return (BACK_CHOICES[id] || []).includes(from) ? from : fallback;
}
function show(id) {
  const before = view;
  if (BACK_CHOICES[id] && BACK_CHOICES[id].includes(before)) {
    window._cameFrom = Object.assign({}, window._cameFrom, { [id]: before });
  }
  view = id;
  // A different screen starts at its top.
  if (before !== id && typeof window.scrollTo === "function") { try { window.scrollTo(0, 0); } catch (_) {} }
  if (id !== "study") document.body.classList.remove("ql-open");
  closeSheet();
  ["home", "news", "lunch", "contacts", "more", "posts", "passes", "audit", "issuepass", "register", "dates", "gpa", "planning", "credits", "capstone", "nextyear", "locker", "myagenda", "mypasses", "swipe", "classes", "class", "study"].forEach((name) => {
    const node = document.getElementById("view-" + name);
    if (node) node.classList.toggle("hidden", name !== id);
  });
  applyChrome();
  if (profile && profile.key) loadProfilePhoto();
  if (id === "home") {
    renderHome();
    loadNewsFeed();
    if (isPairedStudent()) {
      loadSwipeCard();
      loadStudentPasses();
      loadStudy();
    } else if (isGuestStudent()) {
      loadSwipeCard();
      loadStudy();
      if (!hasWebKey()) {
        ensureGuestStudentProfile().then(() => {
          if (view === "home") {
            renderHome();
            loadSwipeCard();
            loadStudentPasses();
            loadStudy();
          }
          if (view === "more") renderMore();
        });
      } else if (canSeeOwnPasses()) {
        loadStudentPasses();
      }
    } else if (canSeeOwnPasses()) {
      loadStudentPasses();
    }
  }
  if (id === "swipe") loadSwipeCard();
  if (id === "mypasses") loadStudentPasses();
  if (id === "classes" || id === "class") loadStudy();
  if (id === "study") renderStudy();
  if (id === "news") loadNews();
  if (id === "lunch") renderLunch();
  if (id === "contacts") renderStaff(document.getElementById("staffQuery") ? document.getElementById("staffQuery").value : "");
  if (id === "more") {
    window._webCodeShown = false;
    renderMore();
  }
  if (id === "posts") {
    if (!canPostNews()) {
      show("home");
      return;
    }
    renderPosts();
    loadNewsFeed();
  }
  if (id === "audit") {
    if (!canSeeAuditLog()) {
      show("more");
      return;
    }
    renderAuditLog();
  }
  if (id === "passes") {
    if (!showPassMenu()) {
      show("home");
      return;
    }
    if (!canSeePassLog()) {
      const node = document.getElementById("view-passes");
      node.innerHTML = `${backBar(cameFrom("passes", "more"))}<div class="card wide"><p class="muted" style="margin:0;">${t().appleStepBody}</p></div>`;
      syncStaffRoleFromCloud().then(() => {
        if (view !== "passes") return;
        if (canSeePassLog()) loadPasses();
        else showAppleStep();
      }).catch(() => { if (view === "passes") showAppleStep(); });
      return;
    }
    loadPasses();
  }
  if (id === "issuepass") {
    if (!canIssuePass()) {
      show("home");
      return;
    }
    renderIssuePass();
  }
  if (id === "register") {
    if (!canIssuePass()) {
      show("home");
      return;
    }
    renderRegister();
  }
  if (id === "dates") renderDates();
  paintPlanNotice();
  if (PLAN_VIEWS.includes(id) || id === PLAN_HUB) {
    if (!canSeePlan()) {
      show("home");
      return;
    }
    renderPlan();
    loadStudy();
  }
  if (id === "gpa") {
    if (!canUseGpa()) {
      show("home");
      return;
    }
    renderGpa();
    loadStudy();
  }
}
