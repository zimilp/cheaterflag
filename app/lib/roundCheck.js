'use strict';
// Focused check of the rounds a member reported ("Missed cheater"). The normal scan looks at a whole match with
// thresholds loose enough to never flag a good player; this one looks only at the reported rounds, at 32 samples a
// second, and measures what a member usually means by "obvious":
//   • tracking an enemy through a wall (crosshair glued to someone nobody on the team could see or hear)
//   • aim lock: crosshair stuck to a visible enemy who is moving across the screen, smoother than a hand can do
//   • snaps: big flicks that land exactly on the target
//   • reactions: shooting faster after an enemy appears than a human can react
// Thresholds were set on real matches (Dec 2026, 16 rounds × 10 players of normal play): normal players hold angles
// behind walls (enemy sweeps < 6°) and stay on still targets, but never stayed within 1° of an enemy crossing ≥ 8°
// of their view, and tracked a moving hidden enemy for ≥ 1 s about once per 80 player-rounds — so the verdict needs
// two such moments in the reported rounds. Planted wall-tracking (a human-like 2.5° wobble) is caught.

const { aimError, viewDelta, distance, angleBetween } = require('./geometry');

const ROUNDCHECK_VERSION = 1;   // bump when the rules below change: every report is checked again

const T = {
  step: 2,                 // ticks between samples (32 per second)
  spotLag: 32,             // CS2's "spotted" flag turns on ~0.5 s after an enemy really becomes visible
  minDist: 300,            // ignore point-blank
  audibleSpeed: 140, audibleFire: 128,
  // through walls
  hidDeg: 3, hidMinDeg: 1.5, hidBody: 40, hidMinTicks: 64, hidMinSweep: 6, hidMinTurn: 5,
  // aim lock on a visible, moving enemy
  lockDeg: 1.0, lockMinTicks: 32, lockMinSweep: 10, lockMinSpeed: 10,   // ≥0.5 s within 1° while the enemy crosses ≥10° of the view
  gap: 8,                  // a streak survives the crosshair slipping off for up to 1/8 s (hands aren't perfect)
  // kills
  snapWindow: 8, snapTurn: 25, snapFinal: 1.5, snapStart: 20, reactTicks: 8, preAimDeg: 6,
  // verdict (across the reported rounds)
  hidStreaks: 2, hidSecs: 3, locks: 2, lockSecs: 1.5, snaps: 2, reacts: 3,
};

const sid = (v) => (v == null ? null : String(v));
const spotted = (row) => {
  const v = row && row.approximate_spotted_by;
  if (v == null) return new Set();
  return new Set((Array.isArray(v) ? v : String(v).split(/[,\s]+/)).map(String).filter(Boolean));
};
const bearing = (from, to) => {
  const dx = to.X - from.X, dy = to.Y - from.Y, dz = (to.Z + 56) - (from.Z + 64), l = Math.hypot(dx, dy, dz) || 1;
  return [dx / l, dy / l, dz / l];
};
// aim error to the nearest point between the chest and the top of the head (aimbots usually aim at the head)
const HEIGHTS = [36, 48, 56, 64, 72];
function aimAt(a, e) { let best = Infinity; for (const h of HEIGHTS) best = Math.min(best, aimError(a, { X: e.X, Y: e.Y, Z: e.Z + h - 56 })); return best; }
const bodyDeg = (dist, T) => Math.min(T.hidDeg, Math.max(T.hidMinDeg, Math.atan(T.hidBody / dist) * 180 / Math.PI));

/** Round windows [{round, from, to}] from freeze-end and round-end ticks (1-based round numbers). */
function roundWindows(roundStarts, roundEnds, lastTick) {
  const ends = [...(roundEnds || [])].sort((a, b) => a - b);
  return (roundStarts || []).map((s, i) => ({ round: i + 1, from: s, to: Math.min(ends.find((e) => e > s) || lastTick, (roundStarts[i + 1] || Infinity) - 1, s + 64 * 160) }));
}

/**
 * Pure analysis (testable with synthetic data).
 * data = { players:[{steamid,name}], rows:[{tick,steamid,X,Y,Z,pitch,yaw,is_alive,team_num,approximate_spotted_by}],
 *          deaths:[{tick,attacker_steamid,user_steamid,weapon,headshot,penetrated,thrusmoke}], fires:[{tick,user_steamid}],
 *          windows:[{round,from,to}] }  — rows only for the reported rounds.
 */
