// Run with: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const game = require('../game');

const CENTRE = { lat: 52.52, lng: 13.405 };
const north = m => ({ lat: CENTRE.lat + m / 111200, lng: CENTRE.lng }); // m metres north of the centre
const fix = (p, at = Date.now()) => ({ ...p, acc: 10, at });

// A running game with one hunter and two hunted, past the head start.
function setup(options = {}) {
  const l = game.createLobby('TEST', 'key', { headMin: 0, radius: 100, ...options });
  const add = (name, role) => game.join(l, { name, role }, null, () => false).player;
  const jäger = add('Jäger', 'hunter'), fuchs = add('Fuchs', 'hunted'), hase = add('Hase', 'hunted');
  assert.deepEqual(game.start(l), {});
  game.updatePosition(l, jäger, fix(CENTRE));
  return { l, jäger, fuchs, hase };
}
const seen = (l, viewer, name) => game.view(l, viewer).players.find(p => p.name === name);
const sentTo = (out, player, event) => out.filter(m => m.to === player.id && (!event || m.event === event));

test('hunted far away: others only see the last revealed position', () => {
  const { l, jäger, fuchs, hase } = setup();
  game.updatePosition(l, fuchs, fix(north(2000)));      // first fix is revealed at once
  const revealed = fuchs.shown;
  game.updatePosition(l, fuchs, fix(north(3000)));      // moves on, no update yet
  assert.deepEqual(seen(l, jäger, 'Fuchs').pos, revealed);
  assert.deepEqual(seen(l, hase, 'Fuchs').pos, revealed, 'teammates see the revealed position too');
  assert.equal(seen(l, fuchs, 'Fuchs').pos.lat, north(3000).lat, 'own position is always current');
  assert.equal(seen(l, fuchs, 'Jäger').pos.lat, CENTRE.lat, 'hunters are always visible');
});

test('reveal mode: hunted within the radius go live', () => {
  const { l, jäger, fuchs } = setup();
  game.updatePosition(l, fuchs, fix(north(50)));
  const v = seen(l, jäger, 'Fuchs');
  assert.equal(v.exposed, true);
  assert.equal(v.pos.lat, north(50).lat);
  assert.equal(fuchs.caught, false);
});

test('catch mode: hunted within the radius are caught and everyone is told', () => {
  const { l, jäger, fuchs, hase } = setup({ mode: 'catch' });
  const out = game.updatePosition(l, fuchs, fix(north(50)));
  assert.equal(fuchs.caught, true);
  assert.deepEqual(sentTo(out, fuchs).map(m => m.data), ['Du wurdest gefangen!']);
  assert.deepEqual(sentTo(out, jäger).map(m => m.data), ['Fuchs wurde gefangen!']);
  assert.equal(l.status, 'running', 'Hase is still free');
  game.updatePosition(l, hase, fix(north(60)));
  assert.equal(l.status, 'over');
  assert.equal(l.winner, 'hunter');
});

test('no catches during the head start', () => {
  const { l, fuchs } = setup({ mode: 'catch' });
  l.huntAt = Date.now() + 60000;
  game.updatePosition(l, fuchs, fix(north(10)));
  assert.equal(fuchs.caught, false);
});

test('fixes without a known accuracy never make anyone live', () => {
  const { l, jäger, fuchs } = setup();
  game.updatePosition(l, fuchs, { ...north(10) });
  assert.equal(seen(l, jäger, 'Fuchs').exposed, false);
});

test('bluff: others see the fake transport, the owner the real one, and only the owner gets the effect', () => {
  const { l, jäger, fuchs, hase } = setup();
  fuchs.transport = 'Zu Fuß';
  const res = game.useBonus(l, fuchs, { type: 'bluff', mode: 'U-Bahn' });
  assert.equal(seen(l, jäger, 'Fuchs').transport, 'U-Bahn');
  assert.equal(seen(l, hase, 'Fuchs').transport, 'U-Bahn');
  assert.equal(seen(l, fuchs, 'Fuchs').transport, 'Zu Fuß');
  assert.deepEqual(res.fx.map(m => m.to), [fuchs.id]);
  assert.equal(game.view(l, jäger).timers.length, 0, 'no bluff timer for the hunters');
  assert.equal(game.view(l, fuchs).timers.find(t => t.key === 'bluff').transport, 'U-Bahn', 'owner is reminded of the choice');
});

