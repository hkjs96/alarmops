# PoC 계정 연결과 검증

서울 리전 기준. 계정 번호와 개발 DB 프로젝트 참조는 Git에서 제외한 `infra/scripts/rehearsal/accounts.local.json`에서 관리한다. 12월 21일 A·C 실환경과 GitHub 설정을 점검했다. [직접 할 일](POC-HUMAN.md)을 먼저 참고한다.

| 구분 | 역할과 근거 | 다음 작업 |
|---|---|---|
| A (dev) | 중앙 4개 스택 UPDATE_COMPLETE. preflight 읽기 역할 스택 CREATE_COMPLETE. | H3 쓰기 후 공통 정책과 B·C 개별 문장 모두 확인. #444 수정본으로 원격 검증하기 전 H4 보류. |
| rehearsal-b | 기존 권한 시험 계정. replica-check 통과, b8 시험 큐 정리 기록이 있다. | 권한 회귀 시험에 활용한다. 큐 삭제만으로 스택 삭제 여부는 알 수 없다. |
| rehearsal-c | 고객·리허설 CI 스택 CREATE_COMPLETE. 두 이벤트 규칙 활성, A 버스 대상 확인. | Reader는 중앙 Engine만 신뢰한다. H5 전에는 자동 등록이 실패할 수 있다. |
| rehearsal-d | 프로필 매핑만 확인했다. | 새 계정 설치 과정 자체를 시험할 때까지 보류한다. |

## 반복 점검

저장소 루트에서 `npm run poc:check`를 실행한다. Node 22, GitHub CLI 인증, AWS CLI의 dev·rehearsal-c 세션을 사용한다. 로컬 계정 표에 서울 프로젝트 참조를 devProjectRef로 지정한다. 계정 번호와 DB 비밀값은 출력하지 않는다. 실패가 하나라도 있으면 종료 코드 1이다. 이 검사는 구성과 전달 대상을 확인하며 실시간 이벤트 수신, 실발송, Vercel 내부 비밀값 일치까지 보증하지 않는다.

`npm run poc:test`는 오프라인 테스트다. `npm run poc:db`는 [직접 할 일](POC-HUMAN.md)의 설정용 명령이다. AWS 권한 시험은 infra/scripts/rehearsal, CI용 스택은 infra/rehearsal-ci, 자동 점검 도구는 tools/poc에 둔다. apps/console과 services의 실행 환경은 이 도구를 불러오지 않는다.

## 초기화 없이 C를 이어서 쓸 때

1. 콘솔에서 C의 기존 등록, 활성 상태, 연결된 고객사와 역할을 확인한다. 등록이 없다면 기존 스택과 발급 당시 연결 정보를 대조한 뒤 진행한다. ExternalId를 새로 발급하면 기존 신뢰 조건과 달라질 수 있다.
2. 기존 연결에서 Check connection을 실행한다. Reader와 설치 시 켠 AlarmWriter 결과를 본다. 역할 오류가 나면 신뢰 정책과 ExternalId를 확인한다. TagWriter와 Remediator는 이번 검증에 필요 없다.
3. 자동 등록 대상이면 중앙 함수가 버스 허용 정책을 갱신한다. A에서 실제 버스 정책의 C 계정 문장을 확인한다. 이미 있으면 수동 추가를 생략한다. 자동화 제외 대상이나 장애일 때만 GO-LIVE 7-4의 수동 절차를 쓴다.
4. 정책 반영 후 C의 전용 시험 리소스에서 Monitoring=off 태그 변경 이벤트를 새로 발생시킨다. 기존 운영 리소스의 감시 설정은 바꾸지 않는다. 콘솔에서 C의 EventForwarder가 EVENTS RECEIVED로 바뀌는지 확인한다. 과거 수신 이력이 있으면 이번 이벤트의 계정과 수신 시각까지 대조한다.
5. 여기까지가 계정 연결 검증이다. 알람 생성과 호출까지 검증하려면 별도 시험으로 진행한다. rehearsal-e2e의 실제 대상 계정과 큐, 수신자를 먼저 대조한다. 이 워크플로는 실제 알림을 보내고 개발 틱을 중지·재개하므로 단순 연결 확인용으로 실행하지 않는다.

## 반복 수작업을 줄이는 개발 순서

