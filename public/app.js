// 수도권 지하철 실시간 지도 화면
// 움직임 원칙: 모든 움직임은 스프링이고, 지금 화면에 보이는 값에서 출발한다(끌다가 다시 잡아도 튀지 않는다).

const $ = s => document.querySelector(s);
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent?.append(e); return e; };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const get = async url => { const r = await fetch(url); const j = await r.json(); if (!r.ok) throw new Error(j.error || '요청 실패'); return j; };
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const narrow = matchMedia('(max-width: 760px)');

// ---------- 스프링 (감쇠비 zeta: 1이면 튐 없음, response: 목표에 닿는 빠르기·초) ----------
class Spring {
  constructor(x, response = 0.4, zeta = 1, eps = 0.05) { this.x = this.t = x; this.v = 0; this.eps = eps; this.tune(response, zeta); }
  tune(response, zeta = 1) { this.k = (2 * Math.PI / response) ** 2; this.c = 4 * Math.PI * zeta / response; return this; }
  jump(x) { this.x = this.t = x; this.v = 0; }
  step(dt) {
    if (this.x === this.t && this.v === 0) return false;
    if (reduce.matches) { this.jump(this.t); return false; }
    for (let i = 0; i < 2; i++) { // 반으로 나눠 두 번 계산해야 빠른 스프링도 안정적이다
      this.v += (-this.k * (this.x - this.t) - this.c * this.v) * dt / 2;
      this.x += this.v * dt / 2;
    }
    if (Math.abs(this.v) < this.eps * 2 && Math.abs(this.x - this.t) < this.eps) { this.jump(this.t); return false; }
    return true;
  }
}
// 손을 뗀 속도로 어디까지 미끄러질지 (스크롤 감속과 같은 식)
const project = (v, rate = 0.998) => (v / 1000) * rate / (1 - rate);
// 끝을 넘겨 끌면 점점 덜 따라온다
const rubber = (over, size, c = 0.55) => (over * size * c) / (size + c * Math.abs(over));
// 최근 0.1초의 움직임으로 속도(px/초)를 잰다
const tracker = () => {
  const h = [];
  return {
    add(x, y) { const t = performance.now(); h.push({ t, x, y }); while (h.length > 2 && t - h[0].t > 100) h.shift(); },
    v() { if (h.length < 2) return [0, 0]; const a = h[0], b = h.at(-1), dt = (b.t - a.t) / 1000; return dt > 0.005 && performance.now() - b.t < 80 ? [(b.x - a.x) / dt, (b.y - a.y) / dt] : [0, 0]; },
  };
};

// ---------- 상태 ----------
const svg = $('#map'), camG = $('#cam'), trainsG = $('#trains'), labelsG = $('#labels');
const sheet = $('#sheet'), sheetInner = $('#sheet-inner');
let net, sel = null, keys = {}, cur = null, tok = 0, lastFocus = null, fast = {};
const trip = { from: null, to: null };   // 경로 찾기에서 고른 출발역·도착역
const byKey = new Map();      // 역 이름 키 → [{line, i}]
const trains = new Map();     // 열차 번호 → {g, sx, sy, ang, d}
let labels = [];
const C = { x: new Spring(0, 0.55), y: new Spring(0, 0.55), k: new Spring(0.4, 0.55, 1, 0.0005) };
const SH = new Spring(0, 0.35, 1, 0.3);  // 시트가 닫힌 쪽으로 밀려난 거리(px). 0이면 다 열림
const K_MIN = 0.12, K_MAX = 8, K_LABEL = 0.5;
const POLL_MS = 60000;   // 실시간 키는 하루 1,000회까지다. 15초면 4시간 만에 다 쓴다

const line = id => net.lines.find(l => l.id === id);
const SHORT = { 경의중앙선: '경의', 수인분당선: '수인', 신분당선: '신분당', 공항철도: '공항', 'GTX-A': 'A', 우이신설선: '우이', 인천1호선: '인1', 인천2호선: '인2', 김포골드라인: '김포', 에버라인: '용인', 의정부경전철: '의정부' };
const short = id => SHORT[id] || id.replace(/호선$|선$/, '');
// 밝은 노선색(노랑·연두) 위에서는 흰 글씨가 안 읽힌다
const ink = hex => { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) > 165 ? '#1C1C1E' : '#fff'; };
const badge = l => `<span class="badge" style="background:${l.color};color:${ink(l.color)}">${esc(short(l.id))}</span>`;

// ---------- 그리기 루프: 움직이는 것이 있을 때만 돈다 ----------
let raf = 0, last = 0, drawnK = 0;
function kick() { if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } }
function frame(now) {
  raf = 0;
  const dt = Math.max(0, Math.min((now - last) / 1000, 1 / 30)); last = now;   // 시계가 어긋나 음수가 나오면 스프링이 터진다
  let live = false;
  for (const s of [C.x, C.y, C.k, SH]) live = s.step(dt) || live;
  for (const t of trains.values()) { live = t.sx.step(dt) || live; live = t.sy.step(dt) || live; }
  draw();
  if (live) kick();
}
function draw() {
  const k = C.k.x, inv = 1 / k;
  camG.style.transform = `translate(${C.x.x}px, ${C.y.x}px) scale(${k})`;
  if (k !== drawnK) {
    drawnK = k;
    // 이름표가 겹치면 뒤에 오는 것을 숨긴다(확대하면 다시 나온다)
    const placed = [];
    for (const l of labels) {
      const x = l.x * k + l.box[0], y = l.y * k + l.box[1], w = l.box[2], h = l.box[3];
      const hit = placed.some(p => x < p.x + p.w && p.x < x + w && y < p.y + p.h && p.y < y + h);
      l.e.style.display = hit ? 'none' : '';
      if (hit) continue;
      placed.push({ x, y, w, h });
      l.e.setAttribute('transform', `translate(${l.x} ${l.y}) scale(${inv})`);
    }
    svg.classList.toggle('near', k >= K_LABEL);
  }
  // 열차는 진행 방향의 오른쪽으로 6px 비켜 그린다 → 마주 오는 열차가 겹치지 않는다
  for (const t of trains.values()) t.g.setAttribute('transform', `translate(${t.sx.x} ${t.sy.x}) scale(${inv}) rotate(${t.ang}) translate(0 6)`);
  if (!sheet.hidden) {
    sheet.style.transform = narrow.matches ? `translateY(${SH.x}px)` : `translateX(${SH.x}px)`;
    if (SH.t > 0 && SH.x === SH.t) { sheet.hidden = true; sheetInner.innerHTML = ''; }
  }
}

