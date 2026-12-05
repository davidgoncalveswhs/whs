// The pass address: a student's ID number, used so a teacher can send a pass without ever seeing the
// student's WHS Web Code. The formats here must match WHSPassAddress.swift exactly; see that file for
// how the pieces fit together. Nothing in this file touches the page or the network.
const ADDR_MIN_ID = 4;
const ADDR_MAX_ID = 12;
const ADDR_CARD_ROLE = "address";
const ADDR_SCHOOL_KEY_NAME = "whs-address-key";
const ADDR_SCHOOL_KEY_KIND = "addrkey";
const ADDR_BLOCK_KIND = "addrblock";
const ADDR_BLOCKS_NAME = "whs-address-blocks";
// How many card slots there are. Staff read every slot to find a student. Must match
// WHSPassAddress.slotCount.
const ADDR_SLOTS = 1500;
// A key a staff member made for a student they registered, waiting to be picked up. See passes.js.
const ADDR_GRANT_KIND = "addrgrant";
const ADDR_SEALED_PREFIX = "whs4.";
const ADDR_SEAL_SALT = new TextEncoder().encode("whs-ecies-v1");

function addrBytes(text) { return new TextEncoder().encode(String(text)); }
function addrToBase64(bytes) {
  let binary = "";
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < view.length; i += 1) binary += String.fromCharCode(view[i]);
  return btoa(binary);
}
// Strict on purpose: standard alphabet, padded, no spaces or line breaks. The app's decoder refuses
// anything else, so the website must too or the two could disagree about the same card or ticket.
function addrFromBase64(text) {
  try {
    const raw = String(text || "");
    if (raw.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) return null;
    const binary = atob(raw);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch (_) {
    return null;
  }
}
function addrBase64Url(bytes) {
  return addrToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function addrFromBase64Url(text) {
  const padded = String(text || "").replace(/-/g, "+").replace(/_/g, "/");
  return addrFromBase64(padded + "=".repeat((4 - (padded.length % 4)) % 4));
}
function addrJoin(...parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  parts.forEach((part) => { out.set(part, at); at += part.length; });
  return out;
}

// Digits and unaccented letters only, upper case.
function addrCompactID(raw) {
  return String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
function addrValidID(raw) {
  const id = addrCompactID(raw);
  return id.length >= ADDR_MIN_ID && id.length <= ADDR_MAX_ID;
}
function addrIsTag(value) {
  return /^[0-9a-f]{32}$/.test(String(value || ""));
}
// A new random tag. The tag names a student's inbox slots and is signed into their card; it has
// nothing to do with their ID number, so record names say nothing about who registered.
function addrNewTag() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16))).map((b) => b.toString(16).padStart(2, "0")).join("");
}
// The slot a tag's card is kept in: its first eight digits modulo the slot count. Two tags can
// share a slot; whoever registers picks a tag whose slot is free. -1 for a bad tag.
function addrSlot(tag) {
  return addrIsTag(tag) ? parseInt(tag.slice(0, 8), 16) % ADDR_SLOTS : -1;
}
function addrCardRecordName(tag) {
  const slot = addrSlot(tag);
  return slot < 0 ? "" : "addr.v2." + slot;
}
// Every card slot's record name. Staff read them all and open the ID sealed inside each card.
function addrAllCardRecordNames() {
  const names = [];
  for (let i = 0; i < ADDR_SLOTS; i += 1) names.push("addr.v2." + i);
  return names;
}
function addrInboxNames(tag) {
  if (!addrIsTag(tag)) return [];
  const names = [];
  for (let i = 0; i < 160; i += 1) names.push("inbox.v3." + tag + "." + i);
  return names;
}

