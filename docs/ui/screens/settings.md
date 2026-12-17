# Settings

| 항목 | 내용 |
|---|---|
| 경로 | `/settings/*` (ADMIN) |
| 목적 | MSP 전역 기본값과 표 하나짜리 규칙 관리 |
| 페르소나 | 준호(ADMIN), 민재(읽기) |


## 셸·범위 (D-33, `shell-scope.md`)
- **MSP 전체에 닿는 변경은 이 화면에만 있다**(D-33 ⑧). 다른 화면의 패널에서는 MSP 값을 고칠 수 없고 "Settings →" 링크만 있다.
- 트리 필터를 쓰지 않는다(전 고객 대상). 진입은 오른쪽 위 `Settings`.
- 틀: 값 편집 → 같은 화면 미리보기(영향 고객 `12 of 14 customers`, 제외 고객과 이유) → 확인창 1회 → 감사 기록. 고객 수 표기는 "all 14 customers"(전체)와 "12 of 14 customers"(영향)로 통일. Undo 없음.
- 저장 안 한 편집에서 나가면 같은 가드 창(첫 버튼 `Review and apply…`).
- 주소 `/settings/msp-defaults`, `/settings/severity-mapping`, `/settings/suppression`, `/settings/integrations`, `/settings/users`, `/settings/audit-log`.

