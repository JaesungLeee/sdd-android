# CLI와 설정 파일

## 실행하는 방법

- 설치와 갱신은 npm 패키지로 실행한다: `npx sdd-android init`, `npx sdd-android@latest upgrade`.
- 그 밖의 명령은 저장소에 설치된 번들이 한다. `npx sdd-android status`처럼 불러도 패키지가 저장소의 번들에 넘기므로, 설치된 버전과 같은 판정을 받는다. 네트워크 없이 `sh .sdd-android/bin/sdd-android status`로 직접 불러도 된다. 설치가 실행 비트를 주지만 복제한 곳에서는 git 설정에 따라 없을 수 있으므로 `sh`를 붙이는 쪽이 어디서나 된다.
- 스킬은 `sh "$(git rev-parse --show-toplevel)/.sdd-android/bin/sdd-android"` 형태로 CLI를 부른다. 이 스크립트는 고치지 않는다.

## 명령

사람이 치는 명령은 다음과 같다.

| 명령 | 하는 일 |
|---|---|
| `init` | 설치. 터미널에서는 접두사와 가져올 기획서 출처를 묻고, 끝에서 구현 단계의 검사 명령(`impl setup`)도 이어서 묻는다. `--language ko`, `--prefix <접두사>`, `--proposal <출처>`(설치한 뒤 `doc import proposal`로 가져온다. 실패해도 설치는 끝나고 다시 칠 명령을 알린다), `--yes`(묻지 않고 기본값) |
| `upgrade` | 설치된 파일을 실행한 패키지의 버전으로 올린다 |
| `doc import proposal [출처] [--restart]` | 밖에서 만든 기획서를 URL이나 파일에서 가져온다. GitHub 화면 주소는 raw 주소로 바꾼다. URL은 `proposal.source`에 기록되어 다음부터 출처를 생략한다. `/proposal import <출처>`도 같은 일을 한다. [워크플로](workflow.md#기획서를-가져오기) |
| `status [feature]` | 문서의 상태, 체크리스트와 작업의 집계, 버전 체인 판정. feature의 구현 중과 구현 완료를 알린다 |
| `check` | 설치 점검과 문서의 형식·일관성 검사. 오류가 있으면 1로 끝나고, 경고만 있으면 0이다. CI에 둔다 |
| `figma show\|setup` | Figma 서버 설정과 읽기 도구의 권한 |
| `openapi list\|add\|remove` | OpenAPI 출처. `add <이름> --url <주소>`나 `--path <경로>`. [OpenAPI 대조](openapi.md) |
| `impl setup` | 구현 단계의 기계 검사 명령을 `config.yaml`의 `impl.checks`에 적는다. 터미널에서 인자 없이 실행하면 프로젝트에서 찾은 도구를 보여 주고 묻는다. `--build`, `--lint <명령\|none>`, `--test`, `--rules <명령\|none>`. [구현 단계](implementation.md#기계-검사) |

나머지는 스킬이 부른다. 직접 칠 일은 없지만 스킬의 보고에 이름이 나온다.

| 명령 | 부르는 스킬 | 하는 일 |
|---|---|---|
| `gate <단계>` | 단계 스킬의 본문 주입 | 그 단계에서 본 feature별 판정 |
| `doc new <단계> [feature]` | 단계 스킬 | 템플릿을 복사해 `draft`로 만든다 |
| `doc changes <단계> [feature]` | 단계 스킬 | 기록된 해시와 비교해 바뀐 곳 |
| `doc complete <단계> [feature]` | 단계 스킬 | 신규 문서의 완료 기록. `created`, `1.0.0` |
| `doc revise <단계> [feature] --grade …` | 단계 스킬 | 개정 기록. 인자의 항목이 CLI가 계산한 바뀐 곳과 다르면 거부한다 |
| `doc confirm <단계> [feature]` | 단계 스킬 | 영향 없음 확인. 기준 버전만 올린다 |
| `doc restore <단계> [feature] [--from <커밋>]` | 단계 스킬 | 병합 뒤 메타데이터와 해시를 `HEAD` 쪽으로 되돌린다 |
| `doc checklist <feature>` | spec | 체크리스트의 상태를 기록한다 |
| `hook write` | 스킬의 hook | 쓰려는 파일을 받아 막을지 답한다 |
| `impl check <feature> [작업] [--final]` | `verify-build` | 빌드, Lint, 규칙(`rules`가 있으면), 테스트를 CLI가 돌려 종료 코드로 적는다 |
| `impl try <feature> <작업> [--modules] [--only]` | `create-*`, `heal-*` | 고친 뒤의 자체 확인. `impl check`와 같은 명령을 돌리고 아무것도 기록하지 않는다 |
| `openapi operations`, `openapi show <오퍼레이션>…` | `blueprint` | OpenAPI 문서를 조회해 오퍼레이션 목록을 내거나 고른 것을 펼친다. [OpenAPI 대조](openapi.md#조회-명령) |
| `fix check <feature> <FIX-001> [--no-test <사유>]` | `fix` | 수정 단위가 작은 수정의 범위 안인지 계산한다. [워크플로](workflow.md#구현이-끝난-뒤의-수정) |
| `impl …` | `impl-orchestrator` | 구현 단계의 기록. [구현 단계](implementation.md) |

공통 옵션은 다음과 같다.

| 옵션 | 뜻 |
|---|---|
| `--json` | 기계가 읽는 출력. `init`에 주면 묻지 않는다 |
| `--acknowledged` | 확인 필요 판정을 사용자가 계속하기로 했다는 표시. 중단 판정에서는 이 옵션이 있어도 거부한다 |
| `--restart` | `doc import proposal`에서 체인을 새로 시작한다. 지금의 기획서를 잇지 않는 기획서나 작성 중인 기획서를 덮어쓰고, 모든 spec의 `based_on.proposal`을 비운다 |
| `--grade <등급>`, `--grade <항목=등급>` | 개정 등급. 기획서와 constitution은 항목마다(`--grade CLI-001=minor --grade '*'=patch`), 그 밖은 하나(`--grade minor`) |
| `--depends <ID,ID>` | spec이 의존하는 기획서 항목. 기획서 기준이 비어 있는 spec의 `doc confirm`에는 반드시 준다. 의존하는 항목이 없으면 `--depends ""` |
| `--root <경로>` | 저장소 루트를 지정한다. 없으면 환경 변수 `SDD_ANDROID_ROOT`를 보고, 그것도 없으면 저장소의 번들은 자기 위치에서, `npx`로 부른 CLI는 작업 디렉터리에서 위로 `.sdd-android/config.yaml`을 찾는다 |
| `--version`, `--help`(`-h`) | 버전, 명령 목록 |

## `.sdd-android/`의 파일

| 파일 | 커밋 | 손으로 고치는가 |
|---|---|---|
| `bin/sdd-android.mjs` | 한다 | 아니다. `upgrade`가 바꾼다 |
| `bin/sdd-android` | 한다 | 아니다. `node`를 찾아 번들을 실행하는 셸 스크립트 |
| `config.yaml` | 한다 | `docs_dir`는 된다. `language`와 `prefix`는 설치 뒤 바꿀 수 없다 |
| `config.local.yaml` | 안 한다 | `figma setup`이 쓴다. 손으로 고쳐도 된다 |
| `manifest.json` | 한다 | 아니다. 설치한 파일의 해시와 버전. `upgrade`와 `check`의 근거 |
| `templates/*.md` | 한다 | 된다. 고친 파일은 `upgrade`가 보존한다. 기획서의 템플릿은 `templates/project-proposal.md`다 |
| `hashes/` | 한다 | 아니다. 문서의 본문 해시. 기획서는 `hashes/project-proposal.md.hash`다 |
| `impl/{feature}/` | 안 한다 | 아니다. 구현 단계의 체크포인트, 기계 검사의 로그, 디자인 분석, 캡처 |
| `backup/{날짜}/` | 한다 | `init`에서 백업을 고른 경우에만 생긴다 |
| `.gitignore`, `.gitattributes` | 한다 | 아니다. `config.local.yaml`을 무시하고 실행 스크립트를 LF로 고정한다 |

`.claude/skills/{이름}/SKILL.md`는 커밋하며 고쳐도 된다. `check`가 "설치한 뒤 바뀐 파일"로 경고하고, `upgrade`가 보존한다.

### `config.yaml`

```yaml
language: ko          # 설치 언어. 1.0부터 en
agent: claude-code
docs_dir: docs        # 산출물의 자리
prefix: ""            # 스킬 이름 접두사
```

`openapi.sources`는 [OpenAPI 대조](openapi.md)에, `impl.checks`는 [구현 단계](implementation.md#기계-검사)에 있다.

```yaml
proposal:
  source: https://raw.githubusercontent.com/{조직}/{저장소}/main/proposal/project-proposal.md
```

`proposal.source`는 기획서를 가져오는 출처다. `doc import proposal`이 URL 출처로 가져올 때 적는다. 이 값이 있으면 기획서를 레포 안에서 쓰지 않는다. `doc new`, `doc complete`, `doc revise`, `doc restore`가 기획서에 대해 거부하고, 스킬의 hook이 기획서 쓰기를 막는다. 레포 안에서 다시 쓰려면 이 값을 지운다.

### `config.local.yaml`

```yaml
figma:
  server: desktop            # desktop | remote
  desktop_name: figma-desktop
  remote_name: figma
```

없으면 기본값으로 동작한다. [Figma 설정](figma.md)을 본다.

### `manifest.json`

```json
{
  "version": "0.5.0",
  "files": {
    ".claude/skills/spec/SKILL.md": { "sha256": "…" },
    ".sdd-android/templates/spec.md": { "sha256": "…" }
  }
}
```

날짜를 적지 않고 경로를 정렬해, 같은 설치면 같은 파일이 나온다.

## `check`가 보는 것

- 환경: Node.js 22 이상.
- 옛 이름: `docs/prd.md`, `.sdd-android/hashes/prd.md.hash`, spec의 `based_on.prd`가 남아 있으면 오류, `.claude/skills/<접두사->prd/`가 남아 있으면 경고. `npx sdd-android@latest upgrade`가 옮긴다. `status`와 `gate`도 맨 위에 같은 곳을 알린다.
- 설치: 설치 기록이 있는지, 기록된 파일이 모두 있는지(없으면 오류), 설치한 뒤 바뀌었는지(경고). 설치 기록이 없으면 아래의 Figma, OpenAPI, 구현 단계 점검은 하지 않는다.
- 문서: frontmatter 형식, `status`와 `version`, 개정 기록의 순서, 기준 버전이 상위의 개정 기록에 있는지, 의존 항목의 ID, 항목 ID의 중복, 미기록 변경, 해시 파일의 버전. 기획서 본문에 취소선이 있으면 경고.
- spec: 완료된 spec의 checklist가 `pass`이고 지금의 본문을 검증한 것인지.
- breakdown: 작업 줄의 형식, 작업마다 경로가 있는지, `until`이 가리키는 작업이 있고 테스트 작업이 그보다 앞에 있는지, 마지막 확인 줄의 상태.
- Figma: spec에 Figma 줄이 있는 feature가 있는데 개인 설정이 없으면 경고.
- OpenAPI: `openapi.sources`의 형식과 `path` 출처의 파일. 네트워크는 쓰지 않는다.
- 구현 단계: `impl.checks`의 형식. 없으면 경고. 명령은 돌리지 않는다.
- 기획서의 출처: `proposal.source`가 있으면 http(s) 주소인지. 형식만 보고 네트워크는 쓰지 않는다.
- constitution: 원칙의 검사 줄의 형식과, 도구 줄이 가리키는 규칙이 설정 파일에 켜져 있는지. 도구로 검사하는 원칙이 있는데 돌릴 명령이 없으면 경고.