// ---------- 도식형 구간: 가로·세로·45도로만 잇는다 ----------
// 두 역이 반듯하게 놓이지 않았으면 가운데에 45도 꺾임을 넣는다(직선 절반 → 대각선 → 직선 절반).
function route(A, B) {
  const dx = B.x - A.x, dy = B.y - A.y, ax = Math.abs(dx), ay = Math.abs(dy);
  if (ax < 0.5 || ay < 0.5 || Math.abs(ax - ay) < 0.5) return [A, B];   // 소수점 오차만큼 어긋난 것은 반듯한 것으로 본다
  const r = Math.abs(ax - ay) / 2, sx = Math.sign(dx), sy = Math.sign(dy);
  return ax > ay ? [A, { x: A.x + sx * r, y: A.y }, { x: B.x - sx * r, y: B.y }, B]
                 : [A, { x: A.x, y: A.y + sy * r }, { x: B.x, y: B.y - sy * r }, B];
}
// 구간을 따라 f(0~1)만큼 간 지점
function along(A, B, f) {
  const p = route(A, B), seg = p.slice(1).map((q, i) => Math.hypot(q.x - p[i].x, q.y - p[i].y));
  let d = seg.reduce((a, b) => a + b, 0) * f;
  for (let i = 0; i < seg.length; i++) {
    if (d <= seg[i] || i === seg.length - 1) { const t = seg[i] ? d / seg[i] : 0; return { x: p[i].x + (p[i + 1].x - p[i].x) * t, y: p[i].y + (p[i + 1].y - p[i].y) * t, ang: Math.atan2(p[i + 1].y - p[i].y, p[i + 1].x - p[i].x) * 180 / Math.PI }; }
    d -= seg[i];
  }
}

// 구간을 갈림역·종점까지 한 줄로 잇는다(꺾이는 곳을 둥글게 돌리려면 이어진 선이어야 한다)
function chains(l) {
  const nb = l.stations.map(() => []), used = new Set(), out = [], key = (a, b) => a < b ? a + '-' + b : b + '-' + a;
  for (const [a, b] of l.edges) { nb[a].push(b); nb[b].push(a); }
  const walk = a => {
    for (const first of nb[a]) {
      if (used.has(key(a, first))) continue;
      const c = [a];
      for (let p = a, q = first; ;) {
        used.add(key(p, q)); c.push(q);
        const n = nb[q][0] === p ? nb[q][1] : nb[q][0];
        if (nb[q].length !== 2 || used.has(key(q, n))) break;
        p = q; q = n;
      }
      out.push(c);
    }
  };
  nb.forEach((n, i) => { if (n.length !== 2) walk(i); });
  nb.forEach((n, i) => walk(i));   // 갈림이 없는 순환선
  return out;
}
// 꺾이는 곳을 둥글게 돈다. 역이 있는 꼭짓점은 점이 선에서 벗어나 보이지 않게 조금만 깎는다.
function smooth(P, R) {
  let d = `M${P[0].x} ${P[0].y}`;
  for (let i = 1; i < P.length - 1; i++) {
    const a = P[i - 1], b = P[i], c = P[i + 1], la = Math.hypot(b.x - a.x, b.y - a.y), lc = Math.hypot(c.x - b.x, c.y - b.y);
    const r = Math.min(R ?? (b.k ? 3 : 12), la / 2, lc / 2);
    if (!(r > 0)) continue;
    d += `L${b.x - (b.x - a.x) / la * r} ${b.y - (b.y - a.y) / la * r}Q${b.x} ${b.y} ${b.x + (c.x - b.x) / lc * r} ${b.y + (c.y - b.y) / lc * r}`;
  }
  return d + `L${P.at(-1).x} ${P.at(-1).y}`;
}

// ---------- 지도 만들기 ----------
let caseEl, xRing, xHole;
function buildMap() {
  const edgesG = $('#edges'), dotsG = $('#dots');
  for (const l of net.lines) {
    l.idx = new Map(l.stations.map((s, i) => [s.k, i]));
    l.nb = l.stations.map(() => []);
    for (const [a, b] of l.edges) { l.nb[a].push(b); l.nb[b].push(a); }
    l.stations.forEach((s, i) => { if (!byKey.has(s.k)) byKey.set(s.k, []); byKey.get(s.k).push({ line: l, i }); });
    const d = chains(l).map(c => smooth(c.slice(1).reduce((P, i, n) => P.concat(route(l.stations[c[n]], l.stations[i]).slice(1)), [l.stations[c[0]]]))).join('');
    l.edgeEl = el('path', { d, stroke: l.color, class: l.rt ? '' : 'nolive' }, edgesG);
    const dots = l.stations.map(s => `M${s.x} ${s.y}l.01 0`).join('');   // 길이 0에 가까운 선 + 둥근 끝 = 확대해도 크기가 같은 점
    l.ringEl = el('path', { d: dots, stroke: l.color, class: 'ring' }, dotsG);
    l.holeEl = el('path', { d: dots, class: 'hole' }, dotsG);
  }
  // 한강: 강을 건너는 구간(서쪽→동쪽)의 가운데를 이어 그린다. 도식이라 실제 물길과 모양은 다르고, 어느 역이 강 어느 쪽인지만 맞다.
  const st = k => { const h = byKey.get(k)?.[0]; return h && h.line.stations[h.i]; };
  const mid = [['김포공항', '능곡'], ['마곡나루', '디지털미디어시티'], ['당산', '합정'], ['여의나루', '마포'], ['노량진', '용산'], ['동작', '이촌'], ['압구정', '옥수'], ['청담', '자양'], ['잠실나루', '강변'], ['천호', '광나루']]
    .map(([a, b]) => [st(a), st(b)]).filter(([a, b]) => a && b).map(([a, b]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }))
    .filter((p, i, all) => !i || Math.hypot(p.x - all[i - 1].x, p.y - all[i - 1].y) > 60);   // 바짝 붙은 점은 물길을 꺾이게 만든다
  if (mid.length > 1) {
    const a = mid[0], z = mid.at(-1), c = mid[mid.length >> 1];
    // 점들을 부드러운 곡선 하나로 잇는다(Catmull-Rom → 베지어)
    const P = [{ x: a.x - 900, y: a.y }, ...mid, { x: z.x + 900, y: z.y }], at = i => P[Math.max(0, Math.min(P.length - 1, i))];
    const d = P.slice(1).reduce((s, p, i) => s + `C${at(i).x + (p.x - at(i - 1).x) / 6} ${at(i).y + (p.y - at(i - 1).y) / 6} ${p.x - (at(i + 2).x - at(i).x) / 6} ${p.y - (at(i + 2).y - at(i).y) / 6} ${p.x} ${p.y}`, `M${P[0].x} ${P[0].y}`);
    el('path', { d }, $('#water'));
    el('text', { x: c.x, y: c.y + 5, 'text-anchor': 'middle' }, $('#water')).textContent = '한강';
  }
  // 선택한 노선만 쓰는 것: 다른 노선과 떼어 놓는 테두리, 환승역 표시
  caseEl = el('path', { class: 'case' }, edgesG); xRing = el('path', { class: 'xring' }, dotsG); xHole = el('path', { class: 'xhole' }, dotsG);
}

