'use strict';
/* 초경량 JSON 파일 스토어.
   - SQLite(네이티브 빌드 필요) 대신 파일 기반 → e2-micro(1GB) 의존성 최소화.
   - 저장량이 작고(요청/구독 수백~수천 건) 동시성이 낮은 워크로드라 충분.
   - 쓰기는 임시파일 + rename 으로 원자적 처리(중간 크래시에도 파일 손상 방지).
   - 프로세스 내 직렬화 큐로 동시 쓰기 레이스를 방지(단일 프로세스 가정). */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

function createCollection(dataDir, name) {
  const file = path.join(dataDir, `${name}.json`);
  let writeChain = Promise.resolve();

  function readSync() {
    try {
      const txt = fs.readFileSync(file, 'utf8');
      const arr = JSON.parse(txt);
      return Array.isArray(arr) ? arr : [];
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      // 손상 파일: 백업 후 빈 컬렉션으로 시작(데이터 유실보다 가용성 우선, 백업 남김)
      try { fs.renameSync(file, file + '.corrupt.' + Date.now()); } catch (_) {}
      return [];
    }
  }

  async function writeAll(arr) {
    // 직렬화: 이전 쓰기가 끝난 뒤 실행
    writeChain = writeChain.then(async () => {
      const tmp = file + '.tmp';
      await fsp.writeFile(tmp, JSON.stringify(arr, null, 2), 'utf8');
      await fsp.rename(tmp, file);
    });
    return writeChain;
  }

  return {
    file,
    all() { return readSync(); },
    find(pred) { return readSync().find(pred); },
    async insert(rec) {
      const arr = readSync();
      arr.push(rec);
      await writeAll(arr);
      return rec;
    },
    async update(id, patch) {
      const arr = readSync();
      const i = arr.findIndex((r) => r.id === id);
      if (i === -1) return null;
      arr[i] = Object.assign({}, arr[i], patch);
      await writeAll(arr);
      return arr[i];
    },
    async upsertBy(keyFn, rec) {
      const arr = readSync();
      const key = keyFn(rec);
      const i = arr.findIndex((r) => keyFn(r) === key);
      if (i === -1) arr.push(rec);
      else arr[i] = Object.assign({}, arr[i], rec);
      await writeAll(arr);
      return rec;
    },
    async removeBy(pred) {
      const arr = readSync();
      const kept = arr.filter((r) => !pred(r));
      const removed = arr.length - kept.length;
      if (removed) await writeAll(kept);
      return removed;
    },
  };
}

function initStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  return {
    requests: createCollection(dataDir, 'requests'),
    subscriptions: createCollection(dataDir, 'subscriptions'),
    // 숨김(hide) — 글 rel 단위 소프트 숨김 목록. admin 토큰 없이 누구나 추가/해제(즉시 반영, 가역).
    // 실제 글 파일은 그대로 두고 사이트·PWA 목록에서만 가린다(깃 커밋·삭제 아님).
    hidden: createCollection(dataDir, 'hidden'),
    // 수동 발행완료(manual published) — 글 rel 단위 소프트 '발행됨' 표시. admin 토큰 없이 누구나 표시/취소.
    // 자동검증 발행(깃 published.json)과 별개의 소프트 플래그 — 사이트·PWA가 union 해서 '발행됨' 처리.
    mpub: createCollection(dataDir, 'mpub'),
    // 꼭 다룰 게임(pins) — 트렌드 데스크가 '내일 회차에 반드시 주제를 뽑을 게임' 목록. 단일 레코드(id:'pins').
    // admin 토큰 불필요(누구나 지정/해제) — 사이트·PWA 트렌드 탭 최상단 상자가 쓰고,
    // PC의 daily-topic-desk 스킬이 회차 시작 때 GET /pins 로 읽어 그 게임마다 주제 3~5개를 만든다.
    // 목록형(hidden·mpub)이 아니라 '순서 있는 전체 교체'라 컬렉션에 레코드 1개만 둔다(최대 8종).
    pins: createCollection(dataDir, 'pins'),
    // 업데이트 챙길 게임(watch) — pins 의 서브 주제 짝(2026-10-25). 업데이트가 있을 때만 데스크가 정리·공략을 낸다.
    // pins 와 같은 계약(단일 레코드 id:'watch' · 순서 있는 전체 교체 · 최대 8종). 규칙 정본 = routes.js «watch» 머리 주석.
    watch: createCollection(dataDir, 'watch'),
    // 점검(maintenance) 플래그 — 단일 레코드(id:'maint'). PC의 쓰담 스킬 수정 잠금(.bc-locks)이
    // 활성일 때 on-skill-edit 훅이 POST /maintenance 로 켠다. TTL(기본 10분) 지나면 GET에서 자동 꺼짐.
    // 앱·사이트 '작업 큐'가 GET /maintenance 로 읽어 "점검 중 — 발행 일시 중단" 배너를 띄운다.
    maintenance: createCollection(dataDir, 'maintenance'),
    // 미채택 사유(why) — 우리가 쓴 초안을 작성자가 실블로그에 «안 올린 이유». 글 rel 하나당 최신 사유 1개(덮어쓴다).
    // 왜 필요한가: 영도는 우리 초안이 라이브에 실리는 비율이 4~14%인데(봄딩 74~84%) 사유를 한 번도 물은 적이 없어
    // 처방이 원인 없이 나갔다(2026-09-13 진단). 사유가 쌓이면 «분량이 문제인가 사실이 문제인가»가 데이터로 갈린다.
    // admin 토큰 불필요(hidden·mpub 과 같은 결). 소비자 = 주간 헬스체크 집계 → writer-playbook 갱신.
    why: createCollection(dataDir, 'why'),
    // 토픽 등록(topic) — 네이버 인플루언서 홈에 토픽으로 등록한 글 표시. 등록은 사람이 로그인해서 한다(자동화 불가).
    // 왜: 인플루언서 토픽은 블로그 글과 «별개 출처»로 AI 브리핑에 인용된다(2026-09-13 실검색). 봄딩 토픽 0개라
    // 잊히지 않게 체크만 남긴다. hidden·mpub 과 같은 집합형.
    topic: createCollection(dataDir, 'topic'),
    // 외주 일감 캘린더(cal) — 봄딩·영도의 외주 일감(날짜·게임·외주업체·단가·완료). 2026-09-28 신설.
    // ★금액 정보라 다른 공유 상태와 달리 암호(토큰)로 잠근다 — 규칙·계약은 src/cal.js 머리 주석이 정본.
    cal: createCollection(dataDir, 'cal'),
    // 캘린더 암호(scrypt 해시)와 기억한 기기 토큰(sha256)들 — 단일 레코드(id:'auth'). 평문 암호·토큰은 저장하지 않는다.
    calAuth: createCollection(dataDir, 'cal-auth'),
    // 회원(users) — 2026-11-23. 아이디(id)·닉네임·역할·작성자·상태·scrypt 해시·기기 토큰 sha256.
    // 가입 정보(이름·연락처·사유 = pii)는 PC 가 가져갈 때까지만 둔다. 규칙·계약 = src/members.js 머리 주석.
    users: createCollection(dataDir, 'users'),
    // 회원 설정(authCfg) — 단일 레코드(id:'cfg') {enforce}. 강제 모드를 재시작 너머로 유지한다.
    authCfg: createCollection(dataDir, 'auth-cfg'),
    // 업무 관리(work) — 업무 시트 설정·사본(1시간 갱신)과 완료 체크·글 초안. 2026-12-24. 규칙·계약 = src/work.js 머리 주석.
    work: createCollection(dataDir, 'work'),
    workmeta: createCollection(dataDir, 'workmeta'),
  };
}

module.exports = { initStore };
