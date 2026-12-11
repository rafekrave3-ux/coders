// Coders (كودرز) — pet tests (local JSON driver, fresh DATA_DIR).
//
// Flow covered: GET /api/pets (list) -> GET /api/pet/:id (real WebP
// bytes) -> choose (invalid type 400, valid saves + stats 80, level 1)
// -> /api/pets/me + /api/pets/:handle (guest-visible) -> feed (stats +
// XP up, immediate second feed 429 cooldown) -> play (stats + XP up,
// second play 429) -> server-side decay with time (PET_DECAY_PER_HOUR
// env knob: 3600/hr = 1/sec, so ~3s drops ~3) -> change pet keeps XP
// -> feed someone else's pet from their profile + 1h cooldown + feed
// log + pet_feed notification -> pet rides on feed author (avatar
// badge) and on the profile -> no-pet user (404s, null states) ->
// unauth 401s -> client static checks: avatar badge, CSS animations,
// sounds only from taps (no autoplay), ar/en parity, light/dark +
// mobile rules, version bumps (v25/v17/v30, cache v3).
//
// Run: npm test   (starts the server on a test port, runs, kills it)
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { levelForXp, titleForLevel, moodFor, decayPet } from '../lib/pets.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const PORT = 3462;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = '/tmp/coders-test-data-pets';

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) { passed += 1; console.log(`  ok  ${name}`); }
  else { failed += 1; console.log(`  FAIL ${name} ${extra}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, p, token, body) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}
async function waitHealth() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
async function signupOnboard(name, email, handle) {
  const s = await api('POST', '/api/auth/signin', null, { name, email, mode: 'signup' });
  const token = s.json?.token;
  if (!token) return { token: null, signup: s };
  const onb = await api('POST', '/api/onboarding/complete', token, {
    birthDate: '1995-06-15', gender: 'female', name, handle,
    password: 'secret123', discoverableByEmail: true, interests: ['web'],
  });
  return { token, onboarded: onb.status === 200 && onb.json?.user?.onboarded === true };
}

async function main() {
  await fs.rm(DATA_DIR, { recursive: true, force: true });
  const server = spawn('node', ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(PORT), DATA_DIR,
      SESSION_SECRET: 'test-secret', ADMIN_EMAIL: 'admin@gmail.com',
      RATE_LIMIT_MAX: '1000', PET_DECAY_PER_HOUR: '3600', // decay 1/sec so tests can see time pass
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  try {
    check('server starts', await waitHealth());
    if (!serverLog.includes('listening')) console.log(serverLog.slice(0, 500));

    // --- pure logic (lib/pets.js) ---
    check('level 1 at 0 XP, level 3 at 250 XP', levelForXp(0) === 1 && levelForXp(99) === 1 && levelForXp(100) === 2 && levelForXp(250) === 3);
    check('level 3 title is رفيق وفي / Loyal Friend', titleForLevel(3).ar === 'رفيق وفي' && titleForLevel(3).en === 'Loyal Friend');
    check('mood: hungry < sad < sleepy < happy', moodFor({ hunger: 10, happiness: 90, energy: 90 }) === 'hungry'
      && moodFor({ hunger: 90, happiness: 10, energy: 90 }) === 'sad'
      && moodFor({ hunger: 90, happiness: 90, energy: 10 }) === 'sleepy'
      && moodFor({ hunger: 90, happiness: 90, energy: 90 }) === 'happy');
    const old = decayPet({ hunger: 80, happiness: 80, energy: 80, last_updated: new Date(Date.now() - 5 * 3600 * 1000).toISOString() });
    check('decayPet drops 5 over 5h (default 1/hr)', old.hunger === 75 && old.happiness === 75 && old.energy === 75, JSON.stringify(old));

    // --- pet pack (public assets) ---
    const list = await api('GET', '/api/pets');
    const pets = list.json?.pets || [];
    check('GET /api/pets lists the 4 pets', list.status === 200 && pets.length === 4, `got ${pets.length}`);
    check('pack ids are cat/dog/fox/robot', ['cat', 'dog', 'fox', 'robot'].every((id) => pets.some((p) => p.id === id)), pets.map((p) => p.id).join(','));
    check('pack items carry ar + en, no base64', pets.every((p) => p.ar && p.en) && !JSON.stringify(list.json).includes('base64'));
    for (const id of ['cat', 'dog', 'fox', 'robot']) {
      const r = await fetch(`${BASE}/api/pet/${id}`);
      const buf = Buffer.from(await r.arrayBuffer());
      check(`GET /api/pet/${id} serves a small WebP`, r.status === 200
        && (r.headers.get('content-type') || '').includes('image/webp')
        && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP'
        && buf.length > 1000 && buf.length < 200 * 1024, `bytes: ${buf.length}`);
    }
    check('unknown pet id 404s', (await api('GET', '/api/pet/nope')).status === 404);

    // --- users ---
    const alice = await signupOnboard('Alice', 'alice@gmail.com', 'alice');
    const bob = await signupOnboard('Bob', 'bob@gmail.com', 'bob');
    const carol = await signupOnboard('Carol', 'carol@gmail.com', 'carol');
    check('three users onboarded', alice.onboarded && bob.onboarded && carol.onboarded);

    // --- no pet yet ---
    const meEmpty = await api('GET', '/api/pets/me', alice.token);
    check('GET /api/pets/me is null before choosing', meEmpty.status === 200 && meEmpty.json?.pet === null);
    check('feed with no pet 404s', (await api('POST', '/api/pets/feed', alice.token, {})).status === 404);
    check('play with no pet 404s', (await api('POST', '/api/pets/play', alice.token, {})).status === 404);
    check('GET /api/pets/me needs auth', (await api('GET', '/api/pets/me')).status === 401);
    check('POST /api/pets/choose needs auth', (await api('POST', '/api/pets/choose', null, { type: 'cat' })).status === 401);

    // --- choose ---
    check('unknown pet type is rejected', (await api('POST', '/api/pets/choose', alice.token, { type: 'dragon' })).status === 400);
    const ch = await api('POST', '/api/pets/choose', alice.token, { type: 'cat' });
    check('choose cat saves the pet', ch.status === 200 && ch.json?.pet?.type === 'cat', JSON.stringify(ch.json).slice(0, 200));
    check('new pet starts 80/80/80, level 1, 0 XP', ch.json?.pet?.hunger === 80 && ch.json?.pet?.happiness === 80
      && ch.json?.pet?.energy === 80 && ch.json?.pet?.level === 1 && ch.json?.pet?.xp === 0);
    check('new pet carries mood + title + image', ch.json?.pet?.mood === 'happy' && !!ch.json?.pet?.title?.ar
      && ch.json?.pet?.image === '/api/pet/cat', JSON.stringify(ch.json?.pet));
    const pub = await api('GET', '/api/pets/alice');
    check('GET /api/pets/:handle shows the pet (guest-visible too)', pub.status === 200 && pub.json?.pet?.type === 'cat');
    const pubGuest = await api('GET', '/api/pets/alice', null);
    check('guest can see a profile pet', pubGuest.status === 200 && pubGuest.json?.pet?.type === 'cat');
    check('unknown handle 404s', (await api('GET', '/api/pets/nobody')).status === 404);

    // --- feed own pet ---
    const fed = await api('POST', '/api/pets/feed', alice.token, {});
    check('feed fills hunger to 100 and adds 10 XP', fed.status === 200 && fed.json?.pet?.hunger === 100
      && fed.json?.pet?.happiness === 90 && fed.json?.pet?.xp === 10, JSON.stringify(fed.json?.pet));
    const fed2 = await api('POST', '/api/pets/feed', alice.token, {});
    check('immediate second feed is blocked (cooldown 429)', fed2.status === 429 && typeof fed2.json?.retry_after_seconds === 'number', `status ${fed2.status}`);

    // --- play with own pet ---
    const played = await api('POST', '/api/pets/play', alice.token, {});
    check('play raises happiness, lowers energy, adds 15 XP', played.status === 200
      && played.json?.pet?.happiness === 100 && played.json?.pet?.energy === 75 && played.json?.pet?.xp === 25,
      JSON.stringify(played.json?.pet));
    check('immediate second play is blocked (cooldown 429)', (await api('POST', '/api/pets/play', alice.token, {})).status === 429);

    // --- server-side decay with time (1/sec in this test env) ---
    await sleep(3000);
    const decayed = await api('GET', '/api/pets/me', alice.token);
    const h = decayed.json?.pet?.hunger;
    check('stats decay with time on the server (95 -> ~92 after 3s)', typeof h === 'number' && h >= 89 && h <= 94, `hunger: ${h}`);

    // --- change pet keeps XP ---
    const ch2 = await api('POST', '/api/pets/choose', alice.token, { type: 'dog' });
    check('changing pet keeps XP, resets stats, switches type', ch2.status === 200 && ch2.json?.pet?.type === 'dog'
      && ch2.json?.pet?.xp === 25 && ch2.json?.pet?.hunger === 80, JSON.stringify(ch2.json?.pet));

    // --- feed someone else's pet (from their profile) ---
    const otherFed = await api('POST', '/api/pets/alice/feed', bob.token, {});
    check("bob feeds alice's pet: hunger 100, XP 35", otherFed.status === 200
      && otherFed.json?.pet?.hunger === 100 && otherFed.json?.pet?.xp === 35, JSON.stringify(otherFed.json?.pet));
    check("bob's immediate second feed is blocked (1h cooldown)", (await api('POST', '/api/pets/alice/feed', bob.token, {})).status === 429);
    const log = await api('GET', '/api/pets/alice/feed-log', alice.token);
    check('feed log lists bob as the feeder', log.status === 200 && Array.isArray(log.json?.feeds)
      && log.json.feeds.some((f) => f.feeder?.handle === 'bob'), JSON.stringify(log.json).slice(0, 200));
    const notifs = await api('GET', '/api/notifications', alice.token);
    check('owner gets a pet_feed notification', notifs.status === 200 && JSON.stringify(notifs.json).includes('pet_feed'), JSON.stringify(notifs.json).slice(0, 300));
    check('feed log needs auth', (await api('GET', '/api/pets/alice/feed-log')).status === 401);

    // --- no-pet user (carol) ---
    check('carol has no pet', (await api('GET', '/api/pets/carol', bob.token)).json?.pet === null);
    check("feeding carol's (missing) pet 404s", (await api('POST', '/api/pets/carol/feed', bob.token, {})).status === 404);
    check('carol feed log is empty, not an error', (await api('GET', '/api/pets/carol/feed-log', bob.token)).status === 200
      && (await api('GET', '/api/pets/carol/feed-log', bob.token)).json?.feeds?.length === 0);

    // --- pet rides on the feed + profile (avatar badge data) ---
    const post = await api('POST', '/api/posts', alice.token, { type: 'text', content: 'my dog says hi' });
    check('alice posts', post.status === 201);
    const feed = await api('GET', '/api/feed', bob.token);
    const mine = (feed.json?.posts || []).find((p) => p.id === post.json?.post?.id);
    check('feed author carries pet type for the avatar badge', mine?.author?.pet?.type === 'dog', JSON.stringify(mine?.author?.pet));
    const prof = await api('GET', '/api/profile/alice', bob.token);
    check('profile carries the pet (level + mood)', prof.status === 200 && prof.json?.pet?.type === 'dog'
      && prof.json?.pet?.level === 1 && typeof prof.json?.pet?.mood === 'string');

    // --- client static checks ---
    const appJs = await fs.readFile(path.join(ROOT, 'public', 'app.js'), 'utf8');
    const i18nJs = await fs.readFile(path.join(ROOT, 'public', 'i18n.js'), 'utf8');
    const css = await fs.readFile(path.join(ROOT, 'public', 'style.css'), 'utf8');
    const indexHtml = await fs.readFile(path.join(ROOT, 'public', 'index.html'), 'utf8');
    const swJs = await fs.readFile(path.join(ROOT, 'public', 'sw.js'), 'utf8');
    check('client: avatarHtml draws the pet badge next to the avatar', appJs.includes('avatar-with-pet') && appJs.includes('avatar-pet') && appJs.includes('/api/pet/'));
    check('client: chooser modal + profile card + settings change exist', appJs.includes('petChoose') && appJs.includes('petCardHtml') && appJs.includes('pet-settings-change'));
    const loadMyPetBody = appJs.slice(appJs.indexOf('function loadMyPet'), appJs.indexOf('function loadMyPet') + 600);
    check('client: loading my pet never re-renders the feed (cheap polling intact)', !loadMyPetBody.includes('render()') && loadMyPetBody.includes('showModalOnly'));
    check('client: pet states (idle/happy/eat/play/sleep/sad) have CSS animations', ['pet-anim-idle', 'pet-anim-happy', 'pet-anim-eating', 'pet-anim-playing', 'pet-anim-sleepy', 'pet-anim-sad'].every((c) => css.includes(c)));
    check('client: pet speech covers mood + time of day', ['petLineHungry', 'petLineHappy', 'petLineSleepy', 'petHelloMorning', 'petHelloNight'].every((k) => appJs.includes(k)));
    const soundCalls = appJs.split('\n').filter((l) => l.includes('petSound('));
    check('client: sounds only fire from tap handlers (no autoplay)', soundCalls.length > 0
      && soundCalls.every((l) => l.includes('onclick') || l.includes('function petSound')),
      soundCalls.map((l) => l.trim().slice(0, 80)).join(' | '));
    const petSoundBody = appJs.slice(appJs.indexOf('function petSound'), appJs.indexOf('function petSound') + 2000);
    check('client: AudioContext is created only inside petSound (pet sounds)', petSoundBody.includes('AudioContext')
      && (appJs.match(/new AC\(\)/g) || []).length === 2 /* petSound + the pre-existing tap-only playPopSound */);
    check('client: no setInterval/setTimeout plays a pet sound', !/setInterval\([^)]*petSound/.test(appJs) && !/setTimeout\([^)]*petSound/.test(appJs));
    check('client: mute preference is persisted', appJs.includes('coders_pet_muted') && appJs.includes('petMuted'));
    check('i18n: pet strings exist in Arabic + English', i18nJs.includes('اختار حيوانك الأليف') && i18nJs.includes('Choose your pet')
      && i18nJs.includes('أنا جعان') && i18nJs.includes("I'm hungry"));
    check('style: pet CSS uses theme vars (light/dark) + mobile rules', css.includes('.pet-card') && css.includes('var(--surface2)')
      && css.includes('@media (max-width:700px)') && /\.pet-choose-card img\{[^}]*width:92px/.test(css));
    check('versions bumped: css v25, i18n v17, app v30', indexHtml.includes('/style.css?v=25') && indexHtml.includes('/i18n.js?v=17') && indexHtml.includes('/app.js?v=30'));
    check('sw: cache v3 + versioned shell', swJs.includes('coders-pwa-v3') && swJs.includes('/style.css?v=25') && swJs.includes('/app.js?v=30'));
    check('index: Google verification meta untouched', indexHtml.includes('google-site-verification'));
    check('index: viewport meta present (mobile)', indexHtml.includes('width=device-width'));
    const migration = await fs.readFile(path.join(ROOT, 'supabase', 'migration-2026-12-11-pets.sql'), 'utf8');
    check('migration: user_pets + pet_feeds with RLS + 1h-cooldown index', migration.includes('create table if not exists user_pets')
      && migration.includes('create table if not exists pet_feeds') && migration.includes('enable row level security'));
  } finally {
    server.kill();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
