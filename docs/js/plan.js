// A student's own planning details: graduation credits, the capstone checklist, next year's draft
// schedule, locker and Chromebook numbers, and their agenda dates.
// - A student paired with the WHS app: the app sends them inside the study file, locked with the
//   student's WHS Web Code. Changes made here are sent back as a small locked list of edits (kept in
//   the profile's studySeal field), which the app applies the next time it opens. Writing to the
//   profile needs Sign in with Apple, with the same Apple Account as the iPhone.
// - A student who uses only this website: everything stays in this browser and is never uploaded.
// Locker combinations are never part of any of it.
// Sizes, credit areas and capstone steps come from js/shared.js, which is written from the same
// file as the app's copy, so the two can't drift apart.
const PLAN_LIMITS = WHS_SHARED.planLimits;
const PLAN_CREDIT_KEYS = {
  humanities: "creditHumanities", stem: "creditSTEM", peHealth: "creditPEHealth", worldLanguage: "creditWorldLanguage",
  personalFinance: "creditPersonalFinance", capstone: "creditCapstone", electives: "creditElectives"
};
const PLAN_CREDIT_AREAS = WHS_SHARED.creditAreas.map((area) => [area.id, area.required]);
const PLAN_CREDITS_REQUIRED = WHS_SHARED.creditsRequired;
const PLAN_CAPSTONE_STEPS = WHS_SHARED.capstoneSteps;
const PLAN_VIEWS = ["credits", "capstone", "nextyear", "locker", "myagenda"];
const PLAN_HUB = "planning";
const PLAN_EDITS_FIELD = WHS_SHARED.editsField;
const PLAN_KEPT_FIELDS = ["planAgendaTitle", "planAgendaDay", "planAgendaDetails", "planCourseQuery"];
const PLAN_DEPARTMENTS = ["english", "math", "science", "socialStudies", "worldLanguage", "cte", "art", "music", "peHealth", "mll", "unified", "additional"];
const PLAN_LEVEL_KEYS = { CP: "levelCP", H: "levelHonors", AP: "levelAP", ECE: "levelECE" };

function planText(value, limit) {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}
function planAmount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(Math.max(number, 0), 99) : 0;
}
function planIsDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parts = value.split("-").map(Number);
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  return date.getFullYear() === parts[0] && date.getMonth() === parts[1] - 1 && date.getDate() === parts[2];
}
function planCourseRow(row) {
  return {
    id: planText(row.id, PLAN_LIMITS.id), code: planText(row.code, PLAN_LIMITS.line), title: planText(row.title, PLAN_LIMITS.line),
    credits: planAmount(row.credits), level: planText(row.level, PLAN_LIMITS.line), halfYear: row.halfYear === true
  };
}
function planEventRow(row) {
  return { id: planText(row.id, PLAN_LIMITS.id), title: planText(row.title, PLAN_LIMITS.line), details: planText(row.details, PLAN_LIMITS.note), day: row.day };
}
function planSortEvents(list) {
  return list.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}
function planIsObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
// Whatever the file holds is treated as untrusted: only the known shape, sizes and types get through.
function parsePlan(raw) {
  if (!planIsObject(raw)) return null;
  const list = (value) => (Array.isArray(value) ? value : []);
  const capstone = planIsObject(raw.capstone) ? raw.capstone : {};
  const steps = list(capstone.steps).map((step) => planText(step, PLAN_LIMITS.id)).filter(Boolean).slice(0, PLAN_LIMITS.steps);
  const notes = {};
  steps.forEach((step) => {
    const note = planIsObject(capstone.notes) ? planText(capstone.notes[step], PLAN_LIMITS.note) : "";
    if (note) notes[step] = note;
  });
  const locker = planIsObject(raw.locker) ? raw.locker : {};
  return {
    credits: list(raw.credits).filter((row) => planIsObject(row) && planText(row.id, PLAN_LIMITS.id)).slice(0, PLAN_LIMITS.credits)
      .map((row) => ({ id: planText(row.id, PLAN_LIMITS.id), earned: planAmount(row.earned), required: planAmount(row.required) })),
    creditsRequired: planAmount(raw.creditsRequired),
    classOf2029: raw.classOf2029 === true,
    capstone: { steps, done: steps.filter((step) => list(capstone.done).includes(step)), notes },
    nextYear: list(raw.nextYear).filter((row) => planIsObject(row) && planText(row.title, PLAN_LIMITS.line)).slice(0, PLAN_LIMITS.courses).map(planCourseRow),
    nextYearGrade: Math.min(Math.max(Math.round(Number(raw.nextYearGrade)) || 0, 0), 12),
    locker: { number: planText(locker.number, PLAN_LIMITS.line), gym: planText(locker.gym, PLAN_LIMITS.line), chromebook: planText(locker.chromebook, PLAN_LIMITS.line) },
    agenda: planSortEvents(list(raw.agenda).filter((row) => planIsObject(row) && planText(row.title, PLAN_LIMITS.line) && planIsDay(row.day))
      .slice(0, PLAN_LIMITS.events).map(planEventRow))
  };
}

