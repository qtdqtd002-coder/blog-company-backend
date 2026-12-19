---
name: blog-request-runner
description: 쓰담(블로그 컴퍼니) 작성 러너. 쓰담 VM 큐에 쌓인 글 요청(received)을 가져와 작성자(봄딩·영도·김다몽) 문체로 글을 쓰고, 결정론 게이트를 통과시킨 뒤 BlogPreview 에 발행(push)하고 서버에 상태를 보고한다. 예약 작업이 주기적으로 부르거나, 사용자가 "쓰담 러너 돌려", "밀린 요청 처리해"라고 할 때 쓴다.
---

# 쓰담 작성 러너 (blog-request-runner) — 2026-12-19 재작성판

> **정본 위치**: `C:\Users\PC\Desktop\Claude\blog-company-backend\runner\` (git 에 있음).
> `~/.claude/skills/blog-request-runner/` 는 `runner\install.ps1` 이 복사한 사본이다. 고칠 땐 정본을 고치고 다시 설치한다.
>
> **배경**: 옛 PC 의 러너·집필 스킬(`game-blog-publish`·`bomding-blog-writer`·`game-blog-qa`)과
> `shared/blog-writing/`·`_voice/`·`_glossary/` 내용은 2026-12 PC 교체 때 잃었다. 이 판은
> **저장소에 남은 것(실제 발행본·`_tools` 게이트·백엔드 계약)** 으로 같은 흐름을 다시 세웠다.
> 문체의 정본은 이제 **그 작성자의 최근 실제 발행본**이다.

## 0. 경로와 도구

| 이름 | 경로 |
|---|---|
| ROOT | `C:\Users\PC\Desktop\Claude` |
| BP (발행 저장소) | `ROOT\BlogPreview` (= GitHub `bomding-blog-preview`, VM 사이트가 1분마다 당겨 감) |
| API | `node ROOT\blog-company-backend\runner\runner-api.mjs <명령>` |
| REFS | `node ROOT\blog-company-backend\runner\refs.mjs <작성자> [게임]` |

- 셸은 **Bash(Git Bash)** 를 쓴다. 한글·공백 경로는 반드시 따옴표로 감싼다.
- 파이썬은 `py -3`, 출력이 깨지면 앞에 `PYTHONIOENCODING=utf-8` 을 붙인다.
- 토큰은 `runner-api.mjs` 만 읽는다. **토큰 값을 화면·커밋·글에 절대 쓰지 않는다.**

## 1. 회차 시작

1. `API lock` — exit 3 이면 다른 회차가 도는 중이다. **아무것도 하지 말고 끝낸다.**
2. `API health` — 실패하면 `API unlock` 하고 «서버가 응답하지 않음»만 보고하고 끝낸다.
3. `API reclaim` — 중단된 회차가 남긴 processing 을 되돌린다.
4. `API queue` — `items` 가 비었으면 `API unlock` 하고 «대기 0건»으로 끝낸다.
5. `cd BP && git pull --rebase --autostash` — 다른 곳에서 올라온 글과 엇갈리지 않게 먼저 받는다.
6. 오래된 것부터 **최대 `maxPerRun` 건**만 처리한다(기본 2). 나머지는 다음 회차.

**회차가 어디서 끝나든 마지막엔 반드시 `API unlock`.**

## 2. 요청 하나 처리 — 순서를 바꾸지 않는다

요청 필드: `topic`(주제·필수) · `material`(소재·메모) · `writer` · `purpose`(글의 목적) · `attachments`.

### 2-0. 받을지 판단
- `writer` 가 없으면 `defaultWriter`(봄딩).
- `writer` 가 **봄딩·영도·김다몽·겜더쿠**가 아니면(연봄·하루살이 = 2026-12-19 폐지) →
  `API skip <id> "'<작성자>' 작성자는 더 이상 쓰지 않아요. 작성자를 바꿔 다시 요청해 주세요."` 후 다음 요청.
  (겜더쿠는 서버가 관리자 요청만 받아 준다 — 큐에 왔으면 받는다.)
- 주제가 성인·도박·불법·특정인 비방 등 블로그에 올릴 수 없는 것이면 `API skip` 으로 사유를 적는다.
- 그 밖에는 `API claim <id>`. 첨부가 있으면 `API attach <id> "<글 폴더>\_qa\attach"` 로 받아 읽는다(그 글에만 쓴다).

### 2-1 ~ 2-3. 집필 — `sseudam-writer` 스킬을 그대로 따른다
글은 **집필 스킬(`~/.claude/skills/sseudam-writer/SKILL.md`)** 의 1~5단계로 쓴다. 러너는 단계마다 서버에 알린다:

| 집필 스킬 단계 | 러너 보고 |
|---|---|
| 1 방향 판단 · 2 조사 · 3 검증·지식 저장 | `API stage <id> plan` |
| 4 집필 | `API stage <id> draft` |
| 5-1~5-3 수치 검사·독립 검수·고치기 | `API stage <id> qa` (2바퀴째는 `API stage <id> fix "R2"`) |

- 조사로도 글 한 편이 안 나오면(정보가 사실상 없음) → `API fail <id> "<무엇을 찾았고 왜 못 썼는지 한두 줄>"`.
- 집필 스킬이 돌려준 글 경로를 `F`, 만든·고친 지식 노트를 `KB` 목록으로 들고 2-4 로 간다.
- 경로 규약·HTML 형식(본보기 `<head>` CSS, `.ss`+`.shoot` 사진 자리, 외부 `<img>` 금지, `#copy`, 위젯 코드는 게이트가 넣음,
  `class="imgslot"` 금지, meta 날짜 = 오늘)은 아래 «형식 규칙»과 같다 — 집필 스킬도 이 절을 참조한다.