function buildLineList() {
  const nav = $('#lines');
  const group = (title, list) => `<h3>${title}</h3>` + list.map(l =>
    `<button type="button" class="line" data-id="${esc(l.id)}" aria-pressed="false">${badge(l)}<span>${esc(l.id)}</span><span class="n"></span></button>`).join('');
  nav.innerHTML = group('실시간 위치 제공', net.lines.filter(l => l.rt)) + group('노선만 표시', net.lines.filter(l => !l.rt));
  nav.addEventListener('click', e => { const b = e.target.closest('.line'); if (b) selectLine(b.dataset.id); });
}

function selectLine(id, fit = true) {
  if (sel === id) { if (fit) fitLine(true); return; }
  const first = sel === null;
  sel = id;
  const l = line(id);
  for (const x of net.lines) { const on = x === l; x.edgeEl.classList.toggle('on', on); x.ringEl.classList.toggle('on', on); x.holeEl.classList.toggle('on', on); }
  const xfer = s => byKey.get(s.k).length > 1, xd = l.stations.filter(xfer).map(s => `M${s.x} ${s.y}l.01 0`).join('');
  caseEl.setAttribute('d', l.edgeEl.getAttribute('d')); xRing.setAttribute('d', xd); xHole.setAttribute('d', xd);
  l.edgeEl.parentNode.append(caseEl, l.edgeEl); l.ringEl.parentNode.append(l.ringEl, l.holeEl, xRing, xHole);   // 선택한 노선을 맨 위에
  for (const b of document.querySelectorAll('.line')) {
    const on = b.dataset.id === id; b.setAttribute('aria-pressed', on); b.querySelector('.n').textContent = '';
    if (on && narrow.matches) b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: reduce.matches ? 'auto' : 'smooth' });
  }
  setLabels(l.stations.map((s, i) => ({ s, near: l.nb[i].map(j => l.stations[j]), pri: xfer(s) })));
  for (const t of trains.values()) t.g.remove();
  trains.clear();
  head(l, null);
  if (fit) fitLine(!first);
  poll();
  kick();
}
// 역 이름은 선이 지나가지 않는 쪽(오른쪽·왼쪽·위·아래)에 놓는다. 가로 구간은 위아래로 번갈아 놓아야 옆 역과 겹치지 않는다.
function setLabels(items) {
  labelsG.textContent = '';
  let n = 0;
  labels = items.map(({ s, near, pri }) => {
    const angs = near.map(q => { const p = route(s, q)[1]; return Math.atan2(p.y - s.y, p.x - s.x) * 180 / Math.PI; });
    const g = [0, 180, -90, 90].map(c => Math.min(180, ...angs.map(a => Math.abs((a - c + 540) % 360 - 180))));   // 오른쪽·왼쪽·위·아래가 선에서 얼마나 떨어졌나
    let side = g[0] >= Math.max(...g) - 1 ? 0 : g.indexOf(Math.max(...g));
    if (side >= 2 && Math.abs(g[2] - g[3]) < 1) side = 2 + n++ % 2;
    const o = pri ? 13 : 10, len = s.name.length * 13.5 + 8;
    const e = el('text', [{ x: o, y: 4 }, { x: -o, y: 4, 'text-anchor': 'end' }, { y: -o, 'text-anchor': 'middle' }, { y: o + 9, 'text-anchor': 'middle' }][side], el('g', pri ? { class: 'x' } : {}, labelsG));
    e.textContent = s.name;
    return { x: s.x, y: s.y, e: e.parentNode, box: [[o - 3, -9, len, 17], [3 - o - len, -9, len, 17], [-len / 2, -o - 13, len, 16], [-len / 2, o - 3, len, 16]][side], pri };
  }).sort((a, b) => b.pri - a.pri);   // 겹치면 환승역 이름이 남는다
  drawnK = 0;
  kick();
}

