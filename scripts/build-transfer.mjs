// data/fast-transfer.csv(국토교통부 철도역 빠른 환승 정보) → public/transfer.json
// 열쇠: "타고 온 노선|환승역|갈아탈 노선|갈아탄 뒤 다음 역" → [[타고 온 열차의 종착역, 칸, 문], ...]
import { readFileSync, writeFileSync } from 'node:fs';
import { norm } from '../lib/norm.mjs';

const net = JSON.parse(readFileSync(new URL('../public/network.json', import.meta.url), 'utf8'));
const ids = new Set(net.lines.map(l => l.id));
const NAME = { 수인분당: '수인분당선', 경춘: '경춘선', 경의중앙: '경의중앙선', 경강: '경강선', 우이신설: '우이신설선', 용인에버라인: '에버라인' };
const lineId = (org, name) => /부산|대구/.test(org) ? null : ids.has(NAME[name] || name) ? NAME[name] || name : null;

const buf = readFileSync(new URL('../data/fast-transfer.csv', import.meta.url));
let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { text = new TextDecoder('euc-kr').decode(buf); }
const out = {}, miss = new Set();
let n = 0;
for (const row of text.trim().split(/\r?\n/).slice(1)) {
  const [org, ln, st, toward, org2, ln2, next, , car, door] = row.split(',').map(c => c.replace(/^"|"$/g, ''));   // 이 파일에는 칸 안에 쉼표가 없다
  const a = lineId(org, ln), b = lineId(org2, ln2);
  if (!a || !b) continue;
  const A = net.lines.find(l => l.id === a), B = net.lines.find(l => l.id === b), s = norm(st), nx = norm(next);
  if (!A.stations.some(x => x.k === s)) miss.add(`${a} ${st}`);
  if (!B.stations.some(x => x.k === nx)) miss.add(`${b} ${next}`);
  (out[[a, s, b, nx].join('|')] ??= []).push([norm(toward), +car, +door]);
  n++;
}
writeFileSync(new URL('../public/transfer.json', import.meta.url), JSON.stringify(out));
console.log(`빠른 환승 ${n}건, 열쇠 ${Object.keys(out).length}개`);
if (miss.size) console.log(`노선도에 없는 역 이름 ${miss.size}개:`, [...miss].join(', '));
