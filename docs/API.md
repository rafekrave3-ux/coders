# Coders (كودرز) — API contract

Base URL: `/api`. All responses are JSON. Errors: `{ "error": "<message>" }`
with an HTTP status (400 validation, 401 not signed in, 403 forbidden, 404
not found, 429 rate limited, 500 server error).

Auth: stateless HMAC token, header `Authorization: Bearer <token>` (kept
for API clients such as the admin panel). The web client uses an HttpOnly
`coders_token` cookie instead (set on sign-in, sent automatically on
same-origin requests) — the token never lives in localStorage any more.
`POST /api/auth/signin` returns `{ token, user, onboarded }` and requires
`mode: "login"` or `"signup"` (the legacy no-mode branch was removed in
the 2026-12-08 security fix). `GET /api/session` returns `{ user }` for
a valid token. Tokens are `userId.ver.exp.sig` (v2 — `ver` is the user's
`session_version`) and expire 30 days after issue; an expired token, a
token with a stale version, or an old 3-part token is rejected with 401.
`POST /api/auth/sessions/revoke-all` bumps the version (logout
everywhere); password changes and admin password resets do the same.
`POST /api/auth/change-password { currentPassword?, newPassword }`
changes the caller's password (Google-only accounts may omit the current
one to set their first password). Login failures all return one generic
401 (`email or password is incorrect`) — no account enumeration. The
server refuses to boot without `SESSION_SECRET` (no fallback).
`POST /api/auth/signin` (login mode) allows 10 failed attempts per
15 min per IP+email, then 429.

**Forgot password (self-service reset, main site only):**
`POST /api/auth/forgot-password { email }` always returns `{ ok: true }`
— identical for known and unknown emails, so it cannot enumerate
accounts. For a known account it creates a 30-minute single-use token
(only its SHA-256 hash is stored, in `password_resets`; a new request
invalidates older unused tokens) and emails the reset link via Resend
(`RESEND_API_KEY`; the email is Arabic-only). Without the key the
request still succeeds but no mail is sent. The reset link is never
returned by any API response. `POST /api/auth/reset-password
{ token, newPassword }` (min 8 chars) sets the new password, bumps
`session_version` (all old sessions die) and consumes the token;
unknown/expired/reused tokens all get the same 400. Limits: 5 reset
requests/hour per IP+email, 10 reset attempts/15 min per IP, then 429.
Screens: `#/login` has a «نسيت كلمة السر؟» link, `#/forgot-password`
requests the link, `#/reset-password?token=...` sets the new password.

**Edit profile — username + password (main site only):**
`POST /api/profile` accepts `handle`: a username change is allowed at
most once per 30 days, enforced server-side from
`users.username_changed_at` (a second change inside the window gets
400 with `nextChangeAt`); the old handle is recorded in
`user_handle_history`, stays reserved forever, and old profile links
(`#/profile/<old-handle>`) keep resolving via `resolveHandle`
(current handle first, then history) — mentions resolve the same way.
The official @coders account can never change its handle, and a handle
matching a company handle is refused. `POST
/api/auth/change-password/request-code { currentPassword, newPassword,
confirmPassword }` verifies the old password (skipped for Google-only
accounts setting a first password) and emails a 6-digit Arabic-only
code (`password_change_codes`, only the SHA-256 hash stored, 10-minute
expiry, single-use, dead after 5 wrong attempts; a new request
invalidates older codes; 5 requests/hour per user, then 429). `POST
/api/auth/change-password/verify-code { code, currentPassword,
newPassword, confirmPassword }` applies the change for real — the old
password dies at once, other sessions die via the `session_version`
bump, and the current session gets a fresh token (cookie + JSON) so
the user stays signed in. Without `RESEND_API_KEY` the request step
fails with 503 and the code is never shown on screen. UI: the username
field lives in the edit-profile modal (with the 30-day rule note and
the next allowed date); «تغيير كلمة السر» opens a popup with the
three password fields, then the code step.

**Google OAuth 2.0 (real):** `GET /api/auth/google` starts the
authorization-code flow (302 to `accounts.google.com`), and
`GET /api/auth/google/callback` exchanges the code, verifies the
`id_token` via Google's tokeninfo endpoint, sets the HttpOnly session
cookie and redirects to `/#google-ok=1&onboarded=0|1` — no token rides
in the URL any more. The OAuth `state` is `exp.nonce.sig[.invite]` and
single-use. Google never signs into an existing email/password account
(the callback redirects to `/#google-linking-error=1` instead). When
Google OAuth is not configured (`GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`
unset), the start route redirects back to `/#google-error=not-configured`
and the sign-in screen shows a friendly message; the email form still works.
See "Google OAuth 2.0" below for the setup and security rules.

