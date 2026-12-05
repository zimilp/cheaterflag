'use strict';
// Fun per-match stats and awards (Stats tab). Pure counting from a demo — separate from cheat detection.
// computeStats(data) works on already-parsed data (testable); parseStats(demoPath) parses a demo itself.

const sid = (v) => (v == null ? null : String(v));
const TRADE_TICKS = 5 * 64;
const SITE_RANGE = 1100;              // units from a bombsite centre that still count as "holding that site"
const LURK_RANGE = 1200;
const ECO_MAX = 1500;                 // equipment value: under this is an eco/save round
const FULL_MIN = 3800;                // this or more is a full buy (in between is a force buy)              // units from the nearest teammate that count as lurking           // a kill within 5 s of a teammate's death avenges it
const UTIL = /hegrenade|inferno|molotov|incgrenade/;
const KNIFE = /knife|bayonet/;
const FIELDS = ['rounds', 'kills', 'deaths', 'assists', 'headshots', 'damage', 'utilDamage', 'flashAssists', 'enemiesFlashed', 'teamFlashSecs',
  'entryKills', 'firstDeaths', 'trades', 'clutchWins', 'clutchAttempts', 'bestClutch', 'saves', 'plants', 'defuses', 'ninjaDefuses',
  'pistolRounds', 'pistolWins', 'ecoRounds', 'ecoWins', 'forceRounds', 'forceWins', 'fullRounds', 'fullWins', 'moneySpent', 'roundsT', 'roundsCT', 'ctA', 'ctB', 'tLurk', 'ctN', 'ctX', 'ctY', 'ctAX', 'ctAY', 'ctBX', 'ctBY', 'siteAX', 'siteAY', 'siteAN', 'siteBX', 'siteBY', 'siteBN', 'k3', 'k4', 'aces', 'awpKills', 'knifeKills', 'wallbangs', 'smokeKills', 'blindKills', 'noscopes', 'teamKills', 'distance', 'roundWins'];
// per-side copies (CT side 'C…', T side 'T…', e.g. Ckills): everything except where players stand on the map
const SIDE_FIELDS = FIELDS.filter((f) => !/^(ct[A-Z]|ctA$|ctB$|ctN$|ctX$|ctY$|site|tLurk|roundsT|roundsCT|bestClutch)/.test(f));

const blank = () => Object.fromEntries(FIELDS.map((f) => [f, 0]));
const dist2d = (a, b) => Math.hypot(a.X - b.X, a.Y - b.Y);
const teamNum = (w) => (w == null ? null : typeof w === 'number' ? w : /CT/i.test(String(w)) ? 3 : /T/i.test(String(w)) ? 2 : Number(w) || null);

/**
 * data: { players:[{steamid,name}], deaths, hurts, blinds, roundStarts (freeze-end ticks), roundEnds:[{tick,winner}],
 *         plants:[{tick,user_steamid}], defuses:[{tick,user_steamid}], samples:[{tick,steamid,X,Y,is_alive,team_num}],
 * }
 * Returns Map steamid -> stats object (numbers only).
 */
