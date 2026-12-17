# 데이터 모델

상태: 초안 (4일차). 구현 에이전트는 이 문서와 `docs/API-CONTRACT.md`만 보고 Prisma 스키마를 만든다. 바꿀 때는 이 문서를 먼저 고친다.

- 저장소: Supabase Postgres(서울), 접근은 Prisma 한 경로, 스키마 변경은 `prisma migrate dev` / 배포는 `prisma migrate deploy`만(D-09 원칙 1·6, D-10). `prisma db push` 금지.
- 표준 SQL만 쓴다. `auth.uid()`, RLS, Supabase Auth·Realtime·Storage 의존 금지(D-09 원칙 1).
- 표기: `PK` 기본키, `FK` 외래키, `UQ` 유일, `IX` 인덱스, `?` null 허용. 근거는 명세 규칙 번호(예: `fingerprint F-1`) 또는 결정 ID(D-xx).
- **미결**로 표시한 것은 이 문서가 정하지 않는다. 맨 아래 "미결 목록"에 모았다.

## 0. 공통 원칙

| 원칙 | 내용 | 근거 |
|---|---|---|
| 테넌트 컬럼 | 고객사 데이터 테이블은 모두 `customerId`를 직접 가진다(트리를 거슬러 구하지 않고 비정규화). 조회 범위는 앱 계층의 `scope()`가 구한 customerId 집합을 모든 질의에 `WHERE customerId IN (...)`로 붙인다. 범위 조회 실패 시 빈 집합(닫는 쪽) | org-tenant R3-1, R3-3, 새 구현 2; D-09 원칙 1 |
| 테넌트 예외 | MSP 전역 설정 테이블(`SeverityMapping`, `SuppressionPolicy`, `ThresholdDefault`의 MSP 행, `TickHeartbeat`, `MspOrg`, `MonitorAlertState`, `DigestDelivery`)은 customerId가 없거나 null. 미매핑 계정 알림(`RawEvent`, `Alert`, `AlertGroup`, `Incident`)은 `customerId = null` 허용(#338 이전 과거 행만. #338부터 새 미매핑 이벤트는 수집에서 거절한다), 전체 범위 사용자만 조회 | org-tenant R2-1, R2-2 |
| 시간 | 모두 `timestamptz`, UTC 저장, 화면 표시는 KST | 기존 DATA-MODEL 원칙 |
| ID | `cuid` 문자열. 결정적이어야 하는 키(그룹 ID, 인시던트 ID 등)는 명세 공식 그대로 | grouping G-4, I-2 |
| 동시성 | 경합하는 상태 행(`Alert`, `AlertGroup`, `Incident`, `ManagedAlarm`)은 `version int`를 두고 `UPDATE ... WHERE id=? AND version=?`로 쓴다. 충돌 시 재읽기 최대 3회 | grouping I-7, fingerprint F-4, known-bugs 3-2 |
| 중복 흡수 | 생성 경합은 `INSERT ... ON CONFLICT`(Prisma `upsert`/P2002 흡수)로 처리. 상태 전이는 상태 조건 `updateMany` | fingerprint F-7, known-bugs 1-6 |
| 부분 갱신 | 빈약한 후속 페이로드는 이미 아는 필드를 null로 덮지 않는다(`COALESCE` 갱신) | known-bugs 1-5 |
| 추가만 | `RawEvent`, `IncidentEvent`, `ThresholdChange`, `AuditLog`, `ContactRevealLog`, `NotificationLog`는 INSERT만. 예외: `AuditLog`·`ContactRevealLog`에 한해 dev DB 데모 데이터(id가 `demo_`로 시작, `db/scripts/demo-data.mjs remove`)만 예외로 지운다 — 12/1 사용자 결정. 실제 기록은 지우지 않는다. | fingerprint F-3, D-08 |
| 비밀값 | 토큰·서명 비밀은 평문 저장 금지. 수집 토큰은 SHA-256 해시 + 접두 4자만 저장. 발송 비밀(Slack 봇 토큰)은 DB에 두지 않고 AWS Secrets Manager에 둔다(Q-DM-09 닫힘, D-66 보충). SES는 IAM이라 키가 없다 | org-tenant R5-1 |

## 1. 조직 · 사람 · 권한

### MspOrg (단일 행)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | text PK | 고정값 `msp` |
| name | text | |
| defaultSlackChannelId | text? | **폐기 예정, 아무도 읽지 않는다**(0011부터 틱의 MSP 대체 목적지가 아니다). MSP 목적지는 `NotificationChannel`의 `customerId` NULL 행뿐. 다음 마이그레이션에서 삭제 |
| createdAt, updatedAt | timestamptz | |

멀티 MSP는 범위 밖(미결 Q-DM-01).

### User (콘솔 로그인 계정)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | text PK | |
| email | citext UQ | Google SSO(D-09 원칙 1) |
| name | text | |
| customerId | text? FK Customer (Cascade) | null = MSP 내부 인원, 값 = 고객사 담당자(org-tenant R1-4) |
| role | enum `ConsoleRole` | **미결**(Q-DM-02). 이식 후보: `VIEWER < OPERATOR < ADMIN`, 기본 OPERATOR, 고객사 담당자는 VIEWER 강제(org-tenant R4-1, R4-3) |
| seeAll | bool default false | 내부 인원 전체 범위(R3-1). 고객사 담당자는 항상 false |
| status | enum `PENDING, ACTIVE, DISABLED` | 첫 SSO는 PENDING, 관리자 사전 등록은 ACTIVE(R4-2) |
| googleSub | text? UQ | 첫 SSO에서 묶는 Google 계정 id(`sub`). 이메일은 재배정될 수 있어 로그인은 이 값을 대조한다. 지우는 것은 ADMIN뿐(`PATCH /users/{id}`, 감사) |
| lastLoginAt | timestamptz? | |
| createdAt, updatedAt | | |

- IX(customerId). 범위 계산: 고객사 담당자 → 자기 고객사, ADMIN·seeAll → 전체, 그 밖 → `Assignment`(직접 + 팀 경유)로 환산한 고객사(R3-1).
- 세션은 앱 쿠키(서명 JWT 또는 DB 세션 — 미결 Q-DM-03). open 모드(SSO 없음)는 두지 않는다(org-tenant 새 구현 4).

### Contact (알림 대상 인원, D-29)
로그인 계정과 별개. `kind`로 둘로 나뉜다: `INTERNAL`(MSP 직원) / `CUSTOMER`(고객 사람). 둘 다 `Responder`로 고객에 붙고, CUSTOMER도 Responder.role=PAGEABLE이면 단계·로테이션 대상이 된다(D-31 개정).

| 필드 | 타입 | 비고 |
|---|---|---|
| id | text PK | |
| kind | enum `INTERNAL, CUSTOMER` | D-29 |
| customerId | text? FK Customer (Cascade) | `INTERNAL`이면 null, `CUSTOMER`면 필수(CHECK). org-tenant R1-4, 0979b6f |
| userId | text? FK User UQ | 로그인과 연결(Slack 버튼 권한 판정에 사용, notification R6-2) |
| name | text | |
| email, phone, slackUserId | text? | phone은 E.164 |
| emailVerifiedAt, phoneVerifiedAt, slackVerifiedAt | timestamptz? | 주소가 바뀌면 null로 초기화(notification R9-1) |
| emailVerifiedVia, phoneVerifiedVia, slackVerifiedVia | text? | `code, link, sso, EMAIL_LOOKUP, admin:<name>`(`slack-lookup`은 레거시 값으로 읽기만 하고 새로 쓰지 않는다. `EMAIL_LOOKUP` = 봇이 `users.lookupByEmail`로 찾고 DM 1통이 성공함, #332) |
| active | bool default true | false면 담당 해석에서 빠지지만 배정 행은 유지(oncall R1-5) |
| createdAt, updatedAt | | |

- UQ(slackUserId) where not null, IX(customerId), IX(kind).
- INTERNAL Contact의 이메일(lower) 유일 제약은 **없다**. `POST /users/{id}/staff-contact`(#281)에서 같은 로그인의 동시 요청은 User 행 잠금이 막고, 같은 이메일 INTERNAL Contact 검사는 **최선 노력**이다(`POST /contacts`·Contact 이메일 수정은 이 검사와 잠금을 거치지 않아 그 경로와의 경합으로 중복이 생길 수 있다. 근본 해결은 유일 인덱스, #284). 확인 표시는 `emailVerifiedVia = 'sso'`(로그인 계정이 증명한 주소)를 쓴다.
- `CUSTOMER` Contact는 **자기 고객**의 Responder·고객 로테이션·단계에만 들어갈 수 있다(다른 고객·MSP 로테이션 금지, 앱 검증 + 트리거). 단계·로테이션 대상이 되려면 Responder.role = PAGEABLE. Phone 칩은 SMS·Voice 두 채널로 표시.

### ContactScope (고객 사람이 알림받는 범위, D-29)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| customerId | FK Customer (Cascade) | 비정규화 |
| contactId | FK Contact (Cascade) | kind = CUSTOMER만 |
| scopeType | enum `CUSTOMER, PROJECT, SERVICE` | |
| scopeId | text | |
| role | enum `NOTIFY, APPROVER, PORTAL_USER` | 한 사람이 여러 행 가능. APPROVER = 자동 조치 승인(D-15). 호출 여부는 여기가 아니라 Responder.role |
| createdAt | | |

- UQ(contactId, scopeType, scopeId, role), IX(customerId, scopeType, scopeId).
- 해석: 리소스 → Service → Project → Customer 순으로 **모두 합친다**(Assignment와 달리 가장 구체적인 하나가 아님). 화면의 "Inherited from …"과 알림 대상 계산은 같은 함수.

### ~~Team / TeamMember~~ (삭제, D-31 개정)
팀 개념 없음. 대신 고객별 `Responder`, 저장된 직원 묶음 `ResponderTemplate`, `Rotation(scope)`.

### Responder (고객별 응답자, D-30·D-31 개정)
| 필드 | 타입 | 비고 |
|---|---|---|
| customerId | FK Customer (Cascade) | PK(customerId, contactId) |
| contactId | FK Contact (Cascade) | INTERNAL 또는 그 고객의 CUSTOMER |
| role | enum `PAGEABLE, NOTIFY_ONLY` | INTERNAL은 항상 PAGEABLE. NOTIFY_ONLY는 단계·로테이션·전원에서 빠짐 |
| source | enum `TEMPLATE, DIRECT` | TEMPLATE이면 templateId |
| templateId | text? FK ResponderTemplate | 템플릿에서 온 행. 템플릿 멤버 변경 시 이 행이 추가·삭제됨(DIRECT 행은 유지) |
| createdBy, createdAt | | |

- "Everyone in Responders" = 이 고객의 role=PAGEABLE 전원(활성 Leave 대체 적용 후). Auto-fix approver·Portal은 ContactScope.role.
- **Responder 순서(보안 3차 R-19).** 발송 한도로 사람을 줄일 때 누가 남는지는 이 순서로 정한다: ① 지금 근무 중인 사람(이 고객이 쓸 수 있는 로테이션 — MSP 공용 + 자기 고객 — 의 현재 당번, 대체·휴가 적용 후)이 먼저다. **20명(`ALL_RESPONDERS` 한도)까지** 먼저 남기며, 근무자가 20명을 넘으면 근무자도 ②③ 순서의 끝부터 빠지고 타임라인에 `(on shift)`로 남는다(보안 4차 R-19 잔여), ② `order` 오름차순(`order`가 유한한 숫자가 아니면 "없음"으로 보고 맨 뒤 — N-37), ③ 같으면 `contactId`. 메모리 저장소는 `order`를 채우지 않으므로 테스트에서 따로 주지 않으면 contactId 순이다. 저장소 포트(`pagingContext`)는 Responder에 `order`를 채워 `ORDER BY "order", "contactId"`로 돌려주고, 엔진도 같은 키로 다시 정렬하므로 행이 온 순서에는 좌우되지 않는다. 줄일 때는 사람보다 채널을 먼저 뺀다(이메일 → Slack DM. SMS·음성·Slack 채널 글은 빼지 않는다). 사람도 더 줄일 수 없으면 단계를 통째로 빼는데, `ALL_RESPONDERS` 단계부터 빼고 `PERSON`·`ROTATION` 단계는 마지막까지 남긴다. 통째로 빠진 단계의 사람과, 어느 단계에서도 호출되지 않게 된 사람은 타임라인에 이름으로 남는다(API-CONTRACT §2 한도).
- `order int default 0` 열(목록에서의 위치, 0부터). 스키마·`0001_init`에 반영됨. SQL 저장소는 `ORDER BY "order", "contactId"`로 읽는다.
- IX(contactId) — People 화면 "customers covered".

### ResponderTemplate / ResponderTemplateMember
| ResponderTemplate | 타입 | 비고 |
|---|---|---|
| id, name | | UQ(name). 예: Infra core |
| updatedBy, updatedAt, version | | 변경 시 If-Match |

| ResponderTemplateMember | 비고 |
|---|---|
| templateId, contactId | PK. INTERNAL만 |

Customer.responderTemplateId text? FK — 고객이 쓰는 템플릿(하나, 선택).

### Customer
| 필드 | 타입 | 비고 |
|---|---|---|
| id | text PK | |
| name | text UQ | org-tenant R1-1 |
| slug | text UQ | 콘솔 주소·API 범위 필터의 고객 이름(`/c/<slug>/…`, `?customer=<slug>`). 형식·예약어는 아래 "slug 규칙" |
| isInternal | bool default false | 내부 시스템용 가짜 고객사(R1-2) |
| status | enum `CustomerStatus` `ACTIVE \| SUSPENDED \| TERMINATED`, default `ACTIVE` | D-42(마이그레이션 `0003_customer_status`). `ACTIVE`가 아니면 그 고객의 **포털 사용자는 세션이 없다**(`sessionPrincipal` → null → 401). 데이터는 지우지 않고, MSP 직원은 계속 본다. `SUSPENDED` = 잠시 멈춤(예: 결제), `TERMINATED` = 계약 종료. 바꾸는 API는 `PATCH /customers/{id}/status`(API-CONTRACT §8.4, 아직 미구현). 수집·틱 동작은 D-43: `SUSPENDED`는 기록만 하고 호출 없음, `TERMINATED`는 오프보딩 후 이벤트를 "정리 필요"로만 남김 |
| statusChangedAt | timestamptz? | D-43. 마지막 상태 변경 시각(해지 보관 기간 계산의 기준) |
| loginDomains | text[] | 비면 고객사 담당자 로그인 불가(R4-3) |
| portalGrants | text[] | `contacts, silences, channels` 중 선택, 기본 빈 값(R4-4) |
| defaultGroupWaitSec | int? | null이면 `SuppressionPolicy` 값 |
| createdAt, updatedAt | | |

AH의 `awsExternalId`, `ingestToken`은 각각 `CloudAccount.externalId`, `IntegrationSource.tokenHash`로 옮긴다. `aiInsights`는 D-14로 PoC 범위 밖.

### Project / Service
| Project | 타입 | 비고 |
|---|---|---|
| id | PK | |
| customerId | FK Customer (Cascade) | |
| name | text | UQ(customerId, name) (R1-1) |
| slug | text | UQ(customerId, slug). "slug 규칙" |

| Service | 타입 | 비고 |
|---|---|---|
| id | PK | |
| customerId | FK Customer | 비정규화(원칙 0) |
| projectId | FK Project (Cascade) | |
| name | text | UQ(projectId, name) |
| slug | text | UQ(projectId, slug). "slug 규칙" |

**slug 규칙 (Customer · Project · Service, D-33).**
- 형식 `^[a-z0-9][a-z0-9-]{0,63}$`. **부모 안에서 유일**: Customer는 MSP 전체, Project는 고객 안, Service는 프로젝트 안.
- **예약어는 쓸 수 없다**(세 단계 모두 같은 목록): `incidents` `incident` `monitoring` `call-order` `people` `maintenance` `thresholds` `alarms` `resources` `settings` `new` `-`, 그리고 API·콘솔 셸이 쓰는 `api` `admin` `all` `unmapped` `auth` `c` `customers` `login`(SQL 보안 검토 N-7에서 추가). 주소에서 slug 자리와 화면 이름 자리가 겹치기 때문이다(`/c/<customer>/<project>/<service>/incident/<id>`, 포털 `/<project>/<service>/<screen>`). `-`는 미매핑 계정 인시던트의 고객 자리(`/c/-/incident/<id>`)다.
- 만들 때 이름에서 만든다(소문자, 영숫자 밖은 `-`, 한글 등으로 비면 `customer`·`project`·`service` + 짧은 접미사). 예약어이거나 부모 안에서 겹치면 `-2`, `-3`… 접미사를 붙인다. 직접 넣은 slug가 예약어·중복이면 400 `VALIDATION_FAILED` / 409 `ALREADY_EXISTS`.
- DB는 UQ, 형식 CHECK(`*_slug_chk`), **예약어 CHECK(`*_slug_reserved_chk`)**를 둔다. 앱은 같은 규칙을 `packages/api/src/slug.ts`(`slugProblem`, `RESERVED_SLUGS`)로 먼저 검사해 400을 낸다. 두 목록이 같은지는 테스트가 비교한다(`packages/store-sql/test/review-sql.test.ts`). 화면이 늘어 예약어가 늘면 목록과 CHECK를 새 마이그레이션에서 함께 바꾼다.
- 만든 뒤에는 바꾸지 않는다(이름만 바뀐다). 이름 변경 때 slug도 바꿀지와 옛 주소 처리는 미결(API-CONTRACT Q-API-09).
- 마이그레이션: 기존 행은 이름에서 채운 뒤 NOT NULL.

### CloudAccount (고객 AWS 계정, D-07)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| customerId | FK Customer (Cascade) | |
| serviceId | text? FK Service (SetNull) | 계정은 서비스 하나에만(R1-3). null = 고객사엔 매핑됐지만 서비스 미지정 |
| awsAccountId | char(12) UQ | 미매핑 판정 키 |
| alias | text? | |
| environment | enum `PRD, STG, DEV`? | 보강 1순위(R1-3) |
| regions | text[] default `{ap-northeast-2}` | 확인 리전. 글로벌 서비스는 us-east-1 추가 확인(alarm-rules §1-5) |
| externalId | text UQ | 필수(D-07). 생성 시 무작위 발급, 고객에게 표시 |
| readerRoleArn | text | 필수(D-07) |
| eventForwarderRoleArn | text | 필수(D-07) |
| alarmWriterRoleArn | text? | 선택(D-07) |
| tagWriterRoleArn | text? | 선택, `Monitoring` 키만(D-07, D-16) |
| remediatorRoleArn | text? | 선택(D-07, D-15) |
| alarmWriterEnabled, tagWriterEnabled, remediatorEnabled | bool default false | 고객이 고른 선택 기능. ARN이 있어도 꺼 둘 수 있음 |
| readerStatus, eventForwarderStatus, alarmWriterStatus, tagWriterStatus, remediatorStatus | enum `UNKNOWN, OK, DENIED, MISSING` | 연결 점검 결과(페르소나 P4-1) |
| lastCheckedAt | timestamptz? | |
| firstEventAt, lastEventAt | timestamptz? | 첫/마지막 수신(P4-1) |
| stackVersion | text? | 고객 스택 버전(옛 버전이면 기능 제한 표시) |
| busAllowedAt | timestamptz(3)? | 엔진이 중앙 버스 허용 목록에 add한 시각(D-68). 허용 상태 = `busAllowedAt IS NOT NULL AND busRemovedAt IS NULL` |
| busRemovedAt | timestamptz(3)? | remove 성공(`removed`·`absent`) 시각. sweep 대상은 이 값이 NULL인 것 |
| busLastFailedAt | timestamptz(3)? | 마지막 add·remove 실패 시각 |
| busLastCode | varchar(40)? | 마지막 실패 코드(`^[A-Z][A-Z_]{0,39}$`) |
| busFailAuditedAt | timestamptz(3)? | `account.bus_allow_failed` 감사의 24시간 중복 방지 전용. 함수·콘솔은 쓰지 않는다 |
| createdAt, updatedAt | | |

- **bus 5열 기록 규칙(비대칭, 엔진만 쓴다).** add 성공은 조건 없이 `busAllowedAt=clock_timestamp()`, 나머지 4열 NULL. remove 성공은 `busRemovedAt=clock_timestamp()`, `busLastCode`·`busLastFailedAt`·`busFailAuditedAt` NULL이고 `busAllowedAt IS NULL OR busAllowedAt < t1`(t1 = remove 호출 직전)일 때만 쓴다. 실패는 매번 `busLastFailedAt`·`busLastCode`를 쓰고, 감사는 `busFailAuditedAt`이 NULL이거나 24시간 이상 지났을 때만 `busFailAuditedAt`을 갱신하면서 1행 남긴다. 5열은 모두 nullable이고 기본값이 없다.
- API는 이 열을 읽기만 하고 응답의 `busAllowlistStatus`(`state`·`code`·`at`)로 요약한다(API-CONTRACT, #347). 수동 `bus-allowlist`는 DB에 반영되지 않으므로 이 요약은 정책의 실제 상태가 아니다.
- **삭제는 `busRemovedAt` 기록 뒤에만 된다(D-68, API 환경변수 `BUS_ALLOWLIST_GUARD=true`일 때. 기본 꺼짐 = 기존처럼 삭제, 엔진 remove sweep 배포 전 영구 차단을 피함).** `busRemovedAt IS NULL`인 계정(수동 등록·기존 계정 포함)은 `DELETE /accounts/{id}`가 409 `BUS_ALLOWLIST_PENDING`이고, `?disable=true`로 `disabled=true`로 바꾸면 엔진 sweep이 remove한 뒤 삭제할 수 있다.
- 마이그레이션 0012는 열을 추가하고, `steps.ACCOUNTS_DISABLED.state='DONE'`인 `CustomerOffboarding` 고객의 계정만 `disabled=true`로 한 번 바꾼다(되돌리지 않는다).

- AlarmWriter가 없거나 꺼져 있으면 알람 엔진은 생성·동기화·고아 정리를 건너뛰고 읽기만 한다(alarm-sync 새 구현 4).

### Assignment (담당 배정)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| customerId | FK | 비정규화 |
| scopeType | enum `CUSTOMER, PROJECT, SERVICE, ACCOUNT` | 네 단계 중 정확히 한 곳(oncall R1-1) |
| scopeId | text | 해당 행 id |
| contactId | text | (teamId 삭제, D-31 개정) |
| order | int | 0 = 1순위 |

- UQ(scopeType, scopeId, contactId)(known-bugs 7-4). IX(customerId). 페이징 대상 해석에는 쓰지 않는다(PagingConfig가 담당), Org & owners 표시용.
- 해석: 가장 구체적인 단계 하나만 통째로(R1-2), 상속 표시와 알림 해석은 같은 함수(R1-3, 1b27f2f).

### RoutingRule
| 필드 | 타입 | 비고 |
|---|---|---|
| id, customerId | | 고객사 단위(oncall R1-7) |
| priority | int | 작은 것 먼저, 같으면 createdAt |
| namespace, metric, resource | text? | `*` 글롭, 대소문자 무시 |
| severities | text[] | 비면 와일드카드 |
| serviceId | text? | |
| pagingConfigId | text? FK PagingConfig | 매치 시 쓸 단계(없으면 service › project › customer 해석) |
| enabled | bool | |

## 2. 수집 · 알림 · 인시던트

### IntegrationSource (D-06)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| customerId | FK Customer (Cascade) | 웹훅의 고객사는 이 행으로만 정한다(본문 값 불신, backend 지침) |
| kind | enum `CLOUDWATCH, PROMETHEUS, GRAFANA` | CLOUDWATCH는 EventBridge 경로(토큰 없음) |
| name | text | UQ(customerId, name) |
| tokenHash | text? UQ | Prometheus/Grafana 전용. `in_` + 무작위 20바이트 hex 토큰의 SHA-256. 재발급 시 즉시 교체(R5-1) |
| tokenPrefix | char(4)? | 화면 표시용 |
| tokenRotatedAt | timestamptz? | |
| enabled | bool default true | |
| lastReceivedAt | timestamptz? | |

공용 토큰은 두지 않는다(org-tenant 새 구현 1, R5-5 차단).

### IngestRejection
| 필드 | 타입 | 비고 |
|---|---|---|
| id, receivedAt | | |
| customerId | text? | |
| sourceId | text? | |
| kind, reason | text | 예: `account_mismatch`, `bad_token`, `too_large`, `account_unmapped`, `account_disabled`, `account_purged`(#338, 계정 이벤트 거절) |
| awsAccountId, topicArn, title | text? | org-tenant R5-3 |

### RawEvent (원본 이벤트, 추가만)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| dedupKey | text UQ | SQS 재전달 멱등. CloudWatch: `{occurredAt}#{eventId[:8]}`(fingerprint F-3), 웹훅: `{sourceId}:{fingerprint}:{startsAt}:{status}` 해시 |
| customerId | text? | 미매핑이면 null |
| sourceId | text? FK IntegrationSource | |
| source | enum `CLOUDWATCH, PROMETHEUS, GRAFANA` | |
| awsAccountId, region | text? | |
| fingerprint | text | 아래 Alert와 같은 값 |
| fingerprintVersion | int | 규칙 버전(fingerprint 제안 5) |
| state | enum `FIRING, RESOLVED, INSUFFICIENT_DATA` | fingerprint F-8 |
| previousState | text? | |
| severity | enum `SEV_1..SEV_5` | 정규화 값 |
| severityRaw | text? | 원문 보존(severity 새 구현 1) |
| occurredAt | timestamptz | 판정 기준 시각(suppression S-4) |
| receivedAt | timestamptz | |
| decision | enum `NOTIFY, SUPPRESS, DEFER`? | suppression S-1 |
| decisionReason | text? | S-13 값 |
| finalAction, finalReason, finalizedAt | ? | 그룹 finalize 결과(grouping G-7) |
| groupId | text? FK AlertGroup | 적재 시점 그룹(G-3) |
| alertId | FK Alert | |
| raw | jsonb | 64KB 상한, 넘으면 잘라 JSON을 유지하는 방식으로 요약 저장(known-bugs 1-4) |
| parseError | text? | `unmanaged alarm format` 등(F-2) |

- IX(customerId, occurredAt desc), IX(alertId, occurredAt desc), IX(groupId). 보관 기간 미결(Q-DM-10).

### Alert (지문 하나 = 한 행, 지문별 상태 포함)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| fingerprint | text UQ | 형식 `{source}:{tenant}:{소스별 키}`. **소스별 규칙은 미결**(Q-DM-04). 임시: CloudWatch는 `{account}#{resource}#{metricKey}`, resource 없으면 ARN→이름 폴백(F-1, 20ebad9), Prometheus/Grafana는 네이티브 `fingerprint` |
| fingerprintVersion | int | |
| customerId | text? | |
| sourceId | text? | |
| source | enum | |
| awsAccountId, region | text? | |
| resourceId | text? FK Resource (SetNull) | 해석됐으면 연결 |
| resourceType, metricKey, namespace | text? | |
| title | text | |
| status | enum `FIRING, ACKNOWLEDGED, RESOLVED, INSUFFICIENT_DATA` | ack 고착(suppression S-9, oncall R6-2): FIRING 재수신은 상태가 FIRING·ACKNOWLEDGED가 아닐 때만 전이 |
| severity | enum SEV | UNKNOWN으로 덮지 않음(severity V-6 갱신 규칙) |
| severityRaw | text? | |
| value, threshold | numeric? | |
| comparison | text? | |
| lastNotifiedAt | timestamptz? | dedup 기준(S-8). 에스컬레이션 발송은 갱신하지 않음(notification 새 구현 4) |
| episodeOpen | bool | F-4 |
| episodeStartedAt | timestamptz? | |
| episodeNotified | bool | |
| recentEpisodes | timestamptz[] | flapping 창, 상한 30(S-7) |
| quarantinedUntil | timestamptz? | |
| fireCount | int | |
| firstSeenAt, lastEventAt | timestamptz | |
| version | int | |

- IX(customerId, status), IX(customerId, lastEventAt desc), IX(awsAccountId).
- 상태 행 TTL 30일 개념(F-4)은 "30일 조용하면 첫 발화로 본다"는 판정 규칙으로 옮기고 행은 지우지 않는다.

### AlertGroup (group_wait 묶음)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | text PK | `g-{sha1(groupKey)[:16]}-{openedAt yyyymmddHHMMSS}`(G-4) |
| groupKey | text | `{customerId or awsAccountId}#{severity}`(G-1). 서비스 포함 여부 검토(grouping 새 구현 5) |
| customerId | text? | |
| severity | enum SEV | |
| status | enum `OPEN, CLOSED, FINALIZED, DELIVERED` | |
| openedAt | timestamptz | |
| groupWaitSec | int | 열 때 값 고정(G-5) |
| closeAt | timestamptz | openedAt + groupWaitSec |
| pauseUntil | timestamptz? | DEFER 구성원이 있을 때(S-10) |
| staleAfter | timestamptz | `wait + grace + 최대 auto_pause + 여유`(grouping 새 구현 3) |
| deliveredAt | timestamptz? | 발송 선점(claim)(notification R2-3) |
| sweptReason | text? | |
| version | int | |
| closedAt | timestamptz? | 실제로 닫힌 시각. grace·auto-pause 계산의 기준(`closeAt`은 예정 시각) |

- 부분 UQ(groupKey) where status = 'OPEN' — 축당 열린 그룹 하나(G-3). IX(status, closeAt), IX(status, closedAt) — 틱이 닫을 그룹·수집할 그룹 선택.
- Step Functions 대신 1분 틱 + SQS 지연 메시지(grouping 새 구현 2). 틱 1분 단위라 group_wait 30초 정밀도 처리 방식은 API-CONTRACT 참조.

### Incident
| 필드 | 타입 | 비고 |
|---|---|---|
| id | text PK | `inc-{sha1(axis)[:12]}-{triggeredAt 14자}`(I-2) |
| axis | text | = groupKey(I-2, 277af15) |
| customerId | text? | |
| number | int | 화면 표시용 일련번호(전역 시퀀스) |
| title | text | 대표 = 가장 심각한 구성원(G-9) |
| severity | enum SEV | |
| status | enum `TRIGGERED, ACKNOWLEDGED, RESOLVED` | I-1 |
| pagingSuppressed | enum `CUSTOMER_SUSPENDED \| CUSTOMER_TERMINATED`? | D-43. 정지 고객의 인시던트. 있으면 틱이 호출하지 않고, 고객이 `ACTIVE`로 돌아와도 지우지 않는다(뒤늦은 호출 방지). 구현 전 |
| triggeredAt, acknowledgedAt, resolvedAt | timestamptz? | |
| acknowledgedBy, resolvedBy | text? FK User/Contact | |
| resolvedVia | enum `MANUAL, AUTO, RECONCILE`? | I-6, oncall R7-1 |
| mttaSec, mttrSec | int? | I-5 |
| memberCount, eventCount | int | 구성원 최대 200(I-4) |
| accountIds, resourceTypes | text[] | 채널 조건 매칭(I-4, 71aa6e2) |
| assignmentSnapshot | jsonb? | `{capturedAt, pagingConfigId, level, steps[{index,atMin,targetType,targetId,resolved[{contactId,name,via}]}], leaveApplied[]}`(oncall R3-1). 연락 수단은 저장하지 않음(R3-2) |
| pagingConfigId | text? FK PagingConfig | 발화 시점 고정 |
| escalationStep | int default 0 | 현재 단계 인덱스 |
| escalationRepeat | int default 0 | 사다리를 몇 번 돌았나(D-20) |
| escalationBaseAt | timestamptz? | 직전 통지 시각(oncall R4-2) |
| escalationDoneAt | timestamptz? | 반복까지 끝남 |
| renotifiedAt | timestamptz? | ack 후 재알림(I-6 4, R5-2) |
| rcaPlaceholder | jsonb? | D-14 자리만 |
| version | int | |
| isMergeTarget | bool | AAM 포인터 `inc#{axis}` 대체. 새 구성원을 합칠 대상 |
| nextEscalationAt | timestamptz? | 틱이 이 인시던트를 다시 볼 시각(다음 단계·재알림·점검 창 재확인). null = 볼 일 없음. IX(nextEscalationAt) where status ≠ RESOLVED |
| lastMergedAt | timestamptz? | 마지막으로 알림이 합쳐진 시각. 같은 틱에서 합친 뒤 자동 해결하지 않기 위한 기준(I-5) |
| renotifyCount | int default 0 | Ack 뒤 재알림 횟수(상한 12) |
| projectId, serviceId | text? FK | 열릴 때의 조직 위치(계정 → 서비스 → 프로젝트). 범위 필터·점검 창·호출 순서 해석에 사용 |
| source | enum `CLOUDWATCH, PROMETHEUS, GRAFANA`? | 대표 알림의 출처(목록 필터) |
| lastManualEscalationAt | timestamptz? | 수동 Escalate 60초 제한의 기준 |

- 부분 UQ(axis) where isMergeTarget — 축당 병합 대상 하나. 6시간 지난 인시던트는 열린 채 두되 isMergeTarget=false로 내리고 새 인시던트를 연다(I-3).
- IX(customerId, status, triggeredAt desc), IX(triggeredAt desc, id desc) — 목록 커서. 부분 IX(nextEscalationAt, id) where status ≠ RESOLVED and nextEscalationAt is not null — 에스컬레이션 틱(`Incident_nextEscalationAt_due_idx`). 부분 IX(triggeredAt) where status ≠ RESOLVED — 자동 해소 대상(`Incident_active_idx`). IX(status, escalationBaseAt)는 남아 있으나 틱은 쓰지 않는다.
- `pagingConfigId`·`projectId`·`serviceId`·`source`는 열릴 때 한 번 쓰고 이후 갱신하지 않는다(SQL 저장소의 UPDATE 대상에서 빠져 있다). FK는 모두 `ON DELETE SET NULL`.
- **Ack 단위(인시던트/알림)는 미결**(Q-DM-05). 위 구조는 둘 다 담는다: 인시던트 상태와 Alert.status를 따로 둔다. 제안은 인시던트 단위 ack + 알림 ack 고착(grouping 새 구현 1).

### IncidentAlert
| 필드 | 타입 | 비고 |
|---|---|---|
| incidentId | FK Incident (Cascade) | PK(incidentId, alertId) |
| alertId | FK Alert | |
| customerId | text? | |
| joinedAt | timestamptz | |
| eventCount | int | 같은 지문 반복은 이 값만 증가(I-4) |

### IncidentEvent (타임라인, 추가만)
| 필드 | 타입 | 비고 |
|---|---|---|
| id, incidentId, customerId | | |
| at | timestamptz | |
| kind | enum `TRIGGERED, MERGED, ACKED, RESOLVED, ESCALATED, NOTIFIED, RENOTIFIED, SUPPRESSED, MUTED, REMEDIATION, NOTE` | |
| actorType | enum `USER, CONTACT, SYSTEM, PROVIDER` | |
| actorId | text? | |
| message | text | 에스컬레이션은 기준 시각 포함 문구(oncall R4-3, 8b98366) |
| data | jsonb? | |
| seq | serial | 넣은 순서. `at`이 같은 이벤트의 순서와 타임라인 커서 기준 |

- IX(incidentId, at, seq). 타임라인 화면 상한은 API에서 자른다(첫 TRIGGERED 항목 고정, I-4/517b3d3).

### Resolution (해결 기록)
| 필드 | 타입 | 비고 |
|---|---|---|
| id, customerId, incidentId, alertId? | | |
| via | enum `MANUAL, AUTO` | oncall R7-1 |
| kind | enum `RESTART, CONFIG, AUTO, OTHER`? | 한 번 클릭 분류(R7-2) |
| note | text? | |
| serviceId, metricKey, resourceId | text? | "이전 처리" tier 매칭(R7-4) |
| durationSec, escalationStep | int | |
| resolvedBy | text? | |
| resolvedAt | timestamptz | |
| recurredAt | timestamptz? | 24시간 안 재발(R7-3) |

- IX(customerId, serviceId, metricKey, resolvedAt desc).

## 3. 노이즈 제어

### SuppressionPolicy (MSP 전역 단일 행 + 고객사 덮어쓰기 미결)
| 필드 | 타입 | 기본 | 범위 | 근거 |
|---|---|---|---|---|
| id | text PK (`global`) | | | |
| repeatIntervalSec | int | 900 | 0~86400 | S-8, 15분 통일 제안 |
| flappingPerDay | int | 3 | 1~1000 | S-7 |
| flappingWindowDays | numeric | 1 | 1/24~30 | S-7 |
| flappingQuarantineSec | int | 3600 | 0~86400 | S-7 |
| groupWaitSec | int | 30 | 0~300 | G-5 |
| autoPauseSec | jsonb `{SEV_n: sec}` | `{}` | 0~3600 | S-10, 기본 비활성 |
| renotifyAfterSec | int | 3600 | 0~86400 | I-6, S-11 결함 재현 테스트 대상 |
| incidentMergeMaxSec | int | 21600 | | I-3 6시간 |
| updatedBy, updatedAt | | | | |

- SEV-1 면제는 설정이 아니라 고정 규칙(D-17). `exempt_severities` 컬럼을 두지 않는다.
- 환경변수 계층은 두지 않는다(D-19 정신, suppression 새 구현 3: env는 초기 시드만). 고객사별 덮어쓰기 여부 미결(Q-DM-06).

### MaintenanceWindow (점검 창, D-17)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| customerId | text? | null = 전체(MSP ADMIN만) |
| scopeType | enum `CUSTOMER, PROJECT, SERVICE, ACCOUNT, RESOURCE_TYPE, ALERT` | 범위 축은 **미결**(Q-DM-07). 이 열거값은 suppression 새 구현 2의 제안(AH 범위 + 계정·리소스 타입) |
| scopeId | text? | |
| resourceType | text? | RESOURCE_TYPE일 때 |
| startsAt, endsAt | timestamptz | `startsAt ≤ now < endsAt`(S-5). 최대 30일, 이미 끝난 구간 거절 |
| reason | varchar(200) | |
| createdBy | text | |
| revokedAt, revokedBy | ? | S-6 |
| createdAt | | |

- 효과(D-17): **모든 소스에 하나의 규칙. SEV-1은 점검 창 중에도 울리고, SEV-2 이하는 묵음.** 묵음 = 통지·에스컬레이션만 멈춤, 수집·상태·화면은 계속(S-6). "SEV-1 포함" 선택지는 두지 않는다(D-17이 제안을 대체).
- IX(customerId, endsAt), IX(scopeType, scopeId). Slack "1시간 뮤트" 버튼은 ALERT 범위 창 생성(notification R6-4).

### SeverityMapping (D-18)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| matchValue | text UQ | 소문자 정규화한 외부 값(예: `critical`, `warning`, `info`, `sev-2`) |
| severity | enum SEV | |
| updatedBy, updatedAt | | |

- **표 하나, 소스별·고객사별 열 없음**(D-18). customerId·source 컬럼을 두지 않는 것이 이 결정의 구현이다.
- `sev[-\s]?n`(1~5) 패턴은 표 이전에 그대로 해석(severity 새 구현 2). 범위 밖 숫자는 무시.
- CloudWatch 우리 알람은 설명 JSON `severity`가 우선(V-4). 표의 실제 값(`critical`→SEV-1/SEV-2)과 매핑 실패 시 기본 등급은 **미결**(Q-DM-08).

## 4. 리소스 · 알람 엔진

### Resource (D-16)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| customerId | FK | |
| cloudAccountId | FK CloudAccount (Cascade) | |
| region | text | 리소스 리전(known-bugs 4-3) |
| resourceType | text | 29종 키(alarm-rules §3) |
| resourceArn | text | |
| resourceKey | text | 엔진이 쓰는 ID(ELB는 Full ARN) |
| name | text? | `Name` 태그 |
| tags | jsonb | 마지막으로 읽은 태그 사본(읽기 전용, D-08) |
| monitoringTag | enum `ON, OFF, ABSENT` | `Monitoring` 값(대소문자 무시, alarm-rules §4-1) |
| monitoringState | enum `MONITORED, NEEDS_REVIEW, NOT_MONITORED, DELETED` | **NEEDS_REVIEW = 콘솔 "확인 필요"**: 감시 중이던 리소스의 태그가 밖에서 사라짐. 알람은 지우지 않는다(D-16) |
| needsReviewSince | timestamptz? | |
| needsReviewReason | text? | `tag_removed`, `tag_unreadable` 등 |
| monitoringTagSetBy | enum `CUSTOMER, CONSOLE`? | TagWriter로 콘솔이 붙였는지(D-16) |
| lastSeenAt | timestamptz | |
| discoveryRunId | text? | |
| createdAt, updatedAt | | |

- UQ(cloudAccountId, region, resourceType, resourceKey). IX(customerId, resourceType, monitoringState).
- 발견 실패와 0건을 구분해 실패 시 행을 지우지 않는다(known-bugs 4-9). 태그를 못 읽으면 상태를 바꾸지 않는다(alarm-sync §6-3).
- AAM의 "태그 제거 → 알람 삭제"(10e6444)는 D-16으로 바뀐다: 제거 → NEEDS_REVIEW. 사람이 "감시 해제"를 고르면 그때 알람 삭제. 리소스가 실제로 삭제되면 DELETED + 알람 삭제(alarm-sync §6-3 유지).

### ThresholdDefault (D-19, 4단계 중 DB 2단계)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| level | enum `MSP, CUSTOMER` | 코드 기본값은 알람 엔진 레지스트리(DB 아님), 리소스 값은 ManagedAlarm/태그 |
| customerId | text? | MSP면 null |
| resourceType | text | |
| metricKey | text | |
| threshold | numeric? | null이면 이 단계는 값 없음 |
| off | bool default false | 이 단계에서 지표 끄기 |
| periodSec, statistic | int?, enum? | 콘솔 지정 주기(60·300·900·3600)와 통계. 없으면 정의값(D-27) |
| evalM, evalN | int? | `1 ≤ M ≤ N ≤ 10`. 잠긴 정의(SEV-1, period ≥ 3600)는 무시(alarm-rules §2-4) |
| updatedBy, updatedAt | | |

- UQ(level, customerId, resourceType, metricKey) — MSP 행은 customerId null이라 `NULLS NOT DISTINCT`(PG15+) 또는 `customerId`에 `''` 센티널. 구현은 NULLS NOT DISTINCT.
- 해석 순서(D-19): **코드 기본값 < MSP 기본값 < 고객사 기본값 < 리소스별 값(콘솔 또는 고객 태그, 태그 우선)**. 환경변수 계층 없음(D-19, backend 지침). 해석기는 값과 함께 출처 `CODE | MSP | CUSTOMER | CONSOLE | TAG`를 돌려준다(콘솔에 모든 값의 출처 표시, D-19).
- 디스크 경로별(`Disk_*`) 기본값 층 적용 여부는 AAM에서 빠져 있었음(alarm-rules §5) → 미결(Q-DM-11).

### ManagedAlarm (우리가 만든 CloudWatch 알람의 사본, D-08)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| customerId | FK | |
| resourceId | FK Resource | |
| cloudAccountId | FK | |
| region | text | 글로벌 타입은 us-east-1 |
| metricKey | text | 디스크는 `Disk_{suffix}` |
| alarmName | text | **리소스 + 지표로 고정, 임계치를 넣지 않는다**(D-08). 형식 `[{type}] {label} {metricDisplay} (TagName: {shortId})` — 기존 형식에서 `{방향} {임계치}{단위}`만 뺀 것 |
| alarmArn | text | 고객 계정 ID가 들어 있어야 함(1a1080b) |
| severity | enum SEV | 알람 `Severity` 태그 = 설명 JSON(alarm-sync §3) |
| severityManual | bool | 수동 등급(F8) |
| threshold | numeric | CloudWatch 단위 실제 값 |
| thresholdSource | enum `CODE, MSP, CUSTOMER, CONSOLE, TAG` | D-19 출처 |
| consoleThreshold | numeric? | 콘솔 리소스별 값의 사본. **정본은 고객 계정의 알람**(D-08). 알람 내 저장 형식(태그 vs 설명 JSON)은 미결(Q-DM-12) |
| evalM, evalN | int | |
| evalSource | enum (같은 출처) | |
| comparison, statistic, period, treatMissingData | | 드리프트 비교 필드(`_CONFIG_FIELDS`, alarm-sync §5-3) |
| state | enum `OK, ALARM, INSUFFICIENT_DATA`? | 마지막으로 본 상태 |
| driftStatus | enum `IN_SYNC, DRIFTED, MISSING, EXTERNAL_CHANGE` | 밖에서 바뀜(페르소나 P4-5) |
| driftDetail | jsonb? | 기대값 vs 실제값, 바꾼 주체(CloudTrail에서 알면) |
| lastSyncedAt | timestamptz? | |
| version | int | |

- UQ(cloudAccountId, region, alarmName), UQ(resourceId, metricKey). IX(customerId, driftStatus).
- 임계치 변경은 **같은 알람을 제자리 수정**(`PutMetricAlarm` 같은 이름)으로, 삭제·재생성하지 않는다(D-08). 이름에 임계치가 없으므로 fingerprint(F-1)도 바뀌지 않는다.
- 소유 판정은 설명 메타데이터로만(f376969), 이 테이블에 없다는 이유로 고객 알람을 지우지 않는다.

### ThresholdChange (변경 기록, 추가만, D-08)
| 필드 | 타입 | 비고 |
|---|---|---|
| id, at | | |
| customerId | FK | |
| target | enum `ALARM, CUSTOMER_DEFAULT, MSP_DEFAULT, SEVERITY, MONITORING_TAG` | |
| managedAlarmId, resourceId | text? | |
| resourceType, metricKey | text | |
| field | enum `THRESHOLD, EVAL, OFF, SEVERITY, MONITORING` | |
| oldValue, newValue | jsonb | |
| oldSource, newSource | text? | |
| actorType | enum `USER, SYSTEM, EXTERNAL` | EXTERNAL = 콘솔 밖 변경 감지 |
| actorId | text? | |
| reason | text? | |
| applyStatus | enum `PENDING, APPLIED, FAILED, SKIPPED_TAG_WINS` | 태그가 이기면 적용 안 됨 |
| commandId | text? | 알람 엔진 명령(API-CONTRACT §6) |
| error | text? | |

- IX(customerId, at desc), IX(managedAlarmId, at desc). 알람이 사라졌을 때 콘솔 값 복구 원천(alarm-sync 새 구현 8).

### AlarmSyncRun
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| customerId, cloudAccountId | | |
| mode | enum `DAILY, TAG_RECONCILE, ON_DEMAND, CLOUDTRAIL` | alarm-sync §6 |
| status | enum `RUNNING, SUCCEEDED, FAILED, PARTIAL` | |
| startedAt, finishedAt, heartbeatAt | | 멈춘 RUNNING은 일정 시간 뒤 FAILED 정리(known-bugs 4-15) |
| counts | jsonb | created/updated/refreshed/deleted/needsReview/errors |
| error | text? | |

### RemediationPolicy (D-15)
| 필드 | 타입 | 비고 |
|---|---|---|
| customerId | PK FK | 고객사별 하나 |
| enabled | bool default **false** | D-15 기본 꺼짐 |
| mode | enum `NOTIFY_ONLY, APPROVAL_REQUIRED` default **NOTIFY_ONLY** | D-15 "처음엔 알림만". 자동 실행 모드는 없다 |
| actions | text[] | `EC2_STOP, RDS_STOP, ELB_DELETE`(alarm-sync §6-4) 중 허용 |
| approverRole | enum ConsoleRole | 승인 가능 최소 역할(역할 체계 미결 Q-DM-02에 종속) |
| updatedBy, updatedAt | | |

- 실행은 `CloudAccount.remediatorEnabled`와 `remediatorRoleArn`이 있을 때만(D-07, D-15).

### RemediationRequest
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| customerId, cloudAccountId, resourceId | | |
| trigger | jsonb | 무단 변경 CloudTrail 이벤트 요약 |
| action | enum | |
| status | enum `NOTIFIED, PENDING_APPROVAL, APPROVED, REJECTED, EXPIRED, EXECUTING, SUCCEEDED, FAILED` | |
| requestedAt, expiresAt | | 만료 시간 값은 미결(Q-DM-13) |
| decidedBy | text? FK Contact | Slack 승인자(D-15) |
| decidedAt, decisionVia | ? | `SLACK` 만(D-15 "Slack에서 사람 승인") |
| executedAt, result | ? | |
| slackMessageId | text? | |
| version | int | 승인 이중 클릭 방지 |

- UQ(customerId, resourceId, action) where status in (`PENDING_APPROVAL`,`APPROVED`,`EXECUTING`) — 같은 리소스에 동시 요청 하나.
- **전이 가드(마이그레이션 `0007`, 트리거 `RemediationRequest_guard`, #69):** UPDATE로만 상태가 바뀌고, 허용되는 전이는 `PENDING_APPROVAL`→`APPROVED`·`REJECTED`·`EXPIRED`, `APPROVED`→`EXECUTING`·`EXPIRED`, `EXECUTING`→`SUCCEEDED`·`FAILED`뿐이다(`NOTIFIED`와 `REJECTED`·`EXPIRED`·`SUCCEEDED`·`FAILED`는 나가는 전이 없음). 따라서 거절·만료된 요청은 어떤 역할로도 승인·실행으로 되돌릴 수 없다. `decidedBy`·`decidedAt`·`decisionVia`는 한 번 채워지면 바뀌지 않는다(예외: Contact 삭제의 FK `SET NULL` 동작이 `decidedBy`를 NULL로 만드는 것만, 직접 UPDATE는 거부). INSERT 가드: 새 요청은 `NOTIFIED`·`PENDING_APPROVAL`이고 `decidedBy`·`decidedAt`·`decisionVia`·`executedAt`이 NULL이어야 한다. `PENDING_APPROVAL`→`APPROVED` 위조는 트리거가 아니라 컬럼 권한·DB 역할(feat/prod-db roles.sql)이 막는다.

## 5. 온콜 · 에스컬레이션 (D-11, D-30·D-31 개정)

### Rotation
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| scope | enum `MSP, CUSTOMER` | MSP = 공용(On-call › Rotations, 여러 고객이 참조), CUSTOMER = 그 고객 전용 |
| customerId | text? FK | scope=CUSTOMER면 필수(CHECK) |
| name | text | UQ(customerId, name) |
| cadence | enum `DAILY, WEEKLY` | |
| handoverDow, handoverMin | smallint | 예: 매일 09:00, 월 10:00. **읽지 않는 거울 값**이다. 인계 시각의 정본은 `anchorAt`(그 KST 시·분·요일)이고, 생성·수정 때마다 `anchorAt`에서 유도해 쓴다. 요일은 0 = 일요일 … 6 = 토요일. DAILY는 `handoverDow`에 anchorAt의 KST 요일을 넣고 의미 없이 둔다 |
| anchorAt | timestamptz | 교대 격자의 기준(`anchorAt + k·길이`). 1번 멤버가 시작한 교대 |
| timezone | text default `Asia/Seoul` | 고정(KST +9, DST 없음) |
| version | int default 0 | PATCH·DELETE의 If-Match·ETag. 이름·멤버·인계가 바뀔 때마다 +1 |

| RotationMember | 비고 |
|---|---|
| rotationId, contactId, order | PK(rotationId, contactId). MSP 로테이션은 INTERNAL만. CUSTOMER 로테이션은 INTERNAL + 그 고객의 PAGEABLE Responder |

### RotationPin (순서·인계 변경이 지금 당번을 옮기지 않게 하는 고정 구간)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| rotationId | FK → Rotation | ON DELETE CASCADE |
| contactId | FK → Contact | ON DELETE RESTRICT. 진행 중·미래 pin이 있는 사람의 연락처 삭제는 409 `IN_USE`, 보존기간 정리는 Contact 삭제 바로 앞에서 그 고객 연락처의 pin을 먼저 지운다 |
| startAt, endAt | timestamptz | CHECK startAt < endAt. 한 로테이션 안에서 겹치지 않는다(코드에서 단언) |
| reason | text? | `CURRENT_SHIFT`(지금 교대 유지) \| `KEEP_OVERRIDE`(대타 요청이 걸린 교대 유지) |
| createdAt | timestamptz | |

순서·인원·인계 변경 때 그 로테이션의 pin은 모두 지우고 새 집합으로 바꾼다(끝난 pin은 남기지 않는다). RLS는 다른 테이블과 같다(D-40).

당번 = **pin(그 시각을 덮는 것이 있으면) 아니면 members[(교대 번호) mod N]** → 수락된 Override → 활성 Leave 대체 순으로 덮는다. 틱·`/oncall/now`·paging-path·paging-health·shifts·until이 모두 이 한 해석을 쓴다.

### Override (대체 근무, 한 로테이션)
| 필드 | 타입 | 비고 |
|---|---|---|
| id, rotationId, contactId | | contactId = 대신 서는 사람 |
| startAt, endAt | timestamptz | `[startAt, endAt)` |
| reason, createdBy | |
| kind | enum `COVER, SWAP` | D-28 유지 |
| status | enum `PENDING, ACCEPTED, DECLINED, CANCELLED` | 해석에는 ACCEPTED만. **`EXPIRED`는 저장하지 않고 계산한다**: 저장값 PENDING이고 `expiresAt` ≤ 지금이면 EXPIRED(옛 행은 `expiresAt` 없음 = 만료 없음) |
| requestedAt, respondedAt | timestamptz? | |
| fromContactId | FK Contact? ON DELETE CASCADE | 요청 시점의 당번(자리를 내주는 사람). 옛 행은 NULL(수락 불가, 거절만). 연락처 삭제는 이 값이 남아 있으면 `IN_USE`(상태 무관) |
| expiresAt | timestamptz? | 생성 때 저장: min(구간별 한계(시작 전이면 startAt, 이미 시작했으면 endAt), requestedAt + 48시간). API-CONTRACT §8.3 |
| pairId | FK Override? UNIQUE, ON DELETE CASCADE | SWAP의 두 번째 행이 주 행을 가리킨다. 주 행: contactId = 받는 사람, 범위 = 요청자 교대. 보조 행: contactId = 요청자(fromContactId = 받는 사람), 범위 = 받는 사람 교대 |
| respondedBy | text? | 수락·거절한 User id(FK 없음, createdBy처럼) |

CHECK: `startAt < endAt`(`Override_range_chk`), `pairId` ≠ 자기 id(`Override_pair_chk`). 수락하면 주·보조 행마다 `startAt := max(startAt, 수락 시각)`이다.

### Leave (휴가 대체, 모든 고객·로테이션, D-31 개정)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| contactId | FK Contact | 자리를 비우는 직원 |
| replacementId | FK Contact | 대체자(INTERNAL) |
| startDate, endDate | date | KST, 양끝 포함 |
| createdBy, createdAt, cancelledAt? | | |
| bulkChangeId | FK BulkChange | 적용 시 미리보기 결과 |

해석 시점 적용(행을 복사하지 않음): 기간 중 ① PERSON 단계의 contactId → replacementId ② ALL_RESPONDERS에서 contactId 제외, replacementId 포함(이미 있으면 중복 없음) ③ 로테이션 시프트의 당번이 contactId면 replacementId. 끝나면 자동 원복.

### BulkChange (일괄 변경 감사, 추가만)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| kind | enum `LEAVE_REPLACE, ADD_STAFF, TEMPLATE_UPDATE` | |
| actorId | FK User | |
| params | jsonb | `{contactId, replacementId, from, to}` / `{contactId, customerIds[]}` / `{templateId, added[], removed[]}` |
| preview | jsonb | 적용 시점 미리보기 `{customers[{id, effects[]}], rotations[{id, shifts[]}], totals}` — 화면 문구 그대로 |
| previewHash | text | 미리보기 이후 데이터가 바뀌면 적용 409 |
| createdAt | | AuditLog에도 한 줄 |

### PagingConfig (고객·프로젝트·서비스별 단계, 구 EscalationPolicy)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| customerId | FK | |
| scopeType | enum `CUSTOMER, PROJECT, SERVICE` | UQ(scopeType, scopeId). CUSTOMER 행은 고객당 필수 1개, 나머지는 선택 덮어쓰기 |
| scopeId | text | |
| style | enum `ALL_AT_ONCE, CUSTOMER_ROTATION, SHARED_ROTATION, CUSTOM` | 화면 표시·편집기 시작점 |
| plan | enum `STANDARD, URGENT, QUIET` | 시작 템플릿 이름 |
| edited | bool | 템플릿에서 만든 뒤 단계를 고쳤으면 true("(edited)") |
| repeatCount | int default 1 | D-20 |
| renotifyAfterAckSec | int? | |
| version, updatedBy, updatedAt | | If-Match |

해석: 리소스의 service › project › customer 중 **처음 있는 행 하나**(합치지 않음). Incident에는 발화 시점 pagingConfigId와 단계 스냅샷을 고정.

### EscalationStep
| 필드 | 타입 | 비고 |
|---|---|---|
| id, pagingConfigId | | |
| index | int | UQ(pagingConfigId, index) |
| atMin | int | 인시던트 시작 기준 분(화면 "At") |
| targetType | enum `PERSON, ROTATION, ALL_RESPONDERS` | D-30 개정 |
| targetId | text? | PERSON → contactId(그 고객 PAGEABLE Responder 또는 INTERNAL), ROTATION → rotationId(MSP 또는 그 고객 CUSTOMER), ALL_RESPONDERS → null |
| channels | text[] | `SLACK_CHANNEL, SLACK_DM, SMS, VOICE, EMAIL` |
| advanceOnAllFail | bool default false | |

- 시작 템플릿(코드 상수): STANDARD 0 Slack P → 2 SMS P → 7 Call P → 12 Call ALL / URGENT 0 Call P → 5 Call ALL / QUIET 0 Slack P → 15 Slack ALL. P = 첫 대상(로테이션 또는 ALL). ALL_AT_ONCE면 마지막 ALL 단계는 생략.
- 뮤트 종료 직후 밀린 단계 처리(R4-6)는 미결(Q-DM-15).
- 구 `Schedule`, `CustomerEscalation`, `EscalationPolicy.teamId/preset/basedOnPolicyId`, target `SNAPSHOT_NEXT/SNAPSHOT_ALL/TEAM/SCHEDULE`은 삭제.

## 6. 통지

### NotificationChannel (발송 목적지)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| customerId | text? | |
| scopeType, scopeId | scopeType: enum `ScopeType?`, scopeId: text? | CUSTOMER/PROJECT/SERVICE. 가장 구체적인 단계 목록 통째로(notification R4-3). **MSP 공용 채널(`customerId` NULL)은 둘 다 NULL**, 고객 행은 둘 다 필수(CHECK `NotificationChannel_scope_chk`, 0010) |
| kind | enum `SLACK_BOT, SLACK_WEBHOOK, EMAIL` | SMS·음성은 Contact 대상이라 여기 없음. **`SLACK_WEBHOOK`은 폐기(D-66)**: 새 행을 만들지 않고, enum 값은 #39 어댑터·콘솔 PR에서 정리 |
| slackChannelId | text? | `SLACK_BOT`이면 필수. 봇 토큰은 행에 없다(전역 1개, Secrets Manager `alarmops/central/slack-bot-token`) |
| webhookSecretRef | text? | 쓰지 않는다(Q-DM-09 닫힘, D-66). 제거는 #39 후속 마이그레이션 |
| conditions | jsonb? | 계정·리소스 타입 조건(AAM, notification §10) |
| verifiedAt | timestamptz? | 테스트 발송 성공 |
| enabled | bool | |

- UQ(scopeType, scopeId, kind, slackChannelId) — 조용한 덮어쓰기 금지(4b5b079, 409).
- NULL이 있으면 위 UQ가 겹침을 못 막으므로 MSP 공용 행은 부분 UQ(`kind`, `slackChannelId`) WHERE `customerId IS NULL`(`NotificationChannel_msp_channel_key`)로 막는다.
- MSP 공용 행(`customerId IS NULL`)은 `verifiedAt` 없이 `enabled`일 수 없다: CHECK `NotificationChannel_msp_enabled_verified_chk`(0011). 0011은 걸기 전에 켜진 미확인 MSP 행을 `enabled=false`로 바꾼다.
- MSP 공용 채널(D-46 요약)은 `customerId IS NULL`, `kind=SLACK_BOT` 행이다. 멤버는 전 고객 범위 ADMIN·OPERATOR만(D-66 보충).

### ChannelVerification
| 필드 | 타입 | 비고 |
|---|---|---|
| id, customerId? | | |
| contactId | FK | |
| channel | enum `EMAIL, SMS, SLACK` | |
| tokenHash | text UQ | 24시간 1회용(notification R9-2) |
| sentAt, expiresAt, usedAt | | |
| via | text | `link, code, admin:<name>` |
| note | text? | 수동 확인 메모 |

- 확인 상태가 발송을 막는지는 미결(Q-DM-16, notification 새 구현 5).

### NotificationJob (아웃박스)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | PK | |
| idempotencyKey | text UQ | `{incidentId}:{purpose}:{step}:{repeat}:{channel}:{targetId}` |
| customerId | text? | |
| incidentId | FK | |
| purpose | enum `INITIAL, ESCALATION, RENOTIFY, RESOLVED, DIGEST, REMEDIATION_APPROVAL` | |
| channel | enum `SLACK_BOT, SLACK_WEBHOOK, SLACK_DM, EMAIL, SMS, VOICE` | |
| targetRef | text | 채널 id 또는 contactId |
| groupKey | text? | Slack 다이제스트 키 `service:{id}`(notification R2-1) |
| status | enum `QUEUED, SENDING, SENT, FAILED, SKIPPED` | |
| attempts | int | 최대 5, 간격 30s/1m/2m/5m/10m(R1-2) |
| nextAttemptAt | timestamptz | 선점 시 미리 기록 |
| lastError | text? | |
| payload | jsonb | |
| stepIndex | int | 어느 단계의 호출인지(0부터). 단계 전체 실패 판정, Undo 복원 범위 |
| repeat | int | 몇 번째 반복인지(RENOTIFY는 재알림 번호) |
| contactId | text? FK Contact | 사람에게 가는 잡의 수신자(채널 잡은 null). 발송 직전 고객 일치·확인 여부 재확인 |
| contactName | text? | 열릴 때의 이름(기록 표시용) |
| claimSeq | int default 0 | 선점 토큰. 선점마다 +1, `beginSend`·`release`·`complete`는 `WHERE status='SENDING' AND claimSeq=?`로만 쓴다(겹친 틱의 중복 발송 방지) |
| dueAt | timestamptz | 원래 만기(정렬 기준). 선점·반환은 건드리지 않고, 실제 재시도·Undo·점검 창 미룸만 옮긴다. `nextAttemptAt`은 임대 시각으로만 쓴다 |
| providerMessageId | text? | 성공한 발송의 업체 ID(여러 Slack 채널이면 쉼표로 이음). 내부만 |
| createdAt | timestamptz | 잡이 큐에 들어간 시각(선점 순서의 세 번째 기준) |
| seq | serial | 넣은 순서. `dueAt`·`createdAt`이 같은 잡의 마지막 정렬 기준(메모리 저장소의 삽입 순서와 같다) |

- IX(status, nextAttemptAt), IX(incidentId, stepIndex, repeat) — 단계 전체 실패 판정·Undo 복원. 부분 IX(channel, nextAttemptAt) where status in (`QUEUED`, `SENDING`) — 레인별 선점(`NotificationJob_due_idx`). CHECK(attempts ≥ 0, claimSeq ≥ 0). 선점·만기·재시도 시각은 DB 시각(`now()`)으로 계산한다(실행기 시계 금지).
- 선점 SQL(`packages/store-sql` `claimDueJobs`): 만기 잡에 `ROW_NUMBER() OVER (PARTITION BY customerId ORDER BY sev1 DESC, 시도 여부, dueAt, createdAt, seq)`로 고객별 순번을 매기고 `ORDER BY 순번, sev1 DESC, 시도 여부, dueAt, createdAt`으로 줄을 세운 뒤(선점 수의 20%는 SEV-1이 아닌 가장 오래된 잡 몫), 고른 행을 `FOR UPDATE SKIP LOCKED`로 잠그고 만기 조건을 다시 확인해 `SENDING`, `claimSeq + 1`, `nextAttemptAt = now() + 60초`로 바꾼다. 동시에 도는 두 실행기는 같은 잡을 잡지 못한다(한쪽은 그 틱에 적게 잡을 수 있다).
- 업체별 차단기 표(`ProviderBreaker`)는 **두지 않는다**(보안 3차 R-17에서 차단기를 없앰. 업체 상태는 저장하지 않는다 — API-CONTRACT §5 "업체 무응답").

### NotificationLog (추가만)
| 필드 | 비고 |
|---|---|
| id, at, customerId?, incidentId, jobId | |
| channel, status(`SENT, FAILED`) | skipped는 남기지 않음(R1-3) |
| targetSummary | "1순위 이름 외 n명" |
| escalationStep | |
| providerMessageId | 문자·음성 업체 ID, Slack ts |
| error | 가린 업체 문구. 기본(`STORE_PROVIDER_TEXT=false`, D-39 임시): **발췌 120자**, 내부 ADMIN만 봄. `true`: 300자, 내부 OPERATOR·ADMIN. 원문은 저장하지 않는다. `NotificationJob.lastError`도 같다 |
| attempt | int. 몇 번째 시도의 결과인지 |
| warnings | text[]. 예: `UNVERIFIED_ADDRESS`. 내부만 |
| errorCode | enum `TIMEOUT, INVALID_DESTINATION, RATE_LIMITED, PROVIDER_REJECTED, PROVIDER_ERROR, NOT_CONFIGURED, GAVE_UP`?. API의 `reason` — 모든 사용자가 보는 값 |
| targetKind | enum `STAFF, CUSTOMER_PERSON, CUSTOMER_CHANNEL, MSP_CHANNEL`. 포털에서 직원을 `MSP on-call`로, 채널을 `Slack channel`로 바꾸는 근거(D-36) |
| contactId | text? FK Contact. 사람 대상일 때만. 포털 응답에는 나가지 않음 |
| seq | serial. 넣은 순서 — `GET /incidents/{id}/notifications`의 목록 순서와 커서 기준 |

- IX(incidentId, at), IX(incidentId, seq). 고객 포털 "통지가 실제로 나갔는지"(P3-2)의 원천.

### SlackMessage (스레드 매핑)
| 필드 | 비고 |
|---|---|
| id, customerId?, incidentId | |
| alertId? | 다이제스트 행이면 null |
| channelId, ts | UQ(channelId, ts) |
| threadTs | 다이제스트 부모. 인시던트 알림이면 그 인시던트 첫 메시지의 ts(인시던트당 스레드 1개, D-65 접점 2) |
| idempotencyKey | text? UQ. 이 메시지를 보낸 잡의 `NotificationJob.idempotencyKey`. Slack에 서버 멱등이 없어 어댑터가 보내기 전에 이 키로 찾고, 있으면 다시 보내지 않고 그 ts를 돌려준다(#39) |
| kind | `INCIDENT, DIGEST, DM, REMEDIATION` |
| text, blocks(jsonb) | 원문 보존(notification R4-5) |
| firingEpochAt | 이 메시지가 속한 발화. "이번 발화" = 마지막 FIRING − 5초 이후(R5-2) |
| createdAt | |

- IX(incidentId, createdAt). 다이제스트에도 좌표를 남겨 상태 동기화한다(notification 새 구현 3).

## 7. 감사 · 운영

### IdempotencyKey (API 멱등 저장소, API-CONTRACT §2 "멱등")
스키마·`0001_init`에 반영됨. SQL 구현은 `packages/store-sql`(`SqlApiStore.putIdempotent`), 메모리 구현은 `MemoryApiStore.idempotent`.
| 필드 | 타입 | 비고 |
|---|---|---|
| key | text PK | 요청 헤더 값이 아니라 **사용자 + 범위·역할 + 헤더 값**으로 만든 저장 키 |
| ownerUserId | text | **소유자 = 요청한 로그인 사용자(`AuthContext.userId`)**. 사용자당 살아 있는 항목 200개 상한의 기준이며, 넘으면 그 사용자의 가장 오래된 것부터 지운다(다른 사용자 것은 건드리지 않는다). preview 요청은 저장하지 않는다 |
| fingerprint | text | 메서드 + 경로 + `If-Match` + 본문 해시. 다르면 422 `IDEMPOTENCY_KEY_REUSED` |
| response | **json**(jsonb 아님) | 첫 응답(상태·헤더·본문), 최대 약 24KB. jsonb는 키 순서를 바꾸므로 재생 응답이 첫 응답과 바이트가 달라진다 — `json`으로 쓴 그대로 둔다. **`undoToken`은 저장하지 않는다**(SQL 보안 검토 R-7: 본문에서 빼고 저장 — `UndoRecord`가 해시만 두는 것과 같은 이유). **연락처 값(전화·이메일·Slack id)이 든 응답은 이 표에 들어오면 안 된다**: 그런 라우트는 `replayable: false`로 등록한다(API-CONTRACT §2 "멱등") |
| expiresAt | timestamptz | 24시간. IX(ownerUserId, expiresAt), IX(expiresAt) — 뒤의 것은 틱의 전역 만료 청소용 |
| createdAt | timestamptz | |
| seq | serial | 넣은 순서. 상한을 넘으면 `seq`가 작은 것부터 지운다. IX(ownerUserId, seq) |

- 상한 처리(만료 삭제 → 초과분 삭제 → 삽입)는 한 트랜잭션으로 한다. 같은 사용자의 동시 요청은 `pg_advisory_xact_lock(hashtext('idem:' || ownerUserId))`로 줄 세운다. 만료 판정은 DB 시각.
- **만료 행 청소는 틱이 한다**(R-7): `purgeExpired`가 매 틱 끝에 모든 사용자의 만료된 `IdempotencyKey`, 만료 후 하루 지난 `UndoRecord`, 이틀 지난 `TickClaim`을 지운다(표마다 한 번에 최대 5,000행, DB 시각 기준). 다시 쓰지 않는 사용자의 행도 24시간 + 1분 안에 사라진다. 사용자가 다음에 쓸 때 자기 만료 행을 지우는 것은 그대로 둔다.

### UndoRecord (Ack·일괄 처리의 Undo 토큰, API-CONTRACT §8.1)
| 필드 | 타입 | 비고 |
|---|---|---|
| token | text PK | 토큰 자체가 아니라 **SHA-256**. 토큰은 응답으로만 나간다 |
| userId | text | 누른 사람. 다른 사람이 쓰면 404이고 행은 남는다 |
| action | text | `ack` / `resolve` |
| expiresAt | timestamptz | 5분. IX(expiresAt). 하루 지난 행은 다음 저장 때 지운다 |
| items | jsonb | `[{ id, versionAfter, prev{status, acknowledgedAt, acknowledgedBy, mttaSec} }]` |
| createdAt | timestamptz | |

- 1회용: `DELETE … RETURNING`으로 꺼낸다(두 요청이 같이 가져갈 수 없다).

### PagingConfigTombstone (지운 호출 순서의 마지막 버전, 보안 N-3)
| 필드 | 타입 | 비고 |
|---|---|---|
| scopeType, scopeId | PK | 지워진 `PagingConfig`의 범위 |
| customerId | text | |
| lastVersion | int | 다시 만든 행은 `lastVersion + 1`부터 시작한다 — 지우기 전의 `If-Match`가 새 행에 맞을 수 없다 |
| deletedAt | timestamptz | |

### AuditLog (추가만)
| 필드 | 비고 |
|---|---|
| id, at | |
| customerId? | |
| actorType(`USER, CONTACT, SYSTEM, SLACK`), actorId | |
| action | 예 `incident.ack`, `threshold.update`, `remediation.approve`, `integration.rotate_token`, `account.disable`(콘솔, `DELETE /accounts/{id}?disable=true`), `account.bus_allow_added`, `account.bus_allow_removed`, `account.bus_allow_failed`(엔진이 남긴다, actorType `SYSTEM`, 외부 ID 없음) |
| targetType, targetId | |
| before, after | jsonb, 비밀값 제외 |
| requestId, ip, userAgent | |

- IX(customerId, at desc), IX(targetType, targetId).
- 예외: dev DB 데모 데이터(id가 `demo_`로 시작, `db/scripts/demo-data.mjs remove`)만 예외로 지운다 — 12/1 사용자 결정. 실제 기록은 지우지 않는다.
- **보관·삭제 주의(이슈 #25, D-45 구현 메모):** 두 버전은 이 테이블의 **행 수**다 — 고객 상태 버전 = `targetType='CustomerStatus'` 행 수, Responders 버전 = `targetType='Responders'` 행 수(고객별). 보관 기간 삭제가 이 행들을 지우면 버전이 줄어 이전 `If-Match`가 다시 맞을 수 있다. **`targetType IN ('CustomerStatus','Responders')`인 행은 보관 삭제 대상에서 뺀다**(또는 삭제 전에 버전을 컬럼으로 옮긴다). 지금은 컬럼을 두지 않았다.

### ContactRevealLog (연락처 열람 기록, 추가만, D-35)
| 필드 | 타입 | 비고 |
|---|---|---|
| id | text PK | API 응답의 `auditId` |
| at | timestamptz | 언제 |
| actorUserId | FK User | 누가 |
| actorRole | text | 열람 시점의 콘솔 역할(나중에 역할이 바뀌어도 남는다) |
| contactId | text | 누구의 연락처. FK를 걸지 않는다(연락처가 지워져도 기록은 남는다) |
| contactName | text | 열람 시점 이름 사본 |
| customerId | text? | 어느 고객. CUSTOMER 연락처는 그 고객, INTERNAL 연락처는 열람 근거가 된 고객(없으면 null). FK 없음 |
| channel | enum `PHONE, EMAIL, SLACK` | |
| mode | enum `NORMAL, EMERGENCY` | NORMAL = 그 고객의 Responder(또는 포털 사용자), EMERGENCY = Responder가 아닌 ADMIN |
| reason | text? | EMERGENCY면 필수(CHECK `mode <> 'EMERGENCY' OR length(btrim(reason)) > 0`), 500자 이하. NORMAL은 선택 |
| notifiedContactIds | text[] | EMERGENCY: 알림 대상으로 기록한 주 Responder(없으면 다른 ADMIN). 미발송(#39). NORMAL은 빈 배열 |
| requestId, ip, userAgent | | |

- **연락처 값(전화번호·이메일)은 저장하지 않는다.** 가린 값도 저장하지 않는다.
- INSERT만. 열람 응답과 같은 트랜잭션에서 쓰고, 실패하면 값을 주지 않는다. EMERGENCY면 알림 대상을 `notifiedContactIds`에 기록만 하고 NotificationJob에는 넣지 않는다(발송은 #39, API-CONTRACT §8.4).
- AuditLog에도 한 줄(`action: contact.reveal`, targetType `Contact`, `after: { revealLogId, mode }`) — 전체 감사 기록에서 보이게.
- IX(customerId, at desc), IX(mode, at desc) — 검토 보기 `Emergency reveals`, IX(actorUserId, at desc), IX(contactId, at desc).
- "주 Responder"의 정의는 미결(API-CONTRACT Q-API-14). 현재: 고객 단계 PagingConfig 1단계의 첫 대상(로테이션이면 지금 당번).
- 예외: dev DB 데모 데이터(id가 `demo_`로 시작, `db/scripts/demo-data.mjs remove`)만 예외로 지운다 — 12/1 사용자 결정. 실제 기록은 지우지 않는다.

### TickClaim (분 단위 틱 선점, API-CONTRACT §5)
| 필드 | 비고 |
|---|---|
| minute | timestamptz PK. 틱이 맡은 분(`scheduledAt`을 분으로 자른 값). `INSERT … ON CONFLICT DO NOTHING`이 성공한 호출만 그 분을 실행한다 |
| claimedAt | DB 시각 |

- `claimTick(minute, at)`은 호출자 시계 `at`이 DB `now()`와 30초 넘게 다르면 행을 넣지 않고 `CLOCK_SKEW`를 돌려준다(SQL 보안 검토 R-2). 이틀 지난 행은 틱 끝의 `purgeExpired`가 지운다 — 기준은 **`claimedAt`(DB 시각)과 `minute` 둘 다** 이틀 전이어서, 시계가 틀린 호출자가 현재 분의 행을 지우게 만들 수 없다. IX(claimedAt). `TickHeartbeat.lastScheduledAt`은 쓰지 않는다(늦게 온 이전 분도 한 번은 돌아야 하므로 "마지막 분" 하나로는 부족하다).

### TickHeartbeat (D-10)
| 필드 | 비고 |
|---|---|
| name | PK: `escalation`, `notify`, `group`, `reconcile` |
| lastStartedAt, lastFinishedAt | |
| lastStatus | enum `TickStatus`: `OK, ERROR, DEGRADED`. `DEGRADED`는 notify 전용: 오류 없이 돌았지만 만기가 된 SEV-1 호출이 한 번도 시도되지 않은 채 남음(API-CONTRACT §5). 스키마·`0001_init`에 반영됨 |
| lastDurationMs | |
| lastStats | jsonb `{checked, escalated, muted, sent, ...}`(oncall R4-8) |
| consecutiveFailures | int |

- 3분 넘게 `lastFinishedAt`이 묵으면 경보(oncall 새 구현 1). 경보 발송 주체는 틱 밖의 감시자 Lambda다(Q-DM-17 닫힘, D-66 보충, API-CONTRACT §5.2).

### MonitorAlertState (감시자 알림 상태, MSP 전역, D-44·D-66 보충)
| 필드 | 비고 |
|---|---|
| name | text PK. 감시 대상(`notify`, `escalation`, `group`, `reconcile` 등 하트비트 이름, 공휴일 데이터 만료는 `holiday-data`) |
| state | enum `OK, PROBLEM` |
| openedAt | timestamptz?. 이번 문제가 시작된 시각(DB `now()`). 발송 키 `monitor:{name}:{openedAt}:…`(1건)에 들어간다. 같은 실행의 2건 이상 묶음은 `monitor:{kind}:{h}:…`(h는 이름·openedAt으로 만든 해시, #318) |
| lastSentAt | timestamptz?. 마지막 발송 시각. 재알림 선점 `UPDATE … WHERE lastSentAt <= now() - 30분 RETURNING` |

- customerId 없음(전역 표, §0 테넌트 예외). RLS 켬(D-40, `db/scripts/check-rls.mjs`). 쓰는 주체는 `alarmops_monitor`뿐(D-56 보충).
- 선점이 이기고 발송이 실패하면 `WHERE lastSentAt = :prev`로 되돌린다(횟수 상한). 복구 알림과 닫기(`state=OK`)는 한 문장.

### DigestDelivery (10시 요약 발송 기록, MSP 전역, D-46·D-66 보충)
| 필드 | 비고 |
|---|---|
| businessDay | date. KST 업무일 |
| kind | enum `SLACK, EMAIL` |
| targetId | text. `NotificationChannel.id`(Slack) 또는 `Contact.id`(이메일 사본) |
| slackTs | text?. Slack 성공 시 |
| providerMessageId | text?. SES MessageId |
| sentAt | timestamptz? |
| status | enum `CLAIMED, SENT, FAILED` |

- PK(businessDay, kind, targetId). `INSERT … ON CONFLICT DO NOTHING`으로 선점한 호출만 보낸다. 최대 1회: 실패해도 행을 지우지 않는다(사람이 다시 보냄).
- customerId 없음(전역 표, §0 테넌트 예외). RLS 켬(D-40, `db/scripts/check-rls.mjs`). 쓰는 주체는 `alarmops_monitor`뿐.

### CustomerOffboarding (D-43, 0004_inactive_customers)
해지(`TERMINATED`)할 때 하나 만든다. 고객당 하나(UQ customerId).
| 필드 | 타입 | 비고 |
|---|---|---|
| id | text PK | |
| customerId | text UQ | |
| startedByUserId | text | 해지한 ADMIN |
| reason | text | |
| steps | jsonb | `{ PAGING_STOPPED, ALARMS_DELETED, CUSTOMER_STACK_REMOVED, ACCOUNTS_DISABLED, BUS_ALLOWLIST_REMOVED }` → `{ state: DONE\|PENDING\|MANUAL, at?, byUserId?, detail? }`. `ALARMS_DELETED`는 `OFFBOARD_ACCOUNT` 결과로 채움(AlarmWriter 없으면 MANUAL). `BUS_ALLOWLIST_REMOVED`는 엔진이 remove sweep 뒤에 자동 DONE으로 표시(모든 계정에 `busRemovedAt`, `PENDING`은 쓰지 않는다. 처음 MANUAL, 계정 0개면 MANUAL 유지, 이미 DONE이면 건드리지 않음). 실패 표시는 ④ `at` 이후의 `busLastFailedAt`만 센다(add 읽기와 ④ 사이 add 실패 오표시, ④ 전 remove 실패 과소 표시 경합이 있다). ④ `ACCOUNTS_DISABLED`를 사람이 표시하면 그 고객 계정이 모두 `disabled=true`가 된다 |
| startedAt / completedAt | timestamptz | 모든 단계가 DONE이면 completedAt |

### OffboardResidual (D-43, 0004_inactive_customers)
해지 뒤에도 들어온 이벤트. 인시던트를 만들지 않고 집계만 한다. "정리 필요" 알림의 근거.
| 필드 | 타입 | 비고 |
|---|---|---|
| customerId | text | PK(customerId, sourceKey) |
| sourceKey | text | `aws:{accountId}` 또는 `integration:{id}` |
| firstAt / lastAt | timestamptz | |
| count | int | |
| lastNotifiedAt | timestamptz? | 업무 시간 알림은 소스당 하루 한 번 |

### 보관·파기 (D-45, 0005_retention)
- **Customer**: `legalHold`(bool), `legalHoldAt`, `legalHoldByUserId`, `legalHoldReason`. 켜져 있으면(CHECK: 사유·시각·작성자 필수) 보관 작업이 그 고객을 건드리지 않는다.
- **CloudAccount**: `disabled`, `connectionPurgedAt`. 오프보딩 완료 시 `externalId`는 `purged-<id>`, 역할 ARN은 비움, 선택 기능 꺼짐. **행은 지우지 않는다**(TERMINATED 고객의 잔여 이벤트를 D-43 잔여로 세기 위해서다, d43 보안 검토). #338부터 ACTIVE·SUSPENDED 고객의 비활성·삭제된 계정 이벤트는 수집에서 거절하고(IngestRejection `account_disabled`·`account_purged`), TERMINATED 고객의 것은 `OffboardResidual`로 센다.
- **Incident**: `purgedAt`, `pagingOutcome`(DELIVERED/FAILED/NOT_PAGED; CHECK: 둘은 함께 null 또는 함께 값). 30일 뒤 제목은 `[purged]`, `axis`는 `purged:<id>`(병합 대상 아님), `accountIds`·`resourceTypes`·`assignmentSnapshot` 비움, `acknowledgedBy`·`resolvedBy`는 "Responder N"(첫 등장 순서). 발생·확인·해결 시각, 심각도, mtta/mttr, 호출 결과는 5년 유지.
- **RetentionPurgeLog**(고객 FK, 고객 행이 남는 한 유지): `customerId, stage(CONNECTIONS|RETURN_PERIOD|AUDIT_EXPIRY|SLA_EXPIRY|LEGAL_HOLD_SET|LEGAL_HOLD_RELEASED), counts(json 건수만), actor('system' 또는 user id), at`. 삭제·가림이 있었던 단계만 1행(건수 0인 재실행은 쓰지 않음).
- **RetentionClaim**(`day` 'YYYY-MM-DD' KST PK, `finishedAt`): 하루 한 번 실행 선점. 중간에 멈추면(`partial`) 행을 지워 다음 틱이 이어서 하고, 끝나면 `finishedAt`을 쓴다. `finishedAt`이 없고 30분 넘은 선점은 다시 잡을 수 있다(실행이 죽은 경우). 대상 고객 목록은 SLA_EXPIRY가 기록된 고객을 뺀다(SLA_EXPIRY는 지울 게 없어도 처음 한 번 기록해 "끝남" 표시).
- 기준 시각은 모두 `Customer.statusChangedAt`(해지 시각): 30일(`returnDays`), 2년(`auditDays`=730), 5년(`slaDays`=1826). 환경변수 `RETENTION_RETURN_DAYS|AUDIT_DAYS|SLA_DAYS`(정수 ≥1, 순서 return ≤ audit ≤ sla, 아니면 전체 무시).
- **AuditLog/ContactRevealLog**: 30일에 `before/after`의 키 `email|phone|slackUserId|name|contactName` 제거, ContactRevealLog.contactName은 지워진 연락처면 `[purged]`. 2년에 삭제하되 **`targetType` = `CustomerStatus`, `Responders` 행은 삭제하지 않는다**(버전이 그 행 수라서). 키는 **모든 깊이**에서 제거한다(SQL 함수 `retention_mask_json`, 0005). 키 이름으로 찾으므로 `phone` 같은 이름이 아닌 키에 든 값은 못 가린다.
- 포털 사용자(User)는 삭제. 단 ContactRevealLog·BulkChange가 가리키는(FK RESTRICT) 사용자는 이메일 `purged-<id>@invalid.invalid`, 이름 "Removed user", DISABLED로 가린다.
- **Resource·RemediationRequest(R-5)**: 오프보딩 완료 때 RemediationRequest가 없는 Resource는 삭제, 있는 Resource는 이름·ARN·키·태그만 가려 둔다(복합 FK가 cascade라 지우면 승인 이력이 같이 사라진다). RemediationRequest와 남은 Resource는 AUDIT_EXPIRY(2년)에 삭제하고 목록에 따로 센다.
- **기한 판정은 DB 시계(R-2)**: 각 단계 SQL 안에서 `statusChangedAt + make_interval(days) <= now()`(CONNECTIONS는 오프보딩 `completedAt`)를 다시 확인한다. 러너 시계가 빨라도 일찍 지우지 못한다. 각 문장은 Customer 행에 `FOR SHARE`를 걸어 legal hold(`FOR UPDATE`)가 실행 중인 문장 뒤에 순서대로 반영된다(이미 도는 문장은 끝까지 가고 다음 문장부터 멈춤).
- **감사 기록의 만료**: `CustomerLegalHold`·`CustomerExport` 감사 행도 보호 대상이 아니라 2년 뒤 삭제된다(hold 해제 사유는 그때까지만 남는다).
- 삭제 순서(30일 단계): Incident 가명화 → NotificationLog → NotificationJob → SlackMessage → IncidentEvent → Resolution → RawEvent → Alert → AlertGroup → Contact(CUSTOMER) → User → 감사 가림. 모든 문장에 `customerId = ?`와 "TERMINATED이고 hold 아님" 확인이 들어 있다.

## 8. ER 다이어그램 (주요 관계)

```mermaid
erDiagram
    Customer ||--o{ Project : has
    Project ||--o{ Service : has
    Customer ||--o{ CloudAccount : owns
    Service |o--o{ CloudAccount : maps
    Customer ||--o{ IntegrationSource : has
    Customer ||--o{ User : "portal users"
    Customer ||--o{ Contact : "customer contacts"
    Contact ||--o{ ContactScope : "notified for"
    User |o--o| Contact : links
    Customer ||--o{ Responder : has
    Contact ||--o{ Responder : "responds for"
    ResponderTemplate ||--o{ ResponderTemplateMember : has
    ResponderTemplate |o--o{ Responder : source
    Customer ||--o{ Assignment : scopes
    Customer |o--o{ Rotation : "CUSTOMER scope"
    Rotation ||--o{ RotationMember : has
    Rotation ||--o{ Override : has
    Contact ||--o{ Leave : away
    BulkChange ||--o{ Leave : applies
    Customer ||--o{ PagingConfig : "customer/project/service"
    PagingConfig ||--o{ EscalationStep : has
    EscalationStep }o--o| Rotation : "ROTATION target"
    RoutingRule }o--o| PagingConfig : routes

    CloudAccount ||--o{ Resource : contains
    Resource ||--o{ ManagedAlarm : monitored_by
    ManagedAlarm ||--o{ ThresholdChange : journal
    Customer ||--o{ ThresholdDefault : defaults
    CloudAccount ||--o{ AlarmSyncRun : runs
    Customer ||--|| RemediationPolicy : configures
    Resource ||--o{ RemediationRequest : targets

    IntegrationSource ||--o{ RawEvent : receives
    Alert ||--o{ RawEvent : events
    AlertGroup ||--o{ RawEvent : collects
    Resource |o--o{ Alert : about
    Incident ||--o{ IncidentAlert : groups
    Alert ||--o{ IncidentAlert : member
    Incident ||--o{ IncidentEvent : timeline
    Incident }o--o| PagingConfig : uses
    Incident ||--o{ NotificationJob : outbox
    NotificationJob ||--o{ NotificationLog : results
    Incident ||--o{ SlackMessage : threads
    Incident ||--o{ Resolution : resolved_as
    Customer ||--o{ MaintenanceWindow : silences
    Contact ||--o{ ChannelVerification : verifies
    Customer ||--o{ NotificationChannel : routes_to
```

전역 테이블(관계 없음): `MspOrg`, `SeverityMapping`, `SuppressionPolicy`, `TickHeartbeat`, `MonitorAlertState`, `DigestDelivery`, `TickClaim`, `AuditLog`, `ContactRevealLog`(FK는 actorUserId만), `IngestRejection`, `IdempotencyKey`, `UndoRecord`, `PagingConfigTombstone`.

## 9. 미결 목록

DECISIONS.md "아직 정하지 않은 것"과 명세의 제안 중 이 문서가 정하지 않은 것. 정해지면 D-xx로 옮기고 이 표에서 지운다.

| ID | 질문 | 현재 처리 | 출처 |
|---|---|---|---|
| Q-DM-01 | MSP 조직이 하나인가(멀티 MSP 필요?) | 단일 행 `MspOrg` | 범위 |
| Q-DM-02 | 콘솔 역할·범위·토글 체계 | `ConsoleRole` enum 자리만. 이식 후보 VIEWER/OPERATOR/ADMIN | DECISIONS 미정, org-tenant R4 |
| Q-DM-03 | 세션 저장 방식(서명 쿠키 JWT vs DB 세션 테이블) | 미정. DB 세션이면 `Session` 테이블 추가 | D-09 원칙 1 |
| Q-DM-04 | 소스별 지문 규칙 확정 | 임시 규칙 + `fingerprintVersion` | fingerprint 제안 |
| Q-DM-05 | Ack 단위(인시던트 / 알림) | 둘 다 상태 컬럼 보유 | DECISIONS 미정 |
| Q-DM-06 | 억제 정책을 고객사별로 덮어쓸 수 있나 | 전역 한 행 | suppression S-11 |
| Q-DM-07 | 점검 창 범위 축(계정·리소스 타입·알림 단위 포함 여부) | 제안 열거값 | suppression 새 구현 2 |
| Q-DM-08 | 매핑표 실제 값(`critical`→SEV-1 or SEV-2)과 매핑 실패 시 기본 등급(SEV-3 vs SEV-5) | 표 구조만 | D-18, severity 새 구현 2 |
| ~~Q-DM-09~~ | ~~Slack 웹훅 URL·업체 API 키 같은 발송 비밀의 저장 위치~~ | **닫힘(12/3, 사용자 결정): D-66 보충.** Webhook 안 씀. Slack 봇 토큰 1개를 AWS Secrets Manager `alarmops/central/slack-bot-token`에, SES는 IAM(키 없음). DB에는 비밀을 두지 않는다. 문자 업체 키는 업체가 정해질 때(#10) | D-66, 12/3 |
| Q-DM-10 | RawEvent·해소 인시던트 보관 기간(AAM 인시던트 90일) | 미정 | grouping I-8 |
| Q-DM-11 | 디스크 경로별 지표에 MSP·고객사 기본값 층 적용 여부 | 미정 | alarm-rules §5 |
| Q-DM-12 | 콘솔 리소스별 값을 알람 안에 저장하는 형식(알람 태그 vs 설명 JSON) | DB 사본만 정의 | alarm-sync 새 구현 7 |
| Q-DM-13 | 자동 조치 승인 요청 만료 시간, 승인 역할 | 컬럼만 | D-15 |
| Q-DM-14 | 주 단위 순환 교대 필요 여부 | 요일·시각 시프트만 | oncall R2 |
| Q-DM-15 | 뮤트 종료 직후 밀린 에스컬레이션 단계 즉시 발송 여부 | 미정 | oncall R4-6 |
| Q-DM-16 | 확인 안 된 연락 채널로 문자·음성 발송을 막을지 | 미정(AH는 막지 않음) | notification R9-3 |
| ~~Q-DM-17~~ | ~~heartbeat 정체 경보를 누가 보내나(틱이 죽었을 때)~~ | **닫힘(12/3, 사용자 결정): D-66 보충.** 중앙 Lambda + EventBridge 규칙 `rate(1 minute)`이 `TickHeartbeat`를 읽어 Slack·이메일로 알린다. 감시자 자체 오류는 CloudWatch 경보 → SNS | D-44, 12/3 |
| Q-DM-18 | 그룹 키에 서비스를 넣을지 | 넣지 않음(G-1 그대로) | grouping 새 구현 5 |
| Q-DM-19 | 미관리(고객 자체) CloudWatch 알람을 Alert로 받을지와 그 등급 | 받음(F-2), 등급은 Q-DM-08에 종속 | severity 새 구현 2 |
| ~~Q-DM-20~~ | ~~`ACTIVE`가 아닌 고객(D-42)의 수집·호출~~ | **닫힘(11/13, 사용자 결정): D-43.** 정지 = 기록만, 호출 없음(MSP 포함), 업무 시간 요약. 해지 = 오프보딩(알람 삭제·연결 해제), 이후 이벤트는 "정리 필요" 알림 | D-43, 11/13 |
| ~~Q-DM-21~~ | ~~해지 고객 데이터 보관 기간~~ | **닫힘(11/13): D-45.** 즉시 / 30일 / 5년(가명 SLA 요약) / 2년(감사), 파기 기록, legal hold | D-45, 11/13 |
| ~~Q-DM-22~~ | ~~업무 시간과 채널~~ | **닫힘(11/13): D-46.** 평일 09–18 KST(공휴일 제외), 매일 10:00 MSP 공용 Slack 1건 + 콘솔 배지 | D-46, 11/13 |
