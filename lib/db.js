// Coders (كودرز) — pluggable database layer.
//
// Two drivers, one interface (same pattern as Mirsal's lib/storage.js):
//   - "local":    JSON files under DATA_DIR (default when no Supabase env).
//                 Zero setup — the app runs locally for verification.
//   - "supabase": Supabase free Postgres via the JS client (REST, no direct
//                 TCP connection, so it works from Vercel serverless).
//
// Tables (see supabase/schema.sql for the Postgres DDL):
//   users, user_links, user_interests, follows, posts, post_images,
//   poll_options, poll_votes, reactions, comments, bookmarks, reposts,
//   reports, verification_requests, preferences
//
// Rows use plain JSON values: ISO strings for timestamps, true/false for
// booleans. The `publicUser` helper strips password_hash AND the private
// fields (dob, gender, discoverable_by_email) before a user row ever
// leaves the server for someone else; `privateUser` keeps the private
// fields for the owner themselves.
import { promises as fs } from 'node:fs';
import path from 'node:path';

// `publicUser` is the only shape that may leave the server for OTHER
// people: it strips the password hash AND the private fields (date of
// birth, gender, email discoverability) — those are owner-only.
// `privateUser` is for the owner themselves (sign-in / session / own
// profile responses), where the client needs them for Settings.
export function publicUser(u) {
  if (!u) return null;
  const { password_hash, dob, gender, discoverable_by_email, ...rest } = u;
  return rest;
}

export function privateUser(u) {
  if (!u) return null;
  const { password_hash, ...rest } = u;
  return rest;
}

// Admin roles: 'admin' (everything) or 'moderator' (content moderation
// only: reports + posts + overview stats). `is_admin` stays the source of
// truth for admins so old code keeps working; `role` is the display value
// and the moderator flag. A user with neither is a plain 'user'.
export const ROLES = ['admin', 'moderator', 'user'];
export function userRole(u) {
  if (!u) return 'user';
  if (u.is_admin) return 'admin';
  return ROLES.includes(u.role) ? u.role : 'user';
}

// Bucket rows (each with an ISO created_at) into per-day counts for the
// last `days` days (UTC), oldest first: [{ date, count }]. The last bucket
// is today.
function bucketByDay(rows, days) {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setTime(start.getTime() - (days - 1) * 86400000);
  const out = [];
  const map = new Map();
  for (let i = 0; i < days; i++) {
    const d = new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10);
    map.set(d, 0);
    out.push({ date: d, count: 0 });
  }
  for (const r of rows || []) {
    const d = String(r.created_at || '').slice(0, 10);
    if (map.has(d)) map.set(d, map.get(d) + 1);
  }
  for (const o of out) o.count = map.get(o.date);
  return out;
}

export function createDb(env = process.env) {
  const driver = (env.DB_DRIVER || '').toLowerCase();
  if (driver === 'supabase' || (env.SUPABASE_URL && env.SUPABASE_ANON_KEY)) {
    return new SupabaseDb(env);
  }
  return new LocalDb(env.DATA_DIR || path.join(process.cwd(), 'data'));
}

// ---------------------------------------------------------------------------
// Local JSON driver
// ---------------------------------------------------------------------------
const TABLES = [
  'users', 'user_links', 'user_interests', 'follows', 'posts', 'post_images',
  'poll_options', 'poll_votes', 'reactions', 'comments', 'comment_reactions', 'bookmarks',
  'reposts', 'reports', 'verification_requests', 'preferences',
  'admin_audit_log',
];

class LocalDb {
  kind = 'local';
  constructor(root) {
    this.root = root;
    this.cache = {};      // table -> array of rows
    this.loaded = new Set();
    this.meta = null;
    this._queue = Promise.resolve(); // serialize file writes
  }

  async _load(table) {
    if (this.loaded.has(table)) return this.cache[table];
    try {
      this.cache[table] = JSON.parse(await fs.readFile(path.join(this.root, `${table}.json`), 'utf8'));
    } catch { this.cache[table] = []; }
    this.loaded.add(table);
    return this.cache[table];
  }

  async _save(table) {
    const rows = this.cache[table];
    const run = this._queue.then(async () => {
      await fs.mkdir(this.root, { recursive: true });
      await fs.writeFile(path.join(this.root, `${table}.json`), JSON.stringify(rows, null, 2));
    });
    this._queue = run.catch(() => {});
    return run;
  }

  async _nextId(table) {
    if (!this.meta) {
      try { this.meta = JSON.parse(await fs.readFile(path.join(this.root, '_meta.json'), 'utf8')); }
      catch { this.meta = {}; }
    }
    const id = (this.meta[table] || 0) + 1;
    this.meta[table] = id;
    await fs.mkdir(this.root, { recursive: true });
    await fs.writeFile(path.join(this.root, '_meta.json'), JSON.stringify(this.meta));
    return id;
  }

  _now() { return new Date().toISOString(); }

  // ---- users ----
  async createUser(data) {
    const users = await this._load('users');
    const user = { id: await this._nextId('users'), created_at: this._now(), ...data };
    users.push(user);
    await this._save('users');
    return { ...user };
  }
  async getUserById(id) {
    const users = await this._load('users');
    return { ...(users.find((u) => u.id === Number(id)) || null) };
  }
  async getUsersByIds(ids) {
    const users = await this._load('users');
    const set = new Set(ids.map(Number));
    return users.filter((u) => set.has(u.id)).map((u) => ({ ...u }));
  }
  async getUserByEmail(email) {
    const users = await this._load('users');
    const u = users.find((x) => x.email.toLowerCase() === String(email).toLowerCase());
    return u ? { ...u } : null;
  }
  async getUserByHandle(handle) {
    const users = await this._load('users');
    const u = users.find((x) => x.handle === String(handle).toLowerCase());
    return u ? { ...u } : null;
  }
  async updateUser(id, patch) {
    const users = await this._load('users');
    const u = users.find((x) => x.id === Number(id));
    if (!u) return null;
    Object.assign(u, patch);
    await this._save('users');
    return { ...u };
  }
  async listUsers({ limit = 50, offset = 0, query = '' } = {}) {
    const users = await this._load('users');
    let rows = [...users].sort((a, b) => b.id - a.id);
    if (query) {
      const q = query.toLowerCase();
      rows = rows.filter((u) => u.name.toLowerCase().includes(q) || u.handle.includes(q) || u.email.toLowerCase().includes(q));
    }
    return { users: rows.slice(offset, offset + limit).map((u) => ({ ...u })), total: rows.length };
  }
  async countUsers() { return (await this._load('users')).length; }

