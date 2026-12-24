#!/usr/bin/env node
// runner-api.mjs — 작성 러너(blog-request-runner 스킬)가 쓰담 VM 큐와 주고받는 유일한 길.
//
// 왜 따로 두나: 러너가 curl 로 직접 부르면 Windows 따옴표·한글 인코딩·토큰 노출(명령줄·로그)이
//   매 회차 사고 거리다. 토큰은 이 파일만 읽고, 화면에는 찍지 않는다.
//
// 설정: blog-company-backend/.runner.config.json (gitignore · .runner.config.example.json 복사)
//   { "baseUrl": "https://34.139.184.70.sslip.io", "adminToken": "…", "maxPerRun": 2, "defaultWriter": "봄딩" }
//
// 쓰는 법 (출력은 전부 JSON 한 덩어리 — 러너가 그대로 읽는다)
//   node runner-api.mjs health
//   node runner-api.mjs reclaim                       회차 시작 때 고아 processing 회수
//   node runner-api.mjs queue                         received 요청(오래된 것부터) · 첨부 메타 포함
//   node runner-api.mjs status <id>                   요청 하나의 지금 상태
//   node runner-api.mjs claim <id>                  → processing (attempts +1)
//   node runner-api.mjs stage <id> <plan|draft|qa|fix|gate|publish> [메모]
//   node runner-api.mjs attach <id> <폴더>            첨부 전부 내려받기(1회용 — 종결 시 서버가 지운다)
//   node runner-api.mjs photos <id> <글 폴더>         직접 찍은 사진 → <글 폴더>/img/own_01.jpg … + 경험 → <글 폴더>/_qa/experience.json
//   node runner-api.mjs done <id> --title "<제목>" --rel "<BlogPreview 기준 경로>"
//   node runner-api.mjs fail <id> "<요청자에게 보일 사유>"
//   node runner-api.mjs skip <id> "<사유>"
//   node runner-api.mjs requeue <id>                  (사람이 손으로) 다시 received 로
//   node runner-api.mjs lock | unlock                 회차 겹침 방지(.bc-locks/state/runner.lock · 90분 지나면 낡은 잠금)
//
// 종료코드: 0 성공 · 1 서버/네트워크 오류 · 2 사용법·설정 오류 · 3 잠금 중(다른 회차가 도는 중)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BACKEND = path.resolve(HERE, '..');
const CLAUDE_ROOT = path.resolve(BACKEND, '..');
const CFG_PATH = path.join(BACKEND, '.runner.config.json');
const SITE = 'https://sseudam.34.139.184.70.sslip.io';
const LOCK = path.join(CLAUDE_ROOT, '.bc-locks', 'state', 'runner.lock');
const LOCK_STALE_MS = 90 * 60 * 1000;

function out(obj, code = 0) { process.stdout.write(JSON.stringify(obj, null, 2) + '\n'); process.exit(code); }
function die(msg, code = 2) { out({ ok: false, error: msg }, code); }

function cfg() {
  if (!fs.existsSync(CFG_PATH)) die(`설정 파일이 없습니다: ${CFG_PATH} (.runner.config.example.json 을 복사해 adminToken 을 채우세요)`);
  const c = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8').replace(/^\uFEFF/, ''));
  if (!c.adminToken || /여기|…|<|ADMIN_TOKEN/i.test(c.adminToken)) die('adminToken 이 비어 있습니다 — VM 의 .env ADMIN_TOKEN 값을 넣으세요');
  c.baseUrl = (c.baseUrl || 'https://34.139.184.70.sslip.io').replace(/\/+$/, '');
  c.maxPerRun = c.maxPerRun || 2;
  c.defaultWriter = c.defaultWriter || '봄딩';
  return c;
}

