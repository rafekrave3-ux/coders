/* Coders (كودرز) — vanilla SPA. No framework, no build step, no external CDN/fonts. */
(function () {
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
var GUEST_VIEWS = { home: 1, post: 1, profile: 1, explore: 1, communities: 1, community: 1, companies: 1, company: 1, jobs: 1, job: 1, articles: 1, article: 1, search: 1, tools: 1 };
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
  "[data-react-btn]", "[data-react]", "[data-creact-btn]", "[data-creact]",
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
    { v: "explore", label: t("socialVideo") }, { v: "jobs", label: t("socialMarket") },
    { v: "companies", label: t("socialPages") }
  ].map(function (tb) {
    var on = state.view === tb.v || (tb.v === "communities" && state.view === "community") || (tb.v === "companies" && state.view === "company");
    return '<button class="social-tab' + (on ? " active" : "") + '" data-nav="' + tb.v + '">' + esc(tb.label) + "</button>";
  }).join("");
  root.innerHTML =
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
    imgs = '<div class="post-images ' + cls + '">' + p.images.map(function (src) { return '<img src="' + escAttr(postImageSrc(src)) + '" alt="" loading="lazy">'; }).join("") + "</div>";
  }
  var vids = "";
  if (p.videos && p.videos.length) {
    vids = '<div class="post-videos">' + p.videos.map(function (id) {
      return '<video class="protected-video" src="/api/images/' + id + '" controls controlsList="nodownload noremoteplayback" disablepictureinpicture playsinline preload="metadata"></video>';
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
  return '<article class="post" data-post="' + p.id + '">' +
    '<a href="#/profile/' + escAttr(a.handle || "") + '">' + avatarHtml(a) + "</a>" +
    '<div class="post-body">' +
    '<div class="post-head"><a href="#/profile/' + escAttr(a.handle || "") + '" style="color:var(--text)"><span class="nm">' + esc(a.name || "") + '</span>' + verifiedBadge(a) + '</a>' +
    '<span class="hd">@' + esc(a.handle || "") + '</span><a class="tm" href="' + escAttr(location.origin + "/post/" + p.id) + '" data-tmlink="' + p.id + '">' + fmtTime(p.created_at) + "</a></div>" +
    (p.content ? '<div class="post-text">' + linkify(p.content) + "</div>" : "") +
    badges + code + explain + poll + imgs + vids + quote +
    '<div class="actions">' +
    '<button class="act" data-comments="' + p.id + '" data-can-reply="' + (p.canReply ? "1" : "0") + '" data-can-pin="' + (p.canPinComment ? "1" : "0") + '" data-pinned-id="' + (p.pinned_comment_id || "") + '">' + ICONS.comment + "<span>" + (p.commentsCount || 0) + "</span></button>" +
    '<span class="act views" title="' + escAttr(t("views")) + '">' + ICONS.eye + "<span>" + (p.views || 0) + "</span></span>" +
    '<div class="react-wrap"><button class="act' + (p.myReaction ? " on" : "") + verifiedShineClass(p.verifiedLikes || 0) + '" data-react-btn="' + p.id + '" data-my-reaction="' + escAttr(p.myReaction || "") + '"' + verifiedShineAttrs(p.verifiedLikes || 0) + '>' + reactBtn + "<span>" + (totalR || "") + '</span></button>' +
    '<div class="react-picker hidden" data-picker="' + p.id + '">' + REACTIONS.map(function (r) {
      return '<img class="' + r.anim + '" src="' + escAttr(A[r.img] || "") + '" alt="' + escAttr(t(r.label)) + '" title="' + escAttr(t(r.label)) + '" data-react="' + p.id + ":" + r.kind + '">';
    }).join("") + "</div></div>" +
    '<div class="react-wrap"><button class="act green' + (p.reposted ? " on" : "") + '" data-repost-btn="' + p.id + '">' + ICONS.repost + "<span>" + (p.repostsCount || 0) + "</span></button>" +
    '<div class="repost-menu hidden" data-repost-menu="' + p.id + '">' +
    '<button data-repost="' + p.id + '">' + esc(t("repost")) + "</button>" +
    '<button data-quote="' + p.id + '">' + esc(t("quote")) + "</button>" +
    "</div></div>" +
    '<button class="act' + (p.bookmarked ? " on" : "") + '" data-bookmark="' + p.id + '">' + ICONS.bookmark + "</button>" +
    '<button class="act red" data-report="' + p.id + '">' + ICONS.flag + "</button>" +
    (canDelete ? '<button class="act red" data-delete="' + p.id + '">' + ICONS.trash + "</button>" : "") +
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
  var span = btn.querySelector("span");
  if (span) span.textContent = total ? String(total) : "";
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
      var span = b.querySelector("span");
      var total = span ? (parseInt(span.textContent, 10) || 0) : 0;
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
      var span = btn.querySelector("span");
      var total = span ? (parseInt(span.textContent, 10) || 0) : 0;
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
      var span = b.querySelector("span");
      var total = span ? (parseInt(span.textContent, 10) || 0) : 0;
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
      var span = btn.querySelector("span");
      var total = span ? (parseInt(span.textContent, 10) || 0) : 0;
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
var FEED_CACHE_TTL = 3 * 3600 * 1000;
var FEED_CACHE_MAX_POSTS = 20;
function feedCacheKey(tab) {
  return "coders_feed_" + (state.user && state.user.id ? state.user.id : "guest") + "_" + tab;
}
function readFeedCache(tab) {
  try {
    var raw = localStorage.getItem(feedCacheKey(tab));
    if (!raw) return null;
    var d = JSON.parse(raw);
    if (!d || !Array.isArray(d.posts) || !d.ts || Date.now() - d.ts > FEED_CACHE_TTL) return null;
    return d.posts;
  } catch (e) { return null; }
}
function writeFeedCache(tab, posts) {
  // Base64 post images make entries big; shrink until it fits (a quota
  // error only costs a loading spinner on the next open, never an error).
  var sizes = [FEED_CACHE_MAX_POSTS, 10, 5];
  for (var i = 0; i < sizes.length; i++) {
    try {
      localStorage.setItem(feedCacheKey(tab), JSON.stringify({ ts: Date.now(), posts: posts.slice(0, sizes[i]) }));
      return;
    } catch (e) { /* try smaller */ }
  }
  try { localStorage.removeItem(feedCacheKey(tab)); } catch (e) {}
}
/* ---------- stories (24h) + flying reactions ---------- */
var STORY_EMOJIS = { like: "👍", love: "❤️", laugh: "😂", wow: "😮", care: "🥰", sad: "😢", angry: "😠" };
function readFileDataUri(file) {
  return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = rej; r.readAsDataURL(file); });
}
async function pickVideoFile(file) {
  if (!file) return null;
  if (file.size > 8 * 1024 * 1024) { toast(t("videoTooBig")); return null; }
  return readFileDataUri(file);
}
function storiesStripHtml() {
  var mine = '<button class="story-card story-own" id="story-add"><span class="story-own-photo">' + avatarHtml(state.user) + '</span><span class="story-plus">+</span><span class="story-card-name">' + esc(t("yourStory")) + "</span></button>";
  return '<div class="mind-card"><div class="mind-top">' + avatarHtml(state.user) +
    '<button class="mind-input" id="mind-open">' + esc(t("whatsHappening")) + "</button></div>" +
    '<div class="mind-actions">' +
    '<button id="mind-live"><span class="mind-ic live">🎥</span>' + esc(t("socialLive")) + "</button>" +
    '<button id="mind-photo"><span class="mind-ic photo">🖼️</span>' + esc(t("storyPhoto")) + "</button>" +
    '<button id="mind-feeling"><span class="mind-ic feeling">😊</span>' + esc(t("socialFeeling")) + "</button>" +
    "</div></div>" +
    '<div class="stories-row" id="stories-row">' + mine + "</div>";
}
async function loadStories() {
  var row = $("#stories-row"); if (!row) return;
  var add = $("#story-add");
  if (add) add.onclick = function () { openStoryComposer(); };
  var mind = $("#mind-open"); if (mind) mind.onclick = function () { openCompose(); };
  var live = $("#mind-live"); if (live) live.onclick = function () { toast(t("liveSoon")); };
  var mph = $("#mind-photo"); if (mph) mph.onclick = function () { openCompose(); };
  var mfe = $("#mind-feeling"); if (mfe) mfe.onclick = function () { openCompose(); };
  try {
    var d = await api("/api/stories");
    state.stories = d.stories || [];
    var seen = {};
    var items = state.stories.filter(function (st) {
      var uid = st.author && st.author.id; if (!uid || seen[uid]) return false; seen[uid] = 1; return true;
    }).map(function (st) {
      var bg = "";
      if (st.mediaId && st.mediaKind !== "video") bg = '<img class="story-card-bg" src="/api/images/' + st.mediaId + '" alt="">';
      else if (st.mediaId) bg = '<video class="story-card-bg protected-video" src="/api/images/' + st.mediaId + '" muted playsinline preload="metadata"></video>';
      else bg = '<span class="story-card-bg bg-' + escAttr(st.bg || "purple") + '"></span>';
      return '<button class="story-card" data-story-user="' + st.author.id + '">' + bg +
        '<span class="story-card-avatar">' + avatarHtml(st.author) + "</span>" +
        '<span class="story-card-name">' + esc(st.author.name || "") + "</span></button>";
    }).join("");
    row.insertAdjacentHTML("beforeend", items);
    $$("[data-story-user]", row).forEach(function (b) {
      b.onclick = function () { openStoryViewer(Number(b.getAttribute("data-story-user"))); };
    });
  } catch (e) { /* stories are optional — feed still works */ }
}
function openStoryComposer() {
  if (!requireLogin()) return;
  var old = $("#story-modal-root"); if (old) old.remove();
  var root = document.createElement("div"); root.id = "story-modal-root";
  root.innerHTML = '<div class="compose-modal-back" id="story-back"><div class="compose-modal story-compose">' +
    '<div class="compose-modal-head"><b>' + esc(t("addStory")) + '</b><button class="modal-x" id="story-close">✕</button></div>' +
    '<div class="story-preview bg-green" id="story-preview"><textarea id="story-text" maxlength="280" placeholder="' + escAttr(t("storyPh")) + '"></textarea><div id="story-media-preview"></div></div>' +
    '<div class="story-tools">' +
    ["green", "dark", "purple", "orange"].map(function (bg) { return '<button class="story-bg bg-' + bg + '" data-story-bg="' + bg + '"></button>'; }).join("") +
    '<label class="btn-ghost story-file">🖼️ ' + esc(t("storyPhoto")) + '<input type="file" id="story-image" accept="image/*" class="hidden"></label>' +
    '<label class="btn-ghost story-file">🎬 ' + esc(t("storyVideo")) + '<input type="file" id="story-video" accept="video/mp4,video/webm,video/quicktime" class="hidden"></label>' +
    "</div>" +
    '<div id="story-err" class="err-msg"></div>' +
    '<button class="btn-post story-publish" id="story-publish">' + esc(t("storyPublish")) + "</button>" +
    "</div></div>";
  document.body.appendChild(root);
  var draft = { bg: "green", image: null, video: null };
  function close() { root.remove(); }
  $("#story-close").onclick = close;
  $("#story-back").onclick = function (ev) { if (ev.target.id === "story-back") close(); };
  $$("[data-story-bg]", root).forEach(function (b) {
    b.onclick = function () { draft.bg = b.getAttribute("data-story-bg"); $("#story-preview").className = "story-preview bg-" + draft.bg; };
  });
  $("#story-image").addEventListener("change", async function (ev) {
    var f = ev.target.files[0]; if (!f) return;
    try { draft.image = await compressImage(f); draft.video = null;
      $("#story-media-preview").innerHTML = '<img src="' + escAttr(draft.image) + '">';
    } catch (e) { toast(t("errorGeneric")); }
  });
  $("#story-video").addEventListener("change", async function (ev) {
    var uri = await pickVideoFile(ev.target.files[0]); if (!uri) return;
    draft.video = uri; draft.image = null;
    $("#story-media-preview").innerHTML = '<video class="protected-video" src="' + escAttr(uri) + '" controls controlsList="nodownload noremoteplayback" disablepictureinpicture playsinline></video>';
  });
  $("#story-publish").onclick = async function () {
    var text = $("#story-text").value.trim();
    if (!text && !draft.image && !draft.video) { $("#story-err").textContent = t("contentEmpty"); return; }
    this.disabled = true;
    try {
      await api("/api/stories", { method: "POST", body: { text: text, image: draft.image, video: draft.video, bg: draft.bg } });
      close(); toast(t("storyDone")); if (state.view === "home") render();
    } catch (e) { this.disabled = false; $("#story-err").textContent = e.message; }
  };
}
function openStoryViewer(userId) {
  var list = (state.stories || []).filter(function (st) { return st.author && st.author.id === userId; })
    .sort(function (a, b) { return a.created_at < b.created_at ? -1 : 1; });
  if (!list.length) return;
  var idx = 0, timer = null;
  var old = $("#story-viewer-root"); if (old) old.remove();
  var root = document.createElement("div"); root.id = "story-viewer-root";
  document.body.appendChild(root);
  function close() { if (timer) clearTimeout(timer); root.remove(); }
  function fly(emoji, fromEl) {
    var layer = $(".story-fly-layer", root); if (!layer) return;
    for (var i = 0; i < 6; i++) {
      var s = document.createElement("span"); s.className = "story-fly"; s.textContent = emoji;
      s.style.insetInlineStart = (38 + Math.random() * 24) + "%";
      s.style.animationDelay = (i * 0.09) + "s";
      s.style.fontSize = (26 + Math.random() * 22) + "px";
      layer.appendChild(s);
      (function (el) { setTimeout(function () { el.remove(); }, 2400); })(s);
    }
    if (fromEl) { fromEl.classList.remove("pop"); void fromEl.offsetWidth; fromEl.classList.add("pop"); }
  }
  function show() {
    var st = list[idx]; if (!st) return close();
    var media = "";
    if (st.mediaId && st.mediaKind === "video") media = '<video class="story-media protected-video" src="/api/images/' + st.mediaId + '" autoplay controls controlsList="nodownload noremoteplayback" disablepictureinpicture playsinline></video>';
    else if (st.mediaId) media = '<img class="story-media" src="/api/images/' + st.mediaId + '" alt="">';
    var counts = Object.keys(st.reactions || {}).filter(function (k) { return st.reactions[k]; })
      .map(function (k) { return STORY_EMOJIS[k] + " " + st.reactions[k]; }).join("  ");
    root.innerHTML = '<div class="story-viewer-back"><div class="story-viewer bg-' + escAttr(st.bg || "green") + '">' +
      '<div class="story-progress">' + list.map(function (_, i) {
        return '<span class="seg' + (i < idx ? " done" : i === idx ? " current" : "") + '"><i></i></span>';
      }).join("") + "</div>" +
      '<div class="story-head">' + avatarHtml(st.author) + '<div><b>' + esc(st.author.name || "") + '</b><div class="small">' + fmtTime(st.created_at) + "</div></div>" +
      (state.user && st.author.id === state.user.id ? '<button class="story-del" id="story-del" title="' + escAttr(t("storyDelete")) + '">🗑️</button>' : "") +
      '<button class="story-x" id="story-x">✕</button></div>' +
      media +
      (st.text ? '<div class="story-text">' + esc(st.text) + "</div>" : "") +
      (counts ? '<div class="story-counts">' + counts + "</div>" : "") +
      '<div class="story-fly-layer"></div>' +
      '<div class="story-reacts">' + Object.keys(STORY_EMOJIS).map(function (k) {
        return '<button data-story-react="' + k + '" class="' + (st.myReaction === k ? "on" : "") + '">' + STORY_EMOJIS[k] + "</button>";
      }).join("") + "</div>" +
      '<button class="story-nav prev" id="story-prev"></button><button class="story-nav next" id="story-next"></button>' +
      "</div></div>";
    $("#story-x").onclick = close;
    $(".story-viewer-back", root).onclick = function (ev) { if (ev.target.classList.contains("story-viewer-back")) close(); };
    $("#story-next").onclick = function () { idx++; show(); };
    $("#story-prev").onclick = function () { if (idx > 0) { idx--; show(); } };
    var del = $("#story-del");
    if (del) del.onclick = async function () {
      try { await api("/api/stories/" + st.id, { method: "DELETE" }); close(); if (state.view === "home") render(); }
      catch (e) { toast(e.message); }
    };
    $$("[data-story-react]", root).forEach(function (b) {
      b.onclick = async function () {
        if (!requireLogin()) return;
        var kind = b.getAttribute("data-story-react");
        fly(STORY_EMOJIS[kind], b);
        try {
          var d = await api("/api/stories/" + st.id + "/react", { method: "POST", body: { kind: kind } });
          st.reactions = d.reactions; st.myReaction = kind;
          $$("[data-story-react]", root).forEach(function (x) { x.classList.toggle("on", x === b); });
        } catch (e) { toast(e.message); }
      };
    });
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () { idx++; show(); }, st.mediaKind === "video" ? 30000 : 6000);
  }
  show();
}

async function renderHome() {
  layout('<div class="topbar"><h1>' + esc(t("home")) + '</h1><div class="tabs">' +
    '<button class="tab' + (state.feedTab === "foryou" ? " active" : "") + '" id="tab-foryou">' + esc(t("forYou")) + "</button>" +
    '<button class="tab' + (state.feedTab === "following" ? " active" : "") + '" id="tab-following">' + esc(t("followingTab")) + "</button></div></div>" +
    storiesStripHtml() + '<div id="feed"><div class="page muted">' + esc(t("loading")) + "</div></div>");
  loadStories();
  var tabForyou = $("#tab-foryou"); if (tabForyou) tabForyou.onclick = function () { state.feedTab = "foryou"; render(); };
  var tabFollowing = $("#tab-following"); if (tabFollowing) tabFollowing.onclick = function () { state.feedTab = "following"; render(); };
  var feed = $("#feed");
  var tab = state.feedTab;
  state.feedNewestId = 0; /* per-tab marker: reset, the fresh fetch sets it */
  /* Cache first: if we have a recent feed for this account+tab, show it
     at once — the user never sees "جارٍ التحميل…" on a return visit. */
  var cached = readFeedCache(tab);
  if (cached && cached.length) {
    feed.innerHTML = feedWithAds(cached);
    bindPostCards(feed);
  }
  /* Background refresh: fetch fresh, save the cache, then swap silently.
     The swap is skipped if the user moved on, switched tabs, opened a
     comments box, or opened the composer — the cached render stays and
     the fresh data is picked up on the next render instead. Scroll
     position is preserved across the swap. */
  try {
    var d = await api("/api/feed?tab=" + tab + "&limit=50");
    var posts = d.posts || [];
    writeFeedCache(tab, posts);
    if (state.view !== "home" || state.feedTab !== tab) return;
    /* The poll starts even if a comments box or the composer is open:
       the swap below is skipped in that case, but the poll still runs
       and surfaces the new posts with the pill. */
    state.feedNewestId = posts.reduce(function (m, p) { return p.id > m ? p.id : m; }, 0);
    startFeedPoll(tab);
    var feedNow = $("#feed");
    if (!feedNow) return;
    if (document.querySelector('[data-comments-box]:not(.hidden)')) return;
    if (state.composeOpen) return;
    var y = window.scrollY;
    feedNow.innerHTML = posts.length ? feedWithAds(posts) : '<div class="page muted">' + esc(t("noPosts")) + "</div>";
    bindPostCards(feedNow);
    window.scrollTo(0, y);
  } catch (e) {
    if (!cached || !cached.length) {
      feed.innerHTML = '<div class="page"><p class="err-msg">' + esc(e.message) + '</p><button class="btn-accent" onclick="location.reload()">' + esc(t("retry")) + "</button></div>";
    }
    /* With a cache on screen a failed refresh stays silent — the user
       keeps reading the cached feed and the next open retries. */
    if (cached && cached.length) state.feedNewestId = cached.reduce(function (m, p) { return p.id > m ? p.id : m; }, 0);
    startFeedPoll(tab);
  }
}
/* Live feed: every 30s the home feed quietly asks the server only for
   posts newer than the newest one on screen (since_id), so the poll is
   cheap — it never re-fetches the whole feed. At the very top the new
   posts slide in automatically; scrolled down, a "new posts" pill
   appears instead (tapping it inserts them and jumps to the top) — no
   scroll jump while reading. Skipped while a comments box or the
   composer is open, or the tab is hidden; coming back to a visible tab
   re-checks at once. (CODERS_FEED_POLL_MS is a test seam only.) */
var FEED_POLL_MS = window.CODERS_FEED_POLL_MS || 30000;
function startFeedPoll(tab) {
  stopFeedPoll();
  state.feedTimer = setInterval(function () { pollFeed(tab); }, FEED_POLL_MS);
  if (!state._feedVisBound) {
    state._feedVisBound = true;
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && state.view === "home") pollFeed(state.feedTab);
    });
  }
}
function stopFeedPoll() {
  if (state.feedTimer) { clearInterval(state.feedTimer); state.feedTimer = null; }
}
function dedupPosts(list) {
  var seenIds = {};
  return (list || []).filter(function (p) { if (!p || seenIds[p.id]) return false; seenIds[p.id] = true; return true; });
}
function feedTopId() {
  var top = state.feedNewestId || 0;
  var feedEl = $("#feed");
  if (feedEl) $$("[data-post]", feedEl).forEach(function (el) {
    var n = Number(el.getAttribute("data-post"));
    if (n > top) top = n;
  });
  return top;
}
function prependFeedPosts(feedEl, posts) {
  var tmp = document.createElement("div");
  tmp.innerHTML = posts.map(postCardHtml).join("");
  while (tmp.firstChild) feedEl.insertBefore(tmp.firstChild, feedEl.firstChild);
  bindPostCards(feedEl);
  posts.forEach(function (p) { if (p.id > (state.feedNewestId || 0)) state.feedNewestId = p.id; });
}
async function pollFeed(tab) {
  if (state.view !== "home" || state.feedTab !== tab) return stopFeedPoll();
  if (document.hidden || state.composeOpen || state._feedPolling) return;
  if (document.querySelector('[data-comments-box]:not(.hidden)')) return;
  var feedEl = $("#feed"); if (!feedEl) return;
  state._feedPolling = true;
  try {
    var sinceId = feedTopId();
    var d = await api("/api/feed?tab=" + tab + "&limit=50" + (sinceId > 0 ? "&since_id=" + sinceId : ""));
    var posts = dedupPosts(d.posts || []);
    if (!posts.length) return;
    var cached = readFeedCache(tab);
    if (cached) writeFeedCache(tab, dedupPosts(posts.concat(cached)));
    if (state.view !== "home" || state.feedTab !== tab) return;
    var feedNow = $("#feed"); if (!feedNow) return;
    var seen = {};
    $$("[data-post]", feedNow).forEach(function (el) { seen[el.getAttribute("data-post")] = true; });
    var fresh = posts.filter(function (p) { return !seen[p.id]; });
    var pill = $("#new-posts-pill");
    if (pill && pill._posts) fresh = dedupPosts(fresh.concat(pill._posts.filter(function (p) { return !seen[p.id]; })));
    if (!fresh.length) return;
    if (window.scrollY < 10) {
      if (pill) pill.remove();
      prependFeedPosts(feedNow, fresh);
    } else {
      if (!pill) {
        pill = document.createElement("button");
        pill.id = "new-posts-pill";
        pill.className = "new-posts-pill";
        pill.onclick = function () {
          var f = $("#feed"); if (!f || !pill._posts) return;
          prependFeedPosts(f, pill._posts);
          pill.remove();
          window.scrollTo(0, 0);
        };
        feedNow.parentElement.insertBefore(pill, feedNow);
      }
      pill._posts = fresh;
      pill.textContent = "↑ " + t("newPosts") + " (" + fresh.length + ")";
    }
  } catch (e) { /* silent — the next poll retries */ }
  finally { state._feedPolling = false; }
}

