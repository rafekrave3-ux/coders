# Coders — Security Audit Fix Plan (2026-12-08)

Audit: 2026-12-08 ~00:04 EET (read-only; nothing fixed). User approved the
fix on 2026-12-08 ~04:37 EET after a threat to destroy the platform.
This plan was written by re-reading the code (no audit report file exists
in the workspace); every finding below was re-verified against the code.

## Verified evidence (code locations)

- C1 — `app.js` sign-in, no-`mode` branch (~line 548): a Google-only
  account (no `password_hash`) signs in with just the Gmail + any name,
  and the branch renames the victim (`updateUser({name})`). Combined with
  the `ADMIN_EMAIL` auto-promote (`app.js:538`, also `:701` Google
  callback), an attacker who knows the admin Gmail gets an admin token.
- C2 — `lib/db.js:1614`: server Supabase client uses `SUPABASE_ANON_KEY`.
  RLS is OFF (no `enable row level security` anywhere in `supabase/`).
  Anyone with the anon key can use PostgREST to UPDATE users
  (`is_admin=true`, overwrite `password_hash`/`two_factor_secret`) and
  read DMs / private Koby chats. Key is NOT in the repo and NOT shipped
  to the browser, so this is conditional on the key leaking — but the
  anon key is public by Supabase design and must be assumed obtainable.
- C3 — `lib/auth.js:61`: `getSecret()` falls back to the public literal
  `'dev-only-insecure-secret-change-me'`. Vercel prod HAS `SESSION_SECRET`
  set (verified keys-only), so not live exploitable — but the fallback
  must go and boot must fail closed.
- H1 — `app.js` `validImageDataUri()` accepts any `image/*` incl.
  `image/svg+xml`; `serveDataUriImage()` serves it inline with that
  Content-Type. An SVG with `<script>` executes when its URL is opened
  directly in a browser (stored XSS). No `Content-Disposition` /
  CSP on image responses.
- H2 — `lib/auth.js`: stateless 30-day tokens, no revocation. Sign-out
  is client-side only; suspend already 403s in `requireAuth`, but a
  stolen token stays valid until expiry.
- H3 — `app.js:160-170`: one global limiter, 200 req/60s per `req.ip`,
  no `app.set('trust proxy')` anywhere → behind Vercel every user shares
  the edge IP. No per-endpoint brute-force limits.
- H4 — `app.js:630-660` 2FA verify: attempts are keyed by challenge
  nonce, and each sign-in issues a fresh nonce → lockout is restartable.
  `lib/totp.js` `verifyTotp` has no replay protection (same code valid
  for its whole ±1-step window, reusable).
- H5 — `app.js:2080` suspend, `:2100` admin flag, `:2112` role,
  `:2129` reset-password: each blocks only self-action, never
  admin-on-admin. Any admin can suspend / demote / reset the password
  of any other admin, including `@coders`.
- H6 — `public/app.js:12,684,735`: session token in `localStorage`
  (`coders_token`); Google callback puts the token in the URL fragment.
  Any XSS can steal it.
- Mediums, all verified: sign-in returns distinct 404/401/403
  (enumeration); Google callback silently signs into an existing
  email/password account (`app.js:699-706`); OAuth state is
  `exp.hexSig` with no nonce and reusable inside its window
  (`lib/google.js:69-90`, state `exp.sig[.invite]` at `app.js:671`);
  `checkPassword` accepts legacy unsalted `sha256:` and nothing
  re-hashes on login (`lib/auth.js:30-41`); TOTP secrets stored
  plaintext in `users.two_factor_secret`; no self-service password
  change/reset endpoint; moderators may EDIT any post
  (`app.js:1034-1041`, same rule as delete); profile/company `website`
  rendered as `<a href>` with no scheme check
  (`public/app.js:2442,3105`); no CSP / framing headers (only
  `X-Content-Type-Options: nosniff`); first human becomes admin
  (`app.js:459-460` `isFirstHuman`); 2FA setup needs no re-auth
  (`app.js:580` setup = auth only).