// ---------- 카메라 ----------
function insets() {
  if (narrow.matches) return { l: 16, t: $('#panel').offsetHeight + 28, r: 16, b: sheet.hidden ? 40 : sheet.offsetHeight + 16 };
  return { l: 300 + 36, t: 36, r: (sheet.hidden ? 0 : 372) + 36, b: 36 };
}
function fitLine(animated, pts = line(sel).stations) {
  const xs = pts.map(s => s.x), ys = pts.map(s => s.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const p = insets(), w = innerWidth - p.l - p.r, h = innerHeight - p.t - p.b;
  const k = Math.max(K_MIN, Math.min(3, w / (x1 - x0 || 1), h / (y1 - y0 || 1)));
  moveCam(p.l + w / 2 - (x0 + x1) / 2 * k, p.t + h / 2 - (y0 + y1) / 2 * k, k, animated);
}
function moveCam(x, y, k, animated) {
  for (const s of [C.x, C.y, C.k]) s.tune(0.55, 1);
  if (animated) { C.x.t = x; C.y.t = y; C.k.t = k; } else { C.x.jump(x); C.y.jump(y); C.k.jump(k); }
  kick();
}
function zoomAt(px, py, k, animated) {
  k = Math.max(K_MIN, Math.min(K_MAX, k));
  const from = animated ? 't' : 'x', r = k / C.k[from];
  moveCam(px - (px - C.x[from]) * r, py - (py - C.y[from]) * r, k, animated);
}
function centerOn(s) {
  const p = insets(), k = Math.max(C.k.t, 1.4);
  moveCam(p.l + (innerWidth - p.l - p.r) / 2 - s.x * k, p.t + (innerHeight - p.t - p.b) / 2 - s.y * k, k, true);
}

// 끌기·두 손가락 확대·휠. 누르는 순간 진행 중인 움직임을 멈추고 손가락을 1:1로 따라간다.
function bindMap() {
  const pts = new Map();
  let g = null; // 현재 제스처
  const start = () => {
    const a = [...pts.values()];
    g = { cx: C.x.x, cy: C.y.x, ck: C.k.x, moved: g?.moved || a.length > 1, tr: tracker(),
      mx: a.reduce((s, p) => s + p.x, 0) / a.length, my: a.reduce((s, p) => s + p.y, 0) / a.length,
      dist: a.length > 1 ? Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) : 0 };
  };
  svg.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    svg.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    C.x.jump(C.x.x); C.y.jump(C.y.x); C.k.jump(C.k.x);
    if (pts.size === 1) g = null;
    start();
  });
  svg.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const a = [...pts.values()], mx = a.reduce((s, p) => s + p.x, 0) / a.length, my = a.reduce((s, p) => s + p.y, 0) / a.length;
    if (!g.moved && Math.hypot(mx - g.mx, my - g.my) < 6) return;   // 살짝 떨린 것은 누르기로 본다
    g.moved = true; svg.classList.add('dragging');
    let k = g.ck;
    if (a.length > 1 && g.dist) k = Math.max(K_MIN, Math.min(K_MAX, g.ck * Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) / g.dist));
    const r = k / g.ck;
    C.k.jump(k); C.x.jump(mx - (g.mx - g.cx) * r); C.y.jump(my - (g.my - g.cy) * r);
    g.tr.add(mx, my);
    kick();
  });
  const end = e => {
    if (!pts.delete(e.pointerId)) return;
    if (pts.size) { start(); return; }
    svg.classList.remove('dragging');
    if (!g.moved) { if (e.type === 'pointerup') tap(e.clientX, e.clientY); return; }
    const [vx, vy] = g.tr.v();
    for (const s of [C.x, C.y]) s.tune(0.7, 1);
    C.x.t = C.x.x + project(vx); C.x.v = vx;   // 손을 뗀 속도를 그대로 이어받아 미끄러진다
    C.y.t = C.y.x + project(vy); C.y.v = vy;
    kick();
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, C.k.x * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), false);
  }, { passive: false });
  const mid = () => { const p = insets(); return [p.l + (innerWidth - p.l - p.r) / 2, p.t + (innerHeight - p.t - p.b) / 2]; };
  $('#z-in').onclick = () => zoomAt(...mid(), C.k.t * 1.6, true);
  $('#z-out').onclick = () => zoomAt(...mid(), C.k.t / 1.6, true);
  $('#z-fit').onclick = () => fitLine(true);
}

// 누른 자리에서 가장 가까운 열차, 없으면 역
function tap(px, py) {
  const k = C.k.x, mx = (px - C.x.x) / k, my = (py - C.y.x) / k, R = 18 / k;
  let best = null, bd = R;
  for (const [no, t] of trains) { const d = Math.hypot(t.sx.x - mx, t.sy.x - my); if (d < bd) { bd = d; best = no; } }
  if (best) return openTrain(best);
  bd = R;
  for (const l of net.lines) l.stations.forEach((s, i) => {
    const d = Math.hypot(s.x - mx, s.y - my) - (l.id === sel ? R / 3 : 0);   // 선택한 노선의 역을 우선
    if (d < bd) { bd = d; best = { l, i }; }
  });
  if (best) openStation(best.l, best.i);
  else if (cur) closeSheet();
}

// ---------- 열차 ----------
// 열차가 다음에 갈 역과 지나온 역을 찾는다: 이 역을 지나 종착역으로 가는 운행 경로를 고른다.
function neighbors(l, si, tr) {
  const di = l.idx.get(tr.dest);
  const isRing = p => p.stops[0] === p.stops.at(-1);
  // 먼저 끝이 있는 경로(지선 포함)에서 찾고, 없으면 순환 경로에서 찾는다.
  // 순환선은 종착역만으로 방향을 알 수 없어 상하행 값으로 고른다(0 내선, 1 외선).
  for (const ring of [false, true]) for (const p of l.paths) {
    if (isRing(p) !== ring) continue;
    const i = p.stops.indexOf(si);
    if (i < 0) continue;
    if (ring ? !p.name.includes(tr.updn === 0 ? '내선' : '외선') : (di == null || p.stops.indexOf(di, i + 1) < 0)) continue;
    const n = p.stops.length;
    return { next: p.stops[i + 1] ?? (ring ? p.stops[1] : null), prev: p.stops[i - 1] ?? (ring ? p.stops[n - 2] : null) };
  }
  return { next: null, prev: null };
}
function place(l, tr) {
  const si = l.idx.get(tr.st);
  if (si == null) return null;
  const { next, prev } = neighbors(l, si, tr);
  const S = l.stations[si], N = l.stations[next] || null, P = l.stations[prev] || null;
  // 0 진입, 1 도착, 2 출발, 3 전역 출발. API는 좌표를 주지 않으므로 역 사이 어디쯤인지는 어림값이다.
  if (tr.status === 0 && P) return along(P, S, 0.8);
  if (tr.status === 3 && P) return along(P, S, 0.4);
  if (tr.status === 2 && N) return along(S, N, 0.2);
  const ang = N ? along(S, N, 0).ang : P ? along(P, S, 1).ang : null;   // 역에 서 있을 때는 나갈 방향을 본다
  return { x: S.x, y: S.y, ang };
}
function updateTrains(l, data) {
  const seen = new Set();
  let lost = 0;
  for (const d of data.trains) {
    const p = place(l, d);
    if (!p) { lost++; continue; }
    seen.add(d.no);
    let t = trains.get(d.no);
    if (!t) {
      const g = el('g', { class: 'train' }, trainsG);
      el('rect', { x: -9, y: -5.5, width: 18, height: 11, rx: 5.5, fill: l.color }, g);
      el('path', { d: d.express ? 'M-4.5 -2.5l3 2.5-3 2.5M.5 -2.5l3 2.5-3 2.5' : 'M-1.5 -2.5l3 2.5-3 2.5' }, g).style.stroke = ink(l.color);   // 급행은 화살표 두 개
      t = { g, sx: new Spring(p.x, 5, 1, 0.02), sy: new Spring(p.y, 5, 1, 0.02), ang: p.ang ?? 0 };
      trains.set(d.no, t);
    }
    t.d = d; t.sx.t = p.x; t.sy.t = p.y;
    if (p.ang != null) t.ang = p.ang;
  }
  for (const [no, t] of trains) if (!seen.has(no)) { t.g.remove(); trains.delete(no); }
  if (lost) console.warn(`${l.id}: 노선도에서 역을 찾지 못한 열차 ${lost}대`, data.trains.filter(d => !l.idx.has(d.st)).map(d => d.stName));
  markSelected();
  kick();
}
const markSelected = () => { for (const [no, t] of trains) t.g.classList.toggle('sel', cur?.type === 'tr' && cur.no === no); };