// Keys travel as raw bytes: a 32-byte private number and a 65-byte public point (0x04, x, y).
function addrPrivateJwk(privateBytes, publicBytes) {
  if (!privateBytes || privateBytes.length !== 32 || !publicBytes || publicBytes.length !== 65 || publicBytes[0] !== 4) return null;
  return {
    kty: "EC", crv: "P-256", ext: true,
    d: addrBase64Url(privateBytes),
    x: addrBase64Url(publicBytes.slice(1, 33)),
    y: addrBase64Url(publicBytes.slice(33, 65))
  };
}
// A private key ready to use. Raw bytes are imported so they can't be read back out of the browser;
// a key that was already imported is used as it is. Null when the bytes aren't a P-256 key pair.
async function addrPrivateKey(privateBytes, publicBytes, signing) {
  if (typeof CryptoKey !== "undefined" && privateBytes instanceof CryptoKey) return privateBytes;
  const jwk = addrPrivateJwk(privateBytes, publicBytes);
  if (!jwk) return null;
  return crypto.subtle.importKey("jwk", jwk,
    signing ? { name: "ECDSA", namedCurve: "P-256" } : { name: "ECDH", namedCurve: "P-256" }, false, signing ? ["sign"] : ["deriveBits"]);
}
async function addrNewKeyPair(signing) {
  const algorithm = signing ? { name: "ECDSA", namedCurve: "P-256" } : { name: "ECDH", namedCurve: "P-256" };
  const pair = await crypto.subtle.generateKey(algorithm, true, signing ? ["sign", "verify"] : ["deriveBits"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return {
    privateKey: addrFromBase64Url(jwk.d),
    publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
  };
}
async function addrSealKey(privateKey, publicKey, senderPublic, recipientPublic) {
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
  const material = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: ADDR_SEAL_SALT, info: addrJoin(senderPublic, recipientPublic) },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
// Encrypts for the holder of the recipient's private key. `context` is authenticated, so a sealed
// value can't be moved to another pass or address. Returns "" on failure, never the plain text.
async function addrSeal(plainBytes, recipientPublic, context) {
  try {
    if (!plainBytes || !plainBytes.length) return "";
    const theirs = await crypto.subtle.importKey("raw", recipientPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const mine = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const minePublic = new Uint8Array(await crypto.subtle.exportKey("raw", mine.publicKey));
    const key = await addrSealKey(mine.privateKey, theirs, minePublic, recipientPublic);
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: addrBytes(context) }, key, plainBytes));
    return ADDR_SEALED_PREFIX + addrToBase64(addrJoin(minePublic, nonce, sealed));
  } catch (_) {
    return "";
  }
}
// The plain bytes, or null when it can't be opened with this key and context. The private key is
// raw bytes or an imported key (see addrPrivateKey).
async function addrOpen(sealed, privateBytes, publicBytes, context) {
  try {
    const text = String(sealed || "");
    if (text.indexOf(ADDR_SEALED_PREFIX) !== 0) return null;
    const blob = addrFromBase64(text.slice(ADDR_SEALED_PREFIX.length));
    if (!blob || blob.length <= 65 + 12 + 16) return null;
    const mine = await addrPrivateKey(privateBytes, publicBytes, false);
    if (!mine) return null;
    const senderPublic = blob.slice(0, 65);
    const sender = await crypto.subtle.importKey("raw", senderPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const key = await addrSealKey(mine, sender, senderPublic, publicBytes);
    return new Uint8Array(await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: blob.slice(65, 77), additionalData: addrBytes(context) }, key, blob.slice(77)));
  } catch (_) {
    return null;
  }
}
// ECDSA P-256 with SHA-256; the signature is 64 bytes (r then s), base64.
async function addrSign(message, privateBytes, publicBytes) {
  try {
    const key = await addrPrivateKey(privateBytes, publicBytes, true);
    if (!key) return "";
    return addrToBase64(new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, addrBytes(message))));
  } catch (_) {
    return "";
  }
}
async function addrVerify(signature, message, publicBytes) {
  try {
    const raw = addrFromBase64(signature);
    if (!raw || raw.length !== 64 || !publicBytes || publicBytes.length !== 65) return false;
    const key = await crypto.subtle.importKey("raw", publicBytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, raw, addrBytes(message));
  } catch (_) {
    return false;
  }
}