/* ---------- compose (X-style floating modal) ---------- */
function freshCompose() {
  return { type: "text", content: "", code: "", codeLang: "javascript", pollOptions: ["", ""], images: [], video: null, scheduledDate: "", scheduledTime: "", disclosePaid: false, discloseAi: false, replyPolicy: "everyone", replyMenu: false, emojiOpen: false, emojiCat: "koby", emojiQuery: "", gifOpen: false, communityId: null, quote: null };
}
/* The composer is a centered floating modal over the current view (like X
   on the web) — it never navigates away from the feed. state.composeOpen
   drives it: render() draws the underlying view, then the modal on top.
   The URL never changes to a compose page. */
function openCompose(communityId) { if (!requireLogin()) return; state.compose = freshCompose(); if (communityId) state.compose.communityId = communityId; state.composeOpen = true; state.composeFocus = true; render(); }
/* Quote mode: share a post with your own comment above it (X-style).
   The quoted post is fetched fresh, then the compose modal opens with
   a preview box; publishing sends quote_id. */
function openQuote(postId) {
  if (!requireLogin()) return;
  api("/api/posts/" + postId).then(function (d) {
    var q = d.post || null;
    if (!q) { toast(t("errorGeneric")); return; }
    state.compose = freshCompose();
    state.compose.quote = { id: q.id, authorName: (q.author || {}).name || "", authorHandle: (q.author || {}).handle || "", snippet: String(q.content || "").slice(0, 120) };
    state.composeOpen = true; state.composeFocus = true;
    render();
  }).catch(function (e) { toast(e.message); });
}
function composeDirty(c) {
  if (!c) return false;
  return !!(c.content.trim() || c.code.trim() || c.images.length || c.video ||
    c.pollOptions.some(function (o) { return o.trim(); }) ||
    c.scheduledDate || c.scheduledTime || c.disclosePaid || c.discloseAi || c.quote);
}
function closeCompose() {
  var c = state.compose;
  if (c && composeDirty(c) && !confirm(t("discardDraft"))) return;
  state.composeOpen = false; state.compose = null;
  render();
}
/* Mirrors the publish validation below: the نشر button is grey/disabled
   while the draft has nothing postable, filled once it does. */
function composeCanPost(c) {
  if (!c) return false;
  if (c.type === "poll") return c.pollOptions.map(function (s) { return s.trim(); }).filter(Boolean).length >= 2;
  if (c.type === "code") return !!c.code.trim();
  return !!(c.content.trim() || c.images.length || c.video || c.quote);
}
function updatePostBtn() {
  var b = $("#cp-post"); if (!b) return;
  b.disabled = !composeCanPost(state.compose);
}
/* Rebuild only the modal (not the page behind it) after a composer
   interaction — the feed underneath must not reload or flicker. */
function rerenderModal() {
  var old = document.getElementById("compose-modal-root"); if (old) old.remove();
  renderComposeModal();
}
function renderComposeModal() {
  var c = state.compose || (state.compose = freshCompose());
  /* Communities the user joined (for the optional "post in community"
     picker). Loaded once per session; the modal rerenders when it lands. */
  if (state.myCommunities === null) {
    state.myCommunities = [];
    api("/api/communities").then(function (d) {
      state.myCommunities = (d.communities || []).filter(function (cm) { return cm.isMember; });
      if (state.composeOpen) rerenderModal();
    }).catch(function () {});
  }
  var rpLabels = { everyone: t("rpEveryone"), following: t("rpFollowing"), followers_and_following: t("rpFollowersFollowing"), mentioned: t("rpMentioned"), verified: t("rpVerified") };
  var html = '<div class="compose-modal-back" id="compose-modal-back"><div class="compose-modal" role="dialog" aria-modal="true">' +
    '<div class="compose-modal-head">' +
    '<button class="modal-x" id="cp-close" aria-label="' + escAttr(t("close")) + '">✕</button>' +
    '<button class="link-btn" id="cp-sched-link">' + esc(t("scheduled")) + "</button></div>" +
    '<div class="compose-modal-body"><div class="compose-row">' +
    avatarHtml(state.user) +
    '<div class="compose-main">' +
    '<div class="type-switch">' +
    '<button class="' + (c.type === "text" ? "on" : "") + '" data-ctype="text">' + esc(t("typeText")) + "</button>" +
    '<button class="' + (c.type === "code" ? "on" : "") + '" data-ctype="code">' + esc(t("typeCode")) + "</button>" +
    '<button class="' + (c.type === "poll" ? "on" : "") + '" data-ctype="poll">' + esc(t("typePoll")) + "</button></div>" +
    '<textarea id="cp-content" maxlength="500" placeholder="' + escAttr(t("whatsHappening")) + '">' + esc(c.content) + "</textarea>";
  if (c.quote) {
    html += '<div class="quote-preview"><div class="quote-preview-body"><b>' + esc(c.quote.authorName) + '</b> <span class="muted">@' + esc(c.quote.authorHandle) + "</span>" +
      (c.quote.snippet ? '<div class="muted small">' + esc(c.quote.snippet) + "</div>" : "") + '</div><button class="modal-x" id="cp-quote-rm" title="' + escAttr(t("removeQuote")) + '">✕</button></div>';
  }
  if (state.myCommunities && state.myCommunities.length) {
    html += '<label>' + esc(t("communities")) + '</label><select id="cp-community"><option value="">—</option>' +
      state.myCommunities.map(function (cm) { return '<option value="' + cm.id + '"' + (String(c.communityId) === String(cm.id) ? " selected" : "") + ">" + esc(cm.name) + "</option>"; }).join("") + "</select>";
  }
  if (c.type === "code") {
    html += '<label>' + esc(t("codeLang")) + '</label><select id="cp-lang">' +
      ["javascript", "typescript", "python", "java", "c", "cpp", "csharp", "go", "rust", "php", "ruby", "swift", "kotlin", "html", "css", "sql", "bash", "other"].map(function (l) { return '<option value="' + l + '"' + (c.codeLang === l ? " selected" : "") + ">" + l + "</option>"; }).join("") + "</select>" +
      '<label>' + esc(t("typeCode")) + '</label><textarea id="cp-code" dir="ltr" style="text-align:left;font-family:monospace" placeholder="' + escAttr(t("codePh")) + '">' + esc(c.code) + "</textarea>";
  }
  if (c.type === "poll") {
    html += '<label>' + esc(t("typePoll")) + "</label>" + c.pollOptions.map(function (o, i) {
      return '<div style="margin-bottom:8px"><input type="text" maxlength="40" data-poll="' + i + '" placeholder="' + escAttr(t("pollOption")) + " " + (i + 1) + '" value="' + escAttr(o) + '"></div>';
    }).join("");
    if (c.pollOptions.length < 4) html += '<button class="btn-ghost" id="cp-addopt">' + esc(t("addOption")) + "</button>";
  }
  if (c.images.length) {
    html += '<div class="thumbs">' + c.images.map(function (src, i) {
      return '<div class="th"><img src="' + escAttr(src) + '"><button data-rmimg="' + i + '">✕</button></div>';
    }).join("") + "</div>";
  }
  if (c.video) html += '<div class="video-preview"><video class="protected-video" src="' + escAttr(c.video) + '" controls controlsList="nodownload noremoteplayback" disablepictureinpicture playsinline preload="metadata"></video><button data-rmvideo="1" aria-label="✕">✕</button></div>';
  html += '<div class="reply-menu"><button class="reply-line" id="cp-rp-btn">' + ICONS.globe + " " + esc(rpLabels[c.replyPolicy]) + " ▾</button>" +
    (c.replyMenu ? '<div class="menu">' + Object.keys(rpLabels).map(function (k) { return '<button data-rp="' + k + '" class="' + (c.replyPolicy === k ? "on" : "") + '">' + esc(rpLabels[k]) + "</button>"; }).join("") + "</div>" : "") + "</div>" +
    (c.emojiOpen ? '<div class="emoji-picker" id="cp-emoji-picker">' +
      '<input type="text" id="cp-emoji-search" class="emoji-search" placeholder="' + escAttr(t("emojiSearch")) + '" value="' + escAttr(c.emojiQuery || "") + '">' +
      '<div class="emoji-tabs">' + EMOJI_CATS.map(function (cat) {
        return '<button type="button" class="emoji-tab' + (c.emojiCat === cat.id ? " on" : "") + '" data-ecat="' + cat.id + '" title="' + escAttr(t(cat.label)) + '">' + cat.icon + "</button>";
      }).join("") + "</div>" +
      '<div class="emoji-cat-title" id="cp-emoji-title">' + esc(emojiTitleText(c)) + "</div>" +
      '<div class="emoji-grid" id="cp-emoji-grid">' + emojiGridHtml(c) + "</div>" +
      "</div>" : "") +
    (c.gifOpen ? '<div class="gif-picker" id="cp-gif-picker">' +
      '<div class="gif-cat-title">' + esc(t("gifPick")) + "</div>" +
      '<div class="gif-grid" id="cp-gif-grid">' + gifGridHtml() + "</div>" +
      "</div>" : "") +
    '<div class="toggle-row"><span>' + esc(t("schedule")) + '</span><input type="checkbox" id="cp-sched-on" ' + (c.scheduledDate || c.scheduledTime ? "checked" : "") + "></div>" +
    '<div id="cp-sched" class="' + ((c.scheduledDate || c.scheduledTime) ? "" : "hidden") + '"><div class="sched-row"><input type="date" id="cp-date" value="' + escAttr(c.scheduledDate) + '"><input type="time" id="cp-time" value="' + escAttr(c.scheduledTime) + '"></div></div>' +
    '<label>' + esc(t("disclose")) + "</label>" +
    '<label class="check-row"><input type="checkbox" id="cp-paid" ' + (c.disclosePaid ? "checked" : "") + "> " + esc(t("disclosePaid")) + "</label>" +
    '<label class="check-row"><input type="checkbox" id="cp-ai" ' + (c.discloseAi ? "checked" : "") + "> " + esc(t("discloseAi")) + "</label>" +
    '<div id="cp-err" class="err-msg" style="margin-top:10px"></div>' +
    "</div></div></div>" +
    '<div class="compose-modal-foot"><div class="compose-tools">' +
    '<input type="file" id="cp-file" accept="image/*" multiple class="hidden">' +
    '<input type="file" id="cp-vfile" accept="video/mp4,video/webm,video/quicktime" class="hidden">' +
    '<button class="tool-btn" id="cp-video" title="' + escAttr(t("addVideo")) + '">🎬</button>' +
    '<button class="tool-btn" id="cp-img" title="' + escAttr(t("addImages")) + '">' + ICONS.image + "</button>" +
    '<button class="tool-btn' + (c.gifOpen ? " on" : "") + '" id="cp-gif" title="' + escAttr(t("gif")) + '">' + ICONS.gif + "</button>" +
    '<button class="tool-btn' + (c.type === "poll" ? " on" : "") + '" id="cp-poll" title="' + escAttr(t("typePoll")) + '">' + ICONS.poll + "</button>" +
    '<button class="tool-btn' + (c.emojiOpen ? " on" : "") + '" id="cp-emoji" title="' + escAttr(t("emoji")) + '">' + ICONS.smile + "</button>" +
    '<button class="tool-btn" id="cp-sched-btn" title="' + escAttr(t("schedule")) + '">' + ICONS.clock + "</button>" +
    '<button class="tool-btn" disabled title="' + escAttr(t("locationSoon")) + '">' + ICONS.pin + "</button>" +
    '</div><button class="btn-post" id="cp-post">' + esc(t("post")) + "</button></div>" +
    "</div></div>";
  var root = document.createElement("div");
  root.id = "compose-modal-root";
  root.innerHTML = html;
  document.body.appendChild(root);
  /* Tap outside the emoji picker (on a plain modal area) closes it.
     Clicks on controls are ignored here — their own handlers run and the
     picker stays put, so e.g. tapping Post can never be swallowed by a
     stray rerender while the request is in flight. */
  root.addEventListener("click", function (ev) {
    var cc = state.compose;
    if (!cc || (!cc.emojiOpen && !cc.gifOpen)) return;
    var tg = ev.target;
    if (!tg || !tg.closest) return;
    if (tg.closest("#cp-emoji-picker") || tg.closest("#cp-emoji") || tg.closest("#cp-gif-picker") || tg.closest("#cp-gif")) return;
    if (tg.closest("button, input, textarea, select, a, label")) return;
    cc.emojiOpen = false; cc.gifOpen = false; rerenderModal();
  });
  var back = $("#compose-modal-back");
  back.onclick = function (ev) { if (ev.target === back) closeCompose(); };
  $("#cp-close").onclick = function () { closeCompose(); };
  $("#cp-sched-link").onclick = function () {
    if (state.compose && composeDirty(state.compose) && !confirm(t("discardDraft"))) return;
    state.composeOpen = false; state.compose = null;
    go("scheduled");
  };
  var qrm = $("#cp-quote-rm"); if (qrm) qrm.onclick = function () { c.quote = null; rerenderModal(); };
  $$("[data-ctype]").forEach(function (b) { b.onclick = function () { c.type = b.getAttribute("data-ctype"); c.content = $("#cp-content").value; rerenderModal(); }; });
  var csel = $("#cp-community"); if (csel) csel.addEventListener("change", function (ev) { c.communityId = ev.target.value ? Number(ev.target.value) : null; });
  $("#cp-content").addEventListener("input", function (ev) { c.content = ev.target.value; updatePostBtn(); });
  var cl = $("#cp-lang"); if (cl) cl.addEventListener("change", function (ev) { c.codeLang = ev.target.value; });
  var cc = $("#cp-code"); if (cc) cc.addEventListener("input", function (ev) { c.code = ev.target.value; updatePostBtn(); });
  $$("[data-poll]").forEach(function (inp) { inp.addEventListener("input", function (ev) { c.pollOptions[Number(inp.getAttribute("data-poll"))] = ev.target.value; updatePostBtn(); }); });
  var ao = $("#cp-addopt"); if (ao) ao.onclick = function () { c.pollOptions.push(""); rerenderModal(); };
  $("#cp-img").onclick = function () { $("#cp-file").click(); };
  $("#cp-file").addEventListener("change", function (ev) {
    handleImageFiles(ev.target.files, c.images, 4).then(function (list) { c.images = list; rerenderModal(); });
  });
  $$("[data-rmimg]").forEach(function (b) { b.onclick = function () { c.images.splice(Number(b.getAttribute("data-rmimg")), 1); rerenderModal(); }; });
  var vbtn = $("#cp-video"); if (vbtn) vbtn.onclick = function () { $("#cp-vfile").click(); };
  var vfile = $("#cp-vfile"); if (vfile) vfile.addEventListener("change", async function (ev) {
    var uri = await pickVideoFile(ev.target.files[0]); if (uri) { c.video = uri; rerenderModal(); }
  });
  var rmv = $("[data-rmvideo]"); if (rmv) rmv.onclick = function () { c.video = null; rerenderModal(); };
  var schedOn = $("#cp-sched-on");
  schedOn.addEventListener("change", function () { $("#cp-sched").classList.toggle("hidden", !schedOn.checked); if (!schedOn.checked) { c.scheduledDate = ""; c.scheduledTime = ""; } });
  $("#cp-sched-btn").onclick = function () { schedOn.checked = !schedOn.checked; schedOn.dispatchEvent(new Event("change")); };
  $("#cp-poll").onclick = function () { c.type = c.type === "poll" ? "text" : "poll"; c.content = $("#cp-content").value; rerenderModal(); };
  var emBtn = $("#cp-emoji");
  if (emBtn) emBtn.onclick = function () { c.content = $("#cp-content").value; c.emojiOpen = !c.emojiOpen; if (c.emojiOpen) c.gifOpen = false; rerenderModal(); };
  var gifBtn = $("#cp-gif");
  if (gifBtn) gifBtn.onclick = function () { c.content = $("#cp-content").value; c.gifOpen = !c.gifOpen; if (c.gifOpen) { c.emojiOpen = false; loadGifPack(c); } rerenderModal(); };
  bindGifGrid(c);
  var emSearch = $("#cp-emoji-search");
  if (emSearch) emSearch.addEventListener("input", function (ev) { c.emojiQuery = ev.target.value; refreshEmojiGrid(c); });
  $$("[data-ecat]").forEach(function (b) {
    b.onclick = function () {
      c.emojiCat = b.getAttribute("data-ecat"); c.emojiQuery = "";
      var s = $("#cp-emoji-search"); if (s) s.value = "";
      $$(".emoji-tab").forEach(function (tb) { tb.classList.toggle("on", tb === b); });
      refreshEmojiGrid(c);
    };
  });
  bindEmojiGrid();
  $("#cp-paid").addEventListener("change", function (ev) { c.disclosePaid = ev.target.checked; });
  $("#cp-ai").addEventListener("change", function (ev) { c.discloseAi = ev.target.checked; });
  var rpBtn = $("#cp-rp-btn");
  rpBtn.onclick = function () { c.replyMenu = !c.replyMenu; rerenderModal(); };
  $$("[data-rp]").forEach(function (b) { b.onclick = function () { c.replyPolicy = b.getAttribute("data-rp"); c.replyMenu = false; rerenderModal(); }; });
  $("#cp-post").onclick = function () {
    c.content = $("#cp-content").value.trim();
    if (c.type === "code") c.code = ($("#cp-code") ? $("#cp-code").value : "").trim();
    var err = $("#cp-err");
    if (!c.content && c.type === "text" && !c.images.length && !c.video && !c.quote) { err.textContent = t("contentEmpty"); return; }
    if (c.type === "code" && !c.code) { err.textContent = t("codeEmpty"); return; }
    var opts = c.pollOptions.map(function (s) { return s.trim(); }).filter(Boolean);
    if (c.type === "poll" && opts.length < 2) { err.textContent = t("pollNeed2"); return; }
    var bodyReq = { type: c.type, content: c.content, images: c.images, video: c.video, replyPolicy: c.replyPolicy, disclosePaid: c.disclosePaid, discloseAi: c.discloseAi };
    if (c.communityId) bodyReq.community_id = c.communityId;
    if (c.quote) bodyReq.quote_id = c.quote.id;
    if (c.type === "code") { bodyReq.code = c.code; bodyReq.codeLang = c.codeLang; }
    if (c.type === "poll") bodyReq.pollOptions = opts;
    var schedOn2 = $("#cp-sched-on").checked;
    if (schedOn2) {
      var dval = $("#cp-date").value, tval = $("#cp-time").value;
      if (!dval || !tval) { err.textContent = t("scheduledPast"); return; }
      var dt = new Date(dval + "T" + tval + ":00");
      if (isNaN(dt.getTime()) || dt.getTime() <= Date.now()) { err.textContent = t("scheduledPast"); return; }
      bodyReq.scheduledFor = dt.toISOString();
    }
    api("/api/posts", { method: "POST", body: bodyReq }).then(function () {
      state.composeOpen = false; state.compose = null;
      toast(schedOn2 ? t("scheduledOk") : t("postedOk"));
      go(schedOn2 ? "scheduled" : "home");
    }).catch(function (e) { err.textContent = e.message; });
  };
  updatePostBtn();
  if (state.composeFocus) { state.composeFocus = false; var ta = $("#cp-content"); if (ta) ta.focus(); }
}

/* ---------- scheduled ---------- */
async function renderScheduled() {
  layout('<div class="topbar"><h1>' + esc(t("scheduledList")) + '</h1></div><div id="sched-list"><div class="page muted">' + esc(t("loading")) + "</div></div>");
  var el = $("#sched-list");
  try {
    var d = await api("/api/scheduled"); var posts = d.posts || [];
    el.innerHTML = posts.length ? posts.map(function (p) {
      return '<div class="post"><div class="post-body"><div class="small muted">' + esc(t("scheduledAt")) + " " + fmtDateTime(p.created_at) + "</div>" +
        (p.content ? '<div class="post-text">' + linkify(p.content) + "</div>" : "") +
        '<button class="btn btn-danger" data-cancel-sched="' + p.id + '">' + esc(t("cancelScheduled")) + "</button></div></div>";
    }).join("") : '<div class="page muted">' + esc(t("noScheduled")) + "</div>";
    $$("[data-cancel-sched]", el).forEach(function (b) {
      b.onclick = function () {
        if (!confirm(t("cancelScheduledConfirm"))) return;
        api("/api/scheduled/" + b.getAttribute("data-cancel-sched"), { method: "DELETE" }).then(function () { render(); }).catch(function (e) { toast(e.message); });
      };
    });
  } catch (e) { el.innerHTML = '<div class="page err-msg">' + esc(e.message) + "</div>"; }
}

/* ---------- people ---------- */
async function renderPeople() {
  layout('<div class="topbar"><h1>' + esc(t("peopleTitle")) + '</h1></div><div class="page"><p class="muted">' + esc(t("peopleSub")) + '</p><div id="people-list"><div class="muted">' + esc(t("loading")) + "</div></div></div>");
  var el = $("#people-list");
  try {
    var d = await api("/api/people"); var people = d.people || [];
    el.innerHTML = people.length ? people.map(function (u) {
      return '<div class="sugg-row" style="border-bottom:1px solid var(--border)">' + avatarHtml(u) +
        '<div class="who"><div class="nm"><a href="#/profile/' + escAttr(u.handle) + '" style="color:var(--text)">' + esc(u.name) + '</a>' + verifiedBadge(u) + '</div><div class="hd">@' + esc(u.handle) + (u.bio ? " • " + esc(u.bio) : "") + "</div></div>" +
        '<button class="btn' + (u.isFollowing ? " btn-outline" : "") + '" data-follow="' + u.id + '">' + esc(u.isFollowing ? t("following") : t("follow")) + "</button></div>";
    }).join("") : '<p class="muted">' + esc(t("noResults")) + "</p>";
    $$("[data-follow]", el).forEach(function (b) {
      b.onclick = function () {
        api("/api/users/" + b.getAttribute("data-follow") + "/follow", { method: "POST" }).then(function (r) {
          b.textContent = r.following ? t("following") : t("follow");
          b.classList.toggle("btn-outline", !!r.following);
        }).catch(function (e) { toast(e.message); });
      };
    });
  } catch (e) { el.innerHTML = '<div class="err-msg">' + esc(e.message) + "</div>"; }
}

