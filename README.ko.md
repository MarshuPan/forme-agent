<p align="center">
  <img src="frontend/public/forme-logo.png" alt="forme" width="112" height="112">
</p>

<h1 align="center">forme</h1>

<p align="center"><strong>결정한 내용을 기억하고 남은 일을 챙기는 오픈 소스 개인 AI 에이전트</strong></p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <strong>한국어</strong>
</p>

<p align="center">
  <a href="#워크벤치-체험하기">워크벤치 체험하기</a> ·
  <a href="#cli-실행하기">CLI 실행하기</a> ·
  <a href="docs/README.md">문서</a> ·
  <a href="LICENSE">MIT 라이선스</a>
</p>

**forme**는 같은 목표와 관련된 프로젝트, 대화, 결정 사항을 한 작업 공간에 모아 둡니다. 봇에게 매주 할 일을 맡기고 보고서를 검토한 뒤, 다음 작업을 위해 무엇을 기억할지 직접 결정할 수 있습니다.

Rust 런타임, CLI, 웹 워크벤치는 소스에서 빌드해 실행할 수 있습니다. [운영체제별 설치 프로그램](docs/acceptance/installed-product-implementation-progress.md)은 현재 검증 중입니다.

## 워크벤치 체험하기

Git과 npm이 포함된 Node.js 22.12 이상이 필요합니다. 미리보기 화면은 중국어 간체로 표시되며 API 키가 필요 없습니다. 모델 응답과 도구 실행은 시뮬레이션입니다. 예제 데이터는 메모리에만 저장되며 서버를 다시 시작하면 초기화됩니다.

```sh
git clone https://github.com/MarshuPan/forme-agent.git
cd forme-agent
npm --prefix frontend ci
npm --prefix frontend run build
node frontend/prototypes/goal-workbench/preview-server.mjs
```

[127.0.0.1:4210](http://127.0.0.1:4210/) 또는 터미널에 표시된 주소를 여세요. 포트가 이미 사용 중이라면 서버를 시작하기 전에 환경 변수 `FORME_PREVIEW_PORT`를 `0`으로 설정하세요. 사용 가능한 포트가 자동으로 선택됩니다.

주간 칼럼의 소재를 검토한 보고서에서 기억해 둘 내용을 골라 보세요.

1. **自媒体工作室**(편집실) → **选题编辑**(기획 편집자) → **活动**(활동)을 엽니다.
2. **示例 · 本周选题的依据是否充分？** 항목을 펼칩니다. 세 가지 소재 중 하나는 아직 원출처를 확인하지 못했습니다. **摘录为候选**(후보로 발췌)을 누르고 **提交候选**(후보 제출)을 선택합니다.
3. **资料与记忆** → **记忆候选**에서 발췌문과 출처를 확인합니다. 검토 전까지는 기억 후보로 남습니다.

![봇 세 개와 프로젝트 두 개가 있는 편집실 예제. 오른쪽에는 기본 대화창이 열려 있습니다.](frontend/prototypes/goal-workbench/goal-1440-workspace.png)

## forme로 할 수 있는 일

- **[프로젝트와 봇](docs/acceptance/goal-workspaces.md) 관리하기.** 봇마다 역할, 결과물, 도구 사용 한도를 설정하세요. 봇에게 직접 일을 맡기거나 프로젝트에서 대화를 시작할 수 있습니다.
- **정기적으로 진행 상황 확인하기.** 일회성 또는 반복 검토를 예약하고, 회차별 보고서를 읽고, 남은 일정을 취소할 수 있습니다. 프로젝트 대기열에는 우선순위, 마감일, 동시에 진행할 수 있는 작업 수가 반영됩니다.
- **[문서와 스캔 파일](docs/acceptance/conversation-flow.md) 읽기.** 브라우저에서 PDF, DOCX, XLSX의 텍스트를 추출합니다. 이미지와 스캔한 PDF에서는 로컬 OCR로 영어와 중국어 간체를 인식할 수 있습니다. 발췌문만 공유하려면 전송 전에 원본을 첨부 목록에서 빼세요.
- **실행 중인 작업 조정하기.** 도구 출력을 실시간으로 보면서 지시를 추가하거나, 다음 메시지를 대기열에 넣거나, 실행을 중단할 수 있습니다. 작업 결과가 불분명하면 forme는 중복 실행을 막기 위해 확인될 때까지 기다립니다.
- **기억 검토하기.** 기억 후보의 근거를 살펴보고 잘못된 내용을 거부하거나 기존 기억을 철회할 수 있습니다. 사용자 선호도를 학습해도 권한은 늘어나지 않습니다.

**언제 알림을 받나요?** 약속한 날짜가 다가오거나, 작업 공간에 변화가 생기거나, 검사에 실패하면 forme가 [다음 행동을 제안](docs/architecture/02-proactive-cognitive-kernel.md)할 수 있습니다. 받은 편지함에서 제안과 승인 요청을 함께 확인할 수 있습니다.

워크벤치, CLI, 스케줄러는 하나의 [Rust 런타임](docs/architecture/09-v1-core-brain-runtime-closure-architecture.md)에서 한 사용자의 이벤트 기록을 공유합니다. 각 봇은 할당된 범위 내에서만 기억을 사용합니다. 승인은 특정 계획에만 적용되며, 실행 직전에 권한을 다시 확인합니다.

## CLI 실행하기

직접 모델을 연결하려면 Windows x64에 Python 3 런처(`py`), rustup, MinGW-w64를 설치하고 실행 경로를 설정하세요. 새로 복제한 저장소의 루트에서 PowerShell 7.1 이상을 엽니다. Chat Completions 호환 서비스의 기본 URL에서 끝의 `/chat/completions`를 빼고 입력하세요. 대화 내용은 모델 제공업체에 전송되며 요금이 발생할 수 있습니다.

```powershell
py -3 tools/build_resources.py check
cargo build --locked -p forme-cli --bin forme-cli

$env:FORME_OWNER_ID = 'demo-owner'
$env:FORME_MODEL_BASE_URL = Read-Host 'API 기본 URL (필요하면 /v1 포함)'
$env:FORME_MODEL_NAME = Read-Host '모델 ID'
$env:FORME_MODEL_API_KEY = Read-Host 'API key' -MaskInput
try {
    .\target\debug\forme-cli.exe --embedded --session weekly '인터뷰 기사를 발행하기 전에 확인할 사항 세 가지를 알려 줘.'
    .\target\debug\forme-cli.exe --embedded --session weekly '그중 무엇을 먼저 확인해야 할까? 이유도 알려 줘.'
} finally {
    Remove-Item Env:FORME_MODEL_API_KEY
}
```

두 명령은 같은 세션을 사용합니다. 임베디드 모드는 기본적으로 `.forme/`에 기록을 저장합니다. 이 디렉터리는 비공개로 유지하고, 실행 중인 서비스와는 별도의 데이터베이스를 사용하세요. 도구 사용, 여러 모델 설정, 백업 방법은 [모델과 데이터 관리 안내서](docs/runbooks/v1-core-brain-data-and-evidence.md)를 참고하세요.

## 문서와 기여 방법

[프로젝트 문서](docs/README.md)는 대부분 중국어 간체로 작성되어 있습니다. 먼저 [아키텍처 명세](docs/architecture/canonical-contract.md)와 [코드 품질 가이드](docs/engineering/code-quality.md)를 읽어 보세요. 풀 리퀘스트를 열기 전에 [저장소 지침](AGENTS.md)을 확인하세요.

[MIT 라이선스](LICENSE) · [제3자 고지 사항](NOTICE)