## 탭
| 탭 | 내용 | API |
|---|---|---|
| MSP defaults (D-19) | Resource type × metric 표: Code default(읽기) · MSP default(편집) · 고객 덮어쓰기 수 · Off. 같은 화면에 영향 미리보기(`12 of 14 customers`, 제외 고객, 바뀌는 알람, "12 locked by tag") → `Review and apply…` → 확인창 1회 | GET/PUT `/threshold-defaults?level=MSP`, POST `/thresholds/preview` |
| Severity mapping (D-18, D-25) | 표 하나: External value → SEV. 고정 안내 "`sev-1`…`sev-5` are read directly. One table for all sources and customers." `critical` → SEV-2 고정 표시(D-25). 매칭 실패 기본 등급 | GET/PUT `/settings/severity-mapping` |
| Suppression | flapping 창·임계, dedup 창, re-notify 간격 | GET/PUT `/settings/suppression` |
| Integrations | 고객사 횡단 소스 목록 | (미결) |
| Users | 가입 승인, 역할 | GET/PATCH `/users` |
| Audit log | 전체 기록 + 보기 `Emergency reveals`(D-35): ADMIN 비상 연락처 열람 목록 — 누가 · 누구의 연락처 · 고객 · 사유 · 언제 · 알림 대상으로 기록된 주 Responder(열 `Told`; 발송은 #39 전까지 없음). 값 자체는 없다 | GET `/audit-logs`, GET `/contact-reveals?mode=EMERGENCY`. 보기 `Login ↔ staff links`(D-35 ⑤, `?view=links`, 상단 탭 `Contact reveals` / `Login ↔ staff links`): 로그인과 직원의 연결·해제 기록(시각 KST · LINK/UNLINK · 실행자 · 로그인 · 이전·이후 직원), 필터 Action·사람 필터(아래), `Show 50 older`. 전 고객 범위 ADMIN만(그 외 안내 문구), 'recorded'만 말하고 발송·알림은 말하지 않는다(#39 전), 연락처 값 없음 / GET `/user-contact-links`. **기간(두 보기 공통, #229)**: `Period` 선택 `Last 24 hours`(기본)·`Last 7 days`·`Last 30 days`·`Custom`; From·To(KST 날짜)는 Custom일 때만 보이고 활성(그 외엔 hidden+disabled). To의 min=From, From의 max=To. 주소에 `range`가 없고 `from`/`to` 키가 있으면(빈 값 포함) Custom(예전 링크 호환). API에는 `…\.mmmZ` 순간으로 보낸다(프리셋은 지금−기간~지금). From>To면 To 칸 옆에 `To must be on or after From.`만 보이고 표·건수·빈 상태는 그리지 않는다(맞바꾸지 않음; 권한 판정이 먼저). 빈 상태는 기간을 말하고 넓히라고 안내한다(예: `No link changes in the last 24 hours` / `Choose a longer Period to see older changes.`, 열람은 `No emergency reveals in the last 24 hours` / `Choose a longer Period to see older reveals.`). 필터(Customer·Action)가 걸린 빈 결과도 기간을 말한다: `No reveals match in the last 7 days` / `No link changes match these filters from 2026-11-01 to 2026-11-30 (KST)`(Custom은 `from A to B (KST)`) + 다음 행동(`Choose a longer Period, or change or clear the filters, to see more.`); 열람 기록에서 Show가 Emergency only면 `Showing emergency reveals only.`를 덧붙인다. **사람 필터와 이어 보기(#235)**: 열람 기록은 `Who`(`actorUserId`)·`Contact`(`contactId`), 연결 기록은 `Login`(`userId`)·`Staff`(`contactId`)·`By`(`actorUserId`)를 글자로 좁히는 선택 상자(combobox: 이름 부분일치, ↓/↑·Enter·Esc, 최대 100개, 넘으면 `Keep typing to narrow`)로 둔다. 값은 id만 주소에 넣고(`isId`에 안 맞는 값은 보내지 않음) 연락처 값은 어디에도 그리지 않는다. 선택지는 그 역할이 읽을 수 있는 목록만 쓴다: Who·Login·By는 전 고객 ADMIN의 `GET /users`, Contact·Staff는 ADMIN의 직원 연락처(+ Customer 필터를 골랐으면 그 고객의 사람, 잘리면 `Showing part of the list`). OPERATOR·VIEWER는 상자를 보지 못한다. 한 목록이 실패하면 그 상자만 숨기고 표·다른 필터는 그대로다. 표의 이름(Who·Contact, By·Login·Staff before/after)은 그 id로 거르는 링크이며 모든 역할에서 동작하고 기간·다른 필터는 유지, `pages`·`asof`는 버린다. **Customer 선택과 적용된 사람 칩**: 열람 기록의 Customer 상자는 바꾸는 즉시 폼 전체를 제출해(Apply와 같은 주소 규칙, 적용 안 된 다른 입력도 함께) Contact 후보가 그 고객 사람으로 바로 갱신된다. 키보드로 옵션을 훑는 동안(브라우저는 닫힌 select에서 화살표마다 change를 낸다)은 제출하지 않고 Enter 또는 상자를 떠날 때 한 번 제출한다(WCAG 3.2.2). Contact 상자 아래 힌트(`aria-describedby`): Customer 없음 `Staff only. Pick a Customer to search its people.` / 있음 `Staff and {고객 이름} people.`. 주소에 사람 필터(`actorUserId`·`contactId`·`userId`)가 있으면 두 보기 모두 필터 줄 아래에 `Who: Haeun Kim ×`·`Contact:`·`Login:`·`Staff:`·`By:` 칩을 보인다(상자가 있는 역할에도 같은 칩). 이름은 이미 읽은 표 행·선택 목록에서 찾고 모르면 `(selected person)`(id는 그리지 않음). ×는 그 키만 뺀 주소로 가는 링크(이름 포함 접근 이름 `Remove filter Who: Haeun Kim`, 44px). **Show 50 older**: 주소의 `pages`(1~4, 50건씩, 최대 200건)만큼 서버가 처음부터 이어 읽어 표 아래에 이어 붙인다(`rr-more`/`ul-more`). 프리셋 기간은 `pages`≥2일 때 `asof`로 지금을 고정해 새로고침·공유해도 같은 행이 나온다. 4쪽인데 더 있으면 버튼 대신 `Showing the newest 200 reveals. To see older ones, narrow the Period or the filters.`(연결 기록은 `changes`). 건수 줄은 `Showing {n} reveals in the last 7 days · {가장 오래된 시각 KST} – {가장 최근 시각 KST}, newest first.`(`on this page` 없음). 2쪽 이후가 실패하면 읽은 행을 두고 `Could not load all of the older rows. Showing {n}. Try again.`와 `Try again` 링크. 예전 `cursor` 링크는 cursor를 보내지 않고 최신 1쪽부터 보인다. `Older reveals`/`Older links`/`Newest`는 없다. 탭을 옮기면 기간(range, Custom이면 from/to)만 유지하고 사람 필터·pages·asof·cursor·다른 필터는 버린다(같은 이름이라도 탭마다 뜻이 다르다) |

### Users › Create and link (#398)
`Create and link`(POST `/users/{id}/staff-contact`)가 `emailVerified: true`로 성공하면 알림 문구에 "확인된 회사 이메일이면 Slack DM 1통이 가서 Slack이 자동 연결될 수 있다(몇 초 걸릴 수 있음)"를 덧붙인다(API 안의 자동 연결 ①, 요청이 최대 3초 늦는다). 이메일이 미확인이면 시도가 없어 문구를 바꾸지 않는다. Add user + staffContact도 미확인이라 그대로다. 결과는 People에서 `✓ Slack found by e-mail`로 보인다.

## 상태
| 상태 | 표시 |
|---|---|
| 검증 | 범위 밖 값 400 → 필드 문구 |
| 충돌 | 409 VERSION_CONFLICT → Reload |

## 미결
- 매핑 실패 기본 등급 SEV-3 vs SEV-5 (Q-DM-08 잔여)
- 억제 정책 고객사별 덮어쓰기(Q-DM-06)
- 역할 체계(Q-DM-02) — Users 탭 구성
