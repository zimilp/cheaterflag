'use strict';
const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, shell, utilityProcess, nativeImage, clipboard, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { Store } = require('./lib/store');
const { Api } = require('./lib/api');
const steamWindow = require('./lib/steamWindow');
const { LobbyScanner } = require('./lib/lobbyScanner');
const { MatchWatcher } = require('./lib/matchWatcher');
const steamConfig = require('./lib/steamConfig');
const tabStatus = require('./lib/tabStatus');
const matchId = require('./lib/matchId');
const matchSource = require('./lib/matchSource');
const gameBackup = require('./lib/gameBackup');
const demoFile = require('./lib/demoFile');
const { ROUNDCHECK_VERSION } = require('./lib/roundCheck');
const ping = require('./lib/ping');
const chapters = require('./lib/chapters');
const Lineups = require('./renderer/lineups');
const retention = require('./lib/retention');
const { GameState, installCfg } = require('./lib/gsi');
const { SCANNER_VERSION, SCRUTINY_VERSION } = require('./lib/demoScan');
const STEAM64_BASE = 76561197960265728n;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let defaults = { workerUrl: '' };
try { defaults = { ...defaults, ...require('./config.json') }; } catch (_) {}

if (!app.requestSingleInstanceLock()) app.quit();

let win, tray, store, api, lobby, watcher, scanProc, gsi;
const lobbyState = { players: [], checks: {}, names: [], nameHits: {}, netcon: false, consoleLog: null };
const send = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };

// Notifications never pop up mid-match: they wait until you're back in the menu/lobby.
// `prematch` ones (blacklisted player in your lobby) may also show during warmup.
const held = [];
function notify(title, body, onClick, { prematch = false } = {}) {
  if (store && store.get('notifications') === false) return;
  if (gsi && gsi.quietTime(prematch)) {
    if (!held.some((h) => h.title === title && h.body === body)) held.push({ title, body, onClick });
    return;
  }
  const n = new Notification({ title, body, icon: path.join(__dirname, 'assets', 'icon.png') });
  if (onClick) n.on('click', onClick);
  n.show();
}
function flushHeld() {
  while (held.length && !(gsi && gsi.quietTime())) { const h = held.shift(); notify(h.title, h.body, h.onClick); }
}

// ---------- demo scanning in a utility process
let scanSeq = 0; const pending = new Map();
function ensureScanProc() {
  if (!scanProc) {
    scanProc = utilityProcess.fork(path.join(__dirname, 'scanWorker.js'));
    scanProc.on('message', (m) => { const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.ok ? p.resolve(m.scan) : p.reject(new Error(m.error)); });
    scanProc.on('exit', () => { scanProc = null; for (const p of pending.values()) p.reject(new Error('Scanner stopped')); pending.clear(); });
  }
}
function runScan(demoPath, deep = null, statsOnly = false) {
  ensureScanProc();
  return new Promise((resolve, reject) => { const id = ++scanSeq; pending.set(id, { resolve, reject }); scanProc.postMessage({ id, demoPath, deep, statsOnly }); });
}
function runRoundCheck(demoPath, steamid, rounds, learned = [], exclude = []) {
  ensureScanProc();
  return new Promise((resolve, reject) => { const id = ++scanSeq; pending.set(id, { resolve, reject }); scanProc.postMessage({ id, demoPath, roundCheck: { steamid, rounds, learned, exclude } }); });
}
function runReplay(demoPath, replay) {
  ensureScanProc();
  return new Promise((resolve, reject) => { const id = ++scanSeq; pending.set(id, { resolve, reject }); scanProc.postMessage({ id, demoPath, replay }); });
}

// ---------- window + tray
function createWindow() {
  if (win && !win.isDestroyed()) { win.maximize(); win.show(); win.focus(); return; }
  win = new BrowserWindow({
    show: false, width: 1440, height: 900, minWidth: 980, minHeight: 640, backgroundColor: '#0f1115', title: 'CheaterFlag', autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => { win.maximize(); win.show(); });   // always opens filling the screen
  win.on('close', (e) => { if (!app.isQuitting) { e.preventDefault(); win.hide(); } });
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png')).resize({ width: 16, height: 16 }));
  tray.setToolTip('CheaterFlag');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open CheaterFlag', click: createWindow },
    { label: 'Scan lobby now', click: () => lobby && lobby.scanNow() },
    { label: 'Check for new matches now', click: () => watcher && watcher.tick() },
    { type: 'separator' },
    { label: 'Quit', click: () => { app.isQuitting = true; app.quit(); } },
  ]));
  tray.on('click', createWindow);
}

// ---------- lobby scanner
async function onLobbyPlayers(fresh) {
  lobbyState.players = [...new Set([...lobbyState.players, ...fresh])];
  send('lobby', lobbyState);
  if (!store.get('token')) return;
  try {
    const { players } = await api.check(fresh);
    const bad = [];
    for (const p of players) { lobbyState.checks[p.steamid] = p; if (p.tier !== 'approved') bad.push(p); }
    send('lobby', lobbyState);
    const red = bad.filter((p) => p.tier === 'rejected');
    if (red.length) notify('CheaterFlag: flagged player in your match', red.map((p) => `${p.name || p.steamid} — ${p.reasons[0]}`).join('\n'), createWindow, { prematch: true });
  } catch (e) { send('log', 'Lobby check failed: ' + e.message); }
}

// Live check while a match is loading/being played. Confirms blacklisted players by SteamID when Steam
// shows they're on the same game server as you; otherwise falls back to name + "playing CS2 right now".
async function liveCheck() {
  if (!store.get('token')) return;
  try {
    const r = await api.liveCheck(lobbyState.names || []);
    lobbyState.live = r;
    for (const b of r.likely) lobbyState.nameHits[(b.name || '').toLowerCase()] = { ...b, level: 'likely' };
    for (const b of r.confirmed) lobbyState.nameHits[(b.name || '').toLowerCase()] = { ...b, level: 'confirmed' };
    for (const b of r.nameOnly) if (!lobbyState.nameHits[(b.name || '').toLowerCase()]) lobbyState.nameHits[(b.name || '').toLowerCase()] = { ...b, level: 'name' };
    send('lobby', lobbyState);
    const told = lobbyState.told || (lobbyState.told = new Set());
    const fresh = [...r.confirmed.map((b) => ({ ...b, level: 'confirmed' })), ...r.likely.map((b) => ({ ...b, level: 'likely' }))].filter((b) => !told.has(b.steamid));
    for (const b of fresh) told.add(b.steamid);
    if (fresh.length) notify('CheaterFlag: blacklisted player in your match',
      fresh.map((b) => `${b.name} — ${b.category} (${b.level === 'confirmed' ? 'confirmed by SteamID' : 'very likely: same name and playing CS2 now'})`).join('\n'), createWindow, { prematch: true });
  } catch (e) { send('log', 'Live check failed: ' + e.message); }
}
// Squad plan: CheaterFlag members you're queued/playing with, their stats (overall + on this map) for role suggestions
let squadBusy = false;
async function refreshSquad() {
  if (squadBusy || !api || !store.get('token')) return;
  if (lobbyState.gameRunning === false && !lobbyState.names.length) return;   // only while playing (saves server reads)
  squadBusy = true;
  try {
    const r = await api.squad(lobbyState.names || [], lobbyState.map || null);
    lobbyState.squad = r.squad || [];
    lobbyState.squadMap = r.map || null;
    send('lobby', lobbyState);
  } catch (_) { /* try again later */ } finally { squadBusy = false; }
}
setInterval(refreshSquad, 10 * 60 * 1000);   // plus right away whenever the lobby or map changes
let liveTimer = null;
function onGameState(next, prev) {
  send('game', next);
  if (next.inMatch && !prev.inMatch) {               // match loading: check now and every minute
    lobbyState.told = new Set();
    setTimeout(liveCheck, 8000);
    clearInterval(liveTimer); liveTimer = setInterval(liveCheck, 60000);
  }
  if (!next.inMatch && prev.inMatch) { clearInterval(liveTimer); liveTimer = null; if (watcher) watcher.afterMatch(); } // scan it as soon as Steam has it
  if (!next.inMatch) { flushHeld(); remindVotes(); }
}

async function onLobbyNames(fresh, all) {
  lobbyState.names = all;
  send('lobby', lobbyState);
  liveCheck();
  clearTimeout(onLobbyNames.t); onLobbyNames.t = setTimeout(refreshSquad, 5000);
}

// Flags waiting for your vote: reminded every 5 minutes, but never while a match is being played.
async function remindVotes() {
  if (!store.get('token') || (gsi && gsi.quietTime())) return;
  if (Date.now() - (store.get('lastVoteReminder') || 0) < 30 * 60 * 1000 - 5000) return;
  try {
    const { flags } = await api.flags('pending');
    const waiting = flags.filter((f) => !f.my_vote);
    if (!waiting.length) return;
    store.set({ lastVoteReminder: Date.now() });
    notify('CheaterFlag: your vote is needed', `${waiting.length} suspected cheater${waiting.length === 1 ? '' : 's'} waiting for your vote in Review.`, () => { createWindow(); send('goto', 'review'); });
  } catch (_) {}
}
setInterval(remindVotes, 30 * 60 * 1000);

