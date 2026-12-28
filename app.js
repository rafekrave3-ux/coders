// Coders (كودرز) — standalone Express app.
//
// REST port of the artifact's 42 actions (kwdrz-2), same request/response
// shapes and validation rules, rebuilt from the spec — not a copy of the
// artifact build. Runs as one serverless function on Vercel (api/index.js)
// or standalone with `npm start` (server.js).
//
// Auth: stateless HMAC tokens (Mirsal pattern), `Authorization: Bearer`.
// Passwords: scrypt hashes. Images: base64 data URIs (client compresses
// before upload, like Mirsal), stored in the DB — no object storage needed.
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, STORY_LANG, isStoryPost, publicUser as basePublicUser, privateUser as basePrivateUser, publicCompany, userRole, ROLES, INVITE_CODE_RE, normalizePhotoVisibility, photoVisibilityMap } from './lib/db.js';
import { hashPassword, checkPassword, isLegacyHash, issueToken, verifyToken, getSecret, issue2faChallenge, verify2faChallenge, encryptTotpSecret, decryptTotpSecret } from './lib/auth.js';
import { generateTotpSecret, verifyTotpStep, generateBackupCodes, normalizeBackupCode, hashBackupCode } from './lib/totp.js';
import { seedIfEmpty } from './lib/seed.js';
import {
  getGoogleConfig, getRedirectUri, createState, verifyState, parseStateNonce,
  buildAuthUrl, exchangeCodeForTokens, verifyIdToken,
} from './lib/google.js';
import { MASCOT_PNG_B64, MASCOT_PNG_MIME } from './lib/mascot-png.js';
import { PWA_ICON_MIME, ICON_192_B64, ICON_512_B64, ICON_512_MASKABLE_B64, ICON_180_B64 } from './lib/pwa-icons.js';
import { GIF_PACK, GIF_PACK_MIME } from './lib/gif-pack.js';
import { PET_PACK, PET_PACK_MIME } from './lib/pet-pack.js';
import { PETS_ENABLED, PET_TYPES, PET_FEED_OTHER_COOLDOWN_MS, PET_OWN_ACTION_COOLDOWN_MS, decayPet, publicPet, feedDelta, playDelta, levelForXp } from './lib/pets.js';
import { explainCode, geminiConfigured, chatWithKoby } from './lib/gemini.js';
import { sendPasswordResetEmail, sendPasswordChangeCodeEmail, sendReminderEmail, mailConfigured } from './lib/mail.js';
import { vapidConfig, pushConfigured, validateSubscription, sendPushToAll } from './lib/push.js';
import { paymobConfig, createPaymobCheckout, verifyPaymobWebhook } from './lib/paymob.js';
import { fawaterkConfig, createFawaterkCheckout, getFawaterkInvoice, verifyFawaterkWebhook } from './lib/fawaterk.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SECRET = getSecret();
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'rafekrave3@gmail.com').toLowerCase();
const db = createDb();

// ---- photo privacy: signed URLs + user-shape wrappers ----
// An <img> tag carries no auth header, so a non-public photo the viewer
// may open is served through a signed URL: the token in the URL is that
// viewer's credential for that one photo. It binds (kind, owner, viewer,
// audience) with a 24h expiry; changing the audience invalidates every
// token issued under the old one. Public photos need no token.
const PHOTO_TOKEN_TTL_MS = 24 * 3600 * 1000;
function photoToken(kind, ownerId, viewerId, audience) {
  const exp = Math.floor((Date.now() + PHOTO_TOKEN_TTL_MS) / 1000);
  const sig = crypto.createHmac('sha256', SECRET).update(`photo:${kind}:${ownerId}:${viewerId}:${audience}:${exp}`).digest('hex').slice(0, 32);
  return `${viewerId}.${exp}.${sig}`;
}
function verifyPhotoToken(kind, ownerId, audience, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return false;
  const [viewerId, exp, sig] = parts;
  if (!/^\d+$/.test(viewerId) || !/^\d+$/.test(exp)) return false;
  if (Number(exp) * 1000 < Date.now()) return false;
  const want = crypto.createHmac('sha256', SECRET).update(`photo:${kind}:${ownerId}:${viewerId}:${audience}:${exp}`).digest('hex').slice(0, 32);
  if (sig.length !== want.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want)); } catch { return false; }
}
// Display tokens: the same shape as the open token, but they expire
// after 60 seconds and are minted for viewers who may SEE a photo but
// not open it. The image URL in the page therefore stops working
// almost immediately — there is no stable direct link to share, copy,
// or download. (A screenshot of a visible photo can never be blocked;
// that is out of scope by design.)
const PHOTO_DISPLAY_TTL_MS = 60 * 1000;
function displayPhotoToken(kind, ownerId, viewerId, audience) {
  const exp = Math.floor((Date.now() + PHOTO_DISPLAY_TTL_MS) / 1000);
  const sig = crypto.createHmac('sha256', SECRET).update(`photodisplay:${kind}:${ownerId}:${viewerId}:${audience}:${exp}`).digest('hex').slice(0, 32);
  return `${viewerId}.${exp}.${sig}`;
}
function verifyDisplayPhotoToken(kind, ownerId, audience, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return false;
  const [viewerId, exp, sig] = parts;
  if (!/^\d+$/.test(viewerId) || !/^\d+$/.test(exp)) return false;
  if (Number(exp) * 1000 < Date.now()) return false;
  const want = crypto.createHmac('sha256', SECRET).update(`photodisplay:${kind}:${ownerId}:${viewerId}:${audience}:${exp}`).digest('hex').slice(0, 32);
  if (sig.length !== want.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want)); } catch { return false; }
}
function signPhotoUrls(u, viewerId) {
  if (!u) return u;
  // Guests get viewer id 0: they can never be "allowed" for a non-public
  // photo, but they still see it through a short-lived display token.
  const vid = viewerId == null ? 0 : viewerId;
  if (u.avatar && u.avatar_visibility && u.avatar_visibility !== 'public') {
    u.avatar = u.avatar + '&k=' + (u.avatar_visible === false
      ? displayPhotoToken('avatar', u.id, vid, u.avatar_visibility)
      : photoToken('avatar', u.id, vid, u.avatar_visibility));
  }
  if (u.cover && u.cover_visibility && u.cover_visibility !== 'public') {
    u.cover = u.cover + '&k=' + (u.cover_visible === false
      ? displayPhotoToken('cover', u.id, vid, u.cover_visibility)
      : photoToken('cover', u.id, vid, u.cover_visibility));
  }
  return u;
}
// The base helpers always include the photo URL (photos stay visible to
// everyone); these wrappers sign non-public URLs — a 24h open token for
// viewers who may open the photo, a 60s display token for viewers who
// may only see it — so every publicUser/privateUser call site gets
// signed URLs without touching each one.
function publicUser(u, viewerId = null, visMap = null) {
  return signPhotoUrls(basePublicUser(u, viewerId, visMap), viewerId);
}
function privateUser(u) {
  return signPhotoUrls(basePrivateUser(u), u ? u.id : null);
}
// The image endpoints serve <img> tags (no auth header), so a viewer
// proves access either with a signed URL token or — for fetch requests
// only — with their session, and only for their own photos. Anyone else
// still needs the token, minted when the server rendered the user object
// for them: an open token (24h) for viewers who may open the photo, a
// display token (60s) for viewers who may only see it. A bare URL with
// no token — or an expired/tampered one — still gets 403.
function photoAllowed(user, viewer, token, kind) {
  const setting = normalizePhotoVisibility(kind === 'avatar' ? user.avatar_visibility : user.cover_visibility);
  if (setting === 'public') return true;
  if (viewer && Number(viewer.id) === Number(user.id)) return true;
  return !!token && (verifyPhotoToken(kind, user.id, setting, token) || verifyDisplayPhotoToken(kind, user.id, setting, token));
}

// ---- constants (from the artifact spec) ----
export const REACTION_KINDS = ['like', 'love', 'laugh', 'wow', 'sad', 'care', 'angry'];
export const REPLY_POLICIES = ['everyone', 'following', 'followers_and_following', 'mentioned', 'verified'];
export const LINK_PLATFORMS = ['github', 'x', 'linkedin', 'youtube', 'instagram', 'facebook', 'telegram', 'whatsapp', 'email', 'website'];
export const INTERESTS = {
  programming: ['web', 'mobile', 'backend', 'ai', 'games', 'security', 'devops', 'open-source'],
  design: ['ui-ux', 'graphic', 'branding', 'motion', '3d'],
  photography: ['photography', 'videography', 'photo-editing'],
};
export const ALL_INTERESTS = Object.values(INTERESTS).flat();
export const VERIFY_MIN_FOLLOWERS = 100;
export const VERIFY_MIN_POSTS = 10;
export const VERIFY_MIN_ACCOUNT_AGE_DAYS = 30;
const HANDLE_RE = /^[a-z0-9_]{3,24}$/;
const USERNAME_CHANGE_MS = 30 * 24 * 60 * 60 * 1000; // a username can change at most once per 30 days
const COMMUNITY_HANDLE_RE = /^[a-z0-9_]{3,24}$/;
const COMPANY_HANDLE_RE = /^[a-z0-9_]{3,24}$/;
const COMPANY_SIZES = ['1-10', '11-50', '51-200', '201-1000', '1000+'];
const JOB_TYPES = ['full-time', 'part-time', 'remote', 'freelance'];
const NOTIFICATION_TYPES = ['like', 'reaction', 'comment', 'reply', 'follow', 'mention', 'quote', 'admin_report', 'admin_verification', 'admin_company_verification', 'pet_feed', 'admin_ad_request'];
// Admin-targeted notification types (alerts for admins/moderators).
const ADMIN_NOTIFICATION_TYPES = ['admin_report', 'admin_verification', 'admin_company_verification', 'admin_ad_request'];
const GMAIL_RE = /^[^\s@]+@gmail\.com$/i;
// The platform's own official account signs in with its @coders.local
// email (seed accounts have no Gmail). It still needs a password set
// from the admin panel — see the guard in /api/auth/signin.
const OFFICIAL_EMAIL = 'team@coders.local';
const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // after client-side compression
// Canonical public URL — invite links always point here (not at the
// vercel.app deployment URL), so shared links stay stable.
const SITE_URL = 'https://codersapp.site';
// Invite attribution: resolve a code to its inviter, or null. An unknown
// or malformed code is never an error — signup just proceeds unattributed.
async function resolveInvite(code) {
  if (!code || !INVITE_CODE_RE.test(String(code))) return null;
  return db.getUserByInviteCode(String(code));
}

const app = express();
// Security (audit H3): behind Vercel, req.ip must be the real client IP
// from X-Forwarded-For — one trusted hop (the Vercel edge).
app.set('trust proxy', 1);
app.use(express.json({ limit: '12mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Framing + CSP (audit medium): the app has inline scripts/styles, so
  // 'unsafe-inline' stays for now — documented, not ideal.
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob: https:; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; media-src 'self' data: blob:");
  next();
});

// ---- rate limit (Mirsal pattern: 200 req / 60 s per IP on /api) ----
// RATE_LIMIT_MAX is an env knob for tests (the suite makes hundreds of
// calls in a minute); production keeps the 200 default.
const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX) || 200;
const hits = new Map();
app.use('/api', (req, res, next) => {
  const now = Date.now();
  const arr = (hits.get(req.ip) || []).filter((t) => now - t < 60_000);
  arr.push(now); hits.set(req.ip, arr);
  if (arr.length > RATE_LIMIT_MAX) return res.status(429).json({ error: 'too many requests, try again in a minute' });
  next();
});

