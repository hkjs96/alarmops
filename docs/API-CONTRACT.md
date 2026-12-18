# API 계약

상태: 초안 (4일차). 콘솔과 백엔드는 이 문서만 보고 따로 개발한다. 바꿀 때는 이 문서를 먼저 고친다. 데이터 형태는 `docs/DATA-MODEL.md`를 따른다.

## 1. 경계 한눈에

```
고객 계정 EventBridge ──(EventForwarder, D-07)──▶ 중앙 이벤트 버스 ─▶ ingest-normalizer λ ─┐
Prometheus Alertmanager / Grafana ──HTTPS──▶ API Gateway ─▶ webhook-receiver λ ──────────┤
                                                                                          ▼
                                                                   SQS alert-events (+DLQ)
                                                                                          ▼
                                                              alert-consumer λ ─▶ Postgres(Prisma)
pg_cron(1분) ──HTTP──▶ POST /api/internal/tick (Vercel) ─▶ 그룹·인시던트·에스컬레이션·아웃박스
콘솔 화면 ──▶ /api/v1/* (Next.js route handler) ─▶ Postgres
콘솔 ──SQS send──▶ SQS alarm-commands (+DLQ) ─▶ alarm-engine λ ─▶ 고객 계정(Reader/AlarmWriter/TagWriter/Remediator)
Slack ──▶ POST /api/slack/interactive        문자·음성 업체 ──▶ POST /api/callbacks/{provider}
EventBridge 규칙 rate(1 minute) ──▶ monitor λ(감시자·10시 요약) ─▶ Postgres ─▶ Slack chat.postMessage · SES   (HTTP 경로 없음)
```

| # | 경로 | 호출자 → 받는 쪽 | 인증 | 근거 |
|---|---|---|---|---|
| B1 | EventBridge `CloudWatch Alarm State Change`, CloudTrail 태그·변경 이벤트 | 고객 계정 → 중앙 버스 → `services/ingest` | 버스 리소스 정책(고객 계정 ID 허용 목록) + EventForwarder 역할 | D-07, D-09 |
| B2 | `POST /ingest/v1/{source}` (`source` = `prometheus`·`grafana`) | 고객 Alertmanager/Grafana → API Gateway → `services/ingest` | 고객사 연동 토큰(§4) | D-06, org-tenant R5 |
| B3 | SQS `alert-events` | ingest λ → `alert-consumer` λ | IAM | D-09 |
| B4 | `POST /api/internal/tick` | pg_cron → `apps/console` | `Authorization: Bearer <TICK_SECRET>` | D-10, D-11 |
| B5 | `/api/v1/*` | 콘솔 화면 → `apps/console` | 세션 쿠키(Google SSO) | D-09 원칙 1 |
| B6 | `POST /api/slack/interactive` | Slack → `apps/console` | Slack 서명 | notification R6-1 |
| B7 | `GET /a/{signedToken}` (확인 링크) | 이메일·문자 수신자 → `apps/console` | HMAC 서명 토큰 | 기존 계약 |
| B8 | `POST /api/callbacks/{provider}` | 문자·음성 업체 → `apps/console` | 업체 서명/비밀(업체 미정) | D-11, notification 새 구현 2 |
| B9 | SQS `alarm-commands` | 콘솔·틱 → `services/alarm-engine` | IAM(콘솔 쪽 자격증명은 Vercel OIDC 역할, D-49 — 이전 Q-API-03) | D-05, D-08 |
| B10 | 알람 엔진 ↔ Postgres | `services/alarm-engine` → DB | DB 역할(엔진 전용 사용자) | §7 |
| B11 | EventBridge 규칙 `rate(1 minute)` → 감시자 Lambda → DB·Slack·SES | 중앙 계정 내부 → `services/` | Lambda 권한(규칙만 호출), DB 사용자 `alarmops_monitor`. **HTTP 경로 없음**(내부 전용) | D-44, D-46, D-66 보충, §5.2 |

"큐는 SQS 하나"(D-09 원칙 2)는 큐 기술이 SQS 하나라는 뜻으로 읽고 큐 2개(+각 DLQ)를 둔다. 해석이 틀리면 Q-API-01에서 바로잡는다.

## 2. 공통 규칙