#### 형식 규칙 (네이버 작성자)
1. **경로**: `BP\<작성자>\<게임 폴더>\<주제 폴더>\<작성자>_미리보기_<짧은이름>.html`
   - 게임 폴더는 `REFS` 의 `gameFolders` 에 있는 이름을 그대로 쓴다(새 게임이면 공식 표기). `_kb\<게임>` 도 같은 이름.
   - 주제 폴더는 «핵심 내용 + 시점»(예: `CBT 모집 티저 소개`). 같은 경로가 이미 있으면 이름을 바꾼다.
2. 본보기 `<head>` 의 `<style>`, `.wrap/.topbar/.post/.cat/h1.title/.meta` 머리, 본문 클래스(`h2.sec`, `hr.line`, `blockquote.q`,
   `.ss`+`.shoot`, `p.cap`, `.gap`, `table.tbl`, «참고한 곳», `p.tags`)를 그대로 따른다. meta 날짜 = 오늘(`2026. 12. 19.` 꼴).
3. **이미지**: 외부 이미지 URL 을 `<img>` 로 박지 않는다(img-lint 차단). 사진은 `.ss`(📷 사진 N: 설명) + `.shoot`(📸 직접 촬영 — 어디서·무엇이 보이게·못 찍으면 삭제).
4. **`#copy` 붙여넣기본**을 `</body>` 바로 앞에 `<div id="copy">…</div>`: `h2.sec→h3`, `hr.line→hr`, 사진 자리 → `<p class="ph">📷 〔사진 자리 N · …〕…</p>`,
   캡션 → `<p class="phsub">`, 태그 → `<p class="tags-line">`. 내용은 위 본문과 같아야 한다.
   - **봄딩·김다몽**: 위젯 버튼·서랍·스크립트·위젯 CSS·`naver-npaste.js` 줄을 쓰지 않는다 — 게이트가 넣는다.
   - **영도**: 본보기 영도 글의 위젯 부분을 그대로 따라 쓴다(`naver-npaste.js` 줄만 게이트가 넣는다).
5. `class="imgslot"` 은 쓰지 않는다. `_qa/facts.md` 라는 파일명은 쓰지 않는다(preflight W16 이 잃어버린 도구를 찾는다).
6. 라이브 통계는 «언제 기준인지» 반드시 적는다(stat-stamp-lint). 공략·쿠폰·티어 글은 «참고한 곳»에 공식·매체 링크 1개 이상(preflight B5).

### 2-4. gate — 결정론 게이트 (`API stage <id> gate`)
`BP` 에서 아래를 돌린다. **🔴(차단)가 하나라도 있으면 고치고 다시** — 최대 3바퀴(`API stage <id> fix "R2"` 식으로 보고).

```bash
cd "C:/Users/PC/Desktop/Claude/BlogPreview"
F="<작성자>/<게임>/<주제>/<파일>.html"
PYTHONIOENCODING=utf-8 py -3 _tools/writer-gate.py "$F" --writer <작성자> --purpose "<purpose>" --kind <종류>   # 위젯 주입 + preflight + style-lint + glossary-lint
PYTHONIOENCODING=utf-8 py -3 _tools/img-lint.py "$F"
PYTHONIOENCODING=utf-8 py -3 _tools/stat-stamp-lint.py "$F"
PYTHONIOENCODING=utf-8 py -3 _tools/ai-tell-lint.py --author <작성자> --warn-only "$F"          # 경고만 — 보고 판단
```
- `writer-gate` 마지막 줄이 `WRITER-GATE PASS` 여야 한다.
- 3바퀴 안에 못 넘기면 → 글 파일을 지우고(`rm`) `API fail <id> "검사를 통과하지 못했어요: <걸린 항목 한 줄>"`.

### 2-5. publish — 발행 (`API stage <id> publish`)
```bash
cd "C:/Users/PC/Desktop/Claude/BlogPreview"
git pull --rebase --autostash
git add -- "$F" "_kb/<게임>/"        # 글 + 이번에 만든·고친 지식 노트
git commit -m "<작성자> <게임> <짧은 주제> 글 추가"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File _tools/build-manifest.ps1
git add manifest.json posts.json published.json _trend/_live-titles.json   # 바뀐 것만 올라간다 — 넷 다 옛 드레인 커밋에도 들어가던 파일
git commit -m "manifest 재생성 (러너, 1건)"
git push origin main        # pre-push 훅이 style-lint 를 한 번 더 돈다
```
- `build-manifest` 가 «검증 통과»를 못 찍으면 push 하지 않는다 → 원인을 고치거나 `API fail`.
- push 가 거절되면(원격이 앞섬) `git pull --rebase` 후 manifest 를 **다시 만들고** 한 번만 재시도.
- 커밋에는 **그 글 파일·그 게임의 `_kb` 노트와 위 manifest 묶음(manifest·posts·published·_trend/_live-titles)만** 담는다(`git add -A` 금지).
  build-manifest 가 돌리는 check-published 가 published.json·_live-titles.json 을 갱신한다(작성자 실블로그 대조).
