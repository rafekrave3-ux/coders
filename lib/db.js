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
//   reports, verification_requests, preferences,
//   notifications, conversations, conversation_members, messages,
//   communities, community_members, jobs, articles, profile_views,
//   user_pets, pet_feeds
//
// Rows use plain JSON values: ISO strings for timestamps, true/false for
// booleans. The `publicUser` helper strips password_hash AND the private
// fields (dob, gender, discoverable_by_email) before a user row ever
// leaves the server for someone else; `privateUser` keeps the private
// fields for the owner themselves.
import { promises as fs } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

// Verified perk: feed priority. A verified author's post ranks as if
// it were this much newer in the main («foryou») feed only.
export const VERIFIED_FEED_BOOST_MS = 6 * 3600 * 1000;
// Stories ride on posts (type 'code', code_lang marker) so no DB migration
// is needed; every normal post listing filters the marker out.
export const STORY_LANG='__story__';
export const isStoryPost=(p)=>!!p&&p.type==='code'&&p.code_lang===STORY_LANG;

// Images are stored as base64 data URIs in the DB, but they leave the
// server as short URLs (/api/avatar/:id, /api/cover/:id — see app.js),
// served with an immutable cache header. Before this, the same 60KB
// avatar data URI was repeated in EVERY feed post by that user (the live
// feed was 812KB, 299KB of it one avatar 5x). The ?v= hash changes when
// the stored image changes, so a changed avatar busts the cache.
// Returns null when the user has no stored image (or a non-data-URI
// legacy value) — the client renders its initial-letter fallback.
function imageUrl(kind, id, stored) {
  if (!stored || typeof stored !== 'string' || !stored.startsWith('data:')) return null;
  const v = crypto.createHash('md5').update(stored).digest('hex').slice(0, 8);
  return `/api/${kind}/${id}?v=${v}`;
}

// Photo privacy: who may open a user's profile photo / cover photo.
// 'public' everyone (incl. guests) · 'followers' people who follow me ·
// 'following' people I follow · 'private' only me. Rows created before
// the migration (and LocalDb rows) carry no value — they read as public.
export const PHOTO_VISIBILITIES = ['public', 'followers', 'following', 'private'];
export function normalizePhotoVisibility(v) {
  return PHOTO_VISIBILITIES.includes(v) ? v : 'public';
}
// Pure visibility logic: the setting plus the two follow directions.
// The owner always sees their own photos.
export function canViewPhotoValue(setting, isOwner, viewerFollowsOwner, ownerFollowsViewer) {
  if (isOwner) return true;
  switch (normalizePhotoVisibility(setting)) {
    case 'public': return true;
    case 'followers': return !!viewerFollowsOwner;
    case 'following': return !!ownerFollowsViewer;
    case 'private': return false;
    default: return true;
  }
}
// Bulk visibility for a list of owner rows, viewed by viewerId (null =
// guest). One getFollowingIdsBulk call: the viewer's following set plus
// each owner's following set. Returns Map<ownerId, {avatar, cover}>.
export async function photoVisibilityMap(db, viewerId, owners) {
  const map = new Map();
  const list = (owners || []).filter(Boolean);
  if (!list.length) return map;
  const ids = [...new Set(list.map((u) => Number(u.id)))];
  const following = viewerId != null
    ? await db.getFollowingIdsBulk([Number(viewerId), ...ids])
    : new Map();
  const viewerSet = viewerId != null ? (following.get(Number(viewerId)) || new Set()) : new Set();
  for (const u of list) {
    const isOwner = viewerId != null && Number(viewerId) === Number(u.id);
    const ownerSet = following.get(Number(u.id)) || new Set();
    const viewerFollowsOwner = viewerSet.has(Number(u.id));
    const ownerFollowsViewer = viewerId != null && ownerSet.has(Number(viewerId));
    map.set(Number(u.id), {
      avatar: canViewPhotoValue(u.avatar_visibility, isOwner, viewerFollowsOwner, ownerFollowsViewer),
      cover: canViewPhotoValue(u.cover_visibility, isOwner, viewerFollowsOwner, ownerFollowsViewer),
    });
  }
  return map;
}

// `publicUser` is the only shape that may leave the server for OTHER
// people: it strips the password hash AND the private fields (date of
// birth, gender, email discoverability) — those are owner-only. The
// 2FA secret is stripped everywhere (both helpers): it only ever leaves
// the server once, in the /api/auth/2fa/setup response, when the user
// copies it into their authenticator app.
// Photo privacy: viewerId is the signed-in viewer (null = guest);
// visMap (from photoVisibilityMap) carries the follow-based decisions
// for a list. The photos stay VISIBLE to everyone — *_visible now means
// "may OPEN / interact" (lightbox), not "may see". A viewer outside the
// audience still gets the real URL, but through a short-lived display
// token (see signPhotoUrls in app.js), so there is no stable direct
// link to copy or download. A user with no stored photo has nothing to
// hide: visible, URL stays null.
export function publicUser(u, viewerId = null, visMap = null) {
  if (!u) return null;
  const { password_hash, two_factor_secret, dob, gender, discoverable_by_email, invite_code, invited_by, username_changed_at, last_seen_at, last_reminder_email_at, reminder_email_opt_out, geo_lat, geo_lng, geo_label, ...rest } = u;
  // two_factor_enabled is normalized to a boolean: rows created before
  // the 2FA migration (and LocalDb rows) may not carry the field at all.
  const avatarVis = normalizePhotoVisibility(u.avatar_visibility);
  const coverVis = normalizePhotoVisibility(u.cover_visibility);
  // visMap is a Map<userId, {avatar:boolean,cover:boolean}> from
  // photoVisibilityMap(); a non-Map (e.g. a caller passing the raw array)
  // is treated as "no info" instead of crashing the request.
  const vis = (visMap && typeof visMap.get === 'function') ? visMap.get(Number(u.id)) : null;
  const isOwner = viewerId != null && Number(viewerId) === Number(u.id);
  const avatar_visible = !u.avatar || (vis ? vis.avatar : canViewPhotoValue(avatarVis, isOwner, false, false));
  const cover_visible = !u.cover || (vis ? vis.cover : canViewPhotoValue(coverVis, isOwner, false, false));
  return { ...rest, two_factor_enabled: !!u.two_factor_enabled, avatar_visibility: avatarVis, cover_visibility: coverVis, avatar_visible, cover_visible, avatar: imageUrl('avatar', u.id, u.avatar), cover: imageUrl('cover', u.id, u.cover) };
}

// `publicCompany` mirrors publicUser for companies: the stored logo data
// URI leaves the server as a short /api/company-logo/:id URL (same pattern
// as avatars — see imageUrl), and verification_requested is owner/admin
// only (visitors only ever see verified).
export function publicCompany(c, viewerId = null) {
  if (!c) return null;
  const { logo, verification_requested, ...rest } = c;
  return {
    ...rest,
    logo: imageUrl('company-logo', c.id, logo),
    isOwner: viewerId != null && Number(c.owner_id) === Number(viewerId),
  };
}

export function privateUser(u) {
  if (!u) return null;
  const { password_hash, two_factor_secret, last_seen_at, last_reminder_email_at, ...rest } = u;
  // has_password tells the owner (Settings) whether a password is set —
  // the 2FA disable form asks for a password only when one exists.
  // The owner always sees their own photos, and needs the raw visibility
  // settings so Settings can show the current choice.
  return { ...rest, two_factor_enabled: !!u.two_factor_enabled, has_password: !!u.password_hash, avatar_visibility: normalizePhotoVisibility(u.avatar_visibility), cover_visibility: normalizePhotoVisibility(u.cover_visibility), avatar_visible: true, cover_visible: true, avatar: imageUrl('avatar', u.id, u.avatar), cover: imageUrl('cover', u.id, u.cover) };
}

