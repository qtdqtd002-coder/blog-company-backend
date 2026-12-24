#!/usr/bin/env node
// run.mjs — 러너 회차에서 «늘 같은 순서로 치는 명령»을 한 번에 돌린다 (2026-12-23 · LLM 0)
//
// 왜: 회차 23번을 재 보니 시작 준비에 평균 10턴, 발행에 4턴을 쓰고 있었다. 턴마다 쌓인 맥락 전체를 다시 읽으므로
//   판단이 필요 없는 명령을 하나씩 치는 것 자체가 비용이다. 판단(주제·종류·폴더 이름)은 집필자가, 순서는 이 파일이 맡는다.
//
//   node run.mjs begin                                  잠금 → health → reclaim → git pull → 큐 (빈 큐면 잠금도 푼다)
//   node run.mjs prep <id> --game "<게임 폴더>" --topic "<주제 폴더>" [--kind <종류>] [--word "<게임 다른 표기>"]
//                                                       claim → 단계 보고 → 글 폴더 → 첨부·직접 찍은 사진 → _kb·이전 글·분량을 한 화면으로
//   node run.mjs publish <id> --file "<BP 기준 글 경로>" --title "<h1 제목>" --kind <종류> [--purpose "<목적>"]
//                                                       게이트 재확인 → 커밋 → manifest → 커밋 → push → done. 중간에 끊겨도 같은 명령을 다시 치면 이어진다.
//   node run.mjs end                                    잠금 해제
//
// 종료코드: 0 성공 · 1 실패(무엇을 고칠지 마지막 줄에) · 2 사용법 · 3 다른 회차가 도는 중
// 시험용: SSEUDAM_BP(글 저장소) · SSEUDAM_API(runner-api 대역) 환경변수로 갈아 끼운다.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BP = process.env.SSEUDAM_BP || path.resolve(HERE, '..', '..', 'BlogPreview');
const API = process.env.SSEUDAM_API || path.join(HERE, 'runner-api.mjs');
const WRITERS = ['봄딩', '영도', '김다몽', '겜더쿠'];
const NAVER_ID = { 봄딩: 'bomding', 영도: 'kkodug9', 김다몽: 'damong1351' };
const BUNDLE = ['manifest.json', 'posts.json', 'published.json', '_trend/_live-titles.json'];
const TRAILER = 'Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>';

const [cmd, ...args] = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const say = (s) => process.stdout.write(s + '\n');
const stop = (s, code = 1) => { say(s); process.exit(code); };
const ENV = { ...process.env, PYTHONIOENCODING: 'utf-8', PATH: path.dirname(process.execPath) + path.delimiter + (process.env.PATH || process.env.Path || '') };

function sh(bin, a, opt = {}) {
  const r = spawnSync(bin, a, { cwd: BP, encoding: 'utf8', env: ENV, timeout: 300000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, ...opt });
  return { code: r.status ?? 1, out: (r.stdout || '').trim(), err: ((r.stderr || '') + (r.error ? ' ' + r.error.message : '')).trim() };
}
const git = (...a) => sh('git', ['-c', 'core.quotepath=false', ...a]);
function api(...a) {
  const r = sh(process.execPath, [API, ...a]);
  let j; try { j = JSON.parse(r.out); } catch { j = { ok: false, error: (r.out || r.err).slice(0, 300) }; }
  return { ...j, _code: r.code };
}
function must(j, what) { if (j._code) stop(`⛔ ${what} 실패: ${j.error || 'exit ' + j._code}`); return j; }
const tail = (s, n) => s.split('\n').slice(-n).join('\n');
const read = (f) => fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');

