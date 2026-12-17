# 설정 변수 분류표와 설정 파일 형식 (D-69, #333)

D-69는 비밀이 아닌 설정을 저장소의 환경별 설정 파일(`config/<환경>.json`)에 두고 PR로 바꾸게 한다. 이 문서는 어떤 변수가 그 파일에 들어가고 어떤 변수는 들어가지 않는지, 파일 형식, 파일에 절대 넣지 않는 것을 정한다.

> **지금 상태 (2부 PR-A, #391):** `deploy-central`이 설정 파일을 읽는다(`resolve-config.mjs`, 아래 "배포가 설정을 읽는 방법"). `deploy-console`은 아직 설정 파일을 쓰지 않는다(PR-B). 스택 출력을 콘솔 변수로 자동 연결하는 일(b)도 아직이다(PR-C, D2=A). 그래서 Vercel 변수와 GO-LIVE 4-5·5-2, SETUP-VERCEL 8-3의 사람 절차는 그대로다. 중앙 배포에 쓰는 사람 입력 변수는 지금처럼 `central` 환경에 넣는다(입력 위치는 아직 결정 대기: #391 D5, 아래 "사람 입력 키").

## 분류

| 분류 | 뜻 | 설정 파일에 |
|---|---|---|
| a | 비밀 | 넣지 않는다 (사람이 Secrets Manager·Vercel Secret에 넣는다) |
| b | 인프라 출력 (중앙 스택 출력에서 나온다) | 넣지 않는다 (2부에서 배포가 출력에서 받는다) |
| c | 업무·환경 설정 | **넣는다** (`values`, 값을 아직 모르면 `pending`, 일부러 끄면 `off`) |
| d | 부트스트랩·신뢰 정책 입력 | 넣지 않는다 (배포 전에 있어야 하거나, 바꾸면 신뢰 정책이 바뀐다) |

## 사람 입력 키 (c 가운데 5개)

12/17 사용자 결정: 회사 도메인 값은 공개 저장소의 설정 파일에 넣지 않고 사람이 GitHub 환경 변수·Vercel 변수로 입력한다. D4: `DLQ_OPS_ROLE_ARN`도 사람 입력이다(리소스 정책의 입력이라 PR 병합만으로 바뀌면 안 된다).

- `CONSOLE_ORIGIN`: Vercel 변수에 입력한다. 파일에서는 항상 `pending`(필수라 `off` 불가).
- `SSO_ALLOWED_DOMAINS`: GitHub `central` 변수와 Vercel 변수에 같은 값을 입력한다. 파일에서는 항상 `pending`(필수라 `off` 불가).
- `SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`: GitHub `central` 변수와 Vercel 변수에 입력한다. 파일에서는 `pending` 또는 `off`.
- `DLQ_OPS_ROLE_ARN`: GitHub `central` 변수에 입력한다. 파일에서는 `pending` 또는 `off`.

- 파일의 `values`에 이 키가 있으면 검사기가 `human-input-key`로 실패한다. 파일에는 이 키들이 `pending`(또는 선택 키의 `off`)으로만 있다.
- 배포는 이 값을 사람 변수에서만 읽고, 파일 값으로 덮어쓰지 않는다. 읽은 값에는 파일 키와 같은 형식 검사와 비밀 규칙을 적용한다(이메일·계정 ID 규칙만 뺀다: 도메인·주소·ARN이기 때문이다). ARN 세 개(`SES_IDENTITY_ARN`, `ALARM_TOPIC_ARN`, `DLQ_OPS_ROLE_ARN`)의 계정은 `CENTRAL_DEPLOY_ROLE_ARN`의 계정과 같아야 한다(`account-mismatch`).
- `SSO_ALLOWED_DOMAINS`·`SES_*`는 GitHub와 Vercel에 사람이 두 번 넣는 일이 남는다. `deploy-console`은 `central` 환경 변수를 읽을 수 없어 두 값이 같은지 배포가 확인하지 못한다. **두 곳에 같은 값을 넣었는지 사람이 확인한다.** (값 비교는 후속 이슈로 둔다.)

## 변수표 (이름 31개)

출처의 "GitHub"는 `central` 환경 변수(`deploy-central.yml`이 읽는 `vars.*` 12개), "Vercel"은 SETUP-VERCEL 8-3 표(22개)다. 세 이름은 양쪽에 있다.

| 이름 | 출처 | 분류 | 필수·선택 | 근거 |
|---|---|---|---|---|
| `CENTRAL_DEPLOY_ROLE_ARN` | GitHub | d | 필수 | central-bootstrap이 만든다. 배포가 돌기 전에 있어야 하고 계정 ID가 들어 있다 |
| `VERCEL_OIDC_PROVIDER_ARN` | GitHub | d | 필수 | 같음 |
| `SAM_ARTIFACT_BUCKET` | GitHub | d | 필수 | 같음 |
| `VERCEL_TEAM_SLUG` | GitHub | d | 필수 | `central.yaml`의 Vercel OIDC 신뢰 정책 조건(aud/sub)에 들어간다. PR 병합으로 자동 반영하면 신뢰 정책 변경에 사람 단계(`gate:needs-human-step`)를 두는 관문을 우회한다 |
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
| `CONSOLE_ORIGIN` | Vercel | c | 필수 | 콘솔 주소 |
| `TRUSTED_PROXY` | Vercel | c | 필수 | 항상 `1` |
| `DATABASE_POOLER` | Vercel | c | 선택 | `transaction` 또는 `direct` |
| `GOOGLE_CLIENT_ID` | Vercel | c | 필수 | 공개값이다(로그인 주소에 보인다, `SETUP-GOOGLE-SSO.md`) |
| `SSO_ALLOWED_DOMAINS` | GitHub, Vercel | c | 필수 | 두 곳에 같은 값을 넣던 이중 입력 |
| `SES_IDENTITY_ARN` | GitHub, Vercel | c | 선택 | 같음. 둘 다 있어야 이메일이 켜진다 |
| `SES_FROM_ADDRESS` | GitHub, Vercel | c | 선택 | 같음 |
| `ALARM_TOPIC_ARN` | GitHub | c | 선택 | 중앙 스택 파라미터 |
| `CENTRAL_BUS_NAME` | GitHub | c | 선택 | 중앙 스택 파라미터 |
| `DLQ_OPS_ROLE_ARN` | GitHub | c | 선택 | 중앙 스택 파라미터 |
| `REMEDIATION_EXECUTION` | GitHub | c | 선택 | 중앙 스택 파라미터 |
| `BUS_ALLOWLIST_GUARD` | Vercel | c | 선택 | `true`일 때만 켜짐(D-68) |
| `AWS_PARTITION` | Vercel | c | 선택 | `aws`·`aws-cn`·`aws-us-gov` |

개수: GitHub 12 = c 7 · d 5, Vercel 22 = a 6 · b 7 · c 9. 겹치는 3개를 빼면 이름은 31개이고 c는 13개다.

### `REMEDIATION_EXECUTION`과 `BUS_ALLOWLIST_GUARD`

- `REMEDIATION_EXECUTION`은 **닫는 방향** 키다(D3). 설정 파일 경로로만 `true`가 된다. `pending`·`off`면 배포는 `false`를 명시해 넘긴다. 사람 변수 `REMEDIATION_EXECUTION=true`는 어디에 있든 배포를 실패시킨다(`human-var-opens`). **`true`로 바꾸는 PR은 security 검토를 받고, Slack 승인 경로가 실제로 동작한다는 증거(승인 경로 시험 결과 링크)를 PR 본문에 붙인다.**
- `BUS_ALLOWLIST_GUARD`는 기능 플래그다(D-68): `true`면 계정 삭제 전에 버스 허용 목록 제거를 요구한다(보호가 켜짐). 닫는 방향 키가 아니다. 켜는 시점은 #327 H2 이후이고 PR로 정한다.

## 배포가 설정을 읽는 방법 (`deploy-central`, 2부 PR-A)

`.github/scripts/resolve-config.mjs central`이 `config/dev.json`과 사람 입력 변수에서 선택 파라미터 7개(`SesIdentityArn`, `SesFromAddress`, `SsoAllowedDomains`, `AlarmTopicArn`, `CentralBusName`, `DlqOpsRoleArn`, `RemediationExecution`)를 **전부** 정해서 파일로 쓴다. 값이 어디에도 없으면 템플릿 기본값(빈 문자열 또는 `alarmops-central`·`false`)을 명시해 넘긴다. 변수를 지우면 파라미터가 "넘기지 않음"이 아니라 기본값으로 바뀐다(이전에는 스택에 이전 값이 남을 수 있었다).

키마다 주인은 한 곳이다.

| 파일에서 | 같은 이름의 사람 변수가 |
|---|---|
| `values` | 값이 같으면 경고(`shadowed-by-human-var`, 값은 안 찍는다), 다르면 배포 실패(`human-var-differs`) |
| `off` | 비어 있지 않으면 값이 같아도 실패(`human-var-on-off-key`) |
| `pending` (사람 입력 키가 아닌 키) | 있으면 그 값을 쓴다. 없으면 템플릿 기본값 |
| `pending` (사람 입력 키) | 사람 변수만 읽는다 |

- 배포는 설정 파일을 PR 시점 외에 **배포 시점에 다시 검사**한다(`checks`·`plan` 잡의 `check-config.mjs`, 그리고 해석기 자체).
- `plan`은 만든 변경 세트의 파라미터가 해석 결과와 같은지 비교하고, `apply`는 변경 세트의 파라미터를 처리된 템플릿의 `Parameters` 전체 이름과 비교하고(해석기가 관리하지 않는 파라미터는 이름만), 파일이 정하는 값이 파일과 같은지 본다. 사람 변수는 `apply`에서 다시 읽지 않는다.
- 해석기 출력에는 값도, 값의 해시도 없다. 성공은 `resolve-config ok <명령> names=N` 한 줄(앞에 이름·코드만 있는 경고)이고 실패는 `::error::resolve-config <이름> <코드>`다. 코드: `human-var-differs`, `human-var-on-off-key`, `human-var-opens`, `bad-format`, `account-mismatch`, `untrimmed-value`, `ses-pair`, `ses-domain-mismatch`, `param-missing`, `param-unexpected`, `param-differs`, `config-value-differs`와 검사기의 코드.
- `check-config.mjs`·`config-schema.mjs`·`resolve-config.mjs`를 바꾸는 PR은 security 검토 대상이다(검사를 약화시키거나 값을 출력할 수 있다).

설정 파일에 나오면 실패하는 **금지 키**는 `MOCK_API`, `E2E_ALLOW_MOCK` 두 개다(SETUP-VERCEL 8-3 마지막 행).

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
- `SSO_ALLOWED_DOMAINS`: 소문자 도메인을 쉼표로 구분. 공백·`*`·`@` 없음
- `SES_IDENTITY_ARN`: `arn:<파티션>:ses:<리전>:{CENTRAL_ACCOUNT_ID}:identity/<도메인>`. 도메인 identity만 받는다(이메일 identity 불가)
- `SES_FROM_ADDRESS`: 역할 주소(`noreply`, `no-reply`, `alarmops`, `alerts`, `notifications`, `ops`)만. 도메인은 identity 도메인과 같거나 그 하위 도메인
- `ALARM_TOPIC_ARN`: SNS 주제 ARN. `DLQ_OPS_ROLE_ARN`: IAM 역할 ARN
- `CENTRAL_BUS_NAME`: `[A-Za-z0-9._-]` 1~64자
- `REMEDIATION_EXECUTION`: `true` 또는 `false`
- `BUS_ALLOWLIST_GUARD`: `true`만(끄려면 `off`)
- `AWS_PARTITION`: `aws`, `aws-cn`, `aws-us-gov`

키 사이의 규칙: `SES_IDENTITY_ARN`과 `SES_FROM_ADDRESS`는 둘 다 `values`에 있거나 둘 다 없어야 한다(SETUP-VERCEL 8-3). `AWS_PARTITION` 값이 있으면 모든 ARN의 파티션이 같아야 한다.

> **dev 이메일:** 지금 dev 환경은 개인 주소의 이메일 identity를 쓴다(GO-LIVE 5-2). 설정 파일은 도메인 identity와 역할 주소만 받으므로, 도메인 identity를 인증하기 전까지 SES 두 키는 `pending`이고 GitHub·Vercel 변수로 계속 넣는다.

## 파일에 넣지 않는 것

값, 키 이름, `pending`·`off` 항목 모두에 같은 검사를 한다.

| 이유 코드 | 막는 것 |
|---|---|
| `aws-access-key`, `github-token`, `slack-token`, `google-secret`, `pem-block`, `jwt`, `url-credentials` | 비밀 모양 |
| `high-entropy` | 영숫자·`+/=` 32자 이상 연속이면서 문자와 숫자가 섞인 것 |
| `email` | `SES_FROM_ADDRESS`의 역할 주소 외 이메일 모양 |
| `sso-address` | `awsapps.com`, `portal.sso.*`, `identitycenter` 주소 |
| `externalid`, `uuid` | ExternalId(키·값에 `externalid`, `external_id`, `external-id`) 또는 UUID 모양 |
| `account-id` | 다른 숫자에 붙지 않은 12자리 숫자. `,`·`+`·`=`를 포함해 영숫자가 아닌 문자로 쪼갠 숫자(`1234,5678,9012`)도 같다 |
| `long-digits` | 13자리 이상 이어진 숫자(계정 ID를 품을 수 있다). 32자리 이상은 `high-entropy` |
| `human-input-key` | `values`에 있는 사람 입력 키 |

예외는 `GOOGLE_CLIENT_ID` 하나다. 값이 위 전용 형식에 **완전히** 맞을 때만 `account-id`와 `high-entropy`를 면제하고, 다른 규칙은 그대로 적용한다.

### 계정 ID 자리표시자

실제 계정 ID는 파일에 넣지 않는다. ARN 값의 계정 자리에는 `{CENTRAL_ACCOUNT_ID}`를 쓴다. 배포가 `CENTRAL_DEPLOY_ROLE_ARN`의 계정으로 바꿔 넣는다(2부 PR-A). 계정 ID는 비밀이 아니지만 노출되면 계정 열거·피싱·혼동된 대리인 시도의 표적 정보가 되고, 배포 때 이미 있는 값에서 얻을 수 있어 저장소에 둘 이유가 없다. 자리표시자는 ARN 키 세 개(`SES_IDENTITY_ARN`, `ALARM_TOPIC_ARN`, `DLQ_OPS_ROLE_ARN`)의 계정 자리에서만 허용한다.

## 검사

```
node .github/scripts/check-config.mjs [--dir <config 디렉터리>]
```

CI `infra` 잡이 저장소의 `config/`를 검사한다. 출력은 `config-check ok <파일> values=N pending=N off=N` 또는 `::error::config-check <위치> <이유 코드>`이고, 마지막 줄은 `config-check ok files=N` 또는 `config-check FAIL problems=N`이다. 종료 코드는 성공 0, 실패 1, 사용법 오류 2. 값은 출력하지 않는다. 깨진 JSON은 `invalid-json line=L col=C`만 낸다.

자동 검사는 모든 비밀·공개 곤란 값을 막지 못한다. 리뷰어가 config 변경 값을 직접 본다.