- 먼저 콘솔에 역할 확인, 실제 버스 정책 확인, 이번 시험 이벤트 수신 시각을 분리해 표시한다. 엔진 기록만으로 수동 등록 여부를 판정하지 않는다. 실패한 단계만 재시도한다.
- 신규 시험 계정은 기존 등록과 스택 조회 후 누락된 단계만 실행한다. 현재 install.sh는 AlarmWriter를 켜므로 읽기 전용 검증과 구분한다. 중앙 계정 차단과 대상 계정 ID 대조는 유지한다.
- 중앙 최초 구축, 권한 정책 변경 시 실측, 실고객 동의와 설치 승인, 실제 호출 시험을 계정 연결 절차에서 분리한다. 실고객은 GO-LIVE 7-1~7-3의 동의와 권한 선택을 따른다.

근거 문서는 [GO-LIVE](GO-LIVE.md), [권한 시험 안내](../infra/scripts/rehearsal/README.md), [버스 수동 복구 워크플로](../.github/workflows/bus-allowlist.yml)다.

## A·C와 개발 DB를 처음부터 다시 만드는 경우

2026-12-21 검토 기준. AWS 계정 자체는 유지하고 AlarmOps 전용 리소스와 개발 데이터만 교체한다고 가정한다. A는 개발과 중앙이 겹치므로 B·D 및 다른 고객 연결이 살아 있으면 먼저 영향 범위를 결정한다. 아래 해체와 재구축은 실행하지 않았다.

### 초기화 전에 막힌 부분

| 위치 | 확인 결과 | 조치 |
|---|---|---|
| 로컬 .env | DATABASE_URL과 DIRECT_URL이 이전 프로젝트를 참조할 수 있다 | 초기화 전 서울 개발 DB의 프로젝트 참조와 두 주소를 대조 |
| Supabase 서울 | ACTIVE_HEALTHY, public._prisma_migrations 목록상 12행. 저장소 최신 0012_bus_allowlist_state | 행 개수만으로 적용 성공을 판단하지 않는다. migrate status와 cron 실행 상태 확인 필요 |
| GitHub main | protected=false는 12/7 PoC 결정. central·production·dev는 main 한정, central-bus는 승인자 있음 | 파일럿 전 재검토 |
| GitHub preflight | main 제한과 PREFLIGHT_ROLE_ARN, SES_IDENTITY_ARN 적용. GitHub 실행에서 AWS·DB 통과 | central의 옛 변수 중복 검사 실패. 삭제 보류 |
| GitHub rehearsal | main 제한과 C 스택의 REHEARSAL_ROLE_ARN 적용 | dev의 REHEARSAL_CUSTOMER_ID는 DB 검증 후 자동 등록 |
| Vercel | 프로젝트명과 GitHub central 프로젝트명, dev 원본 주소를 대조 | D-68 중앙 함수의 실제 제거 성공 확인 후 가드 활성화 검토. 삭제 전 허용 목록 제거가 강제되는지 확인 |
| 배포 | 5d833bb에서 두 워크플로 gate 성공, 실제 console deploy와 central apply 생략. Vercel 최근 production READY는 a043531 | 변경 범위에 따른 생략일 수 있다. 재설정 후에는 수동 배포의 실제 job과 배포 SHA를 확인 |

GitHub central의 VERCEL_OIDC_PROVIDER_ARN, VERCEL_TEAM_SLUG, SES_IDENTITY_ARN, SES_FROM_ADDRESS, SSO_ALLOWED_DOMAINS가 변수와 시크릿에 중복 등록돼 있다. 워크플로별 참조 위치를 맞추고 중복 제거 전 소비자를 확인한다. 값 일치는 검증하지 않았다. Vercel Root Directory, Git 자동 배포 비활성 여부, GitHub 시크릿의 프로젝트 ID 및 실제 DB 대상도 미확인이다. [Vercel 설정](SETUP-VERCEL.md)의 예시 이름 alarmops-console을 그대로 쓰면 현행 alarmops와 달라진다.

### 해체 순서

