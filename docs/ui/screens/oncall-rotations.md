# Call order › Rotations

| 항목 | 내용 |
|---|---|
| 경로 | `/call-order/rotations?r=` |
| 목적 | **공용 MSP 로테이션**(예: MSP night desk, Data desk)을 관리. 여러 고객의 단계가 "on shift in <로테이션>"으로 참조한다 (D-31 개정) |
| 페르소나 | 하은(교대·대체), 준호 |


## 셸·범위 (D-33, `shell-scope.md`)
- 트리 필터: 공용 MSP 로테이션은 MSP 것이라 필터를 타지 않는다. 트리에서 고객을 골라 두었으면 "Used by"에서 그 고객을 강조하고 Customer rotations 표를 그 고객으로 좁힌다.
- 읽기 먼저: 순서·다음 시프트·Used by는 읽기 전용으로 보이고 `Edit members & order`를 눌러야 편집된다.
- 여러 고객에 닿는 변경: 저장 전 영향 고객 목록 + 다음 교대 before → after → 확인창 1회 → 감사 기록. 버튼 `Save rotation for N customers`.
- 새 셸 시안은 아직 없다(`mockups/index.html`의 화면 내용이 기준).

## 구성
| 영역 | 내용 |
|---|---|
| 로테이션 선택 | 공용 로테이션 세그먼트 + "New shared rotation" |
| 순서 | 1 = 지금 당번(until …), 2 = 다음 교대. 순서 하나만(D-28 유지) |
| 다음 시프트 | 일 단위(09:00 → 09:00) 8행 또는 주 단위 4행. 휴가 대체는 "for Junho (leave)", 수락된 부분 대체·대기 요청 표시, 행마다 Swap |
| Used by | 이 로테이션을 단계에서 참조하는 고객(단계 번호 또는 "project or service override"). 멤버·순서 변경은 이 고객 모두에 적용됨을 안내 |
| Customer rotations | 고객 전용 로테이션 표(이름, 고객, 멤버 — 고객 사람 배지, 지금 당번). 편집은 그 고객의 호출 순서 패널(트리에서 고객을 고른다) |
| Cover or swap | 상대 수락 후 반영(D-28 유지). 여러 날·모든 고객은 People › Leave & replace로 안내 |

## API
GET/POST `/rotations?scope=MSP|CUSTOMER&customerId=`, POST `/rotations/{id}/preview`, PATCH `/rotations/{id}` (name, members[] 순서, handover. **cadence는 만든 뒤 바뀌지 않는다**: 바꾸려면 새 로테이션), DELETE `/rotations/{id}`, GET `/rotations/{id}/shifts?from=&to=`, GET `/rotations/{id}/usage` → 참조 고객·단계, POST `/rotations/{id}/overrides` (COVER/SWAP, PENDING→ACCEPTED).
미리보기 `rows`는 옛·새 시간표 경계의 합집합이라 인계 시각이 바뀌면 8행/4행을 넘을 수 있다(같은 멤버 집합의 순서만 바꾸면 정확히 8/4행). 화면의 "다음 시프트" 8행/4행은 GET `/rotations/{id}/shifts` 표 얘기다.

## v4 점검 반영 (2026-11-09)
- 샘플: 수락된 부분 대리는 Wed 11(Jiwoo 교대, Junho 18:00–23:00), Haeun의 대기 요청은 Fri 13 전체 교대(Minjae). 행 문구와 PENDING 배너가 같은 내용.
- 내 교대 행(지금 포함)에 "Cover or swap", 남의 행에 "Swap with me". 폼 When이 고른 교대로 바뀜.
- "Edit members & order": 순서 ↑↓, 제거, 추가, 인계 시각. 저장 전 영향 고객 목록 + 다음 교대 before → after. everyone 단계는 바뀌지 않음을 설명. 감사 로그 기록.
- Customer rotations 표는 390px에서 카드, 멤버 배지 줄바꿈(Notify only 멤버 표시).

