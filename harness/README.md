# Claude 개발 하네스

이 디렉터리에서 에이전트, 훅, 스킬, 도구, 워크플로를 관리한다. 앱 빌드나 AWS 리허설에는 포함하지 않는다.

| 편집할 원본 | 역할 |
|---|---|
| agents/ | 역할별 에이전트 8개. verifier 포함 |
| hooks/ | 도구 호출 보호와 읽기 전용 명령 검사 |
| skills/ | persona-check와 spec-check |
| tools/ | 변형 검사 도구 |
| workflows/ | dev-process 개발 단계 |
| setup/, test/ | 적용 전 점검과 회귀 테스트 |

## 새 체크아웃

설치 없이 기존처럼 Claude Code를 시작한다. Claude가 읽는 실행본은 프로젝트 루트의 .claude에 커밋되어 있다. settings.json, 개인 설정, worktrees는 적용 목록에서 제외한다. 실행 중인 훅은 이 디렉터리에서 코드를 불러오지 않는다.

## 변경 절차

1. 루트에서 `node harness/setup/check.mjs`로 원본과 실행본 14개를 비교한다. 줄바꿈 차이는 무시한다.
2. 원본을 수정하고 `git diff -- harness`로 확인한다. 새 구성 요소를 등록하려면 apply.sh 허용 목록과 실행본도 같은 PR에 추가한다. 기존에 없는 경로는 자동 생성하지 않는다.
3. 검토한 변경만 사람이 Claude 세션 밖에서 `bash harness/apply.sh`로 반영한다. 기존 `bash tools/claude-next/apply.sh`도 동일하다. 로컬에서 별도로 수정한 실행본, 링크 또는 누락된 경로가 있으면 먼저 확인한다. 자동 삭제나 전체 디렉터리 덮어쓰기는 하지 않는다.
4. `git diff -- .claude harness`를 검토하고 원본과 실행본을 같이 커밋한다. Linux에서는 `node --test harness/test/*.test.mjs`를 실행한다. Windows에서는 `bash harness/apply.sh --check`로 일치 여부를 확인하고 Linux CI 결과도 확인한다.

기존 CI는 tools/claude-next/test의 호환 진입점을 통해 같은 테스트를 실행한다. GitHub Actions 실행 방식과 앱의 package.json은 바꾸지 않는다.
