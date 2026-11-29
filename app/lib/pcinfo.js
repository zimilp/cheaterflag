'use strict';
// What this PC has, for the "Best game settings" advisor: CPU, RAM, graphics card(s) and the monitor.
// Read-only — uses Windows' own hardware info (PowerShell CIM) and Electron's screen info. Nothing is sent anywhere.
const os = require('os');
const { execFile } = require('child_process');

function ps(cmd) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 15000, maxBuffer: 1 << 20 },
      (err, out) => resolve(err ? '' : String(out || '')));
  });
}

/** Graphics cards: [{ name, vramGB }] — the dedicated card first. */
async function gpus() {
  // AdapterRAM caps at 4 GB, so the registry's 64-bit value is used when present
  const out = await ps(`$r = Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue | Where-Object { $_.DriverDesc };
    $r | ForEach-Object { '{0}|{1}' -f $_.DriverDesc, $_.'HardwareInformation.qwMemorySize' }
    if (-not $r) { Get-CimInstance Win32_VideoController | ForEach-Object { '{0}|{1}' -f $_.Name, $_.AdapterRAM } }`);
  const seen = new Set();
  return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const [name, mem] = l.split('|');
    const n = Number(mem);
    return { name: name.trim(), vramGB: n > 0 ? Math.round(n / 1073741824 * 10) / 10 : null };
  }).filter((g) => g.name && !seen.has(g.name) && seen.add(g.name) && !/basic display|remote|virtual|parsec|meta/i.test(g.name))
    .sort((a, b) => (integrated(a.name) ? 1 : 0) - (integrated(b.name) ? 1 : 0) || (b.vramGB || 0) - (a.vramGB || 0));
}
const integrated = (n) => /intel\(r\) (uhd|hd|iris)|iris xe|radeon\(tm\) graphics|radeon graphics|vega \d+ graphics|680m|780m|880m|890m/i.test(n);

/** Everything the advisor needs. `screen` is Electron's screen module. */
async function detect(screen) {
  const cpus = os.cpus() || [];
  const d = screen ? screen.getPrimaryDisplay() : null;
  const list = process.platform === 'win32' ? await gpus() : [];
  const g = list[0] || null;
  return {
    cpu: cpus[0] ? cpus[0].model.replace(/\s+/g, ' ').trim() : 'Unknown CPU',
    threads: cpus.length,
    ramGB: Math.round(os.totalmem() / 1073741824),
    gpu: g ? g.name : 'Unknown graphics',
    vramGB: g ? g.vramGB : null,
    integratedOnly: !g || integrated(g.name),
    width: d ? Math.round(d.size.width * d.scaleFactor) : null,
    height: d ? Math.round(d.size.height * d.scaleFactor) : null,
    refresh: d && d.displayFrequency ? Math.round(d.displayFrequency) : null,
  };
}

module.exports = { detect, gpus, integrated };