function computeStats(data, side = null) {
  const S = new Map(data.players.map((p) => [sid(p.steamid), blank()]));
  // side = 3 (CT) or 2 (T): only what each player did while on that side counts (everything else goes to a sink)
  const ctx = { round: null, tick: null };
  const sink = blank();
  const st = (id) => {
    const s = S.get(sid(id));
    if (!side || !s) return s;
    const t = ctx.round ? ctx.round.team.get(sid(id)) : ctx.tick != null ? teamAt(id, ctx.tick) : undefined;
    return t === side ? s : sink;
  };
  const tickOf = (rows) => { const m = new Map(); for (const r of rows || []) { if (!m.has(r.tick)) m.set(r.tick, new Map()); m.get(r.tick).set(sid(r.steamid), r); } return m; };
  const samples = tickOf(data.samples);
  const sampleTicks = [...samples.keys()].sort((a, b) => a - b);
  const nearest = (t) => { // last sample at or before t
    let lo = 0, hi = sampleTicks.length - 1, best = null;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (sampleTicks[mid] <= t) { best = sampleTicks[mid]; lo = mid + 1; } else hi = mid - 1; }
    return best == null ? null : samples.get(best);
  };

  // ---- rounds: [freezeEnd, end]
  const starts = [...(data.roundStarts || [])].sort((a, b) => a - b);
  const ends = [...(data.roundEnds || [])].sort((a, b) => a.tick - b.tick);
  const rounds = [];
  for (let i = 0; i < starts.length; i++) {
    const next = starts[i + 1] ?? Infinity;
    const end = ends.find((e) => e.tick > starts[i] && e.tick <= next);
    if (!end) continue;
    const snap = nearest(starts[i] + 16);
    const team = new Map();
    for (const [id, r] of snap || []) if ((r.team_num === 2 || r.team_num === 3) && r.is_alive !== false && S.has(id)) team.set(id, r.team_num);
    if (team.size) rounds.push({ start: starts[i], end: end.tick, winner: teamNum(end.winner), team });
  }
  const roundOf = (t) => rounds.find((r) => t > r.start - 64 && t <= r.end + 64);
  const teamAt = (id, t) => { const r = roundOf(t); return r ? r.team.get(sid(id)) : undefined; };

  // ---- bombsite centres from where players stand inside "BombsiteA"/"BombsiteB" (CS2 place names)
  const snaps = tickOf(data.snaps);
  const centre = { A: [0, 0, 0], B: [0, 0, 0] };
  for (const r of data.snaps || []) {
    const m = String(r.last_place_name || '').match(/bombsite\s*([ab])/i);
    if (m && r.X != null) { const c = centre[m[1].toUpperCase()]; c[0] += r.X; c[1] += r.Y; c[2] += 1; }
  }
  const siteOf = (row) => {
    const m = String(row.last_place_name || '').match(/bombsite\s*([ab])/i);
    if (m) return m[1].toUpperCase();
    let best = null, bestD = SITE_RANGE;
    for (const k of ['A', 'B']) {
      const c = centre[k]; if (!c[2]) continue;
      const d = Math.hypot(row.X - c[0] / c[2], row.Y - c[1] / c[2]);
      if (d < bestD) { bestD = d; best = k; }
    }
    return best;
  };

  const econ = tickOf(data.econ);
  const highlights = new Map();
  const hl = (id, h) => { if (!highlights.has(id)) highlights.set(id, []); highlights.get(id).push(h); };

  // ---- kills and deaths
  for (const r of rounds) {
    ctx.round = r;
    for (const id of r.team.keys()) st(id).rounds += 1;
    if (r.winner) for (const [id, t] of r.team) if (t === r.winner) st(id).roundWins += 1;
    const deaths = (data.deaths || []).filter((d) => d.tick > r.start - 64 && d.tick <= r.end + 64).sort((a, b) => a.tick - b.tick);
    const alive = new Map([...r.team.keys()].map((id) => [id, true]));
    const killsThisRound = new Map(), firstKillTick = new Map();
    let first = true;
    const clutch = new Map();   // team -> { id, vs }
    for (let i = 0; i < deaths.length; i++) {
      const d = deaths[i];
      const v = sid(d.user_steamid), k = sid(d.attacker_steamid);
      const vt = r.team.get(v), kt = r.team.get(k);
      if (st(v)) st(v).deaths += 1;
      alive.set(v, false);
      const enemyKill = k && k !== v && st(k) && kt && vt && kt !== vt;
      if (k && st(k) && kt && kt === vt && k !== v) st(k).teamKills += 1;
      if (enemyKill) {
        const s = st(k);
        s.kills += 1; killsThisRound.set(k, (killsThisRound.get(k) || 0) + 1); if (!firstKillTick.has(k)) firstKillTick.set(k, d.tick);
        if (d.headshot) s.headshots += 1;
        const w = String(d.weapon || '');
        if (w === 'awp') s.awpKills += 1;
        if (KNIFE.test(w)) s.knifeKills += 1;
        if (Number(d.penetrated) > 0) s.wallbangs += 1;
        if (d.thrusmoke) s.smokeKills += 1;
        if (d.attackerblind) s.blindKills += 1;
        if (d.noscope) s.noscopes += 1;
        if (first) { s.entryKills += 1; if (st(v)) st(v).firstDeaths += 1; first = false; }
      }
      const a = sid(d.assister_steamid);
      if (a && st(a) && r.team.get(a) && r.team.get(a) !== vt) { st(a).assists += 1; if (d.assistedflash) st(a).flashAssists += 1; }
      // trade: the killer dies to one of the victim's teammates within 5 s
      let traded = false;
      if (enemyKill) {
        for (let j = i + 1; j < deaths.length && deaths[j].tick - d.tick <= TRADE_TICKS; j++) {
          const e = deaths[j];
          if (sid(e.user_steamid) === k && r.team.get(sid(e.attacker_steamid)) === vt) { if (st(e.attacker_steamid)) st(e.attacker_steamid).trades += 1; traded = true; break; }
        }
      }
      // clutch: last one alive on a team
      for (const t of [2, 3]) {
        if (clutch.has(t)) continue;
        const mine = [...alive].filter(([id, al]) => al && r.team.get(id) === t).map(([id]) => id);
        const enemies = [...alive].filter(([id, al]) => al && r.team.get(id) && r.team.get(id) !== t).length;
        if (mine.length === 1 && enemies >= 1 && [...r.team.values()].filter((x) => x === t).length >= 2) clutch.set(t, { id: mine[0], vs: enemies, tick: d.tick });
      }
    }
    const roundNo = rounds.indexOf(r) + 1;
    for (const [t, c] of clutch) {
      const s = st(c.id); s.clutchAttempts += 1;
      if (r.winner === t) { s.clutchWins += 1; s.bestClutch = Math.max(s.bestClutch, c.vs); if (c.vs >= 2) hl(c.id, { tick: c.tick - 64, round: roundNo, what: `1v${c.vs} clutch` }); }
    }
    // positions for role tags: CT site 20 s into the round (anchor A / B), T distance to teammates at 30 s (lurker)
    for (const [id, t] of r.team) {
      const me = st(id);
      if (t === 3) me.roundsCT += 1; else me.roundsT += 1;
      const at = t === 3 ? r.start + 20 * 64 : r.start + 30 * 64;
      if (at >= r.end) continue;
      const row = snaps.get(at) && snaps.get(at).get(id);
      if (!row || row.is_alive === false || row.X == null) continue;
      if (t === 3) {
        const site = siteOf(row);
        me.ctN += 1; me.ctX += row.X; me.ctY += row.Y;           // where they usually hold (for the map plan)
        if (site === 'A') { me.ctA += 1; me.ctAX += row.X; me.ctAY += row.Y; } else if (site === 'B') { me.ctB += 1; me.ctBX += row.X; me.ctBY += row.Y; }
      } else {
        const mates = [...snaps.get(at)].filter(([oid, o]) => oid !== id && r.team.get(oid) === 2 && o.is_alive !== false && o.X != null);
        if (mates.length && Math.min(...mates.map(([, o]) => dist2d(row, o))) > LURK_RANGE) me.tLurk += 1;
      }
    }
    for (const [id, n] of killsThisRound) {
      const s = st(id); if (n === 3) s.k3 += 1; else if (n === 4) s.k4 += 1; else if (n >= 5) s.aces += 1;
      if (n >= 4) hl(id, { tick: firstKillTick.get(id) - 128, round: roundNo, what: n >= 5 ? 'Ace' : '4K' });
    }
    // economy: what each player had on 6 s into the round (buy time is over), and whether their team won it
    const half = rounds.length >= 13 ? 12 : Math.ceil(rounds.length / 2);
    const pistol = roundNo === 1 || roundNo === half + 1;
    for (const [id, t] of r.team) {
      const e = econ.get(r.start + 6 * 64) && econ.get(r.start + 6 * 64).get(id);
      if (!e) continue;
      const s = st(id), won = r.winner === t ? 1 : 0, value = Number(e.current_equip_value) || 0;
      s.moneySpent += Number(e.cash_spent_this_round) || 0;
      if (pistol) { s.pistolRounds += 1; s.pistolWins += won; }
      else if (value < ECO_MAX) { s.ecoRounds += 1; s.ecoWins += won; }
      else if (value < FULL_MIN) { s.forceRounds += 1; s.forceWins += won; }
      else { s.fullRounds += 1; s.fullWins += won; }
    }
    if (r.winner) for (const [id, al] of alive) if (al && r.team.get(id) !== r.winner) st(id).saves += 1;
    // ninja defuse: defused with a T still alive
    for (const df of data.defuses || []) {
      if (df.tick <= r.start || df.tick > r.end + 64) continue;
      const id = sid(df.user_steamid);
      if (!st(id)) continue;
      const tsAlive = [...r.team.keys()].some((x) => r.team.get(x) === 2 && !(data.deaths || []).some((e) => sid(e.user_steamid) === x && e.tick > r.start && e.tick <= df.tick));
      if (tsAlive) st(id).ninjaDefuses += 1;
    }
  }
  ctx.round = null;
  for (const p of data.plants || []) { ctx.tick = p.tick; if (st(p.user_steamid)) st(p.user_steamid).plants += 1; }
  for (const p of data.defuses || []) { ctx.tick = p.tick; if (st(p.user_steamid)) st(p.user_steamid).defuses += 1; }

  // ---- damage and utility
  for (const h of data.hurts || []) {
    ctx.tick = h.tick;
    const a = sid(h.attacker_steamid), v = sid(h.user_steamid);
    if (!a || a === v || !st(a)) continue;
    const at = teamAt(a, h.tick), vt = teamAt(v, h.tick);
    if (!at || !vt || at === vt) continue;
    const dmg = Math.min(Number(h.dmg_health) || 0, 100);
    st(a).damage += dmg;
    if (UTIL.test(String(h.weapon || ''))) st(a).utilDamage += dmg;
  }
  // ---- flashes
  for (const b of data.blinds || []) {
    ctx.tick = b.tick;
    const a = sid(b.attacker_steamid), v = sid(b.user_steamid), dur = Number(b.blind_duration) || 0;
    if (!a || a === v || !st(a)) continue;
    const at = teamAt(a, b.tick), vt = teamAt(v, b.tick);
    if (!at || !vt) continue;
    if (at !== vt && dur >= 1) st(a).enemiesFlashed += 1;
    if (at === vt) st(a).teamFlashSecs += dur;
  }
  // ---- distance moved while alive
  const last = new Map();
  for (const t of sampleTicks) {
    ctx.tick = t;
    for (const [id, r] of samples.get(t)) {
      if (!st(id) || r.is_alive === false || r.X == null) { last.delete(id); continue; }
      const p = last.get(id);
      if (p) { const d = dist2d(p, r); if (d < 400) st(id).distance += d; }
      last.set(id, r);
    }
  }
  for (const [id, x] of S) Object.defineProperty(x, 'highlights', { value: highlights.get(id) || [], enumerable: false });
  for (const x of S.values()) {
    if (centre.A[2]) { x.siteAX = centre.A[0] / centre.A[2]; x.siteAY = centre.A[1] / centre.A[2]; x.siteAN = 1; }
    if (centre.B[2]) { x.siteBX = centre.B[0] / centre.B[2]; x.siteBY = centre.B[1] / centre.B[2]; x.siteBN = 1; }
  }
  for (const s of S.values()) { s.teamFlashSecs = Math.round(s.teamFlashSecs * 10) / 10; s.distance = Math.round(s.distance); }
  return S;
}