function head(l, data, err) {
  $('#p-line').textContent = l.id;
  const count = $('#p-count'), unit = $('#p-unit'), st = $('#p-status');
  st.classList.toggle('err', !!err);
  if (!l.rt) { count.textContent = l.stations.length; unit.textContent = '개 역'; st.textContent = '이 노선은 실시간 위치가 제공되지 않습니다'; return; }
  unit.textContent = '대 운행 중';
  if (err) { st.textContent = `불러오지 못했습니다 · ${POLL_MS / 1000}초 뒤 다시 시도`; return; }
  if (!data) { count.textContent = '–'; st.textContent = '열차 위치 불러오는 중'; return; }
  count.textContent = data.total;
  const n = document.querySelector(`.line[data-id="${CSS.escape(l.id)}"] .n`); if (n) n.textContent = data.total + '대';
  st.textContent = !data.total ? '지금 운행 중인 열차가 없습니다'
    : `${data.at || ''} 기준` + (data.partial ? ` · 지도에는 ${trains.size}대만 표시` : ` · ${POLL_MS / 1000}초마다 갱신`);
}

async function poll() {
  const l = line(sel);
  if (!l?.rt) return;
  try {
    const data = await get('/api/positions?line=' + encodeURIComponent(l.id));
    if (l.id !== sel) return;
    updateTrains(l, data); head(l, data);
    if (cur?.type === 'tr') trainStatus();
  } catch (e) { if (l.id === sel) head(l, null, e); }
}

// ---------- 상세 시트 ----------
const sheetSize = () => narrow.matches ? sheet.offsetHeight || innerHeight * 0.68 : 372 + 12;
function openSheet() {
  const was = sheet.hidden;
  sheet.hidden = false;
  if (was) SH.jump(sheetSize());       // 닫혀 있었으면 바깥에서, 열리는 중이었으면 지금 자리에서 출발
  SH.tune(0.35, 1); SH.t = 0;
  draw(); kick();
  sheetInner.querySelector('h2')?.focus({ preventScroll: true });
}
function closeSheet(v = 0) {
  if (sheet.hidden) return;
  SH.tune(0.35, 1); SH.t = sheetSize(); SH.v = v;   // 들어온 길로 나간다
  if (cur?.type === 'route') clearRoute();
  cur = null; tok++; markSelected(); kick();
  lastFocus?.focus?.({ preventScroll: true }); lastFocus = null;
}
function bindSheet() {
  let d = null;
  sheet.addEventListener('pointerdown', e => {
    if (!narrow.matches || e.target.closest('button') || !e.target.closest('.grab, .s-head')) return;
    sheet.setPointerCapture(e.pointerId);
    d = { y: e.clientY, o: SH.x, tr: tracker() };
    SH.jump(SH.x);
  });
  sheet.addEventListener('pointermove', e => {
    if (!d) return;
    const o = d.o + e.clientY - d.y, size = sheetSize();
    SH.jump(o < 0 ? -rubber(-o, size) : o);    // 위로는 고무줄처럼 버틴다
    d.tr.add(0, e.clientY); kick();
  });
  const up = () => {
    if (!d) return;
    const v = d.tr.v()[1], size = sheetSize(); d = null;
    if (SH.x + project(v) > size * 0.45) closeSheet(v);
    else { SH.tune(0.35, 0.85); SH.t = 0; SH.v = v; kick(); }   // 던진 힘이 있을 때만 살짝 튄다
  };
  sheet.addEventListener('pointerup', up);
  sheet.addEventListener('pointercancel', up);
  sheet.addEventListener('click', e => {
    if (e.target.closest('.close')) closeSheet();
    const tab = e.target.closest('[role="tab"]'); if (tab && cur?.type === 'st') { cur.tab = tab.dataset.tab; stationTabs(); loadTab(); }
    if (e.target.closest('.retry')) cur?.type === 'st' ? loadTab() : loadCongestion();
    const tb = e.target.closest('[data-trip]'); if (tb && cur?.type === 'st') setTrip(tb.dataset.trip, cur.s);
  });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });
}
const CLOSE = '<button type="button" class="close" aria-label="닫기"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
const loading = '<div class="sk" style="width:70%"></div><div class="sk"></div><div class="sk" style="width:85%"></div>';
const state = (title, text, retry) => `<div class="state"><b>${esc(title)}</b>${esc(text)}${retry ? '<br><button type="button" class="btn retry">다시 시도</button>' : ''}</div>`;
const body = () => sheetInner.querySelector('.s-body');

// --- 역 ---
const TABS = [['arr', '도착'], ['time', '시간표'], ['faci', '시설']];
function openStation(l, i) {
  lastFocus ??= document.activeElement;
  const s = l.stations[i];
  if (l.id !== sel) selectLine(l.id, false);
  cur = { type: 'st', line: l, s, tab: 'arr' };
  markSelected();
  sheetInner.innerHTML = `<header class="s-head"><p class="cap">역</p><h2 tabindex="-1">${esc(s.name)}</h2>
    <div class="badges">${byKey.get(s.k).map(x => badge(x.line)).join('')}</div>${CLOSE}</header>
    <div class="trip-btns"><button type="button" class="btn" data-trip="from">여기서 출발</button><button type="button" class="btn" data-trip="to">여기로 도착</button></div>
    <div class="seg" role="tablist" aria-label="역 정보 종류">${TABS.map(([id, t]) => `<button type="button" role="tab" data-tab="${id}">${t}</button>`).join('')}</div>
    <div class="s-body" role="tabpanel"></div>`;
  history.replaceState(null, '', '#' + encodeURIComponent(s.name));   // 주소를 복사해 보내면 같은 역이 열린다
  stationTabs(); openSheet(); centerOn(s); loadTab();
}
function stationTabs() { for (const b of sheetInner.querySelectorAll('[role="tab"]')) b.setAttribute('aria-selected', b.dataset.tab === cur.tab); }

async function loadTab(quiet) {
  const my = ++tok, c = cur, q = `station=${encodeURIComponent(c.s.k)}&line=${encodeURIComponent(c.line.id)}`;
  if (!quiet) body().innerHTML = loading;
  try {
    const data = await get(`/api/${{ arr: 'arrivals', time: 'timetable', faci: 'facilities' }[c.tab]}?${q}`);
    if (my !== tok) return;
    body().innerHTML = { arr: arrivalsHtml, time: timetableHtml, faci: facilitiesHtml }[c.tab](data, c);
  } catch (e) {
    if (my === tok && !quiet) body().innerHTML = state('정보를 불러오지 못했습니다', e.message, true);
  }
}