  // ---- follows ----
  async follow(followerId, followingId) {
    const follows = await this._load('follows');
    if (!follows.some((f) => f.follower_id === Number(followerId) && f.following_id === Number(followingId))) {
      follows.push({ follower_id: Number(followerId), following_id: Number(followingId), created_at: this._now() });
      await this._save('follows');
      return true;
    }
    return false;
  }
  async unfollow(followerId, followingId) {
    const follows = await this._load('follows');
    const i = follows.findIndex((f) => f.follower_id === Number(followerId) && f.following_id === Number(followingId));
    if (i >= 0) { follows.splice(i, 1); await this._save('follows'); return true; }
    return false;
  }
  async isFollowing(followerId, followingId) {
    const follows = await this._load('follows');
    return follows.some((f) => f.follower_id === Number(followerId) && f.following_id === Number(followingId));
  }
  async getFollowingIds(userId) {
    const follows = await this._load('follows');
    return follows.filter((f) => f.follower_id === Number(userId)).map((f) => f.following_id);
  }
  // Bulk version for the feed: one pass over the follows table instead of
  // one query per author when checking reply policies.
  async getFollowingIdsBulk(userIds) {
    const follows = await this._load('follows');
    const wanted = new Set(userIds.map(Number));
    const map = new Map([...wanted].map((id) => [id, new Set()]));
    for (const f of follows) {
      if (wanted.has(f.follower_id)) map.get(f.follower_id).add(f.following_id);
    }
    return map;
  }
  async getFollowerIds(userId) {
    const follows = await this._load('follows');
    return follows.filter((f) => f.following_id === Number(userId)).map((f) => f.follower_id);
  }
  async countFollowers(userId) { return (await this.getFollowerIds(userId)).length; }
  async countFollowing(userId) { return (await this.getFollowingIds(userId)).length; }
  async listPeople(exceptUserId, limit = 100) {
    const users = await this._load('users');
    return users
      .filter((u) => u.id !== Number(exceptUserId) && !u.suspended)
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
      .map((u) => ({ ...u }));
  }

  // ---- posts ----
  async createPost(data) {
    const posts = await this._load('posts');
    const post = { id: await this._nextId('posts'), created_at: this._now(), ...data };
    posts.push(post);
    await this._save('posts');
    return { ...post };
  }
  async getPostById(id) {
    const posts = await this._load('posts');
    const p = posts.find((x) => x.id === Number(id));
    return p ? { ...p } : null;
  }
  async deletePost(id) {
    const posts = await this._load('posts');
    const i = posts.findIndex((x) => x.id === Number(id));
    if (i < 0) return false;
    posts.splice(i, 1);
    await this._save('posts');
    for (const t of ['post_images', 'poll_options', 'poll_votes', 'reactions', 'comments', 'bookmarks', 'reposts']) {
      const rows = await this._load(t);
      const kept = rows.filter((r) => r.post_id !== Number(id));
      if (kept.length !== rows.length) { this.cache[t] = kept; await this._save(t); }
    }
    return true;
  }
  _visible(posts, nowIso) {
    return posts.filter((p) => p.created_at <= nowIso);
  }
  async _notSuspendedAuthorIds() {
    const users = await this._load('users');
    return new Set(users.filter((u) => !u.suspended).map((u) => u.id));
  }
  async listFeed({ tab = 'foryou', viewerId = null, limit = 50, offset = 0 } = {}) {
    const posts = await this._load('posts');
    const okAuthors = await this._notSuspendedAuthorIds();
    const nowIso = this._now();
    let rows = this._visible(posts, nowIso).filter((p) => okAuthors.has(p.user_id));
    if (tab === 'following' && viewerId) {
      const following = new Set(await this.getFollowingIds(viewerId));
      rows = rows.filter((p) => following.has(p.user_id));
    }
    rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    return rows.slice(offset, offset + limit).map((p) => ({ ...p }));
  }
  async listUserPosts(userId, { viewerId = null, limit = 50, offset = 0, includeScheduled = false } = {}) {
    const posts = await this._load('posts');
    const nowIso = this._now();
    let rows = posts.filter((p) => p.user_id === Number(userId));
    if (!includeScheduled) rows = this._visible(rows, nowIso);
    rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    return rows.slice(offset, offset + limit).map((p) => ({ ...p }));
  }
  async listScheduledPosts(userId) {
    const posts = await this._load('posts');
    const nowIso = this._now();
    return posts
      .filter((p) => p.user_id === Number(userId) && p.created_at > nowIso)
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
      .map((p) => ({ ...p }));
  }
  async countUserPosts(userId) {
    const posts = await this._load('posts');
    const nowIso = this._now();
    return posts.filter((p) => p.user_id === Number(userId) && p.created_at <= nowIso).length;
  }
  async searchPosts(q, { limit = 30 } = {}) {
    const posts = await this._load('posts');
    const okAuthors = await this._notSuspendedAuthorIds();
    const nowIso = this._now();
    const needle = q.toLowerCase();
    return this._visible(posts, nowIso)
      .filter((p) => okAuthors.has(p.user_id) && (p.content || '').toLowerCase().includes(needle))
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
      .slice(0, limit)
      .map((p) => ({ ...p }));
  }
  async listRecentContents(limit = 200) {
    const posts = await this._load('posts');
    const nowIso = this._now();
    return this._visible(posts, nowIso)
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
      .slice(0, limit)
      .map((p) => p.content || '');
  }
  async searchUsers(q, { limit = 20 } = {}) {
    const users = await this._load('users');
    const needle = q.toLowerCase();
    return users
      .filter((u) => !u.suspended && (u.name.toLowerCase().includes(needle) || u.handle.includes(needle)))
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
      .map((u) => ({ ...u }));
  }