// ---- helpers ----
function bad(res, status, error, extra) { return res.status(status).json(extra ? { error, ...extra } : { error }); }
function dataUriSizeBytes(uri) {
  const m = /^data:([^;]+);base64,(.+)$/.exec(uri || '');
  if (!m) return -1;
  return Math.floor((m[2].length * 3) / 4);
}
// Security (audit H1): only raster formats. SVG is rejected everywhere —
// an SVG with <script> executes when its URL is opened directly in a
// browser (stored XSS), and avatars/covers/post images never need it
// (the client canvas emits JPEG).
const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
function validImageDataUri(uri, maxBytes = MAX_IMAGE_BYTES) {
  if (typeof uri !== 'string') return false;
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(uri);
  if (!m) return false;
  if (!ALLOWED_IMAGE_MIMES.includes(m[1].toLowerCase())) return false;
  return dataUriSizeBytes(uri) <= maxBytes && dataUriSizeBytes(uri) > 0;
}
const MAX_VIDEO_BYTES = 8 * 1024 * 1024;
function validVideoDataUri(uri) {
  if (typeof uri !== 'string') return false;
  const m = /^data:(video\/(mp4|webm|quicktime));base64,([A-Za-z0-9+/=]+)$/.exec(uri);
  return !!m && dataUriSizeBytes(uri) > 0 && dataUriSizeBytes(uri) <= MAX_VIDEO_BYTES;
}
// Security (audit H6): the session token lives in an HttpOnly cookie for
// the web client (Bearer stays for API clients such as the admin panel).
// Cookies are same-origin here, so no explicit credentials mode is needed.
const SESSION_COOKIE = 'coders_token';
function readSessionCookie(req) {
  const raw = req.get('cookie') || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === SESSION_COOKIE) return decodeURIComponent(v.join('=') || '');
  }
  return '';
}
function sessionCookieHeader(token) {
  // Secure only in production (local dev + tests run over plain http).
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${30 * 24 * 3600}${secure}`;
}
function clearSessionCookieHeader() {
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}
function setSessionCookie(res, token) { res.setHeader('Set-Cookie', sessionCookieHeader(token)); }
// Security (audit H2): a token is only valid while its version matches
// the user's current session_version (rows created before the migration
// have no column yet — treated as version 0).
function sessionVersionOf(user) { return Number(user.session_version) || 0; }
function readSessionToken(req) {
  const bearer = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  return bearer || readSessionCookie(req);
}
// Security (audit H5): acting on another admin is owner-only.
function isOwner(user) { return String(user.email || '').toLowerCase() === ADMIN_EMAIL; }
function requireOwnerForAdminTarget(req, res, target) {
  if ((target.is_admin || userRole(target) === 'admin') && !isOwner(req.user)) {
    return bad(res, 403, 'only the platform owner can change another admin');
  }
  return null;
}
// URL safety (audit medium): profile/company links must be http(s) only.
function isSafeHttpUrl(value) {
  try {
    const u = new URL(String(value));
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch { return false; }
}

async function requireAuth(req, res, next) {
  try {
    const parsed = verifyToken(readSessionToken(req), SECRET);
    if (!parsed) return bad(res, 401, 'sign in required');
    const user = await db.getUserById(parsed.userId);
    if (!user) return bad(res, 401, 'sign in required');
    if (parsed.ver !== sessionVersionOf(user)) return bad(res, 401, 'sign in required');
    if (user.suspended) return bad(res, 403, 'this account is suspended');
    req.user = user;
    // Presence for reminder emails: refresh last_seen_at at most hourly,
    // fire-and-forget so it never slows or breaks the request. Before the
    // migration runs the column is missing — the failure is swallowed.
    try {
      const seen = user.last_seen_at ? Date.parse(user.last_seen_at) : 0;
      if (!seen || Date.now() - seen > 3600000) {
        const nowIso = new Date().toISOString();
        user.last_seen_at = nowIso;
        db.updateUser(user.id, { last_seen_at: nowIso }).catch(() => {});
      }
    } catch { /* presence is best-effort */ }
    next();
  } catch (e) { console.error(e); bad(res, 500, 'auth failed'); }
}
function requireAdmin(req, res, next) {
  if (!req.user.is_admin) return bad(res, 403, 'admin only');
  next();
}
// Moderators may do content moderation (reports, posts, overview stats)
// but not user management, verifications, analytics or the audit log.
function requireModerator(req, res, next) {
  if (userRole(req.user) === 'user') return bad(res, 403, 'admin or moderator only');
  next();
}
// Admin audit log: fire-and-forget — a logging failure must never break
// the admin action itself.
function audit(req, action, targetType, targetId, details) {
  db.logAdminAction({
    admin_id: req.user.id, action, target_type: targetType || null,
    target_id: targetId == null ? null : targetId,
    details: details ? JSON.stringify(details) : null,
  }).catch((e) => console.error('[audit]', e.message));
}
const optionalAuth = async (req, res, next) => {
  const parsed = verifyToken(readSessionToken(req), SECRET);
  if (parsed) {
    const user = await db.getUserById(parsed.userId);
    if (user && !user.suspended && parsed.ver === sessionVersionOf(user)) req.user = user;
  }
  next();
};


// ---- onboarding gate (audit D3) ----
// Fresh accounts (onboarded=false) must finish the 6-step wizard before
// using the platform. The wizard itself only needs: signin, session,
// check-handle, onboarding/complete, preferences, suggestions —
// everything else rejects signed-in-but-not-onboarded users with 403.
// Public (anonymous) reads stay open; only signed-in users are gated.
function requireOnboarded(req, res, next) {
  if (!req.user.onboarded) return bad(res, 403, 'complete onboarding first');
  next();
}
function requireOnboardedOrGuest(req, res, next) {
  if (req.user && !req.user.onboarded) return bad(res, 403, 'complete onboarding first');
  next();
}

// ---- reply policy (server-side enforcement, same rules as the artifact) ----
// ctx (optional) carries pre-fetched follow sets so the feed can check
// every post without a DB round trip per post. Without it, the same rules
// fall back to per-post queries (single-post callers like the comment
// endpoint). NOTE the semantics, verified by the test suite: 'following'
// means the AUTHOR follows the viewer; 'followers_and_following' means
// the author follows the viewer, OR the viewer follows someone the author
// follows.
export async function canReplyToPost(post, viewer, ctx) {
  if (!viewer) return false;
  if (viewer.id === post.user_id) return true;
  switch (post.reply_policy || 'everyone') {
    case 'everyone': return true;
    case 'following': {
      const af = ctx?.authorFollowing?.get(post.user_id);
      if (af) return af.has(viewer.id);
      return db.isFollowing(post.user_id, viewer.id);
    }
    case 'followers_and_following': {
      // author follows the viewer, OR the viewer follows someone the author follows
      const af = ctx?.authorFollowing?.get(post.user_id);
      if (af && ctx?.viewerFollowing) {
        if (af.has(viewer.id)) return true;
        for (const id of af) if (ctx.viewerFollowing.has(id)) return true;
        return false;
      }
      if (await db.isFollowing(post.user_id, viewer.id)) return true;
      const authorFollowing = await db.getFollowingIds(post.user_id);
      const viewerFollowing = new Set(await db.getFollowingIds(viewer.id));
      return authorFollowing.some((id) => viewerFollowing.has(id));
    }
    case 'mentioned': return (post.content || '').includes(`@${viewer.handle}`);
    case 'verified': return !!viewer.verified;
    default: return true;
  }
}

// ---- verification progress (info only — verification itself is
// free and granted by the admin after a request; nothing auto-verifies) ----
export async function verificationProgress(userId) {
  const user = await db.getUserById(userId);
  const followers = await db.countFollowers(userId);
  const posts = await db.countUserPosts(userId);
  const ageDays = Math.floor((Date.now() - new Date(user.created_at).getTime()) / 86400000);
  const unmet = [];
  if (followers < VERIFY_MIN_FOLLOWERS) unmet.push(`followers:${followers}/${VERIFY_MIN_FOLLOWERS}`);
  if (posts < VERIFY_MIN_POSTS) unmet.push(`posts:${posts}/${VERIFY_MIN_POSTS}`);
  if (ageDays < VERIFY_MIN_ACCOUNT_AGE_DAYS) unmet.push(`account_age:${ageDays}/${VERIFY_MIN_ACCOUNT_AGE_DAYS}d`);
  return { followers, posts, ageDays, met: unmet.length === 0, unmet };
}

// ---- notifications (fire-and-forget: they must never fail the action) ----
const MENTION_RE = /@([a-z0-9_]{3,24})/g;
async function notifyUser(userId, actorId, type, extra = {}) {
  if (!userId || !actorId || Number(userId) === Number(actorId)) return;
  if (!NOTIFICATION_TYPES.includes(type)) return;
  try {
    await db.createNotification({
      user_id: Number(userId), actor_id: Number(actorId), type,
      post_id: extra.postId ?? null, comment_id: extra.commentId ?? null,
      target_id: extra.targetId ?? null,
    });
  } catch (e) { console.error('[notify] failed:', e.message); }
}
// Notify every holder of the given roles (admins, or admins + moderators
// for reports). Fire-and-forget: a failure must never break the action.
async function notifyAdmins(type, actorId, roles, extra = {}) {
  if (!ADMIN_NOTIFICATION_TYPES.includes(type)) return;
  try {
    const ids = await db.listUserIdsByRoles(roles);
    for (const id of ids) await notifyUser(id, actorId, type, extra);
  } catch (e) { console.error('[notify-admin] failed:', e.message); }
}
// @mentions in a post/comment body: notify each mentioned user once.
// skipUserIds already holds everyone notified for this same action
// (author / parent author), so nobody gets two notifications for it.
async function notifyMentions(text, actorId, extra = {}, skipUserIds = new Set()) {
  const handles = [...new Set([...String(text || '').matchAll(MENTION_RE)].map((m) => m[1]))];
  for (const h of handles) {
    try {
      // Mentions resolve through the handle history too, so @oldhandle
      // still reaches the user after a username change.
      const u = await db.resolveHandle(h);
      if (!u || u.id === actorId || skipUserIds.has(u.id)) continue;
      skipUserIds.add(u.id);
      await db.createNotification({
        user_id: u.id, actor_id: actorId, type: 'mention',
        post_id: extra.postId ?? null, comment_id: extra.commentId ?? null,
      });
    } catch (e) { console.error('[notify] mention failed:', e.message); }
  }
}

// ---- feed composition (bulk fetches, few queries per feed load) ----
// viewer is the full user row (req.user, already loaded by the auth
// middleware) or null for guests — the feed used to re-fetch that same
// user once PER POST (db.getUserById inside the per-post map), plus one
// follow query per restricted post. Everything the reply-policy checks
// need is now fetched once, in the same parallel wave as the bulk
// queries, so a feed load costs 3 sequential waves (auth -> listFeed ->
// bulk wave) no matter how many posts it returns.
async function enrichPosts(posts, viewer) {
  const viewerId = viewer ? viewer.id : null;
  const ids = posts.map((p) => p.id);
  const authorIds = [...new Set(posts.map((p) => p.user_id))];
  const policies = new Set(posts.map((p) => p.reply_policy || 'everyone'));
  // 'following' and 'followers_and_following' both need the authors'
  // following sets; only 'followers_and_following' also needs the
  // viewer's. Fetch each at most once, and only when a post needs it.
  const followAuthors = (policies.has('following') || policies.has('followers_and_following'))
    ? [...new Set(posts.filter((p) => (p.reply_policy || 'everyone') === 'following' || (p.reply_policy || 'everyone') === 'followers_and_following').map((p) => p.user_id))]
    : [];
  const needsViewerFollowing = viewerId && policies.has('followers_and_following');
  const [
    authors, images, options, voteCounts, myVotes,
    reactionCounts, myReactions, commentCounts, repostCounts, myReposts, myBookmarks,
    viewerFollowing, authorFollowing, viewCounts, petRows, verifiedLikes,
  ] = await Promise.all([
    db.getUsersByIds(authorIds),
    db.listPostImagesBulk(ids),
    db.listPollOptionsBulk(ids),
    db.countPollVotesBulk(ids),
    viewerId ? db.getPollVotesBulk(ids, viewerId) : Promise.resolve({}),
    db.countReactionsBulk(ids),
    viewerId ? db.getReactionsBulk(ids, viewerId) : Promise.resolve({}),
    db.countCommentsBulk(ids),
    db.countRepostsBulk(ids),
    viewerId ? db.getRepostsBulk(ids, viewerId) : Promise.resolve(new Set()),
    viewerId ? db.getBookmarksBulk(ids, viewerId) : Promise.resolve(new Set()),
    needsViewerFollowing ? db.getFollowingIds(viewerId).then((arr) => new Set(arr)) : Promise.resolve(null),
    followAuthors.length ? db.getFollowingIdsBulk(followAuthors) : Promise.resolve(null),
    db.getPostViewCounts(ids),
    // Pets switch off: don't even fetch pet
    // rows, so the feed carries no author.pet and no badge can render.
    PETS_ENABLED ? db.getPetsByUserIds(authorIds) : Promise.resolve([]),
    // Verified perk: shiny-like count per post (one bulk query).
    db.countVerifiedLikesBulk(ids),
  ]);
  const replyCtx = (viewerFollowing || authorFollowing) ? { viewerFollowing, authorFollowing } : null;
  // Quotes: one level deep only. Fetch the quoted posts (bulk), then
  // their authors + images, and attach a shallow copy (quote: null —
  // never nested). A quoted post that no longer exists leaves quote null.
  const quoteIds = [...new Set(posts.map((p) => p.quote_id).filter(Boolean))];
  const quoteMap = new Map();
  let qAuthors = [], qPosts = [], qImages = {};
  if (quoteIds.length) {
    qPosts = await db.getPostsByIds(quoteIds);
    const qAuthorIds = [...new Set(qPosts.map((p) => p.user_id))];
    [qAuthors, qImages] = await Promise.all([
      db.getUsersByIds(qAuthorIds),
      db.listPostImagesBulk(quoteIds),
    ]);
  }
  // Photo privacy for every author in this batch (posts + quotes): one
  // bulk follow lookup, then each author renders with their flags.
  const visMap = await photoVisibilityMap(db, viewerId, authors.concat(qAuthors));
  const authorMap = new Map(authors.map((a) => [a.id, publicUser(a, viewerId, visMap)]));
  // Pets: the author's pet type rides on the author object so the feed
  // can draw the pet badge next to the avatar (avatarHtml in the client).
  for (const pr of (petRows || [])) {
    const a = authorMap.get(Number(pr.user_id));
    // A hidden pet gets no avatar badge for anyone but its owner.
    if (a && (!pr.hidden || Number(pr.user_id) === Number(viewerId))) a.pet = { type: pr.pet_type };
  }
  if (quoteIds.length) {
    const qAuthorMap = new Map(qAuthors.map((a) => [a.id, publicUser(a, viewerId, visMap)]));
    for (const qp of qPosts) {
      quoteMap.set(qp.id, {
        ...qp,
        author: qAuthorMap.get(qp.user_id) || null,
        images: (qImages[qp.id] || []).map((im) => im.id),
        quote: null,
      });
    }
  }
  return Promise.all(posts.map(async (p) => {
    const opts = (options[p.id] || []).map((o) => {
      const votes = (voteCounts[p.id] || {})[o.id] || 0;
      return { ...o, votes };
    });
    const totalVotes = opts.reduce((s, o) => s + o.votes, 0);
    const counts = reactionCounts[p.id] || {};
    return {
      ...p,
      author: authorMap.get(p.user_id) || null,
      images: (images[p.id] || []).filter((im)=>!String(im.image||'').startsWith('data:video/')).map((im) => im.id),
      videos: (images[p.id] || []).filter((im)=>String(im.image||'').startsWith('data:video/')).map((im) => im.id),
      pollOptions: opts.map((o) => ({ ...o, percent: totalVotes ? Math.round((o.votes / totalVotes) * 100) : 0 })),
      myVote: myVotes[p.id] ?? null,
      totalVotes,
      reactions: Object.fromEntries(REACTION_KINDS.map((k) => [k, counts[k] || 0])),
      verifiedLikes: verifiedLikes[p.id] || 0,
      pinned_comment_id: p.pinned_comment_id ?? null,
      canPinComment: !!(viewer && viewer.verified && Number(viewer.id) === Number(p.user_id)),
      myReaction: myReactions[p.id] ?? null,
      commentsCount: commentCounts[p.id] || 0,
      repostsCount: repostCounts[p.id] || 0,
      views: viewCounts[p.id] || 0,
      reposted: myReposts.has(p.id),
      bookmarked: myBookmarks.has(p.id),
      quote: p.quote_id ? (quoteMap.get(p.quote_id) || null) : null,
      canReply: viewerId ? await canReplyToPost(p, viewer, replyCtx) : false,
    };
  }));
}

// ---- API ----
app.get('/api/health', (req, res) => res.json({ ok: true, db: db.kind, now: new Date().toISOString() }));

// ---- auth ----
async function createNewUser({ name, email, authProvider, invitedBy = null }) {
  // New account: handle derived from the email prefix, made unique.
  const base = email.split('@')[0].replace(/[^a-z0-9_]/g, '_').slice(0, 20) || 'user';
  let handle = base.length >= 3 ? base : `${base}01`;
  let n = 1;
  while (await db.resolveHandle(handle)) { n += 1; handle = `${base}${n}`.slice(0, 24); }
  // Security (audit medium): only the platform owner's email
  // auto-promotes. The old "first human becomes admin" rule is gone —
  // on a fresh deploy nobody is admin until the owner signs in.
  const isAdmin = email === ADMIN_EMAIL;
  return db.createUser({
    name: String(name).trim(), handle, email,
    auth_provider: authProvider, password_hash: null,
    bio: '', location: '', website: '', avatar: null, cover: null,
    verified: false, is_admin: isAdmin, role: isAdmin ? 'admin' : 'user',
    suspended: false, onboarded: false, discoverable_by_email: true,
    two_factor_secret: null, two_factor_enabled: false,
    session_version: 0, two_factor_last_step: null,
    invited_by: invitedBy || null,
  });
}

// ---- sign-in brute-force guard (audit H3) ----
// 10 failed attempts per 15 min per (IP + email), then 429. In-memory,
// so best-effort on serverless (each instance tracks its own) — the
// same documented limitation as the old per-challenge guard.
const SIGNIN_MAX_ATTEMPTS = 10;
const SIGNIN_WINDOW_MS = 15 * 60 * 1000;
const signinAttempts = new Map(); // key ip|email -> { count, firstAt }
function signinAttemptKey(req, email) { return `${req.ip}|${email}`; }
function signinLocked(req, email) {
  const entry = signinAttempts.get(signinAttemptKey(req, email));
  if (!entry) return false;
  if (Date.now() - entry.firstAt > SIGNIN_WINDOW_MS) { signinAttempts.delete(signinAttemptKey(req, email)); return false; }
  return entry.count >= SIGNIN_MAX_ATTEMPTS;
}
function signinRecordFailure(req, email) {
  const key = signinAttemptKey(req, email);
  const now = Date.now();
  const entry = signinAttempts.get(key);
  if (!entry || now - entry.firstAt > SIGNIN_WINDOW_MS) { signinAttempts.set(key, { count: 1, firstAt: now }); return; }
  entry.count += 1;
}
function signinReset(req, email) { signinAttempts.delete(signinAttemptKey(req, email)); }
// One generic message for every login failure (audit medium): unknown
// email, wrong password and Google-only accounts all look identical,
// so the endpoint cannot be used to enumerate accounts.
const LOGIN_FAILED = 'email or password is incorrect';

app.post('/api/auth/signin', async (req, res) => {
  try {
    const { email, provider = 'email', password, mode, invite } = req.body || {};
    if (!email || (!GMAIL_RE.test(String(email)) && String(email).toLowerCase() !== OFFICIAL_EMAIL)) return bad(res, 400, 'a Gmail address is required');
    const cleanEmail = String(email).toLowerCase();
    const cleanProvider = provider === 'google' ? 'google' : 'email';
    // Security (audit C1): the legacy no-mode branch is gone. Every
    // sign-in must carry mode=login or mode=signup; a bare request is
    // rejected, so a Google-only account can never be entered with
    // just an email + any name, and nobody can rename a victim.
    if (mode !== 'login' && mode !== 'signup') return bad(res, 400, 'mode is required (login or signup)');
    let user = await db.getUserByEmail(cleanEmail);
    // The official @coders account has no password by default (seed):
    // it must never sign in password-less — the owner sets one from the
    // admin panel first (Users -> @coders -> reset password).
    if (user && cleanEmail === OFFICIAL_EMAIL && !user.password_hash) return bad(res, 400, 'the official @coders account needs a password — set one from the admin panel first');
    // The login and signup pages are separate screens now:
    // - mode "login": the account must already exist — a mistyped email
    //   must NOT silently register a new account.
    // - mode "signup": creates the account from the email alone; the
    //   name, username and password come from the onboarding wizard,
    //   one step at a time.
    if (mode === 'login') {
      if (signinLocked(req, cleanEmail)) return bad(res, 429, 'too many sign-in attempts, try again later');
      if (!user) { signinRecordFailure(req, cleanEmail); return bad(res, 401, LOGIN_FAILED); }
      if (user.suspended) return bad(res, 403, 'this account is suspended');
      if (user.password_hash) {
        if (!password || !checkPassword(String(password), user.password_hash)) {
          signinRecordFailure(req, cleanEmail);
          return bad(res, 401, LOGIN_FAILED);
        }
        // Legacy unsalted SHA-256 hash: upgrade to scrypt now that the
        // password has proven correct (audit medium).
        if (isLegacyHash(user.password_hash)) {
          user = await db.updateUser(user.id, { password_hash: hashPassword(String(password)) });
        }
      } else if (user.auth_provider === 'google') {
        // Google accounts have no password: email+password must never
        // sign them in — only the Google button can.
        signinRecordFailure(req, cleanEmail);
        return bad(res, 401, LOGIN_FAILED);
      }
      // Email account whose wizard never set a password yet: let it in —
      // the wizard (step 2) sets the password.
      signinReset(req, cleanEmail);
    } else if (mode === 'signup') {
      // Invite attribution: a valid code credits the inviter; an unknown
      // code is ignored silently so a bad link never blocks signup.
      const inviter = await resolveInvite(invite);
      if (user) {
        if (user.suspended) return bad(res, 403, 'this account is suspended');
        // Already registered (has a password or finished onboarding):
        // point at the login page instead of silently signing in.
        if (user.password_hash || user.onboarded) return bad(res, 409, 'email already registered');
        // Half-registered (wizard abandoned before a password was set):
        // let it back in to finish the steps — and attach the invite if
        // the account has none yet (never to oneself).
        if (inviter && !user.invited_by && inviter.id !== user.id) user = await db.updateUser(user.id, { invited_by: inviter.id });
      } else {
        // The name comes from the wizard (step 2); until then use the
        // email prefix as a placeholder the user can edit there.
        const placeholder = cleanEmail.split('@')[0].replace(/[^a-z0-9_]/gi, '') || 'user';
        user = await createNewUser({ name: placeholder.length >= 2 ? placeholder : `${placeholder}01`, email: cleanEmail, authProvider: cleanProvider, invitedBy: inviter ? inviter.id : null });
      }
    }
    if (cleanEmail === ADMIN_EMAIL && !user.is_admin) user = await db.updateUser(user.id, { is_admin: true, role: 'admin' });
    // 2FA (opt-in only): a 2FA-enabled account gets a short-lived
    // challenge instead of a session token — the client shows the code
    // screen and exchanges it at /api/auth/2fa/verify. Accounts without
    // 2FA sign in exactly as before.
    if (user.two_factor_enabled) {
      return res.json({ needs2fa: true, challenge: issue2faChallenge(user.id, SECRET) });
    }
    const token = issueToken(user.id, SECRET, sessionVersionOf(user));
    setSessionCookie(res, token);
    res.json({ token, user: privateUser(user), onboarded: !!user.onboarded });
  } catch (e) { console.error(e); bad(res, 500, 'sign in failed'); }
});

app.post('/api/auth/signout', (req, res) => {
  res.setHeader('Set-Cookie', clearSessionCookieHeader());
  res.json({ ok: true });
});

// ---- session revocation (audit H2) + password change ----
// "Logout everywhere": bumps the caller's session_version, so every
// outstanding token (and cookie) dies at once.
app.post('/api/auth/sessions/revoke-all', requireAuth, requireOnboarded, async (req, res) => {
  try {
    await db.updateUser(req.user.id, { session_version: sessionVersionOf(req.user) + 1 });
    res.setHeader('Set-Cookie', clearSessionCookieHeader());
    res.json({ ok: true });
  } catch (e) { console.error(e); bad(res, 500, 'could not revoke sessions'); }
});

// Self-service password change (audit medium). Accounts WITH a password
// must pass the current one; Google-only accounts may omit it to set
// their first password. Any change bumps session_version, so stolen
// tokens die the moment the password changes.
app.post('/api/auth/change-password', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!newPassword || String(newPassword).length < 8) return bad(res, 400, 'new password is required (at least 8 characters)');
    if (req.user.password_hash) {
      if (!currentPassword || !checkPassword(String(currentPassword), req.user.password_hash)) {
        return bad(res, 401, 'current password is incorrect');
      }
    }
    await db.updateUser(req.user.id, {
      password_hash: hashPassword(String(newPassword)),
      session_version: sessionVersionOf(req.user) + 1,
    });
    res.setHeader('Set-Cookie', clearSessionCookieHeader());
    res.json({ ok: true });
  } catch (e) { console.error(e); bad(res, 500, 'could not change password'); }
});

// ---- change password by email code (edit-profile popup) ----
// Step 1 POST /api/auth/change-password/request-code
// { currentPassword, newPassword, confirmPassword } — the old password
// is verified first (skipped for Google-only accounts setting their
// first password), then a 6-digit code is emailed (Arabic-only) to the
// account's own address. The code lives 10 minutes, is single-use, and
// only its SHA-256 hash is stored — the raw code only ever leaves the
// server inside the email, never in an API response.
// Step 2 POST /api/auth/change-password/verify-code
// { code, currentPassword, newPassword, confirmPassword } — the old
// password is re-verified, the code is checked (max 5 wrong attempts,
// then it dies), and the password is applied for real: old sessions
// die via the session_version bump, while the CURRENT session gets a
// fresh token (cookie + JSON) so the user is not kicked out mid-flow.
// If mail is unconfigured, step 1 fails loudly with 503 — the code
// must never be shown on screen, or anyone could change any password.
// Rate limits (in-memory, same documented best-effort limitation as
// the sign-in limiter on serverless): 5 code requests per hour per user.
const PW_CODE_TTL_MS = 10 * 60 * 1000;
const PW_CODE_MAX_ATTEMPTS = 5;
const PW_CODE_REQUEST_MAX = 5;
const PW_CODE_REQUEST_WINDOW_MS = 60 * 60 * 1000;
const pwCodeRequests = new Map(); // userId -> { count, firstAt }
function hashEmailCode(code) { return crypto.createHash('sha256').update(String(code)).digest('hex'); }
function pwCodeRequestLimited(userId) {
  const entry = pwCodeRequests.get(Number(userId));
  if (!entry) return false;
  if (Date.now() - entry.firstAt > PW_CODE_REQUEST_WINDOW_MS) { pwCodeRequests.delete(Number(userId)); return false; }
  return entry.count >= PW_CODE_REQUEST_MAX;
}
function pwCodeRequestRecord(userId) {
  const now = Date.now();
  const entry = pwCodeRequests.get(Number(userId));
  if (!entry || now - entry.firstAt > PW_CODE_REQUEST_WINDOW_MS) { pwCodeRequests.set(Number(userId), { count: 1, firstAt: now }); return; }
  entry.count += 1;
}
// Shared validation for both steps: the new password rules + (when the
// account already has one) the current password. Returns an error
// string, or null when everything checks out.
function validatePasswordChange(user, currentPassword, newPassword, confirmPassword) {
  if (!newPassword || String(newPassword).length < 8) return 'new password is required (at least 8 characters)';
  if (String(newPassword) !== String(confirmPassword || '')) return 'new passwords do not match';
  if (user.password_hash) {
    if (!currentPassword || !checkPassword(String(currentPassword), user.password_hash)) return 'current password is incorrect';
  }
  return null;
}
app.post('/api/auth/change-password/request-code', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body || {};
    const err = validatePasswordChange(req.user, currentPassword, newPassword, confirmPassword);
    if (err) return bad(res, err === 'current password is incorrect' ? 401 : 400, err);
    if (pwCodeRequestLimited(req.user.id)) return bad(res, 429, 'too many code requests, try again later');
    if (!mailConfigured()) {
      console.error('[change-password] email is not configured — cannot send verification code to user', req.user.id);
      return bad(res, 503, 'email sending is not set up yet');
    }
    pwCodeRequestRecord(req.user.id);
    await db.invalidatePasswordChangeCodes(req.user.id);
    const code = String(crypto.randomInt(100000, 1000000));
    await db.createPasswordChangeCode({
      user_id: req.user.id,
      code_hash: hashEmailCode(code),
      expires_at: new Date(Date.now() + PW_CODE_TTL_MS).toISOString(),
    });
    try {
      await sendPasswordChangeCodeEmail({ to: req.user.email, code });
    } catch (e) {
      console.error('[change-password] could not send verification code to user', req.user.id, '-', e.message);
      return bad(res, 502, 'could not send the verification code, try again later');
    }
    res.json({ ok: true });
  } catch (e) { console.error(e); bad(res, 500, 'could not send verification code'); }
});
app.post('/api/auth/change-password/verify-code', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const { code, currentPassword, newPassword, confirmPassword } = req.body || {};
    const err = validatePasswordChange(req.user, currentPassword, newPassword, confirmPassword);
    if (err) return bad(res, err === 'current password is incorrect' ? 401 : 400, err);
    const row = await db.getLatestPasswordChangeCode(req.user.id);
    if (!row || new Date(row.expires_at).getTime() < Date.now()) return bad(res, 400, 'code is invalid or expired');
    if ((Number(row.attempts) || 0) >= PW_CODE_MAX_ATTEMPTS) {
      await db.markPasswordChangeCodeUsed(row.id);
      return bad(res, 400, 'too many wrong attempts — request a new code');
    }
    if (hashEmailCode(code) !== row.code_hash) {
      await db.incrementPasswordChangeCodeAttempts(row.id);
      return bad(res, 400, 'code is incorrect');
    }
    const consumed = await db.markPasswordChangeCodeUsed(row.id);
    if (!consumed) return bad(res, 400, 'code is invalid or expired');
    // Apply for real: old password dies, every OTHER session dies with
    // the version bump, and this session gets a fresh token so the user
    // stays signed in.
    const newVersion = sessionVersionOf(req.user) + 1;
    await db.updateUser(req.user.id, {
      password_hash: hashPassword(String(newPassword)),
      session_version: newVersion,
    });
    const token = issueToken(req.user.id, SECRET, newVersion);
    setSessionCookie(res, token);
    res.json({ ok: true, token });
  } catch (e) { console.error(e); bad(res, 500, 'could not change password'); }
});

// ---- forgot password (self-service reset, main site only) ----
// POST /api/auth/forgot-password { email } -> always { ok: true }.
// The response is IDENTICAL whether the email exists or not, so the
// endpoint cannot be used to enumerate accounts. When the account
// exists, a 30-minute single-use token is created (only its SHA-256
// hash is stored — the raw token only ever leaves the server inside
// the Arabic reset email) and the mail is sent via Resend. If mail is
// unconfigured, the request still succeeds (no enumeration) and the
// server logs a warning — the reset link is NEVER returned in any API
// response, or anyone could reset any account.
// POST /api/auth/reset-password { token, newPassword } sets the new
// password (scrypt, min 8 chars), bumps session_version (all old
// sessions die) and consumes the token. Unknown / expired / reused
// tokens all get the same generic 400.
// Rate limits (in-memory, same documented best-effort limitation as
// the sign-in limiter on serverless): 5 reset requests per hour per
// (IP + email), 10 reset attempts per 15 minutes per IP.
const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;
const RESET_REQUEST_MAX = 5;
const RESET_REQUEST_WINDOW_MS = 60 * 60 * 1000;
const RESET_ATTEMPT_MAX = 10;
const RESET_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const resetRequests = new Map(); // key ip|email -> { count, firstAt }
const resetAttempts = new Map(); // key ip -> { count, firstAt }
function resetRequestKey(req, email) { return `${req.ip}|${email}`; }
function resetRequestLimited(req, email) {
  const entry = resetRequests.get(resetRequestKey(req, email));
  if (!entry) return false;
  if (Date.now() - entry.firstAt > RESET_REQUEST_WINDOW_MS) { resetRequests.delete(resetRequestKey(req, email)); return false; }
  return entry.count >= RESET_REQUEST_MAX;
}
function resetRequestRecord(req, email) {
  const key = resetRequestKey(req, email);
  const now = Date.now();
  const entry = resetRequests.get(key);
  if (!entry || now - entry.firstAt > RESET_REQUEST_WINDOW_MS) { resetRequests.set(key, { count: 1, firstAt: now }); return; }
  entry.count += 1;
}
function resetAttemptLimited(req) {
  const entry = resetAttempts.get(req.ip);
  if (!entry) return false;
  if (Date.now() - entry.firstAt > RESET_ATTEMPT_WINDOW_MS) { resetAttempts.delete(req.ip); return false; }
  return entry.count >= RESET_ATTEMPT_MAX;
}
function resetAttemptRecord(req) {
  const now = Date.now();
  const entry = resetAttempts.get(req.ip);
  if (!entry || now - entry.firstAt > RESET_ATTEMPT_WINDOW_MS) { resetAttempts.set(req.ip, { count: 1, firstAt: now }); return; }
  entry.count += 1;
}
function hashResetToken(token) { return crypto.createHash('sha256').update(String(token)).digest('hex'); }
const RESET_LINK_INVALID = 'reset link is invalid or expired';
app.post('/api/auth/forgot-password', async (req, res) => {
  try {
    const { email } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    // Same generic answer for every case — including a malformed email.
    if (!cleanEmail) return res.json({ ok: true });
    if (resetRequestLimited(req, cleanEmail)) return bad(res, 429, 'too many reset requests, try again later');
    resetRequestRecord(req, cleanEmail);
    const user = await db.getUserByEmail(cleanEmail);
    if (user) {
      await db.invalidatePasswordResets(cleanEmail);
      const token = crypto.randomBytes(32).toString('hex');
      await db.createPasswordReset({
        email: cleanEmail,
        token_hash: hashResetToken(token),
        expires_at: new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString(),
      });
      const resetUrl = `${(process.env.SITE_URL || 'https://codersapp.site').replace(/\/+$/, '')}/#/reset-password?token=${token}`;
      try {
        await sendPasswordResetEmail({ to: cleanEmail, resetUrl });
      } catch (e) {
        // Mail unconfigured or failed: still answer generically (no
        // enumeration), but say so in the server log so the owner knows.
        console.error('[forgot-password] could not send reset email to', cleanEmail, '-', e.message);
      }
    }
    return res.json({ ok: true });
  } catch (e) { console.error(e); bad(res, 500, 'could not request password reset'); }
});
app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const { token, newPassword } = req.body || {};
    if (!newPassword || String(newPassword).length < 8) return bad(res, 400, 'new password is required (at least 8 characters)');
    if (resetAttemptLimited(req)) return bad(res, 429, 'too many reset attempts, try again later');
    const row = token ? await db.getPasswordResetByHash(hashResetToken(token)) : null;
    if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) {
      resetAttemptRecord(req);
      return bad(res, 400, RESET_LINK_INVALID);
    }
    const user = await db.getUserByEmail(row.email);
    if (!user) {
      resetAttemptRecord(req);
      return bad(res, 400, RESET_LINK_INVALID);
    }
    const consumed = await db.markPasswordResetUsed(row.id);
    if (!consumed) {
      resetAttemptRecord(req);
      return bad(res, 400, RESET_LINK_INVALID);
    }
    await db.updateUser(user.id, {
      password_hash: hashPassword(String(newPassword)),
      session_version: sessionVersionOf(user) + 1,
    });
    res.json({ ok: true });
  } catch (e) { console.error(e); bad(res, 500, 'could not reset password'); }
});

// ---- two-factor authentication (TOTP, strictly optional) ----
// 2FA is opt-in only: accounts without it sign in exactly as before.
// When a 2FA-enabled account signs in with the right password, the
// server returns { needs2fa: true, challenge } instead of a session
// token; the challenge is exchanged for a token by /api/auth/2fa/verify.
// Brute-force guard (audit H4): attempts are counted PER USER, not per
// challenge — 5 failures lock the account's 2FA verify for 15 minutes,
// and signing in again for a fresh challenge does NOT reset it. The
// counter lives in memory — on Vercel serverless each function instance
// tracks its own attempts, so this is a best-effort guard, not a global
// lockout; the challenge itself still expires after 10 minutes.
const twoFaUserAttempts = new Map(); // userId -> { count, lockedUntil }
const TWO_FA_MAX_ATTEMPTS = 5;
const TWO_FA_LOCK_MS = 15 * 60 * 1000;
function twoFaLocked(userId) {
  const entry = twoFaUserAttempts.get(userId);
  if (!entry) return false;
  if (entry.count < TWO_FA_MAX_ATTEMPTS) return false;
  if (Date.now() > entry.lockedUntil) { twoFaUserAttempts.delete(userId); return false; }
  return true;
}
function twoFaRecordUserFailure(userId) {
  const entry = twoFaUserAttempts.get(userId) || { count: 0, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= TWO_FA_MAX_ATTEMPTS) entry.lockedUntil = Date.now() + TWO_FA_LOCK_MS;
  twoFaUserAttempts.set(userId, entry);
}
function twoFaResetUser(userId) { twoFaUserAttempts.delete(userId); }
// The TOTP secret is stored encrypted (audit medium); decrypt it for
// verification. Legacy plaintext rows still read fine.
function totpSecretOf(user) { return decryptTotpSecret(user.two_factor_secret, SECRET); }

// Setup: generates a fresh secret and stores it (still disabled until
// the user proves they have it by entering a code in /enable). No QR
// image service is used — the secret would leak to a third party — the
// client shows the secret as copyable text plus an otpauth:// link that
// opens the authenticator app on the phone.
// Security (audit medium): provisioning a new factor needs re-auth —
// the account password must be passed and verified. Google-only
// accounts have no password yet: they set one first (change-password),
// then come back here.
app.post('/api/auth/2fa/setup', requireAuth, requireOnboarded, async (req, res) => {
  try {
    if (req.user.two_factor_enabled) return bad(res, 400, 'two-factor authentication is already enabled');
    const { password } = req.body || {};
    if (!req.user.password_hash) return bad(res, 400, 'set a password first (Settings → change password), then set up two-factor authentication');
    if (!password || !checkPassword(String(password), req.user.password_hash)) return bad(res, 401, 'password is incorrect');
    const secret = generateTotpSecret();
    await db.updateUser(req.user.id, { two_factor_secret: encryptTotpSecret(secret, SECRET), two_factor_enabled: false });
    await db.replaceBackupCodes(req.user.id, []);
    const otpauth = `otpauth://totp/Coders:${encodeURIComponent(req.user.email)}?secret=${secret}&issuer=Coders&algorithm=SHA1&digits=6&period=30`;
    res.json({ secret, otpauth_url: otpauth });
  } catch (e) { console.error(e); bad(res, 500, 'two-factor setup failed'); }
});

// Enable: proves the user set up the authenticator, then issues the 10
// backup codes (shown once — the plaintext is never stored or returned
// again). A code that matches an already-accepted step is a replay.
app.post('/api/auth/2fa/enable', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const { code } = req.body || {};
    if (req.user.two_factor_enabled) return bad(res, 400, 'two-factor authentication is already enabled');
    if (!req.user.two_factor_secret) return bad(res, 400, 'run setup first');
    const secret = totpSecretOf(req.user);
    if (!secret) return bad(res, 400, 'run setup first');
    const step = verifyTotpStep(secret, code);
    if (step === null || step === Number(req.user.two_factor_last_step)) return bad(res, 400, 'invalid code');
    const { codes, hashes } = generateBackupCodes(10);
    await db.replaceBackupCodes(req.user.id, hashes);
    const user = await db.updateUser(req.user.id, { two_factor_enabled: true, two_factor_last_step: step });
    res.json({ enabled: true, backup_codes: codes, user: privateUser(user) });
  } catch (e) { console.error(e); bad(res, 500, 'could not enable two-factor authentication'); }
});

