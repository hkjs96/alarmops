# infra/aws — 중앙 계정 인프라

중앙 계정을 다른 AWS 계정으로 옮길 때는 [MIGRATE-CENTRAL.md](MIGRATE-CENTRAL.md)를 본다(D-58).

배포는 사람이 시작하는 GitHub Actions(OIDC)로만 한다. 에이전트는 배포 명령을 실행하지 않는다. 이 폴더의 템플릿은 `cfn-lint`와 `infra/test`(구조 테스트)로 오프라인 검증한다.

## 중앙 이벤트 버스와 허용 목록 (B1, D-07, D-43, D-68)

`central-bus.yaml`: 이벤트 버스 `alarmops-central`만 만든다. 허용 목록은 이 스택에 없다. 허용한 계정 하나가 버스 리소스 정책의 문장 하나 `acct-<12자리>`이고, 스택 밖에서 관리한다(스택을 갱신해도 CloudFormation은 자기 문장 `AllowListedCustomerAccounts`만 지운다). 고객 연결 스택의 `CentralEventBusArn` 파라미터에는 이 스택의 출력 `CentralBusArn`을 준다.

### 목록을 어디에 두는가 — 결정(D-68): 버스 정책 문장, 쓰는 곳은 전용 함수 하나(비상은 워크플로)

- 정상 경로: 콘솔 백엔드가 "연결 확인"에서 고객 Reader 역할을 ExternalId로 맡을 수 있음을 확인한 뒤 전용 함수 `<ResourcePrefix>-bus-allowlist`(`central-bootstrap.yaml`, 전용 역할 `AlarmOpsBusAllowlist`)를 호출한다. 함수는 그 계정의 문장 하나만 쓰고 정책의 다른 문장은 바꾸지 않는다. 계약은 `docs/API-CONTRACT.md` "중앙 버스 허용 목록 함수" 절.
- 함수가 맡을 수 있는 고객 역할은 `AlarmOps-Reader`뿐이고, 고객 스택의 Reader 신뢰에 이 전용 역할이 들어 있어야 한다(고객 스택 갱신 필요, `docs/GO-LIVE.md` 7-3).
- 함수와 그 역할·로그 그룹은 배포 역할이 바꿀 수 없다(`DenyBusAllowlistAnchor`, `deploy-role-policy.md` 3b·3-3). 갱신은 사람이 `alarmops-central-bootstrap` 스택으로 한다. #135 PR-2b 병합 뒤 이 스택 템플릿은 중앙 역할 3개를 import용으로 갖고 있어 IMPORT H2 전 계정의 갱신은 `AlreadyExists`로 실패한다(IMPORT H2는 `docs/GO-LIVE.md` 4-1 H0 9번). IMPORT H2 뒤 갱신은 GO-LIVE 4-1 10번의 변경 세트 절차로 한다.
- 비상 경로: `.github/workflows/bus-allowlist.yml`을 사람이 실행한다. `add`/`remove`는 한 계정의 문장 하나를 읽기·수정·쓰기로 바꾸고(`.github/scripts/bus-policy.mjs`, 멱등), `migrate`는 옛 스택 파라미터 `AllowedAccountIds`의 계정을 `acct-*` 문장으로 한 번에 옮긴다. 끝나면 `describe-event-bus`로 확인한다. 스택 `update-stack`은 쓰지 않는다.
- 버스 정책 크기 한도 때문에 계정이 약 25~30곳을 넘으면 `PUT_FAILED`가 날 수 있다(실측 전). 고객 20곳 전에 다시 본다.

### 연결 때 (add)

고객이 스택을 설치한 **뒤**, 콘솔의 연결 확인이 성공하면 함수가 계정을 허용한다. 설치부터 연결 확인 성공까지는 이벤트가 버스에서 거절되고 고객 쪽 규칙은 재시도하다 버린다. 평소 알람 상태 변화는 허용 뒤 다음 변화부터 들어오므로 설치 직후 알람 상태를 한 번 바꿔 수신을 확인한다(GO-LIVE 7-4). 함수가 막히면 사람이 `bus-allowlist`를 `action=add`로 실행한다.

### 해지 때 (remove, D-43 단계 `BUS_ALLOWLIST_REMOVED`)

