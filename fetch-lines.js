// Run once: node fetch-lines.js  (saves Berlin U- and S-Bahn routes, stations and main bus routes from OpenStreetMap)
// Only one of them: node fetch-lines.js lines | stations | buses
const fs = require('fs');
const path = require('path');
const BBOX = '(52.3,12.9,52.75,13.8)';
const out = file => path.join(__dirname, 'public', file);

async function overpass(query) {
  const res = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    headers: { 'User-Agent': 'scotland-yard-berlin/1.0' },
    body: new URLSearchParams({ data: query })
  });
  if (!res.ok) throw new Error('OpenStreetMap server answered ' + res.status + '. Try again in a minute.');
  return (await res.json()).elements;
}

async function lines() {
  const ways = new Map(); // shared track is stored only once
  for (const route of await overpass(`[out:json][timeout:180];rel["route"~"^(subway|light_rail)$"]${BBOX};out geom;`)) {
    const kind = route.tags.route === 'subway' ? 'ubahn' : 'sbahn';
    for (const m of route.members) {
      if (m.type !== 'way' || !m.geometry || /^(platform|stop)/.test(m.role)) continue;
      ways.set(kind + m.ref, {
        type: 'Feature', properties: { kind },
        geometry: { type: 'LineString', coordinates: m.geometry.map(p => [p.lon, p.lat]) }
      });
    }
  }
  const features = [...ways.values()];
  const count = k => features.filter(f => f.properties.kind === k).length;
  if (!count('ubahn') || !count('sbahn')) throw new Error('Line data incomplete, nothing saved.');
  fs.writeFileSync(out('lines.geojson'), JSON.stringify({ type: 'FeatureCollection', features }));
  console.log(`Saved ${count('ubahn')} U-Bahn and ${count('sbahn')} S-Bahn sections.`);
}

// "S Friedrichstraße", "Berlin Hauptbahnhof", "Ostkreuz (Ringbahn)" -> one name per station.
const tidy = name => name.replace(/^(S\+U|S|U) /, '').replace(/^Berlin[- ]/, '').replace(/ \(.*\)$/, '').trim();

async function stations() {
  // Stops without switches are "halt", and some stations are drawn as areas: take their centre.
  const nodes = (await overpass(`[out:json][timeout:120];nwr["railway"~"^(station|halt)$"]["station"~"^(subway|light_rail)$"]${BBOX};out center;`))
    .map(e => e.center ? { ...e, lat: e.center.lat, lon: e.center.lon } : e);
  const list = []; // { name, kinds, points }: S and U at one place with one name become one station
  for (const n of nodes) {
    if (!n.tags.name) continue;
    const name = tidy(n.tags.name), kind = n.tags.station === 'subway' ? 'U' : 'S';
    const near = s => s.points.some(([lat, lng]) => Math.abs(lat - n.lat) < 0.005 && Math.abs(lng - n.lon) < 0.008); // ~500 m
    let s = list.find(s => s.name === name && near(s));
    if (!s) list.push(s = { name, kinds: [], points: [] });
    if (!s.kinds.includes(kind)) s.kinds.push(kind);
    s.points.push([+n.lat.toFixed(5), +n.lon.toFixed(5)]);
  }
  for (const s of list) s.kinds.sort().reverse(); // U before S, as on the signs
  const count = k => list.filter(s => s.kinds.includes(k)).length;
  if (count('U') < 100 || count('S') < 100) throw new Error('Station data incomplete, nothing saved.');
  fs.writeFileSync(out('stations.json'), JSON.stringify(list));
  console.log(`Saved ${list.length} stations (${count('U')} with U-Bahn, ${count('S')} with S-Bahn).`);
}

// Leaves out points that are less than ~4 m off the line (Douglas-Peucker), so phones load less.
function simplify(points) {
  if (points.length < 3) return points;
  const kx = 67800, ky = 111200; // metres per degree in Berlin
  const [a, b] = [points[0], points[points.length - 1]];
  const dx = (b[0] - a[0]) * kx, dy = (b[1] - a[1]) * ky, len = dx * dx + dy * dy;
  let far = 0, at = 0;
  points.forEach((p, i) => {
    const x = (p[0] - a[0]) * kx, y = (p[1] - a[1]) * ky;
    const t = len ? Math.max(0, Math.min(1, (x * dx + y * dy) / len)) : 0;
    const d = Math.hypot(x - t * dx, y - t * dy);
    if (d > far) { far = d; at = i; }
  });
  return far < 4 ? [a, b] : [...simplify(points.slice(0, at + 1)).slice(0, -1), ...simplify(points.slice(at))];
}

// Joins sections that touch end to end into longer lines, so line numbers have room.
function join(sections) {
  const ends = new Map(); // end point -> sections there
  const key = p => p.join();
  const left = new Set(sections);
  for (const s of sections) for (const p of [s[0], s[s.length - 1]]) ends.set(key(p), [...(ends.get(key(p)) || []), s]);
  const grow = line => {
    for (;;) {
      const end = key(line[line.length - 1]);
      const next = ends.get(end).find(s => left.has(s));
      if (!next) return line;
      left.delete(next);
      line.push(...(key(next[0]) === end ? next : [...next].reverse()).slice(1));
    }
  };
  const lines = [];
  for (const s of sections) if (left.delete(s)) lines.push(grow(grow([...s]).reverse()));
  return lines;
}

// Only MetroBus (M29) and express buses (X9): all routes together would cover nearly every main road.
async function buses() {
  const found = await overpass(`[out:json][timeout:180];rel["type"="route"]["route"="bus"]["ref"~"^[MX][0-9]+$"]${BBOX};out body;way(r)["highway"];out geom;`);
  const refs = new Map(); // way id -> bus numbers
  for (const r of found.filter(e => e.type === 'relation')) {
    for (const m of r.members) if (m.type === 'way') refs.set(m.ref, (refs.get(m.ref) || new Set()).add(r.tags.ref));
  }
  const groups = new Map(); // "M29 · M48" -> road sections those buses share
  for (const w of found.filter(e => e.type === 'way' && refs.has(e.id) && e.geometry?.length > 1)) {
    const ref = [...refs.get(w.id)].sort((a, b) => a.localeCompare(b, 'de', { numeric: true })).join(' · ');
    groups.set(ref, [...(groups.get(ref) || []), w.geometry.map(p => [+p.lon.toFixed(5), +p.lat.toFixed(5)])]);
  }
  const features = [...groups].map(([ref, sections]) => ({
    type: 'Feature', properties: { ref }, geometry: { type: 'MultiLineString', coordinates: join(sections).map(simplify) }
  }));
  const names = new Set([...groups.keys()].flatMap(k => k.split(' · ')));
  if (names.size < 15) throw new Error('Bus data incomplete, nothing saved.');
  fs.writeFileSync(out('buses.geojson'), JSON.stringify({ type: 'FeatureCollection', features }));
  console.log(`Saved ${names.size} bus routes.`);
}

(async () => {
  const only = process.argv[2];
  for (const [name, run] of Object.entries({ lines, stations, buses })) if (!only || only === name) await run();
})().catch(e => { console.error(e.message); process.exit(1); });
