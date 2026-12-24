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
| RUN | `node ROOT\blog-company-backend\runner\run.mjs <begin\|prep\|publish\|end>` — 늘 같은 순서로 치는 명령을 한 번에 |
| REFS | `node ROOT\blog-company-backend\runner\refs.mjs <작성자> [게임]` |

- 셸은 **Bash(Git Bash)** 를 쓴다. 한글·공백 경로는 반드시 따옴표로 감싼다.
- 파이썬은 `py -3`, 출력이 깨지면 앞에 `PYTHONIOENCODING=utf-8` 을 붙인다.
- 토큰은 `runner-api.mjs` 만 읽는다. **토큰 값을 화면·커밋·글에 절대 쓰지 않는다.**

## 1. 회차 시작

- **자동 실행(폴러)** 은 잠금·health·reclaim·pull·큐를 이미 끝내고 요청 1건을 넘겨준다 → 바로 «2»로. `begin`·`end`·`lock`·`unlock` 을 부르지 않는다.
- **사람이 «쓰담 러너 돌려» 라고 했을 때만** 직접: `RUN begin` → 나온 `items` 를 오래된 것부터 하나씩 «2»로 → 어디서 끝나든 마지막에 `RUN end`.
  종료코드 3(다른 회차가 도는 중)·«대기 0건»·«서버가 응답하지 않음»이면 그 말만 보고하고 끝낸다(잠금은 `begin` 이 푼다).
- `othersChanges` 에 나온 파일은 다른 세션의 작업이다 — 손대지 않고, 보고에 «작업 트리에 남의 변경 N개»로 적는다.

## 2. 요청 하나 처리 — 순서를 바꾸지 않는다

요청 필드: `topic`(주제·필수) · `material`(소재·메모) · `writer` · `purpose`(글의 목적) · `attachments` · `photos`(작성자가 **직접 찍은 사진 + 그 사진의 경험**).

### 2-0. 받을지 판단
- `writer` 가 없으면 `defaultWriter`(봄딩).
- `writer` 가 **봄딩·영도·김다몽·겜더쿠**가 아니면(연봄·하루살이 = 2026-12-19 폐지) →
  `API skip <id> "'<작성자>' 작성자는 더 이상 쓰지 않아요. 작성자를 바꿔 다시 요청해 주세요."` 후 다음 요청.
  (겜더쿠는 서버가 관리자 요청만 받아 준다 — 큐에 왔으면 받는다.)
- 주제가 성인·도박·불법·특정인 비방 등 블로그에 올릴 수 없는 것이면 `API skip` 으로 사유를 적는다.
- 그 밖에는 게임 폴더 이름·주제 폴더 이름·종류를 정하고(집필 스킬 1단계-1, 아래 «형식 규칙» 1) 한 번에 준비한다:
  `RUN prep <id> --game "<게임 폴더>" --topic "<주제 폴더>" --kind <종류> [--word "<게임 다른 표기,영문명>"]`
  claim · `plan` 보고 · 글 폴더(`_qa/src`·`img`) · 첨부(`_qa/attach`)와 직접 찍은 사진 받기 · `_kb` 게임 카드와 노트 목록 · 같은 게임으로 이미 쓴 글(원장 갱신 포함) · 분량이 한 화면으로 나온다.
  **여기 나온 것을 다시 찾지 않는다** — 원장(`live-ledger`)·`_kb` 폴더·`length-bands.json` 을 따로 열지 말고, 주제가 겹치는 노트·글만 골라 읽는다. 첨부는 그 글에만 쓴다.

- **`photos` 가 있으면** `prep` 이 `img/own_01.jpg …` 와 `_qa/experience.json` 을 만들고 경험을 보여 준다. 그 경험이 이 글의 중심 재료다(집필 스킬 1-9 · 4-8).
  받기에 실패하면 `prep` 이 요청을 되돌리고(requeue) 멈춘다 — 사진 없이 쓰지 말고 그대로 보고한다.