  // ---- post extras (bulk, to keep feed composition to a few queries) ----
  async listPostImagesBulk(postIds) {
    const rows = await this._load('post_images');
    const map = {};
    for (const r of rows.filter((x) => postIds.includes(x.post_id))) {
      (map[r.post_id] ||= []).push({ ...r });
    }
    for (const k of Object.keys(map)) map[k].sort((a, b) => a.position - b.position);
    return map;
  }
  async listPollOptionsBulk(postIds) {
    const rows = await this._load('poll_options');
    const map = {};
    for (const r of rows.filter((x) => postIds.includes(x.post_id))) {
      (map[r.post_id] ||= []).push({ ...r });
    }
    for (const k of Object.keys(map)) map[k].sort((a, b) => a.position - b.position);
    return map;
  }
  async countPollVotesBulk(postIds) {
    const rows = await this._load('poll_votes');
    const map = {};
    for (const r of rows.filter((x) => postIds.includes(x.post_id))) {
      map[r.post_id] ||= {};
      map[r.post_id][r.option_id] = (map[r.post_id][r.option_id] || 0) + 1;
    }
    return map;
  }
  async getPollVotesBulk(postIds, userId) {
    const rows = await this._load('poll_votes');
    const map = {};
    for (const r of rows.filter((x) => postIds.includes(x.post_id) && x.user_id === Number(userId))) {
      map[r.post_id] = r.option_id;
    }
    return map;
  }
  async setPollVote(postId, userId, optionId) {
    const rows = await this._load('poll_votes');
    const ex = rows.find((r) => r.post_id === Number(postId) && r.user_id === Number(userId));
    if (ex) ex.option_id = Number(optionId);
    else rows.push({ post_id: Number(postId), user_id: Number(userId), option_id: Number(optionId), created_at: this._now() });
    await this._save('poll_votes');
  }
  async addPollOptions(postId, options) {
    const rows = await this._load('poll_options');
    for (let i = 0; i < options.length; i++) {
      rows.push({ id: await this._nextId('poll_options'), post_id: Number(postId), text: options[i], position: i });
    }
    await this._save('poll_options');
  }
  async addPostImages(postId, images) {
    const rows = await this._load('post_images');
    for (let i = 0; i < images.length; i++) {
      rows.push({ id: await this._nextId('post_images'), post_id: Number(postId), position: i, image: images[i] });
    }
    await this._save('post_images');
  }
  async countReactionsBulk(postIds) {
    const rows = await this._load('reactions');
    const map = {};
    for (const r of rows.filter((x) => postIds.includes(x.post_id))) {
      map[r.post_id] ||= {};
      map[r.post_id][r.kind] = (map[r.post_id][r.kind] || 0) + 1;
    }
    return map;
  }
  async getReactionsBulk(postIds, userId) {
    const rows = await this._load('reactions');
    const map = {};
    for (const r of rows.filter((x) => postIds.includes(x.post_id) && x.user_id === Number(userId))) {
      map[r.post_id] = r.kind;
    }
    return map;
  }
  async setReaction(postId, userId, kind) {
    const rows = await this._load('reactions');
    const i = rows.findIndex((r) => r.post_id === Number(postId) && r.user_id === Number(userId));
    if (kind == null) {
      if (i >= 0) rows.splice(i, 1);
    } else if (i >= 0) {
      rows[i].kind = kind;
    } else {
      rows.push({ post_id: Number(postId), user_id: Number(userId), kind, created_at: this._now() });
    }
    await this._save('reactions');
  }
  async countCommentsBulk(postIds) {
    const rows = await this._load('comments');
    const map = {};
    for (const r of rows.filter((x) => postIds.includes(x.post_id))) {
      map[r.post_id] = (map[r.post_id] || 0) + 1;
    }
    return map;
  }
  async countRepostsBulk(postIds) {
    const rows = await this._load('reposts');
    const map = {};
    for (const r of rows.filter((x) => postIds.includes(x.post_id))) {
      map[r.post_id] = (map[r.post_id] || 0) + 1;
    }
    return map;
  }
  async getRepostsBulk(postIds, userId) {
    const rows = await this._load('reposts');
    return new Set(rows.filter((x) => postIds.includes(x.post_id) && x.user_id === Number(userId)).map((x) => x.post_id));
  }
  async getBookmarksBulk(postIds, userId) {
    const rows = await this._load('bookmarks');
    return new Set(rows.filter((x) => postIds.includes(x.post_id) && x.user_id === Number(userId)).map((x) => x.post_id));
  }