test('decoy: only the owner knows about it', () => {
  const { l, jäger, fuchs, hase } = setup();
  game.updatePosition(l, fuchs, fix(north(2000)));
  const res = game.useBonus(l, fuchs, { type: 'decoy', ...north(2500) });
  assert.ok(seen(l, fuchs, 'Fuchs').decoy.waiting);
  assert.equal(seen(l, jäger, 'Fuchs').decoy, undefined);
  assert.equal(seen(l, hase, 'Fuchs').decoy, undefined);
  assert.deepEqual(res.fx.map(m => m.to), [fuchs.id]);
  l.nextReveal = Date.now();                             // next update shows the decoy
  game.tick(l);
  assert.equal(seen(l, jäger, 'Fuchs').pos.lat, north(2500).lat);
});

test('decoy must be within 1 km', () => {
  const { l, fuchs } = setup();
  game.updatePosition(l, fuchs, fix(north(2000)));
  const res = game.useBonus(l, fuchs, { type: 'decoy', ...north(3500) });
  assert.equal(res.fx, undefined);
  assert.equal(fuchs.decoy, undefined);
});

test('dive: hidden transport, not live nearby, skips one update, immune to trail', () => {
  const { l, jäger, fuchs } = setup();
  game.updatePosition(l, fuchs, fix(north(2000)));
  const before = fuchs.shown;
  game.useBonus(l, fuchs, { type: 'dive' });
  game.updatePosition(l, fuchs, fix(north(50)));        // walks right up to the hunter
  const v = seen(l, jäger, 'Fuchs');
  assert.equal(v.exposed, false);
  assert.equal(v.transport, null);
  assert.equal(v.frozen, true);
  assert.deepEqual(v.pos, before);
  assert.deepEqual(game.useBonus(l, jäger, { type: 'trail', target: 'Fuchs' }).out.map(m => m.data), ['Fuchs ist untergetaucht.']);
  l.nextReveal = Date.now();
  game.tick(l);                                          // skipped update
  assert.deepEqual(seen(l, jäger, 'Fuchs').pos, before);
  l.nextReveal = Date.now();
  game.tick(l);                                          // dive over: back to normal
  assert.equal(fuchs.frozen, false);
  assert.equal(seen(l, jäger, 'Fuchs').exposed, true);
});

test('trail: target is live, effect goes to hunters and the target only', () => {
  const { l, jäger, fuchs, hase } = setup();
  game.updatePosition(l, fuchs, fix(north(2000)));
  game.updatePosition(l, fuchs, fix(north(3000)));
  const res = game.useBonus(l, jäger, { type: 'trail', target: 'Fuchs' });
  assert.equal(seen(l, jäger, 'Fuchs').pos.lat, north(3000).lat);
  assert.deepEqual(res.fx.map(m => m.to).sort(), [jäger.id, fuchs.id].sort());
  assert.equal(sentTo(res.fx, hase).length, 0);
});

test('sonar: finds hunted within radius × factor around the user only', () => {
  const { l, jäger, fuchs, hase } = setup({ sonarFactor: 10 });
  game.updatePosition(l, fuchs, fix(north(800)));       // inside 1000 m
  game.updatePosition(l, hase, fix(north(1500)));       // outside
  game.useBonus(l, jäger, { type: 'sonar' });
  assert.equal(seen(l, jäger, 'Fuchs').exposed, true);
  assert.equal(seen(l, jäger, 'Hase').exposed, false);
  assert.equal(fuchs.caught, false, 'sonar never widens the catch distance');
});

test('team chat reaches only the team, the all channel reaches everyone', () => {
  const { l, jäger, fuchs, hase } = setup();
  assert.deepEqual(game.chat(l, fuchs, { channel: 'team', text: 'Bin am Bahnhof' }).map(m => m.to).sort(), [fuchs.id, hase.id].sort());
  assert.equal(game.chat(l, fuchs, { channel: 'all', text: 'Hallo' }).length, 3);
  assert.deepEqual(l.chats.hunted.map(m => m.text), ['Bin am Bahnhof']);
  assert.equal(l.chats.hunter.length, 0);
});

test('play area: Ringbahn and circle borders', () => {
  const ring = game.playArea({});
  assert.equal(game.isOutside(ring, { lat: 52.5219, lng: 13.4132 }), false, 'Alexanderplatz');
  assert.equal(game.isOutside(ring, { lat: 52.5031, lng: 13.4691 }), false, 'Ostkreuz, on the ring');
  assert.equal(game.isOutside(ring, { lat: 52.5347, lng: 13.1974 }), true, 'Spandau');
  const circle = game.playArea({ areaType: 'circle', areaCenter: '52.52, 13.405', areaKm: 2 });
  assert.equal(game.isOutside(circle, north(1900)), false);
  assert.equal(game.isOutside(circle, north(2500)), true);
  assert.ok(game.playArea({ areaType: 'circle', areaCenter: '13.405, 52.52' }).error);
  assert.equal(game.playArea({ areaOn: false }), null);
});

