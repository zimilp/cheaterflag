'use strict';
// Per-smoke clips from YouTube chapter lists. Lineup videos list every smoke as a chapter in the description
// ("0:13 Long smoke", "1:25 Mid huge smoke"); each chapter becomes its own clip (start → next chapter), played with
// YouTube's own start/end — nothing is downloaded or re-uploaded. Read on this PC and cached for a week.

const NOT_SMOKE = /\b(molly|molotov|incendiary|inc\b|flash|pop ?flash|he\b|he ?grenade|hegrenade|nade stack|decoy|intro|outro|beginning|subscribe|sponsor|giveaway|skin)/i;

const toSec = (t) => t.split(':').map(Number).reduce((a, b) => a * 60 + b, 0);

/** Chapters from a description: [{ start, title }] in order (needs a 0:00 chapter or at least 3 timestamps). */
function parseChapters(description) {
  const out = [];
  for (const raw of String(description || '').split(/\r?\n/)) {
    const line = raw.trim();
    const m = line.match(/^(?:[-•▶►*]\s*)?\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?\s*[-–—:|]?\s*(.{2,80})$/) || line.match(/^(.{2,80}?)\s*[-–—:|]?\s*\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?$/);
    if (!m) continue;
    const [ts, title] = /\d:\d{2}/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
    out.push({ start: toSec(ts), title: title.replace(/\s+/g, ' ').trim() });
  }
  const sorted = out.filter((c, i) => i === 0 || c.start > out[i - 1].start);
  return sorted.length >= 3 ? sorted : [];
}

// standard callouts per map (an explicit "A …" / "B …" in the title always wins)
const CALLOUTS = {
  dust2:   { A: /long|cross|\bct\b|goose|a short|short a|\bcar\b|pit/i, Mid: /xbox|mid|catwalk|\bcat\b|suicide|lower tun/i, B: /tunnel|b window|window|b door|plat|upper tun|\bcar\b/i },
  mirage:  { A: /stairs|jungle|\bct\b|ticket|palace|ramp|tetris|firebox|triple|sandwich/i, Mid: /window|top mid|connector|\bcon\b|catwalk|short|chair/i, B: /market|bench|apps|apartment|kitchen|van\b|arch/i },
  inferno: { A: /pit|library|arch|long|a short|short|moto|balcony|graveyard|truck/i, Mid: /\bmid\b|second mid|top mid/i, B: /banana|coffin|construction|spools|\bct\b|dark|car\b|fountain|oranges/i },
  nuke:    { A: /heaven|hut|squeaky|vent|main|mini|lobby/i, Mid: /outside|cross|red|garage|secret|silo|wall/i, B: /ramp|lower|decon|toxic/i },
  ancient: { A: /donut|a main|temple|\bct\b|cheetah|ninja/i, Mid: /\bmid\b|elbow|red room|house|window|top mid/i, B: /\blong\b|short|\bcave\b|ramp|pillar|b main|lane/i },
  anubis:  { A: /heaven|camera|plateau|main|walkway/i, Mid: /e-?box|temple|bridge|water|canal|window|connector|\bcon\b|mid/i, B: /palace|alley|pillar|\bcave\b|\bct\b/i },
  cache:   { A: /main|truck|forklift|quad|highway|ct\b/i, Mid: /\bmid\b|white box|\bz\b|connector|\bcon\b|vent/i, B: /checkers|heaven|\bb\b|squeaky|sun ?room/i },
};

/** Where on the map a smoke lands: 'A', 'B', 'Mid' or 'Other' (from the chapter title and the map's callouts). */
function areaOf(title, map = null) {
  const t = ` ${title} `;
  if (/\bA[- ]?(site|main|long|short|ramp|ct|plat|execute|split)?\b/.test(t) && !/\bB\b/.test(t)) return 'A';
  if (/\bB[- ]?(site|main|long|short|ct|door|window|execute|split|apps)?\b/.test(t) && !/\bA\b/.test(t)) return 'B';
  if (/\bmid\b/i.test(t)) return 'Mid';
  const c = CALLOUTS[String(map || '').toLowerCase().replace(/^(de|cs)_/, '')];
  if (c) for (const k of ['B', 'A', 'Mid']) if (c[k].test(t)) return k;
  return 'Other';
}

/** Smoke clips from one video: [{ id, start, end, title, area }], 3–25 s each (long chapters are trimmed). */
function clipsFrom(id, chapters, lengthSeconds, map = null) {
  const out = [];
  for (let i = 0; i < chapters.length; i++) {
    const c = chapters[i], next = chapters[i + 1];
    const end = next ? next.start : (Number(lengthSeconds) || c.start + 15);
    if (end - c.start < 3 || NOT_SMOKE.test(c.title)) continue;
    out.push({ id, start: c.start, end: Math.min(end, c.start + 25), title: c.title, area: areaOf(c.title, map) });
  }
  return out;
}

/** Description + length from a YouTube watch page. */
function parseWatchPage(html) {
  const d = String(html).match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
  const l = String(html).match(/"lengthSeconds":"(\d+)"/);
  let description = '';
  try { description = d ? JSON.parse('"' + d[1] + '"') : ''; } catch (_) {}
  return { description, lengthSeconds: l ? Number(l[1]) : null };
}

/** Fetch and cut one video into smoke clips (cache: { [id]: { at, clips } } in `store` under 'smokeClips'). */
async function videoClips(id, store, map = null, fetchImpl = fetch) {
  const cache = (store && store.get('smokeClips')) || {};
  const hit = cache[id];
  if (hit && Date.now() - hit.at < 7 * 86400000) return hit.clips;
  try {
    const res = await fetchImpl(`https://www.youtube.com/watch?v=${id}&hl=en`, { headers: { 'accept-language': 'en-US,en;q=0.9', cookie: 'CONSENT=YES+1; SOCS=CAI' } });
    const { description, lengthSeconds } = parseWatchPage(await res.text());
    const clips = clipsFrom(id, parseChapters(description), lengthSeconds, map);
    if (store) store.set({ smokeClips: { ...cache, [id]: { at: Date.now(), clips } } });
    return clips;
  } catch (_) { return hit ? hit.clips : []; }
}

module.exports = { parseChapters, areaOf, clipsFrom, parseWatchPage, videoClips, NOT_SMOKE, CALLOUTS };