/* ---------- profile ---------- */
async function renderProfile(handle) {
  handle = handle || (state.user && state.user.handle);
  layout('<div class="topbar"><h1>' + esc(t("profile")) + '</h1></div><div id="profile-wrap"><div class="page muted">' + esc(t("loading")) + "</div></div>");
  var wrap = $("#profile-wrap");
  try {
    var results = await Promise.all([
      api("/api/profile/" + encodeURIComponent(handle)),
      // Portfolio loads separately (one parallel fetch) so the profile
      // response stays unchanged; an empty portfolio is not an error.
      api("/api/profile/" + encodeURIComponent(handle) + "/portfolio").catch(function () { return { skills: [], experience: [], projects: [] }; }),
    ]);
    var d = results[0], pf = results[1];
    var p = d.profile, stats = d.stats || {}, posts = d.posts || [], links = d.links || [];
    var isOwner = state.user && state.user.id === p.id;
    /* Photo privacy: the cover stays visible to everyone. A viewer
       outside the cover's audience sees the real photo with a blue ring
       + a lock badge at the bottom; tapping it shows a "خاص" pill
       instead of opening the lightbox. No cover at all still shows the
       default gradient — there is nothing to protect. */
    var coverProtected = p.cover_visible === false;
    var coverHtml = p.cover ? '<img src="' + escAttr(p.cover) + '" alt=""' + (coverProtected ? ' draggable="false"' : '') + '>' : "";
    var linksHtml = links.length ? '<div class="social-links">' + links.map(function (l) {
      return '<a href="' + escAttr(l.url) + '" target="_blank" rel="noopener">' + brandIcon(l.platform) + "<span>" + esc(l.platform) + "</span></a>";
    }).join("") + "</div>" : "";
    var skills = pf.skills || [], expList = pf.experience || [], projList = pf.projects || [];
    // Portfolio (CV): three sections under the bio/stats, before the
    // posts. Empty sections are hidden for visitors; the owner sees an
    // "add" link to the Settings editor for each one.
    function pfSection(title, inner, emptyMsg) {
      var has = !!inner;
      if (!has && !isOwner) return "";
      return '<div class="pf-section"><div class="pf-section-head"><h3>' + esc(title) + "</h3>" +
        (isOwner ? '<button class="link-btn pf-add">' + esc(t("portfolioAdd")) + "</button>" : "") + "</div>" +
        (has ? inner : '<p class="muted small">' + esc(emptyMsg) + "</p>") + "</div>";
    }
    var skillsHtml = skills.length ? '<div class="skill-chips">' + skills.map(function (s) { return '<span class="skill-chip">' + esc(s.skill) + "</span>"; }).join("") + "</div>" : "";
    var expHtml = expList.length ? expList.map(function (x) {
      return '<div class="exp-item"><div class="exp-title">' + esc(x.title) + " — " + esc(x.company) + '</div>' +
        '<div class="muted small">' + fmtDate(x.start_date) + " – " + (x.end_date ? fmtDate(x.end_date) : esc(t("expPresent"))) + "</div>" +
        (x.description ? '<div class="small" style="white-space:pre-wrap">' + esc(x.description) + "</div>" : "") + "</div>";
    }).join("") : "";
    var projHtml = projList.length ? projList.map(function (pr) {
      return '<div class="proj-card"><div class="proj-title">' + esc(pr.title) + "</div>" +
        (pr.description ? '<div class="small" style="white-space:pre-wrap">' + esc(pr.description) + "</div>" : "") +
        (pr.url ? '<a href="' + escAttr(pr.url) + '" target="_blank" rel="noopener" class="small">' + esc(pr.url) + "</a>" : "") + "</div>";
    }).join("") : "";
    var portfolioHtml = pfSection(t("skills"), skillsHtml, t("noSkills"))
      + pfSection(t("experience"), expHtml, t("noExperience"))
      + pfSection(t("projects"), projHtml, t("noProjects"));
    wrap.innerHTML =
      '<div class="cover pf-cover-view' + (coverProtected ? " cover-protected" : "") + (p.verified ? " cover-verified" : "") + '" id="pf-cover-view" role="button" tabindex="0" aria-label="' + escAttr(coverProtected ? t("coverPrivate") : t("viewCover")) + '">' + coverHtml +
      (coverProtected ? '<span class="cover-lock-badge">' + LOCK_SVG + '</span><span class="cover-private-badge" id="pf-cover-private">' + esc(t("coverPrivate")) + '</span>' : "") +
      (isOwner ? '<div class="cover-menu-wrap"><button class="cover-menu-btn" id="pf-cover-menu" title="' + escAttr(t("changeCover")) + '"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg></button><div class="cover-menu hidden" id="pf-cover-menu-list"><button id="pf-cover">' + esc(t("changeCover")) + "</button>" + (p.cover ? '<button id="pf-cover-rm" class="danger">' + esc(t("removeCover")) + "</button>" : "") + "</div></div><input type=\"file\" id=\"pf-cover-file\" accept=\"image/*\" class=\"hidden\">" : "") + "</div>" +
      '<div class="profile-head' + (p.verified ? " profile-verified" : "") + '"><div class="av-row"><div style="position:relative">' +
      (p.avatar && p.avatar_visible !== false ? '<button type="button" class="pf-avatar-view" id="pf-avatar-view" aria-label="' + escAttr(t("viewAvatar")) + '">' + avatarHtml(p, "avatar-lg") + '</button>' : avatarHtml(p, "avatar-lg")) +
      (isOwner ? '<button class="btn btn-outline" id="pf-avatar" style="margin-top:8px">' + esc(t("changeAvatar")) + '</button><input type="file" id="pf-avatar-file" accept="image/*" class="hidden">' : "") + "</div>" +
      (isOwner ? '<button class="btn btn-outline" id="pf-edit">' + esc(t("editProfile")) + "</button>"
        : '<div style="display:flex;gap:8px"><button class="btn" id="pf-follow">' + esc(d.isFollowing ? t("following") : t("follow")) + '</button><button class="btn btn-outline" id="pf-msg">' + esc(t("message")) + "</button></div>") + "</div>" +
      '<h2 style="margin:12px 0 0">' + esc(p.name) + ' ' + verifiedBadge(p) + verifiedChip(p) + '</h2><div class="muted">@' + esc(p.handle) + "</div>" +
      (p.bio ? '<p style="white-space:pre-wrap">' + esc(p.bio) + "</p>" : "") +
      '<div class="muted small">' + (p.location ? esc(p.location) + " • " : "") + (p.website ? '<a href="' + escAttr(p.website) + '" target="_blank" rel="noopener">' + esc(p.website) + "</a> • " : "") + esc(t("joinedOn")) + " " + fmtDate(p.created_at) + "</div>" +
      (isOwner && p.dob ? '<div class="small muted">' + esc(t("birthDate")) + ": " + fmtDate(p.dob) + (p.gender ? " • " + esc(t(p.gender === "male" ? "male" : "female")) : "") + "</div>" : "") +
      linksHtml +
      '<div class="stat-row"><span><b>' + stats.posts + "</b> " + esc(t("posts")) + "</span><span><b>" + stats.followers + "</b> " + esc(t("followers")) + "</span><span><b>" + stats.following + "</b> " + esc(t("followingCount")) + "</span></div>" +
      (PETS_ENABLED ? petCardHtml(d.pet, p, isOwner) : "") +
      (isOwner ? '<div style="margin-top:14px"><button class="link-btn" id="pf-analytics">' + esc(t("myAnalytics")) + "</button></div>" : "") +
      (isOwner ? '<div style="margin-top:14px"><button class="link-btn" id="pf-links">' + esc(t("links")) + " (" + links.length + "/12) • " + esc(t("editProfile")) + "</button></div>" : "") +
      portfolioHtml +
      "</div>" +
      '<div id="pf-posts">' + (posts.length ? posts.map(postCardHtml).join("") : '<div class="page muted">' + esc(t("noPosts")) + "</div>") + "</div>";
    bindPostCards(wrap);
    if (PETS_ENABLED) bindPetCard(p.handle, isOwner, d.pet);
    $$(".pf-add", wrap).forEach(function (b) { b.onclick = function () { go("settings"); }; });
    var ed = $("#pf-edit"); if (ed) ed.onclick = function () { state.modal = { type: "editProfile", user: p }; render(); };
    var fol = $("#pf-follow"); if (fol) fol.onclick = function () {
      api("/api/users/" + p.id + "/follow", { method: "POST" }).then(function (r) { fol.textContent = r.following ? t("following") : t("follow"); render(); }).catch(function (e) { toast(e.message); });
    };
    var pm = $("#pf-msg"); if (pm) pm.onclick = function () {
      api("/api/conversations", { method: "POST", body: { userId: p.id } }).then(function (dd) { go("chat", dd.conversation.id); }).catch(function (e) { toast(e.message); });
    };
    var pa = $("#pf-analytics"); if (pa) pa.onclick = function () { go("myAnalytics"); };
    var cv = $("#pf-cover-view");
    if (cv) {
      var openCv = function () { state.modal = { type: "coverView", src: p.cover || null, name: p.name }; render(); };
      /* Tapping the cover as a viewer outside the audience never opens
         the lightbox — it shows the "خاص" pill instead (fades in, hides
         after ~3s). Owner + allowed viewers open the lightbox as before. */
      var showCoverPrivate = function () {
        var b = $("#pf-cover-private");
        if (!b) return;
        b.classList.add("show");
        if (cv._privTimer) clearTimeout(cv._privTimer);
        cv._privTimer = setTimeout(function () { b.classList.remove("show"); }, 3000);
      };
      cv.onclick = function (ev) { if (ev.target.closest && ev.target.closest(".cover-menu-wrap")) return; if (coverProtected) { showCoverPrivate(); return; } openCv(); };
      cv.onkeydown = function (ev) { if (ev.target !== cv) return; if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); if (coverProtected) showCoverPrivate(); else openCv(); } };
    }
    var cmenu = $("#pf-cover-menu"); if (cmenu) cmenu.onclick = function (ev) { ev.stopPropagation(); var l = $("#pf-cover-menu-list"); if (l) l.classList.toggle("hidden"); };
    var cf = $("#pf-cover"); if (cf) cf.onclick = function () { var l = $("#pf-cover-menu-list"); if (l) l.classList.add("hidden"); $("#pf-cover-file").click(); };
    var cfi = $("#pf-cover-file");
    if (cfi) cfi.addEventListener("change", function (ev) {
      var f = ev.target.files[0]; ev.target.value = ""; if (!f) return;
      if (!f.type || f.type.indexOf("image/") !== 0) { toast(t("errorGeneric")); return; }
      openCoverCrop(f);
    });
    var crm = $("#pf-cover-rm"); if (crm) crm.onclick = function () { var l = $("#pf-cover-menu-list"); if (l) l.classList.add("hidden"); api("/api/profile/cover", { method: "DELETE" }).then(function (dd) { state.user = dd.user; render(); toast(t("saved")); }).catch(function (e) { toast(e.message); }); };
    var av = $("#pf-avatar"); if (av) av.onclick = function () { $("#pf-avatar-file").click(); };
    var avv = $("#pf-avatar-view"); if (avv) avv.onclick = function () { state.modal = { type: "avatarView", src: p.avatar, name: p.name }; render(); };
    var avi = $("#pf-avatar-file");
    if (avi) avi.addEventListener("change", function (ev) {
      var f = ev.target.files[0]; ev.target.value = ""; if (!f) return;
      if (!f.type || f.type.indexOf("image/") !== 0) { toast(t("errorGeneric")); return; }
      openAvatarCrop(f);
    });
    var lk = $("#pf-links"); if (lk) lk.onclick = function () { go("settings"); };
  } catch (e) {
    wrap.innerHTML = '<div class="page"><p class="err-msg">' + esc(e.message) + '</p><button class="btn-accent" onclick="history.back()">' + esc(t("back")) + "</button></div>";
  }
}

/* ---------- bookmarks ---------- */
async function renderBookmarks() {
  layout('<div class="topbar"><h1>' + esc(t("bookmarks")) + '</h1></div><div id="bm-list"><div class="page muted">' + esc(t("loading")) + "</div></div>");
  var el = $("#bm-list");
  try {
    var d = await api("/api/bookmarks?limit=50"); var posts = d.posts || [];
    el.innerHTML = posts.length ? posts.map(postCardHtml).join("") : '<div class="page muted">' + esc(t("noBookmarks")) + "</div>";
    bindPostCards(el);
  } catch (e) { el.innerHTML = '<div class="page err-msg">' + esc(e.message) + "</div>"; }
}

/* ---------- settings ---------- */
function linksEditorHtml(links) {
  return links.map(function (l, i) {
    return '<div class="link-row"><select data-lplat="' + i + '">' + LINK_PLATFORMS.map(function (pl) { return '<option value="' + pl + '"' + (l.platform === pl ? " selected" : "") + ">" + pl + "</option>"; }).join("") + "</select>" +
      '<input type="text" dir="ltr" style="text-align:left" data-lurl="' + i + '" value="' + escAttr(l.url || "") + '" placeholder="https://…">' +
      '<button class="btn-ghost" data-lrm="' + i + '">✕</button></div>';
  }).join("");
}
/* ---------- settings: 2FA + portfolio helpers ---------- */
/* 2FA status box in Settings. The secret is never rendered here — it
   only appears once, inside the setup step, after /2fa/setup. */
