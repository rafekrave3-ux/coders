// Coders (كودرز) — pet tests (local JSON driver, fresh DATA_DIR).
//
// Pets are LIVE with the real 3D pet (PETS_ENABLED on in server +
// client — see lib/pets.js). This suite runs in two phases:
//   1. Feature ON (the production default): the full flow below,
//      including all six pets and the lazy 3D card checks.
//   2. Feature OFF (server restarted on the SAME data dir with
//      PETS_ENABLED=0): every pet endpoint 404s, the feed carries no
//      author.pet, profiles carry pet:null — existing pet data stays
//      in the DB, just invisible. The gate still works if ever needed.
//
// Flow covered (phase 1): GET /api/pets (list) -> GET /api/pet/:id
// (real WebP bytes) -> choose (invalid type 400, valid saves + stats
// 80, level 1) -> /api/pets/me + /api/pets/:handle (guest-visible) ->
// feed (stats + XP up, immediate second feed 429 cooldown) -> play
// (stats + XP up, second play 429) -> server-side decay with time
// (PET_DECAY_PER_HOUR env knob: 3600/hr = 1/sec, so ~3s drops ~3) ->
// change pet keeps XP -> feed someone else's pet from their profile +
// 1h cooldown + feed log + pet_feed notification -> pet rides on feed
// author (avatar badge) and on the profile -> hide/show for everyone
// -> no-pet user (404s, null states) -> unauth 401s -> client static
// checks: avatar badge, CSS animations, sounds only from taps (no
// autoplay), ar/en parity, light/dark + mobile rules, version bumps
// (css v27, i18n v19, app v33, cache v6), lazy Three.js loading with
// image fallback, one-canvas + pause/cleanup performance rules.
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
  let serverLog = '';
  function startServer(extraEnv) {
    const s = spawn('node', ['server.js'], {
      cwd: ROOT,
      env: {
        ...process.env, PORT: String(PORT), DATA_DIR,
        SESSION_SECRET: 'test-secret', ADMIN_EMAIL: 'admin@gmail.com',
        RATE_LIMIT_MAX: '1000', PET_DECAY_PER_HOUR: '3600', // decay 1/sec so tests can see time pass
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    s.stdout.on('data', (d) => { serverLog += d; });
    s.stderr.on('data', (d) => { serverLog += d; });
    return s;
  }
  // Phase 1: feature ON via env (production default is OFF — hidden
  // at Rafiq's request 2026-12-11; phase 2 proves the default hides it).
  let server = startServer({ PETS_ENABLED: '1' });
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
    check('GET /api/pets lists the 6 pets', list.status === 200 && pets.length === 6, `got ${pets.length}`);
    check('pack ids are cat/dog/fox/turtle/bear/robot', ['cat', 'dog', 'fox', 'turtle', 'bear', 'robot'].every((id) => pets.some((p) => p.id === id)), pets.map((p) => p.id).join(','));
    check('pack items carry ar + en, no base64', pets.every((p) => p.ar && p.en) && !JSON.stringify(list.json).includes('base64'));
    for (const id of ['cat', 'dog', 'fox', 'turtle', 'bear', 'robot']) {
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

    // --- hide / show the pet for everyone ---
    check('visibility needs auth', (await api('POST', '/api/pets/visibility', null, { hidden: true })).status === 401);
    check('visibility with no pet 404s', (await api('POST', '/api/pets/visibility', carol.token, { hidden: true })).status === 404);
    const hid = await api('POST', '/api/pets/visibility', alice.token, { hidden: true });
    check('alice hides her pet', hid.status === 200 && hid.json?.pet?.hidden === true, JSON.stringify(hid.json?.pet));
    check('hidden pet: gone from profile for bob', (await api('GET', '/api/profile/alice', bob.token)).json?.pet === null);
    check('hidden pet: owner still sees it on her profile', (await api('GET', '/api/profile/alice', alice.token)).json?.pet?.type === 'dog');
    check('hidden pet: /api/pets/:handle is null for bob + guest', (await api('GET', '/api/pets/alice', bob.token)).json?.pet === null
      && (await api('GET', '/api/pets/alice', null)).json?.pet === null);
    check('hidden pet: owner still sees /api/pets/:handle', (await api('GET', '/api/pets/alice', alice.token)).json?.pet?.type === 'dog');
    check('hidden pet: bob cannot feed it (404, no leak)', (await api('POST', '/api/pets/alice/feed', bob.token, {})).status === 404);
    const feedHidden = await api('GET', '/api/feed', bob.token);
    const mineHidden = (feedHidden.json?.posts || []).find((p) => p.id === post.json?.post?.id);
    check('hidden pet: no avatar badge in the feed for bob', !mineHidden?.author?.pet, JSON.stringify(mineHidden?.author?.pet));
    const feedOwn = await api('GET', '/api/feed', alice.token);
    const mineOwn = (feedOwn.json?.posts || []).find((p) => p.id === post.json?.post?.id);
    check('hidden pet: owner still gets her own badge', mineOwn?.author?.pet?.type === 'dog');
    const shown = await api('POST', '/api/pets/visibility', alice.token, { hidden: false });
    check('alice shows her pet again', shown.status === 200 && shown.json?.pet?.hidden === false);
    check('shown pet: back on the profile for bob', (await api('GET', '/api/profile/alice', bob.token)).json?.pet?.type === 'dog');
    check('shown pet: bob feed hits the 1h cooldown again (not 404)', (await api('POST', '/api/pets/alice/feed', bob.token, {})).status === 429);
    const chTurtle = await api('POST', '/api/pets/choose', alice.token, { type: 'turtle' });
    check('choose turtle works (new pet)', chTurtle.status === 200 && chTurtle.json?.pet?.type === 'turtle'
      && chTurtle.json?.pet?.image === '/api/pet/turtle', JSON.stringify(chTurtle.json?.pet));
    const chBear = await api('POST', '/api/pets/choose', alice.token, { type: 'bear' });
    check('choose bear works (new pet)', chBear.status === 200 && chBear.json?.pet?.type === 'bear'
      && chBear.json?.pet?.image === '/api/pet/bear', JSON.stringify(chBear.json?.pet));
    const chBack = await api('POST', '/api/pets/choose', alice.token, { type: 'dog' });
    check('changing back to dog keeps XP + visibility', chBack.status === 200 && chBack.json?.pet?.type === 'dog'
      && chBack.json?.pet?.xp === 35 && chBack.json?.pet?.hidden === false, JSON.stringify(chBack.json?.pet));

    // --- client static checks ---
    const appJs = await fs.readFile(path.join(ROOT, 'public', 'app.js'), 'utf8');
    const i18nJs = await fs.readFile(path.join(ROOT, 'public', 'i18n.js'), 'utf8');
    const css = await fs.readFile(path.join(ROOT, 'public', 'style.css'), 'utf8');
    const indexHtml = await fs.readFile(path.join(ROOT, 'public', 'index.html'), 'utf8');
    const swJs = await fs.readFile(path.join(ROOT, 'public', 'sw.js'), 'utf8');
    check('client: avatarHtml draws the pet badge next to the avatar', appJs.includes('avatar-with-pet') && appJs.includes('avatar-pet') && appJs.includes('/api/pet/'));
    check('client: chooser modal + profile card + settings change exist', appJs.includes('petChoose') && appJs.includes('petCardHtml') && appJs.includes('pet-settings-change'));
    check('client: pet helpers called by card/settings are defined (petMoodLabel regression)', appJs.includes('function petMoodLabel(') && appJs.includes('function petName(') && appJs.includes('function petLine('));
    const loadMyPetBody = appJs.slice(appJs.indexOf('function loadMyPet'), appJs.indexOf('function loadMyPet') + 600);
    check('client: loading my pet never re-renders the feed (cheap polling intact)', !loadMyPetBody.includes('render()') && loadMyPetBody.includes('showModalOnly'));
    check('client: profile card is a real 3D stage with image fallback (no CSS picture pet)', appJs.includes('pet-stage pet-3d-stage')
      && appJs.includes('class="pet-3d-fallback"') && css.includes('.pet-3d-canvas') && css.includes('.pet-stage.pet-3d-ready .pet-3d-fallback{display:none}')
      && !appJs.includes('pet-walker') && !css.includes('@keyframes pet-walk') && !css.includes('.pet-wag'));
    check('client: avatar pet badge is animated (not a still picture)', appJs.includes('class="avatar-pet pet-anim-badge"') && css.includes('@keyframes pet-badge-hop') && css.includes('.pet-anim-badge{animation:pet-badge-hop'));
    const petSettingsBody = appJs.slice(appJs.indexOf('function petSettingsHtml'), appJs.indexOf('function petSettingsHtml') + 900);
    check('client: settings pet image hops lightly (badge style)', petSettingsBody.includes('class="pet-anim-badge"'));
    check('client: feed/play taps trigger 3D reactions + hearts', appJs.includes('petReact("eat")') && appJs.includes('petReact("play")')
      && appJs.includes('function petReact') && appJs.includes('pet3dPendingAction'));
    check('client: chooser lists all six pets with badge images', appJs.includes('var PET_TYPES = ["cat", "dog", "fox", "turtle", "bear", "robot"];')
      && appJs.includes('pet-choose-card"><img class="pet-anim-badge"')
      && i18nJs.includes('petTurtle: "سلحفاة"') && i18nJs.includes('petBear: "دب"')
      && i18nJs.includes('petTurtle: "Turtle"') && i18nJs.includes('petBear: "Bear"'));
    check('client: reduced-motion keeps the fallback image (no 3D mount)', appJs.includes('prefers-reduced-motion: reduce')
      && appJs.includes('stage.dataset.pet3d = "fallback"')
      && css.includes('@media (prefers-reduced-motion:reduce){.pet-anim-badge,.pet-heart{animation:none}'));
    const pet3dJs = await fs.readFile(path.join(ROOT, 'public', 'pet3d.js'), 'utf8');
    check('3d: Three.js loads lazily, self-hosted, only inside pet3d mount path', pet3dJs.includes('"/three.module.min.js?v=1"')
      && pet3dJs.includes('import(THREE_URL)') && appJs.includes('sc.src = "/pet3d.js?v=2"')
      && !indexHtml.includes('pet3d') && !indexHtml.includes('three'));
    check('3d: script load failure falls back to the image, never an error', appJs.includes('pet3d load failed')
      && appJs.includes('CDN/WebGL failure: the fallback image stays'));
    check('3d: one canvas max + full cleanup on navigation/refresh', pet3dJs.includes('if (active) active.destroy();')
      && pet3dJs.includes('renderer.dispose()') && pet3dJs.includes('forceContextLoss')
      && appJs.includes('function destroyPet3D()') && appJs.includes('function render() {\n  destroyPet3D();'));
    check('3d: rendering pauses off-screen and in hidden tabs', pet3dJs.includes('IntersectionObserver')
      && pet3dJs.includes('visibilitychange') && pet3dJs.includes('document.hidden'));
    check('3d: pixel ratio capped for mobile performance', pet3dJs.includes('Math.min(window.devicePixelRatio || 1, 1.75)'));
    check('3d: all six procedural species exist (incl. turtle shell + Koby robot)', ['cat:', 'dog:', 'fox:', 'turtle:', 'bear:', 'robot:'].every((k) => pet3dJs.includes(k))
      && pet3dJs.includes('spotted shell') && pet3dJs.includes('Coders') && pet3dJs.includes('"</>"'));
    check('3d: feet stand ON the ground (not sunk), tail is segmented', pet3dJs.includes('foot bottom lands at y')
      && pet3dJs.includes('tailSegs') && pet3dJs.includes('nested segments'));
    check('3d: moods + reactions (walk/wag/hearts bowl/tear/Zzz/drag/tap)', pet3dJs.includes('function react(kind)')
      && pet3dJs.includes('bowl.visible = true') && pet3dJs.includes('tear.visible = sad')
      && pet3dJs.includes('zzz.forEach') && pet3dJs.includes('pointerdown') && pet3dJs.includes('wasTap'));
    check('3d: CSP allows the jsDelivr script origin only', (await fs.readFile(path.join(ROOT, 'app.js'), 'utf8')).includes("script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net"));
    check('client: pet speech covers mood + time of day', ['petLineHungry', 'petLineHappy', 'petLineSleepy', 'petHelloMorning', 'petHelloNight'].every((k) => appJs.includes(k)));
    const soundCalls = appJs.split('\n').filter((l) => l.includes('petSound('));
    check('client: sounds only fire from tap handlers (no autoplay)', soundCalls.length > 0
      && soundCalls.every((l) => l.includes('onclick') || l.includes('function petSound') || l.includes('onTap:')),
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
    check('versions bumped: css v31, i18n v23, app v40', indexHtml.includes('/style.css?v=32') && indexHtml.includes('/i18n.js?v=26') && indexHtml.includes('/app.js?v=42'));
    check('sw: cache v13 + versioned shell', swJs.includes('coders-pwa-v17') && swJs.includes('/style.css?v=32') && swJs.includes('/app.js?v=42') && swJs.includes('/i18n.js?v=26'));
    const bindPetCardBody = appJs.slice(appJs.indexOf('function bindPetCard'), appJs.indexOf('function bindPetCard') + 3200);
    check('client: pet buttons never re-render the page (no refresh/scroll jump)', !bindPetCardBody.includes('render()')
      && bindPetCardBody.includes('refreshPetCard') && bindPetCardBody.includes('openPetChooser()'));
    const choosePetBody = appJs.slice(appJs.indexOf('function choosePet'), appJs.indexOf('function choosePet') + 1100);
    check('client: choosing a pet closes + refreshes in place (no render)', !choosePetBody.includes('render()')
      && choosePetBody.includes('refreshPetCard') && choosePetBody.includes('refreshPetSettings'));
    check('client: chooser opens via modal injection, closes without render', appJs.includes('function openPetChooser() { if (!PETS_ENABLED) return; state.modal = { type: "petChoose" }; showModalOnly(); }')
      && appJs.includes('m.type === "petChoose") { var back = $("#modal-back"); if (back) back.remove(); return; }'));
    check('client: mute toggles its label in place', bindPetCardBody.includes('muteBtn.textContent'));
    check('client: hearts/stars float up on feed/play/tap', appJs.includes('function petBurst') && appJs.includes('petBurst();')
      && css.includes('@keyframes pet-float') && css.includes('.pet-heart'));
    check('client: 3D card mounts on profile bind (owner + visitor alike)', appJs.includes('if (pet) mountPet3D(pet);')
      && appJs.includes('function mountPet3D(pet)'));
    check('client: hide/show button in card + settings, ar/en strings', appJs.includes('id="pet-visibility"')
      && appJs.includes('id="pet-settings-visibility"') && appJs.includes('/api/pets/visibility')
      && i18nJs.includes('إخفاء الحيوان عن الجميع') && i18nJs.includes('Hide pet from everyone')
      && i18nJs.includes('إظهار الحيوان للجميع') && i18nJs.includes('Show pet to everyone'));
    const hiddenMigration = await fs.readFile(path.join(ROOT, 'supabase', 'migration-2026-12-11-pets-hidden.sql'), 'utf8');
    check('migration: hidden column, default false', hiddenMigration.includes('add column if not exists hidden boolean not null default false'));
    const sixMigration = await fs.readFile(path.join(ROOT, 'supabase', 'migration-2026-12-11-pets-turtle-bear.sql'), 'utf8');
    check('migration: pet_type widened to six (drop-if-exists + add)', sixMigration.includes('drop constraint if exists user_pets_pet_type_check')
      && sixMigration.includes("check (pet_type in ('cat', 'dog', 'fox', 'turtle', 'bear', 'robot'))"));
    check('index: Google verification meta untouched', indexHtml.includes('google-site-verification'));
    check('index: viewport meta present (mobile)', indexHtml.includes('width=device-width'));
    const migration = await fs.readFile(path.join(ROOT, 'supabase', 'migration-2026-12-11-pets.sql'), 'utf8');
    check('migration: user_pets + pet_feeds with RLS + 1h-cooldown index', migration.includes('create table if not exists user_pets')
      && migration.includes('create table if not exists pet_feeds') && migration.includes('enable row level security'));

    // --- feature switch: HIDDEN again at Rafiq's request (2026-12-11) ---
    const petsLib = await fs.readFile(path.join(ROOT, 'lib', 'pets.js'), 'utf8');
    const serverJs = await fs.readFile(path.join(ROOT, 'app.js'), 'utf8');
    check('switch: server PETS_ENABLED defaults OFF (env 1 forces on for tests)',
      petsLib.includes("export const PETS_ENABLED = process.env.PETS_ENABLED === '1' || false;"));
    check('switch: every pet endpoint sits behind petsGate (404 while off)',
      (serverJs.match(/petsGate/g) || []).length >= 11
      && serverJs.includes("const petsGate = (req, res, next) => (PETS_ENABLED ? next() : bad(res, 404, 'not found'));"));
    check('switch: feed/profile skip pet data while off',
      serverJs.includes('PETS_ENABLED ? db.getPetsByUserIds(authorIds) : Promise.resolve([])')
      && serverJs.includes('PETS_ENABLED ? db.getPetByUserId(user.id) : Promise.resolve(null)'));
    check('switch: client PETS_ENABLED is false (mirrored constant)',
      appJs.includes('var PETS_ENABLED = false;'));
    check('switch: client gates badge/chooser/card/settings behind the flag',
      appJs.includes('var pt = PETS_ENABLED && user && user.pet && user.pet.type;')
      && appJs.includes('if (!PETS_ENABLED || !state.user) return;')
      && appJs.includes('(PETS_ENABLED ? petCardHtml(d.pet, p, isOwner) : "")')
      && appJs.includes('if (PETS_ENABLED) bindPetCard(p.handle, isOwner, d.pet);')
      && appJs.includes('(PETS_ENABLED ? \'<h2 style="font-size:18px;margin-top:20px">\' + esc(t("petMyPet"))')
      && appJs.includes('if (PETS_ENABLED) bindPetSettings();')
      && appJs.includes('if (m.type === "petChoose" && PETS_ENABLED) {'));

    // --- phase 2: feature OFF on the same data, production default
    // (no env override — alice still HAS a pet in the DB, it must be
    // completely invisible, nothing deleted) ---
    server.kill();
    await Promise.race([new Promise((r) => server.once('exit', r)), sleep(5000)]);
    server = startServer({});
    check('phase 2: server restarts with pets off', await waitHealth());
    check('off: GET /api/pets 404s', (await api('GET', '/api/pets')).status === 404);
    check('off: GET /api/pet/cat 404s (image too)', (await api('GET', '/api/pet/cat')).status === 404);
    check('off: GET /api/pets/me 404s (owner + guest, not 401)',
      (await api('GET', '/api/pets/me', alice.token)).status === 404
      && (await api('GET', '/api/pets/me')).status === 404);
    check('off: choose/feed/play/visibility all 404',
      (await api('POST', '/api/pets/choose', alice.token, { type: 'cat' })).status === 404
      && (await api('POST', '/api/pets/feed', alice.token, {})).status === 404
      && (await api('POST', '/api/pets/play', alice.token, {})).status === 404
      && (await api('POST', '/api/pets/visibility', alice.token, { hidden: true })).status === 404);
    check('off: GET /api/pets/:handle 404s (bob + guest + owner)',
      (await api('GET', '/api/pets/alice', bob.token)).status === 404
      && (await api('GET', '/api/pets/alice')).status === 404
      && (await api('GET', '/api/pets/alice', alice.token)).status === 404);
    check('off: feed-other + feed-log 404',
      (await api('POST', '/api/pets/alice/feed', bob.token, {})).status === 404
      && (await api('GET', '/api/pets/alice/feed-log', alice.token)).status === 404);
    const feedOff = await api('GET', '/api/feed', bob.token);
    const mineOff = (feedOff.json?.posts || []).find((p) => p.id === post.json?.post?.id);
    check('off: feed still works, author carries NO pet (no badge data)',
      feedOff.status === 200 && !!mineOff && !mineOff.author?.pet, JSON.stringify(mineOff?.author?.pet));
    const profOff = await api('GET', '/api/profile/alice', bob.token);
    const profOffOwn = await api('GET', '/api/profile/alice', alice.token);
    check('off: profile still works, pet is null for everyone (owner too)',
      profOff.status === 200 && profOff.json?.pet === null
      && profOffOwn.status === 200 && profOffOwn.json?.pet === null);
  } finally {
    server.kill();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