// ---- Edits: the small list of changes a paired student's browser sends to the app ----
// { credits: {id: earned}, capstone: {done: {id: bool}, notes: {id: text}}, locker: {number, gym, chromebook},
//   agenda: {add: [{id, title, details, day}], remove: [id]}, nextYear: [course],
//   times: {"credits.stem": ms, "capstone.done.topic": ms, "locker.gym": ms, "nextYear": ms},
//   quiz: [{id, classID, listID, listName, folderName, correct, total, at}] }
// Every value is the new value itself (not "add one"), so applying the same edits twice changes nothing.
// `times` says when each detail was changed here, so the app can keep whichever change is newer.
const PLAN_UUID = /^[0-9A-Fa-f]{8}-([0-9A-Fa-f]{4}-){3}[0-9A-Fa-f]{12}$/;
function planQuizRow(row) {
  if (!planIsObject(row) || ![row.id, row.classID, row.listID].every((id) => typeof id === "string" && PLAN_UUID.test(id))) return null;
  const correct = Number(row.correct), total = Number(row.total), at = Number(row.at);
  if (!Number.isInteger(correct) || !Number.isInteger(total) || total < 1 || total > 200 || correct < 0 || correct > total) return null;
  return {
    id: row.id.toUpperCase(), classID: row.classID.toUpperCase(), listID: row.listID.toUpperCase(),
    listName: planText(row.listName, PLAN_LIMITS.line), folderName: planText(row.folderName, PLAN_LIMITS.line),
    correct, total, at: Number.isFinite(at) && at > 0 ? at : 0
  };
}
// The names of the details a patch changes, as the app names them.
function planPatchFields(patch) {
  if (!patch) return [];
  return Object.keys(patch.credits || {}).map((id) => "credits." + id)
    .concat(Object.keys((patch.capstone && patch.capstone.done) || {}).map((id) => "capstone.done." + id))
    .concat(Object.keys((patch.capstone && patch.capstone.notes) || {}).map((id) => "capstone.notes." + id))
    .concat(Object.keys(patch.locker || {}).map((key) => "locker." + key))
    .concat(patch.nextYear ? ["nextYear"] : []);
}
// How many separate changes a patch holds, for "3 changes waiting for your iPhone".
function planPatchCount(patch) {
  if (!patch) return 0;
  return planPatchFields(patch).length + (patch.agenda ? patch.agenda.add.length + patch.agenda.remove.length : 0) + (patch.quiz ? patch.quiz.length : 0);
}
function parsePlanPatch(raw) {
  let value = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw); } catch (_) { return null; }
  }
  if (!planIsObject(value)) return null;
  const patch = {};
  if (planIsObject(value.credits)) {
    const credits = {};
    Object.keys(value.credits).slice(0, PLAN_LIMITS.credits).forEach((id) => {
      if (planText(id, PLAN_LIMITS.id) === id && id) credits[id] = Math.round(Math.min(planAmount(value.credits[id]), 12) * 2) / 2;
    });
    if (Object.keys(credits).length) patch.credits = credits;
  }
  if (planIsObject(value.capstone)) {
    const done = {}, notes = {};
    if (planIsObject(value.capstone.done)) Object.keys(value.capstone.done).slice(0, PLAN_LIMITS.steps).forEach((id) => { if (id) done[id] = value.capstone.done[id] === true; });
    if (planIsObject(value.capstone.notes)) Object.keys(value.capstone.notes).slice(0, PLAN_LIMITS.steps).forEach((id) => { if (id) notes[id] = planText(value.capstone.notes[id], PLAN_LIMITS.note); });
    if (Object.keys(done).length || Object.keys(notes).length) patch.capstone = { done, notes };
  }
  if (planIsObject(value.locker)) {
    const locker = {};
    ["number", "gym", "chromebook"].forEach((key) => { if (typeof value.locker[key] === "string") locker[key] = planText(value.locker[key], PLAN_LIMITS.line); });
    if (Object.keys(locker).length) patch.locker = locker;
  }
  if (planIsObject(value.agenda)) {
    const add = (Array.isArray(value.agenda.add) ? value.agenda.add : [])
      .filter((row) => planIsObject(row) && planText(row.id, PLAN_LIMITS.id) && planText(row.title, PLAN_LIMITS.line) && planIsDay(row.day)).slice(0, PLAN_LIMITS.events).map(planEventRow);
    const remove = (Array.isArray(value.agenda.remove) ? value.agenda.remove : []).map((id) => planText(id, PLAN_LIMITS.id)).filter(Boolean).slice(0, PLAN_LIMITS.events);
    if (add.length || remove.length) patch.agenda = { add, remove };
  }
  if (Array.isArray(value.nextYear)) {
    patch.nextYear = value.nextYear.filter((row) => planIsObject(row) && planText(row.id, PLAN_LIMITS.id) && planText(row.title, PLAN_LIMITS.line)).slice(0, PLAN_LIMITS.courses).map(planCourseRow);
  }
  if (Array.isArray(value.quiz)) {
    const quiz = value.quiz.map(planQuizRow).filter(Boolean).slice(-PLAN_LIMITS.quizzes);
    if (quiz.length) patch.quiz = quiz;
  }
  if (!Object.keys(patch).length) return null;
  if (planIsObject(value.times)) {
    // Only for details this patch really changes.
    const times = {};
    planPatchFields(patch).forEach((field) => {
      const stamp = Number(value.times[field]);
      if (Number.isFinite(stamp) && stamp > 0) times[field] = stamp;
    });
    if (Object.keys(times).length) patch.times = times;
  }
  return patch;
}
// Later edits win over earlier ones, field by field.
function mergePlanPatch(first, second) {
  const a = parsePlanPatch(first) || {}, b = parsePlanPatch(second) || {};
  const merged = {};
  if (a.credits || b.credits) merged.credits = Object.assign({}, a.credits, b.credits);
  if (a.capstone || b.capstone) {
    merged.capstone = {
      done: Object.assign({}, a.capstone && a.capstone.done, b.capstone && b.capstone.done),
      notes: Object.assign({}, a.capstone && a.capstone.notes, b.capstone && b.capstone.notes)
    };
  }
  if (a.locker || b.locker) merged.locker = Object.assign({}, a.locker, b.locker);
  if (a.agenda || b.agenda) {
    const later = b.agenda || { add: [], remove: [] }, earlier = a.agenda || { add: [], remove: [] };
    const touched = new Set(later.add.map((row) => row.id).concat(later.remove));
    merged.agenda = {
      add: earlier.add.filter((row) => !touched.has(row.id)).concat(later.add),
      remove: earlier.remove.filter((id) => !touched.has(id)).concat(later.remove)
    };
  }
  if (b.nextYear || a.nextYear) merged.nextYear = (b.nextYear || a.nextYear).slice();
  if (a.quiz || b.quiz) {
    const later = new Set((b.quiz || []).map((row) => row.id));
    merged.quiz = (a.quiz || []).filter((row) => !later.has(row.id)).concat(b.quiz || []);
  }
  if (a.times || b.times) merged.times = Object.assign({}, a.times, b.times);
  return parsePlanPatch(merged);
}
// The plan as it reads once the edits are applied. Never changes the plan it was given.
function applyPlanPatch(plan, rawPatch) {
  const patch = parsePlanPatch(rawPatch);
  if (!plan || !patch) return plan;
  const next = JSON.parse(JSON.stringify(plan));
  if (patch.credits) next.credits.forEach((row) => { if (Object.prototype.hasOwnProperty.call(patch.credits, row.id)) row.earned = patch.credits[row.id]; });
  if (patch.capstone) {
    const done = new Set(next.capstone.done);
    next.capstone.steps.forEach((step) => {
      if (Object.prototype.hasOwnProperty.call(patch.capstone.done, step)) patch.capstone.done[step] ? done.add(step) : done.delete(step);
      if (Object.prototype.hasOwnProperty.call(patch.capstone.notes, step)) {
        if (patch.capstone.notes[step]) next.capstone.notes[step] = patch.capstone.notes[step];
        else delete next.capstone.notes[step];
      }
    });
    next.capstone.done = next.capstone.steps.filter((step) => done.has(step));
  }
  if (patch.locker) Object.assign(next.locker, patch.locker);
  if (patch.agenda) {
    const gone = new Set(patch.agenda.remove.concat(patch.agenda.add.map((row) => row.id)));
    next.agenda = planSortEvents(next.agenda.filter((row) => !row.id || !gone.has(row.id)).concat(patch.agenda.add)).slice(0, PLAN_LIMITS.events);
  }
  if (patch.nextYear) next.nextYear = patch.nextYear.slice();
  return next;
}

