# Integrations

| 항목 | 내용 |
|---|---|
| 경로 | Customers 고객 상세 `Integrations` 탭(`/customers/{id}/integrations`), 전체 목록 `/settings/integrations` |
| 목적 | CloudWatch(AWS 계정 + 역할 5개), Prometheus Alertmanager, Grafana 연동 상태와 첫/마지막 수신 |
| 페르소나 | 민재 P4-1(연결 확인), 준호 |


## 셸·범위 (D-33, `shell-scope.md`)
- 트리 필터를 쓰지 않는다. 고객 상세 탭은 그 고객 하나, Settings › Integrations는 전 고객 목록(읽기)이다.
- 읽기 먼저: 상태·토큰 접두는 읽기 전용. 변경 동작(Add, Rotate token, Check)은 버튼마다 고객 이름이 있는 확인(`Rotate token for Mirae Pay · Prometheus`).
- 연동은 고객 하나에만 닿는다. 전 고객에 닿는 연동 설정은 없다.
- 새 셸 시안은 아직 없다.

## 레이아웃
| 영역 | 내용 |
|---|---|
| 소스 카드 3개 | CloudWatch · Prometheus · Grafana — 상태, 마지막 수신, 24h 이벤트 수, 거절 수 |
| CloudWatch 계정 표 | Account(12자리) · Env · Reader · EventForwarder · AlarmWriter · TagWriter · Remediator(각 ✓ OK / ✕ Denied / – Not enabled / ? Unknown) · First event · Check |
| 웹훅 소스 | 이름, kind, endpoint URL(복사), 토큰 접두 `in_3f9a…`, Rotate token, Last received |
| 토큰 1회 표시 | 생성·회전 직후 모달에만 평문, "You won't see this again" |
| 설정 예시 | Alertmanager `webhook_configs` / Grafana contact point 스니펫 |

## 상태
| 상태 | 표시 |
|---|---|
| 빈 | 소스 없음 → "Add Prometheus" / "Add Grafana" |
| 대기 | 계정 연결 후 이벤트 없음 → "Waiting for first event" |
| 오류 | 422 ROLE_UPDATE_REQUIRED → "Stack v1.2 is outdated — update CloudFormation stack". 거절 → IngestRejection 최근 5건 |

## 동작 → API
| 동작 | API |
|---|---|
| 웹훅 목록 / 생성 | GET/POST `/customers/{id}/integrations` |
| 수정 / 삭제 | PATCH/DELETE `/integrations/{id}` |
| 토큰 회전 | POST `/integrations/{id}/rotate-token` |
| 계정 | GET/POST `/customers/{id}/accounts`, PATCH `/accounts/{id}` |
| 연결 점검 / 상태 | POST `/accounts/{id}/check` → GET `/accounts/{id}/status` |

## 미결
- 고객사 횡단 연동 목록 엔드포인트 없음(Settings › Integrations용)
- IngestRejection 조회 엔드포인트 없음

## MSP 공용 Slack 채널 (#39)

| 항목 | 내용 |
|---|---|
| 경로 | Settings › Integrations (`/settings/integrations`) |
| 목적 | MSP 자체 알림과 10시 요약이 가는 공용 Slack 채널을 등록·시험·켜기·끄기. 켠 채널이 하나도 없으면 틱에 MSP 목적지가 없다 |
| 대상 | 전 고객 범위 ADMIN만. OPERATOR·VIEWER·범위가 좁은 ADMIN은 "Not available for your role", 포털 사용자는 404 |
| 구현 메모 | API-CONTRACT "구현 메모 #39 MSP 공용 채널" (#257) |

### 레이아웃
| 영역 | 내용 |
|---|---|
| 상단 줄 | "n of 10 MSP channels", `Add channel` 버튼(10개면 `aria-disabled` + 이유 글) |
| 결과 줄 | 끝난 동작을 한 줄로(`role=status`, 포커스가 온다) |
| 추가 폼 | Slack channel ID 입력, 형식 안내(`C…` 공개 · `G…` 비공개 + 8~14자 대문자·숫자), 잘못된 값은 글로 거절(호출 안 함), "꺼진 채·미확인으로 생긴다" 안내 |
| 채널 목록 | Slack channel ID · State(●Enabled / ○Disabled) · Verification("Verified at … KST" / "Not verified") · 동작. 휴대폰(≤760px)에서는 카드 |
| 동작 | `Send test message` · `Enable…`/`Disable…`(확인창) · `Change ID…`(확인창, "꺼지고 검증이 지워진다" 경고) |
| 안내 | 채널 멤버는 직원 ADMIN·OPERATOR만(포털 사용자·게스트 금지, GO-LIVE 5-2의 5번). 켜기 전에는 MSP 목적지가 없다 |

### 상태
| 상태 | 표시 |
|---|---|
| 빈 | "No MSP channel yet" + 추가 안내 |
| 미확인 | `Enable…`이 `aria-disabled`, 옆에 "Send a test message first…" 글. 눌러도 아무것도 안 열린다. 서버가 409 `NOT_VERIFIED`로 한 번 더 막는다 |
| 시험 중 | 버튼이 "Sending…", 다시 눌러도 한 번만 나간다 |
| 시험 성공 | "The test message was sent… not enabled yet". 시험은 켜지 않는다 |
| 시험 실패(200 `ok:false`) | `reason`을 쉬운 영어로: `INVALID_DESTINATION`, `NOT_CONFIGURED`, `RATE_LIMITED`, `PROVIDER_REJECTED`(봇 초대 확인), `PROVIDER_ERROR`, `TIMEOUT`(10초), `CHANGED`. 코드는 보이지 않고 검증 상태는 안 바뀐다 |
| 429 | "Wait N seconds before sending another." (채널당 1분 1회, `retryAfterSec`) |
| 503 | "Slack is not set up on the server yet…" (`NOT_CONFIGURED`, 발송 시도 없음) |
| 10개 | 추가 버튼 꺼짐 + "The limit of 10 channels is reached"; 서버는 409 `LIMIT_EXCEEDED` |
| 마지막 켜진 채널 끄기 | 확인창 경고 "no MSP destination" |
| 중복 ID | 409 `ALREADY_EXISTS` → "already in the list" |

### 동작 → API
| 동작 | API |
|---|---|
| 목록 | GET `/notification-channels?scope=MSP` |
| 추가 | POST `/notification-channels` `{ scope:"MSP", kind:"SLACK_BOT", slackChannelId }` (항상 꺼진 채·미확인) |
| 켜기 / 끄기 | PATCH `/notification-channels/{id}` `{ enabled }` (켜기는 `verifiedAt` 필요) |
| ID 변경 | PATCH `/notification-channels/{id}` `{ slackChannelId }` (검증 지움·꺼짐) |
| 시험 발송 | POST `/notification-channels/{id}/test` (본문 없음) |
