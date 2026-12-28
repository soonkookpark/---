// 지금 나가 알리미: 내 역·방면·걷는 시간을 정해 두면 "몇 분 뒤에 나가면 되는지"만 알려 준다.
// 확인: node public/go.js

const POLL_MS = 60000;            // 실시간 키가 하루 1,000회라 60초. 급하면 새로 고침 버튼
const WALK_MIN = 1, WALK_MAX = 30;
const NOW_SEC = 30;               // 이 안쪽이면 "지금 나가세요"

// 실시간(초 단위, 방면마다 2대쯤)에 시간표(분 단위)를 이어 붙인다. eta = 지금부터 도착까지 초.
export function merge(arr, tt, nowSec) {
  const live = arr.filter(a => a.sec > 0).map(a => ({ eta: a.sec, dest: a.toward.split(' - ')[0], live: true })).sort((a, b) => a.eta - b.eta);
  const last = live.at(-1)?.eta ?? 0;
  const sched = tt.map(r => {
    const [h, m] = r.t.split(':');
    let eta = h * 3600 + m * 60 - nowSec;
    if (eta < -43200) eta += 86400;   // 자정을 넘긴 시각
    return { eta, dest: r.dest + '행', live: false };
  }).filter(r => r.eta > last + 120);  // 실시간에 이미 잡힌 열차와 겹치지 않게 2분 띄운다
  return [...live, ...sched];
}
// 걸어가서 탈 수 있는 열차만, 나가야 할 때까지 남은 초(leave)를 붙여서
export const catchable = (trains, walkSec, elapsed) =>
  trains.map(t => ({ ...t, leave: t.eta - elapsed - walkSec })).filter(t => t.leave >= 0);
export const fmt = s => s < 60 ? `${Math.floor(s)}초` : `${Math.floor(s / 60)}분 ${String(Math.floor(s % 60)).padStart(2, '0')}초`;

if (typeof document === 'undefined') demo(); else main();

function demo() {
  const assert = (c, m) => { if (!c) throw new Error(m); };
  const arr = [{ sec: 150, toward: '성수행 - 역삼방면' }, { sec: 0, toward: '성수행 - 역삼방면' }, { sec: 80, toward: '신도림행 - 역삼방면' }];
  const tt = [{ t: '09:01', dest: '성수' }, { t: '09:04', dest: '성수' }, { t: '09:10', dest: '신도림' }];
  const m = merge(arr, tt, 9 * 3600);                       // 09:00:00
  assert(m.map(t => t.eta).join() === '80,150,600', '실시간 뒤에 겹치지 않는 시간표만 붙는다: ' + m.map(t => t.eta));
  assert(m[0].dest === '신도림행' && m[2].dest === '신도림행' && !m[2].live, '행선지와 출처');
  assert(merge([], [{ t: '00:05', dest: '성수' }], 23 * 3600 + 55 * 60)[0].eta === 600, '자정 넘김');
  const c = catchable(m, 120, 10);                          // 걷기 2분, 받은 지 10초
  assert(c.length === 2 && c[0].leave === 20 && c[1].leave === 470, '못 타는 열차는 뺀다');
  assert(fmt(20) === '20초' && fmt(185) === '3분 05초', '시간 표기');
  console.log('go.js 확인 통과');
}

