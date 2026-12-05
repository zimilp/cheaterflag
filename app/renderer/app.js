'use strict';
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
};
const logSeen = new Map();   // the same message within 10 minutes is shown once
const log = (m) => {
  const key = String(m).replace(/\d+/g, '#'), last = logSeen.get(key);
  if (last && Date.now() - last < 10 * 60 * 1000) return;
  logSeen.set(key, Date.now());
  const l = $('#log'); l.textContent = `[${new Date().toLocaleTimeString()}] ${m}\n` + l.textContent.slice(0, 4000);
};
const tierBadge = (t) => el('span', { class: 'badge ' + (t || 'unknown') }, { approved: 'Clean', limited: 'Caution', rejected: 'Flagged' }[t] || 'Unknown');
const fail = (e) => log(e.message || e);

let me = null, state = null;

let watchActive = false;
function showWatchBar(on) { if (on !== undefined) watchActive = on; const t = document.querySelector('#tabs button.active')?.dataset.tab; $('#watchBar').classList.toggle('hidden', !(watchActive && (t === 'matches' || t === 'review'))); }
function showTab(name) {
  if (name !== 'lobby' && typeof stopSmoke === 'function') stopSmoke();   // leaving the Lobby stops a playing video
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('hidden', s.id !== 'tab-' + name));
  setTimeout(() => showWatchBar(), 0);
  ({ setup: refreshSetup, matches: () => { refreshHistory(); refreshAuto(); }, review: loadFlags, blacklist: loadBlacklist, members: loadMembers, stats: loadStats })[name]?.();
}
document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

function toSteam64(input) {
  const s = String(input).trim();
  const m = s.match(/7656119\d{10}/);
  return m ? m[0] : null;
}

// ---------- lobby
// ---------- squad plan (members you're queued / playing with)
const HOW = { you: 'you', party: 'in your party', server: 'in this match', name: 'name in this lobby' };
function renderSquad(l) {
  const card = $('#squadCard');
  const squad = l.squad || [];
  if (!squad.length) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  const mapName = (l.map || '').replace(/^(de|cs)_/, '');
  const pretty = mapName ? mapName[0].toUpperCase() + mapName.slice(1) : '';
  // use stats on this map when there's enough of it, otherwise all maps
  const rows = squad.map((p) => {
    const onMap = p.onMap && p.onMap.demo && (p.onMap.demo.rounds || 0) >= Roles.MIN_ROUNDS ? p.onMap.demo : null;
    return { steamid: p.steamid, name: p.name, how: p.how, demo: onMap || p.demo || {}, mapBased: !!onMap };
  });
  const plan = Roles.squadPlan(rows);
  $('#squadTitle').textContent = pretty ? `Squad plan · ${pretty}` : 'Squad plan';
  $('#squadNote').textContent = 'Roles from each player’s own demo stats' + (pretty ? ` (on ${pretty} when they have 20+ rounds there)` : '') + ' — hover a role for the numbers.';
  const fitText = (s, role) => {
    if (!s || !s.enough) return 'Not enough demo data yet';
    const pctOf = (v, ref) => Math.round(v * ref * 100) + '%';
    return ({ awp: `${pctOf(s.awp, 0.3)} of kills with the AWP`, entry: `takes the first fight in ${pctOf(s.entry, 0.2)} of rounds`,
      lurk: `away from the team in ${pctOf(s.lurk, 0.35)} of T rounds`, support: `utility score ${(s.support * 0.6).toFixed(2)} per round`,
      anchorA: `holds A in ${pctOf(s.anchorA, 0.5)} of CT rounds`, anchorB: `holds B in ${pctOf(s.anchorB, 0.5)} of CT rounds`,
      rotator: `plays between sites in ${pctOf(s.rotator, 0.5)} of CT rounds`, rifler: 'no stand-out T role — plays as a rifler' })[role] || '';
  };
  const tag = (role, s) => (role ? el('span', { class: 'role role-' + role, title: fitText(s, role) }, Roles.LABEL[role]) : el('span', { class: 'muted' }, '—'));
  $('#squadTable').replaceChildren(el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Player'), el('th', {}, 'T side'), el('th', {}, 'CT side'))),
    el('tbody', {}, rows.map((r) => {
      const p = plan.get(r.steamid);
      return el('tr', { class: r.how === 'you' ? 'me' : '' },
        el('td', {}, r.name, el('div', { class: 'muted small' }, HOW[r.how] + (r.mapBased ? ` · ${pretty} stats` : ' · all maps'))),
        el('td', {}, tag(p.t, p.fit)), el('td', {}, tag(p.ct, p.fit)));
    }))));
  // map: bombsites and each player's own usual CT spot for their role (from their demos on this map)
  const box = $('#squadMap');
  const mapRows = squad.map((p) => (p.onMap && p.onMap.demo) || null).filter(Boolean);
  const sites = Roles.siteCentres(mapRows);
  const dots = rows.map((r) => { const p = plan.get(r.steamid); const d = (squad.find((x) => x.steamid === r.steamid).onMap || {}).demo; const at = d && Roles.holdSpot(d, p.ct); return at && p.ct ? { ...at, name: r.name, role: p.ct } : null; }).filter(Boolean);
  if (!pretty || (!sites.A && !sites.B) || !dots.length) {
    box.replaceChildren(el('p', { class: 'muted small' }, pretty ? `The map plan appears once your squad has demos on ${pretty}.` : 'The map plan appears when the match loads.'));
    return;
  }
  const pts = [...dots, ...[sites.A, sites.B].filter(Boolean)];
  const minX = Math.min(...pts.map((p) => p.x)) - 600, maxX = Math.max(...pts.map((p) => p.x)) + 600;
  const minY = Math.min(...pts.map((p) => p.y)) - 600, maxY = Math.max(...pts.map((p) => p.y)) + 600;
  const W = 360, H = Math.round(W * (maxY - minY) / Math.max(1, maxX - minX)) || 260;
  const sx = (x) => ((x - minX) / (maxX - minX)) * W, sy = (y) => H - ((y - minY) / (maxY - minY)) * H;   // game Y points up
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${Math.min(Math.max(H, 180), 420)}`); svg.setAttribute('class', 'squadsvg');
  const add = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text) e.textContent = text; svg.append(e); return e; };
  for (const [k, c] of Object.entries(sites)) if (c) { add('circle', { cx: sx(c.x), cy: sy(c.y), r: 34, class: 'site' }); add('text', { x: sx(c.x), y: sy(c.y) + 8, class: 'sitelabel' }, k); }
  for (const d of dots) {
    add('circle', { cx: sx(d.x), cy: sy(d.y), r: 7, class: 'dot role-' + d.role });
    const right = sx(d.x) > W * 0.55;
    add('text', { x: sx(d.x) + (right ? -10 : 10), y: sy(d.y) + 4, class: 'dotlabel', 'text-anchor': right ? 'end' : 'start' }, `${d.name} · ${Roles.LABEL[d.role]}`);
  }
  box.replaceChildren(svg, el('p', { class: 'muted small' }, `CT setup on ${pretty}: where each player usually stands 20 s into a CT round, from their own demos. Sites from the same demos.`));
}

function renderLobby(l) {
  const names = l.names || [];
  const reps = l.reports || [];
  $('#lobbyReports').replaceChildren(...(reps.length ? [el('h4', {}, 'Called out in chat this match'),
    ...reps.map((r) => el('div', { class: 'muted small' }, `${r.by}${r.round ? ' (round ' + r.round + ')' : ''}: "${r.text}" → ${r.targets && r.targets.length ? r.targets.join(', ') : 'whoever killed them'} will be scrutinized automatically after the match`))] : []));
  const conf = (l.live && l.live.confirmed) || [];
  if (l.gameRunning === false) { $('#lobbyStatus').textContent = 'CS2 is closed — the player list fills in when you join a match.'; } else
  $('#lobbyStatus').textContent = (names.length ? "Reading players from CS2's console log." : 'Waiting for a match… players appear as they join.') + ((l.lastStatus && l.lastStatus.count >= 8) ? '' : ' CS2 only logs players who join after you — hold TAB once in the match to list everyone (turn on "Full lobby list" in Settings).')
    + (l.lastStatus ? ` Last player list: ${new Date(l.lastStatus.at).toLocaleTimeString()} (${l.lastStatus.count} player${l.lastStatus.count === 1 ? '' : 's'}).` : '')
    + (l.live ? (l.live.serverKnown ? ' Steam shows your game server, so blacklisted players are confirmed by SteamID.' : ' Steam isn\'t sharing your game server right now, so matches are by name + "playing CS2 now".') : '')
    + (conf.filter((b) => !names.some((n) => n.toLowerCase() === (b.name || '').toLowerCase())).length ? ' Also confirmed in your server: ' + conf.map((b) => b.name).join(', ') + '.' : '');
  const rows = $('#lobbyRows'); rows.replaceChildren();
  if (!names.length && !l.players.length) rows.append(el('tr', {}, el('td', { colspan: 3, class: 'muted' }, 'No match right now.')));
  for (const n of names) {
    const hit = (l.nameHits || {})[n.toLowerCase()];
    const badge = !hit ? el('span', { class: 'badge unknown' }, 'Not on blacklist')
      : hit.level === 'confirmed' ? el('span', { class: 'badge rejected' }, 'Blacklisted — confirmed by SteamID')
      : hit.level === 'likely' ? el('span', { class: 'badge rejected' }, 'Blacklisted — very likely')
      : el('span', { class: 'badge limited' }, 'Same name as a blacklisted player');
    rows.append(el('tr', {}, el('td', {}, n),
      el('td', {}, badge),
      el('td', { class: 'muted' }, hit ? `${hit.category}: ${hit.reason}` : ''),
      hit ? el('td', {}, el('button', { onclick: () => cf.openProfile(hit.steamid) }, 'Profile')) : null));
  }
  for (const id of l.players) {
    const c = l.checks[id];
    rows.append(el('tr', {}, el('td', {}, c?.name || id), el('td', {}, tierBadge(c?.tier)), el('td', { class: 'muted' }, c ? c.reasons.join(' · ') : 'checking…')));
  }
}

// ---------- newest match first (Valve match ids grow over time)
function matchIdOf(...texts) {
  for (const t of texts) { const m = String(t || '').match(/(\d{15,})_\d+/); if (m) return BigInt(m[1]); }
  return null;
}
function newestFirst(list, idOf, timeOf) {
  return [...list].sort((a, b) => {
    const ia = idOf(a), ib = idOf(b);
    if (ia != null && ib != null) return ia > ib ? -1 : ia < ib ? 1 : 0;
    return (timeOf(b) || 0) - (timeOf(a) || 0);
  });
}

// ---------- score lines instead of match codes
const prettyMap = (m) => (m || 'Match').replace(/^de_/, '').replace(/^\w/, (c) => c.toUpperCase());
function scoreFor(m, steamid) {
  const teams = m.teams || [];
  const own = teams.find((t) => t.players.includes(steamid)) || teams[0];
  const opp = teams.find((t) => t !== own);
  if (!own || !opp) return '';
  const res = own.score > opp.score ? 'Win' : own.score < opp.score ? 'Loss' : 'Draw';
  return `${own.score}–${opp.score} ${teams.some((t) => t.players.includes(steamid)) ? res : ''}`.trim();
}

// ---------- "Watch in CS2"
/** After opening a demo: copy buttons for the console commands (CS2 can't be sent commands from outside). */
function watchResult(r) {
  if (!r || !r.jump) return;
  const bar = $('#watchBar'); bar.querySelectorAll('.watchCopy').forEach((x) => x.remove());
  const btn = (label, text) => el('button', { class: 'watchCopy', onclick: (e) => { cf.copy(text); e.target.textContent = 'Copied ✓'; setTimeout(() => { e.target.textContent = label; }, 1500); } }, label);
  if (r.running) bar.append(btn('Copy load', r.play));
  bar.append(btn('Copy jump', r.jump));
  cs2Steps(r, btn);
}
/** A pop-up with the CS2 steps, so they can't be missed (the bar sits at the top of the page). */
function cs2Steps(r, btn) {
  CFReplay.close();
  const box = el('div', { class: 'rp-box rp-loading' },
    el('div', { class: 'rp-head' }, el('b', {}, 'Watch in CS2'), el('span', { class: 'rp-sp' }), el('button', { class: 'rp-x', onclick: () => wrap.remove() }, '✕')),
    el('div', { class: 'rp-msg' },
      r.launched
        ? el('ol', { class: 'cs2steps' },
            el('li', {}, 'CS2 is starting and opens the demo by itself (about a minute).'),
            el('li', {}, 'When the demo is playing, press ', el('b', {}, '~'), ' to open the console.'),
            el('li', {}, 'Press ', el('b', {}, 'Ctrl+V'), ' then ', el('b', {}, 'Enter'), ' — that jumps to the moment (already copied).'))
        : el('ol', { class: 'cs2steps' },
            el('li', {}, 'In CS2, press ', el('b', {}, '~'), ' for the console. ', btn('Copy load', r.play), ' then Ctrl+V, Enter.'),
            el('li', {}, 'When the demo is playing: ', btn('Copy jump', r.jump), ' then Ctrl+V, Enter in the console.')),
      el('p', { class: 'muted small' }, 'No console? CS2 Settings → Game → Enable Developer Console: Yes.'),
      r.launched ? el('p', { class: 'small' }, 'If CS2 reaches the menu without opening the demo: ~, then ', btn('Copy load', r.play), ' Ctrl+V, Enter — then ', btn('Copy jump', r.jump), ' the same way.') : null,
      r.view ? el('p', { class: 'small' }, 'Camera on the wrong player after the jump? ', btn('Copy suspect view', r.view), ' then ~, Ctrl+V, Enter.') : null));
  const wrap = el('div', { id: 'replayModal', onclick: (e) => { if (e.target === wrap) wrap.remove(); } }, box);
  document.body.append(wrap);
}
/** In-app 2D replay of a moment (falls back to the CS2 message bar on errors). */
let replayBusy = false;
function openReplay(opts, tick, steamid, title, extra = {}) {
  if (replayBusy) return; replayBusy = true;
  const say = CFReplay.loading('Opening the replay…');
  const off = (m) => say(m); replayListeners.add(off);
  cf.replayMoment({ ...opts, ...extra, tick, steamid }).then((data) => {
    CFReplay.open(data, { me: me?.steamid, title, onWatchCs2: () => { CFReplay.close(); watchInCs2(opts, tick, steamid); } });
  }).catch((e) => say('Could not open the replay: ' + (e.message || e))).finally(() => { replayBusy = false; replayListeners.delete(off); });
}
const replayListeners = new Set();
cf.on('replay', (m) => replayListeners.forEach((f) => f(m)));
function watchInCs2(opts, tick, steamid) {
  showWatchBar(true); $('#watchMsg').textContent = 'Opening CS2…';
  cf.watchDemo({ ...opts, tick, ...(steamid ? { steamid } : {}) }).then(watchResult).catch((e) => { $('#watchMsg').textContent = e.message; });
}
/** ▶ opens the in-app replay; the small CS2 button opens the same moment in the game. */
function momentButton(label, opts, tick, steamid, title, extra) {
  return el('span', { class: 'moment' },
    el('button', { onclick: () => openReplay(opts, tick, steamid, title, extra), title: 'Replay this moment here (top-down view)' }, '▶ ' + label),
    el('button', { class: 'cs2', onclick: () => watchInCs2(opts, tick, steamid), title: 'Open this moment in CS2 (first-person)' }, 'CS2'));
}
function watchButtons(moments, opts) {
  if (!moments || !moments.length) return null;   // no saved link: the app looks on this PC, then asks the demo bot
  return el('div', { class: 'row watch' }, moments.slice(0, 6).map((mo) => momentButton(`Round ${mo.round}: ${mo.what}`, opts, mo.tick, opts.steamid, `Round ${mo.round}: ${mo.what}`)));
}


// ---------- extras under each match: how you died, highlights
const isMember = (c) => !!c && (c.reasons || []).includes('CheaterFlag member');
function smurfOf(r, c) {
  if (!c || isMember(c) || !r.stats || (r.stats.rounds || 0) < 10) return null;
  const young = c.ageDays != null && c.ageDays < 365, fewHours = c.cs2Hours != null && c.cs2Hours < 300;
  if (!young && !fewHours) return null;
  const s = r.stats, adr = s.damage / s.rounds, kd = s.kills / Math.max(1, s.deaths);
  if (!(adr >= 95 || (kd >= 1.8 && s.kills >= 18))) return null;
  return `${young ? `Account ${c.ageDays} days old` : `Only ${c.cs2Hours} CS2 hours`} but played like a veteran this match (ADR ${Math.round(adr)}, K/D ${kd.toFixed(2)}). Smurfing isn't cheating — this is just a heads-up.`;
}
function matchExtras(m, key, checks) {
  const out = [];
  const opts = { demoPath: m.keptDemo, demoUrl: m.demoUrl, key: m.shareCode };
  const mine = m.results.find((r) => r.steamid === me?.steamid);
  if (mine && mine.deathsTotal) {
    const odd = mine.oddDeaths || [];
    out.push(el('div', { class: 'extra' },
      el('h4', {}, `How you died · ${odd.length} of ${mine.deathsTotal} deaths looked off`),
      odd.length ? el('div', { class: 'deaths' }, odd.map((d) => {
        const killer = m.results.find((r) => r.steamid === d.killer);
        return el('div', { class: 'death' },
          el('span', {}, `Round ${d.round} · `, el('b', {}, d.killerName || 'someone'), ` (${d.weapon.replace(/^weapon_/, '')}) ${d.reasons.join(', ')}`),
          watchButtons([{ tick: d.tick, round: d.round, what: 'how it happened' }], { ...opts, steamid: d.killer }),
          killer ? scrutinizeButton(killer, key, { tier: 'limited', reasons: [] }) : null);
      })) : el('p', { class: 'muted small' }, 'Every kill on you looked normal: seen first, no snaps through walls, no smoke or flashed kills.')));
  }
  // the same enemy killing several of us in odd ways (not just you): a pattern across the team
  const myTeam = (m.teams || []).find((t) => t.players.includes(me?.steamid));
  if (myTeam) {
    const byKiller = new Map();
    for (const r of m.results.filter((x) => myTeam.players.includes(x.steamid))) for (const d of r.oddDeaths || []) {
      const k = byKiller.get(d.killer) || { name: d.killerName, list: [] }; k.list.push({ ...d, victim: r.name, victimId: r.steamid }); byKiller.set(d.killer, k);
    }
    const repeat = [...byKiller.entries()].filter(([, k]) => new Set(k.list.map((x) => x.victimId)).size >= 2);
    if (repeat.length) {
      out.push(el('div', { class: 'extra' },
        el('h4', {}, 'Across your team · same player, odd kills on several of you'),
        el('div', { class: 'deaths' }, repeat.map(([killer, k]) => {
          const res = m.results.find((r) => r.steamid === killer);
          return el('div', { class: 'death' },
            el('div', {}, el('b', {}, k.name || 'someone'), ` — ${k.list.length} odd kills on ${new Set(k.list.map((x) => x.victimId)).size} players`),
            el('div', { class: 'row watch' }, k.list.slice(0, 6).map((d) => momentButton(`R${d.round} ${d.victim}: ${d.reasons[0]}`, opts, d.tick, killer, `Round ${d.round}: ${k.name} → ${d.victim}`))),
            res ? scrutinizeButton(res, key, { tier: 'limited', reasons: [] }) : null);
        }))));
    }
  }
  // highlights: members' aces, 4Ks and 1v2+ clutches
  const hl = m.results.filter((r) => (r.steamid === me?.steamid || isMember(checks[r.steamid])) && (r.highlights || []).length);
  if (hl.length) {
    out.push(el('div', { class: 'extra' }, el('h4', {}, 'Highlights'),
      el('div', { class: 'row watch' }, hl.flatMap((r) => r.highlights.map((h) => momentButton(`${r.name}: ${h.what} (round ${h.round})`, opts, h.tick, r.steamid, `${r.name}: ${h.what}`, { toRoundEnd: true }))))));
  }
  return out;
}

