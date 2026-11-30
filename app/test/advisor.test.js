'use strict';
const test = require('node:test');
const assert = require('node:assert');
const A = require('../renderer/advisor');

const gamingPc = { cpu: 'AMD Ryzen 7 5800X', threads: 16, ramGB: 32, gpu: 'NVIDIA GeForce RTX 3070', vramGB: 8, integratedOnly: false, width: 2560, height: 1440, refresh: 165 };
const laptop = { cpu: 'Intel Core i5-1135G7', threads: 8, ramGB: 8, gpu: 'Intel(R) Iris(R) Xe Graphics', integratedOnly: true, width: 1920, height: 1080, refresh: 60 };

test('advisor: hardware tiers', () => {
  assert.equal(A.tierOf(gamingPc), 'high');
  assert.equal(A.tierOf(laptop), 'low');
  assert.equal(A.tierOf({ ...gamingPc, ramGB: 8 }), 'mid', 'little memory holds a good card back');
  assert.equal(A.tierOf({ ...gamingPc, gpu: 'NVIDIA GeForce GTX 1660 SUPER' }), 'mid');
});

test('advisor: goals change the suggestions', () => {
  const val = (r, n) => r.video.find((x) => x.name === n).value;
  assert.match(val(A.advise(gamingPc, 'awp'), 'Resolution'), /2560×1440/);
  assert.equal(val(A.advise(gamingPc, 'awp'), 'Aspect ratio'), 'Widescreen 16:9');
  assert.equal(val(A.advise(gamingPc, 'rifle'), 'Aspect ratio'), 'Normal 4:3');
  assert.match(val(A.advise(gamingPc, 'rifle'), 'Resolution'), /1440×1080/);
  assert.equal(val(A.advise(gamingPc, 'rifle'), 'Scaling mode'), 'Stretched');
  assert.equal(val(A.advise(gamingPc, 'visibility'), 'Global shadow quality'), 'High');
  assert.equal(val(A.advise(laptop, 'fps'), 'Multisampling anti-aliasing'), 'None');
  assert.equal(val(A.advise(gamingPc, 'balanced'), 'NVIDIA Reflex low latency'), 'Enabled');
  assert.equal(val(A.advise(gamingPc, 'balanced'), 'Wait for vertical sync'), 'Disabled');
});

test('advisor: sensitivity from DPI, and the config only holds console commands', () => {
  const r = A.advise(gamingPc, 'awp', 400);
  assert.match(r.cfg.mouse[0], /^sensitivity "2\.00"/);
  assert.ok(r.cfg.mouse.some((l) => /^zoom_sensitivity_ratio "1"/.test(l)));
  const cfg = A.cfgText(r, ['mouse', 'crosshair']);
  assert.ok(!/viewmodel_fov/.test(cfg));
  for (const line of cfg.split('\n').filter((l) => l && !l.startsWith('//'))) assert.match(line, /^[a-z_]+ "[^"]*"(\s+\/\/.*)?$/);
  assert.ok(!A.advise(gamingPc, 'awp').cfg.mouse.some((l) => /^sensitivity/.test(l)), 'no DPI: sensitivity left alone');
});