**Two-factor authentication (TOTP, strictly optional):** off by default
and never forced. `POST /api/auth/2fa/setup { password }` (authed,
password required — Google-only accounts set one first via
change-password) generates a fresh secret and returns
`{ secret, otpauth_url }` (no QR service — the secret is shown as
copyable text plus an `otpauth://` link that opens the authenticator
app). The secret is stored AES-256-GCM-encrypted. `POST /api/auth/2fa/enable
{ code }` verifies a 6-digit code and returns the 10 single-use backup
codes (shown once; only SHA-256 hashes are stored). `POST /api/auth/2fa/disable
{ password }` turns it off (a Google account with no password proves
ownership with a current TOTP code instead). When a 2FA-enabled account
signs in, `POST /api/auth/signin` returns `{ needs2fa: true, challenge }`
instead of a token, and the Google callback redirects to
`/#2fa=<challenge>`; `POST /api/auth/2fa/verify { challenge, code }`
exchanges the challenge for a normal session token. The challenge is a
10-minute HMAC token (`2fa.<userId>.<exp>.<nonce>.<sig>`) that can never
be used as a session token. Verify failures count per user — 5 failures
lock 2FA verify for 15 minutes, and a fresh challenge does not reset it.
A TOTP code is accepted only for a step never used before (replay guard).
The TOTP secret is stripped from every user object the API returns.

**Portfolio (CV):** `GET /api/profile/:handle/portfolio` returns
`{ skills, experience, projects }` (public). Writes are owner-only:
`POST /api/profile/skills { skill }` (1–50 chars, max 20 per user),
`DELETE /api/profile/skills/:id`, `POST /api/profile/experience
{ title, company, start_date, end_date?, description? }` (title/company
1–100, description ≤500, end ≥ start), `DELETE
/api/profile/experience/:id`, `POST /api/profile/projects
{ title, description?, url? }` (url must be http(s)),
`DELETE /api/profile/projects/:id`.

**Companies (organization pages, gold badge):** `POST /api/companies
{ name, handle, bio?, website?, location?, industry?, size?, logo? }`
(name 1–100, handle 3–24 lowercase letters/digits/_, bio ≤500, website
http(s), location/industry ≤100, size one of 1-10/11-50/51-200/201-1000/
1000+, logo a valid image data URI) — handle unique, one user may own
several companies. `GET /api/companies?q=&mine=1` lists oldest first (so
the seeded Coders company is first) with `followers_count` +
`isFollowing`; `GET /api/companies/:handle` returns
the company with `followers_count`, `isFollowing`, `isOwner` (and
`verification_requested` only for the owner). `PATCH
/api/companies/:handle` and `DELETE /api/companies/:handle` are owner-only
(the handle never changes; deleting a company unlinks its jobs).
`POST /api/companies/:handle/follow` toggles the follow and returns
`{ following, followersCount }`. `GET /api/companies/:handle/jobs` lists
that company's jobs. `POST /api/companies/:handle/request-verification`
(owner-only) flags a pending request. Admin: `GET
/api/admin/companies?status=pending` (admin only), `POST
/api/admin/companies/:id/verify` (verified=true, gold badge) and `POST
/api/admin/companies/:id/reject-verification` (clears the pending flag,
verified untouched) — both audited. Logos are served at
`GET /api/company-logo/:companyId` (same pattern as avatars, immutable
1-year cache, 404 when missing) and company objects carry the logo as
that URL. Jobs can be attached: `POST /api/jobs` accepts an optional
`company_id` (must be a company the poster owns, else 400; the job's
`company` text is filled from the company), and job responses carry a
`company` object `{ handle, name, logo, verified }` when attached
(otherwise the plain text name). The platform's own company page —
handle `coders`, name `كودرز`, website https://codersapp.site,
verified=true — is seeded by `lib/seed.js` (owner = the @coders seed
account, id 1) and must be inserted on the live DB with the same
owner_id/handle.

