"use strict";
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

/* ---------- video (Facebook Watch style) ---------- */
async function renderVideo() {
  layout('<div class="topbar"><h1>' + esc(t("socialVideo")) + '</h1></div><div id="video-wrap"><div class="page muted">' + esc(t("loading")) + "</div></div>");
  var wrap = $("#video-wrap");
  try {
    var results = await Promise.all([
      api("/api/feed?tab=foryou&limit=50").catch(function () { return { posts: [] }; }),
      api("/api/explore").catch(function () { return { popularPosts: [] }; })
    ]);
    var seen = {}, vids = [];
    (results[0].posts || []).concat(results[1].popularPosts || []).forEach(function (p) {
      if (p && p.videos && p.videos.length && !seen[p.id]) { seen[p.id] = 1; vids.push(p); }
    });
    wrap.innerHTML = vids.length ? vids.map(postCardHtml).join("") : '<div class="page muted">' + esc(t("noPosts")) + "</div>";
    bindPostCards(wrap);
  } catch (e) { wrap.innerHTML = '<div class="page err-msg">' + esc(e.message) + "</div>"; }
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
      '<button class="btn group-invite" id="comm-invite-btn">' + esc(t("inviteBtn")) + ' 👤+</button>' +
      '<button class="btn group-dots" id="comm-dots-btn" aria-label="…">•••</button></div></div>' +
      '<nav class="group-tabs"><button class="active" data-gtab="discussion">' + esc(t("socialDiscussion")) + '</button><button data-gtab="members">' + esc(t("members")) + '</button><button data-gtab="media">' + esc(t("socialMedia")) + '</button><button data-gtab="files">' + esc(t("socialFiles")) + "</button></nav></section>" +
      (c.isMember ? '<div class="mind-card group-mind"><div class="mind-top">' + avatarHtml(state.user) + '<button class="mind-input" id="comm-mind">' + esc(t("socialWriteGroup")) + "</button></div>" +
        '<div class="mind-actions"><button id="comm-mind-photo">' + ICONS.image + esc(t("storyPhoto")) + '</button><button id="comm-mind-poll">' + ICONS.poll + esc(t("typePoll")) + '</button><button id="comm-mind-q">' + ICONS.clock + esc(t("socialQuestion")) + '</button></div></div>' : "") +
      '<div id="comm-posts">' + (posts.length ? posts.map(postCardHtml).join("") : '<div class="page muted">' + esc(t("noPosts")) + "</div>") + "</div>" +
      '<div id="comm-members" class="page hidden">' + ((d.members || []).length ? d.members.map(function (u) {
        return '<div class="sugg-row">' + avatarHtml(u) + '<div class="who"><div class="nm"><a href="#/profile/' + escAttr(u.handle) + '" style="color:var(--text)">' + esc(u.name) + '</a> ' + verifiedBadge(u) + '</div><div class="hd">@' + esc(u.handle) + "</div></div></div>";
      }).join("") : '<p class="muted">—</p>') + "</div>" +
      '<div id="comm-media" class="hidden"><div class="pf-photos-card"><div class="pf-photos-grid">' +
      posts.reduce(function (acc, p) { return acc.concat((p.images || []).map(function (src) { return '<img src="' + escAttr(postImageSrc(src)) + '" alt="" loading="lazy">'; })); }, []).join("") +
      "</div></div>" + posts.filter(function (p) { return p.videos && p.videos.length; }).map(postCardHtml).join("") + "</div>" +
      '<div id="comm-files" class="hidden">' + (posts.filter(function (p) { return p.type === "code" && p.code; }).length
        ? posts.filter(function (p) { return p.type === "code" && p.code; }).map(postCardHtml).join("")
        : '<div class="page muted">' + esc(t("noPosts")) + "</div>") + "</div>";
    bindPostCards(wrap);
    $$("[data-gtab]", wrap).forEach(function (b) {
      b.onclick = function () {
        $$("[data-gtab]", wrap).forEach(function (x) { x.classList.toggle("active", x === b); });
        var tab = b.getAttribute("data-gtab");
        [["discussion", "comm-posts"], ["members", "comm-members"], ["media", "comm-media"], ["files", "comm-files"]].forEach(function (pair) {
          var el = document.getElementById(pair[1]); if (el) el.classList.toggle("hidden", pair[0] !== tab);
        });
        var mind = wrap.querySelector(".group-mind"); if (mind) mind.classList.toggle("hidden", tab !== "discussion");
      };
    });
    $$("[data-nav]", wrap).forEach(function (b) { b.onclick = function () { go(b.getAttribute("data-nav"), ""); }; });
    var jb = $("#comm-join-btn");
    if (jb) jb.onclick = function () {
      if (!requireLogin()) return;
      api("/api/communities/" + encodeURIComponent(c.handle) + (c.isMember ? "/leave" : "/join"), { method: "POST" }).then(function () { render(); }).catch(function (e) { toast(e.message); });
    };
    var ib = $("#comm-invite-btn");
    if (ib) ib.onclick = function () {
      var url = location.origin + "/#/community/" + c.handle;
      if (navigator.share) navigator.share({ title: c.name, url: url }).catch(function () {});
      else if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { toast(t("linkCopied")); });
    };
    var db = $("#comm-dots-btn");
    if (db) db.onclick = function () { toast(c.description || c.name); };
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
  else if (state.view === "video") renderVideo();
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

