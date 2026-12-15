// WHS WebView: Profile, roles, and Apple sign-in.
// Files load in order (see index.html) and share one global scope.
// The language someone picked here; otherwise the browser's, when that is Spanish.
function startingLanguage() {
  let picked = "";
  try { picked = localStorage.getItem("whsAdminLang") || ""; } catch (_) {}
  if (picked === "en" || picked === "es") return picked;
  const wanted = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || ""]);
  return String(wanted[0] || "").toLowerCase().indexOf("es") === 0 ? "es" : "en";
}
let lang = startingLanguage();
function setLanguage(next) {
  if (next !== "en" && next !== "es") return;
  lang = next;
  try { localStorage.setItem("whsAdminLang", lang); } catch (_) {}
  document.documentElement.lang = lang;
  applyChrome();
  if (view) show(view);
}
function languagePicker() {
  const one = (code, label) => `<button type="button" data-lang="${code}" lang="${code}" aria-pressed="${lang === code}" class="${lang === code ? "on" : ""}">${label}</button>`;
  return `<div class="lang-pick" role="group" aria-label="${escapeHtml(t().language)}">${one("en", "English")}${one("es", "Español")}</div>`;
}
let view = "home";
let configured = false;
let staff = [];
// The WHS Web Code is a password, so the browser never saves it. It saves a locked device key instead:
// the AES key made from the code (kept in IndexedDB where scripts can use it but can't read it out)
// and its record tag. While this browser session lasts, profile.key is the code itself so Show and
// Copy code work; after the browser closes it's "whsk:<tag>", which unlocks the same records.
const DEVICE_KEY_PREFIX = "whsk:";
const SESSION_CODE = "whsSessionCode";
const deviceKeys = new Map();
// Goes up at every sign-out. Async work (key derivation, encryption, storage) checks it before saving
// anything, so a save that was still running can't bring a signed-out profile or key back.
let profileSession = 0;
function sameSession(ticket) {
  return ticket === profileSession;
}
function isKeyHandle(value) {
  return /^whsk:[0-9a-f]{32}$/.test(String(value || ""));
}
// A typed code (normalized) or a saved device key, ready for deriveCodeKeys.
function usableCode(value) {
  return isKeyHandle(value) ? String(value) : normalizeCode(value);
}
function isUsableCode(value) {
  const code = usableCode(value);
  return isKeyHandle(code) || code.length === 10;
}
function openKeyStore() {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open("whs-device-keys", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("keys");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch (_) { resolve(null); }
  });
}
async function keyStoreDo(mode, work) {
  const db = await openKeyStore();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction("keys", mode);
      const request = work(tx.objectStore("keys"));
      tx.oncomplete = () => { db.close(); resolve(request ? request.result : true); };
      tx.onerror = () => { db.close(); resolve(null); };
      tx.onabort = () => { db.close(); resolve(null); };
    } catch (_) { db.close(); resolve(null); }
  });
}
async function deviceKeyFor(handle) {
  const ticket = profileSession;
  const tag = String(handle || "").slice(DEVICE_KEY_PREFIX.length);
  if (deviceKeys.has(tag)) return deviceKeys.get(tag);
  const key = await keyStoreDo("readonly", (store) => store.get(tag));
  if (!key || typeof key !== "object" || !key.type || !sameSession(ticket)) return null;
  const found = { key, tag };
  deviceKeys.set(tag, found);
  return found;
}
// Keeps only this one key on the device. True when it was saved for later visits.
async function saveDeviceKey(tag, key) {
  const ok = await keyStoreDo("readwrite", (store) => { store.clear(); store.put(key, tag); return null; });
  return ok === true;
}
async function clearDeviceKeys() {
  deviceKeys.clear();
  await keyStoreDo("readwrite", (store) => { store.clear(); return null; });
}
// Fields that stay readable before the device key unlocks the rest (no names, grades, or photos).
const PROFILE_SHELL_FIELDS = ["key", "role", "guest", "cloudSaved", "seenAt", "appleUser"];
// A device key that hasn't been used for this long is dropped; the student signs in again.
const DEVICE_KEY_IDLE_DAYS = 180;
let profileWrites = Promise.resolve();
async function profileSealKey() {
  if (!profile || !profile.key) return null;
  const derived = await deriveCodeKeys(profile.key);
  return derived ? derived.key : null;
}
// Saves the profile without the code. A student's name, grade, classes, and photos are locked with
// the device key. With no saved device key (the student didn't choose to stay signed in) it only
// lasts this browser session.
function storeProfile() {
  // A profile that hasn't been unlocked yet is never saved, so its locked details can't be lost.
  if (!profile || profile.sealed) return;
  const snapshot = { ...profile };
  const ticket = profileSession;
  profileWrites = profileWrites.then(() => writeProfile(snapshot, ticket)).catch(() => {});
  return profileWrites;
}
async function writeProfile(current, ticket) {
  if (!sameSession(ticket)) return;
  const saved = { ...current };
  delete saved.keyHandle;
  delete saved.keyStored;
  if (saved.key && !isKeyHandle(saved.key)) {
    if (!current.keyHandle) return;
    saved.key = current.keyHandle;
  }
  let text = JSON.stringify(saved);
  if (saved.key) {
    const derived = await deriveCodeKeys(current.key);
    if (!derived || !sameSession(ticket)) return;
    const shell = {};
    const rest = {};
    Object.keys(saved).forEach((name) => { (PROFILE_SHELL_FIELDS.includes(name) ? shell : rest)[name] = saved[name]; });
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, derived.key, new TextEncoder().encode(JSON.stringify(rest))));
    const blob = new Uint8Array(iv.length + cipher.length);
    blob.set(iv, 0);
    blob.set(cipher, iv.length);
    shell.sealed = "whs1." + bytesToBase64(blob);
    text = JSON.stringify(shell);
  }
  // Signed out while this was being prepared: save nothing.
  if (!sameSession(ticket)) return;
  try {
    if (!saved.key || current.keyStored !== false) {
      localStorage.setItem("whsWebProfile", text);
      sessionStorage.removeItem("whsWebProfileSession");
    } else {
      sessionStorage.setItem("whsWebProfileSession", text);
      localStorage.removeItem("whsWebProfile");
    }
  } catch (_) {}
}
// Opens the locked part of a saved profile. False when the device key is missing, expired, or wrong.
async function unlockStoredProfile() {
  if (!profile || !profile.sealed) return true;
  const sealed = String(profile.sealed);
  delete profile.sealed;
  try {
    const key = await profileSealKey();
    if (!key || sealed.indexOf("whs1.") !== 0) return false;
    const blob = base64ToBytes(sealed.slice(5));
    const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: blob.slice(0, 12) }, key, blob.slice(12));
    const rest = JSON.parse(new TextDecoder().decode(clear));
    Object.keys(rest || {}).forEach((name) => {
      if (!PROFILE_SHELL_FIELDS.includes(name)) profile[name] = rest[name];
    });
    return true;
  } catch (_) {
    return false;
  }
}
// Keep the choice for this tab, including reloads. Never remove another user's stored plan.
function sharedStudentComputer() {
  return document.getElementById("sharedComputer")?.checked === true;
}
function updateSharedChoice() {
  const shared = sharedStudentComputer();
  try { sessionStorage.setItem("whsSharedComputer", shared ? "1" : "0"); } catch (_) {}
  for (const id of ["keepSignedIn", "guestKeepSignedIn"]) {
    const box = document.getElementById(id);
    if (!box) continue;
    if (shared) box.checked = false;
    box.disabled = shared;
  }
}
const sharedChoice = document.getElementById("sharedComputer");
if (sharedChoice) {
  try { sharedChoice.checked = sessionStorage.getItem("whsSharedComputer") === "1"; } catch (_) {}
  sharedChoice.addEventListener("change", updateSharedChoice);
  updateSharedChoice();
}
function wantsToStaySignedIn(id) {
  const box = document.getElementById(id);
  return !sharedStudentComputer() && !!box?.checked;
}
// Call after the student types or gets a code. Saves the device key only if they chose to stay
// signed in, keeps the code for this session only, then saves the profile.
async function rememberProfileCode(code, keep = true) {
  const ticket = profileSession;
  const derived = await deriveCodeKeys(code);
  if (!derived || !profile || !sameSession(ticket)) return false;
  deviceKeys.set(derived.tag, derived);
  const stored = keep ? await saveDeviceKey(derived.tag, derived.key) : (await clearDeviceKeys(), false);
  if (!sameSession(ticket)) {
    // Signed out while the key was being saved: take it back out.
    await clearDeviceKeys();
    return false;
  }
  try { sessionStorage.setItem(SESSION_CODE, JSON.stringify({ tag: derived.tag, code: normalizeCode(code) })); } catch (_) {}
  profile.keyHandle = DEVICE_KEY_PREFIX + derived.tag;
  profile.keyStored = stored;
  profile.seenAt = Date.now();
  await storeProfile();
  return stored;
}
let profile = null;
try {
  const lasting = localStorage.getItem("whsWebProfile");
  profile = JSON.parse(lasting || sessionStorage.getItem("whsWebProfileSession") || "null");
  if (profile && typeof profile === "object" && !lasting) profile.keyStored = false;
} catch (_) { profile = null; }
if (profile && typeof profile === "object") {
  delete profile.staffProof;
  delete profile.staffEnrolled;
  // Drop a device key that hasn't been used in a long time.
  const idleDays = (Date.now() - Number(profile.seenAt || Date.now())) / 86400000;
  if (isKeyHandle(profile.key) && idleDays > DEVICE_KEY_IDLE_DAYS) profile.expired = true;
  if (isKeyHandle(profile.key)) {
    profile.keyHandle = profile.key;
    try {
      const session = JSON.parse(sessionStorage.getItem(SESSION_CODE) || "null");
      if (session && DEVICE_KEY_PREFIX + session.tag === profile.key && normalizeCode(session.code).length === 10) {
        profile.key = normalizeCode(session.code);
      }
    } catch (_) {}
  }
}
let lunchReady = false;
// Calls to the CloudKit API give up after 25 seconds instead of leaving the page waiting on a stalled
// connection; callers already show an error and let the student try again.
const CLOUD_TIMEOUT_MS = 25000;
function cloudFetch(url, init) {
  if (typeof AbortController !== "function") return window.fetch(url, init);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLOUD_TIMEOUT_MS);
  return window.fetch(url, { ...(init || {}), signal: controller.signal }).finally(() => clearTimeout(timer));
}
let deferredInstall = null;
function normalizeRole(value) {
  const raw = String(value || "").toLowerCase().trim();
  if (raw === "administrator" || raw === "admin") return "administrator";
  if (raw === "teacher") return "teacher";
  if (raw === "parent") return "parent";
  if (raw === "student") return "student";
  if (raw === "guest") return "guest";
  return "";
}
function currentRole() { return normalizeRole(profile && profile.role); }
function isGuest() {
  if (!profile) return false;
  if (profile.guest) return true;
  if (currentRole() === "guest") return true;
  return !String(profile.key || "").trim();
}
function hasWebKey() {
  return !!profile && isUsableCode(profile.key);
}
function isPairedStudent() {
  return currentRole() === "student" && hasWebKey() && !isGuest();
}
function isGuestStudent() {
  if (!isGuest()) return false;
  const role = currentRole();
  return role === "student" || role === "guest" || role === "";
}
function canSeeOwnPasses() {
  return hasWebKey() && (isPairedStudent() || isGuestStudent());
}
function formatWebKey(value) {
  const compact = normalizeCode(value);
  if (compact.length === 10) return compact.slice(0, 5) + "-" + compact.slice(5);
  return compact;
}
function makeWebUnlockKey() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  let key = "";
  for (let i = 0; i < bytes.length; i += 1) key += alphabet[bytes[i] % alphabet.length];
  return key;
}
function isStandaloneApp() {
  return window.matchMedia("(display-mode: standalone)").matches
    || window.matchMedia("(display-mode: window-controls-overlay)").matches
    || window.navigator.standalone === true;
}
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstall = event;
});
window.addEventListener("appinstalled", () => {
  deferredInstall = null;
  closeSheet();
  if (view === "more") renderMore();
});
function guestHomeCard() {
  const c = t();
  if (isStandaloneApp()) {
    return `<div class="card wide"><div class="t">${c.addHomeOnDevice}</div><div class="s">${c.addHomeOnDeviceSub}</div></div>`;
  }
  return `<button class="card action" type="button" data-action="addHome"><div class="t">${c.addHome}</div><div class="s">${c.addHomeSub}</div></button>`;
}
function showAddHome() {
  const c = t();
  const install = deferredInstall
    ? `<button class="primary" type="button" data-action="installHome" style="width:100%;margin-top:12px;">${c.addHomeInstall}</button>`
    : "";
  openSheet(`
    <div class="card-title"><b>${c.addHomeTitle}</b><button type="button" data-action="closeSheet">${c.close}</button></div>
    <ul class="home-steps">
      <li>${c.addHomeIPhone}</li>
      <li>${c.addHomeAndroid}</li>
      <li>${c.addHomeChrome}</li>
    </ul>
    ${install}`);
}
async function promptInstallHome() {
  if (!deferredInstall) {
    showAddHome();
    return;
  }
  const prompt = deferredInstall;
  deferredInstall = null;
  try {
    await prompt.prompt();
  } catch (_) {}
  closeSheet();
  if (view === "more") renderMore();
}
function verifiedStaffRole() {
  return window._verifiedStaffRole === "teacher" || window._verifiedStaffRole === "administrator"
    ? window._verifiedStaffRole
    : "";
}
function canSeePassLog() {
  const role = verifiedStaffRole();
  return role === "teacher" || role === "administrator";
}
function showPassMenu() {
  const role = currentRole();
  return canSeePassLog() || role === "teacher" || role === "administrator";
}
function canClearPassLog() {
  return verifiedStaffRole() === "administrator";
}
// Only shows the button. CloudKit is the real lock: it returns audit entries only to Apple IDs
// with the WHSAdmin role, so changing this page can't reveal them to anyone else.
function canSeeAuditLog() {
  return verifiedStaffRole() === "administrator";
}
function canRevokePass() {
  return canSeePassLog();
}
function canIssuePass() {
  return canSeePassLog();
}
function canPostNews() {
  return verifiedStaffRole() === "administrator";
}
function signedIn() {
  if (isGuest()) return true;
  return !!(profile && profile.key && currentRole());
}
if (profile && !signedIn()) {
  localStorage.removeItem("whsWebProfile");
  profile = null;
}
function t() { return copy[lang] || copy.en; }
// The site's own token and environment always win. ck-public.js sets both when the site deploys.
function schoolToken() {
  return String(window.WHS_SCHOOL_TOKEN || "").trim();
}
function schoolEnv() {
  return window.WHS_CK_ENV === "production" ? "production" : "development";
}
// Older versions let staff save a token and environment in the browser; clear those once.
try {
  localStorage.removeItem("whsAdminToken");
  localStorage.removeItem("whsAdminEnv");
} catch (_) {}
function cloudDb() {
  try { return CloudKit.getDefaultContainer().publicCloudDatabase; } catch (_) { return null; }
}
function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}
function greeting(name) {
  const hour = new Date().getHours();
  const n = name || "Warrior";
  if (lang === "es") {
    if (hour >= 5 && hour < 12) return "Buenos días, " + n;
    if (hour >= 12 && hour < 21) return "Buenas tardes, " + n;
    return "Buenas noches, " + n;
  }
  if (hour >= 5 && hour < 12) return "Good morning, " + n;
  if (hour >= 12 && hour < 17) return "Good afternoon, " + n;
  if (hour >= 17 && hour < 21) return "Good evening, " + n;
  return "Good night, " + n;
}
const icons = {
  house: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12.4 3.15a.7.7 0 0 0-.8 0L2.7 9.7a.75.75 0 0 0 .45 1.33h1.4v8.22c0 .7.56 1.25 1.25 1.25h3.7v-5.6c0-.55.45-1 1-1h3c.55 0 1 .45 1 1v5.6h3.7c.7 0 1.25-.55 1.25-1.25V11h1.4a.75.75 0 0 0 .45-1.33z"/></svg>',
  books: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.2 3.5h3.1c.7 0 1.2.55 1.2 1.2v14.6c0 .7-.55 1.2-1.2 1.2H6.2c-.7 0-1.2-.5-1.2-1.2V4.7c0-.65.5-1.2 1.2-1.2zm8.5 0h3.1c.7 0 1.2.55 1.2 1.2v12.3c.7.15 1.2.75 1.2 1.5 0 .85-.7 1.5-1.5 1.5h-4c-.8 0-1.5-.65-1.5-1.5 0-.75.5-1.35 1.2-1.5V4.7c0-.65.5-1.2 1.2-1.2z"/></svg>',
  person: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12.2a4.35 4.35 0 1 0 0-8.7 4.35 4.35 0 0 0 0 8.7zM4.4 20.4c.45-3.55 3.55-6 7.6-6s7.15 2.45 7.6 6c.08.6-.4 1.1-1 1.1H5.4c-.6 0-1.08-.5-1-1.1z"/></svg>',
  more: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6.5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="17.5" cy="12" r="1.9"/></svg>',
  bell: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22.2a2.35 2.35 0 0 0 2.3-2.2h-4.6A2.35 2.35 0 0 0 12 22.2zM19.2 16V11a7.2 7.2 0 0 0-5.1-6.85V3.7a2.1 2.1 0 1 0-4.2 0v.45A7.2 7.2 0 0 0 4.8 11v5L3.15 17.7c-.55.55-.16 1.5.62 1.5h16.46c.78 0 1.17-.95.62-1.5z"/></svg>',
  fork: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8.2 2.5c.45 0 .8.35.8.8v6.1c0 .9-.55 1.65-1.35 1.9V20.7c0 .45-.35.8-.8.8s-.8-.35-.8-.8v-9.4C5.25 10.85 4.7 10.1 4.7 9.2V3.3c0-.45.35-.8.8-.8s.8.35.8.8v5.3h.55V3.3c0-.45.35-.8.8-.8s.8.35.8.8v5.3h.55V3.3c0-.45.35-.8.8-.8zM16.6 2.5c.45 0 .8.35.8.8v7.2h.7c.9 0 1.65.75 1.65 1.65V20.7c0 .45-.35.8-.8.8s-.8-.35-.8-.8v-8h-.75c-.9 0-1.65-.75-1.65-1.65V3.3c0-.45.35-.8.85-.8z"/></svg>',
  mega: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 6.2v11.6c0 .7-.8 1.1-1.4.7L14 15H8.5C5.5 15 3 12.5 3 9.5S5.5 4 8.5 4H14l5.6-3.5c.6-.4 1.4 0 1.4.7zM8.2 16.5 10 19.8c.3.5 0 1.2-.6 1.2H7.3c-.4 0-.7-.2-.9-.6L4.8 16.5z"/></svg>'
};
function initials(name) {
  const parts = String(name || "W").trim().split(/\s+/);
  return ((parts[0] || "W")[0] + (parts[1] ? parts[1][0] : "")).toUpperCase();
}
function roleLabel() {
  const role = currentRole();
  if (role === "administrator") return t().admin;
  if (role === "teacher") return t().roleTeacher;
  if (role === "parent") return lang === "es" ? "Padre" : "Parent";
  if (role === "student") return t().roleStudent;
  if (role === "guest") return t().guest;
  return "";
}
function withApiToken(url) {
  const token = schoolToken();
  if (!url) return "";
  if (!token) return url;
  return String(url)
    .replace(/\$\{apiToken\}/g, encodeURIComponent(token))
    .replace(/%24%7BapiToken%7D/gi, encodeURIComponent(token));
}
function findDownloadURL(node) {
  if (!node || typeof node !== "object") return "";
  if (typeof node.downloadURL === "string" && node.downloadURL) return node.downloadURL;
  if (typeof node.downloadURL === "function") {
    try {
      const got = node.downloadURL();
      if (got) return String(got);
    } catch (_) {}
  }
  if (typeof node.getDownloadURL === "function") {
    try {
      const got = node.getDownloadURL();
      if (got) return String(got);
    } catch (_) {}
  }
  if (node.value && node.value !== node) return findDownloadURL(node.value);
  return "";
}
function unwrapField(field) {
  if (field == null) return "";
  if (typeof field !== "object") return String(field);
  const asset = findDownloadURL(field);
  if (asset) return withApiToken(asset);
  const value = Object.prototype.hasOwnProperty.call(field, "value") ? field.value : field;
  if (value == null) return "";
  if (typeof value === "number" && value > 1000000000000) return new Date(value).toLocaleString();
  return typeof value === "object" ? "" : String(value);
}
function fieldValue(record, key) {
  if (!record) return "";
  if (typeof record.get === "function") {
    try {
      const got = record.get(key);
      if (got != null && got !== "") return unwrapField(got);
    } catch (_) {}
  }
  if (record[key] != null && record[key] !== "") return unwrapField(record[key]);
  return unwrapField(record.fields && record.fields[key]);
}
function recordsFrom(response) {
  if (!response) return [];
  if (Array.isArray(response)) return response;
  if (Array.isArray(response.records)) return response.records;
  if (response.recordName) return [response];
  return [];
}
function normalizeCode(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
function gateIsOpen() {
  return gate && !gate.classList.contains("hidden");
}
function gateWantsAppleAuth() {
  return window._gateStep === "apple" && !!window._pendingGuestStaff;
}
function parkCkAuth() {
  if (gateWantsAppleAuth()) return;
  document.body.classList.remove("whs-apple-gate");
}
function closeSheet() {
  // A question that is waiting for an answer: closing the sheet answers no.
  if (window._askAnswer) { window._askAnswer(false); return; }
  if (window._passWipeBusy || window._issuePassBusy) return;
  if (!gateWantsAppleAuth()) parkCkAuth();
  sheet.classList.add("hidden");
  sheetCard.innerHTML = "";
  sheetFocusBack();
}
// Focus goes into a sheet when it opens and back to where it was when the sheet closes.
function sheetFocusBack() {
  const back = window._sheetReturn;
  window._sheetReturn = null;
  if (back && document.contains(back) && typeof back.focus === "function") back.focus();
}
function openSheet(html) {
  if (sheet.classList.contains("hidden")) window._sheetReturn = document.activeElement;
  sheetCard.innerHTML = html;
  sheet.classList.remove("hidden");
  sheetCard.focus();
}
// Asks a yes-or-no question in the site's own sheet and resolves true or false. The answer comes
// from a click, so a window opened straight afterwards still counts as opened by that click.
function askSheet(title, body, yesLabel) {
  const c = t();
  if (window._askAnswer) window._askAnswer(false);
  return new Promise((resolve) => {
    window._askAnswer = (answer) => {
      window._askAnswer = null;
      sheet.classList.add("hidden");
      sheetCard.innerHTML = "";
      sheetFocusBack();
      resolve(answer);
    };
    openSheet(`
      <div class="card-title"><b>${escapeHtml(title)}</b></div>
      <p class="muted" style="white-space:pre-line;">${escapeHtml(body)}</p>
      <button class="primary" type="button" id="askYes">${escapeHtml(yesLabel)}</button>
      <button class="ghost stack" type="button" id="askNo">${escapeHtml(c.cancel)}</button>`);
    document.getElementById("askYes").addEventListener("click", () => window._askAnswer && window._askAnswer(true));
    document.getElementById("askNo").addEventListener("click", () => window._askAnswer && window._askAnswer(false));
    document.getElementById("askNo").focus();
  });
}
function confirmRemoveProfile() {
  const c = t();
  openSheet(`
    <div class="card-title"><b>${c.signOutTitle}</b><button type="button" data-action="closeSheet">${c.close}</button></div>
    <p class="muted">${c.signOutBody}</p>
    ${!sharedStudentComputer() && typeof planHasContent === "function" && isGuestStudent() && planHasContent(guestPlan()) ? `<label class="gate-keep" for="keepPlanForApp"><input type="checkbox" id="keepPlanForApp"><span>${c.keepPlanForApp}</span></label>` : ""}
    <p class="error" id="removeProfileError" role="alert"></p>
    <button class="primary" type="button" data-action="closeSheet">${c.signOutCancel}</button>
    <button class="ghost stack danger" type="button" id="removeProfileButton" data-action="removeProfile">${c.signOutConfirm}</button>`);
}
// Signs out of this device only; the school-site profile stays.
function confirmSignOutOnly() {
  const c = t();
  openSheet(`
    <div class="card-title"><b>${c.signOutOnlyTitle}</b><button type="button" data-action="closeSheet">${c.close}</button></div>
    <p class="muted">${c.signOutOnlyBody}</p>
    <button class="primary" type="button" data-action="signOutOnly">${c.signOutOnlyConfirm}</button>
    <button class="ghost stack" type="button" data-action="closeSheet">${c.cancel}</button>`);
}
function signOutThisDevice(message) {
  closeSheet();
  forgetLocalProfile();
  applyAvatar("");
  showGate();
  if (message && gateError) gateError.textContent = message;
}
// The device copy is only forgotten once the school-site copy is gone, so the code is never lost
// while its records are still in iCloud.
async function removeChromebookProfile() {
  const person = profile;
  const c = t();
  const button = document.getElementById("removeProfileButton");
  const err = document.getElementById("removeProfileError");
  const keepPlan = !!(document.getElementById("keepPlanForApp") || {}).checked;
  if (button) button.disabled = true;
  let result = "failed";
  try { result = await eraseOwnedProfileRecords(person); } catch (_) {}
  if (result === true || result === "partial") {
    // Only when asked: the planning stays in this browser so it can be sent to the WHS app later.
    if (keepPlan) keepPlanForApp();
    closeSheet();
    forgetLocalProfile();
    showGate();
    if (result === "partial" && gateError) gateError.textContent = c.signOutLeftBehind;
    return;
  }
  if (err) err.textContent = result === "needsApple" ? c.signOutCloudSkipped : c.signOutCloudFailed;
  if (button) button.disabled = false;
}
// Deletes the school-site records this browser created for a guest profile. Returns true when
// everything is gone (or there was nothing), "partial" when the profile is gone but records a
// teacher's device made couldn't be (the student isn't allowed to), "needsApple" when Apple sign-in
// is missing, else "failed".
// Profiles paired from the app belong to the app's iCloud account; the app deletes those.
// `keepCard` leaves the student's ID registration in place (a web code reset moves it to the new code).
async function eraseOwnedProfileRecords(person, keepCard) {
  if (!person || !person.cloudSaved) return true;
  const key = usableCode(person.key);
  if (!isUsableCode(key)) return true;
  const profileName = await profileRecordName(key);
  const names = [profileName, await webPassLinkName(key)].concat(privateInboxNames(await privateCodeTag(key)));
  if (!ckWebAuthToken()) return "needsApple";
  // The profile lists the pass seals to remove, so its lookup has to succeed (found or missing).
  let looked;
  try { looked = await restLookupDetailed([profileName], true); } catch (_) { return "failed"; }
  if (!looked || !looked.complete) return "failed";
  const seals = [];
  (looked.records || []).forEach((record) => {
    if (String(record.recordName || "") !== profileName) return;
    parsePassIDs(fieldValue(record, "passIDs")).forEach((id) => seals.push("seal." + id));
  });
  // The card for an ID number registered from this website goes too: its key is in the profile
  // being deleted, so nothing sent to it could be opened again.
  if (!keepCard) {
    for (const record of looked.records || []) {
      if (String(record.recordName || "") !== profileName) continue;
      try {
        const access = JSON.parse((await openSeal(key, fieldValue(record, "nameSeal"), record.recordName, "nameSeal")) || "null");
        const tag = access && access.addr && access.addr.tag;
        if (addrIsTag(tag)) seals.push(addrCardRecordName(tag));
      } catch (_) {}
    }
  }
  // Every name this code could own is deleted, found or not; missing ones come back NOT_FOUND.
  let pending = [...new Set(names.concat(seals).filter(Boolean))];
  const teacherMade = new Set(pending.filter((name) => name !== profileName));
  const leftBehind = new Set();
  // Each batch gets one retry; anything still not deleted (other than already-missing) is a failure.
  for (let attempt = 0; attempt < 2 && pending.length; attempt += 1) {
    const stillThere = [];
    for (let start = 0; start < pending.length; start += 40) {
      const batch = pending.slice(start, start + 40);
      let response = null;
      try {
        response = await restModifyOps(batch.map((recordName) => ({ operationType: "forceDelete", record: { recordName } })));
      } catch (_) {}
      const results = response && Array.isArray(response.records) ? response.records : null;
      if (!results) { stillThere.push(...batch); continue; }
      batch.forEach((recordName, index) => {
        const item = results.find((record) => String(record.recordName || "") === recordName) || results[index];
        const code = String((item && item.serverErrorCode) || "").toUpperCase();
        if (!item) { stillThere.push(recordName); return; }
        if (!code || code === "NOT_FOUND" || code === "UNKNOWN_ITEM") return;
        // Teachers' devices create the inbox, link, and seal records, so the student isn't allowed to
        // delete those. They're reported as left behind, never as deleted. Anything else must go.
        if (code === "ACCESS_DENIED" && teacherMade.has(recordName)) { leftBehind.add(recordName); return; }
        stillThere.push(recordName);
      });
    }
    pending = stillThere;
  }
  if (pending.length) return "failed";
  return leftBehind.size ? "partial" : true;
}
// Signing out in one tab signs out every other open tab of the site too, so none keeps the code,
// keys, or profile in memory or can write them back.
const SIGNED_OUT_KEY = "whsSignedOutAt";
const sessionChannel = (() => {
  try { return typeof BroadcastChannel === "function" ? new BroadcastChannel("whs-session") : null; } catch (_) { return null; }
})();
function announceSignOut() {
  try { if (sessionChannel) sessionChannel.postMessage({ type: "signout" }); } catch (_) {}
  // Backup for browsers without BroadcastChannel: other tabs get a storage event.
  try { localStorage.setItem(SIGNED_OUT_KEY, String(Date.now())); } catch (_) {}
}
function signedOutElsewhere() {
  if (!profile) return;
  forgetLocalProfile(true);
  try { closeSheet(); } catch (_) {}
  try { applyAvatar(""); } catch (_) {}
  try { showGate(); } catch (_) {}
}
if (sessionChannel) {
  sessionChannel.onmessage = (event) => { if (event && event.data && event.data.type === "signout") signedOutElsewhere(); };
}
window.addEventListener("storage", (event) => {
  if (event.key === SIGNED_OUT_KEY && event.newValue) signedOutElsewhere();
});
function forgetLocalProfile(fromOtherTab) {
  for (const id of ["keepSignedIn", "guestKeepSignedIn"]) {
    const box = document.getElementById(id);
    if (box) box.checked = false;
  }
  profileSession += 1;
  // Planning changes not sent yet belong to the student who is leaving.
  if (typeof forgetPlanEdits === "function") forgetPlanEdits();
  window._webStudentID = null;
  window._addrSetup = null;
  try { localStorage.removeItem("whsSeenPasses"); } catch (_) {}
  if (fromOtherTab !== true) announceSignOut();
  try {
    const container = CloudKit.getDefaultContainer();
    if (container && typeof container.signOut === "function") container.signOut();
  } catch (_) {}
  dropStaleCloudSession();
  try {
    const auth = CloudKit.getDefaultContainer()._auth;
    if (auth && typeof auth._setSession === "function") auth._setSession(null);
    if (auth) auth._ckSession = "";
  } catch (_) {}
  const expires = "expires=Thu, 01 Jan 1970 00:00:00 GMT";
  document.cookie = CONTAINER + "=; " + expires + "; path=/";
  document.cookie = CONTAINER + "=; " + expires + "; path=";
  try {
    const drop = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const name = localStorage.key(i);
      if (name === "whsPassWebKeys" || (name && name.indexOf("whsPassCache:") === 0)) drop.push(name);
    }
    drop.forEach((name) => localStorage.removeItem(name));
    localStorage.removeItem("whsWebProfile");
  } catch (_) {}
  try { localStorage.removeItem("whsNewsIds"); } catch (_) {}
  try {
    Object.keys(sessionStorage).forEach((key) => {
      if (/^whs/i.test(key)) sessionStorage.removeItem(key);
    });
  } catch (_) {}
  forgetCodeKeys();
  clearDeviceKeys();
  profile = null;
  window._ckUserRecordName = "";
  window._appleReady = false;
  window._appleNeedsRenew = true;
  window._pendingGuestStaff = null;
  window._verifiedStaffRole = "";
  window._pendingNewsPost = false;
  window._pendingIssuePass = false;
  window._newsDraftFile = null;
  window._passWipeProof = "";
  window._passRecords = {};
  window._staffKeyPromise = null;
  // The school's pass address keys and the list of registered IDs staff read go too.
  window._addrSchoolKeys = null;
  window._addrDirectory = null;
  window._passLogList = [];
  window._revokedPassIDs = new Set();
  window._clearedPassIDs = new Set();
  window._profilePhoto = "";
  applyAvatar("");
  if (window.caches && caches.keys) {
    caches.keys().then((keys) => keys.forEach((key) => caches.delete(key))).catch(() => {});
  }
}