// ---- Where the plan comes from ----
function guestPlan() {
  const saved = planIsObject(profile && profile.plan) ? profile.plan : {};
  const earned = {};
  (Array.isArray(saved.credits) ? saved.credits : []).forEach((row) => { if (planIsObject(row)) earned[row.id] = row.earned; });
  const grade = Math.round(Number(profile && profile.grade)) || 0;
  return parsePlan(Object.assign({}, saved, {
    credits: PLAN_CREDIT_AREAS.map(([id, required]) => ({ id, required, earned: earned[id] || 0 })),
    creditsRequired: PLAN_CREDITS_REQUIRED,
    classOf2029: grade === 9 || grade === 10,
    capstone: Object.assign({}, planIsObject(saved.capstone) ? saved.capstone : {}, { steps: PLAN_CAPSTONE_STEPS }),
    nextYearGrade: grade >= 9 && grade <= 12 ? Math.min(grade + 1, 12) : 0
  }));
}
function planState() {
  if (isGuestStudent()) return guestPlan();
  const base = (window._study && window._study.plan) || null;
  return base ? applyPlanPatch(base, window._planPatch) : null;
}
function canSeePlan() {
  return isPairedStudent() || isGuestStudent();
}
function planNeedsApple() {
  return isPairedStudent() && !!planState() && !ckWebAuthToken();
}
function planEditable() {
  if (isGuestStudent()) return true;
  return isPairedStudent() && !!planState() && !!ckWebAuthToken();
}
// The study file was just read: what the page shows is the edits still waiting on the profile, plus
// any made here that have not been sent yet. `savesBefore` is planSaveCount() from before the read
// began: if a save finished since then, what was read is already out of date and is left alone.
function planSaveCount() {
  return window._planSaves || 0;
}
function adoptPlanPatch(stored, savesBefore) {
  if (savesBefore !== undefined && savesBefore !== planSaveCount()) return;
  window._planPatch = window._planUnsent ? mergePlanPatch(stored, window._planUnsent) : parsePlanPatch(stored);
}
function forgetPlanEdits() {
  clearTimeout(window._planSaveTimer);
  window._planSaveTimer = null;
  window._planPatch = null;
  window._planUnsent = null;
  window._planDirty = false;
  window._planSaveAgain = false;
  window._planSaves = planSaveCount() + 1;
  window._planStatus = "";
  window._planNotesOpen = {};
  window._planDeptsOpen = null;
  dropPlanUndo();
  clearTimeout(window._planStatusTimer);
  paintPlanNotice();
}

// ---- Changing it ----
// One notice, fixed above the tab bar so it is seen wherever the page is scrolled: whether a change
// was saved, and for a few seconds after removing something, a way to put it back.
function setPlanStatus(state) {
  window._planStatus = state || "";
  paintPlanNotice();
  clearTimeout(window._planStatusTimer);
  if (window._planStatus === "saved") {
    window._planStatusTimer = setTimeout(() => { if (window._planStatus === "saved") setPlanStatus(""); }, 5000);
  }
}
function planStatusText() {
  const c = t();
  return { saving: c.planSaving, saved: c.planSaved, failed: c.planSaveFailed, apple: c.planSaveApple, appleFailed: c.planAppleFailed }[window._planStatus] || "";
}
function paintPlanNotice() {
  const node = document.getElementById("planStatus");
  if (!node) return;
  const onPlan = PLAN_VIEWS.includes(view);
  const undo = onPlan ? window._planUndo : null;
  // A change that did not save is said on every screen; the rest only on the planning screens.
  const failed = ["failed", "apple", "appleFailed"].includes(window._planStatus) && isPairedStudent();
  const text = onPlan || view === PLAN_HUB || failed ? planStatusText() || (undo ? t().planRemoved : "") : "";
  document.getElementById("planStatusText").textContent = text;
  const button = document.getElementById("planUndoBtn");
  button.textContent = undo ? t().planUndo : "";
  button.classList.toggle("hidden", !undo);
  // A change that could not be sent can be tried again, or the notice put away (it is still sent later).
  const retry = document.getElementById("planRetryBtn");
  const close = document.getElementById("planNoticeClose");
  const canRetry = failed && !undo && window._planStatus === "failed";
  if (retry) {
    retry.textContent = canRetry ? t().tryAgain : "";
    retry.classList.toggle("hidden", !canRetry);
  }
  if (close) {
    close.setAttribute("aria-label", t().close);
    close.classList.toggle("hidden", !(failed && !undo));
  }
  node.classList.toggle("error-state", failed && !undo);
  node.classList.toggle("hidden", !(text || undo));
}
// Remembers how to put back what was just removed, for a few seconds.
// `patch` may be a function, so that what is put back is worked out from the plan as it then is.
function offerPlanUndo(patch) {
  clearTimeout(window._planUndoTimer);
  window._planUndo = patch;
  window._planUndoTimer = setTimeout(() => { window._planUndo = null; paintPlanNotice(); }, 8000);
  paintPlanNotice();
}
function dropPlanUndo() {
  clearTimeout(window._planUndoTimer);
  window._planUndo = null;
}
function planEdit(patch, soft) {
  const clean = parsePlanPatch(patch);
  if (!clean) return false;
  if (!planEditable()) {
    // Sign in with Apple ran out while the page was open: say so, and show the page as it now is.
    if (isPairedStudent() && planState()) {
      setPlanStatus("apple");
      renderPlan();
    }
    return false;
  }
  if (isGuestStudent()) {
    profile.plan = applyPlanPatch(guestPlan(), clean);
    storeProfile();
  } else {
    // When each detail was changed, so the app can keep whichever change is newer: this one or one made on the phone.
    const now = Date.now();
    clean.times = {};
    planPatchFields(clean).forEach((field) => { clean.times[field] = now; });
    queuePlanPatch(clean);
  }
  if (!soft) renderPlan();
  refreshPlanLines();
  return true;
}
function queuePlanPatch(clean) {
  window._planPatch = mergePlanPatch(window._planPatch, clean);
  window._planUnsent = mergePlanPatch(window._planUnsent, clean);
  window._planDirty = true;
  setPlanStatus("saving");
  clearTimeout(window._planSaveTimer);
  window._planSaveTimer = setTimeout(() => { savePlanPatch(); }, 1200);
}
// A vocabulary quiz finished here joins the quiz history in the app. True when it will be sent.
function planQuizGoesToApp() {
  const source = window._quizSource;
  return !!source && isPairedStudent() && !!ckWebAuthToken() && !!planQuizRow(Object.assign({ id: "00000000-0000-0000-0000-000000000000", correct: 0, total: 1 }, source));
}
function planSendQuiz(correct, total) {
  if (!planQuizGoesToApp()) return false;
  const row = planQuizRow(Object.assign({}, window._quizSource, { id: planNewId(), correct, total, at: Date.now() }));
  if (!row) return false;
  queuePlanPatch({ quiz: [row] });
  refreshPlanLines();
  return true;
}
// The edits still waiting on the profile for the app. The app empties them once it has applied
// them, so reading first keeps this browser from sending an old change a second time.
async function waitingPlanEdits(key, name) {
  const looked = await lookupNamed([name]);
  if (!looked || !looked.ok) throw new Error("read");
  const stored = String(fieldValue(looked.records.get(name), "studySeal") || "");
  if (stored.indexOf(SEAL_PREFIX) !== 0) return null;
  return parsePlanPatch(await openSeal(key, stored, name, PLAN_EDITS_FIELD));
}
// Sends the edits not sent yet to the student's own profile, locked with their web code. One send
// runs at a time; a change made meanwhile is sent right after.
function savePlanPatch() {
  clearTimeout(window._planSaveTimer);
  window._planSaveTimer = null;
  if (window._planSaving) {
    window._planSaveAgain = true;
    return window._planSaving;
  }
  const run = sendPlanEdits().then((state) => {
    window._planSaving = null;
    if (!window._planSaveAgain) return state;
    window._planSaveAgain = false;
    return window._planUnsent ? savePlanPatch() : state;
  });
  window._planSaving = run;
  return run;
}
async function sendPlanEdits() {
  const unsent = window._planUnsent;
  const key = profile && profile.key;
  if (!unsent || !key || !isPairedStudent()) return "none";
  try {
    const name = await profileRecordName(key);
    if (!name) throw new Error("seal");
    const patch = mergePlanPatch(await waitingPlanEdits(key, name), unsent) || unsent;
    const sealed = await sealText(key, JSON.stringify(Object.assign({ v: 1, at: Date.now() }, patch)), name, PLAN_EDITS_FIELD);
    if (String(sealed).indexOf(SEAL_PREFIX) !== 0) throw new Error("seal");
    await restModify({ recordType: "WHSWebProfile", recordName: name, fields: { studySeal: { value: sealed } } }, "forceUpdate");
    if (!profile || profile.key !== key) return "none";
    window._planSaves = planSaveCount() + 1;
    if (window._planUnsent === unsent) {
      window._planUnsent = null;
      window._planDirty = false;
      setPlanStatus("saved");
    }
    return "saved";
  } catch (error) {
    if (profile && profile.key === key) setPlanStatus(error && (error.apple || isAuthError(error)) ? "apple" : "failed");
    return "failed";
  }
}
// Changes that have not been sent (still waiting for the pause, or refused earlier) go now: when the
// tab is put away, when the connection comes back, and after Sign in with Apple.
function flushPlanEdits() {
  if (!window._planUnsent || !isPairedStudent() || !ckWebAuthToken()) return;
  if (window._planStatus !== "saving") setPlanStatus("saving");
  savePlanPatch();
}
async function planAppleAction() {
  const ready = window._appleReady && ckWebAuthToken() && !window._appleNeedsRenew;
  const popup = ready ? null : window.open("", "whsAppleRenew", "width=640,height=720");
  let ok = false;
  try {
    await ensureCloud();
    ok = await renewAppleForSend(popup);
  } catch (_) {
    try { if (popup && !popup.closed) popup.close(); } catch (_) {}
  }
  renderPlan();
  if (!ok) setPlanStatus("appleFailed");
  else if (window._planUnsent) flushPlanEdits();
  else if (["apple", "appleFailed"].includes(window._planStatus)) setPlanStatus("");
}