function arrivalsHtml(d) {
  if (d.needKey) return state('샘플 키로는 서울역 도착 정보만 볼 수 있습니다', '실시간 지하철 인증키를 .env 파일의 SEOUL_RT_KEY에 넣으면 모든 역이 나옵니다.');
  if (!d.list.length) return state('지금 들어오는 열차가 없습니다', '운행이 끝났거나, 실시간 도착 정보가 제공되지 않는 역입니다.');
  const groups = Map.groupBy(d.list, a => a.line);
  let first = true, html = '';
  for (const [name, list] of groups) {
    const l = line(name);
    html += `<h3>${l ? badge(l) : ''}${esc(name)}</h3>`;
    for (const a of list) {
      html += `<div class="row${first ? ' first' : ''}"><div class="main">${esc(a.toward)}${a.kind && a.kind !== '일반' ? `<span class="tag">${esc(a.kind)}</span>` : ''}${a.last ? '<span class="tag warn">막차</span>' : ''}
        <small>현재 위치 ${esc(a.now)}${a.door ? ` · 내리는 문 ${esc(a.door)}` : ''}</small></div><div class="val">${esc(a.msg)}</div></div>`;
      first = false;
    }
  }
  return html + (d.partial ? '<p class="hint">샘플 키라서 5건까지만 보입니다. 실시간 지하철 인증키를 넣으면 전부 나옵니다.</p>' : '');
}
function timetableHtml(d, c) {
  if (!d.found) return d.needKey
    ? state('시간표는 인증키가 있어야 볼 수 있습니다', '샘플 키로는 역 5곳의 정보만 받을 수 있어 이 역을 찾지 못했습니다.')
    : state('이 역은 시간표가 제공되지 않습니다', `${c.line.id} ${c.s.name}의 시간표가 서울 열린데이터광장에 없습니다.`);
  const day = { 1: '평일', 2: '토요일', 3: '일요일' }[d.week];
  return d.dirs.map((rows, i) => `<h3>${['상행·내선', '하행·외선'][i]} · ${day}</h3>` + (rows.length
    ? rows.map(r => `<div class="row"><div class="main">${esc(r.dest)}행${r.express ? '<span class="tag">급행</span>' : ''}</div><div class="val">${esc(r.t)}</div></div>`).join('')
    : '<p class="hint">오늘 남은 열차가 없습니다.</p>')).join('')
    + (d.needKey ? '<p class="hint">샘플 키라서 시간표의 첫 5건 안에서만 찾았습니다. 일반 인증키를 넣으면 전체가 나옵니다.</p>' : '');
}
function facilitiesHtml(d) {
  // 빠른 하차: 방면별로 계단·승강기와 가까운 칸-문
  const by = new Map();
  for (const x of d.exits || []) { const k = x.toward + ' 방면'; if (!by.has(k)) by.set(k, new Map()); const m = by.get(k); m.set(x.fac, [...(m.get(x.fac) || []), x.door]); }
  const exits = by.size ? '<h3>빠른 하차 (칸-문)</h3>' + [...by].map(([k, m]) => [...m].map(([fac, doors]) =>
    `<div class="row"><div class="main">${esc(k)}<small>${esc(fac)}와 가까운 문</small></div><div class="val">${esc([...new Set(doors)].join(', '))}</div></div>`).join('')).join('') : '';
  if (!d.list.length) return exits || (d.needKey
    ? state('시설 정보는 인증키가 있어야 볼 수 있습니다', '샘플 키로는 승강기 2,808대 중 5대만 받을 수 있습니다.')
    : state('이 역의 승강기 정보가 없습니다', '서울교통공사가 관리하는 역만 제공됩니다.'));
  const ok = d.list.filter(f => f.ok).length;
  const rows = [...d.list].sort((a, b) => a.ok - b.ok).map(f => `<div class="row"><div class="main">${esc(f.name.replace(/^승강기\)/, ''))}
    <small>${esc(f.where)} · ${esc(f.section)}</small></div><div class="val">${f.ok ? esc(f.state) : `<span class="tag warn">${esc(f.state)}</span>`}</div></div>`).join('');
  return `<p class="big">${d.list.length}대 중 ${ok}대 사용 가능</p><p>엘리베이터·에스컬레이터 가동 현황</p>${rows}${exits}`;
}

// --- 열차 ---
function openTrain(no) {
  lastFocus ??= document.activeElement;
  const l = line(sel), t = trains.get(no);
  cur = { type: 'tr', no, line: l };
  markSelected();
  sheetInner.innerHTML = `<header class="s-head"><p class="cap">${badge(l)} ${esc(l.id)} · 열차 ${esc(no)}</p>
    <h2 tabindex="-1">${esc(t.d.destName)}행${t.d.express ? '<span class="tag">급행</span>' : ''}${t.d.last ? '<span class="tag warn">막차</span>' : ''}</h2>${CLOSE}</header>
    <div class="s-body"><p class="big" id="t-now"></p><p id="t-sub"></p><h3>칸별 혼잡도</h3><div id="t-cars">${loading}</div></div>`;
  trainStatus(); openSheet(); loadCongestion();
}
function trainStatus() {
  const t = trains.get(cur.no), now = $('#t-now'), sub = $('#t-sub');
  if (!now) return;
  if (!t) { sub.textContent = '이 열차는 더 이상 조회되지 않습니다. 운행을 마쳤을 수 있습니다.'; return; }
  const d = t.d;
  now.textContent = d.status === 3 ? `${d.stName} 방면 이동 중` : `${d.stName} ${['진입', '도착', '출발'][d.status] ?? ''}`;
  sub.textContent = (d.status === 3 ? '앞 역을 출발했습니다 · ' : '') + (d.updn === 0 ? '상행·내선' : '하행·외선');
}
async function loadCongestion() {
  const my = ++tok, c = cur, box = $('#t-cars');
  try {
    const d = await get(`/api/congestion?line=${encodeURIComponent(c.line.id)}&train=${encodeURIComponent(c.no)}`);
    if (my !== tok) return;
    box.innerHTML = d.needKey ? '<p class="hint">SK open API 앱키를 .env 파일의 SK_APPKEY에 넣으면 칸별 혼잡도가 여기에 나옵니다.</p>'
      : d.cars ? `<div class="cars" role="img" aria-label="칸별 혼잡도 ${d.cars.join(', ')}퍼센트">${d.cars.map((v, i) => `<div><i style="opacity:${Math.max(0.15, Math.min(1, v / 150)).toFixed(2)}"></i>${i + 1}칸<br><b>${v}%</b></div>`).join('')}</div>
         <p class="hint">정원 대비 탑승 비율입니다. 100%면 좌석이 다 차고 서 있는 사람이 손잡이를 다 잡은 정도입니다.</p>`
      : `<p class="hint">이 열차는 혼잡도 정보가 제공되지 않습니다.${d.note ? ' (' + esc(d.note) + ')' : ''}</p>`;
  } catch (e) { if (my === tok) box.innerHTML = state('혼잡도를 불러오지 못했습니다', e.message, true); }
}