#### 자료 수집 도구 — 페이지 해석 코드를 새로 짜기 전에 먼저 쓴다 (`BP` 에서)
| 무엇 | 명령 |
|---|---|
| 스팀 게임(가격·할인 종료·평가·언어·사양·소개·소식·이미지) | `py -3 _tools/steam.py <앱ID> [<앱ID> …] --out "<글 폴더>/_qa/src" --img "<글 폴더>/_qa/steam_img"` · 앱 ID 는 `--search "<이름>"` |
| 롤토체스 덱 한 개(레벨별 보드·아이템·증강·특성·해금·가이드 본문·아이콘) | `node _tools/lolchess.cjs guide "<덱 이름 일부>" --out "<글 폴더>/_qa/src" --img "<글 폴더>/_qa/tft_img"` |
| 롤토체스 메타·패치·명칭 | `node _tools/lolchess.cjs decks \| patch \| find "<이름>" \| guide-decks` |
| 그 밖의 페이지 원문 | `py -3 _tools/snap.py <URL> --out "<글 폴더>/_qa/src" --name 01_official` |
- 화면에는 요약이 나오고 원문은 파일에 있다. **글에 쓸 문장·조건은 파일에서 그 줄을 찾아 읽고** 쓴다(요약만 보고 쓰지 않는다).
- 스팀 이미지는 연락판 `<앱ID>_contact.jpg` 한 장만 Read 로 보고, 쓸 것만 `img/` 로 복사한다. 크기는 `steam_<앱ID>.md` 끝에 있다.
- «확인 못 함»으로 나온 항목은 비어 있는 것이다 — 채워 쓰지 않는다. 스팀 «한국어 평가»와 «최근 30일(모든 언어)»은 다른 값이다.

### 2-1 ~ 2-3. 집필 — `sseudam-writer` 스킬을 그대로 따른다
글은 **집필 스킬(`~/.claude/skills/sseudam-writer/SKILL.md`)** 의 1~5단계로 쓴다. 러너는 단계마다 서버에 알린다:

| 집필 스킬 단계 | 러너 보고 |
|---|---|
| 1 방향 판단 · 2 조사 · 3 검증·지식 저장 | `prep` 이 알린다 |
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
2. **틀·붙여넣기본은 도구로**: `_tools/new-post.py` 가 본보기에서 head·CSS·머리·위젯(영도 수작업 위젯 포함)을 그대로 가져온 빈 틀을 만들고,
   본문을 쓴 뒤 `_tools/make-copy.py` 가 `#copy` 를 만든다. CSS·위젯·`#copy` 를 손으로 쓰지 않는다. meta 날짜 = 오늘(도구가 넣는다).
3. **이미지**: `sseudam-writer` 4-7 — 공식·매체 기사·커뮤니티 이미지를 그 작성자 실제 글 수준까지 글 폴더 `img/` 에 받아 붙이고 `p.src` 로 출처(실린 페이지)를 밝힌다. 외부 주소를 `<img>` 로 바로 걸지 않는다.
   직접 찍어야 할 자리는 `.ss`(📷 사진 N: 설명) + `.shoot`(📸 직접 촬영 — 어디서·무엇이 보이게·못 찍으면 삭제).
4. 봄딩·김다몽의 위젯 버튼·서랍·스크립트는 게이트(inject-npaste)가 넣거나 고친다.
5. `class="imgslot"` 은 쓰지 않는다. `_qa/facts.md` 라는 파일명은 쓰지 않는다(preflight W16 이 잃어버린 도구를 찾는다).
6. 라이브 통계는 «언제 기준인지» 반드시 적는다(stat-stamp-lint). 공략·쿠폰·티어 글은 «참고한 곳»에 공식·매체 링크 1개 이상(preflight B5).

### 2-4. gate — 결정론 게이트 (`API stage <id> gate`)
`BP` 에서 아래를 돌린다. **🔴(차단)가 하나라도 있으면 고치고 다시** — 최대 3바퀴(`API stage <id> fix "R2"` 식으로 보고).