// Disable: password when the account has one (email signups); a Google
// account without a password proves ownership with a current TOTP code
// instead — otherwise it could never turn 2FA off again.
app.post('/api/auth/2fa/disable', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const { password, code } = req.body || {};
    if (!req.user.two_factor_enabled) return bad(res, 400, 'two-factor authentication is not enabled');
    if (req.user.password_hash) {
      if (!password || !checkPassword(String(password), req.user.password_hash)) return bad(res, 401, 'wrong password');
    } else {
      const secret = totpSecretOf(req.user);
      if (!secret || verifyTotpStep(secret, code) === null) {
        return bad(res, 400, 'a valid authenticator code is required');
      }
    }
    await db.replaceBackupCodes(req.user.id, []);
    const user = await db.updateUser(req.user.id, { two_factor_secret: null, two_factor_enabled: false, two_factor_last_step: null });
    res.json({ enabled: false, user: privateUser(user) });
  } catch (e) { console.error(e); bad(res, 500, 'could not disable two-factor authentication'); }
});

// Verify: exchanges a challenge for a session token. Accepts a 6-digit
// TOTP code, or a single-use backup code (XXXX-XXXX, case-insensitive).
// A TOTP code is accepted only for a step never used before (replay
// guard); failures count per user, so a fresh challenge after a lockout
// stays locked.
app.post('/api/auth/2fa/verify', async (req, res) => {
  try {
    const { challenge, code } = req.body || {};
    const userId = verify2faChallenge(challenge, SECRET);
    if (!userId) return bad(res, 400, 'invalid or expired challenge');
    if (twoFaLocked(userId)) return bad(res, 429, 'too many attempts, try again later');
    const user = await db.getUserById(userId);
    if (!user || !user.two_factor_enabled || !user.two_factor_secret) return bad(res, 400, 'invalid or expired challenge');
    const clean = normalizeBackupCode(code);
    let ok = false;
    let usedStep = null;
    if (/^\d{6}$/.test(clean)) {
      const secret = totpSecretOf(user);
      const step = secret ? verifyTotpStep(secret, clean) : null;
      if (step !== null && step !== Number(user.two_factor_last_step)) { ok = true; usedStep = step; }
    } else if (/^[A-Z0-9]{8}$/.test(clean)) {
      ok = await db.useBackupCode(user.id, hashBackupCode(clean));
    }
    if (!ok) {
      twoFaRecordUserFailure(userId);
      return bad(res, 400, 'invalid code');
    }
    twoFaResetUser(userId);
    if (usedStep !== null) await db.updateUser(user.id, { two_factor_last_step: usedStep });
    const token = issueToken(user.id, SECRET, sessionVersionOf(user));
    setSessionCookie(res, token);
    res.json({ token, user: privateUser(user), onboarded: !!user.onboarded });
  } catch (e) { console.error(e); bad(res, 500, 'two-factor verification failed'); }
});

// ---- Google OAuth 2.0 (real authorization code flow) ----
// GET /api/auth/google starts the flow (302 to accounts.google.com);
// GET /api/auth/google/callback finishes it (code -> id_token -> session).
// The redirect URI is derived from the request Host and must be one of the
// URIs registered in Google Cloud Console (see docs/API.md). When Google
// OAuth is not configured (no GOOGLE_CLIENT_ID/SECRET), the start route
// sends the user back to the sign-in screen with #google-error=
// not-configured, where the app shows a friendly message instead of a raw
// JSON error page; the app otherwise works exactly as before.
app.get('/api/auth/google', (req, res) => {
  const cfg = getGoogleConfig();
  if (!cfg.configured) return res.redirect('/#google-error=not-configured');
  const redirectUri = getRedirectUri(req);
  if (!redirectUri) return bad(res, 400, 'unsupported host for google sign-in');
  // Invite attribution rides in the state as a fourth segment
  // (`exp.nonce.sig.CODE`): verifyState checks the first three, and the
  // code itself is public anyway (it is the inviter's shared link).
  const inv = typeof req.query.invite === 'string' && INVITE_CODE_RE.test(req.query.invite) ? req.query.invite : '';
  const state = createState(SECRET) + (inv ? `.${inv}` : '');
  return res.redirect(buildAuthUrl({ clientId: cfg.clientId, redirectUri, state }));
});

// Single-use OAuth states (audit medium): a state nonce is accepted
// once; a replayed callback is rejected even inside the state's window.
const usedOAuthNonces = new Set();
function consumeOAuthNonce(state) {
  const nonce = parseStateNonce(state);
  if (!nonce) return false;
  if (usedOAuthNonces.has(nonce)) return false;
  usedOAuthNonces.add(nonce);
  return true;
}

app.get('/api/auth/google/callback', async (req, res) => {
  try {
    const cfg = getGoogleConfig();
    if (!cfg.configured) return bad(res, 503, 'google sign-in is not configured');
    const redirectUri = getRedirectUri(req);
    if (!redirectUri) return bad(res, 400, 'unsupported host for google sign-in');
    const { code, state } = req.query || {};
    if (!verifyState(state, SECRET) || !consumeOAuthNonce(state)) return bad(res, 400, 'invalid or expired state');
    if (!code || typeof code !== 'string') return bad(res, 400, 'missing authorization code');
    // Invite code carried in the state's fourth segment (see the start
    // route above); a bad code just means no attribution.
    const inviter = await resolveInvite(String(state).split('.')[3] || '');
    let tokens;
    try {
      tokens = await exchangeCodeForTokens({
        code, clientId: cfg.clientId, clientSecret: cfg.clientSecret, redirectUri,
      });
    } catch (e) { console.error('[google] token exchange failed:', e.message); return bad(res, 400, 'google sign-in failed'); }
    let profile;
    try {
      profile = await verifyIdToken({ idToken: tokens.id_token, clientId: cfg.clientId });
    } catch (e) { console.error('[google] id_token verification failed:', e.message); return bad(res, 400, 'google sign-in failed'); }
    // Google verified this email — but NOT silently into an existing
    // password account (audit medium): a Google login must never
    // bypass the password of an email-registered account. The owner
    // signs in with email first and links Google from Settings.
    // (Google-registered accounts that later set a password — e.g. to
    // enable 2FA — are still Google accounts, so they keep working.)
    let user = await db.getUserByEmail(profile.email);
    if (user) {
      if (user.suspended) return bad(res, 403, 'this account is suspended');
      if (user.auth_provider === 'email' && user.password_hash) return res.redirect('/#google-linking-error=1');
      if (profile.email === ADMIN_EMAIL && !user.is_admin) user = await db.updateUser(user.id, { is_admin: true, role: 'admin' });
      // NOTE: auth_provider is deliberately NOT touched — a
      // Google-registered account stays password-less.
    } else {
      const displayName = profile.name || profile.email.split('@')[0];
      user = await createNewUser({ name: displayName, email: profile.email, authProvider: 'google', invitedBy: inviter ? inviter.id : null });
    }
    // 2FA (opt-in only): a 2FA-enabled account gets a challenge in the
    // fragment instead of a session token — the client shows the same
    // code screen as the email flow (#/2fa=<challenge>).
    if (user.two_factor_enabled) {
      const challenge = issue2faChallenge(user.id, SECRET);
      return res.redirect(`/#2fa=${encodeURIComponent(challenge)}`);
    }
    const token = issueToken(user.id, SECRET, sessionVersionOf(user));
    const MAX_VIDEO_BYTES = 8 * 1024 * 1024;
function validVideoDataUri(uri) {
  if (typeof uri !== 'string') return false;
  const m = /^data:(video\/(mp4|webm|quicktime));base64,([A-Za-z0-9+/=]+)$/.exec(uri);
  return !!m && dataUriSizeBytes(uri) > 0 && dataUriSizeBytes(uri) <= MAX_VIDEO_BYTES;
}
// Security (audit H6): the session goes in an HttpOnly cookie, not
    // in the URL fragment. The redirect only carries a success marker;
    // the client clears the hash and fetches /api/session.
    setSessionCookie(res, token);
    return res.redirect(`/#google-ok=1&onboarded=${user.onboarded ? '1' : '0'}`);
  } catch (e) { console.error(e); bad(res, 500, 'google sign-in failed'); }
});

app.get('/api/session', requireAuth, (req, res) => {
  res.json({ user: privateUser(req.user) });
});

// ---- invite links ----
// Every user has a personal signup link (codersapp.site/#/signup?invite=CODE).
// GET /api/invite/me creates the code lazily (stable per user afterwards);
// GET /api/invite/stats lists who signed up through it; the public
// GET /api/invite/:code lets the signup page show "invited by @handle".
app.get('/api/invite/me', requireAuth, async (req, res) => {
  try {
    const code = await db.ensureInviteCode(req.user.id);
    if (!code) return bad(res, 500, 'could not create invite code');
    res.json({ code, link: `${SITE_URL}/#/signup?invite=${code}` });
  } catch (e) { console.error(e); bad(res, 500, 'invite link failed'); }
});
app.get('/api/invite/stats', requireAuth, async (req, res) => {
  try {
    const invited = await db.listInvitedBy(req.user.id);
    res.json({
      invitedCount: invited.length,
      invitedUsers: invited.map((u) => ({ handle: u.handle, name: u.name, verified: !!u.verified, created_at: u.created_at })),
    });
  } catch (e) { console.error(e); bad(res, 500, 'invite stats failed'); }
});
app.get('/api/invite/:code', async (req, res) => {
  try {
    const inviter = await resolveInvite(req.params.code);
    if (!inviter) return res.json({ valid: false });
    res.json({ valid: true, inviter: { handle: inviter.handle, name: inviter.name } });
  } catch (e) { console.error(e); bad(res, 500, 'invite lookup failed'); }
});

app.get('/api/users/check-handle', async (req, res) => {
  const handle = String(req.query.handle || '').toLowerCase();
  if (!HANDLE_RE.test(handle)) return res.json({ available: false, error: 'handle must be 3-24 lowercase letters, digits or _' });
  // Old handles stay reserved forever (handle history) and company
  // handles can never be taken as a username either.
  const taken = (await db.getUserByHandle(handle)) || (await db.getUserByOldHandle(handle)) || (await db.getCompanyByHandle(handle));
  res.json({ available: !taken });
});

// ---- onboarding (6 steps, new accounts only) ----
app.post('/api/onboarding/complete', requireAuth, async (req, res) => {
  try {
    const me = req.user;
    if (me.onboarded) return res.json({ user: privateUser(me) });
    const { birthDate, gender, name, handle, password, discoverableByEmail, interests, avatar } = req.body || {};
    if (!birthDate || Number.isNaN(Date.parse(birthDate))) return bad(res, 400, 'a valid birth date is required');
    if (!['male', 'female'].includes(gender)) return bad(res, 400, 'gender is required (male/female)');
    if (!name || String(name).trim().length < 2) return bad(res, 400, 'name is required (at least 2 characters)');
    const cleanHandle = String(handle || '').toLowerCase();
    if (!HANDLE_RE.test(cleanHandle)) return bad(res, 400, 'handle must be 3-24 lowercase letters, digits or _');
    const taken = await db.getUserByHandle(cleanHandle);
    if (taken && taken.id !== me.id) return bad(res, 400, 'this handle is already taken');
    // Old handles stay reserved (handle history) and company handles
    // can never be taken as a username.
    const oldOwner = await db.getUserByOldHandle(cleanHandle);
    if (oldOwner && oldOwner.id !== me.id) return bad(res, 400, 'this handle is already taken');
    const company = await db.getCompanyByHandle(cleanHandle);
    if (company) return bad(res, 400, 'this handle is already taken');
    // Password: REQUIRED for email signups, optional for Google signups.
    let passwordHash = me.password_hash;
    if (me.auth_provider === 'email') {
      if (!password || String(password).length < 8) return bad(res, 400, 'password is required for email signup (at least 8 characters)');
      passwordHash = hashPassword(String(password));
    } else if (password) {
      if (String(password).length < 8) return bad(res, 400, 'password must be at least 8 characters');
      passwordHash = hashPassword(String(password));
    }
    if (avatar && !validImageDataUri(avatar)) return bad(res, 400, 'avatar must be an image under 2MB');
    const patch = {
      dob: birthDate, gender, name: String(name).trim(), handle: cleanHandle,
      password_hash: passwordHash,
      discoverable_by_email: discoverableByEmail !== false,
      onboarded: true,
    };
    if (avatar) patch.avatar = avatar;
    const user = await db.updateUser(me.id, patch);
    if (Array.isArray(interests)) {
      await db.setInterests(me.id, interests.filter((i) => ALL_INTERESTS.includes(i)));
    }
    res.json({ user: privateUser(user) });
  } catch (e) { console.error(e); bad(res, 500, 'onboarding failed'); }
});

// ---- preferences (theme + language, server-side) ----
app.get('/api/preferences', requireAuth, async (req, res) => {
  const p = await db.getPreferences(req.user.id);
  res.json(p ? { lang: p.lang, theme: p.theme, saved: true } : { lang: 'ar', theme: 'light', saved: false });
});
app.post('/api/preferences', requireAuth, async (req, res) => {
  const { lang, theme } = req.body || {};
  if (lang && !['ar', 'en'].includes(lang)) return bad(res, 400, 'lang must be ar or en');
  if (theme && !['dark', 'light'].includes(theme)) return bad(res, 400, 'theme must be dark or light');
  const p = await db.setPreferences(req.user.id, { lang, theme });
  res.json({ lang: p.lang, theme: p.theme, saved: true });
});

// ---- feed / posts ----
// since_id: live-update polls pass the newest post id they have seen, so
// the server only returns newer posts (cheap) instead of the whole feed.
app.get('/api/feed', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  try {
    const tab = req.query.tab === 'following' ? 'following' : 'foryou';
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const sinceRaw = Number(req.query.since_id);
    const sinceId = Number.isFinite(sinceRaw) ? sinceRaw : null;
    const posts = await db.listFeed({ tab, viewerId: req.user?.id || null, limit, offset, community: req.query.community || null, sinceId });
    res.json({ posts: await enrichPosts(posts, req.user || null) });
  } catch (e) { console.error(e); bad(res, 500, 'could not load feed'); }
});

app.get('/api/posts/:id', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const post = await db.getPostById(req.params.id);
  if (!post || isStoryPost(post)) return bad(res, 404, 'post not found');
  if (post.created_at > new Date().toISOString() && (!req.user || req.user.id !== post.user_id)) {
    return bad(res, 404, 'post not found');
  }
  // Post view: one per viewer per day, never the author's own, and
  // fire-and-forget — a failed write must never break the read.
  if (req.user && req.user.id !== post.user_id) {
    db.recordPostView(post.id, req.user.id).catch((e) => console.error('[post-view] failed:', e.message));
  }
  res.json({ post: (await enrichPosts([post], req.user || null))[0] });
});

// ---- public post pages (SEO) ----
// GET /post/:id returns a server-rendered HTML page for one post, so
// Google and link previews (WhatsApp, Facebook, X) can read it without
// JavaScript: the SPA's #/post/:id hash routes are invisible to
// crawlers. The page exposes exactly what GET /api/posts/:id already
// shows guests — a scheduled post 404s for everyone but its author,
// and here there is no author, so scheduled posts always 404.
// Served through the vercel.json rewrite "/post/:id" -> /api/index
// (only /api/* reaches Express on Vercel).
// GET /sitemap-posts.xml is generated on the fly: the newest 500 public
// posts. Community posts are excluded — communities are in-app spaces,
// not public content. It lives at its own URL because Vercel serves the
// static public/sitemap.xml file (the 7 static pages) before any
// rewrite, so a dynamic /sitemap.xml can never win; robots.txt lists
// both sitemaps and Google reads both.
function escHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function publicPostDescription(p) {
  const raw = String(p.content || '').trim() || String(p.code || '').trim();
  const one = raw.replace(/\s+/g, ' ');
  return one.length > 160 ? one.slice(0, 157) + '…' : one;
}
function publicNotFoundHtml() {
  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>المنشور غير موجود — كودرز</title></head><body style="font-family:system-ui,sans-serif;text-align:center;padding:60px 20px;color:#0f1419"><h1>المنشور غير موجود</h1><p>ممكن يكون اتحذف أو لسه مجدول.</p><p><a href="${SITE_URL}/" style="color:#1d9bf0">ارجع لكودرز</a></p></body></html>`;
}
function publicPostHtml(p, comments) {
  const author = p.author || {};
  const url = `${SITE_URL}/post/${p.id}`;
  const desc = publicPostDescription(p) || `منشور من @${author.handle || 'coders'} على كودرز — منصة المطورين العرب.`;
  const title = desc.length > 70 ? desc.slice(0, 67) + '…' : desc;
  const img = (p.images && p.images.length) ? `${SITE_URL}/api/images/${p.images[0]}` : `${SITE_URL}/api/mascot.png`;
  const totalR = Object.values(p.reactions || {}).reduce((s, n) => s + (n || 0), 0);
  const date = String(p.created_at || '').slice(0, 10);
  const avatar = author.avatar
    ? `<img class="av" src="${escHtml(author.avatar)}" alt="">`
    : `<span class="av fb">${escHtml(String(author.name || '?').trim().charAt(0) || '?')}</span>`;
  const body = escHtml(p.content || '').replace(/\n/g, '<br>');
  const code = p.type === 'code' && p.code
    ? `<div class="code-h">${escHtml(p.code_lang || 'code')}</div><pre dir="ltr">${escHtml(p.code)}</pre>` : '';
  const poll = p.type === 'poll' && p.pollOptions && p.pollOptions.length
    ? '<div class="poll">' + p.pollOptions.map((o) => `<div class="opt"><div class="opt-t"><span>${escHtml(o.text)}</span><b>${o.percent || 0}%</b></div><div class="bar"><i style="width:${o.percent || 0}%"></i></div><div class="votes">${o.votes || 0} صوت</div></div>`).join('') + `<div class="muted">${p.totalVotes || 0} صوت</div></div>` : '';
  const imgs = (p.images || []).map((id) => `<img class="pimg" src="${SITE_URL}/api/images/${id}" alt="" loading="lazy">`).join('');
  const quote = p.quote
    ? `<a class="quote" href="${SITE_URL}/post/${p.quote.id}"><b>${escHtml(p.quote.author?.name || '')} @${escHtml(p.quote.author?.handle || '')}</b><span>${escHtml(String(p.quote.content || '').slice(0, 200))}</span></a>` : '';
  const commentRows = (comments || []).map((c) => {
    const a = c.author || {};
    return `<div class="cmt"><b>${escHtml(a.name || '')} <span class="muted">@${escHtml(a.handle || '')}</span></b><p>${escHtml(c.content || '')}</p></div>`;
  }).join('');
  const jsonLd = {
    '@context': 'https://schema.org', '@type': 'BlogPosting',
    headline: title, description: desc, image: img,
    author: { '@type': 'Person', name: author.name || '', url: `${SITE_URL}/#/profile/${author.handle || ''}` },
    datePublished: p.created_at, mainEntityOfPage: url,
  };
  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<title>${escHtml(title)} — كودرز</title><meta name="description" content="${escHtml(desc)}">`
    + `<link rel="canonical" href="${url}"><meta name="robots" content="index, follow">`
    + `<meta property="og:title" content="${escHtml(title)}"><meta property="og:description" content="${escHtml(desc)}">`
    + `<meta property="og:image" content="${img}"><meta property="og:url" content="${url}">`
    + `<meta property="og:type" content="article"><meta property="og:site_name" content="كودرز">`
    + `<meta name="twitter:card" content="summary_large_image">`
    + `<link rel="icon" href="/api/favicon.ico?v=2">`
    + `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>`
    + `<style>body{font-family:system-ui,-apple-system,sans-serif;background:#fff;color:#0f1419;margin:0}header{display:flex;align-items:center;gap:10px;padding:14px 20px;border-bottom:1px solid #eff3f4}header img{width:34px;height:34px}header a{color:#0f1419;text-decoration:none;font-weight:800;font-size:19px}header a b{color:#1d9bf0}main{max-width:600px;margin:0 auto;padding:20px}.who{display:flex;gap:10px;align-items:center;margin-bottom:12px}.av{width:44px;height:44px;border-radius:50%;object-fit:cover}.av.fb{display:inline-flex;align-items:center;justify-content:center;background:#1d9bf0;color:#fff;font-weight:800;font-size:20px}.muted{color:#536471}.txt{font-size:17px;line-height:1.8;white-space:pre-wrap}.code-h{font-size:13px;color:#536471;margin:12px 0 4px}pre{background:#0f1419;color:#e6edf3;padding:14px;border-radius:12px;overflow-x:auto;font-size:14px;line-height:1.6}.pimg{width:100%;border-radius:12px;margin-top:10px}.poll{margin-top:12px}.opt{margin-bottom:10px}.opt-t{display:flex;justify-content:space-between}.bar{height:8px;background:#eff3f4;border-radius:99px;margin:4px 0}.bar i{display:block;height:8px;background:#1d9bf0;border-radius:99px}.votes{font-size:13px;color:#536471}.quote{display:block;border:1px solid #eff3f4;border-radius:12px;padding:12px;margin-top:12px;text-decoration:none;color:#0f1419}.quote span{display:block;color:#536471;margin-top:4px}.stats{color:#536471;font-size:14px;border-top:1px solid #eff3f4;margin-top:16px;padding-top:12px}.cmt{border-top:1px solid #eff3f4;padding:10px 0}.cmt p{margin:4px 0 0;line-height:1.7}.cta{margin-top:24px;background:#f7f9f9;border:1px solid #eff3f4;border-radius:16px;padding:20px;text-align:center}.cta a{display:inline-block;background:#0f1419;color:#fff;text-decoration:none;font-weight:700;border-radius:99px;padding:12px 22px;margin:6px 4px 0}.cta a.blue{background:#1d9bf0}</style></head><body>`
    + `<header><img src="${SITE_URL}/api/mascot.png" alt="Koby"><a href="${SITE_URL}/">كودرز<b>&lt;/&gt;</b></a></header><main>`
    + `<div class="who">${avatar}<div><b>${escHtml(author.name || '')}${author.verified ? ' ✓' : ''}</b><div class="muted">@${escHtml(author.handle || '')} • ${escHtml(date)}</div></div></div>`
    + (body ? `<div class="txt">${body}</div>` : '') + code + poll + imgs + quote
    + `<div class="stats">${totalR} تفاعل • ${p.commentsCount || 0} تعليق • ${p.repostsCount || 0} إعادة نشر • ${p.views || 0} مشاهدة</div>`
    + (commentRows ? `<h2 style="font-size:17px;margin:20px 0 6px">التعليقات</h2>${commentRows}` : '')
    + `<div class="cta"><h2 style="margin:0 0 6px">كمّل النقاش على كودرز</h2><p class="muted" style="margin:0">منصة المطورين العرب — شارك كودك، اتعلم، اشتغل.</p><a class="blue" href="${SITE_URL}/#/post/${p.id}">افتح المنشور في كودرز</a><a href="${SITE_URL}/#/signup">إنشاء حساب مجاني</a></div>`
    + `</main></body></html>`;
}

app.get('/post/:id', async (req, res) => {
  try {
    const post = await db.getPostById(req.params.id);
    if (!post) return res.status(404).send(publicNotFoundHtml());
    if (post.created_at > new Date().toISOString()) return res.status(404).send(publicNotFoundHtml());
    const [enriched] = await enrichPosts([post], null);
    let comments = [];
    try {
      const all = await db.listComments(post.id);
      const top = (all || []).filter((c) => !c.parent_id).slice(0, 5);
      const authors = await db.getUsersByIds([...new Set(top.map((c) => c.user_id))]);
      const map = new Map(authors.map((a) => [a.id, publicUser(a)]));
      comments = top.map((c) => ({ ...c, author: map.get(c.user_id) || null }));
    } catch (e) { console.error('[public-post] comments failed:', e.message); }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(publicPostHtml(enriched, comments));
  } catch (e) { console.error(e); res.status(500).send(publicNotFoundHtml()); }
});