  // ---- comments / bookmarks / reposts ----
  async addComment(postId, userId, content, parentId = null) {
    const rows = await this._load('comments');
    const c = { id: await this._nextId('comments'), post_id: Number(postId), user_id: Number(userId), parent_id: parentId == null ? null : Number(parentId), content, created_at: this._now(), updated_at: null };
    rows.push(c);
    await this._save('comments');
    return { ...c };
  }
  async listComments(postId) {
    const rows = await this._load('comments');
    return rows.filter((r) => r.post_id === Number(postId))
      .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0))
      .map((r) => ({ ...r }));
  }
  async getCommentById(id) {
    const rows = await this._load('comments');
    const c = rows.find((r) => r.id === Number(id));
    return c ? { ...c } : null;
  }
  async updateComment(id, userId, content) {
    const rows = await this._load('comments');
    const c = rows.find((r) => r.id === Number(id) && r.user_id === Number(userId));
    if (!c) return null;
    c.content = content;
    c.updated_at = this._now();
    await this._save('comments');
    return { ...c };
  }
  async setCommentReaction(commentId, userId, kind) {
    const rows = await this._load('comment_reactions');
    const i = rows.findIndex((r) => r.comment_id === Number(commentId) && r.user_id === Number(userId));
    if (kind == null) {
      if (i >= 0) rows.splice(i, 1);
    } else if (i >= 0) {
      rows[i].kind = kind;
    } else {
      rows.push({ comment_id: Number(commentId), user_id: Number(userId), kind, created_at: this._now() });
    }
    await this._save('comment_reactions');
  }
  async countCommentReactionsBulk(commentIds) {
    const rows = await this._load('comment_reactions');
    const map = {};
    for (const r of rows.filter((x) => commentIds.includes(x.comment_id))) {
      map[r.comment_id] ||= {};
      map[r.comment_id][r.kind] = (map[r.comment_id][r.kind] || 0) + 1;
    }
    return map;
  }
  async getCommentReactionsBulk(commentIds, userId) {
    const rows = await this._load('comment_reactions');
    const map = {};
    for (const r of rows.filter((x) => commentIds.includes(x.comment_id) && x.user_id === Number(userId))) {
      map[r.comment_id] = r.kind;
    }
    return map;
  }
  async toggleBookmark(userId, postId) {
    const rows = await this._load('bookmarks');
    const i = rows.findIndex((r) => r.user_id === Number(userId) && r.post_id === Number(postId));
    if (i >= 0) { rows.splice(i, 1); await this._save('bookmarks'); return false; }
    rows.push({ user_id: Number(userId), post_id: Number(postId), created_at: this._now() });
    await this._save('bookmarks');
    return true;
  }
  async listBookmarks(userId, { limit = 50, offset = 0 } = {}) {
    const rows = await this._load('bookmarks');
    const posts = await this._load('posts');
    const nowIso = this._now();
    const ids = rows.filter((r) => r.user_id === Number(userId)).map((r) => r.post_id);
    const byId = new Map(posts.map((p) => [p.id, p]));
    return ids
      .map((id) => byId.get(id))
      .filter((p) => p && p.created_at <= nowIso)
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
      .slice(offset, offset + limit)
      .map((p) => ({ ...p }));
  }
  async toggleRepost(userId, postId) {
    const rows = await this._load('reposts');
    const i = rows.findIndex((r) => r.user_id === Number(userId) && r.post_id === Number(postId));
    if (i >= 0) { rows.splice(i, 1); await this._save('reposts'); return false; }
    rows.push({ user_id: Number(userId), post_id: Number(postId), created_at: this._now() });
    await this._save('reposts');
    return true;
  }

  // ---- links / interests / preferences ----
  async replaceLinks(userId, links) {
    const rows = await this._load('user_links');
    this.cache.user_links = rows.filter((r) => r.user_id !== Number(userId));
    for (const l of links.slice(0, 12)) {
      this.cache.user_links.push({ id: await this._nextId('user_links'), user_id: Number(userId), platform: l.platform, url: l.url });
    }
    await this._save('user_links');
  }
  async listLinks(userId) {
    const rows = await this._load('user_links');
    return rows.filter((r) => r.user_id === Number(userId)).map((r) => ({ ...r }));
  }
  async setInterests(userId, interests) {
    const rows = await this._load('user_interests');
    this.cache.user_interests = rows.filter((r) => r.user_id !== Number(userId));
    for (const it of [...new Set(interests)].slice(0, 16)) {
      this.cache.user_interests.push({ user_id: Number(userId), interest: it });
    }
    await this._save('user_interests');
  }
  async listInterests(userId) {
    const rows = await this._load('user_interests');
    return rows.filter((r) => r.user_id === Number(userId)).map((r) => r.interest);
  }
  async getPreferences(userId) {
    const rows = await this._load('preferences');
    const p = rows.find((r) => r.user_id === Number(userId));
    return p ? { ...p } : null;
  }
  async setPreferences(userId, { lang, theme }) {
    const rows = await this._load('preferences');
    const ex = rows.find((r) => r.user_id === Number(userId));
    if (ex) { if (lang) ex.lang = lang; if (theme) ex.theme = theme; }
    else rows.push({ user_id: Number(userId), lang: lang || 'ar', theme: theme || 'light' });
    await this._save('preferences');
    return this.getPreferences(userId);
  }

  // ---- reports / verification / admin ----
  async createReport({ reporter_id, post_id = null, reported_user_id = null, reason }) {
    const rows = await this._load('reports');
    const r = { id: await this._nextId('reports'), reporter_id, post_id, reported_user_id, reason, status: 'open', created_at: this._now() };
    rows.push(r);
    await this._save('reports');
    return { ...r };
  }
  async listReports({ status = null } = {}) {
    const rows = await this._load('reports');
    return rows.filter((r) => !status || r.status === status)
      .sort((a, b) => b.id - a.id).map((r) => ({ ...r }));
  }
  async resolveReport(id, action) {
    const rows = await this._load('reports');
    const r = rows.find((x) => x.id === Number(id));
    if (!r) return null;
    r.status = action === 'delete_post' ? 'resolved' : 'dismissed';
    await this._save('reports');
    if (action === 'delete_post' && r.post_id) await this.deletePost(r.post_id);
    return { ...r };
  }
  async createVerificationRequest({ user_id, category, reason }) {
    const rows = await this._load('verification_requests');
    const r = { id: await this._nextId('verification_requests'), user_id, category, reason, status: 'pending', created_at: this._now() };
    rows.push(r);
    await this._save('verification_requests');
    return { ...r };
  }
  async getLatestVerificationRequest(userId) {
    const rows = await this._load('verification_requests');
    const mine = rows.filter((r) => r.user_id === Number(userId)).sort((a, b) => b.id - a.id);
    return mine[0] ? { ...mine[0] } : null;
  }
  async listVerificationRequests({ status = null } = {}) {
    const rows = await this._load('verification_requests');
    return rows.filter((r) => !status || r.status === status)
      .sort((a, b) => b.id - a.id).map((r) => ({ ...r }));
  }
  async decideVerification(id, decision) {
    const rows = await this._load('verification_requests');
    const r = rows.find((x) => x.id === Number(id));
    if (!r) return null;
    r.status = decision === 'approve' ? 'approved' : 'rejected';
    await this._save('verification_requests');
    if (decision === 'approve') await this.updateUser(r.user_id, { verified: true });
    return { ...r };
  }
  async setVerified(userId, verified) { return this.updateUser(userId, { verified: !!verified }); }
  async setSuspended(userId, suspended) { return this.updateUser(userId, { suspended: !!suspended }); }
  async setAdmin(userId, isAdmin) { return this.updateUser(userId, { is_admin: !!isAdmin }); }
  // Roles: 'admin' implies is_admin (the old flag stays in sync so every
  // existing check keeps working); 'moderator'/'user' clear it.
  async setRole(userId, role) {
    if (!ROLES.includes(role)) return null;
    const patch = role === 'admin'
      ? { is_admin: true, role: 'admin' }
      : { is_admin: false, role };
    return this.updateUser(userId, patch);
  }
  // ---- admin audit log ----
  async logAdminAction({ admin_id, action, target_type = null, target_id = null, details = null }) {
    const rows = await this._load('admin_audit_log');
    const entry = {
      id: await this._nextId('admin_audit_log'),
      admin_id: admin_id == null ? null : Number(admin_id),
      action: String(action), target_type,
      target_id: target_id == null ? null : Number(target_id),
      details: details == null ? null : String(details),
      created_at: this._now(),
    };
    rows.push(entry);
    await this._save('admin_audit_log');
    return { ...entry };
  }
  async listAuditLog({ limit = 50, offset = 0 } = {}) {
    const rows = await this._load('admin_audit_log');
    return [...rows]
      .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id - a.id))
      .slice(offset, offset + limit).map((r) => ({ ...r }));
  }
  // ---- analytics: per-day new users / posts / reactions / comments ----
  async analytics(days = 30) {
    const d = Math.min(Math.max(Number(days) || 30, 7), 90);
    const [users, posts, reactions, comments] = await Promise.all([
      this._load('users'), this._load('posts'), this._load('reactions'), this._load('comments'),
    ]);
    // Buckets cover 2d days: the first d are the previous period (for the
    // % change vs the previous period, X-style), the last d are current.
    const bu = bucketByDay(users, 2 * d);
    const bp = bucketByDay(posts, 2 * d);
    const br = bucketByDay(reactions, 2 * d);
    const bc = bucketByDay(comments, 2 * d);
    const sum = (arr) => arr.reduce((s, x) => s + x.count, 0);
    const cu = bu.slice(d), cp = bp.slice(d), cr = br.slice(d), cc = bc.slice(d);
    return {
      days: cu.map((u, i) => ({ date: u.date, users: u.count, posts: cp[i].count, reactions: cr[i].count, comments: cc[i].count })),
      totals: { users: users.length, posts: posts.length, reactions: reactions.length, comments: comments.length },
      previous: { users: sum(bu.slice(0, d)), posts: sum(bp.slice(0, d)), reactions: sum(br.slice(0, d)), comments: sum(bc.slice(0, d)) },
    };
  }
  async stats() {
    const users = await this._load('users');
    const posts = await this._load('posts');
    const reactions = await this._load('reactions');
    const verifs = await this._load('verification_requests');
    const reports = await this._load('reports');
    return {
      users: users.length,
      posts: posts.length,
      reactions: reactions.length,
      pendingVerifications: verifs.filter((v) => v.status === 'pending').length,
      openReports: reports.filter((r) => r.status === 'open').length,
    };
  }
  async listAdminPosts({ limit = 50, offset = 0 } = {}) {
    const posts = await this._load('posts');
    return [...posts].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
      .slice(offset, offset + limit).map((p) => ({ ...p }));
  }
}

