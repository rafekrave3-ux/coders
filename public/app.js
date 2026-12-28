/* Coders (كودرز) — vanilla SPA. No framework, no build step, no external CDN/fonts. */
"use strict";
var A = window.CODERS_ASSETS || {};
var I18N = window.CODERS_I18N || { ar: {}, en: {} };
var $ = function (s, r) { return (r || document).querySelector(s); };
var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
function escAttr(s) { return esc(s); }

var state = {
  token: null, // sessions live in an HttpOnly cookie now (audit H6);
  // this field is kept for shape compat but is never filled.
  user: null, lang: localStorage.getItem("coders_lang") || "ar",
  theme: localStorage.getItem("coders_theme") || "light",
  view: "home", viewParam: null, feedTab: "foryou",
  drawer: false, modal: null, toast: null,
  wiz: null, compose: null, composeOpen: false, composeFocus: false, profileData: null,
  feedTimer: null, dmTimer: null, myCommunities: null, _badgeAt: 0, inviteCode: null, ai: null,
  feedNewestId: 0, _feedPolling: false, _feedVisBound: false
};
function t(k) { var d = I18N[state.lang] || I18N.ar; return d[k] !== undefined ? d[k] : (I18N.ar[k] !== undefined ? I18N.ar[k] : k); }
function ti(k, sub) { var d = (I18N[state.lang] || I18N.ar).interests || {}; return d[sub] !== undefined ? d[sub] : sub; }

async function api(path, opts) {
  opts = opts || {};
  var headers = { "Content-Type": "application/json" };
  // No Authorization header: the session rides in the HttpOnly cookie,
  // sent automatically on same-origin requests (audit H6).
  // A request that never settles (e.g. a connection stuck mid-redeploy)
  // used to leave the UI on "جارٍ التحميل…" forever, because fetch has
  // no timeout of its own. Abort after 20s so every caller falls into
  // its existing catch block (error message + retry button) instead.
  // The timer covers the whole response (headers + body), and is cleared
  // as soon as the request settles, success or failure.
  var ctrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
  var timer = null;
  if (ctrl) timer = setTimeout(function () { ctrl.abort(); }, 20000);
  try {
    var res = await fetch(path, { method: opts.method || "GET", headers: headers, body: opts.body ? JSON.stringify(opts.body) : undefined, signal: ctrl ? ctrl.signal : undefined });
    var data = null; try { data = await res.json(); } catch (e) {}
    if (ctrl && ctrl.signal.aborted) throw new Error(t("errorGeneric"));
    if (!res.ok) { var err = new Error((data && data.error) || t("errorGeneric")); err.status = res.status; err.data = data; throw err; }
    return data;
  } catch (e) {
    if (e && e.name === "AbortError") throw new Error(t("errorGeneric"));
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function toast(msg) {
  var old = $(".toast"); if (old) old.remove();
  var el = document.createElement("div"); el.className = "toast"; el.textContent = msg;
  document.body.appendChild(el); setTimeout(function () { el.remove(); }, 3200);
}

/* ---------- PWA: installable app ---------- */
/* Top slide-down install popup (not a banner, not a drawer item).
   Shown ONLY to people who can install and have not installed yet:
   - Android / desktop Chrome etc.: the browser fires beforeinstallprompt.
   - iOS Safari: no prompt event exists — the popup shows the
     Share → "Add to Home Screen" hint instead (never a dead button).
   Already-installed users (standalone mode / appinstalled event) and
   users who dismissed it recently never see it. Dismissal is remembered
   for 7 days in localStorage so it does not nag on every visit.
   The service worker is registered here too — wrapped so a failure can
   never break the app. */
var INSTALL_DISMISS_KEY = "coders-install-dismissed-until";
var INSTALL_DONE_KEY = "coders-installed";
var INSTALL_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
var installDeferredPrompt = null;
var installIosTimer = null;
var installPopupEl = null;
function isIOSDevice() {
  try {
    var ua = navigator.userAgent || "";
    if (/iPad|iPhone|iPod/.test(ua)) return true;
    // iPadOS 13+ reports as Macintosh — touch points give it away.
    return navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  } catch (e) { return false; }
}
function isStandalone() {
  try {
    if (window.navigator.standalone) return true;
    if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) return true;
  } catch (e) {}
  return false;
}
function installDismissedRecently() {
  try {
    var until = parseInt(localStorage.getItem(INSTALL_DISMISS_KEY) || "0", 10);
    return Date.now() < until;
  } catch (e) { return false; }
}
function installMarkDismissed() {
  try { localStorage.setItem(INSTALL_DISMISS_KEY, String(Date.now() + INSTALL_COOLDOWN_MS)); } catch (e) {}
}
function installCanShow() {
  if (isStandalone()) return false;
  try { if (localStorage.getItem(INSTALL_DONE_KEY)) return false; } catch (e) {}
  if (installDismissedRecently()) return false;
  return !!(installDeferredPrompt || isIOSDevice());
}
function hideInstallPopup() {
  if (installPopupEl) { installPopupEl.remove(); installPopupEl = null; }
}
function showInstallPopup() {
  if (installPopupEl || !installCanShow()) return;
  var ios = !installDeferredPrompt && isIOSDevice();
  var el = document.createElement("div");
  el.id = "install-popup";
  el.className = "install-popup";
  el.setAttribute("role", "dialog");
  el.innerHTML =
    '<img class="install-koby" src="' + escAttr(A.mascot || "") + '" alt="Koby">' +
    '<div class="install-text"><div class="install-title">' + esc(t("installApp")) + "</div>" +
    '<div class="install-desc">' + esc(ios ? t("installIosHint") : t("installAppDesc")) + "</div></div>" +
    '<button class="btn-accent install-go" id="install-go">' + esc(ios ? t("installGotIt") : t("installNow")) + "</button>" +
    '<button class="install-close" id="install-close" aria-label="' + escAttr(t("close")) + '">✕</button>';
  document.body.appendChild(el);
  installPopupEl = el;
  var go = $("#install-go", el);
  if (go) go.onclick = function () {
    if (ios) { installMarkDismissed(); hideInstallPopup(); return; }
    triggerInstall();
  };
  var cl = $("#install-close", el);
  if (cl) cl.onclick = function () { installMarkDismissed(); hideInstallPopup(); };
}
function triggerInstall() {
  var p = installDeferredPrompt;
  installDeferredPrompt = null;
  hideInstallPopup();
  installMarkDismissed(); // any prompt outcome counts as "asked" for 7 days
  if (!p) return;
  try {
    var pr = p.prompt();
    if (pr && pr.catch) pr.catch(function () {});
  } catch (e) {}
}
function updateInstallPopup() {
  if (!installCanShow()) { hideInstallPopup(); return; }
  if (installPopupEl) return;
  if (!installDeferredPrompt && isIOSDevice()) {
    // iOS has no prompt event: show once, a beat after the page settles.
    if (!installIosTimer) installIosTimer = setTimeout(function () { installIosTimer = null; showInstallPopup(); }, 2500);
    return;
  }
  showInstallPopup();
}
function registerServiceWorker() {
  try {
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(function () {});
  } catch (e) { /* a failed registration must never break the app */ }
}
/* ---------- Web Push: admin notifications with the site closed ---------- */
/* After sign-in (onboarded), ask once with السماح/رفض. Refusal is
   remembered per user for 14 days; allowing subscribes this device and
   stores the subscription server-side. iOS only supports this from the
   installed home-screen app — elsewhere the prompt simply never shows.
   Settings carries the same toggle for changing one's mind. */
var PUSH_REFUSE_PREFIX = "coders-push-refused-until-";
var PUSH_COOLDOWN_MS = 14 * 24 * 3600000;
var pushPromptEl = null;
var pushCheckedFor = null;
function pushSupported() {
  try {
    return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  } catch (e) { return false; }
}
function pushRefusedRecently() {
  try {
    var until = parseInt(localStorage.getItem(PUSH_REFUSE_PREFIX + (state.user ? state.user.id : "")) || "0", 10);
    return Date.now() < until;
  } catch (e) { return false; }
}
function pushMarkRefused() {
  try { localStorage.setItem(PUSH_REFUSE_PREFIX + (state.user ? state.user.id : ""), String(Date.now() + PUSH_COOLDOWN_MS)); } catch (e) {}
}
function urlBase64ToUint8Array(base64) {
  var pad = "=".repeat((4 - (base64.length % 4)) % 4);
  var b64 = (base64 + pad).replace(/-/g, "+").replace(/_/g, "/");
  var raw = atob(b64);
  var out = new Uint8Array(raw.length);
  for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
async function pushSubscribe() {
  var cfg = await api("/api/push/config");
  if (!cfg.configured || !cfg.publicKey) throw new Error(t("pushNotReady"));
  var reg = await navigator.serviceWorker.ready;
  var sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(cfg.publicKey)
    });
  }
  await api("/api/push/subscribe", { method: "POST", body: sub.toJSON() });
  return sub;
}
async function pushUnsubscribe() {
  try {
    var reg = await navigator.serviceWorker.ready;
    var sub = await reg.pushManager.getSubscription();
    if (sub) {
      await api("/api/push/unsubscribe", { method: "POST", body: { endpoint: sub.endpoint } }).catch(function () {});
      await sub.unsubscribe().catch(function () {});
    }
  } catch (e) {}
}
function hidePushPrompt() { if (pushPromptEl) { pushPromptEl.remove(); pushPromptEl = null; } }
function showPushPrompt() {
  if (pushPromptEl) return;
  var el = document.createElement("div");
  el.id = "push-popup";
  el.className = "install-popup push-popup";
  el.setAttribute("role", "dialog");
  el.innerHTML =
    '<img class="install-koby" src="' + escAttr(A.mascot || "") + '" alt="Koby">' +
    '<div class="install-text"><div class="install-title">' + esc(t("pushPromptTitle")) + '</div>' +
    '<div class="install-desc">' + esc(t("pushPromptDesc")) + "</div></div>" +
    '<button class="btn-accent install-go" id="push-allow">' + esc(t("pushAllow")) + "</button>" +
    '<button class="btn-ghost push-refuse" id="push-refuse">' + esc(t("pushRefuse")) + "</button>";
  document.body.appendChild(el);
  pushPromptEl = el;
  $("#push-refuse", el).onclick = function () { pushMarkRefused(); hidePushPrompt(); };
  $("#push-allow", el).onclick = async function () {
    hidePushPrompt();
    try {
      var perm = await Notification.requestPermission();
      if (perm !== "granted") { pushMarkRefused(); return; }
      await pushSubscribe();
      toast(t("pushEnabled"));
    } catch (e) { toast(e.message || t("errorGeneric")); }
  };
}
async function maybeShowPushPrompt() {
  try {
    if (!state.user || !state.user.onboarded || !pushSupported()) return;
    if (pushCheckedFor === state.user.id) return;
    pushCheckedFor = state.user.id;
    if (Notification.permission === "denied" || pushRefusedRecently()) return;
    var cfg = await api("/api/push/config");
    if (!cfg.configured) return;
    var reg = await navigator.serviceWorker.ready;
    var sub = await reg.pushManager.getSubscription();
    if (sub) {
      // Already subscribed on this device: re-save (covers account
      // switches + rotated endpoints) and never prompt.
      if (Notification.permission === "granted") {
        api("/api/push/subscribe", { method: "POST", body: sub.toJSON() }).catch(function () {});
      }
      return;
    }
    if (Notification.permission === "granted") {
      // Permission already granted (e.g. new device): subscribe quietly.
      pushSubscribe().catch(function () {});
      return;
    }
    setTimeout(showPushPrompt, 1500);
  } catch (e) { /* push is a bonus; never break the app */ }
}
try {
  window.addEventListener("beforeinstallprompt", function (e) {
    try { e.preventDefault(); } catch (err) {}
    installDeferredPrompt = e;
    updateInstallPopup();
  });
  window.addEventListener("appinstalled", function () {
    installDeferredPrompt = null;
    try { localStorage.setItem(INSTALL_DONE_KEY, "1"); } catch (err) {}
    hideInstallPopup();
  });
} catch (e) {}
function fmtTime(iso) {
  try { var d = new Date(iso); var now = Date.now(); var diff = now - d.getTime();
    if (diff < 60000) return "•";
    if (diff < 3600000) return Math.floor(diff / 60000) + "m";
    if (diff < 86400000) return Math.floor(diff / 3600000) + "h";
    return d.toLocaleDateString(state.lang === "ar" ? "ar-EG" : "en-GB", { day: "numeric", month: "short" });
  } catch (e) { return ""; }
}
function fmtDate(iso) { try { return new Date(iso).toLocaleDateString(state.lang === "ar" ? "ar-EG" : "en-GB", { day: "numeric", month: "long", year: "numeric" }); } catch (e) { return ""; } }
function fmtDateTime(iso) { try { return new Date(iso).toLocaleString(state.lang === "ar" ? "ar-EG" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); } catch (e) { return ""; } }
/* Photo privacy: the photo stays visible to everyone. A viewer outside
   the audience sees the real photo with a blue ring + a small lock
   badge at the bottom (they may look, but not open / copy / download).
   The lightbox is gated separately at the call sites. */