// ---------- matches + report helper
async function refreshHistory() { try { const st = await cf.state(); state.history = st.history; } catch (_) {} renderMatches(); refreshFaceit(); }
// FACEIT matches the server has for you (FACEIT sync) — listed even before their demo is scanned
let faceitList = [], faceitAt = 0;
async function refreshFaceit(force) {
  if (!force && Date.now() - faceitAt < 10 * 60 * 1000) return;
  faceitAt = Date.now();
  try { faceitList = ((await cf.faceitMatches()) || {}).matches || []; renderMatches(); } catch (_) {}
}
const FACEIT_ID = /1-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
function faceitOnlyEntries(hist) {
  const local = hist.filter((h) => h.source === 'faceit');
  const ids = new Set(local.map((h) => ((String(h.keptDemo || '') + ' ' + String(h.shareCode || '')).match(FACEIT_ID) || [])[0]).filter(Boolean).map((x) => x.toLowerCase()));
  const norm = (m) => String(m || '').toLowerCase().replace(/^(de|cs)_/, '');
  return faceitList.filter((f) => !ids.has(String(f.id).toLowerCase())
      // demo file without the match id in its name: same map, scanned within a day after it was played
      && !local.some((h) => norm(h.map) === norm(f.map) && h.at >= f.playedAt && h.at - f.playedAt < 86400000))
    .map((f) => ({ faceitOnly: true, ...f, at: f.playedAt }));
}
function faceitCard(f) {
  const st = f.stats || {};
  const won = st.wins ? 'Won' : st.losses ? 'Lost' : '';
  const score = st.teamScore || st.oppScore ? ` ${st.teamScore}–${st.oppScore}` : '';
  const kd = `${st.kills || 0}/${st.deaths || 0}/${st.assists || 0}`;
  const room = 'https://www.faceit.com/en/cs2/room/' + f.id;
  const card = el('div', { class: 'card match faceit-only' });
  const body = el('div', { class: 'mbody' },
    el('p', {}, `You: ${kd} (K/D/A) · ${st.rounds ? Math.round((st.damage || 0) / st.rounds) + ' ADR · ' : ''}${st.kills ? Math.round(100 * (st.headshots || 0) / st.kills) : 0}% HS`
      + (f.mates && f.mates.length ? ` · with ${f.mates.map((x) => x.name).join(', ')}` : '')),
    el('p', { class: 'muted' }, 'Not scanned for cheaters yet. Download the demo on the match page (Watch demo) — CheaterFlag picks it up from your Downloads folder and scans it.'),
    el('div', { class: 'row' },
      el('button', { class: 'primary', onclick: () => cf.openExternal(room) }, 'Open on FACEIT (download demo)'),
      el('button', { onclick: () => cf.scanFile().then((r) => { if (r) refreshHistory(); }).catch((e) => log(e.message)) }, 'Scan a downloaded demo…')));
  const head = el('div', { class: 'mhead', role: 'button', tabindex: '0', onclick: () => card.classList.toggle('open') },
    el('span', { class: 'chev' }, '›'),
    el('h3', {}, `${prettyMap(f.map)} · ${won ? won + score : 'score unknown'}`),
    el('span', { class: 'chips' }, el('span', { class: 'badge faceit' }, 'FACEIT'), el('span', { class: 'badge src', title: 'The demo has not been scanned yet' }, 'Not scanned')),
    el('span', { class: 'muted when' }, f.playedAt ? 'Played ' + new Date(f.playedAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''));
  card.append(head, body);
  return card;
}
const matchOpen = new Map();
function renderMatches() {
  const list = $('#matchList'); list.replaceChildren();
  const hist = [...(state?.history || []), ...faceitOnlyEntries(state?.history || [])].sort((a, b) => {
    if (a.playedAt && b.playedAt) return b.playedAt - a.playedAt;
    if (!!a.playedAt !== !!b.playedAt) return a.playedAt ? -1 : 1;   // unknown play date (old matches): at the bottom
    const ia = matchIdOf(a.demoUrl, a.shareCode, a.keptDemo), ib = matchIdOf(b.demoUrl, b.shareCode, b.keptDemo);
    if (ia != null && ib != null) return ia > ib ? -1 : ia < ib ? 1 : 0;
    return (b.at || 0) - (a.at || 0);
  });
  if (!hist.length) list.append(el('p', { class: 'muted' }, 'No results yet — they appear here as your matches are scanned.'));
  hist.forEach((m, idx) => {
    if (m.faceitOnly) { list.append(faceitCard(m)); return; }
    const flagged = m.results.filter((r) => r.flagged);
    const checks = Object.fromEntries((m.checks || []).map((c) => [c.steamid, c]));
    const key = m.shareCode || String(m.at);
    const open = matchOpen.has(key) ? matchOpen.get(key) : idx === 0;   // newest match open, the rest collapsed
    const cautions = (m.checks || []).filter((c) => c.tier === 'limited').length;
    const mine = m.results.find((r) => r.steamid === me?.steamid);
    const odd = mine ? (mine.oddDeaths || []).length : 0;
    const myHl = mine ? (mine.highlights || []) : [];
    const banned = (m.checks || []).filter((c) => c.tier === 'rejected').length;
    const chips = el('span', { class: 'chips' },
      m.source === 'faceit' ? el('span', { class: 'badge faceit', title: m.server ? 'Played on ' + m.server : 'FACEIT match' }, 'FACEIT')
        : m.source === 'other' ? el('span', { class: 'badge src', title: m.server ? 'Played on ' + m.server : 'Not a Valve or FACEIT server' }, 'Other server') : null,
      flagged.length ? el('span', { class: 'badge rejected' }, `${flagged.length} flagged`) : null,
      banned ? el('span', { class: 'badge rejected' }, `${banned} banned/blacklisted`) : null,
      cautions ? el('span', { class: 'badge limited' }, `${cautions} caution`) : null,
      !flagged.length && !banned && !cautions ? el('span', { class: 'badge approved' }, 'All clean') : null,
      odd ? el('span', { class: 'badge odd', title: 'Your deaths that looked off — open the match to replay them' }, `${odd} odd death${odd > 1 ? 's' : ''}`) : null,
      myHl.length ? el('span', { class: 'badge hl', title: myHl.map((h) => h.what).join(', ') }, '★ ' + myHl.map((h) => h.what).join(', ')) : null);
    const card = el('div', { class: 'card match' + (flagged.length ? ' alert' : '') + (open ? ' open' : '') });
    const body = el('div', { class: 'mbody' });
    const head = el('div', { class: 'mhead', role: 'button', tabindex: '0', onclick: () => { matchOpen.set(key, !card.classList.contains('open')); card.classList.toggle('open'); } },
      el('span', { class: 'chev' }, '›'),
      el('h3', {}, `${prettyMap(m.map)} · ${scoreFor(m, me?.steamid) || 'score unknown'}`),
      chips,
      el('span', { class: 'muted when' }, m.playedAt ? 'Played ' + new Date(m.playedAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Scanned ' + new Date(m.at).toLocaleString()));
    card.append(head, body);
    if (flagged.length) {
      body.append(el('h4', {}, 'Report these players'));
      for (const r of flagged) {
        body.append(el('div', { class: 'report' },
          el('b', {}, r.name), ` — report for `, el('b', {}, r.category), ` · rounds ${r.rounds.join(', ') || '?'}`,
          el('ul', {}, r.signals.map((s) => el('li', {}, `${s.name}: ${s.value}`))),
          el('p', { class: 'muted' }, 'In CS2: Watch → Your Matches → this match → scoreboard → right-click player → Report → ' + r.category + '.'),
          watchButtons(r.moments, { demoPath: m.keptDemo, demoUrl: m.demoUrl, key: m.shareCode, steamid: r.steamid }),
          el('button', { onclick: () => cf.copy(r.name) }, 'Copy name')));
      }
    }
    // ---- two team columns: your team on the left, opponents on the right
    const playerCard = (r) => {
      const c = checks[r.steamid];
      const acctWhy = !c ? 'Account check unavailable' : c.reasons.join(' · ');
      const strict = r.scrutiny === 'high' ? 'Extra-strict check (banned/blacklisted account): ' : r.scrutiny === 'caution' ? 'Stricter check (Caution account): ' : '';
      const scanWhy = strict + (r.flagged ? r.signals.map((x) => `${x.name}: ${x.value}`).join(' · ')
        : r.signals.length ? 'Below flag threshold: ' + r.signals.map((x) => `${x.name}: ${x.value}`).join(' · ')
        : 'Nothing suspicious found');
      const acct = tierBadge(c?.tier); acct.title = 'Account: ' + acctWhy; acct.classList.add('mini');
      const game = r.flagged || r.deep?.flagged ? el('span', { class: 'badge rejected mini' }, r.flagged ? r.category : r.deep.category)
        : r.signals.length ? el('span', { class: 'badge limited mini' }, 'Weak signals') : el('span', { class: 'badge approved mini' }, 'Clean');
      game.title = 'Gameplay: ' + scanWhy;
      const smurf = smurfOf(r, c);
      const deep = r.deep;
      const worst = r.flagged || (deep && deep.flagged) || (c && c.tier === 'rejected') ? 'bad' : (r.signals.length || (c && c.tier === 'limited')) ? 'warn' : 'ok';
      // one line for clean players; a short reason line only when something isn't clean
      const notes = [];
      if (c && c.tier !== 'approved') notes.push(acctWhy);
      if (r.flagged || r.signals.length) notes.push(scanWhy);
      if (deep && deep.report) notes.push(`Called out in chat by ${deep.report.by}${deep.report.round ? ' (round ' + deep.report.round + ')' : ''}`);
      if (deep && deep.flagged) notes.push('Scrutinized: ' + deep.signals.map((x) => `${x.name}: ${x.value}`).join(' · '));
      if (r.missed) notes.push(`Missed-cheater report (round${r.missed.rounds.length > 1 ? 's' : ''} ${r.missed.rounds.join(', ')}): ` + (r.missed.flagged ? r.missed.signals.map((x) => `${x.name}: ${x.value}`).join(' · ')
        : 'not flagged automatically' + ((r.missed.why || []).length ? ' — closest: ' + r.missed.why[0] : '') + ' — in Review for the squad to watch'));
      return el('div', { class: 'pline ' + worst + (r.steamid === me?.steamid ? ' me' : '') },
        el('div', { class: 'pmain' },
          el('a', { href: '#', class: 'pname', title: 'Open Steam profile', onclick: (ev) => { ev.preventDefault(); cf.openProfile(r.steamid); } }, r.name),
          r.steamid === me?.steamid ? el('span', { class: 'you' }, 'you') : null,
          (r.awards || []).some((k) => AWARD_LABEL[k]) ? el('span', { class: 'pawards', title: r.awards.filter((k) => AWARD_LABEL[k]).map((k) => AWARD_LABEL[k]).join(' · ') }, r.awards.filter((k) => AWARD_LABEL[k]).map((k) => AWARD_LABEL[k].split(' ')[0]).join('')) : null,
          el('span', { class: 'pbadges' }, smurf ? el('span', { class: 'badge smurf mini', title: smurf }, 'Possible smurf') : null, el('span', { class: 'plabel' }, 'Acct'), acct, el('span', { class: 'plabel' }, 'Play'), game),
          el('span', { class: 'pk' }, el('b', {}, r.kills), ' K')),
        el('div', { class: 'pnote' + (notes.length ? '' : ' clean'), title: notes.length ? notes.join(' · ') : acctWhy },
          el('span', { class: 'ptext' }, notes.length ? notes.join(' · ') : acctWhy),
          me?.role === 'admin' && c && c.tier !== 'approved' && r.steamid !== me.steamid
            ? el('button', { class: 'small', title: 'Mark this player as trusted (e.g. a friend)', onclick: (ev) => {
                ev.target.disabled = true;
                cf.setOverride(r.steamid, 'approved', 'Trusted by admin').then(() => { c.tier = 'approved'; c.reasons = ['Trusted by admin']; renderMatches(); log(`${r.name} is now trusted.`); }).catch(fail);
              } }, 'Trust') : null,
          scrutinizeButton(r, key, c),
          r.steamid !== me?.steamid ? missedButton(r, key, m) : null));
    };
    const teams = m.teams || [];
    const ownT = teams.find((t) => t.players.includes(me?.steamid)) || teams[0];
    const oppT = teams.find((t) => t !== ownT);
    const byTeam = (t) => (t ? m.results.filter((r) => t.players.includes(r.steamid)) : []).sort((a, b) => b.kills - a.kills);
    const own = byTeam(ownT), opp = byTeam(oppT);
    const rest = m.results.filter((r) => !own.includes(r) && !opp.includes(r));
    const column = (title, score, rows, cls) => el('div', { class: 'teamcol ' + cls },
      el('div', { class: 'teamhead' }, el('span', {}, title), score != null ? el('span', { class: 'teamscore' }, score) : null),
      rows.map(playerCard));
    if (own.length || opp.length) {
      // one grid, rows paired side by side, so both teams line up row for row at equal height
      const mineSide = ownT && ownT.players.includes(me?.steamid);
      const head = (title, score, cls) => el('div', { class: 'teamhead ' + cls }, el('span', {}, title), score != null ? el('span', { class: 'teamscore' }, score) : null);
      const grid = el('div', { class: 'teams paired' },
        head(mineSide ? 'Your team' : 'Team A', ownT ? ownT.score : null, 'mine'),
        head(mineSide ? 'Opponents' : 'Team B', oppT ? oppT.score : null, 'theirs'));
      for (let i = 0; i < Math.max(own.length, opp.length); i++) {
        grid.append(own[i] ? playerCard(own[i]) : el('div', { class: 'pline empty' }), opp[i] ? playerCard(opp[i]) : el('div', { class: 'pline empty' }));
      }
      body.append(grid);
      if (rest.length) body.append(column('Other players', null, rest, 'rest'));
      body.append(...matchExtras(m, key, checks));
    } else {
      body.append(el('div', { class: 'teams single' }, column('Players', null, [...m.results].sort((a, b) => b.kills - a.kills), 'mine')));
    }
    list.append(card);
  });
  const withFlag = hist.filter((m) => m.results.some((r) => r.flagged) || (m.checks || []).some((c) => c.tier === 'rejected')).length;
  $('#stats').textContent = hist.length ? `${hist.length} matches scanned · ${withFlag} had a flagged or banned player (${Math.round((withFlag / hist.length) * 100)}%).` : 'No data yet.';
}

// ---------- Stats tab (members only)
const AWARD_LABEL = { support: '🧠 Support', clutcher: '🦾 Clutcher', entry: '🚪 Entry fragger',
  firstdeath: '💀 First to die', trader: '🤝 Trader', teamflash: '😎 Team flasher', bomb: '💣 Bomb boy', headshot: '🎯 Headshot machine',
  awp: '🔭 AWP god', ace: '🔥 Ace', marathon: '🏃 Marathon runner', topfrag: '🏆 Top fragger', assists: '🤲 Assist king', winner: '🏅 Winner', mvp: '⭐ MVP machine',
  damage: '💥 Damage dealer', survivor: '🛡️ Survivor', wallbang: '🧱 Wallbanger', teamplayer: '🎖️ Team player' };
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const per = (a, b, d = 1) => (b ? Math.round((a / b) * 10 ** d) / 10 ** d : 0);
const z = (o, k) => (o && o[k]) || 0;
// Each column: `rate` (default view: % or per-match) and `total`. Sources: p.all = every match,
// p.full = matches with per-round data (demo + FACEIT), p.demo = matches with a demo.
const STAT_COLS = [
  { key: 'name', label: 'Member', rate: (p) => p.name || p.steamid, text: true },
  { key: 'award', label: 'Top award', rate: (p) => topAward(p).n, fmt: (v, p) => { const t = topAward(p); return t.k ? `${AWARD_LABEL[t.k] || t.k}${t.n ? ` ×${t.n}` : ''}` : '—'; } },
  { key: 'role', label: 'Best roles', text: true, rate: (p) => { const r = Roles.naturalRoles(p.demo); return r ? `${Roles.LABEL[r.t]}${r.ct !== r.t ? ' · ' + Roles.LABEL[r.ct] : ''}` : '—'; }, tip: 'T-side · CT-side role from their own demo stats (20+ rounds needed)' },
  { key: 'matches', label: 'Matches', rate: (p) => p.matches, tip: 'Every Premier/Competitive match from Steam history, FACEIT matches, and scanned demos' },
  { key: 'win', label: 'Win %', sideLabel: 'Round win %', sideTip: 'Share of rounds won on this side', rate: (p) => (statSide ? pct(z(p.all, 'roundWins'), z(p.all, 'rounds')) : pct(z(p.all, 'wins'), z(p.all, 'wins') + z(p.all, 'losses') + z(p.all, 'ties'))),
    total: (p) => (statSide ? z(p.all, 'roundWins') : z(p.all, 'wins')), totalLabel: 'Wins', sideTotalLabel: 'Rounds won' },
  { key: 'kd', label: 'K/D', rate: (p) => per(z(p.all, 'kills'), Math.max(1, z(p.all, 'deaths')), 2), total: (p) => z(p.all, 'kills'), totalLabel: 'Kills' },
  { key: 'hs', label: 'HS %', rate: (p) => pct(z(p.all, 'headshots'), z(p.all, 'kills')), total: (p) => z(p.all, 'headshots'), totalLabel: 'Headshots' },
  { key: 'mvp', label: 'MVP %', rate: (p) => pct(z(p.all, 'mvps'), z(p.all, 'mvpRounds')), total: (p) => z(p.all, 'mvps'), totalLabel: 'MVPs', tip: 'Share of rounds where they were MVP' },
  { key: 'adr', src: 'full', label: 'ADR', rate: (p) => per(z(p.full, 'damage'), z(p.full, 'rounds')), total: (p) => z(p.full, 'damage'), totalLabel: 'Damage', tip: 'Average damage per round' },
  { key: 'open', src: 'demo', label: 'Opening duels %', rate: (p) => pct(z(p.demo, 'entryKills'), z(p.demo, 'entryKills') + z(p.demo, 'firstDeaths')), total: (p) => z(p.demo, 'entryKills'), totalLabel: 'Entry kills', tip: 'Won the first fight of the round (first kill vs first death)' },
  { key: 'clutch', src: 'demo', label: 'Clutch %', rate: (p) => pct(z(p.demo, 'clutchWins'), z(p.demo, 'clutchAttempts')), total: (p) => z(p.demo, 'clutchWins'), totalLabel: 'Clutches won',
    fmt: (v, p, totals) => (totals ? `${v}${p.bestClutch ? ` (best 1v${p.bestClutch})` : ''}` : `${v}% (${z(p.demo, 'clutchWins')}/${z(p.demo, 'clutchAttempts')})`), tip: 'Rounds won as the last one alive' },
  { key: 'trade', src: 'demo', label: 'Trade %', rate: (p) => pct(z(p.demo, 'trades'), z(p.demo, 'rounds')), total: (p) => z(p.demo, 'trades'), totalLabel: 'Trades', tip: 'Rounds where they avenged a teammate within 5 s' },
  { key: 'flash', src: 'demo', label: 'Flash assists / match', rate: (p) => per(z(p.demo, 'flashAssists'), p.demoMatches), total: (p) => z(p.demo, 'flashAssists'), totalLabel: 'Flash assists' },
  { key: 'util', src: 'full', label: 'Utility ADR', rate: (p) => per(z(p.full, 'utilDamage'), z(p.full, 'rounds')), total: (p) => z(p.full, 'utilDamage'), totalLabel: 'Util dmg', tip: 'HE + molotov damage per round' },
  { key: 'teamflash', src: 'demo', label: 'Team flash s / match', rate: (p) => per(z(p.demo, 'teamFlashSecs'), p.demoMatches), total: (p) => Math.round(z(p.demo, 'teamFlashSecs')), totalLabel: 'Team flash (s)', tip: 'Seconds of teammates flashed' },
  { key: 'bomb', src: 'demo', label: 'Plant %', rate: (p) => pct(z(p.demo, 'plants'), z(p.demo, 'rounds')), total: (p) => z(p.demo, 'plants') + z(p.demo, 'defuses'), totalLabel: 'Plants / defuses',
    fmt: (v, p, totals) => (totals ? `${z(p.demo, 'plants')} / ${z(p.demo, 'defuses')}` : `${v}%`) },
  { key: 'multi', src: 'full', label: '3K+ %', rate: (p) => pct(z(p.full, 'k3') + z(p.full, 'k4') + z(p.full, 'aces'), z(p.full, 'rounds')), total: (p) => z(p.full, 'k3') + z(p.full, 'k4') + z(p.full, 'aces'), totalLabel: '3K+',
    fmt: (v, p, totals) => `${v}${totals ? '' : '%'}${z(p.full, 'aces') ? ` · ${z(p.full, 'aces')} ace` : ''}`, tip: 'Rounds with 3 or more kills' },
  { key: 'awp', src: 'full', label: 'AWP %', rate: (p) => pct(z(p.full, 'awpKills'), z(p.full, 'kills')), total: (p) => z(p.full, 'awpKills'), totalLabel: 'AWP kills', tip: 'Share of kills with the AWP' },
  { key: 'wallbang', src: 'demo', label: 'Wallbang %', rate: (p) => pct(z(p.demo, 'wallbangs'), z(p.demo, 'kills')), total: (p) => z(p.demo, 'wallbangs'), totalLabel: 'Wallbangs' },
  { key: 'save', src: 'demo', label: 'Save %', rate: (p) => pct(z(p.demo, 'saves'), z(p.demo, 'rounds')), total: (p) => z(p.demo, 'saves'), totalLabel: 'Saves', tip: 'Rounds where they survived a lost round' },
  { key: 'pistol', src: 'demo', label: 'Pistol win %', rate: (p) => pct(z(p.demo, 'pistolWins'), z(p.demo, 'pistolRounds')), total: (p) => z(p.demo, 'pistolWins'), totalLabel: 'Pistol wins' },
  { key: 'eco', src: 'demo', label: 'Eco win %', rate: (p) => pct(z(p.demo, 'ecoWins'), z(p.demo, 'ecoRounds')), total: (p) => z(p.demo, 'ecoRounds'), totalLabel: 'Eco rounds', tip: 'Rounds won when they had under $1,500 of gear' },
  { key: 'force', src: 'demo', label: 'Force win %', rate: (p) => pct(z(p.demo, 'forceWins'), z(p.demo, 'forceRounds')), total: (p) => z(p.demo, 'forceRounds'), totalLabel: 'Force buys', tip: 'Rounds won with $1,500–3,800 of gear' },
  { key: 'fullbuy', src: 'demo', label: 'Full-buy win %', rate: (p) => pct(z(p.demo, 'fullWins'), z(p.demo, 'fullRounds')), total: (p) => z(p.demo, 'fullRounds'), totalLabel: 'Full buys', tip: 'Rounds won with $3,800+ of gear' },
  { key: 'perkill', src: 'demo', label: '$ per kill', rate: (p) => Math.round(z(p.demo, 'moneySpent') / Math.max(1, z(p.demo, 'kills'))), total: (p) => z(p.demo, 'moneySpent'), totalLabel: '$ spent', tip: 'Money spent for each kill — lower is more efficient', fmt: (v) => '$' + Number(v).toLocaleString() },
  { key: 'knife', src: 'full', label: 'Knife kills', rate: (p) => z(p.full, 'knifeKills') },
  { key: 'km', src: 'demo', label: 'Km / match', rate: (p) => per(z(p.demo, 'distance') * 0.0254 / 1000, p.demoMatches), total: (p) => Math.round(z(p.demo, 'distance') * 0.0254 / 100) / 10, totalLabel: 'Km run', tip: '1 unit ≈ 1 inch' },
];
const PCT_KEYS = new Set(['pistol', 'eco', 'force', 'fullbuy', 'win', 'hs', 'mvp', 'open', 'trade', 'bomb', 'multi', 'awp', 'wallbang', 'save']);
function topAward(p) {
  let k = null, n = 0;
  for (const [a, c] of Object.entries(p.awards || {})) if (AWARD_LABEL[a] && c > n) { k = a; n = c; }
  return k ? { k, n } : (p._overall || { k: null, n: 0 });
}
// Members without match awards yet (e.g. only Steam-history matches) still get one: the overall stat
// where they come closest to the best member in the table.
const OVERALL = [
  { k: 'winner', v: (p) => (z(p.all, 'wins') + z(p.all, 'losses') ? z(p.all, 'wins') / (z(p.all, 'wins') + z(p.all, 'losses') + z(p.all, 'ties')) : 0) },
  { k: 'topfrag', v: (p) => z(p.all, 'kills') / Math.max(1, z(p.all, 'deaths')) },
  { k: 'headshot', v: (p) => (z(p.all, 'kills') ? z(p.all, 'headshots') / z(p.all, 'kills') : 0) },
  { k: 'mvp', v: (p) => (z(p.all, 'mvpRounds') ? z(p.all, 'mvps') / z(p.all, 'mvpRounds') : 0) },
  { k: 'assists', v: (p) => (p.matches ? z(p.all, 'assists') / p.matches : 0) },
];
function giveOverallAwards(rows) {
  for (const p of rows) {
    delete p._overall;
    if (Object.keys(p.awards || {}).some((a) => AWARD_LABEL[a])) continue;
    let best = null, ratio = 0;
    for (const o of OVERALL) {
      const top = Math.max(...rows.map(o.v)), v = o.v(p);
      if (v > 0 && top > 0 && v / top > ratio) { ratio = v / top; best = o.k; }
    }
    p._overall = { k: best || 'teamplayer', n: 0, overall: true };
  }
}
let statRows = [], statSort = { key: 'win', dir: -1 }, statSide = '';
async function loadStats() {
  const box = $('#statTable');
  box.textContent = 'Loading…';
  try {
    statSide = $('#statSide').value;
    statRows = (await cf.stats(Number($('#statDays').value), statSide || null)).players || [];
    giveOverallAwards(statRows);
    if (statSide) $('#recap').classList.add('hidden');
    else cf.stats(7).then((w) => renderRecap(w.players || [])).catch(() => {});
    renderStats();
  } catch (e) { box.textContent = e.message; }
}
// weekly recap: who led the squad in the last 7 days
function renderRecap(rows) {
  const box = $('#recap');
  const lead = (label, fn, fmt, min = 1) => {
    const best = rows.map((p) => ({ p, v: fn(p) })).filter((x) => x.v >= min).sort((a, b) => b.v - a.v)[0];
    return best ? el('div', { class: 'lead' }, el('span', { class: 'muted' }, label), el('b', {}, best.p.name), el('span', {}, fmt(best.v))) : null;
  };
  const items = [
    lead('Most wins', (p) => z(p.all, 'wins'), (v) => `${v} wins`),
    lead('Best K/D', (p) => (z(p.all, 'kills') >= 30 ? z(p.all, 'kills') / Math.max(1, z(p.all, 'deaths')) : 0), (v) => v.toFixed(2), 0.01),
    lead('Highest ADR', (p) => (z(p.full, 'rounds') >= 30 ? z(p.full, 'damage') / z(p.full, 'rounds') : 0), (v) => Math.round(v) + ' ADR', 0.01),
    lead('Clutch king', (p) => z(p.demo, 'clutchWins'), (v) => `${v} clutches`),
    lead('Aces', (p) => z(p.full, 'aces'), (v) => `${v} ace${v === 1 ? '' : 's'}`),
    lead('Opening kills', (p) => z(p.demo, 'entryKills'), (v) => `${v} entries`),
    lead('Most awards', (p) => Object.entries(p.awards || {}).filter(([k]) => AWARD_LABEL[k]).reduce((a, [, n]) => a + n, 0), (v) => `${v} awards`),
  ].filter(Boolean);
  if (!items.length) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  box.replaceChildren(el('h3', {}, 'This week'), el('div', { class: 'leads' }, items));
}
function renderStats() {
  const box = $('#statTable');
  if (!statRows.length) { box.replaceChildren(el('p', { class: 'muted' }, statSide ? `No ${statSide === 'ct' ? 'CT' : 'T'}-side stats yet. They come from matches with a demo — older matches are counted again in the background after this update.` : 'No stats yet. They fill in as members play — every match a member plays counts once, even if several of you were in it.')); return; }
  const totals = $('#statTotals').checked;
  const val = (c, p) => (totals && c.total ? c.total(p) : c.rate(p));
  const col = STAT_COLS.find((c) => c.key === statSort.key) || STAT_COLS[4];
  const rows = [...statRows].sort((a, b) => {
    const x = val(col, a), y = val(col, b);
    return (col.text ? String(x).localeCompare(String(y)) : (x - y)) * statSort.dir;
  });
  const head = el('tr', {}, STAT_COLS.map((c) => el('th', { class: 'sortable' + (c.key === statSort.key ? ' sorted' : ''), title: (statSide && c.sideTip) || c.tip || 'Sort by ' + c.label,
    onclick: () => { statSort = { key: c.key, dir: statSort.key === c.key ? -statSort.dir : (c.text ? 1 : -1) }; renderStats(); } },
    totals && c.totalLabel ? ((statSide && c.sideTotalLabel) || c.totalLabel) : ((statSide && c.sideLabel) || c.label), c.key === statSort.key ? (statSort.dir < 0 ? ' ▼' : ' ▲') : '')));
  const body = rows.map((p) => el('tr', { class: p.steamid === me?.steamid ? 'me' : '' }, STAT_COLS.map((c) => {
    const v = val(c, p);
    const noData = (c.src === 'demo' && !p.demoMatches) || (c.src === 'full' && !p.fullMatches) || (statSide && c.key === 'mvp');   // MVPs aren't split by side
    const text = noData ? '—' : c.fmt ? c.fmt(v, p, totals) : (!totals && PCT_KEYS.has(c.key) ? v + '%' : v);
    const title = c.key === 'award' ? Object.entries(p.awards || {}).filter(([k]) => AWARD_LABEL[k]).map(([k, n]) => `${AWARD_LABEL[k] || k} ×${n}`).join('\n')
      : noData ? 'No matches with a demo or FACEIT yet — these come from scanned demos' : c.key === 'award' && topAward(p).n === 0 && topAward(p).k ? 'Best overall stat in the squad (no match awards yet)'
      : c.key === 'matches' ? (statSide ? `${p.demoMatches || 0} matches with a demo (sides are only known from demos)` : `${p.demoMatches || 0} with a demo (all fun stats) · ${p.faceitMatches || 0} FACEIT · ${p.historyMatches || 0} from Steam match history (wins, K/D, HS %, MVPs)`) : '';
    return el('td', { title }, text);
  })));
  box.replaceChildren(el('div', { class: 'tablewrap' }, el('table', { class: 'stats' }, el('thead', {}, head), el('tbody', {}, body))));
}
$('#statTotals').addEventListener('change', renderStats);
$('#statDays').addEventListener('change', loadStats);
$('#statSide').addEventListener('change', loadStats);

// "Missed cheater": the member says which rounds were obvious; those rounds get a close automatic check and the
// player goes to Review with clips of them, so the squad votes. Saved on the server to improve detection.
const MISSED_KINDS = [['aim', 'Aim lock / tracking'], ['wall', 'Knew where we were (wallhack)'], ['react', 'Instant reactions / triggerbot'], ['rage', 'Spinning / rage'], ['other', 'Other']];
const missedBusy = new Set();
function missedButton(r, key, m) {
  const job = key + '|' + r.steamid;
  return el('button', { class: 'small missed-btn', title: 'Tell CheaterFlag it missed a cheater: pick the rounds — they get checked closely and go to Review',
    disabled: missedBusy.has(job), onclick: () => openMissedForm(r, key, m) }, missedBusy.has(job) ? 'Checking…' : (r.missed ? 'Missed cheater ✓' : 'Missed cheater'));
}
function openMissedForm(r, key, m) {
  const job = key + '|' + r.steamid;
  const prev = r.missed || {};
  const rounds = el('input', { type: 'text', placeholder: 'e.g. 3, 14, 20', value: (prev.rounds || []).join(', '), class: 'missed-rounds' });
  const checks = MISSED_KINDS.map(([k, label]) => { const i = el('input', { type: 'checkbox' }); i.checked = (prev.kinds || []).includes(k); i.dataset.k = k; return el('label', { class: 'check' }, i, ' ' + label); });
  const note = el('textarea', { rows: 2, maxlength: 200, placeholder: 'What did you see? (optional) e.g. "followed me through the wall on B in round 14"' });
  note.value = prev.note || '';
  const msg = el('p', { class: 'muted small' });
  const go = el('button', { class: 'primary' }, 'Check these rounds & send to Review');
  const box = el('div', { class: 'rp-box rp-loading missed-box' },
    el('div', { class: 'rp-head' }, el('b', {}, `Missed cheater — ${r.name}`), el('span', { class: 'rp-sp' }), el('button', { class: 'rp-x', onclick: () => wrap.remove() }, '✕')),
    el('div', { class: 'rp-msg' },
      el('p', {}, 'Which rounds was it obvious? ', el('span', { class: 'muted small' }, 'The round number is on the scoreboard / in the replay. Up to 8.')),
      rounds,
      el('p', {}, 'What did it look like?'), el('div', { class: 'missed-kinds' }, ...checks),
      note,
      el('p', { class: 'muted small' }, 'CheaterFlag keeps this demo, checks those rounds closely (through walls, aim lock, flicks, reaction time) and puts ' + r.name + ' in Review with clips of them — every member votes. Your report is also saved to improve detection.'),
      el('div', { class: 'row' }, go), msg));
  const wrap = el('div', { id: 'replayModal', onclick: (e) => { if (e.target === wrap) wrap.remove(); } }, box);
  document.body.append(wrap);
  rounds.focus();
  go.onclick = () => {
    const list = [...new Set(String(rounds.value).split(/[^0-9]+/).map(Number).filter((n) => n >= 1 && n <= 60))].slice(0, 8);
    if (!list.length) { msg.textContent = 'Add at least one round number.'; return; }
    const kinds = checks.map((c) => c.querySelector('input')).filter((i) => i.checked).map((i) => i.dataset.k);
    missedBusy.add(job); go.disabled = true; go.textContent = 'Checking… (about a minute)';
    msg.textContent = `Checking round${list.length > 1 ? 's' : ''} ${list.join(', ')}…`;
    log(`Missed cheater: checking ${r.name}, round${list.length > 1 ? 's' : ''} ${list.join(', ')}…`);
    cf.reportMissed({ key, steamid: r.steamid, rounds: list, kinds, note: note.value }).then((res) => {
      const found = res.flagged ? 'Found: ' + res.signals.map((x) => `${x.name} (${x.value})`).join(' · ') : 'The automatic check found nothing conclusive in those rounds';
      const where = res.carriedOver === 'cleared' ? ' The squad already voted him clean for this match, so that decision stands.' : res.carriedOver === 'confirmed' ? ' He was already confirmed as a cheater.' : ' Sent to Review with clips of those rounds for everyone to vote.';
      msg.textContent = found + '.' + where;
      log(`Missed cheater — ${r.name}: ${found}.${where}`);
      go.textContent = 'Done'; setTimeout(() => wrap.remove(), 9000);
    }).catch((e) => { msg.textContent = e.message || String(e); go.disabled = false; go.textContent = 'Try again'; })
      .finally(() => { missedBusy.delete(job); refreshHistory(); });
  };
}
// Scrutinize: a deeper check of one player; anything suspicious goes to Review
const scrutinyBusy = new Set();
function scrutinizeButton(r, key, c) {
  if (r.steamid === me?.steamid || r.flagged) return null;
  const d = r.deep, job = key + '|' + r.steamid;
  // only for players who already look off: Caution or Flagged account, or weak gameplay signals
  const suspect = (c && (c.tier === 'limited' || c.tier === 'rejected')) || r.signals.length > 0;
  if (!suspect && !d) return null;
  if (d) {
    const label = !d.flagged ? '✓ Scrutinized — clean' : d.carriedOver === 'cleared' ? 'Scrutinized — cleared by vote earlier' : 'Scrutinized — sent to Review';
    const b = el('button', { class: 'small scrut ' + (d.flagged ? 'bad' : 'ok'), disabled: true,
      title: d.flagged ? d.signals.map((x) => `${x.name}: ${x.value}`).join(' · ') : 'Extra checks found nothing suspicious (' + new Date(d.at).toLocaleString() + ')' }, label);
    return b;
  }
  const busy = scrutinyBusy.has(job);
  return el('button', { class: 'small scrut', disabled: busy, title: 'Run extra checks on this player (stricter rules + pre-aim, aim-lock, smoke, headshot, flash and bomb-read checks). Anything suspicious goes to Review.',
    onclick: (ev) => {
      ev.stopPropagation();
      scrutinyBusy.add(job); ev.target.disabled = true; ev.target.textContent = 'Scrutinizing…';
      log(`Scrutinizing ${r.name}… this takes a minute or two.`);
      cf.scrutinize(key, r.steamid).then((d) => {
        log(d.flagged ? `${r.name}: suspicious (${d.signals.map((x) => x.name).join(', ')}) — sent to Review.` : `${r.name}: scrutinized, nothing suspicious.`);
      }).catch((e) => { fail(e); }).finally(() => { scrutinyBusy.delete(job); refreshHistory(); });
    } }, busy ? 'Scrutinizing…' : 'Scrutinize');
}

// ---------- review queue
// Every "Missed cheater" report from every member, what the check found, the squad's verdict, and what the app
// has learned from them so far.
const FEATURE_LABEL = { hidPerMin: 'Time tracking enemies through walls (s/min)', hidNear: 'Crosshair on hidden enemies (%)', lockPerMin: 'Time locked on moving enemies (s/min)',
  visClose: 'Crosshair within 1.5° of visible enemies (%)', snapRate: 'Kills that were big flicks (%)', hsRate: 'Headshot kills (%)', hidLongest: 'Longest follow of a moving hidden enemy (s)',
  hidSweepMax: 'Widest through-wall follow (°)', lockLongest: 'Longest lock on a moving visible enemy (s)', lockSweepMax: 'Widest lock on a moving enemy (°)', turnMax: 'Biggest flick onto a kill (°)' };
async function loadMissed() {
  const box = $('#missedList'); if (!box) return;
  box.replaceChildren(el('h3', {}, 'Missed-cheater reports'), el('p', { class: 'muted' }, 'Loading…'));
  try {
    const { reports, model } = await cf.missedReports();
    const rules = (model && model.rules) || [];
    box.replaceChildren(
      el('div', { class: 'row between' }, el('h3', {}, `Missed-cheater reports (${reports.length})`),
        el('button', { class: 'small', title: 'Saves every report with its measurements to a file (for tuning the detection)', onclick: () => cf.exportMissed().then((r) => log(`Saved ${r.count} reports to ${r.file}`)).catch(fail) }, 'Export all')),
      el('p', { class: 'muted small' }, 'Each report is taken as cheating in the rounds reported (unless the squad votes the player clean). CheaterFlag measures the reported player and everyone else in those rounds — leaving out anyone flagged, reported, banned or with a Caution account, so another cheater can\'t count as "normal" — and learns limits that catch the reported cheaters but no normal player. Learned limits are used in every new check, and every report is checked again when they change.'),
      el('div', { class: 'learned' }, el('b', {}, 'Learned so far: '),
        rules.length ? el('ul', {}, rules.map((r) => el('li', {}, `${FEATURE_LABEL[r.f] || r.f} ≥ ${r.min} — catches ${Math.round(r.recall * 100)}% of ${r.n} reported cheaters, ${r.normalsAbove} of ${r.normals} normal players`)))
          : el('span', { class: 'muted' }, `nothing yet — ${model ? `${model.reports || 0} reported cheater${model.reports === 1 ? '' : 's'} and ${model.normals || 0} normal players measured so far${model.leftOut ? ` (${model.leftOut} left out as suspicious)` : ''}` : 'no reports yet'}. A limit is only learned once it catches at least 2 reported cheaters and no normal player.`)),
      !reports.length ? el('p', { class: 'muted' }, 'No reports yet. In My matches, open a match and click "Missed cheater" next to the player.') :
        el('table', { class: 'missed-table' },
          el('tr', {}, ...['When', 'Player', 'Map · rounds', 'Reported by', 'Automatic check', 'Squad verdict'].map((h) => el('th', {}, h))),
          ...reports.map((r) => el('tr', {},
            el('td', {}, new Date(r.created_at * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })),
            el('td', {}, el('a', { href: '#', onclick: (ev) => { ev.preventDefault(); cf.openProfile(r.steamid); } }, r.name || r.steamid)),
            el('td', {}, `${prettyMap(r.map)} · ${(r.rounds || []).join(', ')}`),
            el('td', {}, r.reporter_name || r.reporter),
            el('td', { title: ((r.result && r.result.nearMiss) || []).map((x) => `${x.label}: ${x.best} — ${x.stoppedBy.join(', ')}`).join('\n') },
              r.result && r.result.flagged ? (r.result.signals || []).map((x) => x.name).join(', ') : 'Not flagged' + ((r.result && r.result.nearMiss || []).length ? ` (closest: ${r.result.nearMiss[0].label.toLowerCase()})` : '')),
            el('td', {}, r.verdict === 'confirmed' ? el('span', { class: 'badge rejected mini' }, 'Cheater') : r.verdict === 'cleared' ? el('span', { class: 'badge approved mini' }, 'Cleared') : el('span', { class: 'badge limited mini' }, 'Voting')))))
    );
  } catch (e) { box.replaceChildren(el('h3', {}, 'Missed-cheater reports'), el('p', { class: 'muted' }, 'Could not load the reports: ' + (e.message || e))); }
}
async function loadFlags() {
  const box = $('#flagList'); box.replaceChildren(el('p', { class: 'muted' }, 'Loading…'));
  try {
    const flags = newestFirst((await cf.flags('pending')).flags, (f) => matchIdOf(f.extra && f.extra.demoUrl, f.share_code), (f) => f.created_at);
    box.replaceChildren();
    if (flags.length && me?.role === 'admin') box.append(el('div', { class: 'row' }, el('button', { onclick: () => {
      if (confirm('Clear all ' + flags.length + ' pending flags? (Use this after a scanner update.)')) cf.clearAllFlags().then(loadFlags).catch(fail);
    } }, `Clear all ${flags.length}`)));
    if (!flags.length) box.append(el('p', { class: 'muted' }, 'Nothing to review.'));
    loadMissed();
    for (const f of flags) {
      box.append(el('div', { class: 'card alert' },
        el('div', { class: 'row between' }, el('h3', {}, `${f.name} — ${f.category}`), el('span', { class: 'muted' }, `suspicion ${f.score}`)),
        el('p', {}, `${prettyMap(f.map)}${f.extra && f.extra.score ? ` · ${f.extra.score.own}–${f.extra.score.opp} (their team ${f.extra.score.own > f.extra.score.opp ? 'won' : f.extra.score.own < f.extra.score.opp ? 'lost' : 'drew'})` : ''} · rounds to watch: ${(f.rounds || []).join(', ') || '?'}`),
        el('ul', {}, (f.signals || []).map((s) => el('li', {}, `${s.name}: ${s.value}`))),
        f.extra && f.extra.missed
          ? el('div', { class: 'missed-note' },
              el('p', {}, el('b', {}, '🚩 Missed-cheater report'), ` by ${f.extra.missed.by || f.reporter_name || f.reporter} — round${f.extra.missed.rounds.length > 1 ? 's' : ''} ${f.extra.missed.rounds.join(', ')}`
                + (f.extra.missed.kinds.length ? ': ' + f.extra.missed.kinds.map((k) => (MISSED_KINDS.find((x) => x[0] === k) || [k, k])[1]).join(', ') : '')),
              f.extra.missed.note ? el('p', { class: 'muted' }, `"${f.extra.missed.note}"`) : null,
              el('p', { class: 'muted small' }, f.extra.missed.found ? 'The automatic check of those rounds agrees (see above).' : 'The automatic check didn\'t flag it — watch the clips and decide.'),
              (f.extra.missed.why || []).length && !f.extra.missed.found ? el('div', { class: 'small' }, el('b', {}, 'Why it wasn\'t flagged automatically (closest calls):'), el('ul', {}, f.extra.missed.why.map((w) => el('li', {}, w)))) : null)
          : el('p', { class: 'muted' }, `${f.extra && f.extra.scrutinized ? 'Scrutinized by' : 'Flagged by'} ${f.reporter_name || f.reporter}`),
        f.extra && f.extra.reported && !f.extra.missed ? el('p', { class: 'muted' }, `Called out in chat — ${f.extra.reported}`) : null,
        watchButtons(f.extra && f.extra.moments, { demoUrl: f.extra && f.extra.demoUrl, key: f.share_code, steamid: f.steamid }),
        el('p', { class: 'muted' }, `Votes: ${f.cheater_votes} cheater · ${f.clean_votes} not cheating — decided early if 5+ vote and 2/3 agree, otherwise the majority decides on day 4.${f.my_vote ? ' You voted: ' + (f.my_vote === 'cheater' ? 'cheater' : 'not cheating') + '.' : ''}`),
        el('div', { class: 'row' },
          el('button', { class: 'danger' + (f.my_vote === 'cheater' ? ' picked' : ''), onclick: () => cf.voteFlag(f.id, 'cheater').then(voted).catch(fail) }, 'Vote: cheater'),
          el('button', { class: f.my_vote === 'clean' ? 'picked' : '', onclick: () => cf.voteFlag(f.id, 'clean').then(voted).catch(fail) }, 'Vote: not cheating'),
          el('button', { onclick: () => cf.openProfile(f.steamid) }, 'Profile'),
          me?.role === 'admin' ? el('span', { class: 'muted' }, ' Admin:') : null,
          me?.role === 'admin' ? el('button', { onclick: () => cf.reviewFlag(f.id, 'confirm').then(loadFlags).catch(fail) }, 'Blacklist now') : null,
          me?.role === 'admin' ? el('button', { onclick: () => cf.reviewFlag(f.id, 'clear').then(loadFlags).catch(fail) }, 'Clear now') : null)));
    }
  } catch (e) { box.replaceChildren(el('p', { class: 'muted' }, e.message)); }
}

function voted(r) { if (r && r.outcome) log(r.outcome === 'confirmed' ? 'Vote decided: added to the blacklist.' : r.outcome === 'removed' ? 'Vote decided: removed from the blacklist.' : 'Vote decided: cleared.'); loadFlags(); }

// ---------- blacklist
async function loadBlacklist() {
  const rows = $('#blRows'); rows.replaceChildren();
  try {
    const { entries } = await cf.blacklist();
    for (const b of entries) {
      const vote = (v) => cf.voteBlacklist(b.steamid, v).then((r) => { if (r && r.outcome) log('Vote decided: removed from the blacklist.'); loadBlacklist(); }).catch(fail);
      rows.append(el('tr', {}, el('td', {}, b.name || b.steamid), el('td', {}, b.category), el('td', { class: 'muted' }, b.reason), el('td', {}, b.added_by_name || b.added_by || 'members vote'),
        el('td', {}, el('div', { class: 'muted' }, `${b.keep_votes} keep · ${b.remove_votes} remove`),
          el('div', { class: 'row' },
            el('button', { class: b.my_vote === 'keep' ? 'picked' : '', onclick: () => vote('keep') }, 'Keep'),
            el('button', { class: b.my_vote === 'remove' ? 'picked' : '', onclick: () => vote('remove') }, 'Remove'))),
        el('td', {}, el('div', { class: 'row' },
          el('button', { title: 'Opens their Steam profile — use ··· → Report Player there, once', onclick: () => cf.openProfile(b.steamid) }, 'Report on Steam'),
          me?.role === 'admin' ? el('button', { class: 'danger', onclick: () => cf.removeBlacklist(b.steamid).then(loadBlacklist).catch(fail) }, 'Delete') : null))));
    }
  } catch (e) { fail(e); }
}
$('#blForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const steamid = toSteam64($('#blId').value);
  if (!steamid) return log('Enter a SteamID64 (17 digits starting 7656119) or a /profiles/ URL.');
  cf.addBlacklist({ steamid, category: $('#blCat').value, reason: $('#blReason').value }).then((r) => { e.target.reset(); if (r && r.queued) log('Sent to the Review tab for members to vote on.'); loadBlacklist(); }).catch(fail);
});

// ---------- members (admin)
async function loadMembers() {
  const rows = $('#memberRows'); rows.replaceChildren();
  try {
    const { members } = await cf.members();
    for (const m of members) {
      const act = (patch) => cf.setMember(m.steamid, patch).then(loadMembers).catch(fail);
      rows.append(el('tr', {}, el('td', {}, m.name || m.steamid), el('td', {}, m.status), el('td', {}, m.role),
        el('td', { class: 'row' },
          m.status !== 'approved' ? el('button', { class: 'primary', onclick: () => act({ status: 'approved' }) }, 'Approve') : null,
          m.status !== 'suspended' && m.role !== 'admin' ? el('button', { class: 'danger', onclick: () => act({ status: 'suspended' }) }, 'Suspend') : null,
          el('button', { onclick: () => cf.openProfile(m.steamid) }, 'Profile'))));
    }
  } catch (e) { fail(e); }
}
$('#ovForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const id = toSteam64($('#ovId').value);
  if (!id) return log('Enter a valid SteamID64.');
  cf.setOverride(id, $('#ovTier').value, $('#ovNote').value).then(() => { e.target.reset(); log('Override saved.'); }).catch(fail);
});

// ---------- settings + sign-in
$('#btnSignOut').addEventListener('click', () => cf.signOut().then(init));
$('#pLogin').addEventListener('change', (e) => cf.setPrefs({ openAtLogin: e.target.checked }));
$('#pCs2').addEventListener('change', (e) => cf.setPrefs({ openOnCs2: e.target.checked }));
$('#pTimeout').addEventListener('change', (e) => { cf.setPrefs({ timeoutSmokes: e.target.checked }); $('#pPause').disabled = !e.target.checked; });
$('#pPause').addEventListener('change', (e) => cf.setPrefs({ pauseSmokes: e.target.checked }));
$('#pFaceitDl').addEventListener('change', (e) => cf.setPrefs({ faceitDownloads: e.target.checked }));
$('#pTimeoutTry').addEventListener('click', (e) => { e.preventDefault(); cf.previewTimeoutSmokes((state && state.lobby && state.lobby.map) || 'de_mirage'); });
$('#pNotify').addEventListener('change', (e) => cf.setPrefs({ notifications: e.target.checked }));
$('#pTab').addEventListener('change', (e) => cf.setPrefs({ tabStatus: e.target.checked }).then(() => log(e.target.checked ? 'TAB player list on — restart CS2 once, then hold TAB in a match.' : 'TAB player list off — restart CS2 to restore your normal TAB.')).catch(fail));
$('#pKeep').addEventListener('change', (e) => cf.setPrefs({ keepCleanDays: Number(e.target.value) }).then(refreshDemoUse));
$('#btnOpenDemos').addEventListener('click', () => cf.openDemos());
function refreshDemoUse() { cf.demoUsage().then((u) => { $('#demoUse').textContent = `${u.count} demo${u.count === 1 ? '' : 's'} stored · ${(u.bytes / 1073741824).toFixed(1)} GB`; }).catch(() => {}); }
$('#btnReconnect').addEventListener('click', () => { $('#steamWho').textContent = 'Reconnecting… if a Steam window opens, sign in there.'; cf.connectMatchHistory().then(init).catch((e) => { $('#steamWho').textContent = e.message; }); });
async function refreshAuto() {
  try {
    const a = await cf.autoStatus();
    const parts = [];
    parts.push(a.connected ? 'Each match is scanned as soon as it ends and Steam has the demo' + (a.lastCheck ? ` (last check ${new Date(a.lastCheck).toLocaleTimeString()})` : '') + '.' : 'Finish Setup step 3 to check your matches automatically.');
    if (a.backfill && !a.backfill.finished) parts.push(`Scanning your older matches: ${a.backfill.current} of ${a.backfill.total}.`);
    $('#autoStatus').textContent = parts.join(' ');
  } catch (_) {}
}
setInterval(refreshAuto, 10000);
// ---------- guided setup
const tick = (id, state) => { $(id).className = 'tick' + (state ? ' ' + state : ''); };
async function refreshSetup() {
  const st = await cf.setupStatus();
  const c0 = st.codes;
  // 1
  tick('#t1', st.approved ? 'ok' : st.signedIn ? 'wait' : '');
  $('#step1').classList.toggle('complete', st.signedIn);
  $('#s1text').textContent = st.approved ? 'Signed in and approved.' :
    st.memberStatus === 'pending' ? 'Signed in. Setting up your membership…' :
    st.memberStatus === 'suspended' ? 'Your access is suspended. Contact cfab.' : "A Steam window opens — sign in there. You type your password on Steam's own page; CheaterFlag never sees it.";
  // 2
  tick('#t2', st.launch.ok ? 'ok' : '');
  $('#step2').classList.toggle('complete', st.launch.ok);
  $('#step3').classList.toggle('complete', c0.auth && c0.share);
  $('#s2text').textContent = st.launch.ok ? 'On. Restart CS2 if it was open.' :
    !st.signedIn ? 'Do step 1 first.' :
    st.steamRunning ? 'Close Steam first: in Steam click the Steam menu (top-left) → Exit. Then press "Turn it on".' :
    'Steam is closed — press "Turn it on".';
  const lb = $('#btnLaunch');
  lb.disabled = st.launch.ok || !st.signedIn || st.steamRunning;
  lb.textContent = st.launch.ok ? '✓ Turned on' : st.steamRunning && st.signedIn ? 'Waiting for Steam to close…' : 'Turn it on';
  // 3
  const c = st.codes;
  tick('#t3', c.auth && c.share ? 'ok' : (c.auth || c.share) ? 'wait' : '');
  $('#s3text').textContent = c.auth && c.share ? 'On. New matches are scanned automatically.' :
    c.auth ? 'Connected. Steam will show your match token after your next match — scanning starts then.' :
    !st.signedIn ? 'Do step 1 first.' : '';
  const done = st.approved && st.launch.ok && c.auth && c.share;
  $('#allDone').classList.toggle('hidden', !done);
  return done;
}
$('#btnSignIn').addEventListener('click', () => {
  $('#s1text').textContent = 'Sign in in the Steam window that just opened…';
  cf.signIn().then(init).catch((e) => { $('#s1text').textContent = e.message; });
});
$('#btnLaunch').addEventListener('click', () => cf.applyLaunchOptions().then((r) => {
  if (!r.ok) $('#s2text').textContent = r.reason === 'steam-running'
    ? 'Steam is still open. Click the Steam menu (top-left) → Exit, wait a few seconds, then press "Turn it on" again.'
    : r.reason === 'no-permission'
      ? `Windows won't let CheaterFlag change Steam's settings on this PC (the Steam folder is protected). Set them by hand instead: open Steam → right-click Counter-Strike 2 → Properties → Launch options, and paste this (already copied for you): ${r.needed || '-condebug +exec cheaterflag'}`
      : 'Could not find your Steam settings. Use "Do it myself instead" below.';
  if (!r.ok && r.reason === 'no-permission' && r.needed) cf.copy(r.needed);
  else refreshSetup();
}).catch(fail));
$('#btnCopyFlags').addEventListener('click', () => cf.copy('-condebug -netconport 2121'));
$('#btnOpenProps').addEventListener('click', () => cf.openCs2Properties());
$('#btnAuthPage').addEventListener('click', () => cf.openAuthPage());
$('#btnConnect').addEventListener('click', () => {
  $('#connectMsg').textContent = 'Working… if a Steam window opens, sign in there.';
  cf.connectMatchHistory().then(() => refreshSetup()).catch((e) => { $('#connectMsg').textContent = e.message; });
});
cf.on('steamSetup', (m) => { $('#connectMsg').textContent = m.msg; if (m.step === 'done') refreshSetup(); });
$('#btnPaste').addEventListener('click', () => cf.pasteCodes().then((r) => {
  $('#pasteMsg').textContent = r.auth && r.share ? '✓ Got both codes!' : r.auth ? 'Got 1 of 2 codes — see below.' : r.share ? 'Got 1 of 2 codes — see below.' : "No codes found. Open the Steam page, press Ctrl+A then Ctrl+C, and try again.";
  refreshSetup(); init();
}).catch(fail));
setInterval(() => { if (!$('#tab-setup').classList.contains('hidden')) refreshSetup().catch(() => {}); }, 5000);

cf.on('lobby', (l) => { if (state) state.lobby = l; renderLobby(l); renderSquad(l); });
cf.on('progress', (p) => { $('#progress').textContent = `${p.shareCode}: ${p.step}…`; });
cf.on('match', () => refreshHistory());
cf.on('log', log);
cf.on('goto', (t) => showTab(t));
cf.on('update', (t) => { $('#updStatus').textContent = '· ' + t; });
// update waiting: offer to install right away (otherwise it installs after the match)
function showUpdateReady(v) {
  if (!v || typeof v !== 'string') return;
  $('#updBarMsg').textContent = `CheaterFlag ${v} is ready. It installs by itself after your match — or install it now (takes about 10 seconds; the app reopens, CS2 keeps running).`;
  $('#updBar').classList.remove('hidden');
}
cf.on('updateReady', showUpdateReady);
cf.updateReady().then(showUpdateReady).catch(() => {});
$('#btnInstallNow').addEventListener('click', (e) => { e.target.disabled = true; e.target.textContent = 'Installing…'; cf.installUpdate().catch((err) => { e.target.disabled = false; e.target.textContent = 'Install now'; fail(err); }); });
$('#btnCheckUpd').addEventListener('click', () => { $('#updStatus').textContent = '· Checking…'; cf.checkUpdates().then((r) => { if (r !== true) $('#updStatus').textContent = '· ' + r; }).catch(fail); });
cf.updateStatus().then((t) => { if (t) $('#updStatus').textContent = '· ' + t; }).catch(() => {});
cf.on('watch', (m) => { showWatchBar(true); $('#watchMsg').textContent = m; });
cf.on('backfill', (b) => { $('#progress').textContent = b.finished ? 'Older matches: all scanned.' : `Scanning your older matches: ${b.current} of ${b.total}… (runs in the background)`; });

async function init() {
  state = await cf.state();
  const s = state.settings;
  $('#version').textContent = 'Version ' + state.version;
  renderLobby(state.lobby);
  me = null;
  if (state.signedIn) { try { me = (await cf.me()).member; } catch (e) { log(e.message); } }
  document.querySelectorAll('.admin-only').forEach((x) => x.classList.toggle('hidden', me?.role !== 'admin'));
  $('#who').textContent = me ? `${me.name || me.steamid} · ${me.role}` : 'Not signed in';
  const done = await refreshSetup().catch(() => false);
  const pr = await cf.prefs(); $('#pLogin').checked = pr.openAtLogin; $('#pCs2').checked = pr.openOnCs2 !== false; $('#pTimeout').checked = pr.timeoutSmokes !== false; $('#pPause').checked = pr.pauseSmokes !== false; $('#pFaceitDl').checked = pr.faceitDownloads !== false; $('#pPause').disabled = pr.timeoutSmokes === false; $('#pNotify').checked = pr.notifications;
  $('#pKeep').value = String(pr.keepCleanDays); refreshDemoUse();
  $('#pTab').checked = !!pr.tabStatus;
  $('#steamWho').textContent = me ? `Signed in as ${me.name || me.steamid}.` : 'Not signed in.';
  showTab(done ? 'matches' : 'setup');
}
init().catch(fail);

// ---------- inhouse 5v5: balance teams (skill + form + ping, one IGL per team)
const bal = { data: null, picked: new Set(), guests: [], which: 0, last: null };
try { const s = JSON.parse(localStorage.getItem('balPicked') || '[]'); s.forEach((x) => bal.picked.add(x)); } catch (_) {}
const balKey = (p) => p.steamid || 'g:' + p.name;
const HOW_RANK = { you: 0, server: 1, party: 2, lobby: 3, guest: 4, 'server-other': 5, 'party-other': 5, playing: 6, app: 7 };
const HOW_LABEL = { you: 'you', server: 'same server', party: 'your party', lobby: 'in your lobby', guest: 'guest', 'server-other': 'server', 'party-other': 'party', playing: 'in CS2', app: 'app open' };
const howText = (p) => (p.how === 'server-other' || p.how === 'party-other') && p.with && p.with.length ? `${HOW_LABEL[p.how]} with ${p.with.join(', ')}` : HOW_LABEL[p.how];
/** Pick who is with you: same server / party / lobby list first, then guests from the lobby list, then people in CS2. */
function autoFill() {
  if (!bal.data) return 0;
  // names in your server's player list that aren't members join as guests
  const known = new Set([...balPeople().map((p) => String(p.name).toLowerCase()), ...(bal.data.presence || []).map((x) => String(x.name || '').toLowerCase()), String(me?.name || '').toLowerCase()]);
  for (const n of bal.data.lobbyNames || []) if (n && !known.has(String(n).toLowerCase()) && !bal.guests.includes(n)) bal.guests.push(n);
  const ppl = balPeople();
  // everyone who's around: in any member's party or server, in CS2, or with CheaterFlag open (no limit — remove extras by hand)
  const pick = ppl.filter((p) => (p.how && p.how !== 'guest') || (p.how === 'guest' && (bal.data.lobbyNames || []).includes(p.name)));
  if (pick.length < 2) return 0;
  bal.picked = new Set(pick.map(balKey));
  return pick.length;
}
function balPeople() {
  const form = new Map((bal.data.form || []).map((p) => [p.steamid, p]));
  const pings = (bal.data.pings && bal.data.pings.players) || {};
  const mine = bal.data.mine && bal.data.mine.pops;
  const onMap = new Map(((bal.mapStats && bal.mapStats.players) || []).map((p) => [p.steamid, p]));
  const mapName = bal.map && window.Lineups && Lineups.MAPS[bal.map] ? Lineups.MAPS[bal.map].name : bal.map;
  const ppl = (bal.data.all || []).map((p) => ({ ...Balance.profile(p.name, p.steamid, p, form.get(p.steamid) || null, window.Roles, onMap.get(p.steamid) || null, mapName),
    ping: pings[p.steamid] || (p.steamid === me?.steamid ? mine : null) || null }));
  const have = new Set(ppl.map((p) => p.steamid));
  for (const x of bal.data.presence || []) if (!have.has(x.steamid) && x.how) ppl.push({ ...Balance.profile(x.name, x.steamid, null, null, window.Roles), guest: false, why: 'no stats yet — counted as average', ping: pings[x.steamid] || null });
  for (const g of bal.guests) ppl.push({ ...Balance.profile(g, null, null, null, window.Roles), ping: null });
  const how = new Map((bal.data.presence || []).map((x) => [x.steamid, x.how]));
  const withOf = new Map((bal.data.presence || []).map((x) => [x.steamid, x.with || []]));
  const appOf = new Map((bal.data.presence || []).map((x) => [x.steamid, !!x.app]));
  for (const p of ppl) { p.how = p.steamid ? how.get(p.steamid) || null : 'guest'; p.with = p.steamid ? withOf.get(p.steamid) : []; p.app = p.steamid ? appOf.get(p.steamid) : false; }
  return ppl.sort((a, b) => (HOW_RANK[a.how] ?? 9) - (HOW_RANK[b.how] ?? 9) || String(a.name).localeCompare(String(b.name)));
}
const balPicked = () => balPeople().filter((p) => bal.picked.has(balKey(p)));
function renderBalPlayers() {
  const box = $('#balPlayers'); box.replaceChildren();
  const ppl = balPeople(), save = () => { try { localStorage.setItem('balPicked', JSON.stringify([...bal.picked].filter((x) => !x.startsWith('g:')))); } catch (_) {} };
  const change = () => { save(); bal.which = 0; renderBalPlayers(); renderRegions(); };
  const chip = (p, on) => el('span', { class: 'balp' + (on ? ' on' : ''), title: on ? '' : 'Click to add', onclick: on ? null : () => { bal.picked.add(balKey(p)); change(); } },
    el('span', {}, p.name), el('span', { class: 'muted small' }, p.guest ? ' guest' : ` ${p.skill.toFixed(2)}`),
    p.how && p.how !== 'guest' ? el('span', { class: 'how how-' + p.how.replace('-other', '') }, howText(p)) : null,
    p.app && p.how !== 'app' && p.how !== 'you' ? el('span', { class: 'how how-app', title: 'CheaterFlag is running on their PC' }, 'app') : null,
    on ? el('button', { class: 'kick', title: 'Remove from this match', onclick: (e) => { e.stopPropagation(); bal.picked.delete(balKey(p)); change(); } }, '✕') : null);
  const on = ppl.filter((p) => bal.picked.has(balKey(p))), off = ppl.filter((p) => !bal.picked.has(balKey(p)));
  box.append(el('div', { class: 'balrowlist' }, on.length ? on.map((p) => chip(p, true)) : el('span', { class: 'muted small' }, 'Nobody picked yet.')));
  if (off.length) box.append(el('details', { class: 'baloff' }, el('summary', { class: 'muted small' }, `Not playing (${off.length}) — click to add`), el('div', { class: 'balrowlist' }, off.map((p) => chip(p, false)))));
  const n = bal.picked.size;
  $('#balCount').textContent = n === 10 ? '10 players ✓' : n > 10 ? `${n} picked — remove ${n - 10}` : `${n}/10 picked — add ${10 - n}`;
}
function renderRegions() {
  const sel = $('#balRegion'), keep = sel.value;
  const names = (bal.data.pings && bal.data.pings.names) || (bal.data.mine && bal.data.mine.names) || {};
  const ranked = Balance.rankRegions(balPicked().length ? balPicked() : balPeople(), names);
  sel.replaceChildren(el('option', { value: '' }, ranked.length ? `Auto — fairest for these players (${ranked[0].name})` : 'No ping data yet — skill only'),
    ...ranked.slice(0, 15).map((r) => el('option', { value: r.pop }, `${r.name} — worst ${r.worst} ms, avg ${r.avg} ms (${r.known} players)`)));
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
}
async function loadBalance(auto = true) {
  $('#balPlayers').textContent = 'Loading…';
  try { bal.data = await cf.balanceData(); } catch (e) { $('#balPlayers').textContent = e.message; return; }
  const found = auto ? autoFill() : 0;
  if (auto) $('#balAuto').title = found ? `${found} found with you` : 'Nobody found with you yet — tick players by hand';
  renderBalPlayers(); renderRegions();
}
function makeTeams() {
  const players = balPicked();
  const out = $('#balResult');
  if (players.length !== 10) { out.replaceChildren(el('p', { class: 'muted' }, players.length > 10 ? `${players.length} players found — remove ${players.length - 10} with ✕ to make two teams of 5.` : `Add ${10 - players.length} more (${players.length} picked).`)); return; }
  const names = (bal.data.pings && bal.data.pings.names) || {};
  const pop = $('#balRegion').value || (Balance.rankRegions(players, names)[0] || {}).pop || null;
  const r = Balance.balance(players, pop, bal.which);
  bal.last = { r, names };
  const col = (label, t, chance) => el('div', { class: 'card balteam' },
    el('h4', {}, `${label} · avg skill ${t.skill.toFixed(2)}${t.ping != null ? ` · ${t.ping} ms` : ''} · ${chance}% to win`),
    t.players.map((p) => el('div', { class: 'balrow' },
      el('div', {}, el('b', {}, p.name), balKey(p) === t.igl ? el('span', { class: 'badge igl' }, '🎙 IGL') : null),
      el('div', { class: 'muted small' }, p.reason),
      balKey(p) === t.igl ? el('div', { class: 'small' }, 'Calls the shots: ' + t.iglWhy) : null)));
  out.replaceChildren(
    el('p', { class: 'muted small' }, `${bal.map ? 'Map: ' + balMapName() + (bal.mapStats ? ' (map ratings counted where players have 60+ rounds on it)' : '') + '. ' : ''}${pop ? 'Server: ' + (names[pop] || pop) + '. ' : 'No ping data — split on skill only. '}Option ${r.which + 1} of the fairest splits (Shuffle for another).`,
      bal.map ? el('button', { class: 'linkbtn', onclick: () => { smokePick = bal.map; showSub('smokes'); } }, ` ▶ ${balMapName()} smoke videos`) : null),
    el('div', { class: 'balgrid' }, col('Team A', r.A, r.winA), col('Team B', r.B, 100 - r.winA)));
  $('#balAgain').classList.remove('hidden'); $('#balCopy').classList.remove('hidden');
}

$('#balAuto').onclick = async () => { await loadBalance(); };
$('#balAddGuest').onclick = () => { const n = $('#balGuest').value.trim(); if (!n || !bal.data) return; bal.guests.push(n); bal.picked.add('g:' + n); $('#balGuest').value = ''; renderBalPlayers(); };
$('#balGo').onclick = () => { bal.which = 0; makeTeams(); };
$('#balAgain').onclick = () => { bal.which = (bal.which + 1) % 5; makeTeams(); };
$('#balRegion').onchange = () => { if (bal.last) makeTeams(); };
$('#balPing').onclick = async (e) => {
  e.target.disabled = true; e.target.textContent = 'Measuring… (about a minute)';
  try { await cf.measurePings(); await loadBalance(false); } catch (err) { log(err.message); }
  e.target.disabled = false; e.target.textContent = 'Measure my ping';
};
$('#balCopy').onclick = () => {
  if (!bal.last) return;
  const { r, names } = bal.last;
  const t = (label, x) => `${label} (avg ${x.skill.toFixed(2)}${x.ping != null ? `, ${x.ping} ms` : ''}):\n` + x.players.map((p) => `  ${p.name}${balKey(p) === x.igl ? ' (IGL)' : ''} — ${p.reason}`).join('\n');
  cf.copy(`${bal.map ? 'Map: ' + balMapName() + '\n' : ''}${r.pop ? 'Server: ' + (names[r.pop] || r.pop) + '\n' : ''}${t('Team A', r.A)}\n${t('Team B', r.B)}`);
  $('#balCopy').textContent = 'Copied ✓'; setTimeout(() => { $('#balCopy').textContent = 'Copy'; }, 1500);
};

// ---------- Lobby sub-tabs: Current match · Inhouse 5v5 · Smoke lineups
let lobbySub = (() => { try { return localStorage.getItem('lobbySub') || 'match'; } catch (_) { return 'match'; } })();
function showSub(name) {
  lobbySub = name; try { localStorage.setItem('lobbySub', name); } catch (_) {}
  document.querySelectorAll('#lobbySubtabs button').forEach((b) => b.classList.toggle('active', b.dataset.sub === name));
  document.querySelectorAll('#tab-lobby .sub').forEach((x) => x.classList.toggle('hidden', x.id !== 'sub-' + name));
  if (name === 'inhouse' && !bal.data) loadBalance();
  if (name === 'smokes') renderSmokes();
  if (name !== 'smokes') stopSmoke();   // leaving the videos stops the one playing
}
document.querySelectorAll('#lobbySubtabs button').forEach((b) => b.addEventListener('click', () => showSub(b.dataset.sub)));
setTimeout(() => showSub(lobbySub), 0);

// ---------- smoke lineups: one clip per smoke (cut from each video's chapters), one player, list beside it
let smokePick = null, smokePlaying = null, smokeArea = 'All', smokeAuto = false, smokeTimer = null;
const smokeCache = new Map();   // map key -> clips (or a pending promise)
const smokeLiveMap = () => { const l = state && state.lobby; return l && l.gameRunning !== false && l.map ? Lineups.key(l.map) : null; };
function stopSmoke() { clearTimeout(smokeTimer); smokeAuto = false; if ($('#smokeFrame') && $('#smokeFrame').querySelector('iframe')) { smokePlaying = null; renderSmokeFrame(); } }
const clipLen = (c) => (c.end ? c.end - (c.start || 0) : null);
function renderSmokeFrame(poster) {
  const f = $('#smokeFrame'); f.replaceChildren();
  const cur = smokePlaying || poster;
  if (smokePlaying) {
    const c = smokePlaying, q = new URLSearchParams({ autoplay: '1', rel: '0', modestbranding: '1', start: String(c.start || 0) });
    if (c.end) q.set('end', String(c.end));
    f.append(el('iframe', { src: `https://www.youtube-nocookie.com/embed/${c.id}?${q}`, allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen', allowfullscreen: 'true', referrerpolicy: 'strict-origin-when-cross-origin' }));
  } else if (poster) {
    f.append(el('div', { class: 'smokeposter', onclick: () => playSmoke(poster) }, el('img', { src: Lineups.thumb(poster.id), alt: '' }), el('span', { class: 'playbtn big' }, '▶')));
  } else f.append(el('div', { class: 'smokeposter empty muted' }, 'Pick a smoke'));
  $('#smokeNowTitle').textContent = cur ? `${cur.mapName} · ${cur.area && cur.area !== 'Other' ? cur.area + ' · ' : ''}${cur.title}` : '';
  $('#smokePop').disabled = !cur;
  $('#smokePop').onclick = () => { if (cur) { stopSmoke(); cf.playVideo({ id: cur.id, title: `${cur.mapName} — ${cur.video || cur.title}` }); } };
  document.querySelectorAll('#smokeList .smokeitem').forEach((x) => x.classList.toggle('on', !!cur && x.dataset.key === `${cur.id}@${cur.start}`));
}
function playSmoke(c) {   // replaces whatever was playing (one player only)
  smokePlaying = c; renderSmokeFrame();
  clearTimeout(smokeTimer);
  if (smokeAuto && clipLen(c)) smokeTimer = setTimeout(() => {   // Play all: next smoke in the list
    const list = smokeVisible(), i = list.findIndex((x) => x.id === c.id && x.start === c.start);
    if (i >= 0 && i < list.length - 1) playSmoke(list[i + 1]); else smokeAuto = false;
  }, (clipLen(c) + 1.5) * 1000);
}
let smokeShown = [];
const smokeVisible = () => smokeShown.filter((c) => smokeArea === 'All' || c.area === smokeArea);
function loadClips(k) {
  if (!smokeCache.has(k)) smokeCache.set(k, cf.smokeClips(k).then((cl) => { smokeCache.set(k, cl); return cl; }).catch(() => { smokeCache.delete(k); return []; }));
  return Promise.resolve(smokeCache.get(k));
}
async function renderSmokes() {
  if (!window.Lineups || !$('#smokeChips')) return;
  const live = smokeLiveMap(), cur = smokePick || live || 'all';
  const chips = $('#smokeChips'); chips.replaceChildren();
  const chip = (k, label) => el('button', { class: 'chip' + (k === cur ? ' on' : ''), onclick: () => { smokePick = k; smokeArea = 'All'; renderSmokes(); } }, label);
  chips.append(chip('all', 'All maps'), ...Object.entries(Lineups.MAPS).map(([k, m]) => chip(k, m.name + (k === live ? ' ●' : '') + (m.active ? '' : ' (reserve)'))));
  const keys = cur === 'all' || !Lineups.MAPS[cur] ? Object.keys(Lineups.MAPS) : [cur];
  const list = $('#smokeList'); list.replaceChildren(el('div', { class: 'muted small' }, 'Cutting the videos into smokes…'));
  const all = [];
  for (const k of keys) for (const c of await loadClips(k)) all.push({ ...c, mapKey: k, mapName: Lineups.MAPS[k].name });
  smokeShown = all;
  // area filter + play-all
  const areas = ['All', ...['A', 'Mid', 'B', 'Other', 'Full video'].filter((a) => all.some((c) => c.area === a))];
  if (!areas.includes(smokeArea)) smokeArea = 'All';
  const bar = el('div', { class: 'row smokeareas' }, areas.map((a) => el('button', { class: 'chip small' + (a === smokeArea ? ' on' : ''), onclick: () => { smokeArea = a; renderSmokes(); } }, a)),
    el('span', { class: 'rp-sp' }), el('button', { title: 'Play every smoke in this list, one after another', onclick: () => { const v = smokeVisible().filter(clipLen); if (v.length) { smokeAuto = true; playSmoke(v[0]); } } }, '▶ Play all'));
  list.replaceChildren(bar);
  let lastMap = null;
  for (const c of smokeVisible()) {
    if (keys.length > 1 && c.mapKey !== lastMap) { lastMap = c.mapKey; list.append(el('div', { class: 'smokegroup muted small' }, c.mapName + (c.mapKey === live ? ' · this match' : ''))); }
    const len = clipLen(c);
    list.append(el('div', { class: 'smokeitem', 'data-key': `${c.id}@${c.start}`, title: c.video || '', onclick: () => { smokeAuto = false; playSmoke(c); } },
      el('img', { src: Lineups.thumb(c.id), alt: '' }),
      el('div', {}, el('div', { class: 'sititle' }, c.title),
        el('div', { class: 'muted small' }, [c.area !== 'Other' ? c.area : null, len ? `${len} s` : 'full video', c.full ? null : 'from: ' + (c.video || '')].filter(Boolean).join(' · ')))));
  }
  if (!smokeVisible().length) list.append(el('p', { class: 'muted small' }, 'No smokes here yet.'));
  $('#smokeNewest').onclick = () => cf.openExternal(Lineups.newestUrl(keys.length === 1 ? cur : (live || 'mirage')));
  const first = smokeVisible()[0] || null;
  if (smokePlaying) renderSmokeFrame(); else renderSmokeFrame(first);
}
let smokeLive = null;
cf.on('lobby', (l) => {   // a new match switches the list to its map; leaving it goes back to all maps
  const live = l && l.gameRunning !== false && l.map ? l.map : null;
  if (live !== smokeLive) { smokeLive = live; smokePick = null; if (lobbySub === 'smokes') renderSmokes(); }
});

// ---------- inhouse: map pick (also weighs each player's rating on that map)
function balMapName() { return bal.map && window.Lineups && Lineups.MAPS[bal.map] ? Lineups.MAPS[bal.map].name : (bal.map || ''); }
(function setupBalMap() {
  const sel = $('#balMap'); if (!sel || !window.Lineups) return;
  sel.append(el('option', { value: '' }, 'Any map'), ...Object.entries(Lineups.MAPS).filter(([, m]) => m.active).map(([k, m]) => el('option', { value: k }, m.name)));
  const setMap = async (k) => {
    bal.map = k || null; bal.mapStats = null; sel.value = k || '';
    if (bal.map) { try { bal.mapStats = await cf.mapStats(bal.map); } catch (e) { log(e.message); } }
    if (bal.data) { renderBalPlayers(); if (bal.last) makeTeams(); }
  };
  sel.onchange = () => setMap(sel.value);
  $('#balRandMap').onclick = () => { const pool = Object.entries(Lineups.MAPS).filter(([k, m]) => m.active && k !== bal.map).map(([k]) => k); setMap(pool[Math.floor(Math.random() * pool.length)]); };
})();

// ---------- Settings: App settings · Best game settings
document.querySelectorAll('#setSubtabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('#setSubtabs button').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('#tab-settings .sset').forEach((x) => x.classList.toggle('hidden', x.id !== 'sset-' + b.dataset.sset));
  if (b.dataset.sset === 'game' && !gs.pc) detectGamePc();
}));
const gs = { pc: null, goal: (() => { try { return localStorage.getItem('gsGoal') || 'balanced'; } catch (_) { return 'balanced'; } })(), res: null };
try { const d = localStorage.getItem('gsDpi'); if (d) $('#gsDpi').value = d; } catch (_) {}
async function detectGamePc() {
  $('#gsPc').textContent = 'Detecting…';
  try { gs.pc = await cf.detectPc(); } catch (e) { $('#gsPc').textContent = 'Could not read this PC: ' + (e.message || e); return; }
  renderGameSettings();
}
function renderGameSettings() {
  if (!gs.pc || !window.Advisor) return;
  const pc = gs.pc, dpi = Number($('#gsDpi').value) || null;
  const res = gs.res = Advisor.advise(pc, gs.goal, dpi);
  const tierName = { high: 'High-end', mid: 'Mid-range', low: 'Entry-level' }[res.tier];
  $('#gsPc').replaceChildren(
    el('div', { class: 'gspc' },
      el('div', {}, el('span', { class: 'muted small' }, 'Graphics'), el('b', {}, pc.gpu + (pc.vramGB ? ` · ${pc.vramGB} GB` : ''))),
      el('div', {}, el('span', { class: 'muted small' }, 'Processor'), el('b', {}, `${pc.cpu} · ${pc.threads} threads`)),
      el('div', {}, el('span', { class: 'muted small' }, 'Memory'), el('b', {}, `${pc.ramGB} GB`)),
      el('div', {}, el('span', { class: 'muted small' }, 'Monitor'), el('b', {}, `${pc.width || '?'}×${pc.height || '?'} · ${pc.refresh || '?'} Hz`)),
      el('div', {}, el('span', { class: 'muted small' }, 'For CS2'), el('span', { class: 'badge ' + (res.tier === 'high' ? 'approved' : res.tier === 'mid' ? 'limited' : 'rejected') }, tierName))));
  const goals = $('#gsGoals'); goals.replaceChildren(...Object.entries(Advisor.GOALS).map(([k, g]) =>
    el('button', { class: 'chip' + (k === gs.goal ? ' on' : ''), onclick: () => { gs.goal = k; try { localStorage.setItem('gsGoal', k); } catch (_) {} renderGameSettings(); } }, g.label)));
  $('#gsGoalBlurb').textContent = Advisor.GOALS[gs.goal].blurb;
  $('#gsVideo').replaceChildren(...res.video.map((x) => el('tr', {}, el('td', {}, x.name), el('td', {}, el('b', {}, x.value)), el('td', { class: 'muted small' }, x.why))));
  $('#gsTips').replaceChildren(...res.tips.map((t) => el('li', {}, t)));
  renderGsCfg();
}
const gsParts = () => [...document.querySelectorAll('#gsParts input:checked')].map((x) => x.dataset.part);
function renderGsCfg() { if (gs.res) $('#gsCfg').textContent = Advisor.cfgText(gs.res, gsParts()); }
document.querySelectorAll('#gsParts input').forEach((x) => x.addEventListener('change', renderGsCfg));
$('#gsDpi').addEventListener('input', () => { try { localStorage.setItem('gsDpi', $('#gsDpi').value); } catch (_) {} renderGameSettings(); });
$('#gsDetect').onclick = detectGamePc;
$('#gsCopy').onclick = () => { cf.copy($('#gsCfg').textContent); $('#gsMsg').textContent = 'Copied.'; };
$('#gsApply').onclick = async () => {
  if (!gs.res) return;
  if (!confirm('Save these settings as a game config in your CS2 folder?\n\n• CS2 loads it every time it starts.\n• Your current settings are backed up first (cheaterflag_backup.cfg) — "Undo" puts them back.\n• CS2\'s own settings files are not edited.')) return;
  try {
    const r = await cf.applyGameSettings(Advisor.cfgText(gs.res, gsParts()));
    $('#gsMsg').textContent = `Saved to ${r.file}. ${r.backedUp ? 'Your current settings were backed up. ' : 'Your earlier backup is kept. '}Restart CS2, or type exec cheaterflag_settings in the console to load it now.`;
    gsStatus();
  } catch (e) { $('#gsMsg').textContent = e.message || String(e); }
};
$('#gsUndo').onclick = async () => {
  try {
    const r = await cf.applyGameSettings(null);
    $('#gsMsg').textContent = r.restored ? 'Your own settings load next time CS2 starts (or type exec cheaterflag_backup in the console now). After that CheaterFlag loads nothing.'
      : 'Removed — no backup was found, so CS2 keeps whatever it has saved.';
    gsStatus();
  } catch (e) { $('#gsMsg').textContent = e.message || String(e); }
};
$('#gsShow').onclick = () => cf.showGameSettingsFile().catch((e) => { $('#gsMsg').textContent = e.message || String(e); });
async function gsStatus() {
  try {
    const st = await cf.gameSettingsStatus();
    $('#gsUndo').disabled = !st.backup && !st.applied;
    if (!$('#gsMsg').textContent) $('#gsMsg').textContent = st.applied ? 'Suggested settings are saved to CS2 and load at start. Your own settings are backed up — Undo restores them.' : '';
  } catch (_) {}
}
gsStatus();
