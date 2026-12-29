const $ = id => document.getElementById(id);
const SERVER = window.SERVER_URL || ''; // see config.js
const socket = SERVER ? io(SERVER) : io();
const load = key => JSON.parse(localStorage.getItem(key) || 'null');
const save = (key, v) => localStorage.setItem(key, JSON.stringify(v));
let session = load('session'), host = load('host');
let map, state, skew = 0, centered = false, watching = false, gpsError = '';
const markers = new Map();

fetch(SERVER + '/config').then(r => r.json()).then(({ token }) => {
  if (!token) return ($('bar').textContent = 'Kein Mapbox-Token: setze MAPBOX_TOKEN auf dem Server.');
  mapboxgl.accessToken = token;
  map = new mapboxgl.Map({ container: 'map', style: 'mapbox://styles/mapbox/outdoors-v12', center: [13.4, 52.52], zoom: 12,
    clickTolerance: DEV ? 12 : 3, // faking a location: a slightly shaky click still counts
    maxBounds: [[13.05, 52.33], [13.80, 52.69]] // Berlin: no zooming or panning beyond
  });
  // North stays up: no rotating or tilting by mouse, touch or keyboard.
  map.dragRotate.disable();
  map.touchPitch.disable();
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.on('load', () => { drawMarkers(); addLines(); mapReady = true; drawArea(); drawBaseMap(); drawBuses(); });
  map.on('click', fakeClick);
  map.on('moveend', () => { drawMarkers(); drawBubbles(); }); // after zooming, groups may merge or split
  map.on('error', e => {
    if ([401, 403].includes(e.error?.status)) $('bar').textContent = 'Mapbox-Token ungültig: prüfe MAPBOX_TOKEN auf dem Server.';
  });
});

const invite = new URLSearchParams(location.search).get('code');
$('code').value = invite || session?.code || '';
if (invite && session && session.code !== invite.toUpperCase()) session = null;

// Runs on first load and after every dropped connection.
socket.on('connect', () => {
  if (host) socket.emit('host', host);
  if (session) join(session);
});

function join(data) {
  $('joinBtn').disabled = true;
  socket.emit('join', data, res => {
    $('joinBtn').disabled = false;
    if (res.error) {
      localStorage.removeItem('session');
      session = null;
      $('panel').hidden = false;
      $('bar').textContent = res.error;
      return;
    }
    session = res;
    save('session', res);
    $('panel').hidden = true;
    startGps();
  });
}

$('joinBtn').onclick = () => join({ code: $('code').value.trim(), name: $('name').value, role: $('role').value });

// Play-area fields, shared by the preview and the create form.
const areaOptions = () => ({ areaOn: $('areaOn').checked, areaType: $('areaType').value, areaCenter: $('areaCenter').value, areaKm: $('areaKm').value });
function previewArea() {
  $('areaSettings').hidden = !$('areaOn').checked;
  $('circleSettings').hidden = $('areaType').value !== 'circle';
  if (session || !$('admin').open) return; // in a game, the game's own area is shown
  socket.emit('previewArea', areaOptions(), res => {
    if (res.error) return ($('bar').textContent = res.error);
    $('bar').textContent = 'Vorschau: Spielfeld auf der Karte.';
    area = res.points;
    drawArea();
    if (area && map) {
      const lngs = area.map(p => p.lng), lats = area.map(p => p.lat);
      map.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 20 });
    }
  });
}
for (const id of ['areaOn', 'areaType', 'areaCenter', 'areaKm']) $(id).addEventListener('change', previewArea);
$('admin').addEventListener('toggle', previewArea);

$('createBtn').onclick = () => socket.emit('create', { password: $('password').value, minutes: $('minutes').value, custom: $('custom').value, mode: $('mode').value, radius: $('radius').value, interval: $('interval').value,
  transports: [...document.querySelectorAll('[data-transport]:checked')].map(c => c.dataset.transport),
  boni: Object.fromEntries([...document.querySelectorAll('[data-bonus]')].map(c =>
    [c.dataset.bonus, { on: c.checked, min: document.querySelector(`[data-cool="${c.dataset.bonus}"]`).value }])),
  bluffMin: $('bluffMin').value, trailSec: $('trailSec').value, sonarFactor: $('sonarFactor').value, sonarSec: $('sonarSec').value, sonarTeam: $('sonarTeam').checked,
  ...areaOptions(), headMin: $('headMin').value, stations: $('stations').checked }, res => {
  if (res.error) return ($('bar').textContent = res.error);
  host = res;
  save('host', res);
  $('code').value = res.code;
  socket.emit('host', res);
  $('bar').textContent = 'Spiel ' + res.code + ' erstellt. Tritt unten bei, um mitzuspielen.';
});

$('startBtn').onclick = () => socket.emit('start', host, res => {
  if (res.error) alert(res.error);
});

socket.on('host', info => {
  $('host').hidden = info.status !== 'waiting' || !$('panel').hidden;
  $('hostInfo').textContent = `Code ${info.code}, ${info.count} dabei`;
});

// Development only (page opened on localhost): the menu switches to a fake location set by clicking the map.
// null = real GPS, {} = waiting for the first click. Kept per tab, so it survives a reload.
const DEV = ['localhost', '127.0.0.1'].includes(location.hostname);
let fake = DEV ? JSON.parse(sessionStorage.getItem('fake')) : null;
const sendFake = () => { if (fake?.lat) socket.emit('pos', { ...fake, acc: 10 }); };
function setFake(value) {
  fake = value;
  sessionStorage.setItem('fake', JSON.stringify(fake));
  $('fakeBtn').textContent = 'Dev: Standort faken ' + (fake ? 'beenden' : '(Klick auf Karte)');
  document.body.classList.toggle('faking', Boolean(fake));
  drawBar();
}
function fakeClick(e) {
  if (!fake || picking || review || !watching) return; // `picking`: this click places a decoy
  gpsError = '';
  setFake({ lat: e.lngLat.lat, lng: e.lngLat.lng });
  sendFake();
  const me = state && myself();
  if (!me || me.caught) return;
  me.pos = { ...fake, acc: 10, at: Date.now() + skew }; // move the marker now, the server confirms within a second
  drawMarkers();
}
$('fakeBtn').hidden = !DEV;
$('fakeBtn').onclick = () => { setFake(fake ? null : {}); $('menu').hidden = true; };
setFake(fake);

