'use strict';
// Where a match was played: Valve matchmaking, FACEIT, or another server. Read from the demo's header
// (the server name: FACEIT servers say "FACEIT"), with the file name and links as clues for older entries.

const VALVE = 'valve', FACEIT = 'faceit', OTHER = 'other';

/** Server name recorded in the demo (fast: only the header is read). */
function serverName(demoPath) {
  try { return String(require('@laihoe/demoparser2').parseHeader(demoPath).server_name || '') || null; } catch (_) { return null; }
}

function classify({ shareCode, demoUrl, keptDemo, server } = {}) {
  const s = String(server || '');
  if (/faceit/i.test(s)) return FACEIT;
  if (/^valve\b/i.test(s)) return VALVE;
  const code = String(shareCode || ''), file = String(keptDemo || '').split(/[\\/]/).pop();
  if (/^1-[0-9a-f]{8}-[0-9a-f]{4}-/i.test(file) || /faceit/i.test(file)) return FACEIT;   // FACEIT match ids: 1-<uuid>
  if (/^(CSGO-|demo:)/.test(code) || /valve\.net/i.test(String(demoUrl || '')) || /^match730_/i.test(file)) return VALVE;
  return s ? OTHER : null;   // unknown until the header has been read
}

const LABEL = { [VALVE]: 'Valve', [FACEIT]: 'FACEIT', [OTHER]: 'Other server' };

/** Fill in `source` on history entries that don't have it yet. Returns the new list, or null if nothing changed. */
function tagHistory(history, exists = require('fs').existsSync) {
  let changed = false;
  const out = (history || []).map((h) => {
    if (h.source) return h;
    let src = classify(h), server = h.server || null;
    if ((!src || src === OTHER) && h.keptDemo && exists(h.keptDemo)) { server = serverName(h.keptDemo); src = classify({ ...h, server }) || OTHER; }
    if (!src) return h;
    changed = true;
    return { ...h, source: src, ...(server ? { server } : {}) };
  });
  return changed ? out : null;
}

module.exports = { VALVE, FACEIT, OTHER, LABEL, classify, serverName, tagHistory };
