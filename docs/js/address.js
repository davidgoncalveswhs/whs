// The pass address: a student's ID number, used so a teacher can send a pass without ever seeing the
// student's WHS Web Code. The formats here must match WHSPassAddress.swift exactly; see that file for
// how the pieces fit together. Nothing in this file touches the page or the network.
const ADDR_MIN_ID = 4;
const ADDR_MAX_ID = 12;
const ADDR_CARD_ROLE = "address";
const ADDR_SCHOOL_KEY_NAME = "whs-address-key";
const ADDR_SCHOOL_KEY_KIND = "addrkey";
const ADDR_BLOCK_KIND = "addrblock";
// A key a staff member made for a student they registered, waiting to be picked up. See passes.js.
const ADDR_GRANT_KIND = "addrgrant";
const ADDR_SEALED_PREFIX = "whs4.";
const ADDR_TAG_SALT = new TextEncoder().encode("whs-addr-v1");
const ADDR_TAG_ROUNDS = 150000;
const ADDR_SEAL_SALT = new TextEncoder().encode("whs-ecies-v1");
const addrTagCache = new Map();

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
// The 32-character tag used in record names for this ID. Record names never contain the ID itself.
async function addrTag(rawID) {
  const id = addrCompactID(rawID);
  if (!addrValidID(id)) return "";
  if (addrTagCache.has(id)) return addrTagCache.get(id);
  const material = await crypto.subtle.importKey("raw", addrBytes(id), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: ADDR_TAG_SALT, iterations: ADDR_TAG_ROUNDS }, material, 128);
  const tag = Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (addrTagCache.size >= 8) addrTagCache.clear();
  addrTagCache.set(id, tag);
  return tag;
}
// The cache is keyed by the ID numbers a teacher typed, so it is emptied at sign-out.
function addrForgetTags() {
  addrTagCache.clear();
}
function addrCardRecordName(tag) {
  return addrIsTag(tag) ? "addr.v1." + tag : "";
}
// Where staff list the accounts whose registration of this ID an administrator removed.
function addrBlockRecordName(tag) {
  return addrIsTag(tag) ? "addrblock.v1." + tag : "";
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

function addrNameContext(tag) { return "whs-addr-name-v1|" + tag; }
function addrCardMessage(tag, enc, sig, name) {
  return ["whs-addr-card-v1", tag, enc, sig, name].join("|");
}
// The card a student published, or null when it is malformed, was signed for a different ID, or was altered.
async function addrReadCard(json, tag) {
  try {
    if (!addrIsTag(tag)) return null;
    const card = JSON.parse(String(json || ""));
    if (!card || card.v !== 1) return null;
    // The app's decoder needs all four to be text, and "name" to be there even when it is empty.
    if (["enc", "sig", "name", "s"].some((field) => typeof card[field] !== "string")) return null;
    const enc = addrFromBase64(card.enc);
    const signer = addrFromBase64(card.sig);
    if (!enc || enc.length !== 65 || !signer) return null;
    // 65 bytes aren't enough: it has to be a real P-256 point, or nothing could be encrypted to it.
    await crypto.subtle.importKey("raw", enc, { name: "ECDH", namedCurve: "P-256" }, false, []);
    if (!(await addrVerify(card.s, addrCardMessage(tag, card.enc, card.sig, card.name), signer))) return null;
    return { enc: card.enc, sig: card.sig, name: card.name, s: card.s, encryptionKey: enc };
  } catch (_) {
    return null;
  }
}
// A signed card for this ID, in the format WHSPassAddress.makeCard produces. "" on failure.
async function addrMakeCard(tag, encryptionPublic, signing, sealedName) {
  if (!addrIsTag(tag) || !encryptionPublic || encryptionPublic.length !== 65 || !signing) return "";
  const enc = addrToBase64(encryptionPublic);
  const sig = addrToBase64(signing.publicKey);
  const name = String(sealedName || "");
  const s = await addrSign(addrCardMessage(tag, enc, sig, name), signing.privateKey, signing.publicKey);
  if (!s) return "";
  const json = JSON.stringify({ v: 1, enc, sig, name, s });
  // Read back the way a teacher's device will read it, so a card that wouldn't be accepted is never published.
  return (await addrReadCard(json, tag)) ? json : "";
}
// Changes whenever the name, the ID or the school's key does, so the name is sealed again then.
async function addrNameStamp(name, tag, schoolEncryptionPublic) {
  const text = [String(name || ""), tag, addrToBase64(schoolEncryptionPublic)].join("|");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", addrBytes(text)));
  return Array.from(digest).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Ten characters from the same alphabet as a web code: each pass gets its own one-time key.
function addrNewPassKey() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const random = crypto.getRandomValues(new Uint8Array(10));
  let out = "";
  for (let i = 0; i < 10; i += 1) out += alphabet[random[i] % 32];
  return out;
}
function addrPassKeyContext(passID, tag) {
  return "whs-pass-key-v1|" + String(passID || "").toUpperCase() + "|" + tag;
}
function addrTicketMessage(passID, tag, sealedKey) {
  return ["whs-pass-ticket-v1", String(passID || "").toUpperCase(), tag, sealedKey].join("|");
}
// What a teacher leaves in the student's inbox: the pass's key, encrypted to the student and signed by the school.
async function addrMakeTicket(passID, tag, passKey, studentPublic, school) {
  if (!addrIsTag(tag) || !school) return null;
  const sealedKey = await addrSeal(addrBytes(passKey), studentPublic, addrPassKeyContext(passID, tag));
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
  const key = plain ? new TextDecoder().decode(plain) : "";
  return key.length === 10 ? key : "";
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
