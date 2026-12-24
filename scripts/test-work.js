'use strict';
/* 업무 관리(src/work.js) 검증(2026-12-24) — 가짜 시트 + 임시 데이터. 구글·운영 데이터는 건드리지 않는다.
   실행: node scripts/test-work.js (성공 exit 0) */
const path = require('path'), os = require('os'), fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bcwork-'));
const config = require('../src/config');
Object.assign(config, { dataDir: tmp, uploadDir: path.join(tmp, 'uploads'), adminToken: 'test-admin-token-0123456789', corsOrigins: [], authEnforce: false, cookieSecure: false, siteRoot: tmp });
const W = require('../src/work');
const { createApp } = require('../src/server');
let pass = 0, fail = 0;
const chk = (n, ok, got) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + ' → ' + JSON.stringify(got === undefined ? null : got).slice(0, 400)); } };

const IDX = 'I'.repeat(24), S1 = 'A'.repeat(24), S2 = 'B'.repeat(24), S3 = 'C'.repeat(24);
const day = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10), md = +day.slice(5, 7) + '/' + +day.slice(8);
const td = (t, a) => `<td class="s"${a || ''}>${t}</td>`, a = (u) => `<a target="_blank" href="https://www.google.com/url?q=${encodeURIComponent(u)}&amp;sa=D">${u}</a>`;
const tr = (r, c) => `<tr><th id="0R${r - 1}"><div>${r}</div></th>${c}</tr>`;
const HEAD = (r) => tr(r, td('') + td('NO') + td('날짜') + td('구분', ' colspan="2"') + td('작성자') + td('커뮤니티') + td('URL') + td('제목'));
const state = { link: '', extra: false, broken: false, shift: false };
const tabsHtml = (l) => l.map(([n, g]) => `items.push({name: "${n}", pageUrl: "https:\\/\\/x\\/sheet?headers\\x3dtrue&gid=${g}", gid: "${g}"`).join('\n');
function sheet1() {
  let r = 10, h = HEAD(r++);
  if (state.shift) h += tr(r++, td('')) + tr(r++, td(''));
  h += tr(r++, td('') + td('1') + td(md, ' rowspan="4"') + td('케어', ' rowspan="4"') + td('공략', ' rowspan="2"') + td('홍길동') + td('가 게시판') + td(state.link ? a(state.link) : '') + td('&lt;b&gt;제목'));
  h += tr(r++, td('') + td('2') + td('김철수') + td('') + td('') + td(''));
  h += tr(r++, td('') + td('3') + td('댓글') + td(state.extra ? '홍길동' : '') + td('') + td('메모만') + td(''));
  h += tr(r++, td('') + td('4') + td('침투') + td('홍길동') + td('') + td('') + td(''));
  return h;
}
const calls = [];
async function fake(url) {
  calls.push(url);
  const id = /\/d\/([\w-]+)/.exec(url)[1], tab = /\/sheet\?/.test(url), g = (/gid=(\d+)/.exec(url) || [])[1];
  if (id === IDX) return tab ? [[S1, '게임가'], [S2, '게임나'], [S3, '게임다']].map(([s, n], i) => tr(23 + i, td('') + td('라이브') + td(String(i + 1)) + td(n) + td('기간') + td(`<a href="https://www.google.com/url?q=https://docs.google.com/spreadsheets/d/${s}/edit%23gid%3D0&amp;sa=D">개별 시트 확인</a>`))).join('') : tabsHtml([['대시보드', 1], ['휴무', 2]]);
  if (id === S3) { const e = new Error('denied'); e.denied = true; throw e; }
  if (id === S2) return tab ? tr(5, td('') + td('캠페인') + td('NO.') + td('이름') + td('이슈 구분') + td('커뮤니티') + td('URL') + td('제목')) + tr(6, td('') + td('게임라<br>(담당)<br>' + md + '(금)') + td('1') + td('홍길동') + td('환기') + td('나') + td('') + td('')) : tabsHtml([[`${+day.slice(5, 7)}월 ${+day.slice(8)}일`, 7]]);
  if (state.broken && tab) return '<html>오류</html>';
  return tab ? sheet1() : tabsHtml([['게시글 입력란', 0], ['커뮤니티 리스트', 9]]);
}

