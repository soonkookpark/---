// 실제 위치 좌표 → 도식형(가로·세로·45도) 좌표
// 방법:
//  1) 환승역·종점·갈림역만 "기준역"으로 뽑아 격자 위에 놓는다. 기준역 사이 거리는 그 사이 역 수만큼.
//     (모든 구간이 가장 가까운 45도 방향을 향하도록 조금씩 당긴 뒤 격자점에 올린다)
//  2) 기준역 사이의 역들은 그 사이를 잇는 꺾은선 위에 같은 간격으로 늘어놓는다.
// 공식 노선도를 베낀 것이 아니라 실제 위치에서 계산으로 만든 배치다.
// ponytail: 자동 배치라 사람이 그린 노선도만큼 반듯하지 않다. 더 다듬으려면 OVERRIDE에 기준역 좌표를 직접 적는다.
const OVERRIDE = {}; // 예: { '강남': [12, 20] }  (격자 칸 단위, 기준역만)

export const CELL = 30; // 격자 한 칸의 화면 단위

// 두 점을 가로·세로·45도로만 잇는 꺾은선 (public/app.js의 route와 같은 규칙)
function route(A, B) {
  const dx = B.x - A.x, dy = B.y - A.y, ax = Math.abs(dx), ay = Math.abs(dy);
  if (!ax || !ay || ax === ay) return [A, B];
  const r = Math.abs(ax - ay) / 2, sx = Math.sign(dx), sy = Math.sign(dy);
  return ax > ay ? [A, { x: A.x + sx * r, y: A.y }, { x: B.x - sx * r, y: B.y }, B]
                 : [A, { x: A.x, y: A.y + sy * r }, { x: B.x, y: B.y - sy * r }, B];
}
function along(p, f) {
  const seg = p.slice(1).map((q, i) => Math.hypot(q.x - p[i].x, q.y - p[i].y));
  let d = seg.reduce((a, b) => a + b, 0) * f;
  for (let i = 0; ; i++) {
    if (d <= seg[i] || i === seg.length - 1) { const t = seg[i] ? d / seg[i] : 0; return { x: p[i].x + (p[i + 1].x - p[i].x) * t, y: p[i].y + (p[i + 1].y - p[i].y) * t }; }
    d -= seg[i];
  }
}

