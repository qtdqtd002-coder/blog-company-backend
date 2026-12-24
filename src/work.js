'use strict';
/* 업무 관리 — 외부 업무 시트를 1시간마다 읽어 작성자 한 명의 할 일을 만든다 (2026-12-24).

   ■ AI 를 쓰지 않는다 — 구글 시트의 웹 보기(htmlview)를 받아 표를 해석할 뿐이라 토큰이 들지 않는다.
   ■ ★이 저장소는 공개다. 시트 주소·작업자 이름은 코드에 적지 않는다 → PUT /work/config 로 서버 데이터에만 둔다.
   ■ 권한 — 설정한 작성자 계정(cfg.writer) 본인과 관리자만. 역할 표(members.js)는 strict 라 관찰 모드에서도 막힌다.
   ■ 저장 — data/work.json(설정·시트 사본) · data/workmeta.json(완료 체크·글 초안·댓글 확인). 갱신은 workmeta 를 건드리지 않는다.
   ■ 읽기 실패 — 그 탭의 마지막 정상 사본을 그대로 두고 stale 로 알린다. 빈 결과로 덮지 않는다.
   ■ 행 밀림 — 시트에 줄이 끼면 행 번호가 바뀐다. 체크·초안은 (시트·탭·날짜·구분)을 같이 적어 두고, 행이 어긋나면
     같은 묶음에 후보가 하나뿐일 때만 옮겨 붙인다. 둘 이상이면 붙이지 않고 orphans 로 알린다(다른 일에 잘못 붙는 것이 더 나쁘다).

   GET  /work           본인·관리자  할 일 전체
   POST /work/done      본인·관리자  {id, on}
   POST /work/sync      본인·관리자  지금 갱신(2분에 한 번) → 202
   GET·PUT /work/config 관리자       {sheet, worker, writer}
   POST /work/drafts    관리자       {drafts:[{id,title,body,place,check}], notes:[{id,a,x,q}], remove:[id]} */

const SHEET = 'https://docs.google.com/spreadsheets/d/';
const HOUR = 3600 * 1000;
const SYNC_GAP_MS = 2 * 60 * 1000;
const KEEP_LOG_MS = 7 * 24 * HOUR;
const SKIP_TAB = /커뮤니티 리스트/;
const AD = '[광고]';

/* ── 시각(한국) ── */
const kst = (t) => new Date((t === undefined ? Date.now() : t) + 9 * HOUR);
const today = (t) => kst(t).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 24 * HOUR).toISOString().slice(0, 10);

/* ── HTML 표 → 칸 ── */
function unesc(s) {
  return s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}
const text = (h) => unesc(h.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim();
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
function linkOf(h) {
  const m = /<a\b[^>]*href="([^"]+)"/i.exec(h);
  if (!m) return '';
  const u = unesc(m[1]);
  try {
    const x = new URL(u);
    if (/(^|\.)google\.com$/.test(x.hostname) && x.pathname === '/url') return x.searchParams.get('q') || '';
  } catch (_) { return ''; }
  return u;
}
/* 병합 칸은 덮는 모든 자리에 같은 칸을 넣는다. own = 그 칸이 시작하는 자리인가 */
function grid(html) {
  const rows = new Map();
  const put = (r, c, v) => { let m = rows.get(r); if (!m) rows.set(r, m = new Map()); m.set(c, v); };
  const reRow = /<tr[^>]*><th id="\d+R(\d+)"[^>]*>[\s\S]*?<\/th>([\s\S]*?)<\/tr>/g;
  let a;
  while ((a = reRow.exec(html))) {
    const r = +a[1] + 1; let c = 1;
    const reCell = /<td([^>]*)>([\s\S]*?)<\/td>/g; let b;
    while ((b = reCell.exec(a[2]))) {
      if (/freezebar/.test(b[1])) continue;
      while (rows.get(r) && rows.get(r).has(c)) c++;
      const rs = Math.min(+((/rowspan="(\d+)"/.exec(b[1]) || [])[1] || 1), 2000);
      const cs = Math.min(+((/colspan="(\d+)"/.exec(b[1]) || [])[1] || 1), 200);
      const v = b[2] ? { t: text(b[2]), u: linkOf(b[2]), r, c } : { t: '', u: '', r, c };
      if (rs > 1 || cs > 1 || v.t) for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) put(r + i, c + j, v);
      c += cs;
    }
  }
  return rows;
}

