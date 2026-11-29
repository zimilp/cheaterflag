'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../lib/chapters');

const desc = 'CS2 Dust 2 - The Only Smokes You Need to Win\n00:00 CT Smoke\n00:13 Start Long Smoke\n00:26 Cross Smoke\n00:41 Box Smoke\n00:59 Short Molly\n01:13 Mid Huge Smoke\n01:25 Mid Doors Smoke\n1:40 B Window Smoke\nJoin discord: https://x';

test('chapters: every smoke becomes its own clip; mollies and flashes are skipped', () => {
  const clips = C.clipsFrom('NiJ6dj_IgQE', C.parseChapters(desc), 118, 'dust2');
  assert.equal(clips.length, 7);
  assert.ok(!clips.some((c) => /molly/i.test(c.title)));
  const long = clips.find((c) => c.title === 'Start Long Smoke');
  assert.deepEqual([long.start, long.end, long.area], [13, 26, 'A']);
  assert.equal(clips.find((c) => /B Window/.test(c.title)).area, 'B');
  assert.equal(clips.find((c) => /Mid Doors/.test(c.title)).area, 'Mid');
  assert.ok(clips.every((c) => c.end - c.start >= 3 && c.end - c.start <= 25));
});

test('chapters: a description without timestamps gives no clips (the whole video is used instead)', () => {
  assert.deepEqual(C.parseChapters('Great smokes! Subscribe.'), []);
});

test('chapters: reads the description and length out of a YouTube page', () => {
  const html = 'xx"shortDescription":"' + JSON.stringify(desc).slice(1, -1) + '","isCrawlable":true,"lengthSeconds":"118"';
  const r = C.parseWatchPage(html);
  assert.equal(r.lengthSeconds, 118);
  assert.equal(C.parseChapters(r.description).length, 8);
});

test('chapters: map callouts put smokes in the right area', () => {
  assert.equal(C.areaOf('Market window', 'mirage'), 'B');
  assert.equal(C.areaOf('Window smoke', 'mirage'), 'Mid');
  assert.equal(C.areaOf('Banana deep smoke', 'inferno'), 'B');
  assert.equal(C.areaOf('Heaven smoke', 'nuke'), 'A');
});
