'use strict';
// Back up the player's own CS2 mouse / crosshair / viewmodel / radar settings before CheaterFlag's suggested
// settings are applied, so Undo can put them back. CS2 keeps them in Steam's userdata folder
// (userdata/<account>/730/local/cfg/cs2_user_convars_0_slot0.vcfg, plus cs2_machine_convars.vcfg).
const fs = require('fs');
const path = require('path');

const STEAM64_BASE = 76561197960265728n;
const BACKUP = 'cheaterflag_backup.cfg';

// every setting the advisor can change, with CS2's default for when the player never changed it
const DEFAULTS = {
  sensitivity: '1.25', zoom_sensitivity_ratio: '1',
  cl_crosshair_drawoutline: '1', cl_crosshaircolor: '1', cl_crosshairdot: '0', cl_crosshairgap: '-2', cl_crosshairsize: '5',
  cl_crosshairstyle: '4', cl_crosshairthickness: '0.5',
  cl_hud_radar_scale: '1', cl_radar_always_centered: '1', cl_radar_rotate: '1', cl_radar_scale: '0.7',
  viewmodel_fov: '60', viewmodel_offset_x: '1', viewmodel_offset_y: '1', viewmodel_offset_z: '-1',
};

function userCfgDir(steamDir, steamid64) {
  if (!steamDir || !steamid64) return null;
  const d = path.join(steamDir, 'userdata', (BigInt(steamid64) - STEAM64_BASE).toString(), '730', 'local', 'cfg');
  return fs.existsSync(d) ? d : null;
}

/** "name" "value" pairs from CS2's saved settings files (the user's own file wins over the machine one). */
function parseVcfg(text) {
  const out = {};
  for (const m of String(text || '').matchAll(/^\s*"([^"]+)"\s+"([^"]*)"\s*$/gm)) out[m[1]] = m[2];
  return out;
}
function readCurrent(dir) {
  const read = (f) => { try { return parseVcfg(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (_) { return {}; } };
  return dir ? { ...read('cs2_machine_convars.vcfg'), ...read('cs2_user_convars_0_slot0.vcfg') } : {};
}

const norm = (v) => (v === 'true' ? '1' : v === 'false' ? '0' : v);
/** The backup config: the player's current value for every setting the advisor can change. */
function backupText(current, when = new Date()) {
  const lines = [`// CheaterFlag: your own CS2 settings, saved ${when.toLocaleString()} before suggested settings were applied.`,
    '// Undo in CheaterFlag loads this file. You can also type in the console: exec cheaterflag_backup'];
  for (const k of Object.keys(DEFAULTS)) {
    const v = current[k] != null ? norm(current[k]) : DEFAULTS[k];
    lines.push(`${k} "${String(v).replace(/"/g, '')}"${current[k] == null ? ' // CS2 default' : ''}`);
  }
  return lines.join('\n') + '\n';
}

const backupPath = (cs2Dir) => (cs2Dir ? path.join(cs2Dir, 'cfg', BACKUP) : null);
function hasBackup(cs2Dir) { const p = backupPath(cs2Dir); return !!p && fs.existsSync(p); }
function writeBackup(cs2Dir, text) { const p = backupPath(cs2Dir); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; }
function readBackup(cs2Dir) { try { return fs.readFileSync(backupPath(cs2Dir), 'utf8'); } catch (_) { return null; } }

module.exports = { BACKUP, DEFAULTS, userCfgDir, parseVcfg, readCurrent, backupText, backupPath, hasBackup, writeBackup, readBackup };
