// In-page checks for the WHS website. tests/web/run.mjs loads the site and runs these.
// CloudKit is stubbed, so nothing here talks to the real database.
window.runWhsChecks = async function runWhsChecks() {
  const failed = [];
  let passed = 0;
  const check = (ok, name) => { if (ok) passed += 1; else failed.push(name); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const saved = {};
  const stub = (name, fn) => { if (!(name in saved)) saved[name] = window[name]; window[name] = fn; };
  const restore = () => { Object.keys(saved).forEach((k) => { window[k] = saved[k]; delete saved[k]; }); };
  const realFetch = window.fetch;
  window.fetch = async (url, opts) => String(url).includes("apple-cloudkit") ? new Response(JSON.stringify({ records: [] })) : realFetch(url, opts);
  const asRole = (role) => {
    profile = role === "student"
      ? { displayName: "Test Student", firstName: "Test", role: "student", grade: "10", key: "MJ5HZ7CGCV", guest: true, cloudSaved: false, classes: [] }
      : { displayName: "Test " + role, firstName: "Test", role, guest: true, key: "" };
    stub("verifiedStaffRole", () => (role === "student" ? "" : role));
    stub("ckWebAuthToken", () => "test");
  };
  try {
    check(getComputedStyle(document.documentElement).display !== "none", "page shows when it is the top window");

    // Questions are asked in the site's own sheet: yes, cancel, and closing the sheet all answer.
    {
      const asking = askSheet("Title <b>", "Line one\nLine two", "Yes");
      check(!sheet.classList.contains("hidden") && sheetCard.textContent.includes("Title <b>") && !sheetCard.querySelector("b b"), "a question opens in the sheet and its text is shown as plain text");
      document.getElementById("askYes").click();
      check(await asking === true && sheet.classList.contains("hidden"), "choosing the action answers yes and closes the sheet");
      const refused = askSheet("T", "B", "Yes");
      document.getElementById("askNo").click();
      const closed = askSheet("T", "B", "Yes");
      closeSheet();
      check(await refused === false && await closed === false && !window._askAnswer, "cancel, or closing the sheet, answers no");
    }

    // Every screen opens for every role, and staff screens stay closed to students.
    const screens = ["home", "news", "lunch", "contacts", "more", "swipe", "classes", "mypasses", "passes", "issuepass", "register", "posts", "audit"];
    for (const role of ["student", "teacher", "administrator"]) {
      asRole(role);
      for (const name of screens) {
        try { show(name); await sleep(60); } catch (e) { failed.push(role + " can open " + name + ": " + e.message); }
      }
      restore();
    }
    asRole("student"); show("audit"); check(view !== "audit", "students can't open the audit log"); show("passes"); check(view !== "passes", "students can't open the pass log"); restore();
    asRole("teacher"); show("audit"); check(view !== "audit", "teachers can't open the audit log"); restore();
    asRole("administrator"); show("audit"); check(view === "audit", "administrators can open the audit log"); restore();

    // Text from the cloud is shown as text, never run as code.
    const bad = '<img src=x onerror="window.__xss=1">';
    window.__xss = 0;
    const box = document.createElement("div");
    box.innerHTML = newsRowsHTML([{ id: "n1", title: bad, subtitle: bad, image: "" }]);
    check(!box.querySelector("img[src='x']"), "news titles are escaped");
    box.innerHTML = passPaper({ recordName: "p", fields: { kind: { value: "hallway" }, studentName: { value: bad }, destination: { value: bad }, dates: { value: bad }, teacherName: { value: bad } } }, false);
    check(!box.querySelector("img[src='x']"), "pass fields are escaped");
    asRole("administrator"); view = "audit";
    document.getElementById("view-audit").innerHTML = '<div id="auditList"></div>';
    window._auditEntries = [{ when: Date.now(), who: "_x", action: "issue_pass", passIDs: "", count: 1, actor: bad, platform: "web" }];
    paintAuditLog();
    check(!document.querySelector("#auditList img"), "audit entries are escaped");
    restore();
    await sleep(50);
    check(window.__xss === 0, "no injected code ran");

    // The web code is hidden until the student chooses to show it.
    asRole("student"); show("more"); await sleep(60);
    check(document.getElementById("webCodeValue").textContent === "XXXXX-XXXXX", "web code starts hidden");
    check(!document.documentElement.innerHTML.includes("MJ5HZ-7CGCV"), "hidden web code isn't in the page");
    setWebCodeShown(true);
    check(document.getElementById("webCodeValue").textContent === "MJ5HZ-7CGCV", "Show code reveals it");
    show("home"); show("more");
    check(document.getElementById("webCodeValue").textContent === "XXXXX-XXXXX", "it hides again when More reopens");
    restore();

    // Teacher browsers don't keep student codes.
    check(typeof window.rememberPassCode === "undefined" && localStorage.getItem("whsPassWebKeys") === null, "teacher browsers don't store student codes");

    // The site's own database setting can't be overridden from the browser.
    localStorage.setItem("whsAdminEnv", "production");
    check(schoolEnv() === (window.WHS_CK_ENV === "production" ? "production" : "development"), "saved environment is ignored");
    localStorage.removeItem("whsAdminEnv");

    // Staff copies: school key works, wrong or missing key and old formats don't.
    const key = await crypto.subtle.importKey("raw", crypto.getRandomValues(new Uint8Array(32)), "AES-GCM", false, ["encrypt", "decrypt"]);
    window._staffKeyPromise = Promise.resolve(key);
    const sealedBody = await sealStaffBody('{"studentName":"T"}');
    check(sealedBody.indexOf("whs3.") === 0 && (await openStaffBody(sealedBody)) === '{"studentName":"T"}', "school key seals and opens staff copies");
    check((await openStaffBody("whs2.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")) === "", "old fixed-key copies stay closed");
    window._staffKeyPromise = null;
    stub("ckWebAuthToken", () => "");
    check((await sealStaffBody("secret")) === "", "nothing is saved without the school key");
    restore();

    // Revoke markers go out in batches.
    const calls = [];
    stub("ckCreateRecords", async () => false);
    stub("restModifyOps", async (ops) => { calls.push(ops.length); return { records: ops.map((o) => ({ recordName: o.record.recordName })) }; });
    await markPassesRevoked(Array.from({ length: 95 }, (_, i) => "ID-" + i));
    check(calls.join(",") === "40,40,15", "95 revoke markers take 3 requests");
    restore();

    // Deleting a pass: administrators only, revoke first, archive untouched.
    const fake = { recordName: "P-1", recordType: "WHSTeacherPass", fields: {} };
    window._passRecords = { "P-1": fake }; window._passLogList = [fake]; view = "passes";
    asRole("teacher"); openPass("P-1");
    check(!document.querySelector('[data-action="askDeletePass"]'), "teachers don't see Delete pass");
    closeSheet(); restore();
    asRole("administrator");
    const steps = [];
    stub("ensureCloud", async () => true);
    stub("ensureSavedStaffSession", async () => true);
    stub("requireEnrolledStaff", async () => "administrator");
    stub("auditLog", async (a) => steps.push("audit:" + a));
    stub("markPassesRevoked", async () => steps.push("revoked"));
    stub("saveClearedPassIDs", async () => steps.push("cleared"));
    stub("restLookupExact", async () => []);
    stub("restModifyOps", async (ops) => steps.push("delete:" + ops.map((o) => o.record.recordName).join("|")));
    confirmDeletePass("P-1"); await handleDeletePass("P-1");
    check(steps[0] === "audit:delete_pass" && steps[1] === "revoked" && /^delete:P-1\|body\.P-1\|seal\.P-1$/.test(steps[3] || ""), "delete logs, revokes, then deletes the pass records");
    check(!steps.join(" ").includes("whs-campus-archive"), "deleting one pass leaves the archive alone");

    // The same code must give the same names and keys as the app (values come from the app's tests).
    check(await profileRecordName("abcde-23456") === "profile.v2.5cc110d3709f3aa31942364a676d2032", "code-derived names match the app");
    // CloudKit calls carry a time limit so a stalled connection can't hang the page.
    let sawSignal = false;
    const fetchBefore = window.fetch;
    window.fetch = async (url, init) => { sawSignal = !!(init && init.signal); return new Response("{}"); };
    await cloudFetch("https://api.apple-cloudkit.com/test", { method: "POST" });
    window.fetch = fetchBefore;
    check(sawSignal, "CloudKit calls are sent with a time limit");
    const derivedNames = [await profileRecordName("ABCDE23456"), await webPassLinkName("ABCDE23456")].concat(await studentInboxNames("ABCDE23456"));
    check(derivedNames.length === 162 && derivedNames.every((n) => !n.toUpperCase().includes("ABCDE23456")), "record names never contain the code");
    check(await openSeal("ABCDE23456", "whs1.C6t8uM5f3OYCmyozqyq6wi3pGxGATVjaoZi8K1GdfoL8wLmPdqmvDuvM92YQ2R2OxoseOGI/") === "Grade 10 · Señor García", "the website opens text the app locked");
    check(await sealText("SHORT", "Grade 10") === "" && await sealText("ABCDE23456", "") === "", "text is never stored in the clear when it can't be locked");
    const lockedNames = await sealProfileNames("ABCDE23456", "Jordan S", "Jordan");
    const namesBack = await profileNames({ fields: { nameSeal: { value: lockedNames } } }, "ABCDE23456");
    check(lockedNames.indexOf("whs1.") === 0 && !lockedNames.includes("Jordan") && namesBack.firstName === "Jordan" && namesBack.displayName === "Jordan S", "student names on the school site are locked with the code");
    check((await profileNames({ fields: { nameSeal: { value: lockedNames } } }, "ZZZZZ99999")).firstName === "", "the wrong code can't read the name");

    // Pass address (student ID). The values below were made by the app's code, so these also
    // prove the website and the app read each other's formats.
    // Every code, ID number, name, and key in this file is a test vector generated for these checks; none belongs to a real student or to the school.
    const addr = {"passID": "03CD00D8-6ED5-42C8-9874-52914FA7B21E", "id": "00123456", "card": "{\"v\":1,\"enc\":\"BFnPjpSL6BnmDPf0WrlPlTckIcMYsUUxviLHrvluTFap5tDQJ67eCu6O5STF8gRxYoHl8RgmMzzZPc0JKGeKY1A=\",\"s\":\"\\/UccdaPDu81biQvT16ZzvsQ6m7\\/60SFBd\\/FFbEEQ6cAySKfND8lXTA4AwPp4Vh\\/Pj78v4rcJj7VIc2URlefatg==\",\"sig\":\"BLepexOe7pjEOBGMdtVJRc9b3+S4Cz6s3QWTGbfaPSO7dWXlmz4PC\\/bnB70jiMYmXVS5QMOIMpg6y8e239gE6l8=\",\"name\":\"whs4.BOTtJHdpFe4wdJ+Hrp+EuehbTIESmleTRYDVxWfzZFhFBqAzTCD4EWbA9BK4JE9j5tPptkCW6YdOtCyN79GA2JlL2rzs9KYvEt1ROVkC+g2rASobgcpsHfFrj6fNQ04vC2jMWZj8J71Mfw==\"}", "passKey": "YTJ3ZQDEJU", "schoolEncPub": "BKXTyCJX0I9+lNiIXj7t6Sfe4mHAOzV/FnZOOSah93srelEWhbIIVz4A2J+L/fwaVgPaT2K2yaEKLMyd48MpGhk=", "studentPub": "BFnPjpSL6BnmDPf0WrlPlTckIcMYsUUxviLHrvluTFap5tDQJ67eCu6O5STF8gRxYoHl8RgmMzzZPc0JKGeKY1A=", "schoolSigPub": "BKh7Ub2j9blY8Gt9Efy3ZMVAQbs3tGOFhmvespCfCIEgNU1XAvIxRvBaVbUmRmHrfQp8YgYVONPPJUBKbi5wWGA=", "studentPriv": "+Ml0mtJLBO1O6fqylIyfqaqlI6vOn54lAD12rtIPMsQ=", "sealedKey": "whs4.BCGhwIpu0QXH6PDG+WxHIcZZ6KY6pz8GhClOt08+r0v0fFDxDI2wbzj2UhcAY8pVdDFVhlToqAOkVhS5PtGanAFaTPhLQHVSeGGqu7oYpTe3agrxLDHHmJS2qXC2zemTD4s+QGJLsw==", "signature": "XBByU/QjKDTPGxQApm1EKtJHokPGareOzV+d3ukQzYqiSPwg0yuuFGIYx5Clm7EkSQ9yYirdlM+hG2F98RNDRw==", "schoolSecrets": "{\"sig\":\"r0SWaXXoiArcgcOgzuygoeYmuClUgL+fYlHLzC6ZWJs=\",\"enc\":\"srxHzTseI20GzLybLwJXhIN3two8M4SeJgXQrT59dbU=\"}", "tag": "49a301bb5d34aca30c1ed930cea880c4"};
    check(await addrTag(" 00-1234 56 ") === addr.tag && !addr.tag.includes("00123456"), "a student ID gives the same address tag as the app, without the ID in it");
    check(await addrTag("12") === "" && addrInboxNames(addr.tag).length === 160, "invalid IDs have no address");
    const addrCard = await addrReadCard(addr.card, addr.tag);
    check(!!addrCard && addrToBase64(addrCard.encryptionKey) === addr.studentPub, "the website checks an address card signed by the app");
    check(await addrReadCard(addr.card, await addrTag("9999")) === null, "an address card can't be copied to another ID");
    const addrSchool = await addrSchoolKeysFrom(addr.schoolSecrets, addrFromBase64(addr.schoolEncPub), addrFromBase64(addr.schoolSigPub));
    const addrName = addrSchool && addrCard ? await addrOpen(addrCard.name, addrSchool.encryption.privateKey, addrSchool.encryption.publicKey, addrNameContext(addr.tag)) : null;
    check(!!addrName && new TextDecoder().decode(addrName) === "José Ñandú", "staff can read the name on an address card");
    const addrTicket = { sealedKey: addr.sealedKey, signature: addr.signature };
    const addrPriv = addrFromBase64(addr.studentPriv), addrPub = addrFromBase64(addr.studentPub), addrSig = addrFromBase64(addr.schoolSigPub);
    check(await addrOpenTicket(addrTicket, addr.passID, addr.tag, addrPriv, addrPub, addrSig) === addr.passKey, "the website opens a pass ticket made by the app");
    check(await addrOpenTicket(addrTicket, "00000000-0000-0000-0000-000000000000", addr.tag, addrPriv, addrPub, addrSig) === "", "a pass ticket can't be reused for another pass");
    const addrOther = await addrNewKeyPair(true);
    check(await addrOpenTicket(addrTicket, addr.passID, addr.tag, addrPriv, addrPub, addrOther.publicKey) === "", "a ticket not signed by the school is rejected");
    const addrMade = addrSchool ? await addrMakeTicket(addr.passID, addr.tag, "ABCDE23456", addrPub, addrSchool) : null;
    check(!!addrMade && !addrMade.sealedKey.includes("ABCDE23456") && await addrOpenTicket(addrMade, addr.passID, addr.tag, addrPriv, addrPub, addrSig) === "ABCDE23456", "a ticket made on the website opens for the student and hides the key");
    check(addrNewPassKey().length === 10 && addrNewPassKey() !== addrNewPassKey(), "every pass gets its own key");

    // The website accepts exactly what the app accepts.
    check(addrFromBase64("QUJD").length === 3 && [" QUJD", "QUJD\n", "QUJ", "QU-D", "QUJD=", "Q=JD", ""].every((text) => addrFromBase64(text) === null), "base64 is read strictly, as in the app");
    const cardSigner = await addrNewKeyPair(true);
    const signedCard = async (enc, extra) => {
      const sig = addrToBase64(cardSigner.publicKey);
      const body = { v: 1, enc, sig, name: "", ...extra };
      const s = await addrSign(addrCardMessage(addr.tag, enc, sig, body.name || ""), cardSigner.privateKey, cardSigner.publicKey);
      return JSON.stringify({ ...body, s });
    };
    check(!!(await addrReadCard(await signedCard(addr.studentPub), addr.tag)), "a card with an empty name is still read");
    const notAKey = new Uint8Array(65); notAKey[0] = 4;
    check(await addrReadCard(await signedCard(addrToBase64(notAKey)), addr.tag) === null, "a card whose key isn't a real P-256 key is rejected");
    check(await addrReadCard(await signedCard(addr.studentPub, { name: undefined }), addr.tag) === null, "a card with no name field is rejected, as in the app");
    check(await addrReadCard(JSON.stringify({ ...JSON.parse(addr.card), s: 5 }), addr.tag) === null, "a card whose fields aren't text is rejected");
    check(!!addrSchool && addrSchool.signing.privateKey instanceof CryptoKey && !addrSchool.signing.privateKey.extractable && !addrSchool.encryption.privateKey.extractable, "the school's private keys can't be read back out of the page");
    check(addrBlockRecordName(addr.tag) === "addrblock.v1." + addr.tag && addrBlockRecordName("x") === "", "block records are named from the address tag");

    // A student without the app registers their ID number on the website.
    {
      asRole("student");
      profile.cloudSaved = true;
      const code = usableCode(profile.key);
      const tag = addr.tag;
      const cloud = new Map();
      const me = "_me";
      const put = (record, owner) => cloud.set(record.recordName, { ...record, created: { userRecordName: owner, timestamp: Date.now() } });
      stub("ensureCloud", async () => {});
      stub("fetchStaffRole", async (user) => (user === "_admin" ? { state: "staff", role: "administrator" } : user === "_teacher" ? { state: "staff", role: "teacher" } : { state: user === "_down" ? "error" : "none" }));
      stub("ckUserRecordName", async () => me);
      stub("lookupNamed", async (names) => ({ ok: true, records: new Map(names.filter((n) => cloud.has(n)).map((n) => [n, cloud.get(n)])) }));
      stub("restModify", async (record, op) => {
        const there = cloud.get(record.recordName);
        if (op === "create" && there) throw Object.assign(new Error("CONFLICT"), { code: "CONFLICT" });
        if (there && there.created.userRecordName !== me) throw Object.assign(new Error("ACCESS_DENIED"), { code: "ACCESS_DENIED" });
        if (there) there.fields = { ...there.fields, ...record.fields }; else put(record, me);
        return cloud.get(record.recordName);
      });
      stub("restModifyOps", async (ops) => ({ records: ops.map((op) => {
        const name = op.record.recordName;
        if (!cloud.has(name)) return { recordName: name, serverErrorCode: "NOT_FOUND" };
        if (cloud.get(name).created.userRecordName !== me) return { recordName: name, serverErrorCode: "ACCESS_DENIED" };
        cloud.delete(name);
        return { recordName: name, deleted: true };
      }) }));
      stub("restLookupDetailed", async (names) => ({ records: names.filter((n) => cloud.has(n)).map((n) => cloud.get(n)), complete: true, failed: [] }));
      stub("addressSchoolRecord", async () => ({ recordType: PASS_TYPE, fields: { kind: { value: "addrkey" }, destination: { value: addr.schoolEncPub }, teacherName: { value: addr.schoolSigPub } } }));
      const profileName = await profileRecordName(code);
      const cardName = addrCardRecordName(tag);
      const freshProfile = async () => put({ recordType: "WHSWebProfile", recordName: profileName, fields: { nameSeal: { value: await sealProfileNames(code, "José Ñandú", "José") }, role: { value: "student" } } }, me);
      await freshProfile();
      const access = async () => studentAddressAccess(cloud.get(profileName), code);

      check(await registerWebStudentID("12") === "invalid", "the website refuses an ID number that is too short");
      check(await registerWebStudentID(addr.id) === "registered", "a student without the app can register an ID number on the website");
      const made = cloud.get(cardName);
      const madeCard = made ? await addrReadCard(fieldValue(made, "nameSeal"), tag) : null;
      const first = await access();
      check(!!madeCard && fieldValue(made, "role") === "address" && made.recordType === "WHSWebProfile", "the website publishes a signed address card of the kind the app reads");
      check(!!first && first.tag === tag && addrToBase64(first.publicKey) === madeCard.enc, "the key in the student's profile is the one on the card");
      check(![...cloud.values()].some((r) => JSON.stringify(r).includes(addr.id)), "the ID number itself is not stored anywhere");
      const madeName = madeCard && addrSchool ? await addrOpen(madeCard.name, addrSchool.encryption.privateKey, addrSchool.encryption.publicKey, addrNameContext(tag)) : null;
      check(!!madeName && new TextDecoder().decode(madeName) === "José Ñandú", "staff can read the name on a card made on the website");
      const webTicket = addrSchool && madeCard ? await addrMakeTicket(addr.passID, tag, "ABCDE23456", madeCard.encryptionKey, addrSchool) : null;
      check(!!webTicket && !!first && await addrOpenTicket(webTicket, addr.passID, tag, first.privateKey, first.publicKey, addrSig) === "ABCDE23456", "a pass sent to an ID registered on the website opens for that student");
      check(await webStudentIDState() === "registered", "the website shows that an ID number is saved");

      check(await registerWebStudentID(addr.id) === "registered" && addrToBase64((await access()).publicKey) === madeCard.enc, "saving the same ID again keeps the key, so waiting passes still open");

      const otherTag = await addrTag("7777");
      check(await registerWebStudentID("7777") === "registered" && !cloud.has(cardName) && cloud.has(addrCardRecordName(otherTag)) && (await access()).tag === otherTag, "changing the ID number gives up the old one only after the new one is saved");

      put({ recordType: "WHSWebProfile", recordName: cardName, fields: { role: { value: "address" }, nameSeal: { value: addr.card } } }, "_someone");
      check(await registerWebStudentID(addr.id) === "taken" && (await access()).tag === otherTag && cloud.has(addrCardRecordName(otherTag)), "an ID another account registered is refused and the student's own ID is left alone");
      cloud.delete(cardName);

      put({ recordType: PASS_TYPE, recordName: addrBlockRecordName(tag), fields: { kind: { value: "addrblock" }, destination: { value: tag }, passIDs: { value: me } } }, "_admin");
      check(await registerWebStudentID(addr.id) === "taken" && !cloud.has(cardName), "an account an administrator removed can't register that ID again from the website");
      cloud.delete(addrBlockRecordName(tag));
      put({ recordType: PASS_TYPE, recordName: addrBlockRecordName(tag), fields: { kind: { value: "addrblock" }, destination: { value: tag }, passIDs: { value: me } } }, "_teacher");
      check(await registerWebStudentID(addr.id) === "registered", "a block a teacher's account wrote doesn't stop a student registering");
      cloud.delete(addrBlockRecordName(tag));
      check(await registerWebStudentID("7777") === "registered" && !cloud.has(cardName) && (await access()).tag === otherTag, "and the student can go back to the other ID");
      put({ recordType: PASS_TYPE, recordName: addrBlockRecordName(tag), fields: { kind: { value: "addrblock" }, destination: { value: tag }, passIDs: { value: me } } }, "_down");
      check(await registerWebStudentID(addr.id) === "unavailable" && !cloud.has(cardName), "a block whose writer can't be checked stops registration for now");
      cloud.delete(addrBlockRecordName(tag));

      const beforeMove = (await access()).publicKey;
      const nextCode = "ABCDE23456";
      put({ recordType: "WHSWebProfile", recordName: await profileRecordName(nextCode), fields: { nameSeal: { value: await sealProfileNames(nextCode, "José Ñandú", "José") } } }, me);
      const movedTo = async () => studentAddressAccess(cloud.get(await profileRecordName(nextCode)), nextCode);
      check(await moveWebAddress(code, nextCode) === "moved" && (await movedTo()).tag === otherTag && addrToBase64((await movedTo()).publicKey) !== addrToBase64(beforeMove), "a web code reset moves the ID to the new code with a new key");
      const movedCard = await addrReadCard(fieldValue(cloud.get(addrCardRecordName(otherTag)), "nameSeal"), otherTag);
      check(!!movedCard && movedCard.enc === addrToBase64((await movedTo()).publicKey), "after a reset the card carries the new key");

      check(await removeWebStudentID() === "removed" && !cloud.has(addrCardRecordName(otherTag)) && (await access()) === null && await webStudentIDState() === "none", "removing the ID takes the card down and forgets the key");

      await registerWebStudentID(addr.id);
      profile.cloudSaved = true;
      check(await eraseOwnedProfileRecords(profile) !== "failed" && !cloud.has(cardName) && !cloud.has(profileName), "deleting the profile takes the ID card down too");

      profile.cloudSaved = false;
      check(await registerWebStudentID(addr.id) === "localOnly", "a profile saved only in this browser can't register an ID");
      profile.cloudSaved = true;
      stub("ckWebAuthToken", () => "");
      check(await registerWebStudentID(addr.id) === "needsApple", "registering an ID needs Apple sign-in");
      stub("ckWebAuthToken", () => "test");
      show("more"); await sleep(80);
      check(!!document.getElementById("studentIdInput") && !!document.getElementById("saveStudentId"), "students without the app see the student ID card under More");
      forgetCodeKey(nextCode);
      restore();
    }

    // A staff member registers the ID of a student who has no Apple Account.
    {
      const cloud = new Map();
      let who = "_teacher";
      const put = (record, owner) => cloud.set(record.recordName, { ...record, created: { userRecordName: owner, timestamp: Date.now() } });
      const useCloud = () => {
        stub("ensureCloud", async () => {});
        stub("ckUserRecordName", async () => who);
        stub("requireEnrolledStaff", async () => "teacher");
        stub("auditLog", async () => {});
        stub("lookupNamed", async (names) => ({ ok: true, records: new Map(names.filter((n) => cloud.has(n)).map((n) => [n, cloud.get(n)])) }));
        stub("restModify", async (record, op) => {
          const there = cloud.get(record.recordName);
          if (op === "create" && there) throw Object.assign(new Error("CONFLICT"), { code: "CONFLICT" });
          if (there && there.created.userRecordName !== who) throw Object.assign(new Error("ACCESS_DENIED"), { code: "ACCESS_DENIED" });
          if (there) there.fields = { ...there.fields, ...record.fields }; else put(record, who);
          return cloud.get(record.recordName);
        });
        stub("restModifyOps", async (ops) => ({ records: ops.map((op) => {
          const name = op.record.recordName;
          if (!cloud.has(name)) return { recordName: name, serverErrorCode: "NOT_FOUND" };
          cloud.delete(name);
          return { recordName: name, deleted: true };
        }) }));
        stub("addressSchoolKeys", async () => addrSchool);
        stub("storeProfile", async () => {});
      };
      const tag = addr.tag;
      const cardName = addrCardRecordName(tag);
      const setup = "QRSTU23456";
      const grantName = await addrGrantRecordName(setup);
      try { localStorage.removeItem("whsAddrGrants"); } catch (_) {}

      // The student, not signed in with Apple, is waiting with a setup code.
      asRole("student"); useCloud();
      stub("ckWebAuthToken", () => "");
      check(await claimAddressGrant(setup) === "waiting" && !localAddressAccess(), "nothing is picked up before staff register the ID");
      show("more"); await sleep(80);
      check(!!document.getElementById("setupCodeValue") && !document.getElementById("studentIdInput"), "a student who isn't signed in with Apple is shown a setup code, not a sign-in request");
      check(!!document.querySelector("#studentIdSetup svg.qr") && !document.getElementById("studentIdNotKept"), "the setup code is also shown as a QR code");
      paintSetupCodeLeft();
      check(document.getElementById("setupCodeLeft").textContent === t().studentIdCodeLeft(15), "the setup code shows how long it is good for");
      check(ADDR_GRANT_KEPT_MS <= 2 * 60 * 1000, "the student's key waits in the school database for two minutes at most");
      profile.keyStored = false; renderMore();
      check(!!document.getElementById("studentIdNotKept"), "a student who isn't kept signed in is warned the registration won't last");
      delete profile.keyStored;
      clearInterval(window._setupCodeTimer);
      restore();

      // A teacher registers the ID.
      asRole("teacher"); useCloud();
      check((await staffRegisterStudentID(addr.id, "", setup)).state === "invalid" && (await staffRegisterStudentID(addr.id, "Ana Ruiz", "ABC")).state === "invalid", "staff registration needs a name and a full setup code");
      check((await staffRegisterStudentID(addr.id, "Ana Ruiz", "qrstu-23456")).state === "registered", "a staff member can register a student's ID with the setup code");
      const made = cloud.get(cardName);
      const madeCard = made ? await addrReadCard(fieldValue(made, "nameSeal"), tag) : null;
      const grant = cloud.get(grantName);
      check(!!madeCard && made.recordType === "WHSWebProfile" && fieldValue(made, "role") === "address", "staff registration publishes the same kind of address card");
      const madeName = madeCard ? await addrOpen(madeCard.name, addrSchool.encryption.privateKey, addrSchool.encryption.publicKey, addrNameContext(tag)) : null;
      check(!!madeName && new TextDecoder().decode(madeName) === "Ana Ruiz", "the name staff typed is the name teachers will see");
      check(!!grant && grant.recordType === PASS_TYPE && fieldValue(grant, "kind") === "addrgrant" && String(fieldValue(grant, "dates")).indexOf("whs1.") === 0, "the student's key waits in a staff-made record, locked with the setup code");
      check(![...cloud.values()].some((r) => { const text = JSON.stringify(r); return text.includes(addr.id) || text.includes(setup) || text.includes("Ana Ruiz"); }), "neither the ID number, the setup code nor the name is stored in the clear");
      check(pendingAddressGrants().some((item) => item.name === grantName), "the staff browser remembers the grant so it can delete it");
      restore();

      // The student's browser picks the key up without signing in.
      asRole("student"); useCloud();
      stub("ckWebAuthToken", () => "");
      check(await claimAddressGrant("AAAAA22222") === "waiting", "a wrong setup code picks up nothing");
      put({ recordType: "WHSWebProfile", recordName: await addrGrantRecordName("BBBBB33333"), fields: { kind: { value: "addrgrant" }, dates: { value: fieldValue(grant, "dates") } } }, "_someone");
      check(await claimAddressGrant("BBBBB33333") === "waiting", "a grant that staff didn't make is ignored");
      check(await claimAddressGrant(setup) === "claimed", "the student's browser picks up its key with the setup code, without Apple sign-in");
      const mine = localAddressAccess();
      check(!!mine && mine.tag === tag && mine.pub === madeCard.enc, "the key the student holds is the one on the card");
      const ticket = mine ? await addrMakeTicket(addr.passID, tag, "ABCDE23456", madeCard.encryptionKey, addrSchool) : null;
      check(!!ticket && await addrOpenTicket(ticket, addr.passID, tag, mine.privateKey, mine.publicKey, addrSig) === "ABCDE23456", "a pass sent to a staff-registered ID opens for that student");
      check(await webStudentIDState() === "registered", "the student's screen shows the ID as registered");
      show("more"); await sleep(80);
      check(!!document.getElementById("studentIdSetup") && !document.getElementById("setupCodeValue"), "once registered, the setup code is no longer shown");
      // An administrator removes the registration: the browser stops treating its key as good.
      const keptCard = cloud.get(cardName);
      cloud.delete(cardName);
      check(await webStudentIDState() === "none" && !localAddressAccess(), "a registration an administrator removed is dropped from the student's browser");
      cloud.set(cardName, keptCard);
      restore();

      // Back on the staff side: other accounts can't replace it, the same one can, and the grant is deleted.
      asRole("teacher"); useCloud();
      who = "_other";
      check((await staffRegisterStudentID(addr.id, "Someone Else", "CCCCC44444")).state === "taken", "a different account can't replace a registration");
      // An administrator can replace a registration another staff member made, but not a student's own.
      who = "_admin";
      stub("requireEnrolledStaff", async () => "administrator");
      stub("verifiedStaffRole", () => "administrator");
      stub("fetchStaffRole", async (user) => (user === "_teacher" ? { state: "staff", role: "teacher" } : { state: user === "_down" ? "error" : "none" }));
      const staffMade = cloud.get(cardName);
      cloud.set(cardName, { ...staffMade, created: { userRecordName: "_student" } });
      check((await staffRegisterStudentID(addr.id, "Ana Ruiz", "GGGGG88888")).state === "taken" && cloud.get(cardName).created.userRecordName === "_student", "an administrator can't replace a registration a student's own account made");
      cloud.set(cardName, { ...staffMade, created: { userRecordName: "_down" } });
      check((await staffRegisterStudentID(addr.id, "Ana Ruiz", "GGGGG88888")).state === "unavailable" && cloud.has(cardName), "nothing is replaced when the other account can't be checked");
      cloud.set(cardName, staffMade);
      // The stand-in database lets only the creator delete; an administrator may delete any record.
      stub("restModifyOps", async (ops) => ({ records: ops.map((op) => { cloud.delete(op.record.recordName); return { recordName: op.record.recordName, deleted: true }; }) }));
      check((await staffRegisterStudentID(addr.id, "Ana Ruiz", "GGGGG88888")).state === "registered" && cloud.get(cardName).created.userRecordName === "_admin", "an administrator can re-register an ID another staff member registered");
      const adminCard = await addrReadCard(fieldValue(cloud.get(cardName), "nameSeal"), tag);
      asRole("student"); useCloud(); stub("ckWebAuthToken", () => "");
      forgetLocalAddress();
      check(await claimAddressGrant("GGGGG88888") === "claimed" && localAddressAccess().pub === adminCard.enc, "the student picks up the key from the administrator's registration");
      forgetLocalAddress();
      restore();
      asRole("teacher"); useCloud();
      await cleanUpAddressGrants(true);
      cloud.set(cardName, staffMade);
      who = "_teacher";
      const before = fieldValue(cloud.get(cardName), "nameSeal");
      check((await staffRegisterStudentID(addr.id, "Ana Ruiz", "DDDDD55555")).state === "registered" && fieldValue(cloud.get(cardName), "nameSeal") !== before, "the staff member who registered an ID can register it again with a new code");
      await cleanUpAddressGrants(true);
      check(!cloud.has(grantName) && !cloud.has(await addrGrantRecordName("DDDDD55555")) && pendingAddressGrants().length === 0, "grants are deleted from the school database afterwards");
      stub("ckWebAuthToken", () => "");
      check((await staffRegisterStudentID(addr.id, "Ana Ruiz", setup)).state === "needsApple", "staff must be signed in to register a student");
      stub("ckWebAuthToken", () => "test");
      show("issuepass"); await sleep(80);
      check(!document.querySelector("#view-issuepass #regSetupCode") && !!document.querySelector('#view-issuepass [data-go="register"]'), "Issue a Pass links to registration instead of holding the form");
      show("more"); await sleep(80);
      check(!!document.querySelector('#view-more [data-go="register"]'), "staff reach registration from More");
      show("register"); await sleep(80);
      check(!!document.getElementById("regSetupCode") && !!document.getElementById("staffRegisterId") && document.querySelector("nav.tabs [data-view=more]").getAttribute("aria-current") === "page", "staff have a Register a student screen under More");
      // The button itself, start to finish, as a teacher on the website would use it.
      stub("ensureSavedStaffSession", async () => true);
      const asked = [];
      stub("askSheet", async (title, text) => { asked.push(text); return true; });
      const appleWas = [window._appleReady, window._appleNeedsRenew];
      window._appleReady = true; window._appleNeedsRenew = false;
      document.getElementById("staffRegisterId").click(); await sleep(60);
      check(document.getElementById("staffRegError").textContent === t().staffRegNeedFields, "an empty registration form says what is missing");
      document.getElementById("regStudentID").value = addr.id;
      document.getElementById("regStudentName").value = "Ana Ruiz";
      document.getElementById("regSetupCode").value = "eeeee-66666";
      document.getElementById("staffRegisterId").click();
      for (let i = 0; i < 100 && document.getElementById("staffRegError").className !== "ok"; i++) await sleep(50);
      check(document.getElementById("staffRegError").className === "ok" && document.getElementById("staffRegError").textContent === t().staffRegDone
        && cloud.has(await addrGrantRecordName("EEEEE66666")) && document.getElementById("regSetupCode").value === "",
        "a teacher on the website registers a student by filling in the form and pressing the button");
      check(asked.length === 1 && asked[0].includes("Ana Ruiz") && asked[0].includes(addr.id), "the ID and name are read back before a student is registered");
      const sendNext = document.getElementById("staffRegSendPass");
      check(!!sendNext && sendNext.textContent === t().staffRegSendPass("Ana Ruiz"), "after registering, staff are offered a pass for that student");
      if (sendNext) sendNext.click();
      await sleep(80);
      check(view === "issuepass" && document.getElementById("issueStudent").value === "Ana Ruiz" && document.getElementById("issueStudentID").value === addr.id, "that pass starts with the student's name and ID filled in");
      show("issuepass"); await sleep(60);
      check(document.getElementById("issueStudentID").value === "", "the next pass starts empty again");
      asRole("administrator"); useCloud();
      show("register"); await sleep(80);
      check(!!document.getElementById("staffRegisterId"), "administrators on the website get the registration form too");
      asRole("student");
      check((await staffRegisterStudentID(addr.id, "Ana Ruiz", "FFFFF77777")).state === "invalid", "a student can't register anyone");
      await cleanUpAddressGrants(true);
      window._appleReady = appleWas[0]; window._appleNeedsRenew = appleWas[1];
      ["QRSTU23456", "AAAAA22222", "BBBBB33333", "CCCCC44444", "DDDDD55555", "EEEEE66666", "FFFFF77777", "GGGGG88888"].forEach(forgetCodeKey);
      restore(); show("home");
    }

    // Language: reachable from the sign-in card and from More, and remembered.
    {
      const was = lang;
      asRole("student");
      show("more"); await sleep(60);
      const pick = document.querySelector('#view-more [data-lang="es"]');
      check(!!pick, "More has a language choice");
      if (pick) pick.click();
      await sleep(60);
      check(lang === "es" && localStorage.getItem("whsAdminLang") === "es" && document.documentElement.lang === "es"
        && document.querySelector('#view-more [data-lang="es"]').getAttribute("aria-pressed") === "true", "choosing Spanish switches the site and is remembered");
      check(!!document.querySelector('#gateLang [data-lang="en"]'), "the sign-in card has the language choice too");
      document.querySelector('#gateLang [data-lang="en"]').click(); await sleep(60);
      check(lang === "en" && document.getElementById("enterSite").textContent === copy.en.enter, "switching back to English works from the sign-in card");
      const realLanguages = Object.getOwnPropertyDescriptor(Navigator.prototype, "languages");
      localStorage.removeItem("whsAdminLang");
      Object.defineProperty(navigator, "languages", { configurable: true, get: () => ["es-MX", "en"] });
      check(startingLanguage() === "es", "a browser set to Spanish starts in Spanish");
      Object.defineProperty(navigator, "languages", { configurable: true, get: () => ["en-US", "es"] });
      check(startingLanguage() === "en", "any other browser starts in English");
      localStorage.setItem("whsAdminLang", "en");
      Object.defineProperty(navigator, "languages", { configurable: true, get: () => ["es"] });
      check(startingLanguage() === "en", "a language chosen here wins over the browser's");
      delete navigator.languages;
      if (realLanguages) Object.defineProperty(Navigator.prototype, "languages", realLanguages);
      if (was === "en") localStorage.removeItem("whsAdminLang"); else localStorage.setItem("whsAdminLang", was);
      lang = was;
      // Set-up steps can be left again.
      const stepWas = window._gateStep;
      showGuestStep();
      check(!document.getElementById("gateBack").classList.contains("hidden"), "the set-up step has a Back button");
      document.getElementById("gateBack").click(); await sleep(40);
      check(window._gateStep === "pair" && document.getElementById("gateBack").classList.contains("hidden") && !document.getElementById("gatePair").classList.contains("hidden"), "Back returns to the code entry");
      window._gateStep = stepWas;
      restore(); applyChrome(); show("home");
    }

    // The QR code for a setup code: fixed patterns in place, and only text that fits is accepted.
    {
      const rows = qrMatrix(qrSetupText("qrstu-23456"));
      check(qrSetupText("qrstu-23456") === "WHSSETUP:QRSTU23456" && !!rows && rows.length === 21 && rows.every((row) => row.length === 21), "a setup code becomes a 21 by 21 QR code");
      const finder = (x, y) => rows[y][x] && rows[y][x + 6] && rows[y + 6][x] && rows[y + 6][x + 6] && !rows[y + 1][x + 1] && rows[y + 3][x + 3];
      check(!!rows && finder(0, 0) && finder(14, 0) && finder(0, 14) && rows[13][8], "the QR code has its three corner markers");
      check(JSON.stringify(qrMatrix("WHSSETUP:QRSTU23456")) !== JSON.stringify(qrMatrix("WHSSETUP:QRSTU23457")), "different codes make different QR codes");
      check(qrMatrix("lowercase") === null && qrMatrix("WHSSETUP:TOOLONGTOFITINSIDE") === null && qrSVG("") === "", "text that doesn't fit makes no QR code");
    }
    // Students: a dot marks passes they haven't opened, the class form asks for a category, and exits say what they cost.
    {
      asRole("student");
      try { localStorage.removeItem("whsSeenPasses"); } catch (_) {}
      show("home"); await sleep(60);
      paintStudentPasses([{ recordName: "pass-1", fields: { teacherName: { value: "Ms. Lee" }, destination: { value: "Library" } } }]);
      check(!document.getElementById("passTileDot").classList.contains("hidden"), "a pass the student hasn't opened puts a dot on the Home tile");
      stub("loadStudentPasses", async () => {});
      show("mypasses"); await sleep(40);
      paintStudentPasses(window._studentPassUsable);
      show("home"); await sleep(60);
      paintStudentPasses(window._studentPassUsable);
      check(document.getElementById("passTileDot").classList.contains("hidden"), "the dot goes once the passes have been opened");
      paintStudentPasses([]);
      try { localStorage.removeItem("whsSeenPasses"); } catch (_) {}
      show("more"); await sleep(60);
      check(!!document.querySelector("#signOutProfile .note") && document.querySelectorAll("#view-more .section").length >= 2, "More is grouped, and each way out says what it does");
      restore();
      const guestRole = document.getElementById("guestRole");
      const roleWas = guestRole.value;
      guestRole.value = "student"; syncGuestRoleFields();
      const studentLabel = document.getElementById("guestFinish").textContent;
      guestRole.value = "teacher"; syncGuestRoleFields();
      check(studentLabel === t().guestSetUp && document.getElementById("guestFinish").textContent === t().continueLabel, "the set-up button says Set up for students and Continue for staff");
      guestRole.value = roleWas; syncGuestRoleFields();
      show("home");
    }

    // Each screen is titled with its own name, and a screen opened from a tab keeps that tab lit.
    {
      asRole("student"); showGate();
      show("home"); await sleep(60);
      const top = document.querySelector(".top");
      check(!top.classList.contains("inner") && hello.textContent.includes("Test Student"), "Home greets the person by name");
      show("lunch"); await sleep(60);
      check(top.classList.contains("inner") && hello.textContent === t().lunchMenu && !!document.querySelector("#view-lunch img.lunch"), "the lunch screen has its own title and shows the menu as a picture");
      check(document.querySelector('nav.tabs button[data-view="home"]').classList.contains("on"), "a screen opened from Home keeps the Home tab lit");
      show("contacts"); await sleep(60);
      check(!document.querySelector("#view-contacts [data-view='home']"), "tab screens have no Back button");
      asRole("teacher"); show("issuepass"); await sleep(60);
      check(document.querySelector('nav.tabs button[data-view="more"]').classList.contains("on") && !!document.querySelector("#view-issuepass [data-view='more']"), "Issue a Pass belongs to More and Back returns there");
      const sizes = [...document.querySelectorAll("style")].map((node) => node.textContent).join("");
      check(!/font-size:\s*[0-9.]+px/.test(sizes) && sizes.includes("prefers-color-scheme: dark") && sizes.includes("prefers-reduced-motion"), "text sizes scale with the browser, and dark and reduced-motion settings are honoured");
      restore(); show("home");
    }

    // What the teacher is asked before sending.
    check(addrCleanName(" Ana\n\u202EzuR\u200B\u2028 Ruiz\t") === "Ana zuR Ruiz", "line breaks and invisible characters are taken out of a card name");
    check(!addrNamesDiffer("José Ñandú", "jose nandu") && !addrNamesDiffer("Ana Ruiz", "Ruiz, Ana M.") && !addrNamesDiffer("Alex Kim", "Alexander") && addrNamesDiffer("Ana Ruiz", "Ben Ortiz") && !addrNamesDiffer("", "Ben"), "names differ only when they share no word");
    const asked = t();
    const askedAt = Date.now();
    const askedNew = issuePassConfirmText(asked, { name: "Ana Ruiz", registeredAt: askedAt - 2 * 86400000 }, "Ana Ruiz", askedAt);
    const askedOld = issuePassConfirmText(asked, { name: "Ana Ruiz", registeredAt: askedAt - 30 * 86400000 }, "Ben Ortiz", askedAt);
    const askedBlank = issuePassConfirmText(asked, { name: "", registeredAt: 0 }, "Ben Ortiz", askedAt);
    const before = (text) => text.split("{")[0];
    check(askedNew.includes("Ana Ruiz") && askedNew.includes(before(asked.issuePassRegisteredRecently)) && !askedNew.includes(before(asked.issuePassWarnNameDiffers)), "a registration under a week old is shown with a caution");
    check(askedOld.includes(before(asked.issuePassRegisteredOn)) && !askedOld.includes(before(asked.issuePassRegisteredRecently)) && askedOld.includes(before(asked.issuePassWarnNameDiffers)) && askedOld.includes("Ben Ortiz"), "a name that isn't the one typed gets a warning");
    check(askedBlank.includes(asked.issuePassConfirmNoName) && askedBlank.includes(asked.issuePassWarnNoName), "a registration with no name gets a warning");
    check(issuePassConfirmText(asked, { name: "$& $1 {typed}\nSend it" }, "$&", askedAt).includes("$& $1 {typed} Send it"), "a card name is shown as plain text on one line");

    // Looking up an ID: failures, removed registrations, and records staff didn't make.
    const cardRecord = (creator) => ({ recordName: addrCardRecordName(addr.tag), recordType: "WHSWebProfile", created: { timestamp: 1700000000000, userRecordName: creator }, fields: { role: { value: "address" }, nameSeal: { value: addr.card } } });
    const blockRecord = (type, list, writer = "_admin", editor = writer) => ({ recordName: addrBlockRecordName(addr.tag), recordType: type, created: { userRecordName: writer }, modified: { userRecordName: editor }, fields: { kind: { value: "addrblock" }, destination: { value: addr.tag }, passIDs: { value: list } } });
    const lookWith = (ok, rows) => stub("lookupNamed", async () => ({ ok, records: new Map(rows.map((row) => [row.recordName, row])) }));
    stub("addressSchoolKeys", async () => addrSchool);
    stub("fetchStaffRole", async (user) => (user === "_admin" ? { state: "staff", role: "administrator" } : user === "_teacher" ? { state: "staff", role: "teacher" } : { state: user === "_down" ? "error" : "none" }));
    lookWith(false, []);
    check((await lookupPassAddress(addr.id)).state === "error", "a lookup that couldn't finish is not reported as an unregistered ID");
    lookWith(true, []);
    check((await lookupPassAddress(addr.id)).state === "missing", "an ID nobody registered is reported as that");
    lookWith(true, [cardRecord("_student")]);
    const lookedUp = await lookupPassAddress(addr.id);
    check(lookedUp.state === "found" && lookedUp.name === "José Ñandú" && lookedUp.registeredAt === 1700000000000, "a registered ID gives the name and when it was registered");
    lookWith(true, [cardRecord("_student"), blockRecord("WHSTeacherPass", "_other, _student")]);
    check((await lookupPassAddress(addr.id)).state === "missing", "a registration an administrator removed stays removed");
    lookWith(true, [cardRecord("_student"), blockRecord("WHSTeacherPass", "_other")]);
    check((await lookupPassAddress(addr.id)).state === "found", "a block on another account doesn't hide this registration");
    lookWith(true, [cardRecord("_student"), blockRecord("WHSWebProfile", "_student")]);
    check((await lookupPassAddress(addr.id)).state === "found", "a block record staff didn't make is ignored");
    lookWith(true, [cardRecord("_student"), blockRecord("WHSTeacherPass", "_student", "_teacher")]);
    check((await lookupPassAddress(addr.id)).state === "found", "a block a teacher's account wrote doesn't hide a registration");
    lookWith(true, [cardRecord("_student"), blockRecord("WHSTeacherPass", "_student", "_admin", "_teacher")]);
    check((await lookupPassAddress(addr.id)).state === "found", "a block a teacher's account changed afterwards doesn't count either");
    lookWith(true, [cardRecord("_student"), blockRecord("WHSTeacherPass", "_student", "_down")]);
    check((await lookupPassAddress(addr.id)).state === "error", "a block whose writer can't be checked stops the send rather than being ignored");
    lookWith(true, [cardRecord("_teacher")]);
    check((await lookupPassAddress(addr.id)).staffMade === true && lookedUp.staffMade === false, "a lookup says when a staff member made the registration");
    lookWith(true, [cardRecord(""), blockRecord("WHSTeacherPass", "_other")]);
    check((await lookupPassAddress(addr.id)).state === "error", "with a block in place, a registration whose creator isn't known is not used");
    check(collectRevokedIDs([{ recordName: "revoked.P-9", recordType: "WHSWebProfile", fields: {} }, { recordName: "cleared.P-8", recordType: "WHSWebProfile", fields: {} }]).size === 0
      && collectRevokedIDs([{ recordName: "revoked.P-9", recordType: "WHSTeacherPass", fields: {} }]).has("p-9")
      && collectClearedIDs([{ recordName: "whs-cleared-passes", recordType: "WHSWebProfile", fields: { passIDs: { value: "P-7" } } }]).size === 0, "revoke and clear markers count only when staff made them");

    // A full inbox: only a slot whose pass has ended is reused.
    const slotNames = addrInboxNames(addr.tag);
    const fullInbox = (endedAt) => stub("lookupNamed", async (names) => {
      const rows = String(names[0]).indexOf("inbox.v3.") === 0
        ? slotNames.map((name, i) => ({ recordName: name, recordType: i === 0 ? "WHSWebProfile" : "WHSTeacherPass", recordChangeTag: "t" + i, fields: { passIDs: { value: "PASS-" + i } } }))
        : names.filter((name) => /^PASS-\d+$/.test(name) || name === "revoked.PASS-" + endedAt).map((name) => ({ recordName: name, recordType: "WHSTeacherPass", fields: {} }));
      return { ok: true, records: new Map(rows.map((row) => [row.recordName, row])) };
    });
    const slotWrites = [];
    stub("createPassRecord", async (record, op) => { slotWrites.push(record.recordName + ":" + op); return record; });
    stub("readExact", async () => null);
    fullInbox(5);
    check(await deliverPassTicket("NEW-1", addr.tag, addrTicket) === "sent" && slotWrites.join() === slotNames[5] + ":update", "a full inbox reuses only the slot of a revoked pass");
    slotWrites.length = 0;
    fullInbox(-1);
    check(await deliverPassTicket("NEW-2", addr.tag, addrTicket) === "full" && slotWrites.length === 0, "a full inbox of passes still in use is never overwritten");
    fullInbox(0);
    check(await deliverPassTicket("NEW-3", addr.tag, addrTicket) === "full" && slotWrites.length === 0, "an inbox name held by a record staff didn't make is never written to");

    // One-time pass keys don't push the student's own code key out of memory.
    forgetCodeKeys();
    await privateCodeTag("ABCDE23456");
    for (const passKey of ["AAAAA33333", "BBBBB33333", "CCCCC33333", "DDDDD33333", "EEEEE33333"]) await rememberPassKey(passKey);
    await privateCodeTag("AAAAA33333");
    check(codeKeyCache.has("ABCDE23456") && codeKeyCache.size === 1 && passKeyCache.size === 5, "pass keys are cached apart from the student's code key");
    forgetCodeKey("AAAAA33333");
    check(passKeyCache.size === 4, "a pass key can be forgotten on its own");

    // Deleting a profile only reports success when iCloud confirms every record is gone.
    const guest = { key: "ABCDE23456", cloudSaved: true };
    stub("restLookupDetailed", async () => ({ records: [], complete: true, failed: [] }));
    stub("ckWebAuthToken", () => "");
    check(await eraseOwnedProfileRecords(guest) === "needsApple", "deleting without Apple sign-in says so instead of succeeding");
    stub("ckWebAuthToken", () => "test");
    let deleteCalls = 0;
    stub("restModifyOps", async (ops) => { deleteCalls += 1; return { records: ops.map((o) => ({ recordName: o.record.recordName, serverErrorCode: "SERVER_ERROR" })) }; });
    check(await eraseOwnedProfileRecords(guest) === "failed" && deleteCalls === 10, "a failed delete is retried (5 batches, twice each), then reported");
    stub("restModifyOps", async () => { throw new Error("offline"); });
    check(await eraseOwnedProfileRecords(guest) === "failed", "an offline delete is reported");
    stub("restModifyOps", async (ops) => ({ records: ops.map((o) => ({ recordName: o.record.recordName, serverErrorCode: "NOT_FOUND" })) }));
    check(await eraseOwnedProfileRecords(guest) === true, "records that are already gone count as deleted");
    check(await eraseOwnedProfileRecords({ key: "ABCDE23456", cloudSaved: false }) === true, "profiles the app owns are left to the app");
    let deletedNames = [];
    stub("restModifyOps", async (ops) => { deletedNames.push(...ops.map((o) => o.record.recordName)); return { records: ops.map((o) => ({ recordName: o.record.recordName, serverErrorCode: "NOT_FOUND" })) }; });
    await eraseOwnedProfileRecords(guest);
    check(deletedNames.length === 162 && deletedNames.includes("profile.v2.5cc110d3709f3aa31942364a676d2032") && deletedNames.some((n) => n.indexOf("inbox.v2.") === 0) && deletedNames.some((n) => n.indexOf("webpass.v2.") === 0), "a delete targets every record the code could own, found or not");
    stub("restLookupDetailed", async () => ({ records: [], complete: false, failed: ["x"] }));
    check(await eraseOwnedProfileRecords(guest) === "failed", "a lookup that didn't finish is reported, not treated as success");
    stub("restLookupDetailed", async () => ({ records: [], complete: true, failed: [] }));
    stub("restModifyOps", async (ops) => ({ records: ops.map((o) => ({ recordName: o.record.recordName, serverErrorCode: o.record.recordName.indexOf("profile.") === 0 ? "NOT_FOUND" : "ACCESS_DENIED" })) }));
    check(await eraseOwnedProfileRecords(guest) === "partial", "teacher-made records the student can't delete are reported as left behind, not deleted");
    stub("restModifyOps", async (ops) => ({ records: ops.map((o) => ({ recordName: o.record.recordName, serverErrorCode: "ACCESS_DENIED" })) }));
    check(await eraseOwnedProfileRecords(guest) === "failed", "the student's own profile has to be deleted");
    profile = { displayName: "T", firstName: "T", role: "student", key: "ABCDE23456", guest: true, cloudSaved: true, classes: [] };
    stub("restModifyOps", async () => { throw new Error("offline"); });
    confirmRemoveProfile();
    await removeChromebookProfile();
    check(profile && profile.key === "ABCDE23456" && (document.getElementById("removeProfileError") || {}).textContent, "a failed delete keeps the profile and shows why");
    closeSheet();
    restore();
    await privateCodeTag("ABCDE23456");
    await rememberPassKey("AAAAA33333");
    await addrTag("00123456");
    window._addrSchoolKeys = { keys: {}, at: Date.now() };
    forgetLocalProfile();
    check(codeKeyCache.size === 0 && passKeyCache.size === 0, "signing out clears cached code keys");
    check(window._addrSchoolKeys === null && addrTagCache.size === 0, "signing out clears the school's address keys and the ID numbers typed");

    // The browser saves a locked device key, never the code.
    profile = { displayName: "T", firstName: "T", role: "student", key: "ABCDE23456", guest: true, cloudSaved: true, classes: [] };
    const keptForLater = await rememberProfileCode("ABCDE23456");
    const savedText = localStorage.getItem("whsWebProfile") || sessionStorage.getItem("whsWebProfileSession") || "";
    check(keptForLater && savedText && !savedText.toUpperCase().includes("ABCDE23456") && JSON.parse(savedText).key === "whsk:5cc110d3709f3aa31942364a676d2032", "the saved profile holds a device key, not the code");
    const handle = JSON.parse(savedText).key;
    forgetCodeKeys();
    check(await profileRecordName(handle) === "profile.v2.5cc110d3709f3aa31942364a676d2032", "the device key finds the same records after a restart");
    check(await openSeal(handle, "whs1.C6t8uM5f3OYCmyozqyq6wi3pGxGATVjaoZi8K1GdfoL8wLmPdqmvDuvM92YQ2R2OxoseOGI/") === "Grade 10 · Señor García", "the device key opens the student's data");
    const stored = await keyStoreDo("readonly", (store) => store.get("5cc110d3709f3aa31942364a676d2032"));
    check(stored && stored.extractable === false, "the device key can't be read out of the browser");
    profile.key = handle;
    check(hasWebKey() && !guestWebCodeCard().includes("ABCDE") && guestWebCodeCard().includes(t().webCodeNotKept), "after the browser closes, More shows a note instead of the code");
    profile.key = "ABCDE23456";
    check(guestWebCodeCard().includes('data-action="toggleWebCode"'), "during the session the code can still be shown");
    forgetLocalProfile();
    await sleep(150);
    check(!(await keyStoreDo("readonly", (store) => store.count())) && !sessionStorage.getItem("whsSessionCode"), "signing out removes the device key and the session code");

    // Saved profile details are locked with the device key.
    profile = { displayName: "Jordan S", firstName: "Jordan", role: "student", grade: "11", key: "ABCDE23456", guest: true, cloudSaved: true, classes: [{ name: "Chemistry" }] };
    await rememberProfileCode("ABCDE23456", true);
    const shellText = localStorage.getItem("whsWebProfile") || "";
    check(shellText && !/Jordan|Chemistry|"grade"/.test(shellText) && JSON.parse(shellText).sealed.indexOf("whs1.") === 0, "the saved profile keeps no name, grade, or classes in the clear");
    profile = JSON.parse(shellText);
    forgetCodeKeys();
    check(await unlockStoredProfile() && profile.firstName === "Jordan" && profile.grade === "11" && profile.classes[0].name === "Chemistry", "the device key opens the saved profile again");
    profile = JSON.parse(shellText);
    profile.key = "whsk:" + "0".repeat(32);
    check(await unlockStoredProfile() === false, "a missing device key can't open the saved profile");
    forgetLocalProfile();
    await sleep(150);

    // Not choosing to stay signed in keeps nothing for later.
    profile = { displayName: "T", firstName: "T", role: "student", key: "ABCDE23456", guest: true, cloudSaved: true, classes: [] };
    const keptKey = await rememberProfileCode("ABCDE23456", false);
    check(!keptKey && !(await keyStoreDo("readonly", (store) => store.count())) && !localStorage.getItem("whsWebProfile") && !!sessionStorage.getItem("whsWebProfileSession"), "without Keep me signed in, nothing outlasts the browser session");
    forgetLocalProfile();
    await sleep(150);
    check(!!document.getElementById("keepSignedIn") && !document.getElementById("keepSignedIn").checked && !document.getElementById("guestKeepSignedIn").checked, "Keep me signed in is offered and starts unchecked");

    // Without Keep me signed in, 30 idle minutes sign the student out; activity keeps them in.
    profile = { displayName: "T", firstName: "T", role: "student", key: "ABCDE23456", guest: true, cloudSaved: false, classes: [], keyStored: false };
    sessionStorage.setItem("whsLastActive", String(Date.now() - 10 * 60000));
    checkStudentIdle();
    check(!!profile, "a session stays signed in after 10 idle minutes");
    sessionStorage.setItem("whsLastActive", String(Date.now() - 31 * 60000));
    checkStudentIdle();
    check(profile === null && gateError.textContent === t().idleSignedOut, "a session signs out after 30 idle minutes");
    profile = { displayName: "T", firstName: "T", role: "student", key: "whsk:" + "1".repeat(32), guest: false, classes: [], seenAt: Date.now() - 91 * 86400000 };
    checkStudentIdle();
    check(!!profile, "a kept device key still works after 91 days without use");
    profile = { displayName: "T", firstName: "T", role: "student", key: "whsk:" + "1".repeat(32), guest: false, classes: [], seenAt: Date.now() - 181 * 86400000 };
    checkStudentIdle();
    check(profile === null, "a kept device key is dropped after 180 days without use, even while the page is open");
    profile = { displayName: "T", firstName: "T", role: "student", key: "whsk:" + "1".repeat(32), guest: false, classes: [], seenAt: Date.now() - 2 * 86400000 };
    const seenBefore = profile.seenAt;
    checkStudentIdle();
    check(profile && profile.seenAt === seenBefore, "an open page with no input doesn't restart the 180 days");
    noteActivity();
    check(profile && profile.seenAt > seenBefore, "real input restarts the 180 days");
    profile = { displayName: "T", firstName: "T", role: "student", key: "whsk:" + "1".repeat(32), guest: false, classes: [], seenAt: Date.now() - 181 * 86400000 };
    noteActivity();
    check(profile === null, "a device waking after 180 days is signed out by its first tap, not renewed");
    profile = { displayName: "T", firstName: "T", role: "student", key: "ABCDE23456", guest: true, cloudSaved: false, classes: [], keyStored: false };
    sessionStorage.setItem("whsLastActive", String(Date.now() - 31 * 60000));
    noteActivity();
    check(profile === null, "a session waking after 30 idle minutes is signed out by its first tap, not renewed");
    gateError.textContent = "";
    profile = null;

    // Signing out in another tab signs this one out too.
    profile = { displayName: "T", firstName: "T", role: "student", key: "ABCDE23456", guest: true, classes: [] };
    window.dispatchEvent(new StorageEvent("storage", { key: "whsSignedOutAt", newValue: String(Date.now()) }));
    check(profile === null, "a sign-out in another tab (storage event) signs this tab out");
    if (typeof BroadcastChannel === "function") {
      profile = { displayName: "T", firstName: "T", role: "student", key: "ABCDE23456", guest: true, classes: [] };
      const otherTab = new BroadcastChannel("whs-session");
      otherTab.postMessage({ type: "signout" });
      await sleep(100);
      check(profile === null, "a sign-out in another tab (broadcast) signs this tab out");
      let heard = false;
      otherTab.onmessage = (event) => { heard = event.data && event.data.type === "signout"; };
      profile = { displayName: "T", firstName: "T", role: "student", key: "ABCDE23456", guest: true, classes: [] };
      forgetLocalProfile();
      await sleep(100);
      check(heard && !!localStorage.getItem("whsSignedOutAt"), "signing out tells every other open tab");
      otherTab.close();
    }

    // A code reset that leaves teacher-made records says so.
    profile = { displayName: "T", firstName: "T", role: "student", key: "ABCDE23456", guest: true, cloudSaved: true, classes: [] };
    stub("ckWebAuthToken", () => "test");
    stub("allocateGuestStudentKey", async () => "FGHJK23456");
    stub("eraseOwnedProfileRecords", async () => "partial");
    stub("rememberProfileCode", async () => true);
    await resetWebCode();
    check(profile && profile.key === "FGHJK23456" && document.getElementById("sheetCard").textContent.includes(t().webCodeResetLeftBehind.slice(0, 30)), "a code reset that leaves records behind tells the student");
    closeSheet();
    restore();

    // A browser-only profile says its code can't bring it back.
    profile = { displayName: "T", firstName: "T", role: "student", key: "ABCDE23456", guest: true, cloudSaved: false, classes: [] };
    check(guestWebCodeCard().includes("localOnlyNote"), "a browser-only profile explains its code can't restore it");
    profile.cloudSaved = true;
    check(!guestWebCodeCard().includes("localOnlyNote"), "a school-site profile doesn't show that note");
    forgetLocalProfile();
    await sleep(100);
    gateError.textContent = "";

    // Signing out of this device only keeps the school-site profile.
    profile = { displayName: "T", firstName: "T", role: "student", key: "ABCDE23456", guest: true, cloudSaved: true, classes: [] };
    show("more");
    await sleep(80);
    check(!!document.querySelector('[data-action="askSignOutOnly"]'), "students get a Sign out that doesn't delete their profile");
    let erased = false;
    stub("eraseOwnedProfileRecords", async () => { erased = true; return true; });
    signOutThisDevice("");
    check(profile === null && !erased, "Sign out leaves the school-site profile alone");
    restore();

    // A save still running when the student signs out writes nothing back.
    profile = { displayName: "Late", firstName: "Late", role: "student", key: "ABCDE23456", guest: true, cloudSaved: true, classes: [] };
    const lateRemember = rememberProfileCode("ABCDE23456", true);
    forgetLocalProfile();
    await lateRemember;
    await sleep(150);
    check(!localStorage.getItem("whsWebProfile") && !sessionStorage.getItem("whsWebProfileSession") && !(await keyStoreDo("readonly", (store) => store.count())) && !codeKeyCache.has("ABCDE23456"), "a save still running at sign-out leaves nothing behind");
    profile = { displayName: "Late", firstName: "Late", role: "student", key: "ABCDE23456", keyHandle: "whsk:5cc110d3709f3aa31942364a676d2032", guest: true, classes: [] };
    const lateStore = storeProfile();
    forgetLocalProfile();
    await lateStore;
    check(!localStorage.getItem("whsWebProfile"), "a queued profile write is dropped after sign-out");
    profile = { role: "student", key: "whsk:" + "2".repeat(32), sealed: "whs1.AAAA" };
    storeProfile();
    await sleep(50);
    check(!localStorage.getItem("whsWebProfile"), "a still-locked profile is never saved over");
    forgetLocalProfile();
    await sleep(100);

    // Student codes typed by teachers don't stay in memory.
    await privateCodeTag("ZZZZZ22222");
    forgetCodeKey("zzzzz-22222");
    check(!codeKeyCache.has("ZZZZZ22222"), "a teacher's browser forgets a student's code after use");
    for (const c of ["AAAAA22222", "BBBBB22222", "CCCCC22222", "DDDDD22222", "EEEEE22222"]) await privateCodeTag(c);
    check(codeKeyCache.size <= 4, "at most four codes are kept in memory");
    forgetCodeKeys();
    profile = { displayName: "T", firstName: "T", role: "student", key: "ABCDE23456", classes: [] };
    let askedFor = [];
    stub("fetchByNames", async (db, names) => { askedFor = names; return []; });
    await ownProfileSecrets();
    check(askedFor.length === 1 && askedFor[0] === "profile.v2.5cc110d3709f3aa31942364a676d2032", "photo, ID, and study data load from the derived profile name");
    restore();
    profile = null;
    restore();
  } catch (error) {
    failed.push("checks crashed: " + (error && error.message));
  } finally {
    restore();
    window.fetch = realFetch;
    profile = null;
    localStorage.clear();
    try { closeSheet(); show("home"); } catch (_) {}
  }
  return { passed, failed };
};