function analyzeRounds(data, steamid, rounds, t = T) {
  const me = sid(steamid);
  const names = new Map((data.players || []).map((p) => [sid(p.steamid), p.name]));
  if (!names.has(me)) throw new Error('That player is not in this demo.');
  const byTick = new Map();
  for (const r of data.rows || []) { const k = r.tick; if (!byTick.has(k)) byTick.set(k, new Map()); byTick.get(k).set(sid(r.steamid), r); }
  const ticks = [...byTick.keys()].sort((a, b) => a - b);
  const firesOf = new Map();
  for (const f of data.fires || []) { const k = sid(f.user_steamid); if (!firesOf.has(k)) firesOf.set(k, []); firesOf.get(k).push(f.tick); }
  for (const v of firesOf.values()) v.sort((a, b) => a - b);
  const firedNear = (who, tk) => (firesOf.get(who) || []).some((f) => f <= tk && tk - f <= t.audibleFire);
  const row = (tk, who) => byTick.get(tk) && byTick.get(tk).get(who);
  // "I could see them" with the flag's lag: spotted at this tick or within the next spotLag ticks
  const seesSoon = (tk, enemy) => { for (let x = tk; x <= tk + t.spotLag; x += t.step) if (spotted(row(x, enemy)).has(me)) return true; return false; };
  const teamSees = (tk, enemy, myTeam) => { for (const id of spotted(row(tk, enemy))) { const r = row(tk, id); if (id !== me && r && r.team_num === myTeam) return true; } return false; };

  const out = [];
  for (const w of (data.windows || []).filter((x) => rounds.includes(x.round))) {
    const rt = ticks.filter((x) => x >= w.from && x <= w.to && (x - w.from) % t.step === 0);
    const R = { round: w.round, hidden: [], locks: [], kills: [] };
    const hid = new Map(), lock = new Map();   // enemy -> open streak
    R.longest = { hidden: 0, lock: 0 };   // longest streaks seen (seconds), whatever their sweep — for calibration
    const close = (map, list, key, minTicks, minSweep, extra) => {
      const s = map.get(key); map.delete(key);
      if (s) { const kind = map === hid ? 'hidden' : 'lock'; R.longest[kind] = Math.max(R.longest[kind], Math.round((s.last - s.first) / 6.4) / 10); }
      if (!s || s.last - s.first < minTicks) return;
      const sweep = angleBetween(s.b0, s.b1), turn = viewDelta(s.v0, s.v1);
      if (sweep < minSweep || (extra && !extra(s, sweep, turn))) return;
      list.push({ tick: s.first, secs: Math.round((s.last - s.first) / 6.4) / 10, enemy: names.get(key) || key, sweep: Math.round(sweep), turn: Math.round(turn), err: Math.round(s.errSum / s.n * 100) / 100 });
    };
    const hit = (map, id, tk, a, b, err) => {
      const s = map.get(id) || { first: tk, b0: b, v0: a, errSum: 0, n: 0 };
      Object.assign(s, { last: tk, lastHit: tk, b1: b, v1: a, errSum: s.errSum + err, n: s.n + 1 }); map.set(id, s);
    };
    const hidOk = (s, sw, tu) => tu >= t.hidMinTurn;
    const lockOk = (s, sw) => sw / Math.max(1e-6, (s.last - s.first) / 64) >= t.lockMinSpeed;
    const closeHid = (k) => close(hid, R.hidden, k, t.hidMinTicks, t.hidMinSweep, hidOk);
    const closeLock = (k) => close(lock, R.locks, k, t.lockMinTicks, t.lockMinSweep, lockOk);
    for (const tk of rt) {
      const a = row(tk, me);
      if (!a || !a.is_alive) { [...hid.keys()].forEach(closeHid); [...lock.keys()].forEach(closeLock); continue; }
      for (const [id, e] of byTick.get(tk)) {
        if (id === me || !e.is_alive || e.team_num === a.team_num || e.team_num < 2) continue;
        const dist = distance(a, e);
        const err = dist > t.minDist ? aimAt(a, e) : Infinity;
        const b = bearing(a, e);
        let visible = false; for (let x = tk - t.spotLag; x <= tk + t.spotLag && !visible; x += t.step) visible = spotted(row(x, id)).has(me);
        // ---- through walls: on target while nobody on my team can see the enemy, and they make no sound
        const prevE = row(tk - t.step, id);
        const speed = prevE ? Math.hypot(e.X - prevE.X, e.Y - prevE.Y) * (64 / t.step) : 0;
        const hiddenNow = !seesSoon(tk, id) && !teamSees(tk, id, a.team_num) && speed <= t.audibleSpeed && !firedNear(id, tk);
        if (hiddenNow && err <= bodyDeg(dist, t)) hit(hid, id, tk, a, b, err);
        else if (hid.has(id) && (!hiddenNow || tk - hid.get(id).lastHit > t.gap)) closeHid(id);
        // ---- aim lock: visible, crosshair within lockDeg (short slips allowed); the enemy must cross the view
        if (visible && err <= t.lockDeg) hit(lock, id, tk, a, b, err);
        else if (lock.has(id) && tk - lock.get(id).lastHit > t.gap) closeLock(id);
      }
      for (const k of [...hid.keys()]) if (!row(tk, k) || !row(tk, k).is_alive) closeHid(k);
      for (const k of [...lock.keys()]) if (!row(tk, k) || !row(tk, k).is_alive) closeLock(k);
    }
    [...hid.keys()].forEach(closeHid); [...lock.keys()].forEach(closeLock);

    // ---- the reported player's kills in this round
    for (const d of (data.deaths || []).filter((x) => sid(x.attacker_steamid) === me && sid(x.user_steamid) !== me && x.tick >= w.from && x.tick <= w.to + 64)) {
      const v = sid(d.user_steamid), k = { tick: d.tick, victim: names.get(v) || v, weapon: d.weapon, headshot: !!d.headshot, wallbang: !!d.penetrated, smoke: !!d.thrusmoke };
      // snap: big, fast turn that ends right on the target
      const near = (tk) => { for (let x = tk; x >= tk - t.step; x--) if (row(x, me)) return x; return null; };
      const t1 = near(d.tick - 1), t0 = t1 != null ? near(t1 - t.snapWindow) : null;
      const a1 = t1 != null && row(t1, me), v1 = t1 != null && row(t1, v), a0 = t0 != null && row(t0, me), v0 = t0 != null && row(t0, v);
      if (a0 && a1 && v0 && v1) {
        const turn = viewDelta(a0, a1), e0 = aimAt(a0, v0), e1 = aimAt(a1, v1);
        k.snap = turn >= t.snapTurn && e1 <= t.snapFinal && e0 >= t.snapStart;
        k.turn = Math.round(turn);
      }
      // reaction: first sample the victim was visible → my first shot, unless I was already aiming there
      let first = null;
      for (let x = d.tick - 96; x <= d.tick; x += 1) { const r = row(x, v); if (r && spotted(r).has(me)) { first = x; break; } }
      if (first != null) {
        const shot = (firesOf.get(me) || []).find((f) => f >= first - t.spotLag && f <= d.tick);
        const at = row(first, me) || row(first - 1, me), vr = row(first, v) || row(first - 1, v);
        const preAimed = at && vr && aimAt(at, vr) <= t.preAimDeg;
        if (shot != null && !preAimed) { k.reactMs = Math.max(0, Math.round((shot - (first - t.spotLag)) * 1000 / 64)); k.fastReact = shot - (first - t.spotLag) <= t.reactTicks; }
      }
      R.kills.push(k);
    }
    out.push(R);
  }

  // ---- verdict over the reported rounds
  const all = (f) => out.flatMap(f);
  const hidden = all((r) => r.hidden.map((x) => ({ ...x, round: r.round }))), locks = all((r) => r.locks.map((x) => ({ ...x, round: r.round })));
  const kills = all((r) => r.kills.map((x) => ({ ...x, round: r.round })));
  const sum = (l) => Math.round(l.reduce((s, x) => s + x.secs, 0) * 10) / 10;
  const signals = [];
  if (hidden.length >= t.hidStreaks || sum(hidden) >= t.hidSecs) signals.push({ type: 'wallhack', name: 'Tracked enemies through walls', value: `${hidden.length}× (${sum(hidden)} s) in the reported rounds`, extreme: hidden.length >= 2 * t.hidStreaks });
  if (locks.length >= t.locks || sum(locks) >= t.lockSecs) signals.push({ type: 'aimbot', name: 'Crosshair locked on moving enemies', value: `${locks.length}× (${sum(locks)} s) in the reported rounds`, extreme: locks.length >= 2 * t.locks });
  const snaps = kills.filter((k) => k.snap), reacts = kills.filter((k) => k.fastReact);
  if (snaps.length >= t.snaps) signals.push({ type: 'aimbot', name: 'Inhuman flicks onto the target', value: `${snaps.length} of ${kills.length} kills`, extreme: false });
  if (reacts.length >= t.reacts) signals.push({ type: 'aimbot', name: 'Reacted faster than humanly possible', value: `${reacts.length} of ${kills.length} kills`, extreme: false });
  const moments = [
    ...hidden.map((x) => ({ tick: x.tick - 96, round: x.round, what: `Tracked ${x.enemy} through a wall for ${x.secs} s` })),
    ...locks.map((x) => ({ tick: x.tick - 96, round: x.round, what: `Crosshair locked on ${x.enemy} for ${x.secs} s` })),
    ...kills.filter((k) => k.snap || k.fastReact).map((k) => ({ tick: k.tick - 192, round: k.round, what: k.snap ? `Flick onto ${k.victim} (${k.turn}°)` : `Shot ${k.victim} after ${k.reactMs} ms` })),
  ];
  // nothing measurable: still give the reviewers the reported rounds' kills to watch
  if (!moments.length) for (const k of kills) moments.push({ tick: k.tick - 192, round: k.round, what: `Kill on ${k.victim}${k.headshot ? ' (headshot)' : ''}` });
  const wall = signals.filter((x) => x.type === 'wallhack').length;
  return {
    steamid: me, name: names.get(me), rounds: out.map((r) => r.round), perRound: out,
    flagged: signals.length > 0, signals, category: !signals.length ? null : wall >= signals.length - wall ? 'Wallhack' : 'Aimbot',
    score: Math.min(100, signals.reduce((s, x) => s + (x.extreme ? 60 : 35), 0)),
    moments: moments.sort((a, b) => a.tick - b.tick).slice(0, 20), v: ROUNDCHECK_VERSION,
  };
}