// When someone you played with gets blacklisted, ask you to report them in that match (one real report each).
async function remindReports() {
  if (!store.get('token')) return;
  try {
    const { entries } = await api.blacklist();
    const told = new Set(store.get('reportReminders') || []);
    const hist = store.get('history') || [];
    for (const b of entries) {
      if (told.has(b.steamid)) continue;
      const match = hist.find((h) => (h.results || []).some((r) => r.steamid === b.steamid));
      if (!match) continue;
      told.add(b.steamid);
      notify('CheaterFlag: please report this player', `${b.name || b.steamid} (${b.category}) was in your match on ${(match.map || '').replace(/^de_/, '')}. Open the match in CS2 and report them once.`, createWindow);
    }
    store.set({ reportReminders: [...told] });
  } catch (_) {}
}
setInterval(remindReports, 30 * 60 * 1000);

function startServices() {
  lobby && lobby.stop(); watcher && watcher.stop();
  lobby = new LobbyScanner({ cs2Dir: store.get('cs2Dir'), netconPort: Number(store.get('netconPort') || 2121), ownSteamId: store.get('steamid'), ownName: store.get('name'), isGameRunning: isCs2Running });
  lobby.on('status', (s) => { lobbyState.consoleLog = s.consoleLog; send('lobby', lobbyState); });
  lobby.on('netcon', (on) => { lobbyState.netcon = on; send('lobby', lobbyState); });
  lobby.on('matchStart', () => { lobbyState.players = []; lobbyState.checks = {}; lobbyState.names = []; lobbyState.nameHits = {}; send('lobby', lobbyState); });
  lobby.on('names', onLobbyNames);
  // someone calls out a cheater in chat: remember it, and scrutinize that player as soon as the match is scanned
  lobby.on('accusation', (a) => {
    const rep = { ...a, round: gsi && gsi.state && gsi.state.round || null, done: false };
    store.set({ chatReports: [...(store.get('chatReports') || []).filter((x) => Date.now() - x.at < 3 * 86400000), rep].slice(-100) });
    lobbyState.reports = [...(lobbyState.reports || []), rep];
    send('lobby', lobbyState);
  });
  lobby.on('map', (m) => { lobbyState.map = m; send('lobby', lobbyState); refreshSquad(); });
  lobby.on('matchEnd', () => { lobbyState.players = []; lobbyState.checks = {}; lobbyState.names = []; lobbyState.nameHits = {}; lobbyState.live = null; lobbyState.lastStatus = null; lobbyState.map = null; lobbyState.reports = []; clearInterval(liveTimer); send('lobby', lobbyState); refreshSquad(); });
  lobby.on('statusSeen', (x) => { lobbyState.lastStatus = x; send('lobby', lobbyState); });
  lobby.on('players', onLobbyPlayers);
  lobby.start();

  watcher = new MatchWatcher({ api, store, dataDir: app.getPath('userData'), runScan, watchDir: watchDir() });
  watcher.on('progress', (p) => send('progress', p));
  setTimeout(watchDownloads, 20000);
  watcher.on('backfill', (b) => { backfillStatus = b; send('backfill', b); });
  watcher.on('error', (e) => send('log', e.message));
  watcher.on('match', (m) => {
    handleChatReports(m).catch(() => {});
    send('match', m);
    const flagged = m.results.filter((r) => r.flagged);
    const red = (m.checks || []).filter((c) => c.tier === 'rejected');
    if (flagged.length) {
      // Report helper: tells you exactly what to report; you click Report on the scoreboard / in Your Matches.
      notify('CheaterFlag: report these players',
        flagged.map((r) => `${r.name}: report for ${r.category} — rounds ${r.rounds.join(', ') || '?'}`).join('\n'), createWindow);
    } else if (red.length) {
      notify('CheaterFlag: match checked', `${red.length} player(s) with bans or on the blacklist.`, createWindow);
    }
  });
  watcher.start();
}

// Silent setup: find CS2, and add launch options whenever Steam happens to be closed.
function autoConfigure() {
  try {
    try { const h = store.get('history') || []; const d = matchId.dedupeHistory(h); if (d.length !== h.length) store.set({ history: d }); } catch (_) {}
    try { const t = matchSource.tagHistory(store.get('history') || []); if (t) store.set({ history: t }); } catch (_) {}   // label FACEIT / Valve matches
    if (!store.get('cs2Dir')) { const d = steamConfig.findCs2Dir(); if (d) store.set({ cs2Dir: d }); }
    try { tabStatus.apply(store.get('cs2Dir'), store.get('tabStatus') === true, false); if (!clearTimer) tabStatus.queueDemo(store.get('cs2Dir'), null); } catch (_) {}
    const id = store.get('steamid');
    if (id && !steamConfig.launchOptionsStatus(id).ok) {     // no-op while Steam runs
      const r = steamConfig.applyLaunchOptions(id, { backupDir: path.join(app.getPath('userData'), 'backups') });
      if (r.reason === 'no-permission' && !autoConfigure.warned) { autoConfigure.warned = true; send('log', 'Windows blocked CheaterFlag from changing Steam\'s launch options — add them by hand in Setup (step 2).'); }
    }
    if (gsi && installCfg(store.get('cs2Dir'), gsi.token)) send('log', 'Game-state link installed — it starts working next time CS2 opens.');
  } catch (e) { send('log', 'Auto-setup: ' + e.message); }
}

// ---------- first run: import codes/older-match links, then scan older matches once
function firstRunImport() {
  for (const f of [path.join(__dirname, '..', 'first-run.json'), path.join(app.getPath('userData'), 'first-run.json')]) {
    if (!fs.existsSync(f)) continue;
    try {
      const d = JSON.parse(fs.readFileSync(f, 'utf8'));
      const patch = {};
      if (d.authCode && !store.get('authCode')) patch.authCode = String(d.authCode).trim();
      if (d.lastShareCode && !store.get('lastShareCode')) patch.lastShareCode = String(d.lastShareCode).trim();
      if (Array.isArray(d.backfillUrls)) patch.backfillUrls = [...new Set([...(store.get('backfillUrls') || []), ...d.backfillUrls])];
      store.set(patch);
      fs.renameSync(f, f + '.imported');
    } catch (e) { send('log', 'Could not import ' + f + ': ' + e.message); }
  }
}

function localDemoFiles() {
  const dir = store.get('cs2Dir') || steamConfig.findCs2Dir();
  if (!dir) return [];
  const out = [];
  for (const d of [dir, path.join(dir, 'replays')]) {
    try { for (const f of fs.readdirSync(d)) if (/\.dem$/i.test(f)) out.push(path.join(d, f)); } catch (_) {}
  }
  return out;
}

// Basic stats for ALL past matches (years back) from Steam's match history page: K / A / D, MVPs,
// HS %, score and win/loss for everyone in each match. The service keeps members' rows only.
let historySyncRunning = false;
async function syncHistoryStats() {
  if (historySyncRunning || connecting || !store.get('token') || !store.get('steamid')) return;
  historySyncRunning = true;
  try {
    const since = store.get('historyStatsAt') || 0;
    const rows = await steamWindow.getMatchHistoryStats(win, store.get('steamid'), { untilMs: since ? since - 86400000 : 0 });
    if (!rows.length) return;
    const BASE = 76561197960265728n;
    const matches = rows.map((m) => {
      const [s0, s1] = String(m.score || '').split(':').map(Number);
      const id = (String(m.link || '').match(/(\d{15,30})_\d{6,12}/) || [])[1] || String(Math.floor(m.playedAt / 1000));
      return {
        matchId: id, playedAt: m.playedAt, map: String(m.map || '').replace(/^(Premier|Competitive)\s+/i, ''),
        players: m.players.filter((p) => /^\d+$/.test(p.account)).map((p) => {
          const own = p.team === 0 ? s0 : s1, opp = p.team === 0 ? s1 : s0;
          const res = Number.isFinite(own) && Number.isFinite(opp) ? { wins: +(own > opp), losses: +(own < opp), ties: +(own === opp) } : {};
          return { steamid: (BASE + BigInt(p.account)).toString(), name: p.name,
            stats: { basic: 1, kills: p.k, assists: p.a, deaths: p.d, mvps: p.mvp, mvpRounds: (s0 + s1) || 0, headshots: Math.round(p.k * p.hsp / 100), score: p.score, ...res } };
        }),
      };
    }).filter((m) => m.players.length);
    for (let i = 0; i < matches.length; i += 8) {
      await api.uploadStatsBatch(matches.slice(i, i + 8));
      await new Promise((r) => setTimeout(r, 300));
    }
    store.set({ historyStatsAt: Math.max(since, ...rows.map((r) => r.playedAt)) });
    send('log', `Stats: added ${matches.length} past match${matches.length === 1 ? '' : 'es'} from your Steam match history.`);
  } catch (e) { send('log', 'Stats from Steam match history: ' + e.message); }
  finally { historySyncRunning = false; }
}