// Names are typed by whoever registered the ID, so line breaks and invisible or text-direction
// characters are taken out before a name is sealed or shown.
function addrCleanName(text) {
  return String(text || "").replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim().slice(0, 80);
}
function addrWhoContext(tag) { return "whs-addr-who-v2|" + tag; }
// What is sealed into a card: the ID, a line break, the name, a line break, then spaces up to a
// fixed length, so the size of a card doesn't give away how long the name is. Null for a bad ID.
function addrWhoPlain(rawID, name) {
  const id = addrCompactID(rawID);
  if (!addrValidID(id)) return null;
  const text = addrBytes(id + "\n" + addrCleanName(name) + "\n");
  const out = new Uint8Array(Math.max(128, Math.ceil(text.length / 64) * 64)).fill(0x20);
  out.set(text, 0);
  return out;
}
function addrReadWho(plainBytes) {
  let text = "";
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(plainBytes); } catch (_) { return null; }
  const first = text.indexOf("\n");
  const second = first < 0 ? -1 : text.indexOf("\n", first + 1);
  if (second < 0) return null;
  const id = text.slice(0, first);
  if (!addrValidID(id) || id !== addrCompactID(id)) return null;
  return { id, name: addrCleanName(text.slice(first + 1, second)) };
}
// "" on failure.
async function addrSealWho(rawID, name, tag, schoolEncryptionPublic) {
  const plain = addrIsTag(tag) ? addrWhoPlain(rawID, name) : null;
  return plain ? addrSeal(plain, schoolEncryptionPublic, addrWhoContext(tag)) : "";
}
// { id, name } from a card, for staff. Null when it is empty or doesn't open with the school's key.
async function addrOpenWho(sealed, tag, school) {
  if (!sealed || !school) return null;
  const plain = await addrOpen(sealed, school.encryption.privateKey, school.encryption.publicKey, addrWhoContext(tag));
  return plain ? addrReadWho(plain) : null;
}
function addrCardMessage(tag, enc, sig, who) {
  return ["whs-addr-card-v2", tag, enc, sig, who].join("|");
}
// The card someone published, or null when it is malformed, carries a different tag, or was altered.
// With no tag given, any tag is accepted (the caller checks the slot; see addrReadSlotCard).
async function addrReadCard(json, tag) {
  try {
    if (tag !== undefined && !addrIsTag(tag)) return null;
    const card = JSON.parse(String(json || ""));
    if (!card || card.v !== 2) return null;
    // The app's decoder needs all five to be text, and "who" to be there even when it is empty.
    if (["t", "enc", "sig", "who", "s"].some((field) => typeof card[field] !== "string")) return null;
    if (!addrIsTag(card.t) || (tag !== undefined && card.t !== tag)) return null;
    const enc = addrFromBase64(card.enc);
    const signer = addrFromBase64(card.sig);
    if (!enc || enc.length !== 65 || !signer) return null;
    // 65 bytes aren't enough: it has to be a real P-256 point, or nothing could be encrypted to it.
    await crypto.subtle.importKey("raw", enc, { name: "ECDH", namedCurve: "P-256" }, false, []);
    if (!(await addrVerify(card.s, addrCardMessage(card.t, card.enc, card.sig, card.who), signer))) return null;
    return { t: card.t, enc: card.enc, sig: card.sig, who: card.who, s: card.s, encryptionKey: enc };
  } catch (_) {
    return null;
  }
}
// The card in a slot, whatever its tag. Null when it sits in a slot its tag doesn't belong to.
async function addrReadSlotCard(json, recordName) {
  const card = await addrReadCard(json);
  return card && addrCardRecordName(card.t) === recordName ? card : null;
}
// A signed card for this tag, in the format WHSPassAddress.makeCard produces. "" on failure.
async function addrMakeCard(tag, encryptionPublic, signing, sealedWho) {
  if (!addrIsTag(tag) || !encryptionPublic || encryptionPublic.length !== 65 || !signing) return "";
  const enc = addrToBase64(encryptionPublic);
  const sig = addrToBase64(signing.publicKey);
  const who = String(sealedWho || "");
  const s = await addrSign(addrCardMessage(tag, enc, sig, who), signing.privateKey, signing.publicKey);
  if (!s) return "";
  const json = JSON.stringify({ v: 2, t: tag, enc, sig, who, s });
  // Read back the way a teacher's device will read it, so a card that wouldn't be accepted is never published.
  return (await addrReadCard(json, tag)) ? json : "";
}
// Changes whenever the name, the ID or the school's key does, so they are sealed again then.
async function addrWhoStamp(rawID, name, tag, schoolEncryptionPublic) {
  const text = [addrCompactID(rawID), addrCleanName(name), tag, addrToBase64(schoolEncryptionPublic)].join("|");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", addrBytes(text)));
  return Array.from(digest).map((b) => b.toString(16).padStart(2, "0")).join("");
}
// The block list: [{ u: account, i: ID }]. Anything malformed blocks nobody.
function addrBlocksFrom(json) {
  try {
    const list = JSON.parse(String(json || ""));
    if (!Array.isArray(list)) return [];
    return list.filter((item) => item && typeof item.u === "string" && item.u && typeof item.i === "string"
      && addrValidID(item.i) && item.i === addrCompactID(item.i)).map((item) => ({ u: item.u, i: item.i }));
  } catch (_) {
    return [];
  }
}
function addrBlockedUsers(rawID, blocks) {
  const id = addrCompactID(rawID);
  return (blocks || []).filter((item) => item.i === id).map((item) => item.u);
}
// Picks the card passes go to when several claim one ID number: [{ tag, creator, createdAt }].
// The account that claimed the ID first owns it; that account's newest card is the one used, so a
// student who moves to a new phone isn't stuck with the old phone's card. Accounts an administrator
// blocked from this ID don't count. Same rule as WHSPassAddress.winner. Null when nobody claims it.
function addrWinner(claims, blockedUsers) {
  const blocked = new Set(blockedUsers || []);
  const owners = new Map();
  (claims || []).filter((claim) => !blocked.has(claim.creator)).forEach((claim, index) => {
    // A card with no known creator stands alone.
    const key = claim.creator ? claim.creator : "?" + index;
    const owner = owners.get(key) || { first: claim.createdAt, newest: claim };
    if (claim.createdAt < owner.first) owner.first = claim.createdAt;
    if (claim.createdAt > owner.newest.createdAt || (claim.createdAt === owner.newest.createdAt && claim.tag > owner.newest.tag)) owner.newest = claim;
    owners.set(key, owner);
  });
  let best = null;
  owners.forEach((owner) => {
    if (!best || owner.first < best.first || (owner.first === best.first && owner.newest.tag < best.newest.tag)) best = owner;
  });
  return best ? { claim: best.newest, others: owners.size - 1 } : null;
}