var LOCK_SVG = '<svg class="lock-ic" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 1a5 5 0 00-5 5v3H6a2 2 0 00-2 2v8a2 2 0 002 2h12a2 2 0 002-2v-8a2 2 0 00-2-2h-1V6a5 5 0 00-5-5zm-3 8V6a3 3 0 116 0v3H9z"/></svg>';
/* FEATURE SWITCH — pets are LIVE with the real 3D pet (2026-12-11,
   Rafiq approved the demo: «ضيفه للموقع ده حلو»). Mirror of
   PETS_ENABLED in lib/pets.js. Flipping both back to false hides the
   whole feature again without deleting anything. */
var PETS_ENABLED = false;
function avatarHtml(user, cls) {
  var inner;
  /* Verified perk: gold frame ring around a verified user's avatar,
     everywhere the avatar renders (feed, comments, profile, DMs). */
  var vf = user && user.verified ? " avatar-verified" : "";
  if (user && user.avatar) {
    if (user.avatar_visible === false) inner = '<span class="avatar-wrap avatar-protected ' + (cls || "") + '" title="' + escAttr(t("photoLocked")) + '" aria-label="' + escAttr(t("photoLocked")) + '"><img class="avatar' + vf + ' ' + (cls || "") + '" src="' + escAttr(user.avatar) + '" alt="" draggable="false"><span class="avatar-lock-badge">' + LOCK_SVG + "</span></span>";
    else inner = '<img class="avatar' + vf + ' ' + (cls || "") + '" src="' + escAttr(user.avatar) + '" alt="">';
  } else {
    var ch = (user && user.name ? user.name.trim()[0] : "?") || "?";
    inner = '<span class="avatar-fallback' + vf + ' ' + (cls || "") + '">' + esc(ch) + "</span>";
  }
  /* Pet badge: the user's pet sits on the avatar's corner (feed authors
     carry author.pet from the server; profile users carry profile.pet).
     A 24px circle — it never changes the avatar's own size or layout. */
  var pt = PETS_ENABLED && user && user.pet && user.pet.type;
  if (!pt) return inner;
  return '<span class="avatar-with-pet ' + (cls || "") + '">' + inner + '<span class="avatar-pet pet-anim-badge" title="' + escAttr(petName(pt)) + '"><img src="/api/pet/' + escAttr(pt) + '" alt=""></span></span>';
}
/* ---------- pets (الحيوان الأليف) ---------- */
var PET_TYPES = ["cat", "dog", "fox", "turtle", "bear", "robot"];
var PET_NAMES = { cat: "petCat", dog: "petDog", fox: "petFox", turtle: "petTurtle", bear: "petBear", robot: "petRobot" };
function petName(type) { return t(PET_NAMES[type] || "petCat"); }
function petMoodLabel(mood) { return t({ happy: "petMoodHappy", hungry: "petMoodHungry", sad: "petMoodSad", sleepy: "petMoodSleepy" }[mood] || "petMoodIdle"); }
/* ---- real 3D pet (profile card only) ----
   Three.js + the procedural model in /pet3d.js load LAZILY, only when
   a pet card is actually on screen — the feed and every other page
   never pay for WebGL, and the avatar badge stays a plain image.
   Any failure (CDN down, no WebGL, reduced motion) leaves the round
   pet image in the stage as the fallback. One canvas maximum:
   mounting destroys the previous pet, render() destroys on
   navigation, and pet3d.js pauses off-screen / hidden-tab. */
var pet3dController = null;
var pet3dScriptPromise = null;
var pet3dMountSeq = 0;
var pet3dPendingAction = null;
function loadPet3dScript() {
  if (window.CodersPet3D) return Promise.resolve();
  if (!pet3dScriptPromise) {
    pet3dScriptPromise = new Promise(function (resolve, reject) {
      var sc = document.createElement("script");
      sc.src = "/pet3d.js?v=2";
      sc.onload = function () { resolve(); };
      sc.onerror = function () { pet3dScriptPromise = null; reject(new Error("pet3d load failed")); };
      document.head.appendChild(sc);
    });
  }
  return pet3dScriptPromise;
}
function destroyPet3D() {
  pet3dMountSeq++;
  if (pet3dController) { try { pet3dController.destroy(); } catch (e) {} pet3dController = null; }
  if (window.CodersPet3D) { try { window.CodersPet3D.destroyActive(); } catch (e) {} }
}
function mountPet3D(pet) {
  var stage = document.querySelector(".pet-card .pet-3d-stage");
  if (!stage || !pet) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    stage.dataset.pet3d = "fallback";
    return;
  }
  var seq = ++pet3dMountSeq;
  loadPet3dScript().then(function () {
    if (seq !== pet3dMountSeq || !stage.isConnected) return null;
    return window.CodersPet3D.mount(stage, {
      type: pet.type,
      mood: pet.mood || "idle",
      label: petName(pet.type),
      onTap: function () { petSound("play"); petBurst(); }
    });
  }).then(function (controller) {
    if (!controller) return;
    if (seq !== pet3dMountSeq || !stage.isConnected) { controller.destroy(); return; }
    pet3dController = controller;
    /* A feed/play reaction survives the in-place card refresh: the
       fresh mount replays whatever is left of it. */
    if (pet3dPendingAction && Date.now() < pet3dPendingAction.until) controller.react(pet3dPendingAction.kind);
  }).catch(function () {
    /* CDN/WebGL failure: the fallback image stays — never an error. */
    if (stage.isConnected) stage.dataset.pet3d = "fallback";
  });
}
/* Feed/play reaction on the tap itself (before the API returns):
   3D motion + hearts; the sound is fired by the tap handler. */
function petReact(kind) {
  pet3dPendingAction = { kind: kind, until: Date.now() + 2200 };
  if (pet3dController) pet3dController.react(kind);
  petBurst();
}
/* Little hearts/stars that float up on feed/play (tap-only, like the
   sounds; skipped entirely when the device asks for reduced motion). */
function petBurst() {
  try {
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    var fx = document.querySelector(".pet-card .pet-fx");
    if (!fx) return;
    for (var i = 0; i < 7; i++) {
      var s = document.createElement("span");
      s.className = "pet-heart";
      s.textContent = i % 2 ? "★" : "♥";
      s.style.left = (12 + Math.random() * 68) + "%";
      s.style.color = i % 2 ? "#f5b301" : "#f43f5e";
      s.style.animationDelay = (i * 70) + "ms";
      fx.appendChild(s);
      (function (el) { setTimeout(function () { el.remove(); }, 1700); })(s);
    }
  } catch (e) { /* decoration only — never break the action */ }
}
/* Speech: mood first, else a greeting by time of day (morning / afternoon
   / evening / night, from the user's own clock — display only, the
   server never trusts it for stats). */
function petLine(pet) {
  if (!pet) return "";
  if (pet.mood === "hungry") return t("petLineHungry");
  if (pet.mood === "happy") return t("petLineHappy");
  if (pet.mood === "sleepy") return t("petLineSleepy");
  if (pet.mood === "sad") return t("petLineSad");
  var h = new Date().getHours();
  if (h < 12) return t("petHelloMorning");
  if (h < 17) return t("petHelloAfternoon");
  if (h < 22) return t("petHelloEvening");
  return t("petHelloNight");
}
/* Sounds are synthesized with Web Audio and ONLY ever start from a user
   tap (feed / play / pet click) — never on load, never on render, never
   on a timer. Browsers block autoplay anyway, and a pet that sings by
   itself would be rude. The mute preference persists in localStorage. */
var PET_MUTED_KEY = "coders_pet_muted";
function petMuted() { try { return localStorage.getItem(PET_MUTED_KEY) === "1"; } catch (e) { return false; } }
function setPetMuted(m) { try { localStorage.setItem(PET_MUTED_KEY, m ? "1" : "0"); } catch (e) {} }
function petSound(kind) {
  if (petMuted()) return;
  try {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    var ctx = new AC();
    var notes = kind === "eat" ? [[660, 0, .12], [520, .13, .12]]
      : kind === "play" ? [[523, 0, .1], [659, .1, .1], [784, .2, .16]]
      : [[523, 0, .12], [659, .12, .12], [784, .24, .2]];
    notes.forEach(function (n) {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine"; o.frequency.value = n[0];
      g.gain.setValueAtTime(.0001, ctx.currentTime + n[1]);
      g.gain.exponentialRampToValueAtTime(.18, ctx.currentTime + n[1] + .02);
      g.gain.exponentialRampToValueAtTime(.0001, ctx.currentTime + n[1] + n[2]);
      o.connect(g); g.connect(ctx.destination);
      o.start(ctx.currentTime + n[1]); o.stop(ctx.currentTime + n[1] + n[2] + .05);
    });
    setTimeout(function () { try { ctx.close(); } catch (e) {} }, 1200);
  } catch (e) { /* sound is decoration — it must never break the action */ }
}
/* Show the current state.modal without re-rendering the page: layout()
   would re-fetch the feed (a second full load with no since_id, which
   also breaks the cheap-polling contract) and the scroll would jump.
   The pet chooser also CLOSES without a re-render (see closeModal). */
function showModalOnly() {
  var root = $("#app");
  if (!root || $("#modal-back")) return;
  root.insertAdjacentHTML("beforeend", modalHtml());
  bindModal();
}
/* My pet, loaded once per boot (never blocks boot — a pet failure is
   invisible). Users without a pet get the chooser once per session. */