app.get('/sitemap-posts.xml', async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    let posts = [];
    try { posts = await db.listFeed({ tab: 'foryou', viewerId: null, limit: 500, offset: 0 }); }
    catch (e) { console.error('[sitemap] listFeed failed:', e.message); }
    const pub = (posts || []).filter((p) => p.community_id == null);
    const postXml = pub.map((p) => `  <url><loc>${SITE_URL}/post/${p.id}</loc><lastmod>${String(p.created_at || '').slice(0, 10) || today}</lastmod><changefreq>weekly</changefreq><priority>0.8</priority></url>`).join('\n');
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${postXml}\n</urlset>`);
  } catch (e) { console.error(e); bad(res, 500, 'sitemap failed'); }
});


// ---- stories: 24h, text/image/video, flying reactions ----
const STORY_TTL_MS = 24 * 3600 * 1000;
async function storyPayload(story, viewer) {
  const [authors, images, reactionCounts, myReactions] = await Promise.all([
    db.getUsersByIds([story.user_id]), db.listPostImagesBulk([story.id]),
    db.countReactionsBulk([story.id]), viewer ? db.getReactionsBulk([story.id], viewer.id) : Promise.resolve({}),
  ]);
  const visMap = await photoVisibilityMap(db, viewer ? viewer.id : null, authors);
  let meta = {}; try { meta = JSON.parse(story.code || '{}'); } catch {}
  const mediaRow = (images[story.id] || [])[0] || null;
  return { id: story.id, text: story.content || '', bg: meta.bg || 'green',
    mediaId: mediaRow ? mediaRow.id : null,
    mediaKind: mediaRow ? (String(mediaRow.image||'').startsWith('data:video/') ? 'video' : 'image') : null,
    created_at: story.created_at, expires_at: new Date(Date.parse(story.created_at) + STORY_TTL_MS).toISOString(),
    author: authors[0] ? publicUser(authors[0], viewer ? viewer.id : null, visMap) : null,
    reactions: reactionCounts[story.id] || {}, myReaction: myReactions[story.id] ?? null };
}
app.get('/api/stories', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  try {
    const since = new Date(Date.now() - STORY_TTL_MS).toISOString();
    const rows = await db.listStories(since);
    const stories = [];
    for (const r of rows) stories.push(await storyPayload(r, req.user || null));
    res.json({ stories });
  } catch (e) { console.error(e); bad(res, 500, 'could not load stories'); }
});
app.post('/api/stories', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const { text = '', image = null, video = null, bg = 'green' } = req.body || {};
    if (String(text).length > 280) return bad(res, 400, 'story text is limited to 280 characters');
    if (!String(text).trim() && !image && !video) return bad(res, 400, 'story needs text, image or video');
    if (image && !validImageDataUri(image)) return bad(res, 400, 'image must be valid and under 2MB');
    if (video && !validVideoDataUri(video)) return bad(res, 400, 'video must be MP4/WebM under 8MB');
    if (type === 'text' && !String(content).trim() && !images.length && !video && quote_id == null) return bad(res, 400, 'post is empty');
    const post = await db.createPost({ user_id: req.user.id, type: 'code', content: String(text).trim(),
      code: JSON.stringify({ v: 1, bg: ['green','dark','purple','orange'].includes(bg) ? bg : 'green' }),
      code_lang: STORY_LANG, reply_policy: 'everyone', disclose_paid: false, disclose_ai: false,
      community_id: null, quote_id: null, created_at: new Date().toISOString() });
    if (image || video) await db.addPostImages(post.id, [video || image]);
    res.status(201).json({ story: await storyPayload(post, req.user) });
  } catch (e) { console.error(e); bad(res, 500, 'could not create story'); }
});
app.post('/api/stories/:id/react', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const post = await db.getPostById(req.params.id);
    if (!post || !isStoryPost(post) || Date.parse(post.created_at) < Date.now() - STORY_TTL_MS) return bad(res, 404, 'story not found');
    const kind = req.body?.kind;
    if (!['like','love','laugh','wow','sad','care','angry'].includes(kind)) return bad(res, 400, 'invalid reaction');
    await db.setReaction(post.id, req.user.id, kind);
    const counts = await db.countReactionsBulk([post.id]);
    res.json({ ok: true, reactions: counts[post.id] || {}, myReaction: kind });
  } catch (e) { console.error(e); bad(res, 500, 'could not react'); }
});
app.delete('/api/stories/:id', requireAuth, requireOnboarded, async (req, res) => {
  const post = await db.getPostById(req.params.id);
  if (!post || !isStoryPost(post)) return bad(res, 404, 'story not found');
  if (post.user_id !== req.user.id && userRole(req.user) === 'user') return bad(res, 403, 'not allowed');
  await db.deletePost(post.id);
  res.json({ ok: true });
});

// ---- per-post analytics: owner-only totals + a 14-day daily chart ----
app.get('/api/posts/:id/stats', requireAuth, requireOnboarded, async (req, res) => {
  const post = await db.getPostById(req.params.id);
  if (!post) return bad(res, 404, 'post not found');
  if (post.user_id !== req.user.id) return bad(res, 403, 'only the post author can see its stats');
  res.json({ post_id: post.id, ...(await db.getPostStats(post.id)) });
});

app.post('/api/posts', requireAuth, requireOnboarded, async (req, res) => {
  try {
    let { type, content = '', code = null, codeLang = null, pollOptions = [], images = [], video = null, scheduledFor = null, replyPolicy = 'everyone', disclosePaid = false, discloseAi = false, community_id = null, quote_id = null } = req.body || {};
    if (!content && req.body && req.body.text) content = req.body.text;
    if (!['text', 'code', 'poll'].includes(type)) return bad(res, 400, 'type must be text, code or poll');
    if (String(content).length > 500) return bad(res, 400, 'post text is limited to 500 characters');
    if (type === 'code') {
      if (!code || String(code).length > 4000) return bad(res, 400, 'code is required (max 4000 characters)');
      if (codeLang && String(codeLang).length > 30) return bad(res, 400, 'language name is too long');
    }
    if (type === 'poll') {
      if (!Array.isArray(pollOptions) || pollOptions.length < 2 || pollOptions.length > 4) return bad(res, 400, 'a poll needs 2-4 options');
      if (pollOptions.some((o) => !o || String(o).length > 40)) return bad(res, 400, 'poll options are limited to 40 characters each');
    }
    if (!Array.isArray(images) || images.length > 4) return bad(res, 400, 'at most 4 images per post');
    if (images.some((im) => !validImageDataUri(im))) return bad(res, 400, 'images must be valid images under 2MB each');
    if (video && !validVideoDataUri(video)) return bad(res, 400, 'video must be MP4/WebM under 8MB');
    if (type === 'text' && !String(content).trim() && !images.length && !video && quote_id == null) return bad(res, 400, 'post is empty');
    if (!REPLY_POLICIES.includes(replyPolicy)) return bad(res, 400, 'invalid reply policy');
    let communityId = null;
    if (community_id != null && community_id !== '') {
      const comm = await db.getCommunityById(community_id);
      if (!comm) return bad(res, 400, 'community not found');
      communityId = comm.id;
    }
    // Quote: the quoted post must exist and be visible to the quoter
    // (a scheduled post can only be quoted by its own author — same
    // visibility rule as GET /api/posts/:id). No cycles are possible:
    // a post can only quote a post that already exists.
    let quoteId = null, quoted = null;
    if (quote_id != null && quote_id !== '') {
      quoted = await db.getPostById(quote_id);
      if (!quoted) return bad(res, 400, 'quoted post not found');
      if (quoted.created_at > new Date().toISOString() && quoted.user_id !== req.user.id) return bad(res, 400, 'quoted post not found');
      quoteId = quoted.id;
    }
    let createdAt = new Date().toISOString();
    if (scheduledFor) {
      const when = new Date(scheduledFor);
      if (Number.isNaN(when.getTime())) return bad(res, 400, 'invalid scheduled time');
      if (when.getTime() <= Date.now()) return bad(res, 400, 'scheduled time must be in the future');
      createdAt = when.toISOString(); // artifact rule: created_at is the scheduled instant
    }
    const post = await db.createPost({
      user_id: req.user.id, type, content: String(content),
      code: type === 'code' ? String(code) : null,
      code_lang: type === 'code' ? (codeLang ? String(codeLang) : null) : null,
      reply_policy: replyPolicy, disclose_paid: !!disclosePaid, disclose_ai: !!discloseAi,
      community_id: communityId, quote_id: quoteId,
      created_at: createdAt,
    });
    if (type === 'poll') await db.addPollOptions(post.id, pollOptions.map(String));
    if (images.length) await db.addPostImages(post.id, images);
    if (video) await db.addPostImages(post.id, [video]);
    // Quoting notifies the quoted author (once); if the comment also
    // @mentions them, the quote notification stands alone — no double.
    const skipMentions = new Set([req.user.id]);
    if (quoted) {
      await notifyUser(quoted.user_id, req.user.id, 'quote', { postId: post.id });
      skipMentions.add(quoted.user_id);
    }
    await notifyMentions(content, req.user.id, { postId: post.id }, skipMentions);
    res.status(201).json({ post: (await enrichPosts([post], req.user))[0] });
  } catch (e) { console.error(e); bad(res, 500, 'could not create post'); }
});

app.delete('/api/posts/:id', requireAuth, requireOnboarded, async (req, res) => {
  const post = await db.getPostById(req.params.id);
  if (!post) return bad(res, 404, 'post not found');
  // Owners delete their own posts; admins and moderators delete anyone's.
  if (post.user_id !== req.user.id && userRole(req.user) === 'user') return bad(res, 403, 'not allowed');
  await db.deletePost(post.id);
  if (post.user_id !== req.user.id) audit(req, 'post_delete', 'post', post.id, { author_id: post.user_id });
  res.json({ ok: true });
});

// ---- edit a post (owner or admin only — audit medium: moderators
// keep DELETE, but editing someone else's words is an integrity
// issue, so moderators lose EDIT) ----
// Partial update: only the fields present in the body change. Images
// replace the whole set (max 4, same validation as creation), so an
// author can add pictures to a post that is already live or scheduled
// without deleting and re-creating it.
app.patch('/api/posts/:id', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const post = await db.getPostById(req.params.id);
    if (!post) return bad(res, 404, 'post not found');
    if (post.user_id !== req.user.id && userRole(req.user) !== 'admin') return bad(res, 403, 'not allowed');
    const { content, code, codeLang, images } = req.body || {};
    const patch = {};
    if (content !== undefined) {
      if (String(content).length > 500) return bad(res, 400, 'post text is limited to 500 characters');
      patch.content = String(content);
    }
    if (post.type === 'code' && code !== undefined) {
      if (!code || String(code).length > 4000) return bad(res, 400, 'code is required (max 4000 characters)');
      patch.code = String(code);
      if (codeLang !== undefined) {
        if (codeLang && String(codeLang).length > 30) return bad(res, 400, 'language name is too long');
        patch.code_lang = codeLang ? String(codeLang) : null;
      }
    }
    if (images !== undefined) {
      if (!Array.isArray(images) || images.length > 4) return bad(res, 400, 'at most 4 images per post');
      if (images.some((im) => !validImageDataUri(im))) return bad(res, 400, 'images must be valid images under 2MB each');
    }
    if (Object.keys(patch).length) await db.updatePost(post.id, patch);
    if (images !== undefined) await db.replacePostImages(post.id, images);
    if (post.user_id !== req.user.id) audit(req, 'post_edit', 'post', post.id, { author_id: post.user_id });
    res.json({ post: (await enrichPosts([await db.getPostById(post.id)], req.user))[0] });
  } catch (e) { console.error(e); bad(res, 500, 'could not edit post'); }
});

app.get('/api/scheduled', requireAuth, requireOnboarded, async (req, res) => {
  const posts = await db.listScheduledPosts(req.user.id);
  res.json({ posts: await enrichPosts(posts, req.user) });
});
app.delete('/api/scheduled/:id', requireAuth, requireOnboarded, async (req, res) => {
  const post = await db.getPostById(req.params.id);
  if (!post) return bad(res, 404, 'post not found');
  if (post.user_id !== req.user.id) return bad(res, 403, 'not allowed');
  if (post.created_at <= new Date().toISOString()) return bad(res, 400, 'this post is already published');
  await db.deletePost(post.id);
  res.json({ ok: true });
});

// ---- comments (reply policy enforced server-side) ----
app.get('/api/posts/:id/comments', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const post = await db.getPostById(req.params.id);
  if (!post) return bad(res, 404, 'post not found');
  // Opening the comments counts as viewing the post too (same rules as
  // GET /api/posts/:id: never the author, never a scheduled post).
  if (req.user && req.user.id !== post.user_id && post.created_at <= new Date().toISOString()) {
    db.recordPostView(post.id, req.user.id).catch((e) => console.error('[post-view] failed:', e.message));
  }
  const comments = await db.listComments(post.id);
  const authors = await db.getUsersByIds([...new Set(comments.map((c) => c.user_id))]);
  const visMap = await photoVisibilityMap(db, req.user?.id || null, authors);
  const map = new Map(authors.map((a) => [a.id, publicUser(a, req.user?.id || null, visMap)]));
  const ids = comments.map((c) => c.id);
  const [counts, mine, vLikes] = await Promise.all([
    db.countCommentReactionsBulk(ids),
    req.user ? db.getCommentReactionsBulk(ids, req.user.id) : Promise.resolve({}),
    db.countVerifiedCommentLikesBulk(ids),
  ]);
  const pinnedId = post.pinned_comment_id ?? null;
  res.json({
    pinned_comment_id: pinnedId,
    canPinComment: !!(req.user && req.user.verified && Number(req.user.id) === Number(post.user_id)),
    comments: comments.map((c) => ({
      ...c,
      author: map.get(c.user_id) || null,
      reactions: Object.fromEntries(REACTION_KINDS.map((k) => [k, (counts[c.id] || {})[k] || 0])),
      verifiedLikes: vLikes[c.id] || 0,
      pinned: pinnedId != null && Number(c.id) === Number(pinnedId),
      myReaction: mine[c.id] ?? null,
    })),
  });
});

app.post('/api/posts/:id/comments', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const post = await db.getPostById(req.params.id);
    if (!post) return bad(res, 404, 'post not found');
    if (post.created_at > new Date().toISOString()) return bad(res, 404, 'post not found');
    const { content, parent_id } = req.body || {};
    if (!content || !String(content).trim()) return bad(res, 400, 'comment is required');
    if (String(content).length > 500) return bad(res, 400, 'comment is limited to 500 characters');
    let parentId = null;
    if (parent_id != null && parent_id !== '') {
      const parent = await db.getCommentById(parent_id);
      if (!parent) return bad(res, 404, 'parent comment not found');
      if (parent.post_id !== post.id) return bad(res, 400, 'parent comment belongs to another post');
      parentId = parent.id;
    }
    if (!(await canReplyToPost(post, req.user))) {
      return bad(res, 403, 'the author limited who can reply to this post');
    }
    const comment = await db.addComment(post.id, req.user.id, String(content).trim(), parentId);
    // Notify: the post author gets 'comment' — unless they are the one
    // being replied to, in which case 'reply' covers it (one per user).
    const notified = new Set([req.user.id]);
    if (parentId) {
      const parent = await db.getCommentById(parentId);
      if (parent && parent.user_id !== req.user.id) {
        await notifyUser(parent.user_id, req.user.id, 'reply', { postId: post.id, commentId: comment.id });
        notified.add(parent.user_id);
      }
    }
    if (post.user_id !== req.user.id && !notified.has(post.user_id)) {
      await notifyUser(post.user_id, req.user.id, 'comment', { postId: post.id, commentId: comment.id });
      notified.add(post.user_id);
    }
    await notifyMentions(content, req.user.id, { postId: post.id, commentId: comment.id }, notified);
    res.status(201).json({ comment: { ...comment, author: publicUser(req.user, req.user.id), reactions: Object.fromEntries(REACTION_KINDS.map((k) => [k, 0])), verifiedLikes: 0, pinned: false, myReaction: null } });
  } catch (e) { console.error(e); bad(res, 500, 'could not add comment'); }
});

// Verified perk: pin ONE comment at the top of your own post's
// comments (comment_id null unpins; pinning another replaces it).
// Only the post owner, and only while verified — enforced here, the
// client button is just a convenience.
app.post('/api/posts/:id/pin-comment', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const post = await db.getPostById(req.params.id);
    if (!post) return bad(res, 404, 'post not found');
    if (Number(post.user_id) !== Number(req.user.id)) return bad(res, 403, 'you can only pin a comment on your own post');
    if (!req.user.verified) return bad(res, 403, 'pinning a comment is a verified-account perk');
    const raw = (req.body || {}).comment_id;
    let commentId = null;
    if (raw != null && raw !== '') {
      const comment = await db.getCommentById(raw);
      if (!comment) return bad(res, 404, 'comment not found');
      if (Number(comment.post_id) !== Number(post.id)) return bad(res, 400, 'comment belongs to another post');
      commentId = comment.id;
    }
    await db.updatePost(post.id, { pinned_comment_id: commentId });
    res.json({ ok: true, pinned_comment_id: commentId });
  } catch (e) { console.error(e); bad(res, 500, 'could not pin comment'); }
});

// Edit your own comment — the edited badge comes from updated_at.
app.patch('/api/comments/:id', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const comment = await db.getCommentById(req.params.id);
    if (!comment) return bad(res, 404, 'comment not found');
    if (comment.user_id !== req.user.id) return bad(res, 403, 'you can only edit your own comment');
    const { content } = req.body || {};
    if (!content || !String(content).trim()) return bad(res, 400, 'comment is required');
    if (String(content).length > 500) return bad(res, 400, 'comment is limited to 500 characters');
    const updated = await db.updateComment(comment.id, req.user.id, String(content).trim());
    if (!updated) return bad(res, 404, 'comment not found');
    const counts = (await db.countCommentReactionsBulk([comment.id]))[comment.id] || {};
    const mine = await db.getCommentReactionsBulk([comment.id], req.user.id);
    res.json({ comment: { ...updated, author: publicUser(req.user, req.user.id), reactions: Object.fromEntries(REACTION_KINDS.map((k) => [k, counts[k] || 0])), myReaction: mine[comment.id] ?? null } });
  } catch (e) { console.error(e); bad(res, 500, 'could not edit comment'); }
});

// Reactions on a comment — same kinds and semantics as post reactions.
app.post('/api/comments/:id/react', requireAuth, requireOnboarded, async (req, res) => {
  const comment = await db.getCommentById(req.params.id);
  if (!comment) return bad(res, 404, 'comment not found');
  const { kind } = req.body || {};
  if (kind !== null && !REACTION_KINDS.includes(kind)) return bad(res, 400, 'invalid reaction');
  await db.setCommentReaction(comment.id, req.user.id, kind ?? null);
  if (kind) await notifyUser(comment.user_id, req.user.id, kind === 'like' ? 'like' : 'reaction', { postId: comment.post_id, commentId: comment.id });
  const counts = (await db.countCommentReactionsBulk([comment.id]))[comment.id] || {};
  const vLikes = (await db.countVerifiedCommentLikesBulk([comment.id]))[comment.id] || 0;
  res.json({ reactions: Object.fromEntries(REACTION_KINDS.map((k) => [k, counts[k] || 0])), verifiedLikes: vLikes, myReaction: kind ?? null });
});

// ---- reactions / polls / reposts / bookmarks ----
app.post('/api/posts/:id/react', requireAuth, requireOnboarded, async (req, res) => {
  const post = await db.getPostById(req.params.id);
  if (!post) return bad(res, 404, 'post not found');
  const { kind } = req.body || {};
  if (kind !== null && !REACTION_KINDS.includes(kind)) return bad(res, 400, 'invalid reaction');
  await db.setReaction(post.id, req.user.id, kind ?? null);
  if (kind) await notifyUser(post.user_id, req.user.id, kind === 'like' ? 'like' : 'reaction', { postId: post.id });
  const counts = (await db.countReactionsBulk([post.id]))[post.id] || {};
  const vLikes = (await db.countVerifiedLikesBulk([post.id]))[post.id] || 0;
  res.json({ reactions: Object.fromEntries(REACTION_KINDS.map((k) => [k, counts[k] || 0])), verifiedLikes: vLikes, myReaction: kind ?? null });
});

// ---- AI code explainer ("اشرح الكود") ----
// A code post gets explained once in Arabic by Gemini (free tier) and the
// explanation is cached in post_explanations, so every later reader gets
// it instantly without another model call. Without GEMINI_API_KEY the
// endpoint answers 503 so the client can say the setup is still pending.
app.post('/api/posts/:id/explain', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const post = await db.getPostById(req.params.id);
    if (!post) return bad(res, 404, 'post not found');
    if (post.type !== 'code' || !post.code) return bad(res, 400, 'only code posts can be explained');
    const cached = await db.getPostExplanation(post.id);
    if (cached) return res.json({ explanation: cached.explanation, cached: true, model: cached.model || null });
    if (!geminiConfigured()) return bad(res, 503, 'AI explanations are not configured yet');
    const text = await explainCode({ code: post.code, lang: post.code_lang });
    const saved = await db.savePostExplanation(post.id, text, process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite');
    res.json({ explanation: saved.explanation, cached: false, model: saved.model || null });
  } catch (e) { console.error(e); bad(res, e.status || 502, e.message || 'could not explain this code'); }
});

// ---- "اسأل كوبي" full AI chat ----
// Same free Gemini key as the code explainer. Each user gets 20 messages
// a day (counted server-side from ai_messages) so one heavy user can't
// eat the free tier for everyone. Verified perk: 60 a day. History sent
// to the model is capped at the last 20 messages inside lib/gemini.js.
const AI_DAILY_LIMIT = 20;
const AI_DAILY_LIMIT_VERIFIED = 60;
const AI_MAX_MESSAGE = 4000;
function aiLimitFor(user) { return user && user.verified ? AI_DAILY_LIMIT_VERIFIED : AI_DAILY_LIMIT; }
function aiDayStartIso() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}
async function aiRemainingFor(user) {
  const used = await db.countAiUserMessagesToday(user.id, aiDayStartIso());
  return Math.max(0, aiLimitFor(user) - used);
}
app.get('/api/ai/status', requireAuth, requireOnboarded, async (req, res) => {
  try {
    res.json({ configured: geminiConfigured(), limit: aiLimitFor(req.user), remaining: await aiRemainingFor(req.user) });
  } catch (e) { console.error(e); bad(res, 502, 'could not load AI status'); }
});
app.get('/api/ai/chats', requireAuth, requireOnboarded, async (req, res) => {
  try {
    res.json({ chats: await db.listAiChats(req.user.id) });
  } catch (e) { console.error(e); bad(res, 502, 'could not load chats'); }
});
app.post('/api/ai/chat', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const message = String((req.body || {}).message || '').trim();
    if (!message) return bad(res, 400, 'write a message first');
    if (message.length > AI_MAX_MESSAGE) return bad(res, 400, 'message is too long');
    if (!geminiConfigured()) return bad(res, 503, 'AI chat is not configured yet');
    if ((await aiRemainingFor(req.user)) <= 0) return bad(res, 429, 'خلّصت رسايلك النهاردة — تعالى بكرة تكمل مع كوبي');
    let chat = null;
    const chatId = (req.body || {}).chatId;
    if (chatId) {
      chat = await db.getAiChatById(chatId);
      if (!chat || chat.user_id !== req.user.id) return bad(res, 404, 'chat not found');
    } else {
      chat = await db.createAiChat(req.user.id, message.slice(0, 40));
    }
    await db.addAiMessage(chat.id, 'user', message);
    const history = (await db.listAiMessages(chat.id)).slice(-20).map((m) => ({ role: m.role, content: m.content }));
    let reply;
    try {
      reply = await chatWithKoby({ messages: history });
    } catch (e) {
      if (e.status === 429) return bad(res, 429, 'كوبي مشغول دلوقتي — حاول بعد شوية');
      throw e;
    }
    await db.addAiMessage(chat.id, 'assistant', reply);
    await db.touchAiChat(chat.id);
    res.json({ reply, chatId: chat.id, remaining: await aiRemainingFor(req.user) });
  } catch (e) { console.error(e); bad(res, e.status || 502, e.message || 'could not chat with Koby'); }
});
app.get('/api/ai/chats/:id', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const chat = await db.getAiChatById(req.params.id);
    if (!chat || chat.user_id !== req.user.id) return bad(res, 404, 'chat not found');
    res.json({ chat, messages: await db.listAiMessages(chat.id) });
  } catch (e) { console.error(e); bad(res, 502, 'could not load chat'); }
});
app.delete('/api/ai/chats/:id', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const chat = await db.getAiChatById(req.params.id);
    if (!chat || chat.user_id !== req.user.id) return bad(res, 404, 'chat not found');
    await db.deleteAiChat(chat.id);
    res.json({ ok: true });
  } catch (e) { console.error(e); bad(res, 502, 'could not delete chat'); }
});

app.post('/api/posts/:id/vote', requireAuth, requireOnboarded, async (req, res) => {
  const post = await db.getPostById(req.params.id);
  if (!post) return bad(res, 404, 'post not found');
  if (post.type !== 'poll') return bad(res, 400, 'this post has no poll');
  const { optionId } = req.body || {};
  const options = (await db.listPollOptionsBulk([post.id]))[post.id] || [];
  if (!options.some((o) => o.id === Number(optionId))) return bad(res, 400, 'invalid poll option');
  await db.setPollVote(post.id, req.user.id, Number(optionId));
  const counts = (await db.countPollVotesBulk([post.id]))[post.id] || {};
  const total = options.reduce((s, o) => s + (counts[o.id] || 0), 0);
  res.json({
    pollOptions: options.map((o) => ({ ...o, votes: counts[o.id] || 0, percent: total ? Math.round(((counts[o.id] || 0) / total) * 100) : 0 })),
    myVote: Number(optionId), totalVotes: total,
  });
});

app.post('/api/posts/:id/repost', requireAuth, requireOnboarded, async (req, res) => {
  const post = await db.getPostById(req.params.id);
  if (!post) return bad(res, 404, 'post not found');
  const reposted = await db.toggleRepost(req.user.id, post.id);
  const counts = (await db.countRepostsBulk([post.id]))[post.id] || 0;
  res.json({ reposted, repostsCount: counts });
});

app.post('/api/posts/:id/bookmark', requireAuth, requireOnboarded, async (req, res) => {
  const post = await db.getPostById(req.params.id);
  if (!post) return bad(res, 404, 'post not found');
  const bookmarked = await db.toggleBookmark(req.user.id, post.id);
  res.json({ bookmarked });
});

app.get('/api/bookmarks', requireAuth, requireOnboarded, async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const posts = await db.listBookmarks(req.user.id, { limit, offset });
  res.json({ posts: await enrichPosts(posts, req.user) });
});

app.post('/api/posts/:id/report', requireAuth, requireOnboarded, async (req, res) => {
  const post = await db.getPostById(req.params.id);
  if (!post) return bad(res, 404, 'post not found');
  const { reason } = req.body || {};
  if (!reason || String(reason).trim().length < 3) return bad(res, 400, 'a reason is required');
  const report = await db.createReport({ reporter_id: req.user.id, post_id: post.id, reason: String(reason).trim() });
  await notifyAdmins('admin_report', req.user.id, ['admin', 'moderator'], { postId: post.id });
  res.status(201).json({ report });
});

app.post('/api/users/:id/report', requireAuth, requireOnboarded, async (req, res) => {
  const target = await db.getUserById(req.params.id);
  if (!target) return bad(res, 404, 'user not found');
  const { reason } = req.body || {};
  if (!reason || String(reason).trim().length < 3) return bad(res, 400, 'a reason is required');
  const report = await db.createReport({ reporter_id: req.user.id, reported_user_id: target.id, reason: String(reason).trim() });
  await notifyAdmins('admin_report', req.user.id, ['admin', 'moderator'], { targetId: target.id });
  res.status(201).json({ report });
});

// ---- trends & search ----
// Shared by /api/trends and /api/explore.
async function computeTrends() {
  const contents = await db.listRecentContents(200);
  const counts = new Map();
  for (const text of contents) {
    for (const m of text.match(/#[\p{L}\p{N}_]+/gu) || []) {
      counts.set(m, (counts.get(m) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([tag, count]) => ({ tag, count }));
}
app.get('/api/trends', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  res.json({ trends: await computeTrends() });
});

app.get('/api/search', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json({ users: [], posts: [], jobs: [], articles: [] });
  const type = String(req.query.type || 'all');
  if (!['all', 'posts', 'users', 'jobs', 'articles'].includes(type)) return bad(res, 400, 'type must be all, posts, users, jobs or articles');
  const sort = String(req.query.sort || 'recent');
  if (!['recent', 'popular'].includes(sort)) return bad(res, 400, 'sort must be recent or popular');
  const codeLang = req.query.codeLang ? String(req.query.codeLang).trim().slice(0, 30) : null;
  const [users, posts, jobs, articles] = await Promise.all([
    (type === 'all' || type === 'users') ? db.searchUsers(q, { limit: 20 }) : Promise.resolve([]),
    (type === 'all' || type === 'posts') ? db.searchPosts(q, { limit: 30, codeLang, sort }) : Promise.resolve([]),
    (type === 'all' || type === 'jobs') ? db.searchJobs(q, { limit: 20 }) : Promise.resolve([]),
    (type === 'all' || type === 'articles') ? db.searchArticles(q, { limit: 20 }) : Promise.resolve([]),
  ]);
  const enrichedJobs = jobs.length ? await enrichJobs(jobs, req.user || null) : [];
  const articleAuthors = articles.length
    ? await db.getUsersByIds([...new Set(articles.map((a) => a.user_id))]) : [];
  const visMap = await photoVisibilityMap(db, req.user?.id || null, users.concat(articleAuthors));
  const aMap = new Map(articleAuthors.map((u) => [u.id, publicUser(u, req.user?.id || null, visMap)]));
  res.json({
    users: users.map((u) => publicUser(u, req.user?.id || null, visMap)),
    posts: await enrichPosts(posts, req.user || null),
    jobs: enrichedJobs,
    articles: articles.map((a) => ({ ...a, author: aMap.get(a.user_id) || null })),
  });
});

// ---- profiles ----
app.get('/api/profile/links', requireAuth, requireOnboarded, async (req, res) => {
  res.json({ links: await db.listLinks(req.user.id) });
});
app.get('/api/profile/:handle', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  // Resolves through the handle history too, so old profile links
  // (#/profile/<old-handle>) keep working after a username change.
  const user = await db.resolveHandle(req.params.handle);
  if (!user || user.suspended) return bad(res, 404, 'user not found');
  const isOwner = !!req.user && req.user.id === user.id;
  // Profile views: one per viewer per day, never for your own profile.
  // Awaited (one cheap write) so a following analytics read sees it.
  if (req.user && !isOwner) {
    try { await db.recordProfileView(user.id, req.user.id); } catch (e) { console.error('[profile-view] failed:', e.message); }
  }
  const [followers, following, postsCount, posts, links, interests, isFollowing, petRow] = await Promise.all([
    db.countFollowers(user.id),
    db.countFollowing(user.id),
    db.countUserPosts(user.id),
    db.listUserPosts(user.id, { viewerId: req.user?.id || null, limit: 50, includeScheduled: isOwner }),
    db.listLinks(user.id),
    isOwner ? db.listInterests(user.id) : Promise.resolve([]),
    req.user ? db.isFollowing(req.user.id, user.id) : Promise.resolve(false),
    // Pets switch off: profile carries no pet.
    PETS_ENABLED ? db.getPetByUserId(user.id) : Promise.resolve(null),
  ]);
  const visMap = isOwner ? null : await photoVisibilityMap(db, req.user?.id || null, [user]);
  const profile = isOwner ? privateUser(user) : publicUser(user, req.user?.id || null, visMap);
  res.json({
    profile,
    // A hidden pet does not appear on the profile for anyone but its owner.
    pet: (isOwner || !petRow?.hidden) ? publicPet(petRow) : null,
    stats: { followers, following, posts: postsCount },
    posts: await enrichPosts(posts, req.user || null),
    links, interests, isFollowing,
  });
});

app.post('/api/profile', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const { name, bio, location, website, birthDate, gender, discoverableByEmail, avatar_visibility, cover_visibility, handle, geo_lat, geo_lng, geo_label } = req.body || {};
    const patch = {};
    // Username change (edit profile): at most once per 30 days, enforced
    // here from users.username_changed_at — the client only shows the
    // countdown. The old handle is recorded in user_handle_history
    // first, so old profile links keep resolving and nobody else can
    // ever take it. The official @coders account can never change its
    // handle, and a handle that matches a company handle is refused
    // (company handles never change).
    if (handle !== undefined) {
      const cleanHandle = String(handle).toLowerCase();
      if (cleanHandle !== req.user.handle) {
        if (req.user.email === OFFICIAL_EMAIL) return bad(res, 400, 'the official account handle cannot be changed');
        if (!HANDLE_RE.test(cleanHandle)) return bad(res, 400, 'handle must be 3-24 lowercase letters, digits or _');
        const lastChanged = req.user.username_changed_at ? new Date(req.user.username_changed_at).getTime() : 0;
        if (lastChanged && Date.now() - lastChanged < USERNAME_CHANGE_MS) {
          const next = new Date(lastChanged + USERNAME_CHANGE_MS);
          return bad(res, 400, 'username can only be changed once every 30 days', { nextChangeAt: next.toISOString() });
        }
        const taken = await db.getUserByHandle(cleanHandle);
        if (taken && taken.id !== req.user.id) return bad(res, 400, 'this handle is already taken');
        const oldOwner = await db.getUserByOldHandle(cleanHandle);
        if (oldOwner && oldOwner.id !== req.user.id) return bad(res, 400, 'this handle is already taken');
        const company = await db.getCompanyByHandle(cleanHandle);
        if (company) return bad(res, 400, 'this handle is already taken');
        try {
          await db.recordHandleHistory(req.user.id, req.user.handle);
        } catch (e) {
          // Pre-migration DBs have no history table: fail the handle
          // change loudly instead of silently dropping it.
          if (/user_handle_history|username_changed_at/.test(e.message || '')) return bad(res, 400, 'username change is not available yet');
          throw e;
        }
        patch.handle = cleanHandle;
        patch.username_changed_at = new Date().toISOString();
      }
    }
    if (name !== undefined) {
      if (String(name).trim().length < 2) return bad(res, 400, 'name is required (at least 2 characters)');
      patch.name = String(name).trim();
    }
    if (bio !== undefined) {
      if (String(bio).length > 160) return bad(res, 400, 'bio is limited to 160 characters');
      patch.bio = String(bio);
    }
    if (location !== undefined) {
      if (String(location).length > 60) return bad(res, 400, 'location is limited to 60 characters');
      patch.location = String(location);
    }
    if (website !== undefined) {
      if (String(website).length > 120) return bad(res, 400, 'website is limited to 120 characters');
      // Security (audit medium): javascript:/data: links in a profile
      // would execute when another user taps them.
      if (String(website).trim() !== '' && !isSafeHttpUrl(String(website).trim())) return bad(res, 400, 'website must start with http:// or https://');
      patch.website = String(website);
    }
    if (birthDate !== undefined) {
      if (birthDate && Number.isNaN(Date.parse(birthDate))) return bad(res, 400, 'invalid birth date');
      patch.dob = birthDate || null;
    }
    if (gender !== undefined) {
      if (gender && !['male', 'female'].includes(gender)) return bad(res, 400, 'gender must be male or female');
      patch.gender = gender || null;
    }
    if (discoverableByEmail !== undefined) patch.discoverable_by_email = !!discoverableByEmail;
    // Optional private location for place-targeted ads. Only stored
    // when the user explicitly picks a point in their profile; never
    // shown to anyone else (stripped from publicUser). Sending nulls
    // clears it.
    if (geo_lat !== undefined || geo_lng !== undefined) {
      if (geo_lat == null && geo_lng == null) { patch.geo_lat = null; patch.geo_lng = null; patch.geo_label = null; }
      else {
        const la = Number(geo_lat), ln = Number(geo_lng);
        if (!Number.isFinite(la) || !Number.isFinite(ln) || la < -90 || la > 90 || ln < -180 || ln > 180) return bad(res, 400, 'invalid location point');
        patch.geo_lat = Math.round(la * 1e5) / 1e5; patch.geo_lng = Math.round(ln * 1e5) / 1e5;
        patch.geo_label = geo_label ? String(geo_label).trim().slice(0, 80) : null;
      }
    }
    if (avatar_visibility !== undefined) {
      if (typeof avatar_visibility !== 'string' || normalizePhotoVisibility(avatar_visibility) !== avatar_visibility) return bad(res, 400, 'invalid avatar visibility');
      patch.avatar_visibility = avatar_visibility;
    }
    if (cover_visibility !== undefined) {
      if (typeof cover_visibility !== 'string' || normalizePhotoVisibility(cover_visibility) !== cover_visibility) return bad(res, 400, 'invalid cover visibility');
      patch.cover_visibility = cover_visibility;
    }
    let user;
    try {
      user = await db.updateUser(req.user.id, patch);
    } catch (e) {
      // Pre-migration DBs have no username_changed_at column: fail the
      // handle change loudly instead of saving the rest and pretending
      // the handle changed.
      if (patch.handle !== undefined && /username_changed_at/.test(e.message || '')) return bad(res, 400, 'username change is not available yet');
      // Pre-migration DBs have no visibility columns: save everything
      // else instead of failing the whole profile edit.
      if ((patch.avatar_visibility !== undefined || patch.cover_visibility !== undefined) && /avatar_visibility|cover_visibility/.test(e.message || '')) {
        const { avatar_visibility: _av, cover_visibility: _cv, ...rest } = patch;
        user = await db.updateUser(req.user.id, rest);
      } else if ((patch.geo_lat !== undefined) && /geo_lat|geo_lng|geo_label/.test(e.message || '')) {
        return bad(res, 400, 'location is not available yet');
      } else throw e;
    }
    res.json({ user: privateUser(user) });
  } catch (e) { console.error(e); bad(res, 500, 'could not update profile'); }
});

app.post('/api/profile/avatar', requireAuth, requireOnboarded, async (req, res) => {
  const { image } = req.body || {};
  if (!validImageDataUri(image)) return bad(res, 400, 'avatar must be an image under 2MB');
  const user = await db.updateUser(req.user.id, { avatar: image });
  res.json({ user: privateUser(user) });
});

app.post('/api/profile/cover', requireAuth, requireOnboarded, async (req, res) => {
  const { image } = req.body || {};
  if (!validImageDataUri(image)) return bad(res, 400, 'cover photo must be an image under 2MB');
  const user = await db.updateUser(req.user.id, { cover: image });
  res.json({ user: privateUser(user) });
});

app.delete('/api/profile/cover', requireAuth, requireOnboarded, async (req, res) => {
  const user = await db.updateUser(req.user.id, { cover: null });
  res.json({ user: privateUser(user) });
});

app.post('/api/profile/links', requireAuth, requireOnboarded, async (req, res) => {
  const { links } = req.body || {};
  if (!Array.isArray(links) || links.length > 12) return bad(res, 400, 'at most 12 links');
  for (const l of links) {
    if (!LINK_PLATFORMS.includes(l.platform)) return bad(res, 400, `unknown platform: ${l.platform}`);
    if (!l.url || String(l.url).length > 300) return bad(res, 400, 'each link needs a URL');
  }
  await db.replaceLinks(req.user.id, links);
  res.json({ links: await db.listLinks(req.user.id) });
});

// ---- portfolio (CV): skills / experience / projects ----
// Public read by handle; writes are owner-only (the delete methods are
// scoped to req.user.id, so deleting someone else's row is a 404).
// The profile page loads this separately from GET /api/profile/:handle
// (one parallel fetch) so the profile response stays unchanged.
function validHttpUrl(u) {
  return /^https?:\/\/\S{1,300}$/.test(String(u || ''));
}
app.get('/api/profile/:handle/portfolio', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const user = await db.resolveHandle(req.params.handle);
  if (!user || user.suspended) return bad(res, 404, 'user not found');
  res.json(await db.getPortfolio(user.id));
});
app.post('/api/profile/skills', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const skill = String(req.body?.skill || '').trim();
    if (!skill || skill.length > 50) return bad(res, 400, 'skill is required (1-50 characters)');
    if ((await db.countSkills(req.user.id)) >= 20) return bad(res, 400, 'at most 20 skills');
    const row = await db.addSkill(req.user.id, skill);
    if (!row) return bad(res, 400, 'skill already added');
    res.status(201).json({ skill: row });
  } catch (e) { console.error(e); bad(res, 500, 'could not add skill'); }
});
app.delete('/api/profile/skills/:id', requireAuth, requireOnboarded, async (req, res) => {
  const ok = await db.deleteSkill(req.user.id, req.params.id);
  if (!ok) return bad(res, 404, 'skill not found');
  res.json({ ok: true });
});
app.post('/api/profile/experience', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const { title, company, start_date, end_date = null, description = '' } = req.body || {};
    if (!title || String(title).trim().length < 1 || String(title).length > 100) return bad(res, 400, 'title is required (1-100 characters)');
    if (!company || String(company).trim().length < 1 || String(company).length > 100) return bad(res, 400, 'company is required (1-100 characters)');
    if (!start_date || Number.isNaN(Date.parse(start_date))) return bad(res, 400, 'a valid start date is required');
    if (end_date && Number.isNaN(Date.parse(end_date))) return bad(res, 400, 'end date is invalid');
    if (end_date && new Date(end_date) < new Date(start_date)) return bad(res, 400, 'end date cannot be before the start date');
    if (String(description).length > 500) return bad(res, 400, 'description is limited to 500 characters');
    const row = await db.addExperience(req.user.id, {
      title: String(title).trim(), company: String(company).trim(),
      start_date: String(start_date).slice(0, 10),
      end_date: end_date ? String(end_date).slice(0, 10) : null,
      description: String(description).trim(),
    });
    res.status(201).json({ experience: row });
  } catch (e) { console.error(e); bad(res, 500, 'could not add experience'); }
});
app.delete('/api/profile/experience/:id', requireAuth, requireOnboarded, async (req, res) => {
  const ok = await db.deleteExperience(req.user.id, req.params.id);
  if (!ok) return bad(res, 404, 'experience not found');
  res.json({ ok: true });
});
app.post('/api/profile/projects', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const { title, description = '', url = null } = req.body || {};
    if (!title || String(title).trim().length < 1 || String(title).length > 100) return bad(res, 400, 'title is required (1-100 characters)');
    if (String(description).length > 500) return bad(res, 400, 'description is limited to 500 characters');
    if (url && !validHttpUrl(url)) return bad(res, 400, 'url must be a valid http(s) URL');
    const row = await db.addProject(req.user.id, {
      title: String(title).trim(), description: String(description).trim(),
      url: url ? String(url).trim() : null,
    });
    res.status(201).json({ project: row });
  } catch (e) { console.error(e); bad(res, 500, 'could not add project'); }
});
app.delete('/api/profile/projects/:id', requireAuth, requireOnboarded, async (req, res) => {
  const ok = await db.deleteProject(req.user.id, req.params.id);
  if (!ok) return bad(res, 404, 'project not found');
  res.json({ ok: true });
});

// ---- people / suggestions / follow ----
app.get('/api/people', requireAuth, requireOnboarded, async (req, res) => {
  const people = await db.listPeople(req.user.id, 100);
  const following = new Set(await db.getFollowingIds(req.user.id));
  const visMap = await photoVisibilityMap(db, req.user.id, people);
  res.json({ people: people.map((u) => ({ ...publicUser(u, req.user.id, visMap), isFollowing: following.has(u.id) })) });
});

app.get('/api/suggestions', requireAuth, async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 8, 1), 20);
  const people = await db.listPeople(req.user.id, 100);
  const following = new Set(await db.getFollowingIds(req.user.id));
  const suggestions = people.filter((u) => !following.has(u.id)).slice(0, limit);
  const visMap = await photoVisibilityMap(db, req.user.id, suggestions);
  res.json({ suggestions: suggestions.map((u) => publicUser(u, req.user.id, visMap)) });
});

app.post('/api/users/:id/follow', requireAuth, requireOnboarded, async (req, res) => {
  const target = await db.getUserById(req.params.id);
  if (!target) return bad(res, 404, 'user not found');
  if (target.id === req.user.id) return bad(res, 400, 'you cannot follow yourself');
  const isFollowing = await db.isFollowing(req.user.id, target.id);
  if (isFollowing) await db.unfollow(req.user.id, target.id);
  else {
    await db.follow(req.user.id, target.id);
    await notifyUser(target.id, req.user.id, 'follow');
  }
  res.json({ following: !isFollowing, followers: await db.countFollowers(target.id) });
});

// ---- notifications ----
app.get('/api/notifications', requireAuth, requireOnboarded, async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const rows = await db.listNotifications(req.user.id, { limit });
  const actors = await db.getUsersByIds([...new Set(rows.map((n) => n.actor_id))]);
  const visMap = await photoVisibilityMap(db, req.user.id, actors);
  const map = new Map(actors.map((a) => [a.id, publicUser(a, req.user.id, visMap)]));
  res.json({ notifications: rows.map((n) => ({ ...n, actor: map.get(n.actor_id) || null })), unreadCount: await db.countUnreadNotifications(req.user.id) });
});
app.post('/api/notifications/read', requireAuth, requireOnboarded, async (req, res) => {
  const { id } = req.body || {};
  await db.markNotificationsRead(req.user.id, id ?? null);
  res.json({ unreadCount: await db.countUnreadNotifications(req.user.id) });
});

// ---- admin announcements (broadcasts from the admin to all users) ----
app.get('/api/announcements', requireAuth, requireOnboarded, async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const anns = await db.listAnnouncements(req.user.id, { limit });
  const creators = await db.getUsersByIds([...new Set(anns.map((a) => a.created_by))]);
  const visMap = await photoVisibilityMap(db, req.user.id, creators);
  const map = new Map(creators.map((u) => [u.id, publicUser(u, req.user.id, visMap)]));
  res.json({ announcements: anns.map((a) => ({ ...a, author: map.get(a.created_by) || null })), unreadCount: await db.countUnreadAnnouncements(req.user.id) });
});
app.post('/api/announcements/read', requireAuth, requireOnboarded, async (req, res) => {
  const { id } = req.body || {};
  await db.markAnnouncementRead(req.user.id, id ?? null);
  res.json({ unreadCount: await db.countUnreadAnnouncements(req.user.id) });
});

// ---- Web Push subscriptions (closed-site notifications) ----
app.get('/api/push/config', requireAuth, requireOnboarded, (req, res) => {
  res.json({ configured: pushConfigured(), publicKey: pushConfigured() ? vapidConfig().publicKey : null });
});
app.post('/api/push/subscribe', requireAuth, requireOnboarded, async (req, res) => {
  const sub = validateSubscription(req.body);
  if (!sub) return bad(res, 400, 'invalid push subscription');
  await db.upsertPushSubscription({
    user_id: req.user.id, ...sub,
    user_agent: String(req.headers['user-agent'] || '').slice(0, 300) || null,
  });
  res.status(201).json({ ok: true });
});
app.post('/api/push/unsubscribe', requireAuth, requireOnboarded, async (req, res) => {
  const endpoint = String((req.body || {}).endpoint || '');
  if (endpoint) await db.deletePushSubscription(req.user.id, endpoint);
  res.json({ ok: true });
});

// ---- reminder emails: opt-out + daily cron ----
// Unsubscribe token: HMAC over the user id with the session secret —
// no expiry needed (it only ever turns reminder emails OFF).
function reminderUnsubscribeToken(userId) {
  return crypto.createHmac('sha256', SECRET).update(`reminder-unsubscribe:${userId}`).digest('hex').slice(0, 32);
}
function reminderUnsubscribeUrl(userId) {
  return `${SITE_URL}/api/email/unsubscribe?u=${userId}&t=${reminderUnsubscribeToken(userId)}`;
}
async function handleUnsubscribe(req, res) {
  const userId = Number(req.query.u);
  const token = String(req.query.t || '');
  const want = Number.isInteger(userId) && userId > 0 ? reminderUnsubscribeToken(userId) : '';
  const ok = want && token.length === want.length
    && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(want));
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (!ok) return res.status(400).send('<div dir="rtl" lang="ar" style="font-family:Tahoma,Arial,sans-serif;text-align:center;padding:40px"><h1>كودرز</h1><p>رابط إلغاء الاشتراك مش صحيح.</p></div>');
  await db.updateUser(userId, { reminder_email_opt_out: true });
  return res.send('<div dir="rtl" lang="ar" style="font-family:Tahoma,Arial,sans-serif;text-align:center;padding:40px"><h1>كودرز</h1><p>تمام، مش هنبعتلك رسائل تذكير تاني. تقدر ترجع تفعّلها من إعدادات حسابك في أي وقت.</p><p><a href="' + SITE_URL + '">افتح كودرز</a></p></div>');
}
app.get('/api/email/unsubscribe', handleUnsubscribe);
app.post('/api/email/unsubscribe', handleUnsubscribe); // one-click (List-Unsubscribe-Post)
app.post('/api/email/reminders', requireAuth, requireOnboarded, async (req, res) => {
  const enabled = (req.body || {}).enabled !== false;
  const updated = await db.updateUser(req.user.id, { reminder_email_opt_out: !enabled });
  res.json({ reminderEmails: !updated.reminder_email_opt_out });
});
// Daily Vercel Cron (vercel.json): absent 3+ days, at most one reminder
// per user every 3 days, max 100/run (Resend free daily cap). The claim
// (conditional update of last_reminder_email_at) runs BEFORE sending so
// a retry/concurrent run can never double-send; a failed send releases
// its claim so the user stays eligible next run.
app.get('/api/cron/reminder-emails', async (req, res) => {
  const secret = process.env.CRON_SECRET || '';
  if (!secret) return bad(res, 503, 'cron not configured');
  if (req.headers.authorization !== `Bearer ${secret}`) return bad(res, 401, 'unauthorized');
  if (!mailConfigured()) return res.json({ ok: true, configured: false, candidates: 0, sent: 0, failed: 0 });
  const now = Date.now();
  const absentBefore = new Date(now - 3 * 86400000).toISOString();
  const reminderBefore = absentBefore;
  const candidates = await db.listReminderCandidates({ absentBefore, reminderBefore, limit: 100 });
  let sent = 0, failed = 0, skipped = 0;
  for (const u of candidates) {
    const claimedAt = new Date().toISOString();
    let claimed = false;
    try { claimed = await db.claimReminderEmail(u.id, reminderBefore, claimedAt); } catch (e) { console.error('[reminder] claim failed:', e.message); }
    if (!claimed) { skipped += 1; continue; }
    try {
      await sendReminderEmail({
        to: u.email, name: u.name, siteUrl: SITE_URL,
        unsubscribeUrl: reminderUnsubscribeUrl(u.id),
      });
      sent += 1;
    } catch (e) {
      failed += 1;
      console.error('[reminder] send failed:', e.message);
      try { await db.releaseReminderClaim(u.id, claimedAt); } catch { /* stays claimed; eligible again in 3 days */ }
    }
  }
  res.json({ ok: true, configured: true, candidates: candidates.length, sent, failed, skipped });
});

// ---- direct messages ----
app.get('/api/conversations', requireAuth, requireOnboarded, async (req, res) => {
  const convs = await db.listConversations(req.user.id);
  const others = await db.getUsersByIds([...new Set(convs.map((c) => c.other_id).filter(Boolean))]);
  const visMap = await photoVisibilityMap(db, req.user.id, others);
  const map = new Map(others.map((u) => [u.id, publicUser(u, req.user.id, visMap)]));
  res.json({ conversations: convs.map((c) => ({ ...c, other: map.get(c.other_id) || null })), unreadTotal: convs.reduce((s, c) => s + (c.unread || 0), 0) });
});
app.post('/api/conversations', requireAuth, requireOnboarded, async (req, res) => {
  const { userId } = req.body || {};
  const target = await db.getUserById(userId);
  if (!target) return bad(res, 404, 'user not found');
  if (target.id === req.user.id) return bad(res, 400, 'you cannot message yourself');
  const existing = await db.findConversation(req.user.id, target.id);
  const conv = existing || await db.createConversation(req.user.id, target.id);
  res.status(existing ? 200 : 201).json({ conversation: { ...conv, other: publicUser(target, req.user.id, await photoVisibilityMap(db, req.user.id, [target])), last_message: null, unread: 0 } });
});
app.get('/api/conversations/:id/messages', requireAuth, requireOnboarded, async (req, res) => {
  const conv = await db.getConversationById(req.params.id);
  if (!conv) return bad(res, 404, 'conversation not found');
  if (!(await db.isConversationMember(conv.id, req.user.id))) return bad(res, 403, 'not a member of this conversation');
  const messages = await db.listMessages(conv.id, { limit: 100 });
  await db.markConversationRead(conv.id, req.user.id);
  res.json({ messages });
});
app.post('/api/conversations/:id/messages', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const conv = await db.getConversationById(req.params.id);
    if (!conv) return bad(res, 404, 'conversation not found');
    if (!(await db.isConversationMember(conv.id, req.user.id))) return bad(res, 403, 'not a member of this conversation');
    const { content } = req.body || {};
    if (!content || !String(content).trim() || String(content).length > 2000) return bad(res, 400, 'message must be 1-2000 characters');
    const message = await db.addMessage(conv.id, req.user.id, String(content).trim());
    res.status(201).json({ message });
  } catch (e) { console.error(e); bad(res, 500, 'could not send message'); }
});

// ---- explore (trends + popular posts + suggestions) ----
app.get('/api/explore', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const [trends, popular, suggestions] = await Promise.all([
    computeTrends(),
    db.listPopularPosts(10).then((posts) => enrichPosts(posts, req.user || null)),
    (async () => {
      if (!req.user) return [];
      const people = await db.listPeople(req.user.id, 100);
      const following = new Set(await db.getFollowingIds(req.user.id));
      const suggestions = people.filter((u) => !following.has(u.id)).slice(0, 8);
      const visMap = await photoVisibilityMap(db, req.user.id, suggestions);
      return suggestions.map((u) => publicUser(u, req.user.id, visMap));
    })(),
  ]);
  res.json({ trends, popularPosts: popular, suggestions });
});

// ---- companies (X-style organization pages, gold badge) ----
// Shared validation for create (all fields required where marked) and
// PATCH (only provided fields are validated). Returns { error } or
// { clean } with the normalized values.
function cleanCompanyInput(body, partial = false) {
  const b = body || {};
  const clean = {};
  if (b.name !== undefined || !partial) {
    if (!b.name || String(b.name).trim().length < 1 || String(b.name).length > 100) return { error: 'name is required (1-100 characters)' };
    clean.name = String(b.name).trim();
  }
  if (b.handle !== undefined || !partial) {
    const h = String(b.handle || '').toLowerCase();
    if (!COMPANY_HANDLE_RE.test(h)) return { error: 'handle must be 3-24 lowercase letters, digits or _' };
    clean.handle = h;
  }
  if (b.bio !== undefined) {
    if (String(b.bio).length > 500) return { error: 'bio is limited to 500 characters' };
    clean.bio = String(b.bio).trim();
  }
  if (b.website !== undefined) {
    const w = String(b.website || '').trim();
    if (w && (!/^https?:\/\//.test(w) || w.length > 300)) return { error: 'website must be a valid http(s) URL' };
    clean.website = w;
  }
  if (b.location !== undefined) {
    if (String(b.location).length > 100) return { error: 'location is limited to 100 characters' };
    clean.location = String(b.location).trim();
  }
  if (b.industry !== undefined) {
    if (String(b.industry).length > 100) return { error: 'industry is limited to 100 characters' };
    clean.industry = String(b.industry).trim();
  }
  if (b.size !== undefined) {
    const s = b.size == null || b.size === '' ? null : String(b.size);
    if (s !== null && !COMPANY_SIZES.includes(s)) return { error: 'size must be 1-10, 11-50, 51-200, 201-1000 or 1000+' };
    clean.size = s;
  }
  if (b.logo !== undefined) {
    const l = b.logo == null || b.logo === '' ? null : b.logo;
    if (l !== null && !validImageDataUri(l)) return { error: 'logo must be a valid image (max 2MB after compression)' };
    clean.logo = l;
  }
  return { clean };
}
// Public company shape + follower count + whether the viewer follows.
// verification_requested is only visible to the owner (or an admin).
async function companyView(c, viewer) {
  if (!c) return null;
  const [followers, isFollowing] = await Promise.all([
    db.countCompanyFollowers(c.id),
    viewer ? db.isCompanyFollowing(c.id, viewer.id) : Promise.resolve(false),
  ]);
  const out = publicCompany(c, viewer ? viewer.id : null);
  out.followers_count = followers;
  out.isFollowing = isFollowing;
  if (viewer && (Number(c.owner_id) === Number(viewer.id) || viewer.is_admin)) out.verification_requested = !!c.verification_requested;
  return out;
}
// Attach the author + the linked company (if any) to job rows.
async function enrichJobs(jobs, viewer) {
  const viewerId = viewer ? viewer.id : null;
  const authors = await db.getUsersByIds([...new Set(jobs.map((j) => j.user_id))]);
  const visMap = await photoVisibilityMap(db, viewerId, authors);
  const map = new Map(authors.map((a) => [a.id, publicUser(a, viewerId, visMap)]));
  const companyIds = [...new Set(jobs.map((j) => j.company_id).filter(Boolean))];
  const companies = companyIds.length ? await db.getCompaniesByIds(companyIds) : [];
  const cmap = new Map(companies.map((c) => [c.id, publicCompany(c)]));
  return jobs.map((j) => ({ ...j, author: map.get(j.user_id) || null, company: j.company_id ? (cmap.get(j.company_id) || null) : null }));
}

// ---- communities ----
app.get('/api/communities', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const rows = await db.listCommunities();
  const memberSet = new Set();
  if (req.user) {
    const checks = await Promise.all(rows.map((c) => db.isCommunityMember(c.id, req.user.id)));
    rows.forEach((c, i) => { if (checks[i]) memberSet.add(c.id); });
  }
  res.json({ communities: rows.map((c) => ({ ...c, isMember: memberSet.has(c.id) })) });
});
app.post('/api/communities', requireAuth, requireOnboarded, async (req, res) => {
  try {
    // Verified perk: creating a community is for verified accounts
    // (admins included). Existing communities/members are untouched.
    if (!req.user.verified && !req.user.is_admin) {
      return bad(res, 403, 'creating a community is a verified-account perk');
    }
    const { name, handle, description = '' } = req.body || {};
    if (!name || String(name).trim().length < 2 || String(name).length > 60) return bad(res, 400, 'name is required (2-60 characters)');
    const cleanHandle = String(handle || '').toLowerCase();
    if (!COMMUNITY_HANDLE_RE.test(cleanHandle)) return bad(res, 400, 'handle must be 3-24 lowercase letters, digits or _');
    if (String(description).length > 300) return bad(res, 400, 'description is limited to 300 characters');
    const taken = await db.getCommunityByHandle(cleanHandle);
    if (taken) return bad(res, 400, 'handle is taken');
    const community = await db.createCommunity({ name: String(name).trim(), handle: cleanHandle, description: String(description).trim(), creator_id: req.user.id });
    await db.joinCommunity(community.id, req.user.id); // the creator is the first member
    res.status(201).json({ community: { ...community, member_count: 1, isMember: true } });
  } catch (e) { console.error(e); bad(res, 500, 'could not create community'); }
});
app.get('/api/communities/:handle', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const community = await db.getCommunityByHandle(String(req.params.handle).toLowerCase());
  if (!community) return bad(res, 404, 'community not found');
  const [posts, memberCount, isMember, memberIds] = await Promise.all([
    db.listCommunityPosts(community.id, { limit: 50 }),
    db.countCommunityMembers(community.id),
    req.user ? db.isCommunityMember(community.id, req.user.id) : Promise.resolve(false),
    db.listCommunityMemberIds ? db.listCommunityMemberIds(community.id, 100) : Promise.resolve([]),
  ]);
  const memberUsers = memberIds.length ? await db.getUsersByIds(memberIds) : [];
  const members = memberUsers.filter((u) => u && !u.suspended).map((u) => publicUser(u, req.user?.id || null));
  res.json({ community: { ...community, member_count: memberCount, isMember }, members, posts: await enrichPosts(posts, req.user || null) });
});
app.post('/api/communities/:handle/join', requireAuth, requireOnboarded, async (req, res) => {
  const community = await db.getCommunityByHandle(String(req.params.handle).toLowerCase());
  if (!community) return bad(res, 404, 'community not found');
  await db.joinCommunity(community.id, req.user.id);
  res.json({ joined: true, members: await db.countCommunityMembers(community.id) });
});
app.post('/api/communities/:handle/leave', requireAuth, requireOnboarded, async (req, res) => {
  const community = await db.getCommunityByHandle(String(req.params.handle).toLowerCase());
  if (!community) return bad(res, 404, 'community not found');
  await db.leaveCommunity(community.id, req.user.id);
  res.json({ joined: false, members: await db.countCommunityMembers(community.id) });
});

// ---- companies (organization pages, gold badge) ----
app.get('/api/companies', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const mine = req.query.mine === '1' && req.user;
  const rows = await db.listCompanies({
    query: String(req.query.q || ''),
    ownerId: mine ? req.user.id : null,
    verificationRequested: null,
  });
  const out = await Promise.all(rows.map(async (c) => {
    const v = publicCompany(c, req.user ? req.user.id : null);
    v.isFollowing = req.user ? await db.isCompanyFollowing(c.id, req.user.id) : false;
    return v;
  }));
  res.json({ companies: out });
});
app.post('/api/companies', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const { clean, error } = cleanCompanyInput(req.body);
    if (error) return bad(res, 400, error);
    const taken = await db.getCompanyByHandle(clean.handle);
    if (taken) return bad(res, 400, 'handle is taken');
    const company = await db.createCompany({ ...clean, bio: clean.bio ?? '', owner_id: req.user.id });
    res.status(201).json({ company: await companyView(company, req.user) });
  } catch (e) { console.error(e); bad(res, 500, 'could not create company'); }
});
app.get('/api/companies/:handle', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const company = await db.getCompanyByHandle(String(req.params.handle).toLowerCase());
  if (!company) return bad(res, 404, 'company not found');
  res.json({ company: await companyView(company, req.user || null) });
});
app.patch('/api/companies/:handle', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const company = await db.getCompanyByHandle(String(req.params.handle).toLowerCase());
    if (!company) return bad(res, 404, 'company not found');
    if (company.owner_id !== req.user.id) return bad(res, 403, 'only the company owner can edit it');
    const { clean, error } = cleanCompanyInput(req.body, true);
    if (error) return bad(res, 400, error);
    if (clean.handle !== undefined) delete clean.handle; // handles never change
    const updated = await db.updateCompany(company.id, req.user.id, clean);
    res.json({ company: await companyView(updated, req.user) });
  } catch (e) { console.error(e); bad(res, 500, 'could not edit company'); }
});
app.delete('/api/companies/:handle', requireAuth, requireOnboarded, async (req, res) => {
  const company = await db.getCompanyByHandle(String(req.params.handle).toLowerCase());
  if (!company) return bad(res, 404, 'company not found');
  if (company.owner_id !== req.user.id) return bad(res, 403, 'only the company owner can delete it');
  await db.deleteCompany(company.id, req.user.id);
  res.json({ ok: true });
});
app.post('/api/companies/:handle/follow', requireAuth, requireOnboarded, async (req, res) => {
  const company = await db.getCompanyByHandle(String(req.params.handle).toLowerCase());
  if (!company) return bad(res, 404, 'company not found');
  const following = await db.toggleCompanyFollow(company.id, req.user.id);
  res.json({ following, followersCount: await db.countCompanyFollowers(company.id) });
});
app.get('/api/companies/:handle/jobs', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const company = await db.getCompanyByHandle(String(req.params.handle).toLowerCase());
  if (!company) return bad(res, 404, 'company not found');
  const jobs = await db.listCompanyJobs(company.id, { limit: 50 });
  res.json({ company: await companyView(company, req.user || null), jobs: await enrichJobs(jobs, req.user || null) });
});
app.post('/api/companies/:handle/request-verification', requireAuth, requireOnboarded, async (req, res) => {
  const company = await db.getCompanyByHandle(String(req.params.handle).toLowerCase());
  if (!company) return bad(res, 404, 'company not found');
  if (company.owner_id !== req.user.id) return bad(res, 403, 'only the company owner can request verification');
  if (company.verified) return bad(res, 400, 'company is already verified');
  const wasRequested = !!company.verification_requested;
  const updated = await db.setCompanyVerificationRequested(company.id, req.user.id, true);
  if (!wasRequested) await notifyAdmins('admin_company_verification', req.user.id, ['admin'], { targetId: company.id });
  res.json({ company: await companyView(updated, req.user) });
});

// ---- jobs (free to post) ----
app.get('/api/jobs', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const jobs = await db.listJobs({ limit: 50 });
  res.json({ jobs: await enrichJobs(jobs, req.user || null) });
});
app.post('/api/jobs', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const { title, company, location = '', job_type, salary = null, description, apply_url = null, company_id = null } = req.body || {};
    if (!title || String(title).trim().length < 2 || String(title).length > 120) return bad(res, 400, 'title is required (2-120 characters)');
    // Attaching a job to a company: the company must exist and belong to
    // the poster; its name becomes the job's company text (authoritative).
    let companyName = null;
    let companyId = null;
    if (company_id != null && company_id !== '') {
      const c = await db.getCompanyById(company_id);
      if (!c) return bad(res, 404, 'company not found');
      if (c.owner_id !== req.user.id) return bad(res, 400, 'you can only post jobs for companies you own');
      companyId = c.id;
      companyName = c.name;
    } else {
      if (!company || String(company).trim().length < 2 || String(company).length > 120) return bad(res, 400, 'company is required (2-120 characters)');
      companyName = String(company).trim();
    }
    if (String(location).length > 120) return bad(res, 400, 'location is limited to 120 characters');
    if (!JOB_TYPES.includes(job_type)) return bad(res, 400, 'job_type must be full-time, part-time, remote or freelance');
    if (salary != null && String(salary).length > 100) return bad(res, 400, 'salary is limited to 100 characters');
    if (!description || !String(description).trim() || String(description).length > 2000) return bad(res, 400, 'description is required (max 2000 characters)');
    if (apply_url && (!/^https?:\/\//.test(String(apply_url)) || String(apply_url).length > 300)) return bad(res, 400, 'apply_url must be a valid http(s) URL');
    const job = await db.createJob({
      user_id: req.user.id, title: String(title).trim(), company: companyName,
      location: String(location).trim(), job_type, salary: salary ? String(salary).trim() : null,
      description: String(description).trim(), apply_url: apply_url ? String(apply_url).trim() : null, is_open: true,
      company_id: companyId,
    });
    const enriched = await enrichJobs([job], req.user || null);
    res.status(201).json({ job: enriched[0] });
  } catch (e) { console.error(e); bad(res, 500, 'could not post job'); }
});
app.get('/api/jobs/:id', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const job = await db.getJobById(req.params.id);
  if (!job) return bad(res, 404, 'job not found');
  const enriched = await enrichJobs([job], req.user || null);
  res.json({ job: enriched[0] });
});
app.post('/api/jobs/:id/close', requireAuth, requireOnboarded, async (req, res) => {
  const job = await db.getJobById(req.params.id);
  if (!job) return bad(res, 404, 'job not found');
  if (job.user_id !== req.user.id) return bad(res, 403, 'only the job poster can close it');
  const closed = await db.closeJob(job.id);
  res.json({ job: { ...closed, author: publicUser(req.user, req.user.id) } });
});
app.delete('/api/jobs/:id', requireAuth, requireOnboarded, async (req, res) => {
  const job = await db.getJobById(req.params.id);
  if (!job) return bad(res, 404, 'job not found');
  if (job.user_id !== req.user.id) return bad(res, 403, 'you can only delete your own job');
  await db.deleteJob(job.id, req.user.id);
  res.json({ ok: true });
});

// ---- articles (long-form) ----
app.get('/api/articles', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const articles = await db.listArticles({ limit: 50 });
  const authors = await db.getUsersByIds([...new Set(articles.map((a) => a.user_id))]);
  const visMap = await photoVisibilityMap(db, req.user?.id || null, authors);
  const map = new Map(authors.map((u) => [u.id, publicUser(u, req.user?.id || null, visMap)]));
  res.json({ articles: articles.map((a) => ({ ...a, author: map.get(a.user_id) || null })) });
});
app.post('/api/articles', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const { title, body } = req.body || {};
    if (!title || !String(title).trim() || String(title).length > 200) return bad(res, 400, 'title is required (max 200 characters)');
    if (!body || !String(body).trim() || String(body).length > 20000) return bad(res, 400, 'body is required (max 20000 characters)');
    const article = await db.createArticle({ user_id: req.user.id, title: String(title).trim(), body: String(body).trim() });
    res.status(201).json({ article: { ...article, author: publicUser(req.user, req.user.id) } });
  } catch (e) { console.error(e); bad(res, 500, 'could not create article'); }
});
app.get('/api/articles/:id', optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const article = await db.getArticleById(req.params.id);
  if (!article) return bad(res, 404, 'article not found');
  const author = await db.getUserById(article.user_id);
  res.json({ article: { ...article, author: publicUser(author, req.user?.id || null, await photoVisibilityMap(db, req.user?.id || null, [author])) } });
});
app.patch('/api/articles/:id', requireAuth, requireOnboarded, async (req, res) => {
  try {
    const article = await db.getArticleById(req.params.id);
    if (!article) return bad(res, 404, 'article not found');
    if (article.user_id !== req.user.id) return bad(res, 403, 'you can only edit your own article');
    const { title, body } = req.body || {};
    const patch = {};
    if (title !== undefined) {
      if (!String(title).trim() || String(title).length > 200) return bad(res, 400, 'title is required (max 200 characters)');
      patch.title = String(title).trim();
    }
    if (body !== undefined) {
      if (!String(body).trim() || String(body).length > 20000) return bad(res, 400, 'body is required (max 20000 characters)');
      patch.body = String(body).trim();
    }
    const updated = await db.updateArticle(article.id, req.user.id, patch);
    const author = await db.getUserById(updated.user_id);
    res.json({ article: { ...updated, author: publicUser(author, req.user.id) } });
  } catch (e) { console.error(e); bad(res, 500, 'could not edit article'); }
});
app.delete('/api/articles/:id', requireAuth, requireOnboarded, async (req, res) => {
  const article = await db.getArticleById(req.params.id);
  if (!article) return bad(res, 404, 'article not found');
  if (article.user_id !== req.user.id) return bad(res, 403, 'you can only delete your own article');
  await db.deleteArticle(article.id, req.user.id);
  res.json({ ok: true });
});

// ---- my analytics (own profile stats, last 14 days) ----
app.get('/api/analytics/me', requireAuth, requireOnboarded, async (req, res) => {
  res.json(await db.myAnalytics(req.user.id));
});

// ---- verification (free, by admin approval — Rafiq 2026-12-20) ----
// A user asks from Settings; the request stays PENDING until an admin
// approves or rejects it in the admin panel. No payment, no automatic
// approve/reject by follower counts.
app.get('/api/verification/me', requireAuth, requireOnboarded, async (req, res) => {
  const progress = await verificationProgress(req.user.id);
  const request = await db.getLatestVerificationRequest(req.user.id);
  res.json({ verified: !!req.user.verified, progress, request });
});

app.post('/api/verification/request', requireAuth, requireOnboarded, async (req, res) => {
  try {
    if (req.user.verified) return res.json({ approved: true, pending: false, message: 'already verified' });
    const latest = await db.getLatestVerificationRequest(req.user.id);
    if (latest && latest.status === 'pending') {
      return res.json({ approved: false, pending: true, request: latest });
    }
    const { category, reason } = req.body || {};
    if (!category || String(category).length < 2 || String(category).length > 40) {
      return bad(res, 400, 'category is required (2-40 characters)');
    }
    if (!reason || String(reason).length < 10 || String(reason).length > 500) {
      return bad(res, 400, 'reason is required (10-500 characters)');
    }
    const r = await db.createVerificationRequest({ user_id: req.user.id, category: String(category), reason: String(reason) });
    await notifyAdmins('admin_verification', req.user.id, ['admin'], { targetId: r.id });
    res.json({ approved: false, pending: true, request: r });
  } catch (e) { console.error(e); bad(res, 500, 'verification request failed'); }
});

// ---- admin ----
app.get('/api/admin/overview', requireAuth, requireOnboarded, requireModerator, async (req, res) => {
  res.json({ stats: await db.stats() });
});

// Analytics: per-day new users / posts / reactions / comments (admin only).
app.get('/api/admin/analytics', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days) || 30, 7), 90);
  res.json(await db.analytics(days));
});

// Audit log: every admin action, newest first (admin only).
app.get('/api/admin/audit-log', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const entries = await db.listAuditLog({ limit, offset });
  const admins = await db.getUsersByIds([...new Set(entries.map((e) => e.admin_id).filter(Boolean))]);
  const map = new Map(admins.map((u) => [u.id, publicUser(u, req.user.id)]));
  res.json({ entries: entries.map((e) => ({ ...e, admin: map.get(e.admin_id) || null })) });
});

app.get('/api/admin/users', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const { users, total } = await db.listUsers({ limit, offset, query: String(req.query.q || '') });
  const enriched = await Promise.all(users.map(async (u) => ({
    ...publicUser(u, req.user.id),
    followers: await db.countFollowers(u.id),
    posts: await db.countUserPosts(u.id),
  })));
  res.json({ users: enriched, total });
});

app.get('/api/admin/posts', requireAuth, requireOnboarded, requireModerator, async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const posts = await db.listAdminPosts({ limit, offset });
  res.json({ posts: await enrichPosts(posts, req.user) });
});

app.get('/api/admin/reports', requireAuth, requireOnboarded, requireModerator, async (req, res) => {
  const reports = await db.listReports({ status: req.query.status || null });
  const postIds = [...new Set(reports.map((r) => r.post_id).filter(Boolean))];
  const posts = postIds.length ? await Promise.all(postIds.map((id) => db.getPostById(id))) : [];
  const postMap = new Map(posts.filter(Boolean).map((p) => [p.id, p]));
  // The reported account: the reported user, or the author of the reported
  // post. The card used to carry only the reporter, so an admin could not
  // tell whose account a report was about.
  const userIds = [...new Set(reports.flatMap((r) => [r.reporter_id, r.reported_user_id]).filter(Boolean).concat(posts.filter(Boolean).map((p) => p.user_id)))];
  const users = await db.getUsersByIds(userIds);
  const userMap = new Map(users.map((u) => [u.id, publicUser(u, req.user.id)]));
  res.json({ reports: reports.map((r) => {
    const post = postMap.get(r.post_id) || null;
    return { ...r, reporter: userMap.get(r.reporter_id) || null, reportedUser: userMap.get(r.reported_user_id) || null, post, postAuthor: post ? (userMap.get(post.user_id) || null) : null };
  }) });
});

app.post('/api/admin/reports/:id/resolve', requireAuth, requireOnboarded, requireModerator, async (req, res) => {
  const { action } = req.body || {};
  if (!['dismiss', 'delete_post'].includes(action)) return bad(res, 400, 'action must be dismiss or delete_post');
  const report = await db.resolveReport(req.params.id, action);
  if (!report) return bad(res, 404, 'report not found');
  audit(req, action === 'delete_post' ? 'report_delete_post' : 'report_dismiss', 'report', report.id, { post_id: report.post_id });
  res.json({ report });
});

app.post('/api/admin/users/:id/suspend', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const target = await db.getUserById(req.params.id);
  if (!target) return bad(res, 404, 'user not found');
  if (target.id === req.user.id) return bad(res, 400, 'you cannot suspend yourself');
  const ownerBlock = requireOwnerForAdminTarget(req, res, target);
  if (ownerBlock) return ownerBlock;
  const user = await db.setSuspended(target.id, !!req.body?.suspended);
  audit(req, user.suspended ? 'suspend' : 'unsuspend', 'user', user.id);
  res.json({ user: publicUser(user, req.user.id) });
});

app.post('/api/admin/users/:id/verify', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const target = await db.getUserById(req.params.id);
  if (!target) return bad(res, 404, 'user not found');
  const ownerBlock = requireOwnerForAdminTarget(req, res, target);
  if (ownerBlock) return ownerBlock;
  const user = await db.setVerified(target.id, !!req.body?.verified);
  audit(req, user.verified ? 'verify' : 'unverify', 'user', user.id);
  res.json({ user: publicUser(user, req.user.id) });
});

app.post('/api/admin/users/:id/admin', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const target = await db.getUserById(req.params.id);
  if (!target) return bad(res, 404, 'user not found');
  if (target.id === req.user.id) return bad(res, 400, 'you cannot change your own admin role');
  const ownerBlock = requireOwnerForAdminTarget(req, res, target);
  if (ownerBlock) return ownerBlock;
  // Legacy endpoint (kept for compatibility): maps onto roles so the old
  // flag and the role never drift apart.
  const user = await db.setRole(target.id, req.body?.is_admin ? 'admin' : 'user');
  audit(req, 'role_change', 'user', user.id, { role: userRole(user), via: 'admin_flag' });
  res.json({ user: publicUser(user, req.user.id) });
});

// Roles: set a user's role (admin / moderator / user). Admins only, and
// never your own role. 'admin' sets is_admin too (the old flag stays in
// sync); 'moderator'/'user' clear it.
app.post('/api/admin/users/:id/role', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const target = await db.getUserById(req.params.id);
  if (!target) return bad(res, 404, 'user not found');
  if (target.id === req.user.id) return bad(res, 400, 'you cannot change your own role');
  const ownerBlock = requireOwnerForAdminTarget(req, res, target);
  if (ownerBlock) return ownerBlock;
  const role = String(req.body?.role || '');
  if (!ROLES.includes(role)) return bad(res, 400, 'role must be admin, moderator or user');
  const user = await db.setRole(target.id, role);
  audit(req, 'role_change', 'user', user.id, { role, from: userRole(target) });
  res.json({ user: publicUser(user, req.user.id) });
});

// Admin-side password reset (there is no email sender, so a forgotten
// password is reset by an admin from the admin panel, who tells the user
// the new password out of band). Sets a fresh scrypt hash; the account
// keeps its auth_provider — a Google account given a password can then
// also sign in with the email form. Admins cannot reset their own
// password this way (use the normal change flow); the owner resets it
// via the platform owner account if ever needed.
app.post('/api/admin/users/:id/reset-password', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const target = await db.getUserById(req.params.id);
  if (!target) return bad(res, 404, 'user not found');
  if (target.id === req.user.id) return bad(res, 400, 'you cannot reset your own password here');
  const ownerBlock = requireOwnerForAdminTarget(req, res, target);
  if (ownerBlock) return ownerBlock;
  const { password } = req.body || {};
  if (!password || String(password).length < 8) return bad(res, 400, 'password is required (at least 8 characters)');
  // A reset kills the target's sessions too (audit H2).
  const user = await db.updateUser(target.id, { password_hash: hashPassword(String(password)), session_version: sessionVersionOf(target) + 1 });
  audit(req, 'password_reset', 'user', user.id);
  res.json({ user: publicUser(user, req.user.id) });
});

app.get('/api/admin/verifications', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const requests = await db.listVerificationRequests({ status: req.query.status || null });
  const users = await db.getUsersByIds([...new Set(requests.map((r) => r.user_id))]);
  const map = new Map(users.map((u) => [u.id, publicUser(u, req.user.id)]));
  res.json({ requests: requests.map((r) => ({ ...r, user: map.get(r.user_id) || null })) });
});

app.post('/api/admin/verifications/:id/decide', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const { decision } = req.body || {};
  if (!['approve', 'reject'].includes(decision)) return bad(res, 400, 'decision must be approve or reject');
  const request = await db.decideVerification(req.params.id, decision);
  if (!request) return bad(res, 404, 'request not found');
  audit(req, decision === 'approve' ? 'verification_approve' : 'verification_reject', 'verification', request.id, { user_id: request.user_id });
  res.json({ request });
});

// ---- admin: companies (gold-badge verification) ----
app.get('/api/admin/companies', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const pendingOnly = req.query.status === 'pending';
  const rows = await db.listCompanies({ verificationRequested: pendingOnly ? true : null });
  const owners = await db.getUsersByIds([...new Set(rows.map((c) => c.owner_id))]);
  const map = new Map(owners.map((u) => [u.id, publicUser(u, req.user.id)]));
  res.json({
    companies: rows.map((c) => ({ ...publicCompany(c), verification_requested: !!c.verification_requested, owner: map.get(c.owner_id) || null })),
  });
});
app.post('/api/admin/companies/:id/verify', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const c = await db.getCompanyById(req.params.id);
  if (!c) return bad(res, 404, 'company not found');
  const updated = await db.setCompanyVerified(c.id, true);
  audit(req, 'company_verify', 'company', c.id, { handle: c.handle });
  res.json({ company: publicCompany(updated) });
});
app.post('/api/admin/companies/:id/reject-verification', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const c = await db.getCompanyById(req.params.id);
  if (!c) return bad(res, 404, 'company not found');
  const updated = await db.clearCompanyVerificationRequest(c.id);
  audit(req, 'company_verification_reject', 'company', c.id, { handle: c.handle });
  res.json({ company: publicCompany(updated) });
});


// ---- sponsored ads (sidebar + in-feed) ----
// Two sources share one table: house ads the admin creates directly
// (status 'approved' at once), and self-serve ads a signed-in user
// creates in «أعلن معانا». Payment is confirmed automatically by the
// Paymob webhook (HMAC-verified) and the ad then activates by itself
// for the package duration — provided its content passed admin review.
// Review happens before anything shows: pay first or review first, the
// second of the two flips it live with no extra step. InstaPay proof
// upload stays as a manual fallback (one admin tap confirms + reviews).
// Prices are PROPOSED defaults (EGP) — Rafiq sets the real ones; they
// live here in one place so changing them is a one-line edit.
// Rafiq's floor (2026-12-20): minimum 30 EGP/day, minimum 4 days,
// budget open-ended above that — paying more buys priority/frequency.
export const AD_MIN_DAILY_BUDGET = 30;
export const AD_MIN_DAYS = 4;
export const AD_PACKAGES = [
  { id: 'sidebar-7', placement: 'sidebar', days: 7, price: 210 },
  { id: 'sidebar-30', placement: 'sidebar', days: 30, price: 900 },
  { id: 'feed-7', placement: 'feed', days: 7, price: 280 },
  { id: 'feed-30', placement: 'feed', days: 30, price: 1200 },
  { id: 'both-7', placement: 'both', days: 7, price: 350 },
  { id: 'both-30', placement: 'both', days: 30, price: 1500 },
];
const AD_PLACEMENTS = ['sidebar', 'feed', 'both'];
export const AD_OBJECTIVES = ['traffic', 'whatsapp', 'followers'];
export const AD_CTAS = ['visit', 'whatsapp', 'follow', 'learn', 'signup'];
export const AD_DAILY_RATES = { sidebar: 30, feed: 40, both: 50 };
export const AD_RADIUS_MIN_KM = 1;
export const AD_RADIUS_MAX_KM = 300;
export function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, rad = (d) => d * Math.PI / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
// Budget -> estimated daily impressions/visits. Honest model, stated
// in the UI: it is tied to the REAL matched audience inside the
// circle. A higher daily budget buys a bigger share of that
// audience's daily ad slots (full share at 3x the placement's base
// daily rate); impressions assume 1-3 ad views per matched user per
// day by placement, visits assume a 1-3% click rate. It is an
// estimate range, never a promise — with zero matched users it is 0.
export function estimateAdReach({ matched, placement, dailyBudget }) {
  const rate = AD_DAILY_RATES[placement] || AD_DAILY_RATES.feed;
  const budget = Number(dailyBudget) || rate;
  const share = Math.min(1, Math.max(0.05, budget / (rate * 3)));
  const viewsPerUser = placement === 'sidebar' ? 1 : placement === 'both' ? 3 : 2;
  const impressionsHigh = Math.round((Number(matched) || 0) * viewsPerUser * share);
  const impressionsLow = Math.round(impressionsHigh * 0.5);
  return {
    daily_budget: budget, placement, share: Math.round(share * 100) / 100,
    impressions_per_day: { low: impressionsLow, high: impressionsHigh },
    visits_per_day: { low: Math.round(impressionsLow * 0.01), high: Math.round(impressionsHigh * 0.03) },
    basis: 'matched_users_in_circle_x_budget_share',
  };
}
function validGeoPoint(lat, lng) {
  if (lat == null || lng == null || lat === '' || lng === '') return false;
  return Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))
    && Number(lat) >= -90 && Number(lat) <= 90 && Number(lng) >= -180 && Number(lng) <= 180;
}
function adImageUrl(ad) {
  if (!ad.image) return null;
  if (/^https:\/\//i.test(ad.image)) return ad.image;
  // Uploaded image: served by id (cached), never inline base64 in lists.
  let h = 0; const str = String(ad.image);
  for (let i = 0; i < Math.min(str.length, 4096); i++) h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  return `/api/ad-image/${ad.id}?v=${(h >>> 0).toString(36)}`;
}
function publicAd(ad) {
  return {
    id: ad.id, title: ad.title, body: ad.body || '', placement: ad.placement,
    image_url: adImageUrl(ad), click_url: `/api/ads/${ad.id}/click`, objective: ad.objective || 'traffic', cta_label: ad.cta_label || 'visit',
  };
}
function adminAd(ad) {
  const { image, payment_proof, ...rest } = ad;
  return {
    ...rest, image_url: adImageUrl(ad),
    has_proof: !!payment_proof,
    proof_url: payment_proof ? `/api/admin/ads/${ad.id}/proof` : null,
  };
}
// Shared validation for admin-created and self-serve ads. Returns
// { error } or { fields } with only the columns the caller may set.
function validateAdFields(body, { partial = false } = {}) {
  const b = body || {};
  const fields = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  if (!partial || has('title')) {
    const title = String(b.title || '').trim();
    if (title.length < 1 || title.length > 100) return { error: 'title is required (1-100 characters)' };
    fields.title = title;
  }
  if (has('body')) {
    const text = String(b.body || '').trim();
    if (text.length > 300) return { error: 'body is too long (300 characters max)' };
    fields.body = text;
  } else if (!partial) fields.body = '';
  if (!partial || has('link_url')) {
    const link = String(b.link_url || '').trim();
    if (!isSafeHttpUrl(link) || link.length > 500) return { error: 'link_url must start with http:// or https://' };
    fields.link_url = link;
  }
  if (!partial || has('placement')) {
    if (!AD_PLACEMENTS.includes(b.placement)) return { error: 'placement must be sidebar, feed or both' };
    fields.placement = b.placement;
  }
  if (has('objective')) {
    if (!AD_OBJECTIVES.includes(b.objective || 'traffic')) return { error: 'objective must be traffic, whatsapp or followers' };
    fields.objective = b.objective || 'traffic';
  } else if (!partial) fields.objective = 'traffic';
  if (has('cta_label')) {
    if (!AD_CTAS.includes(b.cta_label || 'visit')) return { error: 'cta_label is not supported' };
    fields.cta_label = b.cta_label || 'visit';
  } else if (!partial) fields.cta_label = 'visit';
  if (has('image')) {
    const image = b.image == null ? '' : String(b.image).trim();
    if (!image) fields.image = null;
    else if (/^https:\/\//i.test(image) && image.length <= 500) fields.image = image;
    else if (validImageDataUri(image)) fields.image = image;
    else return { error: 'image must be an uploaded image or an https:// URL' };
  } else if (!partial) fields.image = null;
  for (const k of ['starts_at', 'ends_at']) {
    if (has(k)) {
      if (b[k] == null || b[k] === '') fields[k] = null;
      else {
        const t = Date.parse(b[k]);
        if (Number.isNaN(t)) return { error: `${k} must be a valid date` };
        fields[k] = new Date(t).toISOString();
      }
    } else if (!partial) fields[k] = null;
  }
  if (fields.starts_at && fields.ends_at && Date.parse(fields.ends_at) <= Date.parse(fields.starts_at)) {
    return { error: 'ends_at must be after starts_at' };
  }
  if (has('active')) fields.active = !!b.active;
  // Targeting — only what the site actually knows: the interests picked
  // at onboarding, the saved UI language, verified badge, account age.
  if (has('target_interests')) {
    if (!Array.isArray(b.target_interests)) return { error: 'target_interests must be a list' };
    fields.target_interests = [...new Set(b.target_interests.filter((i) => ALL_INTERESTS.includes(i)))].slice(0, 8);
  } else if (!partial) fields.target_interests = [];
  if (has('target_lang')) {
    if (b.target_lang != null && !['ar', 'en'].includes(b.target_lang)) return { error: 'target_lang must be ar, en or null' };
    fields.target_lang = b.target_lang || null;
  } else if (!partial) fields.target_lang = null;
  // Place targeting (Rafiq 2026-12-20): no 'all' / 'verified' audience
  // choice for advertisers. A self-serve ad MUST carry a confirmed map
  // pin + circle radius; only house (admin) ads reach everyone. The
  // legacy target_audience column is pinned to 'all' and ignored.
  fields.target_audience = 'all';
  if (has('target_lat') || has('target_lng') || has('target_radius_km')) {
    if (b.target_lat == null && b.target_lng == null && b.target_radius_km == null) {
      fields.target_lat = null; fields.target_lng = null; fields.target_radius_km = null;
    } else {
      if (!validGeoPoint(b.target_lat, b.target_lng)) return { error: 'confirm the ad location pin on the map' };
      const radius = Number(b.target_radius_km);
      if (!Number.isFinite(radius) || radius < AD_RADIUS_MIN_KM || radius > AD_RADIUS_MAX_KM) {
        return { error: `circle radius must be ${AD_RADIUS_MIN_KM}-${AD_RADIUS_MAX_KM} km` };
      }
      fields.target_lat = Math.round(Number(b.target_lat) * 1e5) / 1e5;
      fields.target_lng = Math.round(Number(b.target_lng) * 1e5) / 1e5;
      fields.target_radius_km = Math.round(radius * 10) / 10;
    }
  } else if (!partial) { fields.target_lat = null; fields.target_lng = null; fields.target_radius_km = null; }
  if (fields.objective === 'whatsapp' && fields.link_url && !/^https:\/\/(wa\.me|api\.whatsapp\.com)\//i.test(fields.link_url)) {
    return { error: 'whatsapp objective needs a wa.me link' };
  }
  return { fields };
}
async function adMatchesViewer(ad, viewer) {
  // House ads (created by the admin, advertiser_id null) are the ONLY
  // ads that reach everyone, guests included.
  if (!ad.advertiser_id) return true;
  // Advertiser ads are place-targeted only: the viewer must be signed
  // in, must have explicitly saved a location point, and that point
  // must fall inside the advertiser's confirmed circle.
  if (!viewer || !validGeoPoint(ad.target_lat, ad.target_lng) || !validGeoPoint(viewer.geo_lat, viewer.geo_lng)) return false;
  const radius = Number(ad.target_radius_km);
  if (!Number.isFinite(radius) || radius <= 0) return false;
  if (haversineKm(Number(ad.target_lat), Number(ad.target_lng), Number(viewer.geo_lat), Number(viewer.geo_lng)) > radius) return false;
  const interests = Array.isArray(ad.target_interests) ? ad.target_interests : [];
  if (ad.target_lang) {
    const prefs = await db.getPreferences(viewer.id).catch(() => null);
    if ((prefs?.lang || 'ar') !== ad.target_lang) return false;
  }
  if (interests.length) {
    const mine = await db.listInterests(viewer.id).catch(() => []);
    if (!interests.some((i) => mine.includes(i))) return false;
  }
  return true;
}
// Public: active, in-window, approved ads split by placement. Fail-soft
// to empty lists so the site never breaks if the migration has not run.
app.get('/api/ads', optionalAuth, async (req, res) => {
  try {
    const rows = await db.listActiveAds(new Date().toISOString());
    const approved = rows.filter((a) => (a.status || 'approved') === 'approved');
    const matched = [];
    for (const ad of approved) if (await adMatchesViewer(ad, req.user || null)) matched.push(ad);
    // Priority: a higher daily budget earns more frequent slots for
    // the same audience (weight ~ sqrt(daily/30), capped at 5 slots;
    // house ads get one slot). Interleaved so slots rotate in feed.
    const weight = (a) => a.advertiser_id
      ? Math.min(5, Math.max(1, Math.round(Math.sqrt((Number(a.daily_budget) || AD_MIN_DAILY_BUDGET) / AD_MIN_DAILY_BUDGET))))
      : 1;
    const pick = (place) => {
      const pool = matched.filter((a) => a.placement === place || a.placement === 'both')
        .sort((x, y) => weight(y) - weight(x) || y.id - x.id)
        .map((a) => ({ ad: a, left: weight(a) }));
      const out = [];
      while (out.length < 10 && pool.some((x) => x.left > 0)) {
        for (const x of pool) { if (x.left > 0 && out.length < 10) { out.push(publicAd(x.ad)); x.left -= 1; } }
      }
      return out;
    };
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.json({ sidebar: pick('sidebar'), feed: pick('feed') });
  } catch (e) { console.error('[ads]', e.message); res.json({ sidebar: [], feed: [] }); }
});
app.post('/api/ads/:id/impression', async (req, res) => {
  try {
    const ad = await db.getAdById(req.params.id);
    if (ad && ad.active && (ad.status || 'approved') === 'approved') await db.incrementAdStat(ad.id, 'impressions');
  } catch (e) { console.error('[ads]', e.message); }
  res.json({ ok: true });
});
app.get('/api/ads/:id/click', async (req, res) => {
  const ad = await db.getAdById(req.params.id).catch(() => null);
  if (!ad || !isSafeHttpUrl(ad.link_url)) return bad(res, 404, 'ad not found');
  try { await db.incrementAdStat(ad.id, 'clicks'); } catch (e) { console.error('[ads]', e.message); }
  res.redirect(302, ad.link_url);
});
app.get('/api/ad-image/:id', async (req, res) => {
  const ad = await db.getAdById(req.params.id).catch(() => null);
  if (!ad || !ad.image || !serveDataUriImage(ad.image, res)) return res.status(404).json({ error: 'ad image not found' });
});

// ---- place search for the ad map pin (built-in Egyptian places +
// Nominatim/OpenStreetMap, proxied server-side with cache + throttle
// to respect its usage policy: max ~1 request/second, real UA) ----
export const EG_PLACES = [
  ['القاهرة', 30.0444, 31.2357], ['الجيزة', 30.0131, 31.2089], ['الإسكندرية', 31.2001, 29.9187],
  ['المنيا', 28.1099, 30.7503], ['أبو قرقاص', 27.9333, 30.8333], ['ملوي', 27.7333, 30.8500],
  ['أسيوط', 27.1783, 31.1859], ['سوهاج', 26.5570, 31.6948], ['قنا', 26.1551, 32.7160],
  ['الأقصر', 25.6872, 32.6396], ['أسوان', 24.0889, 32.8998], ['بني سويف', 29.0661, 31.0994],
  ['الفيوم', 29.3084, 30.8428], ['المنصورة', 31.0409, 31.3785], ['طنطا', 30.7865, 31.0004],
  ['الزقازيق', 30.5877, 31.5020], ['بنها', 30.4667, 31.1833], ['شبين الكوم', 30.5549, 31.0076],
  ['دمنهور', 31.0341, 30.4682], ['كفر الشيخ', 31.1107, 30.9388], ['دمياط', 31.4175, 31.8144],
  ['بورسعيد', 31.2653, 32.3019], ['الإسماعيلية', 30.5965, 32.2715], ['السويس', 29.9668, 32.5498],
  ['العريش', 31.1313, 33.7984], ['الغردقة', 27.2579, 33.8116], ['شرم الشيخ', 27.9158, 34.3310],
  ['مطروح', 31.3543, 27.2373], ['الوادي الجديد', 25.5455, 28.9644], ['6 أكتوبر', 29.9765, 30.9416],
  ['العاصمة الإدارية', 30.0131, 31.7425], ['حلوان', 29.8414, 31.3008], ['شبرا الخيمة', 30.1286, 31.2422],
  ['المحلة الكبرى', 30.9706, 31.1669], ['مصر', 26.8206, 30.8025],
];
const geoCache = new Map();
let geoLastFetch = 0;
app.get('/api/geo/search', requireAuth, requireOnboarded, async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80);
  if (q.length < 2) return res.json({ results: [] });
  const norm = (x) => x.replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').toLowerCase();
  const local = EG_PLACES.filter(([name]) => norm(name).includes(norm(q)) || norm(q).includes(norm(name)))
    .map(([name, lat, lng]) => ({ name, lat, lng, source: 'local' }));
  if (local.length) return res.json({ results: local.slice(0, 5) });
  const key = norm(q);
  if (geoCache.has(key)) return res.json({ results: geoCache.get(key) });
  try {
    const wait = Math.max(0, geoLastFetch + 1100 - Date.now());
    if (wait) await new Promise((r) => setTimeout(r, wait));
    geoLastFetch = Date.now();
    const base = process.env.NOMINATIM_BASE_URL || 'https://nominatim.openstreetmap.org';
    const url = `${base}/search?format=jsonv2&limit=5&accept-language=ar&countrycodes=eg&q=${encodeURIComponent(q)}`;
    const r = await fetch(url, { headers: { 'User-Agent': 'Coders/1.0 (https://codersapp.site)', Accept: 'application/json' }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(`nominatim ${r.status}`);
    const rows = await r.json();
    const results = (Array.isArray(rows) ? rows : []).map((x) => ({
      name: String(x.display_name || '').split(',').slice(0, 3).join('،'),
      lat: Number(x.lat), lng: Number(x.lon), source: 'nominatim',
    })).filter((x) => validGeoPoint(x.lat, x.lng));
    geoCache.set(key, results);
    res.json({ results });
  } catch (e) { console.error('[geo]', e.message); res.json({ results: [] }); }
});

// Self-serve («أعلن معانا»): packages + where to pay. The InstaPay
// destination comes from env (INSTAPAY_HANDLE / INSTAPAY_NAME) — never
// hardcoded, and null until Rafiq sets his own.
app.get('/api/ads/config', requireAuth, requireOnboarded, (req, res) => {
  res.json({
    packages: AD_PACKAGES, objectives: AD_OBJECTIVES, ctas: AD_CTAS, daily_rates: AD_DAILY_RATES, radius_km: { min: AD_RADIUS_MIN_KM, max: AD_RADIUS_MAX_KM }, min_daily_budget: AD_MIN_DAILY_BUDGET, min_days: AD_MIN_DAYS,
    interests: ALL_INTERESTS,
    paymob: paymobConfig().configured,
    fawaterk: fawaterkConfig().configured,
    online_payment: fawaterkConfig().configured || paymobConfig().configured,
    instapay: process.env.INSTAPAY_HANDLE
      ? { handle: process.env.INSTAPAY_HANDLE, name: process.env.INSTAPAY_NAME || null }
      : null,
  });
});
app.post('/api/ads/estimate', requireAuth, requireOnboarded, async (req, res) => {
  const interests = Array.isArray(req.body?.target_interests) ? req.body.target_interests.filter((i) => ALL_INTERESTS.includes(i)) : [];
  const lang = ['ar', 'en'].includes(req.body?.target_lang) ? req.body.target_lang : null;
  const lat = req.body?.target_lat, lng = req.body?.target_lng, radius = Number(req.body?.target_radius_km);
  if (!validGeoPoint(lat, lng) || !Number.isFinite(radius) || radius < AD_RADIUS_MIN_KM || radius > AD_RADIUS_MAX_KM) {
    return bad(res, 400, 'confirm the ad location pin and circle radius first');
  }
  try {
    const rows = await db.adAudienceRows();
    const located = rows.filter((u) => validGeoPoint(u.geo_lat, u.geo_lng));
    const matched = located.filter((u) => haversineKm(Number(lat), Number(lng), Number(u.geo_lat), Number(u.geo_lng)) <= radius
      && (!interests.length || interests.some((i) => u.interests.includes(i)))
      && (!lang || u.lang === lang));
    const placement = AD_PLACEMENTS.includes(req.body?.placement) ? req.body.placement : 'feed';
    const dailyBudget = Number(req.body?.daily_budget) || null;
    res.json({ matched_users: matched.length, located_users: located.length, total_users: rows.length,
      basis: 'registered_users_with_saved_location',
      budget_estimate: dailyBudget ? estimateAdReach({ matched: matched.length, placement, dailyBudget }) : null });
  } catch (e) { console.error('[ads estimate]', e.message); res.json({ matched_users: null, located_users: null, total_users: null, basis: 'unavailable' }); }
});
app.get('/api/ads/mine', requireAuth, requireOnboarded, async (req, res) => {
  const rows = await db.listAds();
  res.json({ ads: rows.filter((a) => Number(a.advertiser_id) === Number(req.user.id)).map(adminAd) });
});
app.post('/api/ads', requireAuth, requireOnboarded, async (req, res) => {
  let pkg = AD_PACKAGES.find((p) => p.id === String(req.body?.package_id || ''));
  if (!pkg) {
    const placement = AD_PLACEMENTS.includes(req.body?.placement) ? req.body.placement : null;
    const days = Math.floor(Number(req.body?.days));
    if (!placement || !(days >= AD_MIN_DAYS && days <= 365)) return bad(res, 400, `choose a package or a placement with at least ${AD_MIN_DAYS} days`);
    const dailyBudget = req.body?.daily_budget == null ? AD_DAILY_RATES[placement] : Number(req.body.daily_budget);
    if (!Number.isFinite(dailyBudget) || dailyBudget < AD_MIN_DAILY_BUDGET) return bad(res, 400, `daily budget starts at ${AD_MIN_DAILY_BUDGET} EGP`);
    pkg = { id: `custom-${placement}-${days}-${dailyBudget}`, placement, days, price: Math.round(dailyBudget * days), daily_budget: dailyBudget };
  }
  const { error, fields } = validateAdFields({ ...req.body, placement: pkg.placement });
  if (error) return bad(res, 400, error);
  if (!validGeoPoint(fields.target_lat, fields.target_lng) || !fields.target_radius_km) {
    return bad(res, 400, 'confirm the ad location pin and circle radius on the map first');
  }
  const ad = await db.createAd({
    ...fields, active: false, status: 'pending_review',
    advertiser_id: req.user.id, created_by: req.user.id,
    package_id: pkg.id, package_days: pkg.days, price: pkg.price, daily_budget: pkg.daily_budget || Math.round((pkg.price / pkg.days) * 100) / 100,
    starts_at: null, ends_at: null, paid: false,
    paymob_txn_id: null, paymob_order_id: null,
    payment_proof: null, payment_ref: null, review_note: null,
  });
  await notifyAdmins('admin_ad_request', req.user.id, ['admin'], { targetId: ad.id });
  audit(req, 'ad_request_create', 'ad', ad.id, { package_id: pkg.id, price: pkg.price });
  res.status(201).json({ ad: adminAd(ad) });
});
// Advertiser uploads InstaPay proof -> waits for the admin's one-tap
// payment confirmation + content review.
app.post('/api/ads/:id/proof', requireAuth, requireOnboarded, async (req, res) => {
  const ad = await db.getAdById(req.params.id);
  if (!ad || Number(ad.advertiser_id) !== Number(req.user.id)) return bad(res, 404, 'ad not found');
  if (!['pending_payment', 'pending_review', 'rejected'].includes(ad.status) || ad.paid) return bad(res, 400, 'this ad is not waiting for payment proof');
  const proof = String(req.body?.proof || '');
  if (!validImageDataUri(proof)) return bad(res, 400, 'upload a screenshot of the InstaPay payment');
  const ref = String(req.body?.payment_ref || '').trim().slice(0, 100);
  const updated = await db.updateAd(ad.id, { payment_proof: proof, payment_ref: ref || null, status: 'pending_review', review_note: null });
  await notifyAdmins('admin_ad_request', req.user.id, ['admin'], { targetId: ad.id });
  res.json({ ad: adminAd(updated) });
});
app.delete('/api/ads/:id', requireAuth, requireOnboarded, async (req, res) => {
  const ad = await db.getAdById(req.params.id);
  if (!ad || Number(ad.advertiser_id) !== Number(req.user.id)) return bad(res, 404, 'ad not found');
  if (ad.status === 'approved' && ad.active) return bad(res, 400, 'a running ad cannot be deleted — ask the admin to stop it');
  await db.deleteAd(ad.id);
  res.json({ ok: true });
});

// Online checkout for a self-serve ad (Fawaterk primary, Paymob
// fallback). Returns the hosted checkout URL;
// payment itself is confirmed only by the webhook below.
app.post('/api/ads/:id/pay', requireAuth, requireOnboarded, async (req, res) => {
  const ad = await db.getAdById(req.params.id);
  if (!ad || Number(ad.advertiser_id) !== Number(req.user.id)) return bad(res, 404, 'ad not found');
  if (ad.paid) return bad(res, 400, 'this ad is already paid');
  if (!['pending_payment', 'pending_review'].includes(ad.status)) return bad(res, 400, 'this ad cannot be paid now');
  if (!fawaterkConfig().configured && !paymobConfig().configured) return bad(res, 503, 'online payment is not set up yet');
  const origin = `${req.protocol}://${req.get('host')}`;
  try {
    if (fawaterkConfig().configured) {
      const out = await createFawaterkCheckout({ ad, user: req.user, origin });
      // Bind this invoice to the ad: the webhook is matched by the
      // stored invoice id, never by its unsigned pay_load.
      await db.updateAd(ad.id, { fawaterk_invoice_id: out.invoice_id, fawaterk_invoice_key: out.invoice_key });
      return res.json({ checkout_url: out.checkout_url });
    }
    const out = await createPaymobCheckout({ ad, user: req.user, origin });
    res.json({ checkout_url: out.checkout_url });
  } catch (e) { console.error('[ads pay]', e.message); return bad(res, 502, 'payment gateway error — try again'); }
});
// Paymob processed-transaction webhook: HMAC-verified, amount-checked,
// idempotent. On success the ad is marked paid and — if its content was
// already approved — activates automatically for the package duration.
// If content review is still pending, it stays in review with paid=true
// and the admin's approval tap activates it instantly. Nothing ever
// shows before content review.
app.post('/api/paymob/webhook', async (req, res) => {
  const obj = req.body?.obj;
  if (!verifyPaymobWebhook(obj, req.query.hmac)) return bad(res, 401, 'bad signature');
  try {
    const ref = String(obj.order?.merchant_order_id || '');
    const m = ref.match(/^coders-ad-(\d+)$/);
    if (m && obj.success === true && obj.pending !== true) {
      const ad = await db.getAdById(Number(m[1]));
      const expectedCents = Math.round(Number(ad?.price || 0) * 100);
      if (ad && !ad.paid && Number(obj.amount_cents) === expectedCents && obj.currency === 'EGP') {
        const patch = { paid: true, paymob_txn_id: String(obj.id), paymob_order_id: String(obj.order?.id || '') };
        if (ad.status === 'pending_payment') {
          const now = new Date(); const days = Number(ad.package_days) || 7;
          Object.assign(patch, { status: 'approved', active: true, starts_at: now.toISOString(), ends_at: new Date(now.getTime() + days * 86400000).toISOString() });
        }
        await db.updateAd(ad.id, patch);
        console.log('[paymob] ad', ad.id, 'paid, status ->', patch.status || ad.status);
      }
    }
  } catch (e) { console.error('[paymob webhook]', e.message); }
  res.json({ ok: true });
});