// Each pass gets its own random 256-bit key (see newPassKey in cloud.js).
function addrNewPassKey() {
  return newPassKey();
}
function addrPassKeyContext(passID, tag) {
  return "whs-pass-key-v1|" + String(passID || "").toUpperCase() + "|" + tag;
}
function addrTicketMessage(passID, tag, sealedKey) {
  return ["whs-pass-ticket-v1", String(passID || "").toUpperCase(), tag, sealedKey].join("|");
}
// What a teacher leaves in the student's inbox: the pass's key, encrypted to the student and signed by the school.
async function addrMakeTicket(passID, tag, passKey, studentPublic, school) {
  const keyBytes = passKeyBytes(passKey);
  if (!addrIsTag(tag) || !school || !keyBytes) return null;
  const sealedKey = await addrSeal(keyBytes, studentPublic, addrPassKeyContext(passID, tag));
  if (!sealedKey) return null;
  const message = addrTicketMessage(passID, tag, sealedKey);
  const signature = await addrSign(message, school.signing.privateKey, school.signing.publicKey);
  // Checked the way the student's device will check it, so a ticket that wouldn't be accepted is never sent.
  if (!signature || !(await addrVerify(signature, message, school.signing.publicKey))) return null;
  return { sealedKey, signature };
}
// The pass's one-time key, or "" unless the ticket was signed by the school and opens with this student's key.
async function addrOpenTicket(ticket, passID, tag, studentPrivate, studentPublic, schoolSigningPublic) {
  if (!ticket || !addrIsTag(tag)) return "";
  if (!(await addrVerify(ticket.signature, addrTicketMessage(passID, tag, ticket.sealedKey), schoolSigningPublic))) return "";
  const plain = await addrOpen(ticket.sealedKey, studentPrivate, studentPublic, addrPassKeyContext(passID, tag));
  if (!plain) return "";
  if (plain.length === 32) return passKeyFromBytes(plain);
  // Tickets made before passes had 256-bit keys carry a ten-character key instead.
  let key = "";
  try { key = new TextDecoder().decode(plain); } catch (_) { key = ""; }
  return READS_UNBOUND_SEALS && key.length === 10 && normalizeCode(key) === key ? key : "";
}

// The school's two key pairs. The private halves are stored encrypted with the staff key.
async function addrNewSchoolKeys() {
  return { encryption: await addrNewKeyPair(false), signing: await addrNewKeyPair(true) };
}
function addrSchoolSecretsJSON(school) {
  return JSON.stringify({ enc: addrToBase64(school.encryption.privateKey), sig: addrToBase64(school.signing.privateKey) });
}
// Rebuilds the key pairs and checks each private key really belongs to the public key everyone else sees.
// The private halves come back as imported keys the page can use but not read, not as raw bytes.
async function addrSchoolKeysFrom(secretsJSON, encryptionPublic, signingPublic) {
  try {
    const secrets = JSON.parse(String(secretsJSON || ""));
    if (!secrets || typeof secrets.enc !== "string" || typeof secrets.sig !== "string") return null;
    if (!encryptionPublic || !signingPublic) return null;
    const enc = await addrPrivateKey(addrFromBase64(secrets.enc), encryptionPublic, false);
    const sig = await addrPrivateKey(addrFromBase64(secrets.sig), signingPublic, true);
    if (!enc || !sig) return null;
    const school = {
      encryption: { privateKey: enc, publicKey: encryptionPublic },
      signing: { privateKey: sig, publicKey: signingPublic }
    };
    const probe = "whs-address-key-check";
    const signature = await addrSign(probe, sig, signingPublic);
    if (!signature || !(await addrVerify(signature, probe, signingPublic))) return null;
    const sealed = await addrSeal(addrBytes(probe), encryptionPublic, probe);
    const opened = sealed ? await addrOpen(sealed, enc, encryptionPublic, probe) : null;
    if (!opened || new TextDecoder().decode(opened) !== probe) return null;
    return school;
  } catch (_) {
    return null;
  }
}
