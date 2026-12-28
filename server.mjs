// 지하철 실시간 지도 서버: 화면 파일을 내주고, 공공 API를 대신 불러 준다.
// 대신 부르는 이유: 인증키를 브라우저에 노출하지 않고, 같은 요청을 잠깐 기억해 호출 횟수를 아끼려고.
// 실행: node server.mjs  →  http://localhost:4100
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { norm, RT_NAME } from './lib/norm.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* .env 없으면 샘플 키로 동작 */ }

const KEY = process.env.SEOUL_KEY || 'sample';        // 서울 열린데이터광장 일반 인증키
const RT_KEY = process.env.SEOUL_RT_KEY || 'sample';  // 서울 열린데이터광장 실시간 지하철 인증키
const SK_KEY = process.env.SK_APPKEY || '';           // SK open API 앱키 (칸별 혼잡도)
// 확인 못 한 주소(키가 없어 호출해 보지 못함). 다르면 .env의 SK_CONGESTION_URL로 바꾼다.
const SK_URL = process.env.SK_CONGESTION_URL || 'https://apis.openapi.sk.com/transit/puzzle/subway/congestion/rltm/trains';
const PORT = +process.env.PORT || 4100;

const network = JSON.parse(readFileSync(path.join(ROOT, 'public/network.json'), 'utf8'));
const RT_LINES = new Set(network.lines.filter(l => l.rt).map(l => l.id));

// ---- 잠깐 기억하기(같은 요청이 겹치면 한 번만 부른다) ----
const memo = new Map();
function cached(key, ttlMs, fn) {
  const hit = memo.get(key);
  if (hit && hit.until > Date.now()) return hit.p;
  const p = fn().catch(e => { memo.delete(key); throw e; });
  memo.set(key, { until: Date.now() + ttlMs, p });
  return p;
}
async function getJson(url, headers) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
  const text = await r.text();
  try { return JSON.parse(text); } catch { throw new Error(text.replace(/<[^>]+>/g, ' ').trim().slice(0, 160) || `HTTP ${r.status}`); }
}

// ---- 서울 열린데이터광장: 일반 API ----
// 샘플 키는 1~5번째 행만 준다. 그때는 partial=true로 알려서 화면이 "일부만"이라고 말하게 한다.
async function seoulAll(service, args = []) {
  const tail = args.map(encodeURIComponent).join('/');
  const page = async (s, e) => {
    const j = await getJson(`http://openapi.seoul.go.kr:8088/${KEY}/json/${service}/${s}/${e}/${tail}`);
    const items = j.response?.body;   // getFstExit처럼 공공데이터포털 형식으로 답하는 서비스
    if (items) return { rows: [].concat(items.items?.item || []), total: items.totalCount };
    const body = j[service];
    if (!body) {
      if (j.RESULT?.CODE === 'INFO-200') return { rows: [], total: 0 };
      throw new Error(j.RESULT?.MESSAGE || '서울 열린데이터광장 응답 오류');
    }
    return { rows: body.row || [], total: body.list_total_count };
  };
  if (KEY === 'sample') { const p = await page(1, 5); return { ...p, partial: p.total > p.rows.length }; }
  const first = await page(1, 1000), rows = first.rows;
  for (let s = 1001; s <= first.total; s += 1000) rows.push(...(await page(s, s + 999)).rows);
  return { rows, total: first.total, partial: false };
}

// ---- 서울 열린데이터광장: 실시간 지하철 API ----
async function seoulRt(service, arg) {
  const n = RT_KEY === 'sample' ? 5 : 300;
  const j = await getJson(`http://swopenAPI.seoul.go.kr/api/subway/${RT_KEY}/json/${service}/0/${n}/${encodeURIComponent(arg)}`);
  const msg = j.errorMessage || j;
  if (msg.code === 'INFO-200') return { rows: [], total: 0 };           // 해당 데이터 없음(운행 종료 등)
  if (msg.code && msg.code !== 'INFO-000') throw new Error(msg.message || '실시간 API 오류');
  const rows = j.realtimePositionList || j.realtimeArrivalList || [];
  return { rows, total: msg.total ?? rows.length, partial: (msg.total ?? 0) > rows.length };
}

