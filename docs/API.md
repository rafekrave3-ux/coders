# Coders (كودرز) — API contract

Base URL: `/api`. All responses are JSON. Errors: `{ "error": "<message>" }`
with an HTTP status (400 validation, 401 not signed in, 403 forbidden, 404
not found, 429 rate limited, 500 server error).

Auth: stateless HMAC token, header `Authorization: Bearer <token>`.
`POST /api/auth/signin` returns `{ token, user, onboarded }`; the client
stores the token in localStorage and sends it on every authed call.
`GET /api/session` returns `{ user }` for a valid token.
Tokens are `userId.exp.sig` and expire 30 days after issue; an expired
token is rejected with 401. Sign-out is client-side (the client drops its
token) — there is no server-side revocation, so a leaked token stays valid
only until its 30-day expiry.

**Onboarding gate:** a signed-in account with `onboarded=false` can only
use the wizard's routes (signin, session, check-handle,
onboarding/complete, preferences, suggestions). Every other authed
endpoint returns `403 "complete onboarding first"` until the 6-step
wizard is done. Anonymous (unsigned) reads of the feed, a post, comments,
search, trends and public profiles stay open.

**Admin:** the `/api/admin/*` endpoints below are the backend of the
separate admin site (`coders-admin`, `admin.codersapp.site`). This site
has no admin UI of its own — no admin page, links or buttons anywhere;
the endpoints stay here, protected by `is_admin`.

## Objects

**User (public)** — `{ id, name, handle, email, auth_provider, dob?, gender?,
bio, location, website, avatar?, cover?, verified, is_admin, suspended,
onboarded, discoverable_by_email?, created_at }`.
`password_hash` is never returned. `dob`/`gender`/`discoverable_by_email`
are returned ONLY to the owner (sign-in / session / own profile
responses); every other user object (feed authors, search results,
people, comments, admin lists) strips them.

**Post (enriched, as returned by feed/profile/search)**:
```json
{
  "id": 1, "user_id": 2, "type": "text|code|poll",
  "content": "...", "code": null, "code_lang": null,
  "reply_policy": "everyone|following|followers_and_following|mentioned|verified",
  "disclose_paid": false, "disclose_ai": false,
  "created_at": "2026-12-03T10:00:00.000Z",
  "author": { "...public user..." },
  "images": ["data:image/...;base64,..."],
  "pollOptions": [{ "id": 1, "text": "...", "position": 0, "votes": 3, "percent": 60 }],
  "myVote": 1, "totalVotes": 5,
  "reactions": { "like": 2, "love": 1, "sad": 0, "laugh": 0, "angry": 0 },
  "myReaction": "love",
  "commentsCount": 2, "repostsCount": 1, "reposted": false, "bookmarked": true,
  "canReply": true
}
```
Scheduled posts have `created_at` = their scheduled instant and are hidden
from feed/profile/search until that instant passes.

## Endpoints