function tfaBoxHtml() {
  var on = state.user && state.user.two_factor_enabled;
  if (on) return '<p class="ok-msg">✓ ' + esc(t("twoFactorOn")) + '</p>' +
    '<button class="btn-ghost" id="tfa-disable">' + esc(t("twoFactorDisable")) + "</button>";
  return '<p class="muted small">' + esc(t("twoFactorDesc")) + '</p>' +
    '<button class="btn-ghost" id="tfa-setup">' + esc(t("twoFactorSetup")) + "</button>";
}
function portfolioEditorHtml(pf) {
  var skills = pf.skills || [], expList = pf.experience || [], projList = pf.projects || [];
  return '<div class="group-title">' + esc(t("skills")) + ' <span class="muted small">(' + skills.length + "/20)</span></div>" +
    '<div class="skill-chips">' + skills.map(function (s) {
      return '<span class="skill-chip">' + esc(s.skill) + '<button data-skill-rm="' + s.id + '">✕</button></span>';
    }).join("") + "</div>" +
    '<div style="display:flex;gap:8px;margin-top:8px"><input id="pf-skill-in" type="text" placeholder="' + escAttr(t("skillPh")) + '" style="flex:1"><button class="btn-accent" id="pf-skill-add">' + esc(t("addSkill")) + "</button></div>" +
    '<div class="group-title" style="margin-top:16px">' + esc(t("experience")) + "</div>" +
    expList.map(function (x) {
      return '<div class="exp-item"><div class="exp-title">' + esc(x.title) + " — " + esc(x.company) + '</div>' +
        '<div class="muted small">' + fmtDate(x.start_date) + " – " + (x.end_date ? fmtDate(x.end_date) : esc(t("expPresent"))) + '</div>' +
        '<button class="btn-ghost" data-exp-rm="' + x.id + '" style="margin-top:4px">✕</button></div>';
    }).join("") +
    '<div style="margin-top:8px"><input id="pf-exp-title" type="text" placeholder="' + escAttr(t("expTitle")) + '">' +
    '<input id="pf-exp-company" type="text" placeholder="' + escAttr(t("expCompany")) + '" style="margin-top:6px">' +
    '<div style="display:flex;gap:8px;margin-top:6px"><input id="pf-exp-start" type="date" style="flex:1"><input id="pf-exp-end" type="date" style="flex:1"></div>' +
    '<textarea id="pf-exp-desc" placeholder="' + escAttr(t("expDesc")) + '" style="margin-top:6px"></textarea>' +
    '<button class="btn-accent" id="pf-exp-add" style="margin-top:6px">' + esc(t("addExperience")) + "</button></div>" +
    '<div class="group-title" style="margin-top:16px">' + esc(t("projects")) + "</div>" +
    projList.map(function (pr) {
      return '<div class="proj-card"><div class="proj-title">' + esc(pr.title) + "</div>" +
        (pr.url ? '<a href="' + escAttr(pr.url) + '" target="_blank" rel="noopener" class="small">' + esc(pr.url) + "</a>" : "") +
        '<div><button class="btn-ghost" data-proj-rm="' + pr.id + '" style="margin-top:4px">✕</button></div></div>';
    }).join("") +
    '<div style="margin-top:8px"><input id="pf-proj-title" type="text" placeholder="' + escAttr(t("projTitle")) + '">' +
    '<textarea id="pf-proj-desc" placeholder="' + escAttr(t("projDesc")) + '" style="margin-top:6px"></textarea>' +
    '<input id="pf-proj-url" type="text" dir="ltr" style="text-align:left;margin-top:6px" placeholder="' + escAttr(t("projUrl")) + '">' +
    '<button class="btn-accent" id="pf-proj-add" style="margin-top:6px">' + esc(t("addProject")) + "</button></div>";
}
async function renderSettings() {
  var links = [];
  try { var ld = await api("/api/profile/links"); links = ld.links || []; } catch (e) {}
  var portfolio = { skills: [], experience: [], projects: [] };
  try { portfolio = await api("/api/profile/" + encodeURIComponent(state.user.handle) + "/portfolio"); } catch (e) {}
  layout('<div class="topbar"><h1>' + esc(t("settings")) + '</h1></div><div class="page">' +
    '<h2 style="font-size:18px">' + esc(t("theme")) + '</h2><div class="type-switch"><button class="' + (state.theme === "dark" ? "on" : "") + '" id="set-dark">' + esc(t("dark")) + '</button><button class="' + (state.theme === "light" ? "on" : "") + '" id="set-light">' + esc(t("light")) + "</button></div>" +
    '<h2 style="font-size:18px;margin-top:20px">' + esc(t("language")) + '</h2><div class="type-switch"><button class="' + (state.lang === "ar" ? "on" : "") + '" id="set-ar">' + esc(t("arabic")) + '</button><button class="' + (state.lang === "en" ? "on" : "") + '" id="set-en">' + esc(t("english")) + "</button></div>" +
    '<h2 style="font-size:18px;margin-top:20px">' + esc(t("verificationTitle")) + '</h2><div id="verify-box"><div class="muted small">' + esc(t("loading")) + '</div></div>' +
    '<h2 style="font-size:18px;margin-top:20px">' + esc(t("notifications")) + '</h2>' +
    '<p class="muted small">' + esc(t("pushSettingsDesc")) + '</p>' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn-ghost" id="set-push-on">' + esc(t("pushEnable")) + '</button>' +
    '<button class="btn-ghost" id="set-push-off">' + esc(t("pushDisable")) + '</button></div>' +
    '<p class="muted small" style="margin-top:14px">' + esc(t("reminderEmailDesc")) + '</p>' +
    '<div class="type-switch"><button id="set-reminder-on" class="' + (!(state.user && state.user.reminder_email_opt_out) ? "on" : "") + '">' + esc(t("reminderEmailOn")) + '</button>' +
    '<button id="set-reminder-off" class="' + ((state.user && state.user.reminder_email_opt_out) ? "on" : "") + '">' + esc(t("reminderEmailOff")) + '</button></div>' +
    (PETS_ENABLED ? '<h2 style="font-size:18px;margin-top:20px">' + esc(t("petMyPet")) + '</h2><div id="pet-settings">' + petSettingsHtml() + '</div>' : '') +
    '<h2 style="font-size:18px;margin-top:20px">' + esc(t("security")) + '</h2><div id="tfa-box">' + tfaBoxHtml() + "</div>" +
    '<h2 style="font-size:18px;margin-top:20px">' + esc(t("portfolio")) + '</h2><div id="pf-editor"></div>' +
    '<h2 style="font-size:18px;margin-top:20px">' + esc(t("changeCover")) + '</h2>' +
    '<div id="set-cover-preview">' + (state.user && state.user.cover ? '<img src="' + escAttr(state.user.cover) + '" style="width:100%;max-height:160px;object-fit:cover;border-radius:12px">' : '<div class="cover" style="border-radius:12px;height:120px"></div>') + "</div>" +
    '<input type="file" id="set-cover-file" accept="image/*" class="hidden">' +
    '<div style="display:flex;gap:8px;margin-top:10px"><button class="btn-ghost" id="set-cover-btn" style="flex:1">' + esc(t("changeCover")) + "</button>" +
    (state.user && state.user.cover ? '<button class="btn btn-danger" id="set-cover-rm" style="flex:1">' + esc(t("removeCover")) + "</button>" : "") + "</div>" +
    '<h2 style="font-size:18px;margin-top:20px">' + esc(t("photoPrivacy")) + '</h2>' +
    '<p class="muted small">' + esc(t("photoPrivacyHint")) + '</p>' +
    '<div class="group-title">' + esc(t("privacyAvatar")) + '</div><div class="type-switch wrap" id="priv-avatar">' +
    PHOTO_VIS_OPTIONS.map(function (o) { return '<button data-vis="' + o[0] + '" class="' + (((state.user && state.user.avatar_visibility) || "public") === o[0] ? "on" : "") + '">' + esc(t(o[1])) + "</button>"; }).join("") + "</div>" +
    '<div class="group-title" style="margin-top:12px">' + esc(t("privacyCover")) + '</div><div class="type-switch wrap" id="priv-cover">' +
    PHOTO_VIS_OPTIONS.map(function (o) { return '<button data-vis="' + o[0] + '" class="' + (((state.user && state.user.cover_visibility) || "public") === o[0] ? "on" : "") + '">' + esc(t(o[1])) + "</button>"; }).join("") + "</div>" +
    '<div id="priv-msg" class="ok-msg" style="margin-top:8px"></div>' +
    '<h2 style="font-size:18px;margin-top:20px">' + esc(t("links")) + ' <span class="muted small">(' + links.length + "/12)</span></h2>" +
    '<div id="links-editor">' + linksEditorHtml(links) + "</div>" +
    '<div style="display:flex;gap:8px;margin-top:8px"><button class="btn-ghost" id="links-add">' + esc(t("addLink")) + '</button><button class="btn-accent" id="links-save">' + esc(t("save")) + "</button></div>" +
    '<div id="links-msg" class="ok-msg" style="margin-top:8px"></div>' +
    '<h2 style="font-size:18px;margin-top:20px">' + esc(t("inviteFriends")) + '</h2><div id="invite-box"><div class="muted small">' + esc(t("loading")) + "</div></div>" +
    '<h2 style="font-size:18px;margin-top:20px">' + esc(t("editProfile")) + "</h2>" +
    '<button class="btn-ghost" id="set-edit" style="width:100%">' + esc(t("editProfile")) + "</button>" +
    '<button class="btn-danger-big" id="set-logout">' + esc(t("logout")) + "</button></div>");
  /* ---- verification: free, admin-approved (request from here) ---- */
  (function loadVerifyBox() {
    var box = $("#verify-box"); if (!box) return;
    api("/api/verification/me").then(function (d) {
      if (d.verified) {
        box.innerHTML = '<p class="small">' + verifiedBadge({ verified: true }) + verifiedChip({ verified: true }) + " " + esc(t("verificationYouAre")) + "</p>" +
          '<p class="muted small">' + esc(t("verificationDesc")) + "</p>";
        return;
      }
      if (d.request && d.request.status === "pending") {
        box.innerHTML = '<p class="small">' + esc(t("verificationPending")) + "</p>" +
          '<p class="muted small">' + esc(t("verificationDesc")) + "</p>";
        return;
      }
      box.innerHTML = '<p class="muted small">' + esc(t("verificationDesc")) + "</p>" +
        '<label>' + esc(t("verificationCategory")) + '</label><input id="vf-category" maxlength="40">' +
        '<label>' + esc(t("verificationReason")) + '</label><textarea id="vf-reason" maxlength="500"></textarea>' +
        '<div id="vf-err" class="err-msg"></div>' +
        '<button class="btn-accent" id="vf-send" style="margin-top:10px">' + esc(t("requestVerification")) + "</button>";
      $("#vf-send").onclick = function () {
        var body = { category: $("#vf-category").value.trim(), reason: $("#vf-reason").value.trim() };
        api("/api/verification/request", { method: "POST", body: body })
          .then(function () { toast(t("verificationRequested")); loadVerifyBox(); })
          .catch(function (e) { $("#vf-err").textContent = e.message; });
      };
    }).catch(function () { box.innerHTML = '<p class="muted small">' + esc(t("errorGeneric")) + "</p>"; });
  })();
  $("#set-dark").onclick = function () { savePrefs({ theme: "dark" }); };
  $("#set-light").onclick = function () { savePrefs({ theme: "light" }); };
  $("#set-ar").onclick = function () { savePrefs({ lang: "ar" }); };
  $("#set-en").onclick = function () { savePrefs({ lang: "en" }); };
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
  /* ---- photo privacy: who can open my avatar / cover ---- */
  var privSel = { avatar: (state.user && state.user.avatar_visibility) || "public", cover: (state.user && state.user.cover_visibility) || "public" };
  function bindPrivGroup(id, kind) {
    $$("#" + id + " [data-vis]").forEach(function (b) {
      b.onclick = function () {
        privSel[kind] = b.getAttribute("data-vis");
        $$("#" + id + " [data-vis]").forEach(function (x) { x.classList.toggle("on", x === b); });
        api("/api/profile", { method: "POST", body: { avatar_visibility: privSel.avatar, cover_visibility: privSel.cover } }).then(function (dd) {
          state.user = dd.user;
          var m = $("#priv-msg"); if (m) m.textContent = t("saved");
        }).catch(function (e) { toast(e.message); });
      };
    });
  }
  bindPrivGroup("priv-avatar", "avatar");
  bindPrivGroup("priv-cover", "cover");
  var scb = $("#set-cover-btn"); if (scb) scb.onclick = function () { $("#set-cover-file").click(); };
  var scf = $("#set-cover-file");
  if (scf) scf.addEventListener("change", function (ev) {
    var f = ev.target.files[0]; ev.target.value = ""; if (!f) return;
    if (!f.type || f.type.indexOf("image/") !== 0) { toast(t("errorGeneric")); return; }
    openCoverCrop(f);
  });
  var scrm = $("#set-cover-rm"); if (scrm) scrm.onclick = function () { api("/api/profile/cover", { method: "DELETE" }).then(function (dd) { state.user = dd.user; render(); toast(t("saved")); }).catch(function (e) { toast(e.message); }); };
  var curLinks = links.slice();
  function repaintLinks() { $("#links-editor").innerHTML = linksEditorHtml(curLinks); bindLinkRows(); }
  /* ---- invite links box: personal link + copy + share + who joined ---- */
  function loadInviteBox() {
    var box = $("#invite-box"); if (!box) return;
    Promise.all([api("/api/invite/me"), api("/api/invite/stats")]).then(function (rs) {
      var me = rs[0], st = rs[1];
      var shareText = t("inviteShareText") + " " + me.link;
      var encLink = encodeURIComponent(me.link), encText = encodeURIComponent(shareText);
      var rows = (st.invitedUsers || []).map(function (u) {
        return '<div class="inv-row"><b>@' + esc(u.handle) + '</b> <span class="muted">' + esc(u.name || "") + "</span>" + verifiedBadge(u) + ' <span class="muted small">' + esc(String(u.created_at || "").slice(0, 10)) + "</span></div>";
      }).join("");
      box.innerHTML =
        '<p class="small muted">' + esc(t("inviteHint")) + "</p>" +
        '<div class="tfa-secret"><input id="inv-link" type="text" readonly dir="ltr" value="' + escAttr(me.link) + '"><button class="btn-ghost" id="inv-copy">' + esc(t("copy")) + "</button></div>" +
        '<div class="share-row">' +
        '<a class="btn-ghost" target="_blank" rel="noopener" href="https://wa.me/?text=' + encText + '">واتساب</a>' +
        '<a class="btn-ghost" target="_blank" rel="noopener" href="https://t.me/share/url?url=' + encLink + "&text=" + encText + '">تيليجرام</a>' +
        '<a class="btn-ghost" target="_blank" rel="noopener" href="https://twitter.com/intent/tweet?text=' + encText + '">إكس</a>' +
        '<a class="btn-ghost" target="_blank" rel="noopener" href="https://www.facebook.com/sharer/sharer.php?u=' + encLink + '">فيسبوك</a></div>' +
        '<p style="margin-top:12px"><b>' + esc(t("inviteCount").replace("{n}", String(st.invitedCount || 0))) + "</b></p>" +
        (rows || '<p class="muted small">' + esc(t("inviteEmpty")) + "</p>");
      $("#inv-copy").onclick = function () {
        var inp = $("#inv-link"); inp.select();
        try { document.execCommand("copy"); } catch (e) {}
        if (navigator.clipboard) navigator.clipboard.writeText(me.link).catch(function () {});
        toast(t("copied"));
      };
    }).catch(function () { box.innerHTML = '<p class="muted small">' + esc(t("errorGeneric")) + "</p>"; });
  }
  loadInviteBox();
  if (state._scrollToInvite) { state._scrollToInvite = false; var ib = $("#invite-box"); if (ib) ib.scrollIntoView(); }
  function bindLinkRows() {
    $$("[data-lrm]").forEach(function (b) { b.onclick = function () { curLinks.splice(Number(b.getAttribute("data-lrm")), 1); repaintLinks(); }; });
    $$("[data-lplat]").forEach(function (s) { s.addEventListener("change", function () { curLinks[Number(s.getAttribute("data-lplat"))].platform = s.value; }); });
    $$("[data-lurl]").forEach(function (inp) { inp.addEventListener("input", function () { curLinks[Number(inp.getAttribute("data-lurl"))].url = inp.value; }); });
  }
  bindLinkRows();
  $("#links-add").onclick = function () { if (curLinks.length >= 12) { toast(t("maxLinks")); return; } curLinks.push({ platform: "github", url: "" }); repaintLinks(); };
  $("#links-save").onclick = function () {
    var clean = curLinks.filter(function (l) { return l.url && l.url.trim(); }).map(function (l) { return { platform: l.platform, url: l.url.trim() }; });
    api("/api/profile/links", { method: "POST", body: { links: clean } }).then(function () { $("#links-msg").textContent = t("linksSaved"); }).catch(function (e) { toast(e.message); });
  };
  /* ---- 2FA box (Security section) ---- */
  function bindTfaBox() {
    var setupBtn = $("#tfa-setup");
    function runSetup(pw) {
      api("/api/auth/2fa/setup", { method: "POST", body: pw ? { password: pw } : {} }).then(function (d) {
        var box = $("#tfa-box");
        box.innerHTML = '<p class="small">' + esc(t("twoFactorSetupHint")) + '</p>' +
          '<label>' + esc(t("twoFactorSecret")) + '</label><div class="tfa-secret"><input id="tfa-secret" type="text" readonly value="' + escAttr(d.secret) + '"><button class="btn-ghost" id="tfa-copy-secret">' + esc(t("copied")) + "</button></div>" +
          '<a class="btn-ghost" id="tfa-open-app" href="' + escAttr(d.otpauth_url) + '" style="display:block;text-align:center;margin-top:8px;text-decoration:none">' + esc(t("twoFactorOpenApp")) + "</a>" +
          '<label style="margin-top:10px">' + esc(t("twoFactorCode")) + '</label><input id="tfa-enable-code" type="text" inputmode="numeric" maxlength="6" dir="ltr" style="text-align:center;font-size:20px;letter-spacing:6px" placeholder="••••••">' +
          '<div id="tfa-enable-err" class="err-msg" style="margin-top:8px"></div>' +
          '<button class="btn-accent" id="tfa-enable" style="width:100%;margin-top:10px">' + esc(t("twoFactorConfirm")) + "</button>";
        $("#tfa-copy-secret").onclick = function () {
          var inp = $("#tfa-secret"); inp.select();
          try { document.execCommand("copy"); } catch (e) {}
          if (navigator.clipboard) navigator.clipboard.writeText(d.secret).catch(function () {});
          toast(t("copied"));
        };
        $("#tfa-enable").onclick = function () {
          var code = $("#tfa-enable-code").value.trim();
          api("/api/auth/2fa/enable", { method: "POST", body: { code: code } }).then(function (dd) {
            state.user = dd.user;
            var codes = dd.backup_codes || [];
            box.innerHTML = '<p class="ok-msg">✓ ' + esc(t("twoFactorEnabled")) + '</p>' +
              '<p class="small">' + esc(t("twoFactorBackupHint")) + '</p>' +
              '<div class="tfa-codes">' + codes.map(function (c) { return "<code>" + esc(c) + "</code>"; }).join("") + "</div>" +
              '<div style="display:flex;gap:8px"><button class="btn-ghost" id="tfa-copy-codes" style="flex:1">' + esc(t("twoFactorCopyCodes")) + '</button><button class="btn-accent" id="tfa-done" style="flex:1">' + esc(t("save")) + "</button></div>";
            $("#tfa-copy-codes").onclick = function () {
              if (navigator.clipboard) navigator.clipboard.writeText(codes.join("\n")).then(function () { toast(t("copied")); }).catch(function () { toast(t("errorGeneric")); });
              else toast(t("errorGeneric"));
            };
            $("#tfa-done").onclick = function () { render(); };
          }).catch(function (e) { var el = $("#tfa-enable-err"); if (el) el.textContent = t("twoFactorWrongCode"); });
        };
      }).catch(function (e) { toast(e.status === 401 ? t("wrongPassword") : e.message); });
    }
    if (setupBtn) setupBtn.onclick = function () {
      // Re-auth (audit medium): provisioning a new factor needs the
      // account password. Google-only accounts have none yet — the
      // server tells them to set one first (change-password).
      if (state.user && state.user.has_password) {
        var box0 = $("#tfa-box");
        box0.innerHTML = '<p class="small">' + esc(t("twoFactorSetupPwHint")) + '</p>' +
          '<label>' + esc(t("password")) + '</label><input id="tfa-setup-pw" type="password" autocomplete="current-password">' +
          '<div id="tfa-setup-err" class="err-msg" style="margin-top:8px"></div>' +
          '<button class="btn-accent" id="tfa-setup-go" style="width:100%;margin-top:10px">' + esc(t("twoFactorSetup")) + '</button>';
        $("#tfa-setup-go").onclick = function () { runSetup($("#tfa-setup-pw").value); };
        return;
      }
      runSetup(null);
    };
    var disBtn = $("#tfa-disable");
    if (disBtn) disBtn.onclick = function () {
      var box = $("#tfa-box");
      var hasPw = !!(state.user && state.user.has_password);
      box.innerHTML = '<p class="small">' + esc(t("twoFactorDisable")) + '</p>' +
        (hasPw
          ? '<label>' + esc(t("password")) + '</label><input id="tfa-disable-pw" type="password" autocomplete="current-password">'
          : '<label>' + esc(t("twoFactorCode")) + '</label><input id="tfa-disable-code" type="text" inputmode="numeric" maxlength="6" dir="ltr" style="text-align:center;font-size:20px;letter-spacing:6px" placeholder="••••••">') +
        '<div id="tfa-disable-err" class="err-msg" style="margin-top:8px"></div>' +
        '<button class="btn-accent" id="tfa-disable-confirm" style="width:100%;margin-top:10px">' + esc(t("twoFactorDisable")) + "</button>";
      $("#tfa-disable-confirm").onclick = function () {
        var body = {};
        if (hasPw) body.password = $("#tfa-disable-pw").value;
        else body.code = $("#tfa-disable-code").value.trim();
        api("/api/auth/2fa/disable", { method: "POST", body: body }).then(function (dd) {
          state.user = dd.user; toast(t("twoFactorDisabled")); render();
        }).catch(function (e) { var el = $("#tfa-disable-err"); if (el) el.textContent = e.status === 401 ? t("wrongPassword") : t("twoFactorWrongCode"); });
      };
    };
  }
  bindTfaBox();
  /* ---- portfolio editor ---- */
  var curPf = portfolio;
  function repaintPf() { $("#pf-editor").innerHTML = portfolioEditorHtml(curPf); bindPfEditor(); }
  function bindPfEditor() {
    $$("[data-skill-rm]").forEach(function (b) { b.onclick = function () { api("/api/profile/skills/" + b.getAttribute("data-skill-rm"), { method: "DELETE" }).then(function () { curPf.skills = curPf.skills.filter(function (s) { return String(s.id) !== b.getAttribute("data-skill-rm"); }); repaintPf(); }).catch(function (e) { toast(e.message); }); }; });
    var sa = $("#pf-skill-add");
    if (sa) sa.onclick = function () {
      var inp = $("#pf-skill-in"); var v = inp.value.trim();
      if (!v) return;
      api("/api/profile/skills", { method: "POST", body: { skill: v } }).then(function (d) { curPf.skills.push(d.skill); repaintPf(); }).catch(function (e) { toast(e.status === 400 && (e.message || "").indexOf("20") >= 0 ? t("maxSkills") : e.message); });
    };
    $$("[data-exp-rm]").forEach(function (b) { b.onclick = function () { api("/api/profile/experience/" + b.getAttribute("data-exp-rm"), { method: "DELETE" }).then(function () { curPf.experience = curPf.experience.filter(function (x) { return String(x.id) !== b.getAttribute("data-exp-rm"); }); repaintPf(); }).catch(function (e) { toast(e.message); }); }; });
    var ea = $("#pf-exp-add");
    if (ea) ea.onclick = function () {
      var body = { title: $("#pf-exp-title").value.trim(), company: $("#pf-exp-company").value.trim(), start_date: $("#pf-exp-start").value, end_date: $("#pf-exp-end").value || null, description: $("#pf-exp-desc").value.trim() };
      api("/api/profile/experience", { method: "POST", body: body }).then(function (d) { curPf.experience.unshift(d.experience); repaintPf(); }).catch(function (e) { toast(e.message); });
    };
    $$("[data-proj-rm]").forEach(function (b) { b.onclick = function () { api("/api/profile/projects/" + b.getAttribute("data-proj-rm"), { method: "DELETE" }).then(function () { curPf.projects = curPf.projects.filter(function (x) { return String(x.id) !== b.getAttribute("data-proj-rm"); }); repaintPf(); }).catch(function (e) { toast(e.message); }); }; });
    var pa2 = $("#pf-proj-add");
    if (pa2) pa2.onclick = function () {
      var body = { title: $("#pf-proj-title").value.trim(), description: $("#pf-proj-desc").value.trim(), url: $("#pf-proj-url").value.trim() || null };
      api("/api/profile/projects", { method: "POST", body: body }).then(function (d) { curPf.projects.unshift(d.project); repaintPf(); }).catch(function (e) { toast(e.message); });
    };
  }
  repaintPf();
  $("#set-edit").onclick = function () {
    api("/api/profile/" + encodeURIComponent(state.user.handle)).then(function (d) {
      state.modal = { type: "editProfile", user: d.profile }; render();
    }).catch(function (e) { toast(e.message); });
  };
  $("#set-logout").onclick = function () { if (confirm(t("logoutConfirm"))) signOut(); };
}

/* ---------- search ---------- */
/* ---------- advanced search: type chips + code-language filter + sort --- */
var SEARCH_LANGS = ["javascript", "python", "java", "c", "c++", "c#", "go", "rust", "typescript", "php", "ruby", "swift", "kotlin", "html", "css", "sql", "bash"];
function articleRowHtml(a) {
  var au = a.author || {};
  var excerpt = String(a.body || "").replace(/\s+/g, " ").slice(0, 140);
  return '<div class="post" data-article="' + a.id + '" style="cursor:pointer"><div class="post-body">' +
    '<div class="post-head"><span class="nm">' + esc(a.title) + "</span></div>" +
    '<div class="muted small">' + esc(au.name || "?") + verifiedBadge(au) + " • " + fmtDate(a.created_at) + "</div>" +
    '<div class="post-text">' + esc(excerpt) + (String(a.body || "").length > 140 ? "…" : "") + "</div></div></div>";
}
async function renderSearch(q) {
  q = q || "";
  var fType = "all", fLang = "", fSort = "recent";
  layout('<div class="topbar"><h1>' + esc(t("search")) + '</h1></div><div class="page">' +
    '<input id="search-box" type="text" placeholder="' + escAttr(t("searchPh")) + '" value="' + escAttr(q) + '">' +
    '<div id="search-filters" class="chips">' +
    [["all", "searchAll"], ["posts", "searchPosts"], ["users", "searchUsers"], ["jobs", "jobs"], ["articles", "articles"]].map(function (c) {
      return '<button class="chip' + (fType === c[0] ? " on" : "") + '" data-stype="' + c[0] + '">' + esc(t(c[1])) + "</button>";
    }).join("") +
    '<select id="search-lang" title="' + escAttr(t("searchCodeLang")) + '"><option value="">' + esc(t("searchAllLangs")) + "</option>" +
    SEARCH_LANGS.map(function (l) { return '<option value="' + escAttr(l) + '">' + esc(l) + "</option>"; }).join("") + "</select>" +
    '<button class="chip" id="search-sort">' + esc(t("searchSortRecent")) + "</button>" +
    '</div><div id="search-results" style="margin-top:14px"></div></div>');
  var box = $("#search-box");
  var res = $("#search-results");
  var langSel = $("#search-lang");
  var sortBtn = $("#search-sort");
  function searchSection(titleKey, inner) {
    return '<h2 style="font-size:18px;margin-top:18px">' + esc(t(titleKey)) + "</h2>" + inner;
  }
  function doSearch(query) {
    if (!query || query.trim().length < 2) { res.innerHTML = ""; return; }
    var url = "/api/search?q=" + encodeURIComponent(query.trim()) + "&type=" + fType + "&sort=" + fSort;
    if (fLang && (fType === "posts" || fType === "all")) url += "&codeLang=" + encodeURIComponent(fLang);
    api(url).then(function (d) {
      var u = d.users || [], p = d.posts || [], j = d.jobs || [], a = d.articles || [];
      var noRes = '<p class="muted">' + esc(t("noResults")) + "</p>";
      res.innerHTML =
        (fType === "all" || fType === "users" ? searchSection("searchUsers",
          u.length ? u.map(function (x) { return '<div class="sugg-row">' + avatarHtml(x) + '<div class="who"><div class="nm"><a href="#/profile/' + escAttr(x.handle) + '" style="color:var(--text)">' + esc(x.name) + '</a>' + verifiedBadge(x) + '</div><div class="hd">@' + esc(x.handle) + "</div></div></div>"; }).join("") : noRes) : "") +
        (fType === "all" || fType === "posts" ? searchSection("searchPosts",
          p.length ? p.map(postCardHtml).join("") : noRes) : "") +
        (fType === "all" || fType === "jobs" ? searchSection("jobs",
          j.length ? j.map(jobCardHtml).join("") : noRes) : "") +
        (fType === "all" || fType === "articles" ? searchSection("articles",
          a.length ? a.map(articleRowHtml).join("") : noRes) : "");
      bindPostCards(res);
      $$("[data-job]", res).forEach(function (row) { row.onclick = function () { go("job", row.getAttribute("data-job")); }; });
      $$("[data-article]", res).forEach(function (row) { row.onclick = function () { go("article", row.getAttribute("data-article")); }; });
    }).catch(function (e) { res.innerHTML = '<p class="err-msg">' + esc(e.message) + "</p>"; });
  }
  $$("#search-filters [data-stype]").forEach(function (b) {
    b.onclick = function () {
      fType = b.getAttribute("data-stype");
      $$("#search-filters [data-stype]").forEach(function (x) { x.classList.toggle("on", x === b); });
      // The language filter only applies to posts (all = posts included).
      if (langSel) langSel.style.display = (fType === "posts" || fType === "all") ? "" : "none";
      doSearch(box.value);
    };
  });
  if (langSel) langSel.onchange = function () { fLang = langSel.value; doSearch(box.value); };
  if (sortBtn) sortBtn.onclick = function () {
    fSort = fSort === "recent" ? "popular" : "recent";
    sortBtn.textContent = t(fSort === "recent" ? "searchSortRecent" : "searchSortPopular");
    doSearch(box.value);
  };
  var deb = null;
  box.addEventListener("input", function () { clearTimeout(deb); deb = setTimeout(function () { doSearch(box.value); }, 350); });
  if (q) doSearch(q);
  box.focus();
}

/* ---------- single post (notification target) ---------- */
async function renderPost(id) {
  layout('<div class="topbar"><h1>' + esc(t("viewPost")) + '</h1></div><div id="post-wrap"><div class="page muted">' + esc(t("loading")) + "</div></div>");
  var wrap = $("#post-wrap");
  try {
    var d = await api("/api/posts/" + encodeURIComponent(id));
    wrap.innerHTML = postCardHtml(d.post);
    bindPostCards(wrap);
    // Per-post analytics: the author sees totals + a 14-day daily views
    // chart under their own post (same hand-drawn SVG bars as My Analytics).
    if (state.user && d.post.user_id === state.user.id) {
      api("/api/posts/" + encodeURIComponent(id) + "/stats").then(function (s) {
        var daily = s.daily || [];
        var maxV = 1;
        daily.forEach(function (x) { if (x.views > maxV) maxV = x.views; });
        var W = 560, H = 140, bw = Math.floor(W / 14) - 6;
        var bars = daily.map(function (x, i) {
          var h = Math.round((x.views / maxV) * (H - 24));
          var px = 8 + i * (bw + 6);
          return '<rect x="' + px + '" y="' + (H - 20 - h) + '" width="' + bw + '" height="' + h + '" rx="3" style="fill:var(--accent)"><title>' + x.date + ": " + x.views + "</title></rect>";
        }).join("");
        var card = document.createElement("div");
        card.className = "page";
        card.innerHTML = '<h2 style="font-size:18px">' + esc(t("postStats")) + "</h2>" +
          '<div class="stat-grid">' +
          '<div class="stat-card"><div class="num">' + s.views + '</div><div class="lbl">' + esc(t("views")) + "</div></div>" +
          '<div class="stat-card"><div class="num">' + s.likes + '</div><div class="lbl">' + esc(t("reactions")) + "</div></div>" +
          '<div class="stat-card"><div class="num">' + s.comments + '</div><div class="lbl">' + esc(t("comments")) + "</div></div>" +
          '<div class="stat-card"><div class="num">' + s.reposts + '</div><div class="lbl">' + esc(t("repostsCount")) + "</div></div>" +
          '<div class="stat-card"><div class="num">' + s.quotes + '</div><div class="lbl">' + esc(t("quotesCount")) + "</div></div></div>" +
          '<h2 style="font-size:18px;margin-top:20px">' + esc(t("viewsLast14d")) + "</h2>" +
          '<svg viewBox="0 0 ' + W + " " + H + '" style="width:100%;background:var(--surface2);border-radius:12px">' + bars + "</svg>";
        wrap.appendChild(card);
      }).catch(function () {});
    }
  } catch (e) {
    wrap.innerHTML = '<div class="page"><p class="err-msg">' + esc(e.message) + '</p><button class="btn-accent" onclick="history.back()">' + esc(t("back")) + "</button></div>";
  }
}

/* ---------- notifications ---------- */
function notifText(n) {
  var a = n.actor || {};
  var name = a.name || ("@" + (a.handle || "?"));
  var verb = { like: t("notifLike"), reaction: t("notifReaction"), comment: t("notifComment"), reply: t("notifReply"), follow: t("notifFollow"), mention: t("notifMention"), quote: t("notifQuote"), pet_feed: t("notifPetFeed"), admin_report: t("notifAdminReport"), admin_verification: t("notifAdminVerification"), admin_company_verification: t("notifAdminCompanyVerification") }[n.type] || n.type;
  return "<b>" + esc(name) + "</b>" + verifiedBadge(a) + " " + esc(verb);
}
function announceRowHtml(a) {
  var link = a.url ? ' <a href="' + escAttr(a.url) + '" target="_blank" rel="noopener">' + esc(a.url) + "</a>" : "";
  var img = a.image_url ? '<img class="announce-img" src="' + escAttr(a.image_url) + '" alt="">' : "";
  return '<div class="sugg-row notif-row' + (a.unread ? " notif-unread" : "") + '"><span class="announce-ic">' + ICONS.megaphone + "</span>" +
    '<div class="who"><div><b>' + esc(a.title) + "</b></div><div>" + esc(a.body) + link + "</div>" + img + '<div class="hd">' + esc(t("announcementByAdmin")) + " • " + esc(fmtTime(a.created_at)) + "</div></div></div>";
}
async function renderNotifications() {
  layout('<div class="topbar"><h1>' + esc(t("notifications")) + '</h1></div><div class="page"><div id="announce-list"></div><button class="btn btn-outline" id="notif-read-all">' + esc(t("markAllRead")) + '</button><div id="notif-list" style="margin-top:12px"><div class="muted">' + esc(t("loading")) + "</div></div></div>");
  var el = $("#notif-list");
  var annEl = $("#announce-list");
  var rb = $("#notif-read-all");
  if (rb) rb.onclick = function () {
    api("/api/notifications/read", { method: "POST", body: {} }).then(function () { state.notifUnread = 0; paintNavBadges(); render(); }).catch(function (e) { toast(e.message); });
    api("/api/announcements/read", { method: "POST", body: {} }).then(function () { state.annUnread = 0; paintNavBadges(); }).catch(function () {});
  };
  // Admin announcements load with the notifications and are auto-marked
  // read on open, exactly like the notifications themselves.
  api("/api/announcements?limit=20").then(function (ad) {
    var anns = ad.announcements || [];
    state.annUnread = ad.unreadCount || 0; paintNavBadges();
    if (ad.unreadCount > 0) {
      api("/api/announcements/read", { method: "POST", body: {} }).then(function () {
        state.annUnread = 0; paintNavBadges();
        $$(".notif-unread", annEl).forEach(function (r) { r.classList.remove("notif-unread"); });
      }).catch(function () {});
    }
    annEl.innerHTML = anns.length ? '<div class="muted small" style="margin:4px 0 6px">' + esc(t("adminAnnouncements")) + "</div>" + anns.map(announceRowHtml).join("") : "";
  }).catch(function () {});
  try {
    var d = await api("/api/notifications?limit=50");
    var rows = d.notifications || [];
    state.notifUnread = d.unreadCount || 0; paintNavBadges();
    if (d.unreadCount > 0) {
      // auto-mark read on open (like X): the badge clears by itself
      api("/api/notifications/read", { method: "POST", body: {} }).then(function () {
        state.notifUnread = 0; paintNavBadges();
        $$(".notif-unread", el).forEach(function (r) { r.classList.remove("notif-unread"); });
      }).catch(function () {});
    }
    el.innerHTML = rows.length ? rows.map(function (n) {
      var target = n.post_id ? 'data-notif-post="' + n.post_id + '"' : (n.actor && n.actor.handle ? 'data-notif-user="' + escAttr(n.actor.handle) + '"' : "");
      return '<div class="sugg-row notif-row' + (n.is_read ? "" : " notif-unread") + '" ' + target + ' style="cursor:pointer">' + avatarHtml(n.actor) +
        '<div class="who"><div>' + notifText(n) + '</div><div class="hd">' + fmtTime(n.created_at) + "</div></div></div>";
    }).join("") : '<p class="muted">' + esc(t("noNotifications")) + "</p>";
    $$("[data-notif-post]", el).forEach(function (row) { row.onclick = function () { go("post", row.getAttribute("data-notif-post")); }; });
    $$("[data-notif-user]", el).forEach(function (row) { row.onclick = function () { go("profile", row.getAttribute("data-notif-user")); }; });
  } catch (e) { el.innerHTML = '<div class="err-msg">' + esc(e.message) + "</div>"; }
}

