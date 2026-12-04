'use strict';
const test = require('node:test');
const assert = require('node:assert');
const RC = require('../lib/roundCheck');

// Synthetic round: the suspect (S) stands at the origin, enemy E walks sideways 1500 units away.
// view: yaw/pitch pointing at E (+ offset) when `aim` says so.
const DEG = 180 / Math.PI;
function round({ aimAt = () => null, visible = () => false, speed = 100, ticks = 64 * 6, teammateSees = () => false, ex = 1500 }) {
  const rows = [];
  for (let t = 1000; t < 1000 + ticks; t++) {
    const ey = -400 + (t - 1000) * speed / 64;
    const off = aimAt(t);
    const yaw = off == null ? 120 : Math.atan2(ey, ex) * DEG + off;
    const pitch = off == null ? 0 : -Math.atan2(0, Math.hypot(ex, ey)) * DEG;   // eye height = target height band
    const spotters = [visible(t) ? 'S' : null, teammateSees(t) ? 'M' : null].filter(Boolean);
    rows.push({ tick: t, steamid: 'S', X: 0, Y: 0, Z: 0, pitch, yaw, is_alive: true, team_num: 2 });
    rows.push({ tick: t, steamid: 'M', X: -500, Y: -500, Z: 0, pitch: 0, yaw: 0, is_alive: true, team_num: 2 });
    rows.push({ tick: t, steamid: 'E', X: ex, Y: ey, Z: 0, pitch: 0, yaw: 180, is_alive: true, team_num: 3, approximate_spotted_by: spotters });
  }
  return { players: [{ steamid: 'S', name: 'Sus' }, { steamid: 'M', name: 'Mate' }, { steamid: 'E', name: 'Enemy' }], rows, deaths: [], fires: [], windows: [{ round: 1, from: 1000, to: 1000 + ticks }] };
}
const wobble = (amp) => (t) => Math.sin(t * 0.7) * amp;

test('tracking a hidden, silently walking enemy through a wall is found', () => {
  const r = RC.analyzeRounds(round({ aimAt: wobble(0.8) }), 'S', [1]);
  assert.ok(r.flagged, JSON.stringify(r.perRound[0].longest));
  assert.equal(r.category, 'Wallhack');
  assert.ok(r.perRound[0].hidden.length >= 1);
  assert.ok(r.moments.length >= 1);
});

test('holding an angle while nobody walks across it is not tracking', () => {
  const data = round({ aimAt: wobble(0.8), speed: 0 });
  const r = RC.analyzeRounds(data, 'S', [1]);
  assert.equal(r.flagged, false);
});

test('running enemies (audible) and enemies a teammate sees are not "through walls"', () => {
  assert.equal(RC.analyzeRounds(round({ aimAt: wobble(0.8), speed: 250 }), 'S', [1]).perRound[0].hidden.length, 0);
  assert.equal(RC.analyzeRounds(round({ aimAt: wobble(0.8), teammateSees: () => true }), 'S', [1]).perRound[0].hidden.length, 0);
});

test('aim glued to a visible enemy crossing the screen is an aim lock', () => {
  // two separate 1 s locks on a visible enemy running across the view at a normal fighting distance
  const r = RC.analyzeRounds(round({ ex: 700, aimAt: (t) => ((t > 1100 && t < 1164) || (t > 1250 && t < 1314) ? wobble(0.3)(t) : 25), visible: () => true, speed: 230 }), 'S', [1]);
  assert.ok(r.signals.some((x) => x.name.startsWith('Crosshair locked')), JSON.stringify(r.perRound[0].locks));
  assert.equal(r.category, 'Aimbot');
});

test('a human following a visible enemy loosely is not a lock', () => {
  const r = RC.analyzeRounds(round({ ex: 700, aimAt: wobble(3), visible: () => true, speed: 230 }), 'S', [1]);
  assert.equal(r.perRound[0].locks.length, 0);
  assert.equal(r.flagged, false);
});

test('nothing found: the reported rounds\' kills are still offered as clips', () => {
  const data = round({});
  data.deaths = [{ tick: 1200, attacker_steamid: 'S', user_steamid: 'E', weapon: 'ak47', headshot: true }];
  const r = RC.analyzeRounds(data, 'S', [1]);
  assert.equal(r.flagged, false);
  assert.equal(r.moments.length, 1);
  assert.match(r.moments[0].what, /Kill on Enemy/);
});

test('round windows end at the round end', () => {
  assert.deepEqual(RC.roundWindows([100, 1000], [900, 1900], 2000).map((w) => [w.round, w.from, w.to]), [[1, 100, 900], [2, 1000, 1900]]);
});

test('not flagged: says which requirement stopped it, closest first', () => {
  // a 2 s follow of an enemy who barely moves (sweep too small for the rule)
  const r = RC.analyzeRounds(round({ aimAt: (t) => (t > 1100 && t < 1228 ? wobble(0.6)(t) : null), speed: 25 }), 'S', [1]);
  assert.equal(r.flagged, false);
  const wall = r.nearMiss.find((x) => x.rule === 'wall');
  assert.ok(wall, JSON.stringify(r.nearMiss));
  assert.ok(wall.stoppedBy.some((x) => /enemy moved .*needs/.test(x)), JSON.stringify(wall));
});

test('baseline: everyone else in the rounds is measured, and standing out is reported', () => {
  const data = round({ aimAt: wobble(0.8) });
  const r = RC.analyzeRounds(data, 'S', [1], RC.T, { baseline: true });
  assert.equal(r.baseline.length, 2);   // the teammate and the enemy
  assert.ok(r.profile.hidLongest > 1);
});

test('players with suspicion of their own are not used as the "normal" comparison', () => {
  const data = round({ aimAt: wobble(0.8) });
  const r = RC.analyzeRounds(data, 'S', [1], RC.T, { baseline: true, exclude: ['M'] });
  const m = r.baseline.find((b) => b.steamid === 'M'), e = r.baseline.find((b) => b.steamid === 'E');
  assert.equal(m.suspect, true);
  assert.equal(e.suspect, undefined);
});
