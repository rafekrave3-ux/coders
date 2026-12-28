"use strict";
function renderForgot() {
  var root = $("#app");
  root.innerHTML = authShell(t("forgotTitle"), t("forgotSub"),
    '<form id="fg-form" style="text-align:start">' +
    '<label>' + esc(t("email")) + '</label><input id="fg-email" type="email" placeholder="' + escAttr(t("emailPh")) + '" autocomplete="email" dir="ltr" style="text-align:left">' +
    '<div class="small muted" style="margin-top:6px">' + esc(t("emailHint")) + '</div>' +
    '<div id="fg-err" class="err-msg" style="margin-top:10px"></div>' +
    '<button class="btn-accent" type="submit" style="width:100%;margin-top:14px;padding:13px;font-size:16px">' + esc(t("forgotBtn")) + '</button>' +
    '</form>' +
    '<div id="fg-sent" class="hidden" style="margin-top:14px">' + esc(t("forgotSent")) + '</div>' +
    '<div style="margin-top:18px"><button class="link-btn" id="fg-login">' + esc(t("forgotBackToLogin")) + '</button></div>' +
    langToggleHtml("fg-lang"));
  $("#fg-lang").onclick = function () { savePrefs({ lang: state.lang === "ar" ? "en" : "ar" }); };
  $("#fg-login").onclick = function () { go("login"); };
  $("#fg-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var email = $("#fg-email").value.trim().toLowerCase();
    var errEl = $("#fg-err");
    if (!/^[^\s@]+@gmail\.com$/.test(email) && email !== "team@coders.local") { errEl.textContent = t("emailGmail"); return; }
    errEl.textContent = "";
    api("/api/auth/forgot-password", { method: "POST", body: { email: email } })
      .then(function () {
        $("#fg-form").classList.add("hidden");
        $("#fg-sent").classList.remove("hidden");
      })
      .catch(function (e) { errEl.textContent = e.message || t("errorGeneric"); });
  });
  var em = $("#fg-email"); if (em) em.focus();
  updateInstallPopup();
}

/* Reset password (#/reset-password?token=...): new password + confirm.
   The link is single-use and expires after 30 minutes; an invalid or
   expired token shows the same error and a link to request a new one. */
function renderReset(token) {
  var root = $("#app");
  if (!token) {
    root.innerHTML = authShell(t("resetTitle"), t("resetSub"),
      '<div class="err-msg" style="margin-top:10px">' + esc(t("resetInvalid")) + '</div>' +
      '<div style="margin-top:18px"><button class="link-btn" id="rs-new">' + esc(t("resetRequestNew")) + '</button></div>' +
      langToggleHtml("rs-lang"));
    $("#rs-lang").onclick = function () { savePrefs({ lang: state.lang === "ar" ? "en" : "ar" }); };
    $("#rs-new").onclick = function () { go("forgot"); };
    updateInstallPopup();
    return;
  }
  root.innerHTML = authShell(t("resetTitle"), t("resetSub"),
    '<form id="rs-form" style="text-align:start">' +
    '<label>' + esc(t("newPassword")) + '</label><input id="rs-pass" type="password" placeholder="' + escAttr(t("passwordPh")) + '" autocomplete="new-password">' +
    '<label>' + esc(t("confirmPassword")) + '</label><input id="rs-pass2" type="password" placeholder="' + escAttr(t("passwordPh")) + '" autocomplete="new-password">' +
    '<div id="rs-err" class="err-msg" style="margin-top:10px"></div>' +
    '<button class="btn-accent" type="submit" style="width:100%;margin-top:14px;padding:13px;font-size:16px">' + esc(t("resetBtn")) + '</button>' +
    '</form>' +
    '<div id="rs-done" class="hidden" style="margin-top:14px">' + esc(t("resetDone")) + '</div>' +
    '<div id="rs-invalid" class="hidden" style="margin-top:14px"><span class="err-msg">' + esc(t("resetInvalid")) + '</span><div style="margin-top:10px"><button class="link-btn" id="rs-new2">' + esc(t("resetRequestNew")) + '</button></div></div>' +
    '<div style="margin-top:18px"><button class="link-btn" id="rs-login">' + esc(t("forgotBackToLogin")) + '</button></div>' +
    langToggleHtml("rs-lang"));
  $("#rs-lang").onclick = function () { savePrefs({ lang: state.lang === "ar" ? "en" : "ar" }); };
  $("#rs-login").onclick = function () { go("login"); };
  $("#rs-new2").onclick = function () { go("forgot"); };
  $("#rs-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var pw = $("#rs-pass").value;
    var pw2 = $("#rs-pass2").value;
    var errEl = $("#rs-err");
    if (!pw || pw.length < 8) { errEl.textContent = t("passwordRequired"); return; }
    if (pw !== pw2) { errEl.textContent = t("passwordsMismatch"); return; }
    errEl.textContent = "";
    api("/api/auth/reset-password", { method: "POST", body: { token: token, newPassword: pw } })
      .then(function () {
        $("#rs-form").classList.add("hidden");
        $("#rs-done").classList.remove("hidden");
      })
      .catch(function (e) {
        if (e.status === 400) {
          $("#rs-form").classList.add("hidden");
          $("#rs-invalid").classList.remove("hidden");
        } else { errEl.textContent = e.message || t("errorGeneric"); }
      });
  });
  var p = $("#rs-pass"); if (p) p.focus();
  updateInstallPopup();
}

/* ---------- two-factor code screen ---------- */
/* Shown after sign-in returns { needs2fa } (email flow) or after the
   Google callback redirects to /#2fa=<challenge>. Same screen for both.
   Accepts a 6-digit authenticator code, or a backup code (XXXX-XXXX)
   via the toggle — each backup code works once. */
function renderTwoFactor(challenge) {
  var root = $("#app");
  var backup = false;
  root.innerHTML =
    '<div class="center-wrap"><div class="auth-card">' +
    '<img class="mascot" src="' + escAttr(A.mascot || "") + '" alt="Koby">' +
    '<h1>' + esc(t("twoFactorTitle")) + '</h1><p class="muted">' + esc(t("twoFactorEnterCode")) + '</p>' +
    '<form id="tfa-form" style="text-align:start">' +
    '<label id="tfa-label">' + esc(t("twoFactorCode")) + '</label>' +
    '<input id="tfa-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" dir="ltr" style="text-align:center;font-size:22px;letter-spacing:6px" placeholder="••••••">' +
    '<div id="tfa-err" class="err-msg" style="margin-top:10px"></div>' +
    '<button class="btn-accent" type="submit" style="width:100%;margin-top:14px;padding:13px;font-size:16px">' + esc(t("signinBtn")) + '</button></form>' +
    '<div style="margin-top:14px"><button class="link-btn" id="tfa-backup">' + esc(t("twoFactorUseBackup")) + '</button> • <button class="link-btn" id="tfa-back">' + esc(t("back")) + "</button></div>" +
    "</div></div>";
  var input = $("#tfa-code");
  $("#tfa-backup").onclick = function () {
    backup = !backup;
    input.value = "";
    input.setAttribute("maxlength", backup ? "9" : "6");
    input.setAttribute("inputmode", backup ? "text" : "numeric");
    input.style.letterSpacing = backup ? "2px" : "6px";
    input.placeholder = backup ? "XXXX-XXXX" : "••••••";
    $("#tfa-label").textContent = backup ? t("twoFactorBackupCode") : t("twoFactorCode");
    input.focus();
  };
  $("#tfa-back").onclick = function () { state.twoFaChallenge = null; go("login"); };
  $("#tfa-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var code = input.value.trim();
    var errEl = $("#tfa-err");
    if (!code) { errEl.textContent = backup ? t("twoFactorBackupCode") : t("twoFactorCode"); return; }
    errEl.textContent = "";
    api("/api/auth/2fa/verify", { method: "POST", body: { challenge: challenge, code: code } })
      .then(function (d) {
        state.twoFaChallenge = null;
        handleAuthSuccess(d);
      })
      .catch(function (e) {
        errEl.textContent = (e.message || "").indexOf("too many") >= 0 ? t("twoFactorTooMany") : t("twoFactorWrongCode");
        if ((e.message || "").indexOf("too many") >= 0) setTimeout(function () { state.twoFaChallenge = null; go("login"); }, 1500);
      });
  });
  input.focus();
}

