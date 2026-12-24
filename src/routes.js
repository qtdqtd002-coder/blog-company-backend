'use strict';
/* API 라우트 — PWA app/api.js 의 BC_CONFIG 계약과 1:1 일치.
   계약:
     POST {base}/requests        body={topic, material, writer, purpose?}  → 201 {id, status, purpose, attachment, attachments}
                                 (또는 multipart/form-data: 동일 필드 + attachment=파일 **최대 5개, 개당 20MB** — 2026-09-05. 같은 필드명을 반복)
                                 purpose=글의 목적(post-purpose-guide.md 라벨). 알 수 없으면 '기타', 빈 값은 null(사이트는 09-05부터 안 보냄).
                                 + photo=직접 찍은 사진(jpg·png·webp **최대 10장, 장당 10MB** — 2026-12-23) · photoNotes=JSON 문자열 배열(사진 순서대로의 경험)
                                   → photos=[{name,storedAs,type,size,note}] 로 저장. 종결 때 첨부와 함께 파일만 지운다(note 는 남는다).
     GET  {base}/requests/:id/photos/:n        (관리자) → n번째(0부터) 사진 다운로드(작성 러너용)
     GET  {base}/requests        → 200 [{id, topic, material, writer, purpose, status, createdAt, attachment?, attachments?, ...}]
                                 attachments=[{name,storedAs,type,size}] · attachment=첫 파일(옛 클라이언트 호환)
     POST {base}/requests/:id/cancel  body={by?} → 200 {ok, request} (요청자 취소 — 'received'만, 토큰 불필요)
     GET  {base}/requests/:id/attachment       (관리자) → 첫 첨부 다운로드(옛 경로 호환)
     GET  {base}/requests/:id/attachments/:n   (관리자) → n번째(0부터) 첨부 다운로드(작성 러너용, 1회용)
     GET  {base}/hidden          → 200 {rels:[...]}                (숨김된 글 rel 목록 — 토큰 불필요)
     POST {base}/hidden          body={rel, by?}   → 201 {ok, rels} (즉시 숨김 — 토큰 불필요)
     POST {base}/hidden/unhide   body={rel}        → 200 {ok, rels} (숨김 해제 — 토큰 불필요)
     GET  {base}/mpub            → 200 {rels:[...]}                (수동 발행완료 rel 목록 — 토큰 불필요)
     POST {base}/mpub            body={rel, by?}   → 201 {ok, rels} (발행완료 표시 — 토큰 불필요)
     POST {base}/mpub/unpub      body={rel}        → 200 {ok, rels} (발행완료 취소 — 토큰 불필요)
     GET  {base}/why             → 200 {reasons, items, counts}    (미채택 사유 + 사유 어휘 + 집계 — 토큰 불필요)
     POST {base}/why             body={rel, reason, by?} → 201     (사유 기록·덮어쓰기. reason 은 서버 목록 안에서만)
     POST {base}/why/clear       body={rel}        → 200           (사유 지우기)
     GET  {base}/topic           → 200 {rels:[...]}                (인플루언서 토픽 등록 표시 — 토큰 불필요)
     POST {base}/topic           body={rel, by?}   → 201 {ok, rels}
     POST {base}/topic/untopic   body={rel}        → 200 {ok, rels}
     GET  {base}/health          → 200 {ok, ...}
     POST {base}/push/subscribe  body=PushSubscription(JSON)      → 201 {ok}
   (추가) POST {base}/push/test  → 구독자에게 테스트 푸시(운영 확인용)
     {base}/cal/...              외주 일감 캘린더(2026-09-28) — ★암호로 잠김(X-Cal-Token). 계약 정본 = src/cal.js 머리 주석 */
const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const config = require('./config');
const push = require('./push');
const runner = require('./agent/runner');
const reclaim = require('./reclaim');
const cal = require('./cal');
const members = require('./members');
const site = require('./site');
const work = require('./work');

function genId(prefix) {
  // 시간순 정렬 가능한 짧은 ID (crypto 난수 6바이트)
  const rnd = require('crypto').randomBytes(6).toString('hex');
  return `${prefix}_${Date.now().toString(36)}_${rnd}`;
}

// 확장자만 소문자로 추출(점 제외).
function extOf(name) {
  return path.extname(String(name || '')).slice(1).toLowerCase();
}
// multer 의 originalname 은 latin1 로 디코드되어 한글이 깨진다 → utf8 로 복원.
function fixName(name) {
  try { return Buffer.from(String(name || ''), 'latin1').toString('utf8'); } catch (_) { return String(name || ''); }
}

// 요청에 딸린 첨부 전부(신 attachments[] · 옛 attachment 단일) — 종결 시 한꺼번에 지운다.
function attachmentsOf(rec) {
  if (!rec) return [];
  if (Array.isArray(rec.attachments) && rec.attachments.length) return rec.attachments.filter(Boolean);
  return rec.attachment ? [rec.attachment] : [];
}
// 직접 찍은 사진(2026-12-23) — 첨부 문서와 목록은 따로 두고(번호가 섞이지 않게), 파일 정리는 함께 한다.
function photosOf(rec) { return rec && Array.isArray(rec.photos) ? rec.photos.filter(Boolean) : []; }
function filesOf(rec) { return attachmentsOf(rec).concat(photosOf(rec)); }
function deleteAllAttachments(rec) {
  filesOf(rec).forEach((a) => { if (a && a.storedAs) deleteAttachmentFile(a.storedAs); });
}

// ---- 첨부(외주 1회용 참고문서) 업로드 설정 ----
fs.mkdirSync(config.uploadDir, { recursive: true });
const uploadStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.uploadDir),
  // 저장명은 우리가 생성(사용자 입력 미사용 → 경로조작 불가). 확장자만 유지.
  filename: (req, file, cb) => { const e = extOf(file.originalname); cb(null, genId('att') + (e ? '.' + e : '')); },
});
function attachFilter(req, file, cb) {
  const e = extOf(file.originalname);
  const photo = file.fieldname === 'photo';
  const allowed = photo ? config.photo.allowedExt : config.attachment.allowedExt;
  if (!allowed.includes(e)) {
    const err = new Error('허용되지 않은 ' + (photo ? '사진' : '첨부') + ' 형식: .' + (e || '?') + ' (허용: ' + allowed.join(', ') + ')');
    err.code = 'ATTACH_TYPE';
    return cb(err);
  }
  cb(null, true);
}
const uploader = multer({ storage: uploadStorage, fileFilter: attachFilter,
  limits: { fileSize: Math.max(config.attachment.maxBytes, config.photo.maxBytes), files: config.attachment.maxFiles + config.photo.maxFiles } });