/** Parse only the reported rounds of a demo and check them. Heavy: run it in the scan worker. */
function roundCheck(demoPath, steamid, rounds, { dp = require('@laihoe/demoparser2'), t = T } = {}) {
  const want = [...new Set((rounds || []).map(Number).filter((n) => n >= 1 && n <= 60))].slice(0, 8);
  if (!want.length) throw new Error('Give at least one round number.');
  const players = dp.parsePlayerInfo(demoPath).map((p) => ({ steamid: sid(p.steamid), name: p.name }));
  const deaths = dp.parseEvent(demoPath, 'player_death', [], []) || [];
  let ev = [];
  try { ev = dp.parseEvents(demoPath, ['round_freeze_end', 'round_end', 'weapon_fire', 'round_announce_match_start', 'begin_new_match']) || []; } catch (_) {}
  const of = (n) => ev.filter((e) => e.event_name === n);
  const matchStart = Math.max(0, ...[...of('round_announce_match_start'), ...of('begin_new_match')].map((e) => e.tick));
  const starts = of('round_freeze_end').map((e) => e.tick).filter((x) => x >= matchStart).sort((a, b) => a - b);
  const lastTick = deaths.reduce((x, d) => Math.max(x, d.tick), 0);
  const windows = roundWindows(starts, of('round_end').map((e) => e.tick), lastTick);
  const sel = windows.filter((w) => want.includes(w.round));
  if (!sel.length) throw new Error(`This match has ${windows.length} rounds — round ${want.join(', ')} isn't one of them.`);
  const tickList = [];
  for (const w of sel) for (let x = w.from; x <= w.to; x += 1) tickList.push(x);   // every tick: snaps need them; analysis samples every `step`
  const rows = dp.parseTicks(demoPath, ['X', 'Y', 'Z', 'pitch', 'yaw', 'is_alive', 'team_num', 'approximate_spotted_by'], tickList);
  const fires = of('weapon_fire').map((e) => ({ tick: e.tick, user_steamid: e.user_steamid }));
  const res = analyzeRounds({ players, rows, deaths, fires, windows: sel }, steamid, want, t);
  res.totalRounds = windows.length;
  return res;
}

module.exports = { ROUNDCHECK_VERSION, T, analyzeRounds, roundCheck, roundWindows };
