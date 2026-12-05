// A student's own planning details, shown to a student paired with the WHS app: graduation credits,
// the capstone checklist, next year's draft schedule, locker and Chromebook numbers, and their agenda.
// The app puts them inside the study file, locked with the student's WHS Web Code, so this site only
// ever shows them; they are changed in the app. Locker combinations are never sent here.
const PLAN_LIMITS = { credits: 12, steps: 16, courses: 24, events: 120, line: 120, note: 2000 };
const PLAN_CREDIT_KEYS = {
  humanities: "creditHumanities", stem: "creditSTEM", peHealth: "creditPEHealth", worldLanguage: "creditWorldLanguage",
  personalFinance: "creditPersonalFinance", capstone: "creditCapstone", electives: "creditElectives"
};
const PLAN_VIEWS = ["credits", "capstone", "nextyear", "locker", "myagenda"];

function planText(value, limit) {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}
function planAmount(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(Math.max(number, 0), 99) : 0;
}
// Whatever the file holds is treated as untrusted: only the known shape, sizes and types get through.
function parsePlan(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const list = (value) => (Array.isArray(value) ? value : []);
  const capstone = raw.capstone && typeof raw.capstone === "object" ? raw.capstone : {};
  const steps = list(capstone.steps).map((step) => planText(step, 40)).filter(Boolean).slice(0, PLAN_LIMITS.steps);
  const notes = {};
  steps.forEach((step) => {
    const note = capstone.notes && typeof capstone.notes === "object" ? planText(capstone.notes[step], PLAN_LIMITS.note) : "";
    if (note) notes[step] = note;
  });
  const locker = raw.locker && typeof raw.locker === "object" ? raw.locker : {};
  return {
    credits: list(raw.credits).filter((row) => row && typeof row === "object" && planText(row.id, 40)).slice(0, PLAN_LIMITS.credits)
      .map((row) => ({ id: planText(row.id, 40), earned: planAmount(row.earned), required: planAmount(row.required) })),
    creditsRequired: planAmount(raw.creditsRequired),
    classOf2029: raw.classOf2029 === true,
    capstone: { steps, done: list(capstone.done).filter((step) => steps.includes(step)), notes },
    nextYear: list(raw.nextYear).filter((row) => row && typeof row === "object" && planText(row.title, PLAN_LIMITS.line)).slice(0, PLAN_LIMITS.courses)
      .map((row) => ({
        code: planText(row.code, PLAN_LIMITS.line), title: planText(row.title, PLAN_LIMITS.line),
        credits: planAmount(row.credits), level: planText(row.level, PLAN_LIMITS.line), halfYear: row.halfYear === true
      })),
    nextYearGrade: Math.min(Math.max(Math.round(Number(raw.nextYearGrade)) || 0, 0), 12),
    locker: { number: planText(locker.number, PLAN_LIMITS.line), gym: planText(locker.gym, PLAN_LIMITS.line), chromebook: planText(locker.chromebook, PLAN_LIMITS.line) },
    agenda: list(raw.agenda).filter((row) => row && typeof row === "object" && planText(row.title, PLAN_LIMITS.line) && /^\d{4}-\d{2}-\d{2}$/.test(String(row.day || "")))
      .slice(0, PLAN_LIMITS.events)
      .map((row) => ({ title: planText(row.title, PLAN_LIMITS.line), details: planText(row.details, PLAN_LIMITS.note), day: row.day }))
      .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
  };
}