function loadMyPet() {
  if (!PETS_ENABLED || !state.user) return;
  api("/api/pets/me").then(function (d) {
    state.myPet = d.pet || null;
    if (d.pet) { if (state.user) state.user.pet = { type: d.pet.type }; return; }
    if (!state.petChooseDismissed) { state.modal = { type: "petChoose" }; showModalOnly(); }
  }).catch(function () { /* pet is optional — never block boot */ });
}
function openPetChooser() { if (!PETS_ENABLED) return; state.modal = { type: "petChoose" }; showModalOnly(); }
function choosePet(type) {
  api("/api/pets/choose", { method: "POST", body: { type: type } }).then(function (d) {
    state.myPet = d.pet;
    if (state.user) state.user.pet = { type: d.pet.type };
    /* Close + refresh in place only: no full page re-render, scroll stays. */
    state.modal = null;
    var back = $("#modal-back"); if (back) back.remove();
    $$(".avatar-pet img").forEach(function (img) { img.src = "/api/pet/" + d.pet.type; });
    refreshPetSettings();
    if (state.view === "profile" && state.user && (!state.viewParam || state.viewParam === state.user.handle)) {
      refreshPetCard(d.pet, state.user.handle, true);
    }
    toast(t("saved"));
  }).catch(function (e) { toast(e.message); });
}
function petSettingsHtml() {
  var pet = state.myPet;
  if (!pet) return '<p class="muted small">' + esc(t("petNoPet")) + '</p>' +
    '<button class="btn-ghost" id="pet-settings-change">' + esc(t("petChooseFirst")) + '</button>';
  return '<div style="display:flex;gap:10px;align-items:center"><img class="pet-anim-badge" src="' + escAttr(pet.image || ("/api/pet/" + pet.type)) + '" alt="" style="width:56px;height:56px;border-radius:50%;object-fit:cover">' +
    '<div><b>' + esc(petName(pet.type)) + '</b> <span class="muted small">' + esc(t("petLevel")) + ' ' + pet.level + ' • ' + esc(petMoodLabel(pet.mood)) + '</span></div></div>' +
    (pet.hidden ? '<div class="muted small" style="margin-top:6px">' + esc(t("petHiddenNote")) + '</div>' : '') +
    '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap"><button class="btn-ghost" id="pet-settings-change">' + esc(t("petChange")) + '</button>' +
    '<button class="btn-ghost" id="pet-settings-visibility">' + esc(t(pet.hidden ? "petShow" : "petHide")) + '</button></div>';
}
function petStatBar(label, value) {
  return '<div class="pet-stat"><div class="lbl"><span>' + esc(label) + '</span><span>' + value + '%</span></div>' +
    '<div class="pet-bar' + (value < 25 ? " low" : "") + '"><i style="width:' + value + '%"></i></div></div>';
}
function petCardHtml(pet, owner, isOwner) {
  if (!pet) {
    if (!isOwner) return "";
    return '<div class="pet-card"><div class="pet-card-top"><div class="pet-bubble">' + esc(t("petNoPet")) + '</div></div>' +
      '<div class="pet-actions"><button class="btn-accent" id="pet-choose-first">' + esc(t("petChooseFirst")) + '</button></div></div>';
  }
  var title = pet.title ? (pet.title[state.lang] || pet.title.ar || "") : "";
  var nextLevelXp = pet.level * 100;
  var xpInLevel = (pet.xp || 0) - (pet.level - 1) * 100;
  var html = '<div class="pet-card"><div class="pet-stage pet-3d-stage" data-pet-type="' + escAttr(pet.type) + '" data-mood="' + escAttr(pet.mood || "idle") + '">' +
    '<img class="pet-3d-fallback" src="' + escAttr(pet.image || ("/api/pet/" + pet.type)) + '" alt="">' +
    '<span class="pet-fx" aria-hidden="true"></span></div>' +
    '<div class="pet-bubble">' + esc(petLine(pet)) + '</div>' +
    (isOwner && pet.hidden ? '<div class="muted small" style="margin-top:8px">' + esc(t("petHiddenNote")) + '</div>' : '') +
    '<div style="margin-top:10px"><b>' + esc(petName(pet.type)) + '</b>' +
    (title ? '<span class="pet-title-badge">' + esc(title) + '</span>' : "") +
    ' <span class="muted small">' + esc(t("petLevel")) + ' ' + pet.level + ' • ' + esc(petMoodLabel(pet.mood)) + '</span></div>' +
    '<div class="pet-stat"><div class="lbl"><span>' + esc(t("petXp")) + '</span><span>' + xpInLevel + '/' + (nextLevelXp - (pet.level - 1) * 100) + '</span></div>' +
    '<div class="pet-bar"><i style="width:' + Math.min(100, Math.round((xpInLevel / 100) * 100)) + '%"></i></div></div>' +
    petStatBar(t("petHunger"), pet.hunger) + petStatBar(t("petHappiness"), pet.happiness) + petStatBar(t("petEnergy"), pet.energy) +
    '<div class="pet-actions">';
  if (isOwner) {
    html += '<button class="btn-accent" id="pet-feed">' + esc(t("petFeed")) + '</button>' +
      '<button class="btn-ghost" id="pet-play">' + esc(t("petPlay")) + '</button>' +
      '<button class="btn-ghost" id="pet-mute">' + esc(petMuted() ? t("petUnmute") : t("petMute")) + '</button>' +
      '<button class="btn-ghost" id="pet-change">' + esc(t("petChange")) + '</button>' +
      '<button class="btn-ghost" id="pet-visibility">' + esc(t(pet.hidden ? "petShow" : "petHide")) + '</button>';
  } else {
    html += '<button class="btn-accent" id="pet-feed-other">' + esc(t("petFeedOther")) + '</button>';
  }
  html += '</div>';
  if (isOwner) html += '<div id="pet-feed-log" style="margin-top:12px"><div class="muted small">' + esc(t("petFeedLog")) + '</div></div>';
  return html + '</div>';
}
/* Refresh ONLY the pet card in place (feed/play/hide/choose): the page
   is never re-rendered, so the scroll position stays where it was. */
function refreshPetCard(pet, handle, isOwner) {
  var card = document.querySelector(".pet-card");
  if (!card) return;
  destroyPet3D();
  card.outerHTML = petCardHtml(pet, { handle: handle }, isOwner);
  bindPetCard(handle, isOwner, pet);
}
function refreshPetSettings() {
  var box = $("#pet-settings");
  if (!box) return;
  box.innerHTML = petSettingsHtml();
  if (PETS_ENABLED) bindPetSettings();
  var pushOn = $("#set-push-on"), pushOff = $("#set-push-off");
  if (pushOn) pushOn.onclick = async function () {
    if (!pushSupported()) { toast(t("pushUnsupported")); return; }
    try {
      var perm = await Notification.requestPermission();
      if (perm !== "granted") { toast(t("pushDenied")); return; }
      await pushSubscribe();
      toast(t("pushEnabled"));
    } catch (e) { toast(e.message || t("errorGeneric")); }
  };
  if (pushOff) pushOff.onclick = async function () { await pushUnsubscribe(); pushMarkRefused(); toast(t("pushDisabled")); };
  var remOn = $("#set-reminder-on"), remOff = $("#set-reminder-off");
  function setReminder(enabled) {
    api("/api/email/reminders", { method: "POST", body: { enabled: enabled } }).then(function (d) {
      if (state.user) state.user.reminder_email_opt_out = !d.reminderEmails;
      if (remOn) remOn.classList.toggle("on", d.reminderEmails);
      if (remOff) remOff.classList.toggle("on", !d.reminderEmails);
      toast(t("saved"));
    }).catch(function (e) { toast(e.message); });
  }
  if (remOn) remOn.onclick = function () { setReminder(true); };
  if (remOff) remOff.onclick = function () { setReminder(false); };
}
function bindPetSettings() {
  var ch = $("#pet-settings-change"); if (ch) ch.onclick = function () { openPetChooser(); };
  var vis = $("#pet-settings-visibility"); if (vis) vis.onclick = function () { togglePetVisibility(); };
}
function togglePetVisibility() {
  if (!state.myPet) return;
  api("/api/pets/visibility", { method: "POST", body: { hidden: !state.myPet.hidden } }).then(function (dd) {
    state.myPet = dd.pet;
    toast(t(dd.pet.hidden ? "petNowHidden" : "petNowShown"));
    if (state.user) refreshPetCard(dd.pet, state.user.handle, true);
    refreshPetSettings();
  }).catch(function (e) { toast(e.message); });
}
/* Pet card actions. Sound + motion fire on the tap itself (never on
   render); every update swaps only the card, never the whole page. */
function bindPetCard(handle, isOwner, pet) {
  if (isOwner && pet) state.myPet = pet;
  if (pet) mountPet3D(pet);
  var chooseBtn = $("#pet-choose-first"); if (chooseBtn) chooseBtn.onclick = function () { openPetChooser(); };
  var feedBtn = $("#pet-feed"); if (feedBtn) feedBtn.onclick = function () { petSound("eat"); petReact("eat"); api("/api/pets/feed", { method: "POST" }).then(function (dd) { state.myPet = dd.pet; toast(t("petFed")); refreshPetCard(dd.pet, handle, true); }).catch(function (e) { toast(e.status === 429 ? t("petCooldown") : e.message); }); };
  var playBtn = $("#pet-play"); if (playBtn) playBtn.onclick = function () { petSound("play"); petReact("play"); api("/api/pets/play", { method: "POST" }).then(function (dd) { state.myPet = dd.pet; toast(t("petPlayed")); refreshPetCard(dd.pet, handle, true); }).catch(function (e) { toast(e.status === 429 ? t("petCooldown") : e.message); }); };
  var muteBtn = $("#pet-mute"); if (muteBtn) muteBtn.onclick = function () { setPetMuted(!petMuted()); muteBtn.textContent = t(petMuted() ? "petUnmute" : "petMute"); };
  var changeBtn = $("#pet-change"); if (changeBtn) changeBtn.onclick = function () { openPetChooser(); };
  var visBtn = $("#pet-visibility"); if (visBtn) visBtn.onclick = function () { togglePetVisibility(); };
  var feedOtherBtn = $("#pet-feed-other"); if (feedOtherBtn) feedOtherBtn.onclick = function () { petSound("eat"); petReact("eat"); api("/api/pets/" + encodeURIComponent(handle) + "/feed", { method: "POST" }).then(function (dd) { toast(t("petFedOther")); refreshPetCard(dd.pet, handle, false); }).catch(function (e) { toast(e.status === 429 ? t("petCooldown") : e.message); }); };
  /* Feed log (owner only): who fed my pet, newest first. A failure
     hides quietly — the log is a bonus, not the profile. */
  var pflog = $("#pet-feed-log");
  if (pflog && isOwner && pet) {
    api("/api/pets/" + encodeURIComponent(handle) + "/feed-log").then(function (ld) {
      var box = $("#pet-feed-log"); if (!box) return;
      var rows = ld.feeds || [];
      box.innerHTML = '<div class="muted small" style="margin-bottom:4px">' + esc(t("petFeedLog")) + '</div>' +
        (rows.length ? rows.map(function (f) { return '<div class="pet-feed-row"><b>' + esc(f.feeder.name || ("@" + (f.feeder.handle || "?"))) + '</b><span class="muted">' + esc(t("petFedBy")) + '</span><span class="muted small">' + fmtTime(f.created_at) + '</span></div>'; }).join("") : '<p class="muted small">' + esc(t("petFeedLogEmpty")) + '</p>');
    }).catch(function () {});
  }
}
/* X-style verified badge (blue check) next to a verified user's name.
   Shown everywhere a name renders — posts, comments, profile, people,
   search, suggestions, drawer and sidebar — whenever the user object
   carries verified:true (the API already returns it on every author).
   Tapping it (or hovering on desktop) shows a small tooltip explaining
   the verification — it never navigates; the global handlers below stop
   the click before any surrounding profile link can act on it. */
function verifiedBadge(u) {
  if (!u || !u.verified) return "";
  return '<span class="v-badge" role="button" tabindex="0" aria-label="' + escAttr(t("verified")) + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M22.25 12c0-1.43-.88-2.67-2.19-3.34.46-1.39.2-2.9-.81-3.91s-2.52-1.27-3.91-.81c-.66-1.31-1.91-2.19-3.34-2.19s-2.67.88-3.33 2.19c-1.4-.46-2.91-.2-3.92.81s-1.26 2.52-.8 3.91c-1.31.67-2.2 1.91-2.2 3.34s.89 2.67 2.2 3.34c-.46 1.39-.2 2.9.81 3.91s2.52 1.26 3.91.81c.67 1.31 1.91 2.19 3.34 2.19s2.68-.88 3.34-2.19c1.39.45 2.9.2 3.91-.81s1.27-2.52.81-3.91c1.31-.67 2.19-1.91-2.19-3.34zm-11.71 4.2L6.8 12.46l1.41-1.42 2.26 2.26 4.8-4.8 1.41 1.42-6.14 6.28z"/></svg></span>';
}
/* Distinctive gold chip next to a verified name (comments, DMs,
   profile) — on top of the blue check. */
function verifiedChip(u) {
  if (!u || !u.verified) return "";
  return '<span class="v-chip">' + esc(t("verifiedChip")) + "</span>";
}
/* Shiny verified like: NOT a separate element. It is the same like
   button — when at least one verified user liked the post/comment,
   the button itself turns gold with a moving shine (class .v-shine)
   and keeps the single total count. data-vlike on the button tracks
   how many verified likes there are, only to know when to switch
   the shine on/off optimistically. */
function verifiedShineAttrs(n) {
  return ' data-vlike="' + (n || 0) + '"' + (n ? ' title="' + escAttr(t("verifiedLike")) + '"' : "");
}
function verifiedShineClass(n) { return n ? " v-shine" : ""; }
/* Optimistic shine update for a verified viewer's own tap: delta +1
   when their like turns on, -1 when it turns off. Toggles the shine
   on the same button in place, so the tap stays instant. */
function bumpVerifiedLike(btn, delta) {
  if (!btn || !delta || !(state.user && state.user.verified)) return;
  var cur = parseInt(btn.getAttribute("data-vlike"), 10) || 0;
  var next = Math.max(0, cur + delta);
  btn.setAttribute("data-vlike", String(next));
  btn.classList.toggle("v-shine", next > 0);
  if (next > 0) btn.setAttribute("title", t("verifiedLike"));
  else btn.removeAttribute("title");
}
function verifiedLikeDelta(cur, nextKind) {
  return (nextKind === "like" ? 1 : 0) - (cur === "like" ? 1 : 0);
}
/* Gold badge for verified COMPANIES (X organizations style) — a separate
   badge from the blue user check: it only renders when the company object
   carries verified:true, and never for users. */
