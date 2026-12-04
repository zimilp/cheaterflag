'use strict';
// Learning from "Missed cheater" reports: limits that catch the reported cheaters but no normal player.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');
const RC = require('../lib/roundCheck');

const normals = Array.from({ length: 60 }, (_, i) => ({ hidLongest: 0.2 + (i % 20) * 0.1, hidPerMin: 0, visClose: 20 + (i % 30) }));   // up to 2.1 s, 49%

test('learns a limit when reported cheaters are clearly beyond every normal player', () => {
  const rules = RC.learnRules([{ hidLongest: 4.1 }, { hidLongest: 3.6 }, { hidLongest: 5 }], normals);
  const r = rules.find((x) => x.f === 'hidLongest');
  assert.ok(r, JSON.stringify(rules));
  assert.ok(r.min > 2.1 * 1.25 && r.min <= 3.6, `limit ${r.min}`);
  assert.equal(r.normalsAbove, 0);
});

test('learns nothing when reported players look like normal players (a wrong report can\'t loosen the rules)', () => {
  assert.deepEqual(RC.learnRules([{ hidLongest: 1.9, visClose: 45 }, { hidLongest: 2.0, visClose: 48 }, { hidLongest: 1.5, visClose: 40 }], normals), []);
});

test('needs at least 2 reported cheaters and enough normal players', () => {
  assert.deepEqual(RC.learnRules([{ hidLongest: 9 }], normals), []);
  assert.deepEqual(RC.learnRules([{ hidLongest: 9 }, { hidLongest: 8 }], normals.slice(0, 10)), []);
});

test('the server learns exactly what the app would', async () => {
  const W = await import(pathToFileURL(path.join(__dirname, '../../worker/src/learn.js')).href);
  const pos = [{ hidLongest: 4.1, visClose: 90 }, { hidLongest: 3.6, visClose: 88 }, { hidLongest: 5, visClose: 30 }];
  assert.deepEqual(W.learnRules(pos, normals), RC.learnRules(pos, normals));
  assert.deepEqual(W.FEATURE_MIN, Object.fromEntries(Object.entries(RC.FEATURES).map(([k, v]) => [k, v.min])));
});

test('learned limits flag a reported player in the round check', () => {
  const p = RC.profile([{ round: 1, hidden: [], locks: [], kills: [], alive: 64 * 60 / 2, hidSamples: 100, hidNear: 30, visSamples: 0, visClose: 0,
    raw: [{ kind: 'hidden', tick: 1, secs: 4, sweep: 5, turn: 4, speed: 1, err: 1, enemy: 'E' }] }]);
  assert.equal(p.hidLongest, 4);
  assert.ok(p.hidLongest >= 3.5);
});