function planState() {
  return (window._study && window._study.plan) || null;
}
// Only a student paired with the app has these; a website-only student has no app to send them.
function canSeePlan() {
  return isPairedStudent();
}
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
// The same split as the app: today and later first, then the last two weeks.
function planAgendaSplit(plan, now) {
  const today = schoolDayStamp(now || new Date());
  const stamp = (row) => schoolDayStamp(planDayDate(row.day));
  return { upcoming: plan.agenda.filter((row) => stamp(row) >= today), earlier: plan.agenda.filter((row) => stamp(row) < today).reverse() };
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
function planSection() {
  if (!canSeePlan()) return "";
  const c = t();
  const titles = { credits: c.creditTracker, capstone: c.capstonePlanner, nextyear: c.nextYearSchedule, locker: c.lockerAndDevice, myagenda: c.myAgenda };
  return `<p class="section">${c.morePlanning}</p>` + PLAN_VIEWS.map((id) =>
    `<button class="card action wide" type="button" data-go="${id}"><div class="row-item"><div><div class="t">${titles[id]}</div><div class="s note" data-plan-line="${id}">${escapeHtml(planCardLine(id))}</div></div><span class="chev" aria-hidden="true">›</span></div></button>`).join("");
}
function refreshPlanLines() {
  document.querySelectorAll("[data-plan-line]").forEach((node) => {
    node.textContent = planCardLine(node.getAttribute("data-plan-line"));
  });
}

function planPage(body, footer) {
  return `${backBar("more")}<div class="dash">${body}<p class="muted plan-foot">${footer ? footer + " " : ""}${t().planChangeInApp}</p></div>`;
}
function planWaiting() {
  const c = t();
  return `${backBar("more")}<div class="dash">${emptyNote(c.planNotHereTitle, c.planNotHere)}</div>`;
}

function creditsPage(plan) {
  const c = t();
  const rows = plan.credits.map((row) => `<div class="date-row">
      <div class="plan-row"><div><div class="t">${escapeHtml(c[PLAN_CREDIT_KEYS[row.id]] || row.id)}</div><div class="s">${escapeHtml(c.creditsNeeded(planCredits(row.required)))}</div></div><span class="plan-num">${escapeHtml(planCredits(row.earned))}</span></div>
      ${planBar(row.earned, row.required)}
    </div>`).join("");
  return planPage(`<div class="card wide">
      <div class="t">${escapeHtml(c.creditsProgress(planCredits(planCreditsEarned(plan)), planCredits(plan.creditsRequired)))}</div>
      ${planBar(planCreditsEarned(plan), plan.creditsRequired)}
      <div class="s" style="margin-top:8px;">${plan.classOf2029 ? c.classOf2029Onward : c.classOf2026to2028}</div>
    </div>
    <p class="section">${c.creditCategories}</p>
    <div class="card wide date-list">${rows || `<p class="muted" style="margin:0;">${c.planNotHere}</p>`}</div>
    ${schoolLinkCard(SCHOOL_GRADUATION_URL, c.graduationRequirements, c.opensSchoolSite)}`, c.creditsFooter);
}
function capstonePage(plan) {
  const c = t();
  const rows = plan.capstone.steps.map((step) => {
    const done = plan.capstone.done.includes(step);
    const title = (c.capstoneTitles && c.capstoneTitles[step]) || step;
    const note = plan.capstone.notes[step];
    return `<div class="date-row plan-step${done ? " done" : ""}">
        <span class="plan-check" aria-hidden="true">${done ? "✓" : ""}</span>
        <div><div class="t">${escapeHtml(title)}<span class="sr-only"> · ${done ? c.capstoneDone : c.capstoneNotDone}</span></div>
          <div class="s">${escapeHtml((c.capstoneDetails && c.capstoneDetails[step]) || "")}</div>
          ${note ? `<div class="plan-note">${escapeHtml(note)}</div>` : ""}</div>
      </div>`;
  }).join("");
  return planPage(`<div class="card wide">
      <div class="t">${escapeHtml(c.capstoneProgress(plan.capstone.done.length, plan.capstone.steps.length))}</div>
      ${planBar(plan.capstone.done.length, plan.capstone.steps.length)}
    </div>
    <p class="section">${c.capstoneSteps}</p>
    <div class="card wide date-list">${rows || `<p class="muted" style="margin:0;">${c.planNotHere}</p>`}</div>`, c.capstoneFooter);
}
function nextYearPage(plan) {
  const c = t();
  const recommended = plan.nextYearGrade && plan.nextYearGrade <= 10 ? 7 : 6;
  const rows = plan.nextYear.map((row) => `<div class="date-row plan-row">
      <div><div class="t">${escapeHtml(row.title)}</div><div class="s">${escapeHtml([row.code && "#" + row.code, levelLabel(row.level)].filter(Boolean).join(" · "))}</div></div>
      <span class="plan-side">${escapeHtml(c.creditAmount(planCredits(row.credits), row.halfYear))}</span>
    </div>`).join("");
  return planPage(`<div class="card wide">
      <div class="t">${escapeHtml(c.draftCredits(planCredits(planNextYearCredits(plan)), planCredits(recommended)))}</div>
      ${planBar(planNextYearCredits(plan), recommended)}
      ${plan.nextYearGrade ? `<div class="s" style="margin-top:8px;">${escapeHtml(c.nextYearForGrade(plan.nextYearGrade))}</div>` : ""}
    </div>
    <p class="section">${c.nextYearDraft}</p>
    ${plan.nextYear.length ? `<div class="card wide date-list">${rows}</div>` : emptyNote(c.nextYearEmpty, c.nextYearEmptyNote)}
    ${schoolLinkCard(SCHOOL_PROGRAM_URL, c.programOfStudies, c.opensGoogleDoc)}`, c.nextYearFooter);
}
function lockerPage(plan) {
  const c = t();
  const row = (label, value) => `<div class="date-row plan-row"><div class="t">${label}</div><span class="plan-num">${escapeHtml(value || "–")}</span></div>`;
  const any = plan.locker.number || plan.locker.gym || plan.locker.chromebook;
  return planPage(any ? `<div class="card wide date-list">
      ${row(c.lockerNumber, plan.locker.number)}
      ${row(c.gymLockerNumber, plan.locker.gym)}
      ${row(c.chromebookName, plan.locker.chromebook)}
    </div>` : emptyNote(c.lockerEmpty, c.lockerEmptyNote), c.lockerFooter);
}
function agendaPage(plan) {
  const c = t();
  const split = planAgendaSplit(plan);
  const rows = (list) => list.map((row) => `<div class="date-row"><div class="s">${escapeHtml(schoolDateLine(planDayDate(row.day)))}</div><div class="t">${escapeHtml(row.title)}</div>${row.details ? `<div class="plan-note">${escapeHtml(row.details)}</div>` : ""}</div>`).join("");
  return planPage(`${split.upcoming.length ? `<div class="card wide date-list">${rows(split.upcoming)}</div>` : emptyNote(c.agendaNothingAhead, c.agendaNothingAheadNote)}
    ${split.earlier.length ? `<p class="section">${c.agendaEarlier}</p><div class="card wide date-list past">${rows(split.earlier)}</div>` : ""}
    <button class="card action wide" type="button" data-go="dates"><div class="row-item"><div><div class="t">${c.importantDates}</div><div class="s note">${c.agendaSchoolDatesNote}</div></div><span class="chev" aria-hidden="true">›</span></div></button>`, c.agendaFooter);
}

function renderPlan() {
  if (!PLAN_VIEWS.includes(view)) return;
  const node = document.getElementById("view-" + view);
  if (!node) return;
  const plan = planState();
  if (!plan) {
    node.innerHTML = planWaiting();
    return;
  }
  const pages = { credits: creditsPage, capstone: capstonePage, nextyear: nextYearPage, locker: lockerPage, myagenda: agendaPage };
  node.innerHTML = pages[view](plan);
}