function goldBadge(c) {
  if (!c || !c.verified) return "";
  return '<svg class="g-badge" viewBox="0 0 24 24" aria-label="' + escAttr(t("companyVerified")) + '" title="' + escAttr(t("companyVerified")) + '"><path fill="currentColor" d="M22.25 12c0-1.43-.88-2.67-2.19-3.34.46-1.39.2-2.9-.81-3.91s-2.52-1.27-3.91-.81c-.66-1.31-1.91-2.19-3.34-2.19s-2.67.88-3.33 2.19c-1.4-.46-2.91-.2-3.92.81s-1.26 2.52-.8 3.91c-1.31.67-2.2 1.91-2.2 3.34s.89 2.67 2.2 3.34c-.46 1.39-.2 2.9.81 3.91s2.52 1.26 3.91.81c.67 1.31 1.91 2.19 3.34 2.19s2.68-.88 3.34-2.19c1.39.45 2.9.2 3.91-.81s1.27-2.52.81-3.91c1.31-.67 2.19-1.91 2.19-3.34zm-11.71 4.2L6.8 12.46l1.41-1.42 2.26 2.26 4.8-4.8 1.41 1.42-6.14 6.28z"/></svg>';
}
/* Company logo (served as a URL, like avatars) with the same
   initial-letter fallback when the company has no logo. */
function companyLogoHtml(c, cls) {
  if (c && c.logo) return '<img class="company-logo ' + (cls || "") + '" src="' + escAttr(c.logo) + '" alt="">';
  var ch = (c && c.name ? c.name.trim()[0] : "?") || "?";
  return '<span class="company-logo-fallback ' + (cls || "") + '">' + esc(ch) + "</span>";
}
function companySizeLabel(s) {
  return { "1-10": t("size1_10"), "11-50": t("size11_50"), "51-200": t("size51_200"), "201-1000": t("size201_1000"), "1000+": t("size1000p") }[s] || s || "";
}
function linkify(text) {
  var e = esc(text);
  e = e.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  e = e.replace(/#([\p{L}\p{N}_]+)/gu, '<a href="#/search?q=%23$1">#$1</a>');
  e = e.replace(/@([a-z0-9_]{3,24})/g, '<a href="#/profile/$1">@$1</a>');
  /* Custom Koby emoji: ":koby: " typed (or inserted from the picker)
     renders as a small inline robot image, in posts and comments alike. */
  if (e.indexOf(":koby:") !== -1) e = e.split(":koby:").join('<img class="inline-emoji" src="' + escAttr(A.kobyEmoji || "") + '" alt="Koby">');
  return e;
}
function compressImage(file) {
  return new Promise(function (resolve, reject) {
    var img = new Image();
    var url = URL.createObjectURL(file);
    img.onload = function () {
      var w = img.naturalWidth, h = img.naturalHeight, max = 1200;
      if (w > max || h > max) { var r = Math.min(max / w, max / h); w = Math.round(w * r); h = Math.round(h * r); }
      var c = document.createElement("canvas"); c.width = w; c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      var out = c.toDataURL("image/jpeg", 0.8);
      if (out.length > 2 * 1024 * 1024) out = c.toDataURL("image/jpeg", 0.6);
      resolve(out);
    };
    img.onerror = function () { URL.revokeObjectURL(url); reject(new Error(t("errorGeneric"))); };
    img.src = url;
  });
}
function fileToDataURI(file) { return compressImage(file); }
/* Crop math shared by both editors: the image is drawn at cover-fit
   scale (shorter side fills the preview) times the user's zoom, centered,
   then shifted by (ox, oy). cropRect maps the visible preview back to a
   source rectangle for the canvas crop. The avatar editor uses a square
   preview (d x d); the cover editor a wide one (3:1). */
function cropRect(imgW, imgH, pw, ph, zoom, ox, oy) {
  var b = Math.max(pw / imgW, ph / imgH);
  var s = b * zoom;
  var dw = imgW * s, dh = imgH * s;
  var left = (pw - dw) / 2 + ox, top = (ph - dh) / 2 + oy;
  var sx = -left / s, sy = -top / s, sw = pw / s, sh = ph / s;
  if (sx < 0) sx = 0;
  if (sy < 0) sy = 0;
  if (sx + sw > imgW) sw = imgW - sx;
  if (sy + sh > imgH) sh = imgH - sy;
  if (sw < 1) sw = 1;
  if (sh < 1) sh = 1;
  return { sx: sx, sy: sy, sw: sw, sh: sh };
}
function avatarCropRect(imgW, imgH, d, zoom, ox, oy) {
  var r = cropRect(imgW, imgH, d, d, zoom, ox, oy);
  return { sx: r.sx, sy: r.sy, sw: r.sw };
}
function coverCropRect(imgW, imgH, pw, ph, zoom, ox, oy) {
  return cropRect(imgW, imgH, pw, ph, zoom, ox, oy);
}
/* Clamp the editor offset so the image always covers the preview. */
function clampCropOffset(m, pw, ph) {
  var b = Math.max(pw / m.imgW, ph / m.imgH);
  var dw = m.imgW * b * m.zoom, dh = m.imgH * b * m.zoom;
  var mx = Math.max(0, (dw - pw) / 2), my = Math.max(0, (dh - ph) / 2);
  return { ox: Math.max(-mx, Math.min(mx, m.ox || 0)), oy: Math.max(-my, Math.min(my, m.oy || 0)) };
}
function clampAvcOffset(m, d) {
  return clampCropOffset(m, d, d);
}
function cropAvatarDataUri(imgEl, rect, outSize) {
  try {
    var c = document.createElement("canvas"), s = outSize || 512;
    c.width = s; c.height = s;
    var ctx = c.getContext("2d"); if (!ctx) return null;
    ctx.drawImage(imgEl, rect.sx, rect.sy, rect.sw, rect.sw, 0, 0, s, s);
    var out = c.toDataURL("image/jpeg", 0.85);
    if (out.length > 2 * 1024 * 1024) out = c.toDataURL("image/jpeg", 0.6);
    return out;
  } catch (e) { return null; }
}
/* Cover crop: same pattern, wide 3:1 output (1200x400) matching the
   profile cover's display aspect ratio. */
function cropCoverDataUri(imgEl, rect, outW, outH) {
  try {
    var c = document.createElement("canvas"), w = outW || 1200, h = outH || 400;
    c.width = w; c.height = h;
    var ctx = c.getContext("2d"); if (!ctx) return null;
    ctx.drawImage(imgEl, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, w, h);
    var out = c.toDataURL("image/jpeg", 0.85);
    if (out.length > 2 * 1024 * 1024) out = c.toDataURL("image/jpeg", 0.6);
    return out;
  } catch (e) { return null; }
}
/* Close any modal; a crop editor's object URL is revoked here so a
   discarded pick never leaks a blob URL. */
function closeModal() {
  var m = state.modal;
  if (m && (m.type === "avatarCrop" || m.type === "coverCrop") && m.imgUrl) { try { URL.revokeObjectURL(m.imgUrl); } catch (e) {} }
  state.modal = null;
  /* The pet chooser was injected without a render (showModalOnly), so it
     also closes by just removing its node — no page refresh, no scroll
     jump. Every other modal keeps the normal re-render close. */
  if (m && m.type === "petChoose") { var back = $("#modal-back"); if (back) back.remove(); return; }
  render();
}
function openAvatarCropEditor(imgUrl, imgW, imgH) {
  state.modal = { type: "avatarCrop", imgUrl: imgUrl, imgW: imgW, imgH: imgH, zoom: 1, ox: 0, oy: 0 };
  render();
}
function openAvatarCrop(file) {
  var url = URL.createObjectURL(file);
  var img = new Image();
  img.onload = function () {
    if (!img.naturalWidth || !img.naturalHeight) { try { URL.revokeObjectURL(url); } catch (e) {} toast(t("errorGeneric")); return; }
    openAvatarCropEditor(url, img.naturalWidth, img.naturalHeight);
  };
  img.onerror = function () { try { URL.revokeObjectURL(url); } catch (e) {} toast(t("errorGeneric")); };
  img.src = url;
}
function openCoverCropEditor(imgUrl, imgW, imgH) {
  state.modal = { type: "coverCrop", imgUrl: imgUrl, imgW: imgW, imgH: imgH, zoom: 1, ox: 0, oy: 0 };
  render();
}
function openCoverCrop(file) {
  var url = URL.createObjectURL(file);
  var img = new Image();
  img.onload = function () {
    if (!img.naturalWidth || !img.naturalHeight) { try { URL.revokeObjectURL(url); } catch (e) {} toast(t("errorGeneric")); return; }
    openCoverCropEditor(url, img.naturalWidth, img.naturalHeight);
  };
  img.onerror = function () { try { URL.revokeObjectURL(url); } catch (e) {} toast(t("errorGeneric")); };
  img.src = url;
}
/* Test seams (used by test/test-avatar.js and test/test-cover.js in
   jsdom; harmless in prod). */
window.CODERS_TEST = { avatarCropRect: avatarCropRect, openAvatarCropEditor: openAvatarCropEditor, coverCropRect: coverCropRect, openCoverCropEditor: openCoverCropEditor, go: go };
async function handleImageFiles(files, current, max) {
  var list = current.slice();
  for (var i = 0; i < files.length; i++) {
    if (list.length >= max) { toast(t("errImages4")); break; }
    if (!files[i].type || files[i].type.indexOf("image/") !== 0) continue;
    /* GIF passthrough (post images only): the canvas in compressImage
       draws just the first frame and re-exports JPEG, which would kill
       the animation. A GIF is read as-is instead — the server already
       allows image/gif and serves the stored bytes unchanged, so it
       animates in the feed. Size is checked on the raw file (the server
       cap is 2MB of decoded bytes). Avatars/covers/logos still go
       through compressImage and stay static JPEGs. */
    if (files[i].type === "image/gif") {
      if (files[i].size > 2 * 1024 * 1024) { toast(t("errTooLarge")); continue; }
      try {
        var guri = await new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = function () { rej(new Error("read")); }; r.readAsDataURL(files[i]); });
        list.push(guri);
      } catch (e) { toast(t("errorGeneric")); }
      continue;
    }
    try { var uri = await compressImage(files[i]); if (uri.length > 2 * 1024 * 1024) { toast(t("errTooLarge")); continue; } list.push(uri); }
    catch (e) { toast(t("errorGeneric")); }
  }
  return list;
}
var ICONS = {
  home: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3l9 8h-3v9h-5v-6h-2v6H6v-9H3z"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 3h12v18l-6-4-6 4z"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  users: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16 11a4 4 0 10-4-4 4 4 0 004 4zm-8 0a4 4 0 10-4-4 4 4 0 004 4zm0 2c-2.7 0-8 1.3-8 4v3h10v-3c0-.6.1-1.1.4-1.6A11 11 0 008 13zm8 0c-.3 0-.6 0-1 .1 1.2.8 2 2 2 3.9v3h7v-3c0-2.7-5.3-4-8-4z"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 12a5 5 0 10-5-5 5 5 0 005 5zm0 2c-3.3 0-10 1.7-10 5v3h20v-3c0-3.3-6.7-5-10-5z"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19.4 13a7.5 7.5 0 000-2l2-1.5-2-3.4-2.4 1a7.6 7.6 0 00-1.7-1L14.9 3h-4l-.4 2.6a7.6 7.6 0 00-1.7 1l-2.4-1-2 3.4L6.4 11a7.5 7.5 0 000 2l-2 1.5 2 3.4 2.4-1a7.6 7.6 0 001.7 1l.4 2.6h4l.4-2.6a7.6 7.6 0 001.7-1l2.4 1 2-3.4zM12.9 15a3 3 0 11-3-3 3 3 0 013 3z"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l8 3v6c0 5-3.5 9.3-8 11-4.5-1.7-8-6-8-11V5z"/></svg>',
  logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/></svg>',
  pen: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.2V21h3.8L17.9 9.9l-3.8-3.8L3 17.2zM20.7 7a1 1 0 000-1.4l-2.3-2.3a1 1 0 00-1.4 0l-1.8 1.8 3.8 3.8L20.7 7z"/></svg>',
  comment: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 11.5a8.5 8.5 0 01-8.5 8.5c-1.5 0-3-.4-4.2-1L3 20l1-5.3A8.5 8.5 0 1121 11.5z"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
  repost: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 014-4h14M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 01-4 4H3"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 12v7a1 1 0 001 1h14a1 1 0 001-1v-7M12 3v13M7 8l5-5 5 5"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
  flag: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 21V4M5 4h13l-2.5 4L18 12H5"/></svg>',
  image: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>',
  gif: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><text x="12" y="15" text-anchor="middle" font-size="8" fill="currentColor" stroke="none">GIF</text></svg>',
  pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 21s-7-5.5-7-11a7 7 0 0114 0c0 5.5-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3z"/></svg>',
  poll: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 20V10h3v10H4zm6.5 0V4h3v16h-3zM17 20v-7h3v7h-3z"/></svg>',
  smile: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5s1.2 1.8 3.5 1.8 3.5-1.8 3.5-1.8"/><circle cx="9" cy="9.5" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="9.5" r="1" fill="currentColor" stroke="none"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 012-2h10"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 22a2.5 2.5 0 002.5-2.5h-5A2.5 2.5 0 0012 22zm7-5v-6a7 7 0 00-5-6.7V4a2 2 0 10-4 0v.3A7 7 0 005 11v6l-2 2v1h18v-1l-2-2z"/></svg>',
  megaphone: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M18 11v2h4v-2h-4zm-2 6.61c.96.71 2.21 1.65 3.2 2.39.4-.53.8-1.07 1.2-1.6-.99-.74-2.24-1.68-3.2-2.4-.4.54-.8 1.08-1.2 1.61zM20.4 5.6c-.4-.53-.8-1.07-1.2-1.6-.99.74-2.24-1.68-3.2 2.4.4.53.8 1.07 1.2 1.6.96-.72 2.21-1.65 3.2-2.4zM4 9c-1.1 0-2 .9-2 2v2c0 1.1.9 2 2 2h1v4h2v-4h1l5 3V6L8 9H4z"/></svg>',
  compass: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M16 8l-2.5 5.5L8 16l2.5-5.5z"/></svg>',
  grid: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/></svg>',
  briefcase: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9 6V4a2 2 0 012-2h2a2 2 0 012 2v2h5a1 1 0 011 1v11a2 2 0 01-2 2H5a2 2 0 01-2-2V7a1 1 0 011-1h5zm2 0h2V4h-2v2z"/></svg>',
  building: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 21h18v-2h-2V5a2 2 0 00-2-2H7a2 2 0 00-2 2v14H3v2zm4-16h2v2H7V5zm4 0h2v2h-2V5zm4 0h2v2h-2V5zM7 9h2v2H7V9zm4 0h2v2h-2V9zm4 0h2v2h-2V9zM7 13h2v2H7v-2zm4 0h2v2h-2v-2zm4 0h2v2h-2v-2z"/></svg>',
  wrench: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M22.7 19l-9.1-9.1c.9-2.3.4-5-1.5-6.9-2-2-5-2.4-7.4-1.3L9 6 6 9 1.6 4.7C.4 7.1.9 10.1 2.9 12.1c1.9 1.9 4.6 2.4 6.9 1.5l9.1 9.1c.4.4 1 .4 1.4 0l2.3-2.3c.5-.4.5-1.1.1-1.4z"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6M9 13h6M9 17h6"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4 20V10h3v10H4zm6.5 0V4h3v16h-3zM17 20v-7h3v7h-3z"/></svg>',
  video: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="6" width="13" height="12" rx="3"/><path d="M15 10l7-3.5v11L15 14"/></svg>',
  thumb: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M2 21h3V9H2v12zm19-11c0-1.1-.9-2-2-2h-6.3l1-4.6c.1-.5-.1-1-.4-1.4L12.6 1 6.6 7c-.4.4-.6.9-.6 1.5V19c0 1.1.9 2 2 2h9c.8 0 1.5-.5 1.8-1.2l2-6c.1-.3.2-.6.2-.8v-3z"/></svg>',
  bolt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M18.9 2H22l-6.8 7.8L23.3 22h-6.3l-4.9-6.4L6.4 22H3.3l7.3-8.3L1 2h6.5l4.4 5.9L18.9 2zm-1.1 18h1.7L7.1 3.9H5.3L17.8 20z"/></svg>'
};
function brandIcon(platform) {
  var paths = {
    github: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 00-3.2 19.5c.5.1.7-.2.7-.5v-1.7c-2.8.6-3.4-1.4-3.4-1.4-.5-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.6 2.4 1.1 3 .9.1-.7.4-1.1.6-1.4-2.2-.3-4.6-1.1-4.6-5 0-1.1.4-2 1-2.7-.1-.2-.4-1.3.1-2.6 0 0 .8-.3 2.7 1a9.4 9.4 0 015 0c1.9-1.3 2.7-1 2.7-1 .5 1.3.2 2.4.1 2.6.6.7 1 1.6 1 2.7 0 3.9-2.4 4.7-4.6 5 .4.3.7.9.7 1.9v2.8c0 .3.2.6.7.5A10 10 0 0012 2z"/></svg>',
    x: ICONS.x,
    linkedin: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4.98 3.5a2.5 2.5 0 11-.02 5 2.5 2.5 0 01.02-5zM3 9h4v12H3zM9 9h3.8v1.7h.1c.5-1 1.8-2 3.7-2 4 0 4.7 2.6 4.7 6V21h-4v-5.5c0-1.3 0-3-1.9-3s-2.2 1.4-2.2 2.9V21H9z"/></svg>',
    youtube: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M23 7.2s-.2-1.6-.9-2.3c-.9-.9-1.9-.9-2.4-1C16.6 3.6 12 3.6 12 3.6s-4.6 0-7.7.3c-.5.1-1.5.1-2.4 1-.7.7-.9 2.3-.9 2.3S.8 9.1.8 11v1.8c0 1.9.2 3.8.2 3.8s.2 1.6.9 2.3c.9.9 2 .9 2.6 1 1.9.2 7.5.3 7.5.3s4.6 0 7.7-.4c.5-.1 1.5-.1 2.4-1 .7-.7.9-2.3.9-2.3s.2-1.9.2-3.8V11c0-1.9-.2-3.8-.2-3.8zM9.7 15V8.4l6.2 3.3L9.7 15z"/></svg>',
    instagram: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2.5" y="2.5" width="19" height="19" rx="5"/><circle cx="12" cy="12" r="4.5"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg>',
    facebook: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M22 12a10 10 0 10-11.6 9.9v-7H7.9V12h2.5V9.8c0-2.5 1.5-3.9 3.8-3.9 1.1 0 2.2.2 2.2.2v2.5h-1.3c-1.2 0-1.6.8-1.6 1.6V12h2.8l-.4 2.9h-2.4v7A10 10 0 0022 12z"/></svg>',
    telegram: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M21.9 4.6L18.8 19c-.2 1-.8 1.2-1.7.8l-4.6-3.4-2.2 2.1c-.2.2-.4.4-.9.4l.3-4.6L18 6.9c.4-.3-.1-.5-.6-.2L7.2 13.2 2.7 11.8c-1-.3-1-1 .2-1.4l17.6-6.8c.8-.3 1.5.2 1.4 1z"/></svg>',
    whatsapp: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 00-8.6 15L2 22l5.2-1.4A10 10 0 1012 2zm5.4 14.1c-.2.6-1.2 1.2-1.7 1.2-.5.1-1 .2-3.3-.7-2.8-1.1-4.6-4-4.7-4.2-.1-.2-1.1-1.5-1.1-2.9s.7-2 1-2.3c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.4 0 .6l-.4.6-.5.5c-.2.2-.3.4-.1.7.2.3.9 1.5 2 2.4 1.4 1.2 2.5 1.6 2.9 1.8.3.2.5.1.7-.1l1-1.2c.2-.3.4-.2.7-.1l2 1c.3.1.5.2.6.4 0 .1 0 .6-.2 1.2z"/></svg>',
    email: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M2 7l10 6L22 7"/></svg>',
    website: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3z"/></svg>'
  };
  return paths[platform] || paths.website;
}
var LINK_PLATFORMS = ["github", "x", "linkedin", "youtube", "instagram", "facebook", "telegram", "whatsapp", "email", "website"];
/* Photo-privacy audience options (Settings): public · followers ·
   following · private. Labels come from i18n (visPublic etc.). */
