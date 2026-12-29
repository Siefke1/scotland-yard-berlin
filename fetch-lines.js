// Run once: node fetch-lines.js  (saves Berlin U- and S-Bahn routes and stations from OpenStreetMap)
// Only one of them: node fetch-lines.js lines   or   node fetch-lines.js stations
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

(async () => {
  const only = process.argv[2];
  if (only !== 'stations') await lines();
  if (only !== 'lines') await stations();
})().catch(e => { console.error(e.message); process.exit(1); });
