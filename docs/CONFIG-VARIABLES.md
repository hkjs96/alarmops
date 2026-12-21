# 설정 변수 분류표와 설정 파일 형식 (D-69, #333)

D-69는 비밀이 아닌 설정을 저장소의 환경별 설정 파일(`config/<환경>.json`)에 두고 PR로 바꾸게 한다. 이 문서는 어떤 변수가 그 파일에 들어가고 어떤 변수는 들어가지 않는지, 파일 형식, 파일에 절대 넣지 않는 것을 정한다.

> **지금 상태 (2부, #391):** `deploy-central`은 설정 파일을 읽는다(`.github/scripts/central-params.mjs`, 아래 "중앙 배포의 값 결정"). `deploy-console`은 콘솔 5개(`TRUSTED_PROXY`, `DATABASE_POOLER`, `GOOGLE_CLIENT_ID`, `BUS_ALLOWLIST_GUARD`, `AWS_PARTITION`)를 Vercel production 변수에 반영한다(#412, 아래 "콘솔 배포의 값 결정"). 나머지 콘솔 변수와 사람 입력 4개(`CONSOLE_ORIGIN`, `SSO_ALLOWED_DOMAINS`, `SES_IDENTITY_ARN`, `SES_FROM_ADDRESS`)는 계속 사람이 Vercel에 넣는다(GO-LIVE 5-2, SETUP-VERCEL 8-3). 부트스트랩(d) 변수는 계속 GitHub `central` 환경 변수다.

## 분류

| 분류 | 뜻 | 설정 파일에 |
|---|---|---|
| a | 비밀 | 넣지 않는다 (사람이 Secrets Manager·Vercel Secret에 넣는다) |
| b | 인프라 출력 (중앙 스택 출력에서 나온다) | 넣지 않는다 (2부에서 배포가 출력에서 받는다) |
| c | 업무·환경 설정 | **넣는다** (`values`, 값을 아직 모르면 `pending`, 일부러 끄면 `off`) |
| d | 부트스트랩·신뢰 정책 입력 | 넣지 않는다 (배포 전에 있어야 하거나, 바꾸면 신뢰 정책이 바뀐다) |

## 변수표 (이름 31개)

출처의 "GitHub"는 `central` 환경 변수(`deploy-central.yml`이 읽는 `vars.*` 7개)와, 아래 "GitHub 비밀"로 적은 환경 비밀 5개(#422: 계정·도메인이 드러나는 값은 Actions 로그에 마스킹되도록 비밀로 둔다), "Vercel"은 SETUP-VERCEL 8-3 표(22개)다. 세 이름은 양쪽에 있다. `SES_IDENTITY_ARN`은 preflight용 `preflight` 환경 비밀 사본이 하나 더 있다(#426).

| 이름 | 출처 | 분류 | 필수·선택 | 근거 |
|---|---|---|---|---|
| `CENTRAL_DEPLOY_ROLE_ARN` | GitHub | d | 필수 | central-bootstrap이 만든다. 배포가 돌기 전에 있어야 하고 계정 ID가 들어 있다 |
| `VERCEL_OIDC_PROVIDER_ARN` | GitHub 비밀(central 환경) | d | 필수 | 같음 |
| `SAM_ARTIFACT_BUCKET` | GitHub | d | 필수 | 같음 |
| `VERCEL_TEAM_SLUG` | GitHub 비밀(central 환경) | d | 필수 | `central-bootstrap.yaml`의 VercelConsoleRole 신뢰 정책 조건(aud/sub)에 들어간다(`central.yaml`에는 파라미터만 남아 있다). 값은 두 스택에 같게 두고 GO-LIVE 4-1 10번 `params`가 비교한다. PR 병합으로 자동 반영하면 신뢰 정책 변경에 사람 단계(`gate:needs-human-step`)를 두는 관문을 우회한다 |
| `VERCEL_PROJECT_NAME` | GitHub | d | 필수 | 같음 |
| `DATABASE_URL` | Vercel | a | 필수 | 비밀 |
| `SESSION_SECRET` | Vercel | a | 필수 | 비밀 |
| `TICK_SECRET` | Vercel | a | 필수 | 비밀 |
| `VERIFY_HASH_SECRET` | Vercel | a | 필수 | 비밀 |
| `GOOGLE_CLIENT_SECRET` | Vercel | a | 필수 | 비밀 |
| `SSO_ALLOWED_EMAILS` | Vercel | a | 선택 | 개인 주소 목록이라 저장소에 둘 수 없다 |
| `ALARM_COMMANDS_QUEUE_URL` | Vercel | b | 필수 | 중앙 출력 `AlarmCommandsQueueUrl` |
| `ALARM_COMMANDS_EXPECTED_ACCOUNT` | Vercel | b | 필수 | 중앙 출력 `CentralAccountId` |
| `AWS_ROLE_ARN` | Vercel | b | 필수 | 중앙 출력 `VercelConsoleRoleArn` |
| `SLACK_BOT_TOKEN_SECRET_ARN` | Vercel | b | 선택 | 중앙 출력 `SlackBotTokenSecretArn` |
| `CENTRAL_ROLE_ARN` | Vercel | b | 필수 | 중앙 출력 `CentralRoleArn` |
| `CENTRAL_EVENT_BUS_ARN` | Vercel | b | 필수 | 중앙 출력 `CentralBusArn` |
| `REMEDIATOR_CALLER_ROLE_ARN` | Vercel | b | 선택 | 중앙 출력 `RemediatorCallerRoleArn` |
| `CONSOLE_ORIGIN` | Vercel | c | 필수 | 콘솔 주소. 사람이 Vercel에만 넣는다. `values`로 옮기면 deploy-console이 `config-var-only-key`로 실패한다(#412) |
| `TRUSTED_PROXY` | Vercel | c | 필수 | 항상 `1` |
| `DATABASE_POOLER` | Vercel | c | 선택 | `transaction` 또는 `direct` |
| `GOOGLE_CLIENT_ID` | Vercel | c | 필수 | 공개값이다(로그인 주소에 보인다, `SETUP-GOOGLE-SSO.md`) |
| `SSO_ALLOWED_DOMAINS` | GitHub 비밀(central 환경), Vercel | c | 필수 | 두 곳에 같은 값을 넣던 이중 입력. **값은 설정 파일에 넣지 않는다**(회사 도메인, D-69 보충): 항상 `pending`이고 central은 GitHub `central` 환경 비밀만 읽는다. #412도 이 키를 `values`로 옮기지 않는다. `values`로 옮기면 deploy-console도 `config-var-only-key`로 실패한다(4키는 Vercel 변수로 넣는다) |
| `SES_IDENTITY_ARN` | GitHub 비밀(central 환경), Vercel | c | 선택 | 같음. 둘 다 있어야 이메일이 켜진다. preflight의 `aws` 작업이 쓰도록 `preflight` 환경 비밀에도 같은 값(#426, GO-LIVE 4-7). `values`로 옮기면 deploy-console이 `config-var-only-key`로 실패한다(#412). Vercel 변수로 넣는다 |
| `SES_FROM_ADDRESS` | GitHub 비밀(central 환경), Vercel | c | 선택 | 같음. `values`로 옮기면 deploy-console이 `config-var-only-key`로 실패한다(#412) |
| `ALARM_TOPIC_ARN` | GitHub | c | 선택 | 중앙 스택 파라미터 |
| `CENTRAL_BUS_NAME` | GitHub | c | 선택 | 중앙 스택 파라미터 |
| `DLQ_OPS_ROLE_ARN` | GitHub | c | 선택 | 중앙 스택 파라미터 |
| `REMEDIATION_EXECUTION` | GitHub | c | 선택 | 중앙 스택 파라미터 |
| `BUS_ALLOWLIST_GUARD` | Vercel | c | 선택 | `true`일 때만 켜짐(D-68) |
| `AWS_PARTITION` | Vercel | c | 선택 | `aws`·`aws-cn`·`aws-us-gov` |

개수: GitHub 12 = c 7 · d 5, Vercel 22 = a 6 · b 7 · c 9. 겹치는 3개를 빼면 이름은 31개이고 c는 13개다.

설정 파일에 나오면 실패하는 **금지 키**는 `MOCK_API`, `E2E_ALLOW_MOCK` 두 개다(SETUP-VERCEL 8-3 마지막 행).

## 중앙 배포의 값 결정 (2부, #391)

`deploy-central`의 `plan` 작업이 AWS 자격 증명보다 먼저 `check-config.mjs`와 `central-params.mjs`를 실행한다. 스택 파라미터 10개(`VercelOidcProviderArn`, `VercelTeamSlug`, `VercelProjectName`과 아래 c 키 7개)는 항상 고정 순서로 모두 `$RUNNER_TEMP/central-params.txt`에 한 줄씩 쓰이고, 변경 세트 단계는 그 파일만 읽는다. 값은 출력하지 않고 키별 `source=config|variable|secret|default`만 낸다(식별 값 다섯 개는 `source=secret`).

| 키 상태 | 쓰는 값 |
|---|---|
| `values`에 있음 | 설정 파일 값. 같은 이름의 환경 변수(`VAR_<KEY>`)도 비어 있지 않으면 `::warning::central-params <KEY> config-overrides-variable`을, SES 두 키의 비밀(`SECRET_<KEY>`)이 비어 있지 않으면 `config-overrides-secret`을 내고 파일 값을 쓴다 |
| `pending` | 환경 변수 값(식별 값 다섯 개는 `central` 환경 비밀 값). 비어 있으면 템플릿 기본값을 명시해서 넘긴다(`CentralBusName=alarmops-central`, `RemediationExecution=false`, 나머지 `""`) |
| `off` | 닫히는 기본값(`REMEDIATION_EXECUTION=false`, 나머지 `""`, `CENTRAL_BUS_NAME`은 템플릿 기본값). 환경 변수는 무시한다 |

- **비밀 전용 키:** `SSO_ALLOWED_DOMAINS`는 `values`에 있으면 `config-var-only-key`로 실패한다(코드 이름은 그대로). 값은 언제나 `central` 환경 비밀에서만 읽는다.
- **식별 값 다섯 개(#422):** `VERCEL_OIDC_PROVIDER_ARN`·`VERCEL_TEAM_SLUG`·`SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`·`SSO_ALLOWED_DOMAINS`는 `secrets.<KEY>`로만 읽는다. 같은 이름의 변수가 남아 있으면(`vars.<KEY> != ''`) 비밀이 비었을 때 `secret-missing`으로 실패하고, 비밀이 있으면 `variable-still-set` 경고를 내고 비밀을 쓴다. 비밀 값은 바꾸지 않고 그대로 쓰므로 로그에서 `***`로 가려진다. 예외: `SES_IDENTITY_ARN`은 preflight `aws` 작업이 직접 비교하도록 `preflight` 환경 비밀에도 같은 값으로 둔다(#426).
- **환경 변수 값 검사:** 공통 거부 문자(공백, `"`, `'`, `\`, `=`, 제어문자)가 있으면 `unsafe-char`(다른 코드보다 먼저 검사). 그다음 키별 형식(`bad-format`)을 검사하는데, 환경 변수 값은 파일용 형식이 아니라 `infra/aws/central.yaml`의 `AllowedPattern`(템플릿이 받는 값)으로 검사한다. 그래서 이메일 신원 ARN, 임의 From 주소, 다른 계정의 SNS 주제, 대문자 도메인처럼 템플릿이 허용하는 기존 값은 그대로 동작한다. `ALARM_TOPIC_ARN`은 템플릿에 패턴이 없어 SNS 주제 ARN 형식만 요구한다. 파일 값은 더 엄격한 파일용 형식(역할 주소·도메인 신원·`{CENTRAL_ACCOUNT_ID}`)이다. 이미 환경 변수에 들어 있는 실제 계정 ID의 ARN과 `VERCEL_OIDC_PROVIDER_ARN`이 막히지 않도록, 계정 ID·고엔트로피 금지 규칙은 환경 변수 값에 적용하지 않는다(그 규칙은 저장소 파일용이다). 파일 값은 `check-config`의 모든 규칙을 그대로 받는다.
- **계정 ID:** `CENTRAL_DEPLOY_ROLE_ARN`에서 `^arn:aws[a-z-]*:iam::([0-9]{12}):role/`로 뽑는다. 자격 증명을 받은 뒤 `aws sts get-caller-identity` 계정과 같지 않으면 `account-mismatch`로 실패한다.
- **실패하면** `::error::central-params <KEY> <이유 코드>`를 내고 종료 코드 1이며 출력 파일을 만들지 않는다. 변경 세트는 만들어지지 않고 스택은 바뀌지 않는다.

| 이유 코드 | 뜻 |
|---|---|
| `unsafe-char` | 값에 공백·따옴표·역슬래시·`=`·제어문자가 있다 |
| `bad-format` | 키별 형식에 맞지 않거나 512자를 넘는다 |
| `config-var-only-key` | `SSO_ALLOWED_DOMAINS`가 설정 파일 `values`에 있다(비밀로만 넣는다) |
| `secret-missing` | 식별 값 다섯 개 중 하나의 옛 변수가 남아 있는데 `central` 환경 비밀이 비어 있다 |
| `variable-still-set` | (경고) 비밀을 쓰고 있고 같은 이름의 옛 변수가 남아 있다. 변수를 지운다 |
| `config-overrides-secret` | (경고) SES 두 키가 파일과 비밀에 둘 다 있다. 파일 값을 쓴다. 비밀을 지운다 |
| `config-overrides-variable` | (경고) 변수로 남은 키가 파일과 변수에 둘 다 있다. 파일 값을 쓴다. 변수를 지운다 |
| `deploy-role-arn-format` | `CENTRAL_DEPLOY_ROLE_ARN`이 IAM 역할 ARN이 아니다 |
| `config-unreadable` | 설정 파일을 읽지 못했다 |
| `schema-invalid` | `check-config` 규칙 위반(위치만 출력) |
| `account-mismatch` | 자격 증명의 계정이 `CENTRAL_DEPLOY_ROLE_ARN`의 계정과 다르다 |

`DLQ_OPS_ROLE_ARN`을 (c)에 두는 이유: IAM 역할 ARN이지만 `config/**` 변경은 `pr_risk` ALWAYS_HUMAN과 CODEOWNERS 때문에 사람 승인 없이 바뀌지 않는다. `REMEDIATION_EXECUTION`을 `true`로 바꾸는 변경은 security 검토가 필요하다.

## 리허설 환경 변수 (#334, 설정 파일에 넣지 않는다)

리허설 자동 실행(`rehearsal-e2e`, GO-LIVE 4-8)이 읽는 GitHub 환경 변수 두 개다. 위 31개 이름표와 설정 파일(`config/<환경>.json`)에는 **넣지 않는다**(`check-config`는 모르는 이름을 `unknown-key`로 막는다). 둘 다 비밀이 아니다. 역할 ARN에는 시험 계정 번호가 들어 있어 변수 값으로만 두고 저장소 파일에는 쓰지 않는다.

- `REHEARSAL_ROLE_ARN`: GitHub 환경 `rehearsal`의 Variables. 시험 계정 스택 `alarmops-rehearsal-ci`의 출력 `RehearsalRoleArn`. 저장소 변수가 아니라 환경 변수다.
- `REHEARSAL_CUSTOMER_ID`: GitHub 환경 `dev`의 Variables. 시험 고객의 고객 번호. DB 잡이 `dev` 환경에서 돌아서 `rehearsal`이 아니라 `dev`에 둔다.

## 파일 형식

```json
{ "version": 1, "env": "dev", "values": { "KEY": "값" }, "pending": ["KEY"], "off": ["KEY"] }
```

- 파일은 `config/dev.json`, `config/prod.json`만 둔다. 최상위 키는 위 다섯 개뿐이고 `version`은 `1`, `env`는 파일 이름과 같아야 한다.
- 파일 텍스트는 `JSON.stringify(내용, null, 2)` 뒤에 줄바꿈 하나를 붙인 것과 한 글자도 다르지 않아야 한다(`not-canonical`). 중복 키, 주석, 숨은 공백을 막는다.
- c 키 13개는 `values`, `pending`, `off` 가운데 **정확히 한 곳**에 있다. 빠진 키를 "기본값"으로 읽지 않는다.
  - `values`: 문자열 값. 빈 값, 공백만 있는 값, 앞뒤 공백, 제어문자, 512자 초과는 안 된다.
  - `pending`: 사람이 값을 정해 PR로 `values`에 옮길 키.
  - `off`: 선택 키만 가능하다. 일부러 끈다는 뜻이다(필수 키는 끌 수 없다). 2부에서는 템플릿 기본값을 명시해서 넘긴다.
- a·b·d 키는 어디에도 나오면 안 된다(`not-config-key`). 금지 키는 `forbidden-key`, 모르는 이름은 `unknown-key`.

### 키별 형식

- `CONSOLE_ORIGIN`: `https://호스트`만
- `TRUSTED_PROXY`: `1`
- `DATABASE_POOLER`: `transaction` 또는 `direct`
- `GOOGLE_CLIENT_ID`: `12자리 숫자-영소문자숫자 32자.apps.googleusercontent.com`
- `SSO_ALLOWED_DOMAINS`: (파일에 넣지 않음, `central` 환경 비밀로만 넣는다. `values`에 넣으면 CI는 통과하지만 deploy-central plan이 `config-var-only-key`로 실패한다. deploy-console도 같은 코드로 배포 전에 실패한다, #412) 소문자 도메인을 쉼표로 구분. 공백·`*`·`@` 없음
- `SES_IDENTITY_ARN`: `arn:<파티션>:ses:<리전>:{CENTRAL_ACCOUNT_ID}:identity/<도메인>`. 도메인 identity만 받는다(이메일 identity 불가)
- `SES_FROM_ADDRESS`: 역할 주소(`noreply`, `no-reply`, `alarmops`, `alerts`, `notifications`, `ops`)만. 도메인은 identity 도메인과 같거나 그 하위 도메인
- `ALARM_TOPIC_ARN`: SNS 주제 ARN. `DLQ_OPS_ROLE_ARN`: IAM 역할 ARN
- `CENTRAL_BUS_NAME`: `[A-Za-z0-9._-]` 1~64자
- `REMEDIATION_EXECUTION`: `true` 또는 `false`
- `BUS_ALLOWLIST_GUARD`: `true`만(끄려면 `off`)
- `AWS_PARTITION`: `aws`, `aws-cn`, `aws-us-gov`

키 사이의 규칙: `SES_IDENTITY_ARN`과 `SES_FROM_ADDRESS`는 둘 다 `values`에 있거나 둘 다 없어야 한다(SETUP-VERCEL 8-3). `AWS_PARTITION` 값이 있으면 모든 ARN의 파티션이 같아야 한다.

> **dev 이메일:** 지금 dev 환경은 개인 주소의 이메일 identity를 쓴다(GO-LIVE 5-2). 설정 파일은 도메인 identity와 역할 주소만 받으므로, 도메인 identity를 인증하기 전까지 SES 두 키는 `pending`이고 GitHub 비밀·Vercel 변수로 계속 넣는다. 도메인 인증 뒤에도 `CONSOLE_ORIGIN`·`SSO_ALLOWED_DOMAINS`·`SES_IDENTITY_ARN`·`SES_FROM_ADDRESS` 4키는 `values`로 옮기지 않는다: 옮기면 deploy-console이 `config-var-only-key`로 실패한다(#412, 사용자 결정 12/21). check-config는 이 키의 `values`를 막지 않으므로 CI는 통과하고, 병합 뒤 콘솔 배포가 실패로 끝난다. check-config가 4키의 `values`를 거부하게 할지는 central 동작이 바뀌므로 사용자 결정으로 남아 있다.

## 콘솔 배포의 값 결정 (#412)

`deploy-console`의 `deploy` 작업은 Vercel에서 환경을 받아오기(pull) 전에 `Check the config files`(`check-config.mjs`, 토큰 없음)와 `Apply console config to Vercel`(`console-config.mjs --config config/dev.json`)을 실행한다. PoC 동안 콘솔 production은 개발 환경이므로(D-57) `config/dev.json`을 쓴다. config 파일만 바꾼 병합도 콘솔 배포를 부른다(gate 정규식에 `config/`와 관련 스크립트 넷(`console-config`, `config-schema`, `check-config`, `entry-guard`)이 들어 있다).

반영 대상은 **다섯 키**로 고정이다: `TRUSTED_PROXY`, `DATABASE_POOLER`, `GOOGLE_CLIENT_ID`, `BUS_ALLOWLIST_GUARD`, `AWS_PARTITION`. 다른 키는 Vercel에서 읽지도 쓰지도 않는다.

| 키 상태 | 동작 (Vercel production, 종류 `encrypted`, 대상 `production`만) | 로그 |
|---|---|---|
| `values` | 이미 있으면 갱신(PATCH), 없으면 만든다(POST). 쓴 뒤 다시 읽어 config 값과 비교한다 | `source=config applied`, `match` |
| `pending` | 건드리지 않는다. 사람이 Vercel에 넣은 값이 그대로다 | `source=pending untouched` |
| `off` | production 항목이 있으면 지운다 | `source=off removed` 또는 `source=off absent` |

- **워크플로가 이 다섯 키를 덮어쓴다.** 사람이 Vercel에서 `values` 키를 바꿔도 다음 배포가 config 값으로 되돌린다. 바꾸려면 config PR을 낸다. `off`로 지운 키는 삭제된 채 남는다. 다시 쓰려면 사람이 Vercel에 넣거나 config에 `values`로 넣는다.
- **사람 입력 4키(`CONSOLE_ORIGIN`, `SSO_ALLOWED_DOMAINS`, `SES_IDENTITY_ARN`, `SES_FROM_ADDRESS`)는 Vercel 프로젝트 변수에만 둔다(사용자 결정 12/21).** 워크플로는 이 값을 읽지도 덮어쓰지도 않는다. `values`에 있으면 쓰기 전에 `config-var-only-key`로 실패한다(회사 도메인·SES 주소는 비밀처럼 저장소에 쓰지 않는다). `pending`·`off`에 있으면 무시한다.
- 모든 판정을 끝낸 뒤에만 쓴다. 어느 쓰기가 실패하면 그 자리에서 멈춘다(재시도 없음). 쓰기가 일부만 된 채 실패해도 지금 production 배포는 그대로이고, 다음 실행(다음 `workflow_run` gate는 마지막 성공 배포 뒤의 변경을 다시 본다, 또는 수동 `workflow_dispatch`)이 같은 값을 다시 써서 맞춘다(같은 값을 다시 써도 안전하다). 그 사이 Vercel 대시보드에서 Redeploy하면 반쯤 반영된 값으로 빌드될 수 있다(미리 빌드한 배포는 원래 Redeploy가 안 된다, SETUP-VERCEL 막혔을 때 표).
- Vercel 변수 변경은 이 실행의 pull·build·deploy부터 적용된다. 이미 떠 있는 배포는 바뀌지 않는다.
- 자동 되돌리기(promote)는 **배포만** 이전 것으로 되돌린다. 프로젝트 변수는 새 config 값으로 남는다. 잘못된 값이었으면 되돌리는 config PR을 병합한다.
- 값 형식 검사는 위 "키별 형식"과 같고, 추가로 이 스크립트는 다섯 키 값에 공백, `"`, `'`, `\`, `=`, 제어문자가 있으면 `unsafe-char`로 막는다.
- 마지막 줄은 성공이면 요약 `console-config ok applied=N removed=N untouched=N`(N은 개수), 실패면 `::error::console-config FAIL`이다. 설정 검사·Vercel 쓰기 단계에서 실패하면 Actions 요약(`$GITHUB_STEP_SUMMARY`)에 어느 키까지 쓰거나 지웠는지 키 이름만 한 줄 남는다(환경 비밀 누락 `missing-setting`, 설정 파일을 못 읽음 `config-unreadable`, 인자 오류처럼 시작 전에 끝나면 요약 없이 로그만 남는다). 같은 값이어도 `values` 키는 매번 다시 쓴다(`source=config applied`는 쓰기 기준이다).
- 로그에는 키 이름, 고정 낱말, 이유 코드, HTTP 상태 숫자만 나온다. 값, 응답 본문, 토큰, 프로젝트·팀 id는 나오지 않는다. 기존 smoke 단계 로그는 공개 콘솔 주소(`CONSOLE_ORIGIN` 호스트)를 찍는다(이 PR은 바꾸지 않았다).
- 토큰은 저장소 스크립트 `console-config.mjs` 하나에도 간다(node 내장 모듈과 저장소 파일 두 개만 import, `npm ci --ignore-scripts` 뒤). API 주소는 `https://api.vercel.com`으로 고정이다. 복호화해 읽는 요청은 다시 읽기(read-back)의 다섯 키 항목뿐이다.

| 이유 코드 | 뜻 | 할 일 |
|---|---|---|
| `missing-setting` | `VERCEL_TOKEN`·`VERCEL_ORG_ID`·`VERCEL_PROJECT_ID` 중 비어 있다 | `production` 환경 비밀을 확인한다(SETUP-VERCEL 7단계) |
| `config-unreadable` | config 파일을 읽지 못했다 | 파일 경로·존재를 본다 |
| `unsafe-char` | 다섯 키 값에 공백·따옴표·`\`·`=`·제어문자가 있다 | 값을 고치는 config PR |
| `schema-invalid` | 스키마 검사 위반(위치만 나온다. 필수 키를 `off`로 둔 경우 포함) | `check-config.mjs`를 돌려 위치를 본다 |
| `config-var-only-key` | 사람 입력 4키가 `values`에 있다 | 4키를 `pending`으로 되돌리고 Vercel에 넣는다 |
| `duplicate-entry` | 같은 키의 production 항목이 둘 이상이다 | Vercel에서 하나만 남긴다 |
| `shared-target` | 항목이 production 외 환경(preview·development)에도 걸려 있다 | Production만 대상인 항목으로 다시 만든다 |
| `existing-secret-type` | 기존 항목이 `sensitive`·`secret` 종류다(읽어서 비교할 수 없다) | 그 변수를 지우고 config가 새로 만들게 한다 |
| `api-error` | Vercel API가 2xx가 아니거나 응답을 쓸 수 없다(`status=<숫자>`) | 다시 실행한다. 계속되면 허브에 알린다. `AWS_PARTITION`을 Vercel이 예약 이름으로 거부하면 `pending`·`off`로 둔다 |
| `mismatch` | 쓴 뒤 다시 읽은 값이 config와 다르다 | 다시 실행한다. 계속되면 허브에 알린다 |

## 파일에 넣지 않는 것

값, 키 이름, `pending`·`off` 항목 모두에 같은 검사를 한다.

| 이유 코드 | 막는 것 |
|---|---|
| `aws-access-key`, `github-token`, `slack-token`, `google-secret`, `pem-block`, `jwt`, `url-credentials` | 비밀 모양 |
| `high-entropy` | 영숫자·`+/=` 32자 이상 연속이면서 문자와 숫자가 섞인 것, 또는 13자리 이상 연속한 숫자열(영숫자가 아닌 문자를 뺀 뒤 13자리 이상 숫자가 되는 것도 포함, `GOOGLE_CLIENT_ID`의 정확한 형식은 면제) |
| `email` | `SES_FROM_ADDRESS`의 역할 주소 외 이메일 모양 |
| `sso-address` | `awsapps.com`, `portal.sso.*`, `identitycenter` 주소 |
| `externalid`, `uuid` | ExternalId(키·값에 `externalid`, `external_id`, `external-id`) 또는 UUID 모양 |
| `account-id` | 다른 숫자에 붙지 않은 12자리 숫자, 또는 영숫자가 아닌 문자(`-` `_` `.` `,` `+` `=` 공백 등)로 나뉜 12자리 숫자(구분자를 빼면 12자리가 되는 것) |

예외는 `GOOGLE_CLIENT_ID` 하나다. 값이 위 전용 형식에 **완전히** 맞을 때만 `account-id`와 `high-entropy`를 면제하고, 다른 규칙은 그대로 적용한다.

### 계정 ID 자리표시자

실제 계정 ID는 파일에 넣지 않는다. ARN 값의 계정 자리에는 `{CENTRAL_ACCOUNT_ID}`를 쓴다. 2부가 이미 있는 값(중앙 스택 출력 `CentralAccountId` 또는 `CENTRAL_DEPLOY_ROLE_ARN`)으로 바꿔 넣는다. 계정 ID는 비밀이 아니지만 노출되면 계정 열거·피싱·혼동된 대리인 시도의 표적 정보가 되고, 배포 때 이미 있는 값에서 얻을 수 있어 저장소에 둘 이유가 없다. 자리표시자는 ARN 키 세 개(`SES_IDENTITY_ARN`, `ALARM_TOPIC_ARN`, `DLQ_OPS_ROLE_ARN`)의 계정 자리에서만 허용한다.

## 검사

```
node .github/scripts/check-config.mjs [--dir <config 디렉터리>]
```

CI `infra` 잡이 저장소의 `config/`를 검사한다. 출력은 `config-check ok <파일> values=N pending=N off=N` 또는 `::error::config-check <위치> <이유 코드>`이고, 마지막 줄은 `config-check ok files=N` 또는 `config-check FAIL problems=N`이다. 종료 코드는 성공 0, 실패 1, 사용법 오류 2. 값은 출력하지 않는다. 깨진 JSON은 `invalid-json line=L col=C`만 낸다.

자동 검사는 모든 비밀·공개 곤란 값을 막지 못한다. 리뷰어가 config 변경 값을 직접 본다.