var PHOTO_VIS_OPTIONS = [["public", "visPublic"], ["followers", "visFollowers"], ["following", "visFollowing"], ["private", "visPrivate"]];
var INTEREST_GROUPS = [
  { key: "gProgramming", items: ["web", "mobile", "backend", "ai", "games", "security", "devops", "open-source"] },
  { key: "gDesign", items: ["ui-ux", "graphic", "branding", "motion", "3d"] },
  { key: "gPhoto", items: ["photography", "videography", "photo-editing"] }
];
var REACTIONS = [
  { kind: "like", img: "reactionLike", label: "rLike", anim: "anim-like" },
  { kind: "love", img: "reactionLove", label: "rLove", anim: "anim-love" },
  { kind: "laugh", img: "reactionLaughing", label: "rLaugh", anim: "anim-laugh" },
  { kind: "wow", img: "reactionWow", label: "rWow", anim: "anim-wow" },
  { kind: "sad", img: "reactionSad", label: "rSad", anim: "anim-sad" },
  { kind: "care", img: "reactionCare", label: "rCare", anim: "anim-care" },
  { kind: "angry", img: "reactionAngry", label: "rAngry", anim: "anim-angry" }
];
function reactionMeta(kind) { for (var i = 0; i < REACTIONS.length; i++) if (REACTIONS[i].kind === kind) return REACTIONS[i]; return null; }
/* Short "pop" when a reaction is picked (tap-like or picker choice).
   Synthesized with the Web Audio API — no audio file to ship. A sine
   blip that drops in pitch with a fast gain envelope; wrapped in
   try/catch so a missing/suspended AudioContext never breaks the tap. */
var _popCtx = null;
function playPopSound() {
  try {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    _popCtx = _popCtx || new AC();
    if (_popCtx.state === "suspended") _popCtx.resume();
    var t0 = _popCtx.currentTime;
    var o = _popCtx.createOscillator();
    var g = _popCtx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(620, t0);
    o.frequency.exponentialRampToValueAtTime(180, t0 + 0.09);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.22, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.12);
    o.connect(g); g.connect(_popCtx.destination);
    o.start(t0); o.stop(t0 + 0.13);
  } catch (e) {}
}
/* ---------- emoji picker (composer) ----------
   Curated Unicode emoji only — they travel as plain text inside the post,
   so no server change is needed. Each item: [character, "english keywords",
   "arabic word"] for search. 148 emoji across 8 categories, including a
   dedicated code & design category for developers and designers — plus the
   Koby robot as a custom image emoji (first tab): tapping it inserts the
   text ":koby: " and linkify() renders it as a small inline robot image. */