// Fawaterk paid webhook: hashKey-verified, then the invoice is re-read
// from Fawaterk (paid flag + amount + currency) before anything is
// marked paid — the webhook body itself carries no amount and its
// pay_load is unsigned, so the ad is matched by the invoice id stored
// when the checkout was created. Idempotent; same activation rules as
// Paymob (auto-activate only after payment AND content approval).
// '_json' in the path makes Fawaterk send JSON (their documented rule);
// the plain path is kept as an alias for the dashboard setting.
async function fawaterkWebhook(req, res) {
  const body = req.body || {};
  if (!verifyFawaterkWebhook(body)) return bad(res, 401, 'bad signature');
  try {
    if (String(body.invoice_status || '').toLowerCase() === 'paid') {
      const rows = await db.listAds();
      const ad = rows.find((a) => a.fawaterk_invoice_id != null && String(a.fawaterk_invoice_id) === String(body.invoice_id));
      if (ad && !ad.paid) {
        const inv = await getFawaterkInvoice(body.invoice_id);
        const amountOk = inv && Number(inv.paid) === 1 && inv.currency === 'EGP'
          && Math.round(Number(inv.total) * 100) === Math.round(Number(ad.price || 0) * 100);
        if (amountOk) {
          const patch = { paid: true };
          if (ad.status === 'pending_payment') {
            const now = new Date(); const days = Number(ad.package_days) || 7;
            Object.assign(patch, { status: 'approved', active: true, starts_at: now.toISOString(), ends_at: new Date(now.getTime() + days * 86400000).toISOString() });
          }
          await db.updateAd(ad.id, patch);
          console.log('[fawaterk] ad', ad.id, 'paid via', body.payment_method, 'status ->', patch.status || ad.status);
        } else {
          console.error('[fawaterk webhook] invoice re-check failed for ad', ad.id);
        }
      }
    }
  } catch (e) { console.error('[fawaterk webhook]', e.message); }
  res.json({ ok: true });
}
app.post('/api/fawaterk/webhook_json', fawaterkWebhook);
app.post('/api/fawaterk/webhook', fawaterkWebhook);