/** Parse what computeStats needs. `base` can pass players/deaths/samples/roundStarts already parsed by the scanner. */
function parseStats(demoPath, base = {}) {
  const dp = require('@laihoe/demoparser2');
  const ev = (name, extra = []) => { try { return dp.parseEvent(demoPath, name, [], extra) || []; } catch (_) { return []; } };
  const players = base.players || dp.parsePlayerInfo(demoPath).map((p) => ({ steamid: sid(p.steamid), name: p.name }));
  const deaths = base.deaths || ev('player_death');
  const roundStarts = base.roundStarts || ev('round_freeze_end').map((e) => e.tick);
  const roundEnds = ev('round_end').map((e) => ({ tick: e.tick, winner: e.winner }));
  let samples = base.samples;
  if (!samples) {
    const lastTick = deaths.reduce((m, d) => Math.max(m, d.tick), 0);
    const list = []; for (let t = 0; t <= lastTick; t += 8) list.push(t);
    samples = dp.parseTicks(demoPath, ['X', 'Y', 'is_alive', 'team_num'], list);
  }
  let econ = [];
  try { if (roundStarts.length) econ = dp.parseTicks(demoPath, ['current_equip_value', 'cash_spent_this_round', 'team_num'], roundStarts.map((fe) => fe + 6 * 64)); } catch (_) {}
  const snapTicks = [];
  for (const fe of roundStarts) snapTicks.push(fe + 20 * 64, fe + 30 * 64);
  let snaps = [];
  try { if (snapTicks.length) snaps = dp.parseTicks(demoPath, ['X', 'Y', 'is_alive', 'team_num', 'last_place_name'], snapTicks); } catch (_) {}
  const data = {
    players, deaths, roundStarts, roundEnds, samples, snaps, econ,
    hurts: ev('player_hurt'), blinds: ev('player_blind'), plants: ev('bomb_planted'), defuses: ev('bomb_defused'),
  };
  return withSides(computeStats(data), computeStats(data, 3), computeStats(data, 2));
}
/** The match stats with CT-side ('C…') and T-side ('T…') copies added, for the Stats tab's side filter. */
function withSides(all, ct, t) {
  for (const [id, s] of all) for (const f of SIDE_FIELDS) {
    const c = ct.get(id), tt = t.get(id);
    s['C' + f] = c ? Math.round(c[f] * 10) / 10 : 0;
    s['T' + f] = tt ? Math.round(tt[f] * 10) / 10 : 0;
  }
  return all;
}

