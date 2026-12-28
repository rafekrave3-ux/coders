"use strict";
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
    '<button id="mind-live">' + ICONS.video + '' + esc(t("socialLive")) + "</button>" +
    '<button id="mind-photo">' + ICONS.image + esc(t("storyPhoto")) + "</button>" +
    '<button id="mind-feeling">' + ICONS.smile + '' + esc(t("socialFeeling")) + "</button>" +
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
    var workLine = expList.length ? (expList[0].title + (expList[0].company ? " — " + expList[0].company : "")) : "";
    var allPhotos = [];
    posts.forEach(function (pp) { (pp.images || []).forEach(function (src) { allPhotos.push(src); }); });
    var allVideos = [];
    posts.forEach(function (pp) { (pp.videos || []).forEach(function (id) { allVideos.push(id); }); });
    var pinnedId = null;
    try { pinnedId = localStorage.getItem("coders-pinned-" + p.handle); } catch (e) {}
    var pinnedPost = pinnedId ? posts.filter(function (pp) { return String(pp.id) === String(pinnedId); })[0] : null;
    var restPosts = pinnedPost ? posts.filter(function (pp) { return pp.id !== pinnedPost.id; }) : posts;
    function photosGrid(list, limit) {
      var items = (limit ? list.slice(0, limit) : list).map(function (src) {
        return '<img src="' + escAttr(postImageSrc(src)) + '" alt="" loading="lazy">';
      }).join("");
      return items ? '<div class="pf-photos-grid">' + items + "</div>" : '<div class="page muted">' + esc(t("noPhotos")) + "</div>";
    }
    var photosPreview = allPhotos.length ?
      '<section class="pf-photos-card"><div class="pf-photos-head"><h3>' + esc(t("photosTab")) + '</h3><button class="link-btn" data-pf-goto="photos">' + esc(t("viewAll")) + "</button></div>" +
      photosGrid(allPhotos, 6) + "</section>" : "";
    var videosHtml = allVideos.length ? '<div class="pf-videos-grid">' + allVideos.map(function (id) {
      return '<video class="protected-video" src="/api/images/' + id + '" controls controlsList="nodownload noremoteplayback" disablepictureinpicture playsinline preload="metadata"></video>';
    }).join("") + "</div>" : '<div class="page muted">' + esc(t("noVideos")) + "</div>";
    wrap.innerHTML =
      '<div class="cover pf-cover-view' + (coverProtected ? " cover-protected" : "") + (p.verified ? " cover-verified" : "") + '" id="pf-cover-view" role="button" tabindex="0" aria-label="' + escAttr(coverProtected ? t("coverPrivate") : t("viewCover")) + '">' + coverHtml +
      '<div class="pf-cover-bar"><button class="group-round" onclick="history.back()" aria-label="' + escAttr(t("back")) + '">‹</button>' +
      '<span class="group-cover-title">' + esc(isOwner ? t("myProfile") : t("profile")) + "</span>" +
      '<span class="pf-cover-tools"><button class="group-round" data-nav="search" aria-label="' + escAttr(t("search")) + '">' + ICONS.search + '</button>' +
      '<button class="group-round" id="pf-theme" aria-label="' + escAttr(t("theme")) + '">☀</button></span></div>' +
      (coverProtected ? '<span class="cover-lock-badge">' + LOCK_SVG + '</span><span class="cover-private-badge" id="pf-cover-private">' + esc(t("coverPrivate")) + '</span>' : "") +
      (isOwner ? '<div class="cover-menu-wrap"><button class="cover-menu-btn" id="pf-cover-menu" title="' + escAttr(t("changeCover")) + '"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg></button><div class="cover-menu hidden" id="pf-cover-menu-list"><button id="pf-cover">' + esc(t("changeCover")) + "</button>" + (p.cover ? '<button id="pf-cover-rm" class="danger">' + esc(t("removeCover")) + "</button>" : "") + '</div></div><input type="file" id="pf-cover-file" accept="image/*" class="hidden">' : "") + "</div>" +
      '<div class="profile-head' + (p.verified ? " profile-verified" : "") + '">' +
      '<div class="pf-ava-wrap">' +
      (p.avatar && p.avatar_visible !== false ? '<button type="button" class="pf-avatar-view" id="pf-avatar-view" aria-label="' + escAttr(t("viewAvatar")) + '">' + avatarHtml(p, "avatar-lg") + '</button>' : avatarHtml(p, "avatar-lg")) +
      (isOwner ? '<button class="pf-ava-cam" id="pf-avatar" title="' + escAttr(t("changeAvatar")) + '">📷</button><input type="file" id="pf-avatar-file" accept="image/*" class="hidden">' : "") + "</div>" +
      '<h2 class="pf-name">' + esc(p.name) + ' ' + verifiedBadge(p) + verifiedChip(p) + '</h2><div class="pf-handle">@' + esc(p.handle) + "</div>" +
      (p.bio ? '<p class="pf-bio">' + esc(p.bio) + "</p>" : "") +
      ((workLine || p.location) ? '<div class="pf-meta">' +
        (workLine ? '<span>' + ICONS.briefcase + esc(workLine) + "</span>" : "") +
        (p.location ? '<span>' + ICONS.pin + esc(p.location) + "</span>" : "") + "</div>" : "") +
      '<div class="pf-stats"><b>' + stats.following + "</b> " + esc(t("followingCount")) + " • <b>" + stats.followers + "</b> " + esc(t("followers")) + " • <b>" + stats.posts + "</b> " + esc(t("posts")) + "</div>" +
      '<div class="pf-actions">' +
      (isOwner ? '<button class="btn-accent pf-main-btn" id="pf-edit">✎ ' + esc(t("editProfile")) + "</button>"
        : '<button class="btn-accent pf-main-btn" id="pf-follow">' + esc(d.isFollowing ? t("following") : t("follow")) + '</button><button class="btn pf-share-btn" id="pf-msg">' + esc(t("message")) + "</button>") +
      '<button class="btn pf-share-btn" id="pf-share">⤓ ' + esc(t("shareProfile")) + '</button>' +
      '<button class="btn pf-dots-btn" id="pf-dots" aria-label="…">•••</button></div>' +
      '<div class="pf-more hidden" id="pf-more">' +
      (isOwner && p.dob ? '<div class="small muted">' + esc(t("birthDate")) + ": " + fmtDate(p.dob) + (p.gender ? " • " + esc(t(p.gender === "male" ? "male" : "female")) : "") + "</div>" : "") +
      (isOwner ? '<button class="link-btn" id="pf-analytics">' + esc(t("myAnalytics")) + "</button>" : "") +
      (isOwner ? '<button class="link-btn" id="pf-links">' + esc(t("links")) + " (" + links.length + "/12) • " + esc(t("editProfile")) + "</button>" : "") +
      "</div></div>" +
      '<nav class="pf-tabs">' +
      '<button class="active" data-pf-tab="posts">' + esc(t("postsTab")) + "</button>" +
      '<button data-pf-tab="about">' + esc(t("aboutTab")) + "</button>" +
      '<button data-pf-tab="friends">' + esc(t("friendsTab")) + "</button>" +
      '<button data-pf-tab="photos">' + esc(t("photosTab")) + "</button>" +
      '<button data-pf-tab="videos">' + esc(t("videosTab")) + "</button></nav>" +
      '<div data-pf-panel="posts">' +
      (pinnedPost ? '<div class="pf-pinned"><div class="pf-pinned-label">📌 ' + esc(t("pinnedPost")) + "</div>" + postCardHtml(pinnedPost) + "</div>" : "") +
      '<div id="pf-posts">' + (restPosts.length ? restPosts.map(postCardHtml).join("") : (pinnedPost ? "" : '<div class="page muted">' + esc(t("noPosts")) + "</div>")) + "</div>" +
      photosPreview + "</div>" +
      '<div data-pf-panel="about" class="hidden"><div class="page pf-about">' +
      (p.bio ? '<p class="pf-bio">' + esc(p.bio) + "</p>" : "") +
      '<div class="muted small">' + (p.location ? esc(p.location) + " • " : "") + (p.website ? '<a href="' + escAttr(p.website) + '" target="_blank" rel="noopener">' + esc(p.website) + "</a> • " : "") + esc(t("joinedOn")) + " " + fmtDate(p.created_at) + "</div>" +
      linksHtml + portfolioHtml +
      (PETS_ENABLED ? petCardHtml(d.pet, p, isOwner) : "") + "</div></div>" +
      '<div data-pf-panel="friends" class="hidden"><div class="page pf-friends">' +
      '<div class="pf-stats"><b>' + stats.following + "</b> " + esc(t("followingCount")) + " • <b>" + stats.followers + "</b> " + esc(t("followers")) + "</div>" +
      '<button class="btn-accent" data-nav="people">' + esc(t("people")) + "</button></div></div>" +
      '<div data-pf-panel="photos" class="hidden">' + photosGrid(allPhotos, 0) + "</div>" +
      '<div data-pf-panel="videos" class="hidden">' + videosHtml + "</div>";
    $$("[data-pf-tab]", wrap).forEach(function (b) {
      b.onclick = function () {
        $$("[data-pf-tab]", wrap).forEach(function (x) { x.classList.toggle("active", x === b); });
        $$("[data-pf-panel]", wrap).forEach(function (x) { x.classList.toggle("hidden", x.getAttribute("data-pf-panel") !== b.getAttribute("data-pf-tab")); });
      };
    });
    $$("[data-pf-goto]", wrap).forEach(function (b) {
      b.onclick = function () {
        var tab = wrap.querySelector('[data-pf-tab="' + b.getAttribute("data-pf-goto") + '"]');
        if (tab) tab.click();
      };
    });
    $$("[data-nav]", wrap).forEach(function (b) { b.onclick = function () { go(b.getAttribute("data-nav"), ""); }; });
    var pshare = $("#pf-share");
    if (pshare) pshare.onclick = function () {
      var url = location.origin + "/#/profile/" + p.handle;
      if (navigator.share) navigator.share({ title: p.name, url: url }).catch(function () {});
      else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { toast(t("linkCopied")); });
    };
    var pdots = $("#pf-dots");
    if (pdots) pdots.onclick = function () { var m = $("#pf-more"); if (m) m.classList.toggle("hidden"); };
    var ptheme = $("#pf-theme");
    if (ptheme) ptheme.onclick = function (ev) { ev.stopPropagation(); state.theme = state.theme === "dark" ? "light" : "dark"; applyPrefs(); };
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