async function api(c, method, p, body) {
  const headers = { 'X-Admin-Token': c.adminToken };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(c.baseUrl + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  } catch (e) { die(`서버에 닿지 못했습니다: ${method} ${p} — ${e.message}`, 1); }
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 500) }; }
  if (!res.ok) die(`서버 오류 ${res.status}: ${method} ${p} — ${data.error || text.slice(0, 200)}`, 1);
  return data;
}

function slim(r) {
  const att = r.attachments || (r.attachment ? [r.attachment] : []);
  return {
    id: r.id, topic: r.topic, material: r.material || '', writer: r.writer, purpose: r.purpose,
    source: r.source, byNick: r.byNick || null, attempts: r.attempts || 0,
    createdAt: new Date(r.createdAt).toISOString(),
    attachments: att.map((a) => ({ name: a.name, type: a.type, size: a.size })),
    attachmentsGone: !!r.attachmentDeletedAt,
    photos: (r.photos || []).map((p, i) => ({ n: i + 1, name: p.name, size: p.size, note: p.note || '' })),   // 작성자가 직접 찍은 사진 + 그 사진의 경험
  };
}

function flag(args, name) { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; }

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) die('명령이 없습니다 — 파일 머리 주석의 «쓰는 법»을 보세요');

if (cmd === 'lock' || cmd === 'unlock') {
  fs.mkdirSync(path.dirname(LOCK), { recursive: true });
  if (cmd === 'unlock') { try { fs.unlinkSync(LOCK); } catch {} out({ ok: true, unlocked: true }); }
  if (fs.existsSync(LOCK)) {
    const age = Date.now() - fs.statSync(LOCK).mtimeMs;
    if (age < LOCK_STALE_MS) out({ ok: false, locked: true, ageMin: Math.round(age / 60000), note: '다른 회차가 도는 중 — 이번 회차는 건너뛴다' }, 3);
  }
  fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  out({ ok: true, locked: false, lock: LOCK });
}

if (cmd === 'health') {
  let res; try { res = await fetch('https://34.139.184.70.sslip.io/health', { signal: AbortSignal.timeout(20000) }); } catch (e) { die('health 실패: ' + e.message, 1); }
  out(await res.json());
}

const c = cfg();

