const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const G = require('../lib/gameBackup');

const VCFG = `"config"\n{\n\t"convars"\n\t{\n\t\t"sensitivity"\t\t"0.07"\n\t\t"cl_crosshairdot"\t\t"false"\n\t\t"viewmodel_fov"\t\t"68"\n\t}\n}\n`;

test('reads CS2 saved settings and writes a backup with defaults for unset ones', () => {
  const v = G.parseVcfg(VCFG);
  assert.equal(v.sensitivity, '0.07');
  const t = G.backupText(v);
  assert.match(t, /^sensitivity "0.07"$/m);
  assert.match(t, /^cl_crosshairdot "0"$/m);          // true/false become 1/0
  assert.match(t, /^viewmodel_fov "68"$/m);
  assert.match(t, /^cl_crosshaircolor "1" \/\/ CS2 default$/m);
  for (const k of Object.keys(G.DEFAULTS)) assert.match(t, new RegExp('^' + k + ' ', 'm'));
});

test('backup file round trip in the game cfg folder', () => {
  const cs2 = fs.mkdtempSync(path.join(os.tmpdir(), 'cs2-'));
  assert.equal(G.hasBackup(cs2), false);
  G.writeBackup(cs2, 'sensitivity "2"\n');
  assert.equal(G.hasBackup(cs2), true);
  assert.equal(G.readBackup(cs2), 'sensitivity "2"\n');
  assert.equal(path.basename(G.backupPath(cs2)), 'cheaterflag_backup.cfg');
});

test('advisor only changes settings the backup covers', () => {
  const A = require('../renderer/advisor.js');
  const pc = { gpus: [{ name: 'NVIDIA GeForce RTX 3060', vram: 12 }], cpu: 'AMD Ryzen 5 5600', ramGB: 16, screen: { width: 1920, height: 1080, hz: 144 } };
  for (const g of Object.keys(A.GOALS)) {
    const r = A.advise(pc, g, 800);
    for (const lines of Object.values(r.cfg)) for (const l of lines) {
      const m = String(l).match(/^\s*([a-z_0-9]+)\s/i);
      if (m) assert.ok(m[1] in G.DEFAULTS, `${m[1]} (goal ${g}) has no backup/default — add it to DEFAULTS`);
    }
  }
});