// ---------- 경로 찾기 ----------
function setTrip(which, s) {
  trip[which] = s;
  const other = which === 'from' ? 'to' : 'from';
  if (trip[other]?.k === s.k) trip[other] = null;
  const chip = $('#trip');
  if (trip.from && trip.to) { chip.hidden = true; openRoute(); return; }
  chip.hidden = false;
  $('#trip-text').textContent = trip.from ? `출발 ${trip.from.name} · 도착역을 골라 주세요` : `도착 ${trip.to.name} · 출발역을 골라 주세요`;
  closeSheet();
}
// ponytail: 역 사이 2분, 환승 7분으로 똑같이 어림한 최단 경로. 실제 소요 시간이 필요하면 서울교통공사 최단경로 API(공공데이터포털)로 바꾼다.
const HOP = 2, XFER = 7;
function findRoute(from, to) {
  const id = (l, i) => net.lines.indexOf(l) * 1000 + i, dist = new Map(), prev = new Map(), done = new Set();
  for (const x of byKey.get(from)) dist.set(id(x.line, x.i), 0);
  for (;;) {
    let u = null;
    for (const [n, d] of dist) if (!done.has(n) && (u === null || d < dist.get(u))) u = n;
    if (u === null) return null;
    done.add(u);
    const l = net.lines[u / 1000 | 0], i = u % 1000, s = l.stations[i];
    if (s.k === to) {
      const legs = [];
      for (let n = u; n != null; n = prev.get(n)) { const L = net.lines[n / 1000 | 0]; if (legs[0]?.l === L) legs[0].st.unshift(n % 1000); else legs.unshift({ l: L, st: [n % 1000] }); }
      return { min: dist.get(u), legs: legs.filter(g => g.st.length > 1) };
    }
    const relax = (v, w) => { const d = dist.get(u) + w; if (!(dist.get(v) <= d)) { dist.set(v, d); prev.set(v, u); } };
    for (const j of l.nb[i]) relax(id(l, j), HOP);
    for (const x of byKey.get(s.k)) if (x.line !== l) relax(id(x.line, x.i), XFER);
  }
}
// 환승할 때 어느 칸·문이 빠른가. 파일의 '종착역'이 내가 가는 쪽에 있는 줄만 고른다(순환선은 가까운 쪽을 앞으로 본다).
function fastDoor(A, B) {
  const S = A.st.at(-1), P = A.st.at(-2), rows = fast[[A.l.id, A.l.stations[S].k, B.l.id, B.l.stations[B.st[1]].k].join('|')];
  if (!rows) return null;
  const reach = (start, block) => { const d = new Map([[start, 0]]), q = [start]; while (q.length) { const a = q.shift(); for (const b of A.l.nb[a]) if (b !== block && !d.has(b)) { d.set(b, d.get(a) + 1); q.push(b); } } return d; };
  const ahead = reach(S, P), back = reach(P, S), far = (d, k) => d.get(A.l.idx.get(k)) ?? Infinity;
  const hit = rows.filter(r => r[0] && far(ahead, r[0]) < far(back, r[0]) + 1);
  const uniq = list => [...new Map(list.map(r => [r[1] + '-' + r[2], r])).values()];
  return hit.length ? { sure: true, rows: uniq(hit) } : { sure: false, rows: uniq(rows) };
}
function openRoute() {
  const r = findRoute(trip.from.k, trip.to.k);
  lastFocus ??= document.activeElement;
  cur = { type: 'route' }; tok++; markSelected();
  const head = `<header class="s-head"><p class="cap">경로</p><h2 tabindex="-1">${esc(trip.from.name)} → ${esc(trip.to.name)}</h2>${CLOSE}</header>`;
  if (!r || !r.legs.length) { sheetInner.innerHTML = head + `<div class="s-body">${state('이어지는 경로가 없습니다', '두 역이 노선도에서 연결되어 있지 않습니다.')}</div>`; openSheet(); return; }
  const stops = r.legs.reduce((n, g) => n + g.st.length - 1, 0);
  let html = `<p class="big">약 ${r.min}분</p><p>환승 ${r.legs.length - 1}번 · ${stops}개 역 · 역 사이 ${HOP}분, 환승 ${XFER}분으로 어림한 시간</p>`;
  r.legs.forEach((g, n) => {
    const S = g.l.stations, a = S[g.st[0]], z = S[g.st.at(-1)], nextLeg = r.legs[n + 1];
    html += `<h3>${badge(g.l)}${esc(g.l.id)} · ${esc(S[g.st[1]].name)} 방면</h3>
      <div class="row"><div class="main">${esc(a.name)} 승차<small>${g.st.length - 1}개 역 이동</small></div></div>`;
    const f = nextLeg && fastDoor(g, nextLeg);
    const doors = f ? f.rows.map(x => `${x[1]}-${x[2]}` + (f.sure || !x[0] ? '' : ` (${esc(A_NAME(g.l, x[0]))}행)`)).join(', ') : '';
    html += `<div class="row"><div class="main">${esc(z.name)} ${nextLeg ? `하차 → ${esc(nextLeg.l.id)} 환승` : '하차'}
      <small>${f ? '빠른 환승 칸-문 · 이 문 앞이 환승 통로와 가깝습니다' : nextLeg ? '빠른 환승 정보가 없는 역입니다' : '도착'}<span class="door" data-line="${esc(g.l.id)}" data-st="${esc(z.k)}" data-prev="${esc(S[g.st.at(-2)].k)}"></span></small></div>${doors ? `<div class="val">${doors}</div>` : ''}</div>`;
  });
  sheetInner.innerHTML = head + `<div class="s-body">${html}<p class="hint" id="door-hint" hidden></p></div>`;
  // 지도: 경로만 굵게, 나머지는 흐리게
  const G = $('#route'); G.textContent = ''; svg.classList.add('routing');
  const pts = [];
  for (const g of r.legs) {
    const P = g.st.map(i => g.l.stations[i]); pts.push(...P);
    const d = smooth(P.slice(1).reduce((acc, s, n) => acc.concat(route(P[n], s).slice(1)), [P[0]]));
    el('path', { d, class: 'case' }, G); el('path', { d, class: 'leg', stroke: g.l.color }, G);
  }
  const dot = list => list.map(s => `M${s.x} ${s.y}l.01 0`).join(''), ends = r.legs.flatMap(g => [g.l.stations[g.st[0]], g.l.stations[g.st.at(-1)]]);
  el('path', { d: dot(pts), class: 'hole' }, G); el('path', { d: dot(ends), class: 'xring' }, G); el('path', { d: dot(ends), class: 'xhole' }, G);
  setLabels(pts.map((s, n) => ({ s, near: [pts[n - 1], pts[n + 1]].filter(q => q && q.k !== s.k), pri: ends.includes(s) })).filter((x, n, all) => all.findIndex(y => y.s.k === x.s.k) === n));
  history.replaceState(null, '', '#' + encodeURIComponent(trip.from.name + '>' + trip.to.name));
  openSheet(); fitLine(true, pts);
  loadDoors();
}
const A_NAME = (l, k) => l.stations[l.idx.get(k)]?.name || k;
// 내리는 문(왼쪽·오른쪽)은 실시간 도착 정보에만 들어 있다 → 내릴 역마다 지금 들어오는 같은 방향 열차의 값을 빌려 온다
async function loadDoors() {
  const my = tok;
  for (const e of sheetInner.querySelectorAll('.door')) {
    try {
      const d = await get('/api/arrivals?station=' + encodeURIComponent(e.dataset.st));
      if (my !== tok) return;
      if (d.needKey) { const h = $('#door-hint'); h.hidden = false; h.textContent = '내리는 문 방향(왼쪽·오른쪽)은 실시간 지하철 인증키를 넣으면 나옵니다.'; continue; }
      const l = line(e.dataset.line), i = l.idx.get(e.dataset.st), on = l.nb[i].filter(j => l.stations[j].k !== e.dataset.prev).map(j => l.stations[j].name);
      const hit = d.list.find(a => a.line === l.id && a.door && (!on.length || on.some(nm => a.toward.includes(nm + '방면'))));
      if (hit) e.textContent = ` · 내리는 문 ${hit.door}`;
    } catch { /* 문 방향은 덤이다. 못 받아도 경로는 그대로 보여 준다 */ }
  }
}
function clearRoute() {
  $('#route').textContent = ''; svg.classList.remove('routing');
  trip.from = trip.to = null; $('#trip').hidden = true;
  history.replaceState(null, '', location.pathname);
  const l = line(sel), xf = s => byKey.get(s.k).length > 1;
  setLabels(l.stations.map((s, i) => ({ s, near: l.nb[i].map(j => l.stations[j]), pri: xf(s) })));
}