/* ---------- onboarding wizard ---------- */
function wizardDobValid(w) {
  return w.dobDay && w.dobMonth && w.dobYear && Number(w.dobYear) >= 1900 && Number(w.dobYear) <= new Date().getFullYear() - 5;
}
function renderWizard() {
  var w = state.wiz; var root = $("#app");
  var prog = ""; for (var i = 1; i <= 6; i++) prog += '<i class="' + (i <= w.step ? "done" : "") + '"></i>';
  var body = "";
  if (w.step === 1) {
    var days = '<option value="">' + esc(t("day")) + "</option>"; for (var d = 1; d <= 31; d++) days += '<option value="' + d + '"' + (String(d) === String(w.dobDay) ? " selected" : "") + ">" + d + "</option>";
    var months = '<option value="">' + esc(t("month")) + "</option>"; for (var m = 1; m <= 12; m++) months += '<option value="' + m + '"' + (String(m) === String(w.dobMonth) ? " selected" : "") + ">" + m + "</option>";
    var years = '<option value="">' + esc(t("year")) + "</option>"; for (var y = new Date().getFullYear() - 5; y >= 1950; y--) years += '<option value="' + y + '"' + (String(y) === String(w.dobYear) ? " selected" : "") + ">" + y + "</option>";
    body = '<h2>' + esc(t("wiz1Title")) + '</h2>' +
      '<label>' + esc(t("birthDate")) + '</label><div class="date-row"><select id="w-day">' + days + '</select><select id="w-month">' + months + '</select><select id="w-year">' + years + "</select></div>" +
      '<label>' + esc(t("gender")) + '</label><div class="chips">' +
      '<button type="button" class="chip' + (w.gender === "male" ? " on" : "") + '" data-g="male">' + esc(t("male")) + "</button>" +
      '<button type="button" class="chip' + (w.gender === "female" ? " on" : "") + '" data-g="female">' + esc(t("female")) + "</button></div>" +
      '<div id="w-err" class="err-msg" style="margin-top:10px"></div>' +
      '<button class="btn-accent" id="w-next" style="width:100%;margin-top:16px;padding:13px">' + esc(t("next")) + "</button>";
  } else if (w.step === 2) {
    var isGoogle = state.user && state.user.auth_provider === "google";
    body = '<h2>' + esc(t("wiz2Title")) + '</h2>' +
      '<label>' + esc(t("name")) + '</label><input id="w-name" type="text" value="' + escAttr(w.name) + '">' +
      '<label>' + esc(t("username")) + '</label><input id="w-handle" type="text" dir="ltr" style="text-align:left" placeholder="' + escAttr(t("usernamePh")) + '" value="' + escAttr(w.handle) + '">' +
      '<div id="w-hint" class="small" style="margin-top:6px"></div>' +
      '<label>' + esc(t("password")) + (isGoogle ? " (" + esc(t("passwordOptional")) + ")" : " *") + '</label>' +
      '<input id="w-pass" type="password" placeholder="' + escAttr(t("passwordPh")) + '" value="' + escAttr(w.password) + '">' +
      '<div class="small muted" style="margin-top:4px">' + (isGoogle ? esc(t("passwordOptional")) : esc(t("passwordRequired"))) + '</div>' +
      '<div id="w-err" class="err-msg" style="margin-top:10px"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px"><button class="btn-ghost" id="w-back" style="flex:1">' + esc(t("back")) + '</button>' +
      '<button class="btn-accent" id="w-next" style="flex:2;padding:13px">' + esc(t("next")) + "</button></div>";
  } else if (w.step === 3) {
    body = '<h2>' + esc(t("wiz3Title")) + '</h2>' +
      '<label class="check-row"><input type="checkbox" id="w-disc" ' + (w.discoverable ? "checked" : "") + '> ' + esc(t("discoverable")) + "</label>" +
      '<div style="display:flex;gap:8px;margin-top:16px"><button class="btn-ghost" id="w-back" style="flex:1">' + esc(t("back")) + '</button>' +
      '<button class="btn-accent" id="w-next" style="flex:2;padding:13px">' + esc(t("next")) + "</button></div>";
  } else if (w.step === 4) {
    body = "<h2>" + esc(t("wiz4Title")) + '</h2><p class="muted">' + esc(t("wiz4Sub")) + "</p>";
    INTEREST_GROUPS.forEach(function (g) {
      body += '<div class="group-title">' + esc(t(g.key)) + '</div><div class="chips">';
      g.items.forEach(function (it) { body += '<button type="button" class="chip' + (w.interests.indexOf(it) >= 0 ? " on" : "") + '" data-i="' + it + '">' + esc(ti("interests", it)) + "</button>"; });
      body += "</div>";
    });
    body += '<div style="display:flex;gap:8px;margin-top:20px"><button class="btn-ghost" id="w-back" style="flex:1">' + esc(t("back")) + '</button>' +
      '<button class="btn-ghost" id="w-skip" style="flex:1">' + esc(t("skip")) + '</button>' +
      '<button class="btn-accent" id="w-next" style="flex:2;padding:13px">' + esc(t("next")) + "</button></div>";
  } else if (w.step === 5) {
    body = "<h2>" + esc(t("wiz5Title")) + '</h2><p class="muted">' + esc(t("wiz5Sub")) + "</p><div id=\"w-sugg\">" + esc(t("loading")) + "</div>" +
      '<div style="display:flex;gap:8px;margin-top:20px"><button class="btn-ghost" id="w-back" style="flex:1">' + esc(t("back")) + '</button>' +
      '<button class="btn-accent" id="w-next" style="flex:2;padding:13px">' + esc(t("next")) + "</button></div>";
  } else {
    body = '<h2>' + esc(t("wiz6Title")) + '</h2><p class="muted">' + esc(t("wiz6Sub")) + "</p>" +
      '<div style="text-align:center;margin:16px 0">' + (w.avatar ? '<img src="' + escAttr(w.avatar) + '" class="avatar-lg" style="width:120px;height:120px">' : '<img src="' + escAttr(A.mascot || "") + '" style="width:120px;height:120px;border-radius:50%">') + "</div>" +
      '<input type="file" id="w-file" accept="image/*" class="hidden">' +
      '<button class="btn-ghost" id="w-upload" style="width:100%">' + esc(t("uploadPhoto")) + "</button>" +
      '<div id="w-err" class="err-msg" style="margin-top:10px"></div>' +
      '<div style="display:flex;gap:8px;margin-top:16px"><button class="btn-ghost" id="w-back" style="flex:1">' + esc(t("back")) + '</button>' +
      '<button class="btn-ghost" id="w-skip2" style="flex:1">' + esc(t("skipNow")) + "</button>" +
      '<button class="btn-accent" id="w-finish" style="flex:2;padding:13px">' + esc(t("finishOpen")) + "</button></div>";
  }
  root.innerHTML = '<div class="center-wrap"><div class="wiz-card"><h1 style="font-size:22px;margin:0">' + esc(t("wizTitle")) + '</h1>' +
    '<div class="small muted">' + esc(t("stepOf")) + " " + w.step + " / 6</div>" +
    '<div class="wiz-progress">' + prog + "</div>" + body + "</div></div>";

  function bindBack() { var b = $("#w-back"); if (b) b.onclick = function () { w.step--; render(); }; }
  if (w.step === 1) {
    $$(".chip[data-g]").forEach(function (c) { c.onclick = function () { w.gender = c.getAttribute("data-g"); render(); }; });
    $("#w-next").onclick = function () {
      w.dobDay = $("#w-day").value; w.dobMonth = $("#w-month").value; w.dobYear = $("#w-year").value;
      if (!wizardDobValid(w) || !w.gender) { $("#w-err").textContent = t("wiz1Title") + " — " + t("gender"); return; }
      w.step = 2; render();
    };
  } else if (w.step === 2) {
    var hintEl = $("#w-hint");
    function paintHint() {
      if (!w.handle) { hintEl.textContent = ""; return; }
      if (!/^[a-z0-9_]{3,24}$/.test(w.handle)) { hintEl.textContent = t("usernameInvalid"); hintEl.className = "small err-msg"; return; }
      if (w.handleState === true) { hintEl.textContent = t("usernameAvailable"); hintEl.className = "small ok-msg"; }
      else if (w.handleState === false) { hintEl.textContent = t("usernameTaken"); hintEl.className = "small err-msg"; }
    }
    var deb = null;
    $("#w-handle").addEventListener("input", function (ev) {
      w.handle = ev.target.value.trim().toLowerCase(); w.handleState = null; paintHint();
      clearTimeout(deb);
      deb = setTimeout(function () {
        if (!/^[a-z0-9_]{3,24}$/.test(w.handle)) return;
        api("/api/users/check-handle?handle=" + encodeURIComponent(w.handle)).then(function (d) { w.handleState = !!d.available; paintHint(); }).catch(function () {});
      }, 350);
    });
    paintHint(); bindBack();
    $("#w-next").onclick = function () {
      w.name = $("#w-name").value.trim(); w.password = $("#w-pass").value;
      var isGoogle = state.user && state.user.auth_provider === "google";
      var err = $("#w-err");
      if (w.name.length < 2) { err.textContent = t("nameMin"); return; }
      if (!/^[a-z0-9_]{3,24}$/.test(w.handle)) { err.textContent = t("usernameInvalid"); return; }
      if (w.handleState === false) { err.textContent = t("usernameTaken"); return; }
      if (!isGoogle && w.password.length < 8) { err.textContent = t("passwordRequired"); return; }
      if (isGoogle && w.password && w.password.length < 8) { err.textContent = t("passwordRequired"); return; }
      w.step = 3; render();
    };
  } else if (w.step === 3) {
    bindBack();
    $("#w-next").onclick = function () { w.discoverable = $("#w-disc").checked; w.step = 4; render(); };
  } else if (w.step === 4) {
    $$(".chip[data-i]").forEach(function (c) {
      c.onclick = function () { var v = c.getAttribute("data-i"); var ix = w.interests.indexOf(v); if (ix >= 0) w.interests.splice(ix, 1); else w.interests.push(v); render(); };
    });
    bindBack();
    var skip = $("#w-skip"); if (skip) skip.onclick = function () { w.interests = []; w.step = 5; render(); };
    $("#w-next").onclick = function () { w.step = 5; render(); };
  } else if (w.step === 5) {
    bindBack();
    api("/api/suggestions?limit=8").then(function (d) {
      w.suggestions = d.suggestions || [];
      var el = $("#w-sugg"); if (!el) return;
      el.innerHTML = w.suggestions.length ? w.suggestions.map(function (u) {
        return '<div class="sugg-row">' + avatarHtml(u) + '<div class="who"><div class="nm">' + esc(u.name) + ' ' + verifiedBadge(u) + '</div><div class="hd">@' + esc(u.handle) + "</div></div>" +
          '<button class="btn btn-outline" data-follow="' + u.id + '">' + esc(t("follow")) + "</button></div>";
      }).join("") : '<p class="muted">' + esc(t("noResults")) + "</p>";
      $$("[data-follow]", el).forEach(function (b) {
        b.onclick = function () {
          api("/api/users/" + b.getAttribute("data-follow") + "/follow", { method: "POST" }).then(function (r) {
            b.textContent = r.following ? t("following") : t("follow");
            b.classList.toggle("btn-outline", !r.following);
          }).catch(function (e) { toast(e.message); });
        };
      });
    }).catch(function () { var el = $("#w-sugg"); if (el) el.innerHTML = '<p class="muted">' + esc(t("errorGeneric")) + "</p>"; });
    $("#w-next").onclick = function () { w.step = 6; render(); };
  } else {
    bindBack();
    $("#w-upload").onclick = function () { $("#w-file").click(); };
    $("#w-file").addEventListener("change", function (ev) {
      var f = ev.target.files[0]; if (!f) return;
      compressImage(f).then(function (uri) { if (uri.length > 2 * 1024 * 1024) { $("#w-err").textContent = t("errTooLarge"); return; } w.avatar = uri; render(); }).catch(function () { $("#w-err").textContent = t("errorGeneric"); });
    });
    var skip2 = $("#w-skip2"); if (skip2) skip2.onclick = function () { w.avatar = null; finishWizard(); };
    $("#w-finish").onclick = function () { finishWizard(); };
  }
}
function finishWizard() {
  var w = state.wiz;
  var dob = w.dobYear + "-" + String(w.dobMonth).padStart(2, "0") + "-" + String(w.dobDay).padStart(2, "0");
  var body = { birthDate: dob, gender: w.gender, name: w.name, handle: w.handle, discoverableByEmail: w.discoverable, interests: w.interests };
  if (w.password) body.password = w.password;
  if (w.avatar) body.avatar = w.avatar;
  api("/api/onboarding/complete", { method: "POST", body: body }).then(function (d) {
    state.user = d.user; state.wiz = null; go("home"); maybeShowPushPrompt();
  }).catch(function (e) { var el = $("#w-err"); if (el) el.textContent = e.message || t("errorGeneric"); else toast(e.message); });
}

/* ---------- main layout ---------- */
function navItems() {
  var items = [
    { v: "home", icon: "home", label: t("home") },
    { v: "notifications", icon: "bell", label: t("notifications"), badge: "notif" },
    { v: "messages", icon: "comment", label: t("messages"), badge: "msg" },
    { v: "explore", icon: "compass", label: t("explore") },
    { v: "communities", icon: "grid", label: t("communities") },
    { v: "companies", icon: "building", label: t("companies") },
    { v: "tools", icon: "wrench", label: t("devTools") },
    { v: "ai", icon: "wrench", label: t("askKoby") },
    { v: "jobs", icon: "briefcase", label: t("jobs") },
    { v: "articles", icon: "file", label: t("articles") },
    { v: "search", icon: "search", label: t("search") },
    { v: "bookmarks", icon: "bookmark", label: t("bookmarks") },
    { v: "scheduled", icon: "clock", label: t("scheduled") },
    { v: "people", icon: "users", label: t("people") },
    { v: "profile", icon: "user", label: t("profile"), param: state.user ? state.user.handle : null },
    { v: "advertise", icon: "chart", label: t("advertise") },
    { v: "settings", icon: "gear", label: t("settings") }
  ];
  return items;
}
/* Unread badges on the bell + messages nav items (sidebar + drawer).
   Cached for 30s so every render doesn't fire two extra requests. */