async function ensureCloud() {
  return !!schoolToken();
}
async function refreshCloudAuth() {
  if (!configured) return;
  try { await CloudKit.getDefaultContainer().setUpAuth(); } catch (_) {}
}
async function setupCloudAuth() {
  const token = schoolToken();
  if (!token) return false;
  const node = document.getElementById("apple-sign-in-placeholder");
  if (node) node.getBoundingClientRect();
  if (!configured) {
    CloudKit.configure({
      containers: [{
        containerIdentifier: CONTAINER,
        apiTokenAuth: {
          apiToken: token,
          persist: true,
          signInButton: { id: "apple-sign-in-placeholder", theme: "black" },
          signOutButton: { id: "apple-sign-out-placeholder", theme: "black" }
        },
        environment: schoolEnv()
      }]
    });
    configured = true;
  }
  try { await CloudKit.getDefaultContainer().setUpAuth(); } catch (_) {}
  return true;
}
function parkAuthForRestore() {
  const parked = [];
  ["gate", "gateApple"].forEach((id) => {
    const node = document.getElementById(id);
    if (!node) return;
    parked.push({ node, wasHidden: node.classList.contains("hidden") });
    node.classList.add("whs-auth-park");
    node.classList.remove("hidden");
  });
  return parked;
}
function unparkAuth(parked) {
  (parked || []).forEach(({ node, wasHidden }) => {
    node.classList.remove("whs-auth-park");
    if (window._gateStep === "apple") return;
    node.classList.toggle("hidden", !!wasHidden);
  });
}
function rememberAppleUser(name) {
  const id = String(name || "").trim();
  if (!id) return;
  window._ckUserRecordName = id;
  if (!profile || profile.appleUser === id) return;
  profile.appleUser = id;
  storeProfile();
}
function dropStaleCloudSession() {
  window._ckUserRecordName = "";
  window._appleReady = false;
  window._appleNeedsRenew = true;
  try {
    const auth = CloudKit.getDefaultContainer()._auth;
    if (auth && auth._signInURL) window._appleSignInURL = auth._signInURL;
    if (auth) auth._ckSession = "";
  } catch (_) {}
}
function appleSignInURL() {
  try {
    const auth = CloudKit.getDefaultContainer()._auth;
    const url = String((auth && auth._signInURL) || window._appleSignInURL || "");
    if (url) window._appleSignInURL = url;
    return url;
  } catch (_) {
    return String(window._appleSignInURL || "");
  }
}
function storeAppleSession(session) {
  const value = String(session || "").trim();
  if (!value) return false;
  try {
    const auth = CloudKit.getDefaultContainer()._auth;
    if (auth && typeof auth._setSession === "function") auth._setSession(value);
    else if (auth) auth._ckSession = value;
  } catch (_) {
    return false;
  }
  window._appleNeedsRenew = false;
  window._appleReady = !!ckWebAuthToken();
  return window._appleReady;
}
function appleMessageOrigin(origin) {
  try {
    const host = new URL(origin).hostname;
    return host === "apple.com" || host.endsWith(".apple.com") || host === "icloud.com" || host.endsWith(".icloud.com") || host === "apple-cloudkit.com" || host.endsWith(".apple-cloudkit.com");
  } catch (_) {
    return false;
  }
}
function waitForCkSession(popup) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      window.removeEventListener("message", onMessage);
      clearInterval(watch);
      clearTimeout(timer);
      resolve(value || "");
    };
    const onMessage = (event) => {
      const fromPopup = popup && event.source === popup;
      if (!fromPopup && !appleMessageOrigin(event.origin)) return;
      const data = event.data;
      if (!data || typeof data !== "object" || !data.ckSession) return;
      finish(String(data.ckSession));
    };
    window.addEventListener("message", onMessage);
    const watch = setInterval(() => {
      if (popup && popup.closed) finish("");
    }, 400);
    const timer = setTimeout(() => finish(""), 120000);
  });
}
async function fetchAppleSignInURL() {
  const existing = appleSignInURL();
  if (existing) return existing;
  if (!schoolToken()) return "";
  try {
    const response = await cloudFetch(restPublicUrl("users/caller", true), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    const payload = await response.json();
    const url = String((payload && payload.redirectURL) || "");
    if (url) window._appleSignInURL = url;
    return url;
  } catch (_) {
    return "";
  }
}
async function renewAppleForSend(popup) {
  if (window._appleReady && ckWebAuthToken() && !window._appleNeedsRenew) {
    try { if (popup && !popup.closed) popup.close(); } catch (_) {}
    return true;
  }
  const url = await fetchAppleSignInURL();
  let win = popup && !popup.closed ? popup : null;
  if (win && url) {
    try { win.location.href = url; } catch (_) { win = null; }
  }
  if ((!win || win.closed) && url) win = window.open(url, "whsAppleRenew", "width=640,height=720");
  if (!win || win.closed || !url) {
    window._applePopupBlocked = !win;
    try { if (win && !win.closed) win.close(); } catch (_) {}
    return false;
  }
  window._applePopupBlocked = false;
  const session = await waitForCkSession(win);
  try { if (win && !win.closed) win.close(); } catch (_) {}
  if (!session || !storeAppleSession(session)) return false;
  try {
    const identity = await CloudKit.getDefaultContainer().fetchCurrentUserIdentity();
    const name = userNameFromInfo(identity) || userNameFromInfo(identity && identity.userInfo);
    if (name) rememberAppleUser(name);
  } catch (_) {}
  window._appleReady = !!ckWebAuthToken();
  window._appleNeedsRenew = !window._appleReady;
  return window._appleReady;
}
async function appleSessionAlive() {
  try {
    const container = CloudKit.getDefaultContainer();
    if (!container) return false;
    const info = await container.setUpAuth();
    const fromAuth = userNameFromInfo(info);
    if (fromAuth && ckWebAuthToken()) {
      rememberAppleUser(fromAuth);
      window._appleReady = true;
      window._appleNeedsRenew = false;
      return true;
    }
    if (typeof container.fetchCurrentUserIdentity === "function") {
      const identity = await container.fetchCurrentUserIdentity();
      const fromId = userNameFromInfo(identity) || userNameFromInfo(identity && identity.userInfo);
      if (fromId && ckWebAuthToken()) {
        rememberAppleUser(fromId);
        window._appleReady = true;
        window._appleNeedsRenew = false;
        return true;
      }
    }
    if (typeof container.fetchUserRecordName === "function") {
      const fromFetch = await new Promise((resolve) => {
        let settled = false;
        const done = (value) => { if (!settled) { settled = true; resolve(value); } };
        try {
          const pending = container.fetchUserRecordName({
            success: (name) => done(name),
            failure: () => done("")
          });
          if (pending && typeof pending.then === "function") {
            pending.then((name) => done(name)).catch(() => done(""));
          }
        } catch (_) {
          done("");
        }
        setTimeout(() => done(""), 4000);
      });
      const fetched = userNameFromInfo(fromFetch);
      if (fetched && ckWebAuthToken()) {
        rememberAppleUser(fetched);
        window._appleReady = true;
        window._appleNeedsRenew = false;
        return true;
      }
    }
  } catch (error) {
    if (isAuthError(error)) {
      dropStaleCloudSession();
      return false;
    }
  }
  if (appleSignInURL() || !ckWebAuthToken()) dropStaleCloudSession();
  return false;
}
async function restoreStaffCloudSession() {
  if (window._staffAuthRestore) return window._staffAuthRestore;
  window._staffAuthRestore = (async () => {
    const needsSetup = !configured;
    const parked = needsSetup ? parkAuthForRestore() : [];
    let alive = false;
    try {
      if (needsSetup) {
        const slot = document.getElementById("apple-sign-in-placeholder");
        if (slot) await waitForVisibleSlot(slot);
      }
      try { await setupCloudAuth(); } catch (_) {}
      alive = await appleSessionAlive();
    } finally {
      unparkAuth(parked);
      window._staffAuthRestore = null;
    }
    return alive;
  })();
  return window._staffAuthRestore;
}
function ckWebAuthToken() {
  try {
    const auth = CloudKit.getDefaultContainer()._auth;
    if (auth && auth._ckSession) return String(auth._ckSession);
    if (auth && typeof auth.getConfig === "function") {
      const token = (auth.getConfig() || {}).ckWebAuthToken;
      if (!token) return "";
      try { return decodeURIComponent(token); } catch (_) { return String(token); }
    }
  } catch (_) {}
  return "";
}
function userNameFromInfo(info) {
  if (!info) return "";
  if (typeof info === "string") return info.trim();
  const name = info.userRecordName
    || (info.userInfo && info.userInfo.userRecordName)
    || (info.userIdentity && info.userIdentity.userRecordName);
  return String(name || "").trim();
}
async function ckUserRecordName() {
  if (window._ckUserRecordName) return String(window._ckUserRecordName);
  try {
    const container = CloudKit.getDefaultContainer();
    if (!container) return "";
    try {
      const info = await container.setUpAuth();
      const fromAuth = userNameFromInfo(info);
      if (fromAuth) {
        window._ckUserRecordName = fromAuth;
        return fromAuth;
      }
    } catch (_) {}
    if (typeof container.fetchCurrentUserIdentity === "function") {
      try {
        const identity = await container.fetchCurrentUserIdentity();
        const fromId = userNameFromInfo(identity) || userNameFromInfo(identity && identity.userInfo);
        if (fromId) {
          window._ckUserRecordName = fromId;
          return fromId;
        }
      } catch (_) {}
    }
    if (typeof container.fetchUserRecordName === "function") {
      const result = await new Promise((resolve) => {
        let settled = false;
        const done = (value) => { if (!settled) { settled = true; resolve(value); } };
        try {
          const pending = container.fetchUserRecordName({
            success: (name) => done(name),
            failure: () => done("")
          });
          if (pending && typeof pending.then === "function") {
            pending.then((name) => done(name)).catch(() => done(""));
          }
        } catch (_) {
          done("");
        }
        setTimeout(() => done(""), 4000);
      });
      const fromFetch = userNameFromInfo(result);
      if (fromFetch) {
        window._ckUserRecordName = fromFetch;
        return fromFetch;
      }
    }
  } catch (_) {}
  return "";
}
const STAFF_ROLE_TYPE = "WHSStaffRole";
function staffRoleRecordName(user) {
  const id = String(user || "").trim();
  return id ? "staff." + id : "";
}
// The enrolled role of the signed-in account, or of `otherUser` when one is named.
async function fetchStaffRole(otherUser) {
  if (!ckWebAuthToken()) return { state: "error" };
  let user = String(otherUser || "");
  if (!user) { try { user = await ckUserRecordName(); } catch (_) { return { state: "error" }; } }
  const name = staffRoleRecordName(user);
  if (!name) return { state: "error" };
  try { await ensureCloud(); } catch (_) {}
  let response;
  let payload = {};
  try {
    response = await cloudFetch(restPublicUrl("records/lookup", false), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ records: [{ recordName: name }] })
    });
    payload = await response.json().catch(() => ({}));
  } catch (_) {
    return { state: "error" };
  }
  if (isAuthError(null, payload) || response.status === 421) return { state: "error" };
  const record = recordsFrom(payload).filter(usableRecord).find((item) => String(item.recordName || "") === name);
  if (record) {
    if (String(record.recordType || "") !== STAFF_ROLE_TYPE) return { state: "none" };
    const role = normalizeRole(fieldValue(record, "role"));
    if (role === "teacher" || role === "administrator") return { state: "staff", role };
    return { state: "none" };
  }
  const rows = (payload && payload.records) || [];
  const missing = rows.some((row) => /NOT_FOUND|UNKNOWN_ITEM|RESOURCE_NOT_FOUND/i.test(String((row && row.serverErrorCode) || "")));
  if (missing) return { state: "none" };
  if (!response.ok) return { state: "error" };
  return { state: "none" };
}
function dropRemovedStaff() {
  window._verifiedStaffRole = "";
  if (!profile) return;
  const staff = profile.role === "teacher" || profile.role === "administrator";
  if (!staff) return;
  if (hasWebKey() && !profile.guest) {
    profile.role = "student";
    storeProfile();
    showGate();
    show(view || "home");
    return;
  }
  forgetLocalProfile();
  showGate();
  show("home");
}
let staffSyncing = false;
async function syncStaffRoleFromCloud() {
  if (staffSyncing) return;
  if (!profile || (currentRole() !== "teacher" && currentRole() !== "administrator")) return;
  if (!ckWebAuthToken()) return;
  staffSyncing = true;
  try {
    const looked = await fetchStaffRole();
    if (looked.state === "staff") {
      const changed = window._verifiedStaffRole !== looked.role || profile.role !== looked.role;
      window._verifiedStaffRole = looked.role;
      if (profile.role !== looked.role) {
        profile.role = looked.role;
        storeProfile();
      }
      if (changed && view) show(view);
      return;
    }
    const hadStaff = verifiedStaffRole();
    window._verifiedStaffRole = "";
    if (looked.state === "none") dropRemovedStaff();
    else if (hadStaff && view) show(view);
  } finally {
    staffSyncing = false;
  }
}
async function requireEnrolledStaff() {
  if (!ckWebAuthToken()) throw Object.assign(new Error("APPLE"), { apple: true });
  const looked = await fetchStaffRole();
  if (looked.state === "staff") {
    window._verifiedStaffRole = looked.role;
    return looked.role;
  }
  window._verifiedStaffRole = "";
  if (looked.state === "error") throw Object.assign(new Error("FAIL"), { reason: "staff-unknown" });
  throw Object.assign(new Error("STAFF"), { staff: true });
}
async function createPassRecord(record, operation) {
  const op = operation || "create";
  requireCloudWrite();
  try {
    if (op === "create") {
      const saved = await ckCreateNews(record);
      if (saved) return saved;
    }
  } catch (error) {
    if (!(error && (error.apple || isAuthError(error)))) throw error;
  }
  const saved = await restModify(record, op);
  if (saved) return saved;
  throw Object.assign(new Error("FAIL"), { reason: "create" });
}
function keepAppleSessionFresh() {
  if (window._appleKeepalive) return;
  const renew = () => {
    if (!verifiedStaffRole() || !configured || !ckWebAuthToken()) return;
    try {
      const container = CloudKit.getDefaultContainer();
      if (container && typeof container.fetchCurrentUserIdentity === "function") {
        container.fetchCurrentUserIdentity().then((identity) => {
          const name = userNameFromInfo(identity) || userNameFromInfo(identity && identity.userInfo);
          if (name) rememberAppleUser(name);
          if (name && ckWebAuthToken()) {
            window._appleReady = true;
            window._appleNeedsRenew = false;
          }
        }).catch((error) => {
          if (isAuthError(error)) dropStaleCloudSession();
        });
      }
    } catch (_) {}
  };
  renew();
  window._appleKeepalive = setInterval(renew, 4 * 60 * 1000);
}
async function ensureSavedStaffSession(renewWindow) {
  try { await restoreStaffCloudSession(); } catch (_) {}
  if (!ckWebAuthToken()) {
    const renewed = await renewAppleForSend(renewWindow);
    if (!renewed && !ckWebAuthToken()) return false;
  } else if (renewWindow && !renewWindow.closed) {
    try { renewWindow.close(); } catch (_) {}
  }
  window._appleReady = true;
  window._appleNeedsRenew = false;
  keepAppleSessionFresh();
  return !!ckWebAuthToken();
}
function restUrl(action) {
  return restPublicUrl("records/" + action, true);
}