// Chat call-outs → automatic Scrutinize once the match's demo is scanned.
// Target: a player named in the message; otherwise whoever killed the accuser in that round (or the round before).
async function handleChatReports(m) {
  const all = store.get('chatReports') || [];
  const mapKey = (x) => String(x || '').toLowerCase().replace(/^(de|cs)_/, '');
  const when = m.playedAt || m.at;
  const mine = all.filter((r) => !r.done && (!r.map || !m.map || mapKey(r.map) === mapKey(m.map)) && r.at >= when - 100 * 60000 && r.at <= when + 15 * 60000);
  if (!mine.length) return;
  const key = m.shareCode || String(m.at);
  const byName = (n) => m.results.find((x) => x.name && x.name.toLowerCase() === String(n).toLowerCase());
  const jobs = new Map();
  for (const rep of mine) {
    rep.done = true;
    let targets = (rep.targets || []).map(byName).filter(Boolean);
    if (!targets.length) {
      const accuser = byName(rep.by);
      const kb = (accuser && accuser.killedBy) || [];
      const k = kb.filter((d) => rep.round && (d.round === rep.round || d.round === rep.round - 1)).pop() || kb.filter((d) => !rep.round || d.round <= rep.round).pop();
      const killer = k && m.results.find((x) => x.steamid === k.killer);
      if (killer) targets = [killer];
    }
    for (const t of targets) if (t.steamid !== me()) jobs.set(t.steamid, rep);
  }
  store.set({ chatReports: all });
  for (const [steamid, rep] of jobs) {
    try {
      await doScrutinize(key, steamid, { report: rep });
      send('log', `Chat report: scrutinized ${m.results.find((x) => x.steamid === steamid).name} ("${rep.text}" — ${rep.by}${rep.round ? ', round ' + rep.round : ''}).`);
    } catch (e) { send('log', 'Chat report scrutiny: ' + e.message); }
  }
}
function me() { return store.get('steamid'); }

// ---------- Scrutinize: deeper check of one player in one match; anything suspicious goes to Review.
// Every scrutiny is remembered, and done again automatically whenever the detection rules change.
const scrutinizing = new Set();
const valveId = (h) => [h.demoUrl, h.keptDemo, h.shareCode].map((x) => (String(x || '').match(/(\d{15,30})_\d{6,12}/) || [])[1]).find(Boolean) || null;
const prevDeep = (m, id) => ((m.results || []).find((x) => x.steamid === id) || {}).deep;
function findMatch(key, matchId) {
  const hist = store.get('history') || [];
  return hist.find((x) => (x.shareCode || String(x.at)) === key) || (matchId && hist.find((x) => valveId(x) === matchId)) || null;
}
async function doScrutinize(key, steamid, { flagKey = null, matchId = null, report = null } = {}) {
  const job = (matchId || key) + '|' + steamid;
  if (scrutinizing.has(job)) throw new Error('Already checking this player.');
  scrutinizing.add(job);
  try {
    const m = findMatch(key, matchId);
    if (!m) throw new Error('Match not found.');
    const mKey = m.shareCode || String(m.at);
    const fKey = flagKey || mKey;
    report = report || (prevDeep(m, String(steamid)) || {}).report || null;   // keep the chat report on re-checks                 // keep using the flag that was made the first time
    let demo = m.keptDemo && fs.existsSync(m.keptDemo) ? m.keptDemo : null;
    let downloaded = false;
    if (!demo) {
      if (!m.demoUrl) throw new Error("This match's demo is no longer on this PC.");
      demo = await watcher.download(m.demoUrl, 'scrutiny_' + mKey);
      downloaded = true;
    }
    const r = await runScan(demo, String(steamid));
    let sent = null;
    const prev = m.results.find((x) => x.steamid === r.steamid) || {};
    if (r.flagged) {
      sent = await api.submitFlag({
        shareCode: fKey, steamid: r.steamid, name: r.name, category: r.category, score: r.score, rounds: r.rounds, signals: r.signals, map: m.map,
        extra: { scannerVersion: SCANNER_VERSION, scrutinyVersion: SCRUTINY_VERSION, scrutinized: true, moments: r.moments, demoUrl: m.demoUrl,
          reported: report ? `${report.by}${report.round ? ' (round ' + report.round + ')' : ''}: "${report.text}"`.slice(0, 160) : undefined,
          score: prev.teamScore != null ? { own: prev.teamScore, opp: prev.oppScore } : null },
      });
    } else if (flagKey) {
      await api.withdrawFlag(fKey, r.steamid).catch(() => {});   // re-check under new rules came back clean
    }
    let kept = m.keptDemo;
    if (!m.local && (downloaded || r.flagged)) kept = retention.afterScan(demo, watcher.flaggedDir, r.flagged, watcher.keepCleanDays() > 0 ? watcher.cleanDir : null);
    const deep = { flagged: r.flagged, signals: r.signals, category: r.category, moments: r.moments, at: Date.now(), v: SCRUTINY_VERSION, carriedOver: sent && sent.carriedOver || null, report: report ? { by: report.by, text: report.text, round: report.round } : null };
    const hist = (store.get('history') || []).map((x) => ((x.shareCode || String(x.at)) !== mKey ? x
      : { ...x, keptDemo: kept, results: x.results.map((p) => (p.steamid === r.steamid ? { ...p, deep } : p)) }));
    store.set({ history: hist });
    // remember it, so a detection update re-checks it
    const log = (store.get('scrutinyLog') || []).filter((e) => !(e.steamid === r.steamid && (e.matchId ? e.matchId === valveId(m) : e.key === mKey)));
    log.push({ key: mKey, matchId: valveId(m), steamid: r.steamid, flagKey: fKey, v: SCRUTINY_VERSION, at: Date.now() });
    store.set({ scrutinyLog: log.slice(-300) });
    send('match', hist.find((x) => (x.shareCode || String(x.at)) === mKey));
    return deep;
  } finally { scrutinizing.delete(job); }
}