(async () => {
  const store = require('../src/store').initStore(tmp);
  store._work = W.create(store, { fetch: fake, gap: 0 });
  const srv = await new Promise((r) => { const s = createApp(store).listen(0, '127.0.0.1', () => r(s)); });
  const B = 'http://127.0.0.1:' + srv.address().port;
  const call = async (m, u, b, h) => { const r = await fetch(B + u, { method: m, headers: Object.assign({ 'Content-Type': 'application/json' }, h), body: b === undefined ? undefined : JSON.stringify(b) }); let j = await r.text(); try { j = JSON.parse(j); } catch (_) {} return { s: r.status, j }; };
  const crypto = require('crypto'), sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
  const acct = {};
  for (const [id, role, writer] of [['own', 'writer', '영도'], ['oth', 'writer', '봄딩'], ['mem', 'member', null], ['adm', 'admin', null]]) {
    const t = 'tok-' + id + '-0123456789'; acct[id] = { 'X-Auth-Token': t };
    await store.users.insert({ id, nick: id, role, writer, status: 'active', tokens: [{ h: sha(t), at: Date.now(), last: Date.now() }] });
  }
  const ADM = { 'X-Admin-Token': config.adminToken };
  try {
    let r = await call('GET', '/work', undefined, acct.own);
    chk('연결 전엔 작성자도 403', r.s === 403, r);
    r = await call('PUT', '/work/config', { sheet: 'https://docs.google.com/spreadsheets/d/' + IDX + '/edit', worker: '홍길동', writer: '영도' }, acct.own);
    chk('설정은 작성자가 못 바꾼다', r.s === 403, r);
    r = await call('PUT', '/work/config', { sheet: 'https://docs.google.com/spreadsheets/d/' + IDX + '/edit', worker: '홍길동', writer: '영도' }, ADM);
    chk('관리자 설정 저장', r.s === 200, r);
    chk('첫 갱신', (await store._work.sync()).ok);

    for (const [who, h, want] of [['비로그인', {}, 401], ['회원', acct.mem, 403], ['다른 작성자', acct.oth, 403], ['영도', acct.own, 200], ['관리자 계정', acct.adm, 200], ['관리자 토큰', ADM, 200]]) {
      r = await call('GET', '/work', undefined, h); chk(`읽기 ${who} = ${want}`, r.s === want, r.s);
      if (want !== 200) { chk(`${who} 응답에 업무 없음`, !r.j.ev, r.j); for (const p of ['/work/done', '/work/sync', '/work/drafts']) { const x = await call('POST', p, {}, h); chk(`쓰기 ${p} ${who} = ${want}`, x.s === want, x.s); } }
      const g = await call('GET', '/auth/gate', undefined, Object.assign({ 'X-Forwarded-Uri': '/_work/work.js' }, h));
      chk(`화면 코드 ${who}`, (g.s === 204) === (want === 200), g.s);
    }
    chk('초안 등록은 작성자 불가', (await call('POST', '/work/drafts', {}, acct.own)).s === 403);

    let v = (await call('GET', '/work', undefined, acct.own)).j, E = (k) => v.ev.find((e) => e.k === k);
    chk('내 일만 3건', v.ev.length === 3, v.ev);
    chk('병합 칸·글자 되돌리기', E('케어 · 공략') && E('케어 · 공략').ti === '<b>제목' && E('케어 · 공략').d === day, v.ev);
    chk('탭 이름이 날짜인 시트', E('환기') && E('환기').n === '게임라' && E('환기').d === day, v.ev);
    chk('권한 없는 시트 표시', v.camps.some((c) => c.n === '게임다' && c.denied), v.camps);
    chk('작업자 이름을 내보내지 않는다', !JSON.stringify(v).includes('홍길동'));

    const id1 = E('케어 · 공략').id, id2 = E('케어 · 침투').id;
    r = await call('POST', '/work/drafts', { drafts: [{ id: id1, title: '제목', body: 'x' }] }, ADM);
    chk('[광고] 없는 제목은 거절', !r.j.ok && r.j.bad.length === 1, r.j);
    r = await call('POST', '/work/drafts', { drafts: [{ id: id1, title: '[광고] 제목', body: '본문', place: '가 게시판', check: '' }] }, ADM);
    chk('초안 등록', r.j.ok && r.j.drafts === 1, r.j);
    chk('없는 일 체크 = 404', (await call('POST', '/work/done', { id: 'AAAAAAAAAAAA_0_999', on: true }, acct.own)).s === 404);
    chk('완료 체크', (await call('POST', '/work/done', { id: id2, on: true }, acct.own)).s === 200);

    /* 줄이 두 칸 밀리고 새 일이 생긴다 */
    state.shift = true; state.extra = true; await store._work.sync();
    v = store._work.view();
    chk('추가된 일 1건만 «추가»로 기록', v.log.length === 1 && v.log[0].w === 'new' && v.log[0].q === 1 && v.log[0].k === '케어 · 댓글', v.log);
    chk('줄이 밀려도 초안·체크가 따라간다', E('케어 · 공략').t && E('케어 · 공략').id !== id1 && E('케어 · 침투').ck === 1, v.ev);
    chk('링크가 아닌 글은 메모', E('케어 · 댓글').m === '메모만' && !E('케어 · 댓글').u, v.ev);
    state.link = 'https://example.com/p?id=a&no=1'; await store._work.sync(); v = store._work.view();
    chk('링크가 들어오면 완료로 기록·초안 숨김', E('케어 · 공략').u === state.link && !E('케어 · 공략').t && v.log.some((x) => x.w === 'done'), v.ev);
    state.broken = true; const n = v.ev.length; await store._work.sync(); v = store._work.view();
    chk('★읽기 실패 = 마지막 정상본 유지 + 알림', v.ev.length === n && v.errs.some((e) => /머리글/.test(e.e)), v.errs);
    state.broken = false;
    chk('갱신 연타 = 429', (await call('POST', '/work/sync', {}, acct.own)).s === 429);
    chk('겹쳐 불러도 한 번만 돈다', store._work.sync() === store._work.sync());
    await store._work.sync();
    chk('구글 말고 부른 곳 없음', calls.every((u) => u.startsWith('https://docs.google.com/spreadsheets/d/')));

    chk('해 넘김: 12월에 본 1/4', W.toDate('1/4', '2026-12-24') === '2027-01-04');
    chk('지난 기록: 12월에 본 6/12', W.toDate('6월 12일', '2026-12-24') === '2026-06-12');
    chk('1월에 본 12/30', W.toDate('12/30', '2027-01-02') === '2026-12-30');
    chk('없는 날짜는 빈칸', W.toDate('2/30', '2026-12-24') === '');
    chk('살아 있는 탭', W.isLive('12월', '2026-12-24') && W.isLive('1월', '2026-12-24') && W.isLive('12월 25일~27일', '2026-12-24') && W.isLive('12월 24일', '2026-12-24') && W.isLive('게시글 입력란', '2026-12-24') && !W.isLive('11월', '2026-12-24') && !W.isLive('12월 10일', '2026-12-24'));
  } catch (e) { fail++; console.log('  FAIL 예외 ' + e.stack); }
  console.log(`\n${pass}/${pass + fail} PASS`);
  srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(fail ? 1 : 0);
})();