// ---- admin: sponsored ads (house ads + self-serve review) ----
app.get('/api/admin/ads', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const rows = await db.listAds();
  const owners = await db.getUsersByIds([...new Set(rows.map((a) => a.advertiser_id).filter(Boolean))]);
  const map = new Map(owners.map((u) => [u.id, publicUser(u, req.user.id)]));
  // Verified perk: ads waiting for review come first, and a verified
  // advertiser's pending ad jumps ahead of unverified ones (oldest
  // first inside each group, so the queue stays fair). Everything
  // else keeps newest-first.
  const pending = (a) => a.status === 'pending_review' || a.status === 'pending_payment';
  const vPending = (a) => pending(a) && !!(map.get(a.advertiser_id) || {}).verified;
  const sorted = rows.slice().sort((a, b) => {
    const ga = vPending(a) ? 0 : pending(a) ? 1 : 2;
    const gb = vPending(b) ? 0 : pending(b) ? 1 : 2;
    if (ga !== gb) return ga - gb;
    return ga === 2 ? b.id - a.id : a.id - b.id;
  });
  res.json({
    ads: sorted.map((a) => ({
      ...adminAd(a),
      advertiser: map.get(a.advertiser_id) || null,
      review_priority: vPending(a),
    })),
  });
});
app.post('/api/admin/ads', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const { error, fields } = validateAdFields(req.body);
  if (error) return bad(res, 400, error);
  const ad = await db.createAd({
    ...fields, target_lat: null, target_lng: null, target_radius_km: null,
    active: fields.active !== false, status: 'approved',
    advertiser_id: null, created_by: req.user.id,
    package_id: null, package_days: null, price: null, daily_budget: null, paid: true,
    paymob_txn_id: null, paymob_order_id: null,
    payment_proof: null, payment_ref: null, review_note: null,
  });
  audit(req, 'ad_create', 'ad', ad.id, { title: ad.title, placement: ad.placement });
  res.status(201).json({ ad: adminAd(ad) });
});
app.patch('/api/admin/ads/:id', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const existing = await db.getAdById(req.params.id);
  if (!existing) return bad(res, 404, 'ad not found');
  const { error, fields } = validateAdFields(req.body, { partial: true });
  if (error) return bad(res, 400, error);
  const starts = fields.starts_at !== undefined ? fields.starts_at : existing.starts_at;
  const ends = fields.ends_at !== undefined ? fields.ends_at : existing.ends_at;
  if (starts && ends && Date.parse(ends) <= Date.parse(starts)) return bad(res, 400, 'ends_at must be after starts_at');
  // House ads always reach everyone; an advertiser ad keeps its circle.
  if (!existing.advertiser_id) { fields.target_lat = null; fields.target_lng = null; fields.target_radius_km = null; }
  const ad = await db.updateAd(existing.id, fields);
  audit(req, 'ad_update', 'ad', ad.id, { title: ad.title, active: ad.active });
  res.json({ ad: adminAd(ad) });
});
// One tap: confirms the InstaPay payment arrived AND approves the
// content — the ad then activates automatically for its package days.
app.post('/api/admin/ads/:id/approve', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const existing = await db.getAdById(req.params.id);
  if (!existing) return bad(res, 404, 'ad not found');
  if (!['pending_review', 'pending_payment'].includes(existing.status)) return bad(res, 400, 'this ad is not waiting for review');
  const days = Number(existing.package_days) || 7;
  // Content approved. It only goes live when payment is confirmed:
  // already paid via Paymob webhook, or an InstaPay proof the admin is
  // confirming with this same tap. Otherwise it waits for payment and
  // the Paymob webhook will activate it automatically, no second tap.
  const paymentConfirmed = !!existing.paid || !!existing.payment_proof;
  if (!paymentConfirmed) {
    const ad = await db.updateAd(existing.id, { status: 'pending_payment', active: false, review_note: null });
    audit(req, 'ad_content_approve', 'ad', ad.id, { price: ad.price, days });
    return res.json({ ad: adminAd(ad), awaiting_payment: true });
  }
  const now = new Date();
  const ad = await db.updateAd(existing.id, {
    status: 'approved', active: true, paid: true, review_note: null,
    starts_at: now.toISOString(),
    ends_at: new Date(now.getTime() + days * 86400000).toISOString(),
  });
  audit(req, 'ad_approve', 'ad', ad.id, { price: ad.price, days });
  res.json({ ad: adminAd(ad) });
});
app.post('/api/admin/ads/:id/reject', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const existing = await db.getAdById(req.params.id);
  if (!existing) return bad(res, 404, 'ad not found');
  if (!['pending_review', 'pending_payment'].includes(existing.status)) return bad(res, 400, 'this ad is not waiting for review');
  const note = String(req.body?.note || '').trim().slice(0, 300) || null;
  const ad = await db.updateAd(existing.id, { status: 'rejected', active: false, review_note: note });
  audit(req, 'ad_reject', 'ad', ad.id, { note });
  res.json({ ad: adminAd(ad) });
});
app.delete('/api/admin/ads/:id', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const ok = await db.deleteAd(req.params.id);
  if (!ok) return bad(res, 404, 'ad not found');
  audit(req, 'ad_delete', 'ad', req.params.id, {});
  res.json({ ok: true });
});
app.get('/api/admin/ads/:id/proof', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const ad = await db.getAdById(req.params.id).catch(() => null);
  if (!ad || !ad.payment_proof || !serveDataUriImage(ad.payment_proof, res)) return res.status(404).json({ error: 'proof not found' });
});