1. 콘솔에서 고객이 `TERMINATED`가 되고 `ALARMS_DELETED`, `CUSTOMER_STACK_REMOVED`, `ACCOUNTS_DISABLED`가 끝난다.
2. ④ `ACCOUNTS_DISABLED` 완료 표시로 계정이 비활성이 되면, 엔진의 다음 정리(sweep)가 함수로 문장을 뺀다(재확인 없음). 그 고객의 계정이 모두 빠지면 엔진이 `BUS_ALLOWLIST_REMOVED`를 자동으로 완료로 바꾼다(#328). 함수가 막히거나 일부가 실패하면(⑤ 설명에 `BUS_REMOVE_FAILED`) 사람이 Actions에서 `bus-allowlist`를 실행한다. `action=remove`, `account_id`(계정마다 한 번), `reference`=offboardingId, `confirm`=계정 ID 다시 입력. `central-bus` 환경의 승인자가 승인해야 돈다.
3. 성공하면(정책에서 계정이 사라진 것을 확인. 옛 CloudFormation 문장에 남아 있으면 실패) 사람이 콘솔 체크리스트의 `BUS_ALLOWLIST_REMOVED`를 완료로 표시한다(수동 경로일 때만. 자동 경로는 엔진이 표시한다).
4. 그 뒤에도 해당 계정에서 이벤트가 오면 목록에서 빠진 것이므로 버스가 거절한다(백엔드에는 닿지 않음). 이미 허용된 상태에서 온 이벤트는 D-43대로 "정리 필요"로 처리된다.

필요한 GitHub 설정(사람이 한 번): `central-bus` 환경(브랜치 `main`만, 필수 승인자 본인, Prevent self-review 끔), 그 환경의 변수 `CENTRAL_BUS_DEPLOY_ROLE_ARN`(OIDC로 맡는 별도 역할 `AlarmOpsDeployBus`; `central` 배포 역할과 다르다). 스택 이름은 `alarmops-central-bus`로 가정한다. 버스 이름은 스택 출력 `BusName`에서 읽는다(하드코딩 없음; 출력이 없는 옛 스택이면 워크플로가 멈추므로 먼저 현재 템플릿으로 갱신).

OIDC 신뢰 정책(AWS 쪽 역할): `token.actions.githubusercontent.com:aud = sts.amazonaws.com`, `token.actions.githubusercontent.com:sub = repo:<GITHUB_REPO_SUBJECT>:environment:central-bus`(`<GITHUB_REPO_SUBJECT>`는 불변 ID 형식 `owner@ID/repo@ID`, `deploy-role-policy.md` 1절) (와일드카드 금지). 워크플로 작업에는 `if: github.ref == 'refs/heads/main'`이 있다. 워크플로의 `uses:`는 deploy-central과 같은 전체 커밋 SHA로 고정돼 있다.

### 정책 조건과 ingest 규칙

버스 정책은 `events:source`가 `aws.*`이고 `events:detail-type`이 `CloudWatch Alarm State Change` 또는 `AWS API Call via CloudTrail`인 호출만 허용한다. 고객 계정은 이 정책을 통과해도 `detail` 안의 내용을 마음대로 쓸 수 있다. **ingest는 이벤트 최상위 `account` 필드(EventBridge가 호출자 기준으로 채움)만 믿고**, `detail` 안의 계정 ID나 알람 ARN의 계정은 최상위 `account`와 같을 때만 쓴다.

## 중앙 배포 묶음 `central.yaml` (SAM, #47, D-48, D-49)

순서: (1) `central-bus.yaml`(버스, 스택 `alarmops-central-bus`) → (2) `central.yaml`(스택 `alarmops-central`, 워크플로 `deploy-central`). `central.yaml`은 버스를 이름(`CentralBusName`)으로 참조하므로 버스가 먼저 있어야 한다. 옛 `alarm-commands-queue.yaml`은 `central.yaml`로 합치고 삭제했다(큐 정책이 역할·규칙 ARN을 서로 참조해서 스택을 나누면 순환한다). 아직 배포된 적이 없다는 전제이며, 이미 배포했다면 큐 이름 `alarmops-alarm-commands`가 충돌하니 먼저 알린다.

| 구성 | 내용 |
|---|---|
| 수집 Lambda 3개 | `ingest-webhook`(HTTP API `POST /ingest/v1/{source}`, 속도 제한, 접근 로그 없음: 토큰이 쿼리에 올 수 있다), `ingest-eventbridge`(중앙 버스 규칙: `aws.cloudwatch`의 알람 상태·구성 변경), `alert-consumer`(`alert-events` 소비, 부분 실패 보고). 각 함수 권한은 `alert-events` SendMessage + 수집 DB 비밀 읽기뿐 |
| 큐 | `alarmops-alert-events`(+DLQ), `alarmops-alarm-commands`(+DLQ). 표준·SSE·`maxReceiveCount` 5, DLQ 비어 있지 않음 알람(`AlarmTopicArn` 선택), `aws:SecureTransport` Deny. 가시성: 명령 큐 720초(엔진 제한 시간 최대 120초의 6배), 이벤트 큐 180초(소비자 30초의 6배) |
| 알람 엔진 | Python 3.12, `alarm-commands` 소비(`ReportBatchItemFailures`), 예약 동시성 + 이벤트 소스 `MaximumConcurrency`(파라미터, 기본 10 / 5) |
| 중앙 역할 `AlarmOpsCentral-Engine` | 고객 스택 `CentralRoleArn`이 가리키는 역할이자 **엔진 Lambda 실행 역할**(결정: 하나로 합침. 고객이 신뢰하는 신원이 곧 DB 비밀과 큐를 가진 코드이고, 현재 `StsSessionFactory`가 Lambda 자격증명으로 바로 `AssumeRole` 한다). `sts:AssumeRole`은 `arn:aws:iam::*:role/AlarmOps-*`만, 호출에 `sts:ExternalId`가 없으면 거부(`Null sts:ExternalId = false`, 값 검사는 고객 쪽). `AlarmOps-Remediator`는 명시적 Deny(가드레일일 뿐이고, Slack 승인 자체는 백엔드 코드가 강제한다). 그 밖: 명령 큐 Receive/Delete, 엔진 DB 비밀 읽기, 자기 로그 그룹. 세 중앙 역할(Engine·RemediatorCaller·VercelConsole)의 같은 정의가 `central-bootstrap.yaml`에도 import용으로 있다(#135 PR-2b). 이동은 PR-3(central에서 제거)과 IMPORT H2로 끝나며, 그때까지 두 정의는 `test_central_bootstrap_import_roles.py`가 같음을 확인한다. **(#135 PR-3 뒤 이 역할과 아래 두 역할의 정의는 `central-bootstrap.yaml`에 있고 `central.yaml`은 이름으로만 가리킨다. 기존 계정은 IMPORT H2 전까지 어느 스택에도 없다. `docs/GO-LIVE.md` 4-1 H0 9번)** |
| `AlarmOpsCentral-RemediatorCaller` | 고객 스택 `RemediatorCallerRoleArn`. 중앙 역할만 맡을 수 있고 고객 `AlarmOps-Remediator` 맡기만 허용(ExternalId 필수, 값은 고객 쪽이 검사). 중앙 역할의 `AssumeRemediatorCaller` 권한과 엔진 환경 변수 `REMEDIATOR_CALLER_ROLE_ARN`은 `RemediationExecution=true`일 때만 생긴다(기본 false를 IAM이 강제, D-15). 큐·비밀·조회 권한 없음. **엔진이 `EXECUTE_REMEDIATION` 때 중앙 역할 → 이 역할 → 고객 역할 두 단계로 맡도록 backend 변경 필요**(환경 변수 `REMEDIATOR_CALLER_ROLE_ARN`). 그때까지 `RemediationExecution=false` **(#135 PR-3 뒤 정의는 `central-bootstrap.yaml`에 있고, 기존 계정은 IMPORT H2 전까지 어느 스택에도 없다. `docs/GO-LIVE.md` 4-1 H0 9번)** |
| 감시자 Lambda 실행 역할 (SAM 생성, D-44·D-66) | 감시자 함수(`alarmops-monitor-watcher`)는 다른 SAM 함수처럼 SAM이 만드는 역할(`alarmops-central-…FunctionRole-…`, Globals 권한 경계 적용, 기존 `iam:PassRole` 패턴에 맞음)을 쓴다. 전용 `AlarmOpsCentral-*` 역할은 두지 않아 배포 역할·부트스트랩 변경이 없다. CentralRole은 쓰지 않는다. 권한(`Policies`): `MonitorDbSecret`과 `SlackBotTokenSecret` 두 ARN의 `secretsmanager:GetSecretValue`(와일드카드 없음), `SesIdentityArn`이 있을 때만 그 신원·`SesFromAddress` 조건의 `ses:SendEmail`. 환경변수 `SSO_ALLOWED_DOMAINS`는 파라미터 `SsoAllowedDomains`(기본 빈 값, 쉼표 구분 도메인, 콘솔과 같은 이름, 같은 쉼표 구분 형식이지만 공백은 허용하지 않아 콘솔보다 엄격하다)에서 오며 요약 이메일 사본 수신자를 그 도메인으로 제한한다. 비면 사본이 나가지 않는다(fail-closed). 로그는 SAM 기본 실행 정책이 주고 경계가 `/aws/lambda/alarmops-*`로 줄인다. 호출은 EventBridge 기본 버스 규칙 `alarmops-sync-monitor-watcher`(`rate(1 minute)`; 기본 버스 규칙은 배포 역할이 `rule/alarmops-sync-*`에만 만들 수 있어 이 이름을 쓴다)이고 호출 권한은 그 규칙 ARN으로만 준다. `ReservedConcurrentExecutions: 1`, 타임아웃 45초. Lambda 비동기 기본 재시도(최대 2회)를 그대로 둔다: 배포 역할에 `lambda:*FunctionEventInvokeConfig`가 없고 넓히지 않았다. 확실한 실패는 선점이 되돌려져 재시도가 다시 보내고, 선점이 남은 경우 재시도는 아무것도 하지 않으며, 동시성 1이 겹침을 막는다. 오류 경보 `alarmops-monitor-watcher-errors`(1분 주기 5개 중 1개, 결측 정상)는 `AlarmTopicArn`이 있을 때만 생기며, 이 토픽은 Slack·SES가 아닌 **이메일 구독**이어야 한다(감시자가 그 경로를 보내는 주체이므로). `SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`가 비면 감시자가 매분 오류로 끝난다(Slack 알림도 안 나감) 수용 위험: SAM 기본 실행 정책 때문에 로그 쓰기 범위가 자기 로그 그룹이 아니라 경계가 허용하는 `/aws/lambda/alarmops-*` 전체다(수집 함수들과 같은 수준, #255 결정). |
| 수집 거절 경보 `alarmops-ingest-account-unmapped` (D-71, #408) | `central.yaml`의 CloudWatch 경보(`deploy-central`이 배포, 새 권한 없음: 배포 역할의 `alarm:alarmops-*` PutMetricAlarm). 지표는 수집 Lambda가 EMF로 남기는 `AlarmOps/Ingest` `IngestAccountRejected`이고 차원은 `source=CLOUDWATCH`·`reason=account_unmapped` 둘 다 지정한다. 5분 합계 1 이상이 4개 중 3개이면 울린다(새 계정의 5분 "계정 없음" 캐시 거절은 최대 연속 2개 구간이라 이것만으로는 울리지 않는다. 감지는 약 15분 이상 걸린다). 결측은 정상. 알림은 `AlarmTopicArn`이 있을 때만. `account_disabled`·`account_purged`는 해지 뒤 예상되는 거절이라 경보가 없다(콘솔 IngestRejection으로 본다). 실제로 울리는지는 리허설 R2-9(#292)에서 확인한다 |
| Vercel 역할 `AlarmOpsCentral-VercelConsole` (D-49) | 신뢰: 공급자 `oidc.vercel.com`(Global 발급자) 또는 `oidc.vercel.com/<팀>`(Team 발급자). 조건 키 접두사는 `VercelOidcProviderArn`에서 계산한다(`oidc.vercel.com:aud`·`:sub` 또는 `oidc.vercel.com/<팀>:aud`·`:sub`). `aud = https://vercel.com/<팀>`, `sub = owner:<팀>:project:<프로젝트>:environment:production`, 모두 정확히 일치(와일드카드 없음). 권한: `alarm-commands`의 `sqs:SendMessage`와 Slack 봇 토큰 비밀(`SlackBotTokenSecret`) 하나의 `secretsmanager:GetSecretValue`(D-66 보충, 와일드카드 없음). `SesIdentityArn`(검증된 SES 신원)과 `SesFromAddress`를 주면 그 신원·그 From 주소로만 `ses:SendEmail`이 추가된다(D-52, 기본 꺼짐) **(#135 PR-3 뒤 정의는 `central-bootstrap.yaml`에 있고, 기존 계정은 IMPORT H2 전까지 어느 스택에도 없다. `docs/GO-LIVE.md` 4-1 H0 9번)** |
| DB 비밀 3개 | `EngineDbSecret`, `IngestDbSecret`, `MonitorDbSecret`(Secrets Manager, 이름은 파라미터 `EngineDbSecretName`·`IngestDbSecretName`·`MonitorDbSecretName`, `MonitorDbSecretName`은 `alarmops/central/` 아래만 허용, D-56 보충). 템플릿에는 값이 없고 사람이 넣는다. 엔진·수집·감시자가 서로 다른 DB 사용자를 쓴다(B10) |
| Slack 봇 토큰 비밀 | `SlackBotTokenSecret`(이름 고정 `alarmops/central/slack-bot-token`). 값 없이 생성하고 사람이 넣는다(GO-LIVE 5-2). 읽는 쪽은 Vercel 역할(D-66 보충)과 감시자 |

중앙 쪽 역할 이름은 모두 `AlarmOpsCentral-` 접두사다. 중앙 역할이 맡을 수 있는 `AlarmOps-*`에 중앙 계정 자신의 역할이 걸리지 않게 하기 위해서다.

### 버스 규칙 → `alarm-commands` (CloudTrail 태그 이벤트)

규칙 `alarmops-tag-events-to-commands`(중앙 버스): 패턴 `source` 접두사 `aws.` + `detail-type` `AWS API Call via CloudTrail` + `detail.eventSource` 접미사 `.amazonaws.com` + `detail.eventName`은 엔진 `TAG_EVENTS` 12개(고객 `TagChangeRule`과 같은 목록) + `detail.errorCode` 없음(실패한 호출은 태그를 바꾸지 않았다). 대상은 `alarm-commands`, 규칙 DLQ `alarmops-tag-events-rule-dlq`(재시도 10회·1시간). 이벤트가 어느 고객 계정에서 왔는지는 봉투 최상위 `account`만 믿는다(엔진 `events.py`). 큐 정책(보안 검토 반영):

- Allow `events.amazonaws.com` `sqs:SendMessage`, 조건은 `ArnEquals aws:SourceArn` = **이 규칙의 ARN** 하나. 어떤 Allow에도 `Principal "*"`나 `aws:SourceAccount`만 거는 조건은 없다.
- `DenySendFromOthers`: `ArnNotEquals aws:PrincipalArn` = Vercel 역할 **그리고** `ArnNotEquals aws:SourceArn` = 규칙 ARN(한 `Condition` 안의 두 키는 AND). 보낼 수 있는 쪽은 Vercel 역할과 그 규칙뿐이다.
- 수신·삭제는 중앙 역할만(그 밖은 Deny). DLQ도 같다: `alarm-commands` DLQ는 중앙 역할과 선택 파라미터 `DlqOpsRoleArn`(break-glass 운영 역할)만 읽는다. 이 Deny는 `StartMessageMoveTask`(재처리)도 막으므로, DLQ를 되돌리려면 `DlqOpsRoleArn`을 정해 스택을 갱신하고(승인 필요) 그 역할로 하고 끝나면 비운다. 세 DLQ 모두 `aws:SecureTransport` Deny.
- `alert-events`: 송신은 웹훅·EventBridge·소비자 함수 역할 셋만, 수신은 소비자 역할만(그 밖은 Deny). SAM이 만드는 SQS 이벤트 소스 권한은 큐 하나로 한정된다.
- 규칙 DLQ 정책도 같은 규칙 ARN 하나에만 `SendMessage`를 허용한다.

### 코드 위치(`deploy-central`의 `plan` 작업이 빌드한다)

| `CodeUri` (템플릿 기준) | 내용 |
|---|---|
| `../../services/ingest/dist/webhook/` | `index.mjs`가 `handler`를 내보냄(`makeWebhookHandler`를 저장소·SQS에 연결) |
| `../../services/ingest/dist/eventbridge/` | `index.mjs` `handler`(`makeEventBridgeHandler`) |
| `../../services/ingest/dist/consumer/` | `index.mjs` `handler`(`makeConsumerHandler`) |
| `../../services/alarm-engine/build/` | `alarm_engine/` 패키지와 의존성(psycopg 포함)을 최상위에. 핸들러 `alarm_engine.handler.lambda_handler` |

환경 변수(엔진도 수집 Lambda도 `DATABASE_URL_SECRET_ARN`을 읽는다. Lambda는 평문 `DATABASE_URL`이 있으면 시작을 거부하고, 비밀의 연결 문자열은 `sslmode=require`(또는 `verify-ca`·`verify-full`)여야 한다): DB에 접속하는 모든 Lambda는 `DATABASE_URL_SECRET_ARN`(Secrets Manager ARN, 값은 콜드 스타트에 읽는다. 연결 문자열을 Lambda 환경 변수에 두지 않는다), 수집은 `ALERT_EVENTS_QUEUE_URL`, 엔진은 `ALARMOPS_REMEDIATION_EXECUTION`, `REMEDIATOR_CALLER_ROLE_ARN`.

### 실행과 사람이 하는 일

- 워크플로 `.github/workflows/deploy-central.yml`: `main` 병합 후 `ci`가 성공하면 자동 배포(`workflow_run`, 이 저장소의 push만, 그 `head_sha`를 checkout, `infra/aws/`·`services/`·`packages/core/`·`packages/api/`·`packages/store-sql/`·`package*.json`·워크플로 파일·`bundle_manifest.py`·`check_trust_principals.py`·`config/`·`.github/scripts/`의 `central-params.mjs`·`config-schema.mjs`·`check-config.mjs`가 바뀐 커밋만; 변경 없는 변경 세트는 성공으로 끝남), 수동 실행(`workflow_dispatch`)도 가능, `main`에서만, 앞단에 환경·비밀 없는 `gate` 작업이 경로를 판단한다. 필수 승인자 제거는 사람이 GitHub 설정에서 한다(환경 이름 `central`은 OIDC `sub`에 들어 있어 바꾸지 않는다). 워크플로 권한 `contents: read`. **작업 4개**: `build`(환경·`id-token` 없음: `npm ci --ignore-scripts` → 수집·감시자 번들 빌드(`npm run build:lambda -w @alarmops/ingest`·`-w @alarmops/monitor`, `prisma generate`는 번들이 @prisma/client를 쓰지 않아 불필요) → 엔진 빌드(`npm run build:engine-lambda`, arm64, 인터넷 필요), 번들 직후 파일별 sha256 매니페스트, 번들+매니페스트를 아티팩트 `central-code`로 올리고 체크섬을 작업 출력으로), `checks`(`id-token` 없음: 해시 고정 `infra/requirements-ci.txt`로 cfn-lint 설치 `--require-hashes`, cfn-lint, 구조 테스트), `plan`(환경 `central`, `id-token: write`, **npm·pip 없음**: 아티팩트를 받아 AWS 자격 증명 **앞에서** 체크섬·파일별 해시 검증 → 검증된 번들을 템플릿 `CodeUri` 위치에 복사 → `sam validate --lint` → 변경 세트 생성(실행 안 함), 이번 실행이 만든 새 변경 세트만 사용), `apply`(환경 `central`, `id-token: write`, npm·pip 없음: 매니페스트 확인 → 자격 증명 → 변경 세트의 코드 zip 검증 → 실행). 스택 출력을 작업 요약에 표로 남긴다(출력은 ARN·URL·계정 ID뿐, 비밀 없음). 모든 `uses:`는 커밋 SHA로 고정(Dependabot `.github/dependabot.yml`이 갱신 제안). 환경 변수(`central` 환경, 비밀 아님): `CENTRAL_DEPLOY_ROLE_ARN`, `SAM_ARTIFACT_BUCKET`(고정 아티팩트 버킷), `VERCEL_PROJECT_NAME`, 선택 `ALARM_TOPIC_ARN`, `CENTRAL_BUS_NAME`. `central` 환경 비밀(#422): `VERCEL_OIDC_PROVIDER_ARN`, `VERCEL_TEAM_SLUG`, 선택 `SES_IDENTITY_ARN`, `SES_FROM_ADDRESS`, `SSO_ALLOWED_DOMAINS`(파라미터 `SsoAllowedDomains`).
- 배포 역할(`CENTRAL_DEPLOY_ROLE_ARN`)의 신뢰: `token.actions.githubusercontent.com:aud = sts.amazonaws.com`, `...:sub = repo:<GITHUB_REPO_SUBJECT>:environment:central`(`<GITHUB_REPO_SUBJECT>`는 불변 ID 형식 `owner@ID/repo@ID`, `deploy-role-policy.md` 1절). 권한은 이 스택으로 한정: CloudFormation(스택 `alarmops-central`, 변환 `AWS::Serverless-2016-10-31`), 고정 SAM 아티팩트 버킷(`SAM_ARTIFACT_BUCKET`, `--s3-bucket`) 객체 쓰기, 이 스택이 만드는 리소스(Lambda, SQS, Events, Logs, Secrets Manager, CloudWatch 알람, API Gateway v2) 생성·변경, `AlarmOpsCentral-*` 역할의 생성·변경과 `iam:PassRole`(권한 상한으로 그 밖의 역할은 못 건드리게), 버스 스택 `DescribeStacks`. 정책은 고객 관리형 정책(배포 역할 `AlarmOpsDeployCentral-Cfn`·`-Iam`·`-Services`, 버스 역할 `AlarmOpsDeployBus`)이고 `infra/aws/deploy-role-policy.md`에 있고, 부트스트랩 스택 `infra/aws/central-bootstrap.yaml`(스택 이름 `alarmops-central-bootstrap`)이 역할·경계 정책·OIDC 공급자·버킷을 만든다. 이 스택은 사람이 CloudFormation 콘솔에서 한 번 올린다(배포 역할이 자기를 만들 수 없다).
- 배포 코드 동일성: `plan`·`apply`는 빌드하지 않는다. 신뢰 경계: 레지스트리 코드(npm·pip·esbuild)는 `id-token`이 없는 `build`에서만 돈다. 변경 세트는 `plan`이 올린 S3 객체(불변)를 가리키며, `plan`은 아티팩트의 체크섬·파일별 해시를 확인한 파일만 올리고(심볼릭 링크·특수 파일 거부), `apply`는 실행 전에 (1) 아티팩트 매니페스트 체크섬이 `build` 출력과 같은지, (2) 변경 세트의 처리된 템플릿이 가리키는 Lambda 코드 zip 5개를 **풀지 않고** 항목별로 읽어(`.github/scripts/bundle_manifest.py check-zip`) 파일별 sha256이 매니페스트 번들과 정확히 일치하는지(5개 모두 사용, 심볼릭 링크·경로 탈출 거부) 확인하고 하나라도 다르면 실행하지 않는다. 다시 빌드해 해시를 비교하는 방식은 pip의 dist-info·zip 메타데이터가 바이트 단위로 같지 않아 채택하지 않았다. 그래서 배포 역할에 `cloudformation:GetTemplate`(이 스택)와 SAM 버킷 `s3:GetObject`도 필요하다. 매니페스트는 파일 권한 비트를 담지 않는다. 첫 실행은 사람이 지켜본다(검증 단계는 실제 AWS에서만 확인할 수 있다).
- Lambda 동시성 한도: 새 계정은 계정 한도가 10이라 예약 동시성을 둘 수 없다(예약하지 않은 몫이 최소 100 남아야 한다). 먼저 Service Quotas에서 올린다. 기본 예약 합계는 40(엔진 10 + 소비자 10 + 웹훅 10 + EventBridge 수집 10)이므로 계정 한도는 140 이상이어야 한다.
- 변경 세트 승인 2단계: 워크플로는 `plan`(변경 세트를 만들기만 하고 실행하지 않음, IAM 변경을 요약표 맨 위에 출력) → `apply`(그 변경 세트를 ID로 실행) 두 작업이며, 둘 다 `central` 환경 승인을 받는다. 승인자는 `plan` 요약의 IAM 표를 읽고 `apply`를 승인한다.
- 배포 역할 권한 범위(필수): 역할·정책 생성·변경은 `arn:aws:iam::<계정>:role/AlarmOpsCentral-*`와 SAM 함수 역할 `role/alarmops-central-*` 두 패턴에만, 두 패턴 모두 `iam:PermissionsBoundary` 조건을 건다(IAM 리소스 이름 패턴은 대소문자를 구분한다)(`iam:CreateRole`, `PutRolePolicy`, `AttachRolePolicy` 등), `iam:PassRole`은 `AlarmOpsCentral-Engine`과 SAM이 만드는 함수 역할(`alarmops-central-*FunctionRole-*`)에 `iam:PassedToService=lambda.amazonaws.com` 조건으로만, 그리고 이 배포 역할이 만드는 모든 역할에 **권한 경계**(permissions boundary) 정책을 붙이도록 `iam:PermissionsBoundary` 조건을 건다. 경계 안에는 이 템플릿이 쓰는 서비스(sqs, secretsmanager, logs, events, lambda, sts:AssumeRole, ses:SendEmail)만 넣는다. 그래야 배포 역할이 탈취돼도 임의 관리자 역할을 만들 수 없다.
- 스택 파라미터 값은 `plan` 작업의 `central-params.mjs`가 정한다(#391, D-69): c 키 7개는 `config/<환경>.json`의 `values` 우선, `pending`이면 같은 이름의 `central` 환경 값(식별 값 `VERCEL_TEAM_SLUG`·`VERCEL_OIDC_PROVIDER_ARN`·`SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`·`SSO_ALLOWED_DOMAINS`는 환경 비밀, 나머지는 환경 변수), 없으면 템플릿 기본값. `SSO_ALLOWED_DOMAINS`는 설정 파일에 넣지 않고 비밀로만 넣는다(#422). 결과는 `central-params.txt` 한 파일로 변경 세트 단계의 `--parameter-overrides`에 넘어가고, 값이 이상하면 자격 증명 전에 실패한다. 배포 역할·신뢰 정책·IAM 권한은 바뀌지 않았다. 규칙 전체: `docs/CONFIG-VARIABLES.md`.
- 남는 값은 저장소 변수가 아니라 환경 변수(`central` 환경, 비밀 아님)다(Settings → Environments → central → Variables). 추가 선택 변수: `DLQ_OPS_ROLE_ARN`, `REMEDIATION_EXECUTION`(기본 false). 환경 변수는 환경 규칙(main만, 승인)을 통과한 작업만 읽는다. 식별 값 다섯 개는 환경 비밀(Settings → Environments → central → Secrets, #422)이고 같은 환경 규칙을 따른다. 사람이 `gh secret set <이름> --repo <소유자/저장소> --env central`로 넣는다.
- 오프라인 검증: `cfn-lint infra/aws/central.yaml infra/aws/central-bus.yaml infra/customer-stack/template.yaml`, `python -m unittest discover -s infra/test -v`, `sam validate --lint --template-file infra/aws/central.yaml`(SAM CLI 필요. CI는 cfn-lint의 SAM 변환으로 같은 템플릿을 검사하고 `sam validate`는 워크플로가 돌린다).

## 콘솔 배포 전 환경 검사

콘솔 배포는 `.github/workflows/deploy-console.yml`(D-53, #46)이 한다: `main` 병합 후 `ci`가 성공하면 자동 실행(`workflow_run`, 콘솔 경로가 바뀐 커밋만, 그 `head_sha`를 checkout), 수동 실행(`workflow_dispatch`)도 가능, `main`에서만, 환경 `production`(필수 승인자 제거는 사람이 GitHub 설정에서), `contents: read`만. `vercel pull`로 받은 `.vercel/.env.production.local`을 아래 검사 스크립트로 검사한 뒤에만 `vercel build --prod` → `vercel deploy --prebuilt --prod` → `smoke-console.mjs`. 받은 파일은 `always()` 단계에서 지운다. 사람 절차는 `docs/GO-LIVE.md` 3단계. 아래는 검사 단계의 원형이다.

```yaml
      - uses: actions/checkout@v5
      - uses: actions/setup-node@v5
        with: { node-version: 20 }
      - name: Check the console deploy environment
        env:
          CONSOLE_ORIGIN: ${{ vars.CONSOLE_ORIGIN }}
          TRUSTED_PROXY: ${{ vars.TRUSTED_PROXY }}
          # MOCK_API and E2E_ALLOW_MOCK are deliberately NOT listed: they must not exist.
        run: node .github/scripts/check-console-deploy-env.mjs
```

- 규칙: `CONSOLE_ORIGIN`이 설정돼 있고 `https://host[:port]` 형태(경로·끝 슬래시·자격증명 없음), `TRUSTED_PROXY`가 정확히 `1`, `MOCK_API`와 `E2E_ALLOW_MOCK`은 값이 비어 있어도 **존재하면 실패**.
- 이 스크립트는 단계의 `env:`만 본다. 런타임 설정(ECS 작업 정의, Lambda 환경 변수 등)을 `KEY=VALUE` 파일로 만들어 배포한다면 같은 스크립트를 파일 인자로 한 번 더 부른다: `node .github/scripts/check-console-deploy-env.mjs <파일>`. 이때는 파일만 검사한다. `deploy-console`은 **실제로 배포하는 설정**(받은 파일)을 검사한다. 다른 배포 작업도 같아야 한다(검사한 값과 배포한 값이 달라지면 의미가 없다).
- 단계의 `env:`에 `MOCK_API: ${{ vars.MOCK_API }}`처럼 적으면 변수가 비어 있어도 키가 생겨 실패한다. 적지 않는다.
- 테스트: `node --test .github/scripts/check-console-deploy-env.test.mjs` (CI `db`·`infra` 작업이 실행).

## CDN: HTML은 캐시하지 않는다 (nonce CSP)

콘솔은 요청마다 새 nonce를 넣은 CSP를 응답 헤더로 보내고(`apps/console/src/lib/csp.ts`, `middleware.ts`), 같은 nonce가 HTML 안의 `<script nonce=...>`에 들어간다. CDN이나 로드 밸런서가 HTML을 캐시하면 다른 사용자에게 **이전 요청의 nonce가 든 HTML**이 나가고 헤더의 nonce와 어긋나 화면이 깨지며, 캐시된 nonce를 알면 스크립트 주입 방어가 약해진다. 요구 사항:

- HTML 문서(`text/html`, 즉 `/_next/static/` 이외 모든 경로, 특히 `/`, 로그인, `/auth/*`)는 CDN에서 **캐시 안 함**: 캐시 정책은 Caching disabled(TTL 0) 또는 오리진의 `Cache-Control: no-store`를 존중. 오리진이 보내는 `Content-Security-Policy` 헤더는 CDN이 지우거나 덮어쓰지 않는다.
- 캐시해도 되는 것은 파일 이름에 해시가 있는 `/_next/static/*`(불변)과 공개 정적 자원뿐이다. `/api/*`도 캐시하지 않는다.
- CloudFront라면 기본 동작(`*`)에 `CachingDisabled` 관리형 정책 + `AllViewer` 오리진 요청 정책(Host·`X-Forwarded-*`·쿠키 전달), `/_next/static/*` 동작에만 `CachingOptimized`. `TRUSTED_PROXY=1`이므로 오리진 앞의 프록시가 `X-Forwarded-Host`를 **덮어쓰는** 구성이어야 한다(apps/console/README.md).
- 배포 뒤 확인(사람): `curl -sI https://<콘솔>/ | grep -i -E "cache-control|x-cache|age"`에서 `Age`가 없고 `X-Cache`가 `Miss`/`Bypass`, 두 번 요청한 응답의 CSP nonce가 서로 달라야 한다.