const SUBWAY_ID = { 1001: '1호선', 1002: '2호선', 1003: '3호선', 1004: '4호선', 1005: '5호선', 1006: '6호선', 1007: '7호선', 1008: '8호선', 1009: '9호선', 1032: 'GTX-A', 1063: '경의중앙선', 1065: '공항철도', 1067: '경춘선', 1075: '수인분당선', 1077: '신분당선', 1081: '경강선', 1092: '우이신설선', 1093: '서해선', 1094: '신림선' };

// 한국 시각의 "HH:MM:SS"와 시간표 요일 구분(1 평일, 2 토요일, 3 일요일)
function kstNow() {
  const d = new Date(Date.now() + 9 * 3600e3), day = d.getUTCDay();
  // ponytail: 공휴일을 모른다(평일로 본다). 공휴일 시간표가 필요하면 특일 정보 API를 붙인다.
  return { hms: d.toISOString().slice(11, 19), week: day === 0 ? 3 : day === 6 ? 2 : 1 };
}
const sameLine = (a, b) => a.replace(/^0/, '').slice(0, 2) === b.slice(0, 2);

const api = {
  async status() {
    return { sampleKey: KEY === 'sample', sampleRtKey: RT_KEY === 'sample', skKey: !!SK_KEY };
  },

  async positions(q) {
    const line = q.get('line');
    if (!RT_LINES.has(line)) throw bad('실시간 위치를 제공하지 않는 노선입니다');
    return cached('pos:' + line, 10000, async () => {
      const { rows, total, partial } = await seoulRt('realtimePosition', line);
      return {
        total, partial, at: rows[0]?.recptnDt?.slice(11) || null,
        trains: rows.map(r => ({
          no: r.trainNo, st: norm(r.statnNm.replace(/(종착|지선)$/, '')), stName: r.statnNm.replace(/\(.*?\)|(종착|지선)$/g, ''), status: +r.trainSttus, updn: +r.updnLine,   // 현재 역도 "성수종착""성수지선"처럼 올 때가 있다
          // 종착역이 "성수종착", "응암순환(상선)"처럼 꼬리말이 붙어 온다
          dest: norm(norm(r.statnTnm).replace(/(종착|순환|지선)$/, '')), destName: r.statnTnm.replace(/\(.*?\)|(종착|지선)$/g, ''), express: r.directAt === '1' || r.directAt === '7', last: r.lstcarAt === '1',
        })),
      };
    });
  },

  async arrivals(q) {
    const st = stationParam(q);
    if (RT_KEY === 'sample' && st !== '서울') return { needKey: true, list: [] };   // 샘플 키는 예시 역(서울) 하나만 응답한다
    return cached('arr:' + st, 10000, async () => {
      const { rows, partial } = await seoulRt('realtimeStationArrival', RT_NAME[st] || st);
      return {
        partial,
        list: rows.map(r => ({
          line: SUBWAY_ID[r.subwayId] || '기타', toward: r.trainLineNm, msg: r.arvlMsg2, now: r.arvlMsg3,
          sec: +r.barvlDt || 0, updn: r.updnLine, kind: r.btrainSttus, last: r.lstcarAt === '1', no: r.btrainNo,
          door: r.subwayHeading || null,   // 내리는 문: 오른쪽·왼쪽
        })),
      };
    });
  },

  async timetable(q) {
    const st = stationParam(q), line = q.get('line') || '';
    const codes = await cached('codes', 864e5, () => seoulAll('SearchSTNBySubwayLineInfo'));
    const row = codes.rows.find(r => norm(r.STATION_NM) === st && sameLine(r.LINE_NUM, line));
    if (!row) return { found: false, needKey: codes.partial };  // 샘플 키로는 역 코드 5개만 받는다
    const { hms, week } = kstNow();
    const dirs = await Promise.all([1, 2].map(inout =>
      cached(`tt:${row.STATION_CD}:${week}:${inout}`, 6 * 3600e3, () => seoulAll('SearchSTNTimeTableByIDService', [row.STATION_CD, week, inout]))));
    return {
      found: true, week, needKey: dirs.some(d => d.partial),
      dirs: dirs.map(d => d.rows
        .map(r => ({ t: (r.LEFTTIME === '00:00:00' ? r.ARRIVETIME : r.LEFTTIME), dest: r.SUBWAYENAME, express: r.EXPRESS_YN === 'D' }))
        .filter(r => r.t >= hms).sort((a, b) => a.t.localeCompare(b.t)).slice(0, 8)
        .map(r => ({ ...r, t: r.t.slice(0, 5) }))),
    };
  },

  async facilities(q) {
    const st = stationParam(q), line = q.get('line') || '';
    const [all, exits] = await Promise.all([
      cached('faci', 5 * 60e3, () => seoulAll('SeoulMetroFaciInfo')),
      cached('exits', 864e5, () => seoulAll('getFstExit')).catch(() => ({ rows: [] })),   // 빠른 하차가 안 와도 승강기 정보는 보여 준다
    ]);
    return {
      needKey: all.partial,
      // 빠른 하차: 어느 칸·문에서 내리면 계단·승강기가 가까운가
      exits: exits.rows.filter(r => norm(r.stnNm) === st && (!line || r.lineNm === line))
        .map(r => ({ toward: r.drtnInfo, door: r.qckgffVhclDoorNo, fac: r.plfmCmgFac })),
      list: all.rows.filter(r => norm(r.STN_NM) === st).map(r => ({
        kind: r.ELVTR_SE, name: r.ELVTR_NM, where: r.INSTL_PSTN, section: r.OPR_SEC, ok: r.USE_YN === '사용가능', state: r.USE_YN,
      })),
    };
  },

  async congestion(q) {
    const m = /^(\d)호선$/.exec(q.get('line') || ''), train = q.get('train') || '';
    if (!m || !/^\d{3,5}$/.test(train)) return { unsupported: true };
    if (!SK_KEY) return { needKey: true };
    return cached(`cg:${m[1]}:${train}`, 30000, async () => {
      const j = await getJson(`${SK_URL}/${m[1]}/${train}`, { appkey: SK_KEY, accept: 'application/json' });
      const c = j.data?.congestionResult;
      if (!c?.congestionCar) return { unsupported: true, note: j.status?.message || j.error?.message || null };
      return { cars: c.congestionCar.split('|').map(Number), avg: +c.congestionTrain || null };
    });
  },
};