## Fix order (approved)

C1 → C3 → H1 → C2 → H3/H4 → H2 → H5 → H6 → mediums.

## Per-finding fix design

### C1 — remove the legacy no-mode branch
- Delete the `else` (no-mode) branch in `/api/auth/signin`. Requests
  without `mode` get `400 'mode is required'`. The victim-rename code
  dies with the branch.
- Client: the login/signup screens already send `mode`; verify no
  client call relies on no-mode (search `signin` call sites).
- **Existing tests must be updated**: `test-local.js` and others call
  signin without `mode` all over (e.g. `test-local.js:174,204`);
  convert each to `mode: 'signup'` (account creation) or
  `mode: 'login'` (existing account) as appropriate, or they fail.

### C3 — fail closed without SESSION_SECRET
- `getSecret()` throws when `SESSION_SECRET` is unset (no literal
  anywhere). `app.js:27` calls it at module load, so the server
  refuses to boot. Tests already spawn with `SESSION_SECRET`
  set, so they keep passing.
- New tests: unit (throws without the env var) + boot (spawn without
  it → process exits / health never comes up).

### H1 — reject SVG, harden image serving
- `validImageDataUri()`: allowlist `image/jpeg`, `image/png`,
  `image/webp`, `image/gif` only; reject `image/svg+xml` (and anything
  else). Applies to avatar, cover and post images (all use it).
- `serveDataUriImage()`: add `Content-Security-Policy: default-src
  'none'; sandbox` + `Content-Disposition: inline` so even a stored
  SVG could never execute as a page.
- Client canvas already emits JPEG, so no UX change.

### C2 — RLS + service-role key (biggest job)
- `lib/db.js`: prefer `SUPABASE_SERVICE_ROLE_KEY` when set, fall back
  to the anon key (local dev / tests). Log a loud warning on fallback.
- Migration `supabase/migration-2026-12-08-security-rls.sql`
  (written, NOT applied): `enable row level security` on all 39
  tables, NO permissive policies → direct PostgREST access as anon /
  authenticated is denied entirely. The service-role key bypasses
  RLS, so the server keeps working.
- **Env var the parent must set**: `SUPABASE_SERVICE_ROLE_KEY` in
  Vercel production (copy from the Supabase dashboard; never in chat
  or files). The value must come from Supabase — the key is not in
  this repo.
- **Apply order (critical)**: (1) set the env var in Vercel,
  (2) push the new code (it uses the service key),
  (3) apply the RLS migration. Applying RLS before the push breaks
  the live server (anon key gets deny-all). Applying it after a push
  that still uses the anon key also breaks live. The three steps must
  happen in that order, close together.
- Check nothing else talks to PostgREST directly: `public/app.js`
  has no Supabase usage (verified by grep); the admin panel
  (`coders-admin`, separate repo) calls this API, not PostgREST —
  confirm before pushing.

### H3 — trust proxy + per-endpoint limits
- `app.set('trust proxy', 1)` (one hop: Vercel edge) so `req.ip` is
  the real client IP from `X-Forwarded-For`.
- Keep the global 200/60s limiter (env `RATE_LIMIT_MAX`).
- New per-endpoint limiter for auth brute force: `/api/auth/signin`
  (login mode) and `/api/auth/2fa/verify` — 10 failed attempts per
  15 min per (IP + email/target), then 429. In-memory Map is
  best-effort on serverless (documented as such, same as today).
- Tests use a low `RATE_LIMIT_MAX` spawn for the trust-proxy check
  and a high one for the signin-limiter check (separate servers).

### H4 — 2FA lockout that survives re-sign-in + replay protection
- Attempts keyed by **userId** (not challenge nonce), in-memory
  `{count, lockedUntil}`; 5 failures → 15-min lockout; verify
  returns 429 while locked, even for a freshly issued challenge.
  Success resets the counter.
