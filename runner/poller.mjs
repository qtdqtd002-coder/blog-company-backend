#!/usr/bin/env node
// poller.mjs — 쓰담 큐를 «토큰 없이» 확인하고, 요청이 있을 때만 Claude Code 를 띄워 러너를 돌린다.
//
// 왜: 예약 작업이 매번 Claude 세션을 띄우면 큐가 비어도 토큰이 든다. 이 스크립트는 node 로
//   runner-api.mjs queue 만 부르고(서버 요청 1번), items 가 있을 때만 `claude -p` 를 실행한다.
//
// 실행: Windows 작업 스케줄러가 5분마다 poller.vbs(창 숨김) → node poller.mjs 를 부른다.
//   손으로: node poller.mjs            (요청 있으면 실행)
//           node poller.mjs --dry      (실행하지 않고 판단만 출력)
//
// 로그: %USERPROFILE%\.sseudam-runner\  — poller.log(한 줄 기록, 빈 큐는 남기지 않음) · run-*.log(실행 전문)
// 겹침 방지: 러너 잠금(.bc-locks/state/runner.lock)이 살아 있으면 건너뛴다. 스케줄러도 «이미 실행 중이면 새로 시작 안 함».
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLAUDE_ROOT = path.resolve(HERE, '..', '..');
const API = path.join(HERE, 'runner-api.mjs');
const LOCK = path.join(CLAUDE_ROOT, '.bc-locks', 'state', 'runner.lock');
const LOCK_STALE_MS = 90 * 60 * 1000;
const CLAUDE = path.join(os.homedir(), '.local', 'bin', 'claude.exe');
const LOGDIR = path.join(os.homedir(), '.sseudam-runner');
const RUN_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const DRY = process.argv.includes('--dry');

fs.mkdirSync(LOGDIR, { recursive: true });
const stamp = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' });
function log(line) {
  const msg = `${stamp()} ${line}`;
  console.log(msg);
  if (!DRY) fs.appendFileSync(path.join(LOGDIR, 'poller.log'), msg + '\n');
}

// 1) 다른 회차가 도는 중이면 끝
if (fs.existsSync(LOCK) && Date.now() - fs.statSync(LOCK).mtimeMs < LOCK_STALE_MS) process.exit(0);

// 2) 큐 확인 — 토큰 0
const q = spawnSync(process.execPath, [API, 'queue'], { encoding: 'utf8', timeout: 60000 });
let data;
try { data = JSON.parse(q.stdout); } catch { log(`⚠ queue 응답을 읽지 못함 (exit ${q.status})`); process.exit(1); }
if (!data.ok && data.error) { log(`⚠ queue 실패: ${data.error}`); process.exit(1); }
const items = data.items || [];
if (items.length === 0) { if (DRY) console.log('대기 0건 — 실행 안 함'); process.exit(0); }

log(`📥 대기 ${items.length}건 → 러너 실행 (${items.map((i) => i.writer || '기본').join(', ')})`);
if (DRY) process.exit(0);

if (!fs.existsSync(CLAUDE)) { log(`⛔ Claude Code CLI 가 없음: ${CLAUDE}`); process.exit(2); }

// 3) 요청이 있을 때만 Claude Code 실행 — 지시문은 예약 작업 때와 같다
const PROMPT = `쓰담 글 요청 큐를 처리하는 자동 실행이다. 답과 보고는 한국어로 한다.
Skill 도구로 \`blog-request-runner\` 스킬을 불러 그 절차(lock → health → reclaim → queue → 요청별 처리 → unlock)를 그대로 따른다. 집필은 그 스킬이 부르는 \`sseudam-writer\` 스킬을 따른다.
셸은 Bash 를 쓰고, 먼저 export PATH="/c/Program Files/nodejs:$PATH" 를 한다.

지켜야 할 것:
- 관리자 토큰 값은 runner-api.mjs 만 읽는다. 화면·커밋·글에 절대 쓰지 않는다.
- 티스토리(겜더쿠) 실제 게시는 이 자동 실행에서 하지 않는다. 겜더쿠 요청은 초안까지만 만들고 «사람 확인 후 게시 대기»로 보고한다.
- \`git add -A\` 금지, \`--no-verify\` 금지. BlogPreview 커밋은 그 글 파일·그 글의 img/·해당 _kb 노트·manifest 묶음만.
- 회차가 어디서 끝나든 마지막엔 runner-api.mjs unlock.
- 끝나면 요청당 한 줄로 요약: ✅ 발행 / ⛔ 실패 — 사유 / ⏭ 건너뜀 — 사유.`;

const runLog = path.join(LOGDIR, `run-${stamp().replace(/[: ]/g, '-')}.log`);
const t0 = Date.now();
const r = spawnSync(CLAUDE, [
  '-p', PROMPT,
  '--permission-mode', 'auto',
  '--permission-prompts', 'none',
  '--add-dir', CLAUDE_ROOT,
], { cwd: CLAUDE_ROOT, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
fs.writeFileSync(runLog, `exit ${r.status}${r.error ? ' error ' + r.error.message : ''}\n\n${r.stdout || ''}\n--- stderr ---\n${r.stderr || ''}`);

const min = Math.round((Date.now() - t0) / 60000);
const summary = (r.stdout || '').trim().split('\n').filter((l) => /^[✅⛔⏭]/u.test(l.trim())).join(' | ');
log(`${r.status === 0 ? '🏁' : '⛔'} 러너 종료 exit ${r.status} · ${min}분 · ${summary || '요약 줄 없음'} · ${path.basename(runLog)}`);

// 러너가 중간에 죽어 잠금이 남았으면 풀어 둔다(다음 회차가 90분 기다리지 않게)
if (fs.existsSync(LOCK)) spawnSync(process.execPath, [API, 'unlock'], { encoding: 'utf8' });
process.exit(r.status ?? 1);