| Method & path | Auth | Body / query | Returns |
|---|---|---|---|
| GET /api/health | – | | `{ ok, db: "local"\|"supabase", now }` |
| POST /api/auth/signin | – | `{ name (≥2), email (@gmail.com), provider?: "email"\|"google", password? }` | `{ token, user, onboarded }` — creates the account on first sign-in; first human account (or ADMIN_EMAIL) becomes admin |
| POST /api/auth/signout | – | | `{ ok: true }` (tokens are stateless; client drops its copy) |
| GET /api/session | yes | | `{ user }` |
| GET /api/users/check-handle?handle= | – | | `{ available: bool, error? }` — handle `/^[a-z0-9_]{3,24}$/` |
| POST /api/onboarding/complete | yes | `{ birthDate (YYYY-MM-DD), gender: "male"\|"female", name, handle, password?, discoverableByEmail?, interests?: string[], avatar?: dataURI }` — password REQUIRED (≥8) when auth_provider=email, optional when google | `{ user }` (onboarded=true) |
| GET /api/preferences | yes | | `{ lang: "ar"\|"en", theme: "dark"\|"light", saved: bool }` |
| POST /api/preferences | yes | `{ lang?, theme? }` | saved preferences |
| GET /api/feed?tab=foryou\|following&limit&offset | optional | limit default 50 max 100 | `{ posts: [enriched] }` |
| GET /api/posts/:id | optional | | `{ post: enriched }` |
| POST /api/posts | yes | `{ type, content (≤500), code? (≤4000, code only), codeLang? (≤30), pollOptions? (2–4, ≤40 chars each), images? (≤4 data URIs, each valid image ≤2MB), scheduledFor? (ISO future instant), replyPolicy?, disclosePaid?, discloseAi? }` | 201 `{ post: enriched }` |
| DELETE /api/posts/:id | yes | own post or admin | `{ ok: true }` |
| GET /api/scheduled | yes | | `{ posts: [enriched future posts] }` |
| DELETE /api/scheduled/:id | yes | owner only, before publish | `{ ok: true }` |
| GET /api/posts/:id/comments | optional | | `{ comments: [{ id, post_id, user_id, content, created_at, author }] }` oldest-first |
| POST /api/posts/:id/comments | yes | `{ content (≤500) }` — 403 when the post's reply policy blocks the viewer | 201 `{ comment }` |
| POST /api/posts/:id/react | yes | `{ kind: "like"\|"love"\|"sad"\|"laugh"\|"angry"\|null }` (null removes) | `{ reactions: {...}, myReaction }` |
| POST /api/posts/:id/vote | yes | `{ optionId }` (poll posts only) | `{ pollOptions: [...with votes/percent], myVote, totalVotes }` |
| POST /api/posts/:id/repost | yes | | `{ reposted, repostsCount }` |
| POST /api/posts/:id/bookmark | yes | | `{ bookmarked }` |
| GET /api/bookmarks?limit&offset | yes | per-account list, newest first | `{ posts: [enriched] }` |
| POST /api/posts/:id/report | yes | `{ reason (≥3 chars) }` | 201 `{ report }` |
| POST /api/users/:id/report | yes | `{ reason (≥3 chars) }` | 201 `{ report }` |
| GET /api/trends | – | | `{ trends: [{ tag, count }] }` top 10 hashtags |
| GET /api/search?q= | optional | q ≥ 2 chars | `{ users: [public], posts: [enriched] }` |
| GET /api/profile/:handle | optional | | `{ profile, stats: { followers, following, posts }, posts: [enriched], links, interests (owner only), isFollowing }` |
| POST /api/profile | yes | `{ name?, bio? (≤160), location? (≤60), website? (≤120), birthDate?, gender?, discoverableByEmail? }` | `{ user }` |
| POST /api/profile/avatar | yes | `{ image: dataURI ≤2MB }` | `{ user }` |
| POST /api/profile/cover | yes | `{ image: dataURI ≤2MB }` | `{ user }` |
| DELETE /api/profile/cover | yes | | `{ user }` (cover=null) |
| GET /api/profile/links | yes | | `{ links: [{ id, platform, url }] }` |
| POST /api/profile/links | yes | `{ links: [{ platform, url }] }` ≤12, platforms: github, x, linkedin, youtube, instagram, facebook, telegram, whatsapp, email, website | `{ links }` |
| GET /api/people | yes | all registered users except viewer, newest first | `{ people: [public + isFollowing] }` |
| GET /api/suggestions?limit | yes | default 8 | `{ suggestions: [public] }` (not yet followed) |
| POST /api/users/:id/follow | yes | | `{ following, followers }` |
| GET /api/verification/me | yes | | `{ verified, progress: { followers, posts, ageDays, met, unmet: [...] }, request }` — thresholds: 100 followers / 10 posts / 30 days |
| POST /api/verification/request | yes | `{ category (2–40), reason (10–500) }` — auto-approves when thresholds met, else `{ approved: false, unmet }` | `{ approved, progress, unmet? }` |
| GET /api/admin/overview | admin | | `{ stats: { users, posts, reactions, pendingVerifications, openReports } }` |
| GET /api/admin/users?q&limit&offset | admin | | `{ users: [public + followers + posts], total }` |
| GET /api/admin/posts?limit&offset | admin | | `{ posts: [enriched] }` |
| GET /api/admin/reports?status | admin | | `{ reports: [{ ..., reporter, reportedUser, post }] }` |
| POST /api/admin/reports/:id/resolve | admin | `{ action: "dismiss"\|"delete_post" }` | `{ report }` |
| POST /api/admin/users/:id/suspend | admin | `{ suspended: bool }` | `{ user }` |
| POST /api/admin/users/:id/verify | admin | `{ verified: bool }` | `{ user }` |
| POST /api/admin/users/:id/admin | admin | `{ is_admin: bool }` — cannot change your own admin role | `{ user }` |
| GET /api/admin/verifications?status | admin | | `{ requests: [{ ..., user }] }` |
| POST /api/admin/verifications/:id/decide | admin | `{ decision: "approve"\|"reject" }` | `{ request }` |

## Reply-policy rules (server-enforced; `post.canReply` mirrors them)
- `everyone`: anyone. `following`: the author follows the viewer.
- `followers_and_following`: the author follows the viewer, OR the viewer
  follows someone the author follows. `mentioned`: `@handle` of the viewer
  appears in the post text. `verified`: the viewer is verified.
- The post author can always reply.

## Images
- Post/avatar/cover images are base64 data URIs (`data:image/...;base64,...`),
  compressed in the browser before upload (max dimension 1200px, JPEG/WebP
  quality ~0.8) — same approach as Mirsal's client-side compression.
- Served images: `public/assets.js` defines `window.CODERS_ASSETS` with the
  mascot (`mascot`) and the 5 robot reactions (`reactionLike`,
  `reactionLove`, `reactionSad`, `reactionLaughing`, `reactionAngry`) as
  data URIs. Use only these for mascot/reactions; never hotlink.