// ---- Shared pieces ----
function planCredits(value) {
  return Number(value).toLocaleString(lang === "es" ? "es-US" : "en-US", { maximumFractionDigits: 1 });
}
function planDayDate(day) {
  const parts = day.split("-").map(Number);
  return new Date(parts[0], parts[1] - 1, parts[2]);
}
function planBar(done, total) {
  const share = total > 0 ? Math.min(Math.max(done / total, 0), 1) : 0;
  return `<div class="plan-bar" role="presentation"><span style="width:${(share * 100).toFixed(1)}%"></span></div>`;
}
function planCreditsEarned(plan) {
  return plan.credits.reduce((sum, row) => sum + row.earned, 0);
}
function planNextYearCredits(plan) {
  return plan.nextYear.reduce((sum, row) => sum + row.credits, 0);
}
function planLevel(value) {
  return t()[PLAN_LEVEL_KEYS[value] || ""] || levelLabel(value);
}
// Today and later first, then what has passed.
function planAgendaSplit(plan, now) {
  const today = schoolDayStamp(now || new Date());
  const stamp = (row) => schoolDayStamp(planDayDate(row.day));
  return { upcoming: plan.agenda.filter((row) => stamp(row) >= today), earlier: plan.agenda.filter((row) => stamp(row) < today).reverse() };
}
function planNewId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID().toUpperCase();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function planCardLine(id) {
  const c = t();
  const plan = planState();
  if (!plan) return c.planFromApp;
  if (id === "credits") return c.creditsProgress(planCredits(planCreditsEarned(plan)), planCredits(plan.creditsRequired));
  if (id === "capstone") return c.capstoneProgress(plan.capstone.done.length, plan.capstone.steps.length);
  if (id === "nextyear") return plan.nextYear.length ? c.nextYearCount(plan.nextYear.length, planCredits(planNextYearCredits(plan))) : c.nextYearEmpty;
  if (id === "locker") {
    const parts = [plan.locker.number && c.lockerValue(plan.locker.number), plan.locker.gym && c.gymLockerValue(plan.locker.gym)].filter(Boolean);
    return parts.length ? parts.join(" · ") : (plan.locker.chromebook || c.lockerEmpty);
  }
  const next = planAgendaSplit(plan).upcoming[0];
  return next ? `${next.title} · ${schoolDateLine(planDayDate(next.day))}` : c.agendaNothingAhead;
}
function planHubLine() {
  const plan = planState();
  if (!plan) return t().planFromApp;
  const next = planAgendaSplit(plan).upcoming[0];
  return [planCardLine("credits"), next ? next.title + " · " + planDayDate(next.day).toLocaleDateString(lang === "es" ? "es-US" : "en-US", { month: "long", day: "numeric" }) : ""].filter(Boolean).join(" · ");
}
// The way in from More: one card that opens the planning screen.
function planSection() {
  if (!canSeePlan()) return "";
  const c = t();
  return `<button class="card action wide" type="button" data-go="${PLAN_HUB}"><div class="row-item"><div><div class="t">${c.morePlanning}</div><div class="s note" data-plan-line="hub">${escapeHtml(planHubLine())}</div></div><span class="chev" aria-hidden="true">›</span></div></button>`;
}
// The way in from Home.
function planHomeTile() {
  if (!canSeePlan()) return "";
  return `<button class="card action wide" type="button" data-go="${PLAN_HUB}"><div class="row-item"><span class="plate" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.5l1.6 1.6L8.5 5"/><path d="M4 12.5l1.6 1.6L8.5 11"/><path d="M4 18.5l1.6 1.6L8.5 17"/><path d="M12 7h8M12 13h8M12 19h8"/></svg></span><div><div class="t">${t().morePlanning}</div><div class="s" data-plan-line="hub">${escapeHtml(planHubLine())}</div></div><span class="chev" aria-hidden="true">›</span></div></button>`;
}
// "today at 3:10 PM", or the date and time when it was another day.
function planWhen(ms) {
  const date = new Date(ms), now = new Date();
  const locale = lang === "es" ? "es-US" : "en-US";
  const time = date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return t().planTodayAt(time);
  return t().planDayAt(date.toLocaleDateString(locale, { month: "long", day: "numeric" }), time);
}
// For a paired student: how fresh the phone's details are, and what is still on its way to the phone.
function planSyncLine() {
  if (!isPairedStudent()) return "";
  const c = t();
  const sentAt = Number(window._study && window._study.sentAt) || 0;
  const waiting = planPatchCount(window._planPatch);
  return [sentAt && planState() ? c.planFromPhone(planWhen(sentAt)) : "", waiting ? c.planWaitingForPhone(waiting) : ""].filter(Boolean).join(" ");
}
function planHubPage() {
  const c = t();
  const titles = { credits: c.creditTracker, capstone: c.capstonePlanner, nextyear: c.nextYearSchedule, locker: c.lockerAndDevice, myagenda: c.myAgenda };
  return `${backBar(cameFrom("planning", "home"))}<div class="dash">${planCarryCard()}` + PLAN_VIEWS.map((id) =>
    `<button class="card action wide" type="button" data-go="${id}"><div class="row-item"><div><div class="t">${titles[id]}</div><div class="s note" data-plan-line="${id}">${escapeHtml(planCardLine(id))}</div></div><span class="chev" aria-hidden="true">›</span></div></button>`).join("") +
    `<p class="muted plan-foot" data-plan-line="sync" role="status">${escapeHtml(planSyncLine())}</p></div>`;
}
function refreshPlanLines() {
  document.querySelectorAll("[data-plan-line]").forEach((node) => {
    const id = node.getAttribute("data-plan-line");
    node.textContent = id === "hub" ? planHubLine() : id === "sync" ? planSyncLine() : planCardLine(id);
  });
}