switch (cmd) {
  case 'reclaim': out(await api(c, 'POST', '/requests/reclaim', {}));
  case 'queue': {
    const list = await api(c, 'GET', '/requests?status=received');
    const items = list.sort((a, b) => a.createdAt - b.createdAt).map(slim);
    out({ ok: true, count: items.length, maxPerRun: c.maxPerRun, defaultWriter: c.defaultWriter, items });
  }
  case 'status': {   // 요청 하나의 지금 상태 — 폴러가 회차 뒤에 정말 닫혔는지 확인한다
    const r = (await api(c, 'GET', '/requests')).find((x) => x.id === args[0]); if (!r) die('요청 없음: ' + args[0], 1);
    out({ ok: true, id: r.id, status: r.status, title: r.title || null, error: r.error || null });
  }
  case 'claim': {
    const id = args[0]; if (!id) die('claim <id>');
    const r = await api(c, 'POST', `/requests/${encodeURIComponent(id)}/status`, { status: 'processing' });
    out({ ok: true, request: slim(r.request) });
  }
  case 'stage': {
    const [id, stage, ...note] = args; if (!id || !stage) die('stage <id> <stage> [메모]');
    const r = await api(c, 'POST', `/requests/${encodeURIComponent(id)}/stage`, { stage, note: note.join(' ') || undefined });
    out({ ok: true, stage: r.request.stage, note: r.request.stageNote });
  }
  case 'attach': {
    const [id, dir] = args; if (!id || !dir) die('attach <id> <폴더>');
    const list = await api(c, 'GET', '/requests');
    const r = list.find((x) => x.id === id); if (!r) die('요청 없음: ' + id, 1);
    const att = r.attachments || (r.attachment ? [r.attachment] : []);
    fs.mkdirSync(dir, { recursive: true });
    const saved = [];
    for (let n = 0; n < att.length; n++) {
      const res = await fetch(`${c.baseUrl}/requests/${encodeURIComponent(id)}/attachments/${n}`, { headers: { 'X-Admin-Token': c.adminToken }, signal: AbortSignal.timeout(60000) });
      if (!res.ok) { saved.push({ name: att[n].name, error: `HTTP ${res.status}` }); continue; }
      const safe = att[n].name.replace(/[\\/:*?"<>|]/g, '_');
      const fp = path.join(dir, `${n}_${safe}`);
      fs.writeFileSync(fp, Buffer.from(await res.arrayBuffer()));
      saved.push({ name: att[n].name, path: fp, bytes: fs.statSync(fp).size });
    }
    out({ ok: true, count: saved.length, saved });
  }
  case 'photos': {
    const [id, dir] = args; if (!id || !dir) die('photos <id> <글 폴더>');
    const list = await api(c, 'GET', '/requests');
    const r = list.find((x) => x.id === id); if (!r) die('요청 없음: ' + id, 1);
    const ph = r.photos || [];
    if (!ph.length) out({ ok: true, count: 0, note: '직접 찍은 사진 없음 — 경험을 지어내지 않는다' });
    fs.mkdirSync(path.join(dir, 'img'), { recursive: true }); fs.mkdirSync(path.join(dir, '_qa'), { recursive: true });
    const photos = [];
    for (let n = 0; n < ph.length; n++) {
      let res; try { res = await fetch(`${c.baseUrl}/requests/${encodeURIComponent(id)}/photos/${n}`, { headers: { 'X-Admin-Token': c.adminToken }, signal: AbortSignal.timeout(60000) }); } catch (e) { die(`사진 ${n + 1} 받기 실패: ${e.message}`, 1); }
      if (!res.ok) die(`사진 ${n + 1} 받기 실패: HTTP ${res.status}`, 1);   // 조용히 빠뜨리면 작성자 경험이 글에서 사라진다
      const ext = ['jpg', 'jpeg', 'png', 'webp'].includes(ph[n].type) ? ph[n].type : 'jpg';
      const file = `img/own_${String(n + 1).padStart(2, '0')}.${ext}`;
      fs.writeFileSync(path.join(dir, file), Buffer.from(await res.arrayBuffer()));
      photos.push({ file, name: ph[n].name, note: ph[n].note || '' });
    }
    const exp = path.join(dir, '_qa', 'experience.json');
    fs.writeFileSync(exp, JSON.stringify({ requestId: id, writer: r.writer, photos }, null, 2) + '\n');
    out({ ok: true, count: photos.length, experience: exp, photos });
  }
  case 'done': {
    const id = args[0]; const title = flag(args, '--title'); const rel = flag(args, '--rel');
    if (!id || !title || !rel) die('done <id> --title "<제목>" --rel "<경로>"');
    const relN = rel.replace(/\\/g, '/');
    const url = SITE + '/' + relN.split('/').map(encodeURIComponent).join('/');
    const r = await api(c, 'POST', `/requests/${encodeURIComponent(id)}/status`, { status: 'published', title, postRel: relN, publishUrl: url });
    out({ ok: true, status: r.request.status, publishUrl: url, idempotent: !!r.idempotent, push: r.push });
  }
  case 'fail':
  case 'skip': {
    const [id, ...msg] = args; if (!id || !msg.length) die(`${cmd} <id> "<사유>"`);
    const r = await api(c, 'POST', `/requests/${encodeURIComponent(id)}/status`, { status: cmd === 'fail' ? 'failed' : 'skipped', error: msg.join(' ') });
    out({ ok: true, status: r.request.status });
  }
  case 'requeue': {
    const id = args[0]; if (!id) die('requeue <id>');
    const r = await api(c, 'POST', `/requests/${encodeURIComponent(id)}/status`, { status: 'received' });
    out({ ok: true, status: r.request.status });
  }
  default: die('모르는 명령: ' + cmd);
}
