// Coders (كودرز) — pets: pure logic shared by the server (app.js) and
// the test suite. No I/O here: decay is computed from `last_updated`
// on the SERVER at read time, never from the user's device clock.
//
// FEATURE SWITCH — pets are temporarily hidden (2026-12-11, Rafiq:
// «مش حلو اخفيه عن الموقع مؤقتا»). While PETS_ENABLED is off, every
// /api/pets* + /api/pet/:id endpoint 404s, the feed/profile carry no
// pet data, and the client (mirrored PETS_ENABLED in public/app.js)
// shows no chooser, badge, card or settings section and never calls
// the pet API. Nothing is deleted: tables, data, code, images and
// translations all stay. To bring pets back: flip the `false` below
// to `true`, flip the mirrored constant in public/app.js to true,
// bump the asset versions, and publish — nothing else. (The env check
// exists only so the test suite can run the feature; production does
// not set PETS_ENABLED.)
export const PETS_ENABLED = process.env.PETS_ENABLED === '1' || false;
//
// Stats are 0..100 (hunger = fullness: 100 = full, 0 = starving).
// A new pet starts at 80/80/80. Stats decay 1 point per hour each
// (PET_DECAY_PER_HOUR env knob exists so tests can observe decay
// without waiting hours — production keeps the default 1).
export const PET_TYPES = ['cat', 'dog', 'fox', 'robot'];
export const PET_TYPE_NAMES = {
  cat: { ar: 'قطة', en: 'Cat' },
  dog: { ar: 'كلب', en: 'Dog' },
  fox: { ar: 'ثعلب', en: 'Fox' },
  robot: { ar: 'روبي الروبوت', en: 'Ruby the Robot' },
};
export const PET_DECAY_PER_HOUR = Number(process.env.PET_DECAY_PER_HOUR) || 1;
// Feeding someone else's pet: at most once per hour per feeder per pet.
// Feeding / playing with your own pet: at most once a minute (anti-spam
// XP farming; the global /api rate limit still applies on top).
export const PET_FEED_OTHER_COOLDOWN_MS = 60 * 60 * 1000;
export const PET_OWN_ACTION_COOLDOWN_MS = 60 * 1000;
export const PET_FEED_XP = 10;
export const PET_PLAY_XP = 15;
export const PET_NEW_STATS = { hunger: 80, happiness: 80, energy: 80 };

export function levelForXp(xp) {
  return Math.floor(Math.max(0, Number(xp) || 0) / 100) + 1;
}
// Titles unlocked by level — a higher level only ever ADDS a title.
export const PET_TITLES = [
  { level: 1, ar: 'صغير لطيف', en: 'Little Cutie' },
  { level: 3, ar: 'رفيق وفي', en: 'Loyal Friend' },
  { level: 5, ar: 'بطل كودرز', en: 'Coders Hero' },
  { level: 8, ar: 'أسطورة الحيوانات', en: 'Pet Legend' },
];
export function titleForLevel(level) {
  let best = PET_TITLES[0];
  for (const t of PET_TITLES) if (level >= t.level) best = t;
  return best;
}
// Mood from decayed stats: hungry beats sad beats sleepy beats happy.
export function moodFor(pet) {
  if ((pet.hunger ?? 100) < 25) return 'hungry';
  if ((pet.happiness ?? 100) < 25) return 'sad';
  if ((pet.energy ?? 100) < 20) return 'sleepy';
  if ((pet.happiness ?? 0) >= 80 && (pet.hunger ?? 0) >= 60) return 'happy';
  return 'idle';
}
function clampStat(v) { return Math.max(0, Math.min(100, Math.round(v))); }
// Stats at `now`, decayed from last_updated. Never mutates the row.
export function decayPet(pet, now = new Date()) {
  if (!pet) return null;
  const last = new Date(pet.last_updated || pet.created_at || now).getTime();
  const hours = Math.max(0, (new Date(now).getTime() - last) / 3600000);
  const drop = hours * PET_DECAY_PER_HOUR;
  return {
    ...pet,
    hunger: clampStat((pet.hunger ?? 80) - drop),
    happiness: clampStat((pet.happiness ?? 80) - drop),
    energy: clampStat((pet.energy ?? 80) - drop),
  };
}
// The shape the API returns for a pet: decayed stats + level + title +
// mood + image URL. Titles carry both languages; the client picks its own.
export function publicPet(pet, now = new Date()) {
  if (!pet) return null;
  const d = decayPet(pet, now);
  const level = levelForXp(d.xp || 0);
  const title = titleForLevel(level);
  return {
    type: d.pet_type,
    hunger: d.hunger, happiness: d.happiness, energy: d.energy,
    xp: d.xp || 0, level, title, mood: moodFor(d), hidden: !!d.hidden,
    image: `/api/pet/${d.pet_type}`,
    last_updated: d.last_updated, created_at: d.created_at,
  };
}
// Deltas applied on top of the DECAYED stats; the caller persists the
// result with last_updated = now.
export function feedDelta(pet) {
  return {
    hunger: clampStat((pet.hunger ?? 0) + 25),
    happiness: clampStat((pet.happiness ?? 0) + 10),
    energy: clampStat((pet.energy ?? 0) + 5),
    xp: (pet.xp || 0) + PET_FEED_XP,
  };
}
export function playDelta(pet) {
  return {
    hunger: clampStat((pet.hunger ?? 0) - 5),
    happiness: clampStat((pet.happiness ?? 0) + 15),
    energy: clampStat((pet.energy ?? 0) - 10),
    xp: (pet.xp || 0) + PET_PLAY_XP,
  };
}
