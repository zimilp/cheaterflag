const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib');
const D = require('../lib/demoFile');

const DEMO = Buffer.concat([Buffer.from('PBDEMS2\0', 'latin1'), Buffer.from(Array.from({ length: 40 * 256 }, (_, i) => i % 256))]);
const ZST = Buffer.from('KLUv/WQIJ5UIAIQQUEJERU1TMgAAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4/QEFCQ0RFRkdISUpLTE1OT1BRUlNUVVZXWFlaW1xdXl9gYWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXp7fH1+f4CBgoOEhYaHiImKi4yNjo+QkZKTlJWWl5iZmpucnZ6foKGio6SlpqeoqaqrrK2ur7CxsrO0tba3uLm6u7y9vr/AwcLDxMXGx8jJysvMzc7P0NHS09TV1tfY2drb3N3e3+Dh4uPk5ebn6Onq6+zt7u/w8fLz9PX29/j5+vv8/f7/AQAI/WaAX1OZv24M', 'base64');   // the same demo packed with the zstd tool

test('recognises demo files and FACEIT match ids', () => {
  assert.ok(D.isDemoFile('a.dem') && D.isDemoFile('b.dem.zst') && D.isDemoFile('c.DEM.GZ'));
  assert.ok(!D.isDemoFile('a.zip') && !D.isDemoFile('a.dem.crdownload'));
  assert.equal(D.faceitIdOf('1-0A1b2c3d-1111-2222-3333-444455556666-1-1.dem.zst'), '1-0a1b2c3d-1111-2222-3333-444455556666');
  assert.equal(D.faceitIdOf('match730_0038.dem'), null);
});

test('unpacks .dem.gz and .dem.zst to the same demo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dem-'));
  fs.writeFileSync(path.join(dir, 'g.dem.gz'), zlib.gzipSync(DEMO));
  fs.writeFileSync(path.join(dir, 'z.dem.zst'), ZST);
  for (const f of ['g.dem.gz', 'z.dem.zst']) {
    const out = await D.unpack(path.join(dir, f), path.join(dir, 'out'));
    assert.ok(fs.readFileSync(out).equals(DEMO), f);
  }
  const plain = path.join(dir, 'p.dem'); fs.writeFileSync(plain, DEMO);
  assert.equal(await D.unpack(plain, dir), plain);
});

test('refuses a packed file that is not a demo', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dem-'));
  fs.writeFileSync(path.join(dir, 'x.dem.gz'), zlib.gzipSync(Buffer.from('hello')));
  await assert.rejects(D.unpack(path.join(dir, 'x.dem.gz'), path.join(dir, 'out')), /not a CS2 demo/);
  assert.ok(!fs.existsSync(path.join(dir, 'out', 'x.dem')));
});