// ---------- "Missed cheater": a member says the scan missed someone. Keep the demo, check exactly the rounds they
// named, and put it in Review (with what the check found and clips of those rounds) so the squad votes.
// Every report is saved on the server: it's the list the detection rules get tested against.
const reportedDir = () => path.join(app.getPath('userData'), 'demos', 'reported');   // kept 60 days (not 14)
const MISSED_KINDS = { aim: 'Aim lock / tracking', wall: 'Knew where we were (wallhack)', react: 'Instant reactions / triggerbot', rage: 'Spinning / rage', other: 'Other' };
const missedBusy = new Set();
// rules the server learned from everyone's reports (refreshed every 30 minutes)
let missedModelCache = null;
async function learnedModel() {
  if (missedModelCache && Date.now() - missedModelCache.at < 30 * 60 * 1000) return missedModelCache.model;
  try { const model = await api.missedModel(); missedModelCache = { at: Date.now(), model }; return model; }
  catch (_) { return (missedModelCache && missedModelCache.model) || { rules: [] }; }
}
const modelSig = (m) => JSON.stringify((m && m.rules) || []);
async function doMissedReport({ key, steamid, rounds, kinds = [], note = '', matchId = null, recheck = false }) {
  const job = (matchId || key) + '|' + steamid;
  if (missedBusy.has(job)) throw new Error('Already checking this report.');
  missedBusy.add(job);
  try {
    const m = findMatch(key, matchId);
    if (!m) throw new Error('Match not found.');
    const mKey = m.shareCode || String(m.at);
    const res = (m.results || []).find((x) => x.steamid === String(steamid));
    if (!res) throw new Error('That player is not in this match.');
    const want = [...new Set((rounds || []).map(Number).filter((n) => n >= 1 && n <= 60))].sort((a, b) => a - b).slice(0, 8);
    if (!want.length) throw new Error('Add at least one round number (the scoreboard shows the round).');
    // the demo: on this PC, or downloaded again; moved where it's kept for 60 days
    let demo = m.keptDemo && fs.existsSync(m.keptDemo) ? m.keptDemo : null;
    if (!demo) {
      if (!m.demoUrl) throw new Error("This match's demo is no longer on this PC and Valve's link wasn't saved.");
      send('log', 'Missed cheater: downloading the demo again…');
      demo = await watcher.download(m.demoUrl, 'missed_' + mKey);
    }
    if (!m.local) {
      fs.mkdirSync(reportedDir(), { recursive: true });
      const dest = path.join(reportedDir(), path.basename(demo).replace(/^(scrutiny|missed)_/, ''));
      if (dest !== demo) { try { fs.renameSync(demo, dest); } catch (_) { fs.copyFileSync(demo, dest); } demo = dest; }
    }
    send('log', `Missed cheater: checking round${want.length > 1 ? 's' : ''} ${want.join(', ')} of ${res.name}…`);
    const model = await learnedModel();
    // anyone in this match with suspicion of their own isn't used as a "normal player" to compare with
    const checks = Object.fromEntries((m.checks || []).map((c) => [c.steamid, c]));
    const exclude = (m.results || []).filter((p) => p.steamid !== String(steamid) && (p.flagged || (p.deep && p.deep.flagged) || p.missed
      || (checks[p.steamid] && ['rejected', 'limited'].includes(checks[p.steamid].tier)))).map((p) => p.steamid);
    const r = await runRoundCheck(demo, String(steamid), want, model.rules || [], exclude);
    const why = (r.nearMiss || []).map((x) => `${x.label}: best was ${x.best} — ${x.stoppedBy.join(', ')}`);
    const stood = (r.standOut || []).map((x) => x.text && `${x.f}: ${x.text}`);
    const me = store.get('name') || 'A member';
    const wanted = kinds.filter((k) => MISSED_KINDS[k]);
    const cat = r.category || (wanted.includes('wall') && !wanted.includes('aim') ? 'Wallhack' : 'Aimbot');
    const reportText = `${me} reported a missed cheater — round${want.length > 1 ? 's' : ''} ${want.join(', ')}${wanted.length ? ': ' + wanted.map((k) => MISSED_KINDS[k]).join(', ') : ''}${note ? ` — "${String(note).slice(0, 80)}"` : ''}`;
    const sent = await api.submitFlag({
      shareCode: mKey, steamid: r.steamid, name: res.name, category: cat, score: r.flagged ? r.score : 20, rounds: want,
      signals: r.flagged ? r.signals : [{ type: wanted.includes('wall') ? 'wallhack' : 'aimbot', name: 'Reported by a member (the automatic check found nothing conclusive)', value: `rounds ${want.join(', ')}`, extreme: false }],
      map: m.map,
      extra: { scannerVersion: SCANNER_VERSION, scrutinyVersion: SCRUTINY_VERSION, scrutinized: true, moments: r.moments, demoUrl: m.demoUrl,
        missed: { by: me, rounds: want, kinds: wanted, note: String(note || '').slice(0, 200), found: r.flagged, v: ROUNDCHECK_VERSION, why, stood },
        reported: reportText.slice(0, 160), score: res.teamScore != null ? { own: res.teamScore, opp: res.oppScore } : null },
    });
    await api.reportMissed({ shareCode: mKey, steamid: r.steamid, name: res.name, map: m.map, rounds: want, kinds: wanted, note: String(note || '').slice(0, 200), demoUrl: m.demoUrl,
      result: { flagged: r.flagged, signals: r.signals, v: ROUNDCHECK_VERSION, profile: r.profile, baseline: r.baseline, nearMiss: r.nearMiss, standOut: r.standOut,
        perRound: r.perRound.map((x) => ({ round: x.round, hidden: x.hidden.length, locks: x.locks.length, kills: x.kills.length, snaps: x.kills.filter((k) => k.snap).length, fast: x.kills.filter((k) => k.fastReact).length, longest: x.longest })) } }).catch((e) => send('log', 'Missed cheater: could not save the report on the server (' + e.message + ')'));
    const missed = { rounds: want, kinds: wanted, note: String(note || ''), at: Date.now(), v: ROUNDCHECK_VERSION, flagged: r.flagged, signals: r.signals, moments: r.moments, carriedOver: sent && sent.carriedOver || null,
      why, stood, nearMiss: r.nearMiss, standOut: r.standOut, model: modelSig(model),
      perRound: r.perRound.map((x) => ({ round: x.round, hidden: x.hidden, locks: x.locks, kills: x.kills })) };
    const hist = (store.get('history') || []).map((x) => ((x.shareCode || String(x.at)) !== mKey ? x
      : { ...x, keptDemo: m.local ? x.keptDemo : demo, results: x.results.map((p) => (p.steamid === r.steamid ? { ...p, missed } : p)) }));
    store.set({ history: hist });
    if (!recheck) {   // remembered, so a change to the round check re-checks it
      const log = (store.get('missedLog') || []).filter((e) => !(e.steamid === r.steamid && e.key === mKey));
      log.push({ key: mKey, matchId: valveId(m), steamid: r.steamid, rounds: want, kinds: wanted, note: String(note || ''), v: ROUNDCHECK_VERSION, model: modelSig(model) });
      store.set({ missedLog: log.slice(-200) });
    } else {
      store.set({ missedLog: (store.get('missedLog') || []).map((e) => (e.steamid === r.steamid && e.key === mKey ? { ...e, v: ROUNDCHECK_VERSION, model: modelSig(model) } : e)) });
    }
    send('match', hist.find((x) => (x.shareCode || String(x.at)) === mKey));
    return missed;
  } finally { missedBusy.delete(job); }
}
async function recheckMissed() {
  missedModelCache = null;
  const sig = modelSig(await learnedModel());
  for (const e of [...(store.get('missedLog') || [])]) {
    const m = findMatch(e.key, e.matchId), p = m && (m.results || []).find((x) => x.steamid === e.steamid);
    if (!m) continue;
    if (e.v === ROUNDCHECK_VERSION && e.model === sig && p && p.missed) continue;   // up to date (new learned rules or a re-scan: redo)
    try { await doMissedReport({ ...e, recheck: true }); } catch (_) { /* demo gone: nothing to redo */ }
  }
  try { const dir = reportedDir(); if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f); if (fs.statSync(p).mtimeMs < Date.now() - 60 * 86400000) fs.unlinkSync(p); } } catch (_) {}
}

// After a detection update (or a re-scan that replaced the match), scrutinize everything that was scrutinized before.
let rescrutinyRunning = false;
async function rescrutinize() {
  if (rescrutinyRunning || !watcher || !store.get('token')) return;
  rescrutinyRunning = true;
  let done = 0;
  try {
    if (!store.get('scrutinyLogSeeded')) {   // players scrutinized before this was remembered
      const log = store.get('scrutinyLog') || [];
      for (const m of store.get('history') || []) for (const r of m.results || []) {
        if (r.deep && !log.some((e) => e.steamid === r.steamid && e.key === (m.shareCode || String(m.at)))) log.push({ key: m.shareCode || String(m.at), matchId: valveId(m), steamid: r.steamid, flagKey: m.shareCode || String(m.at), v: 1, at: r.deep.at || Date.now() });
      }
      store.set({ scrutinyLog: log, scrutinyLogSeeded: true });
    }
    for (const e of [...(store.get('scrutinyLog') || [])]) {
      const m = findMatch(e.key, e.matchId);
      if (!m) continue;
      const r = m.results.find((x) => x.steamid === e.steamid);
      if (e.v === SCRUTINY_VERSION && r && r.deep && r.deep.v === SCRUTINY_VERSION) continue;   // up to date
      if (!(m.keptDemo && fs.existsSync(m.keptDemo)) && !m.demoUrl) continue;                      // demo gone
      while (watcher.busy) await new Promise((res) => setTimeout(res, 10000));
      try { await doScrutinize(e.key, e.steamid, { flagKey: e.flagKey, matchId: e.matchId }); done++; }
      catch (err) { if (/no longer|404|410/.test(err.message)) { /* Valve deleted it: nothing to redo */ } }
    }
  } finally {
    rescrutinyRunning = false;
    if (done) send('log', `Re-checked ${done} scrutinized player${done === 1 ? '' : 's'} with the latest detection rules.`);
  }
}

// Fun stats for matches scanned before the Stats tab existed: use demos still on this PC, or
// download ones Valve still has (about 5 days). Runs once per match, quietly, between other scans.
let statsFillRunning = false;
async function backfillStats() {
  if (statsFillRunning || !watcher || !store.get('token')) return;
  statsFillRunning = true;
  try {
    // award rules changed: recalculate saved matches (no download needed) and share the new awards
    const { AWARDS_VERSION } = require('./lib/matchWatcher');
    const hist0 = store.get('history') || [];
    const redo = hist0.filter((m) => m.statsV && m.awardsV !== AWARDS_VERSION && (m.results || []).some((r) => r.stats));
    for (const m of redo) { watcher.addAwards(m); watcher.shareStats(m); }
    if (redo.length) { store.set({ history: hist0 }); send('match', redo[0]); }

    const { STATS_VERSION } = require('./lib/matchWatcher');
    const todo = (store.get('history') || []).filter((m) => (m.statsV || 0) < STATS_VERSION && m.statsTried !== STATS_VERSION && m.results && m.results.length
      && ((m.keptDemo && fs.existsSync(m.keptDemo)) || (m.demoUrl && Date.now() - (m.playedAt || m.at) < 5 * 86400000)));
    for (const item of todo) {
      while (watcher.busy) await new Promise((r) => setTimeout(r, 5000));
      watcher.busy = true;
      let demo = item.keptDemo && fs.existsSync(item.keptDemo) ? item.keptDemo : null, temp = false;
      try {
        if (!demo) { demo = await watcher.download(item.demoUrl, 'stats_' + item.shareCode); temp = true; }
        const stats = await runScan(demo, null, true);
        const key = item.shareCode || String(item.at);
        const hist = store.get('history') || [];
        const m = hist.find((x) => (x.shareCode || String(x.at)) === key);
        if (m) {
          const got = stats.stats || stats;   // { stats, highlights } (older builds: just stats)
          for (const r of m.results) if (got[r.steamid]) { r.stats = got[r.steamid]; r.highlights = (stats.highlights || {})[r.steamid] || []; }
          watcher.addAwards(m);
          store.set({ history: hist });
          watcher.shareStats(m);
          send('match', m);
        }
      } catch (e) {
        const hist = store.get('history') || [];
        const m = hist.find((x) => x.shareCode === item.shareCode && x.at === item.at);
        if (m) { m.statsTried = require('./lib/matchWatcher').STATS_VERSION; store.set({ history: hist }); }
      } finally {
        if (temp && demo) { try { fs.unlinkSync(demo); } catch (_) {} }
        watcher.busy = false;
      }
    }
  } finally { statsFillRunning = false; }
}