```bash
cd "C:/Users/PC/Desktop/Claude/BlogPreview"
F="<작성자>/<게임>/<주제>/<파일>.html"
PYTHONIOENCODING=utf-8 py -3 _tools/writer-gate.py "$F" --writer <작성자> --purpose "<purpose>" --kind <종류>
# 한 번에: 위젯 주입 · kb-check(신원·링크·숫자를 _kb 노트와 대조) · preflight(분량 포함) · style-lint · glossary-lint · img-lint · stat-stamp-lint (+ 참고 지표 voice-check·ai-tell)
# 겜더쿠: 위젯 대신 «복사 구간 안 HTML 주석 0» 검사
```
- `writer-gate` 마지막 줄이 `WRITER-GATE PASS` 여야 한다.
- 3바퀴 안에 못 넘기면 → 글 파일을 지우고(`rm`) `API fail <id> "검사를 통과하지 못했어요: <걸린 항목 한 줄>"`.

### 2-5. publish — 발행 (명령 하나)
```bash
RUN publish <id> --file "$F" --title "<h1 제목>" --kind <종류> --purpose "<purpose>"
```
게이트 재확인 → `publish` 보고 → pull → **그 글 파일·그 글의 `img/`·그 게임의 `_kb` 노트만** 커밋 → manifest 재생성·검증·커밋 → push(원격이 앞서면 한 번 재시도) → `done` 보고(요청자에게 푸시).
- 손으로 커밋·manifest·push·`done` 을 나눠 치지 않는다. 마지막 줄이 `✅ 완료 보고` 면 끝이다 — 사이트를 다시 열어 확인하지 않는다(로그인해야 열려 401 이 정상).
- `⛔` 로 멈추면 그 줄의 원인을 고치고 **같은 명령을 다시** 친다(이미 된 단계는 건너뛴다). 두 번 고쳐도 안 되면 `API fail <id> "<사유>"`.

### 2-6. 보고
- `done` 은 `RUN publish` 가 보낸다(서버가 요청자에게 «발행됐어요» 푸시).
- 회차 끝 요약(한 요청당 한 줄): `✅ 발행 <작성자> «제목» · 점수 <1차>→<2차(있으면)>→<고친 뒤 예상>` / `⛔ 실패 «주제» — 사유` / `⏭ 건너뜀 «주제» — 사유`.
- 집필이 brief 에 «광고 여부 확인 필요»(같은 게임 직전 글이 광고였는데 요청엔 표시 없음)를 남겼으면 그 줄 끝에 «· ⚠ 광고 고지 여부 확인 필요»를 붙인다(고지를 임의로 넣거나 빼지 않는다).

### 2-7. 겜더쿠(티스토리) 요청
- 집필은 같다(`sseudam-writer` 7단계 · 형식 정본 `BP\_voice\겜더쿠.md` §4·§12). 파일은 `BP\겜더쿠\<게임>\<주제>\겜더쿠_티스토리_<짧은이름>.html` —
  마커 위 메타 주석(제목·카테고리 `게임 정보/<게임>`·태그 8~10개·키워드·대표이미지·근거·골격) + `↓↓↓ 여기부터 복사 ↓↓↓` ~ `↑↑↑ 여기까지 복사 ↑↑↑` 사이 본문 HTML.
- **복사 구간 안에는 HTML 주석을 한 개도 두지 않는다**(라이브 19편에 «이미지 이유·출처» 주석이 페이지 소스로 새어 나간 사고).
  (writer-gate.py --writer 겜더쿠 가 검사한다.)
- 이미지는 `sseudam-writer` 4-7 그대로: 공식·매체 기사·커뮤니티 이미지를 받아 쓰고 캡션에 출처(사이트·게시판/기사 이름 + 링크). 개인 블로그 이미지는 금지.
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