// ---------------------------------------------------------------------------
// Supabase Postgres driver (same interface as LocalDb)
// ---------------------------------------------------------------------------
import { createClient } from '@supabase/supabase-js';

class SupabaseDb {
  kind = 'supabase';
  constructor(env) {
    if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
      throw new Error('Supabase driver needs SUPABASE_URL and SUPABASE_ANON_KEY');
    }
    this.sb = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  _now() { return new Date().toISOString(); }
  _check(res, what) {
    if (res.error) throw new Error(`${what}: ${res.error.message}`);
    return res.data;
  }
  _row(res, what) {
    const data = this._check(res, what);
    return data ?? null;
  }

  // ---- users ----
  async createUser(data) {
    return this._row(await this.sb.from('users').insert(data).select().single(), 'createUser');
  }
  async getUserById(id) {
    return this._row(await this.sb.from('users').select('*').eq('id', Number(id)).maybeSingle(), 'getUserById');
  }
  async getUsersByIds(ids) {
    if (!ids.length) return [];
    return this._check(await this.sb.from('users').select('*').in('id', ids.map(Number)), 'getUsersByIds');
  }
  async getUserByEmail(email) {
    return this._row(await this.sb.from('users').select('*').ilike('email', String(email)).maybeSingle(), 'getUserByEmail');
  }
  async getUserByHandle(handle) {
    return this._row(await this.sb.from('users').select('*').eq('handle', String(handle).toLowerCase()).maybeSingle(), 'getUserByHandle');
  }
  async updateUser(id, patch) {
    return this._row(await this.sb.from('users').update(patch).eq('id', Number(id)).select().single(), 'updateUser');
  }
  async listUsers({ limit = 50, offset = 0, query = '' } = {}) {
    let q = this.sb.from('users').select('*', { count: 'exact' }).order('id', { ascending: false }).range(offset, offset + limit - 1);
    if (query) q = q.or(`name.ilike.%${query}%,handle.ilike.%${query}%,email.ilike.%${query}%`);
    const res = await q;
    return { users: this._check(res, 'listUsers'), total: res.count ?? 0 };
  }
  async countUsers() {
    const res = await this.sb.from('users').select('id', { count: 'exact', head: true });
    if (res.error) throw new Error(`countUsers: ${res.error.message}`);
    return res.count ?? 0;
  }

