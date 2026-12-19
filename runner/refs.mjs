#!/usr/bin/env node
// refs.mjs — 집필 전에 «따라 쓸 본보기 글»을 고른다. 문체·HTML 골격·#copy 생존본 모양의 정본은 이 글들이다.
// (옛 PC 의 작성자별 스킬·문체 지문은 2026-12 PC 교체로 잃었다 — 그래서 실제 발행본을 본보기로 삼는다.)
//
//   node refs.mjs <작성자> [게임 폴더명 일부] [--n 3]
// 출력: JSON — 같은 게임 글(있으면)을 먼저, 나머지는 그 작성자의 최근 글. 각 항목에 BlogPreview 절대 경로.
// 그리고 그 작성자가 쓰는 게임 폴더 목록(새 글 폴더 이름을 기존 것과 맞추라고).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'BlogPreview');
const args = process.argv.slice(2);
const nIdx = args.indexOf('--n');
const N = nIdx >= 0 ? parseInt(args[nIdx + 1], 10) : 3;
const [writer, game] = args.filter((a, i) => !(nIdx >= 0 && (i === nIdx || i === nIdx + 1)));
if (!writer) { console.log(JSON.stringify({ ok: false, error: 'refs.mjs <작성자> [게임]' })); process.exit(2); }

const posts = JSON.parse(fs.readFileSync(path.join(BP, 'posts.json'), 'utf8').replace(/^\uFEFF/, ''))
  .filter((p) => p.author === writer && !p.archived && fs.existsSync(path.join(BP, p.rel)))
  .sort((a, b) => (b.created || '').localeCompare(a.created || ''));
const norm = (s) => String(s || '').replace(/[\s_\-:·]/g, '').toLowerCase();
const g = norm(game);
const same = g ? posts.filter((p) => norm(p.group).includes(g) || g.includes(norm(p.group)) || norm(p.rel).includes(g)) : [];
const pick = [...same.slice(0, Math.min(2, N)), ...posts.filter((p) => !same.slice(0, 2).includes(p))].slice(0, N);
const groups = {};
posts.forEach((p) => { groups[p.group] = (groups[p.group] || 0) + 1; });
console.log(JSON.stringify({
  ok: true, writer, total: posts.length, sameGame: same.length,
  refs: pick.map((p) => ({ rel: p.rel, abs: path.join(BP, p.rel), title: p.title, cat: p.cat, group: p.group, created: p.created })),
  gameFolders: Object.entries(groups).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} (${v})`),
}, null, 2));