// ---- Planning kept from before the student had the app ----
// A website-only student can ask, when deleting their browser profile, to keep their planning in
// this browser. Once they sign in with the app's code, it can be sent to the iPhone as ordinary edits.
const PLAN_CARRY_KEY = "whsPlanCarry";
const PLAN_CARRY_DAYS = 30;
function planHasContent(plan) {
  return !!plan && (planCreditsEarned(plan) > 0 || plan.capstone.done.length > 0 || Object.keys(plan.capstone.notes).length > 0
    || plan.nextYear.length > 0 || !!(plan.locker.number || plan.locker.gym || plan.locker.chromebook) || plan.agenda.length > 0);
}
function keepPlanForApp() {
  if (sharedStudentComputer()) return false;
  const plan = isGuestStudent() ? guestPlan() : null;
  if (!planHasContent(plan)) return false;
  try { localStorage.setItem(PLAN_CARRY_KEY, JSON.stringify({ at: Date.now(), plan })); } catch (_) { return false; }
  return true;
}
function carriedPlan() {
  if (sharedStudentComputer()) return null;
  let kept = null;
  try { kept = JSON.parse(localStorage.getItem(PLAN_CARRY_KEY) || "null"); } catch (_) {}
  if (!planIsObject(kept)) return null;
  const plan = parsePlan(kept.plan);
  if (!planHasContent(plan) || !(Date.now() - Number(kept.at) < PLAN_CARRY_DAYS * 86400000)) {
    dropCarriedPlan();
    return null;
  }
  return plan;
}
function dropCarriedPlan() {
  try { localStorage.removeItem(PLAN_CARRY_KEY); } catch (_) {}
}
function carriedPlanPatch(plan) {
  const patch = { credits: {}, capstone: { done: {}, notes: {} }, locker: {}, agenda: { add: [], remove: [] } };
  plan.credits.forEach((row) => { if (row.earned > 0) patch.credits[row.id] = row.earned; });
  plan.capstone.done.forEach((step) => { patch.capstone.done[step] = true; });
  Object.keys(plan.capstone.notes).forEach((step) => { patch.capstone.notes[step] = plan.capstone.notes[step]; });
  ["number", "gym", "chromebook"].forEach((key) => { if (plan.locker[key]) patch.locker[key] = plan.locker[key]; });
  patch.agenda.add = plan.agenda.map((row) => Object.assign({}, row, { id: PLAN_UUID.test(row.id) ? row.id.toUpperCase() : planNewId() }));
  if (plan.nextYear.length) patch.nextYear = plan.nextYear.filter((row) => row.id);
  return parsePlanPatch(patch);
}
function planCarryCard() {
  if (!isPairedStudent()) return "";
  const plan = carriedPlan();
  if (!plan) return "";
  const c = t();
  const parts = [
    planCreditsEarned(plan) > 0 ? c.carryCredits(planCredits(planCreditsEarned(plan))) : "",
    plan.capstone.done.length || Object.keys(plan.capstone.notes).length ? c.carryCapstone(plan.capstone.done.length) : "",
    plan.nextYear.length ? c.carryCourses(plan.nextYear.length) : "",
    plan.locker.number || plan.locker.gym || plan.locker.chromebook ? c.carryLocker : "",
    plan.agenda.length ? c.carryDates(plan.agenda.length) : ""
  ].filter(Boolean).join(" · ");
  const action = !planState() ? `<p class="muted" style="margin:0 0 12px;">${c.planNotHere}</p>`
    : planNeedsApple() ? `<p class="muted" style="margin:0 0 12px;">${c.planAppleBody}</p><button type="button" class="primary" data-plan-act="apple" data-fk="apple">${c.appleStepTitle}</button>`
    : `<button type="button" class="primary" data-plan-act="carrySend" data-fk="carry-send">${c.carrySend}</button>`;
  return `<div class="card wide" id="planCarry"><div class="t">${c.carryTitle}</div>
    <p class="muted" style="margin:6px 0 4px;">${c.carryBody}</p><p class="s" style="margin:0 0 12px;">${escapeHtml(parts)}</p>
    ${action}<button type="button" class="ghost stack danger" data-plan-act="carryDrop" data-fk="carry-drop">${c.carryDrop}</button></div>`;
}

// What every page says under its content: where this lives and how changes travel.
function planFootNote() {
  const c = t();
  if (isGuestStudent()) return c.planStaysHere;
  const sentAt = Number(window._study && window._study.sentAt) || 0;
  const fresh = sentAt ? " " + c.planFromPhone(planWhen(sentAt)) : "";
  if (planNeedsApple()) return c.planChangeInApp + fresh;
  return c.planSyncNote + fresh;
}
function planAppleCard() {
  if (!planNeedsApple()) return "";
  const c = t();
  return `<div class="card wide"><div class="t">${c.planAppleTitle}</div><p class="muted" style="margin:6px 0 12px;">${c.planAppleBody}</p><button type="button" class="primary" data-plan-act="apple" data-fk="apple">${c.appleStepTitle}</button></div>`;
}
function planPage(body, footer) {
  return `${backBar(PLAN_HUB)}<div class="dash">${body}${planAppleCard()}<p class="muted plan-foot">${footer ? footer + " " : ""}${planFootNote()}</p></div>`;
}
// On an iPhone or iPad, "open the app" is a button that opens it at the right screen.
const PLAN_APP_ROUTES = { swipe: "home", credits: "credits", capstone: "capstone", nextyear: "next-year", locker: "locker", myagenda: "agenda", planning: "home", classes: "classes" };
function onAppleTouchDevice() {
  const nav = window.navigator || {};
  return /iPhone|iPad|iPod/.test(nav.userAgent || "") || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
}
function openAppButton(where) {
  const route = PLAN_APP_ROUTES[where];
  if (!route || !isPairedStudent() || !onAppleTouchDevice()) return "";
  return `<a class="primary open-app" href="whs://${route}" data-fk="open-app">${t().openWhsApp}</a>`;
}
function planWaiting() {
  const c = t();
  return `${backBar(PLAN_HUB)}<div class="dash">${emptyNote(c.planNotHereTitle, c.planNotHere)}${openAppButton(view)}</div>`;
}