- Replay: new column `users.two_factor_last_step` (migration
  `...-security-sessions.sql`); verify computes which 30s step a
  code matches and rejects it if it equals the stored step, then
  stores the matched step. Same treatment for the enable flow.
- Backup codes: already single-use by hash lookup (verify in the
  implementation phase).

### H2 — session revocation
- New column `users.session_version` (integer, default 0; same
  migration). Tokens become `userId.ver.exp.sig` (4 parts);
  `verifyToken` accepts the new format and `requireAuth` /
  `optionalAuth` reject tokens whose `ver` ≠ the user's current
  `session_version`. Old 3-part tokens are rejected outright
  (all users sign in again after the push — acceptable, one-time).
- New endpoint `POST /api/auth/sessions/revoke-all` (authed) → bumps
  the caller's version (logout everywhere).
- Password change (below) and admin password reset also bump the
  version, so a stolen token dies the moment the password changes.
  Suspend already 403s in `requireAuth`; no extra work needed.

### H5 — owner-only for admin-on-admin actions
- New helper: acting on a target who is an admin (`is_admin` or
  role `admin`) requires the requester to be the owner
  (`req.user.email === ADMIN_EMAIL`). Applies to suspend, role,
  admin-flag, reset-password, and verify/unverify of an admin
  (verify is harmless but keep the rule uniform). Self-blocks stay.
- `@coders` is an admin, so it is covered by the same rule.
- Every rejection is audit-logged (existing `audit()` call — keep).

### H6 — HttpOnly cookies for the web client
- Server: on sign-in / 2FA-verify / Google callback, also set
  `Set-Cookie: coders_token=<token>; HttpOnly; SameSite=Lax;
  Path=/; Max-Age=2592000` (+ `Secure` in production). `requireAuth`
  / `optionalAuth` accept the cookie first, Bearer second.
- **Compat decision (deliberate)**: sign-in JSON keeps returning
  `token` for API clients — the separate admin panel
  (`coders-admin`) signs in with email+password and stores the
  Bearer token. Removing it would break the admin panel. The web
  client stops reading/storing the JSON token entirely and relies
  on the cookie; XSS can then no longer steal the web session.
- Client: remove `localStorage` token reads/writes
  (`coders_token`); sign-in stores nothing; boot calls
  `/api/session` (cookie is sent automatically, same-origin);
  Google callback no longer needs the `#google=` fragment token
  (server sets the cookie on redirect; client just clears the
  hash). Sign-out calls the server to clear the cookie
  (`Set-Cookie` with `Max-Age=0`).
- `fetch` calls in `public/app.js` are same-origin, so cookies go
  along by default; confirm no call uses `mode: 'no-cors'` or a
  cross-origin base.

### Mediums (in order)
1. **Enumeration**: login mode returns one generic `401 'email or
   password is incorrect'` for unknown email, wrong password, and
   Google-only accounts attempting email sign-in. (Signup keeps
   409 for an already-registered email — inherent to the flow.)
2. **Google silent linking**: the callback refuses when the email
   already belongs to an email/password account — redirect to
   `/#google-linking-error=1` (no token) with a client message
   telling the user to sign in with email first. Google-provider
   accounts and brand-new emails behave as today.
3. **OAuth state nonce**: state becomes `exp.nonce.sig[.invite]`
   (`nonce` = 16 hex chars); `verifyState` checks the nonce format
   and the HMAC over `google-oauth-state:<exp>:<nonce>`; `app.js`
   keeps a single-use set of seen nonces (best-effort on
   serverless). The invite suffix is preserved (state's 4th segment
   is still the invite code).
4. **Legacy SHA-256 upgrade**: on a successful login whose stored
   hash is `sha256:`, re-hash to scrypt and save immediately.