let backfillRunning = false;
let backfillStatus = null;
function startBackfill() {
  if (backfillRunning || !store.get('token') || !watcher) return;
  const items = [];
  const keptIds = new Set();
  // after a scanner update, scan all older matches again with the new version
  if (store.get('backfillVersion') !== SCANNER_VERSION) {
    // scanner update: replace undecided flags from the old version, and re-scan every match we still can
    // (decisions people already made carry over automatically on the server)
    api.supersede(SCANNER_VERSION).catch((e) => send('log', 'Could not refresh old flags: ' + e.message));
    const fromHistory = (store.get('history') || []).map((h) => h.demoUrl).filter(Boolean);
    store.set({ backfillDone: [], backfillVersion: SCANNER_VERSION, backfillUrls: [...new Set([...(store.get('backfillUrls') || []), ...fromHistory])] });
  }
  // ...and re-check demos the old version flagged that aren't in that list (keeps or deletes them)
  if (store.get('scannerVersion') !== SCANNER_VERSION) {
    const hist = store.get('history') || [];
    const prevFor = (p) => { const k = matchId.matchKey(p); return hist.find((h) => h.keptDemo === p) || (k && hist.find((h) => matchId.entryKey(h) === k)) || {}; };
    const urlFor = (p) => prevFor(p).demoUrl || null;
    try {
      // demos still on this PC (flagged or kept clean) are re-scanned locally instead of downloaded again.
      // The same match can be saved twice (by share code and by link): scan it once.
      const seenKeys = new Set();
      for (const dir of [watcher.flaggedDir, watcher.cleanDir, reportedDir()]) {
        if (!fs.existsSync(dir)) continue;
        const files = fs.readdirSync(dir).filter((f) => /\.dem$/i.test(f)).sort((a, b) => (/^CSGO-/.test(a) ? 1 : 0) - (/^CSGO-/.test(b) ? 1 : 0));
        for (const f of files) {
          const p = path.join(dir, f);
          const id = (f.match(/(\d+_\d+)/) || [])[1];
          if (id) keptIds.add(id);
          const k = matchId.matchKey(f);
          if (k && seenKeys.has(k)) continue;
          if (k) seenKeys.add(k);
          items.push({ type: 'kept', path: p, demoUrl: urlFor(p), playedAt: prevFor(p).playedAt || null });
        }
      }
    } catch (_) {}
    store.set({ scannerVersion: SCANNER_VERSION });   // keep history: re-scanned matches replace their old entry, older ones stay as they were
  }
  items.push(
    ...(store.get('backfillUrls') || []).filter((url) => ![...keptIds].some((id) => url.includes(id))).map((url) => ({ type: 'url', url })),
    ...localDemoFiles().map((p) => ({ type: 'file', path: p })),
  );
  if (!items.length) return;
  // newest matches first (Valve match ids grow over time); own demo files by date
  const idOf = (it) => { const m = String(it.url || it.path || '').match(/(\d{15,})_\d+/); return m ? BigInt(m[1]) : null; };
  const timeOf = (it) => { try { return fs.statSync(it.path).mtimeMs; } catch (_) { return 0; } };
  items.sort((a, b) => {
    const ia = idOf(a), ib = idOf(b);
    if (ia != null && ib != null) return ia > ib ? -1 : ia < ib ? 1 : 0;
    if (ia != null) return -1;
    if (ib != null) return 1;
    return timeOf(b) - timeOf(a);
  });
  backfillRunning = true;
  watcher.backfill(items).catch((e) => send('log', e.message)).finally(() => { backfillRunning = false; rescrutinize().finally(() => recheckMissed()); });
}

// Reads the match-history codes and older-match links through the built-in Steam window.
let connecting = null;
function connectMatchHistory() {
  if (connecting) return connecting;
  connecting = (async () => {
    send('steamSetup', { step: 'codes', msg: 'Getting your match-history codes from Steam…' });
    const { authCode, shareCode } = await steamWindow.getMatchCodes(win);
    if (!authCode) throw new Error('Could not get the Authentication Code from Steam. Use "Do it myself" below.');
    const patch = { authCode };
    if (shareCode && !store.get('lastShareCode')) patch.lastShareCode = shareCode;
    store.set(patch);
    startServices();
    send('steamSetup', { step: 'older', msg: 'Finding your older matches…' });
    try {
      const urls = await steamWindow.getOlderMatchLinks(win, store.get('steamid'));
      store.set({ backfillUrls: [...new Set([...(store.get('backfillUrls') || []), ...urls])] });
      send('steamSetup', { step: 'done', msg: `Connected. Found ${urls.length} older match${urls.length === 1 ? '' : 'es'} to scan.` });
    } catch (e) {
      send('steamSetup', { step: 'done', msg: 'Connected. (Older matches could not be read: ' + e.message + ')' });
    }
    setTimeout(startBackfill, 3000);
    setTimeout(syncHistoryStats, 10000);
    return { authCode: !!authCode, shareCode: !!(shareCode || store.get('lastShareCode')) };
  })().finally(() => { connecting = null; });
  return connecting;
}

// ---------- "Watch in CS2": opens the demo at the right moment, spectating the flagged player
function watchDir() {
  const cs2 = store.get('cs2Dir') || steamConfig.findCs2Dir();
  return cs2 ? path.join(cs2, 'cheaterflag') : null;
}
// clear the Lobby as soon as CS2 is closed (also when the app was started after the game had closed)
let cs2WasRunning = null;
setInterval(() => {
  require('child_process').execFile('tasklist', ['/FI', 'IMAGENAME eq cs2.exe', '/NH'], { encoding: 'utf8', windowsHide: true }, (err, out) => {
    const running = !err && /cs2\.exe/i.test(String(out || ''));
    if (!running && lobby) {
      const had = lobbyState.players.length || lobbyState.names.length || lobbyState.map;
      if (lobby.gameClosed() === false && had) {   // nothing in the scanner but the screen still shows a list
        Object.assign(lobbyState, { players: [], checks: {}, names: [], nameHits: {}, live: null, lastStatus: null, map: null, reports: [] });
        send('lobby', lobbyState); refreshSquad();
      }
    }
    lobbyState.gameRunning = running;
    // Undo has run (CS2 saved the player's own settings again when it closed): stop loading anything at start-up
    if (!running && cs2WasRunning === true && store.get('gameSettingsRestore')) {
      try { tabStatus.writeSettings(store.get('cs2Dir') || steamConfig.findCs2Dir(), null); store.set({ gameSettingsRestore: false }); } catch (_) {}
    }
    // CS2 just started (not already running when CheaterFlag opened): bring the window up on the Lobby tab
    if (running && cs2WasRunning === false && store.get('openOnCs2') !== false) {
      createWindow();
      const go = () => setTimeout(() => send('goto', 'lobby'), 1500);   // after the page's own start-up tab choice
      if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go); else send('goto', 'lobby');
    }
    if (running !== cs2WasRunning) { cs2WasRunning = running; send('lobby', lobbyState); }
  });
}, 15000);
function isCs2Running() {
  try { return /cs2\.exe/i.test(require('child_process').execFileSync('tasklist', ['/FI', 'IMAGENAME eq cs2.exe', '/NH'], { encoding: 'utf8', windowsHide: true })); }
  catch (_) { return false; }
}
// ---------- demo files the user picked or downloaded (FACEIT gives .dem.zst / .dem.gz): unpack, then scan, one at a time
let fileScans = Promise.resolve();
function scanDemoFile(file) {
  const run = fileScans.then(async () => {
    const dem = await demoFile.unpack(file, path.join(app.getPath('userData'), 'demos', 'faceit'));
    send('log', `Scanning ${path.basename(file)}…`);
    return watcher.scanFile(dem);
  });
  fileScans = run.catch(() => {});
  return run;
}
// FACEIT demos downloaded in the browser: picked up from the Downloads folder automatically
function watchDownloads() {
  let dir; try { dir = app.getPath('downloads'); } catch (_) { return; }
  if (!dir || !fs.existsSync(dir)) return;
  const done = new Set(store.get('pickedDownloads') || []);
  const pending = new Map();
  const pick = (name) => {
    if (store.get('faceitDownloads') === false || !demoFile.isDemoFile(name) || done.has(name)) return;
    clearTimeout(pending.get(name));
    pending.set(name, setTimeout(async () => {   // wait until the browser has finished writing it
      pending.delete(name);
      const f = path.join(dir, name);
      let a; try { a = fs.statSync(f); } catch (_) { return; }
      if (Date.now() - a.mtimeMs > 3 * 86400000) return;               // only recent downloads
      await sleep(2000);
      let b; try { b = fs.statSync(f); } catch (_) { return; }
      if (b.size !== a.size || !b.size) return pick(name);
      done.add(name); store.set({ pickedDownloads: [...done].slice(-200) });
      send('log', `Found ${name} in Downloads — adding it to My matches.`);
      scanDemoFile(f).catch((e) => send('log', `${name}: ${e.message}`));
    }, 3000));
  };
  try { for (const n of fs.readdirSync(dir)) pick(n); } catch (_) {}
  try { fs.watch(dir, (_ev, name) => name && pick(String(name))); } catch (_) {}
}