- 작성자 폴더 글은 로그인한 사람에게만 열려서 사이트 주소를 curl 로 열면 401 이 정상이다.

### 2-6. 보고
- `API done <id> --title "<h1 제목>" --rel "<F>"` → 서버가 요청자에게 «발행됐어요» 푸시를 보낸다.
- 회차 끝 요약(한 요청당 한 줄): `✅ 발행 <작성자> «제목»` / `⛔ 실패 «주제» — 사유` / `⏭ 건너뜀 «주제» — 사유`.

### 2-7. 겜더쿠(티스토리) 요청
- 집필은 같다(`sseudam-writer` 7단계 · 형식 정본 `BP\_voice\겜더쿠.md` §4·§11). 파일은 `BP\겜더쿠\<게임>\<주제>\겜더쿠_티스토리_<짧은이름>.html` —
  마커 위 메타 주석(제목·카테고리 `게임 정보/<게임>`·태그 8~10개·키워드·대표이미지·근거·골격) + `↓↓↓ 여기부터 복사 ↓↓↓` ~ `↑↑↑ 여기까지 복사 ↑↑↑` 사이 본문 HTML.
- **복사 구간 안에는 HTML 주석을 한 개도 두지 않는다**(라이브 19편에 «이미지 이유·출처» 주석이 페이지 소스로 새어 나간 사고). 게이트 전에 확인:
  `py -3 -c "import re,sys;h=open(sys.argv[1],encoding='utf-8').read();b=h.split('여기부터 복사')[1].split('여기까지 복사')[0];b=b.split('-->',1)[1].rsplit('<!--',1)[0];print('주석', b.count('<!--'))" "$F"` → `주석 0`.
- 외부 매체 스크린샷을 이미지로 가져오지 않는다. 이미지는 공식 스토어·보도자료 이미지(출처 표기) 또는 사람이 넣을 자리로 둔다.
- 2-4 게이트 · 2-5 발행(BlogPreview) · 2-6 보고(`API done`)까지가 러너 몫이다.
- **티스토리 실제 게시는 러너 회차(예약 실행)에서 하지 않는다.** 공개 게시는 사람이 확인한 뒤에만 한다:
  사용자가 대화에서 «겜더쿠 게시해»(또는 글 이름을 대며) 말하면, 그 세션에서 Claude in Chrome 으로 티스토리 글쓰기(HTML 모드)에 붙여넣고
  제목·카테고리·태그를 넣은 뒤 **발행 버튼 직전에 사용자에게 한 번 확인받고** 누른다. 로그인은 사용자가 직접 한다.
  게시 뒤 확인: 태그 개수·쪼개짐, 카테고리, 이미지 로드, 페이지 소스에 `<!--` 없음.

## 3. 하지 않는 것
- 요청에 없는 글을 스스로 기획해 올리지 않는다(자동 생성 없음).
- 기존 글을 고치거나 지우지 않는다(새 글 1편 = 요청 1건).
- 네이버에 직접 올리지 않는다 — 실제 게시는 작성자가 미리보기의 «네이버 붙여넣기용 복사»로 한다. 티스토리는 2-7 의 사람 확인 절차로만.
- `--no-verify` 로 훅을 건너뛰지 않는다.
- 실패한 요청을 조용히 놔두지 않는다 — 반드시 `done`·`fail`·`skip` 중 하나로 닫는다.
  (회차가 끊겨 processing 에 남으면 서버가 2시간 뒤 되돌리고, 3번 실패하면 failed 로 닫는다.)

## 4. 잃어버려서 지금 없는 것 (되찾으면 여기에 다시 잇는다)
- 옛 문체 지문 `Desktop\Claude\_voice\fingerprint.json` → 2026-12-19 새 기준 `BP\_voice\fingerprint-live.json`(실제 블로그 최근 3달) + `_tools/voice-check.py` 로 대체. 석 달마다 `_tools/voice-collect.mjs` 로 다시 수집해 `--build` 한다.
- 게임별 용어집 본문 → `_glossary/*.md` 는 2026-12-19 `glossary-enroll.py` 로 **빈 머리만** 다시 만들었다.
  새로 확인한 공식 명칭·흔한 오표기는 그 게임 파일의 «명칭» 표에 한 줄씩 보태면 glossary-lint 가 집행한다.
- `shared/blog-writing/`(목적별 가이드·리서치 플레이북·url-verify), `.bc-locks`(동시 발행 잠금·드레인), 발행됨 자동 대조의 일부.
