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
| Audit log | 전체 기록 + 보기 `Emergency reveals`(D-35): ADMIN 비상 연락처 열람 목록 — 누가 · 누구의 연락처 · 고객 · 사유 · 언제 · 알림 대상으로 기록된 주 Responder(열 `Told`; 발송은 #39 전까지 없음). 값 자체는 없다 | GET `/audit-logs`, GET `/contact-reveals?mode=EMERGENCY`. 보기 `Login ↔ staff links`(D-35 ⑤, `?view=links`, 상단 탭 `Contact reveals` / `Login ↔ staff links`): 로그인과 직원의 연결·해제 기록(시각 KST · LINK/UNLINK · 실행자 · 로그인 · 이전·이후 직원), 필터 Action, `Older links`. 전 고객 범위 ADMIN만(그 외 안내 문구), 'recorded'만 말하고 발송·알림은 말하지 않는다(#39 전), 연락처 값 없음 / GET `/user-contact-links`. **기간(두 보기 공통, #229)**: `Period` 선택 `Last 24 hours`(기본)·`Last 7 days`·`Last 30 days`·`Custom`; From·To(KST 날짜)는 Custom일 때만 보이고 활성(그 외엔 hidden+disabled). To의 min=From, From의 max=To. 주소에 `range`가 없고 `from`/`to` 키가 있으면(빈 값 포함) Custom(예전 링크 호환). API에는 `…\.mmmZ` 순간으로 보낸다(프리셋은 지금−기간~지금). From>To면 To 칸 옆에 `To must be on or after From.`만 보이고 표·건수·빈 상태는 그리지 않는다(맞바꾸지 않음; 권한 판정이 먼저). 빈 상태는 기간을 말하고 넓히라고 안내한다(예: `No link changes in the last 24 hours` / `Choose a longer Period to see older changes.`, 열람은 `No emergency reveals in the last 24 hours` / `Choose a longer Period to see older reveals.`). 필터(Customer·Action)가 걸린 빈 결과도 기간을 말한다: `No reveals match in the last 7 days` / `No link changes match these filters from 2026-11-01 to 2026-11-30 (KST)`(Custom은 `from A to B (KST)`) + 다음 행동(`Choose a longer Period, or change or clear the filters, to see more.`); 열람 기록에서 Show가 Emergency only면 `Showing emergency reveals only.`를 덧붙인다. `Older reveals`/`Older links`는 range·`asof`(1쪽의 지금)를 유지해 창이 밀리지 않는다. 탭을 옮겨도 기간(range, Custom이면 from/to)은 유지하고 필터·cursor는 버린다 |

## 상태
| 상태 | 표시 |
|---|---|
| 검증 | 범위 밖 값 400 → 필드 문구 |
| 충돌 | 409 VERSION_CONFLICT → Reload |

## 미결
- 매핑 실패 기본 등급 SEV-3 vs SEV-5 (Q-DM-08 잔여)
- 억제 정책 고객사별 덮어쓰기(Q-DM-06)
- 역할 체계(Q-DM-02) — Users 탭 구성
