# install.ps1 — 쓰담 작성 러너를 이 PC 에 설치한다 (새 PC · 재설치 · 스킬을 고친 뒤)
#   powershell -NoProfile -ExecutionPolicy Bypass -File runner\install.ps1
#
# 하는 일 (몇 번 돌려도 같은 결과)
#   1. runner\skill\        → ~\.claude\skills\blog-request-runner\         (러너 스킬)
#      runner\writer\       → ~\.claude\skills\sseudam-writer\              (집필 스킬)
#   2. runner\templates\    → ~\.claude\skills\bomding-blog-writer\references\templates\  (inject-npaste.py 가 읽는 위젯 틀)
#   3. BlogPreview 에 pre-push 훅 설치 + core.quotepath=false (한글 경로를 따옴표 없이 — build-manifest 가 필요로 한다)
#   4. _glossary\_aliases.json 이 없으면 glossary-enroll.py 로 색인·빈 용어집 머리를 만든다
#   5. .runner.config.json 이 없으면 예시를 복사만 한다(토큰은 사람이 넣는다)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$runner  = $PSScriptRoot
$backend = Split-Path -Parent $runner
$root    = Split-Path -Parent $backend
$bp      = Join-Path $root 'BlogPreview'
$skills  = Join-Path $env:USERPROFILE '.claude\skills'

$dst = Join-Path $skills 'blog-request-runner'
New-Item -ItemType Directory -Force $dst | Out-Null
Copy-Item (Join-Path $runner 'skill\*') $dst -Recurse -Force
Write-Host "✓ 스킬 → $dst"

$wdst = Join-Path $skills 'sseudam-writer'
New-Item -ItemType Directory -Force $wdst | Out-Null
Copy-Item (Join-Path $runner 'writer\*') $wdst -Recurse -Force
Write-Host "✓ 집필 스킬 → $wdst"

# 업무 관리 스킬 — 정본은 비공개 사이트 저장소에 있다(이 저장소는 공개)
$ysrc = Join-Path (Split-Path -Parent (Split-Path -Parent $runner)) 'BlogPreview\_tools\skill-yeongdo-work'
if (Test-Path $ysrc) {
  $ydst = Join-Path $skills 'sseudam-yeongdo-work'
  New-Item -ItemType Directory -Force $ydst | Out-Null
  Copy-Item (Join-Path $ysrc '*') $ydst -Recurse -Force
}

$tpl = Join-Path $skills 'bomding-blog-writer\references\templates'
New-Item -ItemType Directory -Force $tpl | Out-Null
Copy-Item (Join-Path $runner 'templates\*') $tpl -Force
Write-Host "✓ 위젯 틀 → $tpl"

if (Test-Path (Join-Path $bp '.git')) {
  Copy-Item (Join-Path $bp '_tools\hooks\pre-push') (Join-Path $bp '.git\hooks\pre-push') -Force
  git -C $bp config core.quotepath false
  Write-Host "✓ BlogPreview pre-push 훅 · core.quotepath=false"
} else { Write-Host "⚠ BlogPreview 가 없습니다: $bp — 먼저 clone 하세요" -ForegroundColor Yellow }

$gl = Join-Path $root '_glossary'
$al = Join-Path $gl '_aliases.json'
if (-not (Test-Path $al)) {
  New-Item -ItemType Directory -Force $gl | Out-Null
  [IO.File]::WriteAllText($al, "{`n  `"games`": []`n}`n", (New-Object System.Text.UTF8Encoding $false))
  $env:PYTHONIOENCODING = 'utf-8'
  py -3 (Join-Path $bp '_tools\glossary-enroll.py') --authors '봄딩,영도,김다몽' --apply | Select-Object -Last 1
  Write-Host "✓ 용어집 색인 생성 → $gl"
} else { Write-Host "✓ 용어집 색인 있음" }

$cfg = Join-Path $backend '.runner.config.json'
if (-not (Test-Path $cfg)) {
  Copy-Item (Join-Path $backend '.runner.config.example.json') $cfg
  Write-Host "⚠ $cfg 를 만들었습니다 — adminToken 을 VM 의 ADMIN_TOKEN 값으로 채우세요" -ForegroundColor Yellow
} else { Write-Host "✓ 러너 설정 있음" }