// 확장자만 믿지 않는다 — 사진은 글 폴더에 실려 공개 주소로 나가므로 앞머리 바이트로 진짜 이미지인지 본다.
function isImageFile(storedAs) {
  let fd;
  try {
    fd = fs.openSync(path.join(config.uploadDir, path.basename(storedAs)), 'r');
    const b = Buffer.alloc(12); fs.readSync(fd, b, 0, 12, 0);
    return (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
      || b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      || (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP');
  } catch (_) { return false; } finally { if (fd !== undefined) fs.closeSync(fd); }
}
// multipart 가 아니면 통과, multipart 면 'attachment'(문서)·'photo'(직접 찍은 사진) 필드를 파싱해 req.files·req.photos 배열로 나눈다. 에러는 400 으로 정규화.
// ★오류가 나도 이미 디스크에 쓰인 파일이 남을 수 있으므로 req.files 를 전부 치운다.
function attachmentUpload(req, res, next) {
  uploader.fields([{ name: 'attachment', maxCount: config.attachment.maxFiles }, { name: 'photo', maxCount: config.photo.maxFiles }])(req, res, (err) => {
    const by = req.files && !Array.isArray(req.files) ? req.files : {};
    const all = [].concat(by.attachment || [], by.photo || []);
    req.files = by.attachment || []; req.photos = by.photo || [];
    const pmb = Math.round(config.photo.maxBytes / 1024 / 1024);
    const reject = (msg) => { all.forEach((f) => deleteAttachmentFile(f.filename)); return res.status(400).json({ error: msg }); };
    if (!err && req.photos.some((f) => f.size > config.photo.maxBytes)) return reject('사진이 너무 큽니다(장당 최대 ' + pmb + 'MB).');
    if (!err && req.photos.some((f) => !isImageFile(f.filename))) return reject('사진으로 읽을 수 없는 파일이 있습니다(jpg·png·webp).');
    if (err) {
      const mb = Math.round(config.attachment.maxBytes / 1024 / 1024);
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? '첨부가 너무 큽니다(파일당 최대 ' + mb + 'MB).'
        : (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE')
          ? (err.field === 'photo' ? '사진은 최대 ' + config.photo.maxFiles + '장까지입니다.' : '첨부는 최대 ' + config.attachment.maxFiles + '개까지입니다.')
        : err.code === 'ATTACH_TYPE' ? err.message
        : '첨부 처리 오류: ' + err.message;
      return reject(msg);
    }
    next();
  });
}
// 저장 파일 삭제(1회용 문서 정리). storedAs 는 basename 으로 한정.
function deleteAttachmentFile(storedAs) {
  if (!storedAs) return;
  try { fs.unlinkSync(path.join(config.uploadDir, path.basename(String(storedAs)))); } catch (_) {}
}

/* 스케줄러와 라우터가 같은 업무 관리 인스턴스를 쓴다(겹쳐 돌지 않게) */
function workOf(store) { return store._work || (store._work = work.create(store)); }

function buildRouter(store) {
  const r = express.Router();

  // 관리자 인증 미들웨어 — X-Admin-Token 헤더가 .env 의 ADMIN_TOKEN 과 일치해야 통과.
  // ADMIN_TOKEN 미설정 시 잠금(503)으로 fail-closed(실수로 무방비 노출 방지).
  function requireAdmin(req, res, next) {
    if (!config.adminToken) {
      return res.status(503).json({ error: '서버에 ADMIN_TOKEN 미설정 — 관리자 엔드포인트 잠김.' });
    }
    const tok = req.get('X-Admin-Token') || '';
    if (tok !== config.adminToken) {
      return res.status(401).json({ error: '관리자 토큰 불일치.' });
    }
    next();
  }

  // ====================================================================
  //  회원·역할(2026-11-23) — 모든 경로 앞에서 req.who(누구인가)를 붙이고 역할 표로 문을 지킨다.
  //  관찰 모드에선 막지 않고 센다. 규칙·계약 정본 = src/members.js 머리 주석.
  //  ★«자기 범위»(작성자 W 는 W 의 요청·글 상태만)는 아래 각 라우트가 scopeOf/relAllowed 로 본다.
  // ====================================================================
  const ACCOUNT_WRITERS = runner.WRITERS.filter((w) => !runner.INACTIVE_WRITERS.includes(w));
  const mem = members.create(store);
  r.use(mem.gate);
  mem.attach(r, { requireAdmin, writers: ACCOUNT_WRITERS });
  // 사이트 정적 파일 문지기(2026-11-24 · 3단계) — Caddy forward_auth(/auth/gate) + 계정 범위 데이터(/site-data/*). 정본 = src/site.js 머리 주석
  r.use(site.create({ whoOf: mem.whoOf, root: config.siteRoot, workOwner: () => workOf(store).owner() }));

  /* 요청자의 데이터 범위: null = 전부(관리자 · 관찰 모드의 비로그인 = 옛 동작 유지) · '작성자 이름' = 그 작성자만 · '' = 없음(일반 회원) */
  function scopeOf(req) {
    const w = req.who;
    if (!w) return null;
    if (w.role === 'admin') return null;
    if (w.role === 'writer' && w.writer) return w.writer;
    return '';
  }
  /* 글 rel 은 «작성자/게임/주제/» 꼴 — 맨 앞 조각이 작성자다. */
  function relWriter(rel) { return String(rel || '').split('/')[0]; }
  function relAllowed(req, rel) {
    const s = scopeOf(req);
    return s === null || (s !== '' && relWriter(rel) === s);
  }
  function denyScope(res) { return res.status(403).json({ error: '자기 글만 바꿀 수 있습니다.', code: 'scope' }); }
  const relsFor = (req, coll) => coll.all().map((x) => x.rel).filter(Boolean).filter((rel) => relAllowed(req, rel));

  /* 요청 상태 알림 받을 구독 — 관리자 · 그 요청의 작성자 계정 · 계정 없는 옛 구독(2026-11-23 이전 팀 기기). 일반 회원은 받지 않는다. */
  function pushFilterFor(reqRec) {
    return (sub) => {
      if (!sub.uid) return true;
      const u = mem.userById(sub.uid);
      if (!u || u.status !== 'active') return false;
      if (u.role === 'admin') return true;
      return u.role === 'writer' && !!u.writer && u.writer === (reqRec && reqRec.writer);
    };
  }
  const adminOnlyPush = (sub) => {
    if (!sub.uid) return true;
    const u = mem.userById(sub.uid);
    return !!(u && u.status === 'active' && u.role === 'admin');
  };

  // ---- 헬스체크 ----
  r.get('/health', (req, res) => {
    const reqs = store.requests.all();
    const now = Date.now();
    // 임계시간 넘게 'processing' 인 요청 수(고아 후보) — 모니터링용.
    const stuckProcessing = reqs.filter(
      (x) => x.status === 'processing' && now - (x.statusAt || x.createdAt || 0) >= config.reclaim.afterMs
    ).length;
    res.json({
      ok: true,
      service: 'blog-company-backend',
      version: require('../package.json').version,
      time: new Date().toISOString(),
      mode: 'queue', // 2b Option 2: VM은 큐(접수)만, 작성·발행은 외부 러너
      push: push.isEnabled(),
      adminConfigured: !!config.adminToken,
      auth: { enforce: mem.enforceOn() },
      counts: {
        requests: reqs.length,
        subscriptions: store.subscriptions.all().length,
        processing: reqs.filter((x) => x.status === 'processing').length,
        stuckProcessing,
      },
      reclaim: { afterMs: config.reclaim.afterMs, maxAttempts: config.reclaim.maxAttempts, sweepCron: config.reclaim.sweepCron },
    });
  });

  // ---- 발행 요청 목록 (?status= 로 필터: 예 ?status=received) ----
  r.get('/requests', (req, res) => {
    let list = store.requests.all().sort((a, b) => b.createdAt - a.createdAt);
    const status = (req.query.status || '').toString().trim();
    if (status) list = list.filter((x) => x.status === status);
    // ★계정 범위(2026-11-23): 작성자 계정은 자기 작성자 요청만 · 일반 회원은 빈 목록(발주가 없다) · 관리자는 전부.
    const scope = scopeOf(req);
    if (scope !== null) list = scope === '' ? [] : list.filter((x) => x.writer === scope);
    res.json(list);
  });

  // ---- 발행 요청 수신 (JSON 또는 multipart[+첨부]) ----
  r.post('/requests', attachmentUpload, async (req, res) => {
    const body = req.body || {};
    const topic = (body.topic || '').toString().trim();
    const material = (body.material || '').toString().trim();
    let writer = (body.writer || '').toString().trim();
    let purpose = (body.purpose || '').toString().trim();
    const docs = Array.isArray(req.files) ? req.files : [];
    const photos = Array.isArray(req.photos) ? req.photos : [];
    const files = docs.concat(photos);   // 거절할 때 한꺼번에 치울 업로드 파일
    let notes = [];
    try { const j = JSON.parse(body.photoNotes || '[]'); if (Array.isArray(j)) notes = j; } catch (_) {}
    if (!topic) {
      files.forEach((f) => deleteAttachmentFile(f.filename)); // 검증 실패 시 업로드 파일 정리
      return res.status(400).json({ error: 'topic(주제)은 필수입니다.' });
    }
    if (writer && !runner.WRITERS.includes(writer)) {
      writer = ''; // 알 수 없는 작성자는 미지정 처리(거부하지 않음)
    }
    // ★계정 범위(2026-11-23): 일반 회원은 발주 불가(그 사람 문체로 쓸 작성자 등록 전 — 사용자 결정) ·
    //   작성자 계정은 자기 작성자로 고정(다른 작성자 이름을 보내도 바꾼다 — 남의 블로그에 글이 올라가지 않게).
    const scope = scopeOf(req);
    if (scope === '') {
      files.forEach((f) => deleteAttachmentFile(f.filename));
      return res.status(403).json({ error: '작성자로 등록된 계정만 글을 요청할 수 있어요.', code: 'no-writer' });
    }
    if (scope) writer = scope;
    // ★휴면 작성자(2026-08-14 겜더쿠·연봄 · 2026-09-02 하루살이): 발행을 중단했다. 조용히 다른 작성자로 바꾸지 않고 명시적으로 거절한다
    // (자동 배정으로 넘기면 요청자가 원하지 않은 블로그에 글이 올라간다).
    // ★관리자 전용(2026-11-30): ADMIN_ONLY_WRITERS(겜더쿠)는 관리자(계정·토큰) 요청만 통과 — 그 외엔 종전대로 휴면 거절.
    const adminOnlyOk = !!(writer && (runner.ADMIN_ONLY_WRITERS || []).includes(writer) && req.who && req.who.role === 'admin');
    if (writer && runner.INACTIVE_WRITERS.includes(writer) && !adminOnlyOk) {
      files.forEach((f) => deleteAttachmentFile(f.filename));
      return res.status(400).json({ error: `'${writer}' 작성자는 현재 휴면 상태라 새 글 요청을 받지 않습니다.` });
    }
    // 글의 목적: 정본 라벨이 아니면 '기타'로 정규화(거부하지 않음). 빈 값(옛 클라이언트)은 null.
    if (purpose && !runner.PURPOSES.includes(purpose)) {
      purpose = runner.DEFAULT_PURPOSE;
    }
    const rec = {
      id: genId('req'),
      topic,
      material,
      writer: writer || null,
      purpose: purpose || null,
      status: 'received',
      createdAt: Date.now(),
      source: (body.source || 'pwa').toString().slice(0, 32),
    };
    if (req.who && req.who.via === 'user') { rec.uid = req.who.id; rec.byNick = req.who.nick; }
    // 첨부(외주 1회용 참고문서) — 메타만 기록, 파일은 uploads/ 에. 작성 러너가 받아 '이 글에만' 반영.
    // ★2026-09-05: 최대 5개. attachments[] 가 정본, attachment 는 첫 파일(옛 클라이언트·러너 호환).
    if (docs.length) {
      rec.attachments = docs.map((f) => {
        const name = fixName(f.originalname).slice(0, 200);
        return { name, storedAs: f.filename, type: extOf(name), size: f.size };
      });
      rec.attachment = rec.attachments[0];
    }
    if (photos.length) {
      rec.photos = photos.map((f, i) => {
        const name = fixName(f.originalname).slice(0, 200);
        return { name, storedAs: f.filename, type: extOf(name), size: f.size,
          note: typeof notes[i] === 'string' ? notes[i].trim().slice(0, config.photo.noteMax) : '' };
      });
    }
    await store.requests.insert(rec);

    // 2b 설계(Option 2): VM 은 접수만 한다('received'로 큐잉).
    // 실제 작성·발행은 PC의 Claude Code 예약 러너가 GET /requests?status=received 로
    // 가져가 game-blog-publish 파이프라인으로 처리한 뒤, POST /requests/:id/status 로 상태를 갱신한다.
    res.status(201).json({ id: rec.id, status: rec.status, purpose: rec.purpose,
      attachment: rec.attachment ? rec.attachment.name : null,
      attachments: (rec.attachments || []).map((a) => a.name), photos: photosOf(rec).length });
  });

  // ====================================================================
  //  숨김(hide) — 글 rel 단위 소프트 숨김. admin 토큰 불필요(누구나 즉시 숨김/해제).
  //  설계: 실제 파일·발행은 건드리지 않고 목록에서만 가린다(가역). 사이트·PWA가
  //        GET /hidden 으로 목록을 받아 해당 rel 을 거른다. 깃 권한이 없는 사람도
  //        모두에게 숨길 수 있게 하기 위함(삭제는 여전히 GitHub 토큰=관리자 전용).
  //  안전: rel 은 문자열 키일 뿐(파일 경로로 사용 안 함) → 경로조작 위험 없음.
  //        디스크 보호용으로 총 숨김 수에 상한을 둔다.
  // ====================================================================
  const HIDDEN_MAX = 5000;       // 저장 상한(악의적 폭주 시 디스크 보호)
  function cleanRel(v) { return String(v == null ? '' : v).trim().slice(0, 500); }

  // 현재 숨김 rel 목록(문자열 배열) — 사이트·PWA 가 로드 시 호출.
  r.get('/hidden', (req, res) => {
    const rels = relsFor(req, store.hidden);
    res.json({ rels });
  });

  // 숨김 추가(즉시) — body { rel, by? }. 이미 있으면 멱등(중복 추가 안 함).
  r.post('/hidden', async (req, res) => {
    const body = req.body || {};
    const rel = cleanRel(body.rel);
    if (!rel) return res.status(400).json({ error: 'rel(글 경로)은 필수입니다.' });
    if (!relAllowed(req, rel)) return denyScope(res);
    const exists = store.hidden.find((x) => x.rel === rel);
    if (!exists) {
      if (store.hidden.all().length >= HIDDEN_MAX) {
        return res.status(429).json({ error: '숨김 목록이 한도에 도달했습니다.' });
      }
      await store.hidden.insert({
        id: genId('hid'),
        rel,
        by: (body.by ? String(body.by).slice(0, 64) : null),
        source: (body.source || 'web').toString().slice(0, 32),
        hiddenAt: Date.now(),
      });
    }
    const rels = relsFor(req, store.hidden);
    res.status(201).json({ ok: true, rel, already: !!exists, rels });
  });

  // 숨김 해제(즉시) — body { rel }. admin 토큰 불필요(누구나 해제 — 사용자 결정).
  r.post('/hidden/unhide', async (req, res) => {
    const rel = cleanRel((req.body || {}).rel);
    if (!rel) return res.status(400).json({ error: 'rel(글 경로)은 필수입니다.' });
    if (!relAllowed(req, rel)) return denyScope(res);
    const removed = await store.hidden.removeBy((x) => x.rel === rel);
    const rels = relsFor(req, store.hidden);
    res.json({ ok: true, rel, removed, rels });
  });

  // ====================================================================
  //  수동 발행완료(manual published) — 숨김과 동일 구조. admin 토큰 불필요(누구나 표시/취소).
  //  자동검증 발행(깃 published.json)과 별개의 소프트 '발행됨' 플래그. 사이트·PWA가 union 한다.
  //  삭제만 여전히 GitHub 토큰=관리자 전용(사용자 결정).
  // ====================================================================
  const MPUB_MAX = 5000;

  // 현재 수동 발행완료 rel 목록 — 사이트·PWA 가 로드 시 호출.
  r.get('/mpub', (req, res) => {
    const rels = relsFor(req, store.mpub);
    res.json({ rels });
  });

  // 발행완료 표시(즉시) — body { rel, by? }. 이미 있으면 멱등.
  r.post('/mpub', async (req, res) => {
    const body = req.body || {};
    const rel = cleanRel(body.rel);
    if (!rel) return res.status(400).json({ error: 'rel(글 경로)은 필수입니다.' });
    if (!relAllowed(req, rel)) return denyScope(res);
    const exists = store.mpub.find((x) => x.rel === rel);
    if (!exists) {
      if (store.mpub.all().length >= MPUB_MAX) {
        return res.status(429).json({ error: '발행완료 목록이 한도에 도달했습니다.' });
      }
      await store.mpub.insert({
        id: genId('mpub'),
        rel,
        by: (body.by ? String(body.by).slice(0, 64) : null),
        source: (body.source || 'web').toString().slice(0, 32),
        markedAt: Date.now(),
      });
    }
    const rels = relsFor(req, store.mpub);
    res.status(201).json({ ok: true, rel, already: !!exists, rels });
  });

  // 발행완료 취소(즉시) — body { rel }. admin 토큰 불필요(누구나 취소).
  r.post('/mpub/unpub', async (req, res) => {
    const rel = cleanRel((req.body || {}).rel);
    if (!rel) return res.status(400).json({ error: 'rel(글 경로)은 필수입니다.' });
    if (!relAllowed(req, rel)) return denyScope(res);
    const removed = await store.mpub.removeBy((x) => x.rel === rel);
    const rels = relsFor(req, store.mpub);
    res.json({ ok: true, rel, removed, rels });
  });

  // ====================================================================
  //  꼭 다룰 게임(pins) — 다음 회차 트렌드 데스크가 반드시 주제를 뽑을 게임 목록.
  //  admin 토큰 불필요(누구나 지정/해제 — 숨김·발행완료와 같은 결).
  //  설계: hidden·mpub 은 '집합에 하나씩 넣고 뺀다'지만 이건 **순서 있는 목록 전체 교체**다.
  //        (사용자가 상자에서 칩을 지우고 더하는 UI라, 부분 연산보다 최종 상태를 그대로 저장하는 쪽이
  //         레이스에 강하고 클라이언트도 단순하다.) 그래서 레코드 1개(id:'pins')에 배열로 둔다.
  //  소비자: PC 의 daily-topic-desk 스킬이 회차 시작 때 GET /pins 로 읽는다.
  //  안전: 게임명은 문자열 키일 뿐(파일 경로·명령으로 쓰지 않음). 길이·개수 상한으로 디스크 보호.
  // ====================================================================
  const PINS_MAX = 8;            // 저장 상한(사용자 지정: 최대 8종)
  const PIN_NAME_MAX = 40;       // 게임명 1개 길이 상한

  // 배열을 '저장 가능한 최종 상태'로 정규화 — 공백 정리 → 빈값 제거 → 중복 제거(공백 무시 비교) → 상한 절단.
  // ★중복 판정에서 공백을 지우는 이유: '두근두근 타운'과 '두근두근타운'이 따로 저장되면
  //   데스크가 같은 게임을 두 번 조사한다(핀 8칸을 낭비).
  function normPins(v, max) {
    const cap = max || PINS_MAX;
    const arr = Array.isArray(v) ? v : [];
    const out = [];
    const seen = new Set();
    for (const raw of arr) {
      const name = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim().slice(0, PIN_NAME_MAX);
      if (!name) continue;
      const key = name.replace(/\s+/g, '').toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(name);
      if (out.length >= cap) break;
    }
    return out;
  }

  /* ★계정별 지정(2026-11-23 · 사용자 결정): 관리자가 아니면 «자기가 넣은 게임» 최대 3개씩 · 남이 넣은 게임은 못 뺀다 ·
     순서도 못 바꾼다(남은 것은 원래 순서, 새것은 뒤에). 그 이상은 관리자가 넣는다. 전체 상한(8)은 데스크 회차 비용 때문에 그대로.
     owners = {게임 키(공백 제거·소문자): 넣은 계정 id} — 2026-11-23 이전 게임은 주인이 없어 관리자만 뺀다.
     데스크(PC)가 읽는 계약 games:[...] 은 바뀌지 않는다. */
  const LIST_PER_USER = 3;
  const gameKey = (g) => String(g).replace(/s+/g, '').toLowerCase();
  let listChain = Promise.resolve();
  function serialList(fn) { const p = listChain.then(fn, fn); listChain = p.catch(() => {}); return p; }
  function ownersOf(rec) {
    const o = (rec && rec.owners) || {};
    return ((rec && rec.games) || []).map((g) => {
      const uid = o[gameKey(g)] || null;
      const u = uid && uid !== '@admin' ? mem.userById(uid) : null;
      return { game: g, by: uid, nick: u ? u.nick : (uid === '@admin' ? '관리자' : null) };
    });
  }
  function saveOwnedList(coll, recId, max, req, body) {
    return serialList(async () => {
      const who = req.who;
      const cur = coll.find((x) => x.id === recId) || {};
      const oldG = Array.isArray(cur.games) ? cur.games : [];
      const owners = Object.assign({}, cur.owners || {});
      const isAdmin = !who || who.role === 'admin';          // 관찰 모드의 비로그인 = 옛 동작(전체 교체)
      let finalG;
      if (isAdmin) {
        finalG = normPins(body.games, max);
      } else {
        const want = normPins(body.games, 1000);
        const wantK = new Set(want.map(gameKey));
        const oldK = new Set(oldG.map(gameKey));
        for (const g of oldG) {
          if (!wantK.has(gameKey(g)) && owners[gameKey(g)] !== who.id) {
            return { code: 403, body: { error: "'" + g + "'은(는) 다른 사람이 넣은 게임이라 뺄 수 없어요.", code: 'not-owner', game: g } };
          }
        }
        const added = want.filter((g) => !oldK.has(gameKey(g)));
        const kept = oldG.filter((g) => wantK.has(gameKey(g)));
        const mine = kept.filter((g) => owners[gameKey(g)] === who.id).length + added.length;
        if (mine > LIST_PER_USER) {
          return { code: 409, body: { error: '한 사람당 ' + LIST_PER_USER + '개까지 넣을 수 있어요. 더 필요하면 관리자에게 요청해 주세요.', code: 'per-user', perUser: LIST_PER_USER } };
        }
        finalG = kept.concat(added);
        if (finalG.length > max) {
          return { code: 409, body: { error: '목록이 가득 찼어요(최대 ' + max + '개). 관리자에게 요청해 주세요.', code: 'full', max } };
        }
      }
      const finalK = new Set(finalG.map(gameKey));
      const oldK2 = new Set(oldG.map(gameKey));
      Object.keys(owners).forEach((k) => { if (!finalK.has(k)) delete owners[k]; });
      finalG.forEach((g) => { if (!oldK2.has(gameKey(g)) && who) owners[gameKey(g)] = who.id; });
      await coll.upsertBy((x) => x.id, {
        id: recId, games: finalG, owners,
        source: (body.source || 'web').toString().slice(0, 32),
        updatedAt: Date.now(),
      });
      return { code: 201 };
    });
  }

  function pinsState() {
    const rec = store.pins.find((x) => x.id === 'pins');
    return {
      games: (rec && Array.isArray(rec.games)) ? rec.games : [],
      max: PINS_MAX,
      perUser: LIST_PER_USER,
      owners: ownersOf(rec),
      updatedAt: (rec && rec.updatedAt) || null,
    };
  }

  // 현재 목록 — 사이트·PWA 가 트렌드 탭 로드 시, 데스크 스킬이 회차 시작 시 호출.
  r.get('/pins', (req, res) => res.json(pinsState()));

  // 목록 전체 교체(즉시) — body { games:[...], source? }. 빈 배열이면 전부 해제.
  // 8개를 넘겨도 거부하지 않고 앞에서 8개만 저장한다(사용자 입력 UI 는 이미 8칸에서 막는다).
  r.post('/pins', async (req, res) => {
    const body = req.body || {};
    if (!Array.isArray(body.games)) {
      return res.status(400).json({ error: 'games(게임 이름 배열)는 필수입니다.' });
    }
    const out = await saveOwnedList(store.pins, 'pins', PINS_MAX, req, body);
    if (out.code !== 201) return res.status(out.code).json(out.body);
    res.status(201).json(Object.assign({ ok: true }, pinsState()));
  });

  // ====================================================================
  //  업데이트 챙길 게임(watch) — 2026-10-25 사용자 지시. 꼭 다룰 게임(pins)의 «서브 주제» 짝.
  //  pins = 매 회차 반드시 주제를 뽑는 메인 목록 · watch = **업데이트가 있을 때만** 정리 1~2편 + 공략 최대 5편.
  //  업데이트가 없으면 0건이 정상이다(억지로 채우지 않는다) — 판정·조사는 PC 데스크 스킬([A-0b])의 몫.
  //  계약은 /pins 와 같다: 토큰 불필요 · 순서 있는 목록 전체 교체 · 레코드 1개(id:'watch') · 최대 8종.
  //  두 목록에 같은 게임이 있으면 데스크가 pins 쪽만 쓴다(사이트가 추가 단계에서 막는다 — 서버는 막지 않는다).
  // ====================================================================
  const WATCH_MAX = 8;

  function watchState() {
    const rec = store.watch.find((x) => x.id === 'watch');
    return {
      games: (rec && Array.isArray(rec.games)) ? rec.games : [],
      max: WATCH_MAX,
      perUser: LIST_PER_USER,
      owners: ownersOf(rec),
      updatedAt: (rec && rec.updatedAt) || null,
    };
  }

  r.get('/watch', (req, res) => res.json(watchState()));

  r.post('/watch', async (req, res) => {
    const body = req.body || {};
    if (!Array.isArray(body.games)) {
      return res.status(400).json({ error: 'games(게임 이름 배열)는 필수입니다.' });
    }
    const out = await saveOwnedList(store.watch, 'watch', WATCH_MAX, req, body);
    if (out.code !== 201) return res.status(out.code).json(out.body);
    res.status(201).json(Object.assign({ ok: true }, watchState()));
  });

  // ====================================================================
  //  미채택 사유(why) — 우리 초안을 작성자가 실블로그에 «안 올린 이유». admin 토큰 불필요.
  //  설계: hidden·mpub 은 «집합에 넣고 뺀다»지만 이건 rel 하나당 **최신 사유 1개**다(마음이 바뀌면 덮어쓴다).
  //        사유는 **서버가 가진 목록 안에서만** 받는다 — 자유 입력이면 집계가 안 되고, 집계가 안 되면
  //        «분량이 문제인가 사실이 문제인가»를 못 가른다(이 기능의 존재 이유가 그 판정이다).
  //  왜: 영도는 우리 초안 채택률이 4~14%인데(봄딩 74~84%) 사유를 물은 적이 없어 처방이 원인 없이 나갔다
  //      (2026-09-13 진단 · docs/2026-09-13_메이트_선정_불리요소_공식기준_정리.html «파이프라인이 도달하지 않는다»).
  //  소비자: 주간 헬스체크가 집계해 writer-playbook 의 그 작성자 블록을 갱신한다.
  //  안전: rel·reason 모두 문자열 키(파일 경로·명령으로 쓰지 않음). 총 개수 상한으로 디스크 보호.
  // ====================================================================
  const WHY_MAX = 5000;
  // 사유 ↔ 그 사유가 가리키는 처방. 라벨·처방을 클라이언트가 지어내지 않게 서버가 같이 내려 준다.
  const WHY_REASONS = [
    { id: 'long',     label: '너무 길다',      fix: '분량 밴드 하향' },
    { id: 'wrong',    label: '사실이 틀렸다',  fix: 'qa-fact 강화' },
    { id: 'offtopic', label: '주제가 안 맞다', fix: '발주 각도 재조정' },
    { id: 'dup',      label: '이미 쓴 내용',   fix: '중복 판정 강화' },
    { id: 'voice',    label: '문체가 다르다',  fix: 'style-guide 보강' },
    { id: 'notime',   label: '시간이 없었다',  fix: '붙여넣기 마찰 감소' },
  ];
  const WHY_IDS = WHY_REASONS.map((x) => x.id);
  function whyState(req) {
    const items = store.why.all()
      .filter((x) => relAllowed(req, x.rel))
      .map((x) => ({ rel: x.rel, reason: x.reason, by: x.by || null, at: x.at || null }))
      .filter((x) => x.rel && x.reason);
    const counts = {};
    items.forEach((x) => { counts[x.reason] = (counts[x.reason] || 0) + 1; });
    return { reasons: WHY_REASONS, items, counts };
  }

  // 현재 사유 목록 + 사유 어휘 + 집계 — 사이트·PWA 가 로드 시 호출.
  r.get('/why', (req, res) => res.json(whyState(req)));

  // 사유 기록(덮어쓰기) — body { rel, reason, by? }. reason 이 목록 밖이면 400.
  r.post('/why', async (req, res) => {
    const body = req.body || {};
    const rel = cleanRel(body.rel);
    const reason = String(body.reason == null ? '' : body.reason).trim();
    if (!rel) return res.status(400).json({ error: 'rel(글 경로)은 필수입니다.' });
    if (!relAllowed(req, rel)) return denyScope(res);
    if (WHY_IDS.indexOf(reason) < 0) {
      return res.status(400).json({ error: 'reason 은 다음 중 하나여야 합니다: ' + WHY_IDS.join(', ') });
    }
    const exists = store.why.find((x) => x.rel === rel);
    if (exists) {
      await store.why.update(exists.id, {
        reason,
        by: (body.by ? String(body.by).slice(0, 64) : exists.by || null),
        at: Date.now(),
      });
    } else {
      if (store.why.all().length >= WHY_MAX) {
        return res.status(429).json({ error: '사유 목록이 한도에 도달했습니다.' });
      }
      await store.why.insert({
        id: genId('why'),
        rel,
        reason,
        by: (body.by ? String(body.by).slice(0, 64) : null),
        source: (body.source || 'web').toString().slice(0, 32),
        at: Date.now(),
      });
    }
    res.status(201).json(Object.assign({ ok: true, rel, reason }, whyState(req)));
  });

  // 사유 지우기 — body { rel }.
  r.post('/why/clear', async (req, res) => {
    const rel = cleanRel((req.body || {}).rel);
    if (!rel) return res.status(400).json({ error: 'rel(글 경로)은 필수입니다.' });
    if (!relAllowed(req, rel)) return denyScope(res);
    const removed = await store.why.removeBy((x) => x.rel === rel);
    res.json(Object.assign({ ok: true, rel, removed }, whyState(req)));
  });

  // ====================================================================
  //  토픽 등록(topic) — 네이버 인플루언서 홈에 토픽으로 올린 글 표시. admin 토큰 불필요. 구조는 mpub 과 같다.
  //  왜: 인플루언서 토픽은 블로그 글과 «별개 출처»로 AI 브리핑에 인용되는데(2026-09-13 실검색) 봄딩 토픽이 0개다.
  //      등록 자체는 사람이 로그인해서 해야 하므로(네이버는 발행도 닫힌 플랫폼) 여기서는 «했다/안 했다»만 남긴다.
  // ====================================================================
  const TOPIC_MAX = 5000;

  r.get('/topic', (req, res) => {
    const rels = relsFor(req, store.topic);
    res.json({ rels });
  });

  r.post('/topic', async (req, res) => {
    const body = req.body || {};
    const rel = cleanRel(body.rel);
    if (!rel) return res.status(400).json({ error: 'rel(글 경로)은 필수입니다.' });
    if (!relAllowed(req, rel)) return denyScope(res);
    const exists = store.topic.find((x) => x.rel === rel);
    if (!exists) {
      if (store.topic.all().length >= TOPIC_MAX) {
        return res.status(429).json({ error: '토픽 목록이 한도에 도달했습니다.' });
      }
      await store.topic.insert({
        id: genId('tpc'),
        rel,
        by: (body.by ? String(body.by).slice(0, 64) : null),
        source: (body.source || 'web').toString().slice(0, 32),
        at: Date.now(),
      });
    }
    const rels = relsFor(req, store.topic);
    res.status(201).json({ ok: true, rel, already: !!exists, rels });
  });

  r.post('/topic/untopic', async (req, res) => {
    const rel = cleanRel((req.body || {}).rel);
    if (!rel) return res.status(400).json({ error: 'rel(글 경로)은 필수입니다.' });
    if (!relAllowed(req, rel)) return denyScope(res);
    const removed = await store.topic.removeBy((x) => x.rel === rel);
    const rels = relsFor(req, store.topic);
    res.json({ ok: true, rel, removed, rels });
  });

  // ---- 첨부 다운로드 (관리자: 작성 러너가 1회용 문서를 받아간다) ----
  function sendAttachment(res, rec, n, list = attachmentsOf(rec)) {
    if (!rec || !list.length) return res.status(404).json({ error: '해당 요청에 첨부 없음' });
    const a = list[n];
    if (!a) return res.status(404).json({ error: '첨부 번호 범위 밖(0~' + (list.length - 1) + ')' });
    const fp = path.join(config.uploadDir, path.basename(a.storedAs));
    if (!fs.existsSync(fp)) return res.status(410).json({ error: '첨부가 이미 삭제됨(1회용 — 발행/실패 처리 후 정리됨).' });
    res.download(fp, a.name);
  }
  r.get('/requests/:id/attachment', requireAdmin, (req, res) => {            // 옛 경로 = 첫 파일
    sendAttachment(res, store.requests.find((x) => x.id === req.params.id), 0);
  });
  r.get('/requests/:id/attachments/:n', requireAdmin, (req, res) => {        // n번째(0부터)
    const n = parseInt(req.params.n, 10);
    if (!Number.isInteger(n) || n < 0) return res.status(400).json({ error: '첨부 번호는 0 이상 정수' });
    sendAttachment(res, store.requests.find((x) => x.id === req.params.id), n);
  });

  r.get('/requests/:id/photos/:n', requireAdmin, (req, res) => {             // 직접 찍은 사진 n번째(0부터)
    const n = parseInt(req.params.n, 10);
    if (!Number.isInteger(n) || n < 0) return res.status(400).json({ error: '사진 번호는 0 이상 정수' });
    const rec = store.requests.find((x) => x.id === req.params.id);
    sendAttachment(res, rec, n, photosOf(rec));
  });

  // ---- 요청 상태 갱신 (관리자: 작성 러너가 호출) ----
  // body: { status, title?, publishUrl?, postRel?, error? }
  // status 가 'published' 가 되면 구독자에게 발행 완료 푸시를 보낸다.
  const VALID_STATUS = ['received', 'processing', 'published', 'failed', 'skipped'];
  r.post('/requests/:id/status', requireAdmin, async (req, res) => {
    const id = req.params.id;
    const body = req.body || {};
    const status = (body.status || '').toString().trim();
    if (!VALID_STATUS.includes(status)) {
      return res.status(400).json({ error: 'status 는 ' + VALID_STATUS.join('|') + ' 중 하나' });
    }
    // ★멱등 가드(2026-09-12 신설) — 같은 종료 상태로 두 번 들어오면 '다시 알리지' 않는다.
    //   실측 사고: 러너 §4.5-e 가 잡의 `publishedPosted` 필드를 근거로 published 를 재POST 하는데
    //   drain.ps1 은 그 필드를 애초에 쓰지 않는다(코드 0건) → 회차마다 재전송 → **구독자 전원에게
    //   같은 글 웹푸시 2회**, 그리고 statusAt 덮어쓰기로 발주→발행 리드타임 지표까지 오염됐다.
    //   상태를 바꾸는 POST 는 그대로 받고(멱등), 부수효과(푸시·statusAt)만 첫 전환에 한정한다.
    const before = store.requests.find((x) => x.id === id);
    const repeat = !!(before && before.status === status);

    const patch = { status };
    if (!repeat) patch.statusAt = Date.now();
    // ★진행 단계(stage)는 «processing 안에서의 위치»라 큐 상태가 바뀌면 뜻을 잃는다 → 같이 비운다.
    //   종결(published/failed/skipped)이면 카드가 「작업 중」에서 빠지고, received 면 회수돼 처음부터
    //   다시 시작하는 것이라, 옛 단계를 남겨 두면 사이트에 «유령 진행률»이 뜬다(2026-09-13).
    if (status !== 'processing') { patch.stage = null; patch.stageNote = null; patch.stageAt = null; }
    // 'processing' 전환마다 시도 횟수 +1 — 회수기(reclaim)가 무한 재시도를 막는 데 쓴다.
    if (status === 'processing' && !repeat) {
      patch.attempts = ((before && before.attempts) || 0) + 1;
    }
    if (body.title != null) patch.title = String(body.title).slice(0, 300);
    if (body.publishUrl != null) patch.publishUrl = String(body.publishUrl).slice(0, 500);
    if (body.postRel != null) patch.postRel = String(body.postRel).slice(0, 500);
    if (body.error != null) patch.error = String(body.error).slice(0, 1000);

    // 1회용 첨부 정리: 종료 상태가 되면 업로드 파일을 전부 삭제(문서는 해당 글에만 쓰이고 폐기).
    if (['published', 'failed', 'skipped'].includes(status)) {
      const cur = store.requests.find((x) => x.id === id);
      if (cur && filesOf(cur).length && !cur.attachmentDeletedAt) {
        deleteAllAttachments(cur);
        patch.attachmentDeletedAt = Date.now();
      }
    }

    const updated = await store.requests.update(id, patch);
    if (!updated) return res.status(404).json({ error: '해당 id 요청 없음' });

    let pushResult = null;
    // ★작성자 이름을 본문 맨 앞에 붙인다(2026-09-05). 푸시는 구독자 «전원»에게 브로드캐스트되므로
    //   이름이 없으면 받는 사람이 '내 글인가'를 판단할 수 없다(봄딩 PC 알림 요구사항에서 드러난 결함).
    const who = updated.writer ? `${updated.writer} — ` : '';
    if (repeat) {
      // 같은 상태 재전송 — 알림 없음. 호출자가 '몇 번 보냈든' 결과가 같게 만든다.
      return res.json({ ok: true, request: updated, push: null, idempotent: true });
    }
    if (status === 'published') {
      pushResult = await push.broadcast(store, {
        title: '요청하신 글이 발행됐어요',
        body: (who + (updated.title || updated.topic || '블로그 컴퍼니에 새 글이 올라왔어요.')).slice(0, 500),
        url: updated.publishUrl || './',
        tag: 'bc-published',
      }, pushFilterFor(updated));
    } else if (status === 'failed' || status === 'skipped') {
      // 실패·스킵도 요청자에게 알린다 — 사유(error)가 유일한 피드백 채널이므로 본문에 싣는다.
      const reason = updated.error ? ` — ${updated.error}` : '';
      pushResult = await push.broadcast(store, {
        title: '요청하신 글을 발행하지 못했어요',
        body: `${who}"${updated.topic || updated.title || '요청'}"${reason}`.slice(0, 500),
        url: './',
        tag: 'bc-failed',
      }, pushFilterFor(updated));
    }
    res.json({ ok: true, request: updated, push: pushResult });
  });

  // ---- 진행 단계 갱신 (관리자: 파이프라인·아웃박스 스크립트가 호출) — 2026-09-13 신설 ----
  //  body: { stage, note? }   → stage/stageNote/stageAt 만 바꾼다. 알림 0.
  //  ★왜 status 와 분리했나: status 는 «큐의 상태»고 부수효과가 크다(웹푸시 브로드캐스트·statusAt
  //    덮어쓰기·attempts +1·1회용 첨부 삭제). 진행 단계는 한 번의 processing 안에서 여섯 번 바뀌는
  //    값이라 그 부수효과를 타면 «같은 글로 푸시 6번»이 된다. 그래서 부수효과 없는 전용 경로를 둔다.
  //  ★stageAt = «그 단계가 시작된 시각». 같은 단계를 다시 보내도 갱신하지 않는다(단계 경과가 튀지 않게).
  //    note 만 바뀌는 재전송(검수 R1→R2)은 note 를 갱신하되 시작 시각은 그 단계의 첫 보고를 지킨다.
  //  소비자 = 사이트 홈 「작업 중」 타일의 단계 스텝퍼(index.html tileWork).
  const VALID_STAGE = ['plan', 'draft', 'qa', 'fix', 'gate', 'publish'];
  r.post('/requests/:id/stage', requireAdmin, async (req, res) => {
    const id = req.params.id;
    const body = req.body || {};
    const stage = (body.stage || '').toString().trim();
    if (!VALID_STAGE.includes(stage)) {
      return res.status(400).json({ error: 'stage 는 ' + VALID_STAGE.join('|') + ' 중 하나' });
    }
    const cur = store.requests.find((x) => x.id === id);
    if (!cur) return res.status(404).json({ error: '해당 id 요청 없음' });
    // 종결된 요청에는 단계를 붙이지 않는다(끝난 카드에 진행률이 되살아나는 것을 막는다).
    if (['published', 'failed', 'skipped'].includes(cur.status)) {
      return res.status(409).json({ error: '이미 종결된 요청(' + cur.status + ')에는 stage 를 쓰지 않는다', request: cur });
    }
    const patch = { stage };
    if (cur.stage !== stage || !cur.stageAt) patch.stageAt = Date.now();
    patch.stageNote = body.note != null ? String(body.note).slice(0, 60) : null;
    const updated = await store.requests.update(id, patch);
    res.json({ ok: true, request: updated });
  });

  // ---- 요청 취소(삭제) — 요청자가 큐에서 뺀다. 토큰 불필요(hidden/mpub 와 동일 정책). ----
  //  설계: 아직 시작 안 한('received') 요청만 취소 가능 → status='skipped', error='요청자 취소'.
  //        이미 'processing'(러너가 작성 중)/'published'/'failed'/'skipped' 는 취소 불가(409).
  //        러너가 ?status=received 만 가져가므로 skipped 는 자동으로 큐에서 빠진다.
  //        상태 갱신 엔드포인트와 달리 푸시를 보내지 않는다(요청자 본인의 취소이므로).
  r.post('/requests/:id/cancel', async (req, res) => {
    const id = req.params.id;
    const cur = store.requests.find((x) => x.id === id);
    if (!cur) return res.status(404).json({ error: '해당 id 요청 없음' });
    const cScope = scopeOf(req);
    if (cScope !== null && cur.writer !== cScope) return denyScope(res);
    if (cur.status !== 'received') {
      return res.status(409).json({ error: '이미 ' + cur.status + ' 상태라 취소할 수 없습니다(접수 대기 중인 요청만 취소 가능).', status: cur.status });
    }
    const by = (req.body && req.body.by ? String(req.body.by).slice(0, 64) : null);
    const patch = { status: 'skipped', statusAt: Date.now(), error: '요청자 취소' + (by ? ' (' + by + ')' : '') };
    // 1회용 첨부 정리(전부)
    if (filesOf(cur).length && !cur.attachmentDeletedAt) {
      deleteAllAttachments(cur);
      patch.attachmentDeletedAt = Date.now();
    }
    const updated = await store.requests.update(id, patch);
    res.json({ ok: true, request: updated });
  });

  // ---- stale 'processing' 즉시 회수 (관리자: 러너가 회차 시작 때 호출) ----
  // 백엔드 크론(기본 10분)과 동일한 로직을 수동으로 1회 트리거한다.
  // 작성 러너가 중단돼 'processing' 에 박힌 요청을 received(재시도)/failed(종결)로 복구.
  r.post('/requests/reclaim', requireAdmin, async (req, res) => {
    const result = await reclaim.reclaimStale(store);
    res.json({ ok: true, requeued: result.requeued, failed: result.failed, checked: result.checked });
  });

  // ====================================================================
  //  점검(maintenance) 상태 — 앱·사이트 '작업 큐' 배너용.
  //  설계: PC의 쓰담 스킬 수정 잠금(.bc-locks)이 활성이면 on-skill-edit 훅이 POST /maintenance 로
  //        active=true(+ttlMs)를 켠다. 스킬 편집이 멈추면 더 통지가 없고, since+ttlMs 가 지나면
  //        GET 에서 자동으로 active=false 로 계산된다(명시적 해제 불필요 — PC가 죽어도 안 박힘).
  //        동시발행 직렬화(mutex)는 '점검'이 아니므로 여기서 다루지 않는다(스킬 수정만 점검).
  //  GET 은 공개(누구나 큐 화면에서 읽음), POST 는 관리자(PC 훅).
  // ====================================================================
  function maintenanceState() {
    const rec = store.maintenance.find((x) => x.id === 'maint');
    const now = Date.now();
    let live = !!(rec && rec.active && rec.since && (now - rec.since) < (rec.ttlMs || 0));
    // ★발행중(processing)인 요청이 있으면 점검 배너를 띄우지 않는다 — 실제로 발행이 진행 중이므로
    //   '발행 일시 중단' 문구는 모순이 된다(사용자 지시 2026-06-15).
    if (live && store.requests.all().some((r) => r && r.status === 'processing')) live = false;
    return {
      active: live,
      reason: live ? (rec.reason || '점검 중') : null,
      since: live ? rec.since : null,
      until: live ? rec.since + rec.ttlMs : null,
    };
  }
  r.get('/maintenance', (req, res) => res.json(maintenanceState()));
  r.post('/maintenance', requireAdmin, async (req, res) => {
    const body = req.body || {};
    const active = !!body.active;
    // ttl: 1분~6시간 사이로 강제(기본 10분 = 스킬락 TTL과 일치).
    const ttlMs = Math.min(Math.max(parseInt(body.ttlMs, 10) || 600000, 60000), 6 * 60 * 60 * 1000);
    const reason = (body.reason ? String(body.reason) : '점검 중').slice(0, 200);
    const rec = { id: 'maint', active, reason, ttlMs, since: active ? Date.now() : 0, updatedAt: Date.now() };
    await store.maintenance.upsertBy((x) => x.id, rec);
    res.json({ ok: true, state: maintenanceState() });
  });

  // ---- 푸시 구독 저장 ----
  r.post('/push/subscribe', async (req, res) => {
    const sub = req.body || {};
    if (!sub || !sub.endpoint) {
      return res.status(400).json({ error: 'endpoint 가 없는 구독 객체입니다.' });
    }
    const rec = {
      id: genId('sub'),
      endpoint: sub.endpoint,
      subscription: sub,            // 원본 PushSubscription(JSON) 전체 보관
      createdAt: Date.now(),
      ua: (req.headers['user-agent'] || '').slice(0, 200),
      // 누구 기기인가(2026-11-23) — 알림을 그 계정 범위에만 보낸다(pushFilterFor). 비로그인(관찰 모드)이면 null.
      uid: req.who && req.who.via === 'user' ? req.who.id : null,
    };
    // endpoint 기준 upsert(중복 구독 방지)
    await store.subscriptions.upsertBy((x) => x.endpoint, rec);
    res.status(201).json({ ok: true });
  });

  // ---- (선택) 구독 해지 ----
  r.post('/push/unsubscribe', async (req, res) => {
    const endpoint = (req.body && req.body.endpoint) || '';
    if (!endpoint) return res.status(400).json({ error: 'endpoint 필요' });
    const removed = await store.subscriptions.removeBy((x) => x.endpoint === endpoint);
    res.json({ ok: true, removed });
  });

  // ---- (운영 확인용) 테스트 푸시 — 관리자 전용(전체 구독자에게 발송되므로) ----
  r.post('/push/test', requireAdmin, async (req, res) => {
    if (!push.isEnabled()) {
      return res.status(503).json({ error: '푸시 비활성화(VAPID 키 미설정).' });
    }
    const result = await push.broadcast(store, {
      title: '테스트 알림',
      body: (req.body && req.body.body) || '블로그 컴퍼니 백엔드 푸시 테스트입니다.',
      url: './',
      tag: 'bc-test',
    }, adminOnlyPush);
    res.json({ ok: true, result });
  });

  // ---- 외주 일감 캘린더(2026-09-28) — 금액 정보라 이 경로만 암호로 잠근다. 규칙·계약 = src/cal.js ----
  cal.attach(r, store, { requireAdmin });

  // ---- 업무 관리(2026-12-24) — 설정한 작성자 본인과 관리자만. 규칙·계약 = src/work.js ----
  workOf(store).attach(r);

  return r;
}

module.exports = { buildRouter, workOf };