// ---------- 역 검색 ----------
function bindSearch() {
  const q = $('#q'), list = $('#q-list');
  let hits = [], act = 0;
  const show = () => {
    const v = q.value.replace(/\s/g, '').replace(/(?<=..)역$/, '');
    if (!v) { list.hidden = true; return; }
    hits = [];
    for (const l of net.lines) l.stations.forEach((s, i) => { if (s.name.replace(/\s/g, '').includes(v)) hits.push({ l, i, s }); });
    hits.sort((a, b) => a.s.name.indexOf(v) - b.s.name.indexOf(v) || a.s.name.length - b.s.name.length).splice(8);
    act = 0;
    list.innerHTML = hits.length
      ? hits.map((h, n) => `<li><button type="button" data-n="${n}" aria-selected="${n === 0}">${badge(h.l)}${esc(h.s.name)}</button></li>`).join('')
      : `<li class="none">‘${esc(q.value)}’ 역을 찾지 못했습니다. 수도권 전철역 이름으로 검색해 주세요.</li>`;
    list.hidden = false;
  };
  const pick = n => { const h = hits[n]; if (!h) return; list.hidden = true; q.value = ''; q.blur(); lastFocus = q; openStation(h.l, h.i); };
  q.addEventListener('input', show);
  q.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); pick(act); }
    if (e.key === 'Escape') { list.hidden = true; e.stopPropagation(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); if (!hits.length) return;
      act = (act + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length;
      list.querySelectorAll('button').forEach((b, n) => b.setAttribute('aria-selected', n === act));
    }
  });
  list.addEventListener('click', e => { const b = e.target.closest('button'); if (b) pick(+b.dataset.n); });
  q.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 150));
}

// ---------- 시작 ----------
async function main() {
  try {
    [net, keys, fast] = await Promise.all([get('network.json'), get('/api/status'), get('transfer.json').catch(() => ({}))]);
  } catch (e) {
    $('#p-line').textContent = '노선도를 불러오지 못했습니다';
    $('#p-status').textContent = '서버가 켜져 있는지 확인해 주세요 (node server.mjs)';
    $('#p-status').classList.add('err');
    return;
  }
  buildMap(); buildLineList(); bindMap(); bindSheet(); bindSearch();
  if (keys.sampleRtKey || keys.sampleKey) {
    const note = $('#p-note'); note.hidden = false;
    note.textContent = '샘플 키로 보는 중입니다. 열차는 노선마다 5대, 도착·시간표·시설은 5건까지만 나옵니다.';
  }
  // 자동 갱신은 60초. 그 사이에 보고 싶으면 직접 누른다(서버가 10초 안의 같은 요청은 다시 부르지 않는다)
  $('#refresh').onclick = async e => { const b = e.currentTarget; b.classList.add('busy'); await poll(); if (cur?.type === 'st' && cur.tab === 'arr') await loadTab(true); b.classList.remove('busy'); };
  $('#trip-x').onclick = () => { trip.from = trip.to = null; $('#trip').hidden = true; };
  const want = decodeURIComponent(location.hash.slice(1)).split('/');   // 예: #강남  또는  #강남/시간표  또는  #강남>서울역
  const find = name => net.lines.flatMap(l => l.stations).find(s => s.name === name);
  const [f, t] = want[0].split('>').map(find);
  const hit = want[0] && net.lines.flatMap(l => l.stations.map((s, i) => ({ l, i, s }))).find(h => h.s.name === want[0]);
  selectLine(hit ? hit.l.id : '2호선');
  if (f && t) { trip.from = f; trip.to = t; openRoute(); }
  if (hit) { openStation(hit.l, hit.i); const tab = TABS.find(t => t[1] === want[1]); if (tab) { cur.tab = tab[0]; stationTabs(); loadTab(); } }
  setInterval(() => { if (!document.hidden) { poll(); if (cur?.type === 'st' && cur.tab === 'arr') loadTab(true); } }, POLL_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  addEventListener('resize', () => { if (!sheet.hidden && SH.t > 0) SH.t = sheetSize(); kick(); });
}
main();