| 항목 | 규칙 |
|---|---|
| 기본 경로 | 콘솔 API `/api/v1`. 내부·외부 콜백은 버전 없음 |
| 형식 | JSON, UTF-8, 필드 camelCase, 시각 ISO-8601 UTC(`Z`) |
| 페이지네이션 | 커서 방식 `?limit=50&cursor=<opaque>`(limit 최대 200). 응답 `{ items, nextCursor }`. 정렬은 서버에서 한 뒤 자른다(known-bugs 9-1, 9-2) |
| 필터 | `?customerId=&status=&severity=` 등. 빈 파라미터는 무시(9-6) |
| 범위 필터 (D-33) | 범위가 있는 모든 목록은 slug 파라미터 `?customer=&project=&service=`와 `mine=1`을 같은 뜻으로 받는다(§8.0). `project`는 `customer`가, `service`는 `project`가 있어야 한다(없으면 400 `VALIDATION_FAILED`). slug 형식 `^[a-z0-9][a-z0-9-]{0,63}$`. **모르는 slug와 범위 밖 slug는 같은 404 `NOT_FOUND`, 같은 본문**(403 금지). slug 해석은 호출자 범위 안에서만 한다(범위 밖 고객을 먼저 찾고 나서 거부하는 순서 금지 — 응답 시간 차이). 기존 `customerId`는 그대로 받는다. `mine=1`은 서버가 **세션 사용자**로 계산한다(클라이언트가 보낸 사용자·연락처 id를 받지 않는다). `customer`와 함께 오면 `customer`가 이긴다 |
| 조회 경로의 404 (D-33, security R-1·R-5) | **조회(GET) 경로에서 범위 밖은 언제나 404이고 403을 쓰지 않는다**: 단건(`/incidents/{id}`와 하위 `/timeline`·`/notifications`, `/resources/{id}`, `/contacts/{id}` 등), 범위 필터가 붙은 목록, `/scope-tree`. 없는 ID·없는 slug와 볼 수 없는 ID·slug는 **구별할 수 없어야 한다**: 같은 상태 코드 404, 같은 본문(`code: NOT_FOUND`, 같은 `message`, `details: {}`), 같은 헤더 집합, 리다이렉트·정규 경로 안내 없음. `requestId`만 다르다. 응답 시간으로도 구별되지 않게 범위 조건을 조회 쿼리 안에 넣는다(조회 후 비교 금지). 403은 **볼 수 있는 대상에 대한 쓰기**가 역할 부족일 때만 쓴다. MSP 직원·포털 사용자 모두에 적용되고, backend PR 관문 테스트로 고정한다: 같은 요청을 "다른 고객의 slug/ID"와 "없는 slug/ID"로 보내 본문이 `requestId`를 빼고 바이트 단위로 같아야 한다 |
| 미매핑 계정은 내부 전용 (security R-2) | (#338 뒤 새 미매핑 데이터는 생기지 않고 과거 행만 있다) 미매핑(unmapped) 계정 인시던트, 목록 응답의 `unmapped[]` 배너, `outside.unmapped`, 항목의 `awsAccountIds`, `/unmapped-accounts/*`는 **INTERNAL(MSP) 사용자에게만** 준다. 고객(포털) 사용자에게는 각각 404 / 빈 배열 / 0 / 빈 배열이다. 미매핑 계정은 어느 고객 것인지 모르는 상태라 다른 고객의 계정 ID·알림 건수가 될 수 있다 |
| ID in URL | 리소스 키처럼 `/`·`:`가 들어가는 값은 base64url(9-4) |
| 범위 | 모든 조회에 서버가 구한 customerId 집합(프로젝트·서비스 범위 사용자는 그 하위) 적용. 목록·수치(`counts`, `outside`, 트리의 `openIncidents`·`callHealth`)도 같은 범위로 계산한다. 범위 밖은 **404**(존재를 드러내지 않음, org-tenant R3-3, 위 "조회 경로의 404"). 범위 안 대상에 대한 쓰기가 역할 부족이면 403. MSP 직원의 범위는 전 고객이다(기본 보기 All customers, D-34) — `mine`은 권한이 아니라 필터다 |
| 낙관적 잠금 | 수정 요청은 `If-Match: <version>` 필수인 리소스: Incident, ManagedAlarm, PagingConfig, ResponderTemplate, ThresholdDefault. 불일치 409 `VERSION_CONFLICT` |
| 멱등 | 생성·상태 변경 POST·PUT·DELETE는 `Idempotency-Key` 헤더 허용(24시간 보관). 같은 키 재요청은 첫 응답 재생. 키는 **사용자 + 현재 범위·역할 + 메서드 + 경로 + `If-Match` + 본문 해시**에 묶인다: 같은 키를 다른 요청에 쓰면 422 `IDEMPOTENCY_KEY_REUSED`(실행하지 않음), 역할·범위가 바뀐 뒤에는 재생하지 않고 새로 판정한다. 성공(2xx) 응답만 저장한다. `preview: true` 요청(읽기 전용)은 저장하지 않는다. 사용자당 살아 있는 키는 최대 200개이고 넘으면 가장 오래된 것부터 버린다(버려진 키의 재요청은 새 요청으로 실행되며 `If-Match`·버전이 중복 적용을 막는다). **재생 응답에는 `undoToken`이 없다**(SQL 보안 검토 R-7): 토큰은 첫 응답으로만 나가고 멱등 저장소에는 본문에서 뺀 채 저장한다. 첫 응답을 잃은 클라이언트는 재생으로 Undo할 수 없다(첫 토큰은 5분 동안 그대로 유효). **연락처 값이 든 응답을 내는 라우트(연락처 공개 D-35, 연락처 목록·내보내기)는 `replayable: false`로 등록한다** — 재요청은 재생되지 않고 다시 실행·감사된다. 만료된 키는 틱이 전 사용자 대상으로 지운다 |
| 입력 문자 | 경로·질의·헤더·본문 어디든 NUL(`\u0000`)이 있으면 400 `VALIDATION_FAILED`. 경로의 id 자리는 제어 문자가 없고 200자 이하여야 한다(아니면 400). 커서는 `{ t: ISO 시각(toISOString 형식, 0000년 제외 — Postgres에 0년이 없다, issue #10 P-2), id: 위 규칙의 id }`만 받는다(아니면 400 `cursor`). 이 판정은 요청 문자만 보고 저장소를 부르기 전에 끝나므로 500이 되지 않고, 대상이 있는지와 무관하게 같은 응답이다(SQL 보안 검토 R-5). 형식이 맞는 id의 "없음/남의 것"은 지금처럼 404 |
| 감사 | 쓰기 요청은 모두 AuditLog 1행 |

### 오류 형식
```json
{ "error": { "code": "VERSION_CONFLICT", "message": "Incident was updated by someone else.", "details": {}, "requestId": "req_..." } }
```

| HTTP | code 예 | 쓰임 |
|---|---|---|
| 400 | `VALIDATION_FAILED` | 본문·쿼리 형식 오류. `details.fields[]` |
| 401 | `UNAUTHENTICATED` | 세션·토큰·서명 없음/불일치 |
| 403 | `FORBIDDEN`, `ROLE_REQUIRED`, `PORTAL_GRANT_REQUIRED`, `CAPABILITY_DISABLED` | 역할·포털 권한·고객 선택 기능(AlarmWriter 등) 꺼짐 |
| 403 | `NOT_PARTY` | 대타·교환 요청: OPERATOR가 요청 구간의 당번(요청)이나 받는 사람(수락·거절)이 아님. ADMIN은 해당 없음(D-41 예외) |
| 404 | `NOT_FOUND` | 없음 또는 범위 밖 |
| 403 | `NOT_A_RESPONDER` | 연락처 열람: 그 고객의 Responder가 아니고 ADMIN도 아님(D-35) |
| 422 | `EMERGENCY_REASON_REQUIRED` | 연락처 비상 열람: Responder가 아닌 ADMIN이 `reason` 없이(또는 공백만) 호출(D-35) |
| 409 | `VERSION_CONFLICT`, `ALREADY_EXISTS`, `INVALID_TRANSITION`, `TAG_WINS`, `NOT_SUPPORTED` | 경합, 중복 생성(4b5b079), 상태 전이 불가, 리소스 태그가 값 결정(D-08) |
| 409 | `WOULD_BE_UNREACHABLE`, `IN_USE`, `FROM_TEMPLATE` | Responders 쓰기: 고객이 UNREACHABLE이 됨(`?confirmUnreachable=true`로 확인 후 실행; 템플릿 변경·연결·해제는 확인 플래그 없이 거절, D-64) / 단계가 그 사람을 지정함 / 템플릿에서 온 직원(§8.3 Responders) |
| 413 | `PAYLOAD_TOO_LARGE` | 수집 본문 1MB 초과 |
| 422 | `ROLE_UPDATE_REQUIRED` | 고객 스택이 옛 버전 |
| 409 | `OVERRIDE_OVERLAP`, `SHIFT_CHANGED`, `OVERRIDE_NOT_PENDING` | 대타·교환 요청: 수락된 다른 요청과 구간이 겹침(`details.overrideId`) / 수락 시점에 당번이 요청 때와 달라짐(`details.range`: `PRIMARY`\|`SWAP`, 당번을 알 수 없는 옛 행 포함) / 이미 처리됐거나 만료됨(`details.status`: `ACCEPTED`\|`DECLINED`\|`CANCELLED`\|`EXPIRED`) |
| 409 | `PREVIEW_STALE`, `CUSTOMER_TERMINATED`, `BUS_ALLOWLIST_PENDING` | 미리보기 뒤 대상이 바뀜(`previewHash` 불일치, 아무것도 쓰지 않음, 다시 미리보기). 해지 고객에 대한 쓰기(템플릿 연결 등, D-64). `BUS_ALLOWLIST_PENDING`: 중앙 버스 허용 목록에서 아직 빠지지 않은 계정의 삭제(`DELETE /accounts/{id}`, D-68. `?disable=true`로 비활성화하면 엔진이 제거한 뒤 삭제할 수 있다) |
| 409 | `MUTED_BY_MAINTENANCE` | 수동 Escalate: 점검 창이 덮고 SEV-1이 아님. `details.mutedUntil`(D-17) |
| 422 | `SEND_CAP_EXCEEDED` | 호출 순서 저장: 인시던트 1건이 한 바퀴 60건 또는 1시간 120건을 넘김. `details { perCycle, perHour, limits }`(D-38). 템플릿 변경·연결(D-64)에서는 `details { customerIds, blocking }`이고, 한도 두 가지가 함께 걸리면 `RESPONDER_LIMIT_EXCEEDED`가 먼저다 |
| 422 | `RESPONDER_LIMIT_EXCEEDED` | 호출 순서 저장: `ALL_RESPONDERS` 단계인데 Pageable Responder가 20명 초과. `details { field, responders, limit }`. Responder를 늘리는 쓰기(§8.3 Responders POST·PATCH)도 같은 규칙(`sendCapViolation`)으로 거부한다(11/12). 이 API 밖에서 늘어난 사람은 엔진이 열릴 때 줄인다(아래 한도표, D-38) |
| 422 | `IDEMPOTENCY_KEY_REUSED` | 같은 `Idempotency-Key`를 다른 요청(메서드·경로·`If-Match`·본문)에 사용 |
| 422 | `CROSS_CUSTOMER`, `NOT_PAGEABLE` | 단계 대상이 다른 고객의 사람·로테이션 / Notify-only 사람 |
| 429 | `RATE_LIMITED` | **응답 헤더 `Retry-After: <초>`**와 같은 값의 `details.retryAfterSec`. 현재 쓰임: 수동 Escalate(인시던트당 60초에 1회), 콘솔 `GET /auth/session`(주소당 120회·세션당 30회 / 60초, 인스턴스별 메모리 카운터) |
| 503 | `BUSY` | 템플릿 변경·연결·해제, 그리고 로테이션 생성·수정·삭제, 오버라이드 요청·수락·거절, 직원-Contact 연결·해제(`PATCH /users/{id} { contactId }`) 중 DB 교착·직렬화 실패·잠금 대기 초과(55P03)·문장 시간 초과(57014)·외래 키 경합(23503 중 `Responder_contactId_fkey`·`ResponderTemplateMember_contactId_fkey`만, 저장 중 연락처가 지워짐. 로테이션 쓰기는 `RotationMember_contactId_fkey`·`RotationPin_contactId_fkey`만, 오버라이드 쓰기(요청·수락·거절)는 `Override_contactId_fkey`·`Override_fromContactId_fkey`만. 직원-Contact 연결은 23503 해당 없음(500). 다른 제약의 23503은 다시 보내도 같으므로 500)(D-64). 쓴 것 없음(롤백), `Retry-After: 1`, 같은 요청을 다시 보낸다 |
| 503 | `NOT_CONFIGURED` | 필수 비밀 미설정(fail-closed, org-tenant 새 구현 1, oncall R4-8) |

메시지는 영어(D-01).

### 한도 (D-38, 값은 `packages/core/src/limits.ts`)

| 대상 | 값 | 넘으면 |
|---|---|---|
| 호출 순서: 단계 수 / `atMin` / `repeatCount` | 12 / 0~1440분, 단계마다 앞 단계보다 커야 함 / 0~5 | 400 `VALIDATION_FAILED` |
| 인시던트 1건의 발송: 한 바퀴 / 1시간(반복 포함) | 60건 / 120건 | 저장 시 422 `SEND_CAP_EXCEEDED`. 저장 뒤 Responder가 늘어 넘게 되면 엔진이 인시던트를 열 때 한도까지 줄인다. 순서: ① 여러 명 단계의 **채널**(이메일 → Slack DM. SMS·음성·Slack 채널 글은 빼지 않음) → ② 가장 큰 단계의 **사람**(Responder 순서의 끝부터, 근무 중인 사람 제외) → ③ 더 줄일 수 없으면 **단계 통째**(마지막 `ALL_RESPONDERS` 단계부터. `PERSON`·`ROTATION` 단계는 `ALL_RESPONDERS` 단계가 하나도 안 남았을 때만 뒤에서부터) → ④ 1시간 한도는 반복 횟수. 타임라인 `Send limit applied…`에 빠진 채널, 단계별로 빠진 사람, **통째로 빠진 단계와 그 단계의 사람**, **어느 단계에서도 호출되지 않게 된 사람**(`Not paged in ANY step: …`, 근무자는 `(on shift)` 표시)이 이름으로 남는다. 이벤트 `data`에는 `dropped`·`droppedChannels`·`droppedSteps`·`unreached` 전체가 들어간다(내부 전용) |
| `ALL_RESPONDERS` 한 단계가 닿는 사람 | 20명 | 저장 시 422 `RESPONDER_LIMIT_EXCEEDED`. 엔진은 20명만 호출: **지금 근무 중인 사람 먼저, 그다음 Responder 순서**(`order`, 같으면 contactId. `order`가 유한한 숫자가 아니면 — `NaN`·`null`·문자열 — "없음"으로 보고 맨 뒤). **근무 중인 사람이 20명을 넘으면 근무자도 Responder 순서의 끝부터 빠진다**("근무자는 항상 남는다"가 아니라 "20명까지 먼저 남긴다"). 빠진 사람은 타임라인에 이름으로 남고, 근무자면 `(on shift)`가 붙는다 |
| Ack 뒤 재알림 | 12회 | 더 보내지 않음 |
| 수동 Escalate | 인시던트당 60초에 1회 | 429 `RATE_LIMITED` + `Retry-After` |
| 일괄 처리 항목 | 200 | 400 |
| Undo 토큰 | 5분, 누른 사람만, 1회 | 404 |
| `Idempotency-Key` | 24시간, 사용자당 200개 | 오래된 것부터 버림 |
| 틱 아웃박스 | 업체 종류(Slack·SMS·음성·이메일)마다 틱당 50건, 동시 5건(그 틱에 업체가 한 번도 응답하지 않은 동안은 **서로 다른 수신자** 5명까지, 아래 "업체 무응답"), 호출 타임아웃 10초 | 남은 잡은 다음 틱(원래 만기 유지) |
| 틱 응답 시간 | 예산 45초 + 호출 타임아웃 10초 + 결과 기록 1초, **60초 이하** | 더 큰 예산·타임아웃 설정은 60초에 맞게 줄여서 쓴다. 저장소 호출이 돌아오지 않아도 60초 이하다(보안 4차 N-33): 단계 밖의 네 호출 `claimTick`·`loadPolicy`·`outboxBacklog`·`writeHeartbeat`은 각각 최대 5초(`STORE_CALL_TIMEOUT_MS`, 틱 끝에 가까우면 더 짧게) 기다린다. `claimTick` 무응답 → 그 틱은 아무것도 하지 않고 오류 1건으로 끝난다(하트비트 없음 → 정체로 잡힘). `loadPolicy` 무응답 → 그룹·자동 해소·에스컬레이션 단계는 건너뛰고(하트비트 `ERROR`) **아웃박스는 보낸다**. `outboxBacklog` 무응답 → notify 하트비트 `ERROR`. `writeHeartbeat` 무응답 → 오류 1건, 행이 갱신되지 않아 정체로 잡힘. 앞 단계가 예산을 넘겨 아웃박스가 늦게 시작하면 남은 시간의 절반까지만 새 호출을 시작하고 타임아웃도 그만큼 줄인다(2초 미만이 남으면 보내지 않는다 → `DEGRADED`). SQL 어댑터는 `statement_timeout`을 5초 아래로 둔다(`packages/store-sql`: 트랜잭션마다 `SET LOCAL statement_timeout = 4500`, `lock_timeout = 3000`, 연결 기본값도 같다. 실제 Postgres에서 4.5초 취소·3초 잠금 포기를 테스트한다). 실행기는 `now`를 넘기지 않거나 실제 시계를 넘긴다(보안 5차 N-40: 멈춘 시계로는 시간 제한이 줄지 않는다) |
| 발송 재시도 | 5회(30초·1·2·5·10분) | `FAILED` + NotificationLog `GAVE_UP` |
| 업체 오류 문구 | 마스킹 전에 300자로 자르고, 저장은 **가린 발췌 120자**(`STORE_PROVIDER_TEXT=false`, 기본). `true`면 가린 300자 | 잘림. D-39(임시) |

## 3. 정규화 알림 이벤트 (SQS `alert-events` 본문)

ingest λ가 소스별 페이로드를 아래 하나로 바꿔 넣는다. consumer는 이 스키마만 안다.

```json
{
  "schemaVersion": 1,
  "dedupKey": "2026-11-09T03:12:00Z#a1b2c3d4",
  "source": "CLOUDWATCH",
  "sourceId": null,
  "customerId": "cus_123",
  "customerResolvedBy": "ACCOUNT_MAP",
  "awsAccountId": "123456789012",
  "region": "ap-northeast-2",
  "fingerprint": "cloudwatch:123456789012:i-0abc#CPUUtilization",
  "fingerprintVersion": 1,
  "state": "FIRING",
  "previousState": "OK",
  "eventType": "STATE_CHANGE",
  "severity": "SEV_3",
  "severityRaw": "SEV-3",
  "resource": { "type": "EC2", "key": "i-0abc", "name": "web-1", "arn": "arn:aws:ec2:..." },
  "metric": { "key": "CPUUtilization", "namespace": "AWS/EC2", "value": 91.2, "threshold": 80, "comparison": ">" },
  "alarm": { "name": "[EC2] web-1 CPU (TagName: i-0abc)", "arn": "arn:aws:cloudwatch:...", "managed": true },
  "title": "web-1 CPU high",
  "reason": "Threshold Crossed: 1 datapoint [91.2] ...",
  "occurredAt": "2026-11-09T03:12:00Z",
  "receivedAt": "2026-11-09T03:12:02Z",
  "parseError": null,
  "raw": { }
}
```

| 필드 | 규칙 | 근거 |
|---|---|---|
| dedupKey | RawEvent UQ. SQS 재전달·EventBridge at-least-once 흡수 | fingerprint F-3, G-8 |
| customerId | **ingest가 신뢰 경로로만** 정한다: CloudWatch는 이벤트 봉투의 `account` → CloudAccount, 웹훅은 토큰 → IntegrationSource. 본문 값은 쓰지 않는다. 미매핑이면 null | backend 지침, org-tenant R5-5 차단 |
| customerResolvedBy | `ACCOUNT_MAP`, `SOURCE_TOKEN`, `UNMAPPED` | |
| fingerprint | DATA-MODEL Alert.fingerprint 규칙(임시, Q-DM-04) | |
| eventType | `STATE_CHANGE`만 판정 대상. 그 외 `CONFIG_CHANGE`는 이력만 | suppression S-2 |
| severity | CloudWatch 우리 알람: 설명 JSON → 레지스트리. 그 외: `sev-n` 패턴 → SeverityMapping 표(D-18) → 기본(Q-DM-08) | severity V-4 |
| raw | 64KB 상한, JSON 유지 | known-bugs 1-4 |

- 메시지 속성: `customerId`, `source`. 가시성 타임아웃 > consumer 처리 예산(known-bugs 6-9). DLQ maxReceiveCount 5, DLQ 1건 이상이면 경보(D-10, known-bugs 10-1).
- consumer 처리 순서: RawEvent INSERT(ON CONFLICT dedupKey → 종료) → Alert upsert(COALESCE) → 억제 판정(S-3: SEV-1 면제 → 점검 창(D-17) → flapping → dedup → auto-pause) → 결정 기록 → NOTIFY/DEFER면 그룹 배정(G-2, G-3). 판정은 `occurredAt` 기준(S-4). 실패는 fail-open(S-12).

### 3.1 소스 → 정규화 대응

| 소스 | 입력 | 지문 키(임시) | 상태 |
|---|---|---|---|
| CloudWatch | EventBridge `detail` | `{account}#{resource or alarmArn or alarmName}#{metricKey}` | ALARM→FIRING, OK→RESOLVED, INSUFFICIENT_DATA |
| Prometheus Alertmanager | webhook v4 `alerts[]` (배치 분리) | `alerts[].fingerprint` 필수, 없으면 `alertname`+정렬 라벨 해시 | firing/resolved |
| Grafana unified | `alerts[]` + `orgId` | 위와 같음, 접두 `grafana` | `paused`/`nodata` → INSUFFICIENT_DATA |

Grafana legacy, PagerDuty, generic은 PoC 범위 밖(fingerprint 제안 4).

## 4. 웹훅 수집 (B2)

| 항목 | 내용 |
|---|---|
| 요청 | `POST /ingest/v1/prometheus` 또는 `/grafana`, 본문은 공급자 원형 |
| 토큰 | `Authorization: Bearer in_<hex>` 우선, 헤더를 못 붙이는 공급자는 `?token=` 허용. SHA-256 후 `IntegrationSource.tokenHash`와 constant-time 비교 |
| 공용 토큰 | 없음. 토큰 없거나 불일치 401 + IngestRejection |
| 제한 | 1MB 초과 413. `source` 경로와 IntegrationSource.kind 불일치 400 |
| 응답 | `202 { "accepted": n, "rejected": m }` — SQS 적재까지만 동기 |
| 멱등 | dedupKey = hash(sourceId, fingerprint, startsAt, status) |

**고객 상태별 수집 (D-43, 구현됨 — 이슈 #19).** 웹훅(B2)과 EventBridge(B1) 모두 같다. 인시던트는 수집이 아니라 틱 ①이 만든다: `SUSPENDED`는 평소처럼 큐에 넣고 틱이 `pagingSuppressed`로 열며 잡을 만들지 않는다. `TERMINATED`는 큐에 넣지 않고 `OffboardResidual`만 올린다(웹훅 `202 {accepted, rejected}`의 `accepted`는 정규화된 건수). 상태는 캐시하지 않고 매 호출 읽는다. 토큰·계정 검사는 상태와 무관하게 먼저 한다.

| `Customer.status` | 수집 | 인시던트 | 호출 |
|---|---|---|---|
| `ACTIVE` | 평소대로 | 만든다 | 한다 |
| `SUSPENDED` | 받는다(202) | 만든다. `Incident.pagingSuppressed = 'CUSTOMER_SUSPENDED'` | 안 한다(MSP 포함). 업무 시간 요약에 집계 |
| `TERMINATED` | 받는다(202, 공급자가 재시도하지 않도록) | 만들지 않는다. `OffboardResidual`에 계정·소스별 마지막 수신 시각·건수만 남긴다 | 안 한다. 업무 시간에 "정리 필요" 알림(MSP) |

**계정 상태별 수집 (#338, D-71).** B1(EventBridge)만 해당한다. 웹훅(B2)은 소스 토큰으로 고객이 정해지므로 바뀌지 않는다. 판정 순서는 위에서 아래로 처음 맞는 것이다.

| 순서 | 조건 | 결과 | 거절 기록(IngestRejection.reason) |
|---|---|---|---|
| 1 | CloudAccount 행 없음(미매핑) | 큐에 넣지 않음. 고객 상태는 조회하지 않음 | `account_unmapped` (customerId null) |
| 2 | 고객 `TERMINATED` | 큐에 넣지 않음. `OffboardResidual`(`aws:{account}`)만 올림(D-43) | 없음 |
| 3 | `connectionPurgedAt` 있음(고객 ACTIVE·SUSPENDED) | 큐에 넣지 않음 | `account_purged` (disabled보다 우선) |
| 4 | `disabled`(고객 ACTIVE·SUSPENDED) | 큐에 넣지 않음 | `account_disabled` |
| 5 | 그 밖 | 큐에 넣음(SUSPENDED는 틱이 호출 없이 인시던트 생성) | 없음 |

- 거절한 이벤트는 인시던트·Slack·RawEvent 원문을 남기지 않는다. 남는 것은 지표 `IngestAccountRejected`(차원 `source`, `reason`만, 계정 ID 없음), 경고 로그 `ingest.account_rejected`(계정 ID 포함), IngestRejection이다. IngestRejection은 함수 인스턴스(컨테이너)별로 같은 계정 1시간에 1건이다(인스턴스 메모리 창이라 동시 실행·콜드 스타트마다 1건씩 더 생길 수 있다). 지표와 로그는 이벤트마다 남는다. 기록 실패는 예외를 던지지 않고 `ingest.rejection_record_failed` 경고로 남긴다.
- 계정 상태(고객 ID 포함)는 인스턴스별 5분 캐시라 비활성·재활성은 최대 5분 늦게 반영된다. "계정 없음"도 캐시하므로 콘솔에 새로 등록한 계정도 최대 5분은 `account_unmapped`로 거절될 수 있다. 조회가 실패하면 만료 후 30분까지는 이전 값을 쓰고(이 동안은 5분보다 늦을 수 있다), 30분을 넘었거나 값이 없으면 오류를 던진다(#376). EventBridge는 수집 Lambda를 비동기로 호출하므로 함수 오류는 Lambda 비동기 재시도(기본 최대 2회, 몇 분 안)만 받고 그 뒤 버려진다. 수집 규칙의 재시도(최대 10회·1시간)·규칙 DLQ는 Lambda가 호출을 받지 못한 전달 실패에만 쓰인다. 그래서 DB 장애가 약 30분을 넘기면 그동안의 이벤트는 잃는다. 캐시가 없는 인스턴스(콜드 스타트, 처음 보는 계정)는 바로 오류를 던지므로 DB 장애가 몇 분만 이어져도 그 이벤트를 잃는다(함수 실패 목적지는 #405). 거절 기록(IngestRejection) INSERT가 실패하면 같은 계정은 1분간 다시 시도하지 않는다. TERMINATED 고객 상태는 45초 캐시한다.
- 고객 상태 조회가 실패하면: 계정이 비활성·삭제면 거절하고(닫는 쪽), 정상이면 큐에 넣고 `customer_status_lookup_failed`를 남긴다.
- 거절한 원문은 저장하지 않아 되살릴 수 없다. 오판은 `IngestAccountRejected`의 reason별 급증과 IngestRejection으로 찾는다. 중앙 경보 `alarmops-ingest-account-unmapped`(#408)가 `account_unmapped`만 본다(네임스페이스 `AlarmOps/Ingest`, 차원 `source=CLOUDWATCH`·`reason=account_unmapped`, 5분 합계 1 이상이 4개 중 3개). 새 계정의 5분 캐시 거절은 최대 연속 2개 구간이라 이 경보를 울리지 못한다. `account_disabled`·`account_purged`는 해지 뒤 예상되는 거절이라 경보가 없다.

## 5. 1분 틱 (B4)

`POST /api/internal/tick` — 콘솔 앱 안의 라우트(`apps/console/src/app/api/internal/tick/route.ts`, Node 런타임, 세션 없음). D-23: pg_cron + pg_net이 매분 호출한다. 실행기는 실제 시계를 쓰고(N-40) 저장소는 `packages/store-sql`(DB `now()` 기준, R-2). 업체 발송기는 아직 없어 잡은 `NOT_CONFIGURED`로 아웃박스에 남는다.

```sql
-- Supabase (D-23). 비밀은 Vault에 두고 SQL에 평문으로 쓰지 않는다. 호출 타임아웃은 60초 이상(§5 "예산").
select cron.schedule('alarmops-tick', '* * * * *', $$
  select net.http_post(
    url     := 'https://<console-host>/api/internal/tick',
    headers := jsonb_build_object('content-type', 'application/json',
                 'authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'tick_secret')),
    body    := jsonb_build_object('scheduledAt', to_char(date_trunc('minute', now()) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:00"Z"')),
    timeout_milliseconds := 60000);
$$);
```
등록은 `db/sql/tick-cron.sql`(멱등, 다시 실행해도 1개)이 한다. 위 본문이 바뀌면 스크립트와 `db/scripts/test-tick-cron.mjs`가 함께 바뀐다. dev DB는 dev-db 워크플로가 마이그레이션 뒤 이 스크립트를 실행한다(`.github/scripts/register-tick.mjs`, GitHub 변수 `CONSOLE_ORIGIN`, environment `dev`).

AWS 이전 때는 이 호출 1곳을 EventBridge Scheduler로 바꾼다(D-23).

| 항목 | 내용 |
|---|---|
| 인증 | `Authorization: Bearer <TICK_SECRET>`, constant-time(양쪽 SHA-256 비교라 길이도 드러나지 않음). 비밀 미설정·32자 미만 503 `NOT_CONFIGURED`(fail-closed), 틀림·없음 401. 미들웨어의 세션 검사 대상이 아니다(공개 경로, 이 비밀이 유일한 자격) |
| 본문 | `{ "scheduledAt": "2026-11-09T03:13:00Z", "jobs": ["group","escalation","notify","reconcile","retention"] }` (생략 시 전부) |
| 멱등 | `scheduledAt`(분 단위)별로 `TickClaim` 선점. 같은 분 중복 호출은 `200 {"skipped":"duplicate"}`. 겹친 실행은 행 단위 낙관적 잠금으로 안전(oncall R4-5) |
| 시계 (SQL 보안 검토 R-2) | 틱은 먼저 저장소 시각(DB `now()`)을 묻는다. 실행기 시계가 **30초 넘게** 다르면 아무것도 하지 않고 `200 {"skipped":"clock-skew","clockSkewMs":n}`(실행기 − 저장소)을 돌려주며, 요청된 작업의 하트비트를 `ERROR` + `lastFinishedAt = null`(→ `/health`에서 stale)로 남긴다. 저장소도 `claimTick`에서 같은 판정을 한 번 더 한다. 30초 안이면 그룹 닫기·수집, 에스컬레이션 만기, 점검 창 판정, 타임라인·로그 시각은 모두 **저장소 시각**(실행기 시계 + 측정한 차이)으로 한다. 저장소는 호출자가 준 시각을 그대로 믿지 않는다: 새 페이지·Undo로 되살린 페이지의 만기는 `LEAST(받은 시각, now())`, 점검 보류(`releaseJob`)는 `now() + 10분`까지, 만기 목록은 `now()`를 넘겨 보지 않고, 하트비트 시각도 `now()`를 넘지 않는다. 그래서 시계가 빠른 실행기·API 서버는 페이지를 이르게 보내지도, 미래로 미뤄 두지도 못한다 |
| 처리 | ① group: `closeAt ≤ now`인 OPEN 그룹 Close → grace 5초 경과분 Collect/Finalize → 인시던트 병합(I-3, 6시간 상한) → INITIAL 잡 생성. stale 그룹 sweep(G-6) ② escalation: 아래 표 ③ notify: 아웃박스 드레인 — 아래 "아웃박스 드레인", Slack 다이제스트(R2) ④ reconcile: 5분마다 인시던트 정합성 점검(I-6) → alarm-commands에 `CHECK_ALARM_LIVENESS` 발행 |
| 응답 | `200 { "group": {...}, "escalation": {"checked":n,"escalated":n,"muted":n,"suppressed":n}, "notify": {"sent":n,"failed":n,"retried":n,"skipped":n,"deferred":n,"released":n,"timeouts":n,"unanswered":["SMS"],"dueUnattempted":n,"dueSev1Unattempted":n,"probeCursor":{"SMS":"<customerId>"}}, "truncated": bool, "durationMs": n }` |
| retention (D-45) | 하루 한 번(KST 날짜를 `RetentionClaim`으로 선점; 같은 날 이후 틱은 아무것도 안 함). 응답 `retention: { ran, customers, stages, rows, partial, errors[] }`는 실행된 틱에만 있다. 대상 = TERMINATED이고 hold 아닌 고객: 단계 CONNECTIONS(오프보딩 완료 즉시) / RETURN_PERIOD(+30일) / AUDIT_EXPIRY(+2년) / SLA_EXPIRY(+5년), 모두 `statusChangedAt` 기준, 기간은 `RETENTION_*_DAYS`(하한 7/90/365일, 미만이면 무시하고 경고; 콘솔 앱에는 아직 연결 안 됨 = 기본값 적용). 기한은 DB 시계로 문장 안에서 다시 확인한다. 틱 끝에서 최대 8초만 쓴다; 시간 안에 못 끝나면 날짜 선점을 돌려줘 다음 틱이 이어간다. 실패한 고객은 다음 날 다시 시도. 하트비트는 실제로 일한 날에만 쓰고, 오래돼도 stale로 보지 않는다(마지막 실행이 ERROR면 degraded) |
| heartbeat | 작업별 `TickHeartbeat` 갱신. 3분 정체 경보(Q-DM-17). 상태는 `OK` / `ERROR` / `DEGRADED`. **notify는 오류가 없어도, 만기가 된 SEV-1 호출이 한 번도 시도되지 않은 채 남아 있으면 `DEGRADED`**다(예산 소진, 업체 무응답). `notify.unanswered`는 그 틱에 타임아웃만 있고 응답이 한 번도 없던 레인이다(표시용 — 레인은 닫히지 않는다). 상태 점검은 `stale` 또는 `degraded`면 정상으로 보고하지 않는다 |
| 예산 | **응답은 작업 예산(45초) + 호출 타임아웃(10초) + 결과 기록 1초 이내, 최대 60초.** 예산이 지나면 새 호출을 시작하지 않고, 이미 시작한 호출은 타임아웃까지만 기다린다. 예산·타임아웃을 더 크게 줘도 합이 60초를 넘지 않게 줄인다. notify가 그 시간 안에 끝나지 않으면(저장소 호출이 돌아오지 않음) 기다리지 않고 `ERROR`로 응답하며 선점된 잡은 임대(60초)가 끝나면 돌아온다. 호출자(pg_cron·Lambda) 타임아웃은 60초 이상으로 둔다. 남은 일은 다음 틱. 앞 단계(group·reconcile·escalation)는 notify 몫(10초, 예산의 1/4 이하)을 남기고 멈춘다. 앞 단계 하나가 돌아오지 않으면 그 시점에 두고 notify로 넘어가며(`ERROR` 기록), notify는 시작 시점부터 자기 몫을 항상 받는다 |

group_wait 30초는 1분 틱 정밀도로는 지켜지지 않는다. 그룹 열 때 SQS `DelaySeconds = groupWaitSec`인 `GROUP_CLOSE` 메시지를 `alert-events`에 함께 넣어 consumer가 닫게 하고, 틱은 놓친 그룹의 안전망으로 둔다(제안, Q-API-04).

### 에스컬레이션 판정 (틱 ②)

| 조건 | 동작 | 근거 |
|---|---|---|
| Incident.status ≠ TRIGGERED | 건너뜀(ack가 멈춘다) | oncall R6-3 |
| 고객 `status ≠ ACTIVE` 또는 `pagingSuppressed` 있음 | 건너뜀, 잡을 만들지 않음(`suppressed++`). 아웃박스 드레인(③)도 발송 직전 같은 조건을 다시 보고 잡을 `SKIPPED`로, `lastError = SKIPPED_CUSTOMER_INACTIVE`로 닫는다. 정지 중 고객의 열린 인시던트는 틱이 한 번 보고 `pagingSuppressed`를 달아 더 보지 않는다(`nextEscalationAt = null`). `ACTIVE`로 돌아온 뒤 같은 축에 새 발화가 오면 조용한 인시던트에 합치지 않고 새 인시던트를 열어(조용한 쪽은 병합 대상에서 내림) 평소대로 호출한다. `ACTIVE`로 돌아와도 정지 중 인시던트는 호출하지 않는다 | D-43 |
| 점검 창이 덮고 severity ≠ SEV-1 | 건너뜀, 단계 유지, `muted++` | D-17, R4-6 |
| `now − escalationBaseAt ≥ step.waitMin` | 선점(`WHERE version=?`) → IncidentEvent(기준 시각 포함 문구) → 채널별 NotificationJob | R4-2, R4-3, R4-5 |
| 마지막 단계 이후 `escalationRepeat < pagingConfig.repeatCount` | step=0, repeat+1, 처음부터 | D-20 (기본 1회) |
| 반복도 끝남 | `escalationDoneAt` 기록, 더 보내지 않음 | D-20 |
| ACKNOWLEDGED이고 `renotifyAfter` 경과 | RENOTIFY 잡(최초와 같은 채널 매칭) | R5-2, 71aa6e2 |

한 틱에 인시던트당 한 단계만 오른다(R4-4).

**단계 시각 규칙.** `atMin`은 화면에 보이는 **누적 분**(인시던트가 열린 뒤 몇 분)이다. 엔진이 기다리는 시간은 **직전 호출로부터의 차이**다: `wait(i) = atMin(i) − atMin(i−1)`(첫 단계는 `atMin(0)`), 기준 시각은 `escalationBaseAt`(직전 호출). 틱이 제때 돌면 두 값은 같은 시각이 된다. 틱이 늦거나 점검 창이 끝난 직후에는 한 단계만 보내고 기준을 지금으로 다시 잡으므로, 이후 단계는 누적 분보다 늦어질 수 있어도 몰아서 나가지 않는다. 반복은 마지막 간격(단계가 하나면 5분) 뒤에 시작한다. 타임라인 문구에는 기준 시각이 들어간다(R4-3).

### 아웃박스 드레인 (틱 ③)

| 항목 | 규칙 |
|---|---|
| 레인 | 업체 종류마다 한 줄: 음성 / SMS / Slack(채널·DM) / 이메일. 레인은 동시에 돌고 서로 기다리지 않는다. 레인마다 틱당 50건 선점, 동시 호출 5건 |
| 선점 순서 | 고객별 라운드 로빈. 고객 안에서는 SEV-1 → **한 번도 시도하지 않은 잡** → 원래 만기(`dueAt`) → 생성 순. 선점 수의 20%는 SEV-1이 아닌 가장 오래된 잡 몫으로 남긴다(SEV-1 고객이 배치보다 많아도 낮은 등급이 굶지 않게). **동시 선점**(SQL 보안 검토 B-1): 같은 레인의 선점은 한 번에 하나씩 한다 — 선점 트랜잭션 첫 문장이 레인별 `pg_advisory_xact_lock`이다(트랜잭션 범위, 수 ms, `lock_timeout` 3초가 상한, 다른 레인은 기다리지 않는다). 겹쳐 들어온 실행기는 앞 실행기가 집고 남은 것 중에서 고르므로, 같은 잡을 두 번 집지 않을 뿐 아니라 **만기 잡이 있는데 빈 선점을 받지도 않는다**(전에는 모두 같은 상위 N건을 고르고 하나만 잠금을 얻었다). 실제 Postgres 측정: 실행기 8 × 한도 50, 400건 → 1라운드(8 × 50), 2 × 25·4 × 25 / 120건, 8 × 10 / 400건, 80고객 × 5건도 최소 라운드, 중복 0, 빈 선점 0(`packages/store-sql/test/review-sql.test.ts`) |
| 업체 무응답 (차단기 없음) | **레인을 닫는 차단기는 두지 않는다**(보안 3차 R-17). 업체 상태는 틱 사이에 저장하지 않는다. 대신 **한 틱 안에서만** 보내는 순서를 바꾼다(보안 4차 R-22). ① **벌점**: 호출이 타임아웃되면 그 잡의 **고객**과 **수신자**(사람, 고객 Slack 채널, MSP 기본 채널)에 그 틱 동안 표시를 한다. 다음 틱에는 표시가 없다. ② **업체가 이 틱에 한 번이라도 응답한 뒤**(성공이든 거절이든): 동시 5건. 표시 없는 잡 → 고객만 표시된 잡(같은 고객의 다른 수신자) → 수신자가 표시된 잡 순서이고, 같은 등급 안에서는 지금 호출 중이 아닌 수신자 먼저, 그다음 선점 순서(공정 순서). 즉 타임아웃된 고객은 다른 고객이 다 나간 뒤에, 타임아웃된 번호는 같은 고객의 다른 번호 뒤에 선다. ③ **아직 응답이 없는 동안**: **서로 다른 수신자**에게 동시 5건까지. 타임아웃 표시가 없고 호출 중도 아닌 고객 먼저(고객마다 1건), 그다음 호출 중인 고객의 다른 수신자, 그다음 표시된 고객의 다른 수신자. 표시된 수신자만 남으면 한 번에 1건씩. ④ 잡별 재시도 간격(30초·1·2·5·10분)이 있어 같은 잡을 연속으로 다시 보내지 않는다. 틱 중간에 업체가 살아나면 그 틱에 바로 ②로 넘어간다. **죽은 업체에 쓰는 시도**: 동시에 5건을 넘지 않고 틱당 최대 25건(5건 × 10초마다 5회)이다. 수신자가 적으면 "수신자 수 + 약 4건"(고객 2곳·번호 2개: 6건). 3차까지는 틱당 5건이었다. **측정값**(실제 `runTick` + `MemoryTickStore`, 가짜 업체, 타임아웃 10초·예산 45초): 응답 없는 고객 H곳이 앞에 있을 때 정상 고객의 호출은 **같은 틱** 안에 `⌊H÷5⌋ × 10초` 뒤에 나간다 — H = 4·5·8·12·24, 고객당 대기 호출 1~20건, 다섯 레인 모두(24곳 × 20건: 40초). 같은 고객의 20개 번호 중 앞 k개가 무응답이면 정상 번호는 `⌊k÷5⌋ × 10초` 뒤(k = 12: 20초). **탐침 커서(보안 5차 R-24, SQL 보안 검토 R-1에서 다시 만듦)**: 아직 응답이 없는 동안에는 고객을 **고객 id 순서(원형)**로 탐침한다. 한 틱이 응답 없이 끝나면 그 틱이 마지막으로 탐침한 고객 id를 레인별로 notify 하트비트(`lastStats.probeCursor`)에 남기고, 다음 틱은 **그 다음 고객부터** 시작한다. 선점도 같은 커서로 돌린다(`claimDueJobs({ rotateAfter })`: 어떤 잡을 집을지만 커서 뒤 고객 우선으로 정하고, 돌려주는 순서는 공정 순서 그대로) — 만기 고객이 선점 수(50)보다 많아도 창이 커서를 따라 움직인다. 커서가 없으면(직전 틱에 업체가 응답했거나 첫 틱) 공정 순서의 첫 고객부터 시작한다. 업체가 응답한 뒤의 순서(②)는 그대로다. 이전 규칙 `(분 번호 × 보폭) mod 고객 수`는 한 틱이 보폭만큼 탐침한다고 가정해서, 저장소가 느려 탐침 수가 줄면 시작 위치가 멈추거나 위치를 건너뛰었다(고객 20·49·50곳에서 일부 위치 미도달) — 지금은 "지난 틱이 멈춘 곳"에서 이어 가므로 보폭·gcd·분 번호와 무관하다. **보장**: 레인의 만기 고객 n곳, 한 틱에 탐침하는 고객 P곳일 때 정상 고객의 호출은 최악 **`⌈n ÷ P⌉ − 1`틱** 밀린다. P는 틱이 실제로 해내는 수다: 저장소가 빠르면 25, 저장소 호출 1건이 0.4초·1초면 20, 2.5초면 15. **측정값**(실제 `runTick` + `MemoryTickStore`, n = 1…60곳 × 정상 고객을 **모든 위치**에 × 저장소 지연 4가지, 나머지 n − 1곳은 무응답 × 20건; `packages/core/test/r24-rotation.test.ts`가 매번 전부 돌린다 — 미도달 0, 중복 0, 틱 ≤ 60초) — 최악 지연(틱): **저장소 빠름(P = 25)** n 1–25: 0, 26–50: 1, 51–60: 2 / **호출당 0.4초·1초(P = 20)** 1–20: 0, 21–40: 1, 41–50: 2, 51–60: 2 / **호출당 2.5초(P = 15)** 1–15: 0, 16–30: 1, 31–45: 2, 46–50: 3, 51–60: 3. n ≤ 50에서는 측정값이 `⌈n ÷ P⌉ − 1`과 정확히 같다. **50곳 초과**(선점 한도): 커서가 있는 틱은 선점 창도 커서를 따라가므로 계속 전진한다. 다만 커서가 없는 첫 틱의 선점은 공정 순서의 앞 50곳이어서 그 틱에 창 밖이던 고객은 한 바퀴 안에 닿는다 — 보장은 `⌈n ÷ P⌉`틱(측정은 51–60곳에서 2~3틱). 60곳 초과는 재지 않았다. **남은 한계**: ① 커서는 하트비트에 실린 참고 상태다. notify 하트비트 쓰기나 틱 시작의 읽기가 실패하면 그 레인은 다시 공정 순서의 처음부터 시작한다(하트비트가 계속 안 써지면 `/health`가 stale로 알린다). ② 한 레인을 두 실행기가 겹쳐 돌리면 둘 다 커서를 옮긴다(나중에 쓴 쪽이 남는다). ③ 예산이 끝나면 보내지 못한 선점은 **그 즉시** 병렬로 되돌린다(전에는 진행 중인 호출이 다 돌아온 뒤였다). 저장소가 되돌리기조차 다음 틱 전에 끝내지 못할 만큼 느리면(호출당 약 10초 이상) 임대(60초)로 돌아오는 잡은 다음 틱 선점에 빠지고, 그 고객은 한 바퀴 뒤에 닿는다. ④ **일부만 무응답인 레인**(매 틱 누군가는 응답)에서는 커서를 쓰지 않는다 — 응답 뒤의 순서(②, 벌점 + 공정 순서)가 적용되고, 정상 고객 앞에 무응답 고객이 24곳을 넘게 서 있으면 그 고객들의 대기 잡이 재시도 간격으로 빠질 때까지 밀릴 수 있다(R-22 범위, 이번에 바꾸지 않음). ⑤ MSP 기본 채널처럼 수신자를 공유하는 고객은 그 수신자가 호출 중이면 그 틱에 건너뛴다. 정상 고객의 호출이 **같은 틱**에 나가는 조건은 전과 같다: 앞에 선 무응답 고객 24곳 이하 + 저장소가 빠를 때(느리면 19곳, 2.5초면 14곳). 밀리는 틱 동안 notify 하트비트는 `DEGRADED`다. 그 밖의 측정: `packages/core/test/security-review-5.lanes.test.ts`(25·30·40·49곳 × 20건, 시작 분을 바꿔 가며 25·40곳, 저장소 지연 0.4초·1초 × 19·24·40곳), 같은 시나리오를 SQL 저장소로 돌린 `packages/store-sql/test/contract.lanes.test.ts`(6 × 5, 5 × 20, 12 × 20, 24 × 20, 25·40 × 20, 실행기 3개 동시). **부분 장애가 길면 포기가 생긴다**(N-38): 타임아웃이 60%인 채 30분이면 360건 중 22~33건이 5회 실패로 `GAVE_UP`이 된다(7b85c90은 같은 조건에서 1~4건만 포기하고 150~180건을 60분 넘게 쥐고 있었다). **검증 방법**: `packages/core/test/security-review-4.lanes.test.ts`(현재 엔진, 위 수치)와 `security-review-4.baseline.test.ts`(현재 엔진 대 **실제 7b85c90 core** — `git archive 7b85c90 packages/core/src`로 꺼내 `test/fixtures/baseline-7b85c90/`에 둔 것, 다시 구현한 것이 아님). 두 엔진 모두 자기 `runTick`·`MemoryTickStore`를 같은 가짜 업체·가짜 타이머로 돌린다. 확인하는 규칙: 정상 고객의 SEV-1은 1틱을 넘겨 늦지 않는다(저장소가 빠를 때 H ≤ 49, 같은 틱은 H ≤ 24) / 검토자 시나리오 전체(한 고객 무응답, 무작위 타임아웃 20·40·60% × 시드 5, 깜빡임 3/1·5/1·30초/30초·1/1·10/2, H곳 × 깊이 × 추가 유입, k개 번호, 레인 간)에서 7b85c90보다 1틱 넘게 나빠지지 않는다(전달 지연을 순위별로 비교) / 같은 멱등 키가 두 번 성공하지 않는다 / 틱 ≤ 60초. 3차까지 이 줄이 인용하던 "기준선"은 7b85c90을 손으로 다시 쓴 시뮬레이터(`lane-sim.ts`)였고 실제 7b85c90과 결과가 달랐다. 그 파일과 그것에 기댄 테스트는 지웠다. 한계: 업체와 틱의 시계는 가짜다. 저장소는 메모리와 SQL(PGlite, `TEST_DATABASE_URL`이 있으면 실제 Postgres) 둘 다로 같은 계약 테스트를 돌린다(`packages/core/test/contract`). 실제 업체와 실제 네트워크 지연으로는 재지 않았다 |
| 반환 | 예산 때문에 보내지 못한 잡은 `QUEUED`로 돌아가고 **만기를 다시 찍지 않는다**. 되돌리기는 예산이 끝나는 즉시, 병렬로 한다(진행 중인 호출을 기다리지 않는다) |
| 시각 | 만기·임대·재시도 시각은 **DB 시각(`now()`)**으로 계산한다. 실행기 시계는 틱 예산에만 쓴다(위 "시계" 줄: 30초 넘게 다르면 틱을 하지 않고, 그 안이면 저장되는 시각도 DB 시각으로 맞춘다) |
| Slack 채널 여러 개 | 한 잡의 채널들은 동시에 보내고 잡 전체가 타임아웃 10초 하나를 쓴다. 하나라도 성공하면 `SENT` |
| 발송 직전 재확인 | 인시던트 상태(Ack·Resolve면 `SKIPPED`), 수신자의 고객 일치, 활성 여부, 주소, SMS·음성은 확인된 번호(D-37), **seed 번호(`+82100000…` 접두 또는 `phoneVerifiedVia='admin:seed'`)는 어떤 발송 어댑터에도 보내지 않고 `SKIPPED`(`skipped_seed_phone`)로 닫는다**(HANDOFF 코드 가드). 조회가 실패해도 시도 1회로 세고 5회면 `GAVE_UP` |
| 점검 창 | 호출이 대기 중에 점검 창에 들어가면(SEV-1 제외) **버리지 않고 창이 끝날 때까지 미룬다**(시도 횟수 불변, 창 취소를 알아채도록 5분마다 재확인, 타임라인 1줄). 창이 끝난 뒤 인시던트가 아직 TRIGGERED면 보내고, Ack·Resolve됐으면 `SKIPPED` |

**발송 포트 요건 (업체 어댑터).** ① 업체 호출에 잡의 `idempotencyKey`를 넘기고 **업체(또는 어댑터)가 그 키로 중복 발송을 막아야 한다**. 타임아웃된 호출은 실제로 전달됐을 수 있고, 재시도와 임대를 넘겨받은 다른 실행기가 같은 키로 다시 호출한다. 업체가 키를 지원하지 않으면 어댑터가 `키 → providerMessageId`를 저장해 같은 답을 돌려준다. ② 어댑터 자체 타임아웃은 10초 미만. ③ 동시 5건 호출을 견딘다(한 틱의 첫 호출은 1건씩 온다). ④ 전달 실패는 예외가 아니라 `{ ok:false, retryable, code? }`로 돌려준다. 오류 문구는 저장 전에 300자로 자르고 번호·주소·비밀값을 가린다.

### 5.1 Slack·이메일 어댑터 설정 (D-66, #39)

어댑터는 위 발송 포트 뒤에 붙는다. 설정이 하나라도 없으면 그 레인은 지금처럼 `NOT_CONFIGURED`로 남는다(fail-closed).

| 항목 | 내용 |
|---|---|
| 채널 종류 | `NotificationChannel.kind`는 `SLACK_BOT`·`EMAIL`. **`SLACK_WEBHOOK`은 폐기**(D-66: Incoming Webhook 안 씀). 새 행·새 잡을 만들지 않는다. 코드의 분기는 #39 D에서 제거했다(타입·레인·콘솔 라벨). DB enum 값 `SLACK_WEBHOOK`은 남아 있고(이후 마이그레이션에서 정리), 그 값의 옛 잡 행은 어느 레인도 가져가지 않아 그대로 멈춰 있다. `webhookSecretRef`는 쓰지 않는다 |
| Slack 채널 행 | `kind=SLACK_BOT` + `slackChannelId`. 토큰은 행에 없다(워크스페이스 전역 1개). MSP 공용 채널은 `customerId IS NULL` 행(D-46), 고객 채널은 `customerId` 조건 필수. 발송 직전 행을 다시 읽고 고객 일치를 확인한다 |
| Slack 봇 토큰 | Secrets Manager `alarmops/central/slack-bot-token`(템플릿 리소스 `SlackBotTokenSecret`, 값 없이 생성, 사람이 `put-secret-value`). 읽는 주체는 Vercel 역할과 감시자 역할, 이 비밀 ARN 하나에만 `GetSecretValue`(D-66 보충). 환경변수 `SLACK_BOT_TOKEN_SECRET_ARN`(스택 출력 `SlackBotTokenSecretArn`, 비밀 아님). 토큰은 모듈 변수에 짧게 캐시(예: 5분), `invalid_auth`·`token_revoked`면 1회 다시 읽는다. DB·환경변수·로그·오류에 평문을 싣지 않고 `Authorization` 헤더는 한 곳에서만 만든다 |
| Slack 호출 | `chat.postMessage`(봇 스코프 `chat:write`(발송)·`users:read`·`users:read.email`(#332 직원 Slack 조회, D-66 12/17 보충)). 직원 조회는 `users.lookupByEmail`(아래 §직원 Slack 자동 연결). 모든 Slack 호출은 `redirect: 'error'`, 인증 오류(`invalid_auth`·`token_revoked`)면 토큰을 강제로 다시 읽고 바뀐 경우에만 한 번 더 부른다. 인시던트 첫 메시지 ts가 `threadTs`, `RENOTIFY`·`RESOLVED`는 같은 스레드(D-65 접점 2). 멱등: Slack은 서버 멱등 키가 없으므로 `SlackMessage.idempotencyKey`로 먼저 찾아 있으면 다시 보내지 않고 그 ts를 돌려준다. 남는 틈은 "전송 성공 뒤 기록 전 중단" 하나 |
| Slack 오류 → `reason` | 429 → `RATE_LIMITED`(재시도, `Retry-After` 존중) / `channel_not_found`·`not_in_channel`·`is_archived` → `INVALID_DESTINATION`(재시도 안 함) / `invalid_auth`·`token_revoked` → `NOT_CONFIGURED`(재시도 안 함) / 5xx·네트워크 → `PROVIDER_ERROR`(재시도). 어댑터 안에서는 재시도하지 않는다(재시도는 잡의 간격표만). 저장하는 문구는 `sanitizeProviderError`를 거친 것뿐(D-39). **위 표 밖 매핑(어댑터 구현)**: 200 본문 `ratelimited`·`rate_limited` → `RATE_LIMITED`(재시도) / `internal_error`·`fatal_error`·`service_unavailable`·`request_timeout` → `PROVIDER_ERROR`(재시도) / `account_inactive`·`not_authed`·`missing_scope` → `NOT_CONFIGURED`(재시도 안 함) / HTTP 401·403 → `invalid_auth`와 같은 경로(아래 토큰 재조회 규칙) / 그 밖의 4xx와 **알 수 없는 오류 코드 → `PROVIDER_REJECTED`(재시도 안 함)**, 문구는 짧은 코드(`[a-z0-9_]{1,60}`)만, 아니면 `unknown_error` / 자체 타임아웃 → `TIMEOUT`(재시도). 보내는 본문의 `&`·`<`·`>`는 엔티티로 바꿔 `<!channel>`·`<@U…>` 멘션이 나가지 않게 하고, fetch는 `redirect:'error'`. **토큰 재조회 규칙**: `invalid_auth`·`token_revoked`·HTTP 401·403 뒤에 토큰을 강제로 다시 읽는다. 강제 재조회는 마지막 성공 읽기 후 30초 안에는 Secrets Manager를 부르지 않고 캐시 값을 돌려준다(로더가 `throttled`로 알림). 결과 처리 순서: ① 새 토큰이면(조절된 읽기라도 다른 잡이 이미 갱신한 값) 즉시 1회 재전송 / ② 같은 토큰이고 `throttled`면(토큰을 막 교체해 아직 못 읽었을 수 있으므로) 원인과 관계없이 `PROVIDER_ERROR`(재시도), 다음 시도에서도 같으면 `NOT_CONFIGURED` / ③ 재조회 자체가 `PROVIDER_ERROR`면 `PROVIDER_ERROR`(재시도) / ④ 재조회가 `NOT_CONFIGURED`이거나 새 토큰으로도 인증 실패거나 다시 읽은 토큰이 같으면(조절되지 않은 읽기) `NOT_CONFIGURED`(영구 실패). **응답 본문이 JSON이 아니거나 모양이 다르면**(`ok:true`인데 `ts` 없음 등) 429·5xx를 뺀 응답에서 `PROVIDER_ERROR`(재시도). `Retry-After`는 어댑터가 결과의 `retryAfterSec`에 싣고(최대 3600초), 틱이 실패한 잡의 다음 시도를 `max(간격표, retryAfterSec)`로 미룬다(간격표보다 일찍은 안 된다). 저장소는 자기 시계 기준 `RELEASE_HOLD_MAX_SEC`(600초)까지만 미루므로 그보다 긴 `Retry-After`는 600초로 잘리고, 그때 다시 429면 시도 1회가 쓰인다. 여러 Slack 채널을 한 잡이 보내 모두 실패하면 가장 긴 값을 쓴다. 같은 Slack 채널의 호출은 채널별로 한 번에 하나씩 직렬화한다. 비밀 읽기 실패는 ARN별 15초 동안 직전 결과(`NOT_CONFIGURED`/`PROVIDER_ERROR`)를 그대로 돌려주고 SDK를 다시 부르지 않는다. 오류 문구의 업체·SDK 오류 이름은 허용 목록 안의 것만 고정 라벨(`account_suspended` 등)로 쓰고 목록 밖은 `error`(+HTTP 상태)만 쓴다 |
| 이메일(SES) | `@aws-sdk/client-sesv2` `SendEmail`, 서울. API 키 없음, IAM만(D-52). 템플릿 파라미터 `SesIdentityArn`·`SesFromAddress`(출처는 GitHub `central` 환경 비밀 `SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`, #422), Lambda 환경변수 `SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`(이름은 그대로, 둘 다 있어야 켜짐). 권한은 그 신원 ARN 하나 + `ses:FromAddress` 조건. 한 잡 = 수신자 1명. 멱등은 Slack과 같게 잡 키로 `providerMessageId`를 먼저 찾는다. `MessageRejected` → `PROVIDER_REJECTED`(재시도 안 함), Throttling → `RATE_LIMITED`, 5xx → `PROVIDER_ERROR`. 주소는 로그·`targetSummary`에 넣지 않는다. **SES 매핑 전체(어댑터 구현)**: `TooManyRequestsException`·`ThrottlingException`·`Throttling`·`LimitExceededException`·HTTP 429 → `RATE_LIMITED`(재시도) / `SendingPausedException`·`AccountSuspendedException` → `PROVIDER_ERROR`(재시도: 계정 상태라 풀릴 수 있음) / `AccessDeniedException`·`NotFoundException`·`MailFromDomainNotVerifiedException`·`UnrecognizedClientException`·HTTP 403 → `NOT_CONFIGURED`(재시도 안 함) / `MessageRejected` → `PROVIDER_REJECTED`(재시도 안 함) / HTTP 5xx·상태 없는 네트워크 오류 → `PROVIDER_ERROR`(재시도) / 그 밖의 4xx → `PROVIDER_REJECTED`(재시도 안 함) / 자체 타임아웃 → `TIMEOUT`(재시도). 수신 주소는 전체 254자 이하이고 `@`가 정확히 하나이며 로컬 부분 64자 이하·도메인 255자 이하, 공백(CR/LF 포함)·`,`·`;`·`<`·`>`·`"`·`()`·`[]`·`\`가 없는 단일 주소만 받고, 아니면 호출 없이 `INVALID_DESTINATION`(재시도 안 함). 같은 멱등 키의 동시 호출은 차례로 처리한다. SDK 오류는 이름·HTTP 상태만 읽고 메시지는 쓰지 않는다 |

### 5.2 감시자·10시 요약 (D-44, D-46, D-66 보충)

틱 밖의 발송 주체다. **HTTP 경로가 없다**: 중앙 계정의 EventBridge 규칙 `rate(1 minute)`이 감시자 Lambda 하나를 부른다(예약 동시성 1). 콘솔·외부에서 부를 수 없다. 아웃박스(`NotificationJob`, 인시던트 FK 필수)를 거치지 않고 §5.1 어댑터를 직접 부른다(틱이 죽으면 아웃박스도 멈추므로).

| 항목 | 내용 |
|---|---|
| 설정 | 환경변수(템플릿 `!Ref`, 비밀 아님): `DATABASE_URL_SECRET_ARN`(다른 Lambda와 같은 이름. 스택 출력 `MonitorDbSecretArn`, 비밀 이름 파라미터 `MonitorDbSecretName` 기본 `alarmops/central/monitor-database-url`, DB 사용자 `alarmops_monitor`의 연결 문자열, D-56 보충), `SLACK_BOT_TOKEN_SECRET_ARN`, `SES_IDENTITY_ARN`, `SES_FROM_ADDRESS`. 필수 값이 없으면 오류로 끝나 CloudWatch 경보(`AlarmTopicArn`)로 알린다. 선택(비밀 아님): `SSO_ALLOWED_DOMAINS`(콘솔 로그인 허용 도메인과 같은 값, 쉼표 구분, D-55). 비면 요약 이메일 사본이 나가지 않는다(Slack 요약·감시는 그대로). 템플릿 파라미터 `SsoAllowedDomains`로 넘긴다(#270, 출처는 `central` 환경 비밀 `SSO_ALLOWED_DOMAINS`, #422) |
| 순서 | 한 호출에서 **요약(10시)을 먼저, 감시를 그 뒤에**, 각각 따로 오류를 잡는다(요약 실패가 감시를 막지 않음. 요약 실패는 감시 뒤에 던지고, 둘 다 실패하면 감시 오류가 먼저). 감시의 `digest-stale` 판정이 같은 호출의 요약 결과를 보게 하려는 순서다(10:30 이후 첫 호출의 거짓 경보 방지). DB 연결·로그인 실패면 캐시한 연결 풀을 닫고 버려 다음 분에 비밀을 다시 읽는다 |
| 감시 판정 | `TickHeartbeat`(DB `now()` 기준): notify `DEGRADED`, 어떤 작업이든 `lastFinishedAt`이 3분 넘게 묵음, ERROR 연속. DB 연결 3회 연속 실패와 Lambda 오류는 CloudWatch 경보로 |
| 감시 발송 | 수신자 = 그 시각 온콜 MSP 직원(INTERNAL), 없으면 ADMIN 전원. Slack(사용자)·이메일만, 문자·전화 레인을 부르면 예외(D-44). 정상→문제 즉시 1건, 계속되면 30분마다 1건, 복구 1건 후 닫기. 상태는 `MonitorAlertState`, 선점은 `UPDATE … WHERE lastSentAt <= now() - 30분 RETURNING` 한 문장. 키 `monitor:{name}:{openedAt}:{repeat}:{channel}:{targetId}`, 복구는 `monitor:{name}:{openedAt}:recovered:{channel}:{targetId}`. **묶음(#318):** 같은 실행에서 같은 종류(문제·계속·복구)로 생긴 건은 수신자(채널)마다 **1건**으로 보낸다. 1건짜리 묶음은 위의 제목(`이상|계속|복구: {label}`)·키 그대로. 2건 이상이면 제목 `[AlarmOps] 문제 N건: {첫 label} 외 N-1`(계속은 `계속 N건`, 복구는 `복구 N건`), 본문은 첫 줄 `{문제|계속|복구} N건`(Slack DM은 제목을 보내지 않으므로 이 줄이 머리말이다) 다음에 한 줄씩 `- {label}: {사유}`(복구는 `- {label}: 정상으로 돌아왔습니다`), 순서는 틱 작업(group·reconcile·escalation·notify·retention 순) → `holiday-data` → `digest-stale` → 그 밖은 이름순. 키 `monitor:{kind}:{h}:{channel}:{targetId}`(kind = open·repeat·recover, h = 정렬한 `name:openedAt:repeat\|recovered` 목록의 SHA-256 앞 16자), incidentId `monitor:{kind}`. 묶음은 Slack 스레드로 묶이지 않을 수 있다. 심각도는 복구 SEV_3, 문제·계속은 `holiday-data`·`digest-stale` 아닌 건이 있으면 SEV_1, 모두 그 둘이면 SEV_3 |
| 감시 기본값(허브) | ERROR 연속은 3회 이상. `holiday-data`는 30분이 아니라 24시간마다 한 번 반복한다(경고가 한 달 가까이 이어지므로). 둘 다 허브 기본값이며 바꾸려면 `services/monitor/src/judge.ts`·`watcher.ts`의 상수 한 곳이다 |
| 전달 실패 | 수신자가 없거나 전원 발송 실패, 또는 되돌림 실패면 다른 이름 처리를 마친 뒤 고정 라벨 오류(`no_recipient`·`all_failed`·`rollback_failed`)로 호출이 끝나 Lambda Errors 경보가 울린다(로그만 남기고 성공 종료하지 않는다). 되돌림은 `NOT_CONFIGURED`·`INVALID_DESTINATION`·`PROVIDER_REJECTED`처럼 미전송이 확실할 때만, 타임아웃·불명확한 실패는 claim 유지. 묶음 단위로 판단한다: 모든 수신자 메시지를 먼저 만들고(하나라도 만들기 실패하면 아무도 부르지 않고 묶음의 claim 전부 되돌림), 성공 0건이고 모든 실패가 미전송 확실일 때만 묶음의 claim 전부 되돌리며, 한 명이라도 받았으면 claim 유지 |
| 요약 시각 | `isBusinessDay`(공휴일 `koreanHolidays.ts`)이고 now ≥ 그날 10:00 KST이며 아직 안 보냈으면 1회. 늦게라도 그날 안에 보내고 다음 업무일로 넘기지 않는다. 공휴일 데이터가 끝나 가면 감시 상태 행 `holiday-data`로 경고 |
| 요약 내용 | `GET /digests/latest`와 같은 계산(`buildDigest`)을 **전 고객 범위**로. 받는 곳은 MSP 공용 채널(`customerId IS NULL`, `kind=SLACK_BOT`, 발송 직전 재확인)과 이메일 사본(INTERNAL, 확인된 이메일, 전 고객 범위 직원). 본문에 인시던트 제목·AWS 계정 ID 없음. **`empty`이고 `offboardingOverdue`도 비었을 때만 "해당 없음" 1줄을 보낸다.** 해지 체크리스트 ④ 지연이 있으면 절 `해지 체크리스트 ④ 지연 (N곳)`에 `- {고객명}: 해지 {days}일째`를 쓴다(DIGEST_LINES_LIMIT 적용). 지연 고객만 있는 날에도 본문이 나간다 |
| 요약 중복 방지 | `DigestDelivery` PK `(businessDay, kind, targetId)`(`kind` = `SLACK`·`EMAIL`, `targetId` = 채널 행 id 또는 contactId)를 `INSERT … ON CONFLICT DO NOTHING`으로 선점, 이긴 호출만 보낸다. 키 `digest:{businessDay}:{kind}:{targetId}`. **최대 1회**: 실패해도 선점을 풀지 않고 `status=FAILED`로 남긴다(사람이 다시 보냄). 성공하면 `slackTs` 또는 `providerMessageId`, `sentAt`, `status=SENT` |
| 요약 세부(#39 F 구현 결정) | ① 요약 단계가 오류로 끝나도 감시 단계는 실행하고, 둘 다 실패하면 감시 오류를 먼저 던진다(12/6: 요약을 먼저 돌린다). ② 이메일 수신자 = `kind=INTERNAL`·`customerId NULL`·활성·`emailVerifiedAt`이 지금 이전·연결된 `User`가 활성(`status ACTIVE`) MSP 사용자(`customerId NULL`, 역할 무관: 구현 메모 #69의 "MSP 직원은 항상 전 고객 범위", `seeAll`은 쓰지 않음. 직원 범위 제한이 생기면 수신자 선정과 본문을 같이 고친다). 사용자 연결이 없는 연락처는 제외. **주소가 단일 평문 주소(`@` 정확히 1개, 인쇄 가능 ASCII, 공백·쉼표·세미콜론·꺾쇠·따옴표·괄호 등 금지 문자 없음)이고 그 도메인이 로그인 허용 도메인(`SSO_ALLOWED_DOMAINS`, D-55)에 정확히 있어야 한다(12/6 사용자 결정)** — 밖의 연락처는 제외하고 건수만 로그(`digest.recipients_excluded`, 주소 없음), 허용 도메인이 비어 있으면 사본 없음. 상한 50통. ③ 활성 MSP 채널 행이 여럿이면 행마다 따로 선점·발송. ④ 선점한 뒤 발송 직전 채널 행이 사라졌거나 꺼졌으면 보내지 않고 그 행을 `FAILED`로 남기되 호출은 오류로 끝내지 않는다(운영자의 의도된 변경). ⑤ 보낼 곳이 하나도 없으면 로그(`digest.no_targets`)만 남기고 오류로 끝내지 않는다. ⑥ 본문 첫 줄 `[AlarmOps] {businessDay} 업무일 요약`, 고객당 한 줄(최대 20곳, 나머지는 `외 N곳`). 빈 요약(`empty`이고 지연 없음)은 `…: 해당 없음` 한 줄. ⑦ 데이터 조회 실패는 선점한 행을 `FAILED`로 남기고 `DigestFailedError('error')`로 끝낸다. ⑧ **요약 누락 감시:** 감시자가 상태 행 `digest-stale`(`MonitorAlertState`)을 함께 본다. 영업일 10:30 KST 이후 보낼 곳(채널 행 또는 수신자)이 있는데 그날 `DigestDelivery` 행이 하나도 없거나, `FAILED`가 있거나, `CLAIMED`가 10:45 이후에도 남아 있으면 PROBLEM이다(`DigestDelivery`에 선점 시각 칸이 없어 CLAIMED 나이는 10:30 기준으로 잰다). 보낼 곳이 없는 날(`digest.no_targets`)은 PROBLEM이 아니다. 알림·반복(24시간)·복구는 `holiday-data`와 같은 규칙이고 `FAILED`는 그날 안에는 풀리지 않는다(사람이 다시 보내고, 복구는 다음 영업일) |
| 로그 | 고객 이름·id, 주소, 토큰 없음. 업체 문구는 `sanitizeProviderError`를 거친 것만 |

## 6. 알람 엔진 명령 (SQS `alarm-commands`, B9)

```json
{
  "schemaVersion": 1,
  "commandId": "cmd_01J...",
  "type": "APPLY_THRESHOLD",
  "customerId": "cus_123",
  "cloudAccountId": "acc_1",
  "requestedBy": { "type": "USER", "id": "usr_9" },
  "requestedAt": "2026-11-09T03:20:00Z",
  "payload": { }
}
```

| type | payload | 엔진 동작 | 필요한 역할 | 근거 |
|---|---|---|---|---|
| `SYNC_ACCOUNT` | `{ mode: "DAILY"|"TAG_RECONCILE"|"ON_DEMAND", deferrals?: int }` | 발견 → 고아 정리 → 동기화, AlarmSyncRun 기록 | Reader (+AlarmWriter 있으면 쓰기) | alarm-sync §6 |
| `SYNC_ALL_ACCOUNTS` | `{ mode: "DAILY"|"TAG_RECONCILE" }` | **주기 동기화 팬아웃(#123).** 시스템 명령이라 `customerId`는 `"system"`이고 `cloudAccountId`는 없다. 엔진은 대상 계정마다 `SYNC_ACCOUNT` 하나를 이 큐에 다시 넣을 뿐 직접 동기화하지 않는다. 팬아웃이 끝난 뒤에만 **버스 허용 목록 remove sweep**을 돈다(D-68, 아래 단락). 결과 `status: OK`, `children`(결과 모양은 sweep 때문에 바뀌지 않는다) | — (DB 읽기, SQS 송신) | D-43 |
| `SYNC_RESOURCE` | `{ resourceId }` | 리소스 하나 동기화 | Reader, AlarmWriter | §5 |
| `APPLY_THRESHOLD` | `{ managedAlarmId, threshold?, evalM?, evalN?, off?, thresholdChangeId }` | 같은 이름 알람 제자리 `PutMetricAlarm`, 콘솔 값을 알람에 저장 | AlarmWriter | D-08 |
| `APPLY_CUSTOMER_DEFAULT` | `{ resourceType, metricKey }` | 영향 리소스 재해석·제자리 수정 | AlarmWriter | D-19 |
| `SET_SEVERITY` | `{ managedAlarmId, severity }` | 태그 + 설명 JSON 동시 갱신 | AlarmWriter | alarm-sync §3-2 |
| `SET_MONITORING_TAG` | `{ resourceId, value: "on" }` | `Monitoring=on` 태그 쓰기(그 키만) | TagWriter | D-07, D-16 |
| `STOP_MONITORING` | `{ resourceId, deleteAlarms: true }` | 사람이 확인 필요 리소스를 해제할 때만 알람 삭제 | AlarmWriter | D-16 |
| `CHECK_ALARM_LIVENESS` | `{ incidentId, fingerprints[] }` | DescribeAlarms로 deleted/not_firing/firing/unknown 분류 후 DB 반영 | Reader | grouping I-6 |
| `EXECUTE_REMEDIATION` | `{ remediationRequestId }` | 상태 APPROVED 재확인 후 실행 | Remediator | D-15 |
| `CHECK_CONNECTION` | `{}` | 역할별 AssumeRole(ExternalId) 점검. 끝난 뒤 **버스 허용 목록 add**를 시도한다(D-68, 아래 단락). 결과 `{status:'OK', roles}`는 add의 성공·실패와 상관없이 바뀌지 않는다 | 각 역할 | D-07, P4-1 |
| `OFFBOARD_ACCOUNT` | `{ offboardingId }` (+ 최상위 `cloudAccountId` 필수) | **구현됨.** 고객이 `TERMINATED`가 아니면 `REFUSED`. 계정 리전 + us-east-1에서 목록(ARN 계정·리전, `ManagedBy=AlarmOps` 태그) → 삭제 직전 배치마다 다시 읽어 확인 → `DeleteAlarms`. 결과는 `CustomerOffboarding.steps.ALARMS_DELETED`에 계정별로 합쳐 기록(전부 OK=DONE, 하나라도 `CAPABILITY_DISABLED`·`FAILED`=MANUAL, 사람이 DONE으로 표시한 것은 덮지 않음). 실패는 기록 후 재시도. 해지 고객의 계정만 건드린다. 해지 고객 계정의 `ManagedBy=AlarmOps` 알람만 삭제(다른 알람은 건드리지 않음). 삭제 전 계정·리전·태그를 다시 확인. 결과는 계정별 `deleted`·`failed`·`CAPABILITY_DISABLED` | AlarmWriter | D-43 |

- **SQS 메시지 형식 (콘솔 발행기 `SqsCommandPublisher`, `packages/api`).** `MessageBody` = 위 JSON 한 개(UTF-8, 256KiB 미만, `schemaVersion: 1`·`commandId`·`type`·`customerId` 필수, `OFFBOARD_ACCOUNT` 등 계정 명령은 `cloudAccountId`도 필수). 메시지 속성은 쓰지 않는다. 명령 하나가 `SendMessage` 한 번이라 실패가 계정 하나로 귀속되고, `PATCH /customers/{id}/status`의 `commandsFailed`로 이어진다. 오류 문구(큐 URL 포함 가능)는 응답·로그에 싣지 않는다. 계약 고정 예: `services/alarm-engine/tests/fixtures/offboard-account.command.json`(TS `packages/api/test/fixtures/`와 동일 사본, 양쪽 테스트가 같은 모양을 확인).
- **큐 종류(D-48: 표준 큐로 확정).** 계약은 표준/FIFO를 정하지 않았다. 엔진이 `commandId`로 멱등 처리하므로 **표준 큐(최소 1회 전달)를 기본**으로 하고, URL이 `.fifo`로 끝나면 FIFO로 보내 `MessageDeduplicationId = commandId`, `MessageGroupId = customerId`를 붙인다(별도 설정 없음, 큐 URL 접미사로 판정). 큐 종류 확정은 infra 몫(Q-API-15).
- **환경변수** `ALARM_COMMANDS_QUEUE_URL` = `https://sqs.<리전>.amazonaws.com/<12자리 계정>/<큐 이름>[.fifo]`(aws-cn은 `.amazonaws.com.cn`, `cn-*` 리전과만 짝; D-58). 리전은 URL에서 읽는다(`parseQueueUrl(url).region`); SQS 클라이언트도 그 리전으로 만든다. 비어 있으면 발행기 없음 → 해지 요청은 503 `COMMANDS_UNAVAILABLE`(fail-closed). 값이 있는데 형식·호스트가 틀리면 기동 시 예외. 선택 환경변수 `AWS_PARTITION`(`aws`·`aws-cn`·`aws-us-gov`, 기본 `aws`)은 허용값이 아니면 기동 시 예외이고, 큐 URL이 있을 때 URL과 어긋나도 기동 시 예외다. 이 값은 고객 역할 ARN(`arn:<파티션>:iam::…`)을 만들 때 `createApi({ partition: partitionFromEnv(process.env) })`로 쓴다(콘솔은 `AWS_PARTITION`, 없으면 큐 URL의 파티션, 둘 다 없으면 `aws`를 넘기고 둘이 다르면 기동 시 예외, #97). 값이 있으면 **`ALARM_COMMANDS_EXPECTED_ACCOUNT`(12자리)도 필수**이고 URL의 계정 번호와 다르면 기동 시 예외(다른 계정의 큐로 보내는 설정 오류·변조 차단). 발행기는 `OFFBOARD_ACCOUNT`와 `CHECK_CONNECTION`만 보내고(다른 type은 거부), `commandId`·`customerId`는 표준·FIFO 모두 SQS ID 문자 규칙을 검사하며, 본문은 허용 키(schemaVersion, commandId, type, customerId, cloudAccountId, requestedBy, requestedAt, payload)만 직렬화한다. `AWS_REGION`은 읽지 않는다(Vercel이 함수 리전으로 채움). 자격증명은 주입한 SQS 클라이언트가 가진다(Q-API-03 미결: OIDC 역할이든 키든 어댑터는 같다). 콘솔은 `createApi({ …, commands: commandPublisherFromEnv(process.env, { client: new SQSClient({ region: parseQueueUrl(url)!.region, … }) }) })`로 연결한다(콘솔 `sqs-client.ts`가 그렇게 연결한다, #97). 필요한 IAM: 해당 큐 `sqs:SendMessage`만.
- 멱등: `commandId` = 메시지 중복 제거 키. 엔진은 처리 전 `ThresholdChange.applyStatus`·`RemediationRequest.status`를 조건부로 선점한다. `APPLY_THRESHOLD`가 `PENDING`이 아니면 무시.
- 역할이 없거나 꺼져 있으면 실행하지 않고 결과를 `CAPABILITY_DISABLED`로 기록.
- 리소스 태그 `Threshold_*`가 있으면 콘솔 값을 적용하지 않고 `SKIPPED_TAG_WINS`(D-08, D-19).
- 엔진 테스트는 AWS 호출을 모두 목으로(backend 지침).
- **`SYNC_ACCOUNT` 결과(수집기 29종, #48).** 타입별 수집 실패는 계정 전체를 멈추지 않는다: AlarmSyncRun `counts.typeErrors = { "<region>/<type>": "<오류>" }`, `counts.errors`에 합산, 상태 `PARTIAL`. 실패한 (리전, 타입)의 기존 행·알람은 **건드리지 않는다**("못 나열함" ≠ 태그 제거·삭제). 모든 수집기가 실패하면(예: AssumeRole 거부) 런이 `FAILED`이고 행은 그대로(4-9). `mode`(DAILY/TAG_RECONCILE/ON_DEMAND)는 AlarmSyncRun에 기록되며 엔진 동작은 같다(메트릭 점검·알림·히스토리는 엔진 밖).
- **CloudTrail 태그 이벤트(#48).** 고객 스택 `TagChangeRule`이 중앙 버스로 보낸 EventBridge 봉투(`detail-type: "AWS API Call via CloudTrail"`)가 `alarm-commands` 큐로 들어오면 엔진이 명령과 같은 큐에서 처리한다(별도 큐 없음). 고객은 **봉투 최상위 `account`로만** 정한다(`detail.*`·요청 안 ARN 불신). 이벤트는 "어느 리소스·어느 태그 키"만 알려 주고 상태는 Reader로 태그를 다시 읽어 정한다: `Monitoring` 제거 → `NEEDS_REVIEW`(알람 불변, D-16), `Monitoring=on` → `MONITORED`+동기화, `Threshold_*` 변경 → 동기화. 행이 없는 리소스에 `Monitoring=on`이 붙으면 `TAG_RECONCILE` 계정 동기화 한 번. 정지·해지 고객은 무시(D-43). **인프라 의존:** 중앙 버스 규칙이 이 이벤트를 `alarm-commands` 큐로 전달해야 한다(infra 이슈).
- **주기 동기화 생산자(#123).** 규칙 두 개(기본 버스, `rate(1 hour)`=`TAG_RECONCILE`, 매일 KST 03:00=`DAILY`)가 `SYNC_ALL_ACCOUNTS`를 이 큐에 넣는다. `commandId = sched-<mode>-<fire time>`(규칙 InputTransformer의 `$.time`). `customerId: "system"`은 이 type에서만 받고, 다른 type이 `"system"`을 쓰거나 이 type이 실제 고객 ID를 쓰면 InvalidCommand(재시도 없이 버림). 대상 계정은 `Customer.status='ACTIVE'`, `disabled` 아님, `connectionPurgedAt IS NULL`(D-43, CloudTrail 이벤트의 활성 계정 판정과 같다). 자식 `SYNC_ACCOUNT`의 `commandId = <팬아웃 commandId>-<cloudAccountId>`이고 1KiB 미만이며, 팬아웃 명령에는 계정 목록을 싣지 않는다. 송신은 `SendMessageBatch` 10개씩, 실패 항목은 한 번 더 보내고 그래도 남으면 팬아웃 레코드를 재전달시킨다. 재전달하면 이미 보낸 자식이 큐에 두 벌 생기지만, 엔진이 자식 `commandId`를 런의 `counts.commandId`에 기록하고(스키마 변경 없음) 같은 `commandId`(미룸 사본은 `-d<n>`을 뗀 원래 id)의 런이 `SUCCEEDED`·`PARTIAL`로 끝나 있으면 두 번째 복사본은 `SKIPPED_DUPLICATE`로 끝난다. `FAILED` 런은 재시도를 막지 않는다. 두 복사본이 동시에 오면 뒤의 것은 아래 바쁨 처리로 미뤄졌다가 같은 방식으로 건너뛴다.
- **팬아웃 분산.** 자식 i(0부터)의 `DelaySeconds = floor(i × min(SYNC_FANOUT_SPREAD_SECONDS, 900/N))`. `SYNC_FANOUT_SPREAD_SECONDS` 기본 10, 0~900만 받고 벗어나면 기본값과 경고 로그.
- **계정당 실행 하나, 바쁨 처리.** 계정마다 heartbeat가 살아 있는 RUNNING 런이 있으면 새 런을 만들지 않는다. 살아 있음 = heartbeat가 엔진 제한 시간(`ENGINE_TIMEOUT_SECONDS`, 기본 120초) + 30초 안이다. 동기화는 한 Lambda 호출(제한 시간) 안에서만 도니 그보다 오래 멈춘 런은 프로세스가 사라진 것이라 다음 시도가 `FAILED`(stale)로 닫고 새 런을 만든다(그래서 크래시·시간 초과 뒤 SQS 재전달은 `SKIPPED_BUSY`로 버려지지 않는다). 이벤트 인라인 `TAG_RECONCILE`의 10분 디바운스는 그대로라 재전달된 이벤트는 무시되고 다음 정시 런이 처리한다. `STALE_RUN_AFTER`(20분)는 바깥 안전 한도로 남는다(DB advisory lock으로 판정, 스키마 변경 없음). 이 경로는 `ON_DEMAND`·이벤트 인라인 `TAG_RECONCILE`·스케줄 자식이 모두 같다. 자식이 실행될 때 `Customer.status='ACTIVE'`·`disabled` 아님·`connectionPurgedAt IS NULL`을 다시 확인하고(D-43; 팬아웃 뒤 정지·해지될 수 있음) 아니면 `SKIPPED_INACTIVE`로 끝낸다(모든 mode, 사유 경고 로그, 미룸 안 함). 바쁘면 `SYNC_ACCOUNT` 결과 상태는 `SKIPPED_BUSY`이고 counts는 `{ skipped: "BUSY" }`다. 스케줄 자식(`DAILY`·`TAG_RECONCILE`)만 `deferrals < SYNC_BUSY_MAX_DEFERRALS`(기본 5)이면 같은 명령을 `deferrals+1`, `commandId` 끝 `-d<n>`, `DelaySeconds = SYNC_BUSY_DEFER_SECONDS`(기본 300, 최대 900)로 다시 보내고 결과 상태를 `DEFERRED`로 한다. 횟수를 다 쓰면 `SKIPPED_BUSY` 경고 로그만 남긴다(예외 없음, 수신 횟수 소모 없음). 미룸 총량 5×300초 = 1500초(25분)는 `STALE_RUN_AFTER`(1200초) + 엔진 제한 시간(120초)보다 커야 하고, 이 부등식은 템플릿 Rules(`SyncBusyBudget`, 두 파라미터는 허용값 목록)가 배포 전에 강제하고, 엔진도 실행 시 검사해 어기면 주기 동기화 명령(팬아웃·미룸)만 사유(변수명·숫자)를 로그에 남기고 레코드 실패(`batchItemFailures`)로 돌려 SQS가 재시도하고 `CommandsDlq`로 보낸다(`CommandsDlqNotEmptyAlarm`이 울린다. 조용히 버리지 않는다). 같은 배치의 다른 명령은 정상 처리하고, 엔진 기동은 막지 않는다. `COMMANDS_QUEUE_URL`이 없을 때도 같다. 그래서 heartbeat가 멈춘 런은 미룸 한도 안에 stale로 정리되고 새 런이 생긴다.
- **`deferrals`는 선택 payload.** 정수(0 이상)만 받는다. 옛 엔진은 모르는 키라 무시하고 그대로 처리한다(되돌리기 안전).
- **최대 반영 지연.** `Monitoring=on`이 붙었는데 리소스 행이 없고 이벤트가 디바운스로 무시된 경우, 다음 정시 `TAG_RECONCILE`까지 60분 + 팬아웃 분산 최대 15분(900초) + 바쁨 미룸 최대 25분(5×300초) + 큐 대기·실행 시간 = 기본값으로 약 100분 + 실행 시간. 최근 실행 스킵은 없다: 앞선 런의 mode·끝난 상태(SUCCEEDED·PARTIAL·FAILED)는 보지 않고 RUNNING(stale 아님)만 본다.
- **환경변수.** `COMMANDS_QUEUE_URL`(송신 큐, 템플릿 `!Ref`, 코드에 하드코딩하지 않음), `SYNC_FANOUT_SPREAD_SECONDS`, `SYNC_BUSY_MAX_DEFERRALS`, `SYNC_BUSY_DEFER_SECONDS`. **인프라 의존:** 기본 버스 규칙 2개·전용 DLQ·큐 정책·엔진 송신 권한·`EngineBatchSize`(infra 이슈), 배포 역할의 기본 버스 `rule/<prefix>-sync-*` 권한(bootstrap, 사람이 스택 업데이트). 배포 순서는 엔진 → bootstrap → 규칙.
- **버스 허용 목록 add·remove(D-68, #328 1부).** 엔진 환경변수 `BUS_ALLOWLIST_FUNCTION`(전용 함수 이름 또는 ARN)이 비었거나 없으면 add·sweep 모두 로그 `bus.allow_skipped`만 남기고 DB·감사를 쓰지 않는다. 함수 요청은 `{schemaVersion:1, action, accountId, cloudAccountId, reason}`이고 `externalId`는 add 요청에만 실린다(로그·감사·DB에는 없다). 호출은 boto3 Config(connect 2초, read 8초, `total_max_attempts=1`)로 한 번뿐이고 동기 `RequestResponse`다. 정규화: add 성공 = `ok:true`+`added|already`, remove 성공 = `ok:true`+`removed|absent`, `FunctionError` → `FUNCTION_ERROR`, `refused|error` → 함수가 준 `code`(`^[A-Z][A-Z_]{0,39}$`가 아니면 `BAD_RESPONSE`), 깨진 응답·4KiB 초과 → `BAD_RESPONSE`, 타임아웃 → `INVOKE_TIMEOUT`, 그 밖 → `INVOKE_FAILED`(예외 메시지는 쓰지 않는다).
  - **시간 규칙.** `remaining_ms`가 주어지면 `remaining_ms() >= 10000 + margin_ms`일 때만 함수를 부른다(10000 = connect 2초 + read 8초, `margin_ms` = `ALARMOPS_TIME_MARGIN_MS` 기본 30000). 모자라면 부르지 않고 `bus.allow_deferred`만 남긴다. `remaining_ms`가 없으면(None) 시간 검사 없이 부른다(`handle_batch`의 기존 의미와 같다).
  - **add(`CHECK_CONNECTION`).** 기존 `update_account_status` 뒤에 시도한다. DB에서 다시 읽어 모두 만족할 때만 부른다: 이번 확인의 reader가 `OK`, 고객 `ACTIVE` 또는 `SUSPENDED`(`TERMINATED`면 안 함), `disabled=false`, `connectionPurgedAt IS NULL`, 아직 허용 상태가 아님(허용 상태 = `busAllowedAt IS NOT NULL AND busRemovedAt IS NULL`). 성공하면 `busAllowedAt=clock_timestamp()`, 나머지 4열 NULL, 감사 `account.bus_allow_added`. 실패하면 매번 `busLastFailedAt`·`busLastCode`를 쓰고 로그 `bus.allow_failed`, 감사 `account.bus_allow_failed`는 `busFailAuditedAt`이 NULL이거나 24시간 이상 지났을 때만 1행(조건부 UPDATE가 1행일 때). 재시도는 다음 `CHECK_CONNECTION`이다.
  - **remove sweep(`SYNC_ALL_ACCOUNTS`).** `_fan_out`이 끝난 뒤(팬아웃이 예외로 끝나면 돌지 않는다). 대상 = `(disabled OR connectionPurgedAt IS NOT NULL) AND busRemovedAt IS NULL`이고 `TERMINATED` 고객의 `disabled=false` 계정은 뺀다. 정렬 `busLastFailedAt NULLS FIRST, id`, 한 번에 최대 10개. `reason`은 `connectionPurgedAt`이 있으면 `PURGED`, 아니면 `DISABLED`. 호출 직전 `t1=clock_timestamp()`를 잡고, 성공(`removed|absent`) 기록은 `WHERE busAllowedAt IS NULL OR busAllowedAt < t1`일 때만 한다(그 사이 새 add가 있었으면 0행, `bus.allow_deferred`, 다음 sweep이 다시 한다). 성공하면 `busRemovedAt`, 실패 3열 NULL, 감사 `account.bus_allow_removed`. 실패는 add와 같은 규칙(`account.bus_allow_failed` 24시간 억제). 시간이 모자라면 남은 계정은 다음 실행으로 미루고 `bus.allow_deferred` 한 번. sweep 전체가 예외로 끝나도 로그 `bus.sweep_failed`뿐이고 팬아웃 결과·`batchItemFailures`는 바뀌지 않는다.
  - **기록은 격리된다.** 어디서 예외가 나도(함수·DB·감사) `CHECK_CONNECTION`의 반환값과 `update_account_status` 결과, 팬아웃 결과는 그대로다. 로그 `bus.record_failed`. 기록 UPDATE가 0행이면(그 사이 계정 삭제) `code=ACCOUNT_GONE`.
  - **로그 키** `bus.allow_added`, `bus.allow_removed`, `bus.allow_failed`, `bus.allow_skipped`, `bus.allow_deferred`, `bus.record_failed`, `bus.sweep_failed`. 필드는 `cloudAccountId`, `action`, `reason`, `result`, `code`뿐이다.
  - **1부 범위.** ④ 완료 때 계정 비활성화, ⑤ 자동 DONE, 계정 삭제 409는 2부(#328b)다. 1부의 sweep 대상은 0012 백필로 `disabled=true`가 된 계정과 보관 정리로 `disabled`·`connectionPurgedAt`이 채워진 계정이다.

- **버스 허용 목록 상태 요약 `busAllowlistStatus`(D-68, #347).** 계정 목록 items·POST 201·PATCH 200·`GET /accounts/{id}/status`에 `busAllowlistStatus: { state, code, at }`가 있다. 세 키는 항상 있고 값이 없으면 `null`이다(`at`은 ISO). API는 DB의 bus 열을 읽기만 한다(쓰기는 엔진, §7).
  - `state`는 5개이고 판정 순서는 이렇다. ① `disabled`이거나 `connectionPurgedAt`이 있으면: `busRemovedAt`이 있으면 `REMOVED`(`at`=`busRemovedAt`, `code` null), 없으면 `REMOVE_PENDING`(`busLastFailedAt`이 있으면 `code`와 `at`=`busLastFailedAt`, 없으면 둘 다 null; 이 실패가 disable 전 add 실패인지 remove 실패인지는 구분하지 않는다). ② 그 밖에 `busAllowedAt`이 있고 `busRemovedAt`이 NULL이면 `ALLOWED`(`at`=`busAllowedAt`, `code` null). ③ 그 밖에 `busLastFailedAt`이 있으면 `ADD_FAILED`(`code`, `at`=`busLastFailedAt`). ④ 그 밖에 `busRemovedAt`이 있으면 `REMOVED`(`at`=`busRemovedAt`; SQL로 다시 켠 계정이 여기이고 다음 연결 확인 때 다시 add된다). ⑤ 그 밖에는 `NONE`(`code`·`at` null).
  - 판정은 "add 성공은 실패열과 `busRemovedAt`을 비운다", "remove 기록은 `busAllowedAt`보다 늦을 때만 한다"는 엔진 규칙에만 기대고 시각을 비교하지 않는다(시계 오차 무관).
  - `code`는 고정 목록의 값만 싣는다: #327 함수 코드(`INVALID_REQUEST`, `INVALID_ACCOUNT`, `INVALID_REASON`, `INVALID_EXTERNAL_ID`, `DENIED_ACCOUNT`, `ASSUME_ROLE_FAILED`, `ACCOUNT_MISMATCH`, `CONFIG`, `DESCRIBE_FAILED`, `PUT_FAILED`, `VERIFY_FAILED`, `REMOVE_FAILED`, `STILL_ALLOWED`, `INTERNAL`)와 엔진 정규화 코드(`FUNCTION_ERROR`, `BAD_RESPONSE`, `INVOKE_TIMEOUT`, `INVOKE_FAILED`, `ACCOUNT_GONE`). 목록에 없는 값(SQL로 쓴 임의 문자열, 소문자, 공백 등)은 `OTHER`로 바꾸고 DB의 원문을 내보내지 않는다. 예외 원문·ExternalId·새 AWS 계정 번호는 싣지 않는다.
  - **의미 고지.** `state`는 엔진이 DB에 남긴 기록이고 버스 정책의 실제 상태가 아니다. 수동 `bus-allowlist` 추가·제거(비상용·파일럿 경로, DB를 쓰지 않는다)는 반영되지 않는다. 그래서 수동으로 허용한 파일럿·리허설 C 계정은 스택을 갱신하기 전에는 `NONE` 또는 `ADD_FAILED`(`ASSUME_ROLE_FAILED`)로 보일 수 있다(D-68 개정, GO-LIVE 7-3). 콘솔은 이 상태를 "허용 안 됨"이라고 단정하지 않는다(`docs/ui/screens/customer-onboarding.md`).
  - **구분할 수 없는 경우.** 함수가 설정되지 않으면 엔진이 아무것도 쓰지 않으므로 "연결 확인 전", "reader 실패로 add 미시도", "함수 미설정", "시간 부족 미룸", "기록 실패"는 DB에서 구분되지 않고 모두 `NONE`이다(문구는 #339가 정한다). 시도했다가 실패한 경우만 `ADD_FAILED`로 구분된다. API는 엔진 환경변수를 모르므로 힌트 필드를 내지 않는다.
  - **해석 메모(분류 값 없음).** `ADD_FAILED`·`ASSUME_ROLE_FAILED`이고 같은 `/status` 응답의 reader가 `OK`면 옛 템플릿(Reader 신뢰에 전용 역할 없음)일 가능성이 크다. "스택 갱신 필요" 분류와 문구는 콘솔이 한다(`docs/ui/screens/customer-onboarding.md`). API는 분류 값을 내지 않는다.
  - 권한·격리는 기존과 같다: 목록·POST·PATCH는 ADMIN, `/status`는 직원 VIEWER 이상, 포털 사용자는 두 경로 모두 404, 범위 밖 고객의 계정은 404.
  - **배포 전제.** 이 변경 뒤에는 `findAccount`/`listAccounts`를 쓰는 모든 계정 경로(목록·POST·PATCH·`/status`·check 발행·DELETE 앞 조회)가 마이그레이션 0012의 bus 열을 읽는다. 0012가 없는 DB에서는 `column ... does not exist`로 500이 된다. 콘솔은 main 병합 뒤 자동 배포되고 운영 DB 마이그레이션(prod-db)은 사람이 돌리므로, **병합 전에 deploy-console 대상 DB에서 `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name='CloudAccount' AND column_name LIKE 'bus%'`가 5행(`busAllowedAt`, `busRemovedAt`, `busLastFailedAt`, `busLastCode`, `busFailAuditedAt`)인지 확인한다.** 아니면 병합하지 않고 prod-db를 먼저 돌린다.

## 7. 알람 엔진 ↔ DB 계약 (B10)

| 테이블 | 엔진 | 콘솔 | 비고 |
|---|---|---|---|
| CloudAccount | 읽기, `*Status`·`lastCheckedAt`·버스 허용 목록 5열(`busAllowedAt`·`busRemovedAt`·`busLastFailedAt`·`busLastCode`·`busFailAuditedAt`) 쓰기 | CRUD | D-68. `disabled`·`externalId`·역할 ARN·`connectionPurgedAt`은 쓰지 않음 |
| AuditLog | `account.bus_allow_*` INSERT만(9열, RETURNING 없음). 읽기·수정·삭제 없음 | 기록·읽기(기존 그대로) | D-68, SETUP-PROD-DB |
| CustomerOffboarding | `steps.ALARMS_DELETED`·`completedAt`만 쓰기(행 잠금) | 생성·읽기 | D-43 |
| Resource | 쓰기(upsert, 상태 전이) | 읽기 | 발견 실패 시 지우지 않음(4-9) |
| ManagedAlarm | 쓰기 | 읽기 | 버전 조건 |
| ThresholdDefault | 읽기 | 쓰기 | |
| ThresholdChange | `applyStatus`·`error`만 갱신 | INSERT | 추가만(그 외 컬럼 불변) |
| AlarmSyncRun | 쓰기 | 읽기 | |
| RemediationRequest | `EXECUTING→SUCCEEDED/FAILED` | 생성·승인 | |
| Alert / Incident | `CHECK_ALARM_LIVENESS` 결과로 해소(`resolvedVia=RECONCILE`), 지문 `episodeOpen=false` | 읽기·ack | I-6 3 |

엔진은 Prisma 클라이언트를 쓰지 않을 수 있다(Python 이식, D-05). 그 경우에도 위 표 밖의 테이블에 쓰지 않고, 스키마는 `prisma migrate`가 유일한 정본이다(D-09 원칙 6). 엔진 언어·DB 드라이버는 Q-API-05.

## 8. 콘솔 REST (B5)

역할 표기: V = VIEWER 이상, O = OPERATOR 이상, A = ADMIN, P(grant) = 고객사 담당자 + portalGrant. 역할 체계 자체는 미결(Q-DM-02)이라 이 열은 임시. **I** = MSP 직원(INTERNAL) 전용: 포털 사용자에게는 그 경로가 없다(파라미터를 보기 전에 같은 404, `/oncall/paging-path`와 같음).

**호출 경로 화면의 역할 (D-41, 확정).** Responders(`/customers/{id}/responders`), `/customers/{id}/paging-health`, `/rotations`, `/staff`, `/oncall/now`:
| 호출자 | 읽기(GET) | 쓰기(POST·PATCH·DELETE) |
|---|---|---|
| MSP VIEWER | 200 | 403 `ROLE_REQUIRED`(`details.role: "ADMIN"`), 바뀌는 것 없음 |
| MSP OPERATOR | 200 | 403 `ROLE_REQUIRED`, 바뀌는 것 없음 |
| MSP ADMIN | 200 | 규칙대로 실행 |
| 포털 사용자(저장된 역할과 무관, ADMIN이어도) | 같은 404 | 같은 404 |

지금 쓰기가 있는 것은 Responders와 `/rotations`(생성·수정·삭제·미리보기)이고 같은 규칙(ADMIN)이다. `/staff`에 쓰기 경로가 생기면 같은 규칙이다. 로테이션 쓰기는 대상에 따라 하나가 더 있다. **MSP 로테이션**(공용)은 범위가 좁혀진 직원에게 403 `FORBIDDEN`(역할 검사보다 먼저, 템플릿과 같음). **CUSTOMER 로테이션**은 그 고객 전체 범위(customerWide)가 아닌 직원에게 없는 id와 같은 404(Responders와 같음)이고, 그 고객 전체 범위 ADMIN은 자기 고객 로테이션을 만들고 고치고 지울 수 있다. 계약 테스트 `packages/api/test/contract/peopleContract.ts`의 "roles on Responders…(D-41)"가 메모리·SQL 저장소 둘 다에서 역할마다 고정한다.

**D-41 예외: 대타·교환 요청(11/27 사용자 결정).** `POST /rotations/{id}/overrides`는 OPERATOR 이상이 **자기 교대**(요청 구간 전체의 당번이 자기)에 대해서만 할 수 있고, 수락·거절(`.../{oid}/accept|decline`)은 OPERATOR 이상인 **받는 사람**만 한다. ADMIN(MSP 로테이션은 범위가 좁혀지지 않은 사람, CUSTOMER 로테이션은 그 고객 전체 범위인 사람)은 누구 것이든 요청·수락·거절한다. 당사자가 아닌 OPERATOR는 403 `NOT_PARTY`, VIEWER는 받는 사람이어도 403 `ROLE_REQUIRED`(`details.role: "OPERATOR"`)이고, MSP 로테이션에서 범위가 좁혀진 직원은 요청은 언제나·수락과 거절은 받는 사람이 아닐 때 403 `FORBIDDEN`(역할 검사보다 먼저)이다. CUSTOMER 로테이션은 그 고객 전체 범위가 아니면 없는 id와 같은 404, 포털 사용자는 같은 404다. 위 표의 OPERATOR 행에는 이 예외가 적용된다(로테이션 생성·수정·삭제는 여전히 ADMIN).

**배포 (D-09).** 콘솔 REST는 콘솔 앱 안에 있다: `apps/console/src/app/api/v1/[...path]/route.ts`(Node 런타임)가 `packages/api`의 `createApi`를 `packages/store-sql`(node-postgres, `DATABASE_URL`, 트랜잭션 풀러면 `DATABASE_POOLER=transaction` — db/README.md "Connecting")에 붙여 그대로 돌린다. 다른 서비스로 나가는 호출은 없다.
- **AuthContext는 서버가 세션에서 만든다.** 세션 쿠키(서명 검증) → `User.id` → `ACTIVE`인 사용자만 → `customerId`가 있으면 포털(그 고객 하나, PORTAL_USER 범위가 프로젝트·서비스면 그 하위로 좁힘), 없으면 MSP 직원(전 고객, D-34), 역할은 `User.role`. 요청 본문·헤더의 사용자·역할·고객 값은 읽지 않는다. 모르는·비활성 사용자는 401. **포털 사용자는 그 고객의 `Customer.status`가 `ACTIVE`일 때만 세션이 있다(D-42)**: `SUSPENDED`·`TERMINATED` 고객의 포털 사용자는 `sessionPrincipal` → null → 401(요청마다 확인하므로 상태를 바꾸면 다음 요청부터). MSP 직원은 고객 상태와 무관하고, 그런 고객의 데이터도 계속 본다. 고객 상태는 `PATCH /customers/{id}/status`로만 바꾼다(§8.4, ADMIN).
- 쓰기(POST/PUT/PATCH/DELETE)는 콘솔과 같은 Origin에서만(`sameOriginPost`, 아니면 403 `FORBIDDEN`). API로 넘기는 헤더는 `If-Match`·`If-None-Match`·`Idempotency-Key`뿐(쿠키는 넘기지 않음).
- 콘솔의 서버 컴포넌트·서버 액션은 같은 핸들러를 프로세스 안에서 부른다(같은 요청·응답 모양, 네트워크 없음).
- `DATABASE_URL`이 없으면 503 `NOT_CONFIGURED`(localhost 대체 없음). 목 모드(`MOCK_API=1`, 운영 금지)에서는 `/api/v1`이 404다.

### 8.0 범위: 트리, 목록 필터, 필터 밖 수치 (D-33, D-34)

콘솔 셸(`docs/ui/screens/shell-scope.md`)이 쓰는 계약이다. 필드 이름은 콘솔 구현(`apps/console/src/lib/api/types.ts`의 `ScopeTreeResponse`·`OutsideCounts`·`IncidentListQuery`·`OrgRef`, `packages/design-system/src/scope/model.ts`)과 같다.

| 메서드 경로 | 설명 | 권한 |
|---|---|---|
| GET `/scope-tree?onlyProblems=` | 왼쪽 트리·휴대폰 시트·`Ctrl/⌘K`의 데이터. 한 번에 전부(페이지네이션 없음). `onlyProblems=true`(선택)는 열린 인시던트가 있거나 `callHealth != OK`인 고객만 — 생략하면 전부 주고 콘솔이 거른다 | V, P |

```json
{ "customers": [
    { "id": "cus_…", "slug": "mirae", "name": "Mirae Pay", "status": "ACTIVE", "mine": true,
      "openIncidents": 1, "callHealth": "OK",
      "projects": [
        { "id": "prj_…", "slug": "core", "name": "Core", "openIncidents": 1, "ownSteps": false,
          "services": [ { "id": "svc_…", "slug": "payments-api", "name": "Payments API", "openIncidents": 1, "ownSteps": false } ] },
        { "id": "prj_…", "slug": "data-platform", "name": "Data platform", "openIncidents": 0, "ownSteps": true, "services": [] } ] } ] }
```

| 필드 | 뜻 |
|---|---|
| `status` | `ACTIVE \| SUSPENDED \| TERMINATED`. 고객 단계만. 범위 안 MSP 직원은 모두 본다(D-41, ADMIN 전용 아님; 콘솔의 정지·해지 배지). 포털 사용자는 고객이 `ACTIVE`가 아니면 세션이 없어(D-42, 401) 항상 `ACTIVE`만 받는다. `GET /customers/{id}/status`와 같은 값 |
| `openIncidents` | 그 노드 아래 열린 인시던트 수(TRIGGERED, 아직 아무도 확인하지 않음 — 메뉴 배지와 같은 정의). 상위 = 하위 합 |
| `callHealth` | `OK \| AT_RISK \| UNREACHABLE`. 고객 단계만. `/customers/{id}/paging-health`의 `level`과 같은 계산(D-32) |
| `ownSteps` | 그 프로젝트·서비스에 호출 순서 덮어쓰기(PagingOverride)가 있음. 고객 노드에는 없다 |
| `mine` | 세션 사용자가 그 고객의 Responder(직접 또는 템플릿 경유). 서버가 계산 |
| `slug` | 부모 안에서 유일, `^[a-z0-9][a-z0-9-]{0,63}$` |

트리 표식은 `callHealth`·`ownSteps`·`mine` 3종이고, 고객 노드의 `status`는 정지·해지 배지용이다. 임계치 검토 수(Needs review)는 넣지 않는다.

**테넌트 규칙 (security R-1).** 콘솔은 받은 트리를 그대로 그리고 모든 화면의 페이로드로 브라우저에 내려보낸다. 격리는 이 응답이 전부다.
1. 서버가 구한 customerId 집합 안의 고객만 준다. 프로젝트·서비스 범위(ContactScope PROJECT/SERVICE)인 사용자는 그 하위만.
2. `openIncidents`·`callHealth`도 같은 범위로 계산한다. **범위 밖 노드는 개수 0이 아니라 아예 없다.**
3. 포털(고객) 사용자: 자기 고객 하나. `callHealth`는 실제 값과 무관하게 `"OK"` 고정(MSP 내부 정보라 내보내지 않는다. 콘솔 타입에서 필수 필드라 빼지 않는다), `mine`은 `false`.
4. 미매핑 계정은 트리에 없다(고객이 아니다).
5. `ETag` / `If-None-Match` 지원(304). 콘솔은 30초마다, 그리고 Acknowledge·저장 뒤에 다시 부른다. ETag는 호출자 범위를 포함해 계산한다(다른 사용자의 트리와 같은 ETag 금지).
6. slug 예약어(`incidents` `incident` `monitoring` `call-order` `people` `maintenance` `thresholds` `alarms` `resources` `settings` `new` `-`)는 프로젝트·서비스·고객 생성 시 접미사를 붙여 피한다(컬럼과 규칙: DATA-MODEL §1 Customer · Project / Service. 이름 변경 시 옛 주소 처리만 미결 Q-API-09).

**목록의 범위 필터.** 아래 목록은 모두 `customer` · `project` · `service`(slug) · `mine=1`을 받는다(§2 "범위 필터"): `/incidents`, `/resources`, `/managed-alarms`, `/oncall/now`, `/contacts`, `/contacts/needs-action`, `/maintenance-windows`, `/threshold-changes`, `/remediation-requests`, `/rotations?scope=CUSTOMER`. 응답 항목의 `org.customer` · `org.project` · `org.service`(`OrgRef`)에는 `{ id, name, slug }`가 있다 — `slug`는 필수이고, 범위 안일 때만 나간다(단건이 404면 slug도 없다. 콘솔이 slug로 주소를 만들기 때문에 명시한다).

| 목록 | 범위 필터의 뜻 |
|---|---|
| `/incidents`, `/resources`, `/managed-alarms` | 그 노드에 속한 것(하위 포함). 미매핑 계정 인시던트는 INTERNAL 사용자에게, 범위 필터가 없을 때와 `mine=1`일 때만 |
| `/oncall/now` (Call order 목록) | 그 범위에 적용되는 호출 순서 행: 고객 행 + 범위 안에서 자기 단계를 가진 프로젝트·서비스 행 + 요청한 노드 자신의 행(물려받았으면 `inheritedFrom`) |
| `/contacts` (People) | **그 범위에서 호출되거나 알림 받는 사람 전부**(직원 포함). 항목마다 `reach: { paged?: {stepIndex, atMin, via: PERSON\|ROTATION\|ALL_RESPONDERS, from: {level,id,name}}, notified?: {scope:{level,id,name}} }`. `/oncall/paging-path`와 같은 해석 함수여야 한다(사람 목록 = 호출 문장) |
| `/maintenance-windows` | 범위가 그 노드와 겹치는 창(상위·하위 포함) |

**필터 밖 수치 (`outside`).** 범위 필터(`customer`/`project`/`service`)나 `mine`이 걸린 요청의 응답에 서버가 넣는다. 필터가 없으면 `outside: null`. 상태·심각도·검색 필터는 이 값을 바꾸지 않는다.

| 목록 | 필드 | 뜻 |
|---|---|---|
| GET `/incidents` | `outside: { open, unmapped, acknowledged }` | 범위 필터가 가린 건수. `open` = TRIGGERED(에스컬레이션 포함), `unmapped` = 그중 미매핑 계정 것(`open`에 포함), `acknowledged` = ACKNOWLEDGED. 불변식: 목록의 `counts.open` + `outside.open` = 필터 없는 요청의 `counts.open`(메뉴 배지) |
| GET `/resources`, `/managed-alarms` | `outside: { needsReview, inAlarm }` | Monitoring 칩 줄의 `Outside this view: 2 need review · 3 in alarm` |

- **`outside`는 호출자 범위 안의 인시던트만 센다.** 고객·포털 사용자에게 다른 테넌트의 건수가 섞이지 않는다. 불변식은 범위 안에서만 성립한다.
- `outside.unmapped`와 `unmapped[]`는 고객 사용자에게 0 / 빈 배열(§2 "미매핑 계정은 내부 전용"). #338 뒤 새 미매핑 데이터가 생기지 않으므로 과거 행만 센다.
- `counts`(배지 포함)도 범위를 적용한다.
- 따로 엔드포인트를 두지 않는다(목록과 한 트랜잭션에서 세야 불변식이 맞는다).

### 8.1 인시던트·알림
| 메서드 경로 | 설명 | 권한 |
|---|---|---|
| GET `/incidents` | 목록. 필터 status, severity, customerId, `customer`·`project`·`service`(slug), `mine`, assignee=me, unmapped, source, q. 응답 `{ items, nextCursor, counts, unmapped[], outside }`: `counts`(같은 필터 기준, 9-5), `unmapped[{awsAccountId, alertCount}]`(INTERNAL만, #338 뒤 새 데이터가 생기지 않는다. 과거 행만), `outside`(§8.0). 범위 필터 없는 요청이 기본 보기다(D-34). 목록·상세 항목에 `pagingSuppressed: null \| CUSTOMER_SUSPENDED \| CUSTOMER_TERMINATED`(D-43: 고객이 정지·해지일 때 열렸거나 발견돼 호출하지 않는 인시던트, 복귀 뒤에도 유지) | V |
| GET `/incidents/{id}` | 범위 밖·없음은 같은 404(하위 `/timeline`·`/notifications` 포함, §2). 미매핑 계정 인시던트는 INTERNAL만. 상세: 구성원 알림, 담당 스냅샷, 에스컬레이션 진행, 억제 이유, RCA 자리(D-14) | V |
| GET `/incidents/{id}/timeline` | IncidentEvent 커서 | V |
| GET `/incidents/{id}/notifications` | NotificationLog(P3-2). 항목 `{ id, at, channel, status, targetSummary, escalationStep, reason, attempt }` + 내부 사용자에게만 `providerMessageId`, `warnings`, `error`. **`reason`**(모든 사용자): 실패 이유 코드 `TIMEOUT \| INVALID_DESTINATION \| RATE_LIMITED \| PROVIDER_REJECTED \| PROVIDER_ERROR \| NOT_CONFIGURED \| GAVE_UP` 또는 `null`. `error`(가린 업체 문구)는 기본(`STORE_PROVIDER_TEXT=false`, D-39 임시)에서 **내부 ADMIN에게만** 값이 있고(가린 발췌, 120자 이하) 내부 OPERATOR·VIEWER에게는 `null`이다. `STORE_PROVIDER_TEXT=true`면 내부 OPERATOR·ADMIN이 가린 300자를 본다. 포털 응답에는 어느 쪽이든 키가 없다. 가리기(마스킹)는 패턴 방식이라 완전하지 않다(중립 키 아래의 비밀값, 문장 속 값 등은 통과) — 그래서 기본이 "코드 + 짧은 발췌, 읽는 사람 최소"다 | V |
| POST `/incidents/{id}/ack` | TRIGGERED→ACKNOWLEDGED. **`If-Match: <version>` 필수**(없으면 400, 불일치 409 `VERSION_CONFLICT` — 오래된 목록에서 누른 Ack가 그 사이 재발화·에스컬레이션된 인시던트에 적용되지 않게, security R-3). 응답 `{ incident, undoToken }` — 목록 행·카드·패널의 Acknowledge는 이 엔드포인트를 쓴다. `undoToken`은 `/incidents/bulk/undo`에 그대로 쓴다(5분, Ack한 본인, 그 사이 다른 전이가 없을 때. 에스컬레이션은 멈췄던 단계부터 이어진다) | O |
| POST `/incidents/{id}/resolve` | `{ kind?, note? }` → Resolution. **`If-Match` 필수**(ack와 같음: 없으면 400, 불일치 409) | O |
| POST `/incidents/{id}/escalate` | 즉시 다음 단계. **`If-Match` 필수.** 인시던트당 60초에 1회(429 `RATE_LIMITED` + `Retry-After`). 점검 창이 덮으면 409 `MUTED_BY_MAINTENANCE`(SEV-1 제외). 일괄 처리에는 없다 | O |
| POST `/incidents/bulk` | `{ action: "ack"|"resolve", items: [{ id, version }], preview: true }` → 대상 목록 → `preview:false`로 실행, 응답 `{ done[], conflicts[{id, code}], undoToken }`. **항목마다 `version` 필수**: 버전이 다른 항목은 건너뛰고 `conflicts`에 `VERSION_CONFLICT`로 돌려준다(나머지는 실행). 버전 없는 `ids[]`만 보내는 형식은 받지 않는다(R-3). 범위 밖 id는 `conflicts`에 `NOT_FOUND` | O |
| POST `/incidents/bulk/undo` | `{ undoToken }` (5분) → `{ restored[], skipped[{id, code}] }`. 단건 Ack의 `undoToken`도 받는다. **Undo 규칙:** 누른 사람만, 1회, 그 뒤로 아무도 건드리지 않은 항목만(버전이 같아야 함, 아니면 `skipped`에 `VERSION_CONFLICT`). 모르는·쓴·만료된·남의 토큰은 같은 404. Ack를 되돌리면 호출은 멈췄던 단계에서 이어지고, Ack 때문에 취소됐던 **현재 단계의** 대기 중 호출만 되살아난다(이미 나간 호출은 다시 보내지 않고, 이전 단계·다른 사유의 건너뜀은 그대로, 다음 단계 시각은 옮기지 않음). Resolve를 되돌린 인시던트는 병합 대상으로 돌아가지 않는다 | O |
| GET `/alerts/{id}` | 알림(지문) 상세, RawEvent 이력, 억제 판정 이력 | V |

**목록·상세 항목의 확정 필드 (11/12, 콘솔 `types.ts`의 PROPOSED 정리).** `key`(표시 키 `INC-yyyymmdd-HHMM-XXXX`, UTC), `escalated`(TRIGGERED이고 한 단계 이상 나감), `escalation { state: PAGING\|MUTED\|STOPPED_ACKED\|STOPPED_RESOLVED\|STOPPED_EXHAUSTED\|NEVER_ESCALATING\|UNREACHABLE, step, firedSteps, totalSteps, repeat, repeatCount, nextAt, nextLabel, doneAt, baseAt, stoppedAt, renotifyAt, mutedByMaintenance }`, 상세의 `paged[{label, at, done}]`. `assignmentSnapshot.planLabel`은 문장으로만 준다(구조화된 style·plan·edited는 없다 — 콘솔이 문장을 해석). `counts.meta`(타일 보조 줄)는 **선택이고 아직 보내지 않는다**(콘솔은 "—"/0).

**포털(고객) 사용자 응답 모양 (D-36).** 인시던트 목록·상세·타임라인·통지 기록은 같은 경로를 쓰되 내부 식별자가 없다. `assignee` / `acknowledgedBy` / `resolvedBy`: `{ name }`만(`contactId`·`via` 없음). `assignmentSnapshot`: `{ capturedAt, planLabel, level, repeatCount, steps[{ index, atMin, targetType, resolved[{ name }], channels, label? }] }`(`pagingConfigId`·`targetId` 없음). 타임라인 항목: `actorId: null`, `message`는 구조화 데이터로 다시 만든 문장. 통지 기록: `providerMessageId`·`error`·`warnings` 없음, 채널은 `Slack channel`. **MSP 직원 이름은 `MSP on-call`**로 나가고(플래그 `PORTAL_SHOWS_STAFF_NAMES=true`일 때만 실명), 그 고객 자신의 사람은 실명이다. `awsAccountIds`는 빈 배열.

| POST `/alerts/{id}/ack` | 알림 단위 ack — **Ack 단위 미결(Q-DM-05)**, 결정 전까지 404 비활성 | O |

### 8.2 노이즈
| 메서드 경로 | 설명 | 권한 |
|---|---|---|
| GET/POST `/maintenance-windows` | 목록/생성. 목록은 범위 필터(§8.0). 생성 본문에 범위 `{customerId, projectId?, serviceId?}`(ID) 필수(미리 채우지 않는다, D-33 ⑦). 30일 상한, 과거 구간 400. SEV-1 예외 문구 고정 표시(D-17) | O, P(silences) |
| POST `/maintenance-windows/preview` | 생성과 같은 본문 → `{ services[{id,name}], openIncidents: {muted, sev1KeepsPaging}, existing[{id, scope, window}] }`. 생성 패널의 `Applies to` · `Mutes` · `Already here` | O, P(silences) |
| POST `/maintenance-windows/{id}/revoke` | | O, P(silences) |
| GET/PUT `/settings/suppression` | SuppressionPolicy, 범위 검증 400 | A |
| GET/PUT `/settings/severity-mapping` | 표 하나(D-18) | A |

### 8.3 온콜
| 메서드 경로 | 설명 | 권한 |
|---|---|---|
| GET/POST `/schedules`, PATCH/DELETE `/schedules/{id}` | 시프트 포함 | A |
| ~~`/schedules/{id}/overrides…`~~ | 아래 `/rotations/{id}/overrides`·`/rotations/{id}/overrides/{oid}/accept\|decline`로 대체됐다(일정 `/schedules`는 로테이션으로 바뀜). 이 절의 옛 행(GET 목록, DELETE 요청자 취소, `remind`)은 **미구현**이다: DELETE(취소)·remind·목록 GET, 그리고 요청이 왔다는 알림(Slack·이메일)과 거절 시 요청자 알림은 #39(업체 결정) 이후다. 지금은 응답과 감사 로그(`override.request`·`override.accept`·`override.decline`)만 남긴다 | |
| POST `/rotations/{id}/overrides` | **구현됨.** 대체(COVER)·교환(SWAP) 요청. 본문 `{ kind: "COVER"\|"SWAP", startAt, endAt, toContactId, swapStartAt?, swapEndAt?, reason? }`(ISO 8601 시각, `fromContactId`는 받지 않는다: 알 수 없는 키 400). `reason` 500자 이하·제어 문자 없음. 201 + Override 본문, 감사 `override.request`. 생성 시 `PENDING` — 수락 전에는 당번이 바뀌지 않는다(D-28). **검사 순서:** 포털 404 → 없는 id·고객 전체 범위가 아닌 CUSTOMER 로테이션 404 → MSP 로테이션 + 좁혀진 직원 403 `FORBIDDEN` → VIEWER 403 `ROLE_REQUIRED`(`details.role: "OPERATOR"`) → ADMIN이 아니고 연락처(`Contact.userId`)가 없으면 403 `NOT_PARTY`(본문을 읽기 전) → 본문 400(`startAt`<`endAt`, `endAt` > 지금, `endAt` ≤ 지금+62일, `toContactId`는 MSP는 활성 INTERNAL, CUSTOMER는 활성 INTERNAL 또는 그 고객의 PAGEABLE, SWAP은 두 번째 구간 필수·같은 규칙·첫 구간과 겹치지 않음) → 해지 고객 409 `CUSTOMER_TERMINATED` → 트랜잭션(잠금 순서: Rotation FOR SHARE → Customer FOR SHARE(CUSTOMER 로테이션) → `pg_advisory_xact_lock(hashtext('override:'‖로테이션 id'))`): 해지 재확인 → 요청 구간의 실효 구간 `[max(startAt, 지금), endAt)`이 수락된(`ACCEPTED`) 다른 요청과 겹치면 409 `OVERRIDE_OVERLAP`(`details.overrideId`; RotationPin·PENDING과의 겹침은 막지 않는다) → 당사자 확인: ADMIN이 아니면 실효 구간 내내 당번이 호출자가 아니면 403 `NOT_PARTY`, ADMIN이면 `from`은 실효 구간의 당번 한 사람(여럿이거나 없으면 400 field `startAt`), `from` = `to`이면 400 field `toContactId`, SWAP은 두 번째 실효 구간 내내 당번이 `to`가 아니면 400 field `swapStartAt` → INSERT(SWAP은 두 행) + 감사. 당번 해석은 pin → ACCEPTED Override → Leave(`onCallAt`) | O(당사자), A(누구 것이든) (D-41 예외) |
| POST `/rotations/{id}/overrides/{oid}/accept` | **구현됨.** 본문 없음 또는 `{}`. 받는 사람(주 행의 `contactId`)이 `PENDING`을 수락한다. 200 + Override 본문, 감사 `override.accept`. **검사 순서:** 포털 404 → 없는 id·SWAP의 두 번째 행의 id·다른 로테이션의 id·고객 전체 범위가 아닌 CUSTOMER 로테이션 404 → MSP + 좁혀진 직원 + 받는 사람이 아니면 403 `FORBIDDEN` → VIEWER 403 `ROLE_REQUIRED` → ADMIN도 받는 사람도 아니면 403 `NOT_PARTY` → 본문 400 → 해지 409 → 트랜잭션(요청과 같은 잠금 순서 + 대상 행 FOR UPDATE, 주 → 보조): 실질 상태가 `PENDING`이 아니면 409 `OVERRIDE_NOT_PENDING`(`details.status`) → `fromContactId`가 없는 옛 행이면 409 `SHIFT_CHANGED` → SWAP인데 두 번째 행(짝)이 없으면(깨진 데이터) 단방향 COVER로 받지 않고 409 `SHIFT_CHANGED`(`details.range` = `SWAP`; 같은 경우 거절은 일정을 바꾸지 않으므로 200 `DECLINED`) → 같은 로테이션의 다른 `ACCEPTED`(자기 짝 제외)와 주·보조 실효 구간이 겹치면 409 `OVERRIDE_OVERLAP` → 요청 때의 당번이 그대로인지(주 구간 전체가 아직 `from`, SWAP은 보조 구간 전체가 아직 `to`) 아니면 409 `SHIFT_CHANGED`(`details.range`) → 받는 사람(SWAP은 요청자도)이 더는 이 로테이션에서 호출할 수 있는 활성 사람이 아니면 400 `VALIDATION_FAILED`(field `toContactId`). 효과: 주·보조 행마다 `startAt := max(startAt, 수락 시각)`, `status = ACCEPTED`, `respondedAt`·`respondedBy`. 감사 `before`에 요청 때의 `startAt`을 남긴다. 그때부터 받는 사람이 틱·`/oncall/now`·paging-path·shifts·until의 당번이다 | O(받는 사람), A (D-41 예외) |
| POST `/rotations/{id}/overrides/{oid}/decline` | **구현됨.** 본문 `{ note? }`(500자 이하·제어 문자 없음). 검사 순서는 accept와 같고 실질 상태가 `PENDING`이면 `DECLINED`로 바꾸고 끝낸다(겹침·당번 검사 없음). 200 + Override 본문, 감사 `override.decline`. 요청자에게 알림은 미구현(#39) | O(받는 사람), A (D-41 예외) |
| Override 본문 | `{ id, rotationId, kind, status: PENDING\|ACCEPTED\|DECLINED\|CANCELLED\|EXPIRED, startAt, endAt, swap: { startAt, endAt }\|null, from: { contactId, name }\|null, to: { contactId, name }, reason, requestedAt\|null, expiresAt\|null, respondedAt\|null }`. SWAP은 DB에 두 행(주 행: `contactId` = 받는 사람, 범위 = 요청자 교대 / 보조 행: `contactId` = 요청자, 범위 = 받는 사람 교대, `pairId` = 주 행)이고 본문은 주 행 기준(`swap` = 보조 범위). `status`의 `EXPIRED`는 저장하지 않고 계산한다: 저장값이 `PENDING`이고 `expiresAt` ≤ 지금. 옛 행(`fromContactId`·`requestedAt`·`expiresAt` 없음)은 `from`·`requestedAt`·`expiresAt`이 `null` | |
| **만료** | 구간마다 한계: 요청 시각에 이미 시작한 구간(`startAt` ≤ `requestedAt`)은 `endAt`, 아직 시작하지 않은 구간은 `startAt`. `expiresAt` = min(주 구간 한계, 보조 구간 한계(SWAP), `requestedAt` + 48시간)을 생성 때 저장한다. 즉 미래 요청은 시작 시각과 `requestedAt`+48시간 중 먼저 오는 때, 이미 시작된 요청은 `endAt`과 `requestedAt`+48시간 중 먼저 오는 때 `EXPIRED`가 된다(SWAP은 두 구간 한계 중 먼저 오는 것). 시작을 지금으로 당기지 않는다. 옛 행(`expiresAt` 없음)은 만료하지 않는다. 만료된 요청은 수락·거절이 409 `OVERRIDE_NOT_PENDING`(`EXPIRED`)이고 shifts 목록과 PATCH `/rotations/{id}`의 pin 보호에서 빠진다. 작업은 없고 시계가 정한다 | |
| GET `/oncall/now?customerId=&customer=&project=&service=&mine=&onlyProblems=` | Call order 목록(구현됨). 응답 `{ rotations: RotationSummary[], rows: CallOrderRow[] }`. `rows[]`: 고객 행(항상 `own: true`) + 범위 안에서 자기 단계를 가진 프로젝트·서비스 행 + 요청한 노드 자신의 행(물려받았으면 `own: false`, `inheritedFrom {level,id,name}`). 행 `{ key: "<customer>/<project>/<service>" slug, org: OrgChain, level, own, inheritedFrom, style, plan, edited, steps: PagingPathStep[](아래 paging-path와 같은 모양), repeatCount, responderCount(Pageable), health: {level, problems: n, first?} \| null(고객 행만) }`. 정렬: UNREACHABLE → AT_RISK → OK, 같으면 이름. `onlyProblems=true`: health가 OK가 아니거나 열린 인시던트가 있는 고객만. 범위가 프로젝트·서비스로 좁혀진 직원은 그 하위 행만. `rotations[]`는 아래 `/rotations` 항목 모양. 알림 해석과 같은 함수(Leave·Override 적용). `contactId`·`style` 파라미터는 아직 없다 | V, I |
| GET `/oncall/paging-path?q=` 또는 `?resourceId=` / `?serviceId=` / `?projectId=` / `?customerId=` / slug `?customer=[&project=[&service=]]`(콘솔 패널) | **INTERNAL 전용**: 포털 사용자에게는 이 경로가 없다(파라미터를 보기 전에 404). "Who gets paged for…". 응답 `{ path: [{level:"RESOURCE"\|"SERVICE"\|"PROJECT"\|"CUSTOMER", id, name}], customer: {id,name}, inheritedFrom: {level, id, name}, style, plan, edited, pagingConfigId, version, steps: [{atMin, targetType:"PERSON"\|"ROTATION"\|"ALL_RESPONDERS", targetId?, nowIds[], names[], channels}], repeatCount, stopAtMin, sentence, customerNotified: [{contactId, name, scope:{level,id,name}}] }`(Notify only 고객 사람). 추가 필드: `own`(요청한 단계 자신이 단계를 가짐), `sharedRotationId`(SHARED_ROTATION), 단계마다 `targetName`(로테이션·사람 이름)·`targetIsCustomerPerson`, 아무에게도 닿지 않으면 `warning: "NOBODY_REACHABLE"`, 설정이 없으면 `warning: "NO_CALL_ORDER"`·`inheritedFrom: null`. `updatedByName`·`updatedAt`은 선택(아직 보내지 않음). `q`는 이름 접두 검색, 여러 건이면 `candidates[]` 반환. `/oncall/now`와 같은 해석 함수 | V |
| GET/PUT `/customers/{id}/paging` | D-30 개정. `{ style: ALL_AT_ONCE\|CUSTOMER_ROTATION\|SHARED_ROTATION\|CUSTOM, plan: STANDARD\|URGENT\|QUIET, sharedRotationId?, steps[{atMin, targetType: PERSON\|ROTATION\|ALL_RESPONDERS, targetId?, channels[]}], repeatCount }` (If-Match). `plan`만 바꾸면 서버가 템플릿으로 단계 재생성(`edited=false`). 응답에 `sentence`(실명 미리보기)와 `sendCap { perCycle, perHour, limits, exceeded }`(지금 Responder 기준으로 매번 다시 계산, `exceeded`는 `null` 또는 지금 저장하면 받을 오류 코드). **아직 저장한 단계가 없으면 GET은 `version: 0`, `steps: []`, ETag `"0"`을 주고, 첫 PUT은 `If-Match: 0`으로 보내 201을 받는다**(이후 PUT은 200). 삭제 후 다시 만들어도 버전은 이어진다. 한도는 §2 "한도" | A |
| PUT/DELETE `/customers/{id}/paging-overrides/{scopeType}/{scopeId}` | PROJECT·SERVICE 덮어쓰기. 해석 service › project › customer | A |
| GET `/customers/{id}/paging-health` | D-32. `{ level: OK\|AT_RISK\|UNREACHABLE, problems[{ code: NO_PAGEABLE_RESPONDER\|NO_VERIFIED_PHONE\|STEP_UNVERIFIED_ONLY\|ROTATION_GAP\|SEND_CAP_EXCEEDED, stepIndex?, contactIds[], rotationId?, from?, to?, message, skipped? }] }`. 서버가 Responders·단계·채널 검증·교대표(앞으로 14일)로 계산(core `pagingHealth`, 트리의 `callHealth`와 같은 함수). 저장하지 않음. Call order 화면이 모든 직원에게 보여 주므로 읽기는 V(11/12, 이전 A). 고객 전체 범위의 직원만(좁혀진 직원은 404) | V, I |
| GET `/customers?pagingHealth=UNREACHABLE,AT_RISK` | 고객사 목록 필터. 목록 항목마다 `pagingHealth.level`과 `problems` 개수 포함. 정렬 기본: UNREACHABLE → AT_RISK → OK | A |
| GET `/oncall/now?onlyProblems=true` | Call order 목록. ~~고객사 10곳 초과 시 콘솔이 기본으로 켬~~ → 트리의 `Only with problems`(`/scope-tree`)가 대신하고 기본은 꺼짐 | V, I (D-41, 이전 A) |
| GET `/customers/{id}/responders` | 아래 "Responders" 참조 | V, I |
| POST `/customers/{id}/responders`, PATCH/DELETE `/customers/{id}/responders/{contactId}` | 아래 "Responders" 참조. `If-Match: <목록 version>` 필수 | A, I |
| GET `/rotations/{id}/shifts?from=&to=` | **구현됨.** 기본 `from`=지금, `to`=`from`+8일(DAILY)/28일(WEEKLY). ISO 시각이 아니거나 `from`≥`to`거나 62일을 넘으면 400. `{ rotationId, version, cadence, handover, from, to, rows[] }`, 행 `{ start, end, contactId, name, scheduled{contactId,name}\|null, pinned, overrides[{id(요청의 id: SWAP의 보조 행도 주 행의 id),contactId,name,fromContactId\|null,startAt,endAt,kind,status(PENDING\|ACCEPTED),expiresAt\|null, side(MAIN\|SWAP: 주 행이면 MAIN, SWAP의 보조 행이면 SWAP), toContactId(받는 사람 = 언제나 주 행의 contactId), requester{contactId,name}\|null(주 행의 fromContactId, 옛 행은 null)}](실질 EXPIRED인 PENDING은 뺀다), holders[{contactId\|null,name\|null,start,end}], leave? }`. `holders` = 행 구간 [start,end)를 실효 당번(pin → ACCEPTED Override → Leave, core `onCallAt`과 같은 해석)이 바뀌는 지점에서 나눈 목록(같은 당번이 이어지면 합친다, 당번 없으면 contactId null). PENDING 요청은 holders를 바꾸지 않는다. 행 = 기본 시간표 구간(pin 포함, 첫 행은 `from`을 담은 구간). 과거 구간은 지금 규칙으로 다시 계산한 것이지 이력이 아니다. 없는 id·범위 밖 CUSTOMER 로테이션은 404 | V, I |
| GET `/rotations/{id}/usage` | **구현됨.** `{ rotationId, customers[{ id, name, slug, status, steps[{ pagingConfigId, level, scopeId, stepIndex(1부터), shared }] }] }`(`shared` = 모든 고객이 함께 쓰는 MSP 로테이션이면 true). 범위가 좁은 직원에게는 보이는 고객·노드의 행만(개수도 노출 안 함). CUSTOMER 로테이션은 그 로테이션 고객의 행만(옛 데이터로 다른 고객의 단계가 가리켜도 내보내지 않음). 없는 id·범위 밖 CUSTOMER 로테이션은 404 | V, I |
| POST `/rotations` | **구현됨.** `{ scope, customerId?(CUSTOMER 필수, MSP면 400), name(1~80자, 앞뒤 공백 제거), cadence DAILY\|WEEKLY, handover{ minute 0~1439, dow 0~6(WEEKLY 필수, DAILY면 400) }, members[](1~50명, 중복 없음) }`. MSP는 활성 INTERNAL만, CUSTOMER는 활성 INTERNAL + 그 고객의 PAGEABLE Responder(아니면 400 field `members`). 첫 교대는 지금 이하의 가장 최근 인계 시각에 시작하고 `members[0]`이 지금 당번이다. 같은 고객(MSP는 null) 안 같은 이름 409 `ALREADY_EXISTS`, 해지 고객 409 `CUSTOMER_TERMINATED`. 201 + `ETag: "0"` + RotationSummary, 감사 `rotation.create`. **검사 순서:** 포털 사용자 404(본문을 읽기 전, `/oncall/paging-path`와 같음) → 범위가 좁혀지지 않은 직원이 ADMIN이 아니면 본문을 읽기 전에 403 `ROLE_REQUIRED` → 본문의 `scope`·`customerId`(없거나 틀리면 400; 범위가 좁혀진 직원이 `scope` 없이 보내도 400) → MSP: 범위가 좁은 직원 403 `FORBIDDEN` → `ROLE_REQUIRED` / CUSTOMER: 고객 전체 범위가 아니면 404 → `ROLE_REQUIRED` → 본문 검증 | A, I (D-41) |
| POST `/rotations/{id}/preview` | **구현됨.** 본문 `{ name?, members?, handover?, cadence? }`(셋 중 하나는 필수). `cadence`가 저장값과 다르면 400 field `cadence`(같으면 무시, 바꾸려면 새 로테이션). `scope`·`customerId`는 알 수 없는 키로 400(로테이션의 고객은 바뀌지 않는다). 새로 넣는 사람만 멤버 검증. 응답 `{ rotationId, version, handover, anchorAt, rows[{start,end,before,after,kept,changed}], nextShift{before,after}, pins[], customers[{id,name}], totals{customers,changedRows,pins}, previewHash }`. 행 경계 = 옛·새 시간표 경계의 합집합을 창(지금 교대의 시작부터 8교대/4교대) 안으로 자른 것이라 인계 시각이 바뀌면 행이 8/4개를 넘을 수 있다. 같은 멤버 집합의 순서만 바꾸면 인계 시각이 그대로라 정확히 8/4행이다(인접 행의 (before, after, kept)가 같으면 합친다). `kept` = 지금 교대·대타 요청이 걸린 교대(옛 사람이 유지됨). 쓰는 것 없음 | A, I (D-41) |
| PATCH `/rotations/{id}` | **구현됨.** 본문 `{ name?, members?, handover?, cadence?, previewHash? }`. `If-Match: <version>` 필수(없으면 400, 다르면 409 `VERSION_CONFLICT`, `details.currentVersion`). MSP 로테이션에서 `members`·`handover`가 있으면 `previewHash`(64 hex) 필수(없으면 400), CUSTOMER 로테이션은 선택(주면 검사). 저장 트랜잭션에서 로테이션 행을 잠그고 같은 계산을 다시 해서 해시가 다르면 409 `PREVIEW_STALE`(`details.currentVersion`, 아무것도 쓰지 않음). 해시는 자르지 않은 pin 전체를 포함하므로, 미리보기 뒤 새로 걸린 PENDING·ACCEPTED 대타 요청은 그 교대가 창 밖이고 새 당번이 그 교대 전체에서 옛 사람과 같아 pin이 생기지 않을 때만 200이고 그 밖에는 409다. 이름이 같은 고객의 다른 로테이션과 겹치면 409 `ALREADY_EXISTS`(DB 유니크 위반은 `Rotation_customerId_name_key`일 때만 이 코드, 다른 유니크 위반은 500). CUSTOMER 로테이션이면 미리보기의 `customers`·`totals.customers`·`previewHash`의 고객 목록과 PATCH `affected`는 그 로테이션 고객만 센다(해지 고객 제외, 다른 고객의 옛 단계는 포함하지 않는다). CUSTOMER 로테이션의 고객이 게이트 뒤에 해지돼도 저장 트랜잭션이 로테이션 행을 잠근 뒤 고객 행을 FOR SHARE로 읽어 409 `CUSTOMER_TERMINATED`(아무것도 쓰지 않음). 이름·멤버 순서·인계가 지금과 같으면 쓰기·감사·버전 변화 없이 200. 한 트랜잭션에서 Rotation(`version`+1)·RotationMember·RotationPin을 바꾸고 감사 `rotation.update`(`customerId` = 로테이션 고객 또는 null)와, MSP이고 시간표가 바뀌면(미리보기 창 밖의 변경이라 `changedRows`가 0이어도) 영향 고객마다 `rotation.apply`를 쓴다. 200 + RotationSummary + `affected`(영향 고객 수) + `ETag` | A, I (D-41) |
| DELETE `/rotations/{id}` | **구현됨.** `If-Match` 필수(400/409). 어느 고객이든(해지 고객 포함) 호출 순서 단계가 이 로테이션을 가리키면 409 `IN_USE`(`details.usage` = usage 응답과 같은 모양, 아무것도 지우지 않음). CUSTOMER 로테이션의 `details.usage`에는 그 로테이션 고객의 행만 담는다(옛 데이터로 다른 고객의 단계가 가리켜도 막기는 하지만 그 고객의 이름·slug는 내보내지 않는다). 해지된 고객의 CUSTOMER 로테이션은 409 `CUSTOMER_TERMINATED`. 아니면 삭제(멤버·Override·pin은 함께 지워짐) + 감사 `rotation.delete`. 200 `{ id, deleted: true }` | A, I (D-41) |

**로테이션 쓰기 규칙 (D-28, D-41, D-64).**
- 인계 시각의 정본은 `anchorAt`이다(교대 경계는 `anchorAt + k·길이`). 저장된 `handoverDow`·`handoverMin`은 쓰기 때마다 `anchorAt`에서 유도해 쓰는 거울 값이고 읽지 않는다. 요일은 0 = 일요일 … 6 = 토요일, 시각은 Asia/Seoul 고정(본문 키로 받지 않음).
- 순서·인원·인계 변경은 지금 교대를 바꾸지 않는다. 지금 교대와 대타 요청(PENDING·ACCEPTED Override)이 걸린 교대는 옛 사람으로 유지되고(새 시간표가 그 구간에서 같은 사람이면 pin 없음, 다르면 그 구간 하나를 통째로 `RotationPin`으로 고정), 새 순서는 그 다음 교대부터 이어진다. 새 순서의 첫 교대는 항상 새 인계 시각 위에 있어 `anchorAt'`의 KST 시·분(WEEKLY는 요일)이 곧 새 인계 시각이다. 쓸 때 그 로테이션의 기존 pin은 모두 지우고 새 집합으로 바꾼다.
- `onShift.until`과 `next`(`/rotations`, `/oncall/now`의 `rotations[]`, shifts)는 같은 함수로 구한다. until = 지금 뒤 완전 해석(pin → 수락된 Override → Leave) 결과의 당번이 처음 바뀌는 시각이고, 62일 안에 바뀌지 않으면 정확히 지금+62일, `next`는 그 시각의 당번 이름이다. 당번이 없으면(`onShift: null`) `next`도 null.
- **호출 순서 PUT과의 경합.** `PUT /customers/{id}/paging`은 저장 트랜잭션 안에서 ROTATION 단계의 로테이션을 다시 읽어(공유 잠금) 그사이 지워졌으면 400 field `steps[i].targetId`(`Unknown rotation.`)로 거절하고 아무것도 쓰지 않는다. 고객 불일치는 다시 검사하지 않는다(로테이션의 scope·고객은 만든 뒤 바뀌지 않으므로 `CROSS_CUSTOMER` 422는 기존 검사 그대로). DELETE의 행 잠금과 직렬화되어 없는 로테이션을 가리키는 단계가 남지 않는다.
- **BUSY.** 로테이션 POST·PATCH·DELETE에서 40P01·40001·55P03·57014와 23503 중 `RotationMember_contactId_fkey`·`RotationPin_contactId_fkey`만 503 `BUSY` + `Retry-After: 1`(쓴 것 없음). 오버라이드 요청·수락·거절도 같은 코드에 23503 중 `Override_contactId_fkey`·`Override_fromContactId_fkey`만(저장 중 연락처가 지워짐)이다.
- 로테이션·고객은 저장 시점에 읽은 값 기준이다. 호출 순서 단계는 잠그지 않으므로 그 사이 변경은 다음 미리보기에 나타난다. Override 쓰기(요청·수락·거절)는 로테이션 행을 FOR SHARE로 잡으므로 PATCH·DELETE(FOR UPDATE)와 직렬화된다: PATCH 도중에 생긴 요청은 PATCH가 끝난 뒤에 쓰이거나, PATCH보다 먼저 커밋되어 PATCH의 보호 구간 계산(과 `previewHash`)에 들어간다. 같은 로테이션의 동시 수락·요청은 `pg_advisory_xact_lock(hashtext('override:'‖로테이션 id'))`으로 직렬화한다.
- `DELETE /contacts/{id}`는 그 사람이 `Override.fromContactId`로 남아 있으면(상태 무관) 409 `IN_USE`.
| GET/POST `/responder-templates`, PATCH `/responder-templates/{id}`, POST `/responder-templates/{id}/preview`, POST·PUT `/customers/{id}/responders/template[/preview]` | **구현됨**(연결·해제 D-64). 아래 "Responder 템플릿" 참조. 템플릿 변경 시 영향 고객 미리보기, PATCH는 `previewHash`·`If-Match` 필수 | 읽기 V, I · POST·PATCH·preview·연결·해제 A (D-41·D-64). 포털 404, 고객 범위가 좁은 직원 403 `FORBIDDEN` |
| GET `/rotations?scope=MSP\|CUSTOMER&customerId=` (구현된 읽기) | `RotationSummary[]`: `{ id, scope, customerId?, name, cadence, handover{ minute, dow? }, version, members[{contactId,name}](저장 순서), onShift: { contactId, name, until, channels } \| null, next: 다음 당번 이름 \| null }`. `handover`는 DAILY `{ minute }`, WEEKLY `{ minute, dow }`이고 `anchorAt`에서 유도한다. MSP 로테이션 + 범위 안 고객의 로테이션. `customerId`가 있으면 MSP 것 + 그 고객 것(범위 밖·없는 고객은 404). `channels`는 아래 채널 상태 | V, I |
| GET `/staff?q=` (구현됨) | 활성 MSP 직원 Contact `[{ contactId, name, channels }]`, 이름 순, `q`는 이름 부분 일치. 연락처 값은 없다 | V, I |
| GET `/staff/{id}/coverage` | People: `{customerCount, onShift[], nextShift, customers[{id, via[]}]}` | V |
| POST `/staff/{id}/leave/preview`, POST `/staff/{id}/leave`, DELETE `/leaves/{id}` | `{from, to, replacementId}` → `{customers[{id,effects[]}], rotations[{id,shifts[]}], totals, previewHash}`. 적용은 같은 본문 + previewHash, 다르면 409 `PREVIEW_STALE`. BulkChange + AuditLog 기록 | A |
| POST `/staff/{id}/slack-lookup` | **"Find in Slack"(#332).** 본문 없음. 200 `{ result: 'LINKED'\|'NOT_LINKED', reason: null\|code }`. 아래 "직원 Slack 자동 연결" | A(전 고객 범위) |
| POST `/staff/{id}/customers/preview`, POST `/staff/{id}/customers` | 직원을 여러 고객 Responders에 추가 `{customerIds[]}` | A |
| GET `/bulk-changes?contactId=&kind=` | 일괄 변경 감사 | V |
| GET `/contacts/needs-action?kind=&customerId=&channel=&q=` | 직원·고객 통합 Needs action 목록(한 정의: 확인 안 된 채널이 하나라도 있는 사람). 응답 `{ people[], counts:{people, staff, customer, linkable, notSet} }` | A |
| GET/POST `/routing-rules`, PATCH/DELETE `/{id}` | | A |

#### Responders (D-32, D-35, security review 권고 2·3·6, 11/12 구현)

`GET /customers/{id}/responders` →
```json
{ "staff":  [{ "contactId": "ct_…", "source": "DIRECT|TEMPLATE", "templateId": "…", "templateName": "…", "name": "Haeun Kim",
               "channels": { "SLACK": "VERIFIED", "EMAIL": "VERIFIED", "SMS": "UNVERIFIED", "VOICE": "UNVERIFIED" },
               "emailMasked": "h•••@msp.example", "phoneMasked": "010-••••-1234" }],
  "people": [{ "contactId": "ct_…", "role": "PAGEABLE|NOTIFY_ONLY", "extras": ["APPROVER","PORTAL_USER"], "scope": { "level": "CUSTOMER|PROJECT|SERVICE", "id": "…", "name": "…" },
               "name": "Yuna Seo", "channels": { … }, "emailMasked": "…", "phoneMasked": "…" }],
  "templateId": "rt_…|null", "templateName": "…|null", "version": 3, "slackChannel": "VERIFIED|NOT_SET" }
```
- **`templateId`·`templateName`**(최상위, 추가 필드): 이 고객이 쓰는 템플릿(`Customer.responderTemplateId`)과 그 이름, 없으면 둘 다 `null`. `staff[]`에 템플릿에서 온 행이 있는지와 무관하다(직접 추가된 행만 있거나 행이 하나도 없어도 채워진다).
- 순서는 `Responder.order`, 같으면 contactId. `staff` = INTERNAL Contact, `people` = 그 고객의 Contact. `scope`는 그 사람의 NOTIFY ContactScope(없으면 첫 ContactScope, 그것도 없으면 고객). `extras`는 APPROVER·PORTAL_USER ContactScope.
- **채널 상태**(`channels`): `SLACK`·`EMAIL`·`SMS`·`VOICE`마다 `VERIFIED`(값 + 유효한 확인 시각) / `UNVERIFIED`(값만) / `NOT_SET`. SMS·VOICE는 전화 하나를 본다. 콘솔 타입에는 `EXPIRED`·`LINK_SENT`도 있으나 API는 아직 보내지 않는다.
- **`canReveal` / `revealRequiresReason`**(staff·people 항목마다, 구현됨): 호출자 기준. 그 고객 Responder `true/false`, Responder가 아닌 ADMIN은 people `true/true`·staff `false/false`, 그 밖(VIEWER Responder 포함, 임시) `false/false`. `POST /contacts/{id}/reveal`과 같은 함수(`revealStanding`)가 정한다.
- **연락처 값은 나가지 않는다**(D-35): `emailMasked`(첫 글자 + `•••@도메인`), `phoneMasked`(앞 3자리 + `-••••-` + 끝 4자리). 전체 값은 `/contacts/{id}/reveal`만.
- **`version`**: 목록의 낙관적 잠금 버전. Responders 쓰기(아래)마다 1씩 오르고 되돌아가지 않는다. 저장: 그 고객의 `AuditLog`(`targetType = 'Responders'`) 행 수 — 쓰기와 같은 트랜잭션에서 고객 행을 `FOR UPDATE`로 잠그고 다시 센다(스키마 변경 없음). 이 API 밖의 변경(템플릿 동기화, 시드)은 버전을 올리지 않는다. 응답 `ETag: "<version>"`.

쓰기 — 모두 ADMIN(D-41: VIEWER·OPERATOR 직원은 403 `ROLE_REQUIRED`, 포털 사용자는 404), `If-Match: <version>` 필수(없으면 400, 다르면 409 `VERSION_CONFLICT` + `details.currentVersion`), 응답 `{ contactId, version }`(POST 201, 그 밖 200). 검사 순서: 범위(고객 전체 범위가 아니면·없으면 404) → 대상이 이 목록에 있는가(PATCH/DELETE, 없으면 404) → 역할(403) → If-Match → 아래 규칙.

| 요청 | 본문 | 규칙 |
|---|---|---|
| POST | `{ contactId, role? }` | 활성 MSP 직원(항상 PAGEABLE) 또는 **이 고객의** 사람(기본 NOTIFY_ONLY). 다른 고객의 사람·없는 id·비활성은 **같은 404**(이전 계약의 422 `CROSS_CUSTOMER` 대신 — 다른 테넌트 id가 실재함을 알리지 않는다, 권고 3). 이미 있으면 409 `ALREADY_EXISTS` |
| POST | `{ name, email?, phone?, role, extras?: ["APPROVER"\|"PORTAL_USER"] }` | 새 고객 사람(Contact CUSTOMER + Responder + extras는 고객 단계 ContactScope). 이름 1~80자, 이메일·전화 중 하나 필수, 형식 400. 새 값은 미확인 상태(확인 링크는 아직 보내지 않음). `insertStep`은 아직 없다 |
| PATCH `/{contactId}` | `{ role }` | 고객 사람만(직원은 404). NOTIFY_ONLY로 바꾸려는데 어떤 단계가 그 사람을 PERSON으로 지정하면 409 `IN_USE` |
| DELETE `/{contactId}` | — | 템플릿에서 온 직원은 409 `FROM_TEMPLATE`(템플릿에서 바꾼다). 단계가 지정한 사람은 409 `IN_USE` |

- **409 `WOULD_BE_UNREACHABLE`** (권고 6): PATCH·DELETE 결과 고객의 paging-health가 UNREACHABLE이 되면(전에는 아니었는데) 실행하지 않는다. `?confirmUnreachable=true`(사용자가 경고를 본 뒤)이면 실행한다. `details.level`.
- **D-38**: 목록을 늘리는 쓰기(POST, PATCH→PAGEABLE)가 이 고객의 어느 호출 순서를 한도 밖으로 밀면 422 `RESPONDER_LIMIT_EXCEEDED`(`details {field, responders, limit}`) / `SEND_CAP_EXCEEDED` — 호출 순서 저장과 같은 `sendCapViolation`. 이미 넘어 있던 것은 막지 않는다(paging-health가 보여 준다).
- 감사: 쓰기마다 AuditLog 1행 `responders.add|create|role|remove`, `before/after`는 버전·역할만(이메일·전화 없음).

#### Responder 템플릿 (D-31 개정, D-33, 11/27 구현)

템플릿은 MSP 것이다(고객 칸이 없다). 고객이 쓰는 템플릿은 `Customer.responderTemplateId`(하나, 선택)이고, **해지(TERMINATED) 고객은 영향 계산·적용에서 뺀다**(보관 중인 데이터를 바꾸지 않는다). 포털 사용자는 경로가 없는 것과 같은 404(파라미터를 보기 전에). 고객 범위가 좁은 직원은 MSP 전체에 닿는 변경이라 403 `FORBIDDEN`(`POST /customers`와 같은 규칙, D-33 "MSP 전체 변경"). **"범위가 좁은 직원"** = `customerIds`가 `'*'`가 아니거나 `subScopes`가 하나라도 있는 직원(`'*'`이어도 프로젝트·서비스·고객 전체 항목 어느 것이든 있으면 좁다). MSP 로테이션·`POST /customers`·MSP 채널·`/users`가 모두 같은 판정이다(#361).

`GET /responder-templates` → `[{ id, name, version, updatedAt, updatedByName?, members: [{ contactId, name }], customers: [{ id, name }] }]`(이름 순). `members`는 활성 INTERNAL Contact뿐, 연락처 값은 없다(D-35). 목록 항목이 곧 상세이며 `version`이 PATCH의 `If-Match` 값이다.

| 요청 | 본문 | 규칙 |
|---|---|---|
| POST `/responder-templates` | `{ name, members: [contactId…] }` | 201 + 템플릿 한 건(`ETag: "<version>"`, 처음 `version: 0`, `customers: []`). 이름 1~80자·정확히 같은 이름은 409 `ALREADY_EXISTS`(`UQ(name)`), `members` 1~50명·중복 없음·**활성 직원만**(없는 id·고객 사람·비활성은 **같은 400** `VALIDATION_FAILED`, field `members`). 쓸 고객이 없어 미리보기 없이 저장한다. 감사 `responder_template.create` |
| POST `/responder-templates/{id}/preview` | `{ name?, members? }`(제안; 둘 다 없으면 400) | 쓰는 것 없음(재시도 가능, 멱등 저장 안 함). 응답 `{ templateId, version, customers: [{ id, name, effects: [{ kind, contactId, name, stepIndex? }] }], totals: { customers, affected, joins, leaves, warnings }, blocking: [{ customerId, reason }], previewHash }`(`blocking`은 시각에 따라 달라지므로 `previewHash`에 넣지 않는다). `totals.affected` = 목록이 실제로 바뀌는(JOINS·LEAVES가 있는) 고객 수. `customers` = 이 템플릿을 쓰는 비해지 고객 전부(이름 순, 효과가 없어도 포함 — "This change affects N customers"의 N). `effects.kind`: `JOINS`(템플릿 행으로 추가됨) · `LEAVES`(템플릿에서 온 행이라 빠짐) · `STAYS_DIRECT`(빼려는 사람이 직접 추가한 행이라 남음) · `ALREADY_DIRECT`(넣으려는 사람이 이미 직접 추가돼 있어 행이 그대로) · `STEP_NAMES`(빠지는 사람을 호출 순서의 PERSON 단계가 아직 지정함, `stepIndex`는 1부터, 고객에서 고친다 — 막지는 않는다). `previewHash` = 제안(이름·멤버 id 정렬)과 지금 템플릿 버전·고객별 효과의 SHA-256 |
| PATCH `/responder-templates/{id}` | `{ name?, members?, previewHash }` | `If-Match: <version>` 필수(없으면 400, 다르면 409 `VERSION_CONFLICT` + `details.currentVersion`). `previewHash` 필수(없으면 400). **저장 트랜잭션 안에서** 같은 계산을 다시 해 해시가 다르면 409 `PREVIEW_STALE`(미리보기 뒤 템플릿·고객 Responders·단계가 바뀜, `details.currentVersion`)이고 아무것도 쓰지 않는다. 이름을 바꾸다 다른 템플릿과 겹치면 409 `ALREADY_EXISTS`. 같으면 한 트랜잭션에서 멤버 교체, `JOINS` 행 추가(`source=TEMPLATE`, `templateId`, `PAGEABLE`, 목록 끝 `order`), `LEAVES` 행 삭제, `version`+1, `BulkChange(TEMPLATE_UPDATE)` 1행, AuditLog(`responder_template.update`, `after`에 `added`·`removed` contactId). 목록이 실제로 바뀐 고객마다 AuditLog(`responder_template.apply`, 그 고객 `customerId`)도 1행씩 쓴다(아래 "감사" 항목). 이름·멤버가 지금과 같으면 아무것도 쓰지 않고 200(버전·감사 불변). 응답 200 + 템플릿 한 건 + `affected` 고객 수 |

- 검사 순서: 포털 404 → 좁은 범위 403 → 템플릿 없음 404 → 역할 403 → If-Match → 본문 검증 400 → previewHash(저장 안에서).
- **고객 Responders `version`은 템플릿 동기화로 오르지 않는다**(위 "version" 규칙 그대로): 감사는 `targetType = 'ResponderTemplate'`라 그 수에 들어가지 않는다. 이 쓰기로 목록이 바뀐 고객은 다음 GET에서 새 목록을 본다.
- 감사: 템플릿 쓰기마다 AuditLog 1행(`customerId` 없음, `responder_template.create|update`, targetType `ResponderTemplate`, `before/after`는 이름·멤버 id·버전) + 목록이 실제로 바뀐 고객마다 1행(`responder_template.apply`, 그 고객 `customerId`, `{added[], removed[]}` contactId만). `BulkChange.params = { templateId, added[], removed[] }`, `preview`는 위 `customers[{id,effects}]`·`totals`.
- **막는 변경 (D-64)**: PATCH와 아래 연결·해제는 변경 뒤 영향받는 고객의 `pagingHealth`가 **전에는 UNREACHABLE이 아니었는데 UNREACHABLE이 되면** 409 `WOULD_BE_UNREACHABLE`(`details.customerIds[]`)로 거절하고 아무것도 쓰지 않는다. override 플래그는 없다. 이미 UNREACHABLE인 고객은 막지 않는다. D-38: 새로 `ALL_RESPONDERS` 20명·발송 한도를 넘게 되면 422 `RESPONDER_LIMIT_EXCEEDED`·`SEND_CAP_EXCEEDED`(`details.customerIds[]`, UNREACHABLE과 함께면 409가 먼저). 저장 트랜잭션 안에서 다시 계산한다. 미리보기 응답은 같은 사실을 `blocking: [{ customerId, reason: UNREACHABLE|RESPONDER_LIMIT_EXCEEDED|SEND_CAP_EXCEEDED }]`로 준다(PATCH 미리보기에도 추가, `previewHash`에는 넣지 않는다 — 시각에 따라 달라지므로 저장 때 다시 계산).
- **잠금·재시도**: 템플릿 행(id 순) → 고객 행 순서. PG 교착(40P01)·직렬화 실패(40001)·`lock_timeout`(55P03)·`statement_timeout`(57014)·외래 키 위반(23503, 저장 중 연락처가 지워진 경합 — 위 두 연락처 외래 키만)은 503 `BUSY` + `Retry-After: 1`(PATCH와 연결·해제 모두. 쓴 것 없음, 같은 요청을 다시 보내면 된다). 고객 행 잠금을 쥔 채 읽는 시간을 줄이려고 고객별 호출 순서 상태는 한 번에 묶어 읽는다. 잠그는 것은 템플릿·고객 행(과 그에 딸린 Responders 쓰기)뿐이다. 호출 순서 단계·연락처 활성 여부·휴가·로테이션은 잠그지 않으므로, 409·422 판정은 저장 시점에 읽은 값 기준의 최선 판정이다(그 사이 다른 저장이 끼면 다음 미리보기·건강 점검에 나타난다).
- **멤버 검증은 새로 넣는 사람만**: PATCH의 `members` 검사(활성 직원)는 지금 멤버가 아닌 새 사람에게만 한다. 그 뒤 비활성이 된 기존 멤버가 있어도 이름만 바꾸는 PATCH(또는 같은 멤버 목록을 다시 보내는 PATCH)는 400이 아니다.
- 읽기 권한(D-64): `GET /responder-templates`는 MSP 직원 전체(V·I·A). 쓰기는 ADMIN.

**고객에 템플릿 연결·해제 (D-64, 11/27)** — 고객은 템플릿을 하나만 쓴다(`Customer.responderTemplateId`). 포털 404 → 좁은 범위 403 `FORBIDDEN` → 고객 없음 404 → 역할 403(ADMIN) → (PUT) `If-Match` → 본문 400 → 해지 고객 409 `CUSTOMER_TERMINATED` → (저장 안에서) 버전·해시·막는 변경.

| 요청 | 본문 | 규칙 |
|---|---|---|
| POST `/customers/{id}/responders/template/preview` | `{ templateId: string\|null }`(키가 꼭 있어야 한다. 모르는 템플릿 id는 400 `templateId`) | 쓰는 것 없음(멱등 저장 안 함). 응답 `{ customerId, version, from: {id,name}\|null, to: {id,name}\|null, effects: [{ kind, contactId, name, stepIndex? }], skippedInactive: [{ contactId, name }], totals: { joins, leaves, warnings }, blocking: [{ customerId, reason }], previewHash }`. `skippedInactive` = 연결하려는 템플릿 멤버 중 **비활성 직원**이라 건너뛰는 사람(이름 순, 이 고객에 행이 이미 있는 사람은 제외, 없으면 `[]`). `effects`는 템플릿 미리보기와 같다(`JOINS`·`LEAVES`·`STAYS_DIRECT`·`ALREADY_DIRECT`·`STEP_NAMES`). 이미 같은 템플릿이면 효과 없음. `version`은 고객 Responders 버전 |
| PUT `/customers/{id}/responders/template` | `{ templateId: string\|null, previewHash }` | `If-Match: <Responders 버전>` 필수(다르면 409 `VERSION_CONFLICT` + `details.currentVersion`). 저장 트랜잭션 안에서 같은 계산을 다시 해 해시가 다르면 409 `PREVIEW_STALE`. 연결: `responderTemplateId` 설정 + **활성** 템플릿 멤버를 `source=TEMPLATE`·PAGEABLE·목록 끝 순서로 추가(이미 직접 추가된 사람은 DIRECT 그대로). 해제(`null`): `source=TEMPLATE AND templateId=<이전>` 행만 삭제, DIRECT는 남음. 교체 = 해제 + 연결(둘 다에 있는 사람은 행을 두고 `templateId`만 옮긴다). 같은 템플릿(또는 이미 없음)이면 아무것도 쓰지 않고 200. 비활성 멤버는 건너뛴다(11/27, 직접 추가가 비활성 직원을 거절하는 것과 같은 규칙. 이 고객에 행이 이미 있으면 그 행은 그대로이거나 템플릿만 옮긴다). `WOULD_BE_UNREACHABLE`(409)·D-38(422) 검사는 **실제로 추가되는 사람** 기준이다. `previewHash`에 건너뛴 사람 id가 들어가므로 미리보기 뒤 직원이 비활성이 되면 409 `PREVIEW_STALE`. 응답 200 `{ customerId, templateId, version, joins, leaves, skippedInactive: [{ contactId, name }] }` + `ETag`(미리보기와 같은 목록) |

- 감사: 변경마다 그 고객의 AuditLog 1행(`targetType = 'Responders'`이라 **Responders 버전이 1 오른다**, `responders.template.attach|detach|switch`, `before {templateId}`, `after {templateId, added[], removed[]}` contactId·templateId만). `BulkChange`는 만들지 않는다.
- 해지(TERMINATED)가 아닌 정지(SUSPENDED) 고객은 허용한다.
- 템플릿 수정(PATCH)의 전파는 같은 규칙이다: 새로 넣는 멤버는 활성 직원만 허용(400)이라 연결된 고객에는 활성 직원만 더해지고, 이미 비활성이 된 기존 멤버의 행은 건드리지 않는다.

### 8.4 조직·계정·연동
| 메서드 경로 | 설명 | 권한 |
|---|---|---|
| GET `/customers`, GET/PATCH `/customers/{id}` **구현됨(#69, 아래 "구현 메모 #69")**, DELETE(없음: 고객은 지우지 않고 해지 D-43) · **POST `/customers` 구현됨(#62)**: `{ name, slug?, loginDomains? }` → `201 { id, name, slug, status, loginDomains, createdAt }`. ADMIN + 전 고객 범위 직원만(범위가 좁은 직원 403 `FORBIDDEN`, 포털 404). 이름 1~80자·대소문자 무시 유일, slug는 없으면 이름에서 만들고(DATA-MODEL "slug 규칙") 직접 주면 예약어·형식 400/중복 409, `loginDomains` 최대 10개·소문자 도메인(엄격한 문법, 아니면 400)·**공개 메일 도메인(gmail.com, googlemail.com, naver.com, daum.net, hanmail.net, kakao.com, outlook.com, hotmail.com, live.com, yahoo.com, icloud.com, proton.me, protonmail.com, nate.com, msn.com, aol.com, gmx.com, gmx.net, mail.com, yandex.com, yandex.ru, qq.com, 163.com, me.com, pm.me 및 그 하위 도메인)은 422**·**다른 고객과 겹치면 409 `ALREADY_EXISTS`**(포털 로그인 도메인 하나가 두 고객에 걸리지 않게). 중복은 409 `ALREADY_EXISTS`(이름이면 `details.existingCustomerId`). 감사 `customer.create` | 목록·단건 항목에 `status: ACTIVE\|SUSPENDED\|TERMINATED`를 포함한다(`/scope-tree` 고객 노드와 같은 값, 직원 V). `GET /customers`(#69)가 이 필드를 싣는다 | A (GET V) |
| GET `/customers/{id}/status` | **구현됨.** `{ status, statusChangedAt, version }`, `ETag: "<version>"`. ADMIN(MSP 직원)만; 포털 사용자·모르는 id는 404, 직원 비ADMIN은 403 | A |
| PATCH `/customers/{id}/status` | **구현됨(D-43).** `{ status: ACTIVE\|SUSPENDED\|TERMINATED, reason, confirmName? }` + `If-Match: <version>`. ADMIN만(포털은 404, 다른 직원 403). `reason` 필수(공백만 불가, 500자 이하). `TERMINATED`로 갈 때 `confirmName`이 고객사 이름과 정확히 같아야 한다(아니면 400 `VALIDATION_FAILED`, field `confirmName`). `TERMINATED`에서 다른 상태로는 409 `CUSTOMER_TERMINATED`. **같은 상태로의 요청은 아무것도 쓰지 않고 200**(감사·버전 불변; 이미 해지면 기존 `offboardingId`). 버전은 `AuditLog`(`targetType='CustomerStatus'`)의 고객별 행 수로 센다(Responders와 같은 방식, 컬럼 없음) — 상태 변경과 같은 트랜잭션에서 감사 행이 써지므로 변경마다 +1. `statusChangedAt` 기록. `TERMINATED`가 되면 **같은 트랜잭션**에서 `CustomerOffboarding`(PAGING_STOPPED=DONE, ALARMS_DELETED=PENDING, 나머지 3개 MANUAL)을 만든다. **커밋 뒤** CloudAccount마다 `OFFBOARD_ACCOUNT`를 `CommandPublisher` 포트로 발행(`commandId = offboard-<offboardingId>-<cloudAccountId>`). 응답 `200 { status, statusChangedAt, version, offboardingId?, commandsSent?, commandsFailed?[] }`. **알려진 틈:** 아웃박스 테이블이 없어 커밋과 발행이 원자적이지 않다. 발행이 실패하면 상태 변경은 유지하고(호출은 이미 멈춤) `commandsFailed`로 알리며 `ALARMS_DELETED`를 `MANUAL`(`COMMAND_PUBLISH_FAILED: <계정 id>`)로 바꾼다(엔진 결과가 뒤늦게 오면 덮어쓴다). 자동 재발행은 없지만 **같은 `TERMINATED` 요청을 다시 보내면**(이미 해지 = no-op) `ALARMS_DELETED`가 `PENDING`이거나 발행 실패로 `MANUAL`인 동안 같은 `commandId`의 명령을 다시 발행한다(엔진이 `commandId`로 멱등 처리; 응답에 `commandsSent`·`commandsFailed`). 커밋 직후 프로세스가 죽은 경우의 복구 수단이며, 아웃박스 없는 PoC의 한계다. 부분 실패는 엔진이 남긴 `detail`을 지우지 않고 뒤에 덧붙인다. 쓰기 순간 이미 같은 상태면(SQL 등으로 바뀐 경우) 오류 없이 no-op 큐 포트가 설정되지 않으면 쓰기 전에 503 `COMMANDS_UNAVAILABLE`. 일반 PATCH `/customers/{id}`로는 상태를 바꿀 수 없다 | A |
| GET `/customers/{id}/offboarding` | **구현됨.** D-43 체크리스트: `{ id, startedAt, completedAt, reason, steps[{ key: PAGING_STOPPED\|ALARMS_DELETED\|CUSTOMER_STACK_REMOVED\|ACCOUNTS_DISABLED\|BUS_ALLOWLIST_REMOVED, state: DONE\|PENDING\|MANUAL, at?, byUserId?, byUserName?, detail? }], residual: { lastEventAt?, count } }`(`residual`은 `OffboardResidual` 합계; 없으면 `{ count: 0 }`). ADMIN만(포털 404, 직원 비ADMIN 403). 해지한 적 없는 고객은 404. `CUSTOMER_STACK_REMOVED`는 사람이 표시(고객 계정이라 우리가 지울 수 없다). **`BUS_ALLOWLIST_REMOVED`는 엔진이 자동 DONE으로 표시한다(D-68, `PENDING`은 쓰지 않는다. 처음 상태는 `MANUAL`).** 엔진 `SYNC_ALL_ACCOUNTS`의 remove sweep이 끝난 뒤(대상이 0개여도, 시간이 모자라 미뤄도, 계정 처리 중 예외가 나도) `completedAt IS NULL`이고 ⑤가 DONE이 아닌 고객마다 행을 잠그고 다시 계산한다(한도 없이 전체를 보되 시간이 모자라면 남은 고객은 다음 sweep으로 미룬다). 계정이 0개면 쓰지 않는다. 모든 계정에 `busRemovedAt`이 있으면 DONE(`at`=지금, `detail` `auto: N accounts removed`, `byUserId` 없음, 모든 단계가 DONE이면 `completedAt`), 하나라도 빠지면 MANUAL. 이미 DONE이면(사람이 표시한 것 포함) 건드리지 않는다. 실패 표시: ④(`ACCOUNTS_DISABLED`)가 DONE이고 그 `at`을 읽을 수 있을 때 `busRemovedAt IS NULL`이고 `busLastFailedAt >= ④.at`인 계정만 `detail`에 `BUS_REMOVE_FAILED: <cloudAccountId…>`(id 순, 500자 이하, 넘으면 ` 외 M개`)로 적는다(④ 뒤에는 add가 일어나지 않으므로 그 뒤의 실패는 remove 실패다). 알려진 경합: add 읽기와 ④ 사이의 add 실패가 failed로 오표시되거나, ④ 전의 remove 실패가 빠질 수 있다(다음 재계산이 `detail`을 새로 쓴다) | A |
| PATCH `/customers/{id}/offboarding` | **구현됨.** `{ key, state: "DONE", detail? }` — MANUAL·PENDING 항목을 사람이 완료 표시(`byUserId`·`at` 기록(응답에는 `byUserName`도), 감사 행). If-Match 없음: 표시는 멱등이고 **DONE은 덮어쓰지 않는다**(두 번째 표시는 200, 값 불변). `ALARMS_DELETED`는 엔진 몫이라 `MANUAL`일 때만 표시할 수 있고(`PENDING`이면 409 `STEP_NOT_MANUAL`), 이때 `detail`(무엇을 확인했는지)이 **필수**다(없으면 400; 엔진의 이전 `detail`은 감사 행 `before.detail`에 남는다). 엔진의 결과 기록과 같은 행 잠금을 쓴다. 모든 단계가 DONE이면 `completedAt`. 응답은 GET과 같은 본문. **`ACCOUNTS_DISABLED`를 표시하면 같은 트랜잭션에서 그 고객의 아직 켜진 계정을 모두 `disabled=true`로 바꾸고(다른 고객·다른 단계 키는 건드리지 않는다. 이미 DONE이면 아무것도 쓰지 않는다) 감사 `after.accountsDisabled`에 바뀐 계정 수를 남긴다.** 엔진의 다음 sweep이 그 계정을 remove한다 | A |
| PUT/DELETE `/customers/{id}/legal-hold` | **구현됨(D-45).** ADMIN만(포털 404). PUT `{ reason }`(필수, 500자 이하), DELETE `{ reason? }`. 응답 `200 { legalHold: { active, at?, byUserId?, byUserName?, reason? }, changed }`. 이미 그 상태면 아무것도 쓰지 않고 `changed:false`. 변경마다 AuditLog 1행(`customer.legal_hold.set|release`, targetType `CustomerLegalHold`)과 RetentionPurgeLog 1행. hold 중에는 보관 작업이 그 고객을 건드리지 않는다 | A |
| GET `/customers/{id}/purge-log` | **구현됨(D-45).** 파기 확인서 자료: `{ customer{id,name,status,statusChangedAt}, legalHold, entries[{id,at,stage,counts,actor,actorName}], schedule{returnPeriodEndsAt,auditExpiresAt,slaExpiresAt,returnDays,auditDays,slaDays}\|null }`. 건수만, 내용 없음. **이름 필드(2026-11, #37)**: `byUserName`·`actorName`은 서버가 MSP 직원 `User.name`으로 풀어 준 표시 이름이다. `actor`가 `system`이거나 포털 사용자·삭제됨·D-45 보관 정리로 scrub된 사용자면 `null`(이름을 되살리지 않는다). 이메일·전화는 절대 싣지 않는다. 같은 규칙이 legal-hold 응답과 offboarding 단계의 `byUserName`에도 적용 | A |
| GET `/customers/{id}/export.csv` | **구현됨(D-45).** ADMIN만. TERMINATED가 아니면 409 `CUSTOMER_NOT_TERMINATED`, `statusChangedAt`+`returnDays`(기본 30일) 이후 410 `EXPORT_WINDOW_CLOSED`, 50,000건 초과 413 `EXPORT_TOO_LARGE`(보내기 전에 판정; 중간에 끊긴 이력을 주지 않는다). 응답은 **스트림**(`ApiResponse.stream`, 500건씩 `number` 키셋 페이지; 어댑터는 JSON.stringify 하지 않고 청크를 쓴다), `text/csv; charset=utf-8`, UTF-8 BOM, 열: number,id,title,severity,status,triggeredAt,acknowledgedAt,resolvedAt,mttaSec,mttrSec,memberCount,eventCount,accountIds,resourceTypes,pagingSuppressed. 사람 이름·연락처 없음. `=+-@` 시작 셀은 `'` 접두(CSV 주입). 호출마다 AuditLog(`customer.export`) | A |
| GET `/digests/latest` | **구현됨(D-46).** MSP 직원 모두(포털 404). **범위 안 고객만**(보안 검토 B-1): 일부 고객으로 좁혀진 직원에게 다른 고객의 이름·건수는 나가지 않고, 정지 인시던트는 보통 범위 규칙, 해지 잔여 이벤트는 고객 전체 범위일 때만 보인다. 지금 기준 가장 최근 업무일 10:00 KST 요약: `{ businessDay, digestAt, from, to, suspended[{customerId,customerName,incidents,firstAt,lastAt}], terminatedResiduals[{customerId,customerName,sources,lastEventAt,totalEvents}], offboardingOverdue[{customerId,customerName,startedAt,days}], totals, empty }`. **`offboardingOverdue`(D-68):** 요약 창의 `to` 시점에 해지 시작 후 14일 이상(`OFFBOARD_DISABLE_OVERDUE_DAYS`)인데 `completedAt`이 없고 `ACCOUNTS_DISABLED`가 DONE이 아닌 고객, `startedAt` 오름차순, `days = floor((to-startedAt)/1일)`. 해지 잔여와 같이 고객 전체 범위일 때만 채운다. **`empty`·`totals`는 정지·잔여만 센다**(콘솔 배지 의미 불변). 콘솔은 아직 표시하지 않는다(후속). 구간 = [이전 업무일 10:00, 그날 10:00) KST, 주말·공휴일(2026–2027 하드코딩, `koreanHolidays.ts` TODO)은 다음 업무일에 합쳐짐. `totalEvents`는 누적(OffboardResidual에 일별 건수 없음). 저장 안 함(읽을 때 계산). Slack·이메일 발송은 감시자 Lambda가 같은 계산을 전 고객 범위로 해서 보낸다(§5.2, #39 구현 전) | V |
| GET/POST `/customers/{id}/projects`, PATCH `/projects/{id}`, GET/POST `/projects/{id}/services`, PATCH `/services/{id}` | **구현됨(#69, 아래 "구현 메모 #69").** 이름 유일 409(대소문자 무시, 부모 안에서), slug 규칙은 DATA-MODEL "slug 규칙". DELETE는 없음 | A (GET V) |
| GET/POST `/customers/{id}/accounts`, PATCH/DELETE `/accounts/{id}` | **구현됨(#62).** MSP 직원 전용(포털 404), ADMIN. POST `{ awsAccountId(문자열 12자리), alias?, environment?(PRD\|STG\|DEV), regions?(기본 ap-northeast-2), serviceId?, alarmWriterEnabled?, tagWriterEnabled?, remediatorEnabled?(기본 false, D-15) }` → 201. **`externalId`와 `*RoleArn`은 받지 않는다(400)**: ExternalId는 서버가 무작위 256비트로 발급(`ao-<hex64>`)해 응답(와 ADMIN 목록, `Cache-Control: no-store`)에만 싣고 감사·로그에는 없다. 역할 ARN은 `arn:<파티션>:iam::<계정>:role/AlarmOps-<Reader\|EventForwarder\|AlarmWriter\|TagWriter\|Remediator>`로 서버가 만든다(선택 역할은 켠 것만, 끄면 null). PATCH는 alias·environment·regions·serviceId·토글만(없는 키 400, 토글이 ARN을 채우거나 비움). If-Match 없음(CloudAccount에 버전 없음). AWS 계정 중복은 어느 고객이든 409 `ALREADY_EXISTS`(다른 고객 정보 없음). 다른 고객의 `serviceId`는 없는 id와 같은 404. TERMINATED 고객은 409 `CUSTOMER_TERMINATED`. DELETE 판정 순서(CloudAccount 행 잠금 안에서, D-68): ① 없거나 범위 밖 404 ② TERMINATED 고객 409 `CUSTOMER_TERMINATED` ③ Resource·ManagedAlarm 행이 있으면 409 `IN_USE`(해지로 정리) ④ **`BUS_ALLOWLIST_GUARD=true`일 때만**(API 환경변수, 기본 꺼짐. 엔진의 remove sweep이 배포돼 `BUS_ALLOWLIST_FUNCTION`이 설정되기 전에는 `busRemovedAt`을 채울 곳이 없어 가드가 계정 삭제를 영구히 막는다. 꺼져 있으면 ④를 건너뛰고 ⑤로 삭제한다. #327이 함수와 함께 켠다) `busRemovedAt IS NULL`이면(`busAllowedAt`과 무관, 수동 등록 계정 포함) `?disable=true`가 없을 때 409 `BUS_ALLOWLIST_PENDING`(아무것도 쓰지 않음), 있으면 같은 트랜잭션에서 `disabled=true`로 바꾸고 감사 `account.disable`(`after {reason:'BUS_ALLOWLIST_PENDING'}`)을 쓰며 202 `{ id, disabled: true, busAllowlist: 'REMOVE_PENDING' }`(삭제하지 않음, 이미 disabled면 쓰기 없이 같은 202) ⑤ `busRemovedAt`이 있으면 삭제하고 `account.delete` 감사. 엔진 sweep이 remove에 성공한 뒤 다시 DELETE하면 200. 응답 `{ id, customerId, serviceId, awsAccountId, alias, environment, regions, externalId, *RoleArn, *Enabled, stackVersion, disabled, lastCheckedAt, createdAt, busAllowlistStatus }`. 목록 items·POST 201·PATCH 200이 같은 모양이다(DELETE 202 본문은 바뀌지 않는다). `busAllowlistStatus`는 아래 '버스 허용 목록 상태 요약(#347)' 단락 | A |
| POST `/accounts/{id}/check` | **구현됨(#62).** `CHECK_CONNECTION`(`cloudAccountId` = 이 계정, payload `{}`)을 `alarm-commands`에 발행 → `202 { commandId }`(누를 때마다 새 id). 발행기 없으면 503 `COMMANDS_UNAVAILABLE`, 발행 실패 502 `COMMAND_PUBLISH_FAILED`(큐 문구 없음), 해지·비활성 계정 409 `ACCOUNT_DISABLED`, **계정당 30초에 1번**(계정 단위 잠금 아래서 `account.check` 감사 행을 확인하고 곧바로 기록한 뒤 발행한다 — 병렬 요청이 모두 통과하지 못한다. 발행이 실패해도 30초는 유지. 초과 429 + `Retry-After`). 결과는 엔진이 DB에 쓰므로 `GET /accounts/{id}/status`를 `lastCheckedAt`이 바뀔 때까지 폴링한다. 감사 `account.check` | A |
| GET `/accounts/{id}/status` | **구현됨(#62).** MSP 직원(VIEWER 이상, 포털 404). `{ accountId, customerId, awsAccountId, roles[{ key: reader\|eventForwarder\|alarmWriter\|tagWriter\|remediator, required, enabled, status: UNKNOWN\|OK\|DENIED\|MISSING, basis: CHECK\|EVENTS }], lastCheckedAt, firstEventAt, lastEventAt, stackVersion, disabled, busAllowlistStatus }`(`busAllowlistStatus`는 목록과 같은 모양, 아래 단락). 엔진의 점검은 EventForwarder를 보지 않으므로(D-47) 그 상태가 UNKNOWN인데 이벤트가 이미 왔으면 `OK`+`basis: EVENTS`. `firstEventAt/lastEventAt` = `CloudAccount`의 저장 컬럼. **수집 경로(`SqlIngestStore.insertRawEvent`)가 쓴다**: 계정·고객이 일치하는 이벤트가 들어올 때, 계정당 1분에 최대 1번(핫 행 방지). 엔진도 CloudTrail 태그 이벤트(활성 계정)에서 같은 1분 규칙으로 쓴다. 요청마다 RawEvent를 훑지 않는다. ExternalId는 없다 | V |
| POST `/unmapped-accounts/{awsAccountId}/map` | `{ customerId, serviceId? }` 미매핑 복구(P2-3). INTERNAL 전용(고객 사용자는 404). #338 뒤 새 데이터가 생기지 않는다. 과거 행 복구용 | A |
| GET/POST `/assignments`, DELETE `/assignments/{id}`, PUT `/assignments/order` | | A |
| GET/POST `/contacts`, PATCH/DELETE `/contacts/{id}` | **구현됨(#62; 아래 "구현 메모 #62").** `kind: INTERNAL\|CUSTOMER`(D-29). GET 쿼리 `kind`, `customerId`, `customer`·`project`·`service`(slug), `mine`(§8.0: 범위를 주면 그 범위에서 호출·알림 받는 사람), `needsAction=true`(미확인·만료·미설정), `q`. **목록·단건 응답의 전화·이메일은 항상 가린 값**(`phoneMasked: "010-••••-4821"`, `emailMasked: "y•••@mirae.example"`)이고 `canReveal: boolean`과 `revealRequiresReason: boolean`이 붙는다(Responder면 `true`/`false`, Responder가 아닌 ADMIN이면 `true`/`true`, 그 밖은 `false`/`false` — D-35). 전체 값은 `/contacts/{id}/reveal`로만. 응답 항목에 `customerCount`(INTERNAL) 또는 `responderRole`·`scopes[]`(CUSTOMER), 채널별 `{status, via, at, expiresAt}`. CUSTOMER를 다른 고객이나 MSP 로테이션에 넣으면 422 `CROSS_CUSTOMER`, NOTIFY_ONLY를 단계·로테이션에 넣으면 422 `NOT_PAGEABLE` | A, P(contacts, 자기 고객 CUSTOMER만) |
| POST `/contacts/{id}/reveal` | **구현됨(이슈 "D-35 번호 보기 API"; 구현 메모는 이 표 아래).** **연락처 전체 값 열람(D-35).** 본문 `{ channel: "PHONE"\|"EMAIL"\|"SLACK", reason? }` → `{ channel, value, mode: "NORMAL"\|"EMERGENCY", revealedAt, auditId }`(`auditId` = ContactRevealLog.id). `Cache-Control: no-store`. **일반(NORMAL):** CUSTOMER 연락처는 로그인에 연결된 **활성** Contact가 그 고객의 Responder인 MSP 직원(직접 또는 템플릿 경유)과 그 고객의 포털 사용자(P contacts), INTERNAL 연락처는 같은 고객의 Responder인 직원. `reason`은 선택이고 주면 기록한다. **비상(EMERGENCY):** 호출자가 그 고객의 Responder가 아닌 **ADMIN(MSP)** 이면 `reason`이 필수다(앞뒤 공백을 뺀 뒤 1~500자, 직접 입력한 글). 없으면 422 `EMERGENCY_REASON_REQUIRED`이고 값은 주지 않는다. 서버가 호출자를 보고 mode를 정한다(클라이언트가 고르지 않는다. Responder인 ADMIN은 NORMAL). 비상은 CUSTOMER 연락처에만 있다. **그 밖:** Responder도 ADMIN도 아니면 403 `NOT_A_RESPONDER`(볼 수 있는 연락처에 대한 쓰기성 동작이라 403). **연락처가 범위 밖이면 없는 ID와 같은 404(§2) — 이 판정이 먼저다**: 범위 밖 호출자에게 403·422를 주지 않는다. **호출마다 ContactRevealLog 1행**(누가 · 누구의 연락처 · 고객 · 채널 · mode · 사유 · 시각, 값 자체는 기록하지 않음) + AuditLog 1행(`action: contact.reveal`). 기록에 실패하면 값을 주지 않는다(500). **비상 열람 뒤:** 같은 트랜잭션에서 알림 대상(그 고객의 주 Responder, 없으면 다른 ADMIN 전원, Q-API-14)을 `ContactRevealLog.notifiedContactIds`에 기록한다. 아웃박스(NotificationJob)에 넣지도 보내지도 않는다(발송은 #39, §8.4). 연락처 값은 기록하지 않는다. 1인당 분당 30회 초과 429, 비상은 1인당 시간당 10회. GET이 아닌 이유: 프리페치·캐시·로그에 값이 남지 않게. 콘솔은 받은 값을 30초만 보여 주고 Hide·탭 숨김·pagehide·화면 이동 때 바로 가린다(D-35). 비상 알림은 현재 기록만이라 화면은 "recorded"만 말한다(§8.4, #39) | O(그 고객의 Responder), A(비상, 사유 필수), P(contacts) |
| GET `/contact-reveals?mode=&customer=&actorUserId=&contactId=&from=&to=&limit=&cursor=` | **구현됨(아래 메모).** **열람 기록 목록(D-35 검토 보기).** ContactRevealLog 커서 목록, 최신순. 항목 `{ id, at, mode, actor:{id,name}, contact:{id,name}, org.customer, channel, reason, notified:[{contactId,name}] }` — 연락처 값은 없다. `mode=EMERGENCY`가 Settings › Audit log의 `Emergency reveals`. ADMIN은 전 고객, 그 밖의 직원은 자기가 Responder인 고객의 기록만(범위 밖 `customer`는 404) | A, O(자기 고객) |
| GET `/user-contact-links?action=&userId=&contactId=&actorUserId=&from=&to=&limit=&cursor=` | **구현됨(아래 메모).** **직원-Contact 연결·해제 기록(D-35 ⑤ 검토 보기).** AuditLog 커서 목록, 최신순. 항목 `{ id, at, action: LINK\|UNLINK, actor:{kind,id,name}, user:{id,name}, before:{id,name}\|null, after:{id,name}\|null, via: manual\|add_user\|null }` — 연락처 값은 없다. `POST /users/{id}/staff-contact`의 감사 행(`user.contact.create_link`)도 `action: LINK`로 포함된다(before null) | A(전 고객 범위) |
| (삭제) `/customers/{id}/people` | Responders & paging 탭으로 통합(`/customers/{id}/responders`, ContactScope는 아래) | |
| POST `/contacts/{id}/scopes`, DELETE `/contacts/{id}/scopes/{sid}` | `{ scopeType: CUSTOMER\|PROJECT\|SERVICE, scopeId, role: NOTIFY\|APPROVER\|PORTAL_USER }`. 중복 409 | A, P(contacts) |
| POST `/contacts/verify-bulk` | `{ contactIds[] }` 또는 `{ kind?, customerId?, filter: "needsAction" }` → `{ sent, notSet[] }`. 미설정(NOT_SET) 채널은 링크 대상 아님 → `notSet`으로 반환해 "Ask to add" | A |
| POST `/contacts/{id}/verify` | `{ channel, method: "link"|"manual", note? }` | A, P(contacts) |
| GET `/verify/{token}` | 1회용 확인 링크(세션 불필요, 토큰 해시 대조) | 토큰 |
| GET/POST `/customers/{id}/integrations`, PATCH/DELETE `/integrations/{id}` | Prometheus/Grafana. 생성 응답에만 평문 토큰 1회 | A |
| POST `/integrations/{id}/rotate-token` | 이전 토큰 즉시 무효(R5-1) | A |
| GET/POST `/notification-channels`, PATCH/DELETE `/{id}`, POST `/{id}/test` | 중복 409. **MSP 공용 채널 부분만 구현(#39, 아래 "구현 메모 #39 MSP 공용 채널").** 고객별 채널·DELETE는 아직 없다 | A, P(channels) |
| GET/POST `/users`, GET/PATCH `/users/{id}`, POST `/users/{id}/staff-contact` | **구현됨(#69; 아래 "구현 메모 #69").** 전 고객 범위 ADMIN만(다른 직원 403, 범위가 좁은 ADMIN 403 `FORBIDDEN`, 포털 404). 목록 `{ items[{ id, name, kind: INTERNAL\|CUSTOMER, customerId, role, status: PENDING\|ACTIVE\|DISABLED, emailMasked, googleBound, lastLoginAt, createdAt, contactId: string\|null, contactName: string\|null, contactActive: boolean }] }`(`contactActive` = 연결된 Contact가 **있고 활성**일 때만 true. 연결이 없거나 비활성이면 false, 포털 사용자는 항상 false. 콘솔의 "Not linked" 경고용이며 연락처 값은 아니다; 필터 `kind`·`customerId`·`status`·`role`·`q`). POST `{ email, name, kind, role?, customerId?, staffContact? }`(`staffContact`는 아래 "Add user 때 직원 Contact 같이 만들기"), PATCH `{ role?, status?: ACTIVE\|DISABLED, customerId?, clearGoogleSub?: true }` 또는 `{ contactId: string\|null }`(혼자 보낸다; 아래 "직원-Contact 연결"). `POST /users/{id}/staff-contact`는 아래 "로그인으로 직원 Contact 만들기" | A |
| GET `/me` | 세션 사용자 `{ id, name, email, role, kind: INTERNAL\|CUSTOMER, contactId: string\|null, mspWide: boolean }`. `mspWide` = 범위가 MSP 전체인가 = 위 "Responder 템플릿" 절 "범위가 좁은 직원"이 아님(`!narrowed(auth)`, 서버가 계산). **역할과는 별개다**: MSP 전체 변경(템플릿·고객 생성·MSP 채널·사용자 관리)을 할 수 있으려면 이 값이 true이고 역할이 ADMIN이어야 한다. 포털은 항상 false. 콘솔이 이 값으로 해당 버튼을 숨긴다(범위 목록 자체는 싣지 않는다). `contactId`는 직원 로그인에 연결된 **활성** Contact의 id(연결이 없거나 그 Contact가 비활성이면 null, 포털 사용자는 항상 null). `role`은 실제로 적용되는 역할(포털 사용자는 VIEWER, 유효한 역할이 없는 직원도 VIEWER로 표시하되 쓰기는 거부). 범위 고객 목록은 `/scope-tree`가 준다 | 세션 |

**직원-Contact 연결 (#209, `PATCH /users/{id} { contactId }`).** `contactId`(문자열 = 연결·교체, `null` = 해제)는 다른 키(role·status 등)와 함께 보내면 400 `VALIDATION_FAILED` field `contactId`다(감사 행을 요청당 하나로 두기 위해서). 검사 순서: 전 고객 범위 ADMIN만(다른 직원 403, 범위가 좁은 ADMIN 403 `FORBIDDEN`, 포털 404) → 없는 User 404 → 본문 검증 → 대상이 포털 사용자(kind CUSTOMER)면 400 field `contactId` → 현재 값과 같으면 쓰기·감사 없이 200 → **자기 자신의 연결·해제는 403 `FORBIDDEN`** → Contact가 없거나 CUSTOMER이거나 비활성이면 모두 같은 400 field `contactId`(같은 메시지, 존재 여부를 드러내지 않음) → 다른 User에 연결돼 있으면 409 `ALREADY_EXISTS`("This contact is linked to another user.", 다른 사용자의 id·이름 없음). 이미 다른 Contact에 연결된 User를 바꾸면 이전 연결은 같은 트랜잭션에서 해제된다. User의 status(PENDING·ACTIVE·DISABLED)는 막지 않는다. 감사는 같은 트랜잭션에 1행: `user.contact.link`(before `{contactId: 이전값|null}`, after `{contactId: 새값}`) 또는 `user.contact.unlink`(after `{contactId: null}`), targetType User, customerId null, 이메일·이름·연락처 값 없음. **BUSY.** 연결·해제에서 40P01·40001·55P03·57014는 503 `BUSY` + `Retry-After: 1`(쓴 것 없음, 롤백). 23503은 해당 없어 500이다. 반영은 대상 사용자의 다음 요청부터다(`GET /me`의 `contactId`, Responder 판정; 다시 로그인하지 않아도 됨). **보안:** 연결은 그 Contact의 Responder 자격(D-35 NORMAL 열람, 교대 요청 receiver)을 그 User에게 준다. 그래서 자기 연결은 막고(D-35 ②④ 우회 방지), 남을 연결한 기록은 감사 행으로 남는다. ADMIN 두 사람이 서로 연결해 주는 경우는 감사로만 드러난다(security 검토 항목). 연결할 때 Contact가 활성인지 본다. 연결된 Contact가 나중에 비활성이면 연결은 남지만 판정에서는 연결이 없는 것으로 본다: `/me` contactId null, Responder 고객 범위에서 빠짐, reveal NORMAL은 403 `NOT_A_RESPONDER`(ADMIN은 비상), `assignee=me`는 빈 목록, 교대 요청·수락·거절의 당사자가 아님. 다시 활성화하면 다음 요청부터 돌아온다. 포털 사용자의 PORTAL_USER 범위 축소는 비활성이어도 유지된다(범위가 넓어지지 않게). `/users` 목록의 contactId·contactName은 연결 그대로 보여 주며(ADMIN이 해제할 수 있게), 판정(`/me`·Responder·assignee=me·교대 당사자)은 활성 Contact만 본다. 이 감사 행은 `GET /user-contact-links`로 읽는다(D-35 ⑤).

**로그인으로 직원 Contact 만들기 (#281, `POST /users/{id}/staff-contact`).** 본문 `{ slackUserId?: string }` → **201** `{ contactId: string, emailVerified: boolean }`(`Location` 없음). 이름·이메일은 **서버가 그 User 행에서만** 가져온다(Contact: kind INTERNAL, customerId NULL, name = User.name, email = User.email 소문자, slackUserId, active). 본문의 다른 키(name·email·phone 등)는 400 `VALIDATION_FAILED`(field = 그 키, "Not accepted here."). 본문은 생략하거나 `{}`여도 된다. `slackUserId`는 Contact와 같은 형식(`^[UW][A-Z0-9]{2,20}$`)이 아니면 400 field `slackUserId`; `null`·빈 문자열은 "없음". 권한은 `PATCH /users/{id}`와 같다: 전 고객 범위 ADMIN만(VIEWER·OPERATOR 403 `ROLE_REQUIRED`, 범위가 좁은 ADMIN 403 `FORBIDDEN`, 포털 세션 404). 검사 순서와 오류:

| 순서 | 조건 | 응답 |
|---|---|---|
| 1 | 없는 User | 404 |
| 2 | 본문 검증 실패(알 수 없는 키, `slackUserId` 형식) | 400 `VALIDATION_FAILED` |
| 3 | 대상이 포털 사용자(kind CUSTOMER) | 400 field `contactId` |
| 4 | 대상이 호출자 자신 | 403 `FORBIDDEN`(기존 `PATCH {contactId}`의 자기 연결 403과 같다. 자기 자신은 다른 ADMIN이 만든다) |
| 5 | 대상 status DISABLED | 409 `USER_INACTIVE` |
| 6 | 대상에 이미 Contact가 연결됨(활성 여부 무관) | 409 `ALREADY_LINKED`(연결된 Contact의 id·이름 없음) |
| 7 | 같은 이메일(대소문자 무시)의 **INTERNAL** Contact가 이미 있음(활성 여부 무관) | 409 `ALREADY_EXISTS` "A staff member with this e-mail already exists. Link that one instead."(그 Contact의 id·이름 없음) |
| 8 | `slackUserId`가 다른 Contact에 이미 쓰임 | 409 `ALREADY_EXISTS` field `slackUserId` |
| — | 40P01·40001·55P03·57014 | 503 `BUSY` + `Retry-After: 1`(쓴 것 없음) |

CUSTOMER Contact의 같은 이메일은 막지 않는다(고객 담당자와 직원이 같은 주소일 수 있다; 7번은 INTERNAL만 본다). PENDING 사용자도 만들 수 있다(연결만, 이메일은 미확인). **이메일 확인:** 대상 User에 `googleSub`가 있고 status ACTIVE이면 Contact의 `emailVerifiedAt = 지금`, `emailVerifiedVia = 'sso'`, 응답 `emailVerified: true`. 그 밖(Google 미연결, PENDING, `clearGoogleSub` 뒤)은 미확인(`emailVerified: false`). Slack은 항상 미확인(채널 확인은 `POST /contacts/{id}/verify`). **한 트랜잭션:** 대상 User 행 `FOR UPDATE` → 연결·상태 재확인 → 이메일 기준 advisory lock → 같은 이메일 INTERNAL Contact 확인 → Contact 생성 → `Contact.userId` 연결 → 감사. 동시 요청은 한쪽만 201이고 나머지는 409(`ALREADY_LINKED` 또는 `ALREADY_EXISTS`); DB의 유일 위반(23505)도 409로 돌려준다(Contact.userId → `ALREADY_LINKED`, Slack → `ALREADY_EXISTS` field `slackUserId`). 감사 1행 `user.contact.create_link`(targetType User, targetId = 대상 User id, customerId null, before `{contactId: null}`, after `{contactId, emailVerified, emailVerifiedVia: 'sso'|null, slackProvided: boolean, via: 'manual'}`; `via`는 만든 경로: 이 수동 버튼은 `manual`, `POST /users`의 자동 생성은 `add_user`): 이메일·이름·Slack ID 값 없음. 이 행은 `GET /user-contact-links`에 `action: LINK`로 나온다(before null, after `{id, name}`, 항목의 `via`: `manual`\|`add_user`; 기존 link·unlink 행은 `via: null`). 응답에 연락처 값이 없어 `Idempotency-Key` 재생이 가능하다(같은 키는 두 번째 Contact를 만들지 않고 첫 응답을 돌려준다). 반영은 다음 요청부터다(`/users`의 contactId·contactName, `GET /me`). 만든 Contact는 People에서 이름·전화를 고치고 Responder에 넣는다(여기서는 만들고 연결만).

**Add user 때 직원 Contact 같이 만들기 (#281, `POST /users`의 `staffContact`).** `POST /users` 본문에 `staffContact?: { slackUserId?: string } \| false`를 더할 수 있다. **없거나 `false`·`null`이면 지금까지와 같다(연결 안 함; API 기본값은 연결 안 함이고 콘솔만 기본으로 보낸다).** 값이 있으면 같은 트랜잭션에서 사용자와 Contact를 만들고 연결한다. 규칙은 `POST /users/{id}/staff-contact`와 같은 코드다: `staffContact`의 키는 `slackUserId`뿐(다른 키 400, field `staffContact`), `slackUserId` 형식은 `SLACK_ID_RE`(틀리면 400 field `slackUserId`), 이름·이메일은 방금 만드는 User 값에서만 가져온다. `kind: CUSTOMER`에 `staffContact`가 오면(`false`가 아닐 때) 400 `VALIDATION_FAILED` field `staffContact`. 201 응답은 기존과 같은 사용자 항목(`contactId`·`contactName`·`contactActive`가 채워진다; 새 사용자는 Google 미연결이라 Contact 이메일은 **미확인**). 추가는 호출자 ≠ 새 사용자라서 D-35의 2인 조건을 지킨다. 오류: 같은 이메일(대소문자 무시)의 **INTERNAL Contact**가 이미 있으면 **User도 만들지 않고** 409 `ALREADY_EXISTS` field `email`, 메시지 "A staff member with this e-mail already exists. Link that one instead."(User 이메일 중복의 "A user with this e-mail already exists."와 메시지로 구분, 그 Contact의 id·이름 없음. 먼저 User 이메일 중복을 본다); Slack ID를 다른 Contact가 쓰면 409 `ALREADY_EXISTS` field `slackUserId`(User도 만들지 않음); 40P01·40001·55P03·57014는 503 `BUSY` + `Retry-After: 1`(User·Contact·감사 모두 롤백); 23505는 User 이메일이면 409 "A user with this e-mail already exists.", Slack이면 위와 같다. CUSTOMER Contact의 같은 이메일은 막지 않는다. 감사는 같은 트랜잭션·같은 requestId에 2행: `user.create`(기존)와 `user.contact.create_link`(after에 `via: 'add_user'`). `Idempotency-Key` 재생은 User 1·Contact 1만 만든다(응답에 마스킹된 이메일뿐). **Add user는 사용자를 항상 ACTIVE로 만든다**(PENDING이 아니다). **Add user로 만든 ADMIN은 ACTIVE라 첫 로그인 전에도 미확인(오타일 수 있는) 주소로 감시자 대체 알림을 받는다**(D-44 설계: 아무도 호출할 수 없을 때의 마지막 안전망이라 미확인 주소도 쓴다; `services/monitor`의 `adminUserIds` = ACTIVE·전 고객 범위 ADMIN). **PENDING 사용자**(수동 `POST /users/{id}/staff-contact`로만 생긴다): 로그인 전에는 세션이 없어(401) Responder·열람·`assignee=me`·교대 receiver 판정에 들어가지 못하고, 감시자 대체 수신(ACTIVE ADMIN만)에도 들어가지 않는다. 로테이션에 직접 넣은 Contact는 연결과 무관하게 모니터가 쓰며, 모니터는 미확인 이메일·Slack도 쓴다(기존 동작). **한계:** 자동 연결도 수동 연결과 같은 한계다 — 동일인이 계정 둘을 쓰면 감사로만 드러난다(D-35 변경 아님). **User를 DISABLED로 바꿔도 연결된 Contact는 자동으로 비활성화하지 않는다**(이번 범위 밖; 세션이 없어 Responder 판정에서는 빠지지만 로테이션에 넣은 Contact는 People에서 따로 비활성화한다).

**직원 Slack 자동 연결 (#332, D-66 12/17 보충, `POST /staff/{id}/slack-lookup`).** 직원 Contact(`{id}` = Contact id)의 확인된 회사 이메일로 Slack 사용자를 찾고, 그 사용자에게 DM 1통을 보내 성공했을 때만 Contact에 `slackUserId`·`slackVerifiedAt = now`·`slackVerifiedVia = EMAIL_LOOKUP`을 쓴다.
- 권한(모두 id 조회·본문 검사보다 먼저): 세션 없음 401, 포털 세션 404, VIEWER·OPERATOR 403 `ROLE_REQUIRED`, 범위가 좁은 ADMIN(`narrowed`) 403 `FORBIDDEN`. 본문은 없다(`{}`는 허용, 다른 키는 400 `VALIDATION_FAILED`). 없는 id 404.
- 응답 200 `{ result: 'LINKED' | 'NOT_LINKED', reason: null | code }`. Slack id·이메일·프로필은 응답·감사·로그 어디에도 없다. 의존성(`ApiDeps.slackLookup`)이 없으면 503 `NOT_CONFIGURED`이고 Slack 호출도 감사도 없다. 같은 연락처를 60초 안에 다시 시도하면 429 `RATE_LIMITED` + `Retry-After`(쿨다운 = 그 연락처의 가장 최근 `contact.slack_link*` 감사 시각; DM 남발 방지). 쿨다운 판정은 잠금이 없어 동시에 온 두 요청은 둘 다 통과할 수 있다. 그 경우 두 번째는 쓰기 단계에서 `not_eligible`이 된다(DM이 한 통 더 갈 수 있음, 남은 위험).
- **Idempotency-Key는 재생하지 않는다(`replayable: () => false`).** 같은 키로 다시 보내면 저장된 응답이 아니라 다시 판정한다(쿨다운 429 포함). `POST /users/{id}/staff-contact`는 재생되므로(위) 같은 키의 재생은 자동 연결을 다시 시도하지 않는다. 이것이 기대 동작이다.
- 의존성(`ApiDeps`): `slackLookup?: { lookupByEmail(email), sendDm(slackUserId) }`(포트. 어댑터는 core `createSlackDirectory({ tokens, fetch, timeoutMs })`), `staffEmailDomains?: string[]`(회사 도메인. 비면 fail-closed `not_configured`), `slackLinkTimeoutMs?`(Slack 호출 제한, 기본 8000. 자동 시도에는 상한이 걸린다: Slack 호출 2500ms, 호출자에게 돌아오는 바깥 안전망 3000ms. 요청 경로가 최대 3초 늦는다). 라우터가 핸들러에 넘기는 deps 목록에도 이 세 값을 더한다.
- 대상 조건(모두 만족): kind INTERNAL·customerId null·활성, `slackUserId` 없음, 이메일이 있고 확인됨(확인 시각이 null·미래·Invalid Date면 미확인), 이메일 형식이 `@` 정확히 하나에 도메인이 ASCII(`/^[^@\s]+@[A-Za-z0-9.-]+$/`, 소문자화 전에 검사 — 켈빈 기호 등 비ASCII는 대상 아님), 이메일 도메인(소문자)이 `staffEmailDomains`에 있음(목록 항목은 사용 시 trim·소문자·앞의 `@` 제거로 정규화). 어긋나면 `not_eligible`(도메인 목록이 비면 `not_configured`)이고 Slack을 호출하지 않는다. Slack 사용자가 `deleted`·`is_bot`·`is_app_user`·`is_restricted`·`is_ultra_restricted`·`is_stranger`면 `not_eligible`(DM 없음). 그 Slack id를 다른 Contact가 이미 쓰면 `already_linked`(DM 없음).
- 이유 코드와 단계(`stage`): `eligibility`(not_eligible·not_configured) / `lookup`(users_not_found·missing_scope·timeout·rate_limited·not_configured·slack_error·not_eligible·already_linked) / `dm`(dm_failed·timeout·rate_limited·not_configured·missing_scope) / `write`(not_eligible·already_linked). 토큰 읽기 일시 오류(Secrets Manager)는 조회 단계 `slack_error`, DM 단계 `dm_failed`. Slack 호출이 던지거나 응답하지 않아도 같은 코드로만 답한다.
- 단계별 결과: eligibility 실패는 Slack 0회·Contact 불변·실패 감사 1행(자동 시도는 감사 없이 건너뜀). lookup 실패는 DM 0회·Contact 불변·실패 감사 1행. **DM 실패는 어떤 경우든 Contact를 쓰지 않는다**(slackUserId 포함)·`NOT_LINKED`·실패 감사 1행. DM 시간 초과는 실제로 전달됐을 수 있어 재시도하면 DM이 한 통 더 갈 수 있다(쿨다운 60초로 제한). DM 성공 뒤 쓰기는 한 트랜잭션에서 Contact를 `FOR UPDATE`로 잠그고 대상 조건(slackUserId 없음·이메일 불변·활성·INTERNAL)을 다시 본 뒤 쓴다. 조건이 바뀌었으면 `not_eligible`(stage write), 부분 유일(23505)·사전 중복이면 `already_linked`(stage write): 둘 다 Contact 불변·실패 감사 1행. 40P01·40001·55P03·57014는 503 `BUSY` + `Retry-After: 1`이고 Contact와 감사가 롤백된다(DM은 이미 나갔을 수 있어 곧바로 재시도하면 DM이 중복될 수 있다: 남은 위험).
- 감사: 시도 1회에 정확히 1행. 성공 `contact.slack_linked` after `{ via: 'EMAIL_LOOKUP', trigger }`, 실패 `contact.slack_link_failed` after `{ reason, stage, trigger }`. actor는 수동이면 USER, 자동이면 SYSTEM, targetType Contact. `customerId`는 그 Contact의 것이다(직원은 null. 고객 Contact id를 잘못 불러 `not_eligible`이 된 시도는 그 고객의 감사로 남아 고객 범위 감사 조회에 보이고 MSP 전역 행이 되지 않는다). 쿨다운은 `customerId`와 무관하게 Contact id로 찾는다. `trigger`: `manual`·`staff_add`·`sso_verify`.
- DM 문구는 고정 "AlarmOps 호출을 이 DM으로 받습니다."이고 `escapeMrkdwn`을 거친다. `fetch`는 `redirect: 'error'`.
- **자동 시도(`trySlackAutoLink`)**: 절대 throw하지 않고 원래 요청이 커밋된 뒤 부른다. 시간 제한은 Slack 호출(조회와 DM이 한 마감을 나눠 쓴다. 마감은 `min(slackLinkTimeoutMs, 2500)`ms)에 건다. **DM이 나간 뒤의 쓰기와 감사는 어떤 타이머로도 취소하지 않는다**(DM을 받았는데 연결도 감사 행도 없는 경로가 없다). 마감이 지나 조회·DM을 못 끝내면 `timeout` 실패 감사 1행(stage lookup 또는 dm)을 남긴다. 저장소가 멈춘 경우에만 호출자에게 `min(마감의 2배, 3000)`ms 안에 돌아간다(시도는 멈추지 않는다). 실패는 로그 `contact.slack_autolink_failed { reason }`만 남긴다. 대상이 아니면 아무것도 하지 않는다(감사 없음). 자동 시도가 실패·시간 초과여도 원래 응답(201)·User·Contact·감사는 그대로다. 자동 시도 지점은 둘뿐이다: ① `POST /users/{id}/staff-contact`가 `emailVerified: true`로 만든 때(API 안), ② 첫 Google 로그인으로 `bindGoogleSub`가 `bound`를 돌려준 뒤 직원 Contact의 이메일이 확인된 때(console 콜백이 export된 `trySlackAutoLink`를 부른다; console 후속 이슈). `POST /users` + `staffContact`와 People의 Add staff(`POST /contacts`)로 만든 INTERNAL Contact는 이메일이 미확인이라 자동 시도 대상이 아니다. 그 직원은 첫 로그인 또는 "Find in Slack"으로 연결된다.

**첫 Google 로그인 때 이메일 확인 (#281, `bindGoogleSub`).** `bound`(처음 묶음)일 때만, 같은 트랜잭션에서 그 User의 `contactId`(Contact.userId)로 읽은 Contact가 INTERNAL·활성·이메일 미확인이고 `lower(Contact.email) = lower(User.email)`이면 `emailVerifiedAt = 지금`, `emailVerifiedVia = 'sso'`. Contact 행을 `FOR UPDATE`로 잠근 뒤 같은 행에서 이메일을 다시 비교한다(관리자의 이메일 편집과 겹쳐도 다른 주소를 확인하지 않는다). 이메일로 Contact를 찾지 않는다. 감사 `contact.verify.sso`(actor SYSTEM, targetType Contact, customerId null, after `{channel: 'EMAIL', via: 'sso'}`, 이메일·sub 없음). **이메일 확인은 부수 효과라 실패해도 Google 묶기(`bound`)와 로그인은 유지된다:** 확인 블록은 SAVEPOINT 안에서 돌고, 40P01·40001·55P03·57014를 포함한 어떤 오류든 그 블록만 롤백된다(Contact는 미확인으로 남고 `contact.verify.sso` 감사도 없다; 확인 UPDATE만 되고 그 감사 insert가 실패해도 UPDATE까지 같이 되돌아가므로 "확인됐는데 감사가 없는" 상태는 없다). **실패는 로그로 알 수 있다:** 서버 로그 키 `user.google_bind.sso_confirm_failed`, 값 `{ code }`(SQLSTATE 또는 `unknown`뿐; 이메일·sub·오류 메시지·사용자 id 없음). 다음 로그인은 `ok`라 다시 시도하지 않으므로 대응은 관리자가 `POST /contacts/{id}/verify`로 확인하거나 `clearGoogleSub` 뒤 다시 로그인하게 하는 것이다. `ok`·`mismatch`는 아무것도 바꾸지 않는다. **`PATCH {clearGoogleSub: true}`는 `emailVerifiedVia = 'sso'`인 연결된 Contact의 이메일 확인도 같이 지운다**(다음 `bound`에서 다시 확인; 수동·링크 확인은 그대로). Contact 이메일을 고치면 이메일 확인이 지워지는 규칙은 `PATCH /contacts/{id}`에서 이미 그렇다.

**구현 메모 #69 (사용자·로그인 저장소, `packages/api/src/usersApi.ts`, D-55).**
- **사람과 범위:** `User.customerId` 없음 = MSP 직원(항상 전 고객 범위, `kind: INTERNAL`, 역할 ADMIN\|OPERATOR\|VIEWER), 있음 = 그 고객 하나의 포털 사용자(`kind: CUSTOMER`, 역할은 항상 VIEWER; 다른 역할을 주면 400). 직원에게 고객 일부 범위를 주는 필드는 없다(`customerId`를 주면 400, `seeAll`은 쓰지 않는다). 포털 사용자의 `customerId` 변경은 존재하는 비-TERMINATED 고객으로만, 연결된 Contact가 있으면 409 `CONTACT_LINKED`.
- **이메일:** 목록·단건에는 `emailMasked`만(연락처와 같은 가림). 저장은 소문자, 대소문자 무시 유일(409 `ALREADY_EXISTS`). 감사 행·로그에는 이메일을 쓰지 않는다(`targetId` = 사용자 id). 사전 등록(`POST /users`)은 공개 메일 도메인도 허용한다(로그인 도메인 규칙의 금지는 `loginDomains`에만 해당) — 직원 이메일 도메인 울타리 검사는 콘솔이 로그인 때 한다.
- **쓰기 규칙:** 마지막 ACTIVE 전 고객 범위 ADMIN은 강등·비활성화 불가(409 `LAST_ADMIN`, 저장소가 ADMIN 행을 잠그고 잠근 행에서 다시 센다 — 두 ADMIN이 동시에 서로를 내려도 한 명만 성공). 자기 자신의 역할 변경·비활성화·`clearGoogleSub`는 403 `FORBIDDEN`. 같은 값으로 바꾸는 PATCH는 쓰기·감사 없이 200. 사용자는 삭제하지 않는다(DELETE 없음; id가 감사·열람 기록에 남는다, `DISABLED`가 끝 상태). 비활성(`DISABLED`·`PENDING`) 사용자는 `sessionPrincipal`이 null → 401. 감사 `user.create`, `user.update`(`before`/`after`에 바뀐 필드만: role·status·customerId·googleBound). `Idempotency-Key`는 일반 규칙(응답에 가린 이메일만 있어 재생해도 된다).
- **Google 계정 묶기:** `User.googleSub`(nullable, 유일). 이메일은 다른 사람에게 재배정될 수 있어 로그인은 `sub`를 묶는다. 값 자체는 어떤 응답에도 없고 `googleBound`만 나간다. ADMIN의 `PATCH {clearGoogleSub: true}`가 묶음을 풀고(연결된 Contact의 sso 이메일 확인도 지움, 위 "첫 Google 로그인 때 이메일 확인"; 정당한 계정 변경, 감사 `user.update` before `googleBound:true` → false) 다음 로그인에서 다시 묶인다.
- **콘솔 전용 저장소 메서드(라우트 없음, `ApiRepository`):** `touchLastLogin(userId, at)`; `enrolPortalUserByDomain(email, at)` → `{ user, created }` 또는 `{ refused: DOMAIN_UNKNOWN\|AMBIGUOUS\|CUSTOMER_INACTIVE\|FREE_MAIL\|STAFF_EMAIL\|OTHER_CUSTOMER\|USER_INACTIVE\|INVALID_EMAIL }`(정확히 한 ACTIVE 고객의 `loginDomains`에 도메인이 있을 때만 그 고객의 CUSTOMER/VIEWER/ACTIVE 사용자를 만들거나 기존 사용자를 돌려준다. 감사 `user.enrol_domain`, actor SYSTEM, `reason: LOGIN_DOMAIN`. 같은 이메일의 기존 사용자가 DISABLED·PENDING이면 `{ refused: 'USER_INACTIVE' }`(아무것도 만들거나 바꾸지 않고, 되살리지 않는다). `{ user }`가 돌아오면 그 사용자는 ACTIVE다. 직원 도메인 울타리와 겹칠 때 직원 규칙이 이기는 판단은 콘솔의 몫); `bindGoogleSub(userId, sub, at)` → `bound`(처음 묶음, 감사 `user.google_bind`) \| `ok`(같은 계정) \| `mismatch`(다른 계정이 묶여 있거나 그 `sub`가 다른 사용자에게 묶임: 아무것도 바뀌지 않고 `user.google_mismatch` 감사 행에 `reason: GOOGLE_SUB_MISMATCH\|GOOGLE_SUB_IN_USE`, 이메일·sub 없음) \| `NOT_FOUND`. 같은 사용자의 동시 묶기는 행 잠금으로 한 쪽만 `bound`.

- **마법사 라우트(MSP 직원 전용, 포털 404):** `GET /customers` → `{ items[{ id, name, slug, status, loginDomains, createdAt }] }`(범위 안 고객 전체를 가진 직원에게 보이는 고객만, 직원 V). `GET /customers/{id}` 같은 항목. `PATCH /customers/{id}`(ADMIN, 고객 전체가 범위 안) `{ name?, loginDomains? }`: POST와 같은 검증(이름 1~80자·대소문자 무시 유일, 도메인 최대 10개·엄격한 문법 400·공개 메일 도메인 422·다른 고객과 겹치면 409), `status`·`slug`는 400(상태는 `PATCH /customers/{id}/status`, slug는 만든 뒤 바꾸지 않음 D-33), 바뀐 게 없으면 쓰기·감사 없이 200, TERMINATED 고객은 409 `CUSTOMER_TERMINATED`. 감사 `customer.update`(`before`/`after`에 바뀐 필드만). `loginDomains`를 바꿔도 이미 만들어진 사용자는 그대로다(D-55). `GET /customers/{id}/projects` → `{ items[{ id, customerId, name, slug, serviceCount }] }`, `POST` `{ name, slug? }` → 201(ADMIN; slug가 없으면 이름에서 만들고 한글뿐이면 `project`·`project-2`…), `PATCH /projects/{id}` `{ name }`. `GET/POST /projects/{id}/services` → `{ items[{ id, customerId, projectId, name, slug }] }`, `PATCH /services/{id}` `{ name }`. 감사 `project.create|update`, `service.create|update`. 프로젝트·서비스는 범위를 쿼리 안에서 적용해 찾고(다른 고객·없는 id는 같은 404), 고객 전체가 범위 안이어야 한다. 삭제 경로는 없다(인시던트·계정·호출 설정이 참조한다). **로그인 도메인 변경(#69 보안 검토):** 고객 생성과 `PATCH`는 도메인마다(정렬 순서) 트랜잭션 수준 advisory lock을 잡아, 두 고객이 같은 도메인을 동시에 가져가면 하나만 성공하고 나머지는 409다. 도메인을 **빼면** 그 도메인으로 이미 등록된 사용자는 로그아웃되지 않고 ADMIN이 `PATCH /users/{id}`로 비활성화할 때까지 ACTIVE다; 응답과 감사 `after`에 `affectedUsers`(빠진 도메인에 이메일이 있는 ACTIVE 포털 사용자 수)를 싣는다(바뀐 도메인이 없으면 0). 새 가입(`enrolPortalUserByDomain`)만 막힌다. 직원 이메일 도메인 울타리와 같은 도메인을 `loginDomains`에 넣지 못하게 하는 검사는 API가 울타리 설정을 모르므로 콘솔의 몫이다.

**구현 메모 #62 (연락처·확인 링크, `packages/api/src/contactsApi.ts`).**
- **직원(INTERNAL) 연락처 (보안 검토 B-1):** 직원 한 명은 여러 고객을 맡으므로 **전 고객 범위 ADMIN만 만들고·고치고·지우고·확인하고·일괄 대상으로 삼을 수 있다.** 고객 범위가 좁은 직원은 자기 고객들의 Responder인 직원만 읽을 수 있고(가린 값) 그 쓰기는 모두 404(조건은 SQL·메모리 저장소 쿼리 안에 있다). `'*'`이지만 `subScopes`가 있는 직원도 좁은 직원이다(쓰기 404). 그 직원이 보는 고객은 인시던트·리소스 조회와 같은 규칙이다: `subScopes`에 없는 고객은 전부 보이고(그 고객의 CUSTOMER 연락처 목록·생성·수정은 직원 역할이 허용하는 만큼), `subScopes`에 있는 고객은 적힌 프로젝트·서비스 범위만 보이며 고객 전체 항목이 있으면 그 고객 전체가 보인다. 고객 전체가 아닌 고객의 CUSTOMER 연락처는 고객 목록으로 좁혀진 직원과 같게 다룬다(#363, 사용자 결정 12/16). 감사 행은 `customerId` null이어도 actor와 `targetId`(연락처 id)를 담는다.
- **누가:** MSP ADMIN(모든 연락처, INTERNAL 포함) 또는 `Customer.portalGrants`에 `contacts`가 있는 고객의 포털 사용자(그 고객의 CUSTOMER 연락처만, MSP 직원은 보이지 않음). grant 없는 포털 사용자는 403 `PORTAL_GRANT_REQUIRED`(id를 받는 경로는 범위 밖·없는 id 404가 먼저). OPERATOR·VIEWER 직원 403. `verify-bulk`는 ADMIN만(포털 404). 수동 확인(`method: manual`)은 MSP ADMIN만(포털은 자기 채널을 스스로 보증할 수 없다, 403 `FORBIDDEN`).
- **GET `/contacts`:** `{ items, nextCursor }`. 항목 `{ id, kind, name, active, org?, emailMasked, phoneMasked, hasSlack, channels{EMAIL,SMS,VOICE,SLACK: {status: VERIFIED\|UNVERIFIED\|NOT_SET\|LINK_SENT\|EXPIRED, via, at, expiresAt}}, customerCount(INTERNAL)\|responderRole·scopes[](CUSTOMER), needsAction, canReveal, revealRequiresReason }`. `needsAction` = 값이 있는데 미확인인 채널이 있거나, Pageable인데 전화가 없거나, 채널이 하나도 없음. 필터 `kind·customerId·customer·project·service·mine·needsAction·q`, 이름순 커서. 전체 목록을 읽어 서버에서 자른다(수백 건 규모 전제).
- **POST** `{ kind?, customerId?, name, email?, phone?, slackUserId? }`(이메일·전화·Slack 중 하나 필수, 알 수 없는 키 400). 포털은 customerId 생략 시 자기 고객이고 **사용자당 24시간에 20명까지**(감사 행 수로 센다, 초과 429). Slack id 중복 409. TERMINATED 고객 409. **PATCH** `{ name?, email?, phone?, slackUserId?, active? }`: **값이 바뀌면 그 채널의 확인이 지워지고 그 채널의 미사용 링크도 만료된다**(옛 주소로 간 링크가 새 주소를 확인하지 못하게). **DELETE**: Responder·로테이션 멤버·진행 중이거나 미래인 로테이션 pin(`endAt` > 지금)·템플릿 멤버·단계 PERSON 대상·휴가·대체·로그인 사용자이면 409 `IN_USE`(Contact 하위 테이블은 모두 CASCADE라 막지 않으면 호출 순서에서 조용히 사라진다). 감사 행은 어떤 채널이 바뀌었는지만 담고 값은 없다.
- **POST `/contacts/{id}/verify`** `{ channel: EMAIL\|SMS\|SLACK, method, note? }`. `manual` → 200, `Contact.<채널>VerifiedAt` + via `admin:<이름>` + ChannelVerification 이력(이미 사용됨) + 감사. `link`(EMAIL·SMS만) → **발송 어댑터가 필요하다(#39, #10: 아직 없음).** API는 `VerificationSender` 포트(`createApi({ verification })`)만 정의한다. **지금(포트 없음): 503 `VERIFICATION_UNAVAILABLE`, 토큰도 행도 감사도 만들지 않는다.** 포트가 있으면: 256비트 토큰(`vf_…`)의 **SHA-256만** `ChannelVerification.tokenHash`에 저장(24시간), 포트에 평문을 넘기고 `202 { status: LINK_SENT, channel, method, expiresAt }`. 같은 연락처·채널은 60초에 1건, **고객당 시간당 200건, **고객별** 주소(고객+채널+정규화한 주소의 **HMAC-SHA-256**, 전화는 숫자만·`+82`/`0` 형태 통일, 이메일은 소문자; 키 = 서버 비밀 `verificationSecret`; `ChannelVerification.note`에 저장 — 전용 컬럼은 후속)당 시간당 3건**(모두 DB 행으로 센다, 초과 429 `RATE_LIMITED` + `Retry-After`, 제3자 스팸 방지). 포트가 실패하면 행을 거두고 502 `SEND_FAILED`(어댑터 문구 없음).
- **POST `/contacts/verify-bulk`** → `{ sent, notSet[{contactId, channel}], throttled, failed }`. EMAIL·SMS 중 값이 있고 미확인인 채널마다 링크 1건, 값 없는 채널은 `notSet`. 대상 id 하나라도 범위 밖이면 전체 404(아무것도 보내지 않음), 200건 초과 400, 포트 없으면 503.
- **GET·POST `/verify/{token}` (보안 검토 R-2):** 세션 불필요(라우터의 `public` 경로, 나머지는 세션 없으면 401). **GET은 부작용이 없다**(메일 스캐너·미리보기가 열어도 소모되지 않음): 대기 중이면 `200 { pending: true, channel }`, 아니면 404. **POST가 소모한다**: 토큰 SHA-256으로 조회 → 한 트랜잭션에서 미사용·미만료일 때만 사용 처리 + 채널 확인(via `link`) + 감사(`CONTACT`) → `200 { verified: true, channel }`. **모르는·사용된·만료된·형식이 틀린 토큰은 GET·POST 모두 같은 404.** **공개 `/verify/*` 경로에는 앱 수준 요청 제한이 없다**(256비트 토큰이라 추측은 불가능하지만 무차별 요청 부하는 막지 못한다) — 엣지(CloudFront/WAF/Vercel)의 IP별 제한에 맡긴다(infra 후속). 응답 `Cache-Control: no-store`, `Referrer-Policy: no-referrer`. POST 응답은 멱등 저장소에 넣지 않는다. 라우터 로그는 `/verify/<토큰>` 경로를 `/verify/[token]`으로 가린다(콘솔 어댑터·접근 로그도 같아야 한다). **콘솔 확인 페이지가 할 일:** 링크 주소 `/verify/<token>`(페이지)가 열리면 `GET /api/v1/verify/{token}`으로 상태만 보고(404면 "만료되었거나 이미 사용됨"), 사람이 **Confirm 버튼을 눌렀을 때만** `POST /api/v1/verify/{token}`을 보낸다. 세션 쿠키 없이, 토큰을 로그·분석 도구·Referer로 내보내지 않는다.

**D-35 열람 API 구현 메모 (`packages/api/src/revealApi.ts`, 메모리·SQL 같은 계약 테스트 `test/contract/revealContract.ts`).**
- **판정 순서(reveal):** 범위 밖(없는 연락처·다른 고객의 CUSTOMER 연락처·고객 전체 범위가 아닌 직원·포털의 INTERNAL 연락처)은 404 → 본문 검사(400: `channel`, 문자가 아닌/500자 초과 `reason`) → `revealStanding`: 포털 = NORMAL(EMERGENCY 없음), 로그인에 연결된 활성 Contact가 그 고객의 Responder = NORMAL, Responder가 아닌 ADMIN = EMERGENCY(CUSTOMER 연락처만), 그 밖 403 `NOT_A_RESPONDER` → EMERGENCY에 사유가 없거나 공백이면 422 `EMERGENCY_REASON_REQUIRED`(값 없음, 기록 없음) → 그 채널에 값이 없으면 422 `VALIDATION_FAILED`(기록 없음) → `recordReveal`. INTERNAL 연락처의 "Responder"는 호출자와 그 사람이 함께 Responder인 고객이 있는 경우이며, 그 고객이 기록의 `customerId`가 된다(없으면 비Responder → 403, ADMIN도 마찬가지).
- **VIEWER인 Responder: 403 `ROLE_REQUIRED`(임시, 사용자 결정 대기).** 상수 한 개 `VIEWER_RESPONDER_MAY_REVEAL`(`revealApi.ts`, 기본 `false`)로만 정해지며 Responders의 `canReveal`도 같은 함수를 쓴다. `true`로 바꾸면 NORMAL이 된다. 이때 아무것도 기록하지 않는다.
- **기록이 먼저:** `ApiRepository.recordReveal`이 한 트랜잭션에서 사용자 단위 잠금(`pg_advisory_xact_lock`) → 한도 계산 → ContactRevealLog 1행 + AuditLog 1행(`contact.reveal`, `after: { revealLogId, mode }`)을 쓴다. 던지면 500이고 응답 본문에 값은 없다. 값은 로그·감사·멱등 저장소에 들어가지 않는다(라우트는 `replayable: () => false`, 같은 `Idempotency-Key`로 다시 불러도 다시 실행되고 다시 기록된다). `revealedAt`은 저장소 시계(`at`)다. 응답은 오류 포함 모두 `Cache-Control: no-store`.
- **한도(DB의 ContactRevealLog 행으로 센다 — 인스턴스가 여러 개여도 같다):** 사용자당 분당 30(최근 60초 행 수), 비상은 시간당 10(최근 1시간의 EMERGENCY 행 수). 초과 429 `RATE_LIMITED` `details.retryAfterSec` + `Retry-After`(가장 오래된 행이 창에서 빠지는 시각까지). 거부된 호출·422·403은 행을 만들지 않으므로 한도를 쓰지 않는다. 동시 호출은 사용자 잠금 때문에 한도를 넘지 못한다.
- **비상 알림: 알림은 기록만, 발송 미구현(파일럿 게이트, hkjs96/alarmops#39).** 대상은 `ContactRevealLog.notifiedContactIds`에 같은 트랜잭션으로 기록되고 목록에 `notified`로 보일 뿐, 실제로 보내지 않는다(`NotificationJob.incidentId`가 필수라 인시던트 없는 알림을 넣을 자리가 없다). 사람이 `GET /contact-reveals?mode=EMERGENCY`를 열어야만 검토된다. 파일럿 전에 해결해야 한다.
- **비상 알림 대상(Q-API-14 현재 처리, 임시):** INTERNAL이고 활성인 연락처만, 열람 대상 본인과 호출자는 제외, 고객 쪽 사람은 건너뜀. ① 그 고객 호출 순서 1단계의 첫 번째 적합한 대상(로테이션이면 지금 당번) ② 없으면 호출자·대상 본인을 뺀 활성 ADMIN 직원 전원 ③ 그래도 없으면 `notifiedContactIds = []`. 목록 항목의 `notifyStatus`가 구분한다: `NOT_APPLICABLE`(NORMAL), `RECORDED`(대상 있음, 미발송), `NO_RECIPIENT`(비상인데 대상 없음 — "문제 없음"이 아니다). 목록 `actor.kind`는 `STAFF`/`PORTAL`(포털 열람은 `actorRole = 'PORTAL'`로 기록, 직원 VIEWER로 보이지 않는다).
- **비활성 연락처(`active=false`)**는 범위 밖과 같은 404(NORMAL·비상 모두). **거부 기록:** 403(`NOT_A_RESPONDER`·`ROLE_REQUIRED`)·422 `EMERGENCY_REASON_REQUIRED`·429는 서버 로그(`contact.reveal.refused`: requestId, userId, contactId, status, code)에 남고 값·사유 글은 넣지 않는다. **잠금:** 사용자 잠금은 `pg_try_advisory_xact_lock`이라 기다리지 않는다. 같은 사용자의 다른 요청이 쓰는 중이면 즉시 429 `RATE_LIMITED`(`Retry-After: 1`).
- **GET `/contact-reveals`:** 포털 404 → VIEWER 403 `ROLE_REQUIRED` → 필터 검사(400) → 범위. ADMIN은 보이는 모든 고객(고객 없는 행 포함). 범위가 좁혀진 ADMIN은 그 고객들만 보고, 고객 없는 행은 보지 못한다. 좁힌 고객의 행은 그 고객이 `customerWide`(고객 전체가 범위, `/contacts`와 같은 판정)일 때만 보인다: `customerIds`가 목록이면 그 고객들 중, `'*'`+`subScopes`면 범위가 보는 고객 중 `subScopes`에 없는 고객은 전부, 고객 전체 항목이 있는 고객도 보이고, 프로젝트·서비스로만 좁힌 고객의 행은 보이지 않는다(그 고객의 연락처도 `/contacts`에서 404이므로 열람 기록만 보이는 일이 없게). OPERATOR는 자기가 Responder인 고객만. `customer`(slug)가 모르는 값이거나 범위 밖(프로젝트·서비스로만 좁힌 고객 포함)이면 같은 404. 항목에 연락처 값은 없다. `limit`(기본 50, 최대 200), `cursor`(불투명), 응답 `{ items, nextCursor }`, 최신순(`at desc, id desc`). 잘못된 `from`/`to`(`…Z` ISO)·`mode`·`cursor`는 400.
- **Responders 응답:** `staff[]`·`people[]` 항목에 `canReveal`, `revealRequiresReason`이 붙는다(같은 `revealStanding`: Responder true/false, Responder 아닌 ADMIN은 `people` true/true·`staff` false/false, VIEWER·그 밖 false/false). `GET /contacts`(목록)는 아직 구현되지 않았다.

### 8.5 리소스·임계치 (D-08, D-16, D-19)
| 메서드 경로 | 설명 | 권한 |
|---|---|---|
| GET `/resources?customerId=&customer=&project=&service=&mine=1&type=&monitoringState=&limit=&cursor=` | **구현됨(1차).** 항목 `{ id, name(Name 태그, 없으면 resourceKey), resourceKey, resourceType, region, account: { id, alias, awsAccountId, alarmWriterEnabled, tagWriterEnabled }, org: { customer, project, service }(OrgRef), monitoringState, needsReviewSince, needsReviewReason, alarmCount, lastSeenAt }`. 응답 `{ items, nextCursor, outside }` — `outside`는 범위 필터가 없으면 null, 있으면 `{ needsReview: 필터 밖 확인 필요 리소스 수, inAlarm: 필터 밖 ALARM 상태 ManagedAlarm 수 }`(`/managed-alarms`도 같은 값). `account.awsAccountId`는 INTERNAL만(포털은 null, R-2). 정렬 name, id(바이트 순). 잘못된 `monitoringState`·`type` 400. **미구현: `coverage=missing`** |
| GET `/resources/{id}` | **구현됨(1차).** 목록 항목 + `tags`(사본) + `alarms[]`(아래 `/managed-alarms` 항목). 범위 밖·없는 ID는 같은 404(D-33). **미구현: 값 출처 층, 드리프트 상세, 변경 이력** | V |
| POST `/resources/{id}/monitoring` | **구현됨(1차).** `{ action: "stop" \| "tag_on" \| "keep" }` → 202 `{ commandId, status: "queued" }`. 순서: 404 → 403 `ROLE_REQUIRED` → 400 → keep이면 409 `NOT_SUPPORTED` → 상태(409 `INVALID_TRANSITION`: stop은 `NEEDS_REVIEW`만, tag_on은 `NEEDS_REVIEW`·`NOT_MONITORED`만) → 계정·고객 활성(고객 `ACTIVE`·계정 비활성 아님·연결 미삭제가 아니면 409 `ACCOUNT_DISABLED`, 발행 없음) → 계정 기능(403 `CAPABILITY_DISABLED`, `details.role`: stop=alarmWriter, tag_on=tagWriter) → 큐 없음 503 `COMMANDS_UNAVAILABLE` → 발행 실패 502 `COMMAND_PUBLISH_FAILED`. stop은 `STOP_MONITORING { resourceId, deleteAlarms: true }`, tag_on은 `SET_MONITORING_TAG { resourceId, value: "on" }`를 발행(감사 `resource.stop_monitoring` 등). API는 행을 바꾸지 않는다(엔진이 바꾼다). **keep은 엔진에 대응 명령이 없어 409 `NOT_SUPPORTED`** | O |
| GET `/managed-alarms?customer=&project=&service=&mine=1&resourceId=&state=&severity=&limit=&cursor=` | **구현됨(1차, 읽기 전용).** 항목 `{ id, resourceId, resourceName, resourceType, region, metricKey, alarmName(리소스 + 지표, 임계치 없음 D-08), org, severity, threshold(number), thresholdSource, evalM, evalN, comparison, statistic, period, state(OK\|ALARM\|INSUFFICIENT_DATA\|null), driftStatus, lastSyncedAt }`, 응답 `{ items, nextCursor, outside }`. 정렬 alarmName, id | V |
| GET `/resources/{id}/thresholds` | 지표별 `{ value, source: CODE|MSP|CUSTOMER|CONSOLE|TAG, layers: [...] , editable, lockedReason }` | V |
| POST `/thresholds/preview` | `{ targets[], change }` → 영향 리소스·출처별 결과, 태그가 이기는 대상 표시 | O |
| POST `/thresholds/apply` | preview와 같은 본문 + `previewId` → ThresholdChange 행 + `APPLY_THRESHOLD` 명령, `202 { changeIds[] }` | O |
| GET/PUT `/threshold-defaults?level=MSP|CUSTOMER&customerId=` | 기본값 편집(D-19) | A |
| GET `/threshold-changes?resourceId=&customerId=` | 변경 기록 | V |
| POST `/managed-alarms/{id}/drift` | `{ action: "restore" | "accept" }` 밖에서 바뀐 값(P4-5) | O |
| PUT `/managed-alarms/{id}/severity` | `SET_SEVERITY` | O |

### 8.6 자동 조치 (D-15)
| 메서드 경로 | 설명 | 권한 |
|---|---|---|
| GET/PUT `/customers/{id}/remediation-policy` | `enabled` 기본 false, `mode` 기본 NOTIFY_ONLY | A |
| GET `/remediation-requests?customerId=` | 목록 | V |

콘솔에서는 승인하지 않는다. 승인은 Slack에서만(D-15, §9).

### 8.7 운영
| 메서드 경로 | 설명 | 권한 |
|---|---|---|
| GET `/health` | DB, heartbeat 나이, DLQ 길이(가능하면) | 공개(값 최소화) |
| GET `/audit-logs` | | A |

### 8.8 초안과 Undo (D-33)

| 항목 | 결정 |
|---|---|
| 저장 안 한 편집의 초안 | **PoC에서는 클라이언트에만 둔다**(브라우저 `sessionStorage`, 키 = 화면 종류 + 범위 경로, 탭 단위). 서버에 초안 엔드포인트·테이블은 없다. 이유: 3~5인 팀, 기기 간 이어 쓰기 요구 없음, 서버 초안은 범위별 권한·만료·충돌 규칙이 따라온다. 잃는 것: 탭을 닫거나 다른 기기에서는 초안이 없다 |
| 초안과 버전 | 초안에 편집을 시작한 때의 `version`을 같이 둔다. 저장은 평소처럼 `If-Match`. 그 사이 남이 바꿨으면 409 `VERSION_CONFLICT` → 콘솔이 "Someone else changed this" + 지금 값과 내 값을 나란히 보여 준다. 초안을 말없이 덮어쓰지 않는다 |
| 민감 값 | 초안에 연락처 전체 값(reveal 결과)을 넣지 않는다 |
| 서비스 하나짜리 저장의 `Undo` | 서버 버전 기록 없이 한다: 콘솔이 저장 직전 값을 들고 있다가 `Undo`를 누르면 **같은 엔드포인트에 이전 값을 다시 저장**한다(`If-Match` = 방금 저장이 돌려준 `version`). 그 사이 값이 또 바뀌었으면 409 → "Could not undo — changed again by …". 감사 기록은 저장 1행 + 되돌림 1행. 새로 만든 것(자기 단계, 점검 창)의 Undo는 DELETE / revoke |
| 확인창을 거친 저장 | Undo 없음(서비스 둘 이상에 닿는 변경을 한 번에 되돌리는 계약은 PoC 이후) |
| 서버 초안이 필요한 곳 | 고객 온보딩 마법사의 단계별 저장만(기존 미결, `customer-onboarding.md`) |

**연결·해제 기록 목록 (`GET /user-contact-links`, #221).** 검사 순서: 포털 404 → VIEWER·OPERATOR 403 `ROLE_REQUIRED`(details.role ADMIN) → 범위가 좁은 ADMIN 403 `FORBIDDEN`(`/users`와 같은 adminAll) → 필터 400 `VALIDATION_FAILED`. 읽기만 하며 감사 행을 쓰지 않는다. 행 선택 조건: AuditLog 중 customerId IS NULL, targetType='User', action ∈ {`user.contact.link`, `user.contact.unlink`}. 항목 `{ id, at, action: LINK|UNLINK, actor:{kind: USER|SYSTEM, id|null, name|null}, user:{id, name|null}, before:{id, name|null}|null, after:{id, name|null}|null }`. 연락처 값(이메일·전화·Slack)과 가린 값도 싣지 않는다. SYSTEM 실행자(demo-data 워크플로) 행도 포함한다(actor `{kind SYSTEM, id null, name null}`). 필터: `action`(LINK|UNLINK), `userId`(대상 로그인), `contactId`(전이나 후가 그 Contact), `actorUserId`, `from`/`to`(`…Z` ISO, at >= from, at <= to), `limit`(기본 50, 최대 200), `cursor`(불투명). 잘못된 값은 400. 정렬은 at desc, id desc이고 응답은 `{ items, nextCursor }`.

콘솔 엔드포인트 수: 위 표 기준 메서드·경로 조합 104개.

## 9. Slack 인터랙티브 (B6)

| 항목 | 내용 |
|---|---|
| 인증 | `X-Slack-Signature`/`X-Slack-Request-Timestamp`, 5분 창. 비밀 없으면 503 |
| 사람 판정 | Slack user ID → Contact(active) → 연결된 User(ACTIVE) → 역할 ≥ OPERATOR → 인시던트가 범위 안. 하나라도 실패하면 ephemeral 거절, 변경 없음. 고객사 담당자는 거절 |
| 응답 | 3초 안에 `response_url`로 메시지 교체 후 비동기 처리(R6-3) |
| 멱등 | 상태 조건 갱신. 이미 처리됐으면 "already acknowledged/resolved" ephemeral |

| action_id | 동작 | 근거 |
|---|---|---|
| `ao_ack` | 인시던트 ack | R4-2 |
| `ao_resolve` | 해소 → 스레드에 분류 버튼 | R7-2 |
| `ao_mute_1h` | ALERT 범위 1시간 점검 창(SEV-1은 D-17에 따라 계속 울림 안내) | R6-4, D-17 |
| `ao_kind:<restart|config|auto|other>` | Resolution.kind만 갱신 | R6-5 |
| `ao_remed_approve:<requestId>` | `PENDING_APPROVAL→APPROVED`(version 조건) → `EXECUTE_REMEDIATION` 발행. 정책 승인 역할 미달이면 거절 | D-15 |
| `ao_remed_reject:<requestId>` | → REJECTED | D-15 |
| `ao_open` | URL 버튼(서버 처리 없음) | |

## 10. 확인 링크·업체 콜백 (B7, B8)

| 경로 | 규칙 |
|---|---|
| `GET /a/{token}` | 토큰 = base64url(`incidentId.contactId.action.exp`) + HMAC. 열면 확인 화면, POST로 실행(링크 미리보기 봇의 GET이 ack하지 않도록). 만료 24시간 |
| `POST /api/callbacks/{provider}` | 문자·음성 업체 전송 결과(NotificationLog 갱신), 음성 키패드 `1` = ack(actor = 통화 대상 Contact). 업체 서명 방식은 업체 선정 후(Q-API-06) |

## 11. 엔드포인트 수 요약

| 구분 | 수 |
|---|---|
| 수집(EventBridge 규칙 1, 웹훅 2) | 3 |
| SQS 큐(alert-events, alarm-commands; DLQ 제외) | 2 |
| 내부 틱 | 1 |
| 콘솔 REST(§8) | 104 (11/10: `/scope-tree`, `/contacts/{id}/reveal`, `/maintenance-windows/preview`, `/contact-reveals`, `/user-contact-links` 추가) |
| Slack 인터랙티브 | 1 (action 7종) |
| 확인 링크·업체 콜백·채널 확인 링크 | 3 |

## 12. 미결 (API)

| ID | 질문 | 현재 처리 |
|---|---|---|
| Q-API-01 | "큐는 SQS 하나"가 큐 1개인가, SQS 기술 하나인가 | 큐 2개 + DLQ |
| Q-API-02 | pg_cron이 HTTP를 부르는 수단(pg_net은 Supabase 확장 → 이전 시 대체 필요) | D-23: pg_net(§5 SQL). 이전 때 EventBridge Scheduler |
| ~~Q-API-03~~ | ~~Vercel 콘솔이 SQS에 보낼 AWS 자격증명~~ | **닫힘(11/13): D-49.** Vercel OIDC → IAM 역할, `sqs:SendMessage` 하나 |
| Q-API-04 | group_wait 30초를 SQS 지연 메시지로 지킬지, 1분 단위로 올릴지 | 지연 메시지 제안 |
| Q-API-05 | 알람 엔진 언어(Python 이식)와 DB 접근 방식(Prisma 외 드라이버 허용 범위) | 표 밖 쓰기 금지 |
| Q-API-06 | 국내 문자·음성 업체 선정과 콜백 서명 방식 | 솔라피 후보 |
| Q-API-07 | 고객 포털(소연) API를 같은 `/api/v1`에 역할로 나눌지, `/api/portal/v1`로 분리할지 | 같은 경로 + 범위 강제 |
| Q-API-08 | Ack 단위 결정 전 `POST /alerts/{id}/ack` 노출 여부 | 비활성 |
| Q-API-09 | slug 이름 변경 시 옛 주소 처리(404 vs 리다이렉트 — 포털은 리다이렉트 금지). ~~`slug` 컬럼과 예약어 처리~~는 정해짐(DATA-MODEL §1, 11/10) | 미정, backend. 현재: slug는 만든 뒤 바꾸지 않음 |
| Q-API-10 | 프로젝트·서비스 단계의 `callHealth`를 계산해 트리에 줄지(지금은 고객 단계만) | 고객 단계만 |
| Q-API-11 | `Undo`를 "이전 값 다시 저장"으로 할 때 알람 엔진 명령(`APPLY_THRESHOLD`)이 이미 나간 임계치 변경의 처리(두 번째 명령으로 덮어씀 vs 첫 명령 취소) | 두 번째 명령 |
| ~~Q-API-13~~ | ~~콘솔 주소 형식(문서 vs 콘솔 브랜치 구현)~~ **닫힘(11/10, 사용자 결정): 콘솔 구현 형식으로 확정** — 목록 `?customer=&project=&service=` · `?mine=1`, 패널 `/c/<customer>/<project>/<service>/incident/<id>`, 미매핑 `/c/-/incident/<id>`. 기준 `docs/ui/screens/shell-scope.md` §7 | 닫힘 |
| ~~Q-API-12~~ | ~~연락처 열람 규칙의 예외~~ **닫힘(11/10, 사용자 결정, D-35): ADMIN 비상 열람 + 사유 필수, 모든 열람 기록, 비상 열람은 검토 목록 + 주 Responder 알림** — §8 `/contacts/{id}/reveal`, `/contact-reveals` | 닫힘 |
| Q-API-14 | **(현재 처리로 구현됨, §8.4 메모; 실제 발송은 아웃박스 자리가 정해지면)** D-35의 "주 Responder"(비상 열람 알림 대상)를 무엇으로 정하나: 고객 호출 순서 1단계의 첫 대상 vs 고객마다 지정하는 컬럼. 비상 `reason` 최소 길이, 비상 호출 한도 | 호출 순서 1단계 첫 대상(없으면 다른 ADMIN 전원), 1자 이상, 시간당 10회. security 검토 |
| ~~Q-API-15~~ | ~~`alarm-commands` 표준 vs FIFO~~ | **닫힘(11/13): D-48.** 표준 큐 + `commandId` 멱등 + DLQ |
| (DATA-MODEL Q-DM-01~19) | | DATA-MODEL §9 |

### 구현 메모 #39 MSP 공용 채널 (D-46, D-66 보충)

MSP 공용 Slack 채널(`NotificationChannel`의 `customerId` NULL, `scopeType`·`scopeId` NULL, `kind=SLACK_BOT`) 등록·수정·끔·테스트 발송. **전 고객 범위 ADMIN만**: 포털 사용자 404, 다른 직원 403 `ROLE_REQUIRED`(`details.role: ADMIN`), 범위가 좁은 ADMIN 403 `FORBIDDEN`(검사 순서는 `/users`와 같다: 세션 401 → 포털 404 → 역할 403 → 범위 403 → 입력 400). 고객 행(`customerId`가 있는 행)은 이 경로에서 보이지도 바뀌지도 않는다(id를 알아도 404).

| 경로 | 요청 / 응답 |
|---|---|
| GET `/notification-channels?scope=MSP` | `scope`는 필수이고 `MSP`만 받는다(아니면 400). 응답 `{ items: ChannelView[] }`, id 순 |
| POST `/notification-channels` | `{ scope: "MSP", kind: "SLACK_BOT", slackChannelId, enabled?: false }`. **새 채널은 항상 꺼진 채(`enabled:false`)·미확인(`verifiedAt:null`)으로 생긴다**: 요청에 `enabled:true`가 오면 400 `VALIDATION_FAILED`(`fields[].field = enabled`). 201 + `Location` + `ChannelView`. 같은 `slackChannelId`가 이미 있으면 409 `ALREADY_EXISTS`(조용한 덮어쓰기 금지). **MSP 행은 최대 10개**: 11번째는 409 `LIMIT_EXCEEDED`(종류 무관 `SLACK_BOT` MSP 행 수, 꺼진 행 포함). 감사 `notification_channel.create` |
| PATCH `/notification-channels/{id}` | `{ slackChannelId?, enabled? }`(하나 이상). **`enabled:true`는 `verifiedAt`이 있을 때만** 받는다(없으면 409 `NOT_VERIFIED`, 아무것도 쓰지 않음; 새 `slackChannelId`와 함께 보낸 `enabled:true`도 같다). `slackChannelId`가 바뀌면 `verifiedAt`을 `null`로, `enabled`를 `false`로 되돌린다(새 채널은 다시 테스트하고 다시 켠다). 같은 값이면 변경 없음(감사 행 없음). 다른 행과 겹치면 409 `ALREADY_EXISTS`. 감사 `notification_channel.update`. **삭제는 없다: 끄기(`enabled:false`)가 끝 상태** |
| POST `/notification-channels/{id}/test` | 본문 없음. Slack 어댑터로 테스트 메시지 1건(고정 문구, 사용자 입력 없음)을 보낸다. 성공 200 `{ ok: true, verifiedAt }`(`verifiedAt` = 서버 시계, 감사 `notification_channel.verify`; 켜지는 않는다: 켜기는 PATCH `enabled:true`). **시험한 `slackChannelId`가 그대로일 때만** `verifiedAt`을 쓴다: 발송 중에 PATCH로 id가 바뀌었으면 200 `{ ok: false, reason: "CHANGED" }`이고 새 id는 확인되지 않는다. 실패 200 `{ ok: false, reason }`: `reason`은 `INVALID_DESTINATION \| NOT_CONFIGURED \| RATE_LIMITED \| PROVIDER_REJECTED \| PROVIDER_ERROR \| TIMEOUT \| CHANGED` 코드뿐(업체 문구 없음; 어댑터 예외는 `PROVIDER_ERROR`, 코드 없는 영구 실패는 `PROVIDER_REJECTED`), `verifiedAt`은 바뀌지 않는다(이미 확인된 채널이 실패해도 지우지 않음). **발송은 10초에서 끊는다**(`TIMEOUT`, 시도 기록은 남아 1분 제한이 걸린다). 어댑터가 설정되지 않았으면 503 `NOT_CONFIGURED`(발송 시도·시도 기록 없음). **채널당 1분에 1회**: 성공·실패 모두 시도로 세고, 1분 안의 두 번째 호출은 429 `RATE_LIMITED`(`Retry-After`, `details.retryAfterSec`)이며 발송하지 않는다. 시도 기록은 감사 행 `notification_channel.test`(`after: { slackChannelId }`, 저장소가 채움)이고 발송 전에 같은 트랜잭션에서 선점해 동시 호출에도 한 건만 나간다. 꺼진 채널도 테스트할 수 있다. 응답은 재생(`Idempotency-Key`)하지 않는다 |

`ChannelView` = `{ id, scope: "MSP", kind: "SLACK_BOT", slackChannelId, enabled, verifiedAt: ISO \| null }`. 입력 검증: `slackChannelId`는 `^[CG][A-Z0-9]{8,14}$`(Slack 공개 채널 `C…`, 비공개 `G…`)이고 아니면 400 `VALIDATION_FAILED`. 모르는 키는 400. `kind`는 `SLACK_BOT`만(`SLACK_WEBHOOK`은 폐기, D-66). 감사 행은 `customerId` NULL, `targetType: "NotificationChannel"`, 채널 ID는 비밀이 아니라 `before`·`after`에 넣는다(봇 토큰은 어디에도 없다).

**발송 목적지 통일(틱).** `tickRepo.slackDestinations`의 MSP 기본 목적지(`targetRef: 'msp-default'`이거나 고객 채널이 없을 때의 대체)는 이 MSP 행(`customerId` NULL, `SLACK_BOT`, `enabled`, `slackChannelId` 있음)을 읽는다. D-46 요약도 같은 행을 읽는다. **꺼진 채널은 틱·요약이 쓰지 않으므로(`enabled`만 보면 된다) 미확인 채널은 위 규칙으로 켤 수 없다.** **대체 없음(0011):** MSP 행이 하나도 없거나 전부 꺼져 있으면 MSP 목적지는 없다(발송 대상 없음). `MspOrg.defaultSlackChannelId`는 틱이 더 이상 읽지 않는다(파일럿 전 제거; 컬럼 자체는 읽는 곳이 없어졌으므로 후속 마이그레이션에서 삭제). **DB 가드(0011):** CHECK `NotificationChannel_msp_enabled_verified_chk` = `customerId IS NOT NULL OR NOT enabled OR verifiedAt IS NOT NULL`. MSP 행은 `verifiedAt` 없이는 켤 수 없고(API의 409 `NOT_VERIFIED`와 같은 규칙을 DB가 한 번 더 막는다), 고객 행에는 적용되지 않는다. 마이그레이션은 CHECK를 걸기 전에 같은 트랜잭션에서 켜져 있으나 미확인인 기존 MSP 행을 `enabled=false`로 바꾼다(삭제·`verifiedAt` 생성 없음; 운영자가 시험 발송 후 다시 켠다).

## 13. 중앙 버스 허용 목록 함수 (#327·#328, D-68)

중앙 계정의 Lambda 함수 `<ResourcePrefix>-bus-allowlist`(기본 `alarmops-bus-allowlist`, 정의는 `infra/aws/central-bootstrap.yaml`)가 중앙 버스 리소스 정책의 문장을 계정 하나당 하나씩 넣고 뺀다. 호출하는 쪽은 알람 엔진(#328)이고, 엔진은 환경변수 `BUS_ALLOWLIST_FUNCTION`(함수 이름)으로 부른다. 엔진 역할에는 이 함수 하나의 `lambda:InvokeFunction`만 있고 버스 정책 권한은 없다.

**요청**(Lambda 동기 호출 페이로드, 알 수 없는 키는 거부):

```json
{ "schemaVersion": 1, "action": "add", "accountId": "<12자리>", "cloudAccountId": "<id>", "reason": "CHECK_CONNECTION", "externalId": "<ExternalId>" }
```

| 필드 | 규칙 |
|---|---|
| `schemaVersion` | 정수 `1` |
| `action` | `add` 또는 `remove` |
| `accountId` | `^[0-9]{12}$`(전체 일치, 전각 숫자·줄바꿈 거부) |
| `cloudAccountId` | `^[A-Za-z0-9_-]{1,64}$`(로그 상관용 콘솔 계정 id) |
| `reason` | `add`는 `CHECK_CONNECTION`만. `remove`는 `DISABLED`·`TERMINATED`·`PURGED`. **`remove`는 해지 체크리스트 ④(계정 비활성화, `ACCOUNTS_DISABLED`)를 처리할 때만 보낸다**(D-68: 해지 `TERMINATED` 상태로 바뀌는 순간에는 빼지 않는다). 사유는 그때 고객의 상태이며, 해지 고객이면 `TERMINATED`, 일시중지 등으로 계정만 비활성화하면 `DISABLED`, 완전 삭제면 `PURGED`다. 고객 상태 전이 코드에서 직접 호출하지 않는다(D-43: 정리 누락은 남은 이벤트로 드러난다) |
| `externalId` | `add`만, 필수, `^[A-Za-z0-9+=,.@:/_-]{16,128}$`. `remove`에 있으면 `INVALID_REQUEST` |

중앙 계정 자신과 `DENY_ACCOUNT_IDS`(부트스트랩 파라미터 `BusAllowlistDenyAccountIds`)에 있는 계정은 `add`·`remove` 모두 `DENIED_ACCOUNT`로 거부한다.

**응답**: `{ "ok": boolean, "result": "added|already|removed|absent|refused|error", "code": string }`. 성공(`added`·`already`·`removed`·`absent`)은 `ok: true`, `code: "OK"`. `refused`·`error`는 `ok: false`다. 함수는 예외를 던지지 않는다. 처리하지 못한 예외는 `{ok:false, result:"error", code:"INTERNAL"}`.

| result | code |
|---|---|
| `refused` (입력·확인 거부, 쓰기 없음) | `INVALID_REQUEST`, `INVALID_ACCOUNT`, `INVALID_REASON`, `INVALID_EXTERNAL_ID`, `DENIED_ACCOUNT`, `ASSUME_ROLE_FAILED`, `ACCOUNT_MISMATCH` |
| `error` (AWS 호출·상태 이상) | `CONFIG`(필수 환경변수 `BUS_NAME`·`PARTITION`·`CENTRAL_ACCOUNT_ID` 누락), `DESCRIBE_FAILED`, `PUT_FAILED`, `VERIFY_FAILED`, `REMOVE_FAILED`, `STILL_ALLOWED`, `INTERNAL` |

**add 흐름**: (1) 고객 `AlarmOps-Reader`를 `ExternalId`로 맡는다(세션 이름 `alarmops-bus-allowlist`, 900초). 실패하면 `ASSUME_ROLE_FAILED`. 응답의 `AssumedRoleUser.Arn` 계정이 `accountId`와 다르면 `ACCOUNT_MISMATCH`이고 받은 자격 증명은 쓰지 않는다. (2) 버스 정책을 읽는다(실패 `DESCRIBE_FAILED`). (3) 문장 `acct-<accountId>`가 정본과 같으면 `already`. (4) 그 Sid 문장만 바꾼 전체 정책을 `PutPermission`(`Policy`)으로 쓴다(실패 `PUT_FAILED`). (5) 다시 읽어 정본 문장이 있고 다른 문장이 쓰기 전과 같은지 확인한다(아니면 `VERIFY_FAILED`). 정본 문장은 `infra/test/fixtures/bus_statement_acct.json`에 고정한다: Principal은 그 계정 루트 ARN(파티션은 환경변수), Action `events:PutEvents`, Resource 이 버스 ARN, 조건은 `events:source`가 `aws.*`, `events:detail-type`이 `CloudWatch Alarm State Change`·`AWS API Call via CloudTrail`.

**remove 흐름**(재확인 없음): 정책을 읽고(`DESCRIBE_FAILED`) 문장이 있으면 `RemovePermission`(`StatementId=acct-<accountId>`, 실패 `REMOVE_FAILED`, 이미 없으면 무시), 없으면 `absent`. 그 뒤 다시 읽어 옛 CloudFormation 문장(`AllowListedCustomerAccounts`)이 같은 계정을 아직 principal로 가지면 `STILL_ALLOWED`. 아니면 `removed`/`absent`.

**로그**: 호출마다 JSON 한 줄. 키 `event`의 값은 `bus.allow_added`(added·already), `bus.allow_removed`(removed·absent), `bus.allow_refused`(refused·error) 셋 중 하나다. 필드: `action`, `accountId`, `cloudAccountId`, `reason`, `result`, `code`, `aws`(AWS 오류 코드 또는 예외 클래스 이름). **`externalId`, 예외 메시지 원문, 자격 증명은 로그·응답·세션 이름 어디에도 쓰지 않는다.**

**`BUS_ALLOWLIST_FUNCTION`이 비었거나 함수가 없을 때**(부트스트랩 스택이 아직 갱신되지 않은 경우 포함): 호출은 실패하고 엔진은 그 연결 확인을 `error`로 처리해 수동 `bus-allowlist` 경로를 안내한다. 호출 성공 전까지 그 계정의 이벤트는 버스가 거부한다(누락 창, 설치~연결 확인 성공 사이).