function begin() {
  const l = api('lock');
  if (l._code === 3) stop('⏸ 다른 회차가 도는 중 — 아무것도 하지 말고 끝낸다', 3);
  must(l, '잠금');
  const bail = (m) => { api('unlock'); stop(m); };
  const h = api('health'); if (h._code) bail('⛔ 서버가 응답하지 않음 (잠금 해제함)');
  const rc = api('reclaim'); if (rc._code) bail(`⛔ reclaim 실패: ${rc.error} (잠금 해제함)`);
  const q = api('queue'); if (q._code) bail(`⛔ queue 실패: ${q.error} (잠금 해제함)`);
  if (!q.items?.length) { api('unlock'); stop('대기 0건 (잠금 해제함)', 0); }
  const p = git('pull', '--rebase', '--autostash');
  if (p.code) bail(`⛔ git pull 실패 (잠금 해제함): ${tail(p.err || p.out, 4)}`);
  const dirty = git('status', '--short').out;
  say(JSON.stringify({ ok: true, maxPerRun: q.maxPerRun, defaultWriter: q.defaultWriter, count: q.count, items: q.items.slice(0, q.maxPerRun),
    othersChanges: dirty ? dirty.split('\n') : [] }, null, 2));
}

function ledger(writer, words) {
  const has = (t) => { const s = String(t || '').replace(/\s/g, '').toLowerCase(); return words.some((w) => s.includes(w)); };
  const lines = [];
  if (writer === '겜더쿠') {
    lines.push('겜더쿠는 네이버 원장에 없다 — 아래 «미리보기 글»과 _trend/_live-titles.json 으로 본다.');
  } else {
    const u = sh(process.execPath, ['_tools/live-ledger.cjs']);
    if (u.code) lines.push('⚠ 원장 갱신 실패 — 아래는 지난 원장: ' + tail(u.err || u.out, 1));
  }
  try {
    const L = JSON.parse(read(path.join(BP, '_trend', '_live-posts.json')));
    for (const w of L.writers) {
      const hit = (w.posts || []).filter((p) => has(p.t) || has(p.g));
      lines.push(`${w.name}${w.name === writer ? ' (이 글 작성자)' : ''}: ${hit.length}편`);
      for (const p of hit.slice(0, w.name === writer ? 15 : 5)) lines.push(`  - ${p.d} ${p.t} [logNo ${p.n}]`);
    }
  } catch (e) { lines.push('⚠ 원장을 읽지 못함: ' + e.message); }
  const posts = JSON.parse(read(path.join(BP, 'posts.json'))).filter((p) => has(p.group) || has(p.title)).sort((a, b) => (b.created || '').localeCompare(a.created || ''));
  lines.push(`미리보기 글(모든 작성자) ${posts.length}편 중 최근 8편:`);
  for (const p of posts.slice(0, 8)) lines.push(`  - ${(p.created || '').slice(0, 10)} ${p.author} «${p.title}» → ${p.rel}`);
  return lines;
}