// ---- Pages ----
function creditsTop(plan) {
  const c = t();
  return `<div class="t">${escapeHtml(c.creditsProgress(planCredits(planCreditsEarned(plan)), planCredits(plan.creditsRequired)))}</div>
      ${planBar(planCreditsEarned(plan), plan.creditsRequired)}
      <div class="s" style="margin-top:8px;">${plan.classOf2029 ? c.classOf2029Onward : c.classOf2026to2028}</div>`;
}
function creditsPage(plan) {
  const c = t();
  const edit = planEditable();
  const rows = plan.credits.map((row) => {
    const title = c[PLAN_CREDIT_KEYS[row.id]] || row.id;
    const step = (amount, sign, label) => `<button type="button" class="plan-step-btn" data-plan-act="credit" data-id="${escapeHtml(row.id)}" data-step="${amount}" data-fk="credit-${escapeHtml(row.id)}-${amount}" aria-label="${escapeHtml(label(title))}"${(amount < 0 && row.earned <= 0) || (amount > 0 && row.earned >= 12) ? " disabled" : ""}>${sign}</button>`;
    return `<div class="date-row">
      <div class="plan-row"><div><div class="t">${escapeHtml(title)}</div><div class="s">${escapeHtml(c.creditsNeeded(planCredits(row.required)))}</div></div>
        <span class="plan-stepper">${edit ? step(-0.5, "−", c.creditLess) : ""}<span class="plan-num">${escapeHtml(planCredits(row.earned))}</span>${edit ? step(0.5, "+", c.creditMore) : ""}</span></div>
      ${planBar(row.earned, row.required)}
    </div>`;
  }).join("");
  return planPage(`<div class="card wide">${creditsTop(plan)}</div>
    <p class="section">${c.creditCategories}</p>
    <div class="card wide date-list">${rows || `<p class="muted" style="margin:0;">${c.planNotHere}</p>`}</div>
    ${schoolLinkCard(SCHOOL_GRADUATION_URL, c.graduationRequirements, c.opensSchoolSite)}`, c.creditsFooter);
}
function capstonePage(plan) {
  const c = t();
  const edit = planEditable();
  const rows = plan.capstone.steps.map((step) => {
    const done = plan.capstone.done.includes(step);
    const title = (c.capstoneTitles && c.capstoneTitles[step]) || step;
    const note = plan.capstone.notes[step] || "";
    const mark = edit
      ? `<button type="button" class="plan-check" data-plan-act="step" data-id="${escapeHtml(step)}" data-fk="step-${escapeHtml(step)}" aria-pressed="${done}" aria-label="${escapeHtml(title)}">${done ? "✓" : ""}</button>`
      : `<span class="plan-check" aria-hidden="true">${done ? "✓" : ""}</span>`;
    const noteOpen = !!note || !!(window._planNotesOpen && window._planNotesOpen[step]);
    const noteBox = edit && !noteOpen
      ? `<button type="button" class="ghost plan-small plan-note-add" data-plan-act="noteOpen" data-id="${escapeHtml(step)}" data-fk="note-${escapeHtml(step)}" aria-label="${escapeHtml(c.capstoneNoteFor(title))}">${c.capstoneAddNote}</button>`
      : edit
      ? `<textarea class="plan-note-box" rows="2" maxlength="${PLAN_LIMITS.note}" data-plan-note="${escapeHtml(step)}" data-fk="note-${escapeHtml(step)}" placeholder="${escapeHtml(c.capstoneNotePlaceholder)}" aria-label="${escapeHtml(c.capstoneNoteFor(title))}">${escapeHtml(note)}</textarea>`
      : (note ? `<div class="plan-note">${escapeHtml(note)}</div>` : "");
    return `<div class="date-row plan-step${done ? " done" : ""}">
        ${mark}
        <div class="plan-step-body"><div class="t">${escapeHtml(title)}<span class="sr-only"> · ${done ? c.capstoneDone : c.capstoneNotDone}</span></div>
          <div class="s">${escapeHtml((c.capstoneDetails && c.capstoneDetails[step]) || "")}</div>
          ${noteBox}</div>
      </div>`;
  }).join("");
  return planPage(`<div class="card wide">
      <div class="t">${escapeHtml(c.capstoneProgress(plan.capstone.done.length, plan.capstone.steps.length))}</div>
      ${planBar(plan.capstone.done.length, plan.capstone.steps.length)}
    </div>
    <p class="section">${c.capstoneSteps}</p>
    <div class="card wide date-list">${rows || `<p class="muted" style="margin:0;">${c.planNotHere}</p>`}</div>`, c.capstoneFooter);
}
function planRecommendedCredits(plan) {
  return plan.nextYearGrade && plan.nextYearGrade <= 10 ? 7 : 6;
}
function nextYearTop(plan) {
  const c = t();
  const edit = planEditable();
  const recommended = planRecommendedCredits(plan);
  const rows = plan.nextYear.map((row) => `<div class="date-row plan-row">
      <div><div class="t">${escapeHtml(row.title)}</div><div class="s">${escapeHtml([row.code && "#" + row.code, planLevel(row.level), c.creditAmount(planCredits(row.credits), row.halfYear)].filter(Boolean).join(" · "))}</div></div>
      ${edit && row.id ? `<button type="button" class="ghost plan-small" data-plan-act="courseRemove" data-id="${escapeHtml(row.id)}" data-fk="course-remove-${escapeHtml(row.id)}" aria-label="${escapeHtml(c.planRemoveNamed(row.title))}">${c.planRemove}</button>` : ""}
    </div>`).join("");
  return `<div class="card wide">
      <div class="t">${escapeHtml(c.draftCredits(planCredits(planNextYearCredits(plan)), planCredits(recommended)))}</div>
      ${planBar(planNextYearCredits(plan), recommended)}
      ${plan.nextYearGrade ? `<div class="s" style="margin-top:8px;">${escapeHtml(c.nextYearForGrade(plan.nextYearGrade))}</div>` : ""}
    </div>
    <p class="section">${c.nextYearDraft}</p>
    ${plan.nextYear.length ? `<div class="card wide date-list">${rows}</div>` : emptyNote(c.nextYearEmpty, edit ? c.nextYearEmptyPick : c.nextYearEmptyNote)}`;
}
function nextYearPage(plan) {
  const c = t();
  const picker = planEditable() ? `<p class="section">${c.nextYearAdd}</p>
    <div class="card wide"><label class="sr-only" for="planCourseQuery">${c.nextYearSearch}</label><input id="planCourseQuery" type="search" placeholder="${escapeHtml(c.nextYearSearch)}" autocomplete="off" data-fk="course-query">
      <p class="error" id="planCourseError" role="alert"></p>
      <div id="planCourseList" class="plan-courses"><p class="muted" style="margin:12px 0 0;">${c.loadingShort}</p></div></div>` : "";
  return planPage(`<div id="planNextYearTop" class="dash wide">${nextYearTop(plan)}</div>${picker}
    ${schoolLinkCard(SCHOOL_PROGRAM_URL, c.programOfStudies, c.opensGoogleDoc)}`, c.nextYearFooter);
}
function lockerPage(plan) {
  const c = t();
  const any = plan.locker.number || plan.locker.gym || plan.locker.chromebook;
  if (planEditable()) {
    const field = (key, label, value) => `<label class="sheet-field"><span>${label}</span><input type="text" maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" data-plan-locker="${key}" data-fk="locker-${key}" value="${escapeHtml(value)}"></label>`;
    return planPage(`<div class="card wide">
        ${field("number", c.lockerNumber, plan.locker.number)}
        ${field("gym", c.gymLockerNumber, plan.locker.gym)}
        ${field("chromebook", c.chromebookName, plan.locker.chromebook)}
      </div>`, isGuestStudent() ? c.lockerFooterGuest : c.lockerFooter);
  }
  const row = (label, value) => `<div class="date-row plan-row"><div class="t">${label}</div><span class="plan-num">${escapeHtml(value || "–")}</span></div>`;
  return planPage(any ? `<div class="card wide date-list">
      ${row(c.lockerNumber, plan.locker.number)}
      ${row(c.gymLockerNumber, plan.locker.gym)}
      ${row(c.chromebookName, plan.locker.chromebook)}
    </div>` : emptyNote(c.lockerEmpty, c.lockerEmptyNote), isGuestStudent() ? c.lockerFooterGuest : c.lockerFooter);
}
function agendaPage(plan) {
  const c = t();
  const edit = planEditable();
  const split = planAgendaSplit(plan);
  const rows = (list) => list.map((row) => `<div class="date-row plan-row">
      <div><div class="s">${escapeHtml(schoolDateLine(planDayDate(row.day)))}</div><div class="t">${escapeHtml(row.title)}</div>${row.details ? `<div class="plan-note">${escapeHtml(row.details)}</div>` : ""}</div>
      ${edit && row.id ? `<button type="button" class="ghost plan-small" data-plan-act="agendaRemove" data-id="${escapeHtml(row.id)}" data-fk="agenda-remove-${escapeHtml(row.id)}" aria-label="${escapeHtml(c.planRemoveNamed(row.title))}">${c.planRemove}</button>` : ""}
    </div>`).join("");
  const form = edit ? `<div class="card wide">
      <div class="t" style="margin-bottom:12px;">${c.agendaAddTitle}</div>
      <label class="sheet-field"><span>${c.agendaWhat}</span><input id="planAgendaTitle" type="text" maxlength="${PLAN_LIMITS.line}" autocomplete="off" data-fk="agenda-title"></label>
      <label class="sheet-field"><span>${c.agendaWhen}</span><input id="planAgendaDay" type="date" data-fk="agenda-day"></label>
      <p class="muted">${c.agendaPrivacy}</p>
      <label class="sheet-field"><span>${c.agendaDetails}</span><textarea id="planAgendaDetails" rows="2" maxlength="${PLAN_LIMITS.note}"></textarea></label>
      <p class="error" id="planAgendaError" role="alert"></p>
      <button type="button" class="primary" data-plan-act="agendaAdd" data-fk="agenda-add">${c.agendaAdd}</button>
    </div>` : "";
  return planPage(`${form}<p class="section">${c.agendaUpcoming}</p>${split.upcoming.length ? `<div class="card wide date-list">${rows(split.upcoming)}</div>` : emptyNote(c.agendaNothingAhead, edit ? c.agendaNothingAheadAdd : c.agendaNothingAheadNote)}
    ${split.earlier.length ? `<p class="section">${c.agendaEarlier}</p><div class="card wide date-list past">${rows(split.earlier)}</div>` : ""}
    <button class="card action wide" type="button" data-go="dates"><div class="row-item"><div><div class="t">${c.importantDates}</div><div class="s note">${c.agendaSchoolDatesNote}</div></div><span class="chev" aria-hidden="true">›</span></div></button>`, isGuestStudent() ? "" : c.agendaFooter);
}