var EMOJI_CATS = [
  { id: "koby", icon: "🤖", label: "emojiCatKoby", items: [
    ["koby", "koby robot coders mascot", "كوبي"],
  ] },
  { id: "smileys", icon: "😀", label: "emojiCatSmileys", items: [
    ["😀", "grinning face happy smile", "سعيد"], ["😁", "beaming face grin teeth happy", "مبسوط"],
    ["😂", "face tears joy laugh", "ضحك"], ["🤣", "rolling floor laughing", "ضحك"],
    ["😊", "smiling face blush happy", "ابتسامة"], ["😍", "heart eyes love", "حب"],
    ["😘", "blowing kiss love", "قبلة"], ["😎", "sunglasses cool awesome", "رائع"],
    ["🤔", "thinking face", "تفكير"], ["🤨", "raised eyebrow suspicious", "شك"],
    ["😐", "neutral face", "عادي"], ["😑", "expressionless face", "لامبالاة"],
    ["🙄", "rolling eyes annoyed", "ملل"], ["😴", "sleepy face sleep", "نوم"],
    ["🤤", "drooling face hungry", "اشتهاء"], ["😷", "medical mask sick", "مرض"],
    ["🤒", "thermometer sick fever", "مريض"], ["😱", "screaming fear shock", "خوف"],
    ["😭", "loudly crying tears sad", "بكاء"], ["😡", "pouting angry rage", "غضب"],
    ["🥺", "pleading face puppy eyes", "رجاء"], ["😇", "angel halo innocent", "ملاك"],
    ["🤠", "cowboy hat face", "كاوبوي"], ["🥳", "partying face celebration", "احتفال"],
    ["😌", "relieved face calm peace", "راحة"], ["😜", "winking tongue crazy joke", "مزاح"],
    ["🤪", "zany face crazy", "جنون"], ["😅", "grinning sweat nervous", "توتر"]
  ] },
  { id: "people", icon: "👋", label: "emojiCatPeople", items: [
    ["👋", "waving hand hello hi", "سلام"], ["🙏", "folded hands please thanks pray", "شكرا"],
    ["👍", "thumbs up like good", "اعجاب"], ["👎", "thumbs down bad dislike", "رفض"],
    ["👏", "clapping hands applause", "تصفيق"], ["🙌", "raising hands celebration hooray", "فرحة"],
    ["🤝", "handshake deal agree", "اتفاق"], ["💪", "flexed biceps strong muscle", "قوة"],
    ["🙋", "raising hand question", "سؤال"], ["🤷", "shrug i don't know", "مش عارف"],
    ["✌️", "victory peace hand", "سلام"], ["🤞", "crossed fingers luck hope", "حظ"],
    ["👌", "ok hand perfect", "تمام"], ["👨", "man", "رجل"],
    ["👩", "woman", "امرأة"], ["👧", "girl", "بنت"],
    ["👦", "boy", "ولد"], ["👶", "baby", "طفل"],
    ["🫶", "heart hands love", "حب"], ["🙈", "see no evil monkey shy", "خجل"]
  ] },
  { id: "animals", icon: "🐶", label: "emojiCatAnimals", items: [
    ["🐶", "dog face", "كلب"], ["🐱", "cat face", "قطة"],
    ["🐭", "mouse face", "فأر"], ["🐹", "hamster", "هامستر"],
    ["🐰", "rabbit bunny", "أرنب"], ["🦊", "fox", "ثعلب"],
    ["🐻", "bear", "دب"], ["🐼", "panda", "باندا"],
    ["🐨", "koala", "كوالا"], ["🐯", "tiger", "نمر"],
    ["🦁", "lion", "أسد"], ["🐷", "pig", "خنزير"],
    ["🐸", "frog", "ضفدع"], ["🐵", "monkey", "قرد"],
    ["🐧", "penguin", "بطريق"], ["🦄", "unicorn", "وحيد القرن"]
  ] },
  { id: "food", icon: "🍕", label: "emojiCatFood", items: [
    ["🍕", "pizza slice", "بيتزا"], ["🍔", "hamburger burger", "برجر"],
    ["🍟", "french fries", "بطاطس"], ["🌭", "hot dog", "هوت دوج"],
    ["🍿", "popcorn", "فشار"], ["🍩", "doughnut donut", "دونات"],
    ["🍪", "cookie", "كوكيز"], ["🎂", "birthday cake", "كيك"],
    ["🍫", "chocolate bar", "شوكولاتة"], ["🍦", "ice cream", "آيسكريم"],
    ["☕", "coffee hot drink", "قهوة"], ["🍎", "red apple fruit", "تفاح"],
    ["🍌", "banana fruit", "موز"], ["🍓", "strawberry fruit", "فراولة"]
  ] },
  { id: "activities", icon: "⚽", label: "emojiCatActivities", items: [
    ["⚽", "soccer ball football", "كرة"], ["🏀", "basketball", "سلة"],
    ["🎮", "video game controller", "لعبة"], ["🎲", "dice game", "نرد"],
    ["🎯", "target bullseye goal", "هدف"], ["🎸", "guitar music", "جيتار"],
    ["🎵", "musical note song", "موسيقى"], ["🎤", "microphone sing", "ميكروفون"],
    ["🏆", "trophy win champion", "كأس"], ["🥇", "gold medal first place", "ميدالية"],
    ["🎬", "clapper board movie cinema", "سينما"], ["🎢", "roller coaster amusement", "ملاهي"],
    ["🏊", "swimmer swimming", "سباحة"], ["🚴", "cyclist biking bicycle", "دراجة"]
  ] },
  { id: "objects", icon: "💡", label: "emojiCatObjects", items: [
    ["💡", "light bulb idea", "فكرة"], ["🔋", "battery", "بطارية"],
    ["🔑", "key", "مفتاح"], ["✂️", "scissors cut", "مقص"],
    ["📚", "books library", "كتب"], ["🎁", "gift present", "هدية"],
    ["💰", "money bag", "فلوس"], ["💎", "gem diamond", "ماسة"],
    ["🔔", "bell notification", "جرس"], ["🧲", "magnet", "مغناطيس"],
    ["🕯️", "candle", "شمعة"], ["🪑", "chair", "كرسي"],
    ["🚪", "door", "باب"], ["🛏️", "bed sleep", "سرير"],
    ["🚗", "car", "سيارة"], ["✈️", "airplane travel flight", "طيارة"]
  ] },
  { id: "symbols", icon: "❤️", label: "emojiCatSymbols", items: [
    ["❤️", "red heart love", "قلب حب"], ["🧡", "orange heart love", "قلب حب"],
    ["💛", "yellow heart love", "قلب حب"], ["💚", "green heart love", "قلب حب"],
    ["💙", "blue heart love", "قلب حب"], ["💜", "purple heart love", "قلب حب"],
    ["🖤", "black heart love", "قلب حب"], ["💔", "broken heart sad", "قلب مكسور"],
    ["💯", "hundred points perfect", "مئة"], ["✨", "sparkles magic", "لمعان"],
    ["🔥", "fire flame hot", "نار"], ["⭐", "star", "نجمة"],
    ["🌟", "glowing star", "نجمة"], ["✅", "check mark button correct", "صح"],
    ["❌", "cross mark wrong", "خطأ"], ["⚠️", "warning sign", "تحذير"]
  ] },
  { id: "code", icon: "💻", label: "emojiCatCode", items: [
    ["💻", "laptop computer code", "لابتوب كمبيوتر"], ["⌨️", "keyboard typing", "لوحة مفاتيح"],
    ["🖥️", "desktop computer monitor", "حاسوب كمبيوتر"], ["🖱️", "computer mouse", "فأرة"],
    ["📱", "mobile phone", "موبايل"], ["🔌", "electric plug power", "قابس"],
    ["💾", "floppy disk save", "قرص"], ["🐛", "bug insect error debug", "خلل"],
    ["🚀", "rocket launch ship", "صاروخ"], ["🎨", "artist palette design color", "تصميم"],
    ["🖌️", "paintbrush art design", "فرشاة"], ["✏️", "pencil write draw", "قلم"],
    ["📏", "ruler measure design", "مسطرة"], ["🔧", "wrench tool fix", "مفتاح ربط"],
    ["⚙️", "gear settings", "ترس"], ["🧑‍💻", "technologist coder programmer developer", "مبرمج"],
    ["📊", "bar chart data", "رسم بياني"], ["📈", "chart increasing growth", "نمو"],
    ["🗂️", "card index dividers folders", "ملفات"], ["📁", "file folder", "مجلد"],
    ["🔍", "magnifying glass search", "بحث"], ["🧪", "test tube experiment", "تجربة"],
    ["⚡", "lightning bolt fast", "برق"], ["🌐", "globe internet web", "إنترنت"]
  ] }
];
function emojiCatById(id) { for (var i = 0; i < EMOJI_CATS.length; i++) if (EMOJI_CATS[i].id === id) return EMOJI_CATS[i]; return EMOJI_CATS[0]; }
function emojiFiltered(c) {
  var q = (c.emojiQuery || "").trim().toLowerCase();
  if (!q) return emojiCatById(c.emojiCat || "smileys").items;
  var out = [];
  EMOJI_CATS.forEach(function (cat) {
    cat.items.forEach(function (it) {
      if (((it[1] + " " + (it[2] || "") + " " + it[0]).toLowerCase().indexOf(q) !== -1)) out.push(it);
    });
  });
  return out;
}
function emojiTitleText(c) {
  var q = (c.emojiQuery || "").trim();
  if (q) return t("search") + ' "' + q + '" (' + emojiFiltered(c).length + ")";
  return t(emojiCatById(c.emojiCat || "smileys").label);
}
function emojiGridHtml(c) {
  var items = emojiFiltered(c);
  if (!items.length) return '<div class="muted small">' + esc(t("noResults")) + "</div>";
  return items.map(function (it) {
    /* The Koby item is the custom image emoji, not a Unicode character:
       the button shows the robot and inserts ":koby: " as plain text. */
    if (it[0] === "koby") return '<button type="button" class="emoji-btn" data-emoji=":koby: " title="' + escAttr(it[1]) + '"><img class="emoji-koby" src="' + escAttr(A.kobyEmoji || "") + '" alt="Koby"></button>';
    return '<button type="button" class="emoji-btn" data-emoji="' + escAttr(it[0]) + '" title="' + escAttr(it[1]) + '">' + it[0] + "</button>";
  }).join("");
}
function refreshEmojiGrid(c) {
  var g = $("#cp-emoji-grid"); if (g) g.innerHTML = emojiGridHtml(c);
  var tt = $("#cp-emoji-title"); if (tt) tt.textContent = emojiTitleText(c);
  bindEmojiGrid();
}
function bindEmojiGrid() {
  $$(".emoji-btn").forEach(function (b) {
    b.onclick = function () {
      var ta = $("#cp-content"); if (!ta) return;
      var ch = b.getAttribute("data-emoji") || "";
      var start = (ta.selectionStart == null) ? ta.value.length : ta.selectionStart;
      var end = (ta.selectionEnd == null) ? ta.value.length : ta.selectionEnd;
      ta.value = ta.value.slice(0, start) + ch + ta.value.slice(end);
      if (state.compose) state.compose.content = ta.value;
      ta.focus();
      var pos = start + ch.length;
      try { ta.setSelectionRange(pos, pos); } catch (e) {}
      updatePostBtn();
    };
  });
}
/* ---------- GIF picker (composer) ----------
   Bundled Koby tech GIFs, served by the app at /api/gifs (list) and
   /api/gif/:id (bytes). Picking one fetches the bytes, turns them into
   a data URI and attaches it as a normal post image — so it follows the
   same rules as an uploaded image (max 4 per post, 2MB cap, public)
   and the feed renders it in a plain <img>, which really animates.
   The list is fetched lazily on first open and cached for the session. */
