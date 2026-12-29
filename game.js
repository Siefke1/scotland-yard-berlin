// Game rules. No sockets, files or timers in here: functions change a lobby and return
// the messages to send as [{ to: playerId, event, data }]. server.js delivers them.
const crypto = require('crypto');

const FRESH_MS = 2 * 60 * 1000; // older GPS fixes can't cause a catch

function meters(a, b) {
  const r = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * r / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

const msg = (to, event, data) => ({ to: to.id, event, data });
const notice = (to, text) => msg(to, 'notice', text);

// Newest usable position: a recent accurate one, otherwise the latest rough one.
const best = p => (p.pos && Date.now() - p.pos.at < 30000) ? p.pos : p.seen || p.pos;
const live = p => Boolean(p.exposed) || Boolean(p.pinged) || p.trailUntil > Date.now();

// Recorded for the review after the game: each route and where bonuses were used.
// Only summary() hands this out, and only once the game is over.
const TRACK_STEP_M = 30, TRACK_MAX = 3000;
function record(p, { lat, lng }) {
  const track = p.track ??= [];
  const last = track[track.length - 1];
  if (track.length >= TRACK_MAX || (last && meters({ lat: last[0], lng: last[1] }, { lat, lng }) < TRACK_STEP_M)) return;
  track.push([+lat.toFixed(5), +lng.toFixed(5), Date.now()]);
}
function logEvent(l, p, type, extra = {}) {
  const at = best(p);
  (l.log ??= []).push({ t: Date.now(), name: p.name, role: p.role, type, lat: at?.lat, lng: at?.lng, ...extra });
}

// Bonus cooldowns in minutes (0 = once per game).
const COOL = {
  sonar: { role: 'hunter', min: 10 }, scan: { role: 'hunter', min: 15 }, trail: { role: 'hunter', min: 0 },
  bluff: { role: 'hunted', min: 10 }, dive: { role: 'hunted', min: 0 }, decoy: { role: 'hunted', min: 0 }
};

// Ringbahn track (S41) from OpenStreetMap, simplified to within 10 m of the rails [lat, lng].
const RING = [[52.54916,13.39],[52.54969,13.40977],[52.54929,13.41505],[52.54778,13.41997],[52.54469,13.42604],[52.54348,13.42949],
  [52.54215,13.43407],[52.537,13.4468],[52.53602,13.44812],[52.52817,13.456],[52.52604,13.4584],[52.52531,13.45987],
  [52.524,13.46373],[52.5228,13.4684],[52.52214,13.46955],[52.5214,13.47031],[52.51399,13.47505],[52.51162,13.47564],
  [52.51046,13.47554],[52.50952,13.47493],[52.5039,13.46929],[52.50107,13.46835],[52.49823,13.46706],[52.49406,13.46176],
  [52.49031,13.45906],[52.48926,13.45873],[52.48623,13.45879],[52.47423,13.45633],[52.47326,13.45581],[52.4723,13.45491],
  [52.47169,13.45408],[52.4711,13.45274],[52.46898,13.44021],[52.46673,13.42383],[52.46608,13.42011],[52.46499,13.40807],
  [52.46494,13.40514],[52.46536,13.40204],[52.46621,13.39886],[52.46712,13.39624],[52.4694,13.39082],[52.47112,13.38413],
  [52.47184,13.37952],[52.47195,13.37146],[52.47229,13.36933],[52.47286,13.36802],[52.47367,13.36697],[52.47654,13.3652],
  [52.47766,13.36405],[52.47872,13.36174],[52.47977,13.35818],[52.47987,13.35673],[52.4797,13.35339],[52.4793,13.35128],
  [52.47829,13.3475],[52.4781,13.34605],[52.47816,13.34041],[52.47772,13.3319],[52.47766,13.32499],[52.47771,13.31947],
  [52.47801,13.31696],[52.4785,13.31502],[52.47923,13.31331],[52.48188,13.3093],[52.49149,13.29633],[52.49398,13.2935],
  [52.49858,13.28703],[52.49987,13.28493],[52.5017,13.28328],[52.50345,13.28244],[52.50581,13.28266],[52.50705,13.28315],
  [52.51056,13.2856],[52.51259,13.28624],[52.51402,13.28609],[52.51881,13.2843],[52.52543,13.28266],[52.52628,13.28276],
  [52.52718,13.28328],[52.52787,13.28402],[52.52846,13.28507],[52.52918,13.2876],[52.52962,13.29433],[52.53427,13.32877],
  [52.53699,13.35048],[52.53739,13.3545],[52.53782,13.35595],[52.5446,13.37123],[52.5473,13.37766],[52.54817,13.38116]]
  .map(([lat, lng]) => ({ lat, lng }));
const AREA_SLACK_M = 150; // GPS noise, e.g. in trains and cuttings

function playArea({ areaOn, areaType, areaCenter, areaKm }) {
  if (areaOn === false) return null;
  if (areaType !== 'circle') return { name: 'Ringbahn', points: RING };
  const [lat, lng] = String(areaCenter || '').split(',').map(Number);
  // Same box as the map's maxBounds in app.js: a centre outside it can't be shown.
  if (!(lat >= 52.33 && lat <= 52.69 && lng >= 13.05 && lng <= 13.80)) {
    return { error: 'Mittelpunkt ungültig. Gib Breite und Länge in Berlin an, z. B. 52.52, 13.405.' };
  }
  const km = Math.min(30, Math.max(0.3, Number(areaKm) || 3));
  const points = Array.from({ length: 48 }, (_, i) => ({
    lat: lat + km / 111.2 * Math.cos(i * Math.PI / 24),
    lng: lng + km / (111.2 * Math.cos(lat * Math.PI / 180)) * Math.sin(i * Math.PI / 24)
  }));
  return { name: `Kreis mit ${km} km Radius`, points };
}

function isOutside(area, pos) {
  const k = Math.cos(pos.lat * Math.PI / 180);
  let inside = false, nearest = Infinity;
  area.points.forEach((a, i) => {
    const b = area.points[(i + 1) % area.points.length];
    if ((a.lat > pos.lat) !== (b.lat > pos.lat) && pos.lng < a.lng + (pos.lat - a.lat) / (b.lat - a.lat) * (b.lng - a.lng)) inside = !inside;
    // distance to this edge
    const dx = (b.lng - a.lng) * k, dy = b.lat - a.lat;
    const t = Math.max(0, Math.min(1, ((pos.lng - a.lng) * k * dx + (pos.lat - a.lat) * dy) / (dx * dx + dy * dy)));
    nearest = Math.min(nearest, meters(pos, { lat: a.lat + t * dy, lng: a.lng + t * (b.lng - a.lng) }));
  });
  return !inside && nearest > AREA_SLACK_M;
}

const TRANSPORTS = ['U-Bahn', 'S-Bahn', 'Bus', 'Zu Fuß'];
const startTransport = l => l.transports.includes('Zu Fuß') ? 'Zu Fuß' : l.transports[0];
// Turns the admin's form into safe values; anything missing keeps the default.
function settings({ transports, boni, bluffMin, trailSec, sonarFactor, sonarSec, headMin, sonarTeam, stations }) {
  const num = (v, def, lo, hi) => v === '' || v == null || isNaN(v) ? def : Math.min(hi, Math.max(lo, Number(v)));
  const allowed = TRANSPORTS.filter(t => !Array.isArray(transports) || transports.includes(t));
  return {
    transports: allowed.length ? allowed : TRANSPORTS,
    boni: Object.fromEntries(Object.entries(COOL).map(([id, c]) =>
      [id, { on: boni?.[id]?.on !== false, min: num(boni?.[id]?.min, c.min, 0, 180) }])),
    bluffMin: num(bluffMin, 2, 1, 60),
    trailSec: num(trailSec, 90, 10, 600),
    sonarFactor: num(sonarFactor, 10, 1.5, 10),
    sonarSec: num(sonarSec, 60, 10, 600),
    sonarTeam: sonarTeam === true,
    headMin: num(headMin, 1, 0, 60),
    stations: stations !== false // station names under the markers
  };
}

// A new lobby from the admin's form, or { error }.
function createLobby(code, hostKey, options = {}) {
  const { minutes, mode, radius, interval } = options;
  const area = playArea(options);
  if (area?.error) return area;
  return { code, hostKey, lastActive: Date.now(), status: 'waiting', players: new Map(),
    intervalMs: Math.min(60, Math.max(1, Number(interval) || 2)) * 60000,
    mode: mode === 'catch' ? 'catch' : 'reveal',
    ...settings(options),
    area,
    radius: Math.min(1000, Math.max(20, Number(radius) || 100)),
    minutes: Math.max(0, Number(minutes) || 0), chats: { hunter: [], hunted: [], all: [] }, log: [] };
}

// A decoy placed during the head start appears as the hunt begins, otherwise at the next update.
const decoyDue = l => (l.huntTold ? l.nextReveal : l.huntAt);
function showDecoy(p) {
  p.shown = { ...p.decoy, at: Date.now(), acc: 10 };
  p.decoy = null;
  p.frozen = p.pending = false;
  p.decoyShownAt = p.shown.at; // lets the owner see that the decoy is on the map
}

// Running bonus timers this player may see. Filtered here, so secrets never reach other phones.
function timersFor(l, me) {
  if (l.status !== 'running' || me.caught) return [];
  const now = Date.now(), list = [], hunter = me.role === 'hunter';
  const add = (key, label, until, total, extra) => { if (until > now) list.push({ key, label, until, total, ...extra }); };
  add('sonar', 'Sonar', l.sonarUntil, l.sonarSec * 1000);
  for (const p of l.players.values()) {
    if (p.role !== 'hunted' || p.caught) continue;
    const own = p === me;
    if (hunter || own) {
      add('trail' + p.id, own ? 'Fährte: du bist live' : `Fährte: ${p.name}`, p.trailUntil, l.trailSec * 1000);
      // One timer for the whole dive: it runs until a new location arrives again.
      if (p.frozen && !live(p)) {
        const until = l.nextReveal + (p.skip ? l.intervalMs : 0);
        add('dive' + p.id, own ? 'Untergetaucht' : `${p.name} untergetaucht`, until, until - p.diveAt);
      }
    }
    if (!own) continue; // bluff and decoy are secrets of their owner
    add('bluff', 'Bluff', p.fakeUntil, l.bluffMin * 60000, { transport: p.fake }); // reminds the owner what they chose
    if (p.decoy) add('decoy', 'Köder erscheint in', decoyDue(l), decoyDue(l) - p.decoyAt);
    else if (p.shown && p.shown.at === p.decoyShownAt) add('decoyOn', 'Köder aktiv', l.nextReveal, l.intervalMs);
  }
  return list;
}

// What one player may know. Each player gets their own view, so hidden positions never leave the server.
function view(lobby, me) {
  const players = [...lobby.players.values()].map(p => ({
    name: p.name, role: p.role, caught: p.caught, me: p === me,
    outside: p === me && lobby.status === 'running' && !p.caught && Boolean(lobby.area && p.pos) && isOutside(lobby.area, p.pos),
    frozen: (me.role === 'hunter' || p === me) && Boolean(p.frozen) && !live(p),
    transport: p === me ? p.transport : p.frozen ? null : p.fakeUntil > Date.now() ? p.fake : p.transport,
    decoy: p !== me ? undefined : p.decoy ? { ...p.decoy, waiting: true }
      : p.shown && p.shown.at === p.decoyShownAt ? p.shown : null,
    cool: p === me ? (p.role === 'hunter' ? lobby.cool : p.cool) : undefined,
    pos: p.caught ? null : (p === me || p.role === 'hunter' || (live(p) && lobby.status === 'running')) ? best(p) : p.shown,
    exposed: live(p) && lobby.status === 'running'
  }));
  return {
    code: lobby.code, status: lobby.status, nextReveal: lobby.nextReveal,
    timers: timersFor(lobby, me), now: Date.now(), areaName: lobby.area?.name, huntAt: lobby.huntAt, headMin: lobby.headMin, minutes: lobby.minutes, transports: lobby.transports, boni: lobby.boni, bluffMin: lobby.bluffMin, trailSec: lobby.trailSec, sonarTeam: lobby.sonarTeam, sonarFactor: lobby.sonarFactor, sonarSec: lobby.sonarSec, interval: lobby.intervalMs / 60000, mode: lobby.mode, radius: lobby.radius, stations: lobby.stations !== false, endsAt: lobby.endsAt, winner: lobby.winner, players
  };
}
const views = lobby => [...lobby.players.values()].map(me => msg(me, 'state', view(lobby, me)));

function caughtNotices(lobby, prey) {
  return [...lobby.players.values()].map(p => notice(p, p === prey ? 'Du wurdest gefangen!' : `${prey.name} wurde gefangen!`));
}

function checkCatches(lobby) {
  const out = [];
  if (lobby.status !== 'running' || Date.now() < lobby.huntAt) return out; // head start
  const all = [...lobby.players.values()];
  const fresh = p => p.pos && Date.now() - p.pos.at < FRESH_MS;
  const hunters = all.filter(p => p.role === 'hunter' && fresh(p));
  const hunted = all.filter(p => p.role === 'hunted');
  for (const prey of hunted) {
    // In reveal mode Untertauchen also blocks going live, for as long as the dive lasts.
    const shielded = lobby.mode === 'reveal' && prey.frozen;
    const near = !shielded && !prey.caught && fresh(prey) && hunters.some(h => meters(h.pos, prey.pos) <= lobby.radius);
    if (lobby.mode === 'reveal') {
      if (near !== Boolean(prey.exposed)) lobby.dirty = true;
      prey.exposed = near;
      if (near) prey.shown = prey.pos; // marker stays where it was last seen
    } else if (near) {
      prey.caught = true;
      lobby.dirty = true;
      logEvent(lobby, prey, 'caught');
      out.push(...caughtNotices(lobby, prey));
    }
  }
  // Sonar widens what Team Jagd can see for a while. It never widens the catch distance.
  const sonar = lobby.sonarUntil > Date.now();
  // By default only the circle around the person who used it counts.
  const scanners = lobby.sonarTeam ? hunters : hunters.filter(h => h.id === lobby.sonarBy);
  for (const prey of hunted) {
    const pinged = sonar && !prey.caught && !prey.frozen && fresh(prey) &&
      scanners.some(h => meters(h.pos, prey.pos) <= lobby.radius * lobby.sonarFactor);
    if (pinged !== Boolean(prey.pinged)) lobby.dirty = true;
    prey.pinged = pinged;
    if (pinged) prey.shown = prey.pos;
  }
  if (hunted.every(p => p.caught)) { lobby.status = 'over'; lobby.winner = 'hunter'; }
  return out;
}

// Joining or rejoining. `current` is the player this connection already is, `connected(id)`
// tells whether a player's phone is online. Returns { player } or { error }.
function join(l, { name, role, id }, current, connected) {
  let p = l.players.get(id); // reconnecting player
  if (!p && current && l.players.has(current.id)) p = current; // second tap
  const clean = String(name || '').trim().slice(0, 20).toLowerCase();
  const twin = !p && [...l.players.values()].find(x => x.name.toLowerCase() === clean);
  if (twin) {
    if (twin.role !== role || connected(twin.id)) return { error: 'Dieser Name ist schon vergeben.' };
    p = twin; // same name and team, old device gone: take the entry over
  }
  if (!p) {
    name = String(name || '').trim().slice(0, 20);
    if (l.status !== 'waiting') return { error: 'Dieses Spiel läuft schon.' };
    if (!name || !['hunter', 'hunted'].includes(role)) return { error: 'Gib einen Namen ein und wähle eine Rolle.' };
    p = { id: crypto.randomUUID(), name, role, caught: false, pos: null, shown: null,
      transport: role === 'hunted' ? startTransport(l) : null };
    l.players.set(p.id, p);
  }
  return { player: p };
}

function leave(l, player) {
  l.players.delete(player.id);
  return checkCatches(l); // may end the game
}

// Returns { error } or {}.
function start(l) {
  if (l.status !== 'waiting') return { error: 'Das Spiel kann nicht gestartet werden.' };
  const roles = new Set([...l.players.values()].map(p => p.role));
  if (roles.size < 2) return { error: 'Beide Teams brauchen mindestens eine Person.' };
  l.status = 'running';
  l.log = [];
  for (const p of l.players.values()) { p.shown = best(p) || null; p.track = []; }
  l.huntAt = Date.now() + l.headMin * 60000;
  l.huntTold = !l.headMin;
  l.nextReveal = l.huntAt + l.intervalMs;
  if (l.minutes) l.endsAt = l.huntAt + l.minutes * 60000; // the limit starts after the head start
  return {};
}

// Everyone back to the waiting room with an empty chat, entries without a connected phone are dropped.
function reset(l, connected) {
  l.chats = { hunter: [], hunted: [], all: [] };
  Object.assign(l, { status: 'waiting', winner: null, endsAt: null, nextReveal: null, cool: {}, sonarUntil: 0, huntAt: 0, log: [] });
  for (const p of [...l.players.values()]) {
    if (!connected(p.id)) l.players.delete(p.id);
    else Object.assign(p, { transport: p.role === 'hunted' ? startTransport(l) : null, caught: false, shown: null, pending: false, exposed: false, cool: {}, decoy: null, fakeUntil: 0, trailUntil: 0, pinged: false, skip: false, frozen: false, track: [] });
  }
  return [...l.players.values()].map(p => msg(p, 'chatLog', { team: [], all: [] })); // phones clear their chat
}

function setTransport(l, player, mode) {
  if (player.role !== 'hunted' || !l.transports.includes(mode)) return false;
  player.transport = mode;
  return true;
}

// null: ignored. { out }: refused, with a notice. { out, fx }: used; `out` goes before the
// new state, `fx` (the animation) after it, and only to phones that may know about the bonus.
function useBonus(lobby, player, { type, target, mode, lat, lng } = {}) {
  if (player.caught || lobby.status !== 'running') return null;
  const now = Date.now();
  const hunter = player.role === 'hunter';
  const cool = hunter ? (lobby.cool ??= {}) : (player.cool ??= {});
  const all = [...lobby.players.values()];
  const hunted = all.filter(p => p.role === 'hunted' && !p.caught);
  const open = hunted.filter(p => !p.frozen); // Untertauchen protects against everything
  const out = [];
  const tell = (role, text) => all.filter(p => p.role === role && !p.caught).forEach(p => out.push(notice(p, text)));
  const fail = text => ({ out: [notice(player, text)] });
  if (hunter && lobby.huntAt > now) return fail('Team Flucht hat noch Vorsprung.');
  if ((COOL[type]?.role !== player.role) || cool[type] > now || !lobby.boni[type].on) return null;
  if (hunter && hunted.some(p => p.trailUntil > now)) return fail('Eine Fährte läuft noch.');
  if (hunter && lobby.sonarUntil > now) return fail('Das Sonar läuft noch.');
  if (!hunter && (player.frozen || player.fakeUntil > now || player.decoy)) return fail('Du hast schon einen aktiven Bonus.');

  if (type === 'sonar') {
    lobby.sonarUntil = now + lobby.sonarSec * 1000;
    lobby.sonarBy = player.id;
    out.push(...checkCatches(lobby));
    const found = hunted.filter(p => p.pinged).length;
    tell('hunter', `Sonar von ${player.name}: ${lobby.sonarSec} Sekunden lang ${Math.round(lobby.radius * lobby.sonarFactor)} m Sichtweite ${lobby.sonarTeam ? 'um das ganze Team' : 'um ' + player.name}. Gerade gefunden: ${found}.`);
    tell('hunted', `Team Jagd nutzt das Sonar: ${lobby.sonarSec} Sekunden lang größere Sichtweite!`);
  } else if (type === 'scan') {
    for (const p of open) if (best(p)) p.shown = best(p);
    const safe = hunted.filter(p => p.frozen).map(p => p.name);
    tell('hunter', 'Scan: Standorte aktualisiert.' + (safe.length ? ` Untergetaucht: ${safe.join(', ')}.` : ''));
    tell('hunted', 'Team Jagd hat einen Scan genutzt.');
  } else if (type === 'trail') {
    const prey = hunted.find(p => p.name === target);
    if (!prey) return null;
    if (prey.frozen) return fail(`${prey.name} ist untergetaucht.`);
    prey.trailUntil = now + lobby.trailSec * 1000;
    tell('hunter', `Fährte: ${prey.name} ist ${lobby.trailSec} Sekunden live.`);
    out.push(notice(prey, 'Team Jagd folgt deiner Fährte: du bist ' + lobby.trailSec + ' Sekunden live!'));
  } else if (type === 'bluff') {
    if (!lobby.transports.includes(mode)) return null;
    player.fake = mode;
    player.fakeUntil = now + lobby.bluffMin * 60000;
    out.push(notice(player, `Bluff aktiv: ${lobby.bluffMin} Minuten sehen alle „${mode}“.`));
  } else if (type === 'dive') {
    player.skip = player.frozen = true;
    player.pending = false;
    player.trailUntil = 0;
    player.diveAt = now;
    tell('hunter', `${player.name} ist untergetaucht.`);
    out.push(...checkCatches(lobby));
  } else if (type === 'decoy') {
    const me = best(player);
    if (!me || !Number.isFinite(lat) || !Number.isFinite(lng) || meters(me, { lat, lng }) > 1000) {
      return fail('Der Köder muss höchstens 1 km von dir entfernt sein.');
    }
    player.decoy = { lat, lng };
    player.decoyAt = now;
    out.push(notice(player, lobby.huntTold ? 'Köder gelegt: er erscheint beim nächsten Update.'
      : 'Köder gelegt: er erscheint, sobald der Vorsprung endet.'));
  }
  logEvent(lobby, player, type, type === 'trail' ? { target } : type === 'bluff' ? { mode }
    : type === 'decoy' ? { lat, lng } : {}); // a decoy is shown where it lay
  cool[type] = lobby.boni[type].min ? now + lobby.boni[type].min * 60000 : Number.MAX_SAFE_INTEGER; // 0 = only once
  const secret = ['bluff', 'dive', 'decoy'].includes(type);
  const fx = all
    .filter(p => !p.caught && !(secret && p !== player) && !(type === 'trail' && p.role !== 'hunter' && p.name !== target))
    .map(p => msg(p, 'fx', { type, target, mode, lat, lng, by: player.name }));
  return { out, fx };
}

// Reveal mode has no automatic catch, so the hunted report it themselves. Returns null if not allowed.
function reportCaught(lobby, player) {
  if (player.role !== 'hunted' || lobby.mode !== 'reveal' || lobby.status !== 'running' || player.caught) return null;
  player.caught = true;
  player.exposed = false;
  logEvent(lobby, player, 'caught');
  if ([...lobby.players.values()].every(p => p.role !== 'hunted' || p.caught)) {
    lobby.status = 'over';
    lobby.winner = 'hunter';
  }
  return caughtNotices(lobby, player);
}

function chat(lobby, player, { channel, text } = {}) {
  text = String(text || '').trim().slice(0, 200);
  if (!text || !['team', 'all'].includes(channel)) return [];
  if (channel === 'team' && player.caught) return [];
  const entry = { name: player.name, text };
  const log = lobby.chats[channel === 'all' ? 'all' : player.role];
  log.push(entry);
  if (log.length > 50) log.shift();
  return [...lobby.players.values()]
    .filter(p => channel === 'all' || p.role === player.role)
    .map(p => msg(p, 'chat', { channel, ...entry }));
}

// Returns null for an unusable fix.
function updatePosition(lobby, player, { lat, lng, acc } = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (!Number.isFinite(acc)) acc = 999; // unknown accuracy counts as rough
  player.seen = { lat, lng, acc, at: Date.now() };
  if (acc <= 60) player.pos = player.seen;
  if (lobby.status === 'running' && !player.caught && acc <= 100) record(player, player.seen);
  if (player.pending) { player.shown = player.seen; player.pending = false; }
  // No GPS fix yet at the start: reveal the first one that arrives.
  if (lobby.status === 'running' && !player.shown) player.shown = player.seen;
  const out = checkCatches(lobby);
  lobby.dirty = true;
  return out;
}

// Once a second: time limit, bonus expiry, end of head start and the regular location update.
// Sets lobby.dirty when the players need a new state.
function tick(l) {
  const out = [];
  if (l.status === 'running' && l.endsAt && Date.now() >= l.endsAt) {
    l.status = 'over';
    l.winner = 'hunted';
    l.dirty = true;
  }
  for (const p of l.players.values()) {
    if (!p.trailUntil) continue;
    if (Date.now() < p.trailUntil && best(p)) p.shown = best(p);
    else if (Date.now() >= p.trailUntil) p.trailUntil = 0;
    l.dirty = true;
  }
  if (l.status === 'running' && !l.huntTold && Date.now() >= l.huntAt) {
    l.huntTold = l.dirty = true;
    for (const p of l.players.values()) {
      if (p.decoy) showDecoy(p);
      out.push(notice(p, 'Der Vorsprung ist vorbei: die Jagd beginnt!'));
    }
  }
  out.push(...checkCatches(l));
  if (l.status !== 'running' || Date.now() < l.nextReveal) return out;
  for (const p of l.players.values()) {
    if (p.skip) p.skip = false;
    else if (p.decoy) showDecoy(p);
    else {
      p.frozen = false;
      const now = best(p);
      if (now) p.shown = now;
      p.pending = !now || Date.now() - now.at > 30000; // show the next fix as soon as it arrives
    }
  }
  l.nextReveal += l.intervalMs;
  out.push(...checkCatches(l));
  l.dirty = true;
  return out;
}

// Everyone's route and bonus uses, for the review. Null while the game is still on.
function summary(l) {
  if (l.status !== 'over') return null;
  return {
    players: [...l.players.values()].map(p => ({ name: p.name, role: p.role, caught: p.caught, track: p.track || [] })),
    events: (l.log || []).filter(e => Number.isFinite(e.lat) && Number.isFinite(e.lng))
  };
}

module.exports = {
  meters, playArea, isOutside, createLobby, view, views, checkCatches,
  join, leave, start, reset, setTransport, useBonus, reportCaught, chat, updatePosition, tick, summary
};
