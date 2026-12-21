# AWS 리허설 하네스

시험 계정에서 연결과 권한을 검증하는 코드다. 앱 빌드나 고객 스택의 배포 대상에 포함하지 않는다.

| 경로 | 역할 |
|---|---|
| [rehearsal](rehearsal/) | 사전 점검, 설치, 검증, 권한 실측, 정리의 실제 구현과 공통 계정 보호 로직 |
| [기존 실행 경로](../scripts/rehearsal/README.md) | 이전 명령, 인자, 표준 입력과 종료 상태를 유지하는 Bash 진입점 |
| [테스트](../test/) | 가짜 AWS를 이용해 기존 진입점과 새 구현을 검증 |
| [리허설 CI 스택](../rehearsal-ci/) | GitHub 실행 전용 역할과 시험 큐 정의 |

새 구현은 저장소 루트에서 `bash infra/harness/rehearsal/preflight.sh --profile rehearsal-c`처럼 호출한다. 기존 명령도 같은 구현을 실행하므로 두 경로 중 하나만 사용한다. 설치와 정리는 실제 계정을 변경한다. 실행 순서와 승인 조건은 기존 실행 경로의 안내를 따른다.

로컬 계정 표는 Git에서 제외된 기존 `infra/scripts/rehearsal/accounts.local.json` 한 곳에만 둔다. 여기에 복사하지 않는다. 기존 환경변수 재정의, 저장소 루트의 rehearsal-logs와 고객 템플릿 경로는 유지한다.

Claude가 읽는 에이전트와 훅은 루트의 .claude에 둔다. 앱과 서비스는 이 하네스를 가져오지 않는다.