function renderPlan() {
  paintPlanNotice();
  if (view === PLAN_HUB) {
    const hub = document.getElementById("view-" + PLAN_HUB);
    if (hub) hub.innerHTML = planHubPage();
    return;
  }
  if (!PLAN_VIEWS.includes(view)) return;
  const node = document.getElementById("view-" + view);
  if (!node) return;
  const plan = planState();
  if (!plan) {
    node.innerHTML = planWaiting();
    return;
  }
  // A button that was just pressed keeps the keyboard's place after the page is redrawn.
  const active = document.activeElement && node.contains(document.activeElement) ? document.activeElement : null;
  const focused = active ? active.getAttribute("data-fk") : "";
  // What is being typed stays typed: the box in use, and the forms that are only read when sent.
  const typing = active && /^(INPUT|TEXTAREA)$/.test(active.tagName) && active.type !== "checkbox" ? { value: active.value, start: active.selectionStart, end: active.selectionEnd } : null;
  const kept = {};
  PLAN_KEPT_FIELDS.forEach((id) => { const box = document.getElementById(id); if (box && node.contains(box)) kept[id] = box.value; });
  const pages = { credits: creditsPage, capstone: capstonePage, nextyear: nextYearPage, locker: lockerPage, myagenda: agendaPage };
  node.innerHTML = pages[view](plan);
  if (focused) {
    const again = Array.from(node.querySelectorAll("[data-fk]")).find((item) => item.getAttribute("data-fk") === focused && !item.disabled);
    if (again) again.focus();
    if (again && typing && again.tagName === active.tagName) {
      again.value = typing.value;
      try { again.setSelectionRange(typing.start, typing.end); } catch (_) {}
    }
  }
  Object.keys(kept).forEach((id) => { const box = document.getElementById(id); if (box && kept[id]) box.value = kept[id]; });
  if (view === "nextyear" && planEditable()) loadCourseCatalog();
}