function refreshNavBadges(force) {
  if (!state.user) return;
  var now = Date.now();
  if (!force && now - (state._badgeAt || 0) < 30000) { paintNavBadges(); return; }
  state._badgeAt = now;
  api("/api/notifications?limit=1").then(function (d) { state.notifUnread = d.unreadCount || 0; paintNavBadges(); }).catch(function () {});
  api("/api/announcements?limit=1").then(function (d) { state.annUnread = d.unreadCount || 0; paintNavBadges(); }).catch(function () {});
  api("/api/conversations").then(function (d) { state.msgUnread = d.unreadTotal || 0; paintNavBadges(); }).catch(function () {});
}
function paintNavBadges() {
  // The bell counts unread notifications AND unread admin announcements.
  [["notif", (state.notifUnread || 0) + (state.annUnread || 0)], ["msg", state.msgUnread || 0]].forEach(function (pair) {
    $$('[data-badge="' + pair[0] + '"]').forEach(function (el) {
      el.textContent = pair[1] > 99 ? "99+" : String(pair[1]);
      el.classList.toggle("hidden", !(pair[1] > 0));
    });
  });
}
function stopDmPoll() { if (state.dmTimer) { clearInterval(state.dmTimer); state.dmTimer = null; } }
function layout(mainHtml, opts) {
  opts = opts || {};
  var root = $("#app");
  var nav = navItems().map(function (it) {
    var active = state.view === it.v;
    var badge = it.badge ? ' <span class="badge hidden" data-badge="' + it.badge + '"></span>' : "";
    /* "مساعد" and "اسأل كوبي" carry the small Koby robot as their nav icon, not an SVG. */
    var ic = (it.v === "tools" || it.v === "ai") ? '<img class="nav-koby" src="' + escAttr(A.mascot || "") + '" alt="Koby">' : ICONS[it.icon];
    return '<button class="nav-item' + (active ? " active" : "") + '" data-nav="' + it.v + '" data-param="' + escAttr(it.param || "") + '">' + ic + '<span class="nav-label">' + esc(it.label) + "</span>" + badge + "</button>";
  }).join("");
  var socialTabs = [
    { v: "home", label: t("home") }, { v: "communities", label: t("socialGroups") },
    { v: "video", label: t("socialVideo") }, { v: "jobs", label: t("socialMarket") },
    { v: "companies", label: t("socialPages") }
  ].map(function (tb) {
    var on = state.view === tb.v || (tb.v === "communities" && state.view === "community") || (tb.v === "companies" && state.view === "company");
    return '<button class="social-tab' + (on ? " active" : "") + '" data-nav="' + tb.v + '">' + esc(tb.label) + "</button>";
  }).join("");
  var fbTabs = [
    { v: "home", icon: "home", label: t("home") }, { v: "communities", icon: "users", label: t("socialGroups") },
    { v: "video", icon: "video", label: t("socialVideo") }, { v: "jobs", icon: "briefcase", label: t("socialMarket") },
    { v: "companies", icon: "building", label: t("socialPages") }
  ].map(function (tb) {
    var on = state.view === tb.v || (tb.v === "communities" && state.view === "community") || (tb.v === "companies" && state.view === "company");
    return '<button class="fb-tab' + (on ? " active" : "") + '" data-nav="' + tb.v + '" title="' + escAttr(tb.label) + '" aria-label="' + escAttr(tb.label) + '">' + ICONS[tb.icon] + "</button>";
  }).join("");
  root.innerHTML =
    '<header class="fb-header"><div class="fb-head-start"><button class="fb-logo" data-nav="home" aria-label="كودرز">ك</button>' +
    '<label class="fb-search">' + ICONS.search + '<input id="fb-search-input" placeholder="' + escAttr(t("search")) + '"></label></div>' +
    '<nav class="fb-tabs">' + fbTabs + "</nav>" +
    '<div class="fb-head-end"><button data-nav="messages" aria-label="' + escAttr(t("messages")) + '">' + ICONS.comment + '<span class="badge hidden" data-badge="msg"></span></button>' +
    '<button data-nav="notifications" aria-label="' + escAttr(t("notifications")) + '">' + ICONS.bell + '<span class="badge hidden" data-badge="notif"></span></button>' +
    '<button class="fb-avatar" id="fb-avatar" aria-label="' + escAttr(t("profile")) + '">' + avatarHtml(state.user) + "</button></div></header>" +
    '<header class="mobile-topbar"><button class="mt-logo" data-nav="home"><span>كودرز<b>.</b></span></button>' +
    '<div class="mt-actions"><button data-nav="search" aria-label="' + escAttr(t("search")) + '">' + ICONS.search + '</button>' +
    '<button data-nav="messages" aria-label="' + escAttr(t("messages")) + '">' + ICONS.comment + '<span class="badge hidden" data-badge="msg"></span></button>' +
    '<button data-nav="notifications" aria-label="' + escAttr(t("notifications")) + '">' + ICONS.bell + '<span class="badge hidden" data-badge="notif"></span></button>' +
    '<button class="mt-avatar" id="mt-avatar" aria-label="' + escAttr(t("profile")) + '">' + avatarHtml(state.user) + "</button></div></header>" +
    '<nav class="social-tabs">' + socialTabs + "</nav>" +
    '<div class="app">' +
    '<aside class="sidebar">' +
    '<div class="logo-row"><img src="' + escAttr(A.mascot || "") + '" alt="Koby"><span class="mark">كودرز<b>&lt;/&gt;</b></span></div>' +
    '<button class="side-user" id="side-user-btn">' + avatarHtml(state.user) + '<span class="who"><div class="bold">' + esc(state.user ? state.user.name : t("signinBtn")) + ' ' + verifiedBadge(state.user) + '</div><div class="muted small">' + (state.user ? "@" + esc(state.user.handle) : esc(t("signupBtn"))) + '</div></span></button>' +
    '<nav class="side-nav">' + nav + '</nav>' +
    '<button class="compose-btn" id="side-compose">' + ICONS.pen + ' <span class="lbl">' + esc(t("compose")) + "</span></button>" +
    "</aside>" +
    '<main class="main' + (state.view === "ai" ? " ai-shell" : "") + '">' + mainHtml + "</main>" +
    (opts.rail === false ? "" : '<aside class="rail" id="rail"></aside>') +
    "</div>" +
    '<button class="fab" id="fab-compose" aria-label="' + escAttr(t("compose")) + '">' + ICONS.pen + "</button>" +
    '<nav class="bottomnav"><div class="bn-row">' +
    '<button data-nav="home" class="' + (state.view === "home" ? "active" : "") + '">' + ICONS.home + "</button>" +
    '<button data-nav="search" class="' + (state.view === "search" ? "active" : "") + '">' + ICONS.search + "</button>" +
    /* Center slot is "اسأل كوبي" (Koby robot) — compose on mobile lives on the floating FAB. */
    '<button id="bn-ai" data-nav="ai" class="bn-ai' + (state.view === "ai" ? " active" : "") + '"><img class="nav-koby" src="' + escAttr(A.mascot || "") + '" alt="Koby"></button>' +
    '<button data-nav="bookmarks" class="' + (state.view === "bookmarks" ? "active" : "") + '">' + ICONS.bookmark + "</button>" +
    '<button id="bn-avatar">' + avatarHtml(state.user) + "</button>" +
    "</div></nav>" +
    (state.drawer ? drawerHtml() : "") +
    (state.modal ? modalHtml() : "");
  $$("[data-nav]").forEach(function (b) {
    b.onclick = function () {
      var v = b.getAttribute("data-nav");
      if (v === "profile") go("profile", b.getAttribute("data-param") || (state.user && state.user.handle));
      else if (v === "search") go("search", "");
      else go(v);
    };
  });
  var sc = $("#side-compose"); if (sc) sc.onclick = function () { openCompose(); };
  var fc = $("#fab-compose"); if (fc) fc.onclick = function () { openCompose(); };
  var mta = $("#mt-avatar"); if (mta) mta.onclick = function () { if (!state.user) { go("login"); return; } state.drawer = true; render(); };
  var fba = $("#fb-avatar"); if (fba) fba.onclick = function () { if (!state.user) { go("login"); return; } state.drawer = true; render(); };
  var fbs = $("#fb-search-input"); if (fbs) fbs.addEventListener("keydown", function (ev) { if (ev.key === "Enter") go("search", fbs.value.trim()); });
  var bna = $("#bn-avatar"); if (bna) bna.onclick = function () { if (!state.user) { go("login"); return; } state.drawer = true; render(); };
  var sub = $("#side-user-btn"); if (sub) sub.onclick = function () { if (!state.user) { go("login"); return; } state.drawer = true; render(); };
  if (state.drawer) bindDrawer();
  if (state.modal) bindModal();
  if (opts.rail !== false) renderRail();
  refreshNavBadges();
  updateInstallPopup();
}
function drawerHtml() {
  var u = state.user || {};
  var items = [
    { v: "profile", icon: "user", label: t("profile"), param: u.handle },
    { v: "notifications", icon: "bell", label: t("notifications"), badge: "notif" },
    { v: "messages", icon: "comment", label: t("messages"), badge: "msg" },
    { v: "explore", icon: "compass", label: t("explore") },
    { v: "communities", icon: "grid", label: t("communities") },
    { v: "companies", icon: "building", label: t("companies") },
    { v: "tools", icon: "wrench", label: t("devTools") },
    { v: "ai", icon: "wrench", label: t("askKoby") },
    { v: "jobs", icon: "briefcase", label: t("jobs") },
    { v: "articles", icon: "file", label: t("articles") },
    { v: "myAnalytics", icon: "chart", label: t("myAnalytics") },
    { v: "people", icon: "users", label: t("people") },
    { v: "bookmarks", icon: "bookmark", label: t("bookmarks") },
    { v: "scheduled", icon: "clock", label: t("scheduled") },
    { v: "advertise", icon: "chart", label: t("advertise") },
    { v: "invite", icon: "users", label: t("inviteFriends") },
    { v: "settings", icon: "gear", label: t("settings") }
  ];
  var h = '<div class="drawer-back" id="drawer-back"></div><div class="drawer">' +
    '<div class="d-user">' + avatarHtml(u, "avatar-lg") + '<div><div class="bold">' + esc(u.name || "") + ' ' + verifiedBadge(u) + '</div><div class="muted">@' + esc(u.handle || "") + "</div></div></div>";
  items.forEach(function (it) {
    var badge = it.badge ? ' <span class="badge hidden" data-badge="' + it.badge + '"></span>' : "";
    var ic = (it.v === "tools" || it.v === "ai") ? '<img class="nav-koby" src="' + escAttr(A.mascot || "") + '" alt="Koby">' : ICONS[it.icon];
    h += '<button class="d-item" data-dnav="' + it.v + '" data-param="' + escAttr(it.param || "") + '">' + ic + "<span>" + esc(it.label) + "</span>" + badge + "</button>";
  });
  h += '<button class="d-item d-logout" id="drawer-logout">' + ICONS.logout + "<span>" + esc(t("logout")) + "</span></button></div>";
  return h;
}
function bindDrawer() {
  var back = $("#drawer-back"); if (back) back.onclick = function () { state.drawer = false; render(); };
  $$("[data-dnav]").forEach(function (b) {
    b.onclick = function () {
      state.drawer = false;
      var v = b.getAttribute("data-dnav");
      if (v === "profile") go("profile", b.getAttribute("data-param"));
      else if (v === "invite") { state._scrollToInvite = true; go("settings"); }
      else go(v);
    };
  });
  var lo = $("#drawer-logout"); if (lo) lo.onclick = function () { if (confirm(t("logoutConfirm"))) signOut(); };
}
function modalHtml() {
  var m = state.modal;
  if (m.type === "petChoose" && PETS_ENABLED) {
    return '<div class="modal-back" id="modal-back"><div class="modal"><h2 style="margin-top:0;text-align:center;color:#1d4ed8">' + esc(t("petChooseTitle")) + '</h2>' +
      '<p class="muted small" style="text-align:center">' + esc(t("petChooseSub")) + '</p>' +
      '<div class="pet-choose-grid">' + PET_TYPES.map(function (ty) {
        return '<div class="pet-choose-card"><img class="pet-anim-badge" src="/api/pet/' + ty + '" alt=""><h3>' + esc(t(PET_NAMES[ty])) + '</h3><button class="pet-choose-btn" data-pet-choose="' + ty + '">' + esc(t("petChoose")) + '</button></div>';
      }).join("") + '</div>' +
      '<p class="muted small" style="text-align:center">' + esc(t("petOneOnly")) + '</p>' +
      '<div style="text-align:center"><button class="link-btn" id="pet-later">' + esc(t("petLater")) + '</button></div></div></div>';
  }
  if (m.type === "report") {
    return '<div class="modal-back" id="modal-back"><div class="modal"><h2 style="margin-top:0">' + esc(t("report")) + '</h2>' +
      '<label>' + esc(t("reportReason")) + '</label><textarea id="report-text" placeholder="' + escAttr(t("reportPh")) + '"></textarea>' +
      '<div id="report-err" class="err-msg"></div>' +
      '<div style="display:flex;gap:8px;margin-top:14px"><button class="btn-ghost" id="modal-cancel" style="flex:1">' + esc(t("cancel")) + '</button>' +
      '<button class="btn-accent" id="report-send" style="flex:2">' + esc(t("send")) + "</button></div></div></div>";
  }
  if (m.type === "editProfile") {
    var u = m.user;
    /* Username: changeable at most once per 30 days (server-enforced
       from state.user.username_changed_at — the private profile, since
       the modal's public profile object does not carry it). While the
       window is open the field is disabled and the next allowed date
       is shown; the server is the authority either way. */
    var me = state.user || {};
    var handleLocked = false, nextChangeStr = "";
    if (me.username_changed_at) {
      var nextMs = new Date(me.username_changed_at).getTime() + 30 * 24 * 60 * 60 * 1000;
      if (Date.now() < nextMs) { handleLocked = true; nextChangeStr = fmtDate(new Date(nextMs).toISOString()); }
    }
    return '<div class="modal-back" id="modal-back"><div class="modal"><h2 style="margin-top:0">' + esc(t("editProfile")) + "</h2>" +
      '<label>' + esc(t("name")) + '</label><input id="ep-name" value="' + escAttr(u.name || "") + '">' +
      '<label>' + esc(t("username")) + '</label>' +
      '<div style="display:flex;align-items:center;gap:4px"><span class="muted" dir="ltr">@</span><input id="ep-handle" dir="ltr" style="text-align:left;flex:1" maxlength="24" value="' + escAttr(u.handle || "") + '"' + (handleLocked ? " disabled" : "") + '></div>' +
      '<div class="small muted">' + esc(t("usernameChangeRule")) + (handleLocked ? " • " + esc(t("usernameNextChange").replace("{date}", nextChangeStr)) : "") + '</div>' +
      '<label>' + esc(t("bio")) + '</label><textarea id="ep-bio" maxlength="160">' + esc(u.bio || "") + "</textarea>" +
      '<label>' + esc(t("location")) + '</label><input id="ep-loc" maxlength="60" value="' + escAttr(u.location || "") + '">' +
      '<label>' + esc(t("adMyPlace")) + '</label><p class="muted small">' + esc(t("adMyPlaceHint")) + '</p><div id="ep-map" class="adv-map adv-map-sm"></div>' +
      '<div style="display:flex;gap:8px;align-items:center;margin:6px 0"><button class="btn-ghost" id="ep-geo-use" type="button">' + esc(t("adUseMyLocation")) + '</button>' +
      '<span id="ep-geo-state" class="muted small">' + ((me.geo_lat != null && me.geo_lng != null) ? "✓ " + esc(t("adMyPlaceSet")) : "") + '</span>' +
      ((me.geo_lat != null && me.geo_lng != null) ? '<button class="link-btn" id="ep-geo-clear" type="button">' + esc(t("adMyPlaceClear")) + "</button>" : "") + "</div>" +
      '<label>' + esc(t("website")) + '</label><input id="ep-web" dir="ltr" style="text-align:left" value="' + escAttr(u.website || "") + '">' +
      '<label>' + esc(t("birthDate")) + '</label><input id="ep-dob" type="date" value="' + escAttr(u.dob || "") + '">' +
      '<label>' + esc(t("gender")) + '</label><select id="ep-gender"><option value="">—</option><option value="male"' + (u.gender === "male" ? " selected" : "") + ">" + esc(t("male")) + '</option><option value="female"' + (u.gender === "female" ? " selected" : "") + ">" + esc(t("female")) + "</option></select>" +
      '<label class="check-row"><input type="checkbox" id="ep-disc" ' + (u.discoverable_by_email ? "checked" : "") + "> " + esc(t("discoverable")) + "</label>" +
      '<div class="small muted">' + esc(t("ownerOnlyInfo")) + '</div><div id="ep-err" class="err-msg"></div>' +
      '<button class="btn-ghost" id="ep-chpw" style="width:100%;margin-top:6px">' + esc(t("changePassword")) + '</button>' +
      '<div style="display:flex;gap:8px;margin-top:14px"><button class="btn-ghost" id="modal-cancel" style="flex:1">' + esc(t("cancel")) + '</button>' +
      '<button class="btn-accent" id="ep-save" style="flex:2">' + esc(t("save")) + "</button></div></div></div>";
  }
  if (m.type === "changePassword") {
    /* Two-step popup: first the three password fields, then the
       6-digit email code. The old-password field is skipped for
       Google-only accounts (state.user.has_password is false) — they
       are setting a first password. */
    var hasPw = !!(state.user && state.user.has_password);
    if (m.step === "code") {
      return '<div class="modal-back" id="modal-back"><div class="modal"><h2 style="margin-top:0">' + esc(t("codeTitle")) + "</h2>" +
        '<p class="small">' + esc(t("codeSentTo")) + '</p>' +
        '<label>' + esc(t("codeTitle")) + '</label><input id="cp-code" type="text" inputmode="numeric" maxlength="6" dir="ltr" style="text-align:center;font-size:20px;letter-spacing:6px" placeholder="' + escAttr(t("codePh")) + '">' +
        '<div id="cp-err" class="err-msg"></div>' +
        '<div style="display:flex;gap:8px;margin-top:14px"><button class="btn-ghost" id="modal-cancel" style="flex:1">' + esc(t("cancel")) + '</button>' +
        '<button class="btn-accent" id="cp-verify" style="flex:2">' + esc(t("verifyCodeBtn")) + "</button></div>" +
        '<div style="text-align:center;margin-top:10px"><button class="link-btn" id="cp-resend">' + esc(t("codeResend")) + "</button></div></div></div>";
    }
    return '<div class="modal-back" id="modal-back"><div class="modal"><h2 style="margin-top:0">' + esc(t("changePassword")) + "</h2>" +
      (hasPw ? '<label>' + esc(t("currentPassword")) + '</label><input id="cp-old" type="password" autocomplete="current-password">' : "") +
      '<label>' + esc(t("newPassword")) + '</label><input id="cp-new" type="password" autocomplete="new-password">' +
      '<label>' + esc(t("confirmPassword")) + '</label><input id="cp-confirm" type="password" autocomplete="new-password">' +
      '<div id="cp-err" class="err-msg"></div>' +
      '<div style="display:flex;gap:8px;margin-top:14px"><button class="btn-ghost" id="modal-cancel" style="flex:1">' + esc(t("cancel")) + '</button>' +
      '<button class="btn-accent" id="cp-send" style="flex:2">' + esc(t("sendCode")) + "</button></div></div></div>";
  }
  if (m.type === "avatarView") {
    return '<div class="avatar-lightbox" id="modal-back" role="dialog" aria-modal="true">' +
      '<button class="lightbox-close" id="modal-cancel" aria-label="' + escAttr(t("close")) + '">✕</button>' +
      '<img class="lightbox-img" src="' + escAttr(m.src) + '" alt="">' +
      '</div>';
  }
  if (m.type === "coverView") {
    /* With no custom cover, show the default gradient banner large. */
    var inner = m.src
      ? '<img class="lightbox-img" src="' + escAttr(m.src) + '" alt="">'
      : '<div class="lightbox-cover-default" role="img" aria-label="' + escAttr(t("viewCover")) + '"></div>';
    return '<div class="avatar-lightbox cover-lightbox" id="modal-back" role="dialog" aria-modal="true">' +
      '<button class="lightbox-close" id="modal-cancel" aria-label="' + escAttr(t("close")) + '">✕</button>' +
      inner +
      '</div>';
  }
  if (m.type === "avatarCrop") {
    return '<div class="modal-back" id="modal-back"><div class="modal avc-modal" role="dialog" aria-modal="true">' +
      '<h2 style="margin-top:0">' + esc(t("avatarCropTitle")) + '</h2>' +
      '<div class="avc-preview" id="avc-preview"><img id="avc-img" src="' + escAttr(m.imgUrl) + '" alt="" draggable="false"></div>' +
      '<p class="muted small" style="text-align:center">' + esc(t("avatarCropHint")) + '</p>' +
      '<label>' + esc(t("avatarZoom")) + '</label><input type="range" id="avc-zoom" min="1" max="3" step="0.01" value="' + (m.zoom || 1) + '">' +
      '<div id="avc-err" class="err-msg"></div>' +
      '<div style="display:flex;gap:8px;margin-top:14px"><button class="btn-ghost" id="modal-cancel" style="flex:1">' + esc(t("cancel")) + '</button>' +
      '<button class="btn-accent" id="avc-save" style="flex:2">' + esc(t("save")) + '</button></div></div></div>';
  }
  if (m.type === "coverCrop") {
    /* Wide 3:1 preview, matching the cover's display aspect ratio. The
       hint and zoom label are the same wording as the avatar editor. */
    return '<div class="modal-back" id="modal-back"><div class="modal cvc-modal" role="dialog" aria-modal="true">' +
      '<h2 style="margin-top:0">' + esc(t("coverCropTitle")) + '</h2>' +
      '<div class="cvc-preview" id="cvc-preview"><img id="cvc-img" src="' + escAttr(m.imgUrl) + '" alt="" draggable="false"></div>' +
      '<p class="muted small" style="text-align:center">' + esc(t("avatarCropHint")) + '</p>' +
      '<label>' + esc(t("avatarZoom")) + '</label><input type="range" id="cvc-zoom" min="1" max="3" step="0.01" value="' + (m.zoom || 1) + '">' +
      '<div id="cvc-err" class="err-msg"></div>' +
      '<div style="display:flex;gap:8px;margin-top:14px"><button class="btn-ghost" id="modal-cancel" style="flex:1">' + esc(t("cancel")) + '</button>' +
      '<button class="btn-accent" id="cvc-save" style="flex:2">' + esc(t("save")) + '</button></div></div></div>';
  }
  return "";
}
function bindModal() {
  var back = $("#modal-back"); if (back) back.onclick = function (ev) { if (ev.target === back) { closeModal(); } };
  var cancel = $("#modal-cancel"); if (cancel) cancel.onclick = function () { closeModal(); };
  /* Pet chooser: one tap per card. A backdrop / "later" tap dismisses it
     for this session only — it comes back on the next login until a pet
     is chosen. */
  $$("[data-pet-choose]").forEach(function (b) { b.onclick = function () { choosePet(b.getAttribute("data-pet-choose")); }; });
  var pl = $("#pet-later"); if (pl) pl.onclick = function () { state.petChooseDismissed = true; closeModal(); };
  var m0 = state.modal; if (m0 && m0.type === "avatarCrop") bindAvatarCrop();
  if (m0 && m0.type === "coverCrop") bindCoverCrop();
  var rs = $("#report-send");
  if (rs) rs.onclick = function () {
    var reason = $("#report-text").value.trim();
    if (reason.length < 3) { $("#report-err").textContent = t("reportReason"); return; }
    var m = state.modal;
    var p = m.postId ? api("/api/posts/" + m.postId + "/report", { method: "POST", body: { reason: reason } })
      : api("/api/users/" + m.userId + "/report", { method: "POST", body: { reason: reason } });
    p.then(function () { state.modal = null; render(); toast(t("reportSent")); }).catch(function (e) { $("#report-err").textContent = e.message; });
  };
  var epGeo = null, epGeoDirty = false, epGeoClear = false;
  if ($("#ep-map")) {
    var meGeo = state.user || {};
    mountPlaceMap($("#ep-map"), {
      lat: meGeo.geo_lat != null ? meGeo.geo_lat : null,
      lng: meGeo.geo_lng != null ? meGeo.geo_lng : null,
      showRadius: false,
      onChange: function (v) {
        var first = !epGeo;
        epGeo = { lat: v.lat, lng: v.lng };
        if (!first) { epGeoDirty = true; epGeoClear = false; }
      }
    }).then(function (m) {
      var use = $("#ep-geo-use");
      if (use) use.onclick = function () {
        if (!navigator.geolocation) return;
        navigator.geolocation.getCurrentPosition(function (pos) {
          m.setPoint(pos.coords.latitude, pos.coords.longitude);
          epGeoDirty = true; epGeoClear = false;
          var st = $("#ep-geo-state"); if (st) st.textContent = "✓ " + t("adMyPlaceSet");
        }, function () {}, { timeout: 8000 });
      };
      var mapEl = $("#ep-map");
      if (mapEl) mapEl.addEventListener("click", function () { epGeoDirty = true; epGeoClear = false; });
    }).catch(function () {});
    var clr = $("#ep-geo-clear");
    if (clr) clr.onclick = function () { epGeoClear = true; epGeoDirty = false; var st = $("#ep-geo-state"); if (st) st.textContent = ""; };
  }
  var sv = $("#ep-save");
  if (sv) sv.onclick = function () {
    var body = { name: $("#ep-name").value.trim(), bio: $("#ep-bio").value.trim(), location: $("#ep-loc").value.trim(), website: $("#ep-web").value.trim(), discoverableByEmail: $("#ep-disc").checked };
    var dob = $("#ep-dob").value; if (dob) body.birthDate = dob;
    var g = $("#ep-gender").value; if (g) body.gender = g;
    if (epGeoClear) { body.geo_lat = null; body.geo_lng = null; }
    else if (epGeoDirty && epGeo) { body.geo_lat = epGeo.lat; body.geo_lng = epGeo.lng; }
    var oldHandle = state.user && state.user.handle;
    var hv = $("#ep-handle");
    if (hv && !hv.disabled) { var clean = hv.value.trim().toLowerCase(); if (clean && clean !== oldHandle) body.handle = clean; }
    api("/api/profile", { method: "POST", body: body }).then(function (d) {
      var changed = oldHandle && d.user.handle && d.user.handle !== oldHandle;
      state.user = d.user; state.modal = null;
      if (changed) { go("profile", d.user.handle); toast(t("usernameChanged")); }
      else { render(); toast(t("profileUpdated")); }
    }).catch(function (e) {
      var el = $("#ep-err");
      if (!el) return;
      /* The server returns the next allowed date for the 30-day rule —
         show it localized instead of the raw English message. */
      if (e.data && e.data.nextChangeAt) { el.textContent = t("usernameNextChange").replace("{date}", fmtDate(e.data.nextChangeAt)); return; }
      el.textContent = e.message;
    });
  };
  var chpw = $("#ep-chpw");
  if (chpw) chpw.onclick = function () { state.modal = { type: "changePassword", step: "form" }; render(); };
  /* Change-password popup: map the few server errors to localized
     strings; anything else is shown as the server wrote it. */
  var cpErrText = function (e) {
    if (e.status === 401) return t("wrongPassword");
    if (e.status === 503) return t("emailNotConfigured");
    if ((e.message || "").indexOf("too many wrong attempts") !== -1) return t("codeTooManyAttempts");
    if ((e.message || "").indexOf("code is") === 0) return t("codeInvalid");
    return e.message;
  };
  var cps = $("#cp-send");
  if (cps) cps.onclick = function () {
    var oldPw = $("#cp-old") ? $("#cp-old").value : "";
    var np = $("#cp-new").value, cf = $("#cp-confirm").value;
    if (np.length < 8) { $("#cp-err").textContent = t("passwordTooShort"); return; }
    if (np !== cf) { $("#cp-err").textContent = t("passwordsMismatch"); return; }
    api("/api/auth/change-password/request-code", { method: "POST", body: { currentPassword: oldPw, newPassword: np, confirmPassword: cf } }).then(function () {
      state.modal = { type: "changePassword", step: "code", oldPw: oldPw, newPw: np, confirmPw: cf };
      render();
    }).catch(function (e) { var el = $("#cp-err"); if (el) el.textContent = cpErrText(e); });
  };
  var cpv = $("#cp-verify");
  if (cpv) cpv.onclick = function () {
    var m = state.modal;
    var code = $("#cp-code").value.trim();
    if (!/^\d{6}$/.test(code)) { $("#cp-err").textContent = t("codeInvalid"); return; }
    api("/api/auth/change-password/verify-code", { method: "POST", body: { code: code, currentPassword: m.oldPw, newPassword: m.newPw, confirmPassword: m.confirmPw } }).then(function () {
      state.modal = null; render(); toast(t("passwordChanged"));
    }).catch(function (e) { var el = $("#cp-err"); if (el) el.textContent = cpErrText(e); });
  };
  var cpr = $("#cp-resend");
  if (cpr) cpr.onclick = function () {
    var m = state.modal;
    api("/api/auth/change-password/request-code", { method: "POST", body: { currentPassword: m.oldPw, newPassword: m.newPw, confirmPassword: m.confirmPw } }).then(function () { toast(t("codeSentTo")); }).catch(function (e) { var el = $("#cp-err"); if (el) el.textContent = cpErrText(e); });
  };
}
/* Crop editor bindings: drag (mouse + touch via pointer events) to move,
   pinch with two fingers to zoom, slider to zoom, Save crops client-side
   to a square JPEG and uploads it through the normal avatar endpoint. */