**Password on sign-in:** the sign-in form sends `password` when typed.
An account that set a password during onboarding (email signups) is
rejected with `401` without it; a Google account (no password) signs in
empty. A forgotten password is reset by an admin:
`POST /api/admin/users/:id/reset-password` (see below).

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
| GET /mascot.png | – | Koby mascot as PNG (converted once from the inlined WebP) | `image/png`, `Cache-Control: public, max-age=31536000, immutable` |
| GET /favicon.ico | – | same PNG as the browser tab icon | `image/png`, long cache |
| GET /manifest.json | – | PWA manifest (name كودرز, display standalone, icons below) | `application/json` |
| GET /sw.js | – | PWA service worker: versioned app-shell cache, `/api/*` data never cached, offline page on failed navigations | `application/javascript` |
| GET /offline.html | – | offline page (Arabic + English) served by the worker when the network fails | `text/html` |
| GET /api/icon-192.png | – | PWA icon 192×192 (Koby, transparent) | `image/png`, long cache |
| GET /api/icon-512.png | – | PWA icon 512×512 (Koby, transparent) | `image/png`, long cache |
| GET /api/icon-512-maskable.png | – | PWA icon 512×512 maskable (Koby on white, safe padding) | `image/png`, long cache |
| GET /api/apple-touch-icon.png | – | Apple touch icon 180×180 (Koby on white) | `image/png`, long cache |
| POST /api/auth/signin | – | `{ name (≥2), email (@gmail.com), provider?: "email"\|"google", password? }` | `{ token, user, onboarded }` — creates the account on first sign-in; first human account (or ADMIN_EMAIL) becomes admin |
| GET /api/auth/google | – | starts real Google OAuth (302 to accounts.google.com); redirects to /#google-error=not-configured when Google OAuth is not configured | 302 `Location: https://accounts.google.com/o/oauth2/v2/auth?...` |
| GET /api/auth/google/callback?code&state | – | finishes Google OAuth: validates state (HMAC, 10 min), exchanges the code, verifies the id_token | 302 `Location: /#google=<token>&onboarded=0\|1` (token in the fragment, never in a query string) |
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
| POST /api/admin/users/:id/reset-password | admin | `{ password (≥8) }` — sets a fresh scrypt hash; the admin tells the user the new password out of band (no email sender exists); cannot reset your own password here | `{ user }` |
| GET /api/admin/verifications?status | admin | | `{ requests: [{ ..., user }] }` |
| POST /api/admin/verifications/:id/decide | admin | `{ decision: "approve"\|"reject" }` | `{ request }` |

## Google OAuth 2.0

Real authorization-code flow (`lib/google.js`, no SDK, plain fetch):

1. `GET /api/auth/google` — builds Google's authorization URL
   (`accounts.google.com/o/oauth2/v2/auth`, `response_type=code`,
   `scope="openid email profile"`, `access_type=online`) with a `state`
   value that is an HMAC-signed (SESSION_SECRET) timestamp, valid 10
   minutes, and 302-redirects there.
2. Google redirects to `GET /api/auth/google/callback?code&state` — the
   server validates the state (HMAC + expiry), exchanges the code at
   `oauth2.googleapis.com/token`, then verifies the returned `id_token`
   at `oauth2.googleapis.com/tokeninfo` and checks: `aud` is OUR client
   id, `iss` is Google, `exp` is in the future, `email_verified` is
   `"true"`, and the email ends `@gmail.com`.
3. Find-or-create by that email: an existing account signs in as-is
   (auth_provider and password are NEVER changed by a Google login — an
   email account keeps its password); a new account is created with
   `auth_provider="google"`, no password, `onboarded=false` (the 6-step
   wizard still applies), handle derived from the email prefix.
4. The server issues a normal session token and redirects to
   `/#google=<token>&onboarded=0|1`. The client reads the token from the
   fragment on boot, stores it, clears the hash and fetches
   `/api/session`.

**Redirect URIs** (must be registered exactly in Google Cloud Console →
OAuth client → Authorized redirect URIs, and the server derives the URI
from the request Host, rejecting any other host):
- `https://codersapp.site/api/auth/google/callback`
- `https://www.codersapp.site/api/auth/google/callback`
- `https://coders-rho.vercel.app/api/auth/google/callback`
- `http://localhost:<port>/api/auth/google/callback` (local dev)

**Env vars:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (Vercel →
Settings → Environment Variables). Without them the start route redirects
back to the sign-in screen with a friendly "still being set up" message.
For tests only, `GOOGLE_TOKEN_URL` / `GOOGLE_TOKENINFO_URL` can point
the token endpoints at a stub server; production uses Google's defaults.

**Security notes:** the `state` HMAC prevents CSRF; the tokeninfo checks
prevent tokens minted for another app, expired tokens, and unverified
emails; the session token never travels in a query string (fragment
only), so it never lands in server logs. The email is trusted ONLY
because Google verified it in the id_token — the old "type any Gmail"
button is gone.

## Site name in search / link previews

`public/index.html` carries Open Graph tags (`og:site_name` "كودرز",
`og:title`, `og:description`, `og:type` website, `og:url`
`https://codersapp.site/`, `og:image` `https://codersapp.site/mascot.png`,
`og:locale` ar_AR), a Twitter card (`summary_large_image`), a favicon
link (`/favicon.ico`), and a JSON-LD `WebSite` schema
(`{"@context":"https://schema.org","@type":"WebSite","name":"كودرز",
"alternateName":"Coders","url":"https://codersapp.site/","inLanguage":"ar"}`)
— the JSON-LD is what makes Google show the site name next to the domain
in search results. `/mascot.png` and `/favicon.ico` serve the Koby
mascot as a real PNG (converted once from the WebP inlined in
`public/assets.js`; the PNG bytes live as base64 text in
`lib/mascot-png.js` — no binary file in the repo).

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
  mascot (`mascot`) and the 7 animated reactions (`reactionLike`,
  `reactionLove`, `reactionLaughing`, `reactionWow`, `reactionSad`,
  `reactionCare`, `reactionAngry`) as data URIs. Use only these for
  mascot/reactions; never hotlink.