// ---- Next year's course picker (the 2026–27 Program of Studies, the same list as the app) ----
async function loadCourseCatalog() {
  if (!window._courseCatalog) {
    try {
      const response = await fetch("./program-of-studies.json");
      const rows = await response.json();
      window._courseCatalog = (Array.isArray(rows) ? rows : []).filter((row) => planIsObject(row) && row.id && row.title).map((row) => Object.assign(planCourseRow(row), {
        department: planText(row.department, PLAN_LIMITS.id), grades: Array.isArray(row.grades) ? row.grades.map(Number) : [],
        prerequisite: planText(row.prerequisite, 300)
      }));
    } catch (_) {
      window._courseCatalog = null;
    }
  }
  paintCoursePicker();
}
function courseMatches(course, query, grade) {
  if (grade && course.grades.length && !course.grades.includes(grade)) return false;
  return !query || (course.title + " " + course.code).toLowerCase().includes(query);
}
function paintCoursePicker() {
  const node = document.getElementById("planCourseList");
  const plan = planState();
  if (!node || !plan) return;
  const c = t();
  if (!window._courseCatalog) {
    node.innerHTML = `<p class="muted" style="margin:12px 0 0;">${c.nextYearCatalogFail}</p>`;
    return;
  }
  const query = ((document.getElementById("planCourseQuery") || {}).value || "").trim().toLowerCase();
  const chosen = new Set(plan.nextYear.map((row) => row.id));
  const open = node.querySelector("details")
    ? new Set(Array.from(node.querySelectorAll("details[open]")).map((item) => item.getAttribute("data-dept")))
    : new Set(window._planDeptsOpen || []);
  window._planDeptsOpen = Array.from(open);
  const ticking = document.activeElement && node.contains(document.activeElement) ? document.activeElement.getAttribute("data-plan-course") : "";
  const groups = PLAN_DEPARTMENTS.map((dept) => [dept, window._courseCatalog.filter((course) => course.department === dept && courseMatches(course, query, plan.nextYearGrade))]).filter((group) => group[1].length);
  node.innerHTML = groups.length ? groups.map(([dept, courses]) => `<details class="plan-dept" data-dept="${dept}"${query || open.has(dept) ? " open" : ""}>
      <summary>${escapeHtml((c.planDepartments && c.planDepartments[dept]) || dept)} <span class="s">${courses.length}</span></summary>
      ${courses.map((course) => `<label class="plan-course"><input type="checkbox" data-plan-course="${escapeHtml(course.id)}"${chosen.has(course.id) ? " checked" : ""}>
        <span><span class="t">${escapeHtml(course.title)}</span><span class="s">${escapeHtml(["#" + course.code, planLevel(course.level), c.creditAmount(planCredits(course.credits), course.halfYear)].join(" · "))}</span>${course.prerequisite ? `<span class="s">${escapeHtml(c.coursePrerequisite(course.prerequisite))}</span>` : ""}</span></label>`).join("")}
    </details>`).join("") : `<p class="muted" style="margin:12px 0 0;">${c.nextYearNoMatch}</p>`;
  if (ticking) {
    const again = Array.from(node.querySelectorAll("[data-plan-course]")).find((item) => item.getAttribute("data-plan-course") === ticking);
    if (again) again.focus();
  }
}
function setCourseChosen(id, chosen) {
  const plan = planState();
  if (!plan) return;
  const course = (window._courseCatalog || []).find((row) => row.id === id);
  let list = plan.nextYear.filter((row) => row.id !== id);
  const full = document.getElementById("planCourseError");
  if (full) full.textContent = "";
  if (chosen && (!course || list.length >= PLAN_LIMITS.courses)) {
    // Nothing was added: say why, and take the tick back off.
    if (full && course) full.textContent = t().nextYearFull;
    paintCoursePicker();
    return;
  }
  if (chosen) list = list.concat([planCourseRow(course)]);
  dropPlanUndo();
  paintPlanNotice();
  // Only the top of the page is redrawn, so the open department and the scroll position stay put.
  if (!planEdit({ nextYear: list }, true)) return;
  if (isGuestStudent() || parsePlanPatch(window._planPatch)) {
    const top = document.getElementById("planNextYearTop");
    if (top) top.innerHTML = nextYearTop(planState());
  }
  paintCoursePicker();
}

// ---- Clicks and typed changes on these pages (called from app.js) ----
function planClick(target) {
  const act = target.getAttribute("data-plan-act");
  const id = target.getAttribute("data-id") || "";
  const plan = planState();
  if (act === "apple") { planAppleAction(); return; }
  if (act === "retry") { flushPlanEdits(); return; }
  if (act === "dismiss") { setPlanStatus(""); return; }
  if (act === "carryDrop") {
    askSheet(t().carryDropTitle, t().carryDropBody, t().carryDrop).then((yes) => {
      if (!yes) return;
      dropCarriedPlan();
      renderPlan();
    });
    return;
  }
  if (act === "carrySend") {
    const kept = carriedPlan();
    const patch = kept && carriedPlanPatch(kept);
    // Sent like any other change made here; the copy in this browser goes once it is on its way.
    if (patch && planEdit(patch)) dropCarriedPlan();
    renderPlan();
    return;
  }
  if (act === "undo") {
    const offered = window._planUndo;
    dropPlanUndo();
    const back = typeof offered === "function" ? offered() : offered;
    if (back) planEdit(back);
    paintPlanNotice();
    return;
  }
  if (!plan) return;
  if (act === "noteOpen") {
    window._planNotesOpen = Object.assign({}, window._planNotesOpen, { [id]: true });
    renderPlan();
    return;
  }
  dropPlanUndo();
  if (act === "credit") {
    const row = plan.credits.find((item) => item.id === id);
    if (row) planEdit({ credits: { [id]: Math.min(Math.max(row.earned + Number(target.getAttribute("data-step")), 0), 12) } });
  }
  if (act === "step") planEdit({ capstone: { done: { [id]: !plan.capstone.done.includes(id) }, notes: {} } });
  if (act === "courseRemove") {
    const gone = plan.nextYear.find((row) => row.id === id);
    // Undo puts back only this course, so courses picked in the meantime stay picked.
    if (planEdit({ nextYear: plan.nextYear.filter((row) => row.id !== id) }) && gone) {
      offerPlanUndo(() => {
        const now = planState();
        if (!now || now.nextYear.some((row) => row.id === gone.id) || now.nextYear.length >= PLAN_LIMITS.courses) return null;
        return { nextYear: now.nextYear.concat([gone]) };
      });
    }
  }
  if (act === "agendaRemove") {
    const row = plan.agenda.find((item) => item.id === id);
    if (planEdit({ agenda: { add: [], remove: [id] } }) && row) offerPlanUndo({ agenda: { add: [row], remove: [] } });
  }
  if (act === "agendaAdd") {
    const title = planText((document.getElementById("planAgendaTitle") || {}).value, PLAN_LIMITS.line);
    const day = (document.getElementById("planAgendaDay") || {}).value || "";
    const details = planText((document.getElementById("planAgendaDetails") || {}).value, PLAN_LIMITS.note);
    const error = document.getElementById("planAgendaError");
    if (!title || !planIsDay(day)) {
      if (error) error.textContent = t().agendaNeedBoth;
      return;
    }
    if (plan.agenda.length >= PLAN_LIMITS.events) {
      if (error) error.textContent = t().agendaFull;
      return;
    }
    ["planAgendaTitle", "planAgendaDay", "planAgendaDetails"].forEach((field) => { const box = document.getElementById(field); if (box) box.value = ""; });
    planEdit({ agenda: { add: [{ id: planNewId(), title, details, day }], remove: [] } });
  }
}
// True when the changed field was one of these pages' own.
function planChanged(target) {
  if (!target || !target.getAttribute) return false;
  const note = target.getAttribute("data-plan-note");
  if (note) { planEdit({ capstone: { done: {}, notes: { [note]: String(target.value || "") } } }, true); return true; }
  const locker = target.getAttribute("data-plan-locker");
  if (locker) { planEdit({ locker: { [locker]: String(target.value || "") } }, true); return true; }
  const course = target.getAttribute("data-plan-course");
  if (course) { setCourseChosen(course, !!target.checked); return true; }
  return false;
}
