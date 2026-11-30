const test = require('node:test');
const assert = require('node:assert');
const S = require('../lib/matchSource');

test('server name decides first', () => {
  assert.equal(S.classify({ server: 'FACEIT.com register to play here', shareCode: 'file:x.dem' }), 'faceit');
  assert.equal(S.classify({ server: 'Valve Counter-Strike 2 india Server (srcds1005-bom2.382.20)' }), 'valve');
  assert.equal(S.classify({ server: 'Some Community Server' }), 'other');
});
test('falls back to codes, links and file names', () => {
  assert.equal(S.classify({ shareCode: 'CSGO-9vwLo-CycuP-f7x5d-LaPsN-A8wwQ' }), 'valve');
  assert.equal(S.classify({ shareCode: 'file:match730_0038.dem', keptDemo: 'C:\\x\\match730_0038.dem' }), 'valve');
  assert.equal(S.classify({ shareCode: 'file:1-0a1b2c3d-1111-2222-3333-444455556666.dem', keptDemo: '/d/1-0a1b2c3d-1111-2222-3333-444455556666.dem' }), 'faceit');
  assert.equal(S.classify({ shareCode: 'file:mydemo.dem' }), null);
});
test('tagHistory fills missing sources and keeps existing ones', () => {
  const h = [{ shareCode: 'CSGO-aaaaa-bbbbb-ccccc-ddddd-eeeee' }, { shareCode: 'file:a.dem', source: 'faceit' }, { shareCode: 'file:gone.dem', keptDemo: '/nope.dem' }];
  const out = S.tagHistory(h, () => false);
  assert.equal(out[0].source, 'valve');
  assert.equal(out[1].source, 'faceit');
  assert.equal(out[2].source, undefined);
  assert.equal(S.tagHistory([{ shareCode: 'x', source: 'valve' }], () => false), null);
});
