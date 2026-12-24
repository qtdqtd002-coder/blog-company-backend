'use strict';
/* 직접 찍은 사진 + 경험(2026-12-23) 통합 검증 — 임시 폴더에 앱을 띄우고 접수 → 러너 받기 → 정리까지 실제로 돌린다.
   실행: node scripts/test-photos.js   (성공 exit 0 · 실패 exit 1 · 운영 데이터는 건드리지 않는다) */
const path = require('path');
const os = require('os');
const fs = require('fs');
const { execFile } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bcphoto-'));
const config = require('../src/config');
config.dataDir = tmp;
config.uploadDir = path.join(tmp, 'uploads');
config.adminToken = 'test-admin-token-0123456789';
config.corsOrigins = [];
config.authEnforce = false;
const { initStore } = require('../src/store');
const { createApp } = require('../src/server');
const { reclaimStale } = require('../src/reclaim');

let pass = 0, fail = 0;
function chk(name, ok, got) {
  if (ok) { pass++; console.log('  ok   ' + name); }
  else { fail++; console.log('  FAIL ' + name + '  → ' + JSON.stringify(got)); }
}
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60, 2)]);
const left = () => fs.readdirSync(config.uploadDir).length;

(async () => {
  const store = initStore(tmp);
  const srv = await new Promise((r) => { const s = createApp(store).listen(0, '127.0.0.1', () => r(s)); });
  const B = 'http://127.0.0.1:' + srv.address().port;
  const ADM = { 'X-Admin-Token': config.adminToken };
  const send = async (photos, notes, docs) => {
    const fd = new FormData();
    fd.append('topic', '사진 시험'); fd.append('writer', '봄딩');
    (docs || []).forEach(([n, b]) => fd.append('attachment', new Blob([b]), n));
    photos.forEach(([n, b]) => fd.append('photo', new Blob([b]), n));
    if (notes !== undefined) fd.append('photoNotes', typeof notes === 'string' ? notes : JSON.stringify(notes));
    const res = await fetch(B + '/requests', { method: 'POST', body: fd });
    return { s: res.status, j: await res.json() };
  };
  const status = (id, st) => fetch(B + '/requests/' + id + '/status', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, ADM), body: JSON.stringify({ status: st }) });
  const rec = (id) => store.requests.find((x) => x.id === id);
  try {
    const a = await send([['한글 캡처.jpg', JPG], ['둘.png', PNG]], ['  세 번 만에 깼다  ', '여기서 막혔다'], [['가이드.txt', '문서']]);
    chk('사진 2장 + 문서 1개 접수', a.s === 201 && a.j.photos === 2 && a.j.attachments.length === 1, a);
    const r = rec(a.j.id);
    chk('경험이 사진 순서대로 붙는다', r.photos[0].note === '세 번 만에 깼다' && r.photos[1].note === '여기서 막혔다', r.photos);
    chk('한글 파일명이 깨지지 않는다', r.photos[0].name === '한글 캡처.jpg', r.photos[0]);
    chk('문서와 사진 목록이 섞이지 않는다', r.attachments.length === 1 && r.attachments[0].name === '가이드.txt', r.attachments);
    chk('사진 다운로드는 토큰 필요', (await fetch(B + '/requests/' + r.id + '/photos/0')).status === 401);
    const dl = await fetch(B + '/requests/' + r.id + '/photos/1', { headers: ADM });
    chk('사진 바이트가 그대로', Buffer.from(await dl.arrayBuffer()).equals(PNG));
    chk('없는 번호는 404', (await fetch(B + '/requests/' + r.id + '/photos/9', { headers: ADM })).status === 404);

    // 러너가 실제로 쓰는 명령 — 임시 폴더에 복사해 시험 서버를 보게 한다
    const rd = path.join(tmp, 'be', 'runner'), post = path.join(tmp, '글 폴더');
    fs.mkdirSync(rd, { recursive: true });
    fs.copyFileSync(path.join(__dirname, '..', 'runner', 'runner-api.mjs'), path.join(rd, 'runner-api.mjs'));
    fs.writeFileSync(path.join(tmp, 'be', '.runner.config.json'), JSON.stringify({ baseUrl: B, adminToken: config.adminToken }));
    const run = (args) => new Promise((ok) => execFile(process.execPath, [path.join(rd, 'runner-api.mjs')].concat(args), { encoding: 'utf8' }, (e, so) => ok({ code: e ? e.code : 0, j: JSON.parse(so) })));
    const q = await run(['queue']);
    chk('queue 에 사진·경험이 보인다', q.j.items[0].photos.length === 2 && q.j.items[0].photos[0].note === '세 번 만에 깼다', q.j);
    const p = await run(['photos', r.id, post]);
    const exp = JSON.parse(fs.readFileSync(path.join(post, '_qa', 'experience.json'), 'utf8'));
    chk('photos 명령이 img/own_NN 과 experience.json 을 만든다', p.code === 0 && exp.photos[1].file === 'img/own_02.png' && fs.readFileSync(path.join(post, 'img', 'own_01.jpg')).equals(JPG), p);

    await status(r.id, 'published');
    chk('발행하면 문서·사진 파일이 모두 지워진다', left() === 0, left());
    chk('경험 글은 기록에 남는다', rec(r.id).photos[0].note === '세 번 만에 깼다' && !!rec(r.id).attachmentDeletedAt);
    chk('지워진 사진을 받으면 러너가 실패로 끝난다', (await run(['photos', r.id, post])).code === 1);

    const c = await send([['a.jpg', JPG]], ['취소']);
    await fetch(B + '/requests/' + c.j.id + '/cancel', { method: 'POST' });
    chk('사진만 있는 요청을 취소해도 정리된다', left() === 0, left());
    const f = await send([['a.jpg', JPG]], ['회수']);
    await store.requests.update(f.j.id, { status: 'processing', statusAt: 1, attempts: 99 });
    await reclaimStale(store);
    chk('반복 실패 회수도 사진을 지운다', rec(f.j.id).status === 'failed' && left() === 0, left());

    const bad = [
      ['허용하지 않는 형식', await send([['a.gif', JPG]], [])],
      ['확장자만 jpg 인 파일', await send([['a.jpg', Buffer.from('<html>not image</html>')]], [])],
      ['11장', await send(Array.from({ length: 11 }, (_, i) => [i + '.jpg', JPG]), [])],
      ['10MB 초과', await send([['a.jpg', Buffer.concat([JPG, Buffer.alloc(config.photo.maxBytes)])]], [])],
    ];
    bad.forEach(([n, x]) => chk('거절: ' + n, x.s === 400 && /사진/.test(x.j.error), x));
    chk('거절한 요청은 파일을 남기지 않는다', left() === 0, left());
    const m = await send([['a.jpg', JPG]], '깨진 json');
    chk('경험 형식이 깨져도 접수는 된다(빈 경험)', m.s === 201 && rec(m.j.id).photos[0].note === '', m);
    const js = await fetch(B + '/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic: '사진 없음', writer: '봄딩' }) });
    const jj = await js.json();
    chk('사진 없는 기존 JSON 요청은 그대로', js.status === 201 && jj.photos === 0 && !rec(jj.id).photos, jj);
  } catch (e) { fail++; console.log('  FAIL 예외 ' + e.stack); }
  srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n통과 ${pass} · 실패 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
