const path = require('path');
const express = require('express');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const { Server } = require('socket.io');
const game = require('./game');

try { process.loadEnvFile?.(path.join(__dirname, '.env')); } catch {} // no .env file is fine
const { MAPBOX_TOKEN = '', ADMIN_PASSWORD, PORT = 3000 } = process.env;
// Pages served from somewhere else (e.g. a mobile app) that may connect, comma-separated.
const ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
if (!ADMIN_PASSWORD) {
  console.error('Set ADMIN_PASSWORD (environment variable or .env file).');
  process.exit(1);
}

const app = express();
app.use(express.static(path.join(__dirname, 'public'))); // works from any folder
app.get('/config', (req, res) => {
  if (ORIGINS.includes(req.headers.origin)) res.set('Access-Control-Allow-Origin', req.headers.origin);
  res.json({ token: MAPBOX_TOKEN });
});
const server = http.createServer(app);
const io = new Server(server, ORIGINS.length ? { cors: { origin: ORIGINS } } : {});
const lobbies = new Map();

// Games are saved to one file (outside public/, so nobody can download it).
const SAVE = process.env.SAVE_FILE || path.join(__dirname, 'save.json');
const KEEP_OVER_MS = 60 * 60 * 1000;        // finished games
const KEEP_IDLE_MS = 12 * 60 * 60 * 1000;   // no activity from any phone
let lastSaved = '';

function cleanUp() {
  const now = Date.now();
  for (const [code, l] of lobbies) {
    if (l.status !== 'over') l.overAt = null;
    else l.overAt ||= now;
    if ((l.overAt && now - l.overAt > KEEP_OVER_MS) || now - l.lastActive > KEEP_IDLE_MS) lobbies.delete(code);
  }
}

function save() {
  cleanUp();
  try {
    if (!lobbies.size) { fs.rmSync(SAVE, { force: true }); lastSaved = ''; return; }
    const json = JSON.stringify([...lobbies.values()].map(l => ({ ...l, players: [...l.players.values()] })));
    if (json === lastSaved) return;
    fs.writeFileSync(SAVE + '.tmp', json); // write, then rename: never a half-written save
    fs.renameSync(SAVE + '.tmp', SAVE);
    lastSaved = json;
  } catch (e) { console.error('Saving failed:', e.message); }
}

function restore() {
  if (!fs.existsSync(SAVE)) return;
  try {
    for (const l of JSON.parse(fs.readFileSync(SAVE, 'utf8'))) {
      l.players = new Map(l.players.map(p => [p.id, p]));
      // After a long pause, do one overdue location update, not a whole series.
      while (l.status === 'running' && l.nextReveal + l.intervalMs < Date.now()) l.nextReveal += l.intervalMs;
      lobbies.set(l.code, l);
    }
  } catch (e) {
    console.error('Could not read the save file, starting empty:', e.message);
    lobbies.clear();
    fs.renameSync(SAVE, SAVE + '.broken');
  }
  save(); // also removes expired games
  if (lobbies.size) console.log('Restored games: ' + [...lobbies.keys()].join(', '));
}

// Sends the game's messages. Each player gets their own state, see game.view().
const deliver = (out = []) => { for (const m of out) io.to(m.to).emit(m.event, m.data); };
const connected = id => io.sockets.adapter.rooms.has(id);
function send(lobby) {
  deliver(game.views(lobby));
  io.to('host:' + lobby.code).emit('host', { code: lobby.code, status: lobby.status, count: lobby.players.size });
}