// ---- admin: announcements (broadcasts to all users) ----
app.post('/api/admin/announcements', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const { title, body, url, image } = req.body || {};
  if (!title || String(title).trim().length < 1 || String(title).length > 100) return bad(res, 400, 'title is required (1-100 characters)');
  if (!body || String(body).trim().length < 1 || String(body).length > 1000) return bad(res, 400, 'body is required (1-1000 characters)');
  let cleanUrl = null;
  if (url != null && String(url).trim() !== '') {
    cleanUrl = String(url).trim();
    if (!/^https?:\/\//i.test(cleanUrl) || cleanUrl.length > 500) return bad(res, 400, 'url must start with http:// or https://');
  }
  let cleanImage = null;
  if (image != null && String(image).trim() !== '') {
    cleanImage = String(image).trim();
    if (!/^https:\/\//i.test(cleanImage) || cleanImage.length > 500) return bad(res, 400, 'image must start with https://');
  }
  const a = await db.createAnnouncement({ title: String(title).trim(), body: String(body).trim(), url: cleanUrl, image_url: cleanImage, created_by: req.user.id });
  audit(req, 'announcement_create', 'announcement', a.id, { title: a.title });
  // Web Push to every subscribed device — reaches users with the site
  // closed. Awaited (serverless freeze) but fail-soft: the in-app
  // announcement above already landed whatever push does.
  let push = { configured: pushConfigured(), subscriptions: 0, sent: 0, removed: 0, failed: 0 };
  try {
    const subs = await db.listPushSubscriptions(5000);
    push = await sendPushToAll(subs, {
      title: a.title, body: a.body,
      url: a.url || '/#/notifications',
      ...(a.image_url ? { image: a.image_url } : {}),
      tag: 'announcement-' + a.id,
    }, (endpoint) => db.deletePushSubscriptionByEndpoint(endpoint));
  } catch (e) { console.error('[push] announcement push failed:', e.message); }
  res.status(201).json({ announcement: a, push });
});
app.delete('/api/admin/announcements/:id', requireAuth, requireOnboarded, requireAdmin, async (req, res) => {
  const ok = await db.deleteAnnouncement(req.params.id);
  if (!ok) return bad(res, 404, 'announcement not found');
  audit(req, 'announcement_delete', 'announcement', req.params.id, {});
  res.json({ ok: true });
});

// ---- admin: notifications (alerts for admins/moderators) ----
app.get('/api/admin/notifications', requireAuth, requireOnboarded, requireModerator, async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const rows = await db.listNotifications(req.user.id, { limit });
  const adminRows = rows.filter((n) => ADMIN_NOTIFICATION_TYPES.includes(n.type));
  const actors = await db.getUsersByIds([...new Set(adminRows.map((n) => n.actor_id))]);
  const map = new Map(actors.map((a) => [a.id, publicUser(a, req.user.id)]));
  res.json({ notifications: adminRows.map((n) => ({ ...n, actor: map.get(n.actor_id) || null })), unreadCount: await db.countUnreadNotifications(req.user.id, ADMIN_NOTIFICATION_TYPES) });
});
app.post('/api/admin/notifications/read', requireAuth, requireOnboarded, requireModerator, async (req, res) => {
  const { id } = req.body || {};
  await db.markNotificationsRead(req.user.id, id ?? null, ADMIN_NOTIFICATION_TYPES);
  res.json({ unreadCount: await db.countUnreadNotifications(req.user.id, ADMIN_NOTIFICATION_TYPES) });
});