function bindAvatarCrop() {
  var m = state.modal; if (!m) return;
  var prev = $("#avc-preview"), pimg = $("#avc-img"), zoom = $("#avc-zoom");
  if (!prev || !pimg) return;
  var applyAvc = function () {
    var d = prev.clientWidth || 280;
    var cl = clampAvcOffset(m, d);
    m.ox = cl.ox; m.oy = cl.oy;
    var b = Math.max(d / m.imgW, d / m.imgH);
    pimg.style.width = Math.round(m.imgW * b) + "px";
    pimg.style.height = Math.round(m.imgH * b) + "px";
    pimg.style.transform = "translate(-50%,-50%) translate(" + m.ox + "px," + m.oy + "px) scale(" + m.zoom + ")";
  };
  applyAvc();
  if (zoom) zoom.addEventListener("input", function () { m.zoom = parseFloat(zoom.value) || 1; applyAvc(); });
  var pointers = {};
  var pinch0 = null;
  var pts = function () { return Object.keys(pointers).map(function (k) { return pointers[k]; }); };
  prev.addEventListener("pointerdown", function (ev) {
    try { if (prev.setPointerCapture) prev.setPointerCapture(ev.pointerId); } catch (e) {}
    pointers[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
    var ps = pts();
    if (ps.length === 2) {
      var dx = ps[0].x - ps[1].x, dy = ps[0].y - ps[1].y;
      pinch0 = { dist: Math.sqrt(dx * dx + dy * dy) || 1, zoom: m.zoom };
    }
    ev.preventDefault();
  });
  var moveAvc = function (ev) {
    if (!pointers[ev.pointerId]) return;
    var old = pointers[ev.pointerId];
    pointers[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
    var ps = pts();
    if (ps.length === 2 && pinch0) {
      var dx = ps[0].x - ps[1].x, dy = ps[0].y - ps[1].y;
      var dist = Math.sqrt(dx * dx + dy * dy) || 1;
      m.zoom = Math.max(1, Math.min(3, pinch0.zoom * dist / pinch0.dist));
      if (zoom) zoom.value = m.zoom;
    } else {
      m.ox += ev.clientX - old.x; m.oy += ev.clientY - old.y;
    }
    applyAvc();
  };
  var endAvc = function (ev) { delete pointers[ev.pointerId]; if (pts().length < 2) pinch0 = null; };
  prev.addEventListener("pointermove", moveAvc);
  prev.addEventListener("pointerup", endAvc);
  prev.addEventListener("pointercancel", endAvc);
  var sv = $("#avc-save");
  if (sv) sv.onclick = function () {
    var d = prev.clientWidth || 280;
    var rect = avatarCropRect(m.imgW, m.imgH, d, m.zoom, m.ox, m.oy);
    var out = cropAvatarDataUri(pimg, rect);
    if (!out) { var er = $("#avc-err"); if (er) er.textContent = t("errorGeneric"); return; }
    if (out.length > 2 * 1024 * 1024) { var er2 = $("#avc-err"); if (er2) er2.textContent = t("errTooLarge"); return; }
    sv.disabled = true;
    api("/api/profile/avatar", { method: "POST", body: { image: out } }).then(function (dd) {
      state.user = dd.user; closeModal(); toast(t("avatarUpdated"));
    }).catch(function (e) { sv.disabled = false; var er3 = $("#avc-err"); if (er3) er3.textContent = e.message; });
  };
}
/* Cover crop editor bindings: same gestures as the avatar editor
   (drag to move, pinch/slider to zoom), but the preview is a wide 3:1
   rectangle and Save crops client-side to a 1200x400 JPEG, uploaded
   through the normal cover endpoint. */
function bindCoverCrop() {
  var m = state.modal; if (!m) return;
  var prev = $("#cvc-preview"), pimg = $("#cvc-img"), zoom = $("#cvc-zoom");
  if (!prev || !pimg) return;
  var dims = function () { return { pw: prev.clientWidth || 480, ph: prev.clientHeight || 160 }; };
  var applyCvc = function () {
    var d = dims();
    var cl = clampCropOffset(m, d.pw, d.ph);
    m.ox = cl.ox; m.oy = cl.oy;
    var b = Math.max(d.pw / m.imgW, d.ph / m.imgH);
    pimg.style.width = Math.round(m.imgW * b) + "px";
    pimg.style.height = Math.round(m.imgH * b) + "px";
    pimg.style.transform = "translate(-50%,-50%) translate(" + m.ox + "px," + m.oy + "px) scale(" + m.zoom + ")";
  };
  applyCvc();
  if (zoom) zoom.addEventListener("input", function () { m.zoom = parseFloat(zoom.value) || 1; applyCvc(); });
  var pointers = {};
  var pinch0 = null;
  var pts = function () { return Object.keys(pointers).map(function (k) { return pointers[k]; }); };
  prev.addEventListener("pointerdown", function (ev) {
    try { if (prev.setPointerCapture) prev.setPointerCapture(ev.pointerId); } catch (e) {}
    pointers[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
    var ps = pts();
    if (ps.length === 2) {
      var dx = ps[0].x - ps[1].x, dy = ps[0].y - ps[1].y;
      pinch0 = { dist: Math.sqrt(dx * dx + dy * dy) || 1, zoom: m.zoom };
    }
    ev.preventDefault();
  });
  var moveCvc = function (ev) {
    if (!pointers[ev.pointerId]) return;
    var old = pointers[ev.pointerId];
    pointers[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
    var ps = pts();
    if (ps.length === 2 && pinch0) {
      var dx = ps[0].x - ps[1].x, dy = ps[0].y - ps[1].y;
      var dist = Math.sqrt(dx * dx + dy * dy) || 1;
      m.zoom = Math.max(1, Math.min(3, pinch0.zoom * dist / pinch0.dist));
      if (zoom) zoom.value = m.zoom;
    } else {
      m.ox += ev.clientX - old.x; m.oy += ev.clientY - old.y;
    }
    applyCvc();
  };
  var endCvc = function (ev) { delete pointers[ev.pointerId]; if (pts().length < 2) pinch0 = null; };
  prev.addEventListener("pointermove", moveCvc);
  prev.addEventListener("pointerup", endCvc);
  prev.addEventListener("pointercancel", endCvc);
  var sv = $("#cvc-save");
  if (sv) sv.onclick = function () {
    var d = dims();
    var rect = coverCropRect(m.imgW, m.imgH, d.pw, d.ph, m.zoom, m.ox, m.oy);
    var out = cropCoverDataUri(pimg, rect, 1200, 400);
    if (!out) { var er = $("#cvc-err"); if (er) er.textContent = t("errorGeneric"); return; }
    if (out.length > 2 * 1024 * 1024) { var er2 = $("#cvc-err"); if (er2) er2.textContent = t("errTooLarge"); return; }
    sv.disabled = true;
    api("/api/profile/cover", { method: "POST", body: { image: out } }).then(function (dd) {
      state.user = dd.user; closeModal(); toast(t("coverUpdated"));
    }).catch(function (e) { sv.disabled = false; var er3 = $("#cvc-err"); if (er3) er3.textContent = e.message; });
  };
}
async function renderRail() {
  var rail = $("#rail"); if (!rail) return;
  rail.innerHTML = '<div class="rail-card"><h2>' + esc(t("trends")) + '</h2><div class="muted">' + esc(t("loading")) + "</div></div>";
  var trends = [], sugg = [];
  try { var tr = await api("/api/trends"); trends = tr.trends || []; } catch (e) {}
  if (state.user) { try { var sg = await api("/api/suggestions?limit=5"); sugg = sg.suggestions || []; } catch (e) {} }
  rail.innerHTML =
    '<div class="rail-card"><h2>' + esc(t("trends")) + "</h2>" +
    (trends.length ? trends.map(function (x) { return '<div class="trend"><div class="bold">' + esc(x.tag) + '</div><div class="muted small">' + x.count + " " + esc(t("posts")) + "</div></div>"; }).join("") : '<div class="muted">—</div>') + "</div>" +
    '<div class="rail-card"><h2>' + esc(t("suggestions")) + "</h2>" +
    (sugg.length ? sugg.map(function (u) {
      return '<div class="sugg-row">' + avatarHtml(u) + '<div class="who"><div class="nm">' + esc(u.name) + ' ' + verifiedBadge(u) + '</div><div class="hd">@' + esc(u.handle) + "</div></div>" +
        '<button class="btn" data-follow="' + u.id + '">' + esc(t("follow")) + "</button></div>";
    }).join("") : '<div class="muted">—</div>') +
    '<button class="link-btn" id="rail-more" style="margin-top:8px">' + esc(t("showMore")) + "</button></div>" +
    '<div class="footer-links"><a href="/about">' + esc(t("about")) + '</a><a href="/privacy">' + esc(t("privacy")) + '</a><a href="/terms">' + esc(t("terms")) + '</a><a href="/contact">' + esc(t("contact")) + '</a><a href="/ads">' + esc(t("ads")) + '</a><a href="/faq">' + esc(t("faq")) + "</a></div>" +
    '<div class="small muted" style="padding:0 16px">' + esc(t("footerNote")) + "</div>";
  $$("[data-follow]", rail).forEach(function (b) {
    b.onclick = function () {
      api("/api/users/" + b.getAttribute("data-follow") + "/follow", { method: "POST" }).then(function (r) {
        b.textContent = r.following ? t("following") : t("follow");
      }).catch(function (e) { toast(e.message); });
    };
  });
  var more = $("#rail-more"); if (more) more.onclick = function () { go("people"); };
  loadAds().then(function (ads) {
    var r = $("#rail"); if (!r || r.querySelector(".ad-rail")) return;
    var tmp = document.createElement("div"); tmp.innerHTML = railAdHtml(ads);
    if (tmp.firstChild) { r.insertBefore(tmp.firstChild, r.firstChild); bindAds(r); }
  });
}

/* ---------- post card ---------- */
/* Post images arrive as ids — the <img> loads /api/images/:id (cached,
   fetched once) instead of an inline base64 blob. Old cached feeds (3h
   TTL) still carry data-URI strings, so both shapes render: a data URI
   is used as-is, anything else is treated as an image id. */
function postImageSrc(im) {
  if (typeof im === "number") return "/api/images/" + im;
  if (typeof im === "string" && im.indexOf("data:") === 0) return im;
  if (typeof im === "string" && /^[0-9]+$/.test(im)) return "/api/images/" + im;
  return im;
}
/* Nested quote preview (one level only — q.quote is always null):
   quoted author, text truncated to ~200 chars, a compact code block
   for code posts, first image as a thumb, and a link to the original. */
function quoteCardHtml(q) {
  var qa = q.author || {};
  var snippet = String(q.content || "");
  if (snippet.length > 200) snippet = snippet.slice(0, 200) + "…";
  var qcode = "";
  if (q.type === "code" && q.code) {
    var qlines = String(q.code).split("\n").slice(0, 4).join("\n");
    qcode = '<div class="quote-code"><span>' + esc(q.code_lang || "code") + '</span><pre dir="ltr">' + esc(qlines) + "</pre></div>";
  }
  var qimg = "";
  if (q.images && q.images.length) qimg = '<img class="quote-img" src="' + escAttr(postImageSrc(q.images[0])) + '" alt="" loading="lazy">';
  return '<a class="quote-card" href="#/post/' + q.id + '">' +
    '<div class="quote-head">' + avatarHtml(qa) + '<span class="nm">' + esc(qa.name || "") + "</span>" + verifiedBadge(qa) + '<span class="hd">@' + esc(qa.handle || "") + "</span></div>" +
    (snippet ? '<div class="quote-text">' + linkify(snippet) + "</div>" : "") + qcode + qimg + "</a>";
}
/* AI explanation box under a code post: Koby's small image + the Arabic
   explanation. Text is escaped (the model must never inject HTML). */
function explainBoxHtml(text) {
  return '<div class="ai-explain-head"><img src="' + escAttr(A.mascot || "") + '" alt="Koby"><span>' + esc(t("explainByKoby")) + '</span></div>' +
    '<div class="ai-explain-body">' + esc(text).replace(/\n/g, "<br>") + "</div>";
}
function postCardHtml(p) {
  var a = p.author || {};
  var imgs = "";
  if (p.images && p.images.length) {
    var cls = p.images.length === 1 ? "cols-1" : "cols-2";
    imgs = '<div class="post-images ' + cls + '">' + p.images.map(function (src) { return '<span class="media-like-wrap" data-media-like="' + p.id + '"><img src="' + escAttr(postImageSrc(src)) + '" alt="" loading="lazy"><span class="media-like-pop">' + ICONS.thumb + '</span></span>'; }).join("") + "</div>";
  }
  var vids = "";
  if (p.videos && p.videos.length) {
    vids = '<div class="post-videos">' + p.videos.map(function (id) {
      return '<span class="media-like-wrap media-like-video" data-media-like="' + p.id + '"><video class="protected-video" src="/api/images/' + id + '" controls controlsList="nodownload noremoteplayback" disablepictureinpicture playsinline preload="metadata"></video><span class="media-like-pop">' + ICONS.thumb + '</span></span>';
    }).join("") + "</div>";
  }
  var code = "";
  if (p.type === "code" && p.code) {
    var lines = esc(p.code).split("\n");
    var nums = lines.map(function (_, i) { return i + 1; }).join("<br>");
    code = '<div class="code-block"><div class="code-head"><span>' + esc(p.code_lang || "code") + '</span><button class="link-btn" data-copy="' + p.id + '">' + ICONS.copy + " " + esc(t("copyCode")) + '</button></div>' +
      '<div class="code-body"><div class="code-lines">' + nums + "</div><pre>" + lines.join("\n") + "</pre></div></div>";
  }
  /* AI explainer: "اشرح الكود" under a code post. A post explained earlier
     in this session (state.explanations) reopens from memory; otherwise the
     tap asks the server, which answers from its cache when it has one. */
  var explain = "";
  if (p.type === "code" && p.code) {
    var ex = p.explanation || (state.explanations && state.explanations[p.id]);
    explain = '<button class="link-btn explain-btn" data-explain="' + p.id + '">' + esc(t(ex ? "hideExplanation" : "explainCode")) + "</button>" +
      '<div class="ai-explain' + (ex ? "" : " hidden") + '" data-explain-box="' + p.id + '">' + (ex ? explainBoxHtml(ex) : "") + "</div>";
  }
  var poll = "";
  if (p.type === "poll" && p.pollOptions) {
    poll = '<div class="poll">' + p.pollOptions.map(function (o) {
      var pct = o.percent || 0;
      return '<button class="poll-opt' + (p.myVote === o.id ? " voted" : "") + '" data-vote="' + p.id + ":" + o.id + '"><span class="fill" style="width:' + pct + '%"></span><span class="lbl"><span>' + esc(o.text) + (p.myVote === o.id ? " ✓" : "") + "</span><span>" + pct + "%</span></span></button>";
    }).join("") + '<div class="small muted">' + (p.totalVotes || 0) + " " + esc(t("votes")) + " • " + esc(t("changeVote")) + "</div></div>";
  }
  var badges = "";
  if (p.disclose_paid) badges += '<span class="badge badge-paid">' + esc(t("paidBadge")) + "</span>";
  if (p.disclose_ai) badges += '<span class="badge badge-ai">' + esc(t("aiBadge")) + "</span>";
  var quote = p.quote ? quoteCardHtml(p.quote) : "";
  var totalR = 0; if (p.reactions) Object.keys(p.reactions).forEach(function (k) { totalR += p.reactions[k] || 0; });
  var reactBtn = reactIconHtml(p.myReaction);
  var canDelete = state.user && state.user.id === p.user_id;
  var reactCircles = '<span class="rc rc-like">' + ICONS.thumb + '</span><span class="rc rc-love">♥</span><span class="rc rc-wow">😮</span>';
  return '<article class="post" data-post="' + p.id + '">' +
    '<a class="post-ava" href="#/profile/' + escAttr(a.handle || "") + '">' + avatarHtml(a) + "</a>" +
    '<div class="post-body">' +
    '<div class="post-head"><div class="post-who"><a href="#/profile/' + escAttr(a.handle || "") + '" style="color:var(--text)"><span class="nm">' + esc(a.name || "") + '</span>' + verifiedBadge(a) + '</a>' +
    '<div class="post-meta"><a class="tm" href="' + escAttr(location.origin + "/post/" + p.id) + '" data-tmlink="' + p.id + '">' + fmtTime(p.created_at) + '</a><span>•</span><span class="hd">@' + esc(a.handle || "") + '</span><span>•</span>' + ICONS.globe + '</div></div>' +
    '<button class="post-dots" data-post-dots="' + p.id + '" aria-label="…">•••</button></div>' +
    (p.content ? '<div class="post-text">' + linkify(p.content) + "</div>" : "") +
    badges + code + explain + poll + imgs + vids + quote +
    '<div class="post-counts"><span class="pc-reacts">' + reactCircles + '<b>' + (totalR || 0) + '</b></span>' +
    '<span class="pc-rest">' + (p.commentsCount || 0) + ' ' + esc(t("commentsWord")) + ' • ' + (p.repostsCount || 0) + ' ' + esc(t("sharesWord")) + '</span></div>' +
    '<div class="actions">' +
    '<div class="react-wrap"><button class="act act-like' + (p.myReaction ? " on" : "") + verifiedShineClass(p.verifiedLikes || 0) + '" data-react-btn="' + p.id + '" data-my-reaction="' + escAttr(p.myReaction || "") + '" data-total="' + totalR + '"' + verifiedShineAttrs(p.verifiedLikes || 0) + '>' + reactBtn + '<span>' + esc(t("likeBtn")) + '</span></button>' +
    '<div class="react-picker hidden" data-picker="' + p.id + '">' + REACTIONS.map(function (r) {
      return '<img class="' + r.anim + '" src="' + escAttr(A[r.img] || "") + '" alt="' + escAttr(t(r.label)) + '" title="' + escAttr(t(r.label)) + '" data-react="' + p.id + ":" + r.kind + '">';
    }).join("") + "</div></div>" +
    '<button class="act" data-comments="' + p.id + '" data-can-reply="' + (p.canReply ? "1" : "0") + '" data-can-pin="' + (p.canPinComment ? "1" : "0") + '" data-pinned-id="' + (p.pinned_comment_id || "") + '">' + ICONS.comment + '<span>' + esc(t("commentBtn")) + "</span></button>" +
    '<div class="react-wrap"><button class="act' + (p.reposted ? " on" : "") + '" data-repost-btn="' + p.id + '">' + ICONS.bolt + '<span>' + esc(t("shareBtn")) + "</span></button>" +
    '<div class="repost-menu hidden" data-repost-menu="' + p.id + '">' +
    '<button data-repost="' + p.id + '">' + esc(t("repost")) + "</button>" +
    '<button data-quote="' + p.id + '">' + esc(t("quote")) + "</button>" +
    "</div></div>" +
    "</div>" +
    '<div class="post-extra hidden" data-post-extra="' + p.id + '">' +
    '<span class="act views" title="' + escAttr(t("views")) + '">' + ICONS.eye + "<span>" + (p.views || 0) + "</span></span>" +
    '<button class="act' + (p.bookmarked ? " on" : "") + '" data-bookmark="' + p.id + '">' + ICONS.bookmark + '<span>' + esc(t("bookmark")) + "</span></button>" +
    '<button class="act red" data-report="' + p.id + '">' + ICONS.flag + '<span>' + esc(t("report")) + "</span></button>" +
    (canDelete ? '<button class="act" data-pin-post="' + p.id + '">📌<span>' + esc(t("pinPost")) + "</span></button>" : "") +
    (canDelete ? '<button class="act red" data-delete="' + p.id + '">' + ICONS.trash + '<span>' + esc(t("deletePost")) + "</span></button>" : "") +
    "</div>" +
    '<div class="comments hidden" data-comments-box="' + p.id + '"></div>' +
    "</div></article>";
}
/* Refresh one post card in place (like / reaction / vote / repost /
   comment count) without re-rendering the whole feed: the card is
   replaced with a fresh copy from GET /api/posts/:id, and the rest of
   the feed, the scroll position and everything else stays untouched.
   Returns true when the card was replaced; on failure it toasts the
   error and leaves the card exactly as it is (no full render). */
async function refreshPostCard(postId) {
  var el = document.querySelector('[data-post="' + postId + '"]');
  if (!el) return false;
  try {
    var d = await api("/api/posts/" + postId);
    if (!d.post) return false;
    var tmp = document.createElement("div");
    tmp.innerHTML = postCardHtml(d.post);
    var fresh = tmp.firstElementChild;
    if (!fresh) return false;
    el.replaceWith(fresh);
    bindPostCards(fresh);
    return true;
  } catch (e) { toast(e.message); return false; }
}
/* Update a react button's icon, count and .on class in place (optimistic
   like). kind is null (no reaction) or a reaction kind; total is the new
   total reaction count (shown blank when 0). Swapping the icon replays
   the reaction's animation, so the tap feels instant. */
function setReactButton(btn, kind, total) {
  if (!btn) return;
  btn.setAttribute("data-my-reaction", kind || "");
  btn.classList.toggle("on", !!kind);
  btn.setAttribute("data-total", String(total || 0));
  var card = btn.closest ? btn.closest(".post") : null;
  var cnt = card ? card.querySelector(".pc-reacts b") : null;
  if (cnt) cnt.textContent = String(total || 0);
  var tmp = document.createElement("span");
  tmp.innerHTML = reactIconHtml(kind);
  var icon = tmp.firstElementChild;
  var old = btn.firstElementChild;
  if (icon && old) btn.replaceChild(icon, old);
  else if (icon) btn.insertBefore(icon, btn.firstChild);
}
/* The next reaction state for a tap, mirroring the server exactly
   (POST /api/posts/:id/react is a plain set; kind null removes).
   Same kind tapped again -> toggle off (count -1); a different kind
   already set -> replace it (count unchanged); none set -> add (+1). */
function nextReaction(cur, tapped, total) {
  if (cur === tapped) return { kind: null, total: Math.max(0, total - 1) };
  return { kind: tapped, total: cur ? total : total + 1 };
}
/* Long-press opens the reaction picker; a quick tap is just a like.
   One code path for mouse + touch (Pointer Events): press-and-hold
   ~500ms opens the picker and marks the press, so the click that follows
   the release is swallowed — it must neither toggle the like nor close
   the picker. Releasing early, or sliding >12px (a scroll), cancels the
   timer and the press behaves as a normal tap. The caller checks
   b._lpSuppress at the top of its click handler. */
var LONG_PRESS_MS = 500;
function bindReactLongPress(b, picker) {
  var timer = null, sx = 0, sy = 0;
  function clearTimer() { if (timer) { clearTimeout(timer); timer = null; } }
  function openPicker() { if (picker) picker.classList.remove("hidden"); }
  b.addEventListener("pointerdown", function (e) {
    b._lpSuppress = false;
    sx = (e.clientX == null ? 0 : e.clientX);
    sy = (e.clientY == null ? 0 : e.clientY);
    clearTimer();
    timer = setTimeout(function () {
      timer = null;
      b._lpSuppress = true;
      openPicker();
    }, LONG_PRESS_MS);
  });
  b.addEventListener("pointermove", function (e) {
    if (!timer) return;
    var x = (e.clientX == null ? 0 : e.clientX);
    var y = (e.clientY == null ? 0 : e.clientY);
    if (Math.abs(x - sx) > 12 || Math.abs(y - sy) > 12) clearTimer();
  });
  b.addEventListener("pointerup", clearTimer);
  b.addEventListener("pointercancel", clearTimer);
  b.addEventListener("pointerleave", clearTimer);
  b.addEventListener("contextmenu", function (e) { e.preventDefault(); });
}
function bindPostCards(root) {
  $$("[data-media-like]", root).forEach(function (wrap) {
    if (wrap._mediaLikeBound) return; wrap._mediaLikeBound = true;
    wrap.addEventListener("click", function (ev) {
      var card = wrap.closest ? wrap.closest(".post") : null;
      var btn = card ? card.querySelector("[data-react-btn]") : null;
      if (!btn) return;
      /* Video: taps on the control bar (bottom strip) stay controls. */
      if (wrap.classList.contains("media-like-video")) {
        var r = wrap.getBoundingClientRect();
        if (ev.clientY > r.bottom - 52) return;
      }
      var picker = card.querySelector("[data-picker]");
      if (picker) picker.classList.add("hidden");
      var wasOn = !!(btn.getAttribute("data-my-reaction") || "");
      btn.click();
      var pop = wrap.querySelector(".media-like-pop");
      if (pop) {
        pop.classList.remove("show", "off"); void pop.offsetWidth;
        pop.classList.add("show"); if (wasOn) pop.classList.add("off");
        clearTimeout(pop._t); pop._t = setTimeout(function () { pop.classList.remove("show", "off"); }, 950);
      }
    });
  });
  $$("[data-copy]", root).forEach(function (b) {
    b.onclick = function () {
      var postEl = b.closest(".post"); var pre = postEl ? postEl.querySelector("pre") : null;
      if (pre && navigator.clipboard) navigator.clipboard.writeText(pre.textContent).then(function () { toast(t("copied")); });
    };
  });
  $$("a.tm[data-tmlink]", root).forEach(function (a) {
    // Timestamp is a link (X-style): its href is the public post URL,
    // so a long-press copies a shareable link; a normal tap stays in
    // the app and opens the single-post view.
    a.onclick = function (e) {
      e.preventDefault();
      go("post", a.getAttribute("data-tmlink"));
    };
  });
  $$("[data-explain]", root).forEach(function (b) {
    b.onclick = function () {
      var pid = b.getAttribute("data-explain");
      var box = root.querySelector('[data-explain-box="' + pid + '"]');
      if (!box) return;
      // Already explained: just toggle the box open/closed.
      if (box.innerHTML) { box.classList.toggle("hidden"); b.textContent = box.classList.contains("hidden") ? t("explainCode") : t("hideExplanation"); return; }
      if (!requireLogin()) return;
      b.textContent = t("explaining"); b.disabled = true;
      api("/api/posts/" + pid + "/explain", { method: "POST" })
        .then(function (d) {
          state.explanations = state.explanations || {};
          state.explanations[pid] = d.explanation || "";
          b.disabled = false; b.textContent = t("hideExplanation");
          box.innerHTML = explainBoxHtml(d.explanation || "");
          box.classList.remove("hidden");
        })
        .catch(function (e) {
          b.disabled = false; b.textContent = t("explainCode");
          toast(e.status === 503 ? t("explainNotConfigured") : (e.message || t("errorGeneric")));
        });
    };
  });
  $$("[data-pin-post]", root).forEach(function (b) {
    b.onclick = function () {
      try { localStorage.setItem("coders-pinned-" + (state.user ? state.user.handle : ""), b.getAttribute("data-pin-post")); } catch (e) {}
      toast(t("pinnedPost"));
    };
  });
  $$("[data-post-dots]", root).forEach(function (b) {
    b.onclick = function () {
      var ex = root.querySelector('[data-post-extra="' + b.getAttribute("data-post-dots") + '"]');
      if (ex) ex.classList.toggle("hidden");
    };
  });
  $$("[data-vote]", root).forEach(function (b) {
    b.onclick = function () {
      var parts = b.getAttribute("data-vote").split(":");
      api("/api/posts/" + parts[0] + "/vote", { method: "POST", body: { optionId: Number(parts[1]) } })
        .then(function () { refreshPostCard(parts[0]); }).catch(function (e) { toast(e.message); });
    };
  });
  $$("[data-react-btn]", root).forEach(function (b) {
    var pid = b.getAttribute("data-react-btn");
    var picker = root.querySelector('[data-picker="' + pid + '"]');
    function closePicker() { if (picker) picker.classList.add("hidden"); }
    bindReactLongPress(b, picker);
    b.onclick = function () {
      /* A long-press just opened the picker — swallow this click so it
         neither toggles the like nor closes the picker. */
      if (b._lpSuppress) { b._lpSuppress = false; return; }
      if (picker && !picker.classList.contains("hidden")) { closePicker(); return; }
      /* Optimistic: flip the button right now, sync with the server in
         the background. On success nothing more happens (no card
         refresh — no flicker, no closing an open comments box). On
         failure revert to exactly the previous state. The _reactSeq
         guard keeps a slow failed request from clobbering a newer tap. */
      var cur = b.getAttribute("data-my-reaction") || null;
      var total = parseInt(b.getAttribute("data-total"), 10) || 0;
      var next = nextReaction(cur, "like", total);
      setReactButton(b, next.kind, next.total);
      bumpVerifiedLike(b, verifiedLikeDelta(cur, next.kind));
      if (next.kind) playPopSound();
      var seq = (b._reactSeq = (b._reactSeq || 0) + 1);
      api("/api/posts/" + pid + "/react", { method: "POST", body: { kind: next.kind } }).catch(function (e) {
        if (b._reactSeq !== seq || !document.contains(b)) return;
        setReactButton(b, cur, total);
        bumpVerifiedLike(b, verifiedLikeDelta(next.kind, cur));
        toast(e.message);
      });
    };
    if (picker) picker.addEventListener("mouseleave", closePicker);
  });
  $$("[data-react]", root).forEach(function (img) {
    img.onclick = function (ev) {
      ev.stopPropagation();
      var parts = img.getAttribute("data-react").split(":");
      var pid = parts[0], kind = parts[1];
      /* The picker is gone with the tap — close it now; the card is no
         longer replaced, so nothing else hides it. */
      var pickerEl = img.closest(".react-picker");
      if (pickerEl) pickerEl.classList.add("hidden");
      var wrap = img.closest(".react-wrap");
      var btn = wrap ? wrap.querySelector("[data-react-btn]") : null;
      if (!btn) {
        if (kind) playPopSound();
        api("/api/posts/" + pid + "/react", { method: "POST", body: { kind: kind } }).catch(function (e) { toast(e.message); });
        return;
      }
      var cur = btn.getAttribute("data-my-reaction") || null;
      var total = parseInt(btn.getAttribute("data-total"), 10) || 0;
      var next = nextReaction(cur, kind, total);
      setReactButton(btn, next.kind, next.total);
      bumpVerifiedLike(btn, verifiedLikeDelta(cur, next.kind));
      if (next.kind) playPopSound();
      var seq = (btn._reactSeq = (btn._reactSeq || 0) + 1);
      api("/api/posts/" + pid + "/react", { method: "POST", body: { kind: next.kind } }).catch(function (e) {
        if (btn._reactSeq !== seq || !document.contains(btn)) return;
        setReactButton(btn, cur, total);
        bumpVerifiedLike(btn, verifiedLikeDelta(next.kind, cur));
        toast(e.message);
      });
    };
  });
  $$("[data-repost-btn]", root).forEach(function (b) {
    b.onclick = function () {
      var menu = root.querySelector('[data-repost-menu="' + b.getAttribute("data-repost-btn") + '"]');
      var wasHidden = !menu || menu.classList.contains("hidden");
      $$(".repost-menu", root).forEach(function (m) { m.classList.add("hidden"); });
      if (menu && wasHidden) menu.classList.remove("hidden");
    };
  });
  $$("[data-repost]", root).forEach(function (b) {
    b.onclick = function () {
      var menu = b.closest(".repost-menu"); if (menu) menu.classList.add("hidden");
      api("/api/posts/" + b.getAttribute("data-repost") + "/repost", { method: "POST" }).then(function () { refreshPostCard(b.getAttribute("data-repost")); }).catch(function (e) { toast(e.message); });
    };
  });
  $$("[data-quote]", root).forEach(function (b) {
    b.onclick = function () {
      var menu = b.closest(".repost-menu"); if (menu) menu.classList.add("hidden");
      openQuote(Number(b.getAttribute("data-quote")));
    };
  });
  $$("[data-bookmark]", root).forEach(function (b) {
    b.onclick = function () {
      api("/api/posts/" + b.getAttribute("data-bookmark") + "/bookmark", { method: "POST" }).then(function (r) {
        b.classList.toggle("on", !!r.bookmarked); if (state.view === "bookmarks") render(); else toast(r.bookmarked ? t("saved") : t("saved"));
      }).catch(function (e) { toast(e.message); });
    };
  });
  $$("[data-report]", root).forEach(function (b) {
    b.onclick = function () { state.modal = { type: "report", postId: Number(b.getAttribute("data-report")) }; render(); };
  });
  $$("[data-delete]", root).forEach(function (b) {
    b.onclick = function () {
      if (!confirm(t("confirmDelete"))) return;
      api("/api/posts/" + b.getAttribute("data-delete"), { method: "DELETE" }).then(function () { render(); toast(t("saved")); }).catch(function (e) { toast(e.message); });
    };
  });
  $$("[data-comments]", root).forEach(function (b) {
    b.onclick = function () { toggleComments(Number(b.getAttribute("data-comments"))); };
  });
}
/* Comments cache: same idea as the feed — a reopened comments box
   shows the last loaded list at once (per account+post, 3h expiry),
   then refreshes in the background. The cache is dropped the moment
   the user posts a comment, so the re-opened box always shows the
   fresh list with their new comment in it. */
var COMMENTS_CACHE_TTL = 3 * 3600 * 1000;
function commentsCacheKey(postId) {
  return "coders_comments_" + (state.user && state.user.id ? state.user.id : "guest") + "_" + postId;
}
function readCommentsCache(postId) {
  try {
    var raw = localStorage.getItem(commentsCacheKey(postId));
    if (!raw) return null;
    var d = JSON.parse(raw);
    if (!d || !Array.isArray(d.comments) || !d.ts || Date.now() - d.ts > COMMENTS_CACHE_TTL) return null;
    return d.comments;
  } catch (e) { return null; }
}
function writeCommentsCache(postId, comments) {
  try { localStorage.setItem(commentsCacheKey(postId), JSON.stringify({ ts: Date.now(), comments: comments })); }
  catch (e) { try { localStorage.removeItem(commentsCacheKey(postId)); } catch (e2) {} }
}
function isEdited(cm) { return cm.updated_at && new Date(cm.updated_at).getTime() > new Date(cm.created_at).getTime(); }
function commentsListHtml(comments, opts) {
  /* Threaded: oldest first, replies nested under their parent (max 3
     levels deep on screen — deeper replies still attach to the same
     parent chain server-side). Verified perk: the pinned comment (if
     any) renders FIRST, labeled, with its replies under it — even if
     it was originally a reply, it is lifted out of its thread. */
  opts = opts || {};
  var pinnedId = opts.pinnedId != null && opts.pinnedId !== "" ? Number(opts.pinnedId) : null;
  var canPin = !!opts.canPin;
  var sorted = comments.slice().sort(function (a, b) { return new Date(a.created_at) - new Date(b.created_at); });
  var byId = {}; sorted.forEach(function (c) { byId[c.id] = c; });
  if (pinnedId != null && !byId[pinnedId]) pinnedId = null;
  var roots = [], kids = {};
  sorted.forEach(function (c) {
    if (pinnedId != null && Number(c.id) === pinnedId) return;
    if (c.parent_id && byId[c.parent_id] && Number(c.parent_id) !== pinnedId) { (kids[c.parent_id] = kids[c.parent_id] || []).push(c); }
    else if (c.parent_id && Number(c.parent_id) === pinnedId) { (kids[pinnedId] = kids[pinnedId] || []).push(c); }
    else roots.push(c);
  });
  function node(cm, depth, isPinned) {
    var totalR = 0; if (cm.reactions) Object.keys(cm.reactions).forEach(function (k) { totalR += cm.reactions[k] || 0; });
    var mine = state.user && state.user.id === cm.user_id;
    var parent = cm.parent_id ? byId[cm.parent_id] : null;
    var h = '<div class="comment' + (isPinned ? " comment-pinned" : "") + '" data-comment="' + cm.id + '">' + avatarHtml(cm.author) + '<div class="comment-body">' +
      (isPinned ? '<div class="pinned-label">' + esc(t("pinnedComment")) + "</div>" : "") +
      '<span class="bold">' + esc(cm.author ? cm.author.name : "") + '</span>' + verifiedBadge(cm.author) + verifiedChip(cm.author) + ' <span class="muted small">@' + esc(cm.author ? cm.author.handle : "") + " • " + fmtTime(cm.created_at) +
      (isEdited(cm) ? " • " + esc(t("edited")) : "") + "</span>" +
      (parent && !isPinned ? '<div class="muted small">' + esc(t("replyTo")) + ' @' + esc(parent.author ? parent.author.handle : "") + "</div>" : "") +
      '<div class="comment-text">' + linkify(cm.content) + "</div>" +
      '<div class="comment-actions">' +
      '<span class="react-wrap"><button class="act' + (cm.myReaction ? " on" : "") + verifiedShineClass(cm.verifiedLikes || 0) + '" data-creact-btn="' + cm.id + '" data-my-reaction="' + escAttr(cm.myReaction || "") + '"' + verifiedShineAttrs(cm.verifiedLikes || 0) + '>' + reactIconHtml(cm.myReaction) + "<span>" + (totalR || "") + '</span></button>' +
      '<span class="react-picker hidden" data-cpicker="' + cm.id + '">' + REACTIONS.map(function (r) {
        return '<img class="' + r.anim + '" src="' + escAttr(A[r.img] || "") + '" alt="' + escAttr(t(r.label)) + '" title="' + escAttr(t(r.label)) + '" data-creact="' + cm.id + ":" + r.kind + '">';
      }).join("") + "</span></span>" +
      '<button class="act" data-creply="' + cm.id + '" data-reply-handle="' + escAttr(cm.author ? cm.author.handle : "") + '">' + esc(t("reply")) + "</button>" +
      (mine ? '<button class="act" data-cedit="' + cm.id + '">' + esc(t("edit")) + "</button>" : "") +
      (canPin ? '<button class="act pin-btn" data-cpin="' + cm.id + '">' + esc(t(isPinned ? "unpinComment" : "pinComment")) + "</button>" : "") +
      "</div>" +
      '<div class="comment-edit-slot" data-cedit-slot="' + cm.id + '"></div>' +
      "</div></div>";
    var children = kids[cm.id] || [];
    if (children.length && depth < 3) {
      h += '<div class="comment-replies">' + children.map(function (ch) { return node(ch, depth + 1, false); }).join("") + "</div>";
    }
    return h;
  }
  var html = "";
  if (pinnedId != null) html += node(byId[pinnedId], 0, true);
  html += roots.map(function (c) { return node(c, 0, false); }).join("");
  return html || '<div class="muted small">' + esc(t("noResults")) + "</div>";
}
/* Pin context lives on the comments box (from the post card's data
   attributes first, then confirmed by the comments API response). */
function commentsOpts(box) {
  return {
    pinnedId: box && box.dataset ? (box.dataset.pinnedId || null) : null,
    canPin: !!(box && box.dataset && box.dataset.canPin === "1"),
  };
}
function refreshCommentsList(box, postId) {
  var list = box.querySelector(".comments-list"); if (!list) return;
  api("/api/posts/" + postId + "/comments").then(function (c) {
    var comments = c.comments || [];
    writeCommentsCache(postId, comments);
    if (box.dataset) {
      box.dataset.pinnedId = c.pinned_comment_id || "";
      box.dataset.canPin = c.canPinComment ? "1" : "0";
    }
    list.innerHTML = commentsListHtml(comments, commentsOpts(box));
    bindComments(box, postId);
  }).catch(function (e) { toast(e.message); });
}
function openCommentEditor(box, postId, commentId) {
  var slot = box.querySelector('[data-cedit-slot="' + commentId + '"]');
  var nodeEl = box.querySelector('[data-comment="' + commentId + '"]');
  if (!slot || !nodeEl) return;
  var textEl = nodeEl.querySelector(".comment-text");
  var current = textEl ? textEl.textContent : "";
  slot.innerHTML = '<div class="comment-edit"><input type="text" maxlength="500" value="' + escAttr(current) + '"><button class="btn-accent" data-cedit-save>' + esc(t("save")) + '</button><button class="btn-ghost" data-cedit-cancel>' + esc(t("cancel")) + "</button></div>";
  var inp = slot.querySelector("input");
  inp.focus(); try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {}
  slot.querySelector("[data-cedit-cancel]").onclick = function () { slot.innerHTML = ""; };
  slot.querySelector("[data-cedit-save]").onclick = function () {
    var val = inp.value.trim(); if (!val) return;
    api("/api/comments/" + commentId, { method: "PATCH", body: { content: val } })
      .then(function () { refreshCommentsList(box, postId); })
      .catch(function (e) { toast(e.message); });
  };
}
function bindComments(box, postId) {
  /* Reaction buttons: same optimistic behaviour as post reactions. */
  $$("[data-creact-btn]", box).forEach(function (b) {
    var cid = b.getAttribute("data-creact-btn");
    var picker = box.querySelector('[data-cpicker="' + cid + '"]');
    function closePicker() { if (picker) picker.classList.add("hidden"); }
    bindReactLongPress(b, picker);
    b.onclick = function () {
      /* A long-press just opened the picker — swallow this click so it
         neither toggles the like nor closes the picker. */
      if (b._lpSuppress) { b._lpSuppress = false; return; }
      if (picker && !picker.classList.contains("hidden")) { closePicker(); return; }
      var cur = b.getAttribute("data-my-reaction") || null;
      var total = parseInt(b.getAttribute("data-total"), 10) || 0;
      var next = nextReaction(cur, "like", total);
      setReactButton(b, next.kind, next.total);
      bumpVerifiedLike(b, verifiedLikeDelta(cur, next.kind));
      if (next.kind) playPopSound();
      var seq = (b._reactSeq = (b._reactSeq || 0) + 1);
      api("/api/comments/" + cid + "/react", { method: "POST", body: { kind: next.kind } }).catch(function (e) {
        if (b._reactSeq !== seq || !document.contains(b)) return;
        setReactButton(b, cur, total);
        bumpVerifiedLike(b, verifiedLikeDelta(next.kind, cur));
        toast(e.message);
      });
    };
    if (picker) picker.addEventListener("mouseleave", closePicker);
  });
  $$("[data-creact]", box).forEach(function (img) {
    img.onclick = function (ev) {
      ev.stopPropagation();
      var parts = img.getAttribute("data-creact").split(":");
      var cid = parts[0], kind = parts[1];
      var pickerEl = img.closest(".react-picker");
      if (pickerEl) pickerEl.classList.add("hidden");
      var wrap = img.closest(".react-wrap");
      var btn = wrap ? wrap.querySelector("[data-creact-btn]") : null;
      if (!btn) { if (kind) playPopSound(); api("/api/comments/" + cid + "/react", { method: "POST", body: { kind: kind } }).catch(function (e) { toast(e.message); }); return; }
      var cur = btn.getAttribute("data-my-reaction") || null;
      var total = parseInt(btn.getAttribute("data-total"), 10) || 0;
      var next = nextReaction(cur, kind, total);
      setReactButton(btn, next.kind, next.total);
      bumpVerifiedLike(btn, verifiedLikeDelta(cur, next.kind));
      if (next.kind) playPopSound();
      var seq = (btn._reactSeq = (btn._reactSeq || 0) + 1);
      api("/api/comments/" + cid + "/react", { method: "POST", body: { kind: next.kind } }).catch(function (e) {
        if (btn._reactSeq !== seq || !document.contains(btn)) return;
        setReactButton(btn, cur, total);
        bumpVerifiedLike(btn, verifiedLikeDelta(next.kind, cur));
        toast(e.message);
      });
    };
  });
  /* Reply: tag the comment's author (@handle) and post as a child. */
  $$("[data-creply]", box).forEach(function (b) {
    b.onclick = function () {
      var cid = Number(b.getAttribute("data-creply"));
      var handle = b.getAttribute("data-reply-handle") || "";
      var form = box.querySelector("[data-cform]");
      if (!form) return;
      box._replyTo = cid;
      var chip = box.querySelector("[data-reply-chip]");
      if (chip) { chip.querySelector("span").textContent = t("replyTo") + " @" + handle; chip.classList.remove("hidden"); }
      var inp = form.querySelector("input");
      if (inp) {
        if (handle && inp.value.indexOf("@" + handle) !== 0) inp.value = "@" + handle + " " + inp.value;
        inp.focus();
      }
    };
  });
  $$("[data-cedit]", box).forEach(function (b) {
    b.onclick = function () { openCommentEditor(box, postId, Number(b.getAttribute("data-cedit"))); };
  });
  /* Verified perk: pin/unpin a comment on my own post. The server
     re-checks ownership + verified; here we just send and refresh. */
  $$("[data-cpin]", box).forEach(function (b) {
    b.onclick = function () {
      var cid = Number(b.getAttribute("data-cpin"));
      var isPinned = box.dataset && String(box.dataset.pinnedId || "") === String(cid);
      b.disabled = true;
      api("/api/posts/" + postId + "/pin-comment", { method: "POST", body: { comment_id: isPinned ? null : cid } })
        .then(function (r) {
          if (box.dataset) box.dataset.pinnedId = r.pinned_comment_id || "";
          var cbtn = document.querySelector('[data-comments="' + postId + '"]');
          if (cbtn) cbtn.setAttribute("data-pinned-id", r.pinned_comment_id || "");
          refreshCommentsList(box, postId);
        })
        .catch(function (e) { b.disabled = false; toast(e.message); });
    };
  });
}
async function toggleComments(postId) {
  var box = document.querySelector('[data-comments-box="' + postId + '"]');
  if (!box) return;
  if (!box.classList.contains("hidden")) { box.classList.add("hidden"); return; }
  /* Open instantly: the reply form (or the blocked note) renders right
     away — no blank "loading" wait and no extra post fetch. Whether
     the user may reply already came with the feed's enriched post, on
     the comments button's data-can-reply attribute. The comment list
     then fills in below, in the background. */
  var cbtn = document.querySelector('[data-comments="' + postId + '"]');
  var canReply = cbtn ? cbtn.getAttribute("data-can-reply") === "1" : false;
  if (box.dataset) {
    box.dataset.canPin = cbtn ? (cbtn.getAttribute("data-can-pin") || "0") : "0";
    box.dataset.pinnedId = cbtn ? (cbtn.getAttribute("data-pinned-id") || "") : "";
  }
  box.classList.remove("hidden");
  var formHtml = canReply
    ? '<div class="reply-chip hidden" data-reply-chip><span></span><button type="button" data-reply-cancel>✕</button></div>' +
      '<form class="comment-form" data-cform="' + postId + '"><input type="text" maxlength="500" placeholder="' + escAttr(t("commentPh")) + '"><button class="btn-accent" type="submit">' + esc(t("send")) + "</button></form>"
    : (!state.user
      ? '<button type="button" class="reply-note" data-guest-login style="width:100%;cursor:pointer">' + esc(t("guestInteract")) + "</button>"
      : '<div class="reply-note">' + esc(t("replyBlocked")) + "</div>");
  box.innerHTML = '<div class="comments-list"><div class="muted small">' + esc(t("loading")) + "</div></div>" + formHtml;
  var chipCancel = box.querySelector("[data-reply-cancel]");
  if (chipCancel) chipCancel.onclick = function () { box._replyTo = null; var chip = box.querySelector("[data-reply-chip]"); if (chip) chip.classList.add("hidden"); };
  /* Cache first: a reopened box shows the last loaded list at once;
     the background fetch below refreshes it. commentsData is the list
     on screen — the submit handler appends to it instantly. */
  var commentsData = readCommentsCache(postId) || [];
  var cachedComments = commentsData.length ? commentsData : null;
  if (cachedComments) {
    var cachedList = box.querySelector(".comments-list");
    if (cachedList) { cachedList.innerHTML = commentsListHtml(cachedComments, commentsOpts(box)); bindComments(box, postId); }
  }
  var form = box.querySelector("[data-cform]");
  if (form) form.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var inp = form.querySelector("input"); var val = inp.value.trim(); if (!val) return;
    api("/api/posts/" + postId + "/comments", { method: "POST", body: { content: val, parent_id: box._replyTo || null } })
      .then(function (r) {
        /* Instant: append the new comment/reply to the list right here
           — no card refresh, no re-open, no "جارٍ التحميل" wait. The
           server already returned the saved comment with its author. */
        inp.value = "";
        box._replyTo = null;
        var chip = box.querySelector("[data-reply-chip]"); if (chip) chip.classList.add("hidden");
        if (r.comment) commentsData.push(r.comment);
        writeCommentsCache(postId, commentsData);
        var list = box.querySelector(".comments-list");
        if (list) { list.innerHTML = commentsListHtml(commentsData, commentsOpts(box)); bindComments(box, postId); }
        /* Bump the comment count on the post card in place. */
        var cbtn2 = document.querySelector('[data-comments="' + postId + '"]');
        if (cbtn2) { var span = cbtn2.querySelector("span"); if (span) span.textContent = String((parseInt(span.textContent, 10) || 0) + 1); }
      })
      .catch(function (e) { toast(e.message); });
  });
  try {
    var c = await api("/api/posts/" + postId + "/comments");
    var list = box.querySelector(".comments-list");
    if (!list) return;
    var comments = c.comments || [];
    commentsData = comments;
    writeCommentsCache(postId, comments);
    if (box.dataset) {
      box.dataset.pinnedId = c.pinned_comment_id || "";
      box.dataset.canPin = c.canPinComment ? "1" : "0";
    }
    list.innerHTML = commentsListHtml(comments, commentsOpts(box));
    bindComments(box, postId);
  } catch (e) {
    var list2 = box.querySelector(".comments-list");
    if (list2) list2.innerHTML = '<div class="muted small">' + esc(e.message) + "</div>";
  }
}

/* ---------- home feed ---------- */
/* Feed cache (cache-first rendering): the feed fetch takes ~2s on the
   live server, and the user was staring at "جارٍ التحميل…" on every
   open. The last rendered feed is kept in localStorage per account+tab
   (first 20 posts, 3h expiry); on open it renders instantly, then a
   background refresh swaps in fresh data silently. A corrupt, expired
   or oversized entry is dropped, never trusted. */