5. **TOTP secrets plaintext**: encrypt at rest with AES-256-GCM,
   key derived from `SESSION_SECRET` (HKDF, distinct info string
   — no new env var). Stored as `enc:v1:<iv>:<ct>` in the same
   column; readers accept `enc:` or legacy plaintext and
   re-encrypt on next save. (Key rotation is a later job.)
6. **Self-service password change**: new `POST
   /api/auth/change-password` (authed): `{currentPassword?,
   newPassword}`. Accounts WITH a password must pass the current
   one; Google-only accounts may omit it (sets their first
   password). Min 8 chars, scrypt, bumps `session_version`.
   Forgot-password reset needs an email sender — **blocked**:
   there is no mail sender; do not build one here. Flag for the
   parent (needs a mail-sender decision).
7. **Moderator edit**: post edit becomes owner-or-admin only;
   moderators keep DELETE (audit-logged) but lose EDIT (editing
   someone else's words is the integrity issue). Client: hide the
   edit button for moderators on others' posts (server enforces).
8. **`javascript:` URLs**: server rejects `website` values whose
   scheme is not `http:`/`https:` on profile save and company
   create/update (400); client render also only links http(s).
9. **CSP / framing**: global headers — `Content-Security-Policy:
   default-src 'self'; img-src 'self' data: blob: https:;
   script-src 'self' 'unsafe-inline'; style-src 'self'
   'unsafe-inline'; frame-ancestors 'none'; object-src 'none';
   base-uri 'self'` (inline scripts/styles exist, so
   `'unsafe-inline'` stays — document it), `X-Frame-Options: DENY`.
   Check `public/index.html` for inline scripts before finalising.
10. **First-human admin**: delete the `isFirstHuman` branch; only
    `ADMIN_EMAIL` auto-promotes. Update `test-local.js`
    ('first human account is admin' check) accordingly.
11. **2FA setup re-auth**: setup/enable/disable require the
    account password in the body, verified against the stored
    hash. Google-only accounts must first set a password via the
    new change-password endpoint (their session alone is not
    enough to provision a new factor). Document in the client
    copy.

## Files the implementation phase will touch

- `lib/auth.js` — fail-closed `getSecret`, token format + version,
  TOTP-secret encryption helpers.
- `lib/totp.js` — return the matched step from verification (for
  replay protection).
- `lib/db.js` — service-role key preference; `session_version`
  plumbing (no new methods expected beyond `updateUser`).
- `lib/google.js` — state nonce.
- `app.js` — C1, H3, H4, H5, H2 endpoints, H6 cookies, CSP headers,
  mediums 1–4, 6–8, 10–11.
- `public/app.js`, `public/i18n.js`, `public/style.css` — H6 client
  (no more localStorage token), moderator edit button, linking
  error copy, 2FA-setup password prompt.
- `supabase/schema.sql` — keep in sync with the two new migrations
  (new columns + RLS note).
- `package.json` — add the three new test files to the `test` script.
- `~/workspace/coders-deploy-paths.txt` — add new files.

## Test files (new, red phase — they assert fixed behaviour)

- `test/test-security-auth.js` — C1, C3, H4, H5, enumeration,
  legacy-hash upgrade, moderator edit, `javascript:` URLs,
  Google linking refusal, OAuth state single-use, 2FA-setup re-auth.
- `test/test-security-sessions.js` — H2 (revoke-all, password-change
  bump), H6 (HttpOnly cookie set + cookie auth + Bearer compat).
- `test/test-security-limits.js` — H3 (trust proxy, signin brute
  force), H1 (SVG rejection, image CSP), CSP/framing headers.

## Sequencing / coordination notes

- Do NOT edit shared files until the photo-privacy + verification
  badge work has landed (another agent is in those files now).
- Do NOT apply the migrations — the parent applies them.
- Push order for C2 (see above): env var → push → RLS migration.
- After the push, ALL web users must sign in again (token format
  change). Tell the user this once, briefly.
- Admin panel compat: Bearer tokens keep working (H6 decision);
  confirm `coders-admin` still signs in after the push.