/** The demo for a moment: already on this PC, or downloaded from Valve (and kept with the flagged demos). */
// one download per match at a time: the 2D replay and Watch in CS2 asking together used to write the same file twice
// at once and leave a damaged demo (CS2 then ended it part-way through)
const demoFetches = new Map();
function demoFileFor(opts, say = (m) => send('watch', m)) {
  if (opts.demoPath && fs.existsSync(opts.demoPath)) return Promise.resolve(opts.demoPath);
  const id = matchId.matchKey(opts.demoUrl, opts.key) || opts.key || opts.demoUrl || '';
  if (id && demoFetches.has(id)) { say('Already getting this demo — one moment…'); return demoFetches.get(id); }
  const p = fetchDemoFile(opts, say).finally(() => demoFetches.delete(id));
  if (id) demoFetches.set(id, p);
  return p;
}
async function fetchDemoFile({ demoPath, demoUrl, key }, say) {
  // already on this PC? (saved under the share code or under Valve's match number)
  const want = matchId.matchKey(demoUrl, key);
  for (const dir of [watcher.flaggedDir, watcher.cleanDir]) {
    if (!dir || !fs.existsSync(dir)) continue;
    for (const name of [key, String(key || '').replace(/^\w+:/, '')].filter(Boolean)) { const g = path.join(dir, name + '.dem'); if (fs.existsSync(g)) return g; }
    if (want) { const hit = fs.readdirSync(dir).find((f) => /\.dem$/i.test(f) && matchId.matchKey(f) === want); if (hit) return path.join(dir, hit); }
  }
  if (!demoUrl) {   // no link saved: if we know the share code, the demo bot can look it up again
    const code = (String(key || '').match(/CSGO(-[A-Za-z0-9]{5}){5}/) || [])[0];
    if (code) {
      say('Asking the demo bot for this match (up to a minute)…');
      const { id } = await api.requestDemo(code);
      for (let i = 0; i < 24; i++) { const j = await api.demoJob(id); if (j.status === 'done' && j.url) { demoUrl = j.url; break; } if (j.status !== 'pending') break; await sleep(5000); }
    }
  }
  if (!demoUrl) throw new Error('No demo for this match: it isn\'t on this PC and no replay link was saved with it. The member who flagged it can watch it from their My matches.');
  say('Downloading the demo (about a minute)…');
  let src = await watcher.download(demoUrl, key || 'demo');
  fs.mkdirSync(watcher.flaggedDir, { recursive: true });
  const kept = path.join(watcher.flaggedDir, path.basename(src));
  fs.renameSync(src, kept);
  return kept;
}