export function schematic(lines) {
  // 노선끼리 같은 역(환승역)은 한 점으로 묶는다. 이름이 같아도 멀리 떨어져 있으면 다른 역이다(신촌, 양평).
  const nodes = [];
  lines.forEach((l, li) => { for (const s of l.stations) {
    let n = nodes.find(n => n.k === s.k && Math.hypot(n.gx - s.x, n.gy - s.y) < 25);
    if (!n) nodes.push(n = { k: s.k, gx: s.x, gy: s.y, lines: new Set(), nb: new Set() });
    n.lines.add(li); s.node = nodes.indexOf(n);
  } });
  for (const l of lines) for (const [a, b] of l.edges) { const A = l.stations[a].node, B = l.stations[b].node; if (A !== B) { nodes[A].nb.add(B); nodes[B].nb.add(A); } }
  for (const n of nodes) n.key = n.nb.size !== 2 || n.lines.size > 1;

  // 기준역에서 기준역까지 이어지는 역들의 줄(구간 묶음)
  const sections = [], seen = new Set();
  nodes.forEach((n, i) => { if (!n.key) return; for (const first of n.nb) {
    const chain = [i, first];
    while (!nodes[chain.at(-1)].key) chain.push([...nodes[chain.at(-1)].nb].find(x => x !== chain.at(-2)));
    const id = chain.join(','), rid = [...chain].reverse().join(',');
    if (seen.has(id) || seen.has(rid)) continue;
    seen.add(id); sections.push(chain);
  } });
  // 묶음의 목표 길이(칸): 역 수만큼. 단 GTX처럼 역 사이가 아주 먼 구간은 실제 거리만큼은 벌린다
  // (안 그러면 연신내가 서울역 바로 옆에 붙어 주변 노선이 뒤엉킨다)
  const geo = c => c.slice(1).reduce((sum, n, i) => sum + Math.hypot(nodes[n].gx - nodes[c[i]].gx, nodes[n].gy - nodes[c[i]].gy), 0);
  const keyIdx = nodes.map((n, i) => n.key ? i : -1).filter(i => i >= 0);

  // 출발점: 실제 위치를 "역 사이 거리의 중간값 = 1칸"이 되게 줄인 것
  const lens = []; nodes.forEach((n, i) => n.nb.forEach(j => { if (i < j) lens.push(Math.hypot(n.gx - nodes[j].gx, n.gy - nodes[j].gy)); }));
  const unit = lens.sort((a, b) => a - b)[lens.length >> 1];
  for (const n of nodes) { n.x = n.gx / unit; n.y = n.gy / unit; }
  const FAR = +(process.env.FAR ?? 0.5);
  for (const c of sections) c.want = Math.max(c.length - 1, Math.round(geo(c) / unit * FAR));

  // 한 노선이 기준역을 지나갈 때 꺾이지 않게: (앞 기준역, 이 역, 뒤 기준역)
  const through = [];
  for (const i of keyIdx) for (const li of nodes[i].lines) {
    const mine = sections.filter(c => (c[0] === i || c.at(-1) === i) && nodes[c[0] === i ? c[1] : c.at(-2)].lines.has(li) && nodes[c[0]].lines.has(li) && nodes[c.at(-1)].lines.has(li));
    if (mine.length === 2) through.push([mine[0], i, mine[1]].map((c, n) => n === 1 ? c : { o: c[0] === i ? c.at(-1) : c[0], L: c.length - 1 }));
  }

  const T = 6000, Q = Math.PI / 4, PAD = +(process.env.PAD ?? 1), SOFT = +(process.env.SOFT ?? 0.5), GAP = +(process.env.GAP ?? 2);
  for (let it = 0; it < T; it++) {
    const w = it / T, snap = Math.min(1, w * 1.6);      // 처음엔 길이만 맞추고, 갈수록 방향까지 맞춘다
    for (const c of sections) {
      // 묶음마다 한 칸씩 여유를 준다: 환승역이 다닥다닥 붙은 도심이 넓어지고, 긴 외곽 구간은 거의 그대로다
      const A = nodes[c[0]], B = nodes[c.at(-1)];
      if (A === B) continue;
      const dx = B.x - A.x, dy = B.y - A.y, len = Math.hypot(dx, dy) || 1e-6;
      // 길이는 살살 맞춘다: 세게 맞추면 노선끼리 뒤엉킨다. 대신 너무 짧아지는 것만 확실히 막는다
      const o = Math.round(Math.atan2(dy, dx) / Q), diag = Math.abs(o) % 2 === 1, f = diag ? Math.SQRT2 : 1;
      const want = c.want + PAD, cur = len / f, m = (cur < want * 0.7 ? want * 0.7 : cur + (want - cur) * SOFT) * f;   // 대각선은 칸 수 기준으로 잰다
      const tx = dx / len * m * (1 - snap) + Math.cos(o * Q) * m * snap, ty = dy / len * m * (1 - snap) + Math.sin(o * Q) * m * snap;
      const cx = (dx - tx) * 0.15, cy = (dy - ty) * 0.15;
      A.x += cx; A.y += cy; B.x -= cx; B.y -= cy;
    }
    for (const [a, b, c] of through) {
      const A = nodes[a.o], B = nodes[b], C = nodes[c.o], f = a.L / (a.L + c.L);
      B.x += (A.x + (C.x - A.x) * f - B.x) * 0.06; B.y += (A.y + (C.y - A.y) * f - B.y) * 0.06;
    }
    for (let i = 0; i < keyIdx.length; i++) for (let j = i + 1; j < keyIdx.length; j++) {   // 기준역끼리 겹치지 않게
      const A = nodes[keyIdx[i]], B = nodes[keyIdx[j]], dx = B.x - A.x, dy = B.y - A.y;
      if (Math.abs(dx) > GAP || Math.abs(dy) > GAP) continue;
      const d = Math.hypot(dx, dy) || 1e-6;
      if (d >= GAP) continue;
      const p = (GAP - d) / d * 0.2;
      A.x -= dx * p; A.y -= dy * p; B.x += dx * p; B.y += dy * p;
    }
    if (w > 0.7) { const g = (w - 0.7) / 0.3 * 0.15; for (const i of keyIdx) { const n = nodes[i]; n.x += (Math.round(n.x) - n.x) * g; n.y += (Math.round(n.y) - n.y) * g; } }
  }

  // 기준역을 격자점에 올린다. 자리가 겹치면 가장 가까운 빈 칸으로
  const used = new Set();
  for (const i of keyIdx) {
    const n = nodes[i], rx = Math.round(n.x), ry = Math.round(n.y);
    let [x, y] = OVERRIDE[n.k] || [rx, ry];
    for (let r = 1; used.has(x + ',' + y) && r < 50; r++) {   // 좌표가 망가져도 끝없이 돌지 않게
      let best = null;
      for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) {
        if (!used.has((rx + dx) + ',' + (ry + dy)) && (!best || Math.hypot(dx, dy) < best.d)) best = { d: Math.hypot(dx, dy), x: rx + dx, y: ry + dy };
      }
      if (best) { x = best.x; y = best.y; }
    }
    used.add(x + ',' + y); n.x = x; n.y = y;
  }
  // 다듬기: 기준역을 하나씩 주변 칸으로 옮겨 보고, 엇갈림·꺾임·길이 어긋남이 줄어드는 자리로 옮긴다
  const inc = new Map(keyIdx.map(i => [i, sections.filter(c => c[0] === i || c.at(-1) === i)]));
  const thr = new Map(keyIdx.map(i => [i, through.filter(t => t[1] === i)]));
  const side = (a, b, c) => (c.x - a.x) * (b.y - a.y) - (b.x - a.x) * (c.y - a.y);
  const hit = (s, t) => {
    const a = nodes[s[0]], b = nodes[s.at(-1)], c = nodes[t[0]], d = nodes[t.at(-1)];
    if (a === c || a === d || b === c || b === d) return false;
    return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
  };
  // 한 줄 위에서 겹쳐 달리는가(서로 다른 노선이 같은 선 위에 포개짐)
  const overlap = (s, t) => {
    const a = nodes[s[0]], b = nodes[s.at(-1)], c = nodes[t[0]], d = nodes[t.at(-1)];
    if (side(a, b, c) !== 0 || side(a, b, d) !== 0) return false;
    const ux = b.x - a.x, uy = b.y - a.y, p = q => (q.x - a.x) * ux + (q.y - a.y) * uy, L = ux * ux + uy * uy;
    return Math.min(L, Math.max(p(c), p(d))) - Math.max(0, Math.min(p(c), p(d))) > 0;
  };
  // 점 q가 선분 a-b의 안쪽(끝점 제외)에 놓였는가
  const onSeg = (a, b, q) => side(a, b, q) === 0 && (q.x - a.x) * (q.x - b.x) + (q.y - a.y) * (q.y - b.y) < 0;
  const cost = i => {
    const n = nodes[i]; let v = 0;
    for (const t of sections) if (t[0] !== i && t.at(-1) !== i && onSeg(nodes[t[0]], nodes[t.at(-1)], n)) v += 5;   // 남의 노선 위에 올라앉음
    for (const s of inc.get(i)) {
      const o = nodes[s[0] === i ? s.at(-1) : s[0]];
      if (o === n) continue;
      const dx = Math.abs(o.x - n.x), dy = Math.abs(o.y - n.y), ch = Math.max(dx, dy);
      if (dx && dy && dx !== dy) v += 2;                       // 꺾임이 필요한 묶음
      v += Math.min(4, Math.abs(ch - s.want - PAD) * 0.5);     // 길이 어긋남
      if (ch < s.want * 0.6) v += 4;                           // 역이 다닥다닥 붙음
      for (const t of sections) if (t !== s) { if (hit(s, t)) v += 10; else if (overlap(s, t)) v += 6; }   // 엇갈림, 겹쳐 달림
      for (const j of keyIdx) if (j !== i && nodes[j] !== o && onSeg(n, o, nodes[j])) v += 5;
    }
    for (const [a, , c] of thr.get(i)) if (side(nodes[a.o], n, nodes[c.o]) !== 0) v += 1;   // 노선이 이 역에서 꺾임
    for (const j of keyIdx) if (j !== i) { const d = Math.max(Math.abs(nodes[j].x - n.x), Math.abs(nodes[j].y - n.y)); if (d === 0) v += 1000; else if (d < 2) v += 1; }
    return v;
  };
  const R = +(process.env.R ?? 2);
  for (let pass = 0, moved = true; pass < 40 && moved; pass++) {
    moved = false;
    for (const i of keyIdx) {
      const n = nodes[i], ox = n.x, oy = n.y;
      if (OVERRIDE[n.k]) continue;
      let best = cost(i), bx = ox, by = oy;
      for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++) {
        if (!dx && !dy) continue;
        n.x = ox + dx; n.y = oy + dy;
        const c = cost(i);
        if (c < best - 1e-9) { best = c; bx = n.x; by = n.y; }
      }
      n.x = bx; n.y = by;
      if (bx !== ox || by !== oy) moved = true;
    }
  }

  if (process.env.DUMP) console.log(JSON.stringify({ keys: Object.fromEntries(keyIdx.map(i => [nodes[i].k + (nodes[i].lines.size > 1 ? '' : '*'), [nodes[i].x, nodes[i].y]])), sections: sections.map(c => [nodes[c[0]].k, nodes[c.at(-1)].k, c.length - 1]) }));
  // 사이 역들을 꺾은선 위에 같은 간격으로
  for (const c of sections) {
    const path = route(nodes[c[0]], nodes[c.at(-1)]);
    for (let i = 1; i < c.length - 1; i++) Object.assign(nodes[c[i]], along(path, i / (c.length - 1)));
  }

  const minX = Math.min(...nodes.map(n => n.x)), minY = Math.min(...nodes.map(n => n.y));
  const r1 = v => Math.round(v * 100) / 100;
  for (const l of lines) for (const s of l.stations) { const n = nodes[s.node]; s.x = r1((n.x - minX) * CELL); s.y = r1((n.y - minY) * CELL); delete s.node; }

  // 품질 확인: 서로 만나지 않아야 할 묶음끼리 엇갈린 횟수(실제 지도에서도 엇갈리는 만큼은 정상)
  const cross = (px, py) => { let n = 0; const ccw = (a, b, c) => (px(c) - px(a)) * (py(b) - py(a)) - (px(b) - px(a)) * (py(c) - py(a));
    for (let i = 0; i < sections.length; i++) for (let j = i + 1; j < sections.length; j++) {
      const [a, b, c, d] = [sections[i][0], sections[i].at(-1), sections[j][0], sections[j].at(-1)].map(k => nodes[k]);
      if (new Set([a, b, c, d]).size < 4) continue;
      if (ccw(a, b, c) * ccw(a, b, d) < 0 && ccw(c, d, a) * ccw(c, d, b) < 0) n++;
    } return n; };
  console.log(`엇갈림: 실제 지도 ${cross(n => n.gx, n => n.gy)}곳 → 도식 ${cross(n => n.x, n => n.y)}곳`);
  let ov = 0; for (let i = 0; i < sections.length; i++) for (let j = i + 1; j < sections.length; j++) if (overlap(sections[i], sections[j])) ov++;
  console.log(`겹쳐 달리는 묶음 쌍: ${ov}`);
  const ok = sections.filter(c => { const dx = Math.abs(nodes[c[0]].x - nodes[c.at(-1)].x), dy = Math.abs(nodes[c[0]].y - nodes[c.at(-1)].y); return dx === 0 || dy === 0 || dx === dy; }).length;
  const tight = sections.filter(c => Math.max(Math.abs(nodes[c[0]].x - nodes[c.at(-1)].x), Math.abs(nodes[c[0]].y - nodes[c.at(-1)].y)) < (c.length - 1) * 0.6).length;
  console.log(`도식 배치: 역 ${nodes.length}개(기준역 ${keyIdx.length}개), 묶음 ${sections.length}개 중 꺾임 없는 것 ${ok}개(${Math.round(ok / sections.length * 100)}%), 역 간격이 좁은 묶음 ${tight}개`);
}
