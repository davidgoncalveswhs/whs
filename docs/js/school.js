// School reference pages: the same important dates and links the WHS app shows under More.
// Nothing here is about any one student, and nothing is read from or saved to CloudKit.
const SCHOOL_HANDBOOK = "./WHS-Student-Parent-Handbook-2026-27.pdf";
const SCHOOL_GRADUATION_URL = "https://highschool.watertownps.org/whs-academic-requirements";
const SCHOOL_PROGRAM_URL = "https://docs.google.com/document/d/1uM9ClmCAtO81hYZ7B2M1Wy7UKSTmFEtGW3B1vw3SR00/edit?tab=t.0";

// Must match DistrictDates.seedEntries in the app (SchoolLifeStore.swift): 2026-27 school year.
const SCHOOL_DATE_TITLES = {
  first9: ["First day · grade 9", "Primer día · 9.º grado"],
  first10: ["First day · grades 10–12", "Primer día · 10.º a 12.º grado"],
  labor: ["Labor Day", "Día del Trabajo"],
  openHouse: ["WHS Open House", "Casa abierta de WHS"],
  early: ["Early release · professional learning", "Salida temprana · capacitación docente"],
  columbus: ["Columbus / Indigenous Peoples’ Day", "Día de Colón / Día de los Pueblos Indígenas"],
  conferences: ["Conferences", "Reuniones con las familias"],
  veterans: ["Veterans Day", "Día de los Veteranos"],
  thanksgiving: ["Thanksgiving recess", "Receso de Acción de Gracias"],
  winterStart: ["Winter recess begins", "Comienza el receso de invierno"],
  winterEnd: ["Winter recess ends", "Termina el receso de invierno"],
  mlk: ["Martin Luther King, Jr. Day", "Día de Martin Luther King, Jr."],
  presidents: ["Presidents’ Day recess", "Receso del Día de los Presidentes"],
  goodFriday: ["Good Friday", "Viernes Santo"],
  spring: ["Spring recess", "Receso de primavera"],
  memorial: ["Memorial Day", "Día de los Caídos"],
  last: ["Last day of school", "Último día de clases"]
};
const SCHOOL_DATE_DETAILS = {
  opening: ["WHS · Teacher professional learning / opening", "WHS · Capacitación docente / apertura"],
  none: ["No school", "No hay clases"],
  whsOnly: ["Watertown High School only", "Solo Watertown High School"],
  early: ["WHS students dismiss early", "Los estudiantes de WHS salen temprano"],
  confDay: ["No school for students · 8–11 a.m. and 12–3 p.m.", "No hay clases para estudiantes · 8–11 a. m. y 12–3 p. m."],
  confEvening: ["5–7 p.m. · WHS (all schools)", "5–7 p. m. · WHS (todas las escuelas)"],
  throughJan1: ["No school through January 1", "No hay clases hasta el 1 de enero"],
  returnJan4: ["No school · students return January 4", "No hay clases · los estudiantes regresan el 4 de enero"],
  confAfternoon: ["Afternoon · early dismissal", "Por la tarde · salida temprana"],
  throughApr16: ["No school through April 16", "No hay clases hasta el 16 de abril"],
  lastDay: ["WHS · early dismissal · snow makeup June 15–25 if needed", "WHS · salida temprana · recuperación por nieve del 15 al 25 de junio si hace falta"]
};
const SCHOOL_DATES = [
  ["2026-08-31", "first9", "opening"], ["2026-09-01", "first10", "opening"], ["2026-09-07", "labor", "none"],
  ["2026-09-16", "openHouse", "whsOnly"], ["2026-09-24", "early", "early"], ["2026-10-08", "early", "early"],
  ["2026-10-12", "columbus", "none"], ["2026-10-22", "early", "early"], ["2026-11-03", "conferences", "confDay"],
  ["2026-11-05", "conferences", "confEvening"], ["2026-11-11", "veterans", "none"], ["2026-11-25", "thanksgiving", "none"],
  ["2026-11-26", "thanksgiving", "none"], ["2026-11-27", "thanksgiving", "none"], ["2026-12-10", "early", "early"],
  ["2026-12-23", "winterStart", "throughJan1"], ["2027-01-01", "winterEnd", "returnJan4"], ["2027-01-14", "early", "early"],
  ["2027-01-18", "mlk", "none"], ["2027-01-28", "early", "early"], ["2027-02-11", "early", "early"],
  ["2027-02-15", "presidents", "none"], ["2027-02-16", "presidents", "none"], ["2027-02-25", "early", "early"],
  ["2027-03-10", "conferences", "confAfternoon"], ["2027-03-11", "conferences", "confEvening"], ["2027-03-25", "early", "early"],
  ["2027-03-26", "goodFriday", "none"], ["2027-04-12", "spring", "throughApr16"], ["2027-05-13", "early", "early"],
  ["2027-05-31", "memorial", "none"], ["2027-06-14", "last", "lastDay"]
];
// Every date with its words in the current language: [{ day, date, title, details }].
function schoolDates() {
  const pick = lang === "es" ? 1 : 0;
  return SCHOOL_DATES.map(([day, title, details]) => {
    const [y, m, d] = day.split("-").map(Number);
    return { day, date: new Date(y, m - 1, d), title: SCHOOL_DATE_TITLES[title][pick], details: SCHOOL_DATE_DETAILS[details][pick] };
  });
}
function schoolDayStamp(now) {
  const today = now || new Date();
  return [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");
}
// Today's and later dates first, in order; then the ones already past.
function schoolDatesSplit(now) {
  const stamp = schoolDayStamp(now);
  const all = schoolDates();
  return { upcoming: all.filter((item) => item.day >= stamp), past: all.filter((item) => item.day < stamp) };
}
function schoolDateLine(date) {
  const text = date.toLocaleDateString(lang === "es" ? "es-US" : "en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  return text.charAt(0).toUpperCase() + text.slice(1);
}
function schoolDateRows(items) {
  return items.map((item) => `<div class="date-row">
      <div class="t">${escapeHtml(item.title)}</div>
      <div class="s">${escapeHtml(schoolDateLine(item.date))}</div>
      <div class="s note">${escapeHtml(item.details)}</div>
    </div>`).join("");
}
function renderDates() {
  const c = t();
  const node = document.getElementById("view-dates");
  if (!node) return;
  const { upcoming, past } = schoolDatesSplit();
  node.innerHTML = `${backBar(cameFrom("dates", "more"))}
    <div class="dash">
      <div class="card wide date-list">${upcoming.length ? schoolDateRows(upcoming) : `<p class="muted" style="margin:0;">${c.datesNoneLeft}</p>`}</div>
      ${past.length ? `<p class="section">${c.datesEarlier}</p><div class="card wide date-list past">${schoolDateRows(past)}</div>` : ""}
    </div>`;
}
// The School section on More: the same entries as the app's More tab.
function schoolLinkCard(href, title, note) {
  return `<a class="card action wide school-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"><div class="row-item"><div><div class="t">${escapeHtml(title)}</div><div class="s note">${escapeHtml(note)}</div></div><span class="chev" aria-hidden="true">↗</span></div></a>`;
}
function schoolSection() {
  const c = t();
  const next = schoolDatesSplit().upcoming[0];
  const nextLine = next ? `${next.title} · ${next.date.toLocaleDateString(lang === "es" ? "es-US" : "en-US", { month: "long", day: "numeric" })}` : c.datesNoneLeft;
  return `<p class="section">${c.moreSchool}</p>
      <button class="card action wide" type="button" data-go="dates"><div class="row-item"><div><div class="t">${c.importantDates}</div><div class="s note">${escapeHtml(nextLine)}</div></div><span class="chev" aria-hidden="true">›</span></div></button>
      ${schoolLinkCard(SCHOOL_HANDBOOK, c.handbookTitle, c.handbookNote)}
      ${schoolLinkCard(SCHOOL_GRADUATION_URL, c.graduationRequirements, c.opensSchoolSite)}
      ${schoolLinkCard(SCHOOL_PROGRAM_URL, c.programOfStudies, c.opensGoogleDoc)}`;
}

// ---- GPA estimator: the same arithmetic as the app (ClassStore.gpaEstimate) ----
// It uses the letter grades already kept with each class. A student paired with the app sees the
// grades set there; a student who uses only this website sets them here, and they stay in this browser.
const GRADE_POINTS = { "A": 4.0, "A-": 3.7, "B+": 3.3, "B": 3.0, "B-": 2.7, "C+": 2.3, "C": 2.0, "C-": 1.7, "D+": 1.3, "D": 1.0, "D-": 0.7, "F": 0 };
const LEVEL_GPA_BOOST = { "Honors": 0.5, "AP": 1.0, "ECE": 1.0, "Dual Enrollment": 1.0 };
// { unweighted, weighted, graded } or null when no class has a letter grade. Each class counts equally.
function gpaEstimate(classes) {
  const rows = (classes || []).filter((course) => course && Object.prototype.hasOwnProperty.call(GRADE_POINTS, String(course.letterGrade || "")))
    .map((course) => {
      const unweighted = GRADE_POINTS[course.letterGrade];
      return { unweighted, weighted: Math.min(unweighted + (LEVEL_GPA_BOOST[course.courseLevel] || 0), 5.0) };
    });
  if (!rows.length) return null;
  const mean = (key) => rows.reduce((sum, row) => sum + row[key], 0) / rows.length;
  return { unweighted: mean("unweighted"), weighted: mean("weighted"), graded: rows.length };
}
function gpaNumber(value) {
  return value.toLocaleString(lang === "es" ? "es-US" : "en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function gpaSummaryLine() {
  const estimate = gpaEstimate(studyState().classes);
  return estimate ? t().gpaSummary(gpaNumber(estimate.unweighted), gpaNumber(estimate.weighted)) : t().gpaAddGrades;
}
function canUseGpa() {
  return isPairedStudent() || isGuestStudent();
}
function gpaCard() {
  if (!canUseGpa()) return "";
  return `<button class="card action wide" type="button" data-go="gpa"><div class="row-item"><div><div class="t">${t().gpaEstimator}</div><div class="s note" id="gpaCardSub">${escapeHtml(gpaSummaryLine())}</div></div><span class="chev" aria-hidden="true">›</span></div></button>`;
}
function renderGpa() {
  const node = document.getElementById("view-gpa");
  if (!(node && view === "gpa")) return;
  const c = t();
  const courses = studyState().classes;
  const estimate = gpaEstimate(courses);
  const canEdit = canEditClassesOnSite();
  const stat = (label, value) => `<div class="gpa-stat"><div class="gpa-num">${escapeHtml(gpaNumber(value))}</div><div class="s">${label}</div></div>`;
  const gradeControl = (course) => canEdit
    ? `<select class="gpa-grade" data-grade-for="${escapeHtml(course.id)}" aria-label="${escapeHtml(c.gradeForClass(course.subject || ""))}"><option value="">${c.gpaNoGrade}</option>${Object.keys(GRADE_POINTS).map((grade) => `<option value="${grade}"${course.letterGrade === grade ? " selected" : ""}>${grade}</option>`).join("")}</select>`
    : `<span class="gpa-grade-shown">${escapeHtml(Object.prototype.hasOwnProperty.call(GRADE_POINTS, String(course.letterGrade || "")) ? course.letterGrade : "–")}</span>`;
  node.innerHTML = `${backBar("classes")}
    <div class="dash">
      <div class="card wide">
        ${estimate ? `<div class="gpa-stats">${stat(c.gpaUnweighted, estimate.unweighted)}${stat(c.gpaWeighted, estimate.weighted)}</div>` : `<p class="muted" style="margin:0;">${canEdit ? c.gpaEmpty : c.gpaEmptyPaired}</p>`}
        <p class="muted" style="margin:12px 0 0;font-size:0.875rem;">${c.gpaFooter} ${canEdit ? c.gpaStoredHere : c.gpaFromApp}</p>
      </div>
      <p class="section">${c.gpaClasses}</p>
      <div class="card wide date-list">${courses.length ? courses.map((course) => `<div class="date-row gpa-row">
          <div><div class="t">${escapeHtml(course.subject || c.classesTile)}</div><div class="s">${escapeHtml([course.teacher, levelLabel(course.courseLevel)].filter(Boolean).join(" · "))}</div></div>
          ${gradeControl(course)}
        </div>`).join("") : `<p class="muted" style="margin:0;">${canEdit ? c.gpaNeedClasses : c.noClasses}</p>`}</div>
    </div>`;
}
// A website-only student picked a grade (or cleared it) for one of their classes.
function setGuestLetterGrade(id, grade) {
  if (!canEditClassesOnSite()) return;
  const classes = guestClassList();
  const index = classes.findIndex((item) => item.id === id);
  if (index < 0) return;
  classes[index] = Object.assign({}, classes[index], { letterGrade: Object.prototype.hasOwnProperty.call(GRADE_POINTS, grade) ? grade : "" });
  persistGuestClasses(classes);
  if (view === "gpa") renderGpa();
}