test('outside flag only in the own view', () => {
  const { l, jäger, fuchs } = setup({ areaType: 'circle', areaCenter: '52.52, 13.405', areaKm: 1 });
  game.updatePosition(l, fuchs, fix(north(3000)));
  assert.equal(seen(l, fuchs, 'Fuchs').outside, true);
  assert.equal(seen(l, jäger, 'Fuchs').outside, false);
});

test('joining: names are unique, a running game takes no newcomers', () => {
  const { l, fuchs } = setup();
  assert.ok(game.join(l, { name: 'Neu', role: 'hunter' }, null, () => false).error, 'game already running');
  assert.equal(game.join(l, { name: 'fuchs', role: 'hunted' }, null, () => false).player, fuchs, 'old device gone: entry taken over');
  assert.ok(game.join(l, { name: 'fuchs', role: 'hunted' }, null, () => true).error, 'still online: name taken');
});

test('review: routes and bonus uses only come out once the game is over', () => {
  const { l, jäger, fuchs } = setup({ mode: 'catch' });
  game.updatePosition(l, fuchs, fix(north(2000)));
  game.updatePosition(l, fuchs, fix(north(2010)));       // under 30 m: not recorded
  game.updatePosition(l, fuchs, fix(north(1500)));
  game.updatePosition(l, fuchs, fix(north(2600)));
  game.useBonus(l, fuchs, { type: 'decoy', ...north(3000) });
  assert.equal(game.summary(l), null, 'nothing while the game runs');
  assert.equal(JSON.stringify(game.view(l, jäger)).includes('track'), false, 'routes are not in the live state');
  l.status = 'over';
  const s = game.summary(l);
  assert.equal(s.players.find(p => p.name === 'Fuchs').track.length, 3);
  const decoy = s.events.find(e => e.type === 'decoy');
  assert.equal(decoy.name, 'Fuchs');
  assert.equal(decoy.lat, north(3000).lat, 'shown where the decoy lay');
});

test('review: catches are logged where they happened, reset clears everything', () => {
  const { l, fuchs, hase } = setup({ mode: 'catch' });
  game.updatePosition(l, fuchs, fix(north(50)));
  game.updatePosition(l, hase, fix(north(70)));
  const s = game.summary(l);
  assert.deepEqual(s.events.map(e => [e.type, e.name]), [['caught', 'Fuchs'], ['caught', 'Hase']]);
  game.reset(l, () => true);
  assert.equal(l.log.length, 0);
  assert.equal(fuchs.track.length, 0);
});

test('decoy placed during the head start appears as soon as the hunt begins', () => {
  const { l, jäger, fuchs } = setup({ headMin: 5 });
  game.updatePosition(l, fuchs, fix(north(2000)));
  const res = game.useBonus(l, fuchs, { type: 'decoy', ...north(2500) });
  assert.match(res.out[0].data, /sobald der Vorsprung endet/);
  assert.equal(game.view(l, fuchs).timers.find(t => t.key === 'decoy').until, l.huntAt);
  l.huntAt = Date.now();                                 // head start over
  game.tick(l);
  assert.equal(seen(l, jäger, 'Fuchs').pos.lat, north(2500).lat);
  assert.equal(fuchs.decoy, null);
  assert.equal(game.view(l, fuchs).timers.find(t => t.key === 'decoyOn').until, l.nextReveal, 'active until the next update');
});

test('restart: chat is emptied on the server and every phone is told to clear it', () => {
  const { l, jäger, fuchs, hase } = setup();
  game.chat(l, fuchs, { channel: 'team', text: 'alt' });
  game.chat(l, jäger, { channel: 'all', text: 'alt' });
  const out = game.reset(l, () => true);
  assert.deepEqual(l.chats, { hunter: [], hunted: [], all: [] });
  assert.deepEqual(out.map(m => [m.event, m.data]), [jäger, fuchs, hase].map(() => ['chatLog', { team: [], all: [] }]));
});

test('station names under markers are a game setting, on by default', () => {
  const on = setup(), off = setup({ stations: false });
  assert.equal(game.view(on.l, on.jäger).stations, true);
  assert.equal(game.view(off.l, off.jäger).stations, false);
});