// Invite codes: 8 chars from an unambiguous alphabet (no 0/O/1/l).
// Each user gets one lazily (see ensureInviteCode); the code is the
// public part of their personal signup link, so it is NOT secret — but
// it is still stripped from publicUser: other people only ever need the
// inviter's handle/name, which GET /api/invite/:code returns.
export const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
export function genInviteCode() {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (const b of bytes) out += INVITE_CODE_ALPHABET[b % INVITE_CODE_ALPHABET.length];
  return out;
}
export const INVITE_CODE_RE = /^[A-Za-z0-9]{8}$/;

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
  'notifications', 'conversations', 'conversation_members', 'messages',
  'communities', 'community_members', 'jobs', 'articles', 'profile_views', 'post_views',
  'user_backup_codes', 'user_skills', 'user_experience', 'user_projects',
  'companies', 'company_follows', 'admin_announcements', 'announcement_reads',
  'ai_chats', 'ai_messages', 'password_resets', 'user_pets', 'pet_feeds', 'push_subscriptions', 'ads',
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
    const u = users.find((x) => x.id === Number(id));
    return u ? { ...u } : null; // spread of a missing row used to return {} (truthy) — callers check !user for 404/401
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
  async getUserByInviteCode(code) {
    const users = await this._load('users');
    const u = users.find((x) => x.invite_code === String(code));
    return u ? { ...u } : null;
  }
  async ensureInviteCode(userId) {
    const user = await this.getUserById(userId);
    if (!user) return null;
    if (user.invite_code) return user.invite_code;
    const users = await this._load('users');
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = genInviteCode();
      if (users.some((x) => x.invite_code === code)) continue;
      const updated = await this.updateUser(userId, { invite_code: code });
      return updated.invite_code;
    }
    return null;
  }
  async listInvitedBy(userId) {
    const users = await this._load('users');
    return users.filter((u) => Number(u.invited_by) === Number(userId))
      .sort((a, b) => b.id - a.id).map((u) => ({ ...u }));
  }
  async updateUser(id, patch) {
    const users = await this._load('users');
    const u = users.find((x) => x.id === Number(id));
    if (!u) return null;
    Object.assign(u, patch);
    await this._save('users');
    return { ...u };
  }
  async updatePost(id, patch) {
    const posts = await this._load('posts');
    const p = posts.find((x) => x.id === Number(id));
    if (!p) return null;
    Object.assign(p, patch);
    await this._save('posts');
    return { ...p };
  }
  async replacePostImages(postId, images) {
    // _load returns the cached array by reference and _save writes it,
    // so the removal must mutate that same array in place.
    const rows = await this._load('post_images');
    const kept = rows.filter((x) => x.post_id !== Number(postId));
    rows.length = 0;
    rows.push(...kept);
    await this._save('post_images');
    await this.addPostImages(postId, images);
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
  async getPostsByIds(ids) {
    const posts = await this._load('posts');
    const want = new Set((ids || []).map(Number));
    return posts.filter((p) => want.has(p.id)).map((p) => ({ ...p }));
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
  async listFeed({ tab = 'foryou', viewerId = null, limit = 50, offset = 0, community = null, sinceId = null } = {}) {
    const posts = await this._load('posts');
    const users = await this._load('users');
    const okAuthors = new Set(users.filter((u) => !u.suspended).map((u) => u.id));
    const verifiedAuthors = new Set(users.filter((u) => u.verified && !u.suspended).map((u) => u.id));
    const nowIso = this._now();
    let rows = this._visible(posts, nowIso).filter((p) => okAuthors.has(p.user_id) && !isStoryPost(p));
    if (sinceId != null) rows = rows.filter((p) => p.id > sinceId);
    if (community != null && community !== '') {
      rows = rows.filter((p) => Number(p.community_id) === Number(community));
    }
    if (tab === 'following' && viewerId) {
      const following = new Set(await this.getFollowingIds(viewerId));
      rows = rows.filter((p) => following.has(p.user_id));
    }
    // Verified perk: in the main feed a verified author's post counts
    // as 6 hours newer, so it stays visible longer without old posts
    // ever jumping above fresh ones forever. Following/community/since
    // polls stay strictly chronological.
    const boost = (tab === 'foryou' && sinceId == null && (community == null || community === ''))
      ? VERIFIED_FEED_BOOST_MS : 0;
    const eff = (p) => Date.parse(p.created_at) + (boost && verifiedAuthors.has(p.user_id) ? boost : 0);
    rows.sort((a, b) => (eff(b) - eff(a)) || (b.id - a.id));
    return rows.slice(offset, offset + limit).map((p) => ({ ...p }));
  }
  async listStories(sinceIso) {
    const posts = await this._load('posts');
    const okAuthors = await this._notSuspendedAuthorIds();
    return posts.filter((p) => isStoryPost(p) && p.created_at >= sinceIso && p.created_at <= this._now() && okAuthors.has(p.user_id))
      .sort((a,b)=> a.created_at < b.created_at ? 1 : -1).slice(0,100).map((p)=>({...p}));
  }
  async listUserPosts(userId, { viewerId = null, limit = 50, offset = 0, includeScheduled = false } = {}) {
    const posts = await this._load('posts');
    const nowIso = this._now();
    let rows = posts.filter((p) => p.user_id === Number(userId) && !isStoryPost(p));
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
    return posts.filter((p) => p.user_id === Number(userId) && p.created_at <= nowIso && !isStoryPost(p)).length;
  }
  async searchPosts(q, { limit = 30, codeLang = null, sort = 'recent' } = {}) {
    const posts = await this._load('posts');
    const okAuthors = await this._notSuspendedAuthorIds();
    const nowIso = this._now();
    const needle = q.toLowerCase();
    const lang = codeLang ? String(codeLang).toLowerCase() : null;
    let rows = this._visible(posts, nowIso)
      .filter((p) => okAuthors.has(p.user_id) && !isStoryPost(p) && (p.content || '').toLowerCase().includes(needle)
        && (!lang || (p.type === 'code' && String(p.code_lang || '').toLowerCase() === lang)));
    if (sort === 'popular') {
      // Most reactions + comments first (same scoring as listPopularPosts).
      const [reactions, comments] = await Promise.all([this._load('reactions'), this._load('comments')]);
      const score = new Map();
      for (const r of reactions) score.set(r.post_id, (score.get(r.post_id) || 0) + 1);
      for (const c of comments) score.set(c.post_id, (score.get(c.post_id) || 0) + 1);
      rows = rows.sort((a, b) => ((score.get(b.id) || 0) - (score.get(a.id) || 0)) || (a.created_at < b.created_at ? 1 : -1));
    } else {
      rows = rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    }
    return rows.slice(0, limit).map((p) => ({ ...p }));
  }
  async searchJobs(q, { limit = 20 } = {}) {
    const rows = await this._load('jobs');
    const needle = q.toLowerCase();
    return rows
      .filter((j) => (j.title || '').toLowerCase().includes(needle)
        || (j.description || '').toLowerCase().includes(needle)
        || (j.company || '').toLowerCase().includes(needle))
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
      .map((j) => ({ ...j }));
  }
  async searchArticles(q, { limit = 20 } = {}) {
    const rows = await this._load('articles');
    const needle = q.toLowerCase();
    return rows
      .filter((a) => (a.title || '').toLowerCase().includes(needle)
        || (a.body || '').toLowerCase().includes(needle))
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
      .map((a) => ({ ...a }));
  }
  async listRecentContents(limit = 200) {
    const posts = await this._load('posts');
    const nowIso = this._now();
    return this._visible(posts, nowIso).filter((p)=>!isStoryPost(p))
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
  async getPostImageById(id) {
    const rows = await this._load('post_images');
    const r = rows.find((x) => x.id === Number(id));
    return r ? { ...r } : null;
  }
  // AI code explanations: one cached explanation per code post, so the
  // model is called once no matter how many readers tap "اشرح الكود".
  async getPostExplanation(postId) {
    const rows = await this._load('post_explanations');
    const r = rows.find((x) => x.post_id === Number(postId));
    return r ? { ...r } : null;
  }
  async savePostExplanation(postId, explanation, model) {
    const rows = await this._load('post_explanations');
    const existing = rows.find((x) => x.post_id === Number(postId));
    if (existing) return { ...existing };
    const row = { id: await this._nextId('post_explanations'), post_id: Number(postId), explanation, model: model || null, created_at: this._now() };
    rows.push(row);
    await this._save('post_explanations');
    return { ...row };
  }
  // ---- "اسأل كوبي" AI chat ----
  async createAiChat(userId, title) {
    const rows = await this._load('ai_chats');
    const row = { id: await this._nextId('ai_chats'), user_id: Number(userId), title: title || '', created_at: this._now(), updated_at: this._now() };
    rows.push(row);
    await this._save('ai_chats');
    return { ...row };
  }
  async listAiChats(userId) {
    const rows = await this._load('ai_chats');
    return rows.filter((r) => r.user_id === Number(userId))
      .sort((a, b) => (b.updated_at < a.updated_at ? -1 : b.updated_at > a.updated_at ? 1 : b.id - a.id))
      .map((r) => ({ ...r }));
  }
  async getAiChatById(id) {
    const rows = await this._load('ai_chats');
    const r = rows.find((x) => x.id === Number(id));
    return r ? { ...r } : null;
  }
  async touchAiChat(id) {
    const rows = await this._load('ai_chats');
    const row = rows.find((r) => r.id === Number(id));
    if (!row) return null;
    row.updated_at = this._now();
    await this._save('ai_chats');
    return { ...row };
  }
  async listAiMessages(chatId) {
    const rows = await this._load('ai_messages');
    return rows.filter((r) => r.chat_id === Number(chatId)).sort((a, b) => a.id - b.id).map((r) => ({ ...r }));
  }
  async addAiMessage(chatId, role, content) {
    const rows = await this._load('ai_messages');
    const row = { id: await this._nextId('ai_messages'), chat_id: Number(chatId), role, content, created_at: this._now() };
    rows.push(row);
    await this._save('ai_messages');
    return { ...row };
  }
  async countAiUserMessagesToday(userId, since) {
    const chats = await this._load('ai_chats');
    const ids = new Set(chats.filter((c) => c.user_id === Number(userId)).map((c) => c.id));
    const rows = await this._load('ai_messages');
    return rows.filter((m) => ids.has(m.chat_id) && m.role === 'user' && m.created_at >= since).length;
  }
  async deleteAiChat(id) {
    const chats = await this._load('ai_chats');
    const i = chats.findIndex((x) => x.id === Number(id));
    if (i < 0) return false;
    chats.splice(i, 1);
    await this._save('ai_chats');
    const msgs = await this._load('ai_messages');
    const kept = msgs.filter((m) => m.chat_id !== Number(id));
    if (kept.length !== msgs.length) { this.cache.ai_messages = kept; await this._save('ai_messages'); }
    return true;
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
  // Verified perk: how many verified users liked each post (the shiny
  // like shown to everyone). One pass over reactions + users.
  async countVerifiedLikesBulk(postIds) {
    if (!postIds.length) return {};
    const [rows, users] = await Promise.all([this._load('reactions'), this._load('users')]);
    const verified = new Set(users.filter((u) => u.verified && !u.suspended).map((u) => u.id));
    const want = new Set(postIds.map(Number));
    const map = {};
    for (const r of rows) {
      if (r.kind === 'like' && want.has(r.post_id) && verified.has(r.user_id)) {
        map[r.post_id] = (map[r.post_id] || 0) + 1;
      }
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
  async countVerifiedCommentLikesBulk(commentIds) {
    if (!commentIds.length) return {};
    const [rows, users] = await Promise.all([this._load('comment_reactions'), this._load('users')]);
    const verified = new Set(users.filter((u) => u.verified && !u.suspended).map((u) => u.id));
    const want = new Set(commentIds.map(Number));
    const map = {};
    for (const r of rows) {
      if (r.kind === 'like' && want.has(r.comment_id) && verified.has(r.user_id)) {
        map[r.comment_id] = (map[r.comment_id] || 0) + 1;
      }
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
  // ---- pets (one pet per user; stats decay server-side from last_updated) ----
  async getPetByUserId(userId) {
    const rows = await this._load('user_pets');
    const p = rows.find((r) => r.user_id === Number(userId));
    return p ? { ...p } : null;
  }
  async getPetsByUserIds(ids) {
    const rows = await this._load('user_pets');
    const set = new Set(ids.map(Number));
    return rows.filter((r) => set.has(Number(r.user_id))).map((r) => ({ ...r }));
  }
  async savePet(pet) {
    const rows = await this._load('user_pets');
    const ex = rows.find((r) => r.user_id === Number(pet.user_id));
    if (ex) { Object.assign(ex, pet); await this._save('user_pets'); return { ...ex }; }
    const row = { id: await this._nextId('user_pets'), created_at: this._now(), ...pet };
    rows.push(row);
    await this._save('user_pets');
    return { ...row };
  }
  async recordPetFeed({ feeder_id, owner_id }) {
    const rows = await this._load('pet_feeds');
    const r = { id: await this._nextId('pet_feeds'), feeder_id: Number(feeder_id), owner_id: Number(owner_id), created_at: this._now() };
    rows.push(r);
    await this._save('pet_feeds');
    return { ...r };
  }
  async getLastPetFeed(feederId, ownerId) {
    const rows = await this._load('pet_feeds');
    const mine = rows.filter((r) => r.feeder_id === Number(feederId) && r.owner_id === Number(ownerId))
      .sort((a, b) => b.id - a.id);
    return mine[0] ? { ...mine[0] } : null;
  }
  async listPetFeeds(ownerId, { limit = 20 } = {}) {
    const rows = await this._load('pet_feeds');
    return rows.filter((r) => r.owner_id === Number(ownerId))
      .sort((a, b) => b.id - a.id).slice(0, limit).map((r) => ({ ...r }));
  }
  async setPreferences(userId, { lang, theme }) {
    const rows = await this._load('preferences');
    const ex = rows.find((r) => r.user_id === Number(userId));
    if (ex) { if (lang) ex.lang = lang; if (theme) ex.theme = theme; }
    else rows.push({ user_id: Number(userId), lang: lang || 'ar', theme: theme || 'light' });
    await this._save('preferences');
    return this.getPreferences(userId);
  }

  // ---- 2FA backup codes (SHA-256 hashes only; plaintext never stored) ----
  // replaceBackupCodes also clears codes (empty list) — used when a
  // setup is abandoned and when 2FA is disabled.
  async replaceBackupCodes(userId, hashes) {
    const rows = await this._load('user_backup_codes');
    this.cache.user_backup_codes = rows.filter((r) => r.user_id !== Number(userId));
    for (const h of hashes) {
      this.cache.user_backup_codes.push({ id: await this._nextId('user_backup_codes'), user_id: Number(userId), code_hash: h, used_at: null, created_at: this._now() });
    }
    await this._save('user_backup_codes');
  }
  async useBackupCode(userId, hash) {
    const rows = await this._load('user_backup_codes');
    const c = rows.find((r) => r.user_id === Number(userId) && r.code_hash === hash && !r.used_at);
    if (!c) return false;
    c.used_at = this._now();
    await this._save('user_backup_codes');
    return true;
  }
  async countUnusedBackupCodes(userId) {
    const rows = await this._load('user_backup_codes');
    return rows.filter((r) => r.user_id === Number(userId) && !r.used_at).length;
  }

  // ---- password resets (forgot password) ----
  // Only the SHA-256 hash of the token is stored — the raw token only
  // ever leaves the server inside the Arabic reset email. Tokens live
  // 30 minutes and are single-use.
  async createPasswordReset({ email, token_hash, expires_at }) {
    const rows = await this._load('password_resets');
    const r = { id: await this._nextId('password_resets'), email: String(email).toLowerCase(), token_hash, expires_at, used_at: null, created_at: this._now() };
    rows.push(r);
    await this._save('password_resets');
    return { ...r };
  }
  async getPasswordResetByHash(token_hash) {
    const rows = await this._load('password_resets');
    const r = rows.find((x) => x.token_hash === token_hash);
    return r ? { ...r } : null;
  }
  async markPasswordResetUsed(id) {
    const rows = await this._load('password_resets');
    const r = rows.find((x) => x.id === Number(id));
    if (!r || r.used_at) return false;
    r.used_at = this._now();
    await this._save('password_resets');
    return true;
  }
  async invalidatePasswordResets(email) {
    const rows = await this._load('password_resets');
    let changed = false;
    for (const r of rows) {
      if (r.email === String(email).toLowerCase() && !r.used_at) { r.used_at = this._now(); changed = true; }
    }
    if (changed) await this._save('password_resets');
    return changed;
  }

  // ---- handle history (username changes) ----
  // Old handles stay reserved forever and keep resolving to the same
  // user, so #/profile/<old-handle> links never break.
  async recordHandleHistory(userId, handle) {
    const rows = await this._load('user_handle_history');
    const clean = String(handle).toLowerCase();
    if (rows.some((x) => x.handle === clean)) return null;
    const r = { id: await this._nextId('user_handle_history'), user_id: Number(userId), handle: clean, changed_at: this._now() };
    rows.push(r);
    await this._save('user_handle_history');
    return { ...r };
  }
  async getUserByOldHandle(handle) {
    const rows = await this._load('user_handle_history');
    const r = rows.find((x) => x.handle === String(handle).toLowerCase());
    if (!r) return null;
    const users = await this._load('users');
    const u = users.find((x) => x.id === Number(r.user_id));
    return u ? { ...u } : null;
  }
  async resolveHandle(handle) {
    const current = await this.getUserByHandle(handle);
    if (current) return current;
    return this.getUserByOldHandle(handle);
  }

  // ---- password change codes (edit-profile popup) ----
  // Only the SHA-256 hash of the 6-digit code is stored. Codes live
  // 10 minutes, are single-use, and die after 5 wrong attempts.
  async createPasswordChangeCode({ user_id, code_hash, expires_at }) {
    const rows = await this._load('password_change_codes');
    const r = { id: await this._nextId('password_change_codes'), user_id: Number(user_id), code_hash, expires_at, used_at: null, attempts: 0, created_at: this._now() };
    rows.push(r);
    await this._save('password_change_codes');
    return { ...r };
  }
  async getLatestPasswordChangeCode(userId) {
    const rows = await this._load('password_change_codes');
    const mine = rows.filter((x) => x.user_id === Number(userId) && !x.used_at).sort((a, b) => b.id - a.id);
    return mine.length ? { ...mine[0] } : null;
  }
  async markPasswordChangeCodeUsed(id) {
    const rows = await this._load('password_change_codes');
    const r = rows.find((x) => x.id === Number(id));
    if (!r || r.used_at) return false;
    r.used_at = this._now();
    await this._save('password_change_codes');
    return true;
  }
  async invalidatePasswordChangeCodes(userId) {
    const rows = await this._load('password_change_codes');
    let changed = false;
    for (const r of rows) {
      if (r.user_id === Number(userId) && !r.used_at) { r.used_at = this._now(); changed = true; }
    }
    if (changed) await this._save('password_change_codes');
    return changed;
  }
  async incrementPasswordChangeCodeAttempts(id) {
    const rows = await this._load('password_change_codes');
    const r = rows.find((x) => x.id === Number(id));
    if (!r) return null;
    r.attempts = (Number(r.attempts) || 0) + 1;
    await this._save('password_change_codes');
    return { ...r };
  }

  // ---- portfolio (CV): skills / experience / projects ----
  async listSkills(userId) {
    const rows = await this._load('user_skills');
    return rows.filter((r) => r.user_id === Number(userId)).sort((a, b) => a.id - b.id).map((r) => ({ ...r }));
  }
  async countSkills(userId) { return (await this.listSkills(userId)).length; }
  // Case-insensitive uniqueness, enforced in code (the Postgres unique
  // index is case-sensitive, so both drivers check the same way).
  // Returns null when the skill is already there.
  async addSkill(userId, skill) {
    const rows = await this._load('user_skills');
    const clean = String(skill).trim();
    if (rows.some((r) => r.user_id === Number(userId) && r.skill.toLowerCase() === clean.toLowerCase())) return null;
    const row = { id: await this._nextId('user_skills'), user_id: Number(userId), skill: clean, created_at: this._now() };
    rows.push(row);
    await this._save('user_skills');
    return { ...row };
  }
  async deleteSkill(userId, id) {
    const rows = await this._load('user_skills');
    const i = rows.findIndex((r) => r.id === Number(id) && r.user_id === Number(userId));
    if (i < 0) return false;
    rows.splice(i, 1);
    await this._save('user_skills');
    return true;
  }
  async listExperience(userId) {
    const rows = await this._load('user_experience');
    return rows.filter((r) => r.user_id === Number(userId))
      .sort((a, b) => (a.start_date < b.start_date ? 1 : -1) || b.id - a.id)
      .map((r) => ({ ...r }));
  }
  async addExperience(userId, data) {
    const rows = await this._load('user_experience');
    const row = {
      id: await this._nextId('user_experience'), user_id: Number(userId),
      title: data.title, company: data.company,
      start_date: data.start_date, end_date: data.end_date ?? null,
      description: data.description || '', created_at: this._now(),
    };
    rows.push(row);
    await this._save('user_experience');
    return { ...row };
  }
  async deleteExperience(userId, id) {
    const rows = await this._load('user_experience');
    const i = rows.findIndex((r) => r.id === Number(id) && r.user_id === Number(userId));
    if (i < 0) return false;
    rows.splice(i, 1);
    await this._save('user_experience');
    return true;
  }
  async listProjects(userId) {
    const rows = await this._load('user_projects');
    return rows.filter((r) => r.user_id === Number(userId)).sort((a, b) => b.id - a.id).map((r) => ({ ...r }));
  }
  async addProject(userId, data) {
    const rows = await this._load('user_projects');
    const row = {
      id: await this._nextId('user_projects'), user_id: Number(userId),
      title: data.title, description: data.description || '',
      url: data.url ?? null, created_at: this._now(),
    };
    rows.push(row);
    await this._save('user_projects');
    return { ...row };
  }
  async deleteProject(userId, id) {
    const rows = await this._load('user_projects');
    const i = rows.findIndex((r) => r.id === Number(id) && r.user_id === Number(userId));
    if (i < 0) return false;
    rows.splice(i, 1);
    await this._save('user_projects');
    return true;
  }
  async getPortfolio(userId) {
    const [skills, experience, projects] = await Promise.all([
      this.listSkills(userId), this.listExperience(userId), this.listProjects(userId),
    ]);
    return { skills, experience, projects };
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

  // ---- notifications ----
  async createNotification({ user_id, actor_id, type, post_id = null, comment_id = null, target_id = null }) {
    const rows = await this._load('notifications');
    const n = {
      id: await this._nextId('notifications'),
      user_id: Number(user_id), actor_id: Number(actor_id), type,
      post_id: post_id == null ? null : Number(post_id),
      comment_id: comment_id == null ? null : Number(comment_id),
      target_id: target_id == null ? null : Number(target_id),
      is_read: false, created_at: this._now(),
    };
    rows.push(n);
    await this._save('notifications');
    return { ...n };
  }
  async listNotifications(userId, { limit = 50 } = {}) {
    const rows = await this._load('notifications');
    return rows.filter((r) => r.user_id === Number(userId))
      .sort((a, b) => b.id - a.id).slice(0, limit).map((r) => ({ ...r }));
  }
  async countUnreadNotifications(userId, types = null) {
    const rows = await this._load('notifications');
    return rows.filter((r) => r.user_id === Number(userId) && !r.is_read && (!types || types.includes(r.type))).length;
  }
  async markNotificationsRead(userId, id = null, types = null) {
    const rows = await this._load('notifications');
    let changed = 0;
    for (const r of rows) {
      if (r.user_id === Number(userId) && !r.is_read && (id == null || r.id === Number(id))
        && (!types || types.includes(r.type))) {
        r.is_read = true; changed += 1;
      }
    }
    if (changed) await this._save('notifications');
    return changed;
  }
  // User ids holding one of the given roles. 'admin' also matches the
  // legacy is_admin flag, so seed accounts without a role still count.
  async listUserIdsByRoles(roles) {
    const users = await this._load('users');
    return users
      .filter((u) => roles.includes(u.role) || (roles.includes('admin') && u.is_admin))
      .map((u) => u.id);
  }

  // ---- admin announcements (broadcasts from the admin to all users) ----
  async createAnnouncement({ title, body, url = null, image_url = null, created_by }) {
    const rows = await this._load('admin_announcements');
    const a = {
      id: await this._nextId('admin_announcements'),
      title: String(title), body: String(body), url: url || null, image_url: image_url || null,
      created_by: Number(created_by), created_at: this._now(),
    };
    rows.push(a);
    await this._save('admin_announcements');
    return { ...a };
  }
  async listAnnouncements(userId, { limit = 50 } = {}) {
    const rows = await this._load('admin_announcements');
    const reads = await this._load('announcement_reads');
    const readIds = new Set(reads.filter((r) => r.user_id === Number(userId)).map((r) => r.announcement_id));
    return rows.sort((a, b) => b.id - a.id).slice(0, limit)
      .map((a) => ({ ...a, unread: !readIds.has(a.id) }));
  }
  async countUnreadAnnouncements(userId) {
    const rows = await this._load('admin_announcements');
    const reads = await this._load('announcement_reads');
    const readIds = new Set(reads.filter((r) => r.user_id === Number(userId)).map((r) => r.announcement_id));
    return rows.filter((a) => !readIds.has(a.id)).length;
  }
  async markAnnouncementRead(userId, id = null) {
    const rows = await this._load('announcement_reads');
    const anns = await this._load('admin_announcements');
    const targets = anns.filter((a) => id == null || a.id === Number(id));
    let changed = 0;
    for (const a of targets) {
      if (!rows.some((r) => r.announcement_id === a.id && r.user_id === Number(userId))) {
        rows.push({ announcement_id: a.id, user_id: Number(userId), read_at: this._now() });
        changed += 1;
      }
    }
    if (changed) await this._save('announcement_reads');
    return changed;
  }
  async deleteAnnouncement(id) {
    const rows = await this._load('admin_announcements');
    const i = rows.findIndex((a) => a.id === Number(id));
    if (i < 0) return false;
    rows.splice(i, 1);
    await this._save('admin_announcements');
    const reads = await this._load('announcement_reads');
    const kept = reads.filter((r) => r.announcement_id !== Number(id));
    if (kept.length !== reads.length) { this.cache.announcement_reads = kept; await this._save('announcement_reads'); }
    return true;
  }


  // ---- sponsored ads (sidebar + in-feed, managed from the admin panel) ----
  async createAd(data) {
    const rows = await this._load('ads');
    const now = this._now();
    const ad = { id: await this._nextId('ads'), impressions: 0, clicks: 0, created_at: now, updated_at: now, ...data };
    rows.push(ad);
    await this._save('ads');
    return { ...ad };
  }
  async listAds() {
    const rows = await this._load('ads');
    return rows.slice().sort((a, b) => b.id - a.id).map((a) => ({ ...a }));
  }
  async getAdById(id) {
    const rows = await this._load('ads');
    const a = rows.find((x) => x.id === Number(id));
    return a ? { ...a } : null;
  }
  async updateAd(id, patch) {
    const rows = await this._load('ads');
    const a = rows.find((x) => x.id === Number(id));
    if (!a) return null;
    Object.assign(a, patch, { updated_at: this._now() });
    await this._save('ads');
    return { ...a };
  }
  async deleteAd(id) {
    const rows = await this._load('ads');
    const i = rows.findIndex((x) => x.id === Number(id));
    if (i < 0) return false;
    rows.splice(i, 1);
    await this._save('ads');
    return true;
  }
  async listActiveAds(nowIso) {
    const rows = await this._load('ads');
    const now = Date.parse(nowIso);
    return rows.filter((a) => a.active
      && (!a.starts_at || Date.parse(a.starts_at) <= now)
      && (!a.ends_at || Date.parse(a.ends_at) >= now))
      .sort((a, b) => b.id - a.id).map((a) => ({ ...a }));
  }
  async adAudienceRows() {
    const [users, interests, prefs] = await Promise.all([this._load('users'), this._load('user_interests'), this._load('preferences')]);
    const im = new Map(), pm = new Map(prefs.map((x) => [Number(x.user_id), x.lang || 'ar']));
    for (const r of interests) { const a = im.get(Number(r.user_id)) || []; a.push(r.interest); im.set(Number(r.user_id), a); }
    return users.filter((u) => !u.suspended && u.onboarded !== false).map((u) => ({ id: u.id, verified: !!u.verified, created_at: u.created_at, geo_lat: u.geo_lat ?? null, geo_lng: u.geo_lng ?? null, interests: im.get(Number(u.id)) || [], lang: pm.get(Number(u.id)) || 'ar' }));
  }
  async incrementAdStat(id, field) {
    const rows = await this._load('ads');
    const a = rows.find((x) => x.id === Number(id));
    if (!a) return null;
    a[field] = (Number(a[field]) || 0) + 1;
    await this._save('ads');
    return { ...a };
  }

  // ---- Web Push subscriptions (one row per device/browser) ----
  async upsertPushSubscription({ user_id, endpoint, p256dh, auth, user_agent = null }) {
    const rows = await this._load('push_subscriptions');
    const now = this._now();
    let row = rows.find((r) => r.endpoint === endpoint);
    if (row) Object.assign(row, { user_id: Number(user_id), p256dh, auth, user_agent, updated_at: now });
    else { row = { id: await this._nextId('push_subscriptions'), user_id: Number(user_id), endpoint, p256dh, auth, user_agent, created_at: now, updated_at: now }; rows.push(row); }
    await this._save('push_subscriptions');
    return { ...row };
  }
  async deletePushSubscription(userId, endpoint) {
    const rows = await this._load('push_subscriptions');
    const kept = rows.filter((r) => !(r.user_id === Number(userId) && r.endpoint === endpoint));
    if (kept.length !== rows.length) { this.cache.push_subscriptions = kept; await this._save('push_subscriptions'); }
    return rows.length - kept.length;
  }
  async deletePushSubscriptionByEndpoint(endpoint) {
    const rows = await this._load('push_subscriptions');
    const kept = rows.filter((r) => r.endpoint !== endpoint);
    if (kept.length !== rows.length) { this.cache.push_subscriptions = kept; await this._save('push_subscriptions'); }
    return rows.length - kept.length;
  }
  async listPushSubscriptions(limit = 5000) {
    const rows = await this._load('push_subscriptions');
    return rows.slice(0, limit).map((r) => ({ ...r }));
  }
  // ---- reminder emails (absent users only) ----
  async listReminderCandidates({ absentBefore, reminderBefore, limit = 100 }) {
    const users = await this._load('users');
    return users.filter((u) => u.onboarded && !u.suspended && !u.reminder_email_opt_out
      && u.email && !String(u.email).toLowerCase().endsWith('@coders.local')
      && ((u.last_seen_at && u.last_seen_at < absentBefore) || (!u.last_seen_at && u.created_at < absentBefore))
      && (!u.last_reminder_email_at || u.last_reminder_email_at < reminderBefore))
      .sort((a, b) => String(a.last_seen_at || a.created_at).localeCompare(String(b.last_seen_at || b.created_at)))
      .slice(0, limit).map((u) => ({ ...u }));
  }
  async claimReminderEmail(userId, reminderBefore, claimedAt) {
    const users = await this._load('users');
    const u = users.find((x) => x.id === Number(userId));
    if (!u || u.reminder_email_opt_out || (u.last_reminder_email_at && u.last_reminder_email_at >= reminderBefore)) return false;
    u.last_reminder_email_at = claimedAt;
    await this._save('users');
    return true;
  }
  async releaseReminderClaim(userId, claimedAt) {
    const users = await this._load('users');
    const u = users.find((x) => x.id === Number(userId));
    if (u && u.last_reminder_email_at === claimedAt) { u.last_reminder_email_at = null; await this._save('users'); }
  }

  // ---- direct messages (1:1 conversations) ----
  async findConversation(userA, userB) {
    const members = await this._load('conversation_members');
    const convs = await this._load('conversations');
    const byConv = new Map();
    for (const m of members) {
      if (!byConv.has(m.conversation_id)) byConv.set(m.conversation_id, new Set());
      byConv.get(m.conversation_id).add(m.user_id);
    }
    for (const c of convs) {
      const set = byConv.get(c.id);
      if (set && set.size === 2 && set.has(Number(userA)) && set.has(Number(userB))) return { ...c };
    }
    return null;
  }
  async createConversation(userA, userB) {
    const convs = await this._load('conversations');
    const c = { id: await this._nextId('conversations'), created_at: this._now() };
    convs.push(c);
    await this._save('conversations');
    const members = await this._load('conversation_members');
    for (const uid of [Number(userA), Number(userB)]) {
      members.push({ conversation_id: c.id, user_id: uid, last_read_at: null });
    }
    await this._save('conversation_members');
    return { ...c };
  }
  async getConversationById(id) {
    const convs = await this._load('conversations');
    const c = convs.find((x) => x.id === Number(id));
    return c ? { ...c } : null;
  }
  async isConversationMember(convId, userId) {
    const members = await this._load('conversation_members');
    return members.some((m) => m.conversation_id === Number(convId) && m.user_id === Number(userId));
  }
  async listConversations(userId) {
    const convs = await this._load('conversations');
    const members = await this._load('conversation_members');
    const messages = await this._load('messages');
    const mine = members.filter((m) => m.user_id === Number(userId));
    const out = [];
    for (const m of mine) {
      const conv = convs.find((c) => c.id === m.conversation_id);
      if (!conv) continue;
      const others = members.filter((x) => x.conversation_id === conv.id && x.user_id !== Number(userId));
      const otherId = others.length ? others[0].user_id : null;
      const msgs = messages.filter((x) => x.conversation_id === conv.id).sort((a, b) => b.id - a.id);
      const last = msgs[0] ? { ...msgs[0] } : null;
      const unread = msgs.filter((x) => x.sender_id !== Number(userId)
        && (!m.last_read_at || x.created_at > m.last_read_at)).length;
      out.push({ id: conv.id, created_at: conv.created_at, other_id: otherId, last_message: last, unread });
    }
    out.sort((a, b) => ((a.last_message?.created_at || a.created_at) < (b.last_message?.created_at || b.created_at) ? 1 : -1));
    return out;
  }
  async addMessage(convId, senderId, content) {
    const rows = await this._load('messages');
    const m = { id: await this._nextId('messages'), conversation_id: Number(convId), sender_id: Number(senderId), content, created_at: this._now() };
    rows.push(m);
    await this._save('messages');
    return { ...m };
  }
  async listMessages(convId, { limit = 100 } = {}) {
    const rows = await this._load('messages');
    return rows.filter((r) => r.conversation_id === Number(convId))
      .sort((a, b) => a.id - b.id).slice(-limit).map((r) => ({ ...r }));
  }
  async markConversationRead(convId, userId) {
    const members = await this._load('conversation_members');
    const m = members.find((x) => x.conversation_id === Number(convId) && x.user_id === Number(userId));
    if (!m) return false;
    m.last_read_at = this._now();
    await this._save('conversation_members');
    return true;
  }
  async countUnreadMessages(userId) {
    const convs = await this.listConversations(userId);
    return convs.reduce((s, c) => s + (c.unread || 0), 0);
  }

  // ---- communities ----
  async createCommunity({ name, handle, description, creator_id }) {
    const rows = await this._load('communities');
    const c = { id: await this._nextId('communities'), name, handle, description: description || '', avatar: null, creator_id: Number(creator_id), created_at: this._now() };
    rows.push(c);
    await this._save('communities');
    return { ...c };
  }
  async getCommunityById(id) {
    const rows = await this._load('communities');
    const c = rows.find((x) => x.id === Number(id));
    return c ? { ...c } : null;
  }
  async getCommunityByHandle(handle) {
    const rows = await this._load('communities');
    const c = rows.find((x) => x.handle === String(handle).toLowerCase());
    return c ? { ...c } : null;
  }
  async listCommunities() {
    const rows = await this._load('communities');
    const members = await this._load('community_members');
    const counts = {};
    for (const m of members) counts[m.community_id] = (counts[m.community_id] || 0) + 1;
    return [...rows].sort((a, b) => b.id - a.id)
      .map((c) => ({ ...c, member_count: counts[c.id] || 0 }));
  }
  async joinCommunity(id, userId) {
    const rows = await this._load('community_members');
    if (rows.some((r) => r.community_id === Number(id) && r.user_id === Number(userId))) return false;
    rows.push({ community_id: Number(id), user_id: Number(userId), created_at: this._now() });
    await this._save('community_members');
    return true;
  }
  async leaveCommunity(id, userId) {
    const rows = await this._load('community_members');
    const i = rows.findIndex((r) => r.community_id === Number(id) && r.user_id === Number(userId));
    if (i < 0) return false;
    rows.splice(i, 1);
    await this._save('community_members');
    return true;
  }
  async isCommunityMember(id, userId) {
    const rows = await this._load('community_members');
    return rows.some((r) => r.community_id === Number(id) && r.user_id === Number(userId));
  }
  async countCommunityMembers(id) {
    const rows = await this._load('community_members');
    return rows.filter((r) => r.community_id === Number(id)).length;
  }
  async listCommunityMemberIds(id, limit = 100) {
    const rows = await this._load('community_members');
    return rows.filter((r) => r.community_id === Number(id)).slice(0, limit).map((r) => r.user_id);
  }
  async listCommunityPosts(communityId, { limit = 50, offset = 0 } = {}) {
    const posts = await this._load('posts');
    const okAuthors = await this._notSuspendedAuthorIds();
    const nowIso = this._now();
    return this._visible(posts, nowIso)
      .filter((p) => Number(p.community_id) === Number(communityId) && okAuthors.has(p.user_id))
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
      .slice(offset, offset + limit).map((p) => ({ ...p }));
  }

  // ---- companies (X-style organization pages, gold badge) ----
  async createCompany(data) {
    const rows = await this._load('companies');
    const c = {
      id: await this._nextId('companies'),
      name: data.name, handle: String(data.handle).toLowerCase(), bio: data.bio || '',
      website: data.website || '', location: data.location || '', industry: data.industry || '',
      size: data.size || null, logo: data.logo || null,
      verified: !!data.verified, verification_requested: !!data.verification_requested,
      owner_id: Number(data.owner_id), created_at: this._now(),
    };
    rows.push(c);
    await this._save('companies');
    return { ...c };
  }
  async getCompanyById(id) {
    const rows = await this._load('companies');
    const c = rows.find((x) => x.id === Number(id));
    return c ? { ...c } : null;
  }
  async getCompanyByHandle(handle) {
    const rows = await this._load('companies');
    const c = rows.find((x) => x.handle === String(handle).toLowerCase());
    return c ? { ...c } : null;
  }
  async getCompaniesByIds(ids) {
    if (!ids.length) return [];
    const rows = await this._load('companies');
    const set = new Set(ids.map(Number));
    return rows.filter((x) => set.has(x.id)).map((c) => ({ ...c }));
  }
  async listCompanies({ query = '', ownerId = null, verificationRequested = null } = {}) {
    const rows = await this._load('companies');
    const follows = await this._load('company_follows');
    const counts = {};
    for (const f of follows) counts[f.company_id] = (counts[f.company_id] || 0) + 1;
    const q = String(query || '').trim().toLowerCase();
    return rows
      .filter((c) => (ownerId == null || Number(c.owner_id) === Number(ownerId))
        && (verificationRequested == null || !!c.verification_requested === verificationRequested)
        && (!q || c.name.toLowerCase().includes(q) || c.handle.toLowerCase().includes(q)))
      .sort((a, b) => a.id - b.id)
      .map((c) => ({ ...c, followers_count: counts[c.id] || 0 }));
  }
  async updateCompany(id, ownerId, patch) {
    const rows = await this._load('companies');
    const c = rows.find((x) => x.id === Number(id) && x.owner_id === Number(ownerId));
    if (!c) return null;
    Object.assign(c, patch);
    await this._save('companies');
    return { ...c };
  }
  async deleteCompany(id, ownerId) {
    const rows = await this._load('companies');
    const i = rows.findIndex((x) => x.id === Number(id) && x.owner_id === Number(ownerId));
    if (i < 0) return false;
    rows.splice(i, 1);
    await this._save('companies');
    const follows = await this._load('company_follows');
    const kept = follows.filter((f) => f.company_id !== Number(id));
    if (kept.length !== follows.length) { this.cache.company_follows = kept; await this._save('company_follows'); }
    const jobs = await this._load('jobs');
    let touched = false;
    for (const j of jobs) if (Number(j.company_id) === Number(id)) { j.company_id = null; touched = true; }
    if (touched) await this._save('jobs');
    return true;
  }
  async setCompanyVerified(id, verified) {
    const rows = await this._load('companies');
    const c = rows.find((x) => x.id === Number(id));
    if (!c) return null;
    c.verified = !!verified;
    c.verification_requested = false;
    await this._save('companies');
    return { ...c };
  }
  async setCompanyVerificationRequested(id, ownerId, requested) {
    const rows = await this._load('companies');
    const c = rows.find((x) => x.id === Number(id) && x.owner_id === Number(ownerId));
    if (!c) return null;
    c.verification_requested = !!requested;
    await this._save('companies');
    return { ...c };
  }
  // Admin reject: clear the pending flag only — verified stays as it is
  // (a pending request only ever exists for an unverified company, since
  // request-verification refuses verified ones).
  async clearCompanyVerificationRequest(id) {
    const rows = await this._load('companies');
    const c = rows.find((x) => x.id === Number(id));
    if (!c) return null;
    c.verification_requested = false;
    await this._save('companies');
    return { ...c };
  }
  async toggleCompanyFollow(companyId, userId) {
    const rows = await this._load('company_follows');
    const i = rows.findIndex((r) => r.company_id === Number(companyId) && r.user_id === Number(userId));
    if (i >= 0) { rows.splice(i, 1); await this._save('company_follows'); return false; }
    rows.push({ company_id: Number(companyId), user_id: Number(userId), created_at: this._now() });
    await this._save('company_follows');
    return true;
  }
  async isCompanyFollowing(companyId, userId) {
    const rows = await this._load('company_follows');
    return rows.some((r) => r.company_id === Number(companyId) && r.user_id === Number(userId));
  }
  async countCompanyFollowers(companyId) {
    const rows = await this._load('company_follows');
    return rows.filter((r) => r.company_id === Number(companyId)).length;
  }
  async listCompanyJobs(companyId, { limit = 50, offset = 0 } = {}) {
    const rows = await this._load('jobs');
    return [...rows].filter((j) => Number(j.company_id) === Number(companyId))
      .sort((a, b) => b.id - a.id).slice(offset, offset + limit).map((j) => ({ ...j }));
  }

  // ---- jobs (free to post) ----
  async createJob(data) {
    const rows = await this._load('jobs');
    const job = { id: await this._nextId('jobs'), created_at: this._now(), is_open: true, ...data };
    rows.push(job);
    await this._save('jobs');
    return { ...job };
  }
  async listJobs({ limit = 50, offset = 0 } = {}) {
    const rows = await this._load('jobs');
    return [...rows].sort((a, b) => b.id - a.id).slice(offset, offset + limit).map((r) => ({ ...r }));
  }
  async getJobById(id) {
    const rows = await this._load('jobs');
    const j = rows.find((x) => x.id === Number(id));
    return j ? { ...j } : null;
  }
  async closeJob(id) {
    const rows = await this._load('jobs');
    const j = rows.find((x) => x.id === Number(id));
    if (!j) return null;
    j.is_open = false;
    await this._save('jobs');
    return { ...j };
  }
  async deleteJob(id, userId) {
    const rows = await this._load('jobs');
    const i = rows.findIndex((x) => x.id === Number(id) && x.user_id === Number(userId));
    if (i < 0) return false;
    rows.splice(i, 1);
    await this._save('jobs');
    return true;
  }

  // ---- articles (long-form) ----
  async createArticle(data) {
    const rows = await this._load('articles');
    const a = { id: await this._nextId('articles'), created_at: this._now(), updated_at: null, ...data };
    rows.push(a);
    await this._save('articles');
    return { ...a };
  }
  async listArticles({ limit = 50, offset = 0 } = {}) {
    const rows = await this._load('articles');
    return [...rows].sort((a, b) => b.id - a.id).slice(offset, offset + limit).map((r) => ({ ...r }));
  }
  async getArticleById(id) {
    const rows = await this._load('articles');
    const a = rows.find((x) => x.id === Number(id));
    return a ? { ...a } : null;
  }
  async updateArticle(id, userId, patch) {
    const rows = await this._load('articles');
    const a = rows.find((x) => x.id === Number(id) && x.user_id === Number(userId));
    if (!a) return null;
    Object.assign(a, patch, { updated_at: this._now() });
    await this._save('articles');
    return { ...a };
  }
  async deleteArticle(id, userId) {
    const rows = await this._load('articles');
    const i = rows.findIndex((x) => x.id === Number(id) && x.user_id === Number(userId));
    if (i < 0) return false;
    rows.splice(i, 1);
    await this._save('articles');
    return true;
  }

  // ---- profile views + my analytics ----
  // One view per viewer per profile per day (enforced in code).
  async recordProfileView(profileUserId, viewerId) {
    const rows = await this._load('profile_views');
    const today = this._now().slice(0, 10);
    if (rows.some((r) => r.profile_user_id === Number(profileUserId)
      && r.viewer_id === Number(viewerId) && String(r.created_at).slice(0, 10) === today)) return false;
    rows.push({ id: await this._nextId('profile_views'), profile_user_id: Number(profileUserId), viewer_id: Number(viewerId), created_at: this._now() });
    await this._save('profile_views');
    return true;
  }
  async countProfileViews(userId, days = 30) {
    const rows = await this._load('profile_views');
    const since = new Date(Date.now() - days * 86400000).toISOString();
    return rows.filter((r) => r.profile_user_id === Number(userId) && r.created_at >= since).length;
  }

  // ---- post views + per-post stats ----
  // One view per viewer per post per day (enforced in code, same pattern
  // as profile views). The author's own views are never recorded — the
  // caller checks that.
  async recordPostView(postId, viewerId) {
    const rows = await this._load('post_views');
    const today = this._now().slice(0, 10);
    if (rows.some((r) => r.post_id === Number(postId)
      && r.viewer_id === Number(viewerId) && String(r.viewed_at).slice(0, 10) === today)) return false;
    rows.push({ id: await this._nextId('post_views'), post_id: Number(postId), viewer_id: Number(viewerId), viewed_at: this._now() });
    await this._save('post_views');
    return true;
  }
  async getPostViewCounts(postIds) {
    const rows = await this._load('post_views');
    const map = {};
    for (const r of rows.filter((x) => postIds.includes(x.post_id))) {
      map[r.post_id] = (map[r.post_id] || 0) + 1;
    }
    return map;
  }
  async getPostStats(postId) {
    const pid = Number(postId);
    const days = 14;
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    start.setTime(start.getTime() - (days - 1) * 86400000);
    const [views, reactions, comments, reposts, posts] = await Promise.all([
      this._load('post_views'), this._load('reactions'), this._load('comments'),
      this._load('reposts'), this._load('posts'),
    ]);
    const myViews = views.filter((v) => v.post_id === pid);
    const daily = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10);
      daily.push({ date: d, views: myViews.filter((v) => String(v.viewed_at).slice(0, 10) === d).length });
    }
    return {
      views: myViews.length,
      likes: reactions.filter((r) => r.post_id === pid).length,
      comments: comments.filter((c) => c.post_id === pid).length,
      reposts: reposts.filter((r) => r.post_id === pid).length,
      quotes: posts.filter((p) => p.quote_id === pid).length,
      daily,
    };
  }
  async myAnalytics(userId) {
    const days = 14;
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    start.setTime(start.getTime() - (days - 1) * 86400000);
    const startISO = start.toISOString();
    const since30 = new Date(Date.now() - 30 * 86400000).toISOString();
    const [posts, reactions, comments, follows, views] = await Promise.all([
      this._load('posts'), this._load('reactions'), this._load('comments'),
      this._load('follows'), this._load('profile_views'),
    ]);
    const uid = Number(userId);
    const myPostIds = new Set(posts.filter((p) => p.user_id === uid).map((p) => p.id));
    const myPosts = posts.filter((p) => p.user_id === uid && p.created_at <= this._now());
    const followers = follows.filter((f) => f.following_id === uid);
    const daily = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10);
      const onDay = (iso) => String(iso).slice(0, 10) === d;
      daily.push({
        date: d,
        profileViews: views.filter((v) => v.profile_user_id === uid && onDay(v.created_at)).length,
        likes: reactions.filter((r) => myPostIds.has(r.post_id) && onDay(r.created_at)).length,
        comments: comments.filter((c) => myPostIds.has(c.post_id) && onDay(c.created_at)).length,
        newFollowers: followers.filter((f) => onDay(f.created_at)).length,
      });
    }
    return {
      followers: followers.length,
      following: follows.filter((f) => f.follower_id === uid).length,
      posts: myPosts.length,
      profileViews30d: views.filter((v) => v.profile_user_id === uid && v.created_at >= since30).length,
      likesReceived30d: reactions.filter((r) => myPostIds.has(r.post_id) && r.created_at >= since30).length,
      commentsReceived30d: comments.filter((c) => myPostIds.has(c.post_id) && c.created_at >= since30).length,
      daily,
    };
  }

  // ---- explore: most-reacted/commented visible posts ----
  async listPopularPosts(limit = 10) {
    const posts = await this._load('posts');
    const reactions = await this._load('reactions');
    const comments = await this._load('comments');
    const nowIso = this._now();
    const score = new Map();
    for (const r of reactions) score.set(r.post_id, (score.get(r.post_id) || 0) + 1);
    for (const c of comments) score.set(c.post_id, (score.get(c.post_id) || 0) + 1);
    const okAuthors = await this._notSuspendedAuthorIds();
    return this._visible(posts, nowIso).filter((p) => okAuthors.has(p.user_id) && !isStoryPost(p))
      .sort((a, b) => ((score.get(b.id) || 0) - (score.get(a.id) || 0)) || (a.created_at < b.created_at ? 1 : -1))
      .slice(0, limit).map((p) => ({ ...p }));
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
    // Security (audit C2): prefer the service-role key — it bypasses
    // RLS, which the migration enables on every table (deny-all for
    // direct PostgREST access). The anon key only grants what RLS
    // policies allow (nothing, once the migration is applied), so
    // running on it in production would break the server. Local dev
    // and tests fall back to the anon key with a loud warning.
    const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_ANON_KEY;
    if (!env.SUPABASE_SERVICE_ROLE_KEY) {
      console.error('[db] WARNING: running Supabase on the ANON key — set SUPABASE_SERVICE_ROLE_KEY in production (RLS denies anon access).');
    }
    this.sb = createClient(env.SUPABASE_URL, key, {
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
  async getUserByInviteCode(code) {
    return this._row(await this.sb.from('users').select('*').eq('invite_code', String(code)).maybeSingle(), 'getUserByInviteCode');
  }
  async ensureInviteCode(userId) {
    const user = await this.getUserById(userId);
    if (!user) return null;
    if (user.invite_code) return user.invite_code;
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = genInviteCode();
      try {
        const updated = await this.updateUser(userId, { invite_code: code });
        return updated.invite_code;
      } catch (e) {
        // Unique collision on invite_code — retry with a fresh code.
        if (attempt === 4) throw e;
      }
    }
    return null;
  }
  async listInvitedBy(userId) {
    return this._check(await this.sb.from('users').select('*').eq('invited_by', Number(userId)).order('id', { ascending: false }), 'listInvitedBy');
  }
  async updateUser(id, patch) {
    return this._row(await this.sb.from('users').update(patch).eq('id', Number(id)).select().single(), 'updateUser');
  }
  async updatePost(id, patch) {
    return this._row(await this.sb.from('posts').update(patch).eq('id', Number(id)).select().single(), 'updatePost');
  }
  async replacePostImages(postId, images) {
    const del = await this.sb.from('post_images').delete().eq('post_id', Number(postId));
    if (del.error) throw new Error(`replacePostImages: ${del.error.message}`);
    if (images.length) await this.addPostImages(postId, images);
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
  async getPostsByIds(ids) {
    if (!ids || !ids.length) return [];
    return this._check(await this.sb.from('posts').select('*').in('id', ids.map(Number)), 'getPostsByIds');
  }
  async deletePost(id) {
    const res = await this.sb.from('posts').delete().eq('id', Number(id)).select('id');
    if (res.error) throw new Error(`deletePost: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async listFeed({ tab = 'foryou', viewerId = null, limit = 50, offset = 0, community = null, sinceId = null } = {}) {
    const following = (tab === 'following' && viewerId) ? await this.getFollowingIds(viewerId) : null;
    if (following && !following.length) return [];
    const build = (rangeEnd) => {
      let q = this.sb.from('posts').select('*, author:users!posts_user_id_fkey(id, suspended)')
        .lte('created_at', this._now())
        .order('created_at', { ascending: false })
        .range(0, rangeEnd);
      if (sinceId != null) q = q.gt('id', Number(sinceId));
      if (community != null && community !== '') q = q.eq('community_id', Number(community));
      if (following) q = q.in('user_id', following);
      return q;
    };
    const clean = (rows) => rows.filter((p) => !p.author?.suspended && !isStoryPost(p)).map(({ author, ...p }) => p);
    // Verified perk (main feed only): a verified author's post ranks
    // as 6h newer. PostgREST can't order by that expression, so fetch
    // the top offset+limit of each group (verified / everyone else)
    // and merge — any post in the merged page is necessarily inside
    // its own group's top offset+limit, so pagination stays exact.
    const boostFeed = tab === 'foryou' && sinceId == null && (community == null || community === '');
    if (!boostFeed) {
      let q = build(offset + limit - 1);
      const rows = clean(this._check(await q, 'listFeed'));
      return rows.slice(offset, offset + limit);
    }
    const vUsers = this._check(await this.sb.from('users').select('id')
      .eq('verified', true).eq('suspended', false), 'listFeed/verified');
    const vIds = (vUsers || []).map((u) => u.id);
    if (!vIds.length) {
      const rows = clean(this._check(await build(offset + limit - 1), 'listFeed'));
      return rows.slice(offset, offset + limit);
    }
    const need = offset + limit;
    const [vRows, oRows] = await Promise.all([
      this._check(await build(need - 1).in('user_id', vIds), 'listFeed/verifiedPosts'),
      this._check(await build(need - 1).not('user_id', 'in', `(${vIds.join(',')})`), 'listFeed/otherPosts'),
    ]);
    const vSet = new Set(vIds.map(Number));
    const eff = (p) => Date.parse(p.created_at) + (vSet.has(Number(p.user_id)) ? VERIFIED_FEED_BOOST_MS : 0);
    return clean([...(vRows || []), ...(oRows || [])])
      .sort((a, b) => (eff(b) - eff(a)) || (b.id - a.id))
      .slice(offset, offset + limit);
  }
  async listStories(sinceIso) {
    const rows = this._check(await this.sb.from('posts').select('*, author:users!posts_user_id_fkey(id, suspended)')
      .eq('type','code').eq('code_lang', STORY_LANG).gte('created_at', sinceIso).lte('created_at', this._now())
      .order('created_at', { ascending: false }).limit(100), 'listStories');
    return rows.filter((p) => !p.author?.suspended).map(({ author, ...p }) => p);
  }
  async listUserPosts(userId, { limit = 50, offset = 0, includeScheduled = false } = {}) {
    let q = this.sb.from('posts').select('*').eq('user_id', Number(userId)).or('code_lang.is.null,code_lang.neq.__story__')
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
      .eq('user_id', Number(userId)).lte('created_at', this._now()).or('code_lang.is.null,code_lang.neq.__story__');
    if (res.error) throw new Error(`countUserPosts: ${res.error.message}`);
    return res.count ?? 0;
  }
  async searchPosts(q, { limit = 30, codeLang = null, sort = 'recent' } = {}) {
    // Popular sort needs the whole matching set to rank it, so fetch up
    // to 200 candidates (same approach as listPopularPosts) and rank in
    // JS; recent sort pages straight from the DB.
    const fetchLimit = sort === 'popular' ? 200 : limit;
    let query = this.sb.from('posts').select('*, author:users!posts_user_id_fkey(id, suspended)')
      .ilike('content', `%${q}%`).lte('created_at', this._now());
    if (codeLang) query = query.ilike('code_lang', String(codeLang));
    const rows = this._check(await query.order('created_at', { ascending: false }).limit(fetchLimit), 'searchPosts');
    let posts = rows.filter((p) => !p.author?.suspended && !isStoryPost(p)).map(({ author, ...p }) => p);
    if (sort === 'popular') {
      const ids = posts.map((p) => p.id);
      const [rc, cc] = await Promise.all([this.countReactionsBulk(ids), this.countCommentsBulk(ids)]);
      const score = (id) => Object.values(rc[id] || {}).reduce((s, n) => s + n, 0) + (cc[id] || 0);
      posts = posts.sort((a, b) => (score(b.id) - score(a.id)) || (a.created_at < b.created_at ? 1 : -1));
    }
    return posts.slice(0, limit);
  }
  async searchJobs(q, { limit = 20 } = {}) {
    return this._check(await this.sb.from('jobs').select('*')
      .or(`title.ilike.%${q}%,description.ilike.%${q}%,company.ilike.%${q}%`)
      .order('id', { ascending: false }).limit(limit), 'searchJobs');
  }
  async searchArticles(q, { limit = 20 } = {}) {
    return this._check(await this.sb.from('articles').select('*')
      .or(`title.ilike.%${q}%,body.ilike.%${q}%`)
      .order('id', { ascending: false }).limit(limit), 'searchArticles');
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
  async getPostImageById(id) {
    return this._row(await this.sb.from('post_images').select('*').eq('id', Number(id)).maybeSingle(), 'getPostImageById');
  }
  // AI code explanations: one cached explanation per code post, so the
  // model is called once no matter how many readers tap "اشرح الكود".
  async getPostExplanation(postId) {
    return this._row(await this.sb.from('post_explanations').select('*').eq('post_id', Number(postId)).maybeSingle(), 'getPostExplanation');
  }
  async savePostExplanation(postId, explanation, model) {
    const existing = await this.getPostExplanation(postId);
    if (existing) return existing;
    return this._row(await this.sb.from('post_explanations').upsert({ post_id: Number(postId), explanation, model: model || null }, { onConflict: 'post_id' }).select().single(), 'savePostExplanation');
  }
  // ---- "اسأل كوبي" AI chat ----
  async createAiChat(userId, title) {
    return this._row(await this.sb.from('ai_chats').insert({ user_id: Number(userId), title: title || '' }).select().single(), 'createAiChat');
  }
  async listAiChats(userId) {
    return this._check(await this.sb.from('ai_chats').select('*').eq('user_id', Number(userId)).order('updated_at', { ascending: false }).order('id', { ascending: false }), 'listAiChats');
  }
  async getAiChatById(id) {
    return this._row(await this.sb.from('ai_chats').select('*').eq('id', Number(id)).maybeSingle(), 'getAiChatById');
  }
  async touchAiChat(id) {
    return this._row(await this.sb.from('ai_chats').update({ updated_at: this._now() }).eq('id', Number(id)).select().single(), 'touchAiChat');
  }
  async listAiMessages(chatId) {
    return this._check(await this.sb.from('ai_messages').select('*').eq('chat_id', Number(chatId)).order('id', { ascending: true }), 'listAiMessages');
  }
  async addAiMessage(chatId, role, content) {
    return this._row(await this.sb.from('ai_messages').insert({ chat_id: Number(chatId), role, content }).select().single(), 'addAiMessage');
  }
  async countAiUserMessagesToday(userId, since) {
    const chats = await this._check(await this.sb.from('ai_chats').select('id').eq('user_id', Number(userId)), 'countAiUserMessagesToday');
    const ids = (chats || []).map((c) => c.id);
    if (!ids.length) return 0;
    const res = await this.sb.from('ai_messages').select('id', { count: 'exact', head: true }).in('chat_id', ids).eq('role', 'user').gte('created_at', since);
    if (res.error) throw new Error(`countAiUserMessagesToday: ${res.error.message}`);
    return res.count || 0;
  }
  async deleteAiChat(id) {
    const res = await this.sb.from('ai_chats').delete().eq('id', Number(id)).select('id');
    if (res.error) throw new Error(`deleteAiChat: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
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
  async countVerifiedLikesBulk(postIds) {
    if (!postIds.length) return {};
    const rows = this._check(await this.sb.from('reactions').select('post_id, user_id')
      .in('post_id', postIds).eq('kind', 'like'), 'countVerifiedLikesBulk');
    if (!rows.length) return {};
    const likers = [...new Set(rows.map((r) => r.user_id))];
    const users = this._check(await this.sb.from('users').select('id')
      .in('id', likers).eq('verified', true).eq('suspended', false), 'countVerifiedLikesBulk/users');
    const verified = new Set((users || []).map((u) => Number(u.id)));
    const map = {};
    for (const r of rows) {
      if (verified.has(Number(r.user_id))) map[r.post_id] = (map[r.post_id] || 0) + 1;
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
  async countVerifiedCommentLikesBulk(commentIds) {
    if (!commentIds.length) return {};
    const rows = this._check(await this.sb.from('comment_reactions').select('comment_id, user_id')
      .in('comment_id', commentIds).eq('kind', 'like'), 'countVerifiedCommentLikesBulk');
    if (!rows.length) return {};
    const likers = [...new Set(rows.map((r) => r.user_id))];
    const users = this._check(await this.sb.from('users').select('id')
      .in('id', likers).eq('verified', true).eq('suspended', false), 'countVerifiedCommentLikesBulk/users');
    const verified = new Set((users || []).map((u) => Number(u.id)));
    const map = {};
    for (const r of rows) {
      if (verified.has(Number(r.user_id))) map[r.comment_id] = (map[r.comment_id] || 0) + 1;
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
  // ---- pets (one pet per user; stats decay server-side from last_updated) ----
  async getPetByUserId(userId) {
    return this._row(await this.sb.from('user_pets').select('*').eq('user_id', Number(userId)).maybeSingle(), 'getPetByUserId');
  }
  async getPetsByUserIds(ids) {
    if (!ids.length) return [];
    return this._check(await this.sb.from('user_pets').select('*').in('user_id', ids.map(Number)), 'getPetsByUserIds');
  }
  async savePet(pet) {
    return this._row(await this.sb.from('user_pets').upsert({
      user_id: Number(pet.user_id), pet_type: pet.pet_type,
      hunger: pet.hunger, happiness: pet.happiness, energy: pet.energy,
      xp: pet.xp || 0, level: pet.level || 1, last_updated: pet.last_updated,
      last_played_at: pet.last_played_at ?? null, hidden: !!pet.hidden,
    }, { onConflict: 'user_id' }).select().single(), 'savePet');
  }
  async recordPetFeed({ feeder_id, owner_id }) {
    return this._row(await this.sb.from('pet_feeds').insert({ feeder_id: Number(feeder_id), owner_id: Number(owner_id) }).select().single(), 'recordPetFeed');
  }
  async getLastPetFeed(feederId, ownerId) {
    return this._row(await this.sb.from('pet_feeds').select('*')
      .match({ feeder_id: Number(feederId), owner_id: Number(ownerId) })
      .order('id', { ascending: false }).limit(1).maybeSingle(), 'getLastPetFeed');
  }
  async listPetFeeds(ownerId, { limit = 20 } = {}) {
    return this._check(await this.sb.from('pet_feeds').select('*').eq('owner_id', Number(ownerId))
      .order('id', { ascending: false }).limit(limit), 'listPetFeeds');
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

  // ---- 2FA backup codes (SHA-256 hashes only; plaintext never stored) ----
  async replaceBackupCodes(userId, hashes) {
    const del = await this.sb.from('user_backup_codes').delete().eq('user_id', Number(userId));
    if (del.error) throw new Error(`replaceBackupCodes: ${del.error.message}`);
    if (hashes.length) {
      const ins = await this.sb.from('user_backup_codes').insert(
        hashes.map((code_hash) => ({ user_id: Number(userId), code_hash })),
      );
      if (ins.error) throw new Error(`replaceBackupCodes: ${ins.error.message}`);
    }
  }
  async useBackupCode(userId, hash) {
    // Mark one unused matching code as used (single-use). The update is
    // scoped to user + hash + unused, so a race can only consume it once.
    const res = await this.sb.from('user_backup_codes').update({ used_at: new Date().toISOString() })
      .match({ user_id: Number(userId), code_hash: hash }).is('used_at', null).select('id');
    if (res.error) throw new Error(`useBackupCode: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async countUnusedBackupCodes(userId) {
    const res = await this.sb.from('user_backup_codes').select('id', { count: 'exact', head: true })
      .eq('user_id', Number(userId)).is('used_at', null);
    if (res.error) throw new Error(`countUnusedBackupCodes: ${res.error.message}`);
    return res.count ?? 0;
  }

  // ---- password resets (forgot password) ----
  // Only the SHA-256 hash of the token is stored — the raw token only
  // ever leaves the server inside the Arabic reset email.
  async createPasswordReset({ email, token_hash, expires_at }) {
    return this._row(await this.sb.from('password_resets').insert({ email: String(email).toLowerCase(), token_hash, expires_at }).select().single(), 'createPasswordReset');
  }
  async getPasswordResetByHash(token_hash) {
    return this._row(await this.sb.from('password_resets').select('*').eq('token_hash', token_hash).maybeSingle(), 'getPasswordResetByHash');
  }
  async markPasswordResetUsed(id) {
    // Single-use: only an unused row is marked, so a race can only
    // consume it once — the loser gets false back.
    const res = await this.sb.from('password_resets').update({ used_at: new Date().toISOString() }).match({ id: Number(id) }).is('used_at', null).select('id');
    if (res.error) throw new Error(`markPasswordResetUsed: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async invalidatePasswordResets(email) {
    const res = await this.sb.from('password_resets').update({ used_at: new Date().toISOString() }).eq('email', String(email).toLowerCase()).is('used_at', null).select('id');
    if (res.error) throw new Error(`invalidatePasswordResets: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }

  // ---- handle history (username changes) ----
  // Old handles stay reserved forever and keep resolving to the same
  // user, so #/profile/<old-handle> links never break.
  async recordHandleHistory(userId, handle) {
    const clean = String(handle).toLowerCase();
    const res = await this.sb.from('user_handle_history').insert({ user_id: Number(userId), handle: clean }).select().single();
    if (res.error) {
      // Already recorded (unique handle) — not a failure.
      if (/duplicate|unique/i.test(res.error.message || '')) return null;
      throw new Error(`recordHandleHistory: ${res.error.message}`);
    }
    return this._row(res, 'recordHandleHistory');
  }
  async getUserByOldHandle(handle) {
    const h = await this._row(await this.sb.from('user_handle_history').select('user_id').eq('handle', String(handle).toLowerCase()).maybeSingle(), 'getUserByOldHandle');
    if (!h) return null;
    return this.getUserById(h.user_id);
  }
  async resolveHandle(handle) {
    const current = await this.getUserByHandle(handle);
    if (current) return current;
    return this.getUserByOldHandle(handle);
  }

  // ---- password change codes (edit-profile popup) ----
  // Only the SHA-256 hash of the 6-digit code is stored. Codes live
  // 10 minutes, are single-use, and die after 5 wrong attempts.
  async createPasswordChangeCode({ user_id, code_hash, expires_at }) {
    return this._row(await this.sb.from('password_change_codes').insert({ user_id: Number(user_id), code_hash, expires_at }).select().single(), 'createPasswordChangeCode');
  }
  async getLatestPasswordChangeCode(userId) {
    return this._row(await this.sb.from('password_change_codes').select('*').eq('user_id', Number(userId)).is('used_at', null).order('id', { ascending: false }).limit(1).maybeSingle(), 'getLatestPasswordChangeCode');
  }
  async markPasswordChangeCodeUsed(id) {
    // Single-use: only an unused row is marked, so a race can only
    // consume it once — the loser gets false back.
    const res = await this.sb.from('password_change_codes').update({ used_at: new Date().toISOString() }).match({ id: Number(id) }).is('used_at', null).select('id');
    if (res.error) throw new Error(`markPasswordChangeCodeUsed: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async invalidatePasswordChangeCodes(userId) {
    const res = await this.sb.from('password_change_codes').update({ used_at: new Date().toISOString() }).eq('user_id', Number(userId)).is('used_at', null).select('id');
    if (res.error) throw new Error(`invalidatePasswordChangeCodes: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async incrementPasswordChangeCodeAttempts(id) {
    const cur = await this._row(await this.sb.from('password_change_codes').select('*').eq('id', Number(id)).maybeSingle(), 'incrementPasswordChangeCodeAttempts');
    if (!cur) return null;
    const res = await this.sb.from('password_change_codes').update({ attempts: (Number(cur.attempts) || 0) + 1 }).eq('id', Number(id)).select().single();
    return this._row(res, 'incrementPasswordChangeCodeAttempts');
  }

  // ---- portfolio (CV): skills / experience / projects ----
  async listSkills(userId) {
    return this._check(await this.sb.from('user_skills').select('*').eq('user_id', Number(userId)).order('id'), 'listSkills');
  }
  async countSkills(userId) { return (await this.listSkills(userId)).length; }
  async addSkill(userId, skill) {
    const clean = String(skill).trim();
    const existing = await this.listSkills(userId);
    if (existing.some((r) => r.skill.toLowerCase() === clean.toLowerCase())) return null;
    const res = await this.sb.from('user_skills').insert({ user_id: Number(userId), skill: clean }).select().single();
    if (res.error) {
      // Unique-index race (two adds at once): treat as "already there".
      if (String(res.error.message).includes('duplicate')) return null;
      throw new Error(`addSkill: ${res.error.message}`);
    }
    return res.data;
  }
  async deleteSkill(userId, id) {
    const res = await this.sb.from('user_skills').delete().match({ id: Number(id), user_id: Number(userId) }).select('id');
    if (res.error) throw new Error(`deleteSkill: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async listExperience(userId) {
    return this._check(await this.sb.from('user_experience').select('*').eq('user_id', Number(userId))
      .order('start_date', { ascending: false }).order('id', { ascending: false }), 'listExperience');
  }
  async addExperience(userId, data) {
    return this._row(await this.sb.from('user_experience').insert({
      user_id: Number(userId), title: data.title, company: data.company,
      start_date: data.start_date, end_date: data.end_date ?? null,
      description: data.description || '',
    }).select().single(), 'addExperience');
  }
  async deleteExperience(userId, id) {
    const res = await this.sb.from('user_experience').delete().match({ id: Number(id), user_id: Number(userId) }).select('id');
    if (res.error) throw new Error(`deleteExperience: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async listProjects(userId) {
    return this._check(await this.sb.from('user_projects').select('*').eq('user_id', Number(userId)).order('id', { ascending: false }), 'listProjects');
  }
  async addProject(userId, data) {
    return this._row(await this.sb.from('user_projects').insert({
      user_id: Number(userId), title: data.title,
      description: data.description || '', url: data.url ?? null,
    }).select().single(), 'addProject');
  }
  async deleteProject(userId, id) {
    const res = await this.sb.from('user_projects').delete().match({ id: Number(id), user_id: Number(userId) }).select('id');
    if (res.error) throw new Error(`deleteProject: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async getPortfolio(userId) {
    const [skills, experience, projects] = await Promise.all([
      this.listSkills(userId), this.listExperience(userId), this.listProjects(userId),
    ]);
    return { skills, experience, projects };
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

  // Paged fetch helper (Supabase caps a single response at 1000 rows).
  async _fetchAll(table, select, build) {
    const out = [];
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      let q = this.sb.from(table).select(select).range(from, from + PAGE - 1);
      if (build) q = build(q);
      const rows = this._check(await q, `_fetchAll:${table}`);
      out.push(...rows);
      if (rows.length < PAGE) break;
    }
    return out;
  }

  // ---- notifications ----
  async createNotification({ user_id, actor_id, type, post_id = null, comment_id = null, target_id = null }) {
    return this._row(await this.sb.from('notifications').insert({
      user_id: Number(user_id), actor_id: Number(actor_id), type,
      post_id: post_id == null ? null : Number(post_id),
      comment_id: comment_id == null ? null : Number(comment_id),
      target_id: target_id == null ? null : Number(target_id),
    }).select().single(), 'createNotification');
  }
  async listNotifications(userId, { limit = 50 } = {}) {
    return this._check(await this.sb.from('notifications').select('*')
      .eq('user_id', Number(userId)).order('created_at', { ascending: false })
      .order('id', { ascending: false }).limit(limit), 'listNotifications');
  }
  async countUnreadNotifications(userId, types = null) {
    let q = this.sb.from('notifications').select('id', { count: 'exact', head: true })
      .eq('user_id', Number(userId)).eq('is_read', false);
    if (types) q = q.in('type', types);
    const res = await q;
    if (res.error) throw new Error(`countUnreadNotifications: ${res.error.message}`);
    return res.count ?? 0;
  }
  async markNotificationsRead(userId, id = null, types = null) {
    let q = this.sb.from('notifications').update({ is_read: true })
      .eq('user_id', Number(userId)).eq('is_read', false);
    if (id != null) q = q.eq('id', Number(id));
    if (types) q = q.in('type', types);
    const res = await q.select('id');
    if (res.error) throw new Error(`markNotificationsRead: ${res.error.message}`);
    return (res.data?.length ?? 0);
  }
  // User ids holding one of the given roles. 'admin' also matches the
  // legacy is_admin flag, so seed accounts without a role still count.
  async listUserIdsByRoles(roles) {
    let q = this.sb.from('users').select('id,role,is_admin');
    const ors = [];
    if (roles.length) ors.push(`role.in.(${roles.join(',')})`);
    if (roles.includes('admin')) ors.push('is_admin.eq.true');
    if (ors.length) q = q.or(ors.join(','));
    const rows = this._check(await q, 'listUserIdsByRoles');
    return rows
      .filter((r) => roles.includes(r.role) || (roles.includes('admin') && r.is_admin))
      .map((r) => r.id);
  }

  // ---- admin announcements (broadcasts from the admin to all users) ----
  async createAnnouncement({ title, body, url = null, image_url = null, created_by }) {
    return this._row(await this.sb.from('admin_announcements').insert({
      title: String(title), body: String(body), url: url || null, image_url: image_url || null, created_by: Number(created_by),
    }).select().single(), 'createAnnouncement');
  }
  async listAnnouncements(userId, { limit = 50 } = {}) {
    const anns = this._check(await this.sb.from('admin_announcements').select('*')
      .order('id', { ascending: false }).limit(limit), 'listAnnouncements');
    const reads = this._check(await this.sb.from('announcement_reads').select('announcement_id')
      .eq('user_id', Number(userId)), 'listAnnouncements:reads');
    const readIds = new Set(reads.map((r) => r.announcement_id));
    return anns.map((a) => ({ ...a, unread: !readIds.has(a.id) }));
  }
  async countUnreadAnnouncements(userId) {
    const anns = this._check(await this.sb.from('admin_announcements').select('id'), 'countUnreadAnnouncements');
    if (!anns.length) return 0;
    const reads = this._check(await this.sb.from('announcement_reads').select('announcement_id')
      .eq('user_id', Number(userId)), 'countUnreadAnnouncements:reads');
    const readIds = new Set(reads.map((r) => r.announcement_id));
    return anns.filter((a) => !readIds.has(a.id)).length;
  }
  async markAnnouncementRead(userId, id = null) {
    let anns;
    if (id != null) {
      const a = this._row(await this.sb.from('admin_announcements').select('id').eq('id', Number(id)).maybeSingle(), 'markAnnouncementRead:ann');
      anns = a ? [a] : [];
    } else {
      anns = this._check(await this.sb.from('admin_announcements').select('id'), 'markAnnouncementRead:anns');
    }
    if (!anns.length) return 0;
    const rows = anns.map((a) => ({ announcement_id: a.id, user_id: Number(userId), read_at: this._now() }));
    const res = await this.sb.from('announcement_reads').upsert(rows, { onConflict: 'announcement_id,user_id' }).select('announcement_id');
    if (res.error) throw new Error(`markAnnouncementRead: ${res.error.message}`);
    return (res.data?.length ?? 0);
  }
  async deleteAnnouncement(id) {
    const res = await this.sb.from('admin_announcements').delete().eq('id', Number(id)).select('id');
    if (res.error) throw new Error(`deleteAnnouncement: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }


  // ---- sponsored ads (sidebar + in-feed, managed from the admin panel) ----
  async createAd(data) {
    return this._row(await this.sb.from('ads').insert(data).select().single(), 'createAd');
  }
  async listAds() {
    return this._check(await this.sb.from('ads').select('*').order('id', { ascending: false }), 'listAds');
  }
  async getAdById(id) {
    return this._row(await this.sb.from('ads').select('*').eq('id', Number(id)).maybeSingle(), 'getAdById');
  }
  async updateAd(id, patch) {
    const res = await this.sb.from('ads').update({ ...patch, updated_at: this._now() })
      .eq('id', Number(id)).select().maybeSingle();
    return this._row(res, 'updateAd');
  }
  async deleteAd(id) {
    const res = await this.sb.from('ads').delete().eq('id', Number(id)).select('id');
    if (res.error) throw new Error(`deleteAd: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async listActiveAds(nowIso) {
    return this._check(await this.sb.from('ads').select('*')
      .eq('active', true)
      .or(`starts_at.is.null,starts_at.lte.${nowIso}`)
      .or(`ends_at.is.null,ends_at.gte.${nowIso}`)
      .order('id', { ascending: false }), 'listActiveAds');
  }
  async adAudienceRows() {
    const [users, interests, prefs] = await Promise.all([
      this._check(await this.sb.from('users').select('id,verified,created_at,suspended,onboarded,geo_lat,geo_lng').eq('suspended', false), 'adAudienceUsers'),
      this._check(await this.sb.from('user_interests').select('user_id,interest'), 'adAudienceInterests'),
      this._check(await this.sb.from('preferences').select('user_id,lang'), 'adAudiencePrefs'),
    ]);
    const im = new Map(), pm = new Map(prefs.map((x) => [Number(x.user_id), x.lang || 'ar']));
    for (const r of interests) { const a = im.get(Number(r.user_id)) || []; a.push(r.interest); im.set(Number(r.user_id), a); }
    return users.filter((u) => u.onboarded !== false).map((u) => ({ id: u.id, verified: !!u.verified, created_at: u.created_at, geo_lat: u.geo_lat ?? null, geo_lng: u.geo_lng ?? null, interests: im.get(Number(u.id)) || [], lang: pm.get(Number(u.id)) || 'ar' }));
  }
  async incrementAdStat(id, field) {
    // Read-modify-write: ad counters are approximate by design (a lost
    // increment under concurrency is fine), so no RPC is needed.
    const ad = await this.getAdById(id);
    if (!ad) return null;
    return this.updateAd(id, { [field]: (Number(ad[field]) || 0) + 1 });
  }

  // ---- Web Push subscriptions (one row per device/browser) ----
  async upsertPushSubscription({ user_id, endpoint, p256dh, auth, user_agent = null }) {
    return this._row(await this.sb.from('push_subscriptions').upsert({
      user_id: Number(user_id), endpoint, p256dh, auth, user_agent, updated_at: this._now(),
    }, { onConflict: 'endpoint' }).select().single(), 'upsertPushSubscription');
  }
  async deletePushSubscription(userId, endpoint) {
    const res = await this.sb.from('push_subscriptions').delete()
      .eq('user_id', Number(userId)).eq('endpoint', endpoint).select('id');
    if (res.error) throw new Error(`deletePushSubscription: ${res.error.message}`);
    return res.data?.length ?? 0;
  }
  async deletePushSubscriptionByEndpoint(endpoint) {
    const res = await this.sb.from('push_subscriptions').delete().eq('endpoint', endpoint).select('id');
    if (res.error) throw new Error(`deletePushSubscriptionByEndpoint: ${res.error.message}`);
    return res.data?.length ?? 0;
  }
  async listPushSubscriptions(limit = 5000) {
    return this._fetchAll('push_subscriptions', '*').then((rows) => rows.slice(0, limit));
  }
  // ---- reminder emails (absent users only) ----
  async listReminderCandidates({ absentBefore, reminderBefore, limit = 100 }) {
    const rows = this._check(await this.sb.from('users')
      .select('id,name,handle,email,created_at,last_seen_at,last_reminder_email_at')
      .eq('onboarded', true).eq('suspended', false).eq('reminder_email_opt_out', false)
      .not('email', 'ilike', '%@coders.local')
      .or(`last_seen_at.lt.${absentBefore},and(last_seen_at.is.null,created_at.lt.${absentBefore})`)
      .or(`last_reminder_email_at.is.null,last_reminder_email_at.lt.${reminderBefore}`)
      .order('last_seen_at', { ascending: true, nullsFirst: true }).limit(limit), 'listReminderCandidates');
    return rows;
  }
  async claimReminderEmail(userId, reminderBefore, claimedAt) {
    const res = await this.sb.from('users').update({ last_reminder_email_at: claimedAt })
      .eq('id', Number(userId)).eq('reminder_email_opt_out', false)
      .or(`last_reminder_email_at.is.null,last_reminder_email_at.lt.${reminderBefore}`)
      .select('id');
    if (res.error) throw new Error(`claimReminderEmail: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async releaseReminderClaim(userId, claimedAt) {
    const res = await this.sb.from('users').update({ last_reminder_email_at: null })
      .eq('id', Number(userId)).eq('last_reminder_email_at', claimedAt).select('id');
    if (res.error) throw new Error(`releaseReminderClaim: ${res.error.message}`);
  }

  // ---- direct messages (1:1 conversations) ----
  async findConversation(userA, userB) {
    const aRows = this._check(await this.sb.from('conversation_members').select('conversation_id').eq('user_id', Number(userA)), 'findConversation:a');
    const bRows = this._check(await this.sb.from('conversation_members').select('conversation_id').eq('user_id', Number(userB)), 'findConversation:b');
    const bSet = new Set(bRows.map((r) => r.conversation_id));
    const candidates = aRows.map((r) => r.conversation_id).filter((id) => bSet.has(id));
    if (!candidates.length) return null;
    const members = this._check(await this.sb.from('conversation_members').select('conversation_id, user_id').in('conversation_id', candidates), 'findConversation:members');
    const byConv = new Map();
    for (const m of members) {
      if (!byConv.has(m.conversation_id)) byConv.set(m.conversation_id, new Set());
      byConv.get(m.conversation_id).add(m.user_id);
    }
    for (const id of candidates) {
      const set = byConv.get(id);
      if (set && set.size === 2 && set.has(Number(userA)) && set.has(Number(userB))) {
        return this.getConversationById(id);
      }
    }
    return null;
  }
  async createConversation(userA, userB) {
    const conv = this._row(await this.sb.from('conversations').insert({}).select().single(), 'createConversation');
    const res = await this.sb.from('conversation_members').insert([
      { conversation_id: conv.id, user_id: Number(userA) },
      { conversation_id: conv.id, user_id: Number(userB) },
    ]);
    if (res.error) throw new Error(`createConversation:members: ${res.error.message}`);
    return conv;
  }
  async getConversationById(id) {
    const res = await this.sb.from('conversations').select('*').eq('id', Number(id)).maybeSingle();
    if (res.error) throw new Error(`getConversationById: ${res.error.message}`);
    return res.data || null;
  }
  async isConversationMember(convId, userId) {
    const res = await this.sb.from('conversation_members').select('conversation_id')
      .match({ conversation_id: Number(convId), user_id: Number(userId) }).maybeSingle();
    if (res.error) throw new Error(`isConversationMember: ${res.error.message}`);
    return !!res.data;
  }
  async listConversations(userId) {
    const mine = this._check(await this.sb.from('conversation_members').select('*').eq('user_id', Number(userId)), 'listConversations:mine');
    if (!mine.length) return [];
    const convIds = mine.map((m) => m.conversation_id);
    const convs = this._check(await this.sb.from('conversations').select('*').in('id', convIds), 'listConversations:convs');
    const allMembers = this._check(await this.sb.from('conversation_members').select('conversation_id, user_id').in('conversation_id', convIds), 'listConversations:members');
    const out = [];
    for (const m of mine) {
      const conv = convs.find((c) => c.id === m.conversation_id);
      if (!conv) continue;
      const other = allMembers.find((x) => x.conversation_id === conv.id && x.user_id !== Number(userId));
      const lastRes = await this.sb.from('messages').select('*').eq('conversation_id', conv.id)
        .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle();
      if (lastRes.error) throw new Error(`listConversations:last: ${lastRes.error.message}`);
      let unreadQ = this.sb.from('messages').select('id', { count: 'exact', head: true })
        .eq('conversation_id', conv.id).neq('sender_id', Number(userId));
      if (m.last_read_at) unreadQ = unreadQ.gt('created_at', m.last_read_at);
      const unreadRes = await unreadQ;
      if (unreadRes.error) throw new Error(`listConversations:unread: ${unreadRes.error.message}`);
      out.push({ id: conv.id, created_at: conv.created_at, other_id: other ? other.user_id : null, last_message: lastRes.data || null, unread: unreadRes.count ?? 0 });
    }
    out.sort((a, b) => ((a.last_message?.created_at || a.created_at) < (b.last_message?.created_at || b.created_at) ? 1 : -1));
    return out;
  }
  async addMessage(convId, senderId, content) {
    return this._row(await this.sb.from('messages').insert({ conversation_id: Number(convId), sender_id: Number(senderId), content }).select().single(), 'addMessage');
  }
  async listMessages(convId, { limit = 100 } = {}) {
    const rows = this._check(await this.sb.from('messages').select('*').eq('conversation_id', Number(convId))
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit), 'listMessages');
    return rows.reverse();
  }
  async markConversationRead(convId, userId) {
    const res = await this.sb.from('conversation_members').update({ last_read_at: new Date().toISOString() })
      .match({ conversation_id: Number(convId), user_id: Number(userId) }).select('conversation_id');
    if (res.error) throw new Error(`markConversationRead: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async countUnreadMessages(userId) {
    const convs = await this.listConversations(userId);
    return convs.reduce((s, c) => s + (c.unread || 0), 0);
  }

  // ---- communities ----
  async createCommunity({ name, handle, description, creator_id }) {
    return this._row(await this.sb.from('communities').insert({ name, handle, description: description || '', creator_id: Number(creator_id) }).select().single(), 'createCommunity');
  }
  async getCommunityById(id) {
    const res = await this.sb.from('communities').select('*').eq('id', Number(id)).maybeSingle();
    if (res.error) throw new Error(`getCommunityById: ${res.error.message}`);
    return res.data || null;
  }
  async getCommunityByHandle(handle) {
    const res = await this.sb.from('communities').select('*').eq('handle', String(handle).toLowerCase()).maybeSingle();
    if (res.error) throw new Error(`getCommunityByHandle: ${res.error.message}`);
    return res.data || null;
  }
  async listCommunities() {
    const rows = this._check(await this.sb.from('communities').select('*').order('id', { ascending: false }), 'listCommunities');
    const members = await this._fetchAll('community_members', 'community_id');
    const counts = {};
    for (const m of members) counts[m.community_id] = (counts[m.community_id] || 0) + 1;
    return rows.map((c) => ({ ...c, member_count: counts[c.id] || 0 }));
  }
  async joinCommunity(id, userId) {
    const res = await this.sb.from('community_members').upsert(
      { community_id: Number(id), user_id: Number(userId) },
      { onConflict: 'community_id,user_id', ignoreDuplicates: true },
    ).select('community_id');
    if (res.error) throw new Error(`joinCommunity: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async leaveCommunity(id, userId) {
    const res = await this.sb.from('community_members').delete()
      .match({ community_id: Number(id), user_id: Number(userId) }).select('community_id');
    if (res.error) throw new Error(`leaveCommunity: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async isCommunityMember(id, userId) {
    const res = await this.sb.from('community_members').select('community_id')
      .match({ community_id: Number(id), user_id: Number(userId) }).maybeSingle();
    if (res.error) throw new Error(`isCommunityMember: ${res.error.message}`);
    return !!res.data;
  }
  async countCommunityMembers(id) {
    const res = await this.sb.from('community_members').select('community_id', { count: 'exact', head: true }).eq('community_id', Number(id));
    if (res.error) throw new Error(`countCommunityMembers: ${res.error.message}`);
    return res.count ?? 0;
  }
  async listCommunityMemberIds(id, limit = 100) {
    const rows = this._check(await this.sb.from('community_members').select('user_id')
      .eq('community_id', Number(id)).limit(limit), 'listCommunityMemberIds');
    return rows.map((r) => r.user_id);
  }
  async listCommunityPosts(communityId, { limit = 50, offset = 0 } = {}) {
    const rows = this._check(await this.sb.from('posts').select('*, author:users!posts_user_id_fkey(id, suspended)')
      .eq('community_id', Number(communityId)).lte('created_at', this._now())
      .order('created_at', { ascending: false }).range(offset, offset + limit - 1), 'listCommunityPosts');
    return rows.filter((p) => !p.author?.suspended).map(({ author, ...p }) => p);
  }

  // ---- companies (X-style organization pages, gold badge) ----
  async createCompany(data) {
    return this._row(await this.sb.from('companies').insert({
      name: data.name, handle: String(data.handle).toLowerCase(), bio: data.bio || '',
      website: data.website || '', location: data.location || '', industry: data.industry || '',
      size: data.size || null, logo: data.logo || null,
      verified: !!data.verified, verification_requested: !!data.verification_requested,
      owner_id: Number(data.owner_id),
    }).select().single(), 'createCompany');
  }
  async getCompanyById(id) {
    const res = await this.sb.from('companies').select('*').eq('id', Number(id)).maybeSingle();
    if (res.error) throw new Error(`getCompanyById: ${res.error.message}`);
    return res.data || null;
  }
  async getCompanyByHandle(handle) {
    const res = await this.sb.from('companies').select('*').eq('handle', String(handle).toLowerCase()).maybeSingle();
    if (res.error) throw new Error(`getCompanyByHandle: ${res.error.message}`);
    return res.data || null;
  }
  async getCompaniesByIds(ids) {
    if (!ids.length) return [];
    return this._check(await this.sb.from('companies').select('*').in('id', ids.map(Number)), 'getCompaniesByIds');
  }
  async listCompanies({ query = '', ownerId = null, verificationRequested = null } = {}) {
    let q = this.sb.from('companies').select('*').order('id');
    if (ownerId != null) q = q.eq('owner_id', Number(ownerId));
    if (verificationRequested != null) q = q.eq('verification_requested', !!verificationRequested);
    const qStr = String(query || '').trim();
    if (qStr) q = q.or(`name.ilike.%${qStr}%,handle.ilike.%${qStr}%`);
    const rows = this._check(await q, 'listCompanies');
    const follows = await this._fetchAll('company_follows', 'company_id');
    const counts = {};
    for (const f of follows) counts[f.company_id] = (counts[f.company_id] || 0) + 1;
    return rows.map((c) => ({ ...c, followers_count: counts[c.id] || 0 }));
  }
  async updateCompany(id, ownerId, patch) {
    const res = await this.sb.from('companies').update(patch)
      .match({ id: Number(id), owner_id: Number(ownerId) }).select().maybeSingle();
    if (res.error) throw new Error(`updateCompany: ${res.error.message}`);
    return res.data || null;
  }
  async deleteCompany(id, ownerId) {
    const res = await this.sb.from('companies').delete()
      .match({ id: Number(id), owner_id: Number(ownerId) }).select('id');
    if (res.error) throw new Error(`deleteCompany: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }
  async setCompanyVerified(id, verified) {
    return this._row(await this.sb.from('companies').update({ verified: !!verified, verification_requested: false })
      .eq('id', Number(id)).select().single(), 'setCompanyVerified');
  }
  async setCompanyVerificationRequested(id, ownerId, requested) {
    const res = await this.sb.from('companies').update({ verification_requested: !!requested })
      .match({ id: Number(id), owner_id: Number(ownerId) }).select().maybeSingle();
    if (res.error) throw new Error(`setCompanyVerificationRequested: ${res.error.message}`);
    return res.data || null;
  }
  async clearCompanyVerificationRequest(id) {
    return this._row(await this.sb.from('companies').update({ verification_requested: false })
      .eq('id', Number(id)).select().single(), 'clearCompanyVerificationRequest');
  }
  async toggleCompanyFollow(companyId, userId) {
    const existing = await this.isCompanyFollowing(companyId, userId);
    if (existing) {
      const res = await this.sb.from('company_follows').delete()
        .match({ company_id: Number(companyId), user_id: Number(userId) }).select('company_id');
      if (res.error) throw new Error(`toggleCompanyFollow: ${res.error.message}`);
      return false;
    }
    const res = await this.sb.from('company_follows').insert(
      { company_id: Number(companyId), user_id: Number(userId) },
    ).select('company_id');
    if (res.error) throw new Error(`toggleCompanyFollow: ${res.error.message}`);
    return true;
  }
  async isCompanyFollowing(companyId, userId) {
    const res = await this.sb.from('company_follows').select('company_id')
      .match({ company_id: Number(companyId), user_id: Number(userId) }).maybeSingle();
    if (res.error) throw new Error(`isCompanyFollowing: ${res.error.message}`);
    return !!res.data;
  }
  async countCompanyFollowers(companyId) {
    const res = await this.sb.from('company_follows').select('company_id', { count: 'exact', head: true }).eq('company_id', Number(companyId));
    if (res.error) throw new Error(`countCompanyFollowers: ${res.error.message}`);
    return res.count ?? 0;
  }
  async listCompanyJobs(companyId, { limit = 50, offset = 0 } = {}) {
    return this._check(await this.sb.from('jobs').select('*').eq('company_id', Number(companyId))
      .order('id', { ascending: false }).range(offset, offset + limit - 1), 'listCompanyJobs');
  }

  // ---- jobs (free to post) ----
  async createJob(data) {
    return this._row(await this.sb.from('jobs').insert(data).select().single(), 'createJob');
  }
  async listJobs({ limit = 50, offset = 0 } = {}) {
    return this._check(await this.sb.from('jobs').select('*').order('id', { ascending: false }).range(offset, offset + limit - 1), 'listJobs');
  }
  async getJobById(id) {
    const res = await this.sb.from('jobs').select('*').eq('id', Number(id)).maybeSingle();
    if (res.error) throw new Error(`getJobById: ${res.error.message}`);
    return res.data || null;
  }
  async closeJob(id) {
    return this._row(await this.sb.from('jobs').update({ is_open: false }).eq('id', Number(id)).select().single(), 'closeJob');
  }
  async deleteJob(id, userId) {
    const res = await this.sb.from('jobs').delete().match({ id: Number(id), user_id: Number(userId) }).select('id');
    if (res.error) throw new Error(`deleteJob: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }

  // ---- articles (long-form) ----
  async createArticle(data) {
    return this._row(await this.sb.from('articles').insert(data).select().single(), 'createArticle');
  }
  async listArticles({ limit = 50, offset = 0 } = {}) {
    return this._check(await this.sb.from('articles').select('*').order('id', { ascending: false }).range(offset, offset + limit - 1), 'listArticles');
  }
  async getArticleById(id) {
    const res = await this.sb.from('articles').select('*').eq('id', Number(id)).maybeSingle();
    if (res.error) throw new Error(`getArticleById: ${res.error.message}`);
    return res.data || null;
  }
  async updateArticle(id, userId, patch) {
    const res = await this.sb.from('articles').update({ ...patch, updated_at: new Date().toISOString() })
      .match({ id: Number(id), user_id: Number(userId) }).select().maybeSingle();
    if (res.error) throw new Error(`updateArticle: ${res.error.message}`);
    return res.data || null;
  }
  async deleteArticle(id, userId) {
    const res = await this.sb.from('articles').delete().match({ id: Number(id), user_id: Number(userId) }).select('id');
    if (res.error) throw new Error(`deleteArticle: ${res.error.message}`);
    return (res.data?.length ?? 0) > 0;
  }

  // ---- profile views + my analytics ----
  // One view per viewer per profile per day (enforced in code).
  async recordProfileView(profileUserId, viewerId) {
    const today = new Date().toISOString().slice(0, 10);
    const res = await this.sb.from('profile_views').select('id')
      .eq('profile_user_id', Number(profileUserId)).eq('viewer_id', Number(viewerId))
      .gte('created_at', `${today}T00:00:00.000Z`).lt('created_at', `${today}T23:59:59.999Z`).limit(1);
    if (res.error) throw new Error(`recordProfileView: ${res.error.message}`);
    if ((res.data?.length ?? 0) > 0) return false;
    const ins = await this.sb.from('profile_views').insert({ profile_user_id: Number(profileUserId), viewer_id: Number(viewerId) });
    if (ins.error) throw new Error(`recordProfileView: ${ins.error.message}`);
    return true;
  }
  async countProfileViews(userId, days = 30) {
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const res = await this.sb.from('profile_views').select('id', { count: 'exact', head: true })
      .eq('profile_user_id', Number(userId)).gte('created_at', since);
    if (res.error) throw new Error(`countProfileViews: ${res.error.message}`);
    return res.count ?? 0;
  }

  // ---- post views + per-post stats ----
  // One view per viewer per post per day (enforced in code, same pattern
  // as profile views). The author's own views are never recorded — the
  // caller checks that.
  async recordPostView(postId, viewerId) {
    const today = new Date().toISOString().slice(0, 10);
    const res = await this.sb.from('post_views').select('id')
      .eq('post_id', Number(postId)).eq('viewer_id', Number(viewerId))
      .gte('viewed_at', `${today}T00:00:00.000Z`).lt('viewed_at', `${today}T23:59:59.999Z`).limit(1);
    if (res.error) throw new Error(`recordPostView: ${res.error.message}`);
    if ((res.data?.length ?? 0) > 0) return false;
    const ins = await this.sb.from('post_views').insert({ post_id: Number(postId), viewer_id: Number(viewerId) });
    if (ins.error) throw new Error(`recordPostView: ${ins.error.message}`);
    return true;
  }
  async getPostViewCounts(postIds) {
    if (!postIds.length) return {};
    const rows = this._check(await this.sb.from('post_views').select('post_id').in('post_id', postIds), 'getPostViewCounts');
    const map = {};
    for (const r of rows) map[r.post_id] = (map[r.post_id] || 0) + 1;
    return map;
  }
  async getPostStats(postId) {
    const pid = Number(postId);
    const days = 14;
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    start.setTime(start.getTime() - (days - 1) * 86400000);
    const [views, likes, comments, reposts, quotes] = await Promise.all([
      this._fetchAll('post_views', 'viewed_at', (q) => q.eq('post_id', pid)),
      this._fetchAll('reactions', 'post_id', (q) => q.eq('post_id', pid)),
      this._fetchAll('comments', 'post_id', (q) => q.eq('post_id', pid)),
      this._fetchAll('reposts', 'post_id', (q) => q.eq('post_id', pid)),
      this._fetchAll('posts', 'id', (q) => q.eq('quote_id', pid)),
    ]);
    const daily = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10);
      daily.push({ date: d, views: views.filter((v) => String(v.viewed_at).slice(0, 10) === d).length });
    }
    return {
      views: views.length, likes: likes.length, comments: comments.length,
      reposts: reposts.length, quotes: quotes.length, daily,
    };
  }
  async myAnalytics(userId) {
    const uid = Number(userId);
    const days = 14;
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    start.setTime(start.getTime() - (days - 1) * 86400000);
    const startISO = start.toISOString();
    const since30 = new Date(Date.now() - 30 * 86400000).toISOString();
    const myPostRows = this._check(await this.sb.from('posts').select('id').eq('user_id', uid), 'myAnalytics:posts');
    const myPostIds = myPostRows.map((p) => p.id);
    const [reactions, comments, follows, views] = await Promise.all([
      myPostIds.length
        ? this._fetchAll('reactions', 'post_id, created_at', (q) => q.in('post_id', myPostIds).gte('created_at', startISO))
        : Promise.resolve([]),
      myPostIds.length
        ? this._fetchAll('comments', 'post_id, created_at', (q) => q.in('post_id', myPostIds).gte('created_at', startISO))
        : Promise.resolve([]),
      this._fetchAll('follows', 'follower_id, following_id, created_at', (q) => q.eq('following_id', uid).gte('created_at', startISO)),
      this._fetchAll('profile_views', 'created_at', (q) => q.eq('profile_user_id', uid).gte('created_at', startISO)),
    ]);
    const [followersTotal, followingTotal, postsTotal, views30d] = await Promise.all([
      this.countFollowers(uid),
      this.countFollowing(uid),
      this.countUserPosts(uid),
      this.countProfileViews(uid, 30),
    ]);
    const likes30d = myPostIds.length
      ? (await this._fetchAll('reactions', 'post_id', (q) => q.in('post_id', myPostIds).gte('created_at', since30))).length
      : 0;
    const comments30d = myPostIds.length
      ? (await this._fetchAll('comments', 'post_id', (q) => q.in('post_id', myPostIds).gte('created_at', since30))).length
      : 0;
    const myPostSet = new Set(myPostIds);
    const daily = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10);
      const onDay = (iso) => String(iso).slice(0, 10) === d;
      daily.push({
        date: d,
        profileViews: views.filter((v) => onDay(v.created_at)).length,
        likes: reactions.filter((r) => myPostSet.has(r.post_id) && onDay(r.created_at)).length,
        comments: comments.filter((c) => myPostSet.has(c.post_id) && onDay(c.created_at)).length,
        newFollowers: follows.filter((f) => onDay(f.created_at)).length,
      });
    }
    return {
      followers: followersTotal, following: followingTotal, posts: postsTotal,
      profileViews30d: views30d, likesReceived30d: likes30d, commentsReceived30d: comments30d,
      daily,
    };
  }

  // ---- explore: most-reacted/commented visible posts ----
  async listPopularPosts(limit = 10) {
    const rows = this._check(await this.sb.from('posts').select('*, author:users!posts_user_id_fkey(id, suspended)')
      .lte('created_at', this._now()).order('created_at', { ascending: false }).limit(200), 'listPopularPosts');
    const posts = rows.filter((p) => !p.author?.suspended && !isStoryPost(p)).map(({ author, ...p }) => p);
    if (!posts.length) return [];
    const ids = posts.map((p) => p.id);
    const [rc, cc] = await Promise.all([this.countReactionsBulk(ids), this.countCommentsBulk(ids)]);
    const score = (p) => Object.values(rc[p.id] || {}).reduce((s, n) => s + n, 0) + (cc[p.id] || 0);
    return posts.sort((a, b) => score(b) - score(a) || (a.created_at < b.created_at ? 1 : -1)).slice(0, limit);
  }
}