/* 해가 안 적힌 날짜 — 기준일 + 100일을 넘지 않는 가장 늦은 해로 푼다(배정은 길어야 다음 달까지, 기록은 1년 가까이 쌓인다) */
function toDate(s, base) {
  s = clean(s);
  let m = /(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/.exec(s);
  let y, mo, d;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else {
    m = /(\d{1,2})\s*[./월-]\s*(\d{1,2})/.exec(s);
    if (!m) return '';
    mo = +m[1]; d = +m[2];
    const lim = Date.parse(base + 'T00:00:00Z') + 100 * 24 * HOUR;
    y = +base.slice(0, 4) + 1;
    while (Date.UTC(y, mo - 1, d) > lim) y--;
  }
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : '';
}

/* 탭 하나 → {heads, ev, una}. 머리글(URL + 작성자/이름/담당자)이 나올 때마다 열 자리를 다시 잡는다. */
function parseTab(html, tab, worker, base) {
  const g = grid(html), out = { heads: 0, ev: [], una: {}, undated: 0 };
  let hd = null, date = '';
  const nos = [...g.keys()].sort((a, b) => a - b);
  for (const r of nos) {
    const row = g.get(r), own = (c) => { const v = row.get(c); return v && v.r === r && v.c === c ? v : null; };
    const here = {};
    for (let c = 1; c < 12; c++) { const v = own(c); if (v && v.t) { const k = clean(v.t); if (!(k in here)) here[k] = c; } }
    const w = here['작성자'] || here['이름'] || here['담당자'];
    if (here.URL && w) { hd = Object.assign(here, { w }); date = ''; out.heads++; continue; }
    if (!hd) continue;
    const at = (c) => (c && row.get(c)) || { t: '', u: '' }, me = (c) => (c && own(c)) || { t: '', u: '' };
    const byDay = !hd['날짜'];                     // 날짜 열이 없는 시트 = 탭 이름이 날짜, 캠페인 칸이 게임 이름
    const game = byDay ? at(hd['캠페인']).t : '';
    if (byDay) date = toDate(/~/.test(tab) ? (/\d+\/\d+\s*\([월화수목금토일]\)/.exec(game) || [''])[0] : tab, base);
    else if (at(hd['날짜']).t) date = toDate(at(hd['날짜']).t, base);
    const name = clean(me(hd.w).t);
    if (!name && date && date >= base && /^\d+(\.0)?$/.test(clean(me(hd.NO || hd['NO.']).t))) out.una[date] = (out.una[date] || 0) + 1;
    if (name !== worker) continue;
    if (!date) { out.undated++; continue; }
    const kc = hd['구분'] || hd['이슈 구분'];
    const kind = clean(at(kc).t), sub = byDay ? '' : clean(at(kc + 1).t);
    const uc = me(hd.URL), ut = clean(uc.t), link = /^https?:\/\//.test(ut) ? ut : (/^https?:\/\//.test(uc.u) ? uc.u : '');
    const ti = clean(me(hd['제목']).t);
    const e = { r, d: date, k: kind + (sub && sub !== kind ? ' · ' + sub : ''), u: link, m: ut && !link ? ut.slice(0, 300) : '', p: clean(me(hd['커뮤니티']).t).slice(0, 80), ti: ti.length > 160 ? ti.slice(0, 160) + '…' : ti };
    if (byDay && game) e.s = clean(game.split('\n')[0]).slice(0, 60);
    out.ev.push(e);
  }
  return out;
}

/* 표지 시트 → 캠페인 목록 */
function parseIndex(html) {
  const g = grid(html), out = [];
  for (const row of g.values()) {
    const cells = [...new Set(row.values())].sort((a, b) => a.c - b.c);
    const i = cells.findIndex((v) => /개별 시트/.test(v.t) && /\/spreadsheets\/d\/[\w-]{20,}/.test(v.u));
    if (i < 2) continue;
    out.push({ sid: /\/spreadsheets\/d\/([\w-]{20,})/.exec(cells[i].u)[1], n: clean(cells[i - 2].t).slice(0, 60), p: clean(cells[i - 1].t).slice(0, 60) });
  }
  return out;
}
function parseTabs(html) {
  return [...html.matchAll(/items\.push\(\{name: "((?:[^"\\]|\\.)*)", pageUrl: "(?:[^"\\]|\\.)*?gid(?:=|\\x3d|\\u003d)(\d+)/g)]
    .map((m) => { let n = m[1]; try { n = JSON.parse('"' + n.replace(/\\x([0-9a-f]{2})/gi, '\\u00$1').replace(/\\\//g, '/') + '"'); } catch (_) {} return { n, g: m[2] }; });
}

/* 매시간 다시 읽을 탭 — 지난 달·지난 날짜 탭은 사본을 쓴다(하루 한 번 전체를 읽는다) */
function isLive(tab, base) {
  if (/~|\d+월\s*\d+일/.test(tab)) {
    const last = tab.split('~').pop();
    const mo = /(\d+)월/.exec(tab);
    const d = toDate(/월/.test(last) ? last : (mo ? mo[1] + '월 ' + last : last), base);
    return !d || d >= addDays(base, -3);
  }
  const m = /^(\d+)월/.exec(tab);
  if (!m) return true;
  const cur = +base.slice(5, 7), diff = (+m[1] - cur + 12) % 12;
  return diff <= 2 || (diff === 11 && +base.slice(8) <= 5);
}

const keyOf = (sid, g, r) => sid.slice(0, 12) + '_' + g + '_' + r;
const ID = /^[\w-]{12}_\d+_\d+$/;

function flat(snap) {
  const ev = [], una = {};
  for (const c of snap.camps || []) for (const t of c.tabs || []) {
    for (const e of t.ev || []) ev.push(Object.assign({ id: keyOf(c.sid, t.g, e.r), c: c.sid.slice(0, 12), g: t.g, n: e.s || c.n }, e));
    if (!c.gone) for (const d of Object.keys(t.una || {})) una[d] = (una[d] || 0) + t.una[d];
  }
  ev.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.c < b.c ? -1 : a.c > b.c ? 1 : a.r - b.r));
  return { ev, una };
}
/* 저장해 둔 표시(행+지문) → 지금의 행. 못 찾으면 null */
function resolver(ev) {
  const by = new Map(ev.map((e) => [e.id, e])), grp = new Map();
  const gk = (e) => [e.c, e.g, e.d, e.k].join('|');
  for (const e of ev) { const k = gk(e); if (!grp.has(k)) grp.set(k, []); grp.get(k).push(e); }
  return (m) => {
    const e = by.get(m.id);
    if (e && e.d === m.d && e.k === m.k) return e;
    const l = grp.get(gk({ c: m.id.slice(0, 12), g: m.id.slice(13).split('_')[0], d: m.d, k: m.k })) || [];
    return l.length === 1 ? l[0] : null;
  };
}
/* 지난 사본과 비교 — 행 번호가 아니라 (날짜·게임·구분) 개수로 센다(줄이 밀려도 «새 일»로 잘못 세지 않는다) */
function diff(a, b, at) {
  const cnt = (l, f) => { const m = new Map(); for (const e of l) if (f(e)) { const k = e.d + '|' + e.n + '|' + e.k; m.set(k, (m.get(k) || 0) + 1); } return m; };
  const out = [], add = (w, x, y) => { for (const k of new Set([...x.keys(), ...y.keys()])) { const n = (y.get(k) || 0) - (x.get(k) || 0); if (n > 0) { const [d, nm, kd] = k.split('|'); out.push({ at, w, d, n: nm, k: kd, q: n }); } } };
  const A = cnt(a, () => true), B = cnt(b, () => true);
  add('new', A, B); add('del', B, A);
  add('done', cnt(a, (e) => e.u), cnt(b, (e) => e.u));
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function httpGet(url) {
  let err;
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(45000), headers: { 'Accept-Language': 'ko-KR,ko' } });
      const body = await res.text();
      if (res.status === 401 || res.status === 403 || /accounts\.google\.com/.test(res.url)) { const e = new Error('denied'); e.denied = true; throw e; }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return body;
    } catch (e) { err = e; if (e.denied) break; await sleep(1500); }
  }
  throw err;
}

function create(store, opt) {
  const get = (opt && opt.fetch) || httpGet, gap = opt && opt.gap !== undefined ? opt.gap : 250;
  let chain = Promise.resolve(), running = null, lastStart = 0;
  const serial = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };
  const rec = (col, id) => store[col].find((x) => x.id === id) || null;
  const save = (col, r) => store[col].upsertBy((x) => x.id, r);
  const cfg = () => rec('work', 'cfg');
  const snap = () => rec('work', 'snap');

  async function run(full) {
    const C = cfg(); if (!C) return { ok: false, error: 'config' };
    const base = today(), prev = snap() || { camps: [], log: [] }, errs = [];
    const sheet = (sid, g) => get(SHEET + sid + '/htmlview/sheet?headers=true&gid=' + g);
    let list;
    try {
      const tabs = parseTabs(await get(SHEET + C.sheet + '/htmlview'));
      const main = tabs.find((t) => /대시보드/.test(t.n)) || tabs[0];
      list = main ? parseIndex(await sheet(C.sheet, main.g)) : [];
      if (!list.length) throw new Error('캠페인 목록을 찾지 못함');
    } catch (e) {
      const bad = Object.assign({}, prev, { id: 'snap', triedAt: Date.now(), errs: [{ n: '캠페인 목록', e: String(e.message).slice(0, 120) }] });
      await save('work', bad);
      return { ok: false, error: bad.errs[0].e };
    }
    const camps = list.map((c) => ({ sid: c.sid, n: c.n, p: c.p, tabs: [] }));
    const one = async (c, i) => {
      const old = (prev.camps || []).find((x) => x.sid === c.sid) || { tabs: [] };
      const now = camps[i];
      await sleep(gap);
      let tabs;
      try {
        tabs = parseTabs(await get(SHEET + c.sid + '/htmlview')).filter((t) => !SKIP_TAB.test(t.n));
        if (!tabs.length) throw new Error('탭을 찾지 못함');
      } catch (e) {
        now.tabs = old.tabs || []; if (e.denied) now.denied = true;
        errs.push({ n: c.n, e: e.denied ? '권한 없음' : String(e.message).slice(0, 120), denied: !!e.denied });
        return;
      }
      for (const t of tabs) {
        const was = (old.tabs || []).find((x) => x.g === t.g);
        const oldest = was && (was.ev || []).reduce((m, e) => (e.d > m ? e.d : m), '');
        /* 넉 달 넘은 탭은 다시 읽지 않는다 — 해가 안 적힌 날짜를 다른 해로 풀 수 있다 */
        if (was && (full ? oldest && oldest < addDays(base, -120) : !isLive(t.n, base))) { now.tabs.push(was); continue; }
        await sleep(gap);
        try {
          const p = parseTab(await sheet(c.sid, t.g), t.n, C.worker, base);
          if (!p.heads && was && was.heads) throw new Error('표 머리글이 사라짐');
          if (p.undated) errs.push({ n: c.n + ' ' + t.n, e: '날짜를 못 읽은 일 ' + p.undated + '건' });
          now.tabs.push({ g: t.g, n: t.n, heads: p.heads, ev: p.ev, una: p.una });
        } catch (e) {
          if (was) now.tabs.push(was);
          errs.push({ n: c.n + ' ' + t.n, e: String(e.message).slice(0, 120) });
        }
      }
    };
    /* 세 시트씩 나눠 읽는다 — 시트 안의 탭은 차례대로 */
    const q = list.map((c, i) => [c, i]);
    await Promise.all([0, 1, 2].map(async () => { while (q.length) await one(...q.shift()); }));
    for (const o of prev.camps || []) if (!list.some((c) => c.sid === o.sid)) camps.push(Object.assign({}, o, { gone: true }));
    const at = Date.now(), next = { id: 'snap', camps, errs, syncedAt: at, triedAt: at, fullAt: full ? at : prev.fullAt || at };
    const chg = prev.syncedAt ? diff(flat(prev).ev, flat(next).ev, at) : [];
    next.log = chg.concat(prev.log || []).filter((x) => at - x.at < KEEP_LOG_MS).slice(0, 200);
    await save('work', next);
    return { ok: true, added: chg.filter((x) => x.w === 'new').length, errs: errs.length };
  }
  /* 한 번에 하나만 돈다. 첫 실행과 하루 한 번(새벽 5시)은 전체 탭 */
  function sync(o) {
    if (running) return running;
    lastStart = Date.now();
    const s = snap(), full = !!(o && o.full) || !s || !s.syncedAt;
    running = run(full).catch((e) => { console.error('[work] 갱신 실패:', e); return { ok: false, error: 'internal' }; }).finally(() => { running = null; });
    return running;
  }

  function view() {
    const s = snap() || {}, { ev, una } = flat(s), find = resolver(ev), orphans = [];
    for (const m of rec('workmeta', 'drafts') ? rec('workmeta', 'drafts').items : []) {
      const e = find(m);
      if (e) { if (!e.u) e.t = [m.title, m.body, m.place, m.check]; } else if (m.d >= today()) orphans.push({ id: m.id, d: m.d, title: m.title });
    }
    for (const m of rec('workmeta', 'notes') ? rec('workmeta', 'notes').items : []) { const e = find(m); if (e) { e.a = m.a; e.x = m.x; e.q = m.q; } }
    for (const m of rec('workmeta', 'done') ? rec('workmeta', 'done').items : []) { const e = find(m); if (e) e.ck = 1; }
    const id = {}; for (const c of s.camps || []) id[c.sid.slice(0, 12)] = c.sid;
    return { ev, una, id, camps: (s.camps || []).map((c) => ({ n: c.n, p: c.p, denied: !!c.denied, gone: !!c.gone })), log: s.log || [], errs: s.errs || [],
      syncedAt: s.syncedAt || 0, triedAt: s.triedAt || 0, syncing: !!running, today: today(), orphans, set: !!cfg() };
  }

  async function mark(id, on) {
    return serial(async () => {
      const e = flat(snap() || {}).ev.find((x) => x.id === id); if (!e) return false;
      const find = resolver(flat(snap()).ev), cur = rec('workmeta', 'done') || { id: 'done', items: [] };
      const items = cur.items.filter((m) => { const x = find(m); return !x || x.id !== id; });
      if (on) items.push({ id, d: e.d, k: e.k, at: Date.now() });
      await save('workmeta', { id: 'done', items: items.slice(-3000) });
      return true;
    });
  }
  async function put(b) {
    return serial(async () => {
      const { ev } = flat(snap() || {}), by = new Map(ev.map((e) => [e.id, e])), find = resolver(ev), bad = [];
      const S = (v, n) => String(v === undefined || v === null ? '' : v).trim().slice(0, n);
      const upd = async (name, inc, make) => {
        const drop = new Set([...(Array.isArray(b.remove) ? b.remove.map(String) : [])]), add = [];
        for (const x of Array.isArray(inc) ? inc.slice(0, 300) : []) {
          const e = x && by.get(String(x.id)), v = e && make(x);
          if (!e) { bad.push({ id: x && x.id, e: '시트에 없는 일' }); continue; }
          if (typeof v === 'string') { bad.push({ id: x.id, e: v }); continue; }
          drop.add(e.id); add.push(Object.assign({ id: e.id, d: e.d, k: e.k, at: Date.now() }, v));
        }
        const cur = rec('workmeta', name) || { items: [] };
        const items = cur.items.filter((m) => { const x = find(m); return !drop.has(m.id) && !(x && drop.has(x.id)); }).concat(add);
        await save('workmeta', { id: name, items: items.slice(-1000) });
        return add.length;
      };
      const drafts = await upd('drafts', b.drafts, (x) => {
        const v = { title: S(x.title, 200), body: S(x.body, 8000), place: S(x.place, 80), check: S(x.check, 400) };
        if (!v.title || !v.body) return '제목·본문 없음';
        return v.title.startsWith(AD) ? v : '제목이 ' + AD + ' 로 시작하지 않음';
      });
      const notes = await upd('notes', b.notes, (x) => (/^(reply|gone)$/.test(x.a) ? { a: x.a, x: S(x.x, 120), q: +x.q || 9 } : 'a 는 reply·gone'));
      return { ok: !bad.length, drafts, notes, bad };
    });
  }

  function attach(r) {
    const mine = (req, res, next) => {
      const w = req.who, C = cfg();
      if (w && w.role === 'admin') return next();
      if (w && w.role === 'writer' && C && C.writer && w.writer === C.writer) return next();
      return res.status(w ? 403 : 401).json({ error: w ? '이 기능을 쓸 권한이 없습니다.' : '로그인이 필요합니다.', code: w ? 'role' : 'login' });
    };
    const adm = (req, res, next) => (req.who && req.who.role === 'admin' ? next() : res.status(req.who ? 403 : 401).json({ error: '관리자만 쓸 수 있습니다.', code: 'role' }));
    r.get('/work', mine, (req, res) => { res.set('Cache-Control', 'no-store'); res.json(view()); });
    r.post('/work/done', mine, async (req, res, next) => {
      try {
        const b = req.body || {};
        if (!ID.test(String(b.id))) return res.status(400).json({ error: 'id' });
        if (!(await mark(String(b.id), !!b.on))) return res.status(404).json({ error: '시트에서 이 일을 찾지 못했어요.' });
        return res.json({ ok: true });
      } catch (e) { return next(e); }
    });
    r.post('/work/sync', mine, (req, res) => {
      if (!cfg()) return res.status(409).json({ error: '시트가 아직 연결되지 않았어요.' });
      if (!running && Date.now() - lastStart < SYNC_GAP_MS) return res.status(429).json({ error: '방금 갱신했어요. 2분 뒤에 다시 눌러 주세요.' });
      sync({ full: !!(req.body && req.body.full) && req.who.role === 'admin' });
      return res.status(202).json({ ok: true });
    });
    r.get('/work/config', adm, (req, res) => res.json(cfg() || {}));
    r.put('/work/config', adm, async (req, res, next) => {
      try {
        const b = req.body || {}, m = /(?:\/d\/)?([\w-]{20,})/.exec(String(b.sheet || ''));
        const worker = clean(b.worker).slice(0, 40), writer = clean(b.writer).slice(0, 20);
        if (!m || !worker || !writer) return res.status(400).json({ error: 'sheet·worker·writer 가 필요합니다.' });
        await serial(() => save('work', { id: 'cfg', sheet: m[1], worker, writer }));
        return res.json({ ok: true });
      } catch (e) { return next(e); }
    });
    r.post('/work/drafts', adm, async (req, res, next) => { try { res.json(await put(req.body || {})); } catch (e) { next(e); } });
  }
  /* 정적 파일 문지기가 묻는다 — 이 작성자가 화면 코드를 받아도 되나 */
  const owner = () => { const C = cfg(); return C ? C.writer : ''; };
  return { attach, sync, view, put, mark, owner };
}

module.exports = { create, parseTab, parseIndex, parseTabs, toDate, isLive, diff, resolver, flat, httpGet };