/* ---------- direct messages ---------- */
async function renderMessages() {
  layout('<div class="topbar"><h1>' + esc(t("messages")) + '</h1></div><div id="conv-list"><div class="page muted">' + esc(t("loading")) + "</div></div>");
  var el = $("#conv-list");
  try {
    var d = await api("/api/conversations");
    var convs = d.conversations || [];
    state.msgUnread = d.unreadTotal || 0; paintNavBadges();
    el.innerHTML = convs.length ? convs.map(function (c) {
      var o = c.other || {};
      var last = c.last_message ? esc(c.last_message.content) : "";
      return '<div class="sugg-row" data-conv="' + c.id + '" style="cursor:pointer;border-bottom:1px solid var(--border)">' + avatarHtml(o) +
        '<div class="who"><div class="nm">' + esc(o.name || "?") + ' ' + verifiedBadge(o) + verifiedChip(o) + (c.unread ? ' <span class="badge">' + c.unread + "</span>" : "") + '</div><div class="hd">' + (last || '<span class="muted">—</span>') + "</div></div>" +
        (c.last_message ? '<div class="muted small">' + fmtTime(c.last_message.created_at) + "</div>" : "") + "</div>";
    }).join("") : '<div class="page muted">' + esc(t("noConversations")) + "</div>";
    $$("[data-conv]", el).forEach(function (row) { row.onclick = function () { go("chat", row.getAttribute("data-conv")); }; });
  } catch (e) { el.innerHTML = '<div class="page err-msg">' + esc(e.message) + "</div>"; }
}
function chatMsgsHtml(messages) {
  var me = state.user ? state.user.id : null;
  if (!messages.length) return '<div class="page muted">' + esc(t("noMessages")) + "</div>";
  return messages.map(function (m) {
    var mine = m.sender_id === me;
    return '<div class="msg-row' + (mine ? " mine" : "") + '"><div class="msg-bubble">' + linkify(m.content) + '<div class="msg-time">' + fmtTime(m.created_at) + "</div></div></div>";
  }).join("");
}
async function loadChatMessages(convId, silent) {
  var box = $("#chat-msgs"); if (!box) return;
  try {
    var d = await api("/api/conversations/" + encodeURIComponent(convId) + "/messages");
    if (state.view !== "chat" || String(state.viewParam) !== String(convId)) return;
    box.innerHTML = chatMsgsHtml(d.messages || []);
    box.scrollTop = box.scrollHeight;
  } catch (e) { if (!silent) toast(e.message); }
}
async function renderChat(convId) {
  layout('<div class="topbar"><h1>' + esc(t("messages")) + '</h1></div><div class="page"><div id="chat-head"><div class="muted">' + esc(t("loading")) + '</div></div><div id="chat-msgs" class="chat-box"><div class="muted">' + esc(t("loading")) + "</div></div>" +
    '<div class="comment-form"><input id="chat-input" placeholder="' + escAttr(t("messagePh")) + '" maxlength="2000"><button class="btn-accent" id="chat-send">' + esc(t("send")) + "</button></div></div>");
  try {
    var d = await api("/api/conversations");
    var conv = (d.conversations || []).find(function (c) { return String(c.id) === String(convId); });
    var head = $("#chat-head");
    if (head && conv && conv.other) head.innerHTML = '<div class="sugg-row">' + avatarHtml(conv.other) + '<div class="who"><div class="nm"><a href="#/profile/' + escAttr(conv.other.handle) + '" style="color:var(--text)">' + esc(conv.other.name) + '</a> ' + verifiedBadge(conv.other) + verifiedChip(conv.other) + '</div><div class="hd">@' + esc(conv.other.handle) + "</div></div></div>";
    else if (head) head.innerHTML = "";
  } catch (e) {}
  await loadChatMessages(convId, false);
  stopDmPoll();
  state.dmTimer = setInterval(function () { loadChatMessages(convId, true); }, 10000);
  var input = $("#chat-input");
  var sendBtn = $("#chat-send");
  function sendChat() {
    if (!input) return;
    var v = input.value.trim();
    if (!v) return;
    input.value = "";
    api("/api/conversations/" + encodeURIComponent(convId) + "/messages", { method: "POST", body: { content: v } }).then(function () { loadChatMessages(convId, true); }).catch(function (e) { toast(e.message); });
  }
  if (sendBtn) sendBtn.onclick = sendChat;
  if (input) input.addEventListener("keydown", function (ev) { if (ev.key === "Enter") sendChat(); });
}

/* ---------- explore ---------- */
async function renderExplore() {
  layout('<div class="topbar"><h1>' + esc(t("explore")) + '</h1></div><div id="explore-wrap"><div class="page muted">' + esc(t("loading")) + "</div></div>");
  var wrap = $("#explore-wrap");
  try {
    var d = await api("/api/explore");
    var trends = d.trends || [], popular = d.popularPosts || [], sugg = d.suggestions || [];
    wrap.innerHTML = '<div class="page"><h2 style="font-size:18px">' + esc(t("trends")) + "</h2>" +
      (trends.length ? trends.map(function (x) { return '<div class="trend" data-trend="' + escAttr(x.tag) + '" style="cursor:pointer"><div class="bold">' + esc(x.tag) + '</div><div class="muted small">' + x.count + " " + esc(t("posts")) + "</div></div>"; }).join("") : '<p class="muted">—</p>') +
      '<h2 style="font-size:18px;margin-top:20px">' + esc(t("popularPosts")) + "</h2></div>" +
      (popular.length ? popular.map(postCardHtml).join("") : '<div class="page muted">' + esc(t("noPosts")) + "</div>") +
      '<div class="page"><h2 style="font-size:18px">' + esc(t("suggestions")) + "</h2>" +
      (sugg.length ? sugg.map(function (u) {
        return '<div class="sugg-row">' + avatarHtml(u) + '<div class="who"><div class="nm"><a href="#/profile/' + escAttr(u.handle) + '" style="color:var(--text)">' + esc(u.name) + '</a> ' + verifiedBadge(u) + '</div><div class="hd">@' + esc(u.handle) + "</div></div>" +
          '<button class="btn" data-follow="' + u.id + '">' + esc(t("follow")) + "</button></div>";
      }).join("") : '<p class="muted">—</p>') + "</div>";
    bindPostCards(wrap);
    $$("[data-trend]", wrap).forEach(function (el) { el.onclick = function () { go("search", el.getAttribute("data-trend")); }; });
    $$("[data-follow]", wrap).forEach(function (b) {
      b.onclick = function () {
        api("/api/users/" + b.getAttribute("data-follow") + "/follow", { method: "POST" }).then(function (r) { b.textContent = r.following ? t("following") : t("follow"); }).catch(function (e) { toast(e.message); });
      };
    });
  } catch (e) { wrap.innerHTML = '<div class="page err-msg">' + esc(e.message) + "</div>"; }
}

/* ---------- communities ---------- */
async function renderCommunities() {
  /* Verified perk: only verified accounts create communities (the
     server enforces it too); everyone can still join and post. */
  var canCreate = !!(state.user && state.user.verified);
  layout('<div class="topbar"><h1>' + esc(t("communities")) + '</h1></div><div class="page">' +
    (canCreate
      ? '<h2 style="font-size:18px">' + esc(t("createCommunity")) + "</h2>" +
        '<label>' + esc(t("communityName")) + '</label><input id="nc-name" maxlength="60">' +
        '<label>' + esc(t("communityHandle")) + '</label><input id="nc-handle" dir="ltr" style="text-align:left" maxlength="24" placeholder="javascript">' +
        '<label>' + esc(t("communityDesc")) + '</label><textarea id="nc-desc" maxlength="300"></textarea>' +
        '<div id="nc-err" class="err-msg"></div>' +
        '<button class="btn-accent" id="nc-create" style="margin-top:10px">' + esc(t("createCommunity")) + "</button>"
      : '<p class="muted small">' + esc(t("communityVerifiedOnly")) + "</p>") +
    '<div id="comm-list" style="margin-top:20px"><div class="muted">' + esc(t("loading")) + "</div></div></div>");
  var ncBtn = $("#nc-create");
  if (ncBtn) ncBtn.onclick = function () {
    var body = { name: $("#nc-name").value.trim(), handle: $("#nc-handle").value.trim(), description: $("#nc-desc").value.trim() };
    api("/api/communities", { method: "POST", body: body }).then(function (d) { toast(t("communityCreated")); go("community", d.community.handle); }).catch(function (e) { $("#nc-err").textContent = e.message; });
  };
  var el = $("#comm-list");
  try {
    var d = await api("/api/communities");
    var rows = d.communities || [];
    el.innerHTML = rows.length ? rows.map(function (c) {
      return '<div class="sugg-row" style="border-bottom:1px solid var(--border)">' +
        '<div class="who"><div class="nm"><a href="#/community/' + escAttr(c.handle) + '" style="color:var(--text)">' + esc(c.name) + "</a></div>" +
        '<div class="hd">@' + esc(c.handle) + " • " + (c.member_count || 0) + " " + esc(t("members")) + (c.description ? " • " + esc(c.description) : "") + "</div></div>" +
        '<button class="btn' + (c.isMember ? " btn-outline" : "") + '" data-comm-join="' + escAttr(c.handle) + '">' + esc(c.isMember ? t("leaveCommunity") : t("joinCommunity")) + "</button></div>";
    }).join("") : '<p class="muted">' + esc(t("noCommunities")) + "</p>";
    $$("[data-comm-join]", el).forEach(function (b) {
      b.onclick = function () {
        var h = b.getAttribute("data-comm-join");
        var joining = b.textContent.trim() === t("joinCommunity");
        api("/api/communities/" + encodeURIComponent(h) + (joining ? "/join" : "/leave"), { method: "POST" }).then(function () { render(); }).catch(function (e) { toast(e.message); });
      };
    });
  } catch (e) { el.innerHTML = '<div class="err-msg">' + esc(e.message) + "</div>"; }
}
async function renderCommunity(handle) {
  layout('<div id="comm-wrap"><div class="page muted">' + esc(t("loading")) + "</div></div>");
  var wrap = $("#comm-wrap");
  try {
    var d = await api("/api/communities/" + encodeURIComponent(handle));
    var c = d.community, posts = d.posts || [];
    var initial = esc((c.name || "م").trim().charAt(0) || "م");
    wrap.innerHTML =
      '<section class="group-hero"><div class="group-cover"><button class="group-round" onclick="history.back()" aria-label="' + escAttr(t("back")) + '">‹</button>' +
      '<span class="group-cover-title">' + esc(t("socialGroups")) + "</span>" +
      '<button class="group-round" data-nav="search" aria-label="' + escAttr(t("search")) + '">' + ICONS.search + "</button></div>" +
      '<div class="group-head"><div class="group-icon">' + initial + "</div>" +
      '<h2>' + esc(c.name) + "</h2>" +
      '<div class="group-meta"><span>' + esc(t("socialPublicGroup")) + "</span><span>•</span><span>" + (c.member_count || 0) + " " + esc(t("members")) + "</span><span>•</span><span>@" + esc(c.handle) + "</span></div>" +
      (c.description ? '<p class="group-desc">' + esc(c.description) + "</p>" : "") +
      '<div class="group-actions"><button class="btn-accent group-join" id="comm-join-btn">' + (c.isMember ? "✓ " : "") + esc(c.isMember ? t("leaveCommunity") : t("joinCommunity")) + "</button>" +
      (c.isMember ? '<button class="btn group-invite" id="comm-post-btn">' + esc(t("postInCommunity")) + "</button>" : "") + "</div></div>" +
      '<nav class="group-tabs"><button class="active">' + esc(t("socialDiscussion")) + "</button><button>" + esc(t("members")) + "</button><button>" + esc(t("socialMedia")) + "</button><button>" + esc(t("socialFiles")) + "</button></nav></section>" +
      (c.isMember ? '<div class="mind-card group-mind"><div class="mind-top">' + avatarHtml(state.user) + '<button class="mind-input" id="comm-mind">' + esc(t("socialWriteGroup")) + "</button></div>" +
        '<div class="mind-actions"><button id="comm-mind-photo"><span class="mind-ic photo">🖼️</span>' + esc(t("storyPhoto")) + "</button><button id=\"comm-mind-poll\"><span class=\"mind-ic poll\">📊</span>" + esc(t("typePoll")) + "</button><button id=\"comm-mind-q\"><span class=\"mind-ic feeling\">🕐</span>" + esc(t("socialQuestion")) + "</button></div></div>" : "") +
      '<div id="comm-posts">' + (posts.length ? posts.map(postCardHtml).join("") : '<div class="page muted">' + esc(t("noPosts")) + "</div>") + "</div>";
    bindPostCards(wrap);
    $$("[data-nav]", wrap).forEach(function (b) { b.onclick = function () { go(b.getAttribute("data-nav"), ""); }; });
    var jb = $("#comm-join-btn");
    if (jb) jb.onclick = function () {
      if (!requireLogin()) return;
      api("/api/communities/" + encodeURIComponent(c.handle) + (c.isMember ? "/leave" : "/join"), { method: "POST" }).then(function () { render(); }).catch(function (e) { toast(e.message); });
    };
    var pb = $("#comm-post-btn");
    if (pb) pb.onclick = function () { openCompose(c.id); };
    ["comm-mind", "comm-mind-photo", "comm-mind-poll", "comm-mind-q"].forEach(function (id) {
      var el = document.getElementById(id); if (el) el.onclick = function () { openCompose(c.id); };
    });
  } catch (e) {
    wrap.innerHTML = '<div class="page"><p class="err-msg">' + esc(e.message) + '</p><button class="btn-accent" onclick="history.back()">' + esc(t("back")) + "</button></div>";
  }
}

/* ---------- companies ---------- */
function companyCardHtml(c) {
  return '<div class="sugg-row" data-company-row="' + escAttr(c.handle) + '" style="cursor:pointer;border-bottom:1px solid var(--border)">' +
    companyLogoHtml(c) +
    '<div class="who"><div class="nm"><a href="#/company/' + escAttr(c.handle) + '" style="color:var(--text)">' + esc(c.name) + "</a> " + goldBadge(c) + "</div>" +
    '<div class="hd">@' + esc(c.handle) + " • " + (c.followers_count || 0) + " " + esc(t("companyFollowers")) + (c.bio ? " • " + esc(c.bio) : "") + "</div></div>" +
    '<button class="btn' + (c.isFollowing ? " btn-outline" : "") + '" data-comp-follow="' + escAttr(c.handle) + '">' + esc(c.isFollowing ? t("followingCompany") : t("followCompany")) + "</button></div>";
}
async function renderCompanies() {
  layout('<div class="topbar"><h1>' + esc(t("companies")) + '</h1></div><div class="page">' +
    '<button class="btn-accent" id="comp-new">' + esc(t("createCompany")) + "</button>" +
    '<input id="comp-q" type="text" placeholder="' + escAttr(t("searchCompaniesPh")) + '" style="margin-top:12px">' +
    '<div id="comp-list" style="margin-top:16px"><div class="muted">' + esc(t("loading")) + "</div></div></div>");
  $("#comp-new").onclick = function () { go("companyForm"); };
  var el = $("#comp-list");
  var deb = null;
  async function load(q) {
    try {
      var d = await api("/api/companies" + (q ? "?q=" + encodeURIComponent(q) : ""));
      var rows = d.companies || [];
      el.innerHTML = rows.length ? rows.map(companyCardHtml).join("") : '<p class="muted">' + esc(t("noCompanies")) + "</p>";
      $$("[data-company-row]", el).forEach(function (row) { row.onclick = function () { go("company", row.getAttribute("data-company-row")); }; });
      $$("[data-comp-follow]", el).forEach(function (b) {
        b.onclick = function (ev) {
          ev.stopPropagation();
          var h = b.getAttribute("data-comp-follow");
          api("/api/companies/" + encodeURIComponent(h) + "/follow", { method: "POST" }).then(function () { render(); }).catch(function (e) { toast(e.message); });
        };
      });
    } catch (e) { el.innerHTML = '<div class="err-msg">' + esc(e.message) + "</div>"; }
  }
  $("#comp-q").addEventListener("input", function (e) { clearTimeout(deb); deb = setTimeout(function () { load(e.target.value.trim()); }, 350); });
  load("");
}
async function renderCompany(handle) {
  layout('<div class="topbar"><h1>' + esc(t("companies")) + '</h1></div><div id="comp-wrap"><div class="page muted">' + esc(t("loading")) + "</div></div>");
  var wrap = $("#comp-wrap");
  try {
    var d = await api("/api/companies/" + encodeURIComponent(handle));
    var c = d.company;
    var isOwner = !!c.isOwner;
    var meta = [c.location, c.industry, companySizeLabel(c.size)].filter(Boolean).join(" • ");
    wrap.innerHTML = '<div class="page"><div style="display:flex;gap:14px;align-items:flex-start">' + companyLogoHtml(c, "avatar-lg") +
      '<div style="min-width:0"><h2 style="margin:0">' + esc(c.name) + " " + goldBadge(c) + '</h2><div class="muted">@' + esc(c.handle) + "</div>" +
      (c.bio ? '<p style="white-space:pre-wrap;margin:8px 0 0">' + esc(c.bio) + "</p>" : "") +
      (c.website ? '<div class="small" style="margin-top:6px"><a href="' + escAttr(c.website) + '" target="_blank" rel="noopener">' + esc(c.website) + "</a></div>" : "") +
      (meta ? '<div class="muted small" style="margin-top:6px">' + esc(meta) + "</div>" : "") +
      '<div class="muted small" style="margin-top:6px"><b>' + (c.followers_count || 0) + "</b> " + esc(t("companyFollowers")) + "</div>" +
      (c.verification_requested && isOwner ? '<div class="muted small" style="margin-top:6px">' + esc(t("verificationPending")) + "</div>" : "") +
      "</div></div>" +
      '<div style="display:flex;gap:8px;margin-top:16px;flex-wrap:wrap">' +
      (isOwner
        ? '<button class="btn btn-outline" id="comp-edit">' + esc(t("editCompany")) + '</button><button class="btn btn-danger" id="comp-del">' + esc(t("deleteCompany")) + "</button>" +
          (!c.verified && !c.verification_requested ? '<button class="btn-accent" id="comp-verify">' + esc(t("requestVerification")) + "</button>" : "")
        : '<button class="btn-accent" id="comp-follow">' + esc(c.isFollowing ? t("followingCompany") : t("followCompany")) + "</button>") +
      "</div></div>" +
      '<div id="comp-jobs"><div class="page muted">' + esc(t("loading")) + "</div></div>";
    var jl = $("#comp-jobs");
    try {
      var jd = await api("/api/companies/" + encodeURIComponent(c.handle) + "/jobs");
      var jobs = jd.jobs || [];
      jl.innerHTML = '<div class="page"><h2 style="font-size:18px;margin:0 0 10px">' + esc(t("companyJobs")) + "</h2>" +
        (jobs.length ? jobs.map(jobCardHtml).join("") : '<p class="muted">' + esc(t("noJobs")) + "</p>") + "</div>";
      $$("[data-job]", jl).forEach(function (row) { row.onclick = function () { go("job", row.getAttribute("data-job")); }; });
      $$("[data-comp-link]", jl).forEach(function (a) { a.onclick = function (ev) { ev.stopPropagation(); }; });
    } catch (e) { jl.innerHTML = '<div class="page err-msg">' + esc(e.message) + "</div>"; }
    var fb = $("#comp-follow");
    if (fb) fb.onclick = function () { api("/api/companies/" + encodeURIComponent(c.handle) + "/follow", { method: "POST" }).then(function () { render(); }).catch(function (e) { toast(e.message); }); };
    var eb = $("#comp-edit"); if (eb) eb.onclick = function () { go("companyForm", c.handle); };
    var db = $("#comp-del"); if (db) db.onclick = function () { if (!confirm(t("confirmDeleteCompany"))) return; api("/api/companies/" + encodeURIComponent(c.handle), { method: "DELETE" }).then(function () { toast(t("companyDeleted")); go("companies"); }).catch(function (e) { toast(e.message); }); };
    var vb = $("#comp-verify"); if (vb) vb.onclick = function () { api("/api/companies/" + encodeURIComponent(c.handle) + "/request-verification", { method: "POST" }).then(function () { toast(t("verificationRequested")); render(); }).catch(function (e) { toast(e.message); }); };
  } catch (e) {
    wrap.innerHTML = '<div class="page"><p class="err-msg">' + esc(e.message) + '</p><button class="btn-accent" onclick="history.back()">' + esc(t("back")) + "</button></div>";
  }
}
async function renderCompanyForm(handle) {
  var existing = null;
  if (handle) { try { var d = await api("/api/companies/" + encodeURIComponent(handle)); existing = d.company; } catch (e) {} }
  if (handle && !existing) {
    layout('<div class="topbar"><h1>' + esc(t("companies")) + '</h1></div><div class="page"><p class="err-msg">' + esc(t("errorGeneric")) + '</p><button class="btn-accent" onclick="history.back()">' + esc(t("back")) + "</button></div>");
    return;
  }
  var sizeOpts = ["", "1-10", "11-50", "51-200", "201-1000", "1000+"].map(function (s) {
    return '<option value="' + s + '"' + (existing && existing.size === s ? " selected" : "") + ">" + (s ? esc(companySizeLabel(s)) : "") + "</option>";
  }).join("");
  layout('<div class="topbar"><h1>' + esc(existing ? t("editCompany") : t("createCompany")) + '</h1></div><div class="page">' +
    '<label>' + esc(t("companyName")) + '</label><input id="cf-name" maxlength="100" value="' + escAttr(existing ? existing.name : "") + '">' +
    (existing ? "" : '<label>' + esc(t("companyHandle")) + '</label><input id="cf-handle" dir="ltr" style="text-align:left" maxlength="24" placeholder="acme">') +
    '<label>' + esc(t("companyBio")) + '</label><textarea id="cf-bio" maxlength="500">' + esc(existing ? existing.bio : "") + "</textarea>" +
    '<label>' + esc(t("companyWebsite")) + '</label><input id="cf-website" dir="ltr" style="text-align:left" maxlength="300" placeholder="https://…" value="' + escAttr(existing ? existing.website : "") + '">' +
    '<label>' + esc(t("companyLocation")) + '</label><input id="cf-location" maxlength="100" value="' + escAttr(existing ? existing.location : "") + '">' +
    '<label>' + esc(t("companyIndustry")) + '</label><input id="cf-industry" maxlength="100" value="' + escAttr(existing ? existing.industry : "") + '">' +
    '<label>' + esc(t("companySize")) + '</label><select id="cf-size">' + sizeOpts + "</select>" +
    '<label>' + esc(t("companyLogo")) + '</label><input type="file" id="cf-logo-file" accept="image/*">' +
    '<div id="cf-err" class="err-msg"></div>' +
    '<button class="btn-accent" id="cf-save" style="margin-top:12px">' + esc(t("save")) + "</button></div>");
  $("#cf-save").onclick = function () {
    var body = { name: $("#cf-name").value.trim(), bio: $("#cf-bio").value.trim(), website: $("#cf-website").value.trim(), location: $("#cf-location").value.trim(), industry: $("#cf-industry").value.trim(), size: $("#cf-size").value || null };
    if (!existing) body.handle = $("#cf-handle").value.trim();
    var file = $("#cf-logo-file").files[0];
    function submit(logoUri) {
      if (logoUri !== undefined) body.logo = logoUri;
      var p = existing
        ? api("/api/companies/" + encodeURIComponent(existing.handle), { method: "PATCH", body: body })
        : api("/api/companies", { method: "POST", body: body });
      p.then(function (dd) { toast(existing ? t("companyUpdated") : t("companyCreated")); go("company", dd.company.handle); }).catch(function (e) { $("#cf-err").textContent = e.message; });
    }
    if (file) { compressImage(file).then(function (uri) { submit(uri); }).catch(function (e) { $("#cf-err").textContent = e.message; }); }
    else submit(undefined);
  };
}