function bad(msg) { return Object.assign(new Error(msg), { status: 400 }); }
function stationParam(q) {
  const s = norm(q.get('station') || '');
  if (!s || s.length > 20) throw bad('역 이름이 올바르지 않습니다');
  return s;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };
const PUBLIC = path.join(ROOT, 'public');

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) {
      const fn = api[url.pathname.slice(5)];
      if (!fn || req.method !== 'GET') throw Object.assign(new Error('없는 주소입니다'), { status: 404 });
      const body = JSON.stringify(await fn(url.searchParams));
      res.writeHead(200, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' }).end(body);
      return;
    }
    const file = path.join(PUBLIC, path.normalize(decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
    if (!file.startsWith(PUBLIC + path.sep)) throw Object.assign(new Error('없는 주소입니다'), { status: 404 });
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(data);
  } catch (e) {
    const status = e.status || (e.code === 'ENOENT' || e.code === 'EISDIR' ? 404 : 502);
    if (status === 404) e.message = '없는 주소입니다';   // 내 컴퓨터의 폴더 경로가 응답에 섞여 나가지 않게
    if (status === 502) console.error(new Date().toISOString(), url.pathname, e.message);
    // 인증키가 오류 문구에 섞여 나가지 않게 가린다
    const message = String(e.message).replaceAll(KEY, '***').replaceAll(RT_KEY, '***');
    res.writeHead(status, { 'content-type': TYPES['.json'] }).end(JSON.stringify({ error: message }));
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`지하철 실시간 지도: http://localhost:${PORT}`);
  console.log(`  일반 키: ${KEY === 'sample' ? '샘플(5건 제한)' : '설정됨'} / 실시간 키: ${RT_KEY === 'sample' ? '샘플(5건 제한)' : '설정됨'} / SK 키: ${SK_KEY ? '설정됨' : '없음'}`);
});