function sendPos(coords) {
  if (fake || coords.accuracy > 500) return;
  socket.volatile.emit('pos', { lat: coords.latitude, lng: coords.longitude, acc: coords.accuracy });
}

// A phone that isn't moving may report nothing new, so repeat the last position.
setInterval(() => {
  if (watching && fake) return sendFake(); // also in a hidden window, to test with two of them
  if (!watching || document.hidden) return;
  // Measure again: never repeat an old position, it may no longer be true.
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => sendPos(coords),
    () => {},
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
  );
}, 20000);

function startGps() {
  keepAwake();
  if (watching) return;
  watching = true;
  navigator.geolocation.watchPosition(
    ({ coords }) => {
      gpsError = '';
      sendPos(coords);
      if (coords.accuracy <= 500 && map && !centered && !fake) {
        centered = true;
        map.jumpTo({ center: [coords.longitude, coords.latitude], zoom: 15 });
      }
    },
    () => { if (!fake) gpsError = 'Kein Standort. Erlaube den Zugriff und lade die Seite neu.'; },
    { enableHighAccuracy: true, maximumAge: 2000 }
  );
}

function keepAwake() {
  navigator.wakeLock?.request('screen').catch(() => {});
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && session) keepAwake();
});

socket.on('state', s => {
  const out = x => x?.players.some(p => p.me && p.outside);
  if (out(s) && !out(state)) navigator.vibrate?.([300, 150, 300]);
  const exposedNow = x => x?.players.some(p => p.me && p.role === 'hunted' && p.exposed);
  if (exposedNow(s) && !exposedNow(state)) navigator.vibrate?.(500);
  state = s;
  skew = s.now - Date.now();
  if (s.status !== 'waiting') $('host').hidden = true;
  drawMarkers();
  drawBubbles();
  drawBar();
  drawTransport();
  drawOver();
  drawTimers();
  drawDecoy();
  drawLobby();
  drawBaseMap();
  drawBuses();
  if (s.status === 'waiting') { overShown = false; $('over').hidden = true; }
  $('menuBtn').hidden = false;
  $('resetBtn').hidden = host?.code !== s.code;
});

// Tells players when a marker is rough (≈) or old.
function age(pos) {
  const min = Math.floor((Date.now() + skew - pos.at) / 60000);
  return (pos.acc > 60 ? ' ≈' : '') + (min >= 1 ? ` · ${min} min` : '');
}

function drawMarkers() {
  if (!map || !state) return;
  const seen = new Set(), shown = [];
  state.players.forEach((p, i) => {
    if (!p.pos) return;
    seen.add(i);
    let m = markers.get(i);
    if (!m) {
      const el = document.createElement('div');
      el.append(document.createElement('span'));
      m = new mapboxgl.Marker({ element: el }).setLngLat([p.pos.lng, p.pos.lat]).addTo(map);
      markers.set(i, m);
    }
    const el = m.getElement();
    el.classList.remove('hunter', 'hunted');
    el.classList.add('dot', p.role);
    el.classList.toggle('me', p.me);
    m.setLngLat([p.pos.lng, p.pos.lat]);
    shown.push({ i, p, el, station: state.stations && stationAt(p.pos), pt: map.project([p.pos.lng, p.pos.lat]) });
  });
  drawLabels(shown);
  for (const [i, m] of markers) {
    if (!seen.has(i)) { m.remove(); markers.delete(i); }
  }
}

// Things closer than this on the screen are drawn as one group (labels and chat bubbles).
const GROUP_GAP_PX = 60;
function groupNear(items) {
  let groups = [];
  for (const s of items) {
    const near = groups.filter(g => g.some(o => Math.hypot(o.pt.x - s.pt.x, o.pt.y - s.pt.y) < GROUP_GAP_PX));
    groups = [...groups.filter(g => !near.includes(g)), [...near.flat(), s]];
  }
  return groups;
}

// Someone alone has their label under the dot. People close together share one card below
// their dots: the station once if it is the same for all, then one line per person.
const cards = new Map(); // group key -> map marker
function drawLabels(shown) {
  const keep = new Set();
  // First line: name, state, then how rough or old the position is. The station goes below it.
  const who = ({ p }) => (p.me ? 'Du' : p.name) + (p.exposed ? ' · LIVE' : '') + (p.frozen ? ' ❄' : '') + age(p.pos);
  const where = s => (s.station ? [stationEl(s.station)] : []);
  for (const g of groupNear(shown)) {
    if (g.length === 1) { g[0].el.firstChild.replaceChildren(who(g[0]), ...where(g[0])); continue; }
    g.sort((a, b) => b.p.me - a.p.me || a.i - b.i);
    const same = g[0].station && g.every(s => s.station === g[0].station);
    const key = g.map(s => s.i).join('/');
    const low = g.reduce((a, s) => (s.pt.y > a.pt.y ? s : a)); // card sits below the lowest dot
    keep.add(key);
    if (!cards.has(key)) {
      cards.set(key, new mapboxgl.Marker({ element: node('div', 'groupCard'), anchor: 'top', offset: [0, 20] })
        .setLngLat([low.p.pos.lng, low.p.pos.lat]).addTo(map));
    }
    const lines = g.flatMap(s => {
      s.el.firstChild.replaceChildren();
      const line = node('p', '');
      line.append(node('i', s.p.role), who(s));
      return [line, ...(same ? [] : where(s))];
    });
    if (same) lines.unshift(stationEl(g[0].station));
    const card = cards.get(key).setLngLat([low.p.pos.lng, low.p.pos.lat]).getElement();
    card.classList.toggle('same', Boolean(same));
    card.replaceChildren(...lines);
  }
  for (const [key, m] of cards) if (!keep.has(key)) { m.remove(); cards.delete(key); }
}