## 순서 변경 규칙 (v5 점검 P2-3)
- 순서·인원 변경은 다음 교대 시각부터 적용한다. 지금 진행 중인 교대와 대타 요청이 걸린 교대는 바뀌지 않는다.
- 미리 보기에서 그런 교대는 "유지됨"으로 표시하고, 바꾸려면 따로 대타·교환으로 처리하게 안내한다.

## 대타·교환 요청 (D-41 예외 11/27, #185 PR-2)
계약: API-CONTRACT §8.3 `/rotations/{id}/overrides…`. 판정은 `apps/console/src/lib/overrides.ts`(순수 함수), 화면은 `RotationsScreen` › `NextShifts`. 서버가 당사자를 다시 판정하며 그 답이 우선한다.

**누가 당번인가.** 행의 `holders[]`(핀 → 수락된 요청 → 휴가 적용)만 쓴다. 행의 `contactId`·`name`은 기본 시간표의 당번이라 판정에 쓰지 않는다. 행 이름은 holders다: 한 사람이면 이름, 여럿이면 "Junho Park · Jiwoo Han 18:00–23:00 · Junho Park", 기본 당번과 다르면 "(scheduled: X)". 휴가 대체 이름은 `leave.replacement.name`.

**버튼 규칙 (행마다, 지금 이후 부분만 본다. 끝난 행에는 버튼이 없다).**
| 상황 | Cover or swap | Swap with me |
|---|---|---|
| 내가 holder인 구간이 있다 | 켬 (When = 내 구간) | 없음 |
| 내 구간 없고 holder가 다른 사람 | 없음 | 켬 (본문 `toContactId` = 그 holder, 행의 `contactId` 아님) |
| ADMIN, 다른 사람 행 | 켬 (요청자 = 그 구간 당번) | 켬/끔 |
| 아무도 없는 구간(Nobody) | 없음 | 끔 "Nobody is on this shift." |
| 62일 안에 내 구간이 없다 | - | 끔 "You have no shift in the next 62 days to give in exchange." |
| VIEWER | 끔 (역할 문구) | 끔 (역할 문구) |
| 로그인이 People의 사람에 연결되지 않음 (`/me contactId` null) | ADMIN만 켬 | 끔 "Your sign-in is not linked to a person in People, so you have no shifts here." |
| 서버가 `holders`를 주지 않음(옛 서버) | 끔 "Cover and swap are not available right now." | 같음. 배너도 숨긴다 |
- 꺼진 버튼은 `aria-disabled="true"`: 포커스를 받고, 눌러도 아무 일도 없다. 이유는 같은 행 안 버튼 바로 뒤(`rot-row-why`)에 있고 `aria-describedby`로 잇는다. 옛 서버(`holders` 없음)도 같다: `disabled` 속성은 쓰지 않는다(포커스와 이유가 남도록, 계획 기준 6·29).
- 직원은 늘 전 고객 범위라 콘솔에서 "범위가 좁혀진 직원"은 없다. 서버가 403 `FORBIDDEN`을 주면 "You don't have access to change this rotation."을 보인다.

**요청 폼 (행 아래).** Kind(Cover/Swap, Swap with me는 Swap 고정), When(holder 구간), To(활성 직원, 나와 요청자는 뺌), Swap이면 Their shift(To로 고른 사람의 62일 안 holder 구간. 구간이 없으면 보내기를 `aria-disabled`로 끄고 "{name} has no shift in the next 62 days to swap with you."), Reason(선택, 500자, 아래에 "Shown to the person you ask."). 보내기는 한 번이다. `fromContactId`는 보내지 않는다.
- 서버 400은 `details.fields[].field`에 맞는 입력 옆에 메시지와 `aria-invalid`.
- 만료: 미래 구간은 min(시작, 지금+48h), 이미 시작한 구간은 min(끝, 지금+48h)(Swap은 두 구간 중 이른 것). 폼에 "Expires … KST if nobody answers."를 보인다. 시작한 교대는 "This shift has already started. If {to} accepts, they take over from that moment until {end} KST."도 보인다.