var gifPackCache = null;
var gifPackLoading = false;
function gifLabel(g) { return state.lang === "en" ? g.en : g.ar; }
function gifGridHtml() {
  if (!gifPackCache) return '<div class="muted">' + esc(t("loading")) + "</div>";
  if (!gifPackCache.length) return '<div class="muted">' + esc(t("errorGeneric")) + "</div>";
  return gifPackCache.map(function (g) {
    return '<button type="button" class="gif-item" data-gif="' + escAttr(g.id) + '" title="' + escAttr(gifLabel(g)) + '"><img src="/api/gif/' + escAttr(g.id) + '" alt="" loading="lazy"><span>' + esc(gifLabel(g)) + "</span></button>";
  }).join("");
}
function loadGifPack(c) {
  if (gifPackCache || gifPackLoading) return;
  gifPackLoading = true;
  api("/api/gifs").then(function (r) { gifPackCache = (r && r.gifs) || []; gifPackLoading = false; refreshGifGrid(c); })
    .catch(function () { gifPackCache = []; gifPackLoading = false; refreshGifGrid(c); });
}
function refreshGifGrid(c) {
  var g = $("#cp-gif-grid"); if (g) g.innerHTML = gifGridHtml();
  bindGifGrid(c);
}
function bindGifGrid(c) {
  $$(".gif-item").forEach(function (b) {
    b.onclick = function () {
      var id = b.getAttribute("data-gif");
      if (c.images.length >= 4) { toast(t("errImages4")); return; }
      fetch("/api/gif/" + encodeURIComponent(id)).then(function (r) { if (!r.ok) throw new Error("gif"); return r.blob(); })
        .then(function (blob) {
          if (blob.size > 2 * 1024 * 1024) { toast(t("errTooLarge")); return null; }
          return blob.arrayBuffer();
        })
        .then(function (buf) {
          if (!buf) return null;
          /* No FileReader here: arrayBuffer + btoa works the same in
             every browser and keeps the attach path dependency-free. */
          var bytes = new Uint8Array(buf), bin = "", CH = 8192, i;
          for (i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
          return "data:image/gif;base64," + btoa(bin);
        })
        .then(function (uri) { if (!uri) return; c.images.push(uri); c.gifOpen = false; rerenderModal(); })
        .catch(function () { toast(t("errorGeneric")); });
    };
  });
}
/* The icon inside the react button: the robot image for a set reaction,
   the outline thumbs-up when there is none. One source of truth — used
   both when a card is first rendered and when a like is applied
   optimistically in place. */
function reactIconHtml(kind) {
  var meta = kind ? reactionMeta(kind) : null;
  if (meta) return '<img class="react-img ' + meta.anim + '" src="' + escAttr(A[meta.img] || "") + '" alt="">';
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="19" height="19"><path d="M7 10v12M15 5.88L14 10h5.83a2 2 0 011.92 2.56l-2.33 8A2 2 0 0117.5 22H4a2 2 0 01-2-2v-8a2 2 0 012-2h2.76a2 2 0 001.79-1.11L12 2a3.13 3.13 0 013 3.88z"/></svg>';
}

/* ---------- theme / language ---------- */
function applyPrefs() {
  document.documentElement.lang = state.lang;
  document.documentElement.dir = state.lang === "ar" ? "rtl" : "ltr";
  document.body.classList.toggle("dark", state.theme === "dark");
  localStorage.setItem("coders_lang", state.lang);
  localStorage.setItem("coders_theme", state.theme);
}
async function savePrefs(patch) {
  if (patch.lang) state.lang = patch.lang;
  if (patch.theme) state.theme = patch.theme;
  applyPrefs();
  if (state.user) { try { await api("/api/preferences", { method: "POST", body: patch }); } catch (e) {} }
  render();
}
async function loadServerPrefs() {
  try { var p = await api("/api/preferences"); if (p && p.saved) { if (p.lang) state.lang = p.lang; if (p.theme) state.theme = p.theme; applyPrefs(); } } catch (e) {}
}

/* ---------- routing ---------- */
/* go() also keeps location.hash in sync with the view, so the browser
   back/refresh and profile links always land on the right page. Before
   this, go() never touched the hash: tapping a profile link whose hash
   was already in the URL fired no hashchange (nothing happened), and
   refreshing a profile fell back to the logged-in user's own profile
   (boot called go(view) without the param). Setting the hash fires a
   hashchange event — the _skipHash flag tells that handler the render
   already happened in this go() call. */
/* Invite links: a shared signup URL carries ?invite=CODE in the hash
   (#/signup?invite=CODE). go("signup") rewrites the hash to "#/signup",
   so the code is captured into state.inviteCode BEFORE any navigation
   (boot + hashchange) and written back by go() when present. */
function readInviteFromHash() {
  var m = (location.hash || "").match(/invite=([A-Za-z0-9]{8})/);
  state.inviteCode = m ? m[1] : null;
}
/* Guests (no account) read the public site — feed, lessons/posts,
   profiles, explore, communities, companies, jobs, articles, search
   and the client-side tools. Anything personal or interactive
   (compose, like, comment, follow, messages, notifications,
   bookmarks, advertise, ask-Koby, settings…) asks for sign-in /
   sign-up instead. The server already enforces this on every write
   (requireAuth); this is the matching client gate. */
var GUEST_VIEWS = { home: 1, video: 1, post: 1, profile: 1, explore: 1, communities: 1, community: 1, companies: 1, company: 1, jobs: 1, job: 1, articles: 1, article: 1, search: 1, tools: 1 };
var AUTH_SCREENS = { login: 1, signup: 1, forgot: 1, reset: 1, "2fa": 1 };
function guestCanView(view, param) {
  if (AUTH_SCREENS[view]) return true;
  if (!GUEST_VIEWS[view]) return false;
  if (view === "profile" && !param) return false; // own profile needs an account
  return true;
}
function requireLogin() {
  if (state.user) return true;
  go("login");
  return false;
}
/* One capture-phase guard for every interactive control a guest can
   tap in a read-only view, so no handler has to remember the check:
   the tap is swallowed and the sign-in screen opens instead. Reading
   controls (open comments, copy code, trends, search, profiles,
   timestamps, ad links) are deliberately not listed. */
var GUEST_INTERACT_SELECTOR = [
  "[data-react-btn]", "[data-react]", "[data-media-like]", "[data-creact-btn]", "[data-creact]",
  "[data-repost-btn]", "[data-repost]", "[data-quote]", "[data-bookmark]",
  "[data-report]", "[data-vote]", "[data-follow]", "[data-creply]",
  "[data-comm-join]", "[data-comp-follow]",
  "#side-compose", "#fab-compose", "#tab-following",
  "#pf-follow", "#pf-msg", "#comm-join-btn", "#comm-post-btn", "#nc-create",
  "#comp-new", "#comp-follow", "#jobs-new", "#job-msg", "#art-new",
  "#rail-more", "[data-guest-login]"
].join(",");
document.addEventListener("click", function (ev) {
  if (state.user) return;
  var tg = ev.target;
  if (!tg || !tg.closest) return;
  if (!tg.closest(GUEST_INTERACT_SELECTOR)) return;
  ev.preventDefault();
  ev.stopPropagation();
  requireLogin();
}, true);
function go(view, param) {
  if (!state.user && !guestCanView(view, param)) { view = "login"; param = null; }
  state.view = view; state.viewParam = param || null; state.drawer = false; state.modal = null; window.scrollTo(0, 0);
  var h = "";
  if (view === "profile" && param) h = "#/profile/" + param;
  else if (view === "community" && param) h = "#/community/" + param;
  else if (view === "company" && param) h = "#/company/" + param;
  else if (view === "job" && param) h = "#/job/" + param;
  else if (view === "article" && param) h = "#/article/" + param;
  else if (view === "chat" && param) h = "#/chat/" + param;
  else if (view === "post" && param) h = "#/post/" + param;
  else if (view === "search") h = "#/search?q=" + encodeURIComponent(param || "");
  else if (view === "tools") h = "#/tools";
  else if (view === "ai") h = "#/ai";
  else if (view === "advertise") h = "#/advertise";
  else if (view === "login") h = "#/login";
  else if (view === "forgot") h = "#/forgot-password";
  else if (view === "reset") h = "#/reset-password?token=" + encodeURIComponent(param || "");
  else if (view === "signup") h = "#/signup" + (state.inviteCode ? "?invite=" + state.inviteCode : "");
  if (h !== (location.hash || "")) { state._skipHash = true; location.hash = h; }
  render();
}
function parseHash() {
  var h = location.hash || "";
  var m = h.match(/^#\/profile\/([a-z0-9_]+)/i); if (m) return { view: "profile", param: m[1] };
  var mc = h.match(/^#\/community\/([a-z0-9_]+)/i); if (mc) return { view: "community", param: mc[1] };
  var mco = h.match(/^#\/company\/([a-z0-9_]+)/i); if (mco) return { view: "company", param: mco[1] };
  var mj = h.match(/^#\/job\/(\d+)/); if (mj) return { view: "job", param: mj[1] };
  var ma = h.match(/^#\/article\/(\d+)/); if (ma) return { view: "article", param: ma[1] };
  var mch = h.match(/^#\/chat\/(\d+)/); if (mch) return { view: "chat", param: mch[1] };
  var mp = h.match(/^#\/post\/(\d+)/); if (mp) return { view: "post", param: mp[1] };
  if (h.indexOf("#/search") === 0) { var q = ""; var qm = h.match(/q=([^&]*)/); if (qm) q = decodeURIComponent(qm[1]); return { view: "search", param: q }; }
  if (h === "#/tools" || h.indexOf("#/tools") === 0) return { view: "tools" };
  if (h === "#/ai" || h.indexOf("#/ai") === 0) return { view: "ai" };
  if (h === "#/advertise" || h.indexOf("#/advertise") === 0) return { view: "advertise" };
  if (h === "#/login" || h.indexOf("#/login") === 0) return { view: "login" };
  if (h === "#/forgot-password" || h.indexOf("#/forgot-password") === 0) return { view: "forgot" };
  if (h.indexOf("#/reset-password") === 0) { var tm = h.match(/token=([^&]*)/); return { view: "reset", param: tm ? decodeURIComponent(tm[1]) : "" }; }
  if (h === "#/signup" || h.indexOf("#/signup") === 0) return { view: "signup" };
  return null;
}
window.addEventListener("hashchange", function () {
  if (state._skipHash) { state._skipHash = false; return; }
  readInviteFromHash();
  var r = parseHash();
  if (r && (state.user || guestCanView(r.view, r.param))) { state.view = r.view; state.viewParam = r.param; render(); }
  else if (r) { go("login"); }
  else if (!state.user) { state.view = "home"; state.viewParam = null; render(); }
});
/* Escape closes the compose modal (asks first if the draft has content) —
   but if the emoji picker is open, Escape closes the picker first.
   Escape also closes the avatar/cover fullscreen views and crop editors. */
document.addEventListener("keydown", function (ev) {
  if (ev.key === "Escape" && state.composeOpen) {
    if (state.compose && state.compose.emojiOpen) { state.compose.emojiOpen = false; rerenderModal(); return; }
    if (state.compose && state.compose.gifOpen) { state.compose.gifOpen = false; rerenderModal(); return; }
    closeCompose();
  } else if (ev.key === "Escape" && state.modal && (state.modal.type === "avatarView" || state.modal.type === "avatarCrop" || state.modal.type === "coverView" || state.modal.type === "coverCrop")) {
    closeModal();
  } else if (ev.key === "Escape") {
    /* Escape also closes any open reaction picker. */
    $$(".react-picker").forEach(function (pk) { pk.classList.add("hidden"); });
  }
});
/* Tapping anywhere outside an open repost menu closes it (the button and
   the menu itself are exempt — their own handlers run first). The same
   goes for reaction pickers, except taps inside a .react-wrap (the react
   button and its picker) are owned by their own handlers. */
document.addEventListener("click", function (ev) {
  var tg = ev.target;
  if (!tg || !tg.closest) return;
  if (tg.closest("[data-repost-btn]") || tg.closest(".repost-menu") || tg.closest("#pf-cover-menu") || tg.closest(".cover-menu")) return;
  $$(".repost-menu").forEach(function (m) { m.classList.add("hidden"); });
  $$(".cover-menu").forEach(function (m) { m.classList.add("hidden"); });
  if (!tg.closest(".react-wrap")) $$(".react-picker").forEach(function (pk) { pk.classList.add("hidden"); });
});

/* Photo privacy: for photos the viewer may see but not open, block the
   casual copy paths — the context menu (right-click / mobile long-press
   save menu) and dragging the image out. Selection is disabled in CSS.
   A screenshot of a visible photo can never be blocked; that is out of
   scope by design. */
document.addEventListener("contextmenu", function (ev) {
  var tg = ev.target;
  if (tg && tg.closest && tg.closest(".avatar-protected, .cover-protected, .protected-video")) ev.preventDefault();
});
document.addEventListener("dragstart", function (ev) {
  var tg = ev.target;
  if (tg && tg.closest && tg.closest(".avatar-protected, .cover-protected, .protected-video")) ev.preventDefault();
});
/* Verified badge tooltip (Facebook/Twitter style): tap — or hover on
   desktop — shows a small popup near the badge explaining the
   verification. It never navigates: a badge click is stopped before any
   surrounding profile link can act on it. Tapping elsewhere, Escape,
   or a few seconds hides it. */
var vTipTimer = null;
function hideVerifiedTip() {
  var tip = $("#v-badge-tip");
  if (tip) tip.classList.remove("show");
  if (vTipTimer) { clearTimeout(vTipTimer); vTipTimer = null; }
}
function showVerifiedTip(badge) {
  var tip = $("#v-badge-tip");
  if (!tip) {
    document.body.insertAdjacentHTML("beforeend", '<div id="v-badge-tip" class="v-badge-tip" role="status"></div>');
    tip = $("#v-badge-tip");
  }
  tip.textContent = t("verifiedAccount");
  tip.classList.add("show");
  var r = badge.getBoundingClientRect();
  var tw = tip.offsetWidth, th = tip.offsetHeight;
  var left = Math.max(8, Math.min(window.innerWidth - tw - 8, r.left + r.width / 2 - tw / 2));
  var top = r.bottom + 8;
  if (top + th > window.innerHeight - 8) top = Math.max(8, r.top - th - 8);
  tip.style.left = left + "px";
  tip.style.top = top + "px";
  if (vTipTimer) clearTimeout(vTipTimer);
  vTipTimer = setTimeout(hideVerifiedTip, 4000);
}
document.addEventListener("click", function (ev) {
  var tg = ev.target;
  if (!tg || !tg.closest) return;
  var badge = tg.closest(".v-badge");
  if (badge) { ev.preventDefault(); ev.stopPropagation(); showVerifiedTip(badge); return; }
  if (!tg.closest("#v-badge-tip")) hideVerifiedTip();
});
document.addEventListener("mouseover", function (ev) {
  var tg = ev.target;
  if (tg && tg.closest) { var badge = tg.closest(".v-badge"); if (badge) showVerifiedTip(badge); }
});
document.addEventListener("mouseout", function (ev) {
  var tg = ev.target;
  if (tg && tg.closest && tg.closest(".v-badge")) {
    var to = ev.relatedTarget;
    if (!to || !to.closest || !to.closest(".v-badge")) hideVerifiedTip();
  }
});
document.addEventListener("keydown", function (ev) {
  var tg = ev.target;
  if (ev.key === "Escape") { hideVerifiedTip(); return; }
  if ((ev.key === "Enter" || ev.key === " ") && tg && tg.closest && tg.closest(".v-badge")) {
    ev.preventDefault();
    showVerifiedTip(tg.closest(".v-badge"));
  }
});

/* ---------- auth ---------- */
async function signOut() {
  try { await api("/api/auth/signout", { method: "POST" }); } catch (e) {}
  state.token = null; state.user = null; state.ai = null; state.feedTab = "foryou";
  go("home");
}
async function boot() {
  applyPrefs();
  registerServiceWorker(); // PWA: never throws, never blocks boot
  readInviteFromHash(); // capture ?invite=CODE before go() rewrites the hash
  // Google OAuth return: the callback redirects to /#google-ok=1 — the
  // session is in the HttpOnly cookie, so there is no token in the URL
  // any more; just strip the marker. A linking refusal comes back as
  // #google-linking-error=1 (shown on the login screen).
  if ((location.hash || "").indexOf("google-ok=1") !== -1 || (location.hash || "").indexOf("google-linking-error=1") !== -1) {
    if ((location.hash || "").indexOf("google-linking-error=1") !== -1) state.googleLinkingError = true;
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { location.hash = ""; }
  }
  // Google sign-in not configured yet: /api/auth/google redirects back here
  // with #google-error=not-configured — remember it so the sign-in screen
  // can show a friendly message instead of a raw error page.
  if ((location.hash || "").indexOf("google-error=not-configured") !== -1) {
    state.googleError = true;
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { location.hash = ""; }
  }
  // 2FA: the Google callback redirects a 2FA-enabled account to
  // /#2fa=<challenge> instead of issuing a session — pick it up and show
  // the same code screen as the email flow (no token yet).
  var fa = (location.hash || "").match(/2fa=([^&]+)/);
  if (fa) {
    try { state.twoFaChallenge = decodeURIComponent(fa[1]); } catch (e) {}
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { location.hash = ""; }
  }
  if (state.twoFaChallenge) { state.view = "2fa"; go("2fa"); return; }
  // Cookie session (audit H6): always try /api/session — the cookie is
  // sent automatically when signed in; a 401 just means logged out.
  try {
    // Session + server prefs in parallel: they are independent, and the
    // sequential version added a full extra round trip to every cold
    // boot before the feed even started.
    var results = await Promise.all([api("/api/session"), loadServerPrefs()]);
    var s = results[0]; state.user = s.user;
    loadMyPet(); // pet loads in the background; a failure never blocks boot
    if (!state.user.onboarded) { state.wiz = freshWizard(); go("wizard"); }
    else { var r = parseHash(); if (r) { state.view = r.view; state.viewParam = r.param; } go(state.view || "home", state.viewParam); maybeShowPushPrompt(); }
    return;
  } catch (e) { /* no usable session cookie — fall through to login */ }
  // Logged out: a guest. Public views (feed/lessons/post/profile…)
  // and the auth screens open as-is; anything else asks for sign-in
  // via go()'s gate. No hash = the public feed.
  var r0 = parseHash(); go(r0 ? r0.view : "home", r0 ? r0.param : null);
}
function freshWizard() {
  return { step: 1, dobDay: "", dobMonth: "", dobYear: "", gender: "", name: state.user ? state.user.name : "", handle: "", handleState: null, password: "", discoverable: true, interests: [], suggestions: [], avatar: null };
}

/* ---------- login + signup screens (separate pages) ---------- */
/* Login (#/login): email + password, or Google. It never creates an
   account — a mistyped email gets "no account" instead of a silent
   new account. Signup (#/signup): email only (or Google); after
   that the onboarding wizard walks the new account through the
   steps one by one (date of birth, name + username + password, …).
   The Google button is the real OAuth flow on both pages. */
function handleAuthSuccess(d) {
  // 2FA (opt-in only): a 2FA-enabled account gets a challenge, not
  // a token — show the code screen; accounts without 2FA sign in
  // exactly as before.
  if (d.needs2fa) { state.twoFaChallenge = d.challenge; go("2fa"); return; }
  state.user = d.user; // the session cookie is already set by the server
  loadServerPrefs();
  if (!d.onboarded) { state.wiz = freshWizard(); state.wiz.name = d.user.name; go("wizard"); }
  else { go("home"); maybeShowPushPrompt(); }
}
function authShell(title, sub, inner) {
  return '<div class="center-wrap"><div class="auth-card">' +
    '<img class="mascot" src="' + escAttr(A.mascot || "") + '" alt="Koby">' +
    '<h1>' + esc(title) + '</h1><p class="muted">' + esc(sub) + '</p>' + inner + "</div></div>";
}
function googleBtnHtml() {
  return '<button class="google-btn" id="au-google"><svg width="18" height="18" viewBox="0 0 24 24"><path fill="#4285F4" d="M23.5 12.3c0-.9-.1-1.5-.3-2.2H12v4.3h6.5c-.1 1.1-.8 2.7-2.4 3.8l3.7 2.9c2.2-2.1 3.7-5.1 3.7-8.8z"/><path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.7-2.9c-1 .7-2.4 1.2-4.2 1.2-3.2 0-6-2.2-7-5.1L1.2 17.2C3.2 21.2 7.3 24 12 24z"/><path fill="#FBBC05" d="M5 14.3c-.2-.7-.4-1.5-.4-2.3s.2-1.6.4-2.3L1.2 6.8C.4 8.4 0 10.1 0 12s.4 3.6 1.2 5.2L5 14.3z"/><path fill="#EA4335" d="M12 4.7c1.8 0 3 .8 3.7 1.4l3.3-3.2C17.9 1.1 15.2 0 12 0 7.3 0 3.2 2.8 1.2 6.8L5 9.7c1-2.9 3.8-5 7-5z"/></svg>' + esc(t("googleBtn")) + "</button>" +
    '<div class="google-note">' + esc(t("googleNote")) + "</div>";
}
function langToggleHtml(id) {
  return '<div style="margin-top:10px"><button class="link-btn" id="' + id + '">' + (state.lang === "ar" ? "English" : "العربية") + "</button></div>";
}
function renderLogin() {
  var root = $("#app");
  root.innerHTML = authShell(t("loginTitle"), t("loginSub"),
    '<p class="muted" style="text-align:center;margin:0 0 14px">' + esc(t("loginTagline")) + '</p>' +
    '<form id="lg-form" style="text-align:start">' +
    '<label>' + esc(t("email")) + '</label><input id="lg-email" type="email" placeholder="' + escAttr(t("emailPh")) + '" autocomplete="email" dir="ltr" style="text-align:left">' +
    '<div class="small muted" style="margin-top:6px">' + esc(t("emailHint")) + '</div>' +
    '<label>' + esc(t("password")) + '</label><input id="lg-pass" type="password" placeholder="' + escAttr(t("passwordPh")) + '" autocomplete="current-password">' +
    '<div id="lg-err" class="err-msg" style="margin-top:10px"></div>' +
    '<button class="btn-accent" type="submit" style="width:100%;margin-top:14px;padding:13px;font-size:16px">' + esc(t("signinBtn")) + '</button>' +
    '</form>' +
    googleBtnHtml() +
    '<div style="margin-top:18px"><button class="link-btn" id="lg-signup">' + esc(t("noAccount")) + '</button></div>' +
    '<div style="margin-top:8px"><button class="link-btn" id="lg-forgot">' + esc(t("forgotLink")) + '</button></div>' +
    '<div style="margin-top:8px"><a class="link-btn" href="/about" target="_blank" rel="noopener">' + esc(t("aboutLink")) + '</a></div>' +
    langToggleHtml("lg-lang"));
  $("#lg-lang").onclick = function () { savePrefs({ lang: state.lang === "ar" ? "en" : "ar" }); };
  $("#lg-signup").onclick = function () { go("signup"); };
  $("#lg-forgot").onclick = function () { go("forgot"); };
  // Real Google OAuth: the server redirects to accounts.google.com and
  // back with a session token in the URL fragment (handled in boot()).
  $("#au-google").onclick = function () { location.href = "/api/auth/google"; };
  $("#lg-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var email = $("#lg-email").value.trim().toLowerCase();
    var errEl = $("#lg-err");
    if (!/^[^\s@]+@gmail\.com$/.test(email) && email !== "team@coders.local") { errEl.textContent = t("emailGmail"); return; }
    var pw = $("#lg-pass").value;
    if (!pw) { errEl.textContent = t("passwordRequired"); return; }
    errEl.textContent = "";
    api("/api/auth/signin", { method: "POST", body: { email: email, password: pw, provider: "email", mode: "login" } })
      .then(handleAuthSuccess)
      .catch(function (e) {
        errEl.textContent = e.status === 404 ? t("loginNoAccount")
          : e.status === 401 ? t("wrongPassword")
          : (e.status === 403 && (e.message || "").indexOf("Google") >= 0) ? t("loginUseGoogle")
          : (e.message || t("errorGeneric"));
      });
  });
  if (state.googleError) { state.googleError = false; var ge = $("#lg-err"); if (ge) ge.textContent = t("googleNotConfigured"); }
  if (state.googleLinkingError) { state.googleLinkingError = false; var gle = $("#lg-err"); if (gle) gle.textContent = t("googleLinkingError"); }
  var em = $("#lg-email"); if (em) em.focus();
  updateInstallPopup();
}
function renderSignup() {
  var root = $("#app");
  var inv = state.inviteCode || "";
  root.innerHTML = authShell(t("signupTitle"), t("signupSub"),
    '<div id="su-invite" class="invite-banner' + (inv ? "" : " hidden") + '">' + (inv ? esc(t("loading")) : "") + "</div>" +
    '<form id="su-form" style="text-align:start">' +
    '<label>' + esc(t("email")) + '</label><input id="su-email" type="email" placeholder="' + escAttr(t("emailPh")) + '" autocomplete="email" dir="ltr" style="text-align:left">' +
    '<div class="small muted" style="margin-top:6px">' + esc(t("emailHint")) + '</div>' +
    '<div id="su-err" class="err-msg" style="margin-top:10px"></div>' +
    '<button class="btn-accent" type="submit" style="width:100%;margin-top:14px;padding:13px;font-size:16px">' + esc(t("signupBtn")) + '</button>' +
    '</form>' +
    googleBtnHtml() +
    '<div style="margin-top:18px"><button class="link-btn" id="su-login">' + esc(t("haveAccount")) + '</button></div>' +
    '<div style="margin-top:8px"><a class="link-btn" href="/about" target="_blank" rel="noopener">' + esc(t("aboutLink")) + '</a></div>' +
    langToggleHtml("su-lang"));
  $("#su-lang").onclick = function () { savePrefs({ lang: state.lang === "ar" ? "en" : "ar" }); };
  $("#su-login").onclick = function () { go("login"); };
  $("#au-google").onclick = function () { location.href = "/api/auth/google" + (inv ? "?invite=" + inv : ""); };
  if (inv) {
    api("/api/invite/" + encodeURIComponent(inv)).then(function (d) {
      var b = $("#su-invite"); if (!b) return;
      if (d && d.valid && d.inviter) b.textContent = t("invitedBy").replace("@handle", "@" + d.inviter.handle);
      else { b.classList.add("hidden"); state.inviteCode = null; }
    }).catch(function () { var b = $("#su-invite"); if (b) b.classList.add("hidden"); });
  }
  $("#su-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var email = $("#su-email").value.trim().toLowerCase();
    var errEl = $("#su-err");
    if (!/^[^\s@]+@gmail\.com$/.test(email)) { errEl.textContent = t("emailGmail"); return; }
    errEl.textContent = "";
    api("/api/auth/signin", { method: "POST", body: { email: email, provider: "email", mode: "signup", invite: state.inviteCode || undefined } })
      .then(handleAuthSuccess)
      .catch(function (e) {
        errEl.textContent = e.status === 409 ? t("signupExists") : (e.message || t("errorGeneric"));
      });
  });
  if (state.googleError) { state.googleError = false; var ge = $("#su-err"); if (ge) ge.textContent = t("googleNotConfigured"); }
  if (state.googleLinkingError) { state.googleLinkingError = false; var gle = $("#su-err"); if (gle) gle.textContent = t("googleLinkingError"); }
  var em2 = $("#su-email"); if (em2) em2.focus();
  updateInstallPopup();
}

/* Forgot password (#/forgot-password): one email field. The server
   answers identically whether the email exists or not, so the screen
   always shows the same "check your inbox" message — never revealing
   if an account exists. */