io.on('connection', socket => {
  let lobby, player;
  socket.onAny(() => { if (lobby) lobby.lastActive = Date.now(); });

  socket.on('create', (options = {}, reply) => {
    if (typeof reply !== 'function') return;
    options ||= {};
    if (options.password !== ADMIN_PASSWORD) return reply({ error: 'Falsches Admin-Passwort.' });
    const wanted = String(options.custom || '').trim().toUpperCase();
    if (wanted && !/^[A-Z0-9]{3,6}$/.test(wanted)) return reply({ error: 'Der Code braucht 3 bis 6 Buchstaben oder Zahlen.' });
    if (wanted && lobbies.has(wanted) && lobbies.get(wanted).status !== 'over' &&
        [...lobbies.get(wanted).players.keys()].some(connected)) return reply({ error: 'Dieser Code ist schon vergeben.' });
    const code = wanted || crypto.randomBytes(3).toString('hex').toUpperCase();
    const l = game.createLobby(code, crypto.randomUUID(), options);
    if (l.error) return reply({ error: l.error });
    lobbies.set(code, l);
    reply({ code, hostKey: l.hostKey });
  });

  socket.on('host', ({ code, hostKey } = {}) => {
    const l = lobbies.get(code);
    if (!l || l.hostKey !== hostKey) return;
    socket.join('host:' + code);
    send(l);
  });

  socket.on('start', ({ code, hostKey } = {}, reply) => {
    if (typeof reply !== 'function') return;
    const l = lobbies.get(code);
    if (!l || l.hostKey !== hostKey) return reply({ error: 'Das Spiel kann nicht gestartet werden.' });
    const res = game.start(l);
    if (res.error) return reply(res);
    send(l);
    reply({});
  });

  socket.on('join', (data = {}, reply) => {
    if (typeof reply !== 'function') return;
    const l = lobbies.get(String(data?.code).toUpperCase());
    if (!l) return reply({ error: 'Kein Spiel mit diesem Code.' });
    const res = game.join(l, data || {}, lobby === l ? player : null, connected);
    if (res.error) return reply(res);
    if (player) socket.leave(player.id);
    lobby = l; player = res.player;
    l.lastActive = Date.now();
    socket.join(player.id);
    reply({ id: player.id, code: l.code });
    send(l);
    socket.emit('area', l.area?.points || null); // sent once, not with every update
    socket.emit('chatLog', { team: l.chats[player.role], all: l.chats.all });
  });

  socket.on('leave', reply => {
    if (typeof reply !== 'function' || !player) return;
    const out = game.leave(lobby, player);
    socket.leave(player.id);
    io.to(player.id).emit('removed'); // other tabs using the same entry
    player = null;
    deliver(out);
    send(lobby);
    reply();
  });

  // Admin form: show the play area on the map before the game is created.
  socket.on('previewArea', (options, reply) => {
    if (typeof reply !== 'function') return;
    const area = game.playArea(options || {});
    reply(area?.error ? area : { points: area?.points || null });
  });

  socket.on('reset', ({ code, hostKey } = {}) => {
    const l = lobbies.get(code);
    if (!l || l.hostKey !== hostKey) return;
    deliver(game.reset(l, connected));
    send(l);
  });

  socket.on('transport', mode => {
    if (player && game.setTransport(lobby, player, mode)) send(lobby);
  });

  socket.on('bonus', data => {
    const res = player && game.useBonus(lobby, player, data || {});
    if (!res) return;
    deliver(res.out);
    if (!res.fx) return; // refused
    send(lobby);
    deliver(res.fx);
  });

  socket.on('caught', () => {
    const out = player && game.reportCaught(lobby, player);
    if (!out) return;
    deliver(out);
    send(lobby);
  });

  // Review after the game: sent only on request, it can be a few hundred KB.
  socket.on('summary', reply => {
    if (typeof reply === 'function') reply(player ? game.summary(lobby) : null);
  });

  socket.on('chat', data => {
    if (player) deliver(game.chat(lobby, player, data || {}));
  });

  socket.on('pos', data => {
    if (player) deliver(game.updatePosition(lobby, player, data || {}) || []);
  });
});

setInterval(() => {
  for (const l of lobbies.values()) {
    deliver(game.tick(l));
    if (l.dirty) { l.dirty = false; send(l); } // at most one update per second
  }
}, 1000);

restore();
setInterval(save, 5000);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { save(); process.exit(0); });

server.listen(PORT, () => {
  console.log('Listening on ' + PORT);
  // Safety net only once started, so startup errors still stop the process.
  process.on('uncaughtException', err => console.error('Error (server kept running):', err));
});