function main() {
  const $ = s => document.querySelector(s);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const get = async u => { const r = await fetch(u); if (!r.ok) throw new Error('정보를 불러오지 못했습니다'); return r.json(); };
  const sameDir = (a, d) => a.line === d.line && a.updn === d.updn;
  const clock = ms => new Date(ms).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });

  let cfg = JSON.parse(localStorage.getItem('go') || 'null');
  let trains = [], at = 0, note = '', draft = null, names = new Set();

  async function load() {
    if (!cfg) return;
    $('#refresh').classList.add('busy');
    try {
      const q = encodeURIComponent(cfg.st);
      const [a, t] = await Promise.all([
        get(`/api/arrivals?station=${q}`),
        get(`/api/timetable?station=${q}&line=${encodeURIComponent(cfg.line)}`).catch(() => ({})),   // 시간표가 없는 노선도 실시간만으로 동작
      ]);
      if (a.needKey) throw new Error('실시간 인증키가 필요합니다');
      const tt = t.found ? t.dirs[/상행|내선/.test(cfg.updn) ? 0 : 1] : [];
      at = Date.now();
      trains = merge(a.list.filter(x => sameDir(x, cfg)), tt, (at / 1000 + 9 * 3600) % 86400);
      note = '';
    } catch (e) { note = e.message; }
    $('#refresh').classList.remove('busy');
    tick();
  }

  function tick() {
    if (!cfg || !at && !note) return;
    const list = catchable(trains, cfg.walk * 60, (Date.now() - at) / 1000), t = list[0];
    const big = $('#big');
    $('#where').textContent = `${cfg.st} · ${cfg.label} · 걸어서 ${cfg.walk}분`;
    big.classList.toggle('now', !!t && t.leave <= NOW_SEC);
    if (!t) {
      big.textContent = '탈 열차가 안 보입니다';
      $('#why').textContent = '운행이 끝났거나 이 방면 정보가 아직 오지 않았습니다.';
      document.title = '지금 나가 알리미';
    } else {
      const head = t.leave <= NOW_SEC ? '지금 나가세요' : t.live ? fmt(t.leave) : `약 ${Math.ceil(t.leave / 60)}분`;
      big.innerHTML = t.leave <= NOW_SEC ? head : `${head}<small>뒤에 나가세요</small>`;
      $('#why').textContent = `${clock(at + t.eta * 1000)} 도착하는 ${t.dest} 열차를 탑니다${t.live ? '' : ' · 시간표 기준'}`;
      document.title = t.leave <= NOW_SEC ? head : `${head} 뒤 출발`;
    }
    const rest = list.slice(1, 5);
    $('#next-h').hidden = $('#next').hidden = !rest.length;
    $('#next').innerHTML = rest.map(r => `<li><b>${clock(at + r.eta * 1000)}</b><span>${esc(r.dest)}</span><em>${Math.ceil(r.leave / 60)}분 뒤 출발${r.live ? '' : ' · 시간표'}</em></li>`).join('');
    $('#stat').className = 'stat' + (note ? ' err' : '');
    $('#stat').textContent = note || `${clock(at)} 갱신 · 60초마다 다시 확인`;
  }

  // ---------- 설정 ----------
  function show(setup) {
    $('#setup').hidden = !setup; $('#view').hidden = setup;
    if (!setup) return;
    draft = cfg ? { ...cfg } : { walk: 7 };
    $('#st').value = draft.st || '';
    $('#cancel').hidden = !cfg;
    drawWalk(); loadDirs();
  }
  function drawWalk() {
    $('#walk').textContent = `${draft.walk}분`;
    $('#minus').disabled = draft.walk <= WALK_MIN; $('#plus').disabled = draft.walk >= WALK_MAX;
  }
  // ponytail: 방면 목록을 지금 들어오는 열차에서 뽑는다. 운행이 끝난 시간에는 고를 수 없다. 필요하면 노선도의 이웃 역으로 만든다.
  async function loadDirs() {
    const st = $('#st').value.trim(), box = $('#dirs'), hint = $('#dirs-hint');
    box.innerHTML = ''; $('#save').disabled = true;
    if (!names.has(st)) { hint.hidden = false; hint.textContent = st ? '목록에 있는 역 이름을 골라 주세요.' : '역을 고르면 방면이 나옵니다.'; return; }
    hint.hidden = false; hint.textContent = '방면을 불러오는 중입니다.';
    let list = [];
    try { const a = await get(`/api/arrivals?station=${encodeURIComponent(st)}`); list = a.needKey ? [] : a.list; } catch { /* 아래 안내로 */ }
    if ($('#st').value.trim() !== st) return;   // 그사이 다른 역을 골랐다
    const dirs = [...new Map(list.map(a => [a.line + a.updn, { line: a.line, updn: a.updn, label: `${a.line} ${a.toward.split(' - ')[1] || a.toward}` }])).values()];
    if (!dirs.length) { hint.textContent = '지금 이 역에 들어오는 열차 정보가 없습니다. 열차가 다니는 시간에 다시 열어 주세요.'; return; }
    hint.hidden = true;
    box.innerHTML = dirs.map((d, i) => `<label><input type="radio" name="dir" value="${i}" ${cfg && cfg.st === st && sameDir(d, cfg) ? 'checked' : ''}>${esc(d.label)}</label>`).join('');
    const pick = () => { const c = box.querySelector(':checked'); if (c) Object.assign(draft, dirs[c.value], { st }); $('#save').disabled = !c; };
    box.onchange = pick; pick();
  }

  $('#st').onchange = loadDirs;
  $('#minus').onclick = () => { draft.walk--; drawWalk(); };
  $('#plus').onclick = () => { draft.walk++; drawWalk(); };
  $('#cancel').onclick = () => show(false);
  $('#edit').onclick = () => show(true);
  $('#refresh').onclick = load;
  $('#setup').onsubmit = e => {
    e.preventDefault();
    cfg = draft; localStorage.setItem('go', JSON.stringify(cfg));
    trains = []; at = 0; note = ''; $('#big').textContent = '–'; $('#why').textContent = '';
    show(false); load();
  };

  get('network.json').then(n => {
    names = new Set(n.lines.flatMap(l => l.stations.map(s => s.name)));
    $('#st-list').innerHTML = [...names].map(s => `<option value="${esc(s)}">`).join('');
    if ($('#st').value) loadDirs();
  });
  show(!cfg); load();
  setInterval(tick, 1000);
  setInterval(() => { if (!document.hidden) load(); }, POLL_MS);   // 안 보는 동안에는 호출 횟수를 아낀다
  document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - at > POLL_MS) load(); });
}