/* ---------- jobs ---------- */
function jobTypeLabel(jt) { return { "full-time": t("jobTypeFullTime"), "part-time": t("jobTypePartTime"), remote: t("jobTypeRemote"), freelance: t("jobTypeFreelance") }[jt] || jt; }
function jobCardHtml(j) {
  var a = j.author || {};
  var compName = (j.company && typeof j.company === "object")
    ? '<a href="#/company/' + escAttr(j.company.handle) + '" data-comp-link style="color:var(--muted)">' + esc(j.company.name) + "</a> " + goldBadge(j.company)
    : esc(j.company);
  return '<div class="post" data-job="' + j.id + '" style="cursor:pointer"><div class="post-body">' +
    '<div class="post-head"><span class="nm">' + esc(j.title) + "</span>" +
    (j.is_open ? '<span class="badge badge-ai">' + esc(t("open")) + "</span>" : '<span class="badge badge-paid">' + esc(t("closed")) + "</span>") + "</div>" +
    '<div class="muted">' + compName + (j.location ? " • " + esc(j.location) : "") + " • " + esc(jobTypeLabel(j.job_type)) + (j.salary ? " • " + esc(j.salary) : "") + "</div>" +
    '<div class="muted small">' + esc(t("postedBy")) + " " + esc(a.name || "?") + verifiedBadge(a) + " • " + fmtTime(j.created_at) + "</div></div></div>";
}
async function renderJobs() {
  layout('<div class="topbar"><h1>' + esc(t("jobs")) + '</h1></div><div class="page">' +
    '<button class="btn-accent" id="jobs-new">' + esc(t("createJob")) + "</button>" +
    '<div id="job-form" class="hidden" style="margin-top:14px">' +
    '<label>' + esc(t("jobTitle")) + '</label><input id="nj-title" maxlength="120">' +
    '<label>' + esc(t("company")) + '</label><input id="nj-company" maxlength="120">' +
    '<label>' + esc(t("postJobAsCompany")) + '</label><select id="nj-company-id"><option value="">' + esc(t("personalAccount")) + "</option></select>" +
    '<label>' + esc(t("jobLocation")) + '</label><input id="nj-location" maxlength="120">' +
    '<label>' + esc(t("jobType")) + '</label><select id="nj-type"><option value="full-time">' + esc(t("jobTypeFullTime")) + '</option><option value="part-time">' + esc(t("jobTypePartTime")) + '</option><option value="remote">' + esc(t("jobTypeRemote")) + '</option><option value="freelance">' + esc(t("jobTypeFreelance")) + "</option></select>" +
    '<label>' + esc(t("salary")) + '</label><input id="nj-salary" maxlength="100">' +
    '<label>' + esc(t("jobDesc")) + '</label><textarea id="nj-desc" maxlength="2000"></textarea>' +
    '<label>' + esc(t("applyUrl")) + '</label><input id="nj-apply" dir="ltr" style="text-align:left" maxlength="300" placeholder="https://…">' +
    '<div id="nj-err" class="err-msg"></div>' +
    '<button class="btn-accent" id="nj-submit" style="margin-top:10px">' + esc(t("postJob")) + "</button></div>" +
    '<div id="jobs-list" style="margin-top:16px"><div class="muted">' + esc(t("loading")) + "</div></div></div>");
  $("#jobs-new").onclick = function () { $("#job-form").classList.toggle("hidden"); };
  // Company picker: if the poster owns companies, they can post the job
  // as one of them (the server fills the company name from the company).
  api("/api/companies?mine=1").then(function (d) {
    var sel = $("#nj-company-id"); if (!sel) return;
    (d.companies || []).forEach(function (c) {
      var o = document.createElement("option"); o.value = c.id; o.textContent = c.name + " (@" + c.handle + ")"; sel.appendChild(o);
    });
  }).catch(function () {});
  $("#nj-company-id").onchange = function () {
    var sel = $("#nj-company-id"), inp = $("#nj-company");
    var picked = sel.options[sel.selectedIndex];
    if (sel.value) { inp.value = picked.textContent.replace(/ \(@[^)]+\)$/, ""); inp.disabled = true; }
    else { inp.value = ""; inp.disabled = false; }
  };
  $("#nj-submit").onclick = function () {
    var body = { title: $("#nj-title").value.trim(), company: $("#nj-company").value.trim(), location: $("#nj-location").value.trim(), job_type: $("#nj-type").value, salary: $("#nj-salary").value.trim() || null, description: $("#nj-desc").value.trim(), apply_url: $("#nj-apply").value.trim() || null, company_id: $("#nj-company-id").value ? Number($("#nj-company-id").value) : null };
    api("/api/jobs", { method: "POST", body: body }).then(function (d) { toast(t("jobPosted")); go("job", d.job.id); }).catch(function (e) { $("#nj-err").textContent = e.message; });
  };
  var el = $("#jobs-list");
  try {
    var d = await api("/api/jobs");
    var jobs = d.jobs || [];
    el.innerHTML = jobs.length ? jobs.map(jobCardHtml).join("") : '<p class="muted">' + esc(t("noJobs")) + "</p>";
    $$("[data-job]", el).forEach(function (row) { row.onclick = function () { go("job", row.getAttribute("data-job")); }; });
    $$("[data-comp-link]", el).forEach(function (a) { a.onclick = function (ev) { ev.stopPropagation(); }; });
  } catch (e) { el.innerHTML = '<div class="err-msg">' + esc(e.message) + "</div>"; }
}
async function renderJob(id) {
  layout('<div class="topbar"><h1>' + esc(t("jobs")) + '</h1></div><div id="job-wrap"><div class="page muted">' + esc(t("loading")) + "</div></div>");
  var wrap = $("#job-wrap");
  try {
    var d = await api("/api/jobs/" + encodeURIComponent(id));
    var j = d.job, a = j.author || {};
    var isOwner = state.user && state.user.id === j.user_id;
    var compName = (j.company && typeof j.company === "object")
      ? '<a href="#/company/' + escAttr(j.company.handle) + '" style="color:var(--muted)">' + esc(j.company.name) + "</a> " + goldBadge(j.company)
      : esc(j.company);
    wrap.innerHTML = '<div class="page"><h2 style="margin:0 0 4px">' + esc(j.title) + "</h2>" +
      '<div class="muted">' + compName + (j.location ? " • " + esc(j.location) : "") + " • " + esc(jobTypeLabel(j.job_type)) + (j.salary ? " • " + esc(j.salary) : "") + "</div>" +
      '<div class="muted small" style="margin-top:6px">' + esc(t("postedBy")) + ' <a href="#/profile/' + escAttr(a.handle || "") + '">' + esc(a.name || "?") + "</a>" + verifiedBadge(a) + " • " + fmtDate(j.created_at) + " • " + (j.is_open ? esc(t("open")) : esc(t("closed"))) + "</div>" +
      '<div class="article-body">' + linkify(j.description) + "</div>" +
      '<div style="display:flex;gap:8px;margin-top:16px">' +
      (j.is_open && j.apply_url ? '<a class="btn-accent" href="' + escAttr(j.apply_url) + '" target="_blank" rel="noopener" style="text-decoration:none">' + esc(t("applyNow")) + "</a>" : "") +
      (j.is_open && !j.apply_url && !isOwner ? '<button class="btn-accent" id="job-msg">' + esc(t("message")) + "</button>" : "") +
      (isOwner && j.is_open ? '<button class="btn btn-danger" id="job-close">' + esc(t("closeJob")) + "</button>" : "") +
      (isOwner ? '<button class="btn btn-danger" id="job-del">' + esc(t("deleteJob")) + "</button>" : "") +
      "</div></div>";
    var mg = $("#job-msg");
    if (mg) mg.onclick = function () { api("/api/conversations", { method: "POST", body: { userId: j.user_id } }).then(function (dd) { go("chat", dd.conversation.id); }).catch(function (e) { toast(e.message); }); };
    var cl = $("#job-close");
    if (cl) cl.onclick = function () { if (!confirm(t("closeJobConfirm"))) return; api("/api/jobs/" + j.id + "/close", { method: "POST" }).then(function () { render(); }).catch(function (e) { toast(e.message); }); };
    var jd = $("#job-del");
    if (jd) jd.onclick = function () { if (!confirm(t("deleteJobConfirm"))) return; api("/api/jobs/" + j.id, { method: "DELETE" }).then(function () { go("jobs"); }).catch(function (e) { toast(e.message); }); };
  } catch (e) {
    wrap.innerHTML = '<div class="page"><p class="err-msg">' + esc(e.message) + '</p><button class="btn-accent" onclick="history.back()">' + esc(t("back")) + "</button></div>";
  }
}

/* ---------- articles ---------- */
async function renderArticles() {
  layout('<div class="topbar"><h1>' + esc(t("articles")) + '</h1></div><div class="page">' +
    '<button class="btn-accent" id="art-new">' + esc(t("writeArticle")) + "</button>" +
    '<div id="art-list" style="margin-top:14px"><div class="muted">' + esc(t("loading")) + "</div></div></div>");
  $("#art-new").onclick = function () { go("writeArticle"); };
  var el = $("#art-list");
  try {
    var d = await api("/api/articles");
    var rows = d.articles || [];
    el.innerHTML = rows.length ? rows.map(articleRowHtml).join("") : '<p class="muted">' + esc(t("noArticles")) + "</p>";
    $$("[data-article]", el).forEach(function (row) { row.onclick = function () { go("article", row.getAttribute("data-article")); }; });
  } catch (e) { el.innerHTML = '<div class="err-msg">' + esc(e.message) + "</div>"; }
}
async function renderArticle(id) {
  layout('<div class="topbar"><h1>' + esc(t("articles")) + '</h1></div><div id="art-wrap"><div class="page muted">' + esc(t("loading")) + "</div></div>");
  var wrap = $("#art-wrap");
  try {
    var d = await api("/api/articles/" + encodeURIComponent(id));
    var a = d.article, au = a.author || {};
    var isOwner = state.user && state.user.id === a.user_id;
    wrap.innerHTML = '<div class="page"><h2 style="margin:0 0 4px">' + esc(a.title) + "</h2>" +
      '<div class="muted small">' + esc(au.name || "?") + verifiedBadge(au) + " • " + fmtDate(a.created_at) + (a.updated_at ? " • " + esc(t("edited")) : "") + "</div>" +
      '<div class="article-body">' + linkify(a.body) + "</div>" +
      (isOwner ? '<div style="display:flex;gap:8px;margin-top:16px"><button class="btn btn-outline" id="art-edit">' + esc(t("editArticle")) + '</button><button class="btn btn-danger" id="art-del">' + esc(t("deleteArticle")) + "</button></div>" : "") + "</div>";
    var ed = $("#art-edit"); if (ed) ed.onclick = function () { go("writeArticle", a.id); };
    var del = $("#art-del"); if (del) del.onclick = function () { if (!confirm(t("confirmDeleteArticle"))) return; api("/api/articles/" + a.id, { method: "DELETE" }).then(function () { toast(t("articleDeleted")); go("articles"); }).catch(function (e) { toast(e.message); }); };
  } catch (e) {
    wrap.innerHTML = '<div class="page"><p class="err-msg">' + esc(e.message) + '</p><button class="btn-accent" onclick="history.back()">' + esc(t("back")) + "</button></div>";
  }
}
async function renderWriteArticle(id) {
  var existing = null;
  if (id) { try { var d = await api("/api/articles/" + encodeURIComponent(id)); existing = d.article; } catch (e) {} }
  layout('<div class="topbar"><h1>' + esc(t("writeArticle")) + '</h1></div><div class="page">' +
    '<label>' + esc(t("articleTitle")) + '</label><input id="wa-title" maxlength="200" value="' + escAttr(existing ? existing.title : "") + '">' +
    '<label>' + esc(t("articleBody")) + '</label><textarea id="wa-body" style="min-height:260px">' + esc(existing ? existing.body : "") + "</textarea>" +
    '<div id="wa-err" class="err-msg"></div>' +
    '<button class="btn-accent" id="wa-save" style="margin-top:12px">' + esc(t("save")) + "</button></div>");
  $("#wa-save").onclick = function () {
    var body = { title: $("#wa-title").value.trim(), body: $("#wa-body").value.trim() };
    var p = existing
      ? api("/api/articles/" + existing.id, { method: "PATCH", body: body })
      : api("/api/articles", { method: "POST", body: body });
    p.then(function (dd) { toast(t("articleSaved")); go("article", dd.article.id); }).catch(function (e) { $("#wa-err").textContent = e.message; });
  };
}

/* ---------- my analytics ---------- */
async function renderMyAnalytics() {
  layout('<div class="topbar"><h1>' + esc(t("myAnalytics")) + '</h1></div><div id="myan-wrap"><div class="page muted">' + esc(t("loading")) + "</div></div>");
  var wrap = $("#myan-wrap");
  try {
    var d = await api("/api/analytics/me");
    var daily = d.daily || [];
    var maxV = 1;
    daily.forEach(function (x) { if (x.profileViews > maxV) maxV = x.profileViews; });
    var W = 560, H = 140, bw = Math.floor(W / 14) - 6;
    var bars = daily.map(function (x, i) {
      var h = Math.round((x.profileViews / maxV) * (H - 24));
      var px = 8 + i * (bw + 6);
      return '<rect x="' + px + '" y="' + (H - 20 - h) + '" width="' + bw + '" height="' + h + '" rx="3" style="fill:var(--accent)"><title>' + x.date + ": " + x.profileViews + "</title></rect>";
    }).join("");
    wrap.innerHTML = '<div class="page"><div class="stat-grid">' +
      '<div class="stat-card"><div class="num">' + d.followers + '</div><div class="lbl">' + esc(t("followers")) + "</div></div>" +
      '<div class="stat-card"><div class="num">' + d.following + '</div><div class="lbl">' + esc(t("followingCount")) + "</div></div>" +
      '<div class="stat-card"><div class="num">' + d.posts + '</div><div class="lbl">' + esc(t("posts")) + "</div></div>" +
      '<div class="stat-card"><div class="num">' + d.profileViews30d + '</div><div class="lbl">' + esc(t("profileViews")) + "</div></div>" +
      '<div class="stat-card"><div class="num">' + d.likesReceived30d + '</div><div class="lbl">' + esc(t("likesReceived")) + "</div></div>" +
      '<div class="stat-card"><div class="num">' + d.commentsReceived30d + '</div><div class="lbl">' + esc(t("commentsReceived")) + "</div></div></div>" +
      '<h2 style="font-size:18px;margin-top:20px">' + esc(t("profileViews")) + " — " + esc(t("last14Days")) + "</h2>" +
      '<svg viewBox="0 0 ' + W + " " + H + '" style="width:100%;background:var(--surface2);border-radius:12px">' + bars + "</svg>" +
      '<table class="tbl" style="margin-top:16px"><thead><tr><th></th><th>' + esc(t("profileViews")) + "</th><th>" + esc(t("likesReceived")) + "</th><th>" + esc(t("commentsReceived")) + "</th><th>" + esc(t("newFollowers")) + "</th></tr></thead><tbody>" +
      daily.map(function (x) { return "<tr><td>" + esc(x.date.slice(5)) + "</td><td>" + x.profileViews + "</td><td>" + x.likes + "</td><td>" + x.comments + "</td><td>" + x.newFollowers + "</td></tr>"; }).join("") +
      "</tbody></table></div>";
  } catch (e) { wrap.innerHTML = '<div class="page err-msg">' + esc(e.message) + "</div>"; }
}

/* ---------- dev tools hub: «مساعد» ---------- */
/* Brand: the small Koby robot with «مساعد» written beside it.
   Every tool runs 100% client-side — no request leaves the device. */
var DEV_TOOLS = [
  { id: "json", icon: "{}", key: "toolJson", descKey: "toolJsonDesc" },
  { id: "base64", icon: "B64", key: "toolBase64", descKey: "toolBase64Desc" },
  { id: "url", icon: "%", key: "toolUrl", descKey: "toolUrlDesc" },
  { id: "jwt", icon: "JWT", key: "toolJwt", descKey: "toolJwtDesc" },
  { id: "regex", icon: ".*", key: "toolRegex", descKey: "toolRegexDesc" },
  { id: "hash", icon: "#", key: "toolHash", descKey: "toolHashDesc" },
  { id: "uuid", icon: "ID", key: "toolUuid", descKey: "toolUuidDesc" },
  { id: "time", icon: "Unix", key: "toolTime", descKey: "toolTimeDesc" },
  { id: "pass", icon: "Key", key: "toolPass", descKey: "toolPassDesc" },
  { id: "color", icon: "HEX", key: "toolColor", descKey: "toolColorDesc" }
];
function toolIn() { var el = $("#tool-in"); return el ? el.value : ""; }
function toolOut(v) { var el = $("#tool-out"); if (el) el.value = v; }
function toolOutVal() { var el = $("#tool-out"); return el ? el.value : ""; }
function fallbackCopy(v) {
  var ta = document.createElement("textarea"); ta.value = v; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  try { document.execCommand("copy"); toast(t("copied")); } catch (e) { toast(t("errorGeneric")); }
  document.body.removeChild(ta);
}
function copyText(v) {
  if (!v) return;
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(v).then(function () { toast(t("copied")); }).catch(function () { fallbackCopy(v); });
  else fallbackCopy(v);
}
function b64enc(s) { var bytes = new TextEncoder().encode(s); var bin = ""; bytes.forEach(function (b) { bin += String.fromCharCode(b); }); return btoa(bin); }
function b64dec(s) { var bin = atob(s.replace(/\s+/g, "")); var bytes = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); return new TextDecoder().decode(bytes); }
function b64urlDec(s) { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return b64dec(s); }
function shaHex(algo, str) {
  return crypto.subtle.digest(algo, new TextEncoder().encode(str)).then(function (buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  });
}
function genUuid() {
  var b = new Uint8Array(16); crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  var h = Array.prototype.map.call(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
}
function hexToRgb(hex) {
  hex = hex.replace("#", "").trim();
  if (hex.length === 3) hex = hex.split("").map(function (c) { return c + c; }).join("");
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) };
}
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  var max = Math.max(r, g, b), min = Math.min(r, g, b), h = 0, s = 0, l = (max + min) / 2;
  if (max !== min) {
    var d = max - min; s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0); else if (max === g) h = (b - r) / d + 2; else h = (r - g) / d + 4;
    h *= 60;
  }
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}
/* ---------- Ask Koby AI chat ---------- */
function aiState() {
  if (!state.ai) state.ai = { chats: [], chatId: null, messages: [], remaining: null, configured: true, busy: false, loaded: false };
  return state.ai;
}
/* Koby replies can carry fenced code blocks — render them as <pre> and
   inline `code` as <code>. Text segments go through linkify() (escapes +
   linkifies) exactly like post content; code segments are escaped only. */
