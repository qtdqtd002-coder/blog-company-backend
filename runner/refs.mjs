#!/usr/bin/env node
// refs.mjs — 집필 전에 «따라 쓸 본보기 초안»을 고른다(HTML 골격·#copy 생존본 모양의 정본).
// 문체의 정본은 BlogPreview/_voice/<작성자>.md (실제 블로그 최근 3달 분석) — 본보기는 그다음이다.
//
//   node refs.mjs <작성자> [게임 폴더명 일부] [--kind 쿠폰|사전예약|공략|소식|소개|기타] [--n 3]
// 고르는 순서: 점수 = 같은 게임 3 + 같은 종류 2 + 실제 발행 확인(published.json) 1, 같으면 최신.
// 출력: JSON — 본보기 목록(BlogPreview 절대 경로 포함)과 그 작성자의 게임 폴더 목록.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'BlogPreview');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const N = parseInt(opt('--n', '3'), 10);
const KIND = opt('--kind', '');
const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const [writer, game] = pos;
if (!writer) { console.log(JSON.stringify({ ok: false, error: 'refs.mjs <작성자> [게임] [--kind 종류] [--n 3]' })); process.exit(2); }

const KINDS = [['쿠폰', ['쿠폰', '코드']], ['사전예약', ['사전예약', '사전등록', 'CBT', '테스터', '모집']],
  ['공략', ['공략', '티어', '덱', '빌드', '세팅', '방법', '추천', '가이드', '하는법', '팁', '조합']],
  ['소식', ['업데이트', '패치', '시즌', '이벤트', '출시', '발표', '소식', '공개', '예정', '리마스터', '리메이크']],
  ['소개', ['소개', '리뷰', '후기', '평가', '가격', '스팀']]];
const kindOf = (t) => { const s = String(t || '').replace(/\s/g, ''); for (const [k, ws] of KINDS) if (ws.some((w) => s.includes(w))) return k; return '기타'; };

const read = (f) => JSON.parse(fs.readFileSync(path.join(BP, f), 'utf8').replace(/^\uFEFF/, ''));
const published = new Set((read('published.json').publishedRels || []));
const posts = read('posts.json')
  .filter((p) => p.author === writer && !p.archived && fs.existsSync(path.join(BP, p.rel)))
  .sort((a, b) => (b.created || '').localeCompare(a.created || ''));
const norm = (s) => String(s || '').replace(/[\s_\-:·]/g, '').toLowerCase();
const g = norm(game);
const scored = posts.map((p, i) => {
  const sameGame = !!g && (norm(p.group).includes(g) || g.includes(norm(p.group)) || norm(p.rel).includes(g));
  const kind = kindOf(p.title + ' ' + p.rel);
  const score = (sameGame ? 3 : 0) + (KIND && kind === KIND ? 2 : 0) + (published.has(p.rel) ? 1 : 0);
  return { p, i, sameGame, kind, pub: published.has(p.rel), score };
}).sort((a, b) => b.score - a.score || a.i - b.i);
const groups = {};
posts.forEach((p) => { groups[p.group] = (groups[p.group] || 0) + 1; });
console.log(JSON.stringify({
  ok: true, writer, total: posts.length, sameGame: scored.filter((s) => s.sameGame).length,
  voice: path.join(BP, '_voice', `${writer}.md`),
  refs: scored.slice(0, N).map(({ p, kind, pub, sameGame }) => ({ rel: p.rel, abs: path.join(BP, p.rel), title: p.title, kind, published: pub, sameGame, created: p.created })),
  gameFolders: Object.entries(groups).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} (${v})`),
}, null, 2));
