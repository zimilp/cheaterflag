'use strict';
// Demo files as they come from FACEIT (and others): plain .dem, or packed as .dem.gz / .dem.zst.
// Unpacked next to CheaterFlag's own demos so the scanner, the 2D replay and Watch in CS2 can use them.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');

const DEMO_RE = /\.dem(\.gz|\.zst)?$/i;
const isDemoFile = (f) => DEMO_RE.test(String(f || ''));
// FACEIT match id from a file name: 1-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
const faceitIdOf = (f) => ((String(f || '').match(/1-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i) || [])[0] || '').toLowerCase() || null;

function zstdStream() {
  const { Decompress } = require('./vendor/fzstd');
  let out;
  const t = new Transform({
    transform(chunk, _enc, cb) { try { out.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)); cb(); } catch (e) { cb(e); } },
    flush(cb) { try { out.push(new Uint8Array(0), true); cb(); } catch (e) { cb(e); } },
  });
  out = new Decompress((data) => { if (data && data.length) t.push(Buffer.from(data)); });
  return t;
}

/** A playable .dem for `file`: the file itself, or an unpacked copy in `outDir` (made once). */
async function unpack(file, outDir) {
  const m = String(file).match(DEMO_RE);
  if (!m) throw new Error('Not a CS2 demo file (.dem, .dem.gz or .dem.zst).');
  if (!m[1]) return file;
  const name = path.basename(file).replace(/\.(gz|zst)$/i, '');
  const out = path.join(outDir, name);
  try { if (fs.statSync(out).size > 0 && fs.statSync(out).mtimeMs >= fs.statSync(file).mtimeMs) return out; } catch (_) {}
  fs.mkdirSync(outDir, { recursive: true });
  const tmp = out + '.part';
  try {
    await pipeline(fs.createReadStream(file), /gz$/i.test(m[1]) ? zlib.createGunzip() : zstdStream(), fs.createWriteStream(tmp));
    const head = Buffer.alloc(8); const fd = fs.openSync(tmp, 'r'); fs.readSync(fd, head, 0, 8, 0); fs.closeSync(fd);
    if (!head.toString('latin1').startsWith('PBDEMS2')) throw new Error('That file is not a CS2 demo.');
    fs.renameSync(tmp, out);
  } catch (e) { try { fs.unlinkSync(tmp); } catch (_) {} throw e; }
  return out;
}

module.exports = { DEMO_RE, isDemoFile, faceitIdOf, unpack };
