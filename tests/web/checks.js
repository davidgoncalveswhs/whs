// In-page checks for the WHS website. tests/web/run.mjs loads the site and runs these.
// CloudKit is stubbed, so nothing here talks to the real database.
window.runWhsChecks = async function runWhsChecks() {
  const failed = [];
  let passed = 0;
  const check = (ok, name) => { if (ok) passed += 1; else failed.push(name); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const saved = {};
  const stub = (name, fn) => { if (!(name in saved)) saved[name] = window[name]; window[name] = fn; };
  const restoreSome = (names) => { names.forEach((k) => { if (k in saved) { window[k] = saved[k]; delete saved[k]; } }); };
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
    const bodyPlace = "body.6F9619FF-8B86-D011-B42D-00C04FC964FF";
    const sealedBody = await sealStaffBody('{"studentName":"T"}', bodyPlace, "passIDs");
    check(sealedBody.indexOf("whs6.") === 0 && isStaffSealed(sealedBody) && (await openStaffBody(sealedBody, bodyPlace, "passIDs")) === '{"studentName":"T"}', "school key seals and opens staff copies");
    check((await openStaffBody(sealedBody, bodyPlace.toLowerCase(), "passIDs")) === '{"studentName":"T"}', "staff record names are matched without regard to case");
    check((await openStaffBody(sealedBody, "body.00000000-0000-0000-0000-000000000000", "passIDs")) === "" && (await openStaffBody(sealedBody, ADDR_BLOCKS_NAME, "dates")) === "" && (await openStaffBody(sealedBody, "", "")) === "", "a staff copy moved to another record doesn't open");
    check((await sealStaffBody("secret", "", "passIDs")) === "" && (await sealStaffBody("secret", bodyPlace, "")) === "", "staff copies are never locked without a place");
    check((await openStaffBody("whs2.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", bodyPlace, "passIDs")) === "", "old fixed-key copies stay closed");
    // The next values were locked by the app's code with a fixed test key (bytes 0 to 31).
    // A copy that doesn't open makes the page fetch the key again, so the test key is put back each time.
    const fixedStaffKey = await crypto.subtle.importKey("raw", Uint8Array.from({ length: 32 }, (_, i) => i), "AES-GCM", false, ["encrypt", "decrypt"]);
    window._staffKeyPromise = Promise.resolve(fixedStaffKey);
    check((await openStaffBody("whs6.aUHpZeu2MnTgPA6eJIx5Hiq8HfByBAVLsAaSV2Vcd8e/Fd2uJ3pm+U9TbNvM8y69z9g=", bodyPlace, "passIDs")) === '{"studentName":"Test"}', "the website opens a staff copy the app locked for this record");
    check((await openStaffBody("whs6.aUHpZeu2MnTgPA6eJIx5Hiq8HfByBAVLsAaSV2Vcd8e/Fd2uJ3pm+U9TbNvM8y69z9g=", ADDR_SCHOOL_KEY_NAME, "dates")) === "", "the app's staff copy doesn't open elsewhere");
    window._staffKeyPromise = Promise.resolve(fixedStaffKey);
    check((await openStaffBody("whs3.d1g4+g+6EAaapAwWjSwEBClzk3ien1VcgzkED0hu8BLRsO4QpOyqnnFMWN2abNetK3I=", bodyPlace, "passIDs")) === '{"studentName":"Test"}', "a staff copy in the earlier format still opens");
    // Kept on the page so the value can be copied into the app's logic tests (a website-made fixture).
    window._whsStaffFixture = await sealStaffBody('{"studentName":"Test"}', bodyPlace, "passIDs");
    window._staffKeyPromise = null;
    stub("ckWebAuthToken", () => "");
    check((await sealStaffBody("secret", bodyPlace, "passIDs")) === "", "nothing is saved without the school key");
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
    const sealPlaceName = await profileRecordName("ABCDE23456");
    const oldSeal = "whs1.C6t8uM5f3OYCmyozqyq6wi3pGxGATVjaoZi8K1GdfoL8wLmPdqmvDuvM92YQ2R2OxoseOGI/";
    const appSeal = "whs5.efuCcW0JpxyIwRExaGCtZ/52hIb4tv6bYsBIPOiThwbQ6EKq5xwopsr+aQ1HWYccrht4zZMV";
    check(await openSeal("ABCDE23456", oldSeal, sealPlaceName, "gradeSeal") === "Grade 10 · Señor García", "text the app locked in the earlier format still opens");
    check(await openSeal("ABCDE23456", appSeal, sealPlaceName, "gradeSeal") === "Grade 10 · Señor García" && await openSeal("abcde-23456", appSeal, sealPlaceName.toUpperCase(), "gradeSeal") === "Grade 10 · Señor García", "the website opens text the app locked for this field");
    check(await openSeal("ABCDE23456", appSeal, sealPlaceName, "nameSeal") === "" && await openSeal("ABCDE23456", appSeal, "profile.v2." + "0".repeat(32), "gradeSeal") === "" && await openSeal("ABCDE23456", appSeal) === "", "locked text moved to another field or record doesn't open");
    check(await openSeal("ZZZZZ99999", appSeal, sealPlaceName, "gradeSeal") === "" && await openSeal("ABCDE23456", "Grade 10", sealPlaceName, "gradeSeal") === "Grade 10", "the wrong code opens nothing, and text that was never locked passes through");
    check(await sealText("SHORT", "Grade 10", sealPlaceName, "gradeSeal") === "" && await sealText("ABCDE23456", "", sealPlaceName, "gradeSeal") === "", "text is never stored in the clear when it can't be locked");
    check(await sealText("ABCDE23456", "Grade 10") === "" && await sealText("ABCDE23456", "Grade 10", sealPlaceName, "") === "", "text is never locked without a place");
    window._whsSealFixture = await sealText("ABCDE23456", "Grade 10 · Señor García", sealPlaceName, "gradeSeal");
    check(window._whsSealFixture.indexOf("whs5.") === 0 && isSealed(window._whsSealFixture) && isSealed(oldSeal) && !isSealed("whs0.") && await openSeal("ABCDE23456", window._whsSealFixture, sealPlaceName, "gradeSeal") === "Grade 10 · Señor García", "the website locks text in the tied format");
    const appFile = base64ToBytes("d2hzNTrFs+1QGz3vDm8aDJjwB7q7i983ezdYdnSen92gzrVtI1bvqqHEnv8=");
    const fileBack = await decryptSealedBytes("ABCDE23456", appFile, sealPlaceName, "photoFile");
    check(!!fileBack && new TextDecoder().decode(fileBack) === "photo bytes" && await decryptSealedBytes("ABCDE23456", appFile, sealPlaceName, "swipeFile") === null, "a file the app sealed opens only as the field it was sealed for");
    const oldFile = base64ToBytes(oldSeal.slice(5));
    const oldFileBack = await decryptSealedBytes("ABCDE23456", oldFile, sealPlaceName, "photoFile");
    check(!!oldFileBack && new TextDecoder().decode(oldFileBack) === "Grade 10 · Señor García", "a file sealed in the earlier format still opens");
    const lockedNames = await sealProfileNames("ABCDE23456", "Jordan S", "Jordan", sealPlaceName);
    const namesBack = await profileNames({ recordName: sealPlaceName, fields: { nameSeal: { value: lockedNames } } }, "ABCDE23456");
    check(lockedNames.indexOf("whs5.") === 0 && !lockedNames.includes("Jordan") && namesBack.firstName === "Jordan" && namesBack.displayName === "Jordan S", "student names on the school site are locked with the code");
    check((await profileNames({ recordName: sealPlaceName, fields: { nameSeal: { value: lockedNames } } }, "ZZZZZ99999")).firstName === "", "the wrong code can't read the name");
    check((await profileNames({ recordName: "profile.v2." + "0".repeat(32), fields: { nameSeal: { value: lockedNames } } }, "ABCDE23456")).firstName === "", "a name copied into another profile doesn't open");

    // Pass address (student ID). The values below were made by the app's code, so these also
    // prove the website and the app read each other's formats.
    // Every code, ID number, name, and key in this file is a test vector generated for these checks; none belongs to a real student or to the school.
    const addr = {"passID": "03CD00D8-6ED5-42C8-9874-52914FA7B21E", "id": "00123456", "card": "{\"enc\":\"BFnPjpSL6BnmDPf0WrlPlTckIcMYsUUxviLHrvluTFap5tDQJ67eCu6O5STF8gRxYoHl8RgmMzzZPc0JKGeKY1A=\",\"t\":\"49a301bb5d34aca30c1ed930cea880c4\",\"who\":\"whs4.BCHi9FjM08xbNB00BL1utjq1DRT7ZzcUddcn5XczzMp97agCAOF+lMd3SSp9\\\/NP7yh\\\/mrwuDtzkFg\\\/a6\\\/dsqPuior8sG8imWYi\\\/ZVoYRP2D4g15E+07bYK++so3mtE4NWVAGYBQ7ibjxfSwYJknH2k1giK08XFoq0Ad+X8gUT3WV8PUDqo74NSSWuZbqBiF85j5ynzCtelVTQU8vPlfv1N5aGpLUPY7G3npfvydtqu0EyonLbElrdbEfeSsg6sxj2jrXpK\\\/6ru2Q8EiE+ZI0Asrer7kvin51qLNvhxs=\",\"v\":2,\"s\":\"Y9W0flM2QKA6UmNKmGKfq4FXYTzm+0fcmgUQ4Jn5QI6GOXGZZobi5DzFjFUGTen8jFJl2fnhLvEffxm\\\/6AKKhg==\",\"sig\":\"BA5cgMub9TZGIi5m2dbMQCDxXZXSmITqBZ83m4ga+y0aIic8mbcpccASjkJVf9nBuOADGuApv\\\/PSIcKzXzLw7vA=\"}", "passKey": "YTJ3ZQDEJU", "schoolEncPub": "BKXTyCJX0I9+lNiIXj7t6Sfe4mHAOzV/FnZOOSah93srelEWhbIIVz4A2J+L/fwaVgPaT2K2yaEKLMyd48MpGhk=", "studentPub": "BFnPjpSL6BnmDPf0WrlPlTckIcMYsUUxviLHrvluTFap5tDQJ67eCu6O5STF8gRxYoHl8RgmMzzZPc0JKGeKY1A=", "schoolSigPub": "BKh7Ub2j9blY8Gt9Efy3ZMVAQbs3tGOFhmvespCfCIEgNU1XAvIxRvBaVbUmRmHrfQp8YgYVONPPJUBKbi5wWGA=", "studentPriv": "+Ml0mtJLBO1O6fqylIyfqaqlI6vOn54lAD12rtIPMsQ=", "sealedKey": "whs4.BCGhwIpu0QXH6PDG+WxHIcZZ6KY6pz8GhClOt08+r0v0fFDxDI2wbzj2UhcAY8pVdDFVhlToqAOkVhS5PtGanAFaTPhLQHVSeGGqu7oYpTe3agrxLDHHmJS2qXC2zemTD4s+QGJLsw==", "signature": "XBByU/QjKDTPGxQApm1EKtJHokPGareOzV+d3ukQzYqiSPwg0yuuFGIYx5Clm7EkSQ9yYirdlM+hG2F98RNDRw==", "schoolSecrets": "{\"sig\":\"r0SWaXXoiArcgcOgzuygoeYmuClUgL+fYlHLzC6ZWJs=\",\"enc\":\"srxHzTseI20GzLybLwJXhIN3two8M4SeJgXQrT59dbU=\"}", "tag": "49a301bb5d34aca30c1ed930cea880c4"};
    check(addrIsTag(addrNewTag()) && addrNewTag() !== addrNewTag() && !addrIsTag("x"), "every registration gets its own random tag");
    check(addrCardRecordName(addr.tag) === "addr.v2.79" && addrCardRecordName("12") === "" && addrAllCardRecordNames().length === ADDR_SLOTS && addrAllCardRecordNames().includes("addr.v2.79"), "a tag's card goes in the same numbered slot as in the app");
    check(ADDR_SLOTS === 1500 && !addrAllCardRecordNames().some((name) => name.includes(addr.id)) && addrInboxNames(addr.tag).length === 160, "card names say nothing about any ID number");
    const addrCard = await addrReadCard(addr.card, addr.tag);
    check(!!addrCard && addrToBase64(addrCard.encryptionKey) === addr.studentPub, "the website checks an address card signed by the app");
    check(await addrReadCard(addr.card, addrNewTag()) === null, "an address card can't be passed off as another tag's");
    check(!!(await addrReadSlotCard(addr.card, "addr.v2.79")) && await addrReadSlotCard(addr.card, "addr.v2.80") === null, "a card copied into another slot is ignored");
    const addrSchool = await addrSchoolKeysFrom(addr.schoolSecrets, addrFromBase64(addr.schoolEncPub), addrFromBase64(addr.schoolSigPub));
    const addrWho = addrSchool && addrCard ? await addrOpenWho(addrCard.who, addr.tag, addrSchool) : null;
    check(!!addrWho && addrWho.id === addr.id && addrWho.name === "José Ñandú", "staff can read the ID and name sealed into a card by the app");
    check(!addr.card.includes(addr.id) && await addrOpenWho(addrCard.who, addrNewTag(), addrSchool) === null, "the ID on a card is encrypted and can't be moved to another card");
    const whoSealed = await addrSealWho(" 00-1234 56 ", "Ana\nRuiz", addr.tag, addrFromBase64(addr.schoolEncPub));
    const whoBack = await addrOpenWho(whoSealed, addr.tag, addrSchool);
    check(!!whoBack && whoBack.id === addr.id && whoBack.name === "Ana Ruiz" && await addrSealWho("12", "Ana", addr.tag, addrFromBase64(addr.schoolEncPub)) === "", "the website seals an ID and name the same way, and never an invalid ID");
    check(addrWhoPlain("1234", "").length === 128 && addrWhoPlain(addr.id, "Ana María Ruiz").length === 128 && addrWhoPlain(addr.id, "Ñ".repeat(80)).length === 192, "the sealed ID and name are padded, so a card's size doesn't show the name's length");
    check(addrReadWho(new TextEncoder().encode("00123456\nAna")) === null && addrReadWho(new TextEncoder().encode("0012 3456\nAna\n")) === null, "a sealed ID that isn't in the expected layout is refused");
    const addrTicket = { sealedKey: addr.sealedKey, signature: addr.signature };
    const addrPriv = addrFromBase64(addr.studentPriv), addrPub = addrFromBase64(addr.studentPub), addrSig = addrFromBase64(addr.schoolSigPub);
    check(await addrOpenTicket(addrTicket, addr.passID, addr.tag, addrPriv, addrPub, addrSig) === addr.passKey, "a pass ticket the app made before passes had 256-bit keys still opens");
    // A ticket and pass text made by the app with a 256-bit pass key.
    const newTicket = { sealedKey: "whs4.BKmvndvLrYQOub6bLhdXKROfrB0AykZa2PmIZSLHYN7kFE4vwVjQ0zmr0x2Ya3/lg8GcA2h3Q7U/u4FtX2WLESy1dXjo7ZW+d4aph9zFGP81ppxiuFiMX3V74J5Bjo38EsS4cq5wG9ZG7RnxWBfPGJArYf0L6SVddLQwFfk=", signature: "tV8LFzh+nzdvIVbd1pIWHeKqs0wIdPDNktrIx2yWs3/i1nGtiK4HBM5IDSdTAucvkB5Q8zHbrkEujM1j7DBp8A==" };
    const newKey = await addrOpenTicket(newTicket, addr.passID, addr.tag, addrPriv, addrPub, addrSig);
    check(newKey === "9A3C929F70660E0744E9BE493B26B135A3A64735019B2094CAEF26627EF24304" && isPassKey(newKey) && !isPassKey(addr.passKey), "the website opens a pass ticket made by the app");
    const appPassText = "whs5.RL+f1ZUlO9ch1wzJlbHq8kzB/F0iywOBju+88a++obk1kAoiRMsJUQMmDQxJDy2NSUmb";
    check(await openSeal(newKey, appPassText, addr.passID, "destination") === "Nurse · Señor García" && await openSeal(newKey, appPassText, addr.passID.toLowerCase(), "destination") === "Nurse · Señor García", "and the pass the app locked with that key");
    check(await openSeal(newKey, appPassText, addr.passID, "studentName") === "" && await openSeal(newKey, appPassText, "00000000-0000-0000-0000-000000000000", "destination") === "" && await openSeal(newPassKey(), appPassText, addr.passID, "destination") === "", "pass text can't be moved to another field or pass, or opened with another pass's key");
    check(await openSeal(newKey, oldSeal, addr.passID, "destination") === "" && await privateCodeTag(newKey) === "" && await profileRecordName(newKey) === "", "a 256-bit pass key never opens the earlier format and never names a record");
    const madeText = await sealText(newKey, "Library", addr.passID, "destination");
    check(madeText.indexOf("whs5.") === 0 && await openSeal(newKey, madeText, addr.passID, "destination") === "Library", "the website locks a pass with a 256-bit key");
    forgetCodeKey(newKey);
    check(await addrOpenTicket(addrTicket, "00000000-0000-0000-0000-000000000000", addr.tag, addrPriv, addrPub, addrSig) === "", "a pass ticket can't be reused for another pass");
    const addrOther = await addrNewKeyPair(true);
    check(await addrOpenTicket(addrTicket, addr.passID, addr.tag, addrPriv, addrPub, addrOther.publicKey) === "", "a ticket not signed by the school is rejected");
    const testPassKey = addrNewPassKey();
    const addrMade = addrSchool ? await addrMakeTicket(addr.passID, addr.tag, testPassKey, addrPub, addrSchool) : null;
    check(!!addrMade && !addrMade.sealedKey.includes(testPassKey) && await addrOpenTicket(addrMade, addr.passID, addr.tag, addrPriv, addrPub, addrSig) === testPassKey, "a ticket made on the website opens for the student and hides the key");
    check(addrSchool && await addrMakeTicket(addr.passID, addr.tag, "ABCDE23456", addrPub, addrSchool) === null, "a ticket is only made for a 256-bit key");
    check(/^[0-9A-F]{64}$/.test(testPassKey) && isPassKey(testPassKey) && isSealKey(testPassKey) && !isUsableCode(testPassKey) && addrNewPassKey() !== addrNewPassKey() && passKeyFromBytes(passKeyBytes(testPassKey.toLowerCase())) === testPassKey, "every pass gets its own 256-bit key");

    // The website accepts exactly what the app accepts.
    check(addrFromBase64("QUJD").length === 3 && [" QUJD", "QUJD\n", "QUJ", "QU-D", "QUJD=", "Q=JD", ""].every((text) => addrFromBase64(text) === null), "base64 is read strictly, as in the app");
    const cardSigner = await addrNewKeyPair(true);
    const signedCard = async (enc, extra) => {
      const sig = addrToBase64(cardSigner.publicKey);
      const body = { v: 2, t: addr.tag, enc, sig, who: "", ...extra };
      const s = await addrSign(addrCardMessage(addr.tag, enc, sig, body.who || ""), cardSigner.privateKey, cardSigner.publicKey);
      return JSON.stringify({ ...body, s });
    };
    check(!!(await addrReadCard(await signedCard(addr.studentPub), addr.tag)), "a card with nothing sealed in it is still read");
    const notAKey = new Uint8Array(65); notAKey[0] = 4;
    check(await addrReadCard(await signedCard(addrToBase64(notAKey)), addr.tag) === null, "a card whose key isn't a real P-256 key is rejected");
    check(await addrReadCard(await signedCard(addr.studentPub, { who: undefined }), addr.tag) === null, "a card with no sealed field is rejected, as in the app");
    check(await addrReadCard(JSON.stringify({ ...JSON.parse(addr.card), s: 5 }), addr.tag) === null, "a card whose fields aren't text is rejected");
    check(!!addrSchool && addrSchool.signing.privateKey instanceof CryptoKey && !addrSchool.signing.privateKey.extractable && !addrSchool.encryption.privateKey.extractable, "the school's private keys can't be read back out of the page");
    const blockList = addrBlocksFrom(JSON.stringify([{ u: "_a", i: "00123456" }, { u: "_b", i: "7777" }, { u: "", i: "7777" }, { u: "_c", i: "1" }, { u: "_d", i: "77-77" }]));
    check(blockList.length === 2 && addrBlockedUsers("0012-3456", blockList).join() === "_a" && addrBlockedUsers("8888", blockList).length === 0 && addrBlocksFrom("nope").length === 0 && addrBlocksFrom("{}").length === 0, "a block covers one account and one ID, and a malformed list blocks nobody");
    const claim = (tag, creator, day) => ({ tag, creator, createdAt: 1700000000000 + day * 86400000 });
    const firstWins = addrWinner([claim("b", "_late", 5), claim("a", "_first", 1)], []);
    const newPhone = addrWinner([claim("old", "_first", 1), claim("b", "_late", 5), claim("new", "_first", 9)], []);
    const afterBlock = addrWinner([claim("a", "_first", 1), claim("b", "_late", 5)], ["_first"]);
    const noMakers = addrWinner([claim("a", "", 2), claim("b", "", 1)], []);
    check(firstWins.claim.tag === "a" && firstWins.others === 1 && newPhone.claim.tag === "new" && newPhone.others === 1, "the account that registered an ID first keeps it, using its newest card");
    check(afterBlock.claim.tag === "b" && afterBlock.others === 0 && addrWinner([claim("a", "_first", 1)], ["_first"]) === null && addrWinner([], []) === null, "a blocked account's card doesn't count, so the next claim takes its place");
    check(noMakers.claim.tag === "b" && noMakers.others === 1, "cards with no known maker are never treated as one account's");

    // A student without the app registers their ID number on the website.
    {
      asRole("student");
      profile.cloudSaved = true;
      const code = usableCode(profile.key);
      const cloud = new Map();
      const cards = () => [...cloud.values()].filter((r) => /^addr\.v2\.\d+$/.test(r.recordName));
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
      const freshProfile = async () => put({ recordType: "WHSWebProfile", recordName: profileName, fields: { nameSeal: { value: await sealProfileNames(code, "José Ñandú", "José", profileName) }, role: { value: "student" } } }, me);
      await freshProfile();
      const access = async () => studentAddressAccess(cloud.get(profileName), code);

      check(await registerWebStudentID("12") === "invalid", "the website refuses an ID number that is too short");
      check(await registerWebStudentID(addr.id) === "registered", "a student without the app can register an ID number on the website");
      const first = await access();
      const tag = first ? first.tag : "";
      const cardName = addrCardRecordName(tag);
      const made = cloud.get(cardName);
      const madeCard = made ? await addrReadSlotCard(fieldValue(made, "nameSeal"), cardName) : null;
      check(!!madeCard && cards().length === 1 && fieldValue(made, "role") === "address" && made.recordType === "WHSWebProfile", "the website publishes a signed address card of the kind the app reads, in one of the fixed slots");
      check(!!first && madeCard.t === tag && first.id === addr.id && addrToBase64(first.publicKey) === madeCard.enc, "the key in the student's profile is the one on the card");
      check(![...cloud.values()].some((r) => JSON.stringify(r).includes(addr.id)), "the ID number itself is not stored anywhere in the clear");
      const madeWho = madeCard && addrSchool ? await addrOpenWho(madeCard.who, tag, addrSchool) : null;
      check(!!madeWho && madeWho.id === addr.id && madeWho.name === "José Ñandú", "staff can read the ID and name on a card made on the website");
      const webTicket = addrSchool && madeCard ? await addrMakeTicket(addr.passID, tag, testPassKey, madeCard.encryptionKey, addrSchool) : null;
      check(!!webTicket && !!first && await addrOpenTicket(webTicket, addr.passID, tag, first.privateKey, first.publicKey, addrSig) === testPassKey, "a pass sent to an ID registered on the website opens for that student");
      check(await webStudentIDState() === "registered", "the website shows that an ID number is saved");

      check(await registerWebStudentID(addr.id) === "registered" && (await access()).tag === tag && addrToBase64((await access()).publicKey) === madeCard.enc && cards().length === 1, "saving the same ID again keeps the tag and the key, so waiting passes still open");

      check(await registerWebStudentID("7777") === "registered" && !cloud.has(cardName) && cards().length === 1, "changing the ID number gives up the old card only after the new one is saved");
      const otherTag = (await access()).tag;
      const otherWho = await addrOpenWho((await addrReadCard(fieldValue(cloud.get(addrCardRecordName(otherTag)), "nameSeal"), otherTag)).who, otherTag, addrSchool);
      check(otherTag !== tag && otherWho.id === "7777", "the new card has its own tag and carries the new ID");

      // Another account already claims the ID: the student isn't told (that answer would say which
      // IDs are in use), their card is published, and staff see both claims.
      put({ recordType: "WHSWebProfile", recordName: "addr.v2.79", fields: { role: { value: "address" }, nameSeal: { value: addr.card } } }, "_someone");
      check(await registerWebStudentID(addr.id) === "registered" && cloud.get("addr.v2.79").created.userRecordName === "_someone" && cards().length === 2, "an ID another account registered is not reported as taken, and the other card is left alone");
      cloud.delete("addr.v2.79");

      // An administrator removed this student's card and the slot went to someone else.
      const lostTag = (await access()).tag;
      put({ recordType: "WHSWebProfile", recordName: addrCardRecordName(lostTag), fields: { role: { value: "address" }, nameSeal: { value: addr.card } } }, "_someone");
      check(await registerWebStudentID(addr.id) === "registered" && (await access()).tag !== lostTag && cloud.get(addrCardRecordName(lostTag)).created.userRecordName === "_someone", "when the student's slot has gone to someone else, they start again under a new tag");
      cloud.delete(addrCardRecordName(lostTag));

      // The slot is taken between the check and the save: another slot is tried.
      await removeWebStudentID();
      let raced = 0;
      const realModify = window.restModify;
      stub("restModify", async (record, op) => {
        if (/^addr\.v2\./.test(record.recordName) && op === "create" && raced === 0) { raced += 1; throw Object.assign(new Error("CONFLICT"), { code: "CONFLICT" }); }
        return realModify(record, op);
      });
      check(await registerWebStudentID("7777") === "registered" && raced === 1 && cards().length === 1 && addrCardRecordName((await access()).tag) === cards()[0].recordName, "a slot taken a moment ago means another slot, not a failure");
      stub("restModify", realModify);
      const keptTag = (await access()).tag;

      const beforeMove = (await access()).publicKey;
      const nextCode = "ABCDE23456";
      put({ recordType: "WHSWebProfile", recordName: await profileRecordName(nextCode), fields: { nameSeal: { value: await sealProfileNames(nextCode, "José Ñandú", "José", await profileRecordName(nextCode)) } } }, me);
      const movedTo = async () => studentAddressAccess(cloud.get(await profileRecordName(nextCode)), nextCode);
      check(await moveWebAddress(code, nextCode) === "moved" && (await movedTo()).tag === keptTag && (await movedTo()).id === "7777" && addrToBase64((await movedTo()).publicKey) !== addrToBase64(beforeMove), "a web code reset moves the ID to the new code with a new key");
      const movedCard = await addrReadCard(fieldValue(cloud.get(addrCardRecordName(keptTag)), "nameSeal"), keptTag);
      check(!!movedCard && movedCard.enc === addrToBase64((await movedTo()).publicKey) && cards().length === 1, "after a reset the card carries the new key");

      check(await removeWebStudentID() === "removed" && !cloud.has(addrCardRecordName(keptTag)) && (await access()) === null && await webStudentIDState() === "none", "removing the ID takes the card down and forgets the key");

      await registerWebStudentID(addr.id);
      profile.cloudSaved = true;
      check(cards().length === 1 && await eraseOwnedProfileRecords(profile) !== "failed" && cards().length === 0 && !cloud.has(profileName), "deleting the profile takes the ID card down too");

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
      const cards = () => [...cloud.values()].filter((r) => /^addr\.v2\.\d+$/.test(r.recordName));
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
      const made = cards()[0];
      const cardName = made ? made.recordName : "";
      const madeCard = made ? await addrReadSlotCard(fieldValue(made, "nameSeal"), cardName) : null;
      const tag = madeCard ? madeCard.t : "";
      const grant = cloud.get(grantName);
      check(!!madeCard && cards().length === 1 && made.recordType === "WHSWebProfile" && fieldValue(made, "role") === "address", "staff registration publishes the same kind of address card");
      const madeWho = madeCard ? await addrOpenWho(madeCard.who, tag, addrSchool) : null;
      check(!!madeWho && madeWho.id === addr.id && madeWho.name === "Ana Ruiz", "the ID and name staff typed are what teachers will find");
      check(!!grant && grant.recordType === PASS_TYPE && fieldValue(grant, "kind") === "addrgrant" && String(fieldValue(grant, "dates")).indexOf("whs5.") === 0, "the student's key waits in a staff-made record, locked with the setup code");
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
      const ticket = mine ? await addrMakeTicket(addr.passID, tag, testPassKey, madeCard.encryptionKey, addrSchool) : null;
      check(!!ticket && await addrOpenTicket(ticket, addr.passID, tag, mine.privateKey, mine.publicKey, addrSig) === testPassKey, "a pass sent to a staff-registered ID opens for that student");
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
      check((await staffRegisterStudentID(addr.id, "Ana Ruiz", "GGGGG88888")).state === "taken" && cards().length === 1 && cloud.get(cardName).created.userRecordName === "_student", "an administrator can't replace a registration a student's own account made");
      cloud.set(cardName, { ...staffMade, created: { userRecordName: "_down" } });
      check((await staffRegisterStudentID(addr.id, "Ana Ruiz", "GGGGG88888")).state === "unavailable" && cloud.has(cardName), "nothing is replaced when the other account can't be checked");
      cloud.set(cardName, staffMade);
      // The stand-in database lets only the creator delete; an administrator may delete any record.
      stub("restModifyOps", async (ops) => ({ records: ops.map((op) => { cloud.delete(op.record.recordName); return { recordName: op.record.recordName, deleted: true }; }) }));
      check((await staffRegisterStudentID(addr.id, "Ana Ruiz", "GGGGG88888")).state === "registered" && cards().length === 1 && cards()[0].created.userRecordName === "_admin", "an administrator can re-register an ID another staff member registered");
      const adminRecord = cards()[0];
      const adminCard = await addrReadSlotCard(fieldValue(adminRecord, "nameSeal"), adminRecord.recordName);
      check(!!adminCard && adminCard.t !== tag, "the replacement is a new card under a new tag");
      // An administrator's removal blocks an account from an ID: that account can't register it for anyone.
      stub("openStaffBody", async (stored) => String(stored).slice(STAFF_BODY_PREFIX.length));
      stub("fetchStaffRole", async (user) => (user === "_admin" ? { state: "staff", role: "administrator" } : user === "_teacher" ? { state: "staff", role: "teacher" } : { state: "none" }));
      put({ recordType: PASS_TYPE, recordName: ADDR_BLOCKS_NAME, fields: { kind: { value: "addrblock" }, dates: { value: STAFF_BODY_PREFIX + JSON.stringify([{ u: "_admin", i: addr.id }]) } } }, "_admin");
      check((await staffRegisterStudentID(addr.id, "Ana Ruiz", "HHHHH99999")).state === "blocked", "a staff account an administrator blocked from an ID can't register it");
      cloud.delete(ADDR_BLOCKS_NAME);
      asRole("student"); useCloud(); stub("ckWebAuthToken", () => "");
      forgetLocalAddress();
      check(await claimAddressGrant("GGGGG88888") === "claimed" && localAddressAccess().pub === adminCard.enc, "the student picks up the key from the administrator's registration");
      forgetLocalAddress();
      restore();
      asRole("teacher"); useCloud();
      await cleanUpAddressGrants(true);
      cards().forEach((record) => cloud.delete(record.recordName));
      cloud.set(cardName, staffMade);
      who = "_teacher";
      const before = fieldValue(cloud.get(cardName), "nameSeal");
      check((await staffRegisterStudentID(addr.id, "Ana Ruiz", "DDDDD55555")).state === "registered" && fieldValue(cloud.get(cardName), "nameSeal") !== before && cards().length === 1 && (await addrReadCard(fieldValue(cloud.get(cardName), "nameSeal"), tag)) !== null, "the staff member who registered an ID can register it again with a new code, on the same card");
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
    const cardRecord = (creator, day = 0) => ({ recordName: "addr.v2.79", recordType: "WHSWebProfile", created: { timestamp: 1700000000000 + day * 86400000, userRecordName: creator }, fields: { role: { value: "address" }, nameSeal: { value: addr.card } } });
    // A second card claiming the same ID, made the way the website makes one.
    const rivalCard = async (creator, day, name) => {
      const tag = addrNewTag();
      const keys = await addrNewKeyPair(false);
      const who = await addrSealWho(addr.id, name, tag, addrFromBase64(addr.schoolEncPub));
      const json = await addrMakeCard(tag, keys.publicKey, await addrNewKeyPair(true), who);
      return { recordName: addrCardRecordName(tag), recordType: "WHSWebProfile", created: { timestamp: 1700000000000 + day * 86400000, userRecordName: creator }, fields: { role: { value: "address" }, nameSeal: { value: json } } };
    };
    const blockRecord = (type, list, writer = "_admin", editor = writer, id = addr.id) => ({ recordName: ADDR_BLOCKS_NAME, recordType: type, created: { userRecordName: writer }, modified: { userRecordName: editor }, fields: { kind: { value: "addrblock" }, dates: { value: STAFF_BODY_PREFIX + JSON.stringify(list.split(",").map((u) => ({ u: u.trim(), i: id }))) } } });
    let slotReads = 0;
    const lookWith = (ok, rows) => {
      window._addrDirectory = null;
      stub("lookupNamed", async (names) => {
        if (names.length > 1) slotReads += 1;
        return { ok, records: new Map(rows.filter((row) => names.includes(row.recordName)).map((row) => [row.recordName, row])) };
      });
    };
    stub("addressSchoolKeys", async () => addrSchool);
    stub("openStaffBody", async (stored) => String(stored).slice(STAFF_BODY_PREFIX.length));
    stub("fetchStaffRole", async (user) => (user === "_admin" ? { state: "staff", role: "administrator" } : user === "_teacher" ? { state: "staff", role: "teacher" } : { state: user === "_down" ? "error" : "none" }));
    check((await lookupPassAddress("12")).state === "invalid", "an ID that is too short is not looked up");
    lookWith(false, []);
    check((await lookupPassAddress(addr.id)).state === "error", "a lookup that couldn't finish is not reported as an unregistered ID");
    lookWith(true, []);
    check((await lookupPassAddress(addr.id)).state === "missing", "an ID nobody registered is reported as that");
    lookWith(true, [cardRecord("_student")]);
    slotReads = 0;
    const lookedUp = await lookupPassAddress(addr.id);
    check(lookedUp.state === "found" && lookedUp.tag === addr.tag && lookedUp.name === "José Ñandú" && lookedUp.registeredAt === 1700000000000 && lookedUp.otherClaims === 0, "a registered ID gives the name and when it was registered");
    check(slotReads === 10, "finding a student reads every card slot, so nothing on the network shows which ID was asked for");
    slotReads = 0;
    check((await lookupPassAddress(addr.id)).state === "found" && slotReads === 0, "the list of cards is kept for a few minutes, so the next lookup doesn't read every slot again");
    lookWith(true, [{ ...cardRecord("_student"), recordName: "addr.v2.80" }]);
    check((await lookupPassAddress(addr.id)).state === "missing", "a card copied into a slot its tag doesn't belong to is not found");
    lookWith(true, [{ ...cardRecord("_student"), recordType: "WHSTeacherPass" }]);
    check((await lookupPassAddress(addr.id)).state === "missing", "a record of another type in a card slot is not a card");
    const rivalLate = await rivalCard("_late", 5, "Ben Ortiz");
    lookWith(true, [rivalLate, cardRecord("_student")]);
    const contested = await lookupPassAddress(addr.id);
    check(contested.state === "found" && contested.name === "José Ñandú" && contested.otherClaims === 1, "when two accounts claim an ID the earlier registration is used, and staff are told there is another");
    check(issuePassConfirmText(asked, contested, "José Ñandú", askedAt).includes(asked.issuePassOtherClaims) && !askedNew.includes(asked.issuePassOtherClaims), "the teacher is told when another account also claims the ID");
    lookWith(true, [rivalLate, cardRecord("_student"), blockRecord("WHSTeacherPass", "_student")]);
    const afterRemoval = await lookupPassAddress(addr.id);
    check(afterRemoval.state === "found" && afterRemoval.name === "Ben Ortiz" && afterRemoval.otherClaims === 0, "once an administrator removes the first account, the next claim takes its place");
    const newPhoneCard = await rivalCard("_student", 9, "José Ñandú");
    lookWith(true, [rivalLate, cardRecord("_student"), newPhoneCard]);
    const moved = await lookupPassAddress(addr.id);
    check(moved.state === "found" && addrCardRecordName(moved.tag) === newPhoneCard.recordName && moved.otherClaims === 1, "the owner's newest card is used, so a new phone takes over from the old one");
    lookWith(true, [cardRecord("_student"), blockRecord("WHSTeacherPass", "_other, _student")]);
    check((await lookupPassAddress(addr.id)).state === "missing", "a registration an administrator removed stays removed");
    lookWith(true, [cardRecord("_student"), blockRecord("WHSTeacherPass", "_student", "_admin", "_admin", "7777")]);
    check((await lookupPassAddress(addr.id)).state === "found", "a block for another ID doesn't hide this registration");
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
    const plainBlock = blockRecord("WHSTeacherPass", "_student");
    plainBlock.fields.dates.value = JSON.stringify([{ u: "_student", i: addr.id }]);
    lookWith(true, [cardRecord("_student"), plainBlock]);
    check((await lookupPassAddress(addr.id)).state === "found", "a block list that isn't sealed with the staff key is ignored");
    lookWith(true, [cardRecord("_teacher")]);
    check((await lookupPassAddress(addr.id)).staffMade === true && lookedUp.staffMade === false, "a lookup says when a staff member made the registration");
    lookWith(true, [cardRecord(""), blockRecord("WHSTeacherPass", "_other")]);
    check((await lookupPassAddress(addr.id)).state === "error", "with a block in place, a registration whose creator isn't known is not used");

    // Lifting a block (administrators): only that ID's entries go, and the save names the version read.
    const listRecord = (entries, writer = "_admin") => ({ recordName: ADDR_BLOCKS_NAME, recordType: "WHSTeacherPass", recordChangeTag: "tag1", created: { userRecordName: writer }, modified: { userRecordName: writer }, fields: { kind: { value: "addrblock" }, dates: { value: STAFF_BODY_PREFIX + JSON.stringify(entries) } } });
    let liftOps = [], liftAudits = [], liftAnswer = { records: [{ recordName: ADDR_BLOCKS_NAME }] };
    stub("restModifyOps", async (ops) => { liftOps = liftOps.concat(ops); return liftAnswer; });
    stub("sealStaffBody", async (plain, record, field) => (record === ADDR_BLOCKS_NAME && field === "dates" ? STAFF_BODY_PREFIX + plain : ""));
    stub("auditLog", (action) => { liftAudits.push(action); });
    stub("ckWebAuthToken", () => "test");
    lookWith(true, [listRecord([{ u: "_a", i: addr.id }, { u: "_b", i: "7777" }, { u: "_c", i: addr.id }])]);
    check(await addressBlockCount(addr.id) === 2 && await addressBlockCount("7777") === 1 && await addressBlockCount("8888") === 0, "the block list says how many accounts are blocked from an ID");
    check(await liftAddressBlock(addr.id) === "notAdmin" && liftOps.length === 0, "only an administrator can lift a block");
    stub("fetchStaffRole", async (user) => (!user || user === "_admin" ? { state: "staff", role: "administrator" } : user === "_teacher" ? { state: "staff", role: "teacher" } : { state: user === "_down" ? "error" : "none" }));
    check(await liftAddressBlock("00-1234 56") === "lifted" && liftOps.length === 1 && liftOps[0].operationType === "update" && liftOps[0].record.recordChangeTag === "tag1"
      && liftOps[0].record.fields.dates.value === STAFF_BODY_PREFIX + JSON.stringify([{ u: "_b", i: "7777" }]) && liftOps[0].record.fields.kind.value === "addrblock"
      && liftAudits.join() === "lift_address_block", "lifting a block removes only that ID's entries and is written to the audit log");
    liftOps = []; liftAudits = [];
    lookWith(true, [listRecord([{ u: "_a", i: addr.id }])]);
    check(await liftAddressBlock(addr.id) === "lifted" && liftOps.length === 1 && liftOps[0].operationType === "delete" && liftOps[0].record.recordChangeTag === "tag1", "lifting the last block deletes the list");
    liftOps = []; liftAudits = [];
    check(await liftAddressBlock("7777") === "none" && await liftAddressBlock("12") === "invalid" && liftOps.length === 0 && liftAudits.length === 0, "an ID with no block, or an invalid one, changes nothing");
    liftAnswer = { records: [{ recordName: ADDR_BLOCKS_NAME, serverErrorCode: "CONFLICT" }] };
    check(await liftAddressBlock(addr.id) === "unavailable" && liftAudits.length === 0, "a list another administrator changed meanwhile is not overwritten");
    liftOps = [];
    lookWith(true, [listRecord([{ u: "_a", i: addr.id }], "_teacher")]);
    check(await liftAddressBlock(addr.id) === "none" && liftOps.length === 0, "a list administrators didn't write holds no blocks to lift");
    lookWith(false, []);
    check(await addressBlockCount(addr.id) === null && await liftAddressBlock(addr.id) === "unavailable" && liftOps.length === 0, "a block list that couldn't be read is left alone");
    stub("ckWebAuthToken", () => "");
    check(await liftAddressBlock(addr.id) === "needsApple", "lifting a block needs the Apple sign-in");

    // Removing a registration (administrators): the account is blocked first, then the card is deleted.
    stub("ckWebAuthToken", () => "test");
    const removable = (creator) => Object.assign(cardRecord(creator), { recordChangeTag: "card1" });
    liftAnswer = { records: [{ recordName: "x" }] };
    liftOps = []; liftAudits = [];
    lookWith(true, [removable("_student"), listRecord([{ u: "_b", i: "7777" }])]);
    let removed = await adminRemoveAddress(addr.tag, addr.id);
    check(removed.state === "removed" && removed.blocked === true && liftOps.length === 2
      && liftOps[0].operationType === "update" && liftOps[0].record.recordName === ADDR_BLOCKS_NAME && liftOps[0].record.recordChangeTag === "tag1"
      && liftOps[0].record.fields.dates.value === STAFF_BODY_PREFIX + JSON.stringify([{ u: "_b", i: "7777" }, { u: "_student", i: addr.id }])
      && liftOps[1].operationType === "delete" && liftOps[1].record.recordName === "addr.v2.79" && liftOps[1].record.recordChangeTag === "card1"
      && liftAudits.join() === "remove_address" && window._addrDirectory === null, "removing a registration blocks the account for that ID, then deletes that card");
    liftOps = []; liftAudits = [];
    lookWith(true, [removable("_student")]);
    removed = await adminRemoveAddress(addr.tag, addr.id);
    check(removed.state === "removed" && liftOps.length === 2 && liftOps[0].operationType === "create" && liftOps[0].record.recordType === "WHSTeacherPass"
      && liftOps[0].record.fields.kind.value === "addrblock" && liftOps[0].record.fields.dates.value === STAFF_BODY_PREFIX + JSON.stringify([{ u: "_student", i: addr.id }]), "the first block starts the list");
    liftOps = [];
    lookWith(true, [removable("_student"), listRecord([{ u: "_student", i: addr.id }])]);
    removed = await adminRemoveAddress(addr.tag, addr.id);
    check(removed.state === "removed" && removed.blocked === true && liftOps.length === 1 && liftOps[0].operationType === "delete", "an account already blocked for the ID isn't added twice");
    liftOps = [];
    lookWith(true, [removable("_teacher"), listRecord([{ u: "_b", i: "7777" }])]);
    removed = await adminRemoveAddress(addr.tag, addr.id);
    check(removed.state === "removed" && removed.blocked === false && liftOps.length === 1 && liftOps[0].operationType === "delete" && liftOps[0].record.recordName === "addr.v2.79", "a card staff made is deleted without blocking that staff member");
    liftOps = [];
    let staleDeleted = [];
    stub("deleteOwnRecords", async (names) => { staleDeleted = staleDeleted.concat(names); return true; });
    lookWith(true, [removable("_student"), listRecord([{ u: "_x", i: "7777" }], "_teacher")]);
    removed = await adminRemoveAddress(addr.tag, addr.id);
    check(removed.state === "removed" && staleDeleted.join() === ADDR_BLOCKS_NAME && liftOps[0].operationType === "create"
      && liftOps[0].record.fields.dates.value === STAFF_BODY_PREFIX + JSON.stringify([{ u: "_student", i: addr.id }]), "a list administrators didn't write is replaced, not added to");
    liftOps = []; liftAudits = [];
    lookWith(true, []);
    removed = await adminRemoveAddress(addr.tag, addr.id);
    check(removed.state === "removed" && removed.blocked === false && liftOps.length === 0 && liftAudits.length === 0, "a card that is already gone needs nothing");
    const otherTag = addrNewTag();
    lookWith(true, [Object.assign(removable("_student"), { recordName: addrCardRecordName(otherTag) })]);
    removed = await adminRemoveAddress(otherTag, addr.id);
    check(removed.state === "removed" && liftOps.length === 0, "a slot that now holds someone else's card is left alone");
    lookWith(true, [removable("")]);
    check((await adminRemoveAddress(addr.tag, addr.id)).state === "unavailable" && liftOps.length === 0, "a card whose creator isn't known is not removed");
    lookWith(true, [removable("_down")]);
    check((await adminRemoveAddress(addr.tag, addr.id)).state === "unavailable" && liftOps.length === 0, "nothing is removed when the creator's role couldn't be checked");
    liftOps = [];
    lookWith(true, [removable("_student"), listRecord([])]);
    liftAnswer = { records: [{ recordName: ADDR_BLOCKS_NAME, serverErrorCode: "CONFLICT" }] };
    check((await adminRemoveAddress(addr.tag, addr.id)).state === "unavailable" && liftOps.length === 1 && liftAudits.length === 0, "the card stays when the block couldn't be saved");
    liftOps = [];
    lookWith(false, []);
    check((await adminRemoveAddress(addr.tag, addr.id)).state === "unavailable" && (await adminRemoveAddress("nope", addr.id)).state === "invalid" && (await adminRemoveAddress(addr.tag, "12")).state === "invalid" && liftOps.length === 0, "a removal that can't be checked, or isn't valid, changes nothing");
    stub("fetchStaffRole", async (user) => (user === "_admin" ? { state: "staff", role: "administrator" } : !user || user === "_teacher" ? { state: "staff", role: "teacher" } : { state: "none" }));
    lookWith(true, [removable("_student")]);
    check((await adminRemoveAddress(addr.tag, addr.id)).state === "notAdmin" && liftOps.length === 0, "a teacher can't remove a registration");
    window._addrDirectory = null;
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
    const cachedPassKey = newPassKey();
    await rememberPassKey(cachedPassKey);
    check(codeKeyCache.size === 1 && passKeyCache.size === 5 && passKeyCache.has(cachedPassKey), "a 256-bit pass key is kept with the other pass keys");
    forgetCodeKey(cachedPassKey);
    check(passKeyCache.size === 4, "and forgotten on its own");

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
    window._addrDirectory = { byID: new Map([["00123456", []]]), at: Date.now() };
    window._addrSchoolKeys = { keys: {}, at: Date.now() };
    forgetLocalProfile();
    check(codeKeyCache.size === 0 && passKeyCache.size === 0, "signing out clears cached code keys");
    check(window._addrSchoolKeys === null && window._addrDirectory === null, "signing out clears the school's address keys and the list of registered IDs");

    // The browser saves a locked device key, never the code.
    profile = { displayName: "T", firstName: "T", role: "student", key: "ABCDE23456", guest: true, cloudSaved: true, classes: [] };
    const keptForLater = await rememberProfileCode("ABCDE23456");
    const savedText = localStorage.getItem("whsWebProfile") || sessionStorage.getItem("whsWebProfileSession") || "";
    check(keptForLater && savedText && !savedText.toUpperCase().includes("ABCDE23456") && JSON.parse(savedText).key === "whsk:5cc110d3709f3aa31942364a676d2032", "the saved profile holds a device key, not the code");
    const handle = JSON.parse(savedText).key;
    forgetCodeKeys();
    check(await profileRecordName(handle) === "profile.v2.5cc110d3709f3aa31942364a676d2032", "the device key finds the same records after a restart");
    check(await openSeal(handle, "whs1.C6t8uM5f3OYCmyozqyq6wi3pGxGATVjaoZi8K1GdfoL8wLmPdqmvDuvM92YQ2R2OxoseOGI/") === "Grade 10 · Señor García" && await openSeal(handle, appSeal, sealPlaceName, "gradeSeal") === "Grade 10 · Señor García" && await openSeal(handle, appSeal, sealPlaceName, "nameSeal") === "", "the device key opens the student's data, each value only in its own field");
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

    const sharedModeBox = document.getElementById("sharedComputer");
    document.getElementById("keepSignedIn").checked = true;
    sharedModeBox.click();
    check(!wantsToStaySignedIn("keepSignedIn") && document.getElementById("guestKeepSignedIn").disabled, "shared computers disable both extended sign-in choices");
    sharedModeBox.click();
    check(!wantsToStaySignedIn("keepSignedIn"), "leaving shared mode never restores an old opt-in");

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

    // School pages: the same dates and links as the app's More tab.
    const langBefore = lang;
    const dayStamps = SCHOOL_DATES.map((row) => row[0]);
    check(SCHOOL_DATES.length === 32 && dayStamps.join() === dayStamps.slice().sort().join() && dayStamps[0] === "2026-08-31" && dayStamps[31] === "2027-06-14"
      && SCHOOL_DATES.every((row) => SCHOOL_DATE_TITLES[row[1]] && SCHOOL_DATE_TITLES[row[1]].length === 2 && SCHOOL_DATE_DETAILS[row[2]] && SCHOOL_DATE_DETAILS[row[2]].length === 2), "the school year's 32 dates are in order and worded in both languages");
    const midYear = schoolDatesSplit(new Date(2026, 11, 4));
    check(midYear.upcoming.length === 18 && midYear.past.length === 14 && midYear.upcoming[0].day === "2026-12-10" && schoolDatesSplit(new Date(2026, 11, 10)).upcoming[0].day === "2026-12-10"
      && schoolDatesSplit(new Date(2027, 5, 15)).upcoming.length === 0 && schoolDatesSplit(new Date(2026, 7, 1)).past.length === 0, "dates are split into upcoming (today included) and earlier");
    lang = "es";
    check(schoolDates()[2].title === "Día del Trabajo" && schoolDates()[2].details === "No hay clases" && /septiembre/.test(schoolDateLine(schoolDates()[2].date)), "dates read in Spanish");
    lang = "en";
    check(schoolDates()[2].title === "Labor Day" && schoolDateLine(schoolDates()[2].date) === "Monday, September 7, 2026", "dates read in English");
    for (const role of ["student", "parent", "teacher"]) {
      asRole(role);
      show("more");
      const more = document.getElementById("view-more");
      const links = [...more.querySelectorAll("a.school-link")];
      check(!!more.querySelector('[data-go="dates"]') && links.length === 3 && links.every((link) => link.target === "_blank" && /noopener/.test(link.rel))
        && links[0].getAttribute("href") === SCHOOL_HANDBOOK && links[1].href === SCHOOL_GRADUATION_URL && links[2].href === SCHOOL_PROGRAM_URL, "More has the School section for a " + role);
    }
    show("dates");
    const datesView = document.getElementById("view-dates");
    check(view === "dates" && !datesView.classList.contains("hidden") && datesView.querySelectorAll(".date-row").length === 32 && !!datesView.querySelector('[data-view="more"]'), "the important dates page lists every date");
    asRole("parent");
    show("home");
    check(!!document.querySelector('#view-home [data-go="dates"]'), "a parent's home has the important dates");
    const handbook = await realFetch(SCHOOL_HANDBOOK, { method: "HEAD" });
    check(handbook.ok && /pdf/i.test(handbook.headers.get("content-type") || ""), "the handbook PDF is on the site");
    asRole("administrator");
    show("register");
    check(!!document.getElementById("adminLookupID") && !!document.querySelector('[data-action="adminIdLookup"]'), "an administrator sees the ID lookup card");
    // The lookup shows who holds the ID and offers the two actions.
    stub("ensureCloud", async () => {});
    stub("ensureSavedStaffSession", async () => true);
    stub("lookupPassAddress", async () => ({ state: "found", tag: addr.tag, name: "José Ñandú", registeredAt: 1700000000000, staffMade: false, otherClaims: 1 }));
    stub("addressBlockCount", async () => 2);
    document.getElementById("adminLookupID").value = addr.id;
    await adminIdLookupAction();
    const adminResult = document.getElementById("adminIdResult");
    check(/José Ñandú/.test(adminResult.textContent) && !!adminResult.querySelector('[data-action="adminRemoveAddress"]') && !!adminResult.querySelector('[data-action="liftAddressBlock"]')
      && window._adminIdFound.id === addr.id && document.getElementById("adminIdLookupBtn").disabled === false, "the lookup shows who an ID is registered to, with remove and lift buttons");
    let removeArgs = null;
    stub("askSheet", async () => true);
    stub("adminRemoveAddress", async (tag, id) => { removeArgs = [tag, id]; return { state: "removed", blocked: true }; });
    await adminRemoveAddressAction();
    check(removeArgs && removeArgs[0] === addr.tag && removeArgs[1] === addr.id && adminResult.innerHTML === "" && document.getElementById("adminIdError").className === "ok" && document.getElementById("adminIdError").textContent === t().adminIdRemovedBlocked, "removing from the lookup removes that card and says the account is blocked");
    stub("lookupPassAddress", async () => ({ state: "missing" }));
    stub("addressBlockCount", async () => 0);
    await adminIdLookupAction();
    check(adminResult.textContent === t().adminIdMissing && !adminResult.querySelector("button"), "an ID nobody registered offers nothing to remove");
    stub("askSheet", async () => false);
    stub("lookupPassAddress", async () => ({ state: "found", tag: addr.tag, name: "", registeredAt: 0, staffMade: true, otherClaims: 0 }));
    await adminIdLookupAction();
    removeArgs = null;
    await adminRemoveAddressAction();
    check(removeArgs === null && !!adminResult.querySelector('[data-action="adminRemoveAddress"]') && !adminResult.querySelector('[data-action="liftAddressBlock"]'), "nothing is removed unless the administrator confirms");
    document.getElementById("adminLookupID").value = "12";
    await adminIdLookupAction();
    check(document.getElementById("adminIdError").textContent === t().studentIdInvalid && window._adminIdFound === null, "an invalid ID is not looked up");
    restore();
    asRole("teacher");
    show("register");
    check(!document.getElementById("adminLookupID") && !!document.getElementById("regStudentID"), "a teacher registers IDs but doesn't get the administrator's lookup");

    // GPA estimator: the app's arithmetic, on the grades already kept with each class.
    const gpaClasses = [
      { id: "c1", subject: "Algebra", teacher: "R", courseLevel: "Honors", letterGrade: "A" },
      { id: "c2", subject: "Biology", teacher: "S", courseLevel: "AP", letterGrade: "A" },
      { id: "c3", subject: "English", teacher: "T", courseLevel: "College Prep", letterGrade: "B+" },
      { id: "c4", subject: "Art", teacher: "U", courseLevel: "Elective", letterGrade: "" },
      { id: "c5", subject: "Gym", teacher: "V", courseLevel: "College Prep", letterGrade: "Z" }
    ];
    const gpa = gpaEstimate(gpaClasses);
    check(gpa.graded === 3 && Math.abs(gpa.unweighted - 11.3 / 3) < 1e-9 && Math.abs(gpa.weighted - (4.5 + 5 + 3.3) / 3) < 1e-9, "the GPA estimate averages graded classes, with Honors +0.5 and AP +1.0 capped at 5.0");
    check(gpaEstimate([]) === null && gpaEstimate([{ letterGrade: "" }, { letterGrade: "toString" }]) === null && gpaEstimate([{ letterGrade: "F", courseLevel: "Dual Enrollment" }]).weighted === 1, "no grades means no estimate, and only real letter grades count");
    asRole("student");
    profile.classes = gpaClasses.map((course) => Object.assign({}, course));
    stub("storeProfile", () => {});
    lang = "en";
    show("classes");
    check(!!document.querySelector('#view-classes [data-go="gpa"]') && document.getElementById("gpaCardSub").textContent === "3.77 UW · 4.27 W", "Classes shows the GPA estimate");
    show("gpa");
    const gpaView = document.getElementById("view-gpa");
    check(view === "gpa" && gpaView.querySelectorAll(".gpa-num").length === 2 && gpaView.querySelectorAll("select.gpa-grade").length === 5 && gpaView.querySelector('select[data-grade-for="c3"]').value === "B+" && gpaView.querySelector('select[data-grade-for="c5"]').value === "", "a website-only student sees a grade picker for each class");
    setGuestLetterGrade("c4", "A-");
    check(profile.classes[3].letterGrade === "A-" && gpaEstimate(studyState().classes).graded === 4 && document.querySelector('#view-gpa select[data-grade-for="c4"]').value === "A-", "picking a grade saves it with the class and updates the estimate");
    setGuestLetterGrade("c4", "nonsense");
    setGuestLetterGrade("missing", "A");
    check(profile.classes[3].letterGrade === "" && profile.classes.length === 5, "anything that isn't a letter grade clears it");
    lang = "es";
    show("gpa");
    check(/3,77|3\.77/.test(document.querySelector("#view-gpa .gpa-num").textContent) && document.title === "Estimador de GPA · WHS", "the GPA page reads in Spanish");
    lang = "en";
    stub("isGuest", () => false);
    stub("hasWebKey", () => true);
    stub("loadStudy", async () => {});
    window._study = { classes: gpaClasses, spanish: {}, english: {} };
    show("gpa");
    check(isPairedStudent() && !document.querySelector("#view-gpa select") && document.querySelectorAll("#view-gpa .gpa-grade-shown").length === 5 && document.getElementById("view-gpa").textContent.includes(t().gpaFromApp), "a student paired with the app sees the grades set there, read-only");
    setGuestLetterGrade("c1", "F");
    check(window._study.classes[0].letterGrade === "A", "and can't change them on the website");
    restore();
    window._study = null;
    asRole("parent");
    show("gpa");
    check(view === "home" && !gpaCard(), "the GPA estimator is for students only");
    // Planning details the app sends inside the study file (this JSON was made by the app's WHSWebPlan).
    const appStudy = parseStudy("{\"classes\":[],\"spanish\":{},\"english\":{},\"plan\":{\"agenda\":[{\"day\":\"2026-12-01\",\"details\":\"Leave at 1:30\",\"title\":\"Dentist\"},{\"day\":\"2026-12-10\",\"details\":\"Bring permission form\",\"title\":\"Robotics meet\"},{\"day\":\"2026-12-24\",\"details\":\"\",\"title\":\"Capstone check-in\"}],\"capstone\":{\"done\":[\"topic\",\"mentor\"],\"notes\":{\"proposal\":\"Due after break\",\"topic\":\"Do bees <b>prefer<\\/b> native plants?\"},\"steps\":[\"topic\",\"mentor\",\"proposal\",\"research\",\"product\",\"checkin\",\"presentation\",\"reflection\"]},\"classOf2029\":true,\"credits\":[{\"earned\":4.5,\"id\":\"humanities\",\"required\":9},{\"earned\":5,\"id\":\"stem\",\"required\":9},{\"earned\":1,\"id\":\"peHealth\",\"required\":2},{\"earned\":2,\"id\":\"worldLanguage\",\"required\":2},{\"earned\":0,\"id\":\"personalFinance\",\"required\":0.5},{\"earned\":0,\"id\":\"capstone\",\"required\":1},{\"earned\":1.5,\"id\":\"electives\",\"required\":2.5}],\"creditsRequired\":26,\"locker\":{\"chromebook\":\"WHS-0042\",\"gym\":\"B-17\",\"number\":\"214\"},\"nextYear\":[{\"code\":\"301\",\"credits\":1,\"halfYear\":false,\"id\":\"m1\",\"level\":\"Honors\",\"title\":\"Algebra II\"},{\"code\":\"712\",\"credits\":0.5,\"halfYear\":true,\"id\":\"a1\",\"level\":\"Elective\",\"title\":\"Ceramics\"}],\"nextYearGrade\":11,\"v\":1}}");
    const appPlan = appStudy.plan;
    check(appPlan.credits.length === 7 && planCreditsEarned(appPlan) === 14 && appPlan.creditsRequired === 26 && appPlan.classOf2029 === true, "the app's graduation credits are read");
    check(appPlan.capstone.steps.length === 8 && appPlan.capstone.done.join() === "topic,mentor" && appPlan.capstone.notes.proposal === "Due after break", "the app's capstone checklist is read");
    check(appPlan.nextYear.length === 2 && planNextYearCredits(appPlan) === 1.5 && appPlan.nextYear[1].halfYear === true && appPlan.nextYearGrade === 11, "the app's next-year draft is read");
    check(JSON.stringify(appPlan.locker) === '{"number":"214","gym":"B-17","chromebook":"WHS-0042"}' && !/combo/i.test(JSON.stringify(appPlan)), "locker numbers are read and no combination is");
    const split = planAgendaSplit(appPlan, new Date(2026, 11, 4));
    check(split.upcoming.map((row) => row.title).join() === "Robotics meet,Capstone check-in" && split.earlier.map((row) => row.title).join() === "Dentist", "agenda dates split into coming up and earlier");
    check(parseStudy('{"classes":[]}').plan === null && parseStudy('{"plan":[1,2]}').plan === null && parseStudy('{"plan":"x"}').plan === null, "a study file without planning details has none");
    const odd = parsePlan({ credits: [{ id: "stem", earned: "1e9", required: -4 }, null, { earned: 2 }], capstone: { steps: ["topic", 7, ""], done: ["topic", "made-up"], notes: { topic: 5, "made-up": "x" } },
      nextYear: Array.from({ length: 60 }, (_, i) => ({ title: "T" + i, credits: "abc", halfYear: "yes" })), nextYearGrade: 99, locker: { number: 214, gym: "x".repeat(500), combo: "12-34-56" },
      agenda: [{ title: "ok", day: "2026-13-99x" }, { title: "", day: "2026-12-01" }, { title: "B", day: "2026-12-09" }, { title: "A", day: "2026-12-02" }] });
    check(odd.credits.length === 1 && odd.credits[0].earned === 99 && odd.credits[0].required === 0, "impossible credit numbers are kept in range");
    check(odd.capstone.steps.join() === "topic" && odd.capstone.done.join() === "topic" && Object.keys(odd.capstone.notes).length === 0, "only real capstone steps and text notes are kept");
    check(odd.nextYear.length === 24 && odd.nextYear[0].credits === 0 && odd.nextYear[0].halfYear === false && odd.nextYearGrade === 12, "the next-year draft is capped and typed");
    check(odd.locker.number === "" && odd.locker.gym.length === 120 && !("combo" in odd.locker), "locker fields are text only, cut to length, and nothing extra is kept");
    check(odd.agenda.map((row) => row.title).join() === "A,B", "agenda dates need a title and a real day, in order");
    // Edits a paired student's browser sends back to the app.
    const editsText = '{"v":1,"at":1796000000000,"credits":{"stem":5.5,"humanities":40},"capstone":{"done":{"proposal":true,"topic":false},"notes":{"topic":"","research":"Three sources"}},"locker":{"number":" 300 ","combo":"1-2-3"},"agenda":{"add":[{"id":"E1","title":"Game","details":"Home","day":"2026-12-12"},{"id":"E2","title":"Bad day","day":"2026-02-31"}],"remove":["GONE"]},"nextYear":[{"id":"m1","code":"301","title":"Algebra II","credits":1,"level":"H","halfYear":false}]}';
    const edits = parsePlanPatch(editsText);
    check(edits.credits.stem === 5.5 && edits.credits.humanities === 12 && edits.locker.number === "300" && !("combo" in edits.locker) && edits.agenda.add.length === 1 && edits.agenda.remove.join() === "GONE" && edits.nextYear.length === 1, "website edits are read by shape, kept in range, and never carry a combination");
    check(parsePlanPatch("not json") === null && parsePlanPatch("[]") === null && parsePlanPatch({ credits: {} }) === null && parsePlanPatch({ nextYear: [] }).nextYear.length === 0, "nothing usable means no edits, and an emptied draft still counts as one");
    const edited = applyPlanPatch(appPlan, edits);
    check(edited.credits.find((row) => row.id === "stem").earned === 5.5 && edited.capstone.done.join() === "mentor,proposal" && !("topic" in edited.capstone.notes) && edited.capstone.notes.research === "Three sources" && edited.locker.number === "300" && edited.locker.gym === "B-17" && edited.agenda.map((row) => row.title).join() === "Dentist,Robotics meet,Game,Capstone check-in" && edited.nextYear.length === 1, "edits change only what they name");
    check(appPlan.credits.find((row) => row.id === "stem").earned === 5 && appPlan.nextYear.length === 2 && JSON.stringify(applyPlanPatch(edited, edits)) === JSON.stringify(edited), "applying edits never changes the plan it was given, and twice is the same as once");
    const merged = mergePlanPatch(edits, { credits: { stem: 6 }, capstone: { done: { proposal: false }, notes: {} }, agenda: { add: [], remove: ["E1"] } });
    check(merged.credits.stem === 6 && merged.credits.humanities === 12 && merged.capstone.done.proposal === false && merged.capstone.notes.research === "Three sources" && merged.agenda.add.length === 0 && merged.agenda.remove.join() === "GONE,E1" && merged.nextYear.length === 1, "a later edit wins over an earlier one, field by field");

    // A student paired with the app, not signed in with Apple in this browser: read-only.
    profile = { displayName: "Test Student", firstName: "Test", role: "student", grade: "10", key: "MJ5HZ7CGCV" };
    stub("isGuest", () => false);
    stub("hasWebKey", () => true);
    stub("loadStudy", async () => {});
    stub("ckWebAuthToken", () => "");
    forgetPlanEdits();
    window._study = appStudy;
    renderMore();
    renderHome();
    check(!!document.querySelector('#view-more [data-go="planning"]') && !!document.querySelector('#view-home [data-go="planning"]') && document.querySelector('#view-home [data-plan-line="hub"]').textContent.indexOf("14 of 26 credits") === 0, "Home and More each have one way in to My planning, with the credit count on it");
    show("planning");
    const more = document.getElementById("view-planning");
    check(view === "planning" && document.title === "My Planning · WHS" && PLAN_VIEWS.every((id) => !!more.querySelector('[data-go="' + id + '"]')) && more.querySelector('[data-plan-line="credits"]').textContent === "14 of 26 credits" && more.querySelector('[data-plan-line="capstone"]').textContent === "2 of 8 complete" && more.querySelector('[data-plan-line="locker"]').textContent === "Locker 214 · Gym B-17" && more.querySelector('[data-view="home"]') !== null, "My planning lists the five pages with a summary of each");
    show("credits");
    const creditsView = document.getElementById("view-credits");
    check(view === "credits" && document.title === "Graduation Credits · WHS" && creditsView.querySelectorAll(".date-row").length === 7 && creditsView.textContent.includes("Physical Education and Health") && creditsView.textContent.includes("Starting with the Class of 2029") && !creditsView.querySelector("input, select, textarea, .plan-step-btn"), "without Apple sign-in the graduation credits page is read-only");
    check(creditsView.querySelector('.toolbar [data-view="planning"]') !== null && document.getElementById("planStatus").classList.contains("hidden"), "Back leads to My planning, and no notice shows when nothing has happened");
    check(!planEditable() && planNeedsApple() && !!creditsView.querySelector('[data-plan-act="apple"]') && planEdit({ credits: { stem: 9 } }) === false && window._planPatch === null, "and it offers Sign in with Apple instead of letting anything change");
    show("capstone");
    const capstoneView = document.getElementById("view-capstone");
    check(capstoneView.querySelectorAll(".plan-step").length === 8 && capstoneView.querySelectorAll(".plan-step.done").length === 2 && capstoneView.textContent.includes("Submit your proposal") && capstoneView.textContent.includes("Due after break"), "the capstone page shows each step, what's done and the notes");
    check(!capstoneView.querySelector(".plan-note b") && capstoneView.querySelector(".plan-note").textContent === "Do bees <b>prefer</b> native plants?", "a capstone note is shown as text, never as markup");
    show("nextyear");
    const nextView = document.getElementById("view-nextyear");
    check(nextView.textContent.includes("1.5 of 6 recommended credits") && nextView.textContent.includes("#301 · Honors") && nextView.textContent.includes("0.5 · half year") && nextView.textContent.includes("For grade 11") && !document.getElementById("planCourseQuery"), "the next-year page shows the draft and its credits");
    show("locker");
    const lockerView = document.getElementById("view-locker");
    check(lockerView.textContent.includes("214") && lockerView.textContent.includes("B-17") && lockerView.textContent.includes("WHS-0042") && lockerView.textContent.includes(t().lockerFooter), "the locker page shows the numbers and says combinations aren't sent");
    show("myagenda");
    const agendaView = document.getElementById("view-myagenda");
    check(["Dentist", "Robotics meet", "Capstone check-in", "Bring permission form"].every((text) => agendaView.textContent.includes(text)) && !!agendaView.querySelector('[data-go="dates"]') && !document.getElementById("planAgendaTitle"), "the agenda page shows the student's own dates and links to the school's");
    lang = "es";
    show("capstone");
    check(document.title === "Planificador de Capstone · WHS" && document.getElementById("view-capstone").textContent.includes("Elige un tema") && document.getElementById("view-capstone").textContent.includes("2 de 8 completados"), "the planning pages read in Spanish");
    lang = "en";

    // Signed in with Apple: changes are kept as edits and sent, locked, to the student's own profile.
    let appleToken = "test";
    const lockerInputs = () => document.querySelector("#view-locker input");
    stub("ckWebAuthToken", () => appleToken);
    const sent = [];
    let failSend = false;
    // What the profile holds for the app: the checks' stand-in for the record's studySeal field.
    let serverSeal = "";
    let reads = 0;
    stub("restModify", async (record, op) => {
      if (failSend) throw new Error("ACCESS_DENIED");
      sent.push({ record, op });
      serverSeal = record.fields.studySeal.value;
      return record;
    });
    stub("lookupNamed", async (names) => {
      reads += 1;
      return { ok: true, records: new Map([[names[0], { recordName: names[0], recordType: "WHSWebProfile", fields: { studySeal: { value: serverSeal } } }]]) };
    });
    const sentPatch = async (item) => JSON.parse((await openSeal(profile.key, item.record.fields.studySeal.value, item.record.recordName, "planEdits")) || "{}");
    show("credits");
    document.querySelector('#view-credits [data-plan-act="credit"][data-id="stem"][data-step="0.5"]').focus();
    document.querySelector('#view-credits [data-plan-act="credit"][data-id="stem"][data-step="0.5"]').click();
    check(planState().credits.find((row) => row.id === "stem").earned === 5.5 && window._planDirty === true && document.querySelector('[data-plan-act="credit"][data-id="stem"][data-step="0.5"]') === document.activeElement && document.getElementById("view-credits").textContent.includes("14.5 of 26 credits") && appPlan.credits.find((row) => row.id === "stem").earned === 5, "pressing + adds half a credit on the page and keeps the keyboard's place");
    show("capstone");
    document.querySelector('#view-capstone [data-plan-act="step"][data-id="proposal"]').click();
    check(!document.querySelector('#view-capstone [data-plan-note="research"]') && !!document.querySelector('#view-capstone [data-plan-note="topic"]') && document.querySelectorAll('#view-capstone [data-plan-act="noteOpen"]').length === 6, "a step shows a note box only once it has a note, or one is asked for");
    document.querySelector('#view-capstone [data-plan-act="noteOpen"][data-id="research"]').focus();
    document.querySelector('#view-capstone [data-plan-act="noteOpen"][data-id="research"]').click();
    check(document.activeElement === document.querySelector('#view-capstone [data-plan-note="research"]'), "Add a note opens the box and puts the cursor in it");
    const noteBox = document.querySelector('#view-capstone [data-plan-note="research"]');
    noteBox.value = "  Three sources  ";
    noteBox.dispatchEvent(new Event("change", { bubbles: true }));
    check(planState().capstone.done.join() === "topic,mentor,proposal" && planState().capstone.notes.research === "Three sources" && document.querySelector('#view-capstone [data-plan-act="step"][data-id="proposal"]').getAttribute("aria-pressed") === "true", "a capstone step can be ticked and a note typed");
    show("locker");
    const lockerBox = document.querySelector('#view-locker [data-plan-locker="number"]');
    lockerBox.value = "300";
    lockerBox.dispatchEvent(new Event("change", { bubbles: true }));
    check(planState().locker.number === "300" && planState().locker.gym === "B-17" && !document.querySelector("#view-locker input[data-plan-locker*='ombo']") && document.querySelectorAll("#view-locker input").length === 3, "locker numbers can be changed, and there is no field for a combination");
    show("myagenda");
    document.querySelector('#view-myagenda [data-plan-act="agendaAdd"]').click();
    check(document.getElementById("planAgendaError").textContent === t().agendaNeedBoth && planState().agenda.length === 3, "an agenda date needs a title and a day");
    document.getElementById("planAgendaTitle").value = "Band concert";
    document.getElementById("planAgendaDay").value = "2026-12-18";
    document.getElementById("planAgendaDetails").value = "7 pm";
    document.querySelector('#view-myagenda [data-plan-act="agendaAdd"]').click();
    const addedEvent = planState().agenda.find((row) => row.title === "Band concert");
    check(!!addedEvent && /^[0-9A-F-]{36}$/.test(addedEvent.id) && addedEvent.day === "2026-12-18" && document.getElementById("view-myagenda").textContent.includes("Band concert"), "a date can be added to the agenda");
    clearTimeout(window._planSaveTimer);
    const saveState = await savePlanPatch();
    const sentRecord = sent.length === 1 ? sent[0].record : { fields: { studySeal: {} } };
    const sentSeal = sentRecord.fields.studySeal.value || "";
    const sentEdits = JSON.parse((await openSeal(profile.key, sentSeal, sentRecord.recordName, "planEdits")) || "{}");
    check(saveState === "saved" && sent[0].op === "forceUpdate" && sentRecord.recordType === "WHSWebProfile" && sentRecord.recordName === await profileRecordName(profile.key) && Object.keys(sentRecord.fields).join() === "studySeal" && sentSeal.indexOf("whs5.") === 0 && !sentSeal.includes("Band"), "the edits go to the student's own profile, locked, in the one field for them");
    check(sentEdits.v === 1 && sentEdits.at > 0 && sentEdits.credits.stem === 5.5 && sentEdits.capstone.done.proposal === true && sentEdits.capstone.notes.research === "Three sources" && sentEdits.locker.number === "300" && sentEdits.agenda.add[0].title === "Band concert" && !/combo/i.test(JSON.stringify(sentEdits)), "what was sent opens with the web code and holds just the changes");
    check((await openSeal(profile.key, sentSeal, sentRecord.recordName, "studySeal")) === "" && (await openSeal("ABCDE23456", sentSeal, sentRecord.recordName, "planEdits")) === "", "it can't be read as anything else, or with another code");
    check(window._planDirty === false && document.getElementById("planStatusText").textContent === t().planSaved, "and a notice says it was saved");
    check(!document.getElementById("planStatus").classList.contains("hidden") && getComputedStyle(document.getElementById("planStatus")).position === "fixed" && document.getElementById("planUndoBtn").classList.contains("hidden"), "the notice stays on screen wherever the page is scrolled");
    document.querySelector('#view-myagenda [data-plan-act="agendaRemove"][data-id="' + addedEvent.id + '"]').click();
    check(!planState().agenda.some((row) => row.title === "Band concert") && window._planPatch.agenda.add.length === 0 && window._planPatch.agenda.remove.includes(addedEvent.id), "a date can be removed again");
    check(!document.getElementById("planUndoBtn").classList.contains("hidden") && document.getElementById("planUndoBtn").textContent === t().planUndo, "removing something offers Undo");
    document.getElementById("planUndoBtn").click();
    check(planState().agenda.some((row) => row.id === addedEvent.id && row.title === "Band concert") && !window._planPatch.agenda.remove.includes(addedEvent.id) && document.getElementById("planUndoBtn").classList.contains("hidden"), "Undo puts it back");
    document.querySelector('#view-myagenda [data-plan-act="agendaRemove"][data-id="' + addedEvent.id + '"]').click();
    show("more");
    check(document.getElementById("planStatus").classList.contains("hidden") && view === "more", "the notice doesn't follow to other screens");
    show("myagenda");
    dropPlanUndo();
    adoptPlanPatch('{"credits":{"stem":1}}');
    check(planState().credits.find((row) => row.id === "stem").earned === 1 && !planState().agenda.some((row) => row.title === "Band concert"), "a fresh read doesn't lose a change that hasn't been sent yet");
    failSend = true;
    clearTimeout(window._planSaveTimer);
    check((await savePlanPatch()) === "failed" && window._planDirty === true && document.getElementById("planStatusText").textContent === t().planSaveFailed, "a refused save says so and keeps the edits");
    failSend = false;
    check(window._planUnsent && window._planUnsent.agenda.remove.includes(addedEvent.id) && !window._planUnsent.credits, "only what hasn't been sent yet is kept for the next try");
    const twoSaves = [savePlanPatch(), savePlanPatch()];
    check(twoSaves[0] === twoSaves[1] && (await twoSaves[0]) === "saved" && window._planUnsent === null && window._planDirty === false, "two saves at once become one after the other, and the retry goes through");
    const retried = await sentPatch(sent[sent.length - 1]);
    check(retried.credits.stem === 5.5 && retried.agenda.remove.includes(addedEvent.id) && retried.locker.number === "300", "edits the app hasn't taken yet are sent along with the new ones");
    // The app applies the edits and empties the field; the student then changes the same thing on the phone.
    serverSeal = "";
    const sentBefore = sent.length;
    planEdit({ capstone: { done: { mentor: true }, notes: {} } });
    clearTimeout(window._planSaveTimer);
    await savePlanPatch();
    const later = await sentPatch(sent[sent.length - 1]);
    check(sent.length === sentBefore + 1 && later.capstone.done.mentor === true && !later.credits && !later.locker && !later.agenda, "once the app has taken them, an old change is never sent a second time");
    const savesNow = planSaveCount();
    planEdit({ credits: { stem: 6 } });
    clearTimeout(window._planSaveTimer);
    await savePlanPatch();
    adoptPlanPatch("", savesNow);
    check(planState().credits.find((row) => row.id === "stem").earned === 6, "a read that began before a save finished doesn't undo it");
    adoptPlanPatch('{"credits":{"stem":2}}');
    planEdit({ locker: { gym: "C-1" } }, true);
    clearTimeout(window._planSaveTimer);
    adoptPlanPatch('{"credits":{"stem":4}}');
    check(planState().credits.find((row) => row.id === "stem").earned === 4 && planState().locker.gym === "C-1", "a fresh read is combined with changes not sent yet");
    await savePlanPatch();
    show("myagenda");
    document.getElementById("planAgendaTitle").value = "Half typed";
    document.getElementById("planAgendaTitle").focus();
    renderPlan();
    check(document.getElementById("planAgendaTitle").value === "Half typed" && document.activeElement === document.getElementById("planAgendaTitle"), "redrawing the page keeps what is being typed");
    document.getElementById("planAgendaTitle").value = "";
    show("more");
    failSend = true;
    planEdit({ credits: { stem: 7 } }, true);
    clearTimeout(window._planSaveTimer);
    await savePlanPatch();
    check(!document.getElementById("planStatus").classList.contains("hidden") && document.getElementById("planStatusText").textContent === t().planSaveFailed, "a change that didn't save is said on every screen");
    failSend = false;
    flushPlanEdits();
    await window._planSaving;
    check(window._planUnsent === null && window._planStatus === "saved" && document.getElementById("planStatus").classList.contains("hidden"), "and it is sent again when the connection is back");
    show("locker");
    appleToken = "";
    check(!!lockerInputs() && planEdit({ locker: { number: "9" } }, true) === false && window._planStatus === "apple" && !document.querySelector("#view-locker input"), "when Sign in with Apple has run out, a change says so instead of vanishing");
    appleToken = "test";
    setPlanStatus("");
    window._planUnsent = null;
    window._planDirty = false;
    adoptPlanPatch("");
    check(window._planPatch === null && planState().credits.find((row) => row.id === "stem").earned === 5, "once the app has taken the edits, the page shows what the app sent");
    window._study = { classes: [], spanish: {}, english: {}, plan: null };
    show("credits");
    check(document.getElementById("view-credits").textContent.includes(t().planNotHere) && planCardLine("credits") === t().planFromApp && !planEditable(), "before the app has sent anything, the pages say to open the app");
    forgetPlanEdits();
    restore();

    // Facts and examples shared with the app (written by Scripts/sync-shared.py in the app's repository).
    const examples = await (await realFetch("/__whs-examples.json", { cache: "no-store" })).json();
    check(examples.stamp === WHS_SHARED_STAMP && PLAN_LIMITS === WHS_SHARED.planLimits && PLAN_CREDIT_AREAS.length === 7 && PLAN_CREDITS_REQUIRED === 26 && PLAN_CAPSTONE_STEPS.length === 8 && PLAN_EDITS_FIELD === "planEdits", "the website uses the same shared facts as the app, and the examples were made with them");
    const exampleName = await profileRecordName(examples.code);
    const exampleBytes = Uint8Array.from(atob(examples.fromApp.studyFile), (ch) => ch.charCodeAt(0));
    const exampleFile = await decryptSealedBytes(examples.code, exampleBytes, exampleName, "studyFile");
    const exampleStudy = parseStudy(exampleFile ? new TextDecoder().decode(exampleFile) : "");
    const examplePlan = exampleStudy.plan || { credits: [], capstone: { done: [], notes: {} }, nextYear: [], locker: {}, agenda: [] };
    check(!!exampleFile && (await openSeal(examples.code, examples.fromApp.gradeSeal, exampleName, "gradeSeal")) === "10" && (await decryptSealedBytes("ABCDE23457", exampleBytes, exampleName, "studyFile")) === null, "a file the app locked opens here with the web code, and with no other");
    check(examplePlan.credits.length === 7 && examplePlan.credits.find((row) => row.id === "stem").earned === 4.5 && examplePlan.creditsRequired === 26 && examplePlan.classOf2029 === true && examplePlan.capstone.done.join() === "topic,mentor" && examplePlan.capstone.notes.topic === "Tide pools", "the website reads the app's credits and capstone steps");
    check(examplePlan.nextYear.length === 1 && examplePlan.nextYear[0].title === "Algebra II" && examplePlan.nextYearGrade === 11 && examplePlan.locker.number === "214" && examplePlan.locker.gym === "B-17" && examplePlan.locker.chromebook === "WHS-0042" && examplePlan.agenda.length === 1 && examplePlan.agenda[0].day === "2030-03-09" && examplePlan.agenda[0].title === "Robotics meet", "and its courses, locker numbers and agenda");
    check(exampleStudy.sentAt === 1700000000000 && parseStudy(JSON.stringify({ sentAt: Date.now() + 9e9 })).sentAt <= Date.now() && parseStudy(JSON.stringify({ sentAt: "soon" })).sentAt === 0, "and when the phone sent it, never later than now");

    // Sync status, change times, quiz results and planning carried over from before the app.
    asRole("student");
    profile.guest = false;
    stub("ckWebAuthToken", () => "test");
    stub("loadStudy", async () => {});
    let statusSeal = "";
    const statusSent = [];
    stub("restModify", async (record) => { statusSent.push(record); statusSeal = record.fields.studySeal.value; return record; });
    stub("lookupNamed", async (names) => ({ ok: true, records: new Map([[names[0], { recordName: names[0], fields: { studySeal: { value: statusSeal } } }]]) }));
    const lastSent = async () => JSON.parse((await openSeal(profile.key, statusSent[statusSent.length - 1].fields.studySeal.value, statusSent[statusSent.length - 1].recordName, "planEdits")) || "{}");
    window._study = Object.assign({}, exampleStudy, { sentAt: Date.now() - 60000 });
    forgetPlanEdits();
    show("planning");
    const syncLine = () => document.querySelector('#view-planning [data-plan-line="sync"]').textContent;
    check(syncLine().includes(t().planFromPhone(planWhen(window._study.sentAt))) && planWhen(Date.now()).indexOf("today at") === 0 && !syncLine().includes("waiting"), "the planning screen says when the iPhone last sent its details");
    const stampBefore = Date.now();
    planEdit({ credits: { stem: 6 }, locker: { gym: "C-1" } });
    check(window._planUnsent.times["credits.stem"] >= stampBefore && window._planUnsent.times["locker.gym"] >= stampBefore && Object.keys(window._planUnsent.times).length === 2, "each change made here is stamped with when it was made");
    check(syncLine().includes(t().planWaitingForPhone(2)), "and the screen counts the changes waiting for the iPhone");
    const olderTime = window._planUnsent.times["credits.stem"];
    await new Promise((done) => setTimeout(done, 5));
    planEdit({ locker: { gym: "C-2" } });
    check(window._planUnsent.times["credits.stem"] === olderTime && window._planUnsent.times["locker.gym"] > olderTime && planPatchCount(window._planPatch) === 2, "changing something again moves only that change's time");
    check(parsePlanPatch({ times: { "credits.stem": 5 } }) === null && !parsePlanPatch({ credits: { stem: 1 }, times: { "locker.gym": 5, "credits.stem": "x" } }).times, "times for things a patch doesn't change are dropped");
    clearTimeout(window._planSaveTimer);
    await savePlanPatch();
    const timed = await lastSent();
    check(timed.times["credits.stem"] === olderTime && timed.credits.stem === 6 && timed.locker.gym === "C-2", "the times travel with the edits");
    const quizClass = "A1B2C3D4-0000-4000-8000-00000000000A";
    window._quizSource = { classID: quizClass, listID: "A1B2C3D4-0000-4000-8000-00000000000B", listName: "Unit 3", folderName: "Fall" };
    check(planQuizGoesToApp() && planSendQuiz(8, 10) === true && window._planUnsent.quiz.length === 1 && window._planUnsent.quiz[0].correct === 8 && /^[0-9A-F-]{36}$/.test(window._planUnsent.quiz[0].id), "a quiz finished on one of the app's word lists is queued for the app");
    clearTimeout(window._planSaveTimer);
    await savePlanPatch();
    const quizSent = await lastSent();
    check(quizSent.quiz.length === 1 && quizSent.quiz[0].listName === "Unit 3" && quizSent.quiz[0].total === 10 && quizSent.quiz[0].classID === quizClass && quizSent.credits.stem === 6, "and sent with the other edits still waiting");
    check(JSON.stringify(applyPlanPatch(examplePlan, { quiz: quizSent.quiz })) === JSON.stringify(examplePlan) && planPatchCount({ quiz: quizSent.quiz }) === 1, "a quiz result changes nothing on the planning pages");
    window._quizSource = { classID: "not-a-class", listID: "x", listName: "", folderName: "" };
    check(!planQuizGoesToApp() && planSendQuiz(1, 2) === false, "a quiz on anything else stays in this browser");
    window._quizSource = { classID: quizClass, listID: "A1B2C3D4-0000-4000-8000-00000000000B", listName: "Unit 3", folderName: "Fall" };
    stub("ckWebAuthToken", () => "");
    check(!planQuizGoesToApp() && planSendQuiz(1, 2) === false, "and so does one finished without Sign in with Apple");
    stub("ckWebAuthToken", () => "test");
    window._quizSource = null;
    // Planning kept from before the student had the app.
    localStorage.removeItem(PLAN_CARRY_KEY);
    show("planning");
    check(!document.getElementById("planCarry"), "with nothing kept, there is no card about earlier planning");
    const pairedProfile = profile;
    profile = { displayName: "Test Student", firstName: "Test", role: "student", grade: "10", key: "MJ5HZ7CGCV", guest: true, classes: [], plan: { credits: [{ id: "stem", earned: 2 }], capstone: { done: ["topic"], notes: { topic: "Bees" } }, locker: { number: "88" }, agenda: [{ id: "old-1", title: "Dentist", details: "", day: "2030-01-05" }], nextYear: [{ id: "712", code: "712", title: "Ceramics", credits: 0.5, level: "CP", halfYear: true }] } };
    confirmRemoveProfile();
    check(!!document.getElementById("keepPlanForApp") && !document.getElementById("keepPlanForApp").checked, "deleting a website-only profile offers to keep the planning for the app, and it is off unless ticked");
    closeSheet();
    check(localStorage.getItem(PLAN_CARRY_KEY) === null && keepPlanForApp() === true && !/key|MJ5HZ7CGCV|Test Student/.test(localStorage.getItem(PLAN_CARRY_KEY)), "what is kept is the planning only: no name and no code");
    sharedModeBox.click();
    confirmRemoveProfile();
    check(!document.getElementById("keepPlanForApp") && !keepPlanForApp() && !carriedPlan(), "shared mode prevents saving and importing carried plans");
    closeSheet();
    sharedModeBox.click();
    check(!!carriedPlan(), "shared mode leaves an earlier private plan intact");
    profile.plan = {};
    confirmRemoveProfile();
    check(!document.getElementById("keepPlanForApp"), "with no planning, nothing is offered");
    closeSheet();
    profile = pairedProfile;
    statusSeal = "";
    forgetPlanEdits();
    show("planning");
    const carryCard = document.getElementById("planCarry");
    check(!!carryCard && carryCard.textContent.includes(t().carryCredits("2")) && carryCard.textContent.includes(t().carryDates(1)) && !!carryCard.querySelector('[data-plan-act="carrySend"]') && !!carryCard.querySelector('[data-plan-act="carryDrop"]'), "after signing in with the app's code, the kept planning can be sent to the iPhone or deleted");
    carryCard.querySelector('[data-plan-act="carrySend"]').click();
    clearTimeout(window._planSaveTimer);
    await savePlanPatch();
    const carried = await lastSent();
    check(carried.credits.stem === 2 && Object.keys(carried.credits).length === 1 && carried.capstone.done.topic === true && carried.capstone.notes.topic === "Bees" && carried.locker.number === "88" && carried.nextYear[0].id === "712" && carried.agenda.add.length === 1 && carried.agenda.add[0].title === "Dentist" && /^[0-9A-F-]{36}$/.test(carried.agenda.add[0].id) && carried.times["credits.stem"] > 0, "it goes to the app as ordinary edits, with dates given proper IDs");
    check(localStorage.getItem(PLAN_CARRY_KEY) === null && !document.getElementById("planCarry"), "and the copy in the browser is gone once it is on its way");
    localStorage.setItem(PLAN_CARRY_KEY, JSON.stringify({ at: Date.now() - 31 * 86400000, plan: { locker: { number: "5" }, credits: [], capstone: {} } }));
    check(carriedPlan() === null && localStorage.getItem(PLAN_CARRY_KEY) === null, "kept planning is deleted after 30 days");
    localStorage.setItem(PLAN_CARRY_KEY, JSON.stringify({ at: Date.now(), plan: { locker: { number: "5" }, credits: [], capstone: {} } }));
    show("planning");
    document.querySelector('#planCarry [data-plan-act="carryDrop"]').click();
    check(localStorage.getItem(PLAN_CARRY_KEY) !== null && !!document.getElementById("askYes"), "deleting kept planning asks first");
    document.getElementById("askYes").click();
    await new Promise((done) => setTimeout(done, 0));
    check(localStorage.getItem(PLAN_CARRY_KEY) === null && !document.getElementById("planCarry") && view === "planning", "or as soon as the student deletes it");
    // Back leads to where a screen was opened from, and a sheet is a dialog that takes the focus.
    show("more"); show("planning");
    const backFromMore = document.querySelector("#view-planning .toolbar button").dataset.view;
    show("home"); show("planning");
    check(backFromMore === "more" && document.querySelector("#view-planning .toolbar button").dataset.view === "home", "Back from My Planning returns to the screen it was opened from");
    confirmSignOutOnly();
    check(document.getElementById("sheetCard").getAttribute("role") === "dialog" && document.activeElement === document.getElementById("sheetCard") && !document.getElementById("sheetCard").textContent.includes(t().signOutCancel), "a sheet takes the focus, and signing out offers a plain Cancel");
    closeSheet();
    // Return presses a form's main button, and Back from a file returns to the folder it was opened from.
    const probeField = document.createElement("input");
    probeField.id = "adminLookupID";
    const probeButton = document.createElement("button");
    probeButton.id = "adminIdLookupBtn";
    let probeHits = 0;
    probeButton.addEventListener("click", () => { probeHits += 1; });
    document.body.prepend(probeField, probeButton);
    probeField.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    probeButton.disabled = true;
    probeField.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    probeField.remove();
    probeButton.remove();
    check(probeHits === 1, "Return in a form's field presses its button once, and not while it is busy");
    window._studyBack = null;
    window._studyMode = { type: "folder" };
    window._studyTitle = "Folder";
    show("study");
    renderStudy();
    const studyClassBack = !!document.querySelector('#view-study .toolbar [data-action="openClass"]');
    document.querySelector('#view-study [data-action="openFile"]').click();
    const studyFileBack = document.querySelector('#view-study .toolbar [data-action="studyBack"]');
    if (studyFileBack) studyFileBack.click();
    check(studyClassBack && !!studyFileBack && window._studyMode.type === "folder" && !!document.querySelector('#view-study [data-action="openFile"]') && !!document.querySelector('#view-study .toolbar [data-action="openClass"]'), "Back from a file returns to its folder, and from the folder to the class");
    show("planning");
    // Actions that give something up ask first, and uxSlow ones show that they are working.
    const uxTick = () => new Promise((done) => setTimeout(done, 0));
    const uxPress = (attrs, words) => {
      const button = document.createElement("button");
      Object.keys(attrs).forEach((key) => button.setAttribute(key, attrs[key]));
      button.textContent = words;
      document.body.prepend(button);
      return button;
    };
    const uxAsked = [];
    stub("studentIDAction", (remove) => { uxAsked.push("remove:" + remove); });
    stub("newSetupCode", () => { uxAsked.push("again"); });
    const removeProbe = uxPress({ "data-action": "removeStudentId" }, "Remove");
    removeProbe.click();
    const removeAsked = !!document.getElementById("askYes") && document.getElementById("sheetCard").textContent.includes(t().studentIdRemoveTitle) && uxAsked.length === 0;
    document.getElementById("askNo").click();
    await uxTick();
    const removeKept = uxAsked.length === 0 && sheet.classList.contains("hidden");
    removeProbe.click();
    document.getElementById("askYes").click();
    await uxTick();
    check(removeAsked && removeKept && uxAsked.join() === "remove:true", "removing an ID number asks first, and Cancel leaves it alone");
    removeProbe.remove();
    uxAsked.length = 0;
    const againProbe = uxPress({ "data-action": "newSetupCode" }, "New code");
    stub("localAddressAccess", () => null);
    againProbe.click();
    const plainNewCode = uxAsked.join() === "again" && sheet.classList.contains("hidden");
    uxAsked.length = 0;
    stub("localAddressAccess", () => ({ tag: "x" }));
    againProbe.click();
    const againAsked = uxAsked.length === 0 && document.getElementById("sheetCard").textContent.includes(t().setupAgainTitle);
    document.getElementById("askNo").click();
    await uxTick();
    const againKept = uxAsked.length === 0;
    againProbe.click();
    document.getElementById("askYes").click();
    await uxTick();
    check(plainNewCode && againAsked && againKept && uxAsked.join() === "again", "a new setup code is given straight away, but giving up a working registration asks first");
    againProbe.remove();
    let uxLetGo = null;
    let uxRuns = 0;
    const uxSlow = () => { uxRuns += 1; return new Promise((done, fail) => { uxLetGo = { done, fail }; }); };
    stub("handleRevokePass", uxSlow);
    stub("deleteNewsPost", uxSlow);
    stub("loadPasses", uxSlow);
    stub("loadAuditLog", uxSlow);
    const uxBusyOK = [];
    for (const [attrs, fails] of [[{ "data-action": "revokePass" }, false], [{ "data-action": "deleteNews" }, true], [{ id: "refreshPasses" }, false], [{ "data-action": "auditRefresh" }, true]]) {
      const button = uxPress(attrs, "Go");
      uxRuns = 0;
      button.click();
      const during = button.disabled && button.textContent === t().studentIdWorking;
      button.click();
      if (fails) uxLetGo.fail(new Error("no")); else uxLetGo.done();
      await uxTick();
      uxBusyOK.push(during && uxRuns === 1 && !button.disabled && button.textContent === "Go");
      button.remove();
    }
    check(uxBusyOK.join() === "true,true,true,true", "Revoke, Delete post and both Refresh buttons switch off and say Working until they finish, even when they fail");
    restoreSome(["studentIDAction", "newSetupCode", "localAddressAccess", "handleRevokePass", "deleteNewsPost", "loadPasses", "loadAuditLog"]);
    // A pass log that can't be reached says so.
    const studentNow = profile;
    const roleNow = window.verifiedStaffRole;
    const tokenNow = window.ckWebAuthToken;
    asRole("administrator");
    stub("ensureCloud", async () => false);
    window._passLogList = [];
    window._passLoadBusy = false;
    document.getElementById("view-passes").innerHTML = "";
    view = "passes";
    await loadPasses();
    check(document.getElementById("passes").textContent === t().adminHint, "a pass log that can't be reached says so instead of loading forever");
    restoreSome(["ensureCloud"]);
    window.verifiedStaffRole = roleNow;
    window.ckWebAuthToken = tokenNow;
    profile = studentNow;
    show("planning");
    // Buttons that open the app, on an iPhone or iPad only.
    window._study = { classes: [], spanish: {}, english: {}, plan: null };
    forgetPlanEdits();
    show("credits");
    check(!document.querySelector("#view-credits a.open-app") && openAppButton("credits") === "", "on a computer, 'open the app' stays plain text");
    stub("onAppleTouchDevice", () => true);
    show("credits");
    const appLink = document.querySelector("#view-credits a.open-app");
    check(!!appLink && appLink.getAttribute("href") === "whs://credits" && appLink.textContent === t().openWhsApp && openAppButton("nextyear").includes('href="whs://next-year"') && openAppButton("nowhere") === "", "on an iPhone it is a button that opens the app at the same screen");
    profile.guest = true;
    check(openAppButton("credits") === "", "a website-only student, who has no app, is never offered it");
    profile.guest = false;
    forgetPlanEdits();
    restore();

    // A student who uses only this website: the same pages, kept in this browser, nothing sent.
    window._study = null;
    asRole("student");
    const guestSent = [];
    stub("restModify", async (record) => { guestSent.push(record); return record; });
    stub("storeProfile", () => {});
    const fresh = planState();
    check(planEditable() && !planNeedsApple() && fresh.credits.length === 7 && fresh.creditsRequired === 26 && planCreditsEarned(fresh) === 0 && fresh.classOf2029 === true && fresh.capstone.steps.length === 8 && fresh.nextYearGrade === 11, "a website-only student starts with the school's credit areas and capstone steps");
    renderMore();
    renderHome();
    show("planning");
    check(!!document.querySelector('#view-more [data-go="planning"]') && !!document.querySelector('#view-home [data-go="planning"]') && PLAN_VIEWS.every((id) => !!document.querySelector('#view-planning [data-go="' + id + '"]')), "and has the planning pages too");
    show("credits");
    document.querySelector('#view-credits [data-plan-act="credit"][data-id="peHealth"][data-step="0.5"]').click();
    document.querySelector('#view-credits [data-plan-act="credit"][data-id="peHealth"][data-step="0.5"]').click();
    check(profile.plan.credits.find((row) => row.id === "peHealth").earned === 1 && document.querySelector('#view-credits [data-plan-act="credit"][data-id="stem"][data-step="-0.5"]').disabled && document.getElementById("view-credits").textContent.includes(t().planStaysHere) && !document.querySelector('#view-credits [data-plan-act="apple"]'), "their credits are kept with their profile in this browser");
    window._courseCatalog = [
      { id: "m1", code: "301", title: "Algebra II", credits: 1, level: "H", halfYear: false, department: "math", grades: [10, 11], prerequisite: "Geometry" },
      { id: "m9", code: "399", title: "Senior Math", credits: 1, level: "CP", halfYear: false, department: "math", grades: [12] },
      { id: "a1", code: "712", title: "Ceramics", credits: 0.5, level: "CP", halfYear: true, department: "art", grades: [9, 10, 11, 12] }
    ];
    stub("loadCourseCatalog", async () => { paintCoursePicker(); });
    show("nextyear");
    const courseBoxes = () => Array.from(document.querySelectorAll("#planCourseList [data-plan-course]"));
    check(courseBoxes().map((box) => box.getAttribute("data-plan-course")).join() === "m1,a1" && document.querySelectorAll("#planCourseList details").length === 2, "the course picker lists next year's courses for the student's grade, by department");
    check(document.getElementById("planCourseList").textContent.includes("Prerequisite: Geometry") && (document.getElementById("planCourseList").textContent.match(/Prerequisite/g) || []).length === 1, "a course shows its prerequisite when it has one");
    const ceramics = courseBoxes()[1];
    ceramics.checked = true;
    ceramics.dispatchEvent(new Event("change", { bubbles: true }));
    check(profile.plan.nextYear.length === 1 && profile.plan.nextYear[0].title === "Ceramics" && document.getElementById("planNextYearTop").textContent.includes("0.5 of 6 recommended credits") && document.querySelector('#planCourseList [data-plan-course="a1"]').checked, "ticking a course adds it to the draft");
    document.getElementById("planCourseQuery").value = "alg";
    paintCoursePicker();
    check(courseBoxes().length === 1 && document.querySelector("#planCourseList details").open, "the course list can be searched");
    document.querySelector('#planNextYearTop [data-plan-act="courseRemove"][data-id="a1"]').click();
    check(profile.plan.nextYear.length === 0, "and a course can be removed from the draft");
    document.getElementById("planCourseQuery").value = "";
    paintCoursePicker();
    const algebra = document.querySelector('#planCourseList [data-plan-course="m1"]');
    algebra.checked = true;
    algebra.focus();
    algebra.dispatchEvent(new Event("change", { bubbles: true }));
    check(document.getElementById("planUndoBtn").classList.contains("hidden") && document.activeElement === document.querySelector('#planCourseList [data-plan-course="m1"]'), "ticking another course withdraws the Undo and keeps the keyboard's place");
    document.querySelector('#planNextYearTop [data-plan-act="courseRemove"][data-id="m1"]').click();
    const ceramicsAgain = document.querySelector('#planCourseList [data-plan-course="a1"]');
    ceramicsAgain.checked = true;
    ceramicsAgain.dispatchEvent(new Event("change", { bubbles: true }));
    document.querySelector('#planNextYearTop [data-plan-act="courseRemove"][data-id="a1"]').click();
    document.getElementById("planUndoBtn").click();
    check(profile.plan.nextYear.length === 1 && profile.plan.nextYear[0].id === "a1", "with Undo for a website-only student too");
    profile.plan.nextYear = Array.from({ length: PLAN_LIMITS.courses }, (_, index) => ({ id: "x" + index, code: "9", title: "Course " + index, credits: 1, level: "CP", halfYear: false }));
    renderPlan();
    const oneMore = document.querySelector('#planCourseList [data-plan-course="m1"]');
    oneMore.checked = true;
    oneMore.dispatchEvent(new Event("change", { bubbles: true }));
    check(profile.plan.nextYear.length === PLAN_LIMITS.courses && document.getElementById("planCourseError").textContent === t().nextYearFull && !document.querySelector('#planCourseList [data-plan-course="m1"]').checked, "a full draft says so instead of ignoring the tick");
    profile.plan.nextYear = [];
    dropPlanUndo();
    show("myagenda");
    document.getElementById("planAgendaTitle").value = "Dentist";
    document.getElementById("planAgendaDay").value = "2026-12-22";
    document.querySelector('#view-myagenda [data-plan-act="agendaAdd"]').click();
    check(profile.plan.agenda.length === 1 && guestSent.length === 0 && window._planPatch == null && !window._planDirty, "nothing a website-only student plans is sent anywhere");
    restore();
    window._courseCatalog = null;
    asRole("teacher");
    show("locker");
    check(view === "home" && !planSection(), "staff have no planning pages");
    profile = { displayName: "Test Student", firstName: "Test", role: "student", grade: "10", key: "MJ5HZ7CGCV" };
    window._planPatch = { credits: { stem: 3 } };
    window._planDirty = true;
    stub("showGate", () => {});
    signOutThisDevice("");
    check(window._planPatch === null && window._planDirty === false, "signing out drops any edits still waiting");
    restore();

    // Study tools the app has that need nothing from the phone.
    asRole("student");
    stub("storeProfile", () => {});
    stub("loadStudy", async () => {});
    profile.classes = [{ id: "mc", subject: "Algebra", category: "Math" }, { id: "sg", subject: "Spanish 2", category: "Spanish" }];
    applyGuestStudy();
    check(resourcesFor(classById("mc")).map((item) => item.kind).join() === "mathSets" && !resourcesFor(classById("sg")).some((item) => item.kind === "spanishLists"), "a math class offers math practice, and a class with no word lists offers none");
    openResource("mc", "mathStudyGames");
    check(document.title === "Math practice · WHS", "a study screen is titled with what is being studied");
    check(view === "study" && document.querySelectorAll('#view-study [data-action="openReadySet"]').length === 4 && document.getElementById("view-study").textContent.includes("One-step equations"), "math practice lists the app's four sets");
    document.querySelector('#view-study [data-action="openReadySet"][data-set="mathPercents"]').click();
    check(window._studyMode.type === "learn" && window._ql.sets === "math" && window._ql.deck.length === 12 && window._ql.options.includes(window._ql.deck[0].answer) && window._ql.options.length === 4, "a math set plays in the same quiz as the Spanish sets");
    check(document.title === "Percents · WHS", "and a practice set with its own name");
    document.querySelector('#view-study [data-action="qlClose"]').click();
    check(document.title === "Math practice · WHS", "closing a set brings the earlier title back");
    check(window._studyMode.type === "readySets" && window._studyMode.sets === "math" && document.querySelectorAll('#view-study [data-action="openReadySet"]').length === 4, "closing it goes back to the math sets, not the Spanish ones");
    window._classID = "sg";
    window._studyPairs = [{ front: "pan", back: "bread" }, { front: "agua", back: "water" }, { front: "leche", back: "milk" }];
    window._quiz = null;
    window._studyMode = { type: "quiz" };
    show("study");
    renderStudy();
    const quizButtons = () => Array.from(document.querySelectorAll("#view-study .quiz-choice"));
    const rightPick = () => window._quiz.choices[window._quiz.index].indexOf(window._quiz.order[window._quiz.index].back);
    const quizFill = () => document.querySelector("#view-study .plan-bar span").style.width;
    check(parseFloat(quizFill()) === 0, "a quiz starts with an empty progress bar");
    quizButtons()[(rightPick() + 1) % quizButtons().length].click();
    check(quizFill() === "33.3%", "which fills as questions are answered");
    check(window._quiz.index === 0 && window._quiz.correct === 0 && document.querySelectorAll("#view-study .quiz-choice.ok").length === 1 && document.querySelectorAll("#view-study .quiz-choice.bad").length === 1 && quizButtons().every((button) => button.disabled) && document.getElementById("quizNote").textContent === t().quizWrong, "a wrong quiz answer shows which one was right before moving on");
    document.querySelector('#view-study [data-action="quizNext"]').click();
    check(window._quiz.index === 1 && !quizButtons().some((button) => button.disabled) && !document.querySelector('#view-study [data-action="quizNext"]'), "Next brings the following question");
    quizButtons()[rightPick()].click();
    check(window._quiz.correct === 1 && document.getElementById("quizNote").textContent === t().quizRight, "a right answer says so");
    document.querySelector('#view-study [data-action="quizNext"]').click();
    quizButtons()[rightPick()].click();
    document.querySelector('#view-study [data-action="quizNext"]').click();
    renderStudy();
    check(profile.quizHistory.length === 1 && profile.quizHistory[0].correct === 2 && profile.quizHistory[0].total === 3 && document.getElementById("view-study").textContent.includes("2 / 3"), "the finished quiz's score is kept once, with the profile in this browser");
    profile.quizHistory = [{ correct: 1, total: 3, at: Date.now() - 86400000 }, { correct: "x" }, null].concat(profile.quizHistory);
    renderStudy();
    check(quizHistory().length === 2 && document.getElementById("view-study").textContent.includes(t().quizEarlier) && document.getElementById("view-study").textContent.includes("1 / 3"), "earlier tries are listed, and anything that isn't a score is ignored");
    restore();
    profile = { displayName: "Test Student", firstName: "Test", role: "student", grade: "10", key: "MJ5HZ7CGCV" };
    stub("isGuest", () => false);
    stub("hasWebKey", () => true);
    stub("loadStudy", async () => {});
    window._study = { classes: [{ id: "sc", subject: "Spanish 2", category: "Spanish" }], english: {}, plan: null,
      spanish: { sc: { folders: [{ id: "f1", name: "Unit 1", lists: [{ id: "l1", name: "Food", entries: [{ id: "e1", spanish: "pan", english: "bread" }, { id: "e2", spanish: "agua", english: "water" }] }] }] } } };
    check(resourcesFor(classById("sc")).map((item) => item.kind).join() === "readySets,folder,spanishLists", "a Spanish class with word lists from the app offers them");
    openResource("sc", "spanishWordLists");
    const listButton = document.querySelector('#view-study [data-action="openList"][data-kind="spanish"]');
    check(!!listButton && listButton.textContent.includes("Food"), "the Spanish word lists are shown");
    listButton.click();
    check(window._studyMode.type === "cards" && window._studyPairs.length === 2 && document.getElementById("view-study").textContent.includes("pan"), "and open as flashcards");
    check(document.title === "Food · WHS", "titled with the list's name");
    const pressKey = (key, target) => (target || document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    pressKey("ArrowRight");
    check(window._cardIndex === 1, "the right arrow goes to the next card");
    pressKey("ArrowUp");
    check(window._cardFlip === true && document.getElementById("view-study").textContent.includes("water"), "up flips it");
    pressKey("ArrowLeft");
    check(window._cardIndex === 0 && window._cardFlip === false, "and left goes back");
    const swipe = (fromX, toX) => {
      const card = document.querySelector("#view-study .flash");
      const touch = (x) => new Touch({ identifier: 1, target: card, clientX: x, clientY: 200 });
      card.dispatchEvent(new TouchEvent("touchstart", { touches: [touch(fromX)], changedTouches: [touch(fromX)], bubbles: true }));
      card.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [touch(toX)], bubbles: true, cancelable: true }));
    };
    if (typeof Touch === "function" && typeof TouchEvent === "function") {
      swipe(300, 120);
      check(window._cardIndex === 1, "swiping left goes to the next card");
      swipe(200, 215);
      check(window._cardIndex === 1, "and a small movement does nothing");
    }
    window._studyMode = { type: "lists", kind: "spanish" };
    pressKey("ArrowRight");
    check(window._cardIndex === 1, "the arrow keys only act on flashcards");
    restore();
    window._study = null;
    window._quiz = null;
    lang = langBefore;
    restore();
    profile = null;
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