1. A·C의 스택과 출력, 실제 버스 정책, 연결 목록, C의 관리 알람 및 큐, DB 복원점과 복원 가능 여부를 기록한다. 공유 OIDC·알림·버킷은 별도 분류한다. 배포와 새 시험, 호출 및 예약 실행을 중지한다. 정리에 필요한 콘솔과 중앙 역할은 유지한다.
2. C에서 AlarmOps 소유를 확인한 알람과 시험 큐를 정리한다. C 로컬 로그에는 preflight와 install만 있다. cleanup.sh는 run-id 로그가 없으면 큐와 알람을 건너뛰며 --stack은 별도로 처리한다. 정리 완료를 확인하기 전 스택 삭제를 피한다. 고객사 Suspend는 다른 계정에도 영향을 줄 수 있다.
3. A에서 C 허용 정책 제거를 확인하고 C 연결 스택을 삭제한다. 잔여 규칙과 역할을 확인한다. 중앙 서비스의 DB 접근을 멈춘 뒤 A의 종속 스택부터 내리고 bootstrap을 마지막에 처리한다. 삭제 전 실제 스택의 import/export와 보존 정책을 확인한다.
4. central-bootstrap.yaml의 Retain 대상은 GitHubOidcProvider, VercelOidcProvider, SamArtifactBucket, BusAllowlistRole, BusAllowlistLogGroup, CentralRole, RemediatorCallerRole, VercelConsoleRole이다. 실제 생성 여부와 소유자를 확인하고 재사용 또는 가져오기를 결정한다. 기존 역할과 새 역할의 이름이 같아도 신뢰 관계를 다시 확인한다.
5. 복구 가능한 개발 DB를 유지한 채 빈 서울 DB에서 재현하는 방식을 권장한다. 기존 DB를 비울 경우 대상 프로젝트를 독립적으로 대조하고 복원 검증 후 진행한다. 데모 데이터 삭제는 전체 초기화와 범위가 다르다.

### 재구축과 합격 기준

1. DB의 Data API 설정, 로컬 두 URL, GitHub dev의 DEV_DATABASE_URL·DEV_DIRECT_URL을 맞춘다. dev-db로 마이그레이션과 roles.sql을 적용한다. 새 로그인 역할은 비밀번호가 없으므로 별도 설정한다. CONSOLE_ORIGIN이 있으면 tick 등록도 시도하므로 발송과 예약 실행 재개 시점을 통제한다.
2. A의 bootstrap, 버스, 중앙 앱 순으로 의존성을 확인한다. GitHub central·central-bus 역할 ARN, 버킷, OIDC, 알림 대상과 AWS의 Engine·Ingest·Monitor DB 비밀값을 갱신한다. 실제 apply 성공과 출력값을 확인한다.
3. Vercel production의 DATABASE_URL, AWS_ROLE_ARN, CENTRAL_ROLE_ARN, CENTRAL_EVENT_BUS_ARN, ALARM_COMMANDS_QUEUE_URL, ALARM_COMMANDS_EXPECTED_ACCOUNT, SLACK_BOT_TOKEN_SECRET_ARN을 새 출력과 대조한다. TICK_SECRET과 DB 호출 측, CONSOLE_ORIGIN과 Google 로그인 콜백을 맞춘 뒤 재배포한다. 로그인, 초기 관리자, 1분 tick 성공 및 중복 실행 부재를 확인한다.
4. 새 DB에서 C를 한 번 등록하고 새 ExternalId로 스택을 설치한다. 과거 로그의 설치 직후 연결 안내는 현재 install.sh와 다르다. 권한 회귀 시험에서는 연결 전에 verify.sh (가) 미허용 차단을 먼저 검증한다. 일반 연결 시험은 이 단계를 생략하고 연결한다.
5. C 역할 성공, A 정책 반영, 신규 이벤트 수신, 시험 알람 생성, 인시던트 생성·해결, 잔여 시험 리소스 없음을 각각 기록한다. 실제 호출과 감시자 시험은 수신자 및 dev tick 영향 확인 후 별도 실행한다. 같은 계정 재연결 시 중복 정책과 알람이 생기지 않는지도 본다.

### 디렉터리와 하네스

- Git worktree는 alarmops 하나다. .claude/settings.json의 guard 경로가 존재하고 tools/claude-next의 agents·hooks·tools 10개는 줄바꿈 정규화 후 .claude와 동일하다. 재복사할 필요가 없다. 실제 Claude 세션 훅 실행 여부는 별도다.
- infra/scripts/rehearsal/common.sh의 상위 3단계 경로가 저장소 루트다. 고객 템플릿, 계정 표, rehearsal-logs 위치가 맞는다. 중앙과 dev는 대상에서 차단된다. infra/rehearsal-ci는 GitHub 시험용이며 로컬 하네스와 별개다.
- Windows에서는 가짜 AWS 테스트 실행 시 Git Bash 경로와 UTF-8을 명시하고 PATH를 제한했다. test_rehearsal_account_id_guard.py 4개가 통과했다. 전체 하네스 테스트 결과와는 구분한다.