// ---- mascot / favicon (site name in search + link previews) ----
// Koby as a real PNG (converted once from the WebP inlined in
// public/assets.js — see lib/mascot-png.js). Served for og:image and the
// browser tab icon; the SPA itself still uses the WebP data URI.
const MASCOT_PNG = Buffer.from(MASCOT_PNG_B64, 'base64');
function serveMascotPng(req, res) {
  res.setHeader('Content-Type', MASCOT_PNG_MIME);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.send(MASCOT_PNG);
}
app.get('/mascot.png', serveMascotPng);
app.get('/favicon.ico', serveMascotPng);
// Same routes under /api/ — these are the production URLs. On Vercel only
// /api/* reaches this app (vercel.json rewrite); /mascot.png and
// /favicon.ico are answered by static file serving and 404, so og:image
// and the tab icon must point at the /api/ paths (see public/index.html).
app.get('/api/mascot.png', serveMascotPng);
app.get('/api/favicon.ico', serveMascotPng);

// ---- PWA icons (installable app) ----
// Koby as resized PNGs (192 / 512 / 512 maskable / 180 apple-touch),
// embedded as base64 in lib/pwa-icons.js — same text-only-repo pattern as
// the mascot. The manifest points at the /api/ paths (see
// public/manifest.json); the root aliases mirror the mascot routes.
const PWA_ICONS = {
  'icon-192': Buffer.from(ICON_192_B64, 'base64'),
  'icon-512': Buffer.from(ICON_512_B64, 'base64'),
  'icon-512-maskable': Buffer.from(ICON_512_MASKABLE_B64, 'base64'),
  'apple-touch-icon': Buffer.from(ICON_180_B64, 'base64'),
};
function servePwaIcon(req, res) {
  const buf = PWA_ICONS[req.params.name];
  if (!buf) return res.status(404).json({ error: 'icon not found' });
  res.setHeader('Content-Type', PWA_ICON_MIME);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.send(buf);
}
app.get('/api/:name(icon-192|icon-512|icon-512-maskable|apple-touch-icon).png', servePwaIcon);
app.get('/:name(icon-192|icon-512|icon-512-maskable|apple-touch-icon).png', servePwaIcon);

// ---- Koby tech GIF pack (composer GIF picker) ----
// Bundled animated GIFs, embedded as base64 in lib/gif-pack.js — same
// text-only-repo pattern as the mascot and PWA icons. Public assets, no
// auth (like the mascot). GET /api/gifs lists id + labels (no base64);
// GET /api/gif/:id serves the bytes as image/gif, immutable cache.
// A picked GIF is attached to the post as a normal post image (data URI),
// so it follows the same rules as uploaded images: max 4 per post,
// public, and the feed renders it in a plain <img> so it really animates.
// Uploaded GIFs keep their animation too: handleImageFiles passes
// image/gif through without the canvas JPEG conversion (post images
// only — avatars/covers/logos still go through compressImage).
const GIF_PACK_MAP = new Map(GIF_PACK.map((g) => [g.id, Buffer.from(g.b64, 'base64')]));
app.get('/api/gifs', (req, res) => {
  res.json({ gifs: GIF_PACK.map((g) => ({ id: g.id, ar: g.ar, en: g.en })) });
});
app.get('/api/gif/:id', (req, res) => {
  const buf = GIF_PACK_MAP.get(req.params.id);
  if (!buf) return res.status(404).json({ error: 'gif not found' });
  res.setHeader('Content-Type', GIF_PACK_MIME);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.send(buf);
});

// ---- pets (الحيوان الأليف) ----
// Six round pets, embedded as base64 in lib/pet-pack.js — same
// text-only-repo pattern as the GIF pack. Public assets, no auth.
// GET /api/pets lists id + labels (no base64); GET /api/pet/:id serves
// the bytes as image/webp, immutable cache.
// Stats decay server-side from last_updated (lib/pets.js) — never from
// the user's device clock. One pet per user.
//
// petsGate 404s every pet endpoint while PETS_ENABLED is off
// (see lib/pets.js); the switch is ON since the 3D pet shipped.
const petsGate = (req, res, next) => (PETS_ENABLED ? next() : bad(res, 404, 'not found'));
const PET_PACK_MAP = new Map(PET_PACK.map((g) => [g.id, Buffer.from(g.b64, 'base64')]));
app.get('/api/pets', petsGate, (req, res) => {
  res.json({ pets: PET_PACK.map((g) => ({ id: g.id, ar: g.ar, en: g.en })) });
});
app.get('/api/pet/:id', petsGate, (req, res) => {
  const buf = PET_PACK_MAP.get(req.params.id);
  if (!buf) return res.status(404).json({ error: 'pet not found' });
  res.setHeader('Content-Type', PET_PACK_MIME);
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.send(buf);
});

// Persist a pet row after applying a delta on top of DECAYED stats.
// last_updated resets to now, so decay restarts from the action.
async function persistPet(decayed, patch, extra = {}) {
  const now = new Date().toISOString();
  const xp = patch.xp ?? decayed.xp ?? 0;
  const row = await db.savePet({
    ...decayed, ...patch, ...extra, xp,
    level: levelForXp(xp), last_updated: now,
  });
  return publicPet(row);
}
async function petCooldownLeft(feederId, ownerId) {
  const last = await db.getLastPetFeed(feederId, ownerId);
  if (!last) return 0;
  const windowMs = Number(feederId) === Number(ownerId)
    ? PET_OWN_ACTION_COOLDOWN_MS : PET_FEED_OTHER_COOLDOWN_MS;
  const left = windowMs - (Date.now() - new Date(last.created_at).getTime());
  return left > 0 ? Math.ceil(left / 1000) : 0;
}
app.get('/api/pets/me', petsGate, requireAuth, requireOnboarded, async (req, res) => {
  const row = await db.getPetByUserId(req.user.id);
  res.json({ pet: publicPet(row) });
});
app.post('/api/pets/choose', petsGate, requireAuth, requireOnboarded, async (req, res) => {
  const type = String(req.body?.type || '');
  if (!PET_TYPES.includes(type)) return bad(res, 400, 'unknown pet type');
  const now = new Date().toISOString();
  const existing = await db.getPetByUserId(req.user.id);
  // Changing pet keeps XP/level (the bond stays) but resets the stats.
  const row = await db.savePet(existing
    ? { ...existing, pet_type: type, hunger: 80, happiness: 80, energy: 80, last_updated: now }
    : { user_id: req.user.id, pet_type: type, hunger: 80, happiness: 80, energy: 80, xp: 0, level: 1, last_updated: now, last_played_at: null });
  res.json({ pet: publicPet(row) });
});
app.post('/api/pets/feed', petsGate, requireAuth, requireOnboarded, async (req, res) => {
  const row = await db.getPetByUserId(req.user.id);
  if (!row) return bad(res, 404, 'no pet yet');
  const left = await petCooldownLeft(req.user.id, req.user.id);
  if (left > 0) return bad(res, 429, 'feed cooldown', { retry_after_seconds: left });
  const pet = await persistPet(decayPet(row), feedDelta(decayPet(row)));
  await db.recordPetFeed({ feeder_id: req.user.id, owner_id: req.user.id });
  res.json({ pet });
});
app.post('/api/pets/play', petsGate, requireAuth, requireOnboarded, async (req, res) => {
  const row = await db.getPetByUserId(req.user.id);
  if (!row) return bad(res, 404, 'no pet yet');
  const lastPlayed = row.last_played_at ? new Date(row.last_played_at).getTime() : 0;
  const left = Math.ceil((PET_OWN_ACTION_COOLDOWN_MS - (Date.now() - lastPlayed)) / 1000);
  if (lastPlayed && left > 0) return bad(res, 429, 'play cooldown', { retry_after_seconds: left });
  const pet = await persistPet(decayPet(row), playDelta(decayPet(row)), { last_played_at: new Date().toISOString() });
  res.json({ pet });
});
// Public pet state for a profile — guests may see it too (profiles are public).
app.get('/api/pets/:handle', petsGate, optionalAuth, requireOnboardedOrGuest, async (req, res) => {
  const user = await db.resolveHandle(req.params.handle);
  if (!user || user.suspended) return bad(res, 404, 'user not found');
  const row = await db.getPetByUserId(user.id);
  const isOwner = !!req.user && Number(req.user.id) === Number(user.id);
  res.json({ handle: user.handle, pet: (isOwner || !row?.hidden) ? publicPet(row) : null });
});
// Hide / show my pet for everyone. Hidden: no badge, no profile card,
// nobody else can feed it. The owner always sees and controls it.
app.post('/api/pets/visibility', petsGate, requireAuth, requireOnboarded, async (req, res) => {
  const row = await db.getPetByUserId(req.user.id);
  if (!row) return bad(res, 404, 'no pet yet');
  const saved = await db.savePet({ ...row, hidden: req.body?.hidden === true });
  res.json({ pet: publicPet(saved) });
});
// Feed someone else's pet (or your own — same cooldown rules as /feed).
// One feed per feeder per pet per hour; the owner gets a notification.
app.post('/api/pets/:handle/feed', petsGate, requireAuth, requireOnboarded, async (req, res) => {
  const user = await db.resolveHandle(req.params.handle);
  if (!user || user.suspended) return bad(res, 404, 'user not found');
  const row = await db.getPetByUserId(user.id);
  // A hidden pet cannot be fed by anyone but its owner (404, no leak).
  if (!row || (row.hidden && Number(req.user.id) !== Number(user.id))) return bad(res, 404, 'user has no pet');
  const left = await petCooldownLeft(req.user.id, user.id);
  if (left > 0) return bad(res, 429, 'feed cooldown', { retry_after_seconds: left });
  const pet = await persistPet(decayPet(row), feedDelta(decayPet(row)));
  await db.recordPetFeed({ feeder_id: req.user.id, owner_id: user.id });
  if (Number(user.id) !== Number(req.user.id)) {
    await notifyUser(user.id, req.user.id, 'pet_feed');
  }
  res.json({ pet });
});
app.get('/api/pets/:handle/feed-log', petsGate, requireAuth, requireOnboarded, async (req, res) => {
  const user = await db.resolveHandle(req.params.handle);
  if (!user || user.suspended) return bad(res, 404, 'user not found');
  const feeds = await db.listPetFeeds(user.id, { limit: 20 });
  const feeders = await db.getUsersByIds([...new Set(feeds.map((f) => f.feeder_id))]);
  const byId = new Map(feeders.map((u) => [Number(u.id), publicUser(u, req.user.id)]));
  res.json({
    feeds: feeds.map((f) => ({
      feeder: byId.get(Number(f.feeder_id))
        ? { handle: byId.get(Number(f.feeder_id)).handle, name: byId.get(Number(f.feeder_id)).name }
        : { handle: null, name: null },
      created_at: f.created_at,
    })),
  });
});

// ---- user / post images as URLs (not inline base64) ----
// Avatars, covers and post images are stored as base64 data URIs in the
// DB, but the API only ever returns short URLs for them (see imageUrl()
// in lib/db.js, and enrichPosts returning image ids). The browser fetches
// each image once and caches it immutably; the ?v= hash in the URL
// changes when the stored image changes. Post images are public (guests
// too, no auth). Profile photos and covers are privacy-gated instead:
// public ones behave the same, non-public ones need a signed URL token
// (see photoAllowed) — an allowed viewer gets a 24h open token, anyone
// else gets a 60s display token, so the photo is visible but the URL in
// the page dies almost immediately. A bare URL with no (or an expired)
// token gets 403.
// 404 when the user/image is missing or has no image stored.
function serveDataUriImage(dataUri, res, req) {
  const m = /^data:((?:image|video)\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUri || ''));
  if (!m) return false;
  const buf = Buffer.from(m[2], 'base64');
  res.setHeader('Content-Type', m[1]);
  res.setHeader('Accept-Ranges', 'bytes');
  // Security (audit H1): even a previously stored SVG can never
  // execute as a page — sandboxed, no scriptable context.
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  const range = req && req.headers && req.headers.range;
  const rm = range && /^bytes=(\d*)-(\d*)$/.exec(range);
  if (rm && (rm[1] || rm[2])) {
    let start = rm[1] ? Number(rm[1]) : Math.max(0, buf.length - Number(rm[2]));
    let end = rm[1] && rm[2] ? Math.min(Number(rm[2]), buf.length - 1) : buf.length - 1;
    if (start > end || start >= buf.length) { res.status(416).setHeader('Content-Range', `bytes */${buf.length}`); res.end(); return true; }
    res.status(206); res.setHeader('Content-Range', `bytes ${start}-${end}/${buf.length}`);
    res.setHeader('Content-Length', end - start + 1); res.send(buf.subarray(start, end + 1)); return true;
  }
  res.setHeader('Content-Length', buf.length);
  res.send(buf);
  return true;
}
app.get('/api/avatar/:userId', optionalAuth, async (req, res) => {
  const user = await db.getUserById(req.params.userId).catch(() => null);
  if (!user || !user.avatar) return res.status(404).json({ error: 'avatar not found' });
  if (!photoAllowed(user, req.user || null, req.query.k, 'avatar')) return res.status(403).json({ error: 'avatar is private' });
  if (!serveDataUriImage(user.avatar, res)) return res.status(404).json({ error: 'avatar not found' });
});
app.get('/api/company-logo/:companyId', async (req, res) => {
  const company = await db.getCompanyById(req.params.companyId).catch(() => null);
  if (!company || !company.logo || !serveDataUriImage(company.logo, res)) return res.status(404).json({ error: 'logo not found' });
});
app.get('/api/cover/:userId', optionalAuth, async (req, res) => {
  const user = await db.getUserById(req.params.userId).catch(() => null);
  if (!user || !user.cover) return res.status(404).json({ error: 'cover not found' });
  if (!photoAllowed(user, req.user || null, req.query.k, 'cover')) return res.status(403).json({ error: 'cover is private' });
  if (!serveDataUriImage(user.cover, res)) return res.status(404).json({ error: 'cover not found' });
});
app.get('/api/images/:imageId', async (req, res) => {
  const row = await db.getPostImageById(req.params.imageId).catch(() => null);
  if (!row || !row.image || !serveDataUriImage(row.image, res, req)) return res.status(404).json({ error: 'image not found' });
});

// ---- static site + SPA fallback ----
// Explicit page routes (mirror the vercel.json rewrites) so local runs
// behave exactly like production, where the rewrites do this mapping.
for (const page of ['about', 'faq', 'privacy', 'terms', 'contact', 'ads']) {
  app.get(`/${page}`, (req, res) => res.sendFile(path.join(__dirname, 'public', `${page}.html`)));
}
app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// ---- seed once on first boot (never blocks startup) ----
// Exported so server.js can wait for it before listening — otherwise the
// first request can race the seed on a fresh database (flaky empty feed).
export const ready = seedIfEmpty(db).catch((e) => console.error('[seed] failed:', e.message));

export default app;