// ---- awards among members in one match
const AWARDS = [
  { key: 'support', label: '🧠 Support', score: (s) => s.flashAssists * 2 + s.enemiesFlashed * 0.5 + s.utilDamage / 25, min: 4 },
  { key: 'clutcher', label: '🦾 Clutcher', score: (s) => s.clutchWins * 10 + s.bestClutch, min: 10 },
  { key: 'entry', label: '🚪 Entry fragger', score: (s) => s.entryKills, min: 3 },
  { key: 'firstdeath', label: '💀 First to die', score: (s) => s.firstDeaths, min: 4 },
  { key: 'trader', label: '🤝 Trader', score: (s) => s.trades, min: 3 },
  { key: 'teamflash', label: '😎 Team flasher', score: (s) => s.teamFlashSecs, min: 8 },
  { key: 'bomb', label: '💣 Bomb boy', score: (s) => s.plants + s.defuses + s.ninjaDefuses, min: 3 },
  { key: 'headshot', label: '🎯 Headshot machine', score: (s) => (s.kills >= 10 ? s.headshots / s.kills : 0), min: 0.6 },
  { key: 'awp', label: '🔭 AWP god', score: (s) => s.awpKills, min: 6 },
  { key: 'ace', label: '🔥 Ace', score: (s) => s.aces, min: 1 },
  { key: 'marathon', label: '🏃 Marathon runner', score: (s) => (s.rounds ? s.distance / s.rounds : 0), min: 1, needs: 2 },
  { key: 'topfrag', label: '🏆 Top fragger', score: (s) => s.kills, min: 1, needs: 2 },
  { key: 'assists', label: '🤲 Assist king', score: (s) => s.assists, min: 4 },
  { key: 'damage', label: '💥 Damage dealer', score: (s) => (s.rounds ? s.damage / s.rounds : 0), min: 1, needs: 2 },
  { key: 'survivor', label: '🛡️ Survivor', score: (s) => s.saves, min: 3 },
  { key: 'wallbang', label: '🧱 Wallbanger', score: (s) => s.wallbangs, min: 2 },
];
const FALLBACK = { key: 'teamplayer', label: '🎖️ Team player' };
/** stats: Map/obj steamid -> stats, members: Set of member steamids. Returns Map steamid -> [award keys]. */
function awards(stats, members) {
  const out = new Map();
  const entries = [...(stats instanceof Map ? stats : Object.entries(stats))].filter(([id]) => members.has(id));
  for (const a of AWARDS) {
    if (entries.length < (a.needs || 1)) continue;
    let best = -Infinity, who = [];
    for (const [id, s] of entries) { const v = a.score(s); if (v > best) { best = v; who = [id]; } else if (v === best) who.push(id); }
    if (best < a.min) continue;
    for (const id of who) out.set(id, [...(out.get(id) || []), a.key]);
  }
  // everyone gets at least one: the award where they came closest to the best member in this match
  for (const [id, s] of entries) {
    if (out.has(id)) continue;
    let pick = null, bestRatio = 0;
    for (const a of AWARDS) {
      if (a.key === 'firstdeath' || a.key === 'teamflash') continue;      // no teasing-only awards here
      const v = a.score(s);
      const top = Math.max(...entries.map(([, o]) => a.score(o)));
      if (v > 0 && top > 0 && v / top > bestRatio) { bestRatio = v / top; pick = a.key; }
    }
    out.set(id, [pick || FALLBACK.key]);
  }
  return out;
}

module.exports = { computeStats, parseStats, withSides, awards, AWARDS, FALLBACK, FIELDS, SIDE_FIELDS };
