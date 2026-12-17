# People (구 On-call › People + 고객 사람)

| 항목 | 내용 |
|---|---|
| 경로 | `/people` (메뉴), 필터 `?customer=&project=&service=` · `?mine=1`. 사람 패널: 고객 사람 `/c/<customer>/people/<slug>`, 직원 `/people/<slug>`. 일괄 `/people?b=leave\|add` |
| 목적 | 직원과 고객 사람을 표 하나로(D-29 개정). 범위를 고르면 그 범위에서 호출·알림 받는 사람. 직원 한 명 기준으로: 담당 고객, 지금 어디 당번인지, 다음 당번, 채널 확인 상태. 30+ 고객에서 사람 단위 일괄 작업(D-31 개정). 구 Contacts(직원) 화면을 대체 |
| 페르소나 | 준호(P2-2, P2-4), 하은 |


## 셸·범위 (D-33, `shell-scope.md`)
| 항목 | 내용 |
|---|---|
| 트리 필터 | 적용. 필터가 없으면 전 직원 + 전 고객 사람. 고객·프로젝트·서비스를 고르면 **그 범위에서 호출되거나 알림 받는 사람 전부**(직원 포함). 상위에서 물려받은 사람은 `from Mirae Pay`. 호출 순서 패널의 `Paged · Also notified`와 같은 계산 |
| 사람 패널 | **읽기 먼저**: 역할, Belongs to(고객 사람은 그 고객에만), Notified for, Paging 설명, Contact(가린 값), 채널 칩. 버튼 `Edit <이름> for <고객>` → 편집 → `Save <이름> for <고객>`: 바로 적용 + `Undo` |
| 직원 패널 | 읽기만: "Belongs to the MSP, not one customer", Responder for · n(고객 목록 → 그 고객의 호출 순서 패널) |
| 연락처 열람 (D-35) | 가린 값이 기본. `Show number`(이메일은 `Show email`, Slack은 `Show Slack handle`)는 그 고객의 Responder에게만 보이고, 누르면 값 + "logged". Responder가 아닌 MSP ADMIN에게는 `Show number (emergency)…` → 사유 입력(필수) → 값 + "Emergency reveal · logged for review · no alert is sent"(알림 발송은 #39 전까지 없음). 값은 30초 뒤 다시 가려진다. 그 밖의 직원은 버튼 없음. POST `/contacts/{id}/reveal` `{channel, reason?}`, 사유 없으면 422 `EMERGENCY_REASON_REQUIRED`. 세부: `shell-scope.md` §4 |
| `Add person` | 범위 먼저: 1 고객 → 2 범위(고객 전체 / 프로젝트 / 서비스) → 3 내용(이름 필수). 버튼 `Add person to <전체 경로>` |
| 일괄 작업 | Leave & replace, Add to customers는 여러 고객에 닿는다 → 영향 미리보기 → 확인 → 감사 기록(D-33 ⑧과 같은 틀). 트리 필터와 무관하게 전 고객 대상 |
| 열 우선순위 | Person, 경로, Channels needing action은 끝까지. Role·Contact → Kind 순으로 숨김, 500px 미만 카드 |

## 구성
| 영역 | 내용 |
|---|---|
| 사람 표 (하나) | Person(휴가 중이면 "leave Nov 20–24") · **Kind**(Staff / Customer) · Role · `고객 › 프로젝트 › 서비스`(Notified for; 직원은 담당 고객 수) · 호출·알림 이유(`Paged · step 2 at 10 min · from Mirae Pay`) · Contact(가린 값) · Channels needing action. 필터가 없으면 직원 행에 On shift now · Next shift. 검색. "Channels needing action" → Needs action |
| 사람 상세 | On shift now(paged first for N customers), Upcoming shifts 3주(대체 표시), Customers covered · how(템플릿 경유 / 직접 추가 / 로테이션 멤버 / 단계에 이름) + 고객 배지 |
| Leave & replace… | 누가 · 기간 · 대체자 → 미리보기: 요약(고객 수, 이름이 지정된 단계, "everyone" 단계, 로테이션 시프트), 로테이션별 시프트, 고객별 변경 목록("step 2: call Junho → Minjae", "everyone — Junho left out, Minjae already a responder"). Apply → 모든 고객·로테이션에 기간 한정 적용, 감사 기록, 대체자에게 Slack 목록 |
| Add to customers… | 직원 선택, 고객 체크(이미 Responders면 비활성, "Select customers using Infra core"), 고객별 효과("Joins Responders → paged in everyone at 12 min"). 로테이션·지정 단계는 바꾸지 않음 |
| Bulk changes · audit | 누가 언제 어떤 일괄 변경을 몇 고객에 적용했는지 |

## API
GET `/staff?q=` → `{id,name,customerCount,onShift[],nextShift,channels}`; GET `/staff/{id}/coverage`; POST `/staff/{id}/leave/preview` `{from,to,replacementId}` → `{customers[{id,effects[]}], rotations[{id,shifts[]}], totals}`; POST `/staff/{id}/leave` (같은 본문 + `previewHash`, 미리보기 이후 바뀌었으면 409 `PREVIEW_STALE`); DELETE `/leaves/{id}`; POST `/staff/{id}/customers` `{customerIds[]}` (preview 동일 패턴).

## 상태
- 대체자 = 본인이면 Apply 비활성. 영향 0이면 "No step reaches Junho on these dates".

## v4 점검 반영 (2026-11-09)
- Leave & replace: 입력은 첫/마지막 휴가일, 대체는 교대 경계(09:00 인계)로 계산. 예: Fri 20–Tue 24 → Thu 19 09:00 → Wed 25 09:00. 넘겨받는 교대를 정확한 시각으로 나열, 주간 로테이션은 부분 구간과 복귀 시각 표시.
- 경고: everyone 인원 축소(N → N-1, 대체자가 이미 Responder), 단계가 유일한 호출 가능자를 잃음(대체자에게 해당 채널 미검증 또는 everyone에 검증 채널 0).
- 직원 상세의 Customers covered 목록은 스크롤 없이 전부 표시("12 listed"), 헤더 수와 일치.

## 직원 행 Edit… · Mark Slack verified… (#306)
사람 패널(`Edit <이름> for <고객>` → Save + Undo)이 생기기 전의 임시 진입점이다. PATCH `/contacts/{id}`·POST `/contacts/{id}/verify`만 쓴다(API-CONTRACT 8.4 구현 메모 #62). 서버 API는 바뀌지 않는다.
- 전 고객 범위 ADMIN만 본다(GET `/users`가 403이면 숨김). OPERATOR·VIEWER·범위가 좁은 ADMIN에게는 버튼이 없다.
- 직원 행마다 `Edit…`(`pp-edit-btn`). Slack이 확인 전(UNVERIFIED·LINK_SENT·EXPIRED)인 행에는 `Mark Slack verified…`(`pp-slack-verify-btn`)도 있다.
- 현재 값은 가린 값만 보인다(Slack은 Set / Not set). 원래 값은 화면·HTML에 없다. 빈칸은 "바꾸지 않음"이고, 지우기는 칸마다 Remove로 따로 한다. 연락 수단이 하나도 안 남으면 보내지 않고 이유를 보인다.
- 저장 전에 입력하는 동안 경고한다: 지금 확인된 채널에 새 값을 넣거나 Remove하면 확인이 풀린다(같은 값은 유지). 새로 넣는 채널은 "starts not verified".
- 오류 위치: Slack id 중복(409)은 Slack 칸 옆, 형식 오류는 그 칸 옆, 권한·나머지는 대화상자 안. 실패하면 입력을 그대로 둔다.
- Undo는 없다. 값을 되돌려도 풀린 확인은 돌아오지 않기 때문이다. 되돌리려면 다시 Edit하고 다시 확인한다.

## 직원 행 Find in Slack… · EMAIL_LOOKUP 표시 (#398)
백엔드의 직원 Slack 자동 연결(API-CONTRACT "직원 Slack 자동 연결", `POST /staff/{id}/slack-lookup`, #332·#399)을 People에 연결한다. 서버 API·계약은 바뀌지 않는다.
- **노출 조건(`canFindInSlack`)**: 전 고객 범위 ADMIN(GET `/me` `mspWide` true, 그리고 GET `/users`가 답함) + 그 행의 Slack이 NOT_SET + E-mail이 VERIFIED. 그 외 행·OPERATOR·VIEWER에게는 버튼이 없다. 범위가 좁은 ADMIN에게는 버튼 대신 기존 `MSP_WIDE_NARROWED` 문구가 페이지에 있다.
- **버튼** `Find in Slack…`(`pp-slack-find-btn`, 44px). 누르면 확인 대화상자가 먼저 열린다: "회사 이메일로 Slack에서 이 사람을 찾고, 찾으면 Slack DM 1통을 보낸 뒤, DM이 가면 Slack을 연결·확인 처리하고 감사 기록에 남긴다." 확인 전에는 아무것도 보내지 않는다. 확인 단추는 처리 중 비활성(중복 클릭 방지).
- **표시** `✓ Slack found by e-mail`(`pp-slack-verified-lookup`): Slack이 VERIFIED이고 via가 `EMAIL_LOOKUP`일 때만(admin:*·code·null은 아님). 글자가 있으므로 색·모양만으로 말하지 않는다. via는 ADMIN 경로(GET `/contacts`)에만 있다.
- **성공(LINKED)**: 대화상자를 닫고 토스트 "Slack of {name} is linked and verified (found by e-mail). Recorded in the audit log." 뒤 목록을 다시 읽는다.
- **실패는 대화상자 안**(`pp-slack-find-result`, role alert)에 문구로 보이고 대화상자는 닫지 않는다. 이유 코드 문구(`slackLookupText`):

| reason | 문구의 뜻 |
|---|---|
| users_not_found | Slack에 이 이메일의 사용자가 없다. 바뀐 것 없음 |
| missing_scope | Slack 앱에 `users:read.email` 권한이 없다. 앱 관리자가 범위를 추가하고 재설치해야 한다. 바뀐 것 없음 |
| not_configured | Slack 또는 회사 도메인 설정이 없다. 바뀐 것 없음 |
| not_eligible | 확인된 회사 이메일이 없거나, 이미 Slack id가 있거나, 정회원 Slack 계정이 아니다(게스트·외부·봇·비활성). 바뀐 것 없음 |
| already_linked | 그 Slack 계정은 다른 사람에게 연결돼 있다. 바뀐 것 없음 |
| rate_limited | Slack이 요청을 제한 중이다. 몇 분 뒤에 |
| slack_error | Slack 응답 이상. 바뀐 것 없음 |
| dm_failed | 찾았지만 DM이 가지 않아 연결하지 않았다 |
| timeout | Slack이 제때 답하지 않았다. DM 1통이 이미 갔을 수 있다. 연결은 저장되지 않았다. 1분 뒤 다시 |
| 그 밖의 코드 | 일반 문구. 코드는 `/^[a-z_]{1,40}$/`일 때만 보인다 |

- **HTTP 오류**: 429 RATE_LIMITED는 "1분 안에 시도했다, N초 뒤"; 503 NOT_CONFIGURED는 설정 없음, 바뀐 것 없음; 403 FORBIDDEN·ROLE_REQUIRED는 `MSP_WIDE_FORBIDDEN`; 404는 기존 오류 문구.
- **DM 중복 경고**: `timeout`과 503 `BUSY`는 DM이 이미 나갔을 수 있다("Nothing was changed"라고 쓰지 않는다). 연결은 저장되지 않았다. 콘솔은 BUSY를 자동 재시도하지 않는다(재시도하면 DM이 한 통 더 간다). 쿨다운 60초, BUSY는 감사가 롤백돼 쿨다운에 걸리지 않는다.
- **느림**: 요청은 Slack 응답을 기다려 몇 초 걸릴 수 있다. 처리 중에는 확인 단추가 "Working…"이다.
- **되돌리기**: EMAIL_LOOKUP으로 연결된 행은 Edit…의 Slack Remove로 푼다. `SLACK_BOT_TOKEN_SECRET_ARN` 또는 `SSO_ALLOWED_DOMAINS`를 비우면 Find in Slack은 not_configured, 자동 연결은 건너뛴다(fail-closed).
- **자동 연결**: 첫 Google 로그인(`bound`)이 끝난 뒤 응답과 별개로(`after`) 서버가 같은 시도를 한 번 한다. 화면에 나타나지 않고 감사·로그에만 남는다.
