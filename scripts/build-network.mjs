// OSM 원본(data/osm-raw.json) → 화면용 노선망(public/network.json)
// 실행: node scripts/build-network.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { norm } from '../lib/norm.mjs';
import { schematic } from './schematic.mjs';

// OSM ref → [서울시 실시간 API의 노선 이름, 화면 순서]. 실시간 API에 없는 노선은 rt=false.
const LINES = {
  '1': ['1호선', true], '2': ['2호선', true], '3': ['3호선', true], '4': ['4호선', true],
  '5': ['5호선', true], '6': ['6호선', true], '7': ['7호선', true], '8': ['8호선', true],
  '9': ['9호선', true], '경의·중앙': ['경의중앙선', true], '수인·분당': ['수인분당선', true],
  '신분당': ['신분당선', true], '공항철도': ['공항철도', true], '경춘': ['경춘선', true],
  '경강': ['경강선', true], '서해': ['서해선', true], 'W': ['우이신설선', true],
  'Silim': ['신림선', true], 'GTX-A': ['GTX-A', true],
  '인천1': ['인천1호선', false], 'I2': ['인천2호선', false], '김포 골드라인': ['김포골드라인', false],
  '용인': ['에버라인', false], 'U': ['의정부경전철', false],
};
const EXPRESS = /(?<!광역)급행|특급|직통/; // GTX-A 정식 이름의 "광역급행"은 급행 열차가 아니다

const raw = JSON.parse(readFileSync('data/osm-raw.json', 'utf8'));
const nodes = new Map(raw.elements.filter(e => e.type === 'node').map(n => [n.id, n]));
const rels = raw.elements.filter(e => e.type === 'relation' && LINES[e.tags.ref] && !EXPRESS.test(e.tags.name || ''));

// 등거리 투영: 서울 위도에서 경도 1도가 위도 1도보다 짧은 만큼 보정
const LAT0 = 37.55, LON0 = 126.98, K = Math.cos(LAT0 * Math.PI / 180), S = 4000;
const proj = (lat, lon) => [(lon - LON0) * K * S, -(lat - LAT0) * S];

const out = [];
for (const [ref, [id, rt]] of Object.entries(LINES)) {
  const mine = rels.filter(r => r.tags.ref === ref);
  if (!mine.length) { console.warn('노선 없음:', id); continue; }
  const st = new Map(); // 정규화한 역 이름 → {name, lat합, lon합, n}
  const paths = [];
  for (const r of mine) {
    const stops = [];
    for (const m of r.members) {
      if (m.type !== 'node' || !/^stop/.test(m.role)) continue;
      const n = nodes.get(m.ref), name = n?.tags?.name;
      if (!name) continue;
      const k = norm(name);
      const s = st.get(k) || { name: name.replace(/\s*\(.*?\)\s*/g, ''), lat: 0, lon: 0, n: 0 };
      s.lat += n.lat; s.lon += n.lon; s.n++; st.set(k, s);
      if (stops.at(-1) !== k) stops.push(k);
    }
    if (stops.length > 1) paths.push({ name: r.tags.name, stops });
  }
  const keys = [...st.keys()], idx = new Map(keys.map((k, i) => [k, i]));
  const edges = new Set();
  for (const p of paths) {
    p.stops = p.stops.map(k => idx.get(k));
    for (let i = 1; i < p.stops.length; i++) {
      const [a, b] = [p.stops[i - 1], p.stops[i]].sort((x, y) => x - y);
      edges.add(a + ',' + b);
    }
  }
  // 일부 경로에 정차역이 빠져 있어 생기는 건너뛰기 구간(a-c)을 지운다: a-b, b-c가 따로 있으면 a-c는 가짜
  const adj = keys.map(() => new Set());
  for (const e of edges) { const [a, b] = e.split(',').map(Number); adj[a].add(b); adj[b].add(a); }
  // 삼각형에서 가장 긴 변만 가짜다(세 변을 다 지우면 노선이 끊긴다)
  const pos = keys.map(k => { const s = st.get(k); return proj(s.lat / s.n, s.lon / s.n); });
  const len = (a, b) => Math.hypot(pos[a][0] - pos[b][0], pos[a][1] - pos[b][1]);
  for (const e of [...edges]) { const [a, c] = e.split(',').map(Number); if ([...adj[a]].some(b => b !== c && adj[b].has(c) && len(a, c) > Math.max(len(a, b), len(b, c)))) edges.delete(e); }
  out.push({
    id, rt, color: mine.map(r => r.tags.colour).find(c => /^#[0-9a-f]{6}$/i.test(c || '')) || '#8E8E93',
    stations: keys.map(k => { const s = st.get(k); const [x, y] = proj(s.lat / s.n, s.lon / s.n); return { k, name: s.name, x: +x.toFixed(1), y: +y.toFixed(1) }; }),
    edges: [...edges].map(e => e.split(',').map(Number)),
    paths,
  });
  console.log(id.padEnd(8), '역', String(keys.length).padStart(3), '구간', String(edges.size).padStart(3), '경로', paths.length);
}
schematic(out);   // 실제 위치 좌표를 도식형 격자 좌표로 바꾼다
mkdirSync('public', { recursive: true });
writeFileSync('public/network.json', JSON.stringify({ source: '© OpenStreetMap contributors (ODbL)', lines: out }));
console.log('완료: public/network.json', out.reduce((a, l) => a + l.stations.length, 0), '개 역');