// U- and S-Bahn stations from public/stations.json (made by fetch-lines.js). Only the marker's own
// position is matched, so the label never tells more than the marker already shows.
let stations = [];
fetch('stations.json').then(r => (r.ok ? r.json() : [])).then(list => { stations = list; drawMarkers(); }).catch(() => {});
const STATION_M = 150; // platforms are long and GPS near stations is rough
function stationAt(pos) {
  let found = null, nearest = STATION_M;
  const k = Math.cos(pos.lat * Math.PI / 180);
  for (const s of stations) {
    for (const [lat, lng] of s.points) {
      const d = Math.hypot((lng - pos.lng) * k * 111320, (lat - pos.lat) * 110574);
      if (d <= nearest) { nearest = d; found = s; }
    }
  }
  return found;
}
function stationEl(station) {
  const el = node('small', 'station');
  el.append(...station.kinds.map(kind => node('em', 'mode ' + (kind === 'U' ? 'ubahn' : 'sbahn'), kind)), node('span', '', station.name));
  return el;
}

function node(tag, cls, text) {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text || '';
  return el;
}

function drawBar() {
  if (!state) return;
  const me = state.players.find(p => p.me);
  const running = state.status === 'running';
  const danger = running && me.role === 'hunted' && me.exposed;
  const left = state.players.filter(p => p.role === 'hunted' && !p.caught).length;
  const fmt = ms => {
    const t = Math.max(0, Math.round((ms - Date.now() - skew) / 1000));
    return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
  };

  const head = node('div', 'head');
  head.append(node('span', 'pill ' + (me.caught ? 'foot' : me.role), me.caught ? 'Gefangen' : me.role === 'hunter' ? 'Team Jagd' : 'Team Flucht'));
  if (danger) head.append(node('span', 'pill alarm', '⚠ LIVE'));
  head.append(node('span', 'status', running ? '' : state.status === 'over' ? 'Spiel vorbei' : 'Warten auf Start'));

  const tiles = node('div', 'tiles');
  const tile = (label, value) => {
    const t = node('div', 'tile');
    t.append(node('small', '', label), node('strong', '', value));
    tiles.append(t);
  };
  if (running) {
    if (state.huntAt <= Date.now() + skew) tile('Nächstes Update', fmt(state.nextReveal));
    if (state.huntAt > Date.now() + skew) tile('Jagd ab', fmt(state.huntAt));
    else if (state.endsAt) tile('Restzeit', fmt(state.endsAt));
    tile('Noch frei', String(left));
  } else if (state.status === 'waiting') {
    tile('Spielcode', state.code);
    tile('Update alle', state.interval + ' min');
    tile(state.mode === 'reveal' ? 'Live unter' : 'Gefangen unter', state.radius + ' m');
  }

  $('bar').replaceChildren(head, tiles);
  if (gpsError) $('bar').append(node('div', 'error', '⚠ ' + gpsError));
  if (fake) $('bar').append(node('div', 'fakeHint', '📍 Fake-Standort an: jeder Klick auf die Karte versetzt dich'));
  if (me.outside) $('bar').append(node('div', 'outside', '⚠ Zurück ins Spielfeld!'));
  document.body.classList.toggle('danger', Boolean(danger));
}
setInterval(drawBar, 1000);

const BADGES = { 'U-Bahn': ['U', 'ubahn'], 'S-Bahn': ['S', 'sbahn'], 'Bus': ['BUS', 'bus'], 'Zu Fuß': ['🚶', 'foot'] };
function drawTransport() {
  const me = state.players.find(p => p.me);
  const hunted = state.players.filter(p => p.role === 'hunted' && !p.caught);
  $('list').hidden = state.status !== 'running';
  $('list').textContent = '';
  for (const p of hunted) {
    const chip = document.createElement('div');
    const badge = document.createElement('b');
    const [label, style] = BADGES[p.transport] || ['?', 'hiddenmode'];
    badge.textContent = label;
    badge.className = style;
    badge.title = p.transport || 'Versteckt';
    chip.append(badge, p.me ? 'Du' : p.name);
    $('list').append(chip);
  }
  $('bonusBtn').hidden = state.status !== 'running' || me.caught || !BONUS[me.role].some(([id]) => state.boni[id].on);
  if ($('bonusBtn').hidden) $('sheet').hidden = true;
  else updateSheet();
  $('caughtBtn').hidden = state.mode !== 'reveal' || state.status !== 'running' || me.role !== 'hunted' || me.caught;
  $('transport').hidden = state.status !== 'running' || me.role !== 'hunted' || me.caught;
  for (const b of $('transport').children) {
    b.hidden = !state.transports.includes(b.textContent);
    b.classList.toggle('active', b.textContent === me.transport);
  }
}
for (const b of $('transport').children) b.onclick = () => socket.emit('transport', b.textContent);