function prep() {
  const id = args[0]; const game = flag('--game'); const topic = flag('--topic');
  if (!id || id.startsWith('--') || !game || !topic) stop('prep <id> --game "<게임 폴더>" --topic "<주제 폴더>" [--kind <종류>] [--word "<다른 표기>"]', 2);
  if (/[\\/:*?"<>|]/.test(game + topic)) stop('게임·주제 폴더 이름에 \\ / : * ? " < > | 는 쓸 수 없다', 2);
  const kind = flag('--kind', '');
  const r = must(api('claim', id), 'claim').request;
  const writer = WRITERS.includes(r.writer) ? r.writer : r.writer ? stop(`⛔ 작성자 «${r.writer}» 는 없다 — skip 대상 (claim 은 이미 됨: runner-api.mjs skip ${id} "<사유>")`) : '봄딩';
  api('stage', id, 'plan');
  const rel = `${writer}/${game}/${topic}`; const dir = path.join(BP, writer, game, topic);
  const again = fs.existsSync(dir) && fs.readdirSync(dir).some((f) => f.endsWith('.html'));
  if (again && git('ls-files', '--', rel).out) stop(`⛔ 이미 발행된 폴더: ${rel} — 다른 주제 폴더 이름으로 prep 을 다시 친다`);
  fs.mkdirSync(path.join(dir, '_qa', 'src'), { recursive: true }); fs.mkdirSync(path.join(dir, 'img'), { recursive: true });
  say(`# 요청\n${JSON.stringify({ ...r, writer }, null, 1)}\n\n글 폴더: ${rel}  (_qa/src · img 만들어 둠)`);
  if (r.attachments?.length) say('\n# 첨부 (읽을 것)\n' + must(api('attach', id, path.join(dir, '_qa', 'attach')), '첨부 받기').saved.map((s) => `- ${s.path || s.name + ' ⛔ ' + s.error}`).join('\n'));
  if (r.photos?.length) {
    const p = api('photos', id, dir);
    if (p._code) { api('requeue', id); stop(`⛔ 직접 찍은 사진을 받지 못해 요청을 되돌렸다(requeue) — 사진 없이 쓰지 않는다: ${p.error}`); }
    say('\n# 직접 찍은 사진과 경험 (이 글의 중심 재료)\n' + p.photos.map((x) => `- ${x.file}: ${x.note}`).join('\n'));
  }
  const words = [game, ...(flag('--word', '') || '').split(',')].map((w) => w.replace(/\s/g, '').toLowerCase()).filter((w) => w.length > 1);
  try {   // 용어집에 적힌 다른 표기(포켓몬 GO = 포켓몬고)도 함께 찾는다
    const g = JSON.parse(read(path.join(BP, '..', '_glossary', '_aliases.json'))).games.find((x) => [x.canon, ...(x.aliases || []), ...(x.folders || [])].some((n) => words.includes(String(n).replace(/\s/g, '').toLowerCase())));
    if (g) for (const n of [g.canon, ...(g.aliases || [])]) words.push(n.replace(/\s/g, '').toLowerCase());
  } catch { /* 용어집 없음 */ }
  const kb = path.join(BP, '_kb', game);
  if (fs.existsSync(kb)) {
    say(`\n# 지식 저장소 _kb/${game}`);
    for (const f of fs.readdirSync(kb).filter((f) => f !== 'game.md').sort().reverse()) say(`- 노트: ${f}`);
    if (fs.existsSync(path.join(kb, 'game.md'))) say('\n' + read(path.join(kb, 'game.md')).trim());
  } else say(`\n# 지식 저장소: _kb/${game} 없음 — 신원 카드부터 만든다. 있는 폴더: ${fs.readdirSync(path.join(BP, '_kb')).filter((f) => !f.includes('.')).join(' · ')}`);
  say('\n# 같은 게임으로 이미 쓴 글\n' + ledger(writer, [...new Set(words)]).join('\n'));
  if (NAVER_ID[writer]) say(`(실제 본문: curl -sL -A "Mozilla/5.0" "https://m.blog.naver.com/PostView.naver?blogId=${NAVER_ID[writer]}&logNo=<logNo>")`);
  try {
    const b = JSON.parse(read(path.join(BP, '_voice', 'length-bands.json'))); const w = (b.writers || b.bands || b)[writer];
    say(`\n# 분량 (${writer})\n${JSON.stringify(kind && w?.[kind] ? { [kind]: w[kind] } : w)}`);
  } catch (e) { say('\n⚠ 분량 표를 읽지 못함: ' + e.message); }
}

function publish() {
  const id = args[0]; const file = (flag('--file') || '').replace(/\\/g, '/'); const title = flag('--title'); const kind = flag('--kind', '');
  if (!id || id.startsWith('--') || !file || !title) stop('publish <id> --file "<BP 기준 글 경로>" --title "<제목>" --kind <종류> [--purpose "<목적>"]', 2);
  const [writer, game] = file.split('/');
  if (!WRITERS.includes(writer) || file.split('/').length !== 4 || !fs.existsSync(path.join(BP, file))) stop(`⛔ 글 경로가 «작성자/게임/주제/파일.html» 이 아니거나 없다: ${file}`, 2);

  const g = sh('py', ['-3', '_tools/writer-gate.py', file, '--writer', writer, '--purpose', flag('--purpose', ''), ...(kind ? ['--kind', kind] : [])]);
  if (g.code || !/WRITER-GATE PASS\s*$/.test(g.out)) stop(`⛔ 게이트를 통과하지 못해 발행하지 않았다\n${tail(g.out || g.err, 25)}`);
  say('✅ 게이트 PASS');
  must(api('stage', id, 'publish'), '단계 보고');

  const pull = git('pull', '--rebase', '--autostash');
  if (pull.code) stop(`⛔ git pull 실패 — 발행 안 함: ${tail(pull.err || pull.out, 5)}`);
  const dir = path.posix.dirname(file);
  const own = [file];
  if (fs.existsSync(path.join(BP, dir, 'img')) && fs.readdirSync(path.join(BP, dir, 'img')).length) own.push(`${dir}/img`);
  if (fs.existsSync(path.join(BP, '_kb', game))) own.push(`_kb/${game}`); else say(`⚠ _kb/${game} 가 없다 — 지식 노트 없이 발행`);
  // 경로를 지정해 커밋한다 — 다른 세션이 미리 스테이지해 둔 파일이 섞이지 않는다
  const commit = (paths, msg) => {
    const a = git('add', '--', ...paths); if (a.code) stop(`⛔ git add 실패: ${a.err}`);
    if (!git('diff', '--cached', '--name-only', '--', ...paths).out) return false;
    const c = git('commit', '-q', '-m', `${msg}\n\n${TRAILER}`, '--', ...paths);
    if (c.code) stop(`⛔ 커밋 실패: ${tail(c.err || c.out, 5)}`);
    return true;
  };
  say(commit(own, `${writer} ${game} ${path.posix.basename(dir)} 글 추가`) ? '✅ 글 커밋' : 'ℹ 글은 이미 커밋돼 있음');

  const manifest = () => {
    const m = sh('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', '_tools/build-manifest.ps1'], { timeout: 600000 });
    if (m.code || !m.out.includes('검증 통과')) stop(`⛔ manifest 검증 실패 — push 하지 않았다(글 커밋은 로컬에 있음). 고친 뒤 같은 명령을 다시 친다\n${tail(m.out || m.err, 12)}`);
    if (!JSON.parse(read(path.join(BP, 'posts.json'))).some((p) => p.rel === file)) stop('⛔ posts.json 에 이 글이 없다 — push 하지 않았다');
    commit(BUNDLE.filter((f) => fs.existsSync(path.join(BP, f))), 'manifest 재생성 (러너, 1건)');
    say('✅ manifest 검증 통과');
  };
  manifest();
  let p = git('push', 'origin', 'HEAD:main');
  if (p.code && /rejected|fetch first|non-fast-forward/i.test(p.err)) {
    say('ℹ 원격이 앞서 있어 다시 받고 한 번 더 올린다');
    const r = git('pull', '--rebase', '--autostash'); if (r.code) stop(`⛔ 재시도 pull 실패: ${tail(r.err, 5)}`);
    manifest(); p = git('push', 'origin', 'HEAD:main');
  }
  if (p.code) stop(`⛔ push 실패 — 서버에 완료로 알리지 않았다\n${tail(p.err || p.out, 12)}`);
  say('✅ push');
  const d = api('done', id, '--title', title, '--rel', file);
  if (d._code) stop(`⛔ 글은 올라갔지만 완료 보고가 실패했다: ${d.error} — 같은 publish 명령을 다시 치면 보고만 이어진다`);
  say(`✅ 완료 보고 · ${d.publishUrl}`);
}

switch (cmd) {
  case 'begin': begin(); break;
  case 'prep': prep(); break;
  case 'publish': publish(); break;
  case 'end': api('unlock'); say('잠금 해제'); break;
  default: stop('begin | prep | publish | end — 파일 머리 주석을 본다', 2);
}