function aiMsgHtml(text) {
  var parts = String(text || "").split("```");
  var out = "";
  for (var i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      var code = parts[i].replace(/^[a-zA-Z0-9_+#-]+\n/, "").replace(/^\n/, "");
      out += '<pre class="ai-code" dir="ltr">' + esc(code) + "</pre>";
    } else {
      out += linkify(parts[i]).replace(/`([^`\n]+)`/g, '<code class="ai-inline">$1</code>');
    }
  }
  return out;
}
function aiMsgsHtml() {
  var a = aiState();
  if (!a.messages.length) return '<div class="ai-empty"><img class="koby-avatar lg" src="' + escAttr(A.mascot || "") + '" alt="Koby"><div class="ai-empty-txt">' + esc(t("aiEmpty")) + "</div></div>";
  var h = a.messages.map(function (m) {
    var mine = m.role === "user";
    if (mine) return '<div class="msg-row mine"><div class="msg-bubble">' + linkify(m.content) + '<div class="msg-time">' + fmtTime(m.created_at) + "</div></div></div>";
    return '<div class="msg-row ai-row"><img class="koby-avatar sm" src="' + escAttr(A.mascot || "") + '" alt="Koby"><div class="msg-bubble">' + aiMsgHtml(m.content) + '<div class="msg-time">' + fmtTime(m.created_at) + "</div></div></div>";
  }).join("");
  if (a.busy) h += '<div class="msg-row ai-row"><img class="koby-avatar sm writing" src="' + escAttr(A.mascot || "") + '" alt="Koby"><div class="msg-bubble"><span class="ai-typing"><i></i><i></i><i></i></span> ' + esc(t("aiThinking")) + "</div></div>";
  return h;
}
function aiScrollBottom() { var box = $("#ai-msgs"); if (box) box.scrollTop = box.scrollHeight; }
function paintAiRemaining() {
  var a = aiState();
  var el = $("#ai-remaining"); if (!el) return;
  el.textContent = a.remaining == null ? "" : t("aiRemaining").replace("{n}", String(a.remaining));
}
function paintAiChats() {
  var a = aiState();
  var el = $("#ai-chats"); if (!el) return;
  el.innerHTML = a.chats.length ? a.chats.map(function (c) {
    return '<div class="ai-chat-item' + (String(c.id) === String(a.chatId) ? " active" : "") + '" data-ai-chat="' + c.id + '"><span class="nm">' + esc(c.title || t("aiNewChat")) + '</span><button class="del" data-ai-del="' + c.id + '" title="' + escAttr(t("aiDelete")) + '">×</button></div>';
  }).join("") : '<div class="muted small">' + esc(t("aiNoChats")) + "</div>";
  $$("[data-ai-chat]", el).forEach(function (row) {
    row.onclick = function (ev) {
      if (ev.target && ev.target.getAttribute("data-ai-del")) return;
      loadAiChat(row.getAttribute("data-ai-chat"));
    };
  });
  $$("[data-ai-del]", el).forEach(function (b) {
    b.onclick = function (ev) {
      ev.stopPropagation();
      var id = b.getAttribute("data-ai-del");
      if (!confirm(t("aiDeleteChat"))) return;
      api("/api/ai/chats/" + encodeURIComponent(id), { method: "DELETE" }).then(function () {
        if (String(a.chatId) === String(id)) { a.chatId = null; a.messages = []; }
        loadAiChats();
        renderAi();
      }).catch(function (e) { toast(e.message); });
    };
  });
}
async function loadAiStatus() {
  var a = aiState();
  try {
    var d = await api("/api/ai/status");
    a.configured = d.configured !== false;
    a.remaining = (typeof d.remaining === "number") ? d.remaining : null;
  } catch (e) { a.configured = false; }
  paintAiRemaining();
  var err = $("#ai-err");
  var send = $("#ai-send"); var input = $("#ai-input");
  if (!a.configured) {
    if (err) err.textContent = t("aiNotConfigured");
    if (send) send.disabled = true;
    if (input) input.disabled = true;
  }
}
async function loadAiChats() {
  var a = aiState();
  try {
    var d = await api("/api/ai/chats");
    a.chats = d.chats || [];
  } catch (e) { a.chats = []; }
  a.loaded = true;
  paintAiChats();
}
async function loadAiChat(id) {
  var a = aiState();
  if (!id) return;
  a.chatId = id;
  try {
    var d = await api("/api/ai/chats/" + encodeURIComponent(id));
    a.messages = d.messages || [];
  } catch (e) { a.messages = []; toast(e.message); }
  renderAi();
}
function renderAi() {
  var a = aiState();
  layout('<div class="topbar ai-topbar"><div class="ai-hero"><img class="koby-avatar lg' + (a.busy ? " writing" : "") + '" src="' + escAttr(A.mascot || "") + '" alt="Koby"><div class="ai-hero-txt"><h1>' + esc(t("askKoby")) + '</h1><div class="ai-hero-sub muted small">' + esc(t("aiSub")) + '</div></div><span class="muted small" id="ai-remaining"></span><button class="ai-chats-toggle" id="ai-chats-toggle">' + esc(t("aiMyChats")) + '</button></div></div><div class="page ai-page"><div class="ai-wrap">' +
    '<div class="ai-list" id="ai-list"><button class="btn-accent" id="ai-new" style="width:100%">' + esc(t("aiNewChat")) + '</button><div id="ai-chats" style="margin-top:12px"><div class="muted">' + esc(t("loading")) + "</div></div></div>" +
    '<div class="ai-main"><div id="ai-msgs" class="ai-msgs">' + aiMsgsHtml() + '</div>' +
    '<div class="ai-composer"><div class="ai-input-row"><textarea id="ai-input" rows="1" maxlength="4000" placeholder="' + escAttr(t("aiPh")) + '"></textarea><button class="ai-send" id="ai-send" title="' + escAttr(t("send")) + '" aria-label="' + escAttr(t("send")) + '">➤</button></div>' +
    '<div id="ai-err" class="err-msg"></div></div></div></div></div>');
  paintAiRemaining();
  paintAiChats();
  aiScrollBottom();
  var tg = $("#ai-chats-toggle"); if (tg) tg.onclick = function () { var l = $("#ai-list"); if (l) l.classList.toggle("open"); };
  var nb = $("#ai-new"); if (nb) nb.onclick = function () { a.chatId = null; a.messages = []; renderAi(); var inp = $("#ai-input"); if (inp) inp.focus(); };
  var input = $("#ai-input"); var sendBtn = $("#ai-send");
  function aiGrow() { if (!input) return; input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 120) + "px"; }
  if (input) input.addEventListener("input", aiGrow);
  function sendAi() {
    if (!input || a.busy) return;
    var v = input.value.trim();
    if (!v) return;
    input.value = "";
    a.busy = true;
    a.messages = a.messages.concat([{ role: "user", content: v, created_at: new Date().toISOString() }]);
    renderAi();
    api("/api/ai/chat", { method: "POST", body: { chatId: a.chatId, message: v } }).then(function (d) {
      a.busy = false;
      a.chatId = d.chatId;
      if (typeof d.remaining === "number") a.remaining = d.remaining;
      a._focusInput = true;
      loadAiChats();
      loadAiChat(d.chatId);
    }).catch(function (e) {
      a.busy = false;
      var err = $("#ai-err"); if (err) err.textContent = e.message || t("errorGeneric");
      renderAi();
      if (a.chatId) loadAiChat(a.chatId);
    });
  }
  if (sendBtn) sendBtn.onclick = sendAi;
  if (input) {
    input.addEventListener("keydown", function (ev) { if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); sendAi(); } });
    if (a._focusInput) { input.focus(); a._focusInput = false; }
  }
  if (!a.loaded) { loadAiStatus(); loadAiChats(); }
  else if (a.configured === false) loadAiStatus();
}
function renderTools() {
  var sel = state.toolsSel || "json";
  var cards = DEV_TOOLS.map(function (tl) {
    return '<button class="tool-card' + (sel === tl.id ? " active" : "") + '" data-tool="' + tl.id + '">' +
      '<span class="tool-ic">' + esc(tl.icon) + '</span><span class="tool-nm">' + esc(t(tl.key)) + '</span>' +
      '<span class="tool-ds muted">' + esc(t(tl.descKey)) + "</span></button>";
  }).join("");
  layout('<div class="topbar"><h1>' + esc(t("devTools")) + '</h1></div><div class="page">' +
    '<div class="tools-brand"><img class="tools-logo" src="' + escAttr(A.mascot || "") + '" alt="Koby">' +
    '<div><div class="tools-name">' + esc(t("devTools")) + '</div><div class="muted small">' + esc(t("devToolsSub")) + "</div></div></div>" +
    '<div class="tools-grid">' + cards + '</div><div id="tool-panel"></div></div>');
  $$("[data-tool]").forEach(function (b) { b.onclick = function () { state.toolsSel = b.getAttribute("data-tool"); renderTools(); }; });
  renderToolPanel(sel);
}
function toolIoBlock(btnsHtml) {
  return '<label class="muted small">' + esc(t("toolInput")) + '</label><textarea id="tool-in" class="tool-io" dir="ltr" placeholder="' + escAttr(t("toolPaste")) + '"></textarea>' +
    '<div class="tool-btns">' + btnsHtml + '</div>' +
    '<label class="muted small">' + esc(t("toolOutput")) + '</label><textarea id="tool-out" class="tool-io" dir="ltr" readonly placeholder="' + escAttr(t("toolEmptyOut")) + '"></textarea>';
}
function toolStdBtns(extra) {
  return extra + '<button class="tool-btn ghost" id="tl-copy">' + esc(t("toolCopy")) + '</button><button class="tool-btn ghost" id="tl-clear">' + esc(t("toolClear")) + "</button>";
}
function renderToolPanel(id) {
  var p = $("#tool-panel"); if (!p) return;
  var tl = null; DEV_TOOLS.forEach(function (x) { if (x.id === id) tl = x; });
  if (!tl) return;
  var h = '<div class="tool-panel"><h3>' + esc(t(tl.key)) + "</h3>";
  if (id === "regex") {
    h += '<label class="muted small">' + esc(t("toolPattern")) + '</label><input id="tl-pattern" type="text" class="tool-line" dir="ltr" placeholder="\\d+">' +
      '<div class="tool-row"><label class="muted small">' + esc(t("toolFlags")) + '</label><input id="tl-flags" type="text" value="g" dir="ltr" style="width:80px">' +
      '<button class="tool-btn" id="tl-run">' + esc(t("toolRun")) + '</button><button class="tool-btn ghost" id="tl-clear2">' + esc(t("toolClear")) + "</button></div>" +
      '<label class="muted small">' + esc(t("toolTestText")) + '</label><textarea id="tl-test" class="tool-io" dir="ltr" placeholder="' + escAttr(t("toolPaste")) + '"></textarea>' +
      '<div id="tool-matches" class="tool-match muted">' + esc(t("toolMatches")) + ": 0</div>";
  } else if (id === "pass") {
    h += '<div class="tool-row"><label class="muted small">' + esc(t("toolLength")) + '</label><input id="tl-len" type="number" value="16" min="6" max="128" style="width:80px">' +
      '<label><input id="tl-upper" type="checkbox" checked> ' + esc(t("toolUpper")) + '</label>' +
      '<label><input id="tl-digits" type="checkbox" checked> ' + esc(t("toolDigits")) + '</label>' +
      '<label><input id="tl-symbols" type="checkbox" checked> ' + esc(t("toolSymbols")) + "</label>" +
      '<button class="tool-btn" id="tl-gen">' + esc(t("toolGenerate")) + "</button></div>" +
      '<textarea id="tool-out" class="tool-io" dir="ltr" readonly placeholder="' + escAttr(t("toolEmptyOut")) + '"></textarea>' +
      '<div class="tool-btns"><button class="tool-btn ghost" id="tl-copy">' + esc(t("toolCopy")) + "</button></div>";
  } else if (id === "color") {
    h += '<div class="tool-row"><label class="muted small">' + esc(t("toolHex")) + '</label><input id="tl-hex" type="text" value="#1d9bf0" dir="ltr" style="width:120px">' +
      '<button class="tool-btn" id="tl-run">' + esc(t("toolRun")) + '</button><div id="tl-swatch" class="tool-swatch" style="background:#1d9bf0"></div></div>' +
      '<textarea id="tool-out" class="tool-io" dir="ltr" readonly placeholder="' + escAttr(t("toolEmptyOut")) + '"></textarea>' +
      '<div class="tool-btns"><button class="tool-btn ghost" id="tl-copy">' + esc(t("toolCopy")) + "</button></div>";
  } else if (id === "json") {
    h += toolIoBlock(toolStdBtns('<button class="tool-btn" id="tl-format">' + esc(t("toolFormat")) + '</button><button class="tool-btn ghost" id="tl-minify">' + esc(t("toolMinify")) + "</button>"));
  } else if (id === "base64" || id === "url") {
    h += toolIoBlock(toolStdBtns('<button class="tool-btn" id="tl-enc">' + esc(t("toolEncode")) + '</button><button class="tool-btn ghost" id="tl-dec">' + esc(t("toolDecode")) + "</button>"));
  } else if (id === "jwt") {
    h += toolIoBlock(toolStdBtns('<button class="tool-btn" id="tl-run">' + esc(t("toolRun")) + "</button>"));
  } else if (id === "hash") {
    h += toolIoBlock(toolStdBtns('<button class="tool-btn" data-hash="SHA-1">SHA-1</button><button class="tool-btn" data-hash="SHA-256">SHA-256</button><button class="tool-btn" data-hash="SHA-384">SHA-384</button><button class="tool-btn" data-hash="SHA-512">SHA-512</button>'));
  } else if (id === "uuid") {
    h += toolIoBlock(toolStdBtns('<button class="tool-btn" id="tl-gen1">1</button><button class="tool-btn ghost" id="tl-gen5">5</button><button class="tool-btn ghost" id="tl-gen10">10</button>'));
  } else if (id === "time") {
    h += toolIoBlock(toolStdBtns('<button class="tool-btn" id="tl-run">' + esc(t("toolRun")) + '</button><button class="tool-btn ghost" id="tl-now">' + esc(t("toolNow")) + "</button>"));
  }
  h += "</div>";
  p.innerHTML = h;
  var on = function (bid, fn) { var b = document.getElementById(bid); if (b) b.onclick = fn; };
  on("tl-copy", function () { copyText(toolOutVal()); });
  on("tl-clear", function () { var a = $("#tool-in"); if (a) a.value = ""; toolOut(""); });
  on("tl-clear2", function () { var a = $("#tl-pattern"); if (a) a.value = ""; var b = $("#tl-test"); if (b) b.value = ""; var o = $("#tool-matches"); if (o) o.textContent = t("toolMatches") + ": 0"; });
  if (id === "json") {
    on("tl-format", function () { try { toolOut(JSON.stringify(JSON.parse(toolIn()), null, 2)); } catch (e) { toolOut(t("toolInvalid") + ": " + e.message); } });
    on("tl-minify", function () { try { toolOut(JSON.stringify(JSON.parse(toolIn()))); } catch (e) { toolOut(t("toolInvalid") + ": " + e.message); } });
  } else if (id === "base64") {
    on("tl-enc", function () { try { toolOut(b64enc(toolIn())); } catch (e) { toolOut(t("toolInvalid") + ": " + e.message); } });
    on("tl-dec", function () { try { toolOut(b64dec(toolIn())); } catch (e) { toolOut(t("toolInvalid") + ": " + e.message); } });
  } else if (id === "url") {
    on("tl-enc", function () { try { toolOut(encodeURIComponent(toolIn())); } catch (e) { toolOut(t("toolInvalid") + ": " + e.message); } });
    on("tl-dec", function () { try { toolOut(decodeURIComponent(toolIn())); } catch (e) { toolOut(t("toolInvalid") + ": " + e.message); } });
  } else if (id === "jwt") {
    on("tl-run", function () {
      try {
        var parts = toolIn().trim().split(".");
        if (parts.length !== 3) throw new Error("3 parts");
        var head = JSON.parse(b64urlDec(parts[0])), pay = JSON.parse(b64urlDec(parts[1]));
        toolOut("header:\n" + JSON.stringify(head, null, 2) + "\npayload:\n" + JSON.stringify(pay, null, 2));
      } catch (e) { toolOut(t("toolInvalid") + ": " + e.message); }
    });
  } else if (id === "regex") {
    on("tl-run", function () {
      var pat = ($("#tl-pattern") || {}).value || "", fl = ($("#tl-flags") || {}).value || "g", txt = ($("#tl-test") || {}).value || "";
      var out = $("#tool-matches"); if (!out) return;
      var re; try { re = new RegExp(pat, fl.indexOf("g") === -1 ? fl + "g" : fl); } catch (e) { out.textContent = t("toolInvalid") + ": " + e.message; return; }
      var lines = [], m, n = 0;
      while ((m = re.exec(txt)) !== null) {
        n++;
        lines.push("#" + n + "  @" + m.index + "  " + JSON.stringify(m[0]) + (m.length > 1 ? "  (" + m.slice(1).map(function (g) { return JSON.stringify(g); }).join(", ") + ")" : ""));
        if (m[0] === "") re.lastIndex++;
        if (n >= 200) break;
      }
      out.textContent = n === 0 ? t("toolMatches") + ": 0" : t("toolMatches") + ": " + n + "\n" + lines.join("\n");
    });
  } else if (id === "hash") {
    $$("[data-hash]").forEach(function (b) {
      b.onclick = function () {
        var algo = b.getAttribute("data-hash");
        if (!window.crypto || !crypto.subtle) { toolOut(t("toolInvalid")); return; }
        shaHex(algo, toolIn()).then(function (hex) { toolOut(hex); }).catch(function (e) { toolOut(t("toolInvalid") + ": " + e.message); });
      };
    });
  } else if (id === "uuid") {
    var genN = function (n) { var arr = []; for (var i = 0; i < n; i++) arr.push(genUuid()); toolOut(arr.join("\n")); };
    on("tl-gen1", function () { genN(1); }); on("tl-gen5", function () { genN(5); }); on("tl-gen10", function () { genN(10); });
  } else if (id === "time") {
    on("tl-now", function () { var a = $("#tool-in"); if (a) a.value = String(Math.floor(Date.now() / 1000)); });
    on("tl-run", function () {
      var v = toolIn().trim(); if (!v) return;
      if (/^-?\d+$/.test(v)) {
        var n = parseInt(v, 10), ms = Math.abs(n) < 1e11 ? n * 1000 : n, d = new Date(ms);
        toolOut(isNaN(d.getTime()) ? t("toolInvalid") : d.toLocaleString() + "\n" + d.toISOString());
      } else {
        var d2 = new Date(v);
        toolOut(isNaN(d2.getTime()) ? t("toolInvalid") : String(Math.floor(d2.getTime() / 1000)) + " (s)\n" + String(d2.getTime()) + " (ms)");
      }
    });
  } else if (id === "pass") {
    on("tl-gen", function () {
      var len = parseInt(($("#tl-len") || {}).value || "16", 10); if (!(len > 0)) len = 16; if (len > 128) len = 128;
      var chars = "abcdefghijklmnopqrstuvwxyz";
      if ($("#tl-upper") && $("#tl-upper").checked) chars += "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
      if ($("#tl-digits") && $("#tl-digits").checked) chars += "0123456789";
      if ($("#tl-symbols") && $("#tl-symbols").checked) chars += "!@#$%^&*()-_=+[]{};:,.<>?";
      var rnd = new Uint32Array(len); crypto.getRandomValues(rnd);
      var out = ""; for (var i = 0; i < len; i++) out += chars[rnd[i] % chars.length];
      toolOut(out);
    });
  } else if (id === "color") {
    on("tl-run", function () {
      var rgb = hexToRgb(($("#tl-hex") || {}).value || "");
      if (!rgb) { toolOut(t("toolInvalid")); return; }
      var hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
      var sw = $("#tl-swatch"); if (sw) sw.style.background = "rgb(" + rgb.r + "," + rgb.g + "," + rgb.b + ")";
      toolOut("HEX  #" + [rgb.r, rgb.g, rgb.b].map(function (x) { return ("0" + x.toString(16)).slice(-2); }).join("") +
        "\nRGB  rgb(" + rgb.r + ", " + rgb.g + ", " + rgb.b + ")" +
        "\nHSL  hsl(" + hsl.h + ", " + hsl.s + "%, " + hsl.l + "%)");
    });
  }
}


/* ---------- sponsored ads (sidebar + in-feed + «أعلن معانا») ---------- */
/* Ads load in parallel and never block the feed or likes. Cached 5 min.
   Impressions count once per ad+placement per session, only when the
   card actually scrolls into view. */
var _adsCache = null, _adsAt = 0;
function loadAds() {
  if (_adsCache && Date.now() - _adsAt < 5 * 60 * 1000) return Promise.resolve(_adsCache);
  return api("/api/ads").then(function (d) {
    _adsCache = { sidebar: d.sidebar || [], feed: d.feed || [] }; _adsAt = Date.now();
    return _adsCache;
  }).catch(function () { return { sidebar: [], feed: [] }; });
}
function adCardHtml(ad, placement) {
  return '<article class="ad-card" data-ad="' + ad.id + '" data-ad-place="' + placement + '">' +
    '<div class="ad-label">' + esc(t("sponsored")) + "</div>" +
    '<a class="ad-link" href="' + escAttr(ad.click_url) + '" target="_blank" rel="sponsored noopener">' +
    (ad.image_url ? '<img class="ad-img" src="' + escAttr(ad.image_url) + '" alt="" loading="lazy">' : "") +
    '<div class="ad-title">' + esc(ad.title) + "</div>" +
    (ad.body ? '<div class="ad-body">' + esc(ad.body) + "</div>" : "") +
    '<span class="ad-cta">' + esc(ctaLabel(ad.cta_label)) + "</span></a></article>";
}
function houseAdHtml(placement) {
  return '<article class="ad-card ad-house" data-ad-place="' + placement + '">' +
    '<div class="ad-label">' + esc(t("sponsored")) + "</div>" +
    '<button class="ad-link ad-house-btn" data-advertise="1">' +
    '<div class="ad-title">' + esc(t("advertiseHere")) + "</div>" +
    '<div class="ad-body">' + esc(t("advertiseHereSub")) + "</div></button></article>";
}
function bindAds(root) {
  $$("[data-advertise]", root).forEach(function (b) { b.onclick = function () { go("advertise"); }; });
  var cards = $$("[data-ad]", root);
  if (!cards.length || typeof IntersectionObserver === "undefined") return;
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (en) {
      if (!en.isIntersecting) return;
      io.unobserve(en.target);
      var key = "ad-imp-" + en.target.getAttribute("data-ad") + "-" + en.target.getAttribute("data-ad-place");
      try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, "1"); } catch (e) {}
      api("/api/ads/" + en.target.getAttribute("data-ad") + "/impression", { method: "POST" }).catch(function () {});
    });
  }, { threshold: 0.5 });
  cards.forEach(function (c) { io.observe(c); });
}
/* Feed HTML with a sponsored card after every 5 posts, cycling the
   active feed ads; with none active, one «أعلن هنا» card after the
   5th post (never repeated, never crowding the feed). */
function feedWithAds(posts) {
  var html = posts.map(postCardHtml).join("");
  loadAds().then(function (ads) {
    var feedEl = $("#feed"); if (!feedEl || state.view !== "home") return;
    var cards = $$("[data-post]", feedEl);
    if (cards.length < 5) return;
    var spots = [];
    for (var i = 4; i < cards.length; i += 5) spots.push(cards[i]);
    spots.forEach(function (anchor, idx) {
      if (anchor.nextElementSibling && anchor.nextElementSibling.classList.contains("ad-card")) return;
      var tmp = document.createElement("div");
      tmp.innerHTML = ads.feed.length ? adCardHtml(ads.feed[idx % ads.feed.length], "feed") : (idx === 0 ? houseAdHtml("feed") : "");
      if (tmp.firstChild) anchor.parentNode.insertBefore(tmp.firstChild, anchor.nextSibling);
    });
    bindAds(feedEl);
  });
  return html;
}
function railAdHtml(ads) {
  return '<div class="rail-card ad-rail">' + (ads.sidebar.length ? adCardHtml(ads.sidebar[Math.floor(Date.now() / 60000) % ads.sidebar.length], "sidebar") : houseAdHtml("sidebar")) + "</div>";
}

function ctaLabel(c) { return t(c === "whatsapp" ? "adCtaWhatsapp" : c === "follow" ? "adCtaFollow" : c === "learn" ? "adCtaLearn" : c === "signup" ? "adCtaSignup" : "adCtaVisit"); }
function objectiveLabel(o) { return t(o === "whatsapp" ? "adObjWhatsapp" : o === "followers" ? "adObjFollowers" : "adObjTraffic"); }
function adStatusLabel(ad) {
  if (ad.status === "approved" && ad.ends_at && Date.parse(ad.ends_at) < Date.now()) return t("adStatusEnded");
  if (ad.status === "approved") return t("adStatusLive");
  if (ad.status === "pending_payment") return t("adStatusPayment");
  if (ad.status === "rejected") return t("adStatusRejected");
  return t("adStatusReview");
}
function placementLabel(p) { return p === "sidebar" ? t("adSidebar") : p === "both" ? t("adBoth") : t("adFeed"); }


/* Place targeting map (Leaflet/OpenStreetMap, loaded lazily only when
   the advertiser or profile opens it — the feed never pays for it). */
var leafletPromise = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise(function (resolve, reject) {
    var css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css";
    document.head.appendChild(css);
    var js = document.createElement("script");
    js.src = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js";
    js.onload = function () { resolve(window.L); };
    js.onerror = reject;
    document.head.appendChild(js);
  });
  return leafletPromise;
}
/* Pin + circle picker. opts: {lat,lng,radiusKm,showRadius,onChange}.
   Drag the pin or tap the map to move it; the slider grows/shrinks
   the circle. Nothing is confirmed until the caller confirms. */
function mountPlaceMap(el, opts) {
  return loadLeaflet().then(function (L) {
    var lat = opts.lat != null ? opts.lat : 30.0444; // Cairo default
    var lng = opts.lng != null ? opts.lng : 31.2357;
    var radiusKm = opts.radiusKm || 25;
    var map = L.map(el).setView([lat, lng], radiusKm > 80 ? 6 : radiusKm > 30 ? 8 : 10);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18, attribution: "&copy; OpenStreetMap"
    }).addTo(map);
    var marker = L.marker([lat, lng], { draggable: true }).addTo(map);
    var circle = opts.showRadius ? L.circle([lat, lng], { radius: radiusKm * 1000, color: "#1d9bf0", weight: 2, fillOpacity: 0.12 }).addTo(map) : null;
    function emit() {
      var ll = marker.getLatLng();
      if (circle) circle.setLatLng(ll);
      if (opts.onChange) opts.onChange({ lat: ll.lat, lng: ll.lng, radiusKm: radiusKm });
    }
    marker.on("dragend", emit);
    map.on("click", function (e) { marker.setLatLng(e.latlng); emit(); });
    setTimeout(function () { map.invalidateSize(); }, 60);
    emit();
    return {
      setRadius: function (km) { radiusKm = km; if (circle) circle.setRadius(km * 1000); emit(); },
      setPoint: function (la, ln) { marker.setLatLng([la, ln]); map.setView([la, ln], Math.max(map.getZoom(), 10)); emit(); },
      value: function () { var ll = marker.getLatLng(); return { lat: ll.lat, lng: ll.lng, radiusKm: radiusKm }; },
      destroy: function () { map.remove(); }
    };
  });
}

async function renderAdvertise() {
  layout('<div class="topbar"><h1>' + esc(t("advertiseTitle")) + '</h1></div><div class="page" id="adv-page"><p class="muted">' + esc(t("loading")) + "</p></div>");
  var page = $("#adv-page"); if (!page) return;
  var cfg, mine;
  try {
    cfg = await api("/api/ads/config");
    mine = (await api("/api/ads/mine")).ads || [];
  } catch (e) { page.innerHTML = '<p class="err-msg">' + esc(e.message) + "</p>"; return; }
  if (state.view !== "advertise") return;
  var wiz = { step: 1, objective: "traffic", interests: [], lang: "", place: null, placeConfirmed: false, radiusKm: 25,
    mode: "package", package_id: cfg.packages[0] ? cfg.packages[0].id : "", placement: "feed", days: 7, dailyBudget: 50, budgetEstimate: null,
    title: "", body: "", link: "", cta: "visit", image: null, estimate: null };
  function pkg() { return cfg.packages.filter(function (x) { return x.id === wiz.package_id; })[0] || cfg.packages[0]; }
  function budget() {
    if (wiz.mode === "package") { var p = pkg(); return { placement: p.placement, days: p.days, daily: Math.round(p.price / p.days * 100) / 100, total: p.price }; }
    return { placement: wiz.placement, days: wiz.days, daily: wiz.dailyBudget, total: Math.round(wiz.dailyBudget * wiz.days) };
  }
  function previewHtml(place) {
    var ad = { id: 0, title: wiz.title || t("adTitle"), body: wiz.body, image_url: wiz.image, click_url: "#", cta_label: wiz.cta };
    return '<div class="adv-preview"><div class="muted small">' + esc(t(place === "sidebar" ? "adPreviewSidebar" : "adPreviewFeed")) + "</div>" + adCardHtml(ad, place) + "</div>";
  }
  function stepsHtml() {
    var names = ["adStepObjective", "adStepAudience", "adStepBudget", "adStepCreative", "adStepReview"];
    return '<div class="adv-steps">' + names.map(function (n, i) {
      return '<span class="adv-step' + (wiz.step === i + 1 ? " on" : "") + '">' + esc(t(n)) + "</span>";
    }).join("") + "</div>";
  }
  function draw() {
    var b = budget(), html = '<p class="muted">' + esc(t("advertiseSub")) + "</p>" + stepsHtml();
    if (wiz.step === 1) {
      html += '<h2 class="adv-h">' + esc(t("adStepObjective")) + '</h2><div class="adv-objs">' +
        [["traffic", "adObjTraffic", "adObjTrafficSub"], ["whatsapp", "adObjWhatsapp", "adObjWhatsappSub"], ["followers", "adObjFollowers", "adObjFollowersSub"]].map(function (o) {
          return '<button class="adv-obj' + (wiz.objective === o[0] ? " on" : "") + '" data-obj="' + o[0] + '"><b>' + esc(t(o[1])) + "</b><span>" + esc(t(o[2])) + "</span></button>";
        }).join("") + "</div>";
    } else if (wiz.step === 2) {
      html += '<h2 class="adv-h">' + esc(t("adStepAudience")) + '</h2><label>' + esc(t("adTargetInterests")) + '</label><div class="adv-ints">' +
        (cfg.interests || []).map(function (x) {
          return '<label class="adv-int"><input type="checkbox" class="adv-interest" value="' + escAttr(x) + '"' + (wiz.interests.indexOf(x) >= 0 ? " checked" : "") + "> " + esc(ti("interests", x)) + "</label>";
        }).join("") + '</div><label>' + esc(t("adTargetLang")) + '</label><select id="adv-lang"><option value="">' + esc(t("adLangAll")) + '</option><option value="ar">العربية</option><option value="en">English</option></select>' +
        '<label>' + esc(t("adPlaceTitle")) + '</label><p class="muted small">' + esc(t("adPlaceHint")) + '</p>' +
        '<div style="display:flex;gap:8px"><input id="adv-place-q" placeholder="' + escAttr(t("adPlaceSearch")) + '" style="flex:1"><button class="btn-ghost" id="adv-place-search" type="button">' + esc(t("adPlaceSearchBtn")) + '</button></div><div id="adv-place-results"></div><div id="adv-map" class="adv-map"></div>' +
        '<label>' + esc(t("adRadius")) + ': <b id="adv-radius-val">' + wiz.radiusKm + " " + esc(t("adKm")) + '</b></label><input id="adv-radius" type="range" min="1" max="300" step="1" value="' + wiz.radiusKm + '">' +
        '<button class="btn-accent" id="adv-confirm-place" type="button">' + esc(t("adConfirmPlace")) + '</button> <span id="adv-place-state" class="muted small">' + (wiz.placeConfirmed ? "✓ " + esc(t("adPlaceConfirmed")) : "") + "</span>" +
        '<div class="adv-reach" id="adv-reach">' + esc(t("adReach")) + ": " + esc(t("loading")) + "</div>";
    } else if (wiz.step === 3) {
      html += '<h2 class="adv-h">' + esc(t("adStepBudget")) + '</h2><div class="adv-pkgs">' +
        cfg.packages.map(function (p) {
          return '<label class="adv-pkg"><input type="radio" name="adv-mode" value="pkg:' + escAttr(p.id) + '"' + (wiz.mode === "package" && wiz.package_id === p.id ? " checked" : "") + "> <b>" + esc(placementLabel(p.placement)) + "</b> — " + p.days + " " + esc(t("adDays")) + " — " + p.price + " " + esc(t("egp")) + "</label>";
        }).join("") +
        '<label class="adv-pkg"><input type="radio" name="adv-mode" value="custom"' + (wiz.mode === "custom" ? " checked" : "") + "> <b>" + esc(t("adCustomDays")) + '</b></label></div>' +
        '<label>' + esc(t("adPlacement")) + '</label><select id="adv-place"><option value="sidebar">' + esc(t("adSidebar")) + '</option><option value="feed">' + esc(t("adFeed")) + '</option><option value="both">' + esc(t("adBoth")) + '</option></select>' +
        '<label>' + esc(t("adDays")) + '</label><input id="adv-days" type="number" min="4" max="365" value="' + wiz.days + '">' +
        '<label>' + esc(t("adDailyBudget")) + '</label><input id="adv-daily" type="number" min="30" step="10" value="' + wiz.dailyBudget + '">' +
        '<div class="adv-reach">' + b.daily + " " + esc(t("egp")) + " " + esc(t("adDaily")) + " × " + b.days + " " + esc(t("adDays")) + " = <b>" + b.total + " " + esc(t("egp")) + "</b> (" + esc(t("adTotal")) + ")" +
        '<div id="adv-budget-est" style="margin-top:8px"></div><div class="muted small">' + esc(t("adEstNote")) + "</div></div>";
    } else if (wiz.step === 4) {
      html += '<h2 class="adv-h">' + esc(t("adStepCreative")) + '</h2>' +
        '<label>' + esc(t("adTitle")) + '</label><input id="adv-title" maxlength="100" value="' + escAttr(wiz.title) + '">' +
        '<label>' + esc(t("adBody")) + '</label><textarea id="adv-body" maxlength="300">' + esc(wiz.body) + "</textarea>" +
        '<label>' + esc(t("adLink")) + '</label><input id="adv-link" dir="ltr" placeholder="' + (wiz.objective === "whatsapp" ? "https://wa.me/2010..." : "https://") + '" value="' + escAttr(wiz.link) + '">' +
        '<label>' + esc(t("adImage")) + '</label><input id="adv-image" type="file" accept="image/*">' +
        '<label>' + esc(t("adCta")) + '</label><select id="adv-cta">' +
        ["visit", "whatsapp", "follow", "learn", "signup"].map(function (c) { return '<option value="' + c + '"' + (wiz.cta === c ? " selected" : "") + ">" + esc(ctaLabel(c)) + "</option>"; }).join("") + "</select>" +
        '<div id="adv-previews">' + previewHtml("feed") + previewHtml("sidebar") + "</div>";
    } else {
      html += '<h2 class="adv-h">' + esc(t("adStepReview")) + '</h2><p class="muted">' + esc(t("adReviewSub")) + "</p>" +
        '<div class="adv-reach">' + esc(t("adObjectiveLabel")) + ": <b>" + esc(objectiveLabel(wiz.objective)) + "</b> • " + esc(placementLabel(b.placement)) + " • " + b.days + " " + esc(t("adDays")) +
        " • " + esc(t("adTotal")) + ": <b>" + b.total + " " + esc(t("egp")) + "</b>" +
        (wiz.estimate && wiz.estimate.matched_users != null ? " • " + esc(t("adReach")) + ": <b>" + wiz.estimate.matched_users + "</b>" : "") + " • " + esc(t("adRadius")) + ": <b>" + wiz.radiusKm + " " + esc(t("adKm")) + "</b>" +
        (wiz.budgetEstimate ? " • " + esc(t("adEstVisits")) + ": <b>" + wiz.budgetEstimate.visits_per_day.low + "–" + wiz.budgetEstimate.visits_per_day.high + "</b>" : "") + "</div>" +
        previewHtml(b.placement === "sidebar" ? "sidebar" : "feed") +
        '<div id="adv-err" class="err-msg"></div><button class="btn-accent" id="adv-create">' + esc(t("adCreate")) + "</button>";
    }
    html += '<div class="adv-nav">' +
      (wiz.step > 1 ? '<button class="btn-ghost" id="adv-back">' + esc(t("adBack")) + "</button>" : "<span></span>") +
      (wiz.step < 5 ? '<button class="btn-accent" id="adv-next">' + esc(t("adNext")) + "</button>" : "") + "</div>" +
      '<h2 class="adv-h" style="margin-top:28px">' + esc(t("adMyAds")) + '</h2><div id="adv-mine">' +
      (mine.length ? mine.map(function (ad) { return myAdHtml(ad, cfg); }).join("") : '<p class="muted">' + esc(t("adNoAdsYet")) + "</p>") + "</div>";
    page.innerHTML = html;
    bindMyAds(cfg);
    $$("[data-obj]", page).forEach(function (btn) { btn.onclick = function () {
      wiz.objective = btn.getAttribute("data-obj");
      if (wiz.objective === "whatsapp") wiz.cta = "whatsapp"; else if (wiz.objective === "followers") wiz.cta = "follow"; else wiz.cta = "visit";
      draw();
    }; });
    function refreshEstimate() {
      wiz.interests = $$(".adv-interest", page).filter(function (c) { return c.checked; }).map(function (c) { return c.value; });
      wiz.lang = ($("#adv-lang") || {}).value || "";
      var el = $("#adv-reach"); if (!el) return;
      if (!wiz.placeConfirmed || !wiz.place) { el.innerHTML = esc(t("adReach")) + ": —<div class=\"muted small\">" + esc(t("adPlaceRequired")) + "</div>"; return; }
      api("/api/ads/estimate", { method: "POST", body: { target_interests: wiz.interests, target_lang: wiz.lang || null,
          target_lat: wiz.place.lat, target_lng: wiz.place.lng, target_radius_km: wiz.radiusKm } })
        .then(function (d) { wiz.estimate = d; var e2 = $("#adv-reach"); if (e2) e2.innerHTML = esc(t("adReach")) + ": <b>" + (d.matched_users == null ? "—" : d.matched_users) + "</b> " + esc(t("adReachOf")) + " " + (d.located_users == null ? "—" : d.located_users) + " " + esc(t("adReachLocated")) + " " + (d.total_users == null ? "—" : d.total_users) + '<div class="muted small">' + esc(t("adReachNote")) + "</div>"; })
        .catch(function () {});
    }
    if (wiz.step === 2) {
      $("#adv-lang").value = wiz.lang;
      $$(".adv-interest", page).forEach(function (c) { c.onchange = refreshEstimate; });
      $("#adv-lang").onchange = refreshEstimate;
      var placeMap = null;
      mountPlaceMap($("#adv-map"), {
        lat: wiz.place ? wiz.place.lat : null, lng: wiz.place ? wiz.place.lng : null,
        radiusKm: wiz.radiusKm, showRadius: true,
        onChange: function (v) {
          var moved = !wiz.place || Math.abs(v.lat - wiz.place.lat) > 1e-9 || Math.abs(v.lng - wiz.place.lng) > 1e-9 || v.radiusKm !== wiz.radiusKm;
          wiz.place = { lat: v.lat, lng: v.lng }; wiz.radiusKm = v.radiusKm;
          if (moved && wiz.placeConfirmed) { wiz.placeConfirmed = false; var st = $("#adv-place-state"); if (st) st.textContent = ""; refreshEstimate(); }
        }
      }).then(function (m) { placeMap = m; }).catch(function () {});
      $("#adv-radius").oninput = function () {
        wiz.radiusKm = Number(this.value) || 25;
        $("#adv-radius-val").textContent = wiz.radiusKm + " " + t("adKm");
        if (placeMap) placeMap.setRadius(wiz.radiusKm);
      };
      function doPlaceSearch() {
        var q = $("#adv-place-q").value.trim(); if (q.length < 2) return;
        api("/api/geo/search?q=" + encodeURIComponent(q)).then(function (d) {
          var box = $("#adv-place-results");
          box.innerHTML = (d.results || []).map(function (r, i) {
            return '<button class="link-btn adv-place-hit" data-i="' + i + '" type="button" style="display:block;text-align:inherit;padding:6px 0">📍 ' + esc(r.name) + "</button>";
          }).join("");
          $$(".adv-place-hit", box).forEach(function (b) { b.onclick = function () {
            var r = d.results[Number(b.getAttribute("data-i"))];
            if (placeMap && r) placeMap.setPoint(r.lat, r.lng);
            box.innerHTML = "";
          }; });
        }).catch(function () {});
      }
      $("#adv-place-search").onclick = doPlaceSearch;
      $("#adv-place-q").onkeydown = function (e) { if (e.key === "Enter") { e.preventDefault(); doPlaceSearch(); } };
      $("#adv-confirm-place").onclick = function () {
        if (placeMap) { var v = placeMap.value(); wiz.place = { lat: v.lat, lng: v.lng }; wiz.radiusKm = v.radiusKm; }
        wiz.placeConfirmed = true;
        $("#adv-place-state").textContent = "✓ " + t("adPlaceConfirmed");
        refreshEstimate();
      };
      refreshEstimate();
    }
    if (wiz.step === 3) {
      $("#adv-place").value = wiz.placement;
      $$('input[name="adv-mode"]', page).forEach(function (r) { r.onchange = function () {
        if (r.value === "custom") wiz.mode = "custom"; else { wiz.mode = "package"; wiz.package_id = r.value.slice(4); }
        draw();
      }; });
      $("#adv-place").onchange = function () { wiz.placement = this.value; wiz.mode = "custom"; draw(); };
      $("#adv-days").onchange = function () { wiz.days = Math.min(365, Math.max(4, Number(this.value) || 7)); wiz.mode = "custom"; draw(); };
      function refreshBudgetEstimate() {
        var el = $("#adv-budget-est"); if (!el || !wiz.place) return;
        var bb = budget();
        api("/api/ads/estimate", { method: "POST", body: { target_interests: wiz.interests, target_lang: wiz.lang || null,
            target_lat: wiz.place.lat, target_lng: wiz.place.lng, target_radius_km: wiz.radiusKm,
            placement: bb.placement, daily_budget: bb.daily } })
          .then(function (d) {
            wiz.estimate = d; wiz.budgetEstimate = d.budget_estimate;
            var e2 = $("#adv-budget-est"); if (!e2 || !d.budget_estimate) return;
            e2.innerHTML = esc(t("adReach")) + ": <b>" + d.matched_users + "</b> • " +
              esc(t("adEstViews")) + ": <b>" + d.budget_estimate.impressions_per_day.low + "–" + d.budget_estimate.impressions_per_day.high + "</b> • " +
              esc(t("adEstVisits")) + ": <b>" + d.budget_estimate.visits_per_day.low + "–" + d.budget_estimate.visits_per_day.high + "</b>";
          }).catch(function () {});
      }
      $("#adv-daily").onchange = function () { wiz.dailyBudget = Math.max(30, Number(this.value) || 50); wiz.mode = "custom"; draw(); };
      refreshBudgetEstimate();
    }
    if (wiz.step === 4) {
      ["adv-title", "adv-body", "adv-link"].forEach(function (id) {
        $("#" + id).oninput = function () {
          wiz.title = $("#adv-title").value; wiz.body = $("#adv-body").value; wiz.link = $("#adv-link").value;
          $("#adv-previews").innerHTML = previewHtml("feed") + previewHtml("sidebar");
        };
      });
      $("#adv-cta").onchange = function () { wiz.cta = this.value; $("#adv-previews").innerHTML = previewHtml("feed") + previewHtml("sidebar"); };
      $("#adv-image").onchange = async function () {
        var f = this.files && this.files[0]; if (!f) return;
        try { wiz.image = await compressImage(f); $("#adv-previews").innerHTML = previewHtml("feed") + previewHtml("sidebar"); } catch (e) { toast(e.message); }
      };
    }
    var back = $("#adv-back"); if (back) back.onclick = function () { wiz.step--; draw(); };
    var next = $("#adv-next"); if (next) next.onclick = function () {
      if (wiz.step === 2 && !wiz.placeConfirmed) { toast(t("adPlaceRequired")); return; }
      wiz.step++; draw();
    };
    var create = $("#adv-create");
    if (create) create.onclick = async function () {
      var err = $("#adv-err"); err.textContent = ""; create.disabled = true;
      var body = { objective: wiz.objective, cta_label: wiz.cta, title: wiz.title.trim(), body: wiz.body.trim(), link_url: wiz.link.trim(),
        target_interests: wiz.interests, target_lang: wiz.lang || null, target_lat: wiz.place.lat, target_lng: wiz.place.lng, target_radius_km: wiz.radiusKm };
      if (wiz.mode === "package") body.package_id = wiz.package_id; else { body.placement = wiz.placement; body.days = wiz.days; body.daily_budget = wiz.dailyBudget; }
      if (wiz.image) body.image = wiz.image;
      try { await api("/api/ads", { method: "POST", body: body }); toast(t("adCreated")); renderAdvertise(); }
      catch (e) { create.disabled = false; err.textContent = e.message; }
    };
  }
  draw();
}
function myAdHtml(ad, cfg) {
  var canPay = !ad.paid && (ad.status === "pending_payment" || ad.status === "pending_review");
  return '<div class="adv-mine-card" data-my-ad="' + ad.id + '">' +
    (ad.image_url ? '<img class="ad-img" src="' + escAttr(ad.image_url) + '" alt="">' : "") +
    '<div class="bold">' + esc(ad.title) + '</div><div class="muted small">' +
    esc(objectiveLabel(ad.objective)) + " • " + esc(placementLabel(ad.placement)) + " • " + (ad.package_days || "") + " " + esc(t("adDays")) + " • " + (ad.price || "") + " " + esc(t("egp")) +
    " • " + esc(adStatusLabel(ad)) + (ad.paid ? " • " + esc(t("adPaid")) : "") +
    (ad.ends_at ? " • " + esc(t("adEndsAt")) + " " + esc(fmtDate(ad.ends_at)) : "") + "</div>" +
    '<div class="muted small">' + (ad.impressions || 0) + " " + esc(t("adImpressions")) + " • " + (ad.clicks || 0) + " " + esc(t("adClicks")) + "</div>" +
    (ad.review_note ? '<div class="err-msg">' + esc(t("adReviewNote")) + ": " + esc(ad.review_note) + "</div>" : "") +
    (canPay && cfg.online_payment ? '<button class="btn-accent adv-pay" data-id="' + ad.id + '">' + esc(t("adPayNow")) + "</button>" : "") +
    (canPay && !cfg.online_payment ? '<div class="muted small">' + esc(t("adPayUnavailable")) + "</div>" : "") +
    (canPay && cfg.instapay ? '<div class="muted small">' + esc(t("adInstapayPay")) + ' <b dir="ltr">' + esc(cfg.instapay.handle) + "</b>" +
      (cfg.instapay.name ? " (" + esc(cfg.instapay.name) + ")" : "") + '</div><label class="adv-proof">' + esc(t("adProofUpload")) +
      '<input type="file" accept="image/*" class="adv-proof-file" data-id="' + ad.id + '"></label>' : "") +
    (!(ad.status === "approved" && ad.active) ? '<button class="link-btn adv-del" data-id="' + ad.id + '">' + esc(t("adDelete")) + "</button>" : "") +
    "</div>";
}
function bindMyAds(cfg) {
  $$(".adv-pay").forEach(function (b) {
    b.onclick = function () {
      b.disabled = true;
      api("/api/ads/" + b.getAttribute("data-id") + "/pay", { method: "POST" })
        .then(function (d) { location.href = d.checkout_url; })
        .catch(function (e) { b.disabled = false; toast(e.message); });
    };
  });
  $$(".adv-proof-file").forEach(function (inp) {
    inp.onchange = async function () {
      var f = inp.files && inp.files[0]; if (!f) return;
      try {
        var uri = await compressImage(f);
        await api("/api/ads/" + inp.getAttribute("data-id") + "/proof", { method: "POST", body: { proof: uri } });
        renderAdvertise();
      } catch (e) { toast(e.message); }
    };
  });
  $$(".adv-del").forEach(function (b) {
    b.onclick = function () {
      api("/api/ads/" + b.getAttribute("data-id"), { method: "DELETE" })
        .then(function () { renderAdvertise(); }).catch(function (e) { toast(e.message); });
    };
  });
}

/* ---------- render dispatcher ---------- */
function render() {
  destroyPet3D();
  applyPrefs();
  if (state.view !== "home") stopFeedPoll();
  if (state.view !== "chat") stopDmPoll();
  var oldModal = document.getElementById("compose-modal-root"); if (oldModal) oldModal.remove();
  if (!state.user) {
    state.composeOpen = false;
    if (state.view === "2fa" && state.twoFaChallenge) { renderTwoFactor(state.twoFaChallenge); return; }
    if (state.view === "signup") { renderSignup(); return; }
    if (state.view === "forgot") { renderForgot(); return; }
    if (state.view === "reset") { renderReset(state.viewParam); return; }
    if (state.view === "login") { renderLogin(); return; }
    if (!guestCanView(state.view, state.viewParam)) { state.view = "login"; state.viewParam = null; renderLogin(); return; }
    /* Guest read-only view: fall through to the normal dispatcher. */
  } else if (!state.user.onboarded) { state.composeOpen = false; if (!state.wiz) state.wiz = freshWizard(); renderWizard(); return; }
  if (state.view === "wizard") { renderWizard(); return; }
  /* Legacy "compose" view (e.g. a stale in-memory state): the full-page
     composer no longer exists — open the modal over the home view. */
  if (state.view === "compose") { state.view = "home"; if (!state.compose) state.compose = freshCompose(); state.composeOpen = true; }
  if (state.view === "scheduled") renderScheduled();
  else if (state.view === "people") renderPeople();
  else if (state.view === "profile") renderProfile(state.viewParam);
  else if (state.view === "bookmarks") renderBookmarks();
  else if (state.view === "settings") renderSettings();
  else if (state.view === "search") renderSearch(state.viewParam || "");
  else if (state.view === "notifications") renderNotifications();
  else if (state.view === "messages") renderMessages();
  else if (state.view === "chat") renderChat(state.viewParam);
  else if (state.view === "explore") renderExplore();
  else if (state.view === "communities") renderCommunities();
  else if (state.view === "community") renderCommunity(state.viewParam);
  else if (state.view === "companies") renderCompanies();
  else if (state.view === "company") renderCompany(state.viewParam);
  else if (state.view === "companyForm") renderCompanyForm(state.viewParam);
  else if (state.view === "jobs") renderJobs();
  else if (state.view === "job") renderJob(state.viewParam);
  else if (state.view === "articles") renderArticles();
  else if (state.view === "article") renderArticle(state.viewParam);
  else if (state.view === "writeArticle") renderWriteArticle(state.viewParam);
  else if (state.view === "myAnalytics") renderMyAnalytics();
  else if (state.view === "tools") renderTools();
  else if (state.view === "ai") renderAi();
  else if (state.view === "advertise") renderAdvertise();
  else if (state.view === "post") renderPost(state.viewParam);
  else renderHome();
  if (state.composeOpen) renderComposeModal();
  document.body.style.overflow = state.composeOpen ? "hidden" : "";
}
document.addEventListener("DOMContentLoaded", boot);
if (document.readyState !== "loading") boot();
})();
