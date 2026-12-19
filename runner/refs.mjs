#!/usr/bin/env node
// refs.mjs — 집필 전에 «따라 쓸 본보기 초안»을 고른다(HTML 골격·#copy 생존본 모양의 정본).
// 문체의 정본은 BlogPreview/_voice/<작성자>.md (실제 블로그 최근 3달 분석) — 본보기는 그다음이다.
//
//   node refs.mjs <작성자> [게임 폴더명 일부] [--kind 쿠폰|사전예약|공략|소식|소개|출시예정|이벤트|기타] [--n 3] [--outline]
//   --outline : 본보기마다 «붙여넣기본 글만» 줄 단위로 뽑아 준다(HTML·CSS·위젯을 통째로 읽지 않게 — 집필 비용 절감).
//               HTML 틀(head CSS·머리)은 첫 본보기 파일의 <head> 와 .post 머리만 따로 보면 된다.
// 고르는 순서: 점수 = 같은 게임 3 + 같은 종류 3 + 실제 발행 확인(published.json) 2 − 옛 시스템 초안 4, 같으면 최신. --exclude <말> 로 같은 주제 옛 초안을 뺀다.
// 출력: JSON — 본보기 목록(BlogPreview 절대 경로 포함)과 그 작성자의 게임 폴더 목록.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'BlogPreview');
const args = process.argv.slice(2);
const norm0 = (s) => String(s || '').replace(/[\s_\-:·]/g, '').toLowerCase();
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const N = parseInt(opt('--n', '3'), 10);
const KIND = opt('--kind', '');
const OUTLINE = args.includes('--outline');
const EXCL = norm0(opt('--exclude', ''));   // 이 말이 제목·경로에 든 글은 빼기(같은 주제 옛 초안 등)
const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--kind', '--n', '--exclude'].includes(args[i - 1])));
const [writer, game] = pos;
if (!writer) { console.log(JSON.stringify({ ok: false, error: 'refs.mjs <작성자> [게임] [--kind 종류] [--n 3]' })); process.exit(2); }

const KINDS = [['공략', ['공략', '티어', '덱', '빌드', '세팅', '방법', '추천', '가이드', '하는법', '팁', '조합', '딜사이클', '육성']],
  ['출시예정', ['출시예정', '출시 예정', '발매예정']], ['쿠폰', ['쿠폰', '코드']], ['사전예약', ['사전예약', '사전등록', 'CBT', '베타', '테스터', '모집']],
  ['이벤트', ['이벤트', '후기', '행사', '페스티벌', '팬페', '드롭']],
  ['소식', ['업데이트', '패치', '시즌', '이벤트', '출시', '발표', '소식', '공개', '예정', '리마스터', '리메이크']],
  ['소개', ['소개', '리뷰', '후기', '평가', '가격', '스팀']]];
const kindOf = (t) => { const s = String(t || '').replace(/\s/g, ''); for (const [k, ws] of KINDS) if (ws.some((w) => s.includes(w))) return k; return '기타'; };

const read = (f) => JSON.parse(fs.readFileSync(path.join(BP, f), 'utf8').replace(/^\uFEFF/, ''));
const published = new Set((read('published.json').publishedRels || []));
const posts = read('posts.json')
  .filter((p) => p.author === writer && !p.archived && fs.existsSync(path.join(BP, p.rel)))
  .filter((p) => !EXCL || !norm0(p.title + p.rel).includes(EXCL))
  .sort((a, b) => (b.created || '').localeCompare(a.created || ''));
const norm = (s) => String(s || '').replace(/\(\d+\)/g, '').replace(/[\s_\-:·]/g, '').toLowerCase();   // «패스 오브 엑자일 2 (1)» 같은 폴더 꼬리 무시
const g = norm(game);
const scored = posts.map((p, i) => {
  const sameGame = !!g && (norm(p.group).includes(g) || g.includes(norm(p.group)) || norm(p.rel).includes(g));
  const kind = kindOf(p.title + ' ' + p.rel);
  // 옛 시스템 초안(금지 장치 투성이)은 뒤로 — QUEST LOG·✍️ 자리표시 3개 이상·«캡션 추천» (2026-12-19 실험: 본보기가 금지 장치를 퍼뜨렸다)
  let legacy = false;
  try { const h = fs.readFileSync(path.join(BP, p.rel), 'utf8'); legacy = /QUEST LOG|캡션 추천/.test(h) || (h.match(/✍️/g) || []).length >= 3; } catch { /* 없음 */ }
  const score = (sameGame ? 3 : 0) + (KIND && kind === KIND ? 3 : 0) + (published.has(p.rel) ? 2 : 0) - (legacy ? 4 : 0);
  return { p, i, sameGame, kind, pub: published.has(p.rel), legacy, score };
}).sort((a, b) => b.score - a.score || a.i - b.i);
function outline(f) {
  const h = fs.readFileSync(f, 'utf8');
  let i = h.indexOf('<div id="copy"');
  if (i < 0) i = h.indexOf('여기부터 복사');   // 겜더쿠(티스토리)는 #copy 대신 복사 마커
  if (i < 0) i = h.search(/<body\b/i);
  if (i < 0) return [];
  const c = h.slice(i).replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '');
  const out = [];
  for (const m of c.matchAll(/<(h2|h3|p|blockquote|table|hr)\b([^>]*)>([\s\S]*?)(?=<(?:h2|h3|p|blockquote|table|hr|\/div)\b|$)/gi)) {
    const cls = (m[2].match(/class="([^"]+)"/) || [])[1];
    const t = m[3].replace(/<\/t[dh]>/gi, ' | ').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    if (t || m[1] === 'hr') out.push(`[${m[1]}${cls ? '.' + cls : ''}] ${t}`);
  }
  return out;
}
const groups = {};
posts.forEach((p) => { groups[p.group] = (groups[p.group] || 0) + 1; });
console.log(JSON.stringify({
  ok: true, writer, total: posts.length, sameGame: scored.filter((s) => s.sameGame).length,
  voice: path.join(BP, '_voice', `${writer}.md`),
  refs: scored.slice(0, N).map(({ p, kind, pub, sameGame, legacy }) => ({ rel: p.rel, abs: path.join(BP, p.rel), title: p.title, kind, published: pub, sameGame, legacy, created: p.created,
    ...(OUTLINE ? { outline: outline(path.join(BP, p.rel)) } : {}) })),
  gameFolders: Object.entries(groups).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} (${v})`),
}, null, 2));