// ---------- in-app 2D replay of a moment (no CS2 needed)
const replayBg = new Map();   // demo path -> map outline + bomb sites (the slow part, built once per demo)
async function replayMoment(opts) {
  const say = (m) => send('replay', m);
  const demo = await demoFileFor(opts, say);
  let bg = replayBg.get(demo);
  const cacheFile = path.join(app.getPath('userData'), 'replays', path.basename(demo, '.dem') + '.bg.json');
  if (!bg) try { bg = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch (_) {}
  say(bg ? 'Loading the moment…' : 'Reading the demo (first time for this match takes a few seconds)…');
  const out = await runReplay(demo, { tick: Number(opts.tick) || 0, focus: opts.steamid ? String(opts.steamid) : null, bg: bg || null, toRoundEnd: !!opts.toRoundEnd });
  if (!bg) { try { fs.mkdirSync(path.dirname(cacheFile), { recursive: true }); fs.writeFileSync(cacheFile, JSON.stringify(out.bg)); } catch (_) {} }
  replayBg.set(demo, out.bg);
  if (replayBg.size > 6) replayBg.delete(replayBg.keys().next().value);
  return out.replay;
}

let clearTimer = null;
/** Empty the one-shot watch file once CS2 has been running a while (or after 4 minutes if it never started). */
function clearQueuedDemoWhenStarted(cs2) {
  clearInterval(clearTimer);
  const started = Date.now(); let runningSince = null;
  clearTimer = setInterval(() => {
    if (isCs2Running()) runningSince = runningSince || Date.now(); 
    if ((runningSince && Date.now() - runningSince > 60000) || Date.now() - started > 240000) {
      clearInterval(clearTimer); clearTimer = null;
      try { tabStatus.queueDemo(cs2, null); } catch (_) {}
    }
  }, 5000);
}

// ---------- ping to Valve's server regions (team balancer: fair server, bad connections spread evenly)
let pingRunning = false;
async function measurePings(force = false) {
  if (pingRunning || !store.get('token') || !api) return null;
  if (!force && isCs2Running()) return null;          // never while playing
  pingRunning = true;
  try {
    const list = await ping.relayList();
    const pops = await ping.measureAll(list);
    const names = Object.fromEntries(Object.entries(list).map(([k, v]) => [k, v.name]));
    store.set({ pings: { at: Date.now(), pops, names } });
    await api.uploadPings({ pops, names });
    return { pops, names };
  } catch (e) { send('log', 'Ping check: ' + e.message); return null; }
  finally { pingRunning = false; }
}

// ---------- smoke clips: one clip per smoke, cut from each lineup video's chapters (YouTube start/end)
async function smokeClips(map) {
  const k = Lineups.key(map), m = Lineups.MAPS[k];
  if (!m) return [];
  const out = [];
  for (const v of m.videos) {
    const cl = await chapters.videoClips(v.id, store, k);
    if (cl.length) out.push(...cl.map((c) => ({ ...c, video: v.title })));
    else out.push({ id: v.id, start: 0, end: null, title: v.title, area: 'Full video', video: v.title, full: true });   // no chapters: whole (short) video
  }
  return out;
}

let overlayWin = null, overlayTimer = null;
async function openTimeoutOverlay(map, maxSecs = 90) {
  if (store.get('timeoutSmokes') === false || !map) return;
  const m = Lineups.forMap(map); if (!m) return;
  const clips = (await smokeClips(map)).filter((c) => !c.full).slice(0, 30);
  if (!clips.length) return;
  closeTimeoutOverlay();
  const { screen } = require('electron');
  const wa = screen.getPrimaryDisplay().workArea, w = 640, h = 390;
  overlayWin = new BrowserWindow({ width: w, height: h, x: wa.x + wa.width - w - 20, y: wa.y + 20, frame: false, alwaysOnTop: true, focusable: false,
    skipTaskbar: true, resizable: true, backgroundColor: '#0f1115', title: 'Smokes', webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');           // above a borderless-fullscreen game
  overlayWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  overlayWin.loadFile(path.join(__dirname, 'renderer', 'overlay.html'), { query: { d: JSON.stringify({ map: m.name, clips }) } });
  overlayWin.once('ready-to-show', () => overlayWin && overlayWin.showInactive());   // never takes focus from CS2
  overlayWin.on('closed', () => { overlayWin = null; });
  clearTimeout(overlayTimer); overlayTimer = setTimeout(closeTimeoutOverlay, maxSecs * 1000);   // safety: timeouts last 30 s, pauses can be longer
}
function closeTimeoutOverlay() { clearTimeout(overlayTimer); if (overlayWin && !overlayWin.isDestroyed()) overlayWin.close(); overlayWin = null; }

let watching = false;
async function watchDemo({ demoPath, demoUrl, key, tick, steamid }) {
  if (watching) throw new Error('Already opening a demo — give it a few seconds.');
  watching = true;
  try {
    const dir = watchDir();
    if (!dir) throw new Error('Could not find your CS2 folder.');
    const src = await demoFileFor({ demoPath, demoUrl, key });
    fs.mkdirSync(dir, { recursive: true });
    const name = path.basename(src, '.dem').replace(/[^A-Za-z0-9_-]/g, '');
    const dest = path.join(dir, name + '.dem');
    // copy again when the app's demo is newer or a different size (an older copy may be damaged); copy to a
    // temporary name first so CS2 never sees a half-written file
    const ss = fs.statSync(src), ds = fs.existsSync(dest) ? fs.statSync(dest) : null;
    if (!ds || ds.size !== ss.size || ds.mtimeMs < ss.mtimeMs) {
      send('watch', 'Preparing the demo…');
      const tmp = dest + '.part';
      fs.copyFileSync(src, tmp);
      fs.renameSync(tmp, dest);
    }
    // CS2 no longer accepts commands from outside the game (netcon is gone), so: start CS2 straight into the demo
    // with a launch command, and put the "jump to the moment" command on the clipboard to paste in the console.
    const play = `playdemo cheaterflag/${name}`;
    // start ~10 s before the action (moment ticks already sit ~3 s early), watching the suspect — CS2 resets the
    // camera when it skips, so the view is set before and after the skip, and offered again as its own command
    const at = Math.max(0, Math.floor(tick || 0) - 64 * 7);
    const view = steamid ? `spec_player_by_accountid ${(BigInt(steamid) - STEAM64_BASE).toString()}` : null;
    const jumpCmd = [view, `demo_gototick ${at}`, view].filter(Boolean).join('; ');
    if (!isCs2Running()) {
      // CS2 runs cheaterflag.cfg at start-up (launch option + autoexec): queue the demo there and start CS2 normally.
      // Steam can silently hold or block launches that carry extra commands, so no command-line arguments are used.
      const cs2 = store.get('cs2Dir') || steamConfig.findCs2Dir();
      tabStatus.apply(cs2, store.get('tabStatus') === true, false);
      tabStatus.queueDemo(cs2, name);
      clearQueuedDemoWhenStarted(cs2);
      shell.openExternal('steam://run/730');
      clipboard.writeText(jumpCmd);
      send('watch', 'Starting CS2 — it opens the demo by itself (about a minute). Then press ~ (console), Ctrl+V, Enter to jump to the moment.');
      return { ok: true, launched: true, play, jump: jumpCmd, view };
    }
    clipboard.writeText(play);
    send('watch', 'CS2 is open: press ~ (console), Ctrl+V, Enter to load the demo. Once it\'s playing, click "Copy jump" below and paste the same way.');
    return { ok: true, running: true, play, jump: jumpCmd, view };
  } finally { watching = false; }
}

// ---------- automatic updates: check at start and every hour; install as soon as it's downloaded,
// unless a match is being played (then right after it ends). The app restarts itself in the background.
let updateStatus = '';
let updateReady = null;   // version downloaded and waiting to install
let installNow = null;
function setupAutoUpdate() {
  if (!app.isPackaged) return;
  let au;
  try { au = require('electron-updater').autoUpdater; } catch (_) { return; }
  au.autoDownload = true;
  au.autoInstallOnAppQuit = true;
  let ready = false;
  const install = () => {
    if (!ready || (gsi && gsi.quietTime())) return;
    app.isQuitting = true;
    au.quitAndInstall(true, true);   // silent install, then reopen
  };
  const status = (text) => { updateStatus = text; send('update', text); };
  au.on('checking-for-update', () => status('Checking for updates…'));
  au.on('update-not-available', () => status('Up to date.'));
  au.on('update-available', (i) => status(`Downloading version ${i.version}…`));
  au.on('download-progress', (p) => status(`Downloading update… ${Math.round(p.percent)}%`));
  installNow = () => { app.isQuitting = true; au.quitAndInstall(true, true); };
  au.on('update-downloaded', (i) => { ready = true; updateReady = i.version; send('updateReady', i.version); status(`Version ${i.version} downloaded — installing${gsi && gsi.quietTime() ? ' after your match' : ''}.`); install(); });
  au.on('error', (e) => status('Update problem: ' + (e && e.message ? e.message.split('\n')[0] : e) + ' — you can always install the latest version from the download link.'));
  if (gsi) gsi.on('change', (next) => { if (!next.inMatch) install(); });
  const check = () => au.checkForUpdates().catch(() => {});
  check();
  setInterval(check, 60 * 60 * 1000);
}

// ---------- IPC
function registerIpc() {
  const h = (name, fn) => ipcMain.handle(name, async (_e, ...a) => {
    try { return { ok: true, data: await fn(...a) }; } catch (e) { return { ok: false, error: e.message }; }
  });
  h('state', async () => ({ settings: { ...store.all(), token: undefined, history: undefined }, signedIn: !!store.get('token'), lobby: lobbyState, history: store.get('history') || [], version: app.getVersion() }));
  h('signIn', async () => {
    const params = await steamWindow.openIdSignIn(win);
    const r = await api.signIn(params);
    store.set({ token: r.token, steamid: r.member.steamid, name: r.member.name });
    autoConfigure();
    startServices();
    connectMatchHistory().catch((e) => send('log', e.message)); // same Steam session: usually no second sign-in
    return r.member;
  });
  h('prefs', async () => ({ openAtLogin: store.get('openAtLogin') !== false, openOnCs2: store.get('openOnCs2') !== false, timeoutSmokes: store.get('timeoutSmokes') !== false, pauseSmokes: store.get('pauseSmokes') !== false, faceitDownloads: store.get('faceitDownloads') !== false, notifications: store.get('notifications') !== false,
    keepCleanDays: store.get('keepCleanDays') == null ? 7 : Number(store.get('keepCleanDays')), tabStatus: store.get('tabStatus') === true }));
  h('demoUsage', async () => watcher ? retention.usage([watcher.cleanDir, watcher.flaggedDir]) : { bytes: 0, count: 0 });
  h('openDemos', async () => { if (watcher) { fs.mkdirSync(watcher.demoDir, { recursive: true }); shell.openPath(watcher.demoDir); } });
  h('setPrefs', async (p) => {
    const patch = {};
    if (typeof p.openOnCs2 === 'boolean') patch.openOnCs2 = p.openOnCs2;
    if (typeof p.timeoutSmokes === 'boolean') patch.timeoutSmokes = p.timeoutSmokes;
    if (typeof p.pauseSmokes === 'boolean') patch.pauseSmokes = p.pauseSmokes;
    if (typeof p.faceitDownloads === 'boolean') patch.faceitDownloads = p.faceitDownloads;
    if (typeof p.openAtLogin === 'boolean') { patch.openAtLogin = p.openAtLogin; if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: p.openAtLogin, args: ['--hidden'] }); }
    if (typeof p.notifications === 'boolean') patch.notifications = p.notifications;
    if ([0, 3, 7, 14].includes(Number(p.keepCleanDays))) patch.keepCleanDays = Number(p.keepCleanDays);
    if (typeof p.tabStatus === 'boolean') {
      const was = store.get('tabStatus') === true;
      patch.tabStatus = p.tabStatus;
      try { tabStatus.apply(store.get('cs2Dir') || steamConfig.findCs2Dir(), p.tabStatus, was); } catch (e) { throw new Error("Couldn't write CS2's config: " + e.message); }
    }
    store.set(patch); return true;
  });
  h('updateStatus', async () => updateStatus);
  h('updateReady', async () => updateReady);
  h('installUpdate', async () => { if (!installNow || !updateReady) throw new Error('No update is waiting.'); installNow(); return true; });
  h('checkUpdates', async () => { try { await require('electron-updater').autoUpdater.checkForUpdates(); } catch (e) { return e.message; } return true; });
  h('gameState', async () => (gsi ? gsi.state : null));
  h('autoStatus', async () => ({ backfill: backfillStatus, lastCheck: store.get('lastMatchCheck') || null, connected: !!(store.get('authCode') && store.get('lastShareCode')) }));
  h('signOut', async () => { store.set({ token: null }); await steamWindow.signOutOfSteamWindow(); return true; });
  h('connectMatchHistory', () => connectMatchHistory());
  h('me', () => api.me());
  h('saveSettings', async (patch) => {
    const allowed = ['workerUrl', 'authCode', 'lastShareCode', 'cs2Dir', 'netconPort'];
    const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => allowed.includes(k)).map(([k, v]) => [k, String(v || '').trim()]));
    store.set(clean); startServices(); return true;
  });
  h('check', (ids) => api.check(ids));
  h('blacklist', () => api.blacklist());
  h('addBlacklist', (e) => api.addBlacklist(e));
  h('removeBlacklist', (id) => api.removeBlacklist(id));
  h('flags', (s) => api.flags(s));
  h('stats', (days, side) => api.stats(days, null, side === 'ct' || side === 't' ? side : null));
  h('mapStats', (map) => api.stats(0, map));
  h('faceitMatches', () => api.faceitMine());
  h('smokeClips', (map) => smokeClips(map));
  h('detectPc', () => require('./lib/pcinfo').detect(require('electron').screen));
  // Apply: back up the player's own settings (once, before the first apply), then write the suggested ones to a
  // CheaterFlag cfg that CS2 runs at every start. Undo: load that backup at the next start, then stop running anything.
  h('applyGameSettings', (text) => {
    const cs2 = store.get('cs2Dir') || steamConfig.findCs2Dir();
    if (!cs2) throw new Error('Could not find your CS2 folder.');
    tabStatus.apply(cs2, store.get('tabStatus') === true, false);   // makes sure cheaterflag.cfg runs it
    if (text) {
      let backedUp = false;
      if (!store.get('gameSettingsApplied') || !gameBackup.hasBackup(cs2)) {
        const dir = gameBackup.userCfgDir(steamConfig.steamDir(), store.get('steamid'));
        gameBackup.writeBackup(cs2, gameBackup.backupText(gameBackup.readCurrent(dir)));
        backedUp = true;
      }
      const file = tabStatus.writeSettings(cs2, text);
      store.set({ gameSettingsApplied: true, gameSettingsRestore: false });
      return { file, backup: gameBackup.backupPath(cs2), backedUp };
    }
    const backup = gameBackup.readBackup(cs2);
    const file = tabStatus.writeSettings(cs2, backup ? backup.replace(/^/, '// CheaterFlag: Undo — putting your own settings back (runs once).\n') : null);
    store.set({ gameSettingsApplied: false, gameSettingsRestore: !!backup });
    return { file, restored: !!backup };
  });
  h('showGameSettingsFile', () => {
    const cs2 = store.get('cs2Dir') || steamConfig.findCs2Dir();
    if (!cs2) throw new Error('Could not find your CS2 folder.');
    shell.showItemInFolder(path.join(cs2, 'cfg', tabStatus.SETTINGS));
  });
  h('gameSettingsStatus', () => {
    const cs2 = store.get('cs2Dir') || steamConfig.findCs2Dir();
    return { applied: !!store.get('gameSettingsApplied'), backup: !!cs2 && gameBackup.hasBackup(cs2) };
  });
  h('previewTimeoutSmokes', (map) => openTimeoutOverlay(map || 'de_mirage'));
  h('balanceData', async () => {
    const names = (lobbyState && lobbyState.names) || [];
    const [all, form, pings, presence] = await Promise.all([api.stats(0), api.stats(14), api.pings().catch(() => ({ players: {}, names: {} })),
      api.presence(names).catch(() => ({ players: [] }))]);
    return { all: all.players || [], form: form.players || [], pings, mine: store.get('pings') || null, presence: presence.players || [], lobbyNames: names };
  });
  h('measurePings', () => measurePings(true));
  h('reviewFlag', (id, action) => api.reviewFlag(id, action));
  h('members', () => api.members());
  h('setMember', (id, patch) => api.setMember(id, patch));
  h('scrutinize', (key, steamid) => doScrutinize(key, steamid));
  h('reportMissed', (o) => doMissedReport(o || {}));
  h('missedReports', async () => { const [list, model] = await Promise.all([api.missedReports(), learnedModel()]); return { reports: list.reports || [], model }; });
  h('exportMissed', async () => {   // everything reported, for tuning the detection rules by hand
    const [list, model] = await Promise.all([api.missedReports(), api.missedModel()]);
    const dir = path.join(app.getPath('userData'), 'exports'); fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'missed-reports.json');
    fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), model, reports: list.reports || [] }, null, 1));
    shell.showItemInFolder(file);
    return { file, count: (list.reports || []).length };
  });
  h('setOverride', async (id, tier, note) => {
    const r = await api.setOverride(id, tier, note);
    if (tier === 'approved') {   // update already-scanned matches too
      const hist = (store.get('history') || []).map((h) => ({ ...h, checks: (h.checks || []).map((c) => (c.steamid === id ? { ...c, tier: 'approved', reasons: [note || 'Trusted by admin'] } : c)) }));
      store.set({ history: hist });
    }
    return r;
  });
  h('checkMatches', () => watcher.tick());
  // ---------- guided setup for friends
  h('setupStatus', async () => {
    const steamid = store.get('steamid');
    let member = null;
    if (store.get('token')) { try { member = (await api.me()).member; } catch (_) {} }
    return {
      signedIn: !!member, approved: member?.status === 'approved', memberStatus: member?.status || null,
      launch: steamid ? steamConfig.launchOptionsStatus(steamid) : { found: false, ok: false },
      steamRunning: steamConfig.isSteamRunning(),
      cs2Found: !!(store.get('cs2Dir') || steamConfig.findCs2Dir()),
      codes: { auth: !!store.get('authCode'), share: !!store.get('lastShareCode') },
    };
  });
  h('applyLaunchOptions', async () => {
    const r = steamConfig.applyLaunchOptions(store.get('steamid'), { backupDir: path.join(app.getPath('userData'), 'backups') });
    if (r.ok) { const d = steamConfig.findCs2Dir(); if (d) store.set({ cs2Dir: d }); startServices(); }
    return r;
  });
  h('openCs2Properties', () => shell.openExternal('steam://gameproperties/730'));
  h('openAuthPage', () => shell.openExternal('https://help.steampowered.com/en/wizard/HelpWithGameIssue/?appid=730&issueid=128'));
  h('pasteCodes', async () => {
    const text = clipboard.readText() || '';
    const share = text.match(/CSGO(-[A-Za-z0-9]{5}){5}/);
    // Whole-page copies work: prefer the first "Authentication Code: XXXX-XXXXX-XXXX" (the match-history one)
    const labeled = text.match(/Authentication Code:\s*([A-Za-z0-9]{4}-[A-Za-z0-9]{5}-[A-Za-z0-9]{4})\b/);
    const bare = text.replace(/CSGO(-[A-Za-z0-9]{5}){5}/g, '').match(/\b[A-Za-z0-9]{4}-[A-Za-z0-9]{5}-[A-Za-z0-9]{4}\b/);
    const auth = labeled ? [labeled[1]] : bare;
    const patch = {};
    if (auth) patch.authCode = auth[0].toUpperCase();
    if (share) patch.lastShareCode = share[0];
    if (Object.keys(patch).length) { store.set(patch); startServices(); }
    return { auth: !!auth, share: !!share };
  });
  h('watchDemo', (opts) => watchDemo(opts || {}));
  h('replayMoment', (opts) => replayMoment(opts || {}));
  h('clearAllFlags', () => api.clearAllFlags());
  h('voteFlag', (id, vote) => api.voteFlag(id, vote));
  h('voteBlacklist', (id, vote) => api.voteBlacklist(id, vote));
  h('scanShareCode', (code) => watcher.scanShareCode(String(code || '').trim()));
  h('scanFile', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a CS2 demo (FACEIT .dem.zst / .dem.gz work too)', filters: [{ name: 'CS2 demo', extensions: ['dem', 'zst', 'gz'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return null;
    return scanDemoFile(r.filePaths[0]);
  });
  h('openProfile', (id) => shell.openExternal('https://steamcommunity.com/profiles/' + id));
  h('openExternal', (u) => { if (/^https:\/\/(help\.steampowered\.com|steamcommunity\.com|www\.youtube\.com|www\.faceit\.com)\//.test(u)) shell.openExternal(u); });
  // smoke lineup videos: a small player window inside the app (YouTube only, nothing else can load in it)
  let videoWin = null;
  h('playVideo', ({ id, title } = {}) => {
    if (!/^[A-Za-z0-9_-]{11}$/.test(String(id || ''))) return false;
    const url = `https://www.youtube.com/watch?v=${id}`;
    if (!videoWin || videoWin.isDestroyed()) {
      videoWin = new BrowserWindow({ width: 1000, height: 620, title: title || 'Smoke lineups', autoHideMenuBar: true, backgroundColor: '#0f1115',
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
      const onlyYouTube = (e, u) => { if (!/^https:\/\/([a-z0-9-]+\.)*(youtube\.com|google\.com|gstatic\.com|ytimg\.com)\//.test(u)) e.preventDefault(); };
      videoWin.webContents.on('will-navigate', onlyYouTube);
      videoWin.webContents.setWindowOpenHandler(({ url: u }) => { if (/^https:\/\/www\.youtube\.com\//.test(u)) shell.openExternal(u); return { action: 'deny' }; });
    }
    videoWin.setTitle(title || 'Smoke lineups');
    videoWin.loadURL(url); videoWin.show(); videoWin.focus();
    return true;
  });
  h('copy', (t) => clipboard.writeText(String(t)));
  h('scanLobby', () => lobby.scanNow());
}

app.whenReady().then(() => {
  // in-app YouTube player (smoke lineups): YouTube won't play embeds without a Referer, which a desktop app page
  // doesn't send — add one, only for YouTube's embed player
  try {
    require('electron').session.defaultSession.webRequest.onBeforeSendHeaders(
      { urls: ['https://www.youtube-nocookie.com/*', 'https://www.youtube.com/embed/*'] },
      (d, cb) => { d.requestHeaders.Referer = 'https://cheaterflag.app/'; cb({ requestHeaders: d.requestHeaders }); });
  } catch (_) {}
  app.setAppUserModelId('com.ehbaah.cheaterflag');
  store = new Store(app.getPath('userData'), defaults);
  if (!store.get('workerUrl') && defaults.workerUrl) store.set({ workerUrl: defaults.workerUrl });
  api = new Api(() => store.get('workerUrl'), () => store.get('token'));
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: store.get('openAtLogin') !== false, args: ['--hidden'] });
  registerIpc();
  createTray();
  if (!process.argv.includes('--hidden')) createWindow();
  if (!store.get('gsiToken')) store.set({ gsiToken: require('crypto').randomBytes(12).toString('hex') });
  gsi = new GameState(store.get('gsiToken'));
  gsi.on('change', onGameState);
  gsi.on('change', (next, prev) => {   // tactical timeout: smoke clips for this map in a small pop-up
    const breakNow = (s) => !!s && (s.timeout || (s.paused && store.get('pauseSmokes') !== false));   // timeouts, and pauses if allowed
    if (breakNow(next) && !breakNow(prev)) openTimeoutOverlay(next.map, next.paused && !next.timeout ? 5 * 60 : 90).catch(() => {});
    if (!breakNow(next) && breakNow(prev)) closeTimeoutOverlay();
  });
  gsi.start();
  firstRunImport();
  autoConfigure();
  setInterval(autoConfigure, 60 * 1000); // retries until Steam is closed once
  startServices();
  setTimeout(startBackfill, 20000);
  setInterval(() => recheckMissed().catch(() => {}), 6 * 3600 * 1000);   // other members' reports change the learned rules
  setTimeout(backfillStats, 90000);
  setTimeout(refreshSquad, 15000);
  setTimeout(rescrutinize, 5 * 60000);
  setTimeout(measurePings, 2 * 60000);
  setInterval(() => { if (api && store.get('token')) api.me().catch(() => {}); }, 5 * 60000);   // heartbeat: friends see "app open"
  setInterval(measurePings, 6 * 60 * 60000);
  setInterval(rescrutinize, 60 * 60000);
  setTimeout(syncHistoryStats, 3 * 60000);
  setInterval(syncHistoryStats, 12 * 3600000);
  setTimeout(remindReports, 30000);
  setTimeout(remindVotes, 60000);
  setupAutoUpdate();
});

app.on('second-instance', createWindow);
app.on('window-all-closed', () => { /* keep running in the tray */ });