let channel = 'team', logs = { team: [], all: [] };
const unread = new Set();
function drawPreview() {
  $('preview').textContent = '';
  for (const m of logs.team.slice(-3)) {
    const line = document.createElement('div');
    const who = document.createElement('b');
    who.textContent = m.name + ': ';
    line.append(who, m.text);
    $('preview').append(line);
  }
}
function drawChat() {
  drawPreview();
  $('log').textContent = '';
  for (const m of logs[channel]) {
    const line = document.createElement('div');
    line.textContent = m.name + ': ' + m.text;
    $('log').append(line);
  }
  $('log').scrollTop = $('log').scrollHeight;
  if (!$('chat').hidden) unread.delete(channel);
  for (const [id, key, label] of [['teamTab', 'team', 'Team'], ['allTab', 'all', 'Alle']]) {
    $(id).textContent = label + (unread.has(key) ? ' (neu)' : '');
    $(id).classList.toggle('active', key === channel);
  }
  $('chatBtn').textContent = unread.size ? 'Chat (neu)' : 'Chat';
}
// On joining, and empty after the admin restarts the game.
socket.on('chatLog', history => {
  logs = history;
  unread.clear();
  bubbles.clear();
  drawBubbles();
  $('chatBtn').hidden = false;
  drawChat();
});
socket.on('chat', m => { logs[m.channel].push(m); unread.add(m.channel); drawChat(); addBubble(m); });

// Chat bubbles: each person's latest message floats above their marker, then fades out.
// They sit on the marker this phone already shows, so a message never reveals a position.
const bubbles = new Map();       // author name -> { text, channel, at, until }
const bubbleMarkers = new Map(); // group key -> map marker
const bubbleMs = text => Math.min(20000, 10000 + text.length * 50); // long messages stay longer
function addBubble(m) {
  const at = Date.now(), ms = bubbleMs(m.text);
  bubbles.set(m.name, { text: m.text, channel: m.channel, at, until: at + ms });
  setTimeout(drawBubbles, ms + 50);
  drawBubbles();
}
function drawBubbles() {
  if (!map || !state) return;
  const now = Date.now();
  for (const [name, b] of bubbles) if (b.until <= now) bubbles.delete(name);
  const shown = [];
  for (const [name, b] of bubbles) {
    const p = state.players.find(x => x.name === name);
    if (p?.pos) shown.push({ name: p.me ? 'Du' : name, b, pos: p.pos, pt: map.project([p.pos.lng, p.pos.lat]) });
  }
  const groups = groupNear(shown); // authors close together share one bubble
  const keep = new Set();
  for (const g of groups) {
    g.sort((a, b) => a.b.at - b.b.at); // oldest message first
    const key = g.map(s => s.name + '|' + s.b.at).join('/');
    const top = g.reduce((a, s) => (s.pt.y < a.pt.y ? s : a)); // bubble sits above the highest marker
    keep.add(key);
    if (!bubbleMarkers.has(key)) {
      bubbleMarkers.set(key, new mapboxgl.Marker({ element: bubbleEl(g, now), anchor: 'bottom', offset: [0, -18] })
        .setLngLat([top.pos.lng, top.pos.lat]).addTo(map));
    }
    bubbleMarkers.get(key).setLngLat([top.pos.lng, top.pos.lat]);
  }
  for (const [key, m] of bubbleMarkers) if (!keep.has(key)) { m.remove(); bubbleMarkers.delete(key); }
}
// Full message text, never shortened. Fading is timed from when each message arrived,
// so a bubble rebuilt after zooming continues its fade instead of starting over.
function bubbleEl(g, now) {
  const fade = (el, until) => { el.style.animationDelay = (until - now - 1000) + 'ms'; };
  const last = Math.max(...g.map(s => s.b.until));
  const el = node('div', 'bubble');
  fade(el, last);
  for (const s of g) {
    const line = node('p', '');
    if (s.b.channel === 'all') line.append(node('b', 'tag', 'Alle'));
    if (g.length > 1) line.append(node('b', '', s.name + ': '));
    line.append(s.b.text);
    if (s.b.until < last) { line.classList.add('fading'); fade(line, s.b.until); }
    el.append(line);
  }
  return el;
}
$('chatBtn').onclick = () => { $('chat').hidden = false; drawChat(); };
$('closeChat').onclick = () => { $('chat').hidden = true; };
$('teamTab').onclick = () => { channel = 'team'; drawChat(); };
$('allTab').onclick = () => { channel = 'all'; drawChat(); };
function sendMsg() {
  if (!$('msg').value.trim()) return;
  socket.emit('chat', { channel, text: $('msg').value });
  $('msg').value = '';
}
$('sendBtn').onclick = sendMsg;
$('msg').onkeydown = e => { if (e.key === 'Enter') sendMsg(); };