  // ---- follows ----
  async follow(followerId, followingId) {
    const res = await this.sb.from('follows').upsert(
      { follower_id: Number(followerId), following_id: Number(followingId) },
      { onConflict: 'follower_id,following_id', ignoreDuplicates: true },
    ).select('follower_id');
    if (res.error) throw new Error(`follow: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async unfollow(followerId, followingId) {
    const res = await this.sb.from('follows').delete().match({ follower_id: Number(followerId), following_id: Number(followingId) }).select('follower_id');
    if (res.error) throw new Error(`unfollow: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async isFollowing(followerId, followingId) {
    const res = await this.sb.from('follows').select('follower_id').match({ follower_id: Number(followerId), following_id: Number(followingId) }).maybeSingle();
    if (res.error) throw new Error(`isFollowing: ${res.error.message}`);
    return !!res.data;
  }
  async getFollowingIds(userId) {
    const rows = this._check(await this.sb.from('follows').select('following_id').eq('follower_id', Number(userId)), 'getFollowingIds');
    return rows.map((r) => r.following_id);
  }
  // Bulk version for the feed: one query for many authors instead of one
  // query per author when checking reply policies. Returns
  // Map<userId, Set<followingId>> with an (empty) entry for every id.
  async getFollowingIdsBulk(userIds) {
    const ids = [...new Set(userIds.map(Number))];
    const map = new Map(ids.map((id) => [id, new Set()]));
    if (!ids.length) return map;
    const rows = this._check(await this.sb.from('follows').select('follower_id, following_id').in('follower_id', ids), 'getFollowingIdsBulk');
    for (const r of rows) map.get(r.follower_id)?.add(r.following_id);
    return map;
  }
  async getFollowerIds(userId) {
    const rows = this._check(await this.sb.from('follows').select('follower_id').eq('following_id', Number(userId)), 'getFollowerIds');
    return rows.map((r) => r.follower_id);
  }
  async countFollowers(userId) { return (await this.getFollowerIds(userId)).length; }
  async countFollowing(userId) { return (await this.getFollowingIds(userId)).length; }
  async listPeople(exceptUserId, limit = 100) {
    return this._check(await this.sb.from('users').select('*').neq('id', Number(exceptUserId)).eq('suspended', false).order('id', { ascending: false }).limit(limit), 'listPeople');
  }

  // ---- posts ----
  async createPost(data) {
    return this._row(await this.sb.from('posts').insert(data).select().single(), 'createPost');
  }
  async getPostById(id) {
    return this._row(await this.sb.from('posts').select('*').eq('id', Number(id)).maybeSingle(), 'getPostById');
  }
  async deletePost(id) {
    const res = await this.sb.from('posts').delete().eq('id', Number(id)).select('id');
    if (res.error) throw new Error(`deletePost: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async listFeed({ tab = 'foryou', viewerId = null, limit = 50, offset = 0 } = {}) {
    let q = this.sb.from('posts').select('*, author:users!posts_user_id_fkey(id, suspended)')
      .lte('created_at', this._now())
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);
    if (tab === 'following' && viewerId) {
      const following = await this.getFollowingIds(viewerId);
      if (!following.length) return [];
      q = q.in('user_id', following);
    }
    const rows = this._check(await q, 'listFeed');
    return rows.filter((p) => !p.author?.suspended).map(({ author, ...p }) => p);
  }
  async listUserPosts(userId, { limit = 50, offset = 0, includeScheduled = false } = {}) {
    let q = this.sb.from('posts').select('*').eq('user_id', Number(userId))
      .order('created_at', { ascending: false }).range(offset, offset + limit - 1);
    if (!includeScheduled) q = q.lte('created_at', this._now());
    return this._check(await q, 'listUserPosts');
  }
  async listScheduledPosts(userId) {
    return this._check(await this.sb.from('posts').select('*').eq('user_id', Number(userId))
      .gt('created_at', this._now()).order('created_at', { ascending: false }), 'listScheduledPosts');
  }
  async countUserPosts(userId) {
    const res = await this.sb.from('posts').select('id', { count: 'exact', head: true })
      .eq('user_id', Number(userId)).lte('created_at', this._now());
    if (res.error) throw new Error(`countUserPosts: ${res.error.message}`);
    return res.count ?? 0;
  }
  async searchPosts(q, { limit = 30 } = {}) {
    const rows = this._check(await this.sb.from('posts').select('*, author:users!posts_user_id_fkey(id, suspended)')
      .ilike('content', `%${q}%`).lte('created_at', this._now())
      .order('created_at', { ascending: false }).limit(limit), 'searchPosts');
    return rows.filter((p) => !p.author?.suspended).map(({ author, ...p }) => p);
  }
  async listRecentContents(limit = 200) {
    const rows = this._check(await this.sb.from('posts').select('content')
      .lte('created_at', this._now()).order('created_at', { ascending: false }).limit(limit), 'listRecentContents');
    return rows.map((r) => r.content || '');
  }
  async searchUsers(q, { limit = 20 } = {}) {
    return this._check(await this.sb.from('users').select('*').eq('suspended', false)
      .or(`name.ilike.%${q}%,handle.ilike.%${q}%`).order('id', { ascending: false }).limit(limit), 'searchUsers');
  }

  // ---- post extras (bulk) ----
  async listPostImagesBulk(postIds) {
    if (!postIds.length) return {};
    const rows = this._check(await this.sb.from('post_images').select('*').in('post_id', postIds).order('position'), 'listPostImagesBulk');
    return this._group(rows, 'post_id');
  }
  async listPollOptionsBulk(postIds) {
    if (!postIds.length) return {};
    const rows = this._check(await this.sb.from('poll_options').select('*').in('post_id', postIds).order('position'), 'listPollOptionsBulk');
    return this._group(rows, 'post_id');
  }
  async countPollVotesBulk(postIds) {
    if (!postIds.length) return {};
    const rows = this._check(await this.sb.from('poll_votes').select('post_id, option_id').in('post_id', postIds), 'countPollVotesBulk');
    const map = {};
    for (const r of rows) {
      map[r.post_id] ||= {};
      map[r.post_id][r.option_id] = (map[r.post_id][r.option_id] || 0) + 1;
    }
    return map;
  }
  async getPollVotesBulk(postIds, userId) {
    if (!postIds.length) return {};
    const rows = this._check(await this.sb.from('poll_votes').select('post_id, option_id').in('post_id', postIds).eq('user_id', Number(userId)), 'getPollVotesBulk');
    const map = {};
    for (const r of rows) map[r.post_id] = r.option_id;
    return map;
  }
  async setPollVote(postId, userId, optionId) {
    const res = await this.sb.from('poll_votes').upsert(
      { post_id: Number(postId), user_id: Number(userId), option_id: Number(optionId) },
      { onConflict: 'post_id,user_id' },
    );
    if (res.error) throw new Error(`setPollVote: ${res.error.message}`);
  }
  async addPollOptions(postId, options) {
    const rows = options.map((text, i) => ({ post_id: Number(postId), text, position: i }));
    const res = await this.sb.from('poll_options').insert(rows);
    if (res.error) throw new Error(`addPollOptions: ${res.error.message}`);
  }
  async addPostImages(postId, images) {
    const rows = images.map((image, i) => ({ post_id: Number(postId), position: i, image }));
    const res = await this.sb.from('post_images').insert(rows);
    if (res.error) throw new Error(`addPostImages: ${res.error.message}`);
  }
  async countReactionsBulk(postIds) {
    if (!postIds.length) return {};
    const rows = this._check(await this.sb.from('reactions').select('post_id, kind').in('post_id', postIds), 'countReactionsBulk');
    const map = {};
    for (const r of rows) {
      map[r.post_id] ||= {};
      map[r.post_id][r.kind] = (map[r.post_id][r.kind] || 0) + 1;
    }
    return map;
  }
  async getReactionsBulk(postIds, userId) {
    if (!postIds.length) return {};
    const rows = this._check(await this.sb.from('reactions').select('post_id, kind').in('post_id', postIds).eq('user_id', Number(userId)), 'getReactionsBulk');
    const map = {};
    for (const r of rows) map[r.post_id] = r.kind;
    return map;
  }
  async setReaction(postId, userId, kind) {
    if (kind == null) {
      const res = await this.sb.from('reactions').delete().match({ post_id: Number(postId), user_id: Number(userId) });
      if (res.error) throw new Error(`setReaction: ${res.error.message}`);
      return;
    }
    const res = await this.sb.from('reactions').upsert(
      { post_id: Number(postId), user_id: Number(userId), kind },
      { onConflict: 'post_id,user_id' },
    );
    if (res.error) throw new Error(`setReaction: ${res.error.message}`);
  }
  async countCommentsBulk(postIds) {
    if (!postIds.length) return {};
    const rows = this._check(await this.sb.from('comments').select('post_id').in('post_id', postIds), 'countCommentsBulk');
    const map = {};
    for (const r of rows) map[r.post_id] = (map[r.post_id] || 0) + 1;
    return map;
  }
  async countRepostsBulk(postIds) {
    if (!postIds.length) return {};
    const rows = this._check(await this.sb.from('reposts').select('post_id').in('post_id', postIds), 'countRepostsBulk');
    const map = {};
    for (const r of rows) map[r.post_id] = (map[r.post_id] || 0) + 1;
    return map;
  }
  async getRepostsBulk(postIds, userId) {
    if (!postIds.length) return new Set();
    const rows = this._check(await this.sb.from('reposts').select('post_id').in('post_id', postIds).eq('user_id', Number(userId)), 'getRepostsBulk');
    return new Set(rows.map((r) => r.post_id));
  }
  async getBookmarksBulk(postIds, userId) {
    if (!postIds.length) return new Set();
    const rows = this._check(await this.sb.from('bookmarks').select('post_id').in('post_id', postIds).eq('user_id', Number(userId)), 'getBookmarksBulk');
    return new Set(rows.map((r) => r.post_id));
  }
  _group(rows, key) {
    const map = {};
    for (const r of rows) (map[r[key]] ||= []).push(r);
    return map;
  }

  // ---- comments / bookmarks / reposts ----
  async addComment(postId, userId, content, parentId = null) {
    return this._row(await this.sb.from('comments').insert({ post_id: Number(postId), user_id: Number(userId), parent_id: parentId == null ? null : Number(parentId), content }).select().single(), 'addComment');
  }
  async listComments(postId) {
    return this._check(await this.sb.from('comments').select('*').eq('post_id', Number(postId)).order('created_at', { ascending: true }), 'listComments');
  }
  async getCommentById(id) {
    const res = await this.sb.from('comments').select('*').eq('id', Number(id)).maybeSingle();
    if (res.error) throw new Error(`getCommentById: ${res.error.message}`);
    return res.data || null;
  }
  async updateComment(id, userId, content) {
    const res = await this.sb.from('comments').update({ content, updated_at: new Date().toISOString() }).match({ id: Number(id), user_id: Number(userId) }).select().maybeSingle();
    if (res.error) throw new Error(`updateComment: ${res.error.message}`);
    return res.data || null;
  }
  async setCommentReaction(commentId, userId, kind) {
    if (kind == null) {
      const res = await this.sb.from('comment_reactions').delete().match({ comment_id: Number(commentId), user_id: Number(userId) });
      if (res.error) throw new Error(`setCommentReaction: ${res.error.message}`);
      return;
    }
    const res = await this.sb.from('comment_reactions').upsert(
      { comment_id: Number(commentId), user_id: Number(userId), kind },
      { onConflict: 'comment_id,user_id' },
    );
    if (res.error) throw new Error(`setCommentReaction: ${res.error.message}`);
  }
  async countCommentReactionsBulk(commentIds) {
    if (!commentIds.length) return {};
    const rows = this._check(await this.sb.from('comment_reactions').select('comment_id, kind').in('comment_id', commentIds), 'countCommentReactionsBulk');
    const map = {};
    for (const r of rows) {
      map[r.comment_id] ||= {};
      map[r.comment_id][r.kind] = (map[r.comment_id][r.kind] || 0) + 1;
    }
    return map;
  }
  async getCommentReactionsBulk(commentIds, userId) {
    if (!commentIds.length) return {};
    const rows = this._check(await this.sb.from('comment_reactions').select('comment_id, kind').in('comment_id', commentIds).eq('user_id', Number(userId)), 'getCommentReactionsBulk');
    const map = {};
    for (const r of rows) map[r.comment_id] = r.kind;
    return map;
  }
  async toggleBookmark(userId, postId) {
    const ex = await this.sb.from('bookmarks').select('post_id').match({ user_id: Number(userId), post_id: Number(postId) }).maybeSingle();
    if (ex.error) throw new Error(`toggleBookmark: ${ex.error.message}`);
    if (ex.data) {
      const res = await this.sb.from('bookmarks').delete().match({ user_id: Number(userId), post_id: Number(postId) });
      if (res.error) throw new Error(`toggleBookmark: ${res.error.message}`);
      return false;
    }
    const res = await this.sb.from('bookmarks').insert({ user_id: Number(userId), post_id: Number(postId) });
    if (res.error) throw new Error(`toggleBookmark: ${res.error.message}`);
    return true;
  }
  async listBookmarks(userId, { limit = 50, offset = 0 } = {}) {
    const rows = this._check(await this.sb.from('bookmarks').select('post_id').eq('user_id', Number(userId)).order('created_at', { ascending: false }).range(offset, offset + limit - 1), 'listBookmarks');
    if (!rows.length) return [];
    const ids = rows.map((r) => r.post_id);
    const posts = this._check(await this.sb.from('posts').select('*').in('id', ids).lte('created_at', this._now()), 'listBookmarks/posts');
    const byId = new Map(posts.map((p) => [p.id, p]));
    return ids.map((id) => byId.get(id)).filter(Boolean);
  }
  async toggleRepost(userId, postId) {
    const ex = await this.sb.from('reposts').select('post_id').match({ user_id: Number(userId), post_id: Number(postId) }).maybeSingle();
    if (ex.error) throw new Error(`toggleRepost: ${ex.error.message}`);
    if (ex.data) {
      const res = await this.sb.from('reposts').delete().match({ user_id: Number(userId), post_id: Number(postId) });
      if (res.error) throw new Error(`toggleRepost: ${res.error.message}`);
      return false;
    }
    const res = await this.sb.from('reposts').insert({ user_id: Number(userId), post_id: Number(postId) });
    if (res.error) throw new Error(`toggleRepost: ${res.error.message}`);
    return true;
  }

  // ---- links / interests / preferences ----
  async replaceLinks(userId, links) {
    const del = await this.sb.from('user_links').delete().eq('user_id', Number(userId));
    if (del.error) throw new Error(`replaceLinks: ${del.error.message}`);
    const rows = links.slice(0, 12).map((l) => ({ user_id: Number(userId), platform: l.platform, url: l.url }));
    if (rows.length) {
      const ins = await this.sb.from('user_links').insert(rows);
      if (ins.error) throw new Error(`replaceLinks: ${ins.error.message}`);
    }
  }
  async listLinks(userId) {
    return this._check(await this.sb.from('user_links').select('*').eq('user_id', Number(userId)).order('id'), 'listLinks');
  }
  async setInterests(userId, interests) {
    const del = await this.sb.from('user_interests').delete().eq('user_id', Number(userId));
    if (del.error) throw new Error(`setInterests: ${del.error.message}`);
    const rows = [...new Set(interests)].slice(0, 16).map((it) => ({ user_id: Number(userId), interest: it }));
    if (rows.length) {
      const ins = await this.sb.from('user_interests').insert(rows);
      if (ins.error) throw new Error(`setInterests: ${ins.error.message}`);
    }
  }
  async listInterests(userId) {
    const rows = this._check(await this.sb.from('user_interests').select('interest').eq('user_id', Number(userId)), 'listInterests');
    return rows.map((r) => r.interest);
  }
  async getPreferences(userId) {
    return this._row(await this.sb.from('preferences').select('*').eq('user_id', Number(userId)).maybeSingle(), 'getPreferences');
  }
  async setPreferences(userId, { lang, theme }) {
    const patch = {};
    if (lang) patch.lang = lang;
    if (theme) patch.theme = theme;
    const res = await this.sb.from('preferences').upsert(
      { user_id: Number(userId), lang: lang || 'ar', theme: theme || 'light', ...patch },
      { onConflict: 'user_id' },
    ).select().single();
    return this._row(res, 'setPreferences');
  }

  // ---- reports / verification / admin ----
  async createReport({ reporter_id, post_id = null, reported_user_id = null, reason }) {
    return this._row(await this.sb.from('reports').insert({ reporter_id, post_id, reported_user_id, reason, status: 'open' }).select().single(), 'createReport');
  }
  async listReports({ status = null } = {}) {
    let q = this.sb.from('reports').select('*').order('id', { ascending: false });
    if (status) q = q.eq('status', status);
    return this._check(await q, 'listReports');
  }
  async resolveReport(id, action) {
    const status = action === 'delete_post' ? 'resolved' : 'dismissed';
    const r = this._row(await this.sb.from('reports').update({ status }).eq('id', Number(id)).select().single(), 'resolveReport');
    if (action === 'delete_post' && r.post_id) await this.deletePost(r.post_id);
    return r;
  }
  async createVerificationRequest({ user_id, category, reason }) {
    return this._row(await this.sb.from('verification_requests').insert({ user_id, category, reason, status: 'pending' }).select().single(), 'createVerificationRequest');
  }
  async getLatestVerificationRequest(userId) {
    return this._row(await this.sb.from('verification_requests').select('*').eq('user_id', Number(userId)).order('id', { ascending: false }).limit(1).maybeSingle(), 'getLatestVerificationRequest');
  }
  async listVerificationRequests({ status = null } = {}) {
    let q = this.sb.from('verification_requests').select('*').order('id', { ascending: false });
    if (status) q = q.eq('status', status);
    return this._check(await q, 'listVerificationRequests');
  }
  async decideVerification(id, decision) {
    const status = decision === 'approve' ? 'approved' : 'rejected';
    const r = this._row(await this.sb.from('verification_requests').update({ status }).eq('id', Number(id)).select().single(), 'decideVerification');
    if (decision === 'approve') await this.updateUser(r.user_id, { verified: true });
    return r;
  }
  async setVerified(userId, verified) { return this.updateUser(userId, { verified: !!verified }); }
  async setSuspended(userId, suspended) { return this.updateUser(userId, { suspended: !!suspended }); }
  async setAdmin(userId, isAdmin) { return this.updateUser(userId, { is_admin: !!isAdmin }); }
  async setRole(userId, role) {
    if (!ROLES.includes(role)) return null;
    const patch = role === 'admin'
      ? { is_admin: true, role: 'admin' }
      : { is_admin: false, role };
    return this.updateUser(userId, patch);
  }
  // ---- admin audit log ----
  async logAdminAction({ admin_id, action, target_type = null, target_id = null, details = null }) {
    return this._row(await this.sb.from('admin_audit_log').insert({
      admin_id: admin_id == null ? null : Number(admin_id),
      action: String(action), target_type,
      target_id: target_id == null ? null : Number(target_id),
      details: details == null ? null : String(details),
    }).select().single(), 'logAdminAction');
  }
  async listAuditLog({ limit = 50, offset = 0 } = {}) {
    return this._check(await this.sb.from('admin_audit_log').select('*')
      .order('created_at', { ascending: false }).order('id', { ascending: false })
      .range(offset, offset + limit - 1), 'listAuditLog');
  }
  // ---- analytics: per-day new users / posts / reactions / comments ----
  async _allCreatedAt(table, startISO) {
    const out = [];
    const PAGE = 1000;
    for (let from = 0; from < 10000; from += PAGE) {
      const rows = this._check(await this.sb.from(table).select('created_at')
        .gte('created_at', startISO).order('created_at', { ascending: true })
        .range(from, from + PAGE - 1), `_allCreatedAt:${table}`);
      out.push(...rows);
      if (rows.length < PAGE) break;
    }
    return out;
  }
  async analytics(days = 30) {
    const d = Math.min(Math.max(Number(days) || 30, 7), 90);
    const startISO = new Date(Date.now() - 2 * d * 86400000).toISOString();
    const [users, posts, reactions, comments, totalComments] = await Promise.all([
      this._allCreatedAt('users', startISO),
      this._allCreatedAt('posts', startISO),
      this._allCreatedAt('reactions', startISO),
      this._allCreatedAt('comments', startISO),
      this.sb.from('comments').select('id', { count: 'exact', head: true }).then((r) => {
        if (r.error) throw new Error(`analytics: ${r.error.message}`);
        return r.count ?? 0;
      }),
    ]);
    // Buckets cover 2d days: the first d are the previous period (for the
    // % change vs the previous period, X-style), the last d are current.
    const bu = bucketByDay(users, 2 * d);
    const bp = bucketByDay(posts, 2 * d);
    const br = bucketByDay(reactions, 2 * d);
    const bc = bucketByDay(comments, 2 * d);
    const sum = (arr) => arr.reduce((s, x) => s + x.count, 0);
    const cu = bu.slice(d), cp = bp.slice(d), cr = br.slice(d), cc = bc.slice(d);
    const totals = await this.stats();
    return {
      days: cu.map((u, i) => ({ date: u.date, users: u.count, posts: cp[i].count, reactions: cr[i].count, comments: cc[i].count })),
      totals: { users: totals.users, posts: totals.posts, reactions: totals.reactions, comments: totalComments },
      previous: { users: sum(bu.slice(0, d)), posts: sum(bp.slice(0, d)), reactions: sum(br.slice(0, d)), comments: sum(bc.slice(0, d)) },
    };
  }
  async stats() {
    const [u, p, rc, v, r] = await Promise.all([
      this.sb.from('users').select('id', { count: 'exact', head: true }),
      this.sb.from('posts').select('id', { count: 'exact', head: true }),
      this.sb.from('reactions').select('post_id', { count: 'exact', head: true }),
      this.sb.from('verification_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
      this.sb.from('reports').select('id', { count: 'exact', head: true }).eq('status', 'open'),
    ]);
    for (const res of [u, p, rc, v, r]) if (res.error) throw new Error(`stats: ${res.error.message}`);
    return { users: u.count ?? 0, posts: p.count ?? 0, reactions: rc.count ?? 0, pendingVerifications: v.count ?? 0, openReports: r.count ?? 0 };
  }
  async listAdminPosts({ limit = 50, offset = 0 } = {}) {
    return this._check(await this.sb.from('posts').select('*').order('created_at', { ascending: false }).range(offset, offset + limit - 1), 'listAdminPosts');
  }
}