**대기 배너 (Next shifts 위).** PENDING, MAIN 요청을 id로 한 번씩. 받는 사람과 ADMIN에게만 보인다.
- 받는 사람: "{requester} asks you to {cover|swap}: {range}", ADMIN에게는 "{requester} asked {to} to …". Swap은 "in exchange for {range}". 요청자가 없는 옛 요청은 "A Cover request for {range}"로 요청자 이름이 없고 Accept는 꺼진다("This request does not record who asked, so it cannot be accepted. Decline it and ask again."), Decline은 켜진다.
- "Expires {KST}" 또는 "No expiry (older request)". Accept·Decline은 각각 확인창을 거친다(Decline은 선택 note). 되돌리기는 없다: 수락한 요청은 지우지 않고, 틀리면 새 요청으로 바로잡는다.

**서버 답의 문구.** OVERRIDE_OVERLAP, SHIFT_CHANGED(PRIMARY·SWAP 각각), OVERRIDE_NOT_PENDING(ACCEPTED·DECLINED·CANCELLED·EXPIRED 각각, 읽기 새로 고침), NOT_PARTY, ROLE_REQUIRED, FORBIDDEN, BUSY(한 번 다시 보낸 뒤에도 실패하면 "The rotation is busy. Nothing was changed. Try again."), accept의 400 `toContactId`("{to} can no longer be paged for this rotation."). 코드마다 다른 고정 문장이며 서버의 말을 그대로 쓰지 않는다(400 필드 메시지만 해당 입력 옆에 보인다).

**지금 교대 안내.** 미리 보기와 확인창: "Shifts in progress or with a request stay as they are. Use Cover or swap on that shift in Next shifts. For several days, use People › Leave & replace." 링크는 넣지 않는다(Leave & replace 화면이 아직 없다. 후속 이슈).

**후속(범위 밖).** 요청자가 PENDING을 취소하는 API·화면, Leave & replace 화면.

**mock 훅 (qa-ux·verifier용).** 코드 위치: `apps/console/src/lib/api/mock/e2e-fixtures.ts`의 `applyOverrideScenariosFixture`(머리 주석에 책상별 시나리오 표).
- 기본 mock(`MOCK_API=1`)에서: dev 로그인 `operator`(Minjae Lee)는 `MSP night desk`의 11월 13일 교대를 수락된 대타로 맡고, Haeun Kim의 11월 11일 교대 대타 요청(PENDING)을 받아 있다. `admin`은 Haeun Kim, `viewer`는 Sora Yoon.
- 강제 오류·옛 행·부분 대타·Leave 대체·EXPIRED·CANCELLED는 `E2E_FIXTURE=blocked-saves MOCK_API=1 E2E_ALLOW_MOCK=1 SSO_ALLOWED_DOMAINS=msp.example`로 띄운 서버에서 `/call-order/rotations?r=<id>`로 연다(playwright 두 번째 서버와 같다).
  - `rot_e2e_ov_main`: 훅 없음. 옛 행 PENDING(요청자 없음, Accept 꺼짐), 18:00–23:00 부분 대타(ACCEPTED), Sora의 11월 13일 Leave(대체 Dohyun Kang).
  - `rot_e2e_ov_changed` / `_changed_sw`: accept가 409 SHIFT_CHANGED (PRIMARY / SWAP). `_overlap`: 요청·accept가 409 OVERRIDE_OVERLAP. `_forbidden`: 쓰기마다 403 FORBIDDEN. `_notparty`: 쓰기마다 403 NOT_PARTY.
  - `_busy`: 503 BUSY가 두 번(클라이언트 재시도 뒤에도 실패), 그다음엔 정상. `_expired` / `_cancelled`: 첫 답에서 409 OVERRIDE_NOT_PENDING(EXPIRED / CANCELLED)이고 배너가 사라진다.
  - `BUSY`·`NOT_PENDING`은 한 번 쓰면 끝난다. 시나리오마다 서버를 새로 띄운다.
- 단위 테스트에서는 `paging.rotationHooks[id].force = { FORBIDDEN | OVERLAP | NOT_PARTY: true, SHIFT_CHANGED: "PRIMARY"|"SWAP", BUSY: n, NOT_PENDING: "ACCEPTED"|"DECLINED"|"CANCELLED"|"EXPIRED" }`로 같은 오류를 만든다(`RotationHook`, paging-fixtures.ts).