const BONUS = {
  hunter: [['sonar', 'Sonar'], ['scan', 'Scan'], ['trail', 'Fährte']],
  hunted: [['bluff', 'Bluff'], ['dive', 'Untertauchen'], ['decoy', 'Köder']]
};
let picking = null;
const myself = () => state.players.find(p => p.me);
const use = data => { socket.emit('bonus', data); $('sheet').hidden = true; };
function choices(title, list) {
  $('sheet').replaceChildren(node('b', '', title), ...list.map(([text, run]) => {
    const b = node('button', '', text);
    b.onclick = run;
    return b;
  }), closeButton());
}
function closeButton() {
  const b = node('button', 'close', 'Abbrechen');
  b.onclick = () => { $('sheet').hidden = true; };
  return b;
}
function pick(type) {
  if (type === 'trail') {
    choices('Wessen Fährte?', state.players.filter(p => p.role === 'hunted' && !p.caught).map(p => [p.name, () => use({ type, target: p.name })]));
  } else if (type === 'bluff') {
    choices('Was sollen alle sehen?', state.transports.map(mode => [mode, () => use({ type, mode })]));
  } else if (type === 'decoy') {
    $('sheet').hidden = true;
    if (picking) map.off('click', picking);
    picking = e => { picking = null; if (confirm('Köder hier ablegen?')) use({ type, lat: e.lngLat.lat, lng: e.lngLat.lng }); };
    map.once('click', picking);
    $('noticeText').textContent = 'Tippe auf die Karte, höchstens 1 km von dir entfernt.';
    $('notice').hidden = false;
  } else if (confirm('Bonus jetzt nutzen?')) use({ type });
}
// Buttons are created once per opening, then only their labels change, so taps are not lost.
function updateSheet() {
  for (const b of $('sheet').querySelectorAll('[data-type]')) {
    const ready = myself().cool?.[b.dataset.type] || 0;
    const secs = Math.ceil((ready - Date.now() - skew) / 1000);
    b.disabled = secs > 0;
    b.querySelector('small').textContent = secs <= 0 ? b.dataset.info : secs > 86400 ? 'Verbraucht' : `Bereit in ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  }
}
setInterval(() => { if (state && !$('sheet').hidden) updateSheet(); }, 1000);
$('bonusBtn').onclick = () => {
  if (!$('sheet').hidden) return ($('sheet').hidden = true);
  $('menu').hidden = true;
  $('sheet').replaceChildren(...BONUS[myself().role].filter(([type]) => state.boni[type].on).map(([type, title]) => {
    const info = bonusInfo(type);
    const b = node('button', '', '');
    b.dataset.type = type;
    b.dataset.info = info;
    b.append(node('b', '', title), node('small', '', info));
    b.onclick = () => pick(type);
    return b;
  }), closeButton());
  $('sheet').hidden = false;
  updateSheet();
};
let fxUntil = 0;
// The effect arrives just after its message, so wait a moment before deciding.
socket.on('notice', text => setTimeout(() => setTimeout(() => showNotice(text), Math.max(0, fxUntil - Date.now())), 300));
function showNotice(text) {
  $('noticeText').textContent = $('notice').hidden ? text : $('noticeText').textContent + ' ' + text;
  $('notice').hidden = false;
  navigator.vibrate?.(300);
}
$('noticeOk').onclick = () => { $('notice').hidden = true; };

let overShown = false;
function drawOver() {
  $('reviewMenuBtn').hidden = state.status !== 'over';
  if (review && state.status !== 'over') closeReview(); // the admin restarted the game
  if (state.status !== 'over' || overShown) return;
  overShown = true;
  $('overText').textContent = state.winner === 'hunted' ? 'Die Zeit ist um. Team Flucht gewinnt!' : 'Alle sind gefangen. Team Jagd gewinnt!';
  $('chat').hidden = true;
  $('over').hidden = false;
}
$('overClose').onclick = () => { $('over').hidden = true; };

// Review after the game: everyone's route and where bonuses were used. The server only
// hands this out once the game is over, so it can't give anything away during play.
const EVENTS = { sonar: ['📡', 'Sonar'], scan: ['🔍', 'Scan'], trail: ['🐾', 'Fährte'], bluff: ['🃏', 'Bluff'],
  dive: ['🤿', 'Untertauchen'], decoy: ['🎯', 'Köder'], caught: ['🚨', 'Gefangen'] };
// One colour per person: warm for Team Jagd, cool for Team Flucht.
const ROUTE_COLORS = { hunter: ['#e4461f', '#b5179e', '#d98c00', '#7a1f0e', '#ff5fa2'], hunted: ['#1668d6', '#008d7a', '#5b2ec9', '#00a3d9', '#123a7a'] };
let review = null; // { data, on, markers }; `on` holds the names whose route is shown
function openReview() {
  socket.emit('summary', data => {
    if (!data || !map) return;
    for (const id of ['over', 'menu', 'chat', 'sheet']) $(id).hidden = true;
    const used = { hunter: 0, hunted: 0 };
    data.players.sort((a, b) => (a.role === 'hunter') - (b.role === 'hunter')); // Team Flucht first
    for (const p of data.players) p.color = ROUTE_COLORS[p.role][used[p.role]++ % 5];
    review = { data, on: new Set(data.players.filter(p => p.role === 'hunted').map(p => p.name)), markers: [] };
    document.body.classList.add('review');
    $('review').hidden = false;
    drawReview(true);
  });
}
// An arrow pointing right. As an SDF image Mapbox can colour it like the route.
function arrowImage() {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  g.beginPath();
  g.moveTo(6, 4); g.lineTo(28, 16); g.lineTo(6, 28); g.lineTo(12, 16);
  g.fill();
  return g.getImageData(0, 0, 32, 32);
}
const ROUTE_GAP_PX = 5; // routes along the same way lie side by side
function drawRoutes(players) {
  const offset = i => (i - (players.length - 1) / 2) * ROUTE_GAP_PX;
  const lines = { type: 'FeatureCollection', features: players.map((p, i) => ({
    type: 'Feature', properties: { i, color: p.color, offset: offset(i) },
    geometry: { type: 'LineString', coordinates: p.track.map(([lat, lng]) => [lng, lat]) } })) };
  if (map.getSource('review')) map.getSource('review').setData(lines);
  else {
    const layout = { 'line-cap': 'round', 'line-join': 'round' };
    map.addSource('review', { type: 'geojson', data: lines });
    map.addLayer({ id: 'reviewEdge', type: 'line', source: 'review', layout,
      paint: { 'line-color': '#fff', 'line-width': 7, 'line-offset': ['get', 'offset'] } });
    map.addLayer({ id: 'review', type: 'line', source: 'review', layout,
      paint: { 'line-color': ['get', 'color'], 'line-width': 4, 'line-offset': ['get', 'offset'] } });
    map.addImage('arrow', arrowImage(), { sdf: true, pixelRatio: 1.3 });
    map.addLayer({ id: 'reviewArrows', type: 'symbol', source: 'review',
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 80, 'icon-image': 'arrow', 'icon-allow-overlap': true, 'icon-ignore-placement': true },
      paint: { 'icon-color': ['get', 'color'], 'icon-halo-color': '#fff', 'icon-halo-width': 1 } });
  }
  map.setLayoutProperty('reviewArrows', 'icon-offset', players.length
    ? ['match', ['get', 'i'], ...players.flatMap((p, i) => [i, ['literal', [0, offset(i)]]]), ['literal', [0, 0]]] : [0, 0]);
}
function drawReview(fit) {
  const { data, on } = review;
  const all = data.players.every(p => on.has(p.name));
  const players = data.players.filter(p => on.has(p.name));
  const events = data.events.filter(e => all || on.has(e.name)); // `all` includes people who left
  drawRoutes(players.filter(p => p.track.length > 1));
  for (const m of review.markers) m.remove();
  const add = (lat, lng, el, up = 0) => review.markers.push(new mapboxgl.Marker({ element: el, offset: [0, -up] }).setLngLat([lng, lat]).addTo(map));
  review.markers = [];
  const ends = [];
  for (const p of players) {
    const end = p.track[p.track.length - 1];
    if (!end) continue;
    const el = node('div', 'endLabel', p.name); // where each route ended
    el.style.color = p.color;
    // Above any symbol at the same spot, and stacked if several routes end there.
    const below = ends.filter(o => Math.abs(o[0] - end[0]) < 0.0005 && Math.abs(o[1] - end[1]) < 0.0008).length;
    ends.push(end);
    add(end[0], end[1], el, 27 + below * 22);
  }
  for (const e of events) {
    const el = node('div', 'event', (EVENTS[e.type] || ['•'])[0]);
    el.onclick = ev => { ev.stopPropagation(); $('reviewInfo').textContent = eventText(e); };
    add(e.lat, e.lng, el);
  }
  const toggle = (text, active, color, run) => {
    const b = node('button', active ? 'active' : '', text);
    b.setAttribute('aria-pressed', active);
    if (color) b.style.setProperty('--route', color);
    b.onclick = run;
    return b;
  };
  $('reviewPlayers').replaceChildren(
    toggle('Alle', all, null, () => {
      review.on = new Set(all ? [] : data.players.map(p => p.name));
      drawReview(!all);
    }),
    ...data.players.map(p => toggle(p.name, on.has(p.name), p.color, () => {
      const added = !on.delete(p.name);
      if (added) on.add(p.name);
      drawReview(added); // switching someone off leaves the map where it is
    })));
  $('reviewInfo').textContent = !players.length ? 'Wähle aus, wessen Weg du sehen willst.'
    : players.some(p => p.track.length) || events.length
      ? 'Tippe auf ein Symbol für Details.' : 'Für diese Auswahl wurde nichts aufgezeichnet.';
  const points = [...players.flatMap(p => p.track.map(([lat, lng]) => [lng, lat])), ...events.map(e => [e.lng, e.lat])];
  if (fit && points.length) {
    const lngs = points.map(p => p[0]), lats = points.map(p => p[1]);
    map.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
      { padding: { top: 150, left: 40, right: 40, bottom: $('dock').offsetHeight + 40 }, maxZoom: 16 });
  }
}
function eventText(e) {
  const time = new Date(e.t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  if (e.type === 'caught') return `${time}: ${e.name} wurde hier gefangen.`;
  const detail = e.type === 'trail' ? ` auf ${e.target}` : e.type === 'bluff' ? ` (zeigte „${e.mode}“)` : e.type === 'decoy' ? ', der Köder lag hier' : '';
  return `${time}: ${e.name} nutzt ${(EVENTS[e.type] || [, e.type])[1]}${detail}.`;
}
function closeReview() {
  for (const m of review?.markers || []) m.remove();
  map?.getSource('review')?.setData({ type: 'FeatureCollection', features: [] });
  review = null;
  document.body.classList.remove('review');
  $('review').hidden = true;
}
$('reviewBtn').onclick = openReview;
$('reviewMenuBtn').onclick = openReview;
$('reviewClose').onclick = closeReview;
$('leaveBtn').onclick = exitGame;
$('caughtBtn').onclick = () => {
  $('menu').hidden = true;
  if (confirm('Hat dich Team Jagd wirklich gefangen? Das lässt sich nicht rückgängig machen.')) socket.emit('caught');
};

function drawLobby() {
  $('lobby').hidden = state.status !== 'waiting';
  for (const [role, id, title] of [['hunter', 'jagd', 'Team Jagd'], ['hunted', 'flucht', 'Team Flucht']]) {
    const team = state.players.filter(p => p.role === role);
    $(id).replaceChildren(node('b', role, `${title} (${team.length})`),
      ...team.map(p => node('div', '', p.name + (p.me ? ' (du)' : ''))));
  }
}
function exitGame() {
  localStorage.removeItem('session');
  location.href = location.pathname;
}
socket.on('removed', exitGame);
const leave = () => { if (confirm('Spiel wirklich verlassen?')) socket.emit('leave', exitGame); };
$('leaveLobbyBtn').onclick = leave;
$('exitBtn').onclick = leave;
$('menuBtn').onclick = () => { $('menu').hidden = !$('menu').hidden; };
$('resetBtn').onclick = () => {
  if (confirm('Spiel abbrechen und alle zurück in den Warteraum holen?')) socket.emit('reset', host);
  $('menu').hidden = true;
};

// U-Bahn (blue) and S-Bahn (green) from public/lines.geojson, see fetch-lines.js.
const LINES = [['ubahn', '#115d91'], ['sbahn', '#008d4f']];
let showLines = load('lines') === true;
function addLines() {
  map.addSource('lines', { type: 'geojson', data: 'lines.geojson', attribution: '© OpenStreetMap' });
  for (const [id, color] of LINES) {
    map.addLayer({
      id, type: 'line', source: 'lines',
      filter: ['==', ['get', 'kind'], id],
      layout: { 'line-cap': 'round', visibility: showLines ? 'visible' : 'none' },
      paint: { 'line-color': color, 'line-width': 3, 'line-opacity': 0.85 }
    });
  }
}
// MetroBus and express routes from public/buses.geojson (optional), thin and below the train lines.
// Loaded only in games where Bus is allowed, and only once the lines are switched on.
function drawBuses() {
  if (!mapReady || !state) return;
  const on = showLines && state.transports.includes('Bus');
  if (on && !map.getSource('buses')) {
    map.addSource('buses', { type: 'geojson', data: 'buses.geojson', attribution: '© OpenStreetMap' });
    map.addLayer({ id: 'buses', type: 'line', source: 'buses', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#a5027d', 'line-width': 1.5, 'line-opacity': 0.75 } }, 'ubahn');
    map.addLayer({ id: 'busNumbers', type: 'symbol', source: 'buses', minzoom: 13,
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 220, 'text-field': ['get', 'ref'], 'text-size': 12,
        'text-font': ['DIN Pro Bold', 'Arial Unicode MS Bold'], 'text-rotation-alignment': 'viewport' },
      paint: { 'text-color': '#a5027d', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
  }
  if (map.getSource('buses')) for (const id of ['buses', 'busNumbers']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
}
function labelLines() {
  $('linesBtn').textContent = showLines ? 'Liniennetz ausblenden' : 'Liniennetz zeigen';
}
labelLines();
$('linesBtn').onclick = () => {
  if (!map?.getLayer('ubahn')) return;
  showLines = !showLines;
  save('lines', showLines);
  for (const [id] of LINES) map.setLayoutProperty(id, 'visibility', showLines ? 'visible' : 'none');
  drawBuses();
  labelLines();
  $('menu').hidden = true;
};

let zoomer;
$('planBtn').onclick = () => {
  $('menu').hidden = true;
  $('plan').hidden = false;
  if (zoomer) return;
  $('planImg').onload = () => { zoomer ??= Panzoom($('planImg'), { maxScale: 10, minScale: 1 }); };
  $('planImg').src = 'netzplan.jpg'; // loaded only when first opened
};
$('planClose').onclick = () => { $('plan').hidden = true; };

// Zoom only the network map, never the page (trackpad, mouse wheel, Safari pinch).
$('plan').addEventListener('wheel', e => {
  e.preventDefault();
  zoomer?.zoomWithWheel(e);
}, { passive: false });
for (const type of ['gesturestart', 'gesturechange']) {
  $('plan').addEventListener(type, e => e.preventDefault(), { passive: false });
}
// Fully zoomed out: put the image back in the middle.
$('planImg').addEventListener('panzoomend', () => {
  if (zoomer && zoomer.getScale() <= 1.01) zoomer.reset();
});

// Bonus descriptions, using this game's settings.
function bonusInfo(type) {
  return {
    sonar: `${state.sonarSec} Sekunden lang ${state.sonarFactor}-fache Sichtweite ${state.sonarTeam ? 'ums ganze Team' : 'um dich'}`,
    scan: 'Alle Standorte jetzt aktualisieren',
    trail: `Eine Person ${state.trailSec} Sekunden live`,
    bluff: `${state.bluffMin} Minuten falsches Verkehrsmittel`,
    dive: state.mode === 'reveal'
      ? 'Nächstes Update überspringen, Verkehrsmittel verstecken, nicht live sichtbar, sicher vor Sonar, Scan und Fährte'
      : 'Nächstes Update überspringen, Verkehrsmittel verstecken, sicher vor Sonar, Scan und Fährte (fangen geht trotzdem)',
    decoy: 'Falscher Standort beim nächsten Update'
  }[type];
}

function drawRules() {
  const items = [
    state.mode === 'reveal' ? `Team Flucht ist live sichtbar, solange Team Jagd näher als ${state.radius} m ist.` : `Gefangen ist, wem Team Jagd näher als ${state.radius} m kommt.`,
    `Der Standort von Team Flucht wird alle ${state.interval} Minuten aktualisiert.`,
    state.headMin ? `Vorsprung für Team Flucht: ${state.headMin} Minuten.` : 'Kein Vorsprung.',
    state.minutes ? `Nach ${state.minutes} Minuten Jagd gewinnt Team Flucht.` : 'Kein Zeitlimit.',
    `Verkehrsmittel: ${state.transports.join(', ')}.`,
    state.areaName ? `Spielfeld: ${state.areaName}.` : 'Keine Spielfeldbegrenzung.',
    state.stations ? 'Unter den Markern steht der U- oder S-Bahnhof, an dem die Person gerade ist (≈ = ungenauer Standort).' : 'Keine Bahnhofsnamen an den Markern.'
  ];
  const boni = [['hunter', 'Boni Team Jagd'], ['hunted', 'Boni Team Flucht']].flatMap(([role, title]) => [
    node('b', '', title),
    ...BONUS[role].filter(([id]) => state.boni[id].on).map(([id, name]) =>
      node('p', '', `${name}: ${bonusInfo(id)} (${state.boni[id].min ? `alle ${state.boni[id].min} Min.` : 'einmal'})`))
  ]);
  $('rulesText').replaceChildren(...items.map(t => node('p', '', t)), ...boni);
}
const openRules = () => { drawRules(); $('menu').hidden = true; $('rules').hidden = false; };
$('rulesBtn').onclick = openRules;
$('lobbyRulesBtn').onclick = openRules;
$('rulesClose').onclick = () => { $('rules').hidden = true; };

// Bonus chips: a ring that empties plus the remaining time, redrawn once a second.
function drawTimers() {
  const list = state?.timers || [];
  $('timers').hidden = !list.length;
  $('timers').replaceChildren(...list.map(t => {
    const left = Math.max(0, t.until - Date.now() - skew);
    const secs = Math.ceil(left / 1000);
    const chip = node('div', secs <= 10 ? 'timer ending' : 'timer');
    const ring = node('i', '');
    ring.style.setProperty('--left', Math.min(1, left / t.total) * 360 + 'deg');
    const text = node('span', '', t.label);
    text.append(node('b', '', Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0')));
    chip.append(ring, text);
    if (BADGES[t.transport]) { // Bluff: the transport everyone else sees
      const [label, style] = BADGES[t.transport];
      const badge = node('em', 'mode ' + style, label);
      badge.title = t.transport;
      chip.append(badge);
    }
    return chip;
  }));
}
setInterval(drawTimers, 1000);

// One-off bonus effects. Only transform and opacity are animated, which is cheap for phones.
socket.on('fx', ({ type, target, mode, lat, lng, by }) => {
  if (!map || !state) return;
  fxUntil = Date.now() + 2000;
  const me = state.players.find(p => p.me);
  const layer = node('div', 'fx');
  const add = (cls, at, text) => {
    const el = node('div', cls, text);
    if (at) {
      const point = map.project([at.lng, at.lat]);
      el.style.left = point.x + 'px';
      el.style.top = point.y + 'px';
    }
    layer.append(el);
    return el;
  };
  if (type === 'sonar') {
    // Jagd sends rings out from their own position, Flucht sees them closing in.
    const hunter = me.role === 'hunter';
    for (let i = 0; i < 3; i++) add(hunter ? 'ring' : 'ring in', hunter ? state.players.find(p => p.name === by)?.pos : null).style.animationDelay = i * 0.35 + 's';
  } else if (type === 'scan') {
    add('sweep');
  } else if (type === 'trail') {
    const prey = state.players.find(p => p.role === 'hunted' && (me.role === 'hunted' ? p.me : p.name === target));
    add('reticle', prey?.pos);
  } else if (type === 'dive') {
    add('dive');
  } else if (type === 'bluff') {
    add('card', null, mode);
  } else if (type === 'decoy') {
    add('drop', { lat, lng });
  }
  document.body.append(layer);
  setTimeout(() => layer.remove(), 2500);
});

// Only the owner gets this marker: where the hunters see (or will see) the decoy.
let ghost = null;
function drawDecoy() {
  const d = state.status === 'running' && state.players.find(p => p.me)?.decoy;
  if (!d || !map) { ghost?.remove(); ghost = null; return; }
  if (!ghost) {
    const el = node('div', 'ghost');
    el.append(node('span', ''));
    ghost = new mapboxgl.Marker({ element: el }).setLngLat([d.lng, d.lat]).addTo(map);
  }
  ghost.setLngLat([d.lng, d.lat]);
  ghost.getElement().firstChild.textContent = d.waiting ? 'Köder (noch unsichtbar)' : 'Köder (Jagd sieht dich hier)';
}

// Games with only U- and S-Bahn get a calmer map: no road signs, contours or arrows, pale motorways,
// and street and place names only when zoomed in, to find the way to a station entrance.
const RAIL_HIDDEN = ['road-number-shield', 'road-exit-shield', 'contour-line', 'contour-label', 'level-crossing',
  'golf-hole-line', 'golf-hole-label', ...['tunnel', 'road', 'bridge'].flatMap(r => [r + '-oneway-arrow-blue', r + '-oneway-arrow-white'])];
const RAIL_CLOSE_UP = { 'road-label': 10, 'path-pedestrian-label': 12, 'road-intersection': 15, 'poi-label': 6 }; // usual minimum zoom
const RAIL_CLOSE_ZOOM = 15.5;
const MOTORWAY = /(motorway-trunk|major-link)(-2)?(-case)?$/;
let railMap = false;
function drawBaseMap() {
  if (!mapReady || !state) return;
  const rail = !state.transports.some(t => t === 'Bus' || t === 'Zu Fuß');
  if (rail === railMap) return;
  railMap = rail;
  for (const { id } of map.getStyle().layers) {
    if (RAIL_HIDDEN.includes(id)) map.setLayoutProperty(id, 'visibility', rail ? 'none' : 'visible');
    if (id in RAIL_CLOSE_UP) map.setLayerZoomRange(id, rail ? RAIL_CLOSE_ZOOM : RAIL_CLOSE_UP[id], 24);
    if (MOTORWAY.test(id)) map.setPaintProperty(id, 'line-opacity', rail ? 0.3 : 1);
  }
}

// Border of the play area
let area = null, mapReady = false;
socket.on('area', points => { area = points; drawArea(); });
function drawArea() {
  if (!mapReady) return;
  const data = { type: 'FeatureCollection', features: area ? [{ type: 'Feature', properties: {},
    geometry: { type: 'LineString', coordinates: [...area, area[0]].map(p => [p.lng, p.lat]) } }] : [] };
  if (map.getSource('area')) return map.getSource('area').setData(data);
  map.addSource('area', { type: 'geojson', data });
  map.addLayer({ id: 'area', type: 'line', source: 'area', paint: { 'line-color': '#c4001a', 'line-width': 4, 'line-dasharray': [2, 2] } });
}

// The network map image is optional and not part of the repository.
fetch('netzplan.jpg', { method: 'HEAD' }).then(r => { if (!r.ok) $('planBtn').hidden = true; });
