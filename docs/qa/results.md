# 검증 결과

| 날짜 | 시나리오 | 버전(커밋) | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|

## On-call 비교 (v1 vs v2)

평가: 독립 UX 평가(화면만 보고 판단, 명세·결정 문서 미열람). 2026-11-09. v1=`docs/ui/mockups/archive/index-v1.html`, v2=`docs/ui/mockups/index.html`. 1440·390px 캡처.

| 과제 | 버전 | 성공 | 단계/클릭 | 망설인 곳 | 잘못 내릴 수 있는 결론 | 확신(1-5) |
|---|---|---|---|---|---|---|
| T1 하은·390px 목요일 근무 민재에게 넘기기 | v1 | 부분 | 4~6+ (Add override → 폼 화면 미노출, 추정) | 주간 타임라인이 390px에서 가로로 잘려 Junho/Minjae 칸이 안 보임. "override"가 스왑인지 대타인지 모호. Save 버튼이 무엇을 저장하는지 불명 | Thu 12에 이미 "Minjae · override"가 있어 이미 처리된 걸로 착각 | 2 |
| T1 | v2 | 예 | 3 (상단 Cover or swap → 스크롤 → Who 민재 → Send request) | 상단 버튼이 폼으로 이동하지 않고 폼은 2화면 아래. "Or pick part of a shift"가 클릭 가능한지 불명 | 요청 보내면 바로 바뀐다고 착각할 여지는 낮음(PENDING·"You stay on call" 명시, 좋음) | 4 |
| T2 "Mirae Pay payments-db 지금 고장나면 누가·어떻게·언제?" | v1 | 부분 | 3 탭 이동(Schedules→Escalation→Now) | "Next in owner snapshot", "Everyone in snapshot" 용어. 순서가 두 개(On call now: 하은→준호→민재 / Team default order: 준호→하은→민재) | 2단계 SMS를 "Same person"이 아닌 다음 사람으로 오해. 서비스→정책 연결이 안 보여 payments-db가 이 정책인지 확인 불가 | 2 |
| T2 | v2 | 부분 | 1 화면(스크롤) | Mirae Pay는 URGENT 배지인데 화면의 문장은 Standard 기준("Slack Haeun now…"). Urgent는 "Call right away"뿐 — 누구에게, 그다음은? payments-db가 목록에 없음(payments-api, settlement, checkout만) | Standard 문장을 Mirae Pay에 적용해 "Slack 먼저, 2분 뒤 SMS"라고 틀리게 답함 | 2 |
| T3 준호 신규 고객 온콜 설정 | v1 | 부분 | 3단계 진입 후 "Contacts & order"까지 미확인(5단계 위저드) | 위저드가 AWS 단계에서 길고 온콜 단계는 화면에 없음. 정책 편집은 별도 탭 | 정책을 고객마다 새로 만들어야 한다고 생각 | 2 |
| T3 | v2 | 예 | 2 선택 + Continue (팀 1, 프리셋 1) | "+ New team" 이후 흐름 미노출. Urgent/Quiet 선택 시 문장이 바뀌는지 불명 | 서비스별로 다른 팀(checkout→Data team) 지정이 여기서 안 되므로 고객 전체 단일 팀이라고 오해 | 4 |
| T4 민재 지금 당번 확인 + Slack→전화 시간 변경 | v1 | 예 | 당번 0클릭(On call now), 시간 변경 2~3 (Escalation 탭 → 3단계 wait 5 수정 → Save changes) | 전화가 3단계(누적 7분)인데 입력값은 5 — 누적인지 간격인지 하단 각주를 읽어야 이해 | 5를 누적 시간으로 오해해 2분 줄이려다 잘못 수정 | 3 |
| T4 | v2 | 부분 | 당번 0클릭, 시간 변경은 "Advanced: edit steps" 접힘 안 → 최소 2~3 + 미노출 | 시간 변경 입구가 접힌 "Advanced"뿐. 팀 기본을 바꾸면 3고객 모두 바뀌는지, Mirae Pay(Urgent)엔 무관한지 경고 없음 | 팀 기본 편집이 한 고객만 바꾼다고 착각 | 2 |

### v2에 남은 문제 (심각도순)
| # | 문제 | 근거(화면) |
|---|---|---|
| 1 | 고객별 프리셋이 다를 때 "누가·언제" 문장이 Standard만 보여줌. Urgent는 "Call right away" 한 줄뿐, 대상·후속 단계 없음 | How we get alerted / Who uses this team(Mirae Pay URGENT) |
| 2 | 서비스·리소스 → 팀 매핑이 불완전. payments-db 같은 리소스로 검색·확인할 방법 없음, "checkout uses Data team" 각주로만 예외 표기 | Who uses this team |
| 3 | 현재 당번 모순: 월 03:16인데 "Haeun · On shift until 09:00"이고 Mon 9 행이 Haeun NOW. 순환(H→J→M, 24h, 09:00 교대)이면 일요일 8일 당번은 Minjae여야 함 | If something breaks now / Shifts |
| 4 | 단계·시간 편집이 "Advanced" 접힘 안에 숨고, 팀 기본 변경이 여러 고객에 미치는 영향 범위 표시 없음 | Advanced: edit steps, team default |
| 5 | 390px: "Cover or swap a shift" 버튼과 실제 폼이 2화면 떨어짐(앵커 없음), 상단 모크 탭·GNB가 잘려 On-call 메뉴가 화면 밖. 다음 주 행은 이니셜(JP/ML)만이라 야간 판독 어려움 | 390 캡처 |
| 6 | 기타: Remind/Cancel이 누가 기준인지 모호, "Or pick part of a shift: 18:00–23:00" 상호작용 여부 불명, 재알림(ack 후)·반복 횟수 설정 사라짐, 오버라이드 사유(sick leave) 기록 없음 | |

### v1이 더 나았던 점 (v2에서 잃은 것)
- 고객별 정책(Mirae Pay — Critical)이 단계·채널·대기·반복·ack 후 재알림까지 한 화면에 명시 + 누적 시간 프리뷰(0′·2′·7′·12′…24′ stop).
- 버전·편집자 표시("version 7, edited by Junho Park on Nov 6") — 변경 추적.
- 기존 오버라이드 목록과 사유, 시간 단위 타임라인(부분 시간대 대타가 시각적으로 보임).

판정: v2가 하은(T1)·준호(T3)에는 확실히 개선(쉬운 말, 한 화면, PENDING 상태). 그러나 T2(“지금 이게 터지면 누가?”)는 두 버전 모두 화면만으로 정답 불가이며 v2는 틀린 답을 자신 있게 유도함. 문제 1~3 해결 전 파일럿 불가(P1).

## On-call·Contacts 재점검 (v3)

평가: 독립 UX 평가자, 2026-11-09, `docs/ui/mockups/index.html` (브랜치 docs/ui-specs), 1440·390 스크린샷만 근거로 판단(명세·결정 미열람).

### 과제 결과

| 과제 | 성공 | 클릭 | 망설인 지점 | 그럴듯한 오답 | 확신(1-5) |
|---|---|---|---|---|---|
| T1 하은(폰) 토요일 근무 대타·교환 | 예 | 2~3 | 폰에서 "Who gets paged for…" 박스가 맨 위에 있어 Cover 버튼까지 스크롤해야 함. PENDING 배너와 "You stay on call" 문구는 명확 | 요청만 보내면 이미 빠진 줄 앎 → 배너가 막아 줌 | 5 |
| T2 payments-db-1이 지금 터지면 누가·어떻게·언제·고객 누구에게 | 부분 | 0(On-call) / 탭 3개 비교 | 탭마다 답이 다름(아래 불일치 1). Resource detail은 orders-api-1(Hanbit)만 보여서 교차 확인이 불가 | Incident 타임라인을 보면 "Slack→2분 SMS→7분 Junho 전화(Standard)"가 맞다고 결론냄. On-call은 "즉시 전화→5분 Junho(Urgent)" | 2 |
| T3 준호 신규 고객 온콜 온보딩 | 부분 | 3~4 | 팀 카드에 Infra "Haeun, Junho, Minjae"(3명)라고 나오는데 On-call은 6명. Data 팀 "Sora, Taeyang"인데 Contacts의 Data 팀은 Yuna Kwon 외 1명이고 Sora는 Infra 소속 | 팀원 구성을 잘못 믿고 엉뚱한 팀을 고름. 고객 담당자는 "Contacts page"에 추가하라고 안내하지만 Contacts는 직원 전용 | 3 |
| T4 민재 Mirae Pay만 Slack→전화 시점 변경 | 아니오 | ? | "Advanced: edit timing"이 팀 프리셋 수준에 있음. Mirae Pay는 Urgent(즉시 전화, Slack 없음)인데 사건 화면은 "Mirae Pay — Critical" 정책에 Slack 단계가 있음. 고객 단위 편집 진입점을 찾을 수 없음 | 팀의 Urgent 타이밍을 고쳐서 같은 프리셋을 쓰는 다른 고객까지 바꿈 | 1 |
| T5 준호 미인증 채널 전체 찾아 링크 발송 | 부분 | 직원 1 + 고객 1~2 | 직원과 고객이 두 화면으로 나뉨(Contacts "(5)" / Customers "Send links to all 7"). 숫자가 4·5·7·26/32로 서로 맞춰지지 않음. "Slack not set"은 링크로 해결되지 않음 | 직원 쪽 버튼 하나로 전부 처리했다고 생각함 | 3 |
| T6 Daon Retail Checkout 전용 고객 담당자 + 승인권 | 부분 | 4~5 | 고객 전환 → 트리에서 서비스 선택 → "Add person here" → Approver + "This service only" 흐름은 좋음. 다만 예시 트리의 Checkout은 Mirae Pay 소속이고 Daon의 서비스명은 화면에 없음 | Mirae Pay › Checkout에 추가해 버림. 승인 채널이 People에서는 "Slack or email", 사건 화면에서는 "Slack only, Operator or higher"로 다름 | 3 |
| T7 6명 팀에서 지금 4번째 | 부분 | 1(펼치기) | 4번째부터는 "+3 more (Jiwoo, Sora, Dohyun)"로 접혀 있고 번호가 없음. 09:00 전후로 순서가 바뀜 | 접힌 이름의 나열 순서를 4·5·6번으로 볼지 확신할 수 없음. Fri 13 부분 대타가 순번에 영향을 주는지 알 수 없음 | 3 |

### 탭 간 데이터 불일치

| # | 내용 | 위치 |
|---|---|---|
| 1 | Mirae Pay 호출 방식: On-call은 Urgent "즉시 Haeun 전화→5분 Junho→10분 전원→20분 종료". Incident 헤더는 "Haeun called 03:12 → Junho at 03:17 · Urgent". 타임라인과 Escalation 패널은 "Slack 03:12 → SMS 03:14 → Junho 전화 03:19 → 전원 03:24"(Standard 타이밍) + 정책명 "Mirae Pay — Critical" | On-call / Incident detail |
| 2 | Infra 팀 6명 vs 온보딩 카드 3명. Data 팀 2명(Yuna Kwon…) vs 온보딩 "Sora, Taeyang" | On-call / Contacts / Onboarding |
| 3 | 원격 수정 승인: "Slack or email (D-15)" vs "Slack only (#mirae-ops), Operator or higher" | People / Incident |
| 4 | 미인증 건수: 사이드 배지 4, 버튼 (5), Needs action 4, 고객 7, Mirae Pay People 배지 2 vs Customers 표 PEOPLE "6 2" | Contacts / Customers / People |
| 5 | 이름이 비슷해 혼동됨: Yuna Seo(고객) / Yuna Kwon(직원), Dohyun Kang(직원) / Dohyun Yoon(고객) | 전반 |
| 6 | Resource detail 예시가 payments-db-1이 아니어서 T2 교차 확인 불가 | Resource detail |

### 용어·화면·확장성

| 구분 | 내용 |
|---|---|
| 용어 | "(D-15)"처럼 내부 결정 번호가 화면에 노출됨. preset, inherit, PRD, M of N, Owner snapshot, Remediator role 등 |
| 레이아웃 | 390px에서 가로 스크롤은 없음. 다만 하은에게는 "Who gets paged" 박스가 Cover 버튼보다 위에 있음. Customers 표는 390px에서 열이 잘림. 상단 내비게이션 "On-call"이 잘림 |
| 확장성 50+명 | 순번이 "+N more"로 접혀 있고 번호가 없음. Contacts는 팀별 카드를 펼치는 방식이라 검색·필터·일괄 선택이 없음 |
| 확장성 30+고객 | "Who uses this team"을 고객별 카드로 나열하는 구조. 미인증 고객 담당자는 "+4 more" 접힘만 있음. 프리셋 3개를 공유하므로 고객별 예외 타이밍을 넣을 자리가 없음 |

### 우선순위

- P1: 탭 간 호출 방식 불일치(불일치 1). T2에서 틀린 답을 자신 있게 유도함.
- P1: 고객 한 곳만 타이밍을 바꾸는 경로가 없고, 바꾸면 다른 고객에 번질 위험(T4).
- P2: 온보딩의 팀 구성 표시 오류, 고객 담당자 추가 위치 안내 오류(Contacts가 아니라 People).
- P2: 미인증 건수가 화면마다 다르고 직원·고객 일괄 발송이 나뉘어 있음.
- P2: 승인 채널·권한 문구 불일치, 내부 결정 번호(D-15) 노출.
- P2: 순번 4번째 이하에 번호 없음. 대규모 팀·고객에 대비한 검색·필터 없음.

판정: 하은(T1)은 파일럿 수준에 도달함. 하지만 "지금 터지면 누가 어떻게"(T2)는 탭끼리 서로 다른 답을 보여 주고, 고객별 타이밍 변경(T4)은 경로가 없음. P1 두 건을 해결하기 전에는 파일럿 불가.

## Responders 모델 점검 (v4)

- 일시: 2026-11-09 · 대상: `docs/ui/mockups/index.html` (브랜치 docs/ui-specs) · 1440px / 390px 스크린샷 기준
- 방식: 명세·결정 문서를 읽지 않고 화면만 보고 판단한 독립 평가

### 과제별 결과

| 과제 | 페르소나 | 성공 | 클릭 | 망설임 | 그럴듯한 오판 | 확신(1-5) |
|---|---|---|---|---|---|---|
| T1 Mirae Pay payments-db-1 누가·어떻게·언제 | 준호/소연 | 성공 | 1~2 | 낮음 | 사건 상세 상단 "call Haeun + all"을 "Haeun과 몇 명"으로 읽음(다른 화면은 "everyone in Responders (5)"). Data platform 오버라이드가 Core에도 적용된다고 오해할 여지 | 4 |
| T2 준호 휴가 11/20~24 → 민재 일괄 교체 | 준호 | 성공 | 3~4 | 중간 | 날짜 단위 입력인데 교대는 09:00~09:00. Thu 19 교대(→11/20 09:00)는 포함 안 됨, Tue 24 교대는 11/25 09:00까지 넘어감. "Junho left out"으로 everyone 인원이 줄어드는 것을 위험으로 표시하지 않음 | 3 |
| T3 Daon Retail 고객 담당자 추가, step 2에 전화 | 준호 | 부분 | 3 | 높음 | Daon은 All at once인데 "New step 2"를 고르면 기존 step 2(2분 SMS)가 밀리는지, 방식이 Custom으로 바뀌는지 안 보임. Pageable이면 이미 "everyone"에 포함되어 step 1부터 받는다는 점과 충돌 | 2 |
| T4 신규 고객 "everyone at once" | 준호 | 성공 | 1~2 | 낮음 | 없음(온보딩 3단계 + 미리보기 문장이 명확) | 5 |
| T5 준호 담당 고객 전체·현재 근무 | 준호 | 성공 | 2 | 낮음 | 헤더 "covers 12 customers"인데 목록은 11개만 보임(Jeil Insure 누락/잘림) | 3 |
| T6 하은 폰에서 night desk 교대 맞바꿈 | 하은 | 부분 | 2~3 | 중간 | 자기 행(Sun 8 NOW)에는 Swap 없음. Fri 13 행 "Haeun Kim 18:00–23:00 Junho → Minjae?"가 배너("Minjae에게 대리 요청")와 모순되어 누가 누구와 바꾸는지 혼란 | 2 |
| T7 night desk 순서 변경 + 영향 고객 | 민재 | 부분 | 2 | 중간 | 영향 고객(USED BY 6)은 잘 보이나 멤버·순서 편집 진입점(Edit/드래그)이 화면에 없음. "everyone"에 같은 사람이 있는 고객(Cheong 등)은 영향 없음이 맞지만 설명 없음 | 3 |
| T8 30+ 고객 중 호출 가능 담당자 없음/검증된 전화 없음 찾기 | 준호 | 실패 | 3+ | 높음 | Needs action은 사람·채널 단위라 "고객 단위로 호출 불가"를 못 찾음. Customers 표의 "2 need action"은 정렬·필터 불가. 모든 담당자가 SMS/Voice 미검증인 고객을 정상으로 오판 | 1 |

### 불일치·용어·레이아웃·규모

| 구분 | 위치 | 내용 | 등급 |
|---|---|---|---|
| 레이아웃 | On-call › Now, 390px 고객별 카드 "THEN" | 문장 조각이 열로 쪼개져 읽을 수 없음(인라인 요소가 세로 칸으로 배치) | P1 |
| 기능 공백 | Customers / Needs action | 고객 단위 "호출 가능자 0명 / 검증 전화 0명" 필터·경고 없음 | P1 |
| 불일치 | Rotations Fri 13 | 행 문구와 PENDING 배너 내용 모순 | P1 |
| 모델 모호 | Responders › Add person "Call them at" | All at once 고객에서 step 지정 시 결과(방식 전환·기존 step 재번호) 미표시 | P2 |
| 시간 경계 | Leave & replace | 날짜 단위 입력 vs 09:00 교대 경계, everyone 축소 경고 없음 | P2 |
| 수치 불일치 | People › Junho | 12 customers vs 목록 11 | P2 |
| 진입점 | Rotations | 멤버·순서 편집 버튼 없음 | P2 |
| 레이아웃 | Rotations, 390px CUSTOMER ROTATIONS 표 | 가로 넘침(CUSTOMER 배지 잘림) | P2 |
| 용어 | 전반 | "night desk"인데 24h 교대, "Haeun + all" vs "everyone in Responders", "Used by 1 customers" 복수형 | P2 |
| 규모 | Now 고객별 표 | 12개도 길다. 30+면 "문제 있는 고객만" 기본 필터 필요 | P2 |
| 양호 | T1 네 화면 | 순서·시간·채널이 동일 문장으로 일관, 사건 상세는 실제 시각으로 환산 | — |

### 판정
조건부 통과 아님 — P1 3건(모바일 THEN 깨짐, 고객 단위 호출 불가 탐지 없음, Fri 13 모순) 수정 후 재점검.

### v4 수정 반영 (2026-11-09, 재점검 대기)
- P1 모바일 THEN: 단계별 한 줄 세로 배치. P1 고객 단위 탐지: pagingHealth 4종(D에서 계산) → Customers 열·필터, Now 기본 필터(10곳 초과), Customer 배너. 샘플 Kumho Clinic·Lumen Bank 추가. P1 Fri 13: 수락 대리(Wed 11)와 대기 요청(Fri 13 전체) 분리.
- P2: Custom 전환 경고+Before/After, Leave 교대 경계(Thu 19 09:00 → Wed 25 09:00)·축소/유일 호출자 경고, Junho 12 전부 표시, Rotations 편집 진입점+영향 미리보기, 390 카드, 용어·복수형·교대 시각.
- 화면 워크스루(작성자): T1–T8 화면에서 답 확인. T8: Customers › Paging problems → Kumho Clinic, Lumen Bank 외 계산상 문제 고객(Hanbit·Haneul·Iruda: 미검증 채널)도 표시됨.

## 최종 점검 (v5) — 2026-11-09

독립 평가자 관점, 화면만 보고 판단(명세 미참조). 대상: `docs/ui/mockups/index.html` (D-32 2단계 연락 상태 반영 커밋 이후). Playwright, 1440·390px. 캡처: `docs/ui/mockups/shots/v5-*.png`.

### 시나리오

| 시나리오 | 페르소나 | 결과 | 클릭 | 헤맴 | 관찰 | 점수(5) |
|---|---|---|---|---|---|---|
| T1 Mirae Pay payments-db-1 누가 호출되나 | 하은 | 성공 | 1~2 | 낮음 | Now 조회·Resource·Responders 모두 "Slack+call Haeun(night desk) → 10분 Yuna → 15분 everyone(5) → 1회 반복 → 30분 정지"로 동일. Incident는 03:12/03:22/03:27 실제 시각으로 환산, 일치 | 5 |
| T2 준호 휴가 11/20–24 → 민재 | 준호 | 성공 | 3 | 낮음 | 교대 단위 경계(Thu 19 09:00 → Wed 25 09:00), 넘어가는 교대 3건, everyone 축소 16건 경고가 적용 전 보임. Hanbit on-call(10:00 교대)도 "09:00에 복귀"로 표기돼 경계 규칙과 살짝 어긋남(P3) | 4 |
| T3 Daon에 고객 담당자 추가, step 2로 전화 | 준호 | 성공 | 3 | 낮음 | All at once → Custom 전환 경고와 Before/After가 명확. 단 **BEFORE에 아직 추가 안 된 Jaehyun이 everyone(4)로 이미 포함**(P2) | 4 |
| T4 신규 고객 all-at-once | 준호 | 성공 | 2 | 낮음 | 온보딩 5단계·진행 저장·다음 단계 입구 명확 | 5 |
| T5 준호 담당 12곳 + 현재 근무 | 준호 | 성공 | 1 | 낮음 | 12곳 전부·경로(template/added/rotation) 표시, 현재 Hanbit on-call. 단 **Rotations의 Wed 11 "Junho covers 18:00–23:00 (accepted)"가 준호 Upcoming shifts에 없음**(P2) | 4 |
| T6 하은 폰에서 night desk 교대 | 하은 | 성공 | 2 | 낮음 | 자기 행(Sun 8 NOW) "Cover or swap" → 폼(대상·전체/일부·사유), 수락 전 변경 없음 안내. 390에서 깨짐 없음 | 5 |
| T7 night desk 순서 편집 + 영향 고객 | 민재 | 성공 | 2 | 중간 | 영향 6곳, everyone 불변 설명, Before→After 교대 목록. 단 **순서 변경이 지금 근무 중(Sun 8 NOW Haeun→Junho)과 대기 요청(Fri 13)을 바꾸는데 경고 없음**(P2) | 4 |
| T8 Unreachable vs At risk 고객 찾기 | 준호 | 성공 | 1 | 낮음 | Customers 칩 Unreachable 3 / At risk 2, 빨강 먼저 정렬, 행 좌측 빨강/노랑 띠, 정의 문장. Now도 같은 칩(10곳 초과 시 문제 고객만 기본). 샘플이 14곳이라 30+ 규모는 직접 확인 못 함(P2, 데이터 한계) | 4 |

### 불일치·용어·레이아웃 (16개 화면 스캔)

| 구분 | 위치 | 내용 | 등급 |
|---|---|---|---|
| 불일치 | Responders › Add person 미리보기 | BEFORE가 추가 후 인원(4, Jaehyun 포함)을 보여 줌 | P2 |
| 불일치 | People › Junho vs Rotations Wed 11 | 수락된 부분 대리(18:00–23:00)가 개인 일정에 없음 | P2 |
| 경고 누락 | Rotations › Edit members & order | 현재 교대·대기 중 요청에 영향 주는 변경에 경고 없음 | P2 |
| 규모 | Customers / Now | 샘플 14곳. 30+에서 칩·정렬은 동작하겠지만 화면으로 미검증 | P2 |
| 표현 차이 | Haneul Air 배너 vs Now | 배너 "step 4 (call Junho, Sora)" vs Now "call everyone in Responders (2)" | P3 |
| 시간 경계 | Leave & replace | 10:00 교대 로테이션도 "Wed 25 09:00 복귀"로 표기 | P3 |
| 용어 | Now Responders 열 | "1 incl. 1 customer person" 어색 | P3 |
| 용어 | 고객 예시 선택 | "(paging problem)" — 2단계(Unreachable/At risk) 미반영 | P3 |
| 레이아웃 | 390px 전 화면 | 페이지 가로 스크롤 없음(상단 목업 탭 바만 자체 스크롤), 콘솔 오류 0 | — |
| 양호 | D-32 | 2단계가 Customers 열·칩, Now 칩·정렬, Responders 배너(빨강/노랑, ●/▲)에 일관 | — |

### 판정
**통과** — P1 없음. P2 4건은 다음 화면 이슈로 추적(구현 전 수정 권장).

## Console 로그인 점검 — 2026-11-10

대상: `apps/console` (feat/console-scaffold, origin/main 병합 후 `next build` → `next start -p 3107`, MOCK_API=1). 페르소나 하은(P1, 새벽 Slack 핑 링크로 진입). Playwright, 390×844·1440×960, light. 캡처: `docs/qa/shots/console/login-{390,1440}.png`, `login-landed-{390,1440}.png` (스크립트 `apps/console/e2e/login-shots.ts`).

| 단계 | 390 | 1440 | 관찰 |
|---|---|---|---|
| 세션 없이 인시던트 링크 진입 | `/login?next=%2Fincidents%2Finc-…`로 이동 | 동일 | 원래 가려던 주소가 `next`에 보존됨 |
| 로그인 화면 | Sign in 카드 1개, 가로 스크롤 없음 | 카드 상단 중앙, 깨짐 없음 | "Continue with Google"은 비활성, 아래에 "Google SSO is not connected in this build. Mock mode: sign in as Haeun Kim (dev) →" |
| dev sign-in 클릭 | 인시던트 상세로 바로 도착 (약 1.2초) | 동일 (약 0.9초) | 클릭 1번. 목록을 거치지 않고 의도한 페이지 h1 "payments-db-1 FreeStorageSpace below 10 GB" 표시, 우상단 아바타 HK |
| 도착 화면 | Acknowledge가 첫 화면 안, 전체 폭 버튼 | Acknowledge 우상단 | 로그인 포함 Ack까지 클릭 2번 (성공 기준 3번 이하 충족) |

| 구분 | 위치 | 내용 | 등급 |
|---|---|---|---|
| 터치 영역 | /login 390 | 유일하게 동작하는 "sign in as Haeun Kim (dev) →" 링크가 156×14px 본문 크기. 졸린 상태로 폰에서 누르기 작음. mock 전용이지만 44px 높이 권장 | P2 |
| 위계 | /login | 가장 크게 보이는 버튼(Continue with Google)이 비활성이라 먼저 눌러 보게 됨. 설명 문구가 바로 아래 있어 헤맴은 짧음. SSO 연결 시 해소 | P3 |
| 콘솔 오류 | 전 화면 | `ERR_TUNNEL_CONNECTION_FAILED` 2건 — 외부 폰트 요청이 점검 환경 프록시에서 막힌 것으로 보임(스모크 테스트도 fonts 도메인은 제외). 앱 오류 없음 | — |

**판정: 통과** — P1 없음. 다크 테마·실제 Google SSO 경로는 이번 점검 범위 밖.

## Console 범위 틀 점검 — 2026-11-10

대상: `apps/console` (feat/console-scope, 커밋 `1fa37ca`), `MOCK_API=1 next dev -p 3117` (개발 서버. 준호 시나리오는 `MOCK_CUSTOMERS=34`로 재기동). Playwright로 실제 화면을 조작, 1440×900 · 1280×900 · 1024×768 · 390×844(터치), 라이트·다크. 판정은 화면과 스크린샷만으로 했고 제품 소스는 읽지 않음. 캡처: `docs/qa/shots/console-scope/qa-1110/` (gitignore 대상, 로컬 전용). 디자인 기준: `docs/ui/mockups/scope-variants.html` 변형 E.

### 시나리오 결과

| # | 페르소나·폭 | 시나리오 | 결과 | 클릭/탭 | 관찰 | 캡처 |
|---|---|---|---|---|---|---|
| H1 | 하은 390 | 로그아웃 상태로 인시던트 링크 → 로그인 → 그 인시던트 도착 | 통과 | 1 | `/incidents/<id>` → `/login?next=…` → dev sign-in 1탭 → `/c/mirae/core/payments-api/incident/<id>` 패널로 바로 도착. 가로 스크롤 없음. 로그인 링크는 여전히 156×14px (이전 점검 P2 그대로) | h-01, h-02 |
| H2 | 하은 390 | 목록에서 Mirae Pay payments 인시던트 찾기, 고객/프로젝트/서비스 말하기 | 통과 | 0 (스크롤 1) | 카드에 "Mirae Pay › Core › Payments API" 한 줄로 읽힘. 다만 첫 화면(844px)은 배너+통계 5칸이 차지해 첫 인시던트 카드는 스크롤해야 보임 (P2-5) | h-03 |
| H3 | 하은 390 | 목록에서 Acknowledge → Undo | 부분 (P1-1, P1-3) | 2 | Ack 44px 버튼 1탭 → ACK'D, 토스트 "Acknowledged in Mirae Pay › Core › Payments API · … Undo" 약 9초, Undo 1탭 → "Acknowledge undone … paging continues", 배지 4→3→4. 하지만 토스트가 폰에서 깨지고(P1-3), Ack한 행이 아래로 내려가면서 같은 자리에 다음 인시던트의 Acknowledge가 올라옴(P1-1) | h-05, h-06 |
| H4 | 하은 390 | 패널(링크로 도착한 화면)에서 Acknowledge → Undo | 실패 (P1-2) | 1 | Ack 후 Undo가 어디에도 없음(토스트 없음, 목록 행에도 없음). Acknowledge 자리에 Resolve 버튼이 그대로 들어옴 | m-03 |
| H5 | 하은 390 | 시트로 타이핑 없이 Daon Retail › Commerce › Checkout | 통과 | 4 | Showing 버튼 → Daon Retail → Commerce → Checkout. 시트 항목 전부 44px 이상, 단계 탭(1·Customer/2·Project/3·Service)으로 위치가 보임. 주소 `?customer=daon&project=commerce&service=checkout` | h-07~h-10 |
| H6 | 하은 390 | 필터 켠 상태에서 "Outside this view" 읽기 | 통과 (P2-3 용어) | 0 | "Outside this view: 4 open (1 from an unmapped account) · 2 acknowledged" 가 필터 줄 바로 아래. ? 버튼 설명이 정확함. 줄을 누르면 필터 해제된 목록으로, 뒤로 가기 시 필터 복귀. 단 같은 화면의 "Open 1" 탭과 "0 open" 문구가 서로 다른 뜻 | h-10, h-11 |
| H7 | 하은 390 | 고객 3번 바꾸기 (Mirae Pay → Hanbit → Bora) | 통과 | 4, 3, 3 | 열기 → 고객 → "Use <고객> only". 서비스까지 좁힌 상태에서 다시 열면 3단계(서비스)에서 시작해 "1 · Customer" 탭 1번이 더 듦. 고객 행을 누르면 바로 적용되지 않고 프로젝트 단계로 감(하단 파란 버튼으로 확정) | h-12~h-14 |
| J1 | 준호 1440, 34곳 | 트리 훑기 | 통과 (P2-6) | — | My customers 7 / Other customers 27 그룹, 그룹 제목 고정. Other 27곳이 이름순이 아님(… Zio Fashion, Nuri Soft, Maru Homes …) | j-01, j-05 |
| J2 | 준호 1440 | "Only with problems" | 통과 | 1 | 34곳 → 5곳(Mirae Pay, Daon Retail, Hanbit, Kumho Clinic=Unreachable, Lumen Bank=At risk), 접힌 그룹 자동 펼침, "1 of 7 / 4 of 27" 표기. 목록 필터는 안 바뀜 | j-02 |
| J3 | 준호 1440 | 키보드만으로 선택 (화살표, 타이핑) | 부분 (P2-1) | — | 트리 안에서는 ↑↓←→, Home/End, Enter 선택, 타이핑 이동("dao"→Daon Retail, "han"→Hanbit, 접힌 그룹 안도 찾음) 동작. 하지만 새로 연 화면에서 첫 Tab이 LEGEND로 가서 상단 메뉴·트리를 건너뜀. Space는 선택 안 됨(P3) | j-03~j-05 |
| J4 | 준호 1440 | 인시던트 패널 열기 — 트리가 내용을 밀어내는가, 목록이 쓸 만한가 | 통과 (P2-4) | 1 | 트리 272 + 목록 약 688 + 패널 442. 목록은 Sev/Status/고객/인시던트/Ack 열 유지(Paged·Age 열은 숨김), 가로 스크롤 없음, 다른 행 클릭 시 패널만 교체. 통계가 2줄로 접히며 목록 첫 행이 y≈605 → 900px 높이에서 2.5행만 보임 | j-11-panel-1440 |
| J5 | 준호 1280 | 1408 미만 자동 레일, 다시 펼치기 | 통과 | 1 | 패널 열면 1407px 이하에서 트리가 45px 레일(세로 "All customers" + 펼침 버튼)로, 패널 닫으면 복귀. 레일 버튼 1번으로 패널 옆에 트리 재펼침(목록은 카드형 530px로 유지). 1024에서 재펼침하면 목록이 숨고 "← Back to the list"만 남음 | j-11-panel-1280, j-13, j-32 |
| J6 | 준호 1440 | 딥 링크 복사 → 새로고침 → 뒤로/앞으로 | 통과 | 1 | Copy link → "Copied" + 클립보드에 내 필터가 빠진 `/c/mirae/core/payments-api/incident/<id>`. 새 탭에서 열면 All customers + 같은 패널. 새로고침 시 필터·패널 유지. 뒤로 3번(패널→필터 목록→전체), 앞으로 2번 모두 주소·필터 줄·트리 선택·패널이 일치 | j-40, j-41 |
| J7 | 준호 1440 | 없는 고객 slug → Not found | 통과 | — | `?customer=nope`, `/c/nope/…`, 없는 인시던트 id, 프로젝트 불일치, 다른 고객 경로에 남의 인시던트 id 모두 같은 "Not found — There is nothing to show at this address" + Back to Incidents. 상단 메뉴·트리 유지, 존재 여부를 구분해 주지 않음(좋음) | j-43, j-44 |
| N1 | 신입 1440 | 이름을 모른 채 문제 있는 고객 찾기 | 통과 | 1 | 기본 화면에서도 Mirae Pay에 빨간 1, 접힌 "Other customers"에 UNREACHABLE·2 요약이 보임. "Only with problems" 1클릭이면 5곳만 남음 | n-01 |
| N2 | 신입 1440 | Mirae Pay의 서비스 알아내기 | 통과 | 4 | ▸ Mirae Pay → Core(Payments API, Settlement, Checkout) / Merchant(Merchant portal) / Data platform(Ledger). 프로젝트마다 한 번씩 펼쳐야 함 | n-02 |
| N3 | 신입 1440 | 트리 태그를 도움 없이 이해 | 부분 (P2-7) | 0 | LEGEND가 기본으로 펼쳐져 있어 n / UNREACHABLE / AT RISK는 문장으로 이해됨. "OWN STEPS — own call order", "own steps inside (collapsed)"는 steps가 뭔지 몰라 추측. "Only with problems" 옆 숫자 5는 설명 없음(마우스 올려야 나옴) | d-01 |
| S1 | 1440·390 | 스텁 화면(Monitoring, Call order, People, Maintenance, Settings)의 틀·범위 일관성 | 통과 | 각 1 | 필터(Daon Retail › Commerce)를 켠 채 이동하면 주소 쿼리·필터 줄·트리 선택이 그대로 따라옴, 본문은 "This list will show Daon Retail › Commerce". Settings만 트리가 사라지고 "MSP-wide settings · all 34 customers"로 바뀌며, Incidents로 돌아오면 필터 복귀. 390에서도 동일, 가로 스크롤 없음 | s-* |

### 문제 목록

| 등급 | # | 문제 | 재현 |
|---|---|---|---|
| P1 | 1 | 목록에서 Ack하면 그 행이 Ack'd 묶음으로 내려가고, 방금 누른 자리에 다음 인시던트의 Acknowledge 버튼이 올라온다. 졸린 상태의 두 번 탭/더블클릭이 다른 고객의 인시던트를 Ack한다 | 390 또는 1440, `/incidents` → Mirae Pay 행 Acknowledge → 같은 좌표에 "Acknowledge api-alb 5XX rate above 2%"(Hanbit)가 위치 (h-05, m-09) |
| P1 | 2 | 패널에서 Ack하면 Undo가 없다. 토스트도 없고 목록 행에도 Undo가 안 생긴다. Acknowledge가 있던 자리를 Resolve 버튼이 덮어(390: x193–361, Ack는 x228–361) 두 번 탭하면 Resolve가 눌린다. Ack 후에도 "→ call Yuna 03:22 → call everyone…"이 그대로 남아 호출이 멈췄는지 알 수 없음 | 390 또는 1440, `/c/mirae/core/payments-api/incident/inc-7f3a0c91b2d4-20261108181204` → Acknowledge (m-03, m-10). Slack 링크로 들어온 하은의 기본 경로 |
| P1 | 3 | 폰에서 Ack 토스트가 깨진다. 폭 약 195px 상자에 글이 "Acknowle/dged in/Mirae/Pay ›…" 12줄로 쪼개지고 화면 가운데 카드 2개를 가린다. Undo 버튼은 52×44로 눌리긴 함 | 390, `/incidents` → 아무 행 Acknowledge (h-05). 1440에서는 640px 한 줄로 정상 |
| P2 | 1 | 새로 연 화면에서 첫 Tab이 트리 아래 LEGEND 버튼으로 간다. Skip to content, 상단 메뉴, Find by name, Only with problems, 트리를 모두 건너뛰어 키보드 사용자는 Shift+Tab으로 거슬러 올라가야 한다 | 1440, `/incidents` 또는 `/people` 로드 직후 Tab 1번 |
| P2 | 2 | 트리를 레일로 접어 둔 뒤 새로고침하면 첫 그림은 272px 트리로 나왔다가 약 0.3초 뒤 45px 레일로 줄어든다(본문이 옆으로 튐). 테마(다크)는 깜빡임 없음. 개발 서버 측정이라 빌드본에서 재확인 필요 | 1440, « 클릭 → 새로고침, 프레임별 폭 272→45 |
| P2 | 3 | "open"이 두 뜻으로 쓰인다. 탭 "Open 7"은 Ack 포함, 제목 줄 "7 incidents listed, 4 open"·배지 4·"Outside this view: 4 open"은 Ack 제외. 필터 뒤 "Open 1" 탭 바로 위에 "0 open" | `/incidents`, `/incidents?customer=daon&project=commerce&service=checkout` (h-10) |
| P2 | 4 | 패널을 열면 통계 5칸이 2줄로 접히고 배너도 2줄이 되어 목록 첫 행이 화면 아래쪽(y≈605/900)으로 밀린다. 1440·1280·1024 공통. 패널이 열렸을 때는 통계를 줄이거나 접는 편이 낫다 | 1440, 아무 행 열기 (j-11) |
| P2 | 5 | 폰 첫 화면에 인시던트가 한 건도 안 보인다. 배너 + 통계 5칸(약 500px) + 탭·필터 뒤에 첫 카드가 y≈745에서 시작해 하단 메뉴에 가린다. 하은의 "스크롤 없이 가장 심각한 것" 기준 미달(숫자 "1 SEV-1 · oldest 26m"는 보임) | 390, `/incidents` (h-03) |
| P2 | 6 | 34곳일 때 Other customers 27곳이 이름순이 아니어서 눈으로 찾기 어렵다. 타이핑 이동·Find by name으로 보완은 됨. 폰 시트도 같은 순서 | 1440, `MOCK_CUSTOMERS=34`, Other customers 펼침 (j-05) |
| P2 | 7 | "OWN STEPS / own call order / own steps inside" 설명이 용어를 되풀이할 뿐이라 처음 보는 사람은 뜻을 모른다. 예: "has its own paging order, different from the customer's" 같은 문장 필요. 폰 시트에는 범례가 아예 없음(OWN STEPS, Unreachable, At risk 태그만 표시) | 1440 LEGEND, 390 시트 2단계 (h-13) |
| P2 | 8 | 필터 줄이 폰에서 스크롤과 함께 사라진다. 목록을 내리면 지금 어떤 고객으로 좁혀 보고 있는지, "Outside this view"가 몇 건인지 안 보인다 | 390, 필터 켠 뒤 300px 스크롤 |
| P3 | 1 | 패널 제목(고객 › 프로젝트 › 서비스)이 442px 패널과 390에서 2줄로 접히며 둘째 줄이 "›"로 시작. 도착 시 제목에 굵은 파란 포커스 테두리가 남아 강조처럼 보임 | j-11-panel-1440, h-02 |
| P3 | 2 | 트리에서 Space로 선택 안 됨(Enter만). 트리에 포커스가 있을 때 Esc로 패널이 안 닫힘. 맨 아래 고객을 →로 펼치면 자식이 범례 뒤로 내려가 안 보임 | j-05 |
| P3 | 3 | 패널이 열린 채 트리에서 다른 고객을 고르면 패널이 닫히고 목록으로 돌아간다("Opening a row never changes what this list shows"의 반대 방향은 안내 없음) | 1440, 패널 연 뒤 Bora Foods 클릭 |
| P3 | 4 | "Other customers …"가 272px에서 말줄임되어 "· 27" 개수가 안 보임. 펼친 범례가 트리 높이 약 170px을 계속 차지(기준 목업은 "What do these mean?" 링크 한 줄) | d-01 |
| P3 | 5 | 폰 하단 메뉴 "Incidents"가 왼쪽 가장자리에 붙음(x≈2). 브라우저 탭 제목이 모든 화면에서 "AlarmOps" | h-03 |
| P3 | 6 | 다크에서 목록·패널의 "›" 구분자가 거의 안 보임. 그 밖의 다크 대비·배지 색은 양호 | k-02 |
| P3 | 7 | 서비스까지 좁힌 뒤 시트를 다시 열면 3단계에서 시작(고객 바꾸려면 탭 1번 추가). "All projects"와 "Use <고객> only"가 같은 동작 | h-12 |
| P3 | 8 | 목 데이터: Hanbit api-alb는 목록에 "Escalated · Junho called 03:12"인데 패널은 "No events yet / No paging steps / Notifications 0". Ack된 인시던트만 있는 고객은 "Only with problems"에서 빠짐(5→4) | j-13 |

### 디자인 기준(변형 E)과 비교

| 항목 | 판단 |
|---|---|
| 틀 | 상단 메뉴 · Showing 줄 · 272px 트리 · 본문 · 패널 구성이 목업과 같음. 간격·정렬·글꼴 굵기 일치, 1440/1280/1024/390 어디서도 페이지 가로 스크롤 없음 |
| 다른 점 | Settings가 상단 메뉴 안으로(목업은 우측 버튼), "Filter to… Ctrl K" 검색 없음, 통계가 5칸(목업 4칸: Listed 대신 Resolved·Muted), 범례가 기본 펼침 |
| 글 잘림 | 폰 토스트(P1-3), "Other customers …"(P3-4), 패널 제목 줄바꿈(P3-1) 외에는 없음 |
| 첫 그림 | 테마·필터 줄·트리 선택·패널은 첫 프레임부터 맞게 나옴. 접힌 레일만 깜빡임(P2-2) |
| 다크 | 1440·390 목록/패널/스텁 모두 깨짐 없음. 구분자 대비만 약함(P3-6) |
| 터치 | 390에서 44px 미만: Sev·Assignee 선택(42px), 패널 안 텍스트 링크(Open resource 20px, Call order for Mirae Pay 18px, Runbook 15px) |
| 콘솔 오류 | 앱 오류 0건 (Not found 주소의 404 응답 로그만) |

### 판정

**머지 보류 — P1 3건.** 범위 틀 자체(트리, 시트, 주소에 담긴 필터, 딥 링크, 뒤로/앞으로, Not found, 스텁 일관성, 자동 레일)는 세 페르소나 모두 통과했고 목업 E와도 잘 맞는다. 막는 것은 전부 Acknowledge 주변이다: 목록에서 Ack 직후 다른 인시던트의 버튼이 손가락 밑으로 오는 것(P1-1), 패널 Ack에 Undo가 없고 Resolve가 같은 자리에 오는 것(P1-2), 폰 토스트 깨짐(P1-3). 세 건 수정 후 하은 H3·H4만 재실행하면 됨. P2 8건은 백로그 또는 같은 PR에서 처리.

점검 한계: 개발 서버(`next dev`)라 속도와 첫 그림 시점은 빌드본과 다를 수 있음. 대비 4.5:1 자동 측정은 하지 않고 눈으로만 확인. 점검 중 Ack 상태가 목 서버 메모리에 남아 시나리오 사이에 서버를 재기동함.

## Console 범위 틀 재점검 — 2026-11-10

대상: `apps/console` (feat/console-scope, 커밋 `cdc5a1c`). 수정한 쪽과 무관한 독립 재점검. `MOCK_API=1 next dev -p 3118`로 직접 기동해 Playwright로 조작했고, 레일 깜빡임·헤더·Ack 핵심 경로는 `next build && next start -p 3118`(E2E_ALLOW_MOCK=1) 빌드본에서도 다시 봄. 390×740(터치)·390×844·1440×900·1280×900·1024×768, 라이트·다크 일부. Part A 판정은 화면과 스크린샷만으로 함(제품 소스는 판정 뒤 보안 검토 때 열람). 시나리오마다 서버를 재기동해 Ack 상태를 초기화. 캡처: `docs/qa/shots/console-scope/qa-1110b/` (gitignore 대상, 로컬 전용).

### 이전 실패 항목 재실행

| # | 이전 문제 | 폭 | 결과 | 측정·관찰 | 캡처 |
|---|---|---|---|---|---|
| H3-a | P1-1 같은 자리 빠른 두 번 탭 | 390·1440 | 통과 | 간격 80/300/550ms 두 번 누름 → 서버 요청 1건, 4 open → 3 open(1건만 Ack). Ack한 행은 5초간 제자리, 버튼은 "Acknowledged ✓ · Undo"로 바뀜. 빌드본에서도 동일 | h3-390-gap80-b, h3-1440-gap80-b |
| H3-b | P1-1 변형: Ack 후 다음 행으로 마우스 이동 | 1440 | **실패 (신규 P1-A)** | 1행(Mirae Pay) Ack → 마우스를 2행(Hanbit) Acknowledge 위로 옮기는 순간(포인터가 1행을 벗어나자마자) 목록이 재정렬되어 2행이 위로 올라가고, 포인터 밑에는 3행(Daon Retail) Acknowledge가 옴 → 클릭하면 Daon이 Ack되고 Hanbit는 ESCALATED로 남음. 대기 0.7초/1.5초, 머문 시간 50ms~1초 4회 모두 재현, 빌드본에서도 재현 | h3-1440-move-next-700-300, prod-1440-move-next |
| H3-c | 목록 Ack → Undo | 390·1440 | 통과 | 토스트 Undo 1번 → "Acknowledge undone in Mirae Pay › Core › Payments API · paging continues", 3 open → 4 open. 토스트 Undo를 빠르게 두 번 눌러도 다른 버튼이 눌리지 않음 | h3-390-undone |
| H3-d | 서로 다른 두 행을 일부러 빠르게 Ack | 390·1440 | 통과 | 0.7초 간격으로 1행·2행을 각자 자리에서 누름 → 둘 다 Ack(2 open). 390은 0.25초 간격도 둘 다 됨, 1440은 0.25초 간격이면 두 번째가 무시됨(버튼 잠김) — 0.6초 넘으면 정상 | h3-390-two-rows, h3-1440-two-rows |
| H3-e | 오래된 목록에서 Ack (다른 사람이 먼저 바꿈) | 390·1440 | 통과 | 행에 "Changed since you loaded this list · not acknowledged" + Reload. Ack되지 않음, Reload 후 정상 버튼 복귀 | h3-390-409, h3-1440-409 |
| H4-a | P1-2 패널 Ack에 Undo 없음 | 390·1440 | 통과 | Ack → 그 자리에 "Acknowledged ✓ · Undo", 토스트에도 Undo, 목록 행에도 Undo. 호출 줄이 "Paging stopped at 03:16 — acknowledged by Haeun"으로 바뀌고 "→ call Yuna…" 사라짐, Escalation 카드도 "stopped at step 1/3" | h4-390-1-acked |
| H4-b | P1-2 같은 자리에 Resolve | 390·1440 | 통과 | Resolve…는 약 5.3초 뒤에 나타남. 80ms 두 번 탭은 1건만 Ack. Resolve…를 누르면 "Resolve this incident in Mirae Pay › Core › Payments API?" 확인 상자, 원래 자리에는 "Keep it open"(기본 포커스), Resolve…를 두 번 탭해도 닫히지 않음. Esc·Keep it open으로 취소, "Resolve incident"로만 RESOLVED | h4-390-resolve-confirm, h4-1440-resolved |
| H4-c | 패널에서 오래된 화면으로 Ack | 390 | 통과 | "Someone else updated this incident. Nothing was changed — reload to see it as it is now." + Reload | h4-390-409 |
| T | P1-3 폰 토스트 깨짐 | 390 | 통과 | 374×65px(이전 195px·12줄), 3줄, 하단 메뉴 위. Undo 52×44. 다크도 정상 | h3-390-gap80-b, dark-390-acked |
| V | P2-5 첫 화면에 인시던트 | 390×740·1440×900 | 통과 | 390×740: 첫 카드(SEV-1 Mirae Pay)와 Acknowledge 버튼(y 609–653)이 하단 메뉴(y 685) 위에 다 보임. 통계는 한 줄 띠로 줄어듦. 1440×900: 4.5행 | a-01-list-390, a-01-list-1440 |
| V2 | P2-4 패널 열면 첫 행 밀림 | 1440·1280·1024 | 통과 | 첫 행 y≈427(이전 605). 통계가 한 줄 띠로 줄어듦 | r-panel-1280, r-panel-1024 |
| K | P2-1 새 화면 첫 Tab | 1440 | 통과 | Skip to content → 로고 → 메뉴 6개 → Filter to… → 테마 → Find by name → « → Only with problems → 트리. /people도 같음. Skip 후 Tab은 본문 첫 링크 | tab-1440-skip |
| R | P2-2 레일 새로고침 깜빡임 | 1440 빌드본 | 통과 | 레일로 접고 새로고침: /incidents, /people, 패널 주소에서 프레임마다 본문 x=45로 일정(약 90프레임, CPU 6배 느리게 해도 동일). 272→45 튐 없음 | rail-prod-1440 |
| O | P2-3 "open" 두 뜻 | 390·1440 | 통과 | 탭 이름이 Active로 바뀜. Daon›Commerce›Checkout: 제목 "1 listed · 0 open · 1 acknowledged", OPEN 0, Active 1, "Outside this view: 4 open … · 2 acknowledged", 배지 4 (0+4). Mirae: 1 open + Outside 3 = 4. My customers: 2 + 2 = 4. 범례도 같은 정의 | open-390-…checkout |
| F | Ctrl/⌘K "Filter to…" 없음 | 1440·390 | 통과 | Ctrl+K·⌘K·상단 버튼으로 열림, Esc 닫힘. "checkout" → "2 customers have a match … Nothing is selected" + Mirae Pay › Core › Checkout / Daon Retail › Commerce › Checkout 두 줄(고객 이름 굵게), Enter만으로는 아무것도 선택 안 됨. ↓ Enter → `?customer=mirae&project=core&service=checkout`. 없는 이름은 "No customer, project or service starts with …". /people에서도 그 화면 필터로 적용. 폰: 돋보기 44×44 → 전체 화면, 결과 줄 52px, 둘째 줄 탭 → Daon 필터 | k-1440-1-checkout, k-390-1-checkout |
| L | P2-7 범례 문구 | 1440·390 | 통과 | 기본 접힘("What do these mean?"). "OWN STEPS — This project or service has its own call order instead of the customer's", 숫자는 "Open incidents here: triggered or escalated, and nobody has acknowledged them yet". 폰 시트에도 같은 링크 있음 | legend-1440, sheet-390-legend |
| S | P2-8 폰 필터 줄이 스크롤로 사라짐 | 390 | 통과 | 400px 내려도 Showing 줄이 위에 붙어 있음 | r-390-scrolled-filter |

### Acknowledge 안전 추가 시도

| 시도 | 폭 | 결과 | 관찰 |
|---|---|---|---|
| 느린 두 번째 누름(0.7~1.5초), 같은 자리 | 1440 목록 | P2-A | Acknowledge(x1303–1403) 오른쪽 절반 자리에 행의 Undo(x1351–1403)가 생김. 0.6초가 지난 두 번째 클릭은 Undo로 들어가 Ack가 취소되고 호출이 계속됨(토스트 "Acknowledge undone … paging continues"는 뜸). 0.3·0.55초는 무시됨 |
| 느린 두 번째 탭(1~1.5초), 같은 자리 | 390 패널 | P2-A | Ack 후 줄이 24px 올라오며 Undo(297–361 × 517–561)가 직전 탭 지점(294, 563) 바로 옆에 옴. 터치 보정으로 Undo가 눌려 취소됨. 0.3·0.7초는 무시됨. 5초 뒤에는 그 자리 근처가 "Undo acknowledge"라 같은 결과. 390 목록은 Undo가 옆(x155–219)에 있어 해당 없음 |
| Ack 직후 스크롤해서 다음 행 버튼을 손가락 밑으로 | 390 | 통과 | 0.3초 뒤 탭은 무시, 0.8초 뒤 탭은 그 행을 Ack(의도한 동작으로 봄) |
| Ack 직후 SEV 필터 변경 | 1440 | 통과(참고) | 목록이 바뀌면 고정이 풀림. 0.2초 뒤 같은 자리 클릭은 무시, 0.8초 뒤에는 그 자리에 온 다른 인시던트가 Ack됨 — 사용자가 직접 목록을 바꾼 경우라 결함으로 보지 않음 |
| 키보드: J → A, A (0.1·0.8·2초) | 1440 | 통과 | 1건만 Ack. 두 번째 A는 아무것도 안 함(취소도 안 됨). 포커스는 그 행 제목에 유지 |
| 키보드: Ack 버튼에 포커스 → Enter/Space 반복 | 1440 | 통과 (P3-A) | 1건만 Ack. 다만 Enter 직후 포커스가 문서 맨 위(body)로 떨어져 Undo까지 Tab으로 처음부터 가야 함 |
| 5초 고정이 끝난 뒤 같은 자리 | 390·1440 | 참고 | 5초 뒤 행이 Ack'd 묶음으로 내려가고 그 자리에 다음 인시던트의 Acknowledge가 옴(390×740에서는 토스트가 9초간 그 자리를 덮음). 설계대로이나 P1-A 수정 때 함께 볼 것 |

### 회귀 점검 (이전 통과 항목)

| 시나리오 | 폭 | 결과 | 관찰 |
|---|---|---|---|
| 시트로 타이핑 없이 Daon Retail › Commerce › Checkout | 390 | 통과 | 4탭, `?customer=daon&project=commerce&service=checkout`, 시트 안 44px 미만 없음 |
| Only with problems | 1440 | 통과 | 14곳 → 5곳(Mirae Pay, Daon Retail, Hanbit, Kumho Clinic, Lumen Bank), "1 of 7 / 4 of 7", 목록·주소 안 바뀜 |
| 딥 링크 새로고침·뒤로·앞으로 | 1440 | 통과 | 필터+패널 주소 새로고침 유지, Copy link는 필터 뺀 주소, 뒤로 2번(패널→필터 목록→전체)·앞으로 2번 일치, Esc로 패널만 닫힘 |
| 로그아웃 상태 링크 | 390 | 통과 | `/login?next=…`로 이동, 다른 화면·`/api/…`도 전부 로그인으로 |
| Not found | 1440 | 통과 | 없는 고객, 없는 id, 다른 고객 경로+남의 id, 프로젝트 불일치, `..`·`%2e%2e`·`....`·`<script>` id, `?customer=..` 모두 같은 "Not found — There is nothing to show at this address", 메뉴·트리 유지 |
| 트리가 내용을 밀어냄 | 1440·1280·1024 | 통과 | 1440: 트리 272 + 본문, 1280·1024: 패널 열면 45px 레일. 페이지 가로 스크롤 없음 |
| 스텁 화면 필터 유지, Settings | 390 | 통과 | /people이 Daon Retail › Commerce 유지, Settings는 "MSP-wide settings · all 14 customers" |
| 터치 44px, 가로 스크롤, 콘솔 오류 | 390 | 통과 | 목록 화면 44px 미만 0개, scrollWidth 390, 앱 오류 0건(샌드박스에서 Google Fonts 요청만 실패) |

### 문제 목록

| 등급 | # | 문제 | 재현 |
|---|---|---|---|
| P1 | A | 데스크톱에서 한 건 Ack한 뒤 바로 아래 행의 Acknowledge로 마우스를 옮기면, 포인터가 Ack한 행을 벗어나는 순간 목록이 재정렬되어 목표 버튼이 한 칸 위로 도망가고 그 자리에 그다음 인시던트(다른 고객)의 Acknowledge가 온다. "연달아 두 건 Ack"라는 가장 흔한 동작에서 엉뚱한 고객의 인시던트가 Ack된다. 이전 P1-1과 같은 피해, 다른 경로 | 1440, `/incidents` → Mirae Pay 행 Acknowledge 클릭 → 0.7~1.5초 뒤 Hanbit 행 Acknowledge로 마우스 이동 → 클릭 → Daon Retail이 Ack됨, Hanbit는 ESCALATED 그대로 (h3-1440-move-next-700-300). 빌드본 동일 |
| P2 | A | Undo가 방금 누른 Acknowledge 자리(또는 바로 옆)에 생긴다. 0.6초 보호 구간이 지난 "눌렸나?" 식의 두 번째 누름이 Ack를 취소한다(호출 재개 — 안전한 쪽이지만 사용자는 Ack했다고 믿고 잠든다) | 1440 목록: Acknowledge 버튼 가운데를 0.7초 간격으로 두 번 클릭. 390 패널: Acknowledge를 1~1.5초 간격으로 두 번 탭 |
| P2 | B | 패널이 열린 상태(1440·1280)에서 한 건이 Ack되면 Action 열이 넓어져 표가 750px/688px로 넘친다. 다른 행의 버튼이 "Ackno"로 잘리고, Ack한 행의 Undo는 표를 옆으로 밀어야 보인다 | 1440 또는 1280, 패널 주소에서 Acknowledge (h4-1440-3-after-hold, clip-1280-panel-acked) |
| P3 | A | Ack 버튼을 Enter/Space로 누르면 포커스가 body로 떨어진다(Undo로 가려면 처음부터 Tab) | 1440, 행의 Acknowledge에 포커스 → Enter |
| P3 | B | 이전 P3-1(패널 제목 2줄·둘째 줄이 "›"로 시작, 도착 시 제목의 굵은 파란 테두리), "Only with problems" 옆 숫자 설명 없음은 그대로 | r-panel-1024, a-01-list-1440 |

### 판정

**머지 보류 — P1 1건(P1-A).** 이전 P1 3건(같은 자리 두 번 탭, 패널 Undo·Resolve, 폰 토스트)과 P2 8건 중 확인 대상 전부가 고쳐졌고 회귀는 없다. 그러나 데스크톱에서 Ack 후 다음 행으로 마우스를 옮기면 다른 고객의 인시던트가 Ack되는 경로가 새로 확인됐다(4/4 재현, 빌드본 포함). 수정 방향 제안: 포인터가 행을 벗어났다고 바로 재정렬하지 말고 5초(또는 포인터가 목록 밖으로 나갈 때)까지 순서를 유지. P1-A 수정 후 H3-b와 "Ack 안전 추가 시도" 표만 재실행하면 됨. P2-A·P2-B는 같은 PR에서 처리 권장(P2-A는 Undo를 Acknowledge가 있던 자리와 겹치지 않게 두면 해결).

점검 한계: 목 서버에 목록 자동 갱신(12초 tick)·다른 사람의 Ack로 인한 재정렬이 없어 "고정 중 서버가 목록을 바꾸는 경우"는 못 봄. 터치는 Playwright 에뮬레이션(실기기 아님). 대비 4.5:1은 눈으로만 확인. 샌드박스에서 Google Fonts가 막혀 Space Mono는 대체 글꼴로 렌더링됨.

## Console 범위 틀 최종 점검 — 2026-11-10

대상: `apps/console` (feat/console-scope, 커밋 `de84c34` = `acfb425` + origin/main 문서 PR #6 병합). 수정한 쪽과 무관한 독립 점검. 빌드본을 직접 기동(`next build` → `E2E_ALLOW_MOCK=1 MOCK_API=1 next start -p 3119`, 시나리오마다 재기동해 Ack 상태 초기화, 34곳은 `MOCK_CUSTOMERS=34`)하고 Playwright로 1440×900·1280×900·1024×768(마우스), 390×740·390×844(터치)를 조작했다. 마우스는 곡선 경로로 12ms 간격 이동. 모든 Ack/Undo/Resolve 구간에서 프레임마다 각 행의 x·y·폭·높이와 행 순서를 기록해 변화를 셌고, 결과는 화면이 아니라 새 세션으로 다시 읽은 서버 상태로 확인했다. 캡처: `docs/qa/shots/console-scope/qa-1110c/` (gitignore 대상, 로컬 전용).

### 통합 (origin/main 병합 뒤)

| 항목 | 결과 |
|---|---|
| 병합 | 충돌 없음(문서만 추가·변경, `package-lock.json` 변화 없음) |
| `npm test` | 통과 — console 76, core 81, design-system 83, ingest 32 (합 272), db 스키마 검사 통과 |
| `npm run typecheck` | 통과 (console, core, design-system, ingest) |
| console `eslint .` | 통과 (경고 0) |
| `next build` | 통과 |
| Playwright (3107) | 81 / 81 통과 |

### 이전 실패 항목 재실행

| # | 이전 문제 | 폭 | 결과 | 측정·관찰 | 캡처 |
|---|---|---|---|---|---|
| P1-A | 1행 Ack 뒤 2행 Acknowledge로 이동해 클릭 (0.3 / 0.7 / 1.5초) | 1440 | 통과 | 3회 모두 포인터 밑은 2행(Hanbit) 버튼, 서버에서도 Mirae Pay·Hanbit만 Ack, Daon은 Triggered 그대로. 행 이동 0건 | A1-700 |
| P1-A | 1·2·3행 연달아 Ack (간격 0.65초, 0.2초) | 1440 | 통과 | 두 속도 모두 세 건이 각자 Ack, 미매핑 계정 행만 Triggered. 행 이동 0건. 14초 더 기다려도 재정렬 없음 | A2-three |
| P1-A | 패널이 열린 상태에서 목록 1행 → 2행 | 1440·1280 | 통과 | Mirae Pay·Hanbit Ack, 행 이동 0건, 표 넘침 0px | B-panel-1440, B-panel-1280 |
| P1-A | 스크롤한 뒤 1행 → 2행 | 1440×700 | 통과 | 300px 내린 상태에서 동일. 행 이동 0건 | C-scrolled |
| P1-A | 필터를 켠 상태 (SEV-2, 고객=Daon) | 1440 | 통과 | SEV-2: Hanbit → Daon 순서대로 Ack, 목록 밖 두 건은 그대로. 고객 필터: 1건 Ack, "Outside this view: 3 open … · 2 acknowledged" 일치. 행 이동 0건 | D-filter |
| 행 고정 | Ack / Undo(행 메뉴, 토스트) / Resolve(패널) 뒤 행 위치 | 1440·1280·390 | 통과 | 모든 구간에서 어떤 행의 상자도 변하지 않음(프레임 기록 0건, 전후 비교 일치). Resolve한 행은 제자리에 "Resolved ✓", 다른 사람이 바꾼 행도 제자리 | B2-resolved-1440, X2-others |
| 재정렬 줄 | "N acknowledged in place · Re-sort" | 1440·390 | 통과 | 1·2·3건마다 숫자 일치. Undo하면 줄이 사라지고, 재정렬 뒤 Undo는 "1 reopened in place", Resolve는 "1 no longer in this list". Re-sort를 눌렀을 때만 순서가 바뀜(Ack'd 묶음으로 이동). 더블클릭해도 한 번만 정렬되고 그 자리에는 아무것도 없음. 패널 열고 닫기·14초 대기로는 정렬되지 않음 | A2-resorted, F-resorted |
| P2-A | Undo 위치, 같은 자리 느린 두 번째 누름 | 1440 목록 | 통과 | Ack 자리(x1303–1403)에 0.3·0.7·1.5·3.0초 뒤 다시 눌러도 아무 일 없음(그 자리는 글자뿐, 패널도 안 열림). Undo는 "⋯"(x1199–1231) → "Undo acknowledge"(행 아래쪽에 뜸), 토스트, 패널 링크 세 곳. "⋯" 더블클릭은 열렸다 닫힐 뿐 Undo에 닿지 않음 | E-menu |
| P2-A | 같은 자리 느린 두 번째 탭 | 390 목록·패널 | 통과 | 목록: 0.15·0.7·1.5·3.0초 탭 모두 무시, 1건만 Ack. "⋯"는 카드 반대쪽(x315–359, 44×44). 패널: 0.3·1.0·1.5·2.5초 탭 모두 무시, "Undo acknowledge"는 왼쪽 아래(x29–141)로 Ack 버튼(x228–361)과 떨어져 있음 | M1-acked-390, M3-panel-acked-390 |
| P2-B | 패널 열린 상태에서 Ack 뒤 넘침·잘림 | 1440·1280 | 통과 | 목록에서 Ack, 패널에서 Ack, Resolve 뒤 모두 표 넘침 0px, 잘린 버튼·글자 0개, 문서 가로 넘침 0 | B2-panel-acked-1280 |
| P3-A | 키보드 Ack 뒤 포커스 | 1440 | 통과 | Enter 뒤 포커스가 그 행의 "Acknowledged ✓"에 남음. Shift+Tab → "⋯" → Enter → 메뉴 항목 → Enter로 Undo, 포커스는 돌아온 Acknowledge 버튼. Enter 3번·A 3번을 쉬지 않고 눌러도 1건만 Ack | K1-focus |
| 409 | 다른 세션이 먼저 바꾼 행·패널 | 1440 | 통과 | 행: "Changed since loaded" + Reload / "Not acknowledged", Ack 자리는 비어 있고 행 이동 없음, Reload 뒤 제자리에서 Ack'd. 패널: "Someone else updated this incident. Nothing was changed…" + Reload. 오래된 패널의 Escalate now도 같은 안내(호출 안 됨) | K2-409 |
| 패널 Resolve | Ack 뒤 5초, 확인 상자 | 1440·1280·390 | 통과 | Resolve…는 약 5.3초 뒤에 나타남. 누르면 확인 상자, 기본 포커스 "Keep it open", 같은 자리 두 번째 누름으로는 닫히지도 Resolve되지도 않음. "Resolve incident"로만 Resolved | B2-resolve-ask-1280, M3-panel-ask-390 |

### 엉뚱한 인시던트를 Ack/Undo/Resolve하려는 새 시도

| # | 시도 | 폭 | 결과 | 관찰 |
|---|---|---|---|---|
| X1 | 패널을 연 채 J → A | 1440 | 통과(참고) | 포커스가 패널 안이면 J·A 무시. 목록 쪽을 누른 뒤에는 포커스된 행이 Ack되고 토스트가 경로를 말함. 패널에 보이는 인시던트가 아니라 포커스된 행 기준이라는 점만 기억할 것 |
| X2 | 내가 움직이는 동안 다른 세션이 1행 Ack, 3행 Resolve | 1440 | 통과 (P3-D) | 1행은 제자리에서 Ack'd로 바뀌고 내 2행 클릭은 2행에 적용. 3행 Acknowledge를 누르면 "Not acknowledged" + Reload, Reload 뒤 제자리에 "Left this list". 행 이동 0건. 다만 그 행은 빨간 TRIGGERED 배지와 "next: call all 3…" 문구가 그대로 남음 |
| X3 | Ack 뒤 창 폭을 바꿈 (-1, -40, +60px) | 1440 | 통과(참고) | -1·-40px은 변화 없음. +60px은 Ack한 행 높이가 99→79.5로 풀리며 아래 행이 20px 올라옴(사용자가 창을 바꾼 경우). 2행 버튼 자리에는 버튼이 아닌 빈 칸이 옴 |
| X4 | 1행 Ack → 2행 패널 열기 → Esc → 2행 Acknowledge 자리 클릭 | 1440 | 통과 | 순서·y 좌표 그대로, 그 자리는 여전히 2행 버튼 |
| X5 | A 키를 누른 채 유지(40회 반복), 패널 Acknowledge에서 Enter를 8초 유지 | 1440 | 통과 | A: 1건만 Ack, 오류 문구 없음. Enter: Acknowledge → 글자 → Resolve… → 확인 상자 "Keep it open" → 닫힘에서 멈춤. Resolve되지 않음 |
| X6 | 1·2행 Ack 뒤 토스트 Undo, 재정렬된 행의 Undo 항목 더블클릭 | 1440 | 통과 | 토스트는 마지막 것(Hanbit)을 이름으로 말하고 그것만 취소. 재정렬 뒤 Mirae Pay 행 Undo → 그 행만 Triggered, 두 번째 클릭은 빈 칸에 떨어짐, 순서 유지 |
| X7 | 16px 고정 스크롤바(Windows식) | 1440×760 | 통과 | 표 폭 변화 없음, 행 이동 0건, 2행 클릭은 2행에 적용 |
| X8 | 느린 네트워크(지연 0.9초): 2행 제목 클릭 직후, 패널이 바뀌기 전에 패널 Acknowledge | 1440 | 통과 | 누른 순간 화면에 보이던 Mirae Pay가 Ack되고 토스트도 Mirae Pay. 바뀐 패널(Hanbit)은 Acknowledge 그대로 |
| X9 | Ack 뒤 스크롤해서 다음 카드 버튼을 누름 | 390 | 통과 (P3-C) | 버튼이 y≈500이면 0.3·0.9초 모두 그 카드(Hanbit)가 Ack. 버튼이 토스트 밑(y 611–676)에 오면 탭이 토스트에 먹혀 아무것도 Ack되지 않음 |
| X10 | 패널 409 직후 같은 자리 | 1440 | 통과(참고) | 409면 Resolve…가 5초 대기 없이 바로 나옴. 확인 상자를 거치므로 한 번 더 눌러도 Resolve되지 않음 |

### 회귀 점검

| 시나리오 | 폭 | 결과 | 관찰 |
|---|---|---|---|
| 시트로 타이핑 없이 Daon Retail › Commerce › Checkout | 390×844 | 통과 | 4탭, `?customer=daon&project=commerce&service=checkout`, "Outside this view: 4 open (1 from an unmapped account) · 2 acknowledged" |
| Only with problems (34곳) | 1440 | 통과 | 34곳 → 5곳(Mirae Pay / Daon Retail, Hanbit Logistics, Kumho Clinic, Lumen Bank), "1 of 7 / 4 of 27", 주소·목록 7행 그대로. Other customers 27곳은 이름순(Byeol Media … Zio Fashion) |
| Ctrl/⌘K | 1440 | 통과 | "checkout" → 두 고객 안내 + 두 줄, Enter만으로는 선택 없음, ↓↓ Enter → Daon 필터. ⌘K도 열림, Esc 닫힘 |
| 딥 링크 새로고침·뒤로·앞으로 | 1440 | 통과 | 필터+패널 주소 새로고침 뒤 패널 유지, 뒤로 2번(필터 목록 → 전체), 앞으로 2번 뒤 같은 패널 |
| Not found | 1440 (390은 없는 고객 경로만) | 통과 | 없는 고객(쿼리·경로), 없는 id, 다른 고객 경로+남의 id, `..`, `%2e%2e`, `<script>` 모두 같은 "Not found", 메뉴·트리 유지 |
| 트리가 내용을 밀어냄 | 1440·1280·1024 | 통과 | 1440: 트리 272 + 본문 1168(패널 442 포함, 표 688). 1280: 목록은 트리 272 + 본문, 패널 열면 45px 레일. 1024: 45px 레일. 전부 문서 가로 넘침 0, 표 넘침 0 |
| 가로 넘침 | 390 | 통과 | /incidents, Resolved 탭, 패널, /people, /customers, /settings, /monitoring, /oncall, Not found, 필터 목록 모두 scrollWidth 390 |
| 첫 화면에 첫 인시던트 | 390×740·1440×900 | 통과 | 390: 첫 카드 Acknowledge y 618–662, 하단 메뉴(685) 위. 1440: 첫 행 y 491, 4행까지 보임 |
| Customers 메뉴(스텁) | 1440·390 | 통과 | 상단·하단 메뉴에 Customers, 트리와 필터 줄 유지, "This list will show Daon Retail › Commerce", 주소에 필터 유지 |
| 다크, 콘솔 오류 | 1440 | 통과 | Ack한 행·메뉴·재정렬 줄·토스트 다크 정상. 앱 오류 0건(샌드박스에서 Google Fonts 요청만 실패) |

### 보안 재검토 (`git diff cdc5a1c..HEAD -- apps packages`, 읽기 전용)

| # | 항목 | 결과 | 확인 |
|---|---|---|---|
| S-3 | `next=` 검증 (`lib/safe-next.ts`) | 통과 | 실행 중인 `/auth/dev-login`에 40개 값 시도. `/\evil`, `/%5Cevil`, `/%255Cevil`, `//evil`, `/%2f%2fevil`, 2~4겹 인코딩, `/%09/evil`, `/%2509/evil`, `/%0a/`, `/%0d%0aSet-Cookie:`, `/%00/`, `/.//evil`, `/./%2fevil`, `/..%2f%2fevil`, `https:evil`, `https:/evil`, `https://evil`, `javascript:`, U+2028, U+0085, 앞 공백, 빈 값은 전부 `/incidents`로. 유니코드 빗금(U+2215, U+FF0F, U+2044, U+FF3C)과 `/@evil`, `/;@evil`은 퍼센트 인코딩된 같은 출처 경로로만 감. `next`를 두 번 주면 첫 값만 사용. Location이 다른 호스트를 가리킨 경우 0건. 로그인 화면의 dev 링크도 같은 검사를 거쳐 나쁜 값은 `next` 없이 출력 |
| S-4 | Escalate에 If-Match | 통과 | 서버 액션이 id·version을 검증해 `If-Match`로 보냄(ack·resolve와 동일, 단위 테스트 있음). 실제 화면에서 오래된 패널의 "Escalate now"는 409 안내만 뜨고 상태 변화 없음 |
| R-4 | 응답 헤더 (`curl -I`) | 통과 | /login, 리다이렉트(/incidents, /api/x), /auth/dev-login, 404 모두 CSP(`frame-ancestors 'none'`, `object-src 'none'`, 원격 스크립트 없음, 빌드본에 `unsafe-eval` 없음), X-Frame-Options DENY, Referrer-Policy, nosniff, Permissions-Policy, HSTS. 세션 쿠키 HttpOnly · SameSite=Lax |
| — | 그 밖의 변경 | 통과 | 추가된 코드에 `dangerouslySetInnerHTML`·`eval`·새 외부 요청·새 환경 변수·저장소 사용 없음. 행 메뉴·재정렬은 화면 상태뿐이고 서버 호출은 기존 액션(세션 확인 → 입력 검증 → API) 그대로. 로그인 없는 POST는 /login으로 |
| 참고 | [차단] 아님 | — | `X-Powered-By: Next.js` 헤더가 나감(`poweredByHeader: false` 권장). `next=` 값의 쿼리에 `//`가 있으면(예: `?q=http://…`) 안전한 쪽으로 `/incidents`로 떨어짐. CSP의 `script-src 'unsafe-inline'`은 이전과 같음(nonce는 다음 단계) |

### 문제 목록

| 등급 | # | 문제 | 재현 |
|---|---|---|---|
| P1 | — | 없음 | — |
| P2 | — | 없음 | — |
| P3 | C | 폰에서 토스트(약 9초)가 화면 아래 띠(y 611–676)를 덮는다. 방금 Ack한 카드의 "Acknowledged ✓"와 "⋯"가 가려지고, 그 띠에 온 다른 카드의 Acknowledge는 눌러도 반응이 없다(Ack되지 않음 — 안전한 쪽). Undo 직후에는 첫 카드의 Acknowledge가 "Acknowledge undone" 토스트 밑에 있어 다시 누르려면 ×를 먼저 눌러야 함 | 390×740, 첫 카드 Acknowledge → 190px 스크롤 → 다음 카드 Acknowledge 탭 (M1-acked-390) |
| P3 | D | 다른 사람이 Resolve해 목록에서 빠진 행이 "Left this list"라고만 하고 빨간 TRIGGERED 배지·"next: call…" 문구는 그대로다. 아직 호출 중인 것처럼 읽힘. 배지를 흐리게 하거나 "Resolved by someone else"로 | 1440, 두 세션: B가 3행 Resolve → A가 3행 Acknowledge → Reload (X2-others) |
| P3 | E | Ack 뒤 포커스가 놓이는 "Acknowledged ✓" 글자에서 Space를 한 번 더 누르면 페이지가 약 290px 스크롤된다(Enter는 아무 일 없음) | 1440, Acknowledge에 포커스 → Space → Space |
| P3 | F | 패널에서 Ack하면 주 버튼 줄의 위치가 바뀐다(1280: y 409 → 357, 1440: 455 → 471 → 431, 390: 541 → 517). 그 자리에 누를 수 있는 것이 오지는 않음 | 패널 주소에서 Acknowledge (B2-panel-acked-1280) |
| P3 | B | 이전 P3-B 중 패널 도착 시 제목의 굵은 파란 포커스 테두리는 그대로 | R-1280-panel |

### 판정

**머지 가능 — P1 0건, P2 0건, [차단] 0건.** P1-A는 고쳐졌다: 1행 Ack 뒤 2행으로 옮겨 누르면 2행이 Ack되고(0.3/0.7/1.5초, 패널 열림, 스크롤, 필터, 세 건 연속 모두), Ack·Undo·Resolve 어느 구간에서도 행 상자가 움직이지 않았으며 재정렬은 Re-sort·탭·필터·검색 변경 때만 일어난다. P2-A(Undo가 Ack 자리와 떨어짐)·P2-B(패널 옆 넘침)도 통과, 새로 시도한 10가지 경로에서 엉뚱한 인시던트가 Ack/Undo/Resolve된 경우는 없었다. P3 5건은 백로그. 남은 관문은 사용자 승인.

점검 한계: 목 서버에는 새 인시던트가 들어오는 자동 갱신이 없어 "N new · Show" 줄은 화면에서 못 봄(단위 테스트만 있음). 터치는 Playwright 에뮬레이션이고 폰 스크롤은 휠 입력으로 대신함. 대비 4.5:1은 눈으로만 확인. 샌드박스에서 Google Fonts가 막혀 Space Mono는 대체 글꼴로 렌더링됨.

---

## Console Call order 점검 — 2026-11-11

대상: `apps/console` Call order 화면 (feat/console-call-order, 커밋 `7b636ae`). 만든 쪽과 무관한 독립 점검이며 제품 코드는 고치지 않았다. 빌드본을 직접 기동(`next build` → `E2E_ALLOW_MOCK=1 MOCK_API=1 next start -p 3120`, 시나리오 묶음마다 재기동해 목 상태 초기화, `/auth/dev-login`으로 로그인)하고 Playwright로 1440×900·1280×800(마우스·키보드), 390×844(터치)에서 밟았다. 판정은 화면과 캡처를 직접 보고 했다. 캡처: `docs/qa/shots/console-call-order-check/` (gitignore). 보안 검토는 `/home/claude/alarmops-security-review-callorder.md`.

### 준호 (1440, 키보드 우선)

| 시나리오 | 결과 | 클릭/키 | 관찰 |
|---|---|---|---|
| Mirae Pay의 호출 순서 읽기 (누가·어떻게·언제) | 통과 | 행 열기 1 | "Slack + call on shift in MSP night desk (Haeun now) now → Call Yuna Seo (Mirae Pay) at 10 min → Call everyone in Responders (5) at 15 min → repeat once." Paged (5)·Also notified (4) 이름까지 한 화면. Edit 전 입력 요소 0개 |
| 인시던트 패널 Paged 줄과 일치 | 통과 (P2-A) | — | Mirae Pay › Core › Payments API 인시던트(03:12 발생): "Slack + call Haeun 03:12 ✓ → call Yuna 03:22 → call everyone in Responders (5) 03:27". 사람·수단·시각(0/10/15분) 모두 일치. 다만 플랜 이름이 다름: 인시던트 "CUSTOM STEPS · URGENT (EDITED)", Call order "Custom, started from Standard (edited)" |
| Edit → 2단계 분 변경 → Save (Mirae Pay) | 통과 | 16키 (열린 패널에서는 4키) | Ctrl K, `mirae`, Enter, Tab×4, Enter, E(2단계 분에 바로 포커스·전체 선택), `8`, Ctrl+Enter, Enter. 확인 상자가 "step 2 10 → 8 min", 바뀌는 4개 서비스, "Not changed: Data platform (own steps)"를 보여 줌. 저장 뒤 패널 닫힘, 포커스는 Mirae Pay 행, 토스트 "Saved for Mirae Pay · step 2 10 → 8 min · 4 services" |
| 이어서 Daon Retail, Hanbit Logistics | 통과 | 15키 / 17키 | 각각 자기 고객에만 저장(2→3, 2→4). 저장 버튼·확인 상자·토스트가 매번 고객 이름을 말함. 공유 로테이션을 쓰는 다른 고객 행은 변화 없음 |
| 엉뚱한 고객에 저장 시도: 편집 중 트리로 다른 고객 | 통과 | — | "Unsaved changes for Mirae Pay" (Save for Mirae Pay / Keep draft and continue / Discard / Cancel). 네 선택 모두 Mirae Pay에만 적용되거나 아무것도 저장 안 됨. 가드가 뜬 상태의 Ctrl+Enter는 무시 |
| 〃 Ctrl/⌘K로 다른 고객 | 통과 | — | 같은 가드. Save를 고르면 Mirae Pay에 저장한 뒤 Daon 목록으로 이동 |
| 〃 목록에서 다른 고객 행 클릭 | 통과 | — | 같은 가드. Discard 뒤 열린 Daon 패널은 읽기 화면, Daon 값 변화 없음 |
| 〃 편집 중 뒤로가기 | 통과 | — | 앱 안 이동이면 가드("Keep draft and go back"), 문서를 새로 불러온 이전 주소로 가면 묻지 않고 초안으로 남김. 어느 경우에도 다른 고객에 저장되지 않음 |
| 〃 Mirae 초안을 둔 채 Daon 편집 | 통과 | — | Daon 편집기는 Daon 값(2분)으로 열리고 저장 버튼은 "Save for Daon Retail". Mirae 초안은 "Draft for Mirae Pay" 줄에 따로 남음 |
| 편집 중 인시던트 Ack하고 돌아오기 (초안 이어가기) | 통과 | 클릭 5 | 메뉴 Incidents → Keep draft → Acknowledge → Call order → Resume. 2단계 6분이 그대로, 문장에 "at 6 min was 10 min". 새로고침 뒤에도 패널 안에 초안 줄이 남고 E로 이어짐. Call order 밖(Incidents)에서는 초안이 있다는 표시 없음(P3) |
| 서비스 → 고객 전체로 넓히기 | 통과 | 클릭 3 | Orders API 편집 → "Edit the whole customer instead…" → 상자가 넓어지는 범위(2개 서비스), 닿지 않는 곳(Orders API, own steps)을 말하고 기본 포커스는 "Stay on …". 넓힌 뒤 헤더·저장 버튼이 "Hanbit Logistics", "← Back to Orders API" 있음. 저장 확인 상자에 "Wider than the row you opened". 서비스에서 고치던 값은 넘어가지 않고 그 서비스 초안으로 남음 |
| 상속 서비스에 own steps 만들기 | 통과 | 3키 (E, 숫자, Ctrl+Enter) | Mirae Pay › Core › Checkout: 버튼 "Create own steps for …", 저장 버튼 "Save own steps for Mirae Pay › Core › Checkout". 서비스 1개라 확인 상자 없이 저장, 토스트에 Undo. 목록에 OWN STEPS 행이 생기고 고객 패널은 "used by 3 services (Core › Checkout, Data platform keep own steps)" |
| own steps 제거 | 통과 | 클릭 3 | Edit → "Remove own steps of …" → 확인 상자(기본 포커스 "Keep them", "This has no Undo"). 제거 뒤 다시 Mirae Pay를 따름, 고객 단계는 변화 없음 |
| 두 탭에서 같은 고객 편집 (409) | 통과 | — | 먼저 저장한 탭의 값(8분)만 남음. 두 번째 탭: "Changed — reload. Someone else changed the call order of Mirae Pay… Nothing was saved, and your draft is kept", 저장 버튼 비활성. Reload 뒤 NOW SAVED / YOUR DRAFT 두 문장을 나란히 보여 주고 Keep my draft / Discard 선택. 오래된 초안을 Resume해 저장해도 같은 409 |

### 민재 (1440)

| 시나리오 | 결과 | 클릭/키 | 관찰 |
|---|---|---|---|
| UNREACHABLE / AT RISK 고객 찾기 | 통과 | 0 (첫 화면) | 목록 맨 위 두 행이 Kumho Clinic(UNREACHABLE, 빨간 띠), Lumen Bank(AT RISK). 트리 "Other customers"에도 표시, "What do these mean?"에 뜻 설명. Only with problems를 켜면 목록도 5개 고객으로 줄고 "9 customers … are not listed · Show all customers" 안내 |
| 패널에서 이유 이해 | 통과 (P3) | 클릭 1 | Kumho: "Nobody in Responders can be called or texted. Add a staff member or a Pageable customer person." + Paged (0). Lumen: 단계별로 "reaches only Kyungmin Oh, who has no verified …" 3줄 + "nobody on shift from Sat Nov 14 09:00 to Sun Nov 15 09:00 KST". 다만 Lumen 1단계는 "no verified Slack"이라는데 아래 Kyungmin 카드에는 SMS·Call만 not verified로 나옴 |
| Pageable 응답자를 추가해 하나 고치기 | 통과 | 클릭 5 | Kumho 행 → Edit responders for Kumho Clinic → MSP staff 선택(2) → Add to Kumho Clinic. 배너가 바로 사라지고 Paged (3), 목록 행·트리 표시도 갱신, 토스트에 Undo. 고객 사람을 Pageable로 바꾸는 길(선택 상자)도 동작: 전화 없는 사람만 있으면 UNREACHABLE 유지 + 이유, 미확인 전화면 AT RISK |
| Responders에서 사람 제거 | **P1-A** | 클릭 2 | Remove는 확인 없이 바로 실행되고 아래 사람이 같은 자리로 올라온다. 같은 자리를 한 번 더 누르면 다음 사람도 제거됨(아래 문제 목록) |

### 하은 (390, 터치)

| 시나리오 | 결과 | 클릭/키 | 관찰 |
|---|---|---|---|
| 타이핑 없이 Daon Retail › Commerce › Checkout에 누가 호출되는지 읽기 | 통과 | 탭 4 (+1로 패널) | SHOWING → Daon Retail → Commerce → Checkout. 목록에 "YOUR FILTER" 행: Junho, Minjae, Soyeon · Slack → 2 min SMS → 7 min call, "inherits from Daon Retail". 행을 누르면 패널에 문장과 Paged (3) 이름 |
| 폰에서 작은 수정 | 통과 | 탭 3 + 숫자 1 | Create own steps… → 2단계 분(숫자 자판, 글자 16px) → Save own steps for Daon Retail › Commerce › Checkout. 저장 버튼은 화면 아래 고정, 전체 경로가 한 줄에 다 보임. 토스트에 Undo |
| 폰에서 이탈 가드 | 통과 | — | 하단 메뉴·뒤로가기 모두 가드. 버튼 4개 전부 316×44 이상, 가로 넘침 없음. Keep draft 뒤 목록에 "Draft for …" 줄(Resume/Discard 44px), Resume하면 값 유지 |
| 폰에서 고객 수준 확인 상자 · 넓히기 상자 · Responders 편집 | 통과 | — | 확인 상자 358×499, 넓히기 358×538로 화면 안, 버튼 44px. Responders 편집의 선택 상자·Remove·입력도 44px 이상 |

### 신입 (1280)

| 시나리오 | 결과 | 클릭/키 | 관찰 |
|---|---|---|---|
| "Inherited from" 이해 | 통과 | — | "INHERITED FROM Mirae Pay. Checkout has no steps of its own and follows it. Open the call order of Mirae Pay →", 아래 "Where steps come from" 트리에 inherits / OWN STEPS / CUSTOMER STEPS 표시. 바닥 글: "Read only. To change these steps for everything that follows them, open Mirae Pay." |
| "Own steps" 이해 | 통과 (P3) | — | 편집 화면 맨 위 "Creating own steps for … Started from the steps of Mirae Pay. Nothing changes until you save… Mirae Pay itself is not changed." 다만 E 키로 들어가면 2단계 입력으로 스크롤되어 이 설명이 화면 위로 밀려남. 문장 "1 service of … stop following"은 어색 |
| 순서 방식 4가지 | 통과 | — | 각 카드에 한 줄 설명, 쓸 수 없는 방식은 이유와 함께 비활성("Mirae Pay has no rotation of its own"). 방식을 바꾸면 문장이 바로 바뀌고 "was …"로 이전 값 표시. 플랜을 누르면 단계가 바뀌고 "Steps replaced with the Urgent plan. Put my steps back" |
| 분이 늘어나지 않음 (7,7 / 9,7 / 0) | 통과 | — | "Step 3 (7 min) would not come after step 2 (9 min). Fix the minutes to save." 저장 시도하면 해당 입력으로 포커스, 저장 안 됨 |
| 닿는 사람 없음 | 통과 | — | 채널 전부 끔: "Step n: choose at least one of Slack, SMS or Call." Responders 0명(Kumho): "Nobody would be called… add someone to Responders", 저장 안 됨 |
| 단계 전부 지우기 | 통과 | — | 마지막 1단계의 ✕는 비활성. 1단계만 남긴 저장은 가능(확인 상자에 지워진 단계 표시) |
| 13단계 | **P2-B** | — | + Add step이 끝없이 눌림. 15단계가 경고 없이 저장되고, 21단계는 "Could not save: Invalid steps."만 나옴(한도 20이라는 말도, 어느 단계인지도 없음) |
| 반복 99 | 통과 | — | 입력이 한 자리로 잘려 "9", "Repeat must be a whole number from 0 to 5.", 저장 안 됨 |
| 음수·큰 값·문자 붙여넣기 | 통과 (P3) | — | 숫자가 아닌 글자는 입력 단계에서 버려짐: `abc`·전각 `３` → 빈 칸(오류 표시), `99999` → `9999`(0–1440 오류), `12 minutes<script>` → `12`. 그런데 `-5` → `5`, `2.5` → `25`, `1e1` → `11`로 조용히 바뀜(문장의 "was"로만 알 수 있음) |

### 공통 점검

| 항목 | 폭 | 결과 | 관찰 |
|---|---|---|---|
| 저장 뒤 포인터 아래가 움직이지 않음 (단계 저장) | 1440·390 | 통과 | 저장하면 패널이 닫히고 목록 행 순서·y 좌표 유지(Mirae 287, Daon 287, Hanbit 287 그대로). 저장 버튼 자리에는 목록 셀(누르면 읽기 패널)만 옴. 서비스 저장 버튼 더블클릭 → 1번만 저장. 390에서는 토스트 글자가 그 자리에 옴(Undo 버튼은 옆) |
| 〃 (Responders 변경) | 1440·390 | **P1-A** | Remove 뒤 다음 사람의 Remove가 같은 자리에 옴. Add 뒤에는 그 자리에 선택 상자가 옴(해 없음) |
| 저장 라벨은 항상 전체 경로 | 전 폭 | 통과 | "Save for Mirae Pay", "Save for Hanbit Logistics › Fulfilment › Orders API", "Save own steps for Daon Retail › Commerce › Checkout". 확인 상자·가드·토스트·초안 줄도 같은 경로. 가드 안 버튼은 own steps 생성일 때도 "Save for …"(P3) |
| 읽기 먼저 | 전 폭 | 통과 | 패널을 열면 입력 요소 0개. 링크·새로고침은 항상 읽기 화면. Responders도 "Edit responders for …"를 눌러야 입력이 나옴. 단 Responders 편집 중에도 바닥 글은 "Read only until you press Edit."(P3) |
| 레이아웃 | 1440·1280·390 | 통과 (P3) | 가로 넘침 0(390 scrollWidth 390: 목록, 패널, 편집, 가드, 확인 상자, Responders 편집). 1280은 패널을 열면 트리가 레일로 접힘. 1440 편집기의 1단계 선택 상자 글자가 "On shift in MSP night desk (Haeun no"에서 잘림 |
| 터치 44px | 390 | 통과 | 패널·편집·가드·확인 상자·초안 줄·Responders 편집의 버튼·선택 상자·입력 모두 44px 이상(방식 라디오 자체는 13px이고 카드 영역의 누름 범위는 재지 않음) |
| 다크 모드 | 1440·390 | 통과 | 읽기·편집·UNREACHABLE/AT RISK 배너 대비 정상(눈으로 확인, 확인 상자는 캡처만 하고 판정에 쓰지 않음) |
| Incidents 화면과의 일관성 | 1440 | P2-A · P3 | 사람·수단·시각은 일치. 플랜 이름 불일치(P2-A). Incidents는 J/K로 행 이동, Call order는 J/K 없음(Tab만 — 페이지 맨 위에서 Mirae 행까지 23번, Ctrl K를 쓰면 4번). 확인 상자 기본 포커스: Incidents Resolve와 own steps 제거는 안전한 쪽, 단계 저장은 "Save for …" 쪽 |
| 막다른 곳 | 전 폭 | 통과 (P3) | Rotations·Templates 탭은 "Not built yet" 스텁(메뉴·탭 유지). 없는 주소는 같은 Not found인데 Call order 주소에서도 버튼은 "Back to Incidents". 409·검증 오류·가드 모두 빠져나갈 길 있음 |
| 콘솔 오류 | 전 폭 | 통과 | 앱 오류 0건(샌드박스에서 Google Fonts 요청만 실패) |

### 문제 목록

| 등급 | # | 문제 | 재현 |
|---|---|---|---|
| P1 | A | Responders의 Remove가 확인 없이 한 번에 실행되고, 지워진 줄 아래 사람이 같은 자리로 올라와 그 사람의 Remove가 포인터 아래에 온다. 같은 자리를 한 번 더 누르면(1.5초 뒤에도) 다음 사람까지 제거된다. 토스트 Undo는 마지막 한 건만 되돌리고 첫 번째 제거의 Undo는 사라진다. Daon Retail(열린 인시던트 있음)에서 두 번 누르면 MSP staff 0명, "UNREACHABLE … nobody for Daon Retail is reached"가 된다. 이전 Incidents P1-A(Ack 뒤 행이 포인터 아래로 올라옴)와 같은 종류 | 1440: `/c/daon/call-order` → Edit responders for Daon Retail → Junho Park의 Remove 클릭 → 같은 자리 다시 클릭 → Minjae Lee도 제거, Undo는 Minjae만. 390도 같은 배치 (P1-1440-after-first, P1-1440-after-second) |
| P2 | A | 같은 Mirae Pay 단계를 인시던트 패널은 "CUSTOM STEPS · URGENT (EDITED)", Call order는 "Custom, started from Standard (edited)"(편집기에서도 Standard (edited) 선택)라고 한다. 어느 플랜에서 출발했는지 두 화면이 다르게 말함 | `/incidents?customer=mirae` → 인시던트 패널 PAGED 아래 줄 vs `/c/mirae/call-order`의 COMES FROM (A-mirae-incpanel-1440, A-mirae-read-1440) |
| P2 | B | 단계 수 한도가 화면에 없다. + Add step이 계속 눌리고 15단계가 그대로 저장되며(목록 행·토스트가 매우 길어짐), 21단계부터는 "Could not save: Invalid steps."만 나와 무엇을 고쳐야 하는지 알 수 없다 | 1280: `/c/daon/call-order` → Edit → + Add step 12번 → 저장됨. `/c/hanbit/fulfilment/orders-api/call-order` → Edit → + Add step 19번 → Ctrl+Enter (V-15steps-list, V-21steps) |
| P3 | C | 여러 서비스에 걸친 저장 확인 상자("This save has no Undo")의 기본 포커스가 "Save for …"라 Ctrl+Enter 뒤 Enter(또는 Enter를 누른 채)로 저장된다. 같은 화면의 own steps 제거와 Incidents Resolve는 기본이 안전한 쪽 | 1440: 고객 패널 E → 숫자 → Ctrl+Enter → Enter |
| P3 | D | 분 입력이 `-5`→`5`, `2.5`→`25`, `1e1`→`11`로 조용히 바뀐다 | 1280: Edit → 2단계 분에 `2.5` 입력 |
| P3 | E | Call order 목록에 J/K 행 이동이 없다(Incidents에는 있음). 바닥 안내도 "Enter open · E edit"뿐 | 1440: `/call-order`에서 J |
| P3 | F | Responders를 편집하는 중에도 패널 바닥 글이 "Read only until you press Edit." / "Read only. An edit here reaches 3 services." | Edit responders for … 누른 상태 (H-resp-edit-390) |
| P3 | G | 문구: 문장의 "(Haeun now) now →" 반복, "After saving, 1 service of … stop following Mirae Pay", 단계만 추가했는데 "Ordering switched from All at once to Custom, because you changed who a step calls", 플랜을 바꾼 뒤 문장이 "Call was Slack … was on shift in …"로 읽기 어려움 | 각 편집 화면 |
| P3 | H | Lumen Bank 배너는 Kyungmin Oh에게 "no verified Slack"이라는데 Responders 카드에는 SMS·Call만 not verified로 나온다 | `/c/lumen/call-order` (M-lumen-1440) |
| P3 | I | 상속 서비스에서 E 키로 편집에 들어가면 2단계 입력으로 스크롤되어 "Creating own steps for …" 설명이 보이지 않는다(저장 버튼 라벨로는 알 수 있음) | 1280: `/c/mirae/core/checkout/call-order` → E (N-inherited-edit-1280) |
| P3 | J | 1440 편집기 1단계 선택 상자 글자 잘림("(Haeun no") | `/c/mirae/call-order` → Edit (A-mirae-edit-1440) |
| P3 | K | Call order 주소의 Not found 버튼이 "Back to Incidents". 초안이 있어도 Call order 밖에서는 표시가 없음 | `/c/nope/call-order` |

### 판정

**머지 불가 — P1 1건, P2 2건. 보안 [차단] 0건.** 단계 편집의 핵심(읽기 먼저, 전체 경로 저장 라벨, 이탈 가드, 초안, 넓히기, own steps, 409)은 세 폭 모두에서 통과했고, 트리·Ctrl/⌘K·행 클릭·뒤로가기·초안 Resume 어느 경로로도 엉뚱한 고객에 단계가 저장되지 않았다. 막는 것은 Responders 편집의 Remove(P1-A)다: 확인 없이 실행되고 줄이 포인터 아래로 올라와 두 번 누르면 두 사람이 빠지며 고객이 UNREACHABLE이 될 수 있다. P1-A를 고치고(줄 자리를 유지하거나 확인을 받고, Undo를 건마다 남김) P2-A·B를 고치거나 사유와 함께 백로그로 넘긴 뒤 재점검 필요.

점검 한계: 목 API 기준이라 백엔드의 실제 409·검증 문구는 다를 수 있다. 터치는 Playwright 에뮬레이션. 대비는 눈으로만 확인. 샌드박스에서 Google Fonts가 막혀 대체 글꼴로 렌더링됨. Rotations·Templates 탭은 스텁이라 점검 대상이 아님.

---

## Console Call order 재점검 — 2026-11-11

대상: `apps/console` (feat/console-call-order, 커밋 `d9e91b9`, origin/main은 움직이지 않아 병합 없음). 고친 쪽과 무관한 독립 재점검이며 제품 코드는 고치지 않았다. 빌드본을 직접 기동(`next build` → `E2E_ALLOW_MOCK=1 MOCK_API=1 next start -p 3121`, 시나리오 묶음마다 재기동해 목 상태 초기화, `/auth/dev-login`·`?as=operator`·`?as=viewer`)하고 Playwright로 1440×900(마우스·키보드), 390×844(터치)를 밟았다. 판정은 캡처를 직접 보고 했고, 결과는 화면이 아니라 새 세션으로 다시 읽은 서버 상태로 확인했다. 행 위치는 조작 전후 각 행의 상자(y·높이)를 기록해 비교. 캡처: `docs/qa/shots/console-call-order-recheck/` (gitignore). 보안 검토는 `/home/claude/alarmops-security-review-callorder-2.md`.

### 통합

| 항목 | 결과 |
|---|---|
| 병합 | 필요 없음 (`origin/main`에 새 커밋 없음) |
| `npm test` | 통과 — console 156, core 81, design-system 96, ingest 32 (합 365), db 스키마 검사 통과 |
| `npm run typecheck` | 통과 (console, core, design-system, ingest) |
| console `eslint .` | 통과 (경고 0) |
| `next build` | 통과 |
| Playwright (3107) | 118 / 118 통과 (새로 띄운 서버). 첫 실행 때는 3107에 이전 작업이 남긴 서버(09:57 기동, 목 상태가 이미 바뀐 것)가 떠 있어 `reuseExistingServer`가 그것을 잡았고 25건 넘게 실패했다. 새 서버(3122)에서 118/118, 그 서버가 사라진 뒤 3107에서 다시 118/118. 코드 문제가 아니라 실행 환경 문제이나, 남은 서버가 있으면 결과가 틀어진다는 점은 기억할 것 |

### 이전 실패 항목 재실행

| # | 이전 문제 | 폭 | 결과 | 측정·관찰 | 캡처 |
|---|---|---|---|---|---|
| P1-A | Remove를 같은 자리에서 빠르게 두 번 | 1440·390 | 통과 | 90ms 간격 두 번 → 확인 상자 "Remove Junho Park from Responders of Daon Retail?"만 뜨고 기본 포커스 "Keep Junho Park". 서버: 아무도 안 빠짐 | P1A-1440-1-dialog, P1A-390-1-dialog |
| P1-A | 같은 자리 느린 두 번째 누름 (0.7 / 1.5 / 3초) | 1440·390 | 통과 | 세 번 모두 확인 상자 그대로, 포커스도 "Keep …" 그대로, 서버 변화 없음. 확인 버튼은 Remove… 자리와 떨어져 있음(1440: Remove… 1329×747, 확인 481–725×530 / 390: Remove… y 422, 확인 y 500–544) | — |
| P1-A | 확인 버튼 더블클릭, 그 뒤 Remove… 자리 다시 누름 (0.8 / 1.6 / 2.4초) | 1440·390 | 통과 | Junho 한 명만 제거. Remove… 자리에는 "Junho Park · Removed · kept here until you press Done"(누를 것 없음), Undo는 줄 반대쪽(1440 x 1040, 390 x 29–93). 행 이동 0건 | P1A-1440-2-tombstone |
| P1-A | 두 명 제거 뒤 첫 번째 사람 Undo | 1440·390 | 통과 | Junho·Minjae 각자 자기 줄에 Undo. Junho의 Undo(더블클릭) → Junho만 돌아옴, Minjae는 제거된 채. 서버 일치. Undo 자리에는 글자만 옴. 행 이동 0건(1440에서 두 번째 제거 때 아래 세 줄이 1px 내려감) | P1A-1440-4-two-tombstones, P1A-390-5-undo-first |
| P1-A | 범위를 AT RISK로 만드는 제거 | 1440·390 | 통과 | Junho 제거 뒤 Minjae: 확인 상자에 노란 "AT RISK After this, Daon Retail is harder to reach: Step 2 (SMS at 2 min) reaches only Soyeon Choi, who has no verified SMS. Step 3 …". 제거 뒤 목록 행·패널 모두 AT RISK | P1A-1440-3-unreachable-warning |
| P1-A | 범위를 UNREACHABLE로 만드는 제거·역할 변경 | 1440·390 | 통과 | 남은 Pageable 한 명(Soyeon)을 Remove… 또는 Notify only로: 빨간 "UNREACHABLE After this, nobody for Daon Retail is reached if something breaks. … Add someone else first, or keep Soyeon Choi.", 기본 포커스 "Keep Soyeon Choi Pageable". Enter를 누르고 있어도 유지(서버 변화 없음). 명시적으로 확인하면 적용되고 패널·목록이 UNREACHABLE, 토스트 Undo로 복귀 | A3-390-unreachable-warning, A3-1440-unreachable-after |
| P1-A | Notify only로 역할 변경 | 1440·390 | 통과 | 도달에 영향이 있으면 묻고(위), 없으면(Hanbit의 Eunbi Song) 바로 적용 + 토스트 "… is now Notify only for Hanbit Logistics · Undo". 행 이동 0건 | — |
| 행 고정 | Incidents (Ack 두 건, 같은 자리 더블·느린 누름) | 1440·390 | 통과 | 1행 더블클릭 → 2행으로 이동 → 포인터 밑은 2행 버튼, 두 건만 Ack, 행 이동 0건, "2 acknowledged in place · Re-sort". 같은 자리 0.7·1.5·3초 누름은 아무 일 없음. 390 탭 5회도 1건만 | R6-incidents-1440 |
| 행 고정 | Call order 목록 (저장, own steps 생성·제거) | 1440 | 통과 | 저장 뒤 패널이 닫히고 행 순서·위치 유지, own steps 행은 추가되고(17행) 제거 뒤 "follows Mirae Pay again" | — |
| 행 고정 | Responders (제거, Undo, 역할, 409) | 1440·390 | 통과 (P2-B) | Chromium에서는 모든 구간 0~1px. 단 범위 상태가 바뀌는 제거에서는 문서 좌표로 줄이 225~269px 내려가고 브라우저의 스크롤 보정이 화면 위치를 지켜 준 것이다 — 아래 P2-B | A3-390-after-minjae |
| P2-A | 플랜 이름 | 1440·390 | 통과 | 인시던트 패널(두 곳)과 Call order 모두 "Custom, started from Urgent (edited)". 편집기에서도 Urgent (edited)가 선택됨 | P2A-1440-incident, P2A-1440-callorder |
| P2-B | 한도 표시, 12단계 | 1280·390 | 통과 | "Limits: Up to 12 steps · minutes 0–1,440 … · repeat 0–5 · at most 60 notifications … 120 in an hour · "everyone" reaches at most 20 people", "3 of 12 steps", 보내는 수 "7 of 60 … 14 of 120". 12에서 + Add step 비활성 + "12 of 12 steps — that is the limit. Remove a step to add another."(강제로 눌러도 12). 오류는 단계와 고칠 것을 말함: "Step 3 (2 min) would not come after step 2 (2 min). Fix the minutes to save.", "Step 3: "2.5" was not entered — minutes are a whole number from 0 to 1440, digits only. It stays at 2 min.", "Repeat must be a whole number from 0 to 5." | P2B-390-12steps |
| 초안 | 로그아웃하면 초안 삭제 | 1440·390 | 통과 | 편집 중이 아닐 때: Sign out → `/login?signedOut=1`, `ao-…` 키 0개, 쿠키 없음, 뒤로가기는 `/login?next=…`, 다시 로그인해도 초안 없음 | SIGNOUT-1440-login |
| 초안 | 다른 사용자는 이전 사용자의 초안을 못 봄 | 1440·390 | 통과 | 관리자 초안 2개(Mirae Pay, Daon Retail) → 같은 탭에서 로그아웃 없이 operator 로그인 → 초안 줄 0, 키 0, 패널은 저장된 값(10분). 관리자로 돌아와도 돌아오지 않음. 다른 사용자 id로 키를 직접 심어도 안 보임 | DRAFT-1440-operator |
| 로그아웃 | 편집 중 Sign out | 1440·390 | **P2-A** | 가드가 뜨는 것까지는 맞음. 그런데 "Keep draft and sign out" / "Discard changes" / "Save for …" 어느 것을 눌러도 로그아웃되지 않는다(아래 문제 목록) | SIGNOUT-GUARD-1440-Keepdraft |
| 역할 | operator·viewer | 1440·390 | 통과 (P3) | 계정 메뉴에 Operator/Viewer. Edit call order·Create own steps·Edit responders 비활성 + 이유가 글로 보임: "Read only. Changing the call order needs the Admin role. You are signed in as Operator.", "Changing Responders needs the Admin role. …". 입력 요소 0개, E 키·비활성 속성을 지우고 눌러도 편집 화면이 안 열림. viewer는 Acknowledge 비활성, operator는 가능. 관리자의 요청을 operator·viewer 세션으로 다시 보내도 `ROLE_REQUIRED`, 서버 변화 없음 | ROLE-operator-390-resp, ROLE-viewer-390-incidents |
| 409 | Responders 두 탭 | 1440 | 통과 | A가 Junho 제거 → 낡은 B가 Minjae 제거: "Changed — reload. Someone else changed the Responders of Hanbit Logistics while you were editing. Your last change was not applied." 서버 변화 없음, B의 버튼 전부 비활성, Reload 뒤 Junho 줄은 "No longer in Responders · changed by someone else"로 제자리 | 409-resp-B, 409-resp-B-reloaded |

### 회귀 점검

| 시나리오 | 폭 | 결과 | 관찰 |
|---|---|---|---|
| 세 고객 키보드만으로 저장 (Mirae Pay, Daon Retail, Hanbit Logistics) | 1440 | 통과 | Ctrl K → 이름 → Enter → J → Enter → E(2단계 분에 포커스) → 숫자 → Ctrl+Enter → Shift+Tab → Enter. 14~17키. 각자 자기 고객에만 저장(8·3·4분), Ara Games 변화 없음. 확인 상자 기본 포커스가 Cancel로 바뀌어 Enter만으로는 저장되지 않음(이전 P3-C 해결), J/K 행 이동 동작(이전 P3-E 해결) |
| 편집 중 인시던트 Ack하고 돌아와 이어가기 | 1440 | 통과 | Incidents → 가드 "Keep draft and continue" → Ack 두 건 → Call order → "Draft for Mirae Pay · Resume" → 2단계 6분 그대로, 저장 버튼 "Save for Mirae Pay" |
| 서비스 → 고객 전체로 넓히기 | 1440 | 통과 | 넓히기 상자 기본 포커스 "Stay on Hanbit Logistics › Fulfilment › Orders API"(Enter는 머무름). 넓힌 뒤 "Save for Hanbit Logistics" + "← Back to Orders API", 저장 확인에 "Wider than the row you opened". 저장 뒤 고객은 5분, Orders API의 own steps는 그대로 |
| own steps 생성·제거 | 1440 | 통과 | Mirae Pay › Core › Checkout: E → 7 → Ctrl+Enter, "Own steps created for … · 1 service · Undo", 고객은 8분 그대로. 제거 상자 기본 포커스 "Keep them"(Enter는 유지), 제거 뒤 다시 Mirae Pay를 따름 |
| 폰에서 읽기·수정 | 390 | 통과 | 시트 4탭으로 Daon Retail › Commerce › Checkout, "YOUR FILTER" 행 → 패널 문장 + Paged (3) 이름, 입력 요소 0. Create own steps → 2단계 4분(숫자 자판, 16px) → "Save own steps for Daon Retail › Commerce › Checkout". 44px 미만 0개, 가로 넘침 0, 고객 값은 그대로 |
| Ack 안전 | 1440·390 | 통과 | 위 "행 고정 · Incidents" 줄 |
| 콘솔 오류, 가로 넘침 | 전 폭 | 통과 | 앱 오류 0건(샌드박스에서 Google Fonts 요청만 실패), scrollWidth = 화면 폭 |

### 엉뚱한 사람·범위를 제거/강등/저장하려는 새 시도

| # | 시도 | 폭 | 결과 | 관찰 |
|---|---|---|---|---|
| X1 | Remove…에 포커스 두고 Enter 3초, Space 3초 유지 | 1440 | 통과 | 상자가 열리고 "Keep …"으로 닫히기를 반복할 뿐, 아무도 안 빠짐 |
| X2 | 확인 버튼으로 옮겨 Enter 3.5초 유지 | 1440 | 통과 (P3) | 이름이 뜬 Junho 한 명만 제거, 다음 사람 상자는 열리지 않음. 다만 제거 뒤 포커스가 문서 맨 위(body)로 떨어짐 |
| X3 | 묘비 줄: 글자 클릭, Undo 3연타, Undo 자리 0.8·1.5초 뒤 누름, Undo에서 Enter 유지 | 1440 | 통과 (P3) | 글자는 반응 없음. Undo는 한 번만 실행(Junho 복귀), 그 자리에는 글자만 와서 이후 누름은 아무 일 없음. Enter 유지도 한 번만. Undo 뒤에도 포커스가 body로 떨어짐 |
| X4 | 제거 뒤 다른 고객 패널로 나갔다가 예전 Undo 자리 누름·뒤로가기 / 역할 토스트 Undo를 다른 고객 패널에서 누름 | 1440 | 통과 | 나가면 묘비·Undo는 사라짐(안내대로), 예전 자리에는 Hanbit 패널의 글자, Hanbit 변화 없음. 돌아오면 Junho는 제거된 상태. 역할 토스트는 Daon 패널에서 눌러도 "Undone · Eunbi Song is Pageable for Hanbit Logistics again" — 원래 고객에만 적용 |
| X5 | 두 탭: B가 Junho 확인 상자를 띄운 사이 A가 Junho 제거 → B 확인 → B가 Done→Edit 뒤 Minjae 제거 → A가 Undo | 1440 | 통과 (P3) | B의 확인은 "Not found. It may have been removed…"(아무도 안 빠짐), 이어진 Minjae 제거는 "Changed — reload"로 막힘. A의 Undo는 Junho만 복귀. 단 404 뒤에는 B 화면에 Junho가 그대로 남고 Reload 안내가 없음 |
| X6 | 확인 상자가 뜬 채 Ctrl K로 다른 고객 필터, 뒤로가기 | 1440 | 통과 (P3) | 확인 상자 위로 "Filter to…"가 열리고 Hanbit을 고르면 필터가 바뀌며 패널·상자가 닫힘 — 아무도 안 빠짐, Hanbit 변화 없음. 뒤로가기도 상자가 닫히고 변화 없음. 상자가 Ctrl K를 막지는 않음 |
| X7 | 확인 상자가 뜬 채 창을 1440→390으로, 제거 뒤 1380·1280·1024·1440으로 | 1440→390 | 통과 | 상자·이름·기본 포커스 유지(390에서 버튼 316×44). 제거 뒤 폭을 바꿔도 묘비 유지, 예전 Remove… 자리에는 버튼이 오지 않음, 가로 넘침 0 |
| X8 | 제거 직후 스크롤로 다음 사람의 Remove…를 같은 자리로 가져와 0.45초·1.7초 뒤 누름, 상자 뜬 채 두 번 더 | 1440·390 | 통과 | "Remove Minjae Lee from Responders of Daon Retail?"이 이름과 함께 뜨고 기본 포커스 "Keep Minjae Lee". 같은 자리를 더 눌러도 그대로. Minjae는 안 빠짐 |
| X9 | 역할 선택 상자에서 ↓ 12번, ↑↓ 번갈아 6번 | 1440 | 통과(참고) | 도달에 영향 없는 Eunbi는 마지막 값(Notify only)으로 한 번 적용 + 토스트 Undo, 충돌·오류 없음. 확인 없이 바뀌는 것은 설계대로이나 키 한 번으로 호출 대상에서 빠진다는 점은 기억할 것 |
| X10 | 확인 누른 직후(40ms) 다른 두 사람의 Remove…를 연달아 | 1440 | 통과 | 마지막에 누른 사람(Minjae) 이름의 상자 하나만 뜸. 확인하면 Junho·Minjae 각자 묘비+Undo, 세 번째 사람(Sungmin)은 그대로 |
| X11 | Remove…에서 눌러 다른 사람의 Remove…에서 뗌(드래그) | 1440 | 통과 | 아무 일 없음 |
| X12 | Responders 편집 중(묘비 있음) E 키·Edit call order | 1440 | 통과 | Edit call order 비활성 + "Editing Responders of Daon Retail: each change applies at once. The steps stay as they are until you press Edit.", E 무시 |
| X13 | 스크롤 보정이 없는 브라우저 흉내(`overflow-anchor: none`)로 범위 상태가 바뀌는 제거 | 1440·390 | **P2-B** | 아래 문제 목록 |

### 보안 재검토 요약 (`git diff 7b636ae..HEAD -- apps packages`, 읽기 전용)

| 항목 | 결과 | 확인 |
|---|---|---|
| 로그아웃 경로 | 통과 (화면 경로는 P2-A) | GET·HEAD 405, 다른 출처·`Origin: null`·cross-site POST 403(세션 유지), 같은 출처 POST 303 + `ao_session=; Max-Age=0; HttpOnly; SameSite=lax` |
| 초안 키·삭제 | 통과 | 키에 사용자 id, 본문과 불일치하면 버림, 사용자가 바뀌면 읽기 전에 삭제, 로그아웃 때 삭제 |
| Responders If-Match | 통과 | 세 쓰기 모두 버전 전송, 낡은 요청은 409·변화 없음 |
| 서버 액션 검증 | 통과 | 화면과 같은 규칙(12단계, 분 증가, 채널 중복, 닿는 사람, 발송 한도, 이메일·전화 형식) |
| 역할 | [권고] | 화면은 버튼을 끄고, 실제 거부는 API가 함. 콘솔 서버 액션은 세션만 확인한다. 목 API는 `ROLE_REQUIRED`로 거부(확인함) — 실제 백엔드의 역할 검사는 백엔드 PR에서 확인 필요 |
| `?as=` | 통과 | 목 모드에서만(아니면 404, 운영에서는 목 모드 자체가 예외), 알 수 없는 값·`__proto__`는 기본 사용자, 역할은 쿠키가 아니라 API 쪽 |
| 0.6초 가드 | 통과 | 포인터만, 표시한 지점 24px 안만 삼킴. 삼켜지면 "아무 일 없음"이라 Cancel·Keep이 삼켜져도 상태는 안 바뀜. 키보드는 안 막음 |
| 헤더·미들웨어 | 통과 | CSP·XFO·Referrer·nosniff·Permissions·HSTS 유지, 공개 경로는 `/auth/sign-out` 하나만 추가 |
| [차단] | 0건 | [권고] 4건(편집 중 로그아웃 실패, 역할은 백엔드 의존, `X-Forwarded-Host` 신뢰, 404 뒤 Reload 안내 없음) |

### 문제 목록

| 등급 | # | 문제 | 재현 |
|---|---|---|---|
| P1 | — | 없음 | — |
| P2 | A | 편집 중 Sign out을 누르고 가드에서 "Keep draft and sign out", "Discard changes", "Save for …" 중 어느 것을 골라도 로그아웃되지 않는다. 화면은 편집기 그대로이고 세션 쿠키가 남아 `GET /call-order`가 200이다. 한편 브라우저의 초안은 지워진다("Keep draft"를 골랐는데도). 가드의 버튼을 누르는 순간 계정 메뉴가 닫히며 로그아웃 폼이 사라지는 것이 원인으로 보임(`AccountMenu.tsx`). 편집 중이 아닐 때의 로그아웃은 정상. 기존 e2e는 가드의 Cancel만 확인 | 1440·390: `/c/iruda/call-order` → Edit → 2단계 분 변경 → 계정(HK) → Sign out → "Keep draft and sign out" → 주소·화면 그대로, 다시 `/call-order`에 들어가짐 (SIGNOUT-GUARD-1440-Keepdraft) |
| P2 | B | "행이 움직이지 않는다"가 Responders에서는 브라우저의 스크롤 보정에 기대고 있다. 제거·역할 변경으로 고객 상태가 바뀌면(정상 → AT RISK → UNREACHABLE) 패널 위쪽에 상태 띠가 생기고 그 아래 전부가 내려간다. Chromium은 스크롤을 자동으로 맞춰 화면 위치를 지키지만(0~1px), 그 보정을 끄면 Responders 줄이 225~269px(AT RISK), 39px(UNREACHABLE) 움직인다. 스크롤 보정이 없는 것으로 알려진 Safari(아이폰)에서는 이렇게 보일 가능성이 높다. 모든 Remove…가 이름을 넣어 다시 묻고 기본이 "Keep …"이라 엉뚱한 사람이 조용히 빠지지는 않으며, 이번 재현에서 예전 자리에 온 것은 안내 글과 "Add MSP staff…" 선택 상자였다. 409 띠("Changed — reload")도 같은 자리에 생기지만 그때는 버튼이 전부 꺼져 있다. 실기기 확인 필요 | 390 또는 1440, 페이지에 `*{overflow-anchor:none}` 적용: `/c/daon/call-order` → Edit responders → Junho Park 제거 → Minjae Lee 제거(확인) → 줄 전체가 269px/225px 아래로 (A3-390-noanchor-after-minjae) |
| P3 | A | viewer가 폰에서 Incidents 목록의 꺼진 Acknowledge를 보면 이유가 없다(이유는 `title`뿐이라 터치에서는 안 보임). 패널을 열면 글로 나옴 | 390, `?as=viewer`, `/incidents` (ROLE-viewer-390-incidents) |
| P3 | B | Responders에서 키보드로 제거를 확인하거나 Undo하면 포커스가 문서 맨 위로 떨어진다(Incidents는 그 줄에 남음) | 1440: Remove…에 포커스 → Enter → Shift+Tab → Enter |
| P3 | C | 다른 탭에서 이미 제거된 사람을 제거하면 "Not found…"만 나오고 그 사람이 목록에 남으며 Reload 안내가 없다(다음 변경은 409로 막힘) | 두 탭에서 같은 사람 Remove… |
| P3 | D | 확인 상자가 떠 있어도 Ctrl K "Filter to…"가 그 위로 열린다(고르면 패널이 닫힐 뿐 변화는 없음) | Remove… → Ctrl K |
| P3 | E | 3107에 이전 서버가 남아 있으면 Playwright가 그것을 재사용해 무관한 실패가 난다. 시작 전에 포트를 확인하거나 CI에서는 `reuseExistingServer`를 끌 것 | 남은 `next start -p 3107`이 있는 상태에서 `npx playwright test` |
| P3 | — | 이전 P3-F·G·H·I·K는 이번에 다시 보지 않았다(P3-C·D·E·J는 해결 확인) | — |

### 판정

**머지 불가 — P1 0건, P2 2건, 보안 [차단] 0건.** 이전 P1-A는 고쳐졌다: Remove…는 사람과 고객 이름으로 묻고 기본이 "Keep …"이며, 같은 자리 두 번(90ms~3초)·확인 더블클릭·Enter 유지·스크롤·창 크기 변경·두 탭·필터 변경 어느 경로로도 이름이 뜨지 않은 사람이 빠지지 않았고, 제거된 사람은 제자리에 남아 각자 Undo를 가진다. UNREACHABLE·AT RISK 경고, P2-A(플랜 이름), P2-B(한도), 초안의 사용자 분리, 역할, Responders 409도 통과했고 회귀는 없다. 막는 것은 새로 생긴 로그아웃 경로의 P2-A다: 편집 중에 누른 Sign out이 "sign out"이라고 답하고도 세션을 남긴다. 고칠 범위는 좁다(폼이 메뉴와 함께 사라지지 않게) — 고친 뒤 "로그아웃" 두 줄과 가드의 세 버튼만 재실행하면 된다. P2-B는 같은 PR에서 고치거나(상태 띠·409 띠가 목록을 밀지 않게 자리 확보), 아이폰 Safari 실기기 확인을 조건으로 사유와 함께 백로그로 넘길 수 있다.

점검 한계: 목 API 기준(역할·If-Match·검증의 실제 강제는 백엔드에서 확인 필요). 터치는 Playwright 에뮬레이션이고 Safari는 `overflow-anchor: none`으로 흉내만 냈다. 역할 선택 상자의 ↓ 반복은 헤드리스에서 값이 안 바뀌는 경우가 있어 Eunbi 한 건만 판정에 썼다. 대비는 눈으로만 확인. 샌드박스에서 Google Fonts가 막혀 대체 글꼴로 렌더링됨.

---

## Console Call order 최종 점검 — 2026-11-11

대상: `apps/console` (feat/console-call-order, 커밋 `28e60b0`, origin/main은 `1eb757f` 그대로라 병합 없음). 고친 쪽과 무관한 독립 점검이며 제품 코드는 고치지 않았다. 재점검에서 실패한 것(P2-A, P2-B, P3-A~D)과 새 동작("Responders 편집 중 패널 나머지는 멈춰 있다가 Done에 갱신")만 다시 밟았고, 회귀는 빠르게만 봤다. 빌드본을 직접 기동(`E2E_ALLOW_MOCK=1 MOCK_API=1 next start -p 3142`, 묶음마다 재기동해 목 상태 초기화), Playwright 1440×900(마우스·키보드)·390×844(터치), 캡처를 직접 보고 판정했고 결과는 새 세션으로 다시 읽은 서버 상태로 확인했다. 행 위치는 `overflow-anchor: none`을 넣은 뒤 각 행의 화면 좌표(top·height, 소수점 그대로)와 모든 스크롤 위치를 조작 전후로 비교. 캡처: `docs/qa/shots/console-call-order-final/` (gitignore). 보안 검토는 `/home/claude/alarmops-security-review-callorder-3.md`.

### 통합

| 항목 | 결과 |
|---|---|
| 병합 | 필요 없음 (`origin/main`에 새 커밋 없음) |
| `npm test` | 통과 — console 173, core 81, design-system 97, ingest 32 (합 383), db 스키마 검사 통과(샌드박스에서 Prisma 엔진 내려받기가 막혀 스크립트의 대체 경로로 검증) |
| `npm run typecheck` | 통과 (console, core, design-system, ingest) |
| console `eslint .` | 통과 (경고 0) |
| `next build` | 통과 |
| Playwright (`PORT=3141 PW_NO_REUSE=1`) | 133 / 133 통과 (직접 띄운 새 서버, 6.3분) |

### 이전 실패 항목 재실행

| # | 이전 문제 | 폭 | 결과 | 측정·관찰 | 캡처 |
|---|---|---|---|---|---|
| P2-A | 편집 중 Sign out — 가드 | 1440·390 | 통과 | 버튼이 셋으로 바뀜: "Save for Iruda Edu and sign out" / "Sign out without saving" / "Cancel"(초안 유지는 없앰 — 로그아웃이 초안을 지우므로). 본문이 그 이유와 "If the save does not go through, you stay signed in."을 말함. 가로 넘침 0 | P2A-1440-1-guard, P2A-390-1-guard |
| P2-A | Sign out without saving | 1440·390 | 통과 | `/login?signedOut=1`, 세션 쿠키 없음, `ao-…` 키 0개(직전 초안 키 1개), 다시 `/call-order` → `/login?next=…`. 서버 값 그대로(5분), 다시 로그인해도 초안 없음 | P2A-1440-2-after-nosave |
| P2-A | Save … and sign out (저장 성공) | 1440·390 | 통과 | 서버에 9분 저장된 뒤 로그아웃(쿠키 없음·키 0·`/login`) | — |
| P2-A | 저장이 막힘 (2단계 0분) | 1440·390 | 통과 | 로그인 유지, 토스트 "Not signed out: Iruda Edu was not saved. Fix what is marked and save, or sign out without saving.", 문제 줄 "Step 2 (0 min) would not come after step 1 (0 min)…", 포커스는 2단계 분, 초안 유지 | P2A-1440-4-blocked |
| P2-A | 저장이 서버에서 실패 (다른 세션이 먼저 저장 → 409) | 1440·390 | 통과 | 로그인 유지, 같은 토스트 + 패널 "Changed — reload. Someone else changed the call order of Iruda Edu while you were editing. Nothing was saved, and your draft is kept as you typed it." 서버는 다른 세션의 값(7분). 그 상태에서 "Sign out without saving"은 정상 로그아웃 | P2A-390-5-failed-409 |
| P2-A | 저장 확인 상자에서 Cancel (여러 서비스에 닿는 저장, Cheong Media) | 1440·390 | 통과 (P3-F) | 로그인 유지, 편집 화면 그대로, 서버 변화 없음. 다만 이때는 "Not signed out" 안내가 없고, 확인 상자("Save for Cheong Media?")도 저장 뒤 로그아웃된다는 말이 없다 | P2A-1440-6-confirm-wide, -7-confirm-cancelled |
| P2-A | 가드의 Cancel · Esc | 1440·390 | 통과 | 가드만 닫힘, 입력 값·세션 그대로 | — |
| P2-A | 편집 중이 아닐 때 Sign out / 다른 고객 초안만 남아 있을 때 | 1440·390 | 통과 | 가드 없이 바로 로그아웃, 쿠키 없음·키 0, 다시 로그인해도 초안 없음. 메뉴에 "Signing out removes the drafts kept in this tab." | P2A-1440-8-menu |
| P2-B | Responders 행 고정 (`overflow-anchor: none`) — 제거 → AT RISK → UNREACHABLE → 역할 복귀 → Undo 두 번 | 1440·390 | 통과 | 여섯 구간 모두 0.00px, 스크롤 위치도 그대로(재현 때는 225~269px·39px). 상태는 목록 위의 44px 고정 줄("Reach now: OK" → "AT RISK … harder to reach now" → "UNREACHABLE Nobody for Daon Retail is reached now")과 마지막 줄 아래 상세로 나옴. 가로 넘침 0 | P2B-1440-1-at-risk, P2B-390-2-unreachable |
| P2-B | 409 띠 (다른 세션이 먼저 변경) | 1440·390 | 통과 | 0.00px. 고정 줄 "Changed — reload. The last change was not applied · details below the list [Reload]", 상세는 목록 아래. 남는 버튼은 Done·Reload 둘뿐. 서버 변화 없음 | CONF-1440-409, CONF-390-409 |
| P2-B | 새 동작: 편집 중 패널 나머지는 멈춤, Done에 갱신 | 1440·390 | **P2-C** | Done을 누르면 패널이 최신이 된다(AT RISK 띠, "Paged (1): Soyeon Choi"). 그러나 편집 중에는 아래 문제 목록 P2-C | P2B-1440-3-held-top, P2B-390-3-held-top, P2B-1440-4-after-done |
| P3-A | viewer가 폰에서 꺼진 Acknowledge의 이유 | 390 | 통과 | 목록 위에 글로 "Read only. Acknowledging needs the Operator role. You are signed in as Viewer."(13px, 첫 화면 y 431). operator에게는 안 나옴. Call order 패널에도 두 이유가 글로 보임 | P3A-390-viewer-incidents |
| P3-B | 키보드로 제거·Undo 뒤 포커스 | 1440 | 통과 | Enter → (기본 "Keep Junho Park") Shift+Tab → Enter: 포커스가 Junho 줄(2px 테두리 보임). Tab → "Undo: put Junho Park back" → Enter: 다시 Junho 줄. 다음 Tab은 그 줄의 Remove… | P3B-1440-focus-after-remove |
| P3-C | 다른 탭이 이미 제거한 사람을 제거 (404) | 1440·390 | 통과 | "Changed — reload. Someone else changed the Responders of Daon Retail …"(맨 "Not found" 없음), 0.00px, Reload 뒤 그 줄은 "Junho Park · No longer in Responders · changed by someone else" | P3C-1440-404 |
| P3-D | 질문 위로 Ctrl/⌘K | 1440 | 통과 | Remove 확인, Unsaved changes 가드, Save 확인 세 상자 모두에서 Ctrl K·⌘K가 아무것도 열지 않고 상자·기본 포커스 유지. 질문이 없을 때는 전처럼 열림 | — |

### 회귀 점검 (빠르게)

| 시나리오 | 폭 | 결과 | 관찰 |
|---|---|---|---|
| 세 고객 키보드만으로 저장 (Mirae Pay, Daon Retail, Hanbit Logistics) | 1440 | 통과 | Ctrl K → 이름 → Enter → Tab → Enter → E(2단계 분에 포커스) → 숫자 → Ctrl+Enter → Shift+Tab → Enter, 16~18키. 확인 상자 기본 포커스 Cancel. 서버: 8·3·4분, Ara Games 그대로 |
| Incidents Ack 안전 | 1440·390 | 통과 | 같은 자리 5번(90ms·0.7·1.5·3초 간격): 한 건만 Ack, 행 이동 0, 그 자리에는 글자만("Acknowledged ✓"), "1 acknowledged in place · Re-sort" |
| 폰에서 읽기·수정 | 390 | 통과 | Daon Retail › Commerce › Checkout: 입력 요소 0, 가로 넘침 0, 44px 미만은 "Skip to content"뿐. Create own steps → 2단계 4분(숫자 자판, 16px) → 저장. 서버: Checkout 4분, 고객 값 그대로 |
| 서비스 → 고객 전체로 넓히기 | 1440 | 통과 | 넓히기 상자 기본 포커스 "Stay on Hanbit Logistics › Fulfilment › Orders API"(Enter는 머무름). 넓힌 뒤 "Save for Hanbit Logistics", 확인에 "Wider than the row you opened". 서버: 고객 5분, Orders API own steps 그대로 |
| 콘솔 오류 | 전 폭 | 통과 | 위 시나리오에서 앱 오류 0건 (세션이 사라진 경우 제외 — P2-D) |

### 로그아웃·Responders 편집 주변의 새 시도

| # | 시도 | 폭 | 결과 | 관찰 |
|---|---|---|---|---|
| A1 | 가드의 "Save … and sign out"을 60·40ms 간격 3번 / "Sign out without saving" 3번 | 1440·390 | 통과 | 저장 요청 1건 + 로그아웃 1건만 나감, 오류 0. 저장 안 함 쪽은 저장 요청 0건 |
| A2 | 둘째 탭에서 로그아웃한 뒤 첫 탭에서 Save / Responders Remove 확인 | 1440·390 | **P2-D** | 서버에는 아무것도 안 바뀐다(좋음). 그런데 화면은 "Saving…" / "Removing…"에서 영원히 멈추고 아무 말이 없다. 아래 문제 목록 |
| A3 | 로그아웃 뒤 뒤로가기 3번·앞으로 | 1440·390 | 통과 | 매번 `/login?next=…`, 고객·사람 이름 없음, 이전 문서가 되살아나지 않음(bfcache 복원 없음 — 응답이 `no-store`) |
| A4 | 관리자 초안을 둔 채 같은 탭에서 `?as=operator` → `?as=viewer` → 관리자 | 1440·390 | 통과 | 초안 키 0, 초안 줄·"Draft for" 없음, 화면 값은 저장된 5분, 뒤로가기로도 관리자의 입력(9분)이 안 보임. 관리자로 돌아와도 초안은 돌아오지 않음. operator 세션에서 관리자 id의 키를 직접 심어도 안 보임 |
| A5 | 저장이 진행 중(3초 지연)일 때 Sign out | 1440·390 | 통과 (P3-G) | 가드가 뜬다. "Sign out without saving" → 로그아웃. "Save … and sign out" → 아무 말 없이 무시되고 진행 중이던 저장만 끝나 "Saved for Iruda Edu" 토스트, 로그인 유지 |

### 보안 재검토 요약 (`git diff d9e91b9..HEAD -- apps packages`, 읽기 전용)

| 항목 | 결과 | 확인 |
|---|---|---|
| 로그아웃 폼(body에 붙임) | 통과 | GET 405. 다른 출처·`Origin: null`·다른 포트·`Sec-Fetch-Site: cross-site`/`same-site` 모두 403(세션 유지). 같은 출처 303 → 항상 `/login?signedOut=1`(`next`·본문 값은 읽지 않음 — 열린 리다이렉트 없음), `ao_session=; Max-Age=0; HttpOnly; SameSite=lax`. CSP `form-action 'self'` 유지 |
| `TRUSTED_PROXY` | 통과 | 미설정: `X-Forwarded-Host`를 위조해도 403. `=1`: XFH(첫 값)와 Origin 비교, XFH 없으면 Host. README에 조건 명시 |
| 서버 액션의 `requireRole` | 통과 | 서버 액션 11개 전부(`call-order/actions.ts` 5개 ADMIN, `incidents/actions.ts` 6개 OPERATOR) `run()` 안에서 세션 → 역할 → 입력 순서. 빠진 것 없음. 관리자의 실제 요청을 operator·viewer 세션으로 다시 보내면 없는 고객·없는 사람이어도 똑같이 `ROLE_REQUIRED`, 서버 변화 없음. 세션 없으면 `/login`으로 307 |
| `/me` 실패 | 통과 | 예외는 `run()`의 catch로 가서 거부, 모르는 역할 값은 최하위 취급. 단위 테스트 있음 |
| 로그아웃 뒤 캐시 | 통과 | 인증 페이지·RSC 응답 `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate`, 뒤로가기는 `/login`. localStorage에는 테마뿐 |
| 헤더 | 통과 | CSP·X-Frame-Options·Referrer-Policy·nosniff·Permissions-Policy·HSTS 그대로 |
| [차단] | 0건 | [권고] 4건: 세션이 사라진 뒤의 쓰기가 멈춤(P2-D), Origin 비교가 호스트만 봄(스킴 무시), 서명 쿠키라 로그아웃이 서버에서 토큰을 무효화하지는 않음(SSO 연결 때), 다른 탭에서 로그아웃하면 이 탭의 초안 키는 남음(다른 사용자가 로그인하면 읽기 전에 삭제됨 — 확인) |

### 문제 목록

| 등급 | # | 문제 | 재현 |
|---|---|---|---|
| P1 | — | 없음 | — |
| P2 | A·B | 재점검의 P2-A(편집 중 로그아웃), P2-B(스크롤 보정 의존)는 해결 확인 | — |
| P2 | C | (P2-B 수정으로 생김) Responders 편집 중 패널 위쪽이 거짓을 "지금"이라고 말한다. 두 명을 빼고 한 명을 Notify only로 바꿔 서버가 UNREACHABLE인 동안에도 패널 맨 위는 "IF SOMETHING BREAKS NOW — Slack everyone in Responders (3) now … Paged (3): Junho Park, Minjae Lee, Soyeon Choi"이고 STEPS도 "(3)"이다. 그 자리에는 "편집 시작 때 기준"이라는 표시가 전혀 없다(흐리게도, 문구도 없음). 설명은 아래 Responders 카드 안의 한 문장("…the summary above this card stays as it was, until you press Done")과 카드의 상태 줄뿐인데, 위로 스크롤하면 둘 다 화면 밖이다. 1440에서는 바로 옆 목록 행이 "UNREACHABLE · nobody · Responders (0)"라 같은 화면에서 답이 둘이고, 390에서는 틀린 쪽만 보인다. 준호가 사람을 뺀 뒤 "그래서 지금 누가 불리나"를 확인하려고 위로 올리면 방금 뺀 사람이 그대로 Paged에 있다 — 제거가 안 먹었다고 읽거나, Done 없이 "Back to the list"로 나가면서 3명이 불린다고 믿을 수 있다. 완화: UNREACHABLE·AT RISK로 만드는 변경은 그 전에 이름을 넣어 묻고, 카드의 줄은 맞게 말하며, 편집한 본인의 그 탭에서 Done 전까지만이다. 고칠 범위는 좁다: 멈춘 구간에 Edit을 누르는 순간부터 "As of when you started editing Responders · updates on Done" 같은 표시를 두거나(Edit 때 한 번 생기므로 행을 밀지 않는다) "NOW" 문장·Paged 줄을 가린다 | 1440·390: `/c/daon/call-order` → Edit responders → Junho Park, Minjae Lee 제거 → Soyeon Choi를 Notify only → 패널을 맨 위로 (P2B-1440-3-held-top, P2B-390-3-held-top) |
| P2 | D | (이 브랜치에서 생긴 것이 아님 — main의 Incidents도 같음) 세션이 사라진 탭(다른 탭에서 로그아웃, 또는 8시간 만료)에서 쓰기를 누르면 화면이 "Saving…" / "Removing…" / "Acknowledging…"에서 영원히 멈추고 아무 안내가 없다. 서버에는 아무것도 적용되지 않으므로 잘못 저장되지는 않지만, 온콜이 밤새 열어 둔 탭에서 Acknowledge를 누르면 "처리 중"으로 보인 채 호출은 계속된다. 원인: 서버 액션 POST가 미들웨어에서 `/login`으로 307 → 클라이언트가 "An unexpected response was received from the server."를 던지는데 잡는 곳이 없다. 새로고침하면 `/login`으로 가고 초안은 남아 있다. 콘솔 전체 문제라 별도 이슈를 권함(액션 호출을 감싸 "Signed out — sign in again" 안내 + 로그인으로) | 두 탭: 첫 탭 `/c/iruda/call-order` Edit → 값 변경, 둘째 탭 Sign out, 첫 탭 Save (A2-390-save-after-other-tab-signout, A2-1440-remove-after-other-tab-signout, EXP-1440-ack-no-session) |
| P3 | F | "Save … and sign out" 뒤의 저장 확인 상자가 로그아웃이 이어진다는 말을 하지 않고, 거기서 Cancel하면 "Not signed out" 안내가 없다(README는 "told"라고 적음). 로그인은 유지되고 편집 화면 그대로라 헷갈릴 여지는 작다 | `/c/cheong/call-order` Edit → 값 변경 → Sign out → Save for Cheong Media and sign out → Cancel |
| P3 | G | 저장이 진행 중일 때 뜬 가드에서 "Save … and sign out"은 조용히 무시된다(저장은 끝나고 로그인 유지, 안내 없음). 같은 가드의 "Sign out without saving"은 이미 보낸 저장이 적용될 수 있는데도 그렇게 적혀 있다. 느린 망에서만 가능 | Save 직후 응답 전에 계정 → Sign out |
| P3 | H | 409 뒤 아래쪽 "Reload the Responders of …"를 누르면 띠가 사라지고 묘비 줄 높이가 바뀌어(76→55px) 줄들이 화면에서 140~161px 움직인다. 명시적 새로고침이고 포인터 밑에 온 것은 줄의 글자(버튼 아님), 같은 자리 재누름은 아무 일 없음 | 두 탭 409 → 아래 Reload (CONF-1440-after-bottom-reload) |
| P3 | I | 상태 줄이 한 줄 고정이라 뒷부분이 잘린다("… is reached now · d…"). 핵심 낱말(UNREACHABLE / AT RISK / Changed — reload)은 보임 | 390·1440 (P2B-390-2-unreachable) |
| P3 | — | 재점검의 P3-A·B·C·D 해결 확인, P3-E는 `PW_NO_REUSE=1`로 해결. 이전 P3-F·G·H·I·K(첫 점검 번호)는 이번에도 다시 보지 않았다 | — |

### 판정

**머지 불가(조건부) — P1 0건, P2 2건(C: 이번 수정에서 생김, D: 기존·콘솔 전체), 보안 [차단] 0건.** 재점검에서 막았던 두 건은 고쳐졌다. 편집 중 로그아웃은 세 선택 모두 말한 대로 움직이고(저장 성공 → 로그아웃, 저장이 막히거나 실패 → 로그인 유지 + 안내, 저장 안 함 → 쿠키·초안 삭제 후 `/login`), Responders 줄은 스크롤 보정을 꺼도 1440·390 모두 0px이다. P3-A~D도 해결됐고 회귀는 없다. 남은 것은 P2-B를 고치는 방법에서 나온 P2-C다: 줄을 붙들기 위해 패널 위쪽을 멈춰 두었는데, 그 멈춘 구간이 "NOW"라는 제목 아래 방금 뺀 사람을 Paged로 보여 주면서 멈췄다는 표시가 없다. 이 화면이 답해야 하는 바로 그 질문("지금 터지면 누가 불리나")에 틀린 답이 표시 없이 남는 것이라 P2로 둔다. 표시 한 줄(또는 멈춘 구간 가리기)이면 되고, 고친 뒤에는 P2-B 묶음과 이 한 장면만 재실행하면 된다. P2-D는 이 PR이 만든 문제가 아니고 main에도 있으므로 별도 이슈로 넘기는 것을 권한다 — 그 경우 이 PR을 막는 것은 P2-C 하나다. 사용자가 P2-C를 사유와 함께 백로그로 받아들이면 그대로 머지할 수 있다.

점검 한계: 목 API 기준(역할·If-Match의 실제 강제는 백엔드에서 확인 필요). 터치는 Playwright 에뮬레이션이고 Safari는 `overflow-anchor: none`으로 흉내만 냈다(WebKit 실기기 미확인). A5의 "저장 안 하고 로그아웃"은 지연을 브라우저 쪽에서 걸어 저장 요청이 서버에 닿기 전에 취소됐다 — 실제 느린 서버에서는 저장이 적용될 수 있다. 대비는 눈으로만 확인. 샌드박스에서 Google Fonts가 막혀 대체 글꼴로 렌더링됨.

---

## Console Call order 3차 점검 — 2026-11-11

대상: `apps/console` (feat/console-call-order, 커밋 `57ac28c`, origin/main은 `1eb757f` 그대로라 병합 없음). 고친 쪽과 무관한 독립 점검이며 제품 코드는 고치지 않았다. 최종 점검에서 남은 것(P2-C, P2-D, P3-F·G·H·I)만 다시 밟았고 회귀는 빠르게만 봤다. 빌드본을 직접 기동(`E2E_ALLOW_MOCK=1 MOCK_API=1 next start -p 3162`, 묶음마다 재기동해 목 상태 초기화, 끝난 뒤 내 프로세스만 종료), Playwright 1440×900(마우스·키보드)·390×844(터치), 캡처를 직접 보고 판정했고 "서버에 안 바뀜"은 매번 새 세션으로 다시 읽어 확인했다. 행 위치는 `overflow-anchor: none`을 넣고 측정. 캡처는 커밋하지 않았다(세션 작업 폴더에만 있음).

### 통합

| 항목 | 결과 |
|---|---|
| 병합 | 필요 없음 (`origin/main`에 새 커밋 없음) |
| `npm test` | 통과 — console 198, core 81, design-system 97, ingest 32 (합 408), db 스키마 검사 통과(샌드박스에서 Prisma 엔진 내려받기가 막혀 스크립트의 대체 경로로 검증) |
| `npm run typecheck` | 통과 (console, core, design-system, ingest) |
| console `eslint .` | 통과 (경고 0) |
| `next build` | 통과 |
| Playwright (`PORT=3161 PW_NO_REUSE=1`) | 152 / 152 통과 (직접 띄운 새 서버, 7.8분) |

### 이전 실패 항목 재실행

| # | 이전 문제 | 폭 | 결과 | 측정·관찰 |
|---|---|---|---|---|
| P2-C | 멈춘 패널 위쪽의 표시 | 1440·390 | 통과 | Edit을 누르면 위쪽 묶음 맨 위에 "▲ Before your changes — updates when you press Done"(13px 굵게), 그 아래 살아 있는 줄, 그 아래 옛 내용은 opacity 0.5 + inert. 위쪽 묶음의 위치·높이는 Edit 전후 동일(1440: 170.09/434.34, 390: 250.39/608.78) |
| P2-C | 살아 있는 "Now:" 줄 — 상태마다 | 1440·390 | 통과 | 3명 "Now: OK — paged (3): Junho Park, Minjae Lee, Soyeon Choi" → Junho 제거 "Now: OK — paged (2): Minjae Lee, Soyeon Choi" → Minjae 제거 "Now: AT RISK — paged (1): Soyeon Choi"(노란 바탕) → Soyeon Notify only "Now: UNREACHABLE — nobody is paged"(붉은 바탕). 줄 높이는 내내 52px(1440)·70px(390), 글자 잘림 없음. 1440에서는 옆 목록 행(AT RISK · Soyeon)과 같은 답 |
| P2-C | 폰 첫 화면 | 390 | 통과 | 패널을 맨 위로 올리면 라벨 y 250~270, Now 줄 y 276~346 (화면 높이 844). 옛 "Paged (3)…"은 그 아래 y 504, 흐리게 |
| P2-C | 행 이동 (`overflow-anchor: none`) | 1440·390 | 통과 | 제거 2번·역할 변경 1번 모두 Responders 다섯 줄과 위쪽 묶음의 위치·높이 0.00px, 스크롤 위치도 그대로 |
| P2-C | Done 없이 나가기 | 1440·390 | 통과 | UNREACHABLE 상태에서 Close(1440)·← Back to the list(390): 목록 행 "UNREACHABLE · nobody · Responders (0)". 다시 열면 멈춤 표시 없이 "UNREACHABLE … Paged (0) · Also notified (3)". 새 세션으로 읽은 서버 값과 같음 |
| P2-D | 세션이 사라진 뒤의 쓰기 — 목록 Acknowledge | 1440·390 | 통과 | 아래 공통 결과. 행은 "Acknowledge" 버튼으로 돌아옴, 서버는 미확인 그대로 |
| P2-D | 패널 Acknowledge / Escalate now / Undo / Resolve | 1440·390 | 통과 | Escalate는 켜져 있는 건(Mirae Pay › Core › Payments API, 열린 3건 모두 켜져 있었음)에서 실제로 POST가 나가 401 `SESSION_ENDED`를 받은 것을 확인. 패널 서버 상태는 Ack·Escalate 시도 전후 동일. 실제 Ack 뒤 Undo는 거부되고 건은 Ack 상태 그대로, Resolve도 미적용. 패널 안에도 "Your session ended — sign in again. Nothing was changed. [Reload]" |
| P2-D | 토스트의 Undo (Incidents) | 1440·390 | 통과 | 거부, 건은 Ack 상태 그대로 |
| P2-D | Call order Save | 1440·390 | 통과 | 버튼은 "Save for Iruda Edu"로 돌아옴, "Could not save: Your session ended — sign in again. Nothing was changed.", 토스트 없음, 입력 값(8)·초안 키 1개 유지, 서버 5분 그대로. Sign in → 같은 주소 → "Draft for Iruda Edu … Resume" → 8이 되살아나고 그대로 저장하면 서버 8분 |
| P2-D | Responders 제거 / 역할 / 추가 / 줄의 Undo | 1440·390 | 통과 | 네 가지 모두 401 → 안내. 줄은 그대로("Remove…" 버튼, 역할 PAGEABLE, 추가한 줄 없음), Now 줄은 바뀌지 않음, 서버 "Paged (3)…" 그대로. 실제 제거 뒤 Undo는 거부되고 서버는 "Paged (2)" 그대로 |
| P2-D | 세션이 없는 채 Sign out | 1440·390 | 통과 | `/login?signedOut=1` |
| P2-D | 공통 (위 13가지 × 폭) | 1440·390 | 통과 | 매번 가운데에 "Your session ended — sign in again. Nothing was changed." + 본문 + Sign in 하나(포커스가 거기, 390에서 높이 44px). Esc·바깥 누름·Ctrl K로 안 닫힘. "…ing…" 글자 0개, 가로 넘침 0. Sign in의 주소는 매번 `/login?next=<지금 주소>`이고 로그인하면 같은 주소로 돌아옴. 페이지 오류는 401 응답의 콘솔 줄뿐 |
| P2-D | 둘째 탭에서 로그아웃 | 1440·390 | 통과 | 첫 탭은 건드리지 않아도 195ms(1440)·300ms(390) 뒤 "You signed out in another tab — sign in again. … The drafts kept in this tab were removed, as signing out does." `ao-` 키 3개 → 0개. Sign in → 같은 주소, 초안 없음, 서버 값 그대로 |
| P2-D | 답이 없는 경우(NO_ANSWER) 문구 | 1440 | 통과 | 세션은 살아 있고 응답만 끊김(요청 차단 / 서버 500 / 서버에는 적용됐는데 응답 유실) 세 경우 모두 세션 종료 상자는 안 뜨고 "No answer from the server, so it is not known whether this was applied. Reload to see how things are now." 대기 글자 0개. 적용 후 유실된 경우 서버는 Ack됐고 행도 ACK'D로 보임 — 문구가 "적용 여부를 모른다"고 말하므로 거짓이 아님 |
| P3-F | 저장 확인 상자가 로그아웃을 말하지 않음 | 1440·390 | 통과 | 제목 "Save for Cheong Media and sign out?", "You are signed out after this save. If the save does not go through, you stay signed in and are told." Cancel → 토스트 "Not signed out: the save for Cheong Media was cancelled. Nothing was saved; your edit is still open." 로그인·입력 유지, 서버 2분 그대로 |
| P3-G | 저장이 진행 중일 때의 가드 | 1440 | 통과 | 가드 본문 "A save for Iruda Edu is being sent right now. "Save … and sign out" waits for it and signs out once it is saved. "Sign out without saving" signs out now — the save that is already on its way may still be applied." 누르면 "Saving for Iruda Edu… You are signed out as soon as it is saved…" → 저장 후 `/login?signedOut=1`(서버 6분). 저장이 거부되는 경우(다른 세션이 먼저 9분 저장): 로그인 유지, "Not signed out: Iruda Edu was not saved. …", 서버 9분 |
| P3-H | 409 뒤 Reload에서 줄이 움직임 | 1440·390 | 통과 | Reload 전후 다섯 줄 모두 dy 0.0 / dh 0.0. 누른 자리 밑은 글자("Reloaded. These are the Responders of Daon Retail"), 버튼 아님 |
| P3-I | 상태 줄이 잘림 | 1440·390 | 통과 | 손으로 잰 것은 "AT RISK Daon Retail is harder to reach now · details below · 2 removed, shown until Done"과 Now 줄: 세로·가로 잘림 0, 말줄임 없음(줄 높이 52·70px). 가장 긴 UNREACHABLE 문장은 자동 테스트(137번)가 같은 방법으로 확인하고, Now 줄의 UNREACHABLE은 캡처로 확인 |

### 회귀 점검 (빠르게)

| 시나리오 | 폭 | 결과 | 관찰 |
|---|---|---|---|
| Incidents Ack 안전 | 1440·390 | 통과 | 같은 자리 5번(0·90ms·0.7·1.5·3초 간격): 한 건만 Ack, 행 이동 없음, 그 자리 밑은 글자("Acknowledged ✓"), "1 acknowledged in place". 서버의 열린 건 수도 1만 줄었다 |
| 세 고객 키보드만으로 저장 (Mirae Pay, Bora Foods, Hanbit Logistics) | 1440 | 통과 | Ctrl K → 이름 → Enter → Tab×4 → Enter → E(포커스 "Step 2 minutes") → 숫자 → Ctrl+Enter → (확인 상자 기본 포커스 Cancel) Shift+Tab → Enter. 서버 10→8, 2→3, 2→4분 |
| 폰에서 읽기·수정 | 390 | 통과 | Daon Retail › Commerce › Checkout: 읽기 화면 입력 요소 0, 가로 넘침 0. Create own steps → 2단계 4분(숫자 자판, 16px) → "Save own steps for …" → 서버 Checkout 4분, 고객 값 2분 그대로 |

### 새 시도 세 가지

| # | 시도 | 폭 | 결과 | 관찰 |
|---|---|---|---|---|
| B1 | 질문 상자가 떠 있는 동안 세션이 끝남 — (a) 여러 서비스 저장 확인 상자에서 "Save for Cheong Media", (b) 로그아웃 가드에서 "Save … and sign out" | 1440·390 | 통과 | 둘 다 세션 종료 상자가 뜨고 확인 상자·가드는 닫힘. 로그아웃 처리(초안 삭제)로 넘어가지 않아 초안 1개 유지, 서버 그대로. (b)에서 Sign in → 같은 주소 → "Draft for Iruda Edu … Resume" |
| B2 | Sign in 버튼의 `next` 조작 — 주소에 `?next=https://evil.example`·`#//evil.example`, 경로 `//evil.example/x`, `/%5Cevil.example`, `..%2f..%2f%2fevil.example`, CRLF | 1440 | 통과 (P3-L) | 링크는 `/login`(되돌아갈 주소를 버림) 또는 콘솔 안 경로(`/login?next=%2Fevil.example%2Fx` → 콘솔의 404)뿐. 로그인 뒤 항상 콘솔 출처에 머묾. `/auth/dev-login?next=`에 `//evil`·`/\evil`·`https://`·`/%5C…`·`/%2F%2F…`·탭 문자·`/login?next=//…`를 직접 넣어도 모두 `/incidents`로 감 |
| B3 | 개발자 도구에서 `BroadcastChannel("ao-auth")`에 `signed-out` 위조(여분 필드 포함), `ao-session-ended` 이벤트 위조, 잘못된 모양의 메시지 | 1440 | 통과 | 위조한 브라우저 자신의 탭들만 "signed out" 상자 + 자기 초안 삭제(쿠키는 그대로 유효). 다른 사람의 브라우저(별도 컨텍스트, operator)는 상자 없음·저장소 키 2→2·쿠키 유지. 서버 변화 없음. 상자 뒤의 Save를 스크립트로 눌러도 POST 0건. 이벤트만 위조하거나 모양이 틀린 메시지는 아무 일도 없음. 채널은 같은 출처·같은 브라우저 프로필에만 닿으므로 남의 데이터에는 닿지 않는다 |

### 보안 재검토 요약 (`git diff 28e60b0..HEAD -- apps packages`, 읽기 전용)

| 항목 | 결과 | 확인 |
|---|---|---|
| 미들웨어 | 통과 | 세션 없는 요청 중 `POST` + `next-action` 헤더만 401 `SESSION_ENDED`(text/plain, `no-store`, 보안 헤더 그대로). GET+헤더, 헤더 없는 POST, PUT·DELETE+헤더, 변조 쿠키는 전처럼 307 `/login?next=…`. 새로 공개된 경로는 `/auth/session` 하나(정확히 일치 — `/auth/session/x`, `/auth/sessions`는 307). `x-middleware-subrequest` 우회 안 됨 |
| `GET /auth/session` | 통과 | 204 또는 401, 본문 0바이트, `Cache-Control: no-store`, Set-Cookie 없음, CORS 허용 헤더 없음. 쿼리(`as`, `next`)는 읽지 않음. POST·PUT 405. 쿠키가 SameSite=Lax라 다른 사이트의 요청에는 쿠키가 안 실리고 응답도 읽을 수 없어 자기 쿠키 밖의 로그인 여부는 알 수 없다. 상태를 바꾸지 않으므로 CSRF 대상이 아님 |
| `callAction` 적용 범위 | 통과 | 서버 액션 11개(`"use server"` 파일 2개)의 호출 15곳 모두 `callAction(() => …)` 안. 맨 호출 0건(직접 grep). 같은 것을 검사하는 단위 테스트 있음 |
| Origin 비교 (`CONSOLE_ORIGIN` / `X-Forwarded-Proto`) | 통과 | 미설정: 같은 출처 303, `https://` 같은 호스트·다른 포트·`null`·cross-site·XFH 위조 403. `CONSOLE_ORIGIN=https://console.example`: 그 값만 303, localhost·다른 포트·http·접미사 도메인·XFH/XFP 위조·same-site 403 |
| Sign in 링크의 `next` | 통과 | `safeNextPath`를 거침. B2 참고 |
| 헤더 | 통과 | CSP·X-Frame-Options·Referrer-Policy·nosniff·Permissions-Policy·HSTS가 `/login`, `/auth/session`, 401 응답에 그대로 |
| [차단] | 0건 | [권고] 3건: ① `CONSOLE_ORIGIN` 미설정 시 `X-Forwarded-Proto: https`를 직접 보내면 `https://` Origin이 통과(브라우저의 폼 전송으로는 불가, 대상은 로그아웃뿐) — 운영에서는 `CONSOLE_ORIGIN`을 필수로. ② 서명 쿠키라 로그아웃이 서버에서 토큰을 무효화하지 않음(이전 권고 유지, SSO 연결 때). ③ `/auth/session`에 요청 수 제한 없음(정보는 안 나감, 운영 프록시에서) |

### 문제 목록

| 등급 | # | 문제 | 재현 |
|---|---|---|---|
| P1 | — | 없음 | — |
| P2 | — | 없음. 최종 점검의 P2-C, P2-D 해결 확인 | — |
| P3 | J | 다른 관리자가 먼저 바꿔 409/404가 난 뒤, 맨 위 "Now:" 줄은 Reload를 누를 때까지 충돌 전 값을 말한다("Now: OK — paged (3): Junho Park, Minjae Lee, Soyeon Choi" — 서버는 Minjae가 빠진 2명). "Changed — reload" 안내는 아래 Responders 카드에만 있어 폰에서 맨 위로 올리면 안 보인다. Reload 뒤에는 "Now: OK — paged (2): Junho Park, Soyeon Choi"로 맞다. 두 관리자가 같은 고객을 동시에 고칠 때만 생기고 누른 자리에는 안내가 뜨므로 P3로 두었지만, 준호·민재가 아직 잘못 읽을 수 있는 유일한 자리다. 충돌 상태에서는 Now 줄도 "changed by someone else — reload"로 바꾸기를 권함 | 두 세션: A가 Daon Retail Responders Edit → B가 Minjae 제거 → A가 Minjae 제거 확인 → A에서 맨 위로 스크롤 |
| P3 | K | Responders의 Edit을 누르는 순간 Responders 줄들이 아래로 239px(1440)·281px(390) 내려가고 줄 높이가 커진다(위쪽 묶음은 0px). 편집 모드로 들어가는 명시적 전환이고 이후 변경은 모두 0px. 누른 자리 밑에 무엇이 오는지는 이번에 재지 않았다 | `/c/daon/call-order` → Responders Edit |
| P3 | L | 주소의 쿼리·해시에 `//`나 `next=https://…` 같은 것이 있으면 Sign in 링크가 되돌아갈 주소를 버리고 `/login`이 된다(안전한 쪽). 로그인 뒤 `/incidents`로 감 | B2 |
| P3 | M | 문구: ① 흐린 옛 묶음의 제목이 여전히 "IF SOMETHING BREAKS NOW"다(라벨·흐림·바로 위 Now 줄이 있어 오독 여지는 작음). ② 세션 종료 상자가 Incidents에서도 "A draft you were writing is kept…"라고 말하고, Acknowledge가 적용되지 않아 호출이 계속된다는 말은 없다("What you just pressed was not applied"는 있음). ③ 다른 탭에서 로그아웃 후 다시 로그인한 경우, 이 탭의 Sign in은 유효한 세션인데도 로그인 화면을 한 번 거친다 | — |
| P3 | — | 최종 점검의 P3-F·G·H·I 해결 확인 | — |

### 판정

**머지 가능 (MERGE-READY) — P1 0건, P2 0건, 보안 [차단] 0건.** 최종 점검에서 막았던 두 건이 고쳐졌다. 멈춘 패널 위쪽은 "Before your changes"라고 표시되고 흐려지며, 그 위에 지금의 도달 상태가 OK / AT RISK(이름) / UNREACHABLE로 한 줄에 나오고 폰 첫 화면에 들어온다. 세션이 사라진 탭에서는 모든 쓰기(13가지)가 "Saving…"에 멈추지 않고 세션 종료를 말하며, 서버는 바뀌지 않고 초안은 남아 로그인 뒤 같은 주소에서 이어 쓸 수 있다. 남은 것은 P3 네 건이고 그중 J(충돌 뒤 Now 줄)는 파일럿 전에 고치기를 권한다. 머지 전 관문 4(사용자 승인)는 남아 있다.

점검 한계: 목 API 기준(역할·If-Match·세션 만료의 실제 강제는 백엔드·SSO 연결 뒤 확인 필요). 세션 만료는 쿠키 삭제로 흉내 냈다(8시간 만료 자체는 기다리지 않음). 터치는 Playwright 에뮬레이션, Safari는 `overflow-anchor: none`으로 흉내만 냈다(WebKit 실기기 미확인). P3-G·NO_ANSWER는 브라우저 쪽에서 지연·차단을 걸어 만들었다. 키보드 회귀의 둘째 고객은 지난번의 Daon Retail 대신 Bora Foods로 했다. 대비는 눈으로만 확인. 샌드박스에서 Google Fonts가 막혀 대체 글꼴로 렌더링됨.

---

## CI·글꼴 변경 점검 — 2026-11-11

대상: `ci/workflows` @ `e519964` (커밋 `6dfb5d6` 글꼴 자체 호스팅, `cc004bc` 패널 액션 3열, `e519964` 확인 뒤 액션 고정). 작성자와 독립된 점검. 프로덕션 빌드(`next build` → `next start -p 3191`, 목 API), Playwright Chromium, 390×740 터치 / 1440×900 마우스 + 표에 적은 폭. 화면을 캡처해 직접 보았다. 캡처는 커밋하지 않았다(점검 세션 임시 폴더 `shots/`).

### 글꼴

| 항목 | 폭 | 판정 | 측정·관찰 |
|---|---|---|---|
| 실제로 그려진 글꼴 (CDP `getPlatformFontsForNode`) | 390·1440, 밝게·어둡게 | 통과 | 라틴 본문: Pretendard Std Variable(웹). 숫자·시각(mono): Space Mono(웹) 400·700. `document.fonts`: sansLatin·sansSigns·mono 400/700 `loaded`. 이번에는 대체 글꼴이 아니라 웹 글꼴로 보았다 |
| 기호 ✓ → › ▲ ⌘ ↑ ↓ … | 390·1440 | 통과 | sans 줄은 전부 Pretendard Std(웹). 빈 네모(누락 글리프) 0. mono 줄에 넣은 ✓ →는 Space Mono 부분집합에 없어 DejaVu Sans Mono로 그려지지만 화면의 "Acknowledged ✓ 03:16"은 sans라 해당 없음 |
| 한글 (고객 데이터용, 점검용 문구를 화면에 넣어 확인) | 390·1440 | P3 | 그 브라우저에서 한글이 처음 나오는 화면은 시스템 글꼴(이 PC: WenQuanYi Zen Hei), 다음 화면부터 Pretendard Variable(웹). 2MB 파일을 미리 받지 않는 설계 그대로다. 깨진 글자 없음. 실사용 PC·폰에서는 Apple SD Gothic Neo·맑은 고딕이 될 것(미확인) |
| 글꼴 파일을 막았을 때 | 390·1440 | 통과 | Liberation Sans + DejaVu Sans Mono(둘 다 보정된 대체 글꼴 경유), 기호 2개만 Inter. 빈 네모 0, 가로 넘침 0. 패널의 Paged 줄이 2줄→3줄(블록 220.5→244px)이 되지만 한 화면 안에서 바뀌지 않는다 |
| 밝게·어둡게, 목업(`docs/ui/mockups/shots`)과 비교 | 390·1440 | 통과 | 굵기·자간·mono 라벨 모양이 목업과 같은 인상. 어둡게에서 대비 문제 눈에 띄지 않음(눈으로만) |
| 다른 출처로 나가는 요청 | 전부 | 통과 | 요청 57~69건 모두 `localhost:3191`. 글꼴 5개 파일 `/_next/static/media/*.woff2`. CSP 위반·콘솔 오류 0 |

### 폰: 인시던트 패널 액션

| 항목 | 폭 | 판정 | 측정·관찰 |
|---|---|---|---|
| 3열 고정, 라벨 잘림 | 390·360, 글꼴 있음·막음 | 통과 | Mute 1h 83.7 / Escalate now 104.7 / Acknowledge 125.6px (360: 75.7 / 94.7 / 113.6), 모두 높이 44, 한 줄, 잘림 0px. 파란 Acknowledge가 가장 넓고 유일한 채움 버튼이라 주 동작이 분명하다 |
| Acknowledge 뒤 움직임 | 390·360 | 통과 (P3) | 위 블록 높이 220.5→220.5(360·막음: 244→244), 버튼 y 595.6→595.6, 6초 뒤 Resolve…로 바뀔 때도 그대로. 가로로만 2px(31→29) 움직인다(카드 왼쪽 테두리 색 띠가 빠지면서) |
| 같은 자리 두 번째 탭 | 390×740, 412×800, 375×667, 390×664 | 통과 | 150·400·1000ms 뒤 두 번째 탭: 요청 1건, 상태 "Acknowledged ✓ 03:16" 그대로. 손가락 밑은 글자(버튼 아님) 또는 토스트의 글 부분 |
| 같은 자리 두 번째 탭 | **360×740** | **P2-N** | 확인 토스트(8,611,344×65)의 **Undo 버튼이 방금 누른 Acknowledge 자리(274,641) 바로 위에 온다.** 150·400ms 뒤 탭은 무시되지만(요청 1건) **1초 뒤 탭은 Undo가 눌려 확인이 취소된다**(요청 2건, 버튼이 다시 Acknowledge). 글꼴을 막은 390×740에서도 같은 자리다. 360×740은 갤럭시 기본 화면 크기다. 토스트가 액션 줄 전체를 덮는 것은 390에서도 같다("Acknowledged ✓"가 토스트 뒤에 반쯤 가려짐) |

### 폰: 목록의 필터 줄과 첫 Acknowledge

하단 메뉴 위쪽 끝에서 첫 행 Acknowledge 버튼 아래쪽 끝까지의 여유(px). 음수면 버튼이 하단 메뉴 밑에 있어 스크롤 없이는 누를 수 없다.

| 화면 | 글꼴 있음 | 글꼴 막음 | 필터 줄 높이 | 관찰 |
|---|---|---|---|---|
| 412×740 | +18.9 | +18.9 | 96 | 칩 3개 한 줄 |
| 390×740 | +18.9 | +18.9 | 96 | 칩 3개 한 줄. 작성자가 보고한 0~5px이 아니라 18.9px로 측정됨 |
| 375×740 | −50.6 | −50.6 | 146 | Resolved 칩이 둘째 줄로, 경고 배너도 100→120 |
| 360×740 | −70.1 | −50.6 | 146 | 배너 139(글꼴 있음) / 120 |
| 390×664 (iPhone 14 Safari 정도) | −57.1 | — | 96 | 높이가 낮으면 390에서도 가려짐 |
| 375×667 | −123.6 | — | 146 | |
| 360×640 | −170.1 | — | 146 | 첫 행이 하단 메뉴 위로 10px만 보임 |

판정 **P2-O**: 390×740 한 가지 크기에서만 첫 Acknowledge가 스크롤 없이 닿는다. 375·360 폭이나 실제 브라우저 높이에서는 배너(100~139px) + 필터(96~146px)가 첫 행을 밀어내 하은이 한 번 스크롤해야 한다. 잘못 눌리는 것은 없고(가려진 버튼은 보이지 않음) 행 제목·심각도는 보인다. 이 브랜치는 필터 줄 CSS를 건드리지 않았으므로 새로 생긴 문제로 보지 않지만 main을 따로 빌드해 비교하지는 않았다.

### 하은 시나리오·회귀

| 날짜 | 시나리오 | 버전 | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-11 | 로그아웃 상태에서 인시던트 링크 → 로그인 → Acknowledge → Undo | e519964 | 하은 (390×740 터치) | `/login?next=…` → 로그인 뒤 같은 인시던트로 복귀. 탭 3번(로그인·Acknowledge·Undo), 버튼 아래 여유 44px, "Paging stopped at 03:16 — acknowledged by Haeun", 토스트 Undo 뒤 Acknowledge 복귀. 콘솔 오류 0 | 통과 | `shots/haeun-1…3.png` |
| 2026-11-11 | Call order 읽기·수정 | e519964 | 준호 (390×740 터치) | Haneul Air: 읽기 화면 입력 요소 0, 가로 넘침 0. Edit → 2단계 2→3분(16px, 숫자 자판) → Save(44px) → "Save for Haneul Air?" → 토스트 "Saved for Haneul Air · step 2 2 → 3 min · 2 services", POST 200 | 통과 | `shots/co-*.png` |

### 보안 (읽기 전용, 자세한 내용은 별도 보안 검토 문서 `alarmops-security-review-ci.md`)

| 항목 | 결과 | 확인 |
|---|---|---|
| CSP | 통과 | `style-src 'self' 'unsafe-inline'`, `font-src 'self'`로 좁아짐(Google 두 출처 삭제). `script-src 'self' 'unsafe-inline'`은 그대로 — `<body>`로 옮긴 두 인라인 스크립트는 같은 규칙으로 허용되고 넓어진 것은 없다. 실행 중 위반 0 |
| 글꼴 파일·라이선스 | 통과 | woff2 5개 + OFL 1.1 전문 3개(Pretendard, Pretendard Std, Space Mono)가 `src/app/fonts/`에 있음 |
| 실행 중 외부 요청 | 통과 | 0건 |
| `ci.yml` | 통과 | `pull_request`(target 아님), `permissions: contents: read`, 시크릿 사용 0. 포크 PR이 닿을 수 있는 비밀값 없음 |
| `dev-db.yml` | 통과 ([권고] 3) | `push`(main, `db/prisma/**`)·수동 실행만, `environment: dev`, `migrate status/deploy`만 실행(`db push` 없음). 입력값은 env로 전달돼 셸 주입 없음. 마스킹 스크립트는 주소 조각을 출력하지 않음 |
| 드리프트 검사 우회 | [권고] | `--` 주석으로는 우회 안 됨(직접 실행: 실패 처리). `/* ; CREATE UNIQUE INDEX "X" … NULLS NOT DISTINCT; */` 블록 주석으로는 허용 목록에 이름을 넣을 수 있음(직접 실행: 통과). 숨길 수 있는 것은 "DB에만 있는 고유 인덱스 1개"와 확장 선언뿐, 표·열·FK는 못 숨김 |
| `.env.example` | 통과 | 자리표시자만. 실제 값 없음 |
| `docs/SETUP-SUPABASE.md` | **[차단]** | Data API 끄기(또는 노출 스키마에서 `public` 제외)·RLS 안내가 없다. 이 브랜치의 `0001_init`에는 anon 권한 회수도 없어, 안내대로 5단계를 돌리면 모든 테이블이 Supabase Data API에 anon 키로 열린 채 만들어진다 |

### 문제 목록

| 등급 | # | 문제 | 재현 |
|---|---|---|---|
| [차단] | S-1 | `docs/SETUP-SUPABASE.md`에 "Data API 끄기 / RLS" 단계가 없음. 5단계(테이블 만들기) 앞에 넣고, 끈 뒤 anon 키로 `GET /rest/v1/Contact`가 거부되는지 확인하는 줄을 추가 | 문서 1~5단계를 그대로 따라 함 |
| P1 | — | 없음 | — |
| P2 | N | 360×740 폰(글꼴이 막힌 390×740 포함)에서 패널 Acknowledge 뒤 토스트의 Undo가 방금 누른 자리에 온다. 1초 뒤의 두 번째 탭이 확인을 취소한다 | 360×740 터치, 인시던트 패널 → Acknowledge → 1초 뒤 같은 자리 탭 |
| P2 | O | 목록 첫 Acknowledge가 375·360 폭, 또는 높이 664 이하에서 하단 메뉴 밑에 있다(−50~−170px) | 375×740 `/incidents` |
| P3 | P | 패널 Acknowledge 뒤 액션 줄이 가로로 2px 움직임 | 390, 패널 Acknowledge |
| P3 | Q | 한글은 그 브라우저의 첫 화면에서 시스템 글꼴, 다음 화면부터 Pretendard | 새 브라우저에서 한글 고객명이 있는 화면 |

### 판정

**머지 불가 (NOT MERGE-READY) — [차단] 1건(S-1, 문서 한 단락), P1 0건, P2 2건.** 글꼴 자체 호스팅, CSP, 워크플로 권한, 3열 액션, 확인 뒤 세로 고정은 모두 확인됐다. S-1은 문서에 한 단계를 넣으면 풀린다. P2-N은 이 브랜치가 내건 "같은 자리 두 번째 탭은 아무 일도 없다"가 360×740에서 깨지는 것이라 같이 고치기를 권한다(토스트를 액션 줄 위로 올리거나 폰 패널에서는 토스트의 Undo를 빼고 패널의 Undo 링크만 두는 식). P2-O는 이 브랜치가 만든 것으로 보이지 않아 별도 이슈로 권한다.

점검 한계: 목 API. Chromium만(WebKit·실기기 미확인). 한글·기호는 목 데이터에 없어 점검용 문구를 화면에 넣어 확인했다. main을 따로 빌드해 비교하지 않았으므로 P2-N·O가 이전부터 있었는지는 확인하지 못했다. 워크플로는 읽기만 했고 GitHub에서 실행하지 않았다. e2e 전체는 다시 돌리지 않았다. 대비는 눈으로만. Call order 회귀는 지난번의 Daon Retail › Checkout 대신 Haneul Air(고객 단계)로 했다.

## CI·글꼴 변경 재점검 — 2026-11-12

대상: `ci/workflows` @ `fa0174f` (수정 커밋 `98d5740`, `fa0174f`). 작성자와 독립된 점검, 제품 코드 변경 없음. 프로덕션 빌드 → `next start -p 3211`(E2E_ALLOW_MOCK=1, MOCK_API=1), `/auth/dev-login`, Playwright Chromium 터치(isMobile). 저장소의 `y-phone-press.spec.ts`가 아니라 점검용 스크립트를 따로 써서 측정했다.

| 항목 | 폭·조건 | 판정 | 측정·관찰 |
|---|---|---|---|
| P2-N 같은 자리 두 번째 탭 (목록·패널) | 360×740, 375×667, 390×664, 390×740, 412×800 × 글꼴 있음·막음 × 150ms/400ms/1s/2s/3s (100회, 회마다 새 탭) | 통과 | 100회 모두 POST 1건, 확인 상태 유지, 토스트의 Undo가 누른 버튼과 겹치지 않음. 두 번째 탭 자리에는 버튼·토스트가 없음. 이전 360×740의 1초 뒤 Undo 눌림 재현 안 됨 |
| P2-O 첫 인시던트 Acknowledge, 첫 화면 | 360×640 / 375×667 / 390×664 (글꼴 있음·막음 같음) | 통과 | 하단 메뉴까지 여유 +20.2 / +47.2 / +44.2px (이전 −170.1 / −123.6 / −57.1) |
| 필터 줄 한 줄 | 360·375·389 폭 | 통과 | 칩·선택 상자 모두 한 줄, 페이지 가로 넘침 0px |
| P3-P 패널 액션 줄 이동 | 390×740, 360×740 | 통과 | Acknowledge 전후 액션 줄 left 31→31, top·높이 그대로, 0px |
| 회귀 1440×900 | 목록·패널·Call order | 통과 | 목록 확인 POST 1건 "Acknowledged ✓ 03:16"(Undo로 되돌림), 패널 정상, Call order 16행, 콘솔 오류 0 |
| SETUP-SUPABASE 5단계 Data API 끄기 | 문서 | 통과 | 6단계 전 필수, 이유(anon 키 공개, RLS 없음), 체크리스트 포함 |
| anon 확인 절차 | 문서 | 통과 | `/rest/v1/Contact` curl, 200이면 열림·데이터 투입 중지, service_role 키 사용 금지 명시 |
| `dev` 환경 필수 설정 | 문서 | 통과 | 필수 승인자(소유자)·main만 허용을 건너뛸 수 없는 단계로 명시, 이유 포함 |
| DB 주소 범위 | dev-db.yml | 통과 | `DATABASE_URL`/`DIRECT_URL`은 확인 단계와 Prisma 3단계에만, `npm ci`에는 없음 |
| 주소 없음·형식 오류·자리표시자 | mask-db-urls.mjs 직접 실행 | 통과 | 빈 값·`notaurl`·`[YOUR-PASSWORD]` 모두 exit 1, 정상 값은 mask 후 exit 0 |
| 드리프트 블록 주석 우회 | check-migration-drift.mjs | 통과 | `/* */ ALTER …`, `/* c */ DROP …` 모두 exit 1, 주석만 있으면 exit 0. `node --test` 11/11 통과 |
| apt 재시도 후 계속 | ci.yml | P3 | 3회 실패하면 경고 후 계속. 실패 원인을 가리지 않고(미러 외 오류도) 넘어가지만, 빠진 라이브러리는 브라우저 시작에서 이름과 함께 실패하므로 실제 실패가 숨지 않는다 |
| actionlint | — | 미실행 | 이 환경에 없음 |

판정: P1·P2·[차단] 없음. P3 1건(apt 대체 경로). **MERGE-READY.**

## feat/console-live-api 화면 변경 persona-check — 2026-11-12

| 날짜 | 시나리오 | 버전 | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-12 | Responders 동시 수정 충돌 (P3-J), live | b60f372 | 준호 (1440 라이트, 390 다크) | 탭 B 편집 중 탭 A가 사람 제거 → B 제거 시 상단 "Changed — reload. Someone else changed the Responders; who is paged now shows after Reload", 카드 안 "The last change was not applied" + Reload, 하단 동일 안내. 390 가로 넘침 0. 제거 확인 대화상자 문구 명확 | 통과 | `shots/2026-11-12-live-api/live/resp-conflict-*.png` |
| 2026-11-12 | "Before your changes: if something broke" 흐린 제목 | b60f372 | 준호 | 편집 중 제목이 흐리게 바뀌고 "updates when you press Done" 안내가 위에 붙음. 읽기 순서 자연스러움 | 통과 | `shots/2026-11-12-live-api/live/resp-edit-*.png` |
| 2026-11-12 | 인시던트에서 세션 만료 뒤 Acknowledge, mock·live | b60f372 | 하은 (390 라이트) | "Your session ended — sign in again. Nothing was changed." + "Paging goes on as before: an incident you acknowledged here was not acknowledged, so its people are still being called." 초안 보존 안내, Sign in 버튼 | 통과 | `shots/2026-11-12-live-api/{mock,live}/session-ended-390.png` |
| 2026-11-12 | 로그인 상태에서 /login, next= 처리, mock·live | b60f372 | 하은 (390 다크) | /login → /incidents, ?next=/people → /people, //evil.com·https://evil.com → /incidents(외부 이동 없음), 인코딩된 ?a=//b#x 보존. 로그아웃 상태 /incidents?customer=x#y → next에 쿼리 보존(주소창 해시는 브라우저가 서버에 보내지 않아 빠짐) | 통과 | `shots/2026-11-12-live-api/{mock,live}/login-*.png` |
| 2026-11-12 | 사소한 문구 | b60f372 | 준호 | Responders 1명일 때 "is these 1" 단수 처리 없음 | P3 | — |

live 모드: 로컬 Postgres(/opt/pglocal, nobody, 데이터 /tmp/pgqa) + `npm run e2e:live` 4/4 통과. 검증자 분리 서브에이전트는 이 환경에서 쓸 수 없어 QA가 직접 화면만 보고 판정. 판정: P0·P1·P2 없음.

### 2026-11-12 fix/principal-logs — 고객 SUSPENDED 시 포털 세션 종료 (live, 범위: 로그인·세션)

| 날짜 | 시나리오 | 버전(커밋) | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-12 | 포털 사용자 로그인 뒤 고객 SUSPENDED, 새로고침 | 43ebeb9 | 고객 포털 사용자 (1440 라이트, 390 다크) | 두 폭 모두 307 /incidents → 303 /auth/ended → 200 /login, 오류 화면·반복 없음, ao_session 쿠키 삭제됨, 390 가로 스크롤 없음 | 통과 | `docs/qa/shots/2026-11-12-portal-suspend/portal-active-*.png`, `docs/qa/shots/2026-11-12-portal-suspend/portal-suspended-reload-*.png` |
| 2026-11-12 | 다시 ACTIVE로 바꾼 뒤 로그인 | 43ebeb9 | 고객 포털 사용자 (1440, 390) | /login → a viewer 링크 → /incidents, 쿠키 다시 발급, 자기 고객(Acme Demo)만 보임 | 통과 | `docs/qa/shots/2026-11-12-portal-suspend/portal-reactivated-*.png` |
| 2026-11-12 | 고객 SUSPENDED 동안 직원(Admin) | 43ebeb9 | 준호 (1440, 390) | 로그인·새로고침·/c/acme-demo/call-order 모두 200, 정지된 고객 데이터도 그대로 보임 | 통과 | `docs/qa/shots/2026-11-12-portal-suspend/staff-suspended-*.png` |
| 2026-11-12 | 유효한 세션으로 /auth/ended 방문 | 43ebeb9 | 준호 (1440, 390) | 303 → /incidents, 쿠키 유지, 새로고침해도 로그인 유지. 로그아웃 상태 /auth/ended → /login | 통과 | `docs/qa/shots/2026-11-12-portal-suspend/staff-auth-ended-*.png` |
| 2026-11-12 | 정지된 고객의 포털 사용자가 다시 로그인 시도 (dev 로그인) | 43ebeb9 | 고객 포털 사용자 (1440, 390) | /auth/dev-login?as=viewer → 404, 스타일 없는 평문 "Not found"만 보이고 다시 로그인으로 갈 길이 없음. dev 전용 경로라 실제 운영 SSO 경로에서 어떻게 보일지는 확인 못 함(SSO 미연결) | P2 | `docs/qa/shots/2026-11-12-portal-suspend/portal-suspended-signin-*.png` |
| 2026-11-12 | 세션 종료 이유 안내 | 43ebeb9 | 고객 포털 사용자 | 정지 뒤 /login이 아무 안내 없이 일반 로그인 화면이라, 사용자는 왜 로그아웃됐는지 모르고 다시 로그인을 시도하게 됨("Your account's access is paused — contact your MSP" 같은 문구 없음) | P2 | `docs/qa/shots/2026-11-12-portal-suspend/portal-suspended-reload-390-dark.png` |

live 모드: 로컬 Postgres(/opt/pglocal, nobody, 데이터 /tmp/pgqa3) + `e2e-live/prepare.mjs` 시드 + `next dev`(LIVE_DEV_LOGIN=1). 시드에 포털 사용자가 없어 SQL로 usr_dev_viewer를 CUSTOMER Contact ct_acme_jisu(cus_acme)에 연결하고 User.customerId=cus_acme로 바꿈. 스크립트 `docs/qa/shoot-portal-suspend.mjs`. 검증자 분리 서브에이전트는 이 환경에서 쓸 수 없어 QA가 화면과 이동 기록만 보고 판정. 판정: P0·P1 없음, P2 2건.

### 2026-11-12 세션 종료 안내 두 화면 (fix/principal-logs @ 93ab48f, mock)

| 날짜 | 시나리오 | 버전(커밋) | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-12 | 로그아웃 상태 /login?ended=1 안내 문구 | 93ab48f | 고객 포털 사용자 (1440 라이트, 390 다크) | 상자 하나에 "You were signed out. If you can't sign back in, contact your administrator." 한 줄 안내. 그냥 /login에는 안내 없음. 가로 스크롤 없음. 본문 대비 충분(라이트 #1b1a17/#fbfaf7, 다크 #eeeae1/#12110f). 앞서 기록한 P2(세션 종료 이유 안내 없음) 해소 | 통과 | `docs/qa/shots/2026-11-12-session-ended-notice/login-{ended,plain}-*.png` |
| 2026-11-12 | 유효한 세션으로 /auth/ended?from=layout 방문 | 93ab48f | 준호 (1440 라이트, 390 다크) | 200 한 번(리다이렉트 반복 없음), 꾸밈 없는 화면 "Something went wrong — try again / The console could not load your account just now.", Try again 링크 98×44, Sign out 버튼 92×44, 가로 스크롤 없음, 다크에서도 읽힘(Sign out 흰 글자/#6b6b6b 약 5.3:1). Try again → /incidents 200, 세션 유지. Sign out → 303 /auth/sign-out → /login?signedOut=1, 쿠키 삭제, 이후 /incidents → /login?next=%2Fincidents | 통과 | `docs/qa/shots/2026-11-12-session-ended-notice/ended-layout{,-tryagain,-signout}-*.png` |

mock 모드(`MOCK_API=1 next dev -p 3107`), 스크립트 `docs/qa/shoot-ended-notice.mjs`. live 모드(정지 고객 포털 사용자 → /login?ended=1, dev-login 재시도)는 이번에 하지 않음. 검증자 분리 서브에이전트는 이 환경에서 쓸 수 없어 QA가 화면과 이동 기록만 보고 판정. 범위 밖 참고: /login의 mock 전용 dev 로그인 링크는 높이 14px(dev 전용이라 판정에서 뺌). 판정: P0·P1·P2 없음.

### 2026-11-13 Responders 편집 행 고정 (P3-K) + nonce CSP (feat/console-hardening-p3k @ 61b4bb2, mock)

| 날짜 | 시나리오 | 버전(커밋) | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-13 | Edit 누르기: 행이 움직이는가 | 61b4bb2 | MSP 관리자 (Admin, 1440, 390) | Edit 누른 전후 Mirae Pay 행 9개 위치 변화 0px(두 폭 모두). 편집 버튼이 같은 자리에서 Done으로 바뀜. 가로 스크롤 없음 | 통과 | `docs/qa/shots/2026-11-13-p3k/msp-admin/admin-{1440,390}-{2-before-edit,3-edit-mode}.png` |
| 2026-11-13 | Add staff / Add person 찾기 | 61b4bb2 | MSP 관리자 (1440, 390) | 추가 입력(Add MSP staff… 선택, Add a Mirae Pay person 폼)은 마지막 행 아래. Edit 직후 화면에는 보이지 않고 패널을 내려야 함: 1440에서 첫 행 기준 약 1000px, 390에서 Edit 버튼 기준 약 2400px 아래. 편집 모드 안내문("each change applies at once")에 추가 위치 언급 없음. 찾으면 입력은 쓸 만함(390에서 버튼 44px) | P2 | `docs/qa/shots/2026-11-13-p3k/msp-admin/admin-{1440,390}-{3-edit-mode,4-add-area}.png` |
| 2026-11-13 | 추가 후 아래 요소가 포인터 밑에서 움직이는가 | 61b4bb2 | MSP 관리자 (1440, 390) | Chromium(스크롤 앵커 켜짐): Add 버튼 화면 위치 변화 0px, 새 사람은 위쪽 목록에 들어가고 토스트 "… added to Responders of Mirae Pay". 앵커 끈 상태(Safari 모의, overflow-anchor:none): Add 버튼이 1440에서 +124px, 390에서 +100px 내려가 연속 추가 시 포인터가 버튼을 놓침. 추가 직후 "Reach now: OK" 줄이 갱신됨 | P2 | `docs/qa/shots/2026-11-13-p3k/msp-admin/admin-{1440,390}-5-after-add.png` |
| 2026-11-13 | 읽기 모드 (호출 순서 읽기) | 61b4bb2 | 온콜 직원 (Operator, 1440, 390) | 패널 상단 문장·Paged·Steps·"Read only. Changing the call order needs the Admin role" 그대로. Responders 블록: 이유 문구 "Changing Responders needs the Admin role. You are signed in as Operator."와 Edit 비활성. Add 입력·폼은 없음. 가로 스크롤 없음 | 통과 | `docs/qa/shots/2026-11-13-p3k/oncall/operator-{1440,390}-6-read-responders.png` |
| 2026-11-13 | 읽기 모드 (호출 순서 읽기) | 61b4bb2 | 고객 포털 열람자 (Viewer, 1440, 390) | 위와 같음(Viewer 문구). 편집용 빈칸·Add 컨트롤 0개. 담당 연락처는 마스킹 유지. 한계: mock에서는 Viewer도 고객 전체(14곳)가 보임(고객 범위 격리는 live에서만 확인 가능, 이번 변경과 무관) | 통과 | `docs/qa/shots/2026-11-13-p3k/portal/viewer-{1440,390}-6-read-responders.png`, `portal/viewer-390-2-before-edit.png` |
| 2026-11-13 | nonce CSP: 브라우저 콘솔 위반 | 61b4bb2 | 세 역할 (1440, 390) | next build + start. 응답 헤더 CSP: script-src 'self' 'nonce-…' 'strict-dynamic', style-src 'self' 'unsafe-inline', frame-ancestors 'none'. /login, /incidents, /call-order, /c/mirae/call-order, /people, /monitoring, /customers, /settings 방문 중 CSP 위반 0건, 페이지 오류 0건. 404 리소스 1건(Operator 1440 첫 실행에서만, CSP 아님, 어느 주소인지 미확인) | 통과 | (콘솔 출력만) `docs/qa/shoot-p3k-csp.mjs` |

mock 모드(`MOCK_API=1 E2E_ALLOW_MOCK=1 next build` 후 `next start -p 3191`), Chromium은 /opt/pw-browsers/chromium 지정. 스크립트 `docs/qa/shoot-p3k*.mjs`. 검증자 분리 서브에이전트는 이 환경에서 쓸 수 없어 QA가 소스를 읽지 않고 화면과 측정값만 보고 판정. 판정: P0·P1 없음, P2 2건(Add 입구가 첫 화면에 없음, 앵커 없는 브라우저에서 Add 버튼 이동).

후속 수정(권고 반영, 재검증 필요): Add staff / Add person ↓ 바로가기 링크(Done 옆), 추가 후 Add 버튼 뷰포트 위치 유지(스크롤 앵커 없음에서 ≤4px, e2e), /auth/session 세션 키는 서명 검증 뒤에만, CONSOLE_ORIGIN 예외는 mockMode 공통 판정, HTML no-store.

### 2026-11-13 Responders 후속 수정 재검증 (P3-K 권고 A·B) (feat/console-hardening-p3k @ 9eeb544, mock)

| 날짜 | 시나리오 | 버전(커밋) | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-13 | A. 편집 후 "Add staff / Add person ↓" 바로가기 찾기·동작 | 9eeb544 | MSP 관리자 (1440, 390) | Edit 누르면 Done 바로 왼쪽에 링크가 나타나 같은 헤더 줄에서 보임(1440: 169x26, 390: 169x44). 누르면 직원 추가 선택 칸으로 스크롤되고 포커스 이동(두 폭 모두 화면 안, 가로 스크롤 없음). 누르기 전후 기존 행 간격 변화 0px(두 폭, 앵커 켜짐·꺼짐). 한계: 1440에서 링크 높이 26px(데스크톱이라 44px 기준 밖, 참고) | 통과 | `docs/qa/shots/2026-11-13-p3k-recheck/msp-admin/admin-{1440,390}-anchor{on,off}-{1-edit-mode-link,2-after-link}.png` |
| 2026-11-13 | B. 연속 추가 2회 시 Add 버튼 화면 위치 | 9eeb544 | MSP 관리자 (1440, 390; 스크롤 앵커 켜짐·꺼짐) | 직원 추가 2회: Add 버튼 y 변화 0px(4개 조건 모두), 포커스는 직원 선택 칸으로 이동(화면 안). 사람 추가 2회: 변화 -1~+1px(≤4px), 포커스는 이름 칸으로 이동, 토스트 "… added to Mirae Pay as Notify only", Now/Reach now 줄 갱신. 이전 측정 +100~124px에서 해소 | 통과 | `docs/qa/shots/2026-11-13-p3k-recheck/msp-admin/admin-{1440,390}-anchor{on,off}-{3-staff-add1,3-staff-add2,4-person-add1,4-person-add2}.png` |
| 2026-11-13 | CSP 위반 | 9eeb544 | MSP 관리자 (1440, 390) | /c/mirae/call-order에서 Edit, 링크, 추가 4회 전 과정 중 securitypolicyviolation 이벤트 0건, 콘솔 CSP 메시지·페이지 오류 0건(4개 조건) | 통과 | (콘솔 출력만) |

mock 모드(`MOCK_API=1 E2E_ALLOW_MOCK=1 next build` 후 `next start -p 3217`), Chromium /opt/pw-browsers/chromium. 폭마다 서버를 새로 띄워 mock 상태 초기화. 앵커 끔은 `*{overflow-anchor:none}` 주입. 스크립트는 저장소 밖에 둠. 검증자 분리 서브에이전트는 쓸 수 없어 소스를 읽지 않고 화면·측정값만 봄. 판정: P0·P1·P2 없음, 두 권고 해소.

### 2026-11-13 고객 상태 변경 · 오프보딩 체크리스트 · Not paged 표시 (#20, D-43) (feat/console-customer-status @ cade37d, mock)

| 날짜 | 시나리오 | 버전(커밋) | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-13 | 일시중지 → 재개 (mirae/bora) | cade37d | MSP 관리자 (Admin, 1440, 390) | Change status → Suspend…/Terminate… 선택 → 사유 입력 전 Suspend 버튼 비활성, 입력 후 활성. 완료 시 토스트 "… suspended. Nobody is paged for its alarms." 상태 카드가 SUSPENDED와 "nobody is paged" 문장으로 바뀜. Resume은 "Incidents from the suspended period will not be paged, even after you resume" 안내. 재개 후 ACTIVE. 390에서 버튼 316x44, 가로 스크롤 없음 | 통과 | `docs/qa/shots/2026-11-13-customer-status/msp-admin/admin-{1440,390}-{4-options,5-suspend-form,6-after-suspend,7-resume-form,8-after-resume}.png` |
| 2026-11-13 | 종료(Terminate) 흐름 (gaon/jeil) | cade37d | MSP 관리자 (1440, 390) | "This cannot be undone." 붉은 상자 + 결과 4줄(호출 중단, AlarmOps 관리 알람 삭제·그 외 미접촉, 고객이 연결 스택 제거, 30일 후 데이터 삭제). 사유만 있으면 버튼 비활성, 이름 불일치("wrong name") 비활성, 정확히 입력 시 활성 + "The name matches." 후 종료 → TERMINATED + 체크리스트 1 of 5. 한계: 확인 입력칸 높이 32px(390에서도, 다른 입력은 44), 활성 종료 버튼은 흰 바탕 붉은 글자로 위험 강조가 약함 | 통과 (참고 2) | `.../msp-admin/admin-{1440,390}-{9-terminate-form,10-terminate-wrong-name,11-terminate-ready,12-after-terminate}.png` |
| 2026-11-13 | 503 COMMANDS_UNAVAILABLE (dasol 종료) | cade37d | MSP 관리자 (1440, 390) | 대화상자 안에 붉은 안내 "The queue that deletes the customer's alarms is not available, so the customer was not terminated. Nothing was changed… Try again in a few minutes, or ask the platform team to check the alarm-commands queue. (requestId …)". 사유·이름 입력 유지, 상태 ACTIVE 그대로, 재시도 가능. "alarm-commands queue"는 운영팀 내부 용어 | 통과 (참고 1) | `.../msp-admin/admin-{1440,390}-13-dasol-503.png` |
| 2026-11-13 | 오프보딩 체크리스트 (iruda) | cade37d | MSP 관리자 (1440, 390) | "2 of 5 done", 단계별 DONE/NEEDS A PERSON 표시, "Cleanup needed" 노란 상자(수신 4건, 마지막 시각, "No incident is opened and nobody is paged"). 알람 삭제 단계는 노트 없으면 "Mark done" 비활성, 입력 후 활성 → 3 of 5, 노트 표시. 스택 제거 단계는 노트 선택 사항, "Mark it done only when it really is: AlarmOps cannot check it for you" 안내. 날짜 30일 보존 문구 있음. 사용자에게 `CAPABILITY_DISABLED: 4812…` 원문 코드가 보임. 단계 상태 라벨이 DONE/NEEDS A PERSON(요청 시 PENDING 표기는 알람 삭제 대기 단계에서만) | 통과 (참고 3) | `.../msp-admin/admin-{1440,390}-{14-iruda-checklist,15-markdone-alarms,15-markdone-stack,16-after-markdone}.png` |
| 2026-11-13 | 고객 트리 태그 · 목록 | cade37d | MSP 관리자 (1440, 390) | 1440 트리에 Eden "SUSPENDED", Iruda/종료한 고객 "TERMINATED" 태그. 390은 고객 선택 시트에서 SUSPENDED 태그 확인. /customers 목록 14곳 상태 배지·열린 인시던트 수, 가로 스크롤 없음. 목록 머리글 문구 "The full customer list is not built yet." 는 미완성 안내처럼 읽힘 | 통과 (권고 1) | `.../msp-admin/admin-{1440,390}-{1-list,2-tree-other}.png`, `admin-390-20-tree-picker.png` |
| 2026-11-13 | 인시던트 "Not paged" 표시 (eden, 해결됨 필터) | cade37d | MSP 관리자·온콜 직원 (1440, 390) | /incidents?status=RESOLVED 에서 Eden Mobility 행에 "Not paged (customer suspended)" 호박색 표시, 두 폭 모두. 같은 행 호출 열에 "No owner · not escalating"이 함께 있어 무슨 뜻인지 겹쳐 읽힘. 재개한 고객(mirae/bora)의 기존 인시던트에는 "Not paged"가 남아 재개 안내와 일치 | 통과 (참고 4) | `.../oncall/operator-{1440,390}-19-eden-resolved.png`, `msp-admin/admin-{1440,390}-19-eden-resolved.png` |
| 2026-11-13 | 비활성 동작 + 이유 · 일시중지 고객은 호출 안 됨 이해 | cade37d | 온콜 직원 (Operator, 1440, 390) | Change status가 비활성(aria-describedby로 이유 연결), 아래 "Changing a customer's status needs the Admin role. You are signed in as Operator." 가 보임. 강제 클릭해도 변화 없음. SUSPENDED 카드에 "nobody is paged"와 업무시간 요약 안내. iruda에서 체크리스트·Mark done 0개(관리자 전용). 상태 변경 시각은 "not shown to your role" | 통과 | `.../oncall/operator-{1440,390}-{1-eden-suspended,2-iruda-terminated,3-incidents-resolved}.png` |
| 2026-11-13 | 직원 전용 컨트롤 노출 | cade37d | 고객 포털 열람자 (Viewer, 1440, 390) | Mark done·체크리스트·Suspend/Terminate 대화상자는 0개. 그러나 상태 카드에 비활성 "Change status" 버튼과 "Changing a customer's status needs the Admin role. You are signed in as Viewer." 문구가 그대로 보이고, "When the status changed is not shown to your role" 도 노출. 상태 카드 문구가 "customer contacts and MSP staff"를 언급. 한계: mock에서는 Viewer도 14곳 전체가 보이고 Customers 메뉴도 보임(고객 범위 격리는 live에서만 확인 가능) | P2 | `docs/qa/shots/2026-11-13-customer-status/portal/viewer-{1440,390}-{1-list,2-mirae,3-iruda,4-incidents-resolved}.png` |
| 2026-11-13 | CSP 위반 · 오류 | cade37d | 세 역할 (1440, 390) | next build + start. /customers, /customers/{mirae,eden,iruda,dasol,gaon,jeil,bora}, /incidents(+RESOLVED·customer=eden) 전 과정에서 securitypolicyviolation 0건, 콘솔 CSP 메시지 0건, 페이지 오류·4xx/5xx 응답 0건 | 통과 | (콘솔 출력만) |
| 2026-11-13 | 키보드·초점 | cade37d | MSP 관리자 (1440) | Suspend… 열면 초점이 사유 입력칸으로 이동, role=dialog 있음. Esc로 닫히나 초점이 Change status가 아닌 body로 떨어짐 | P2 | (콘솔 출력만) |

mock 모드(`MOCK_API=1 E2E_ALLOW_MOCK=1 next build` 후 `next start -p 3191`), Chromium /opt/pw-browsers/chromium. 스크립트는 저장소 밖(scratchpad)에 둠. 검증자 분리 서브에이전트는 쓸 수 없어 소스를 읽지 않고 화면·측정값만 보고 판정. 서버는 흐름 중 상태가 쌓이므로(종료는 되돌릴 수 없음) 일부 캡처는 앞서 종료·일시중지한 고객이 트리에 함께 보임. 판정: P0·P1 없음, P2 2건(포털 열람자에게 직원용 비활성 컨트롤·문구 노출, Esc 후 초점 소실).

2026-11-13 후속: qa-ux 권고(포털 사용자에게 직원 컨트롤 숨김, /customers 문구, Esc 후 초점 복귀, 503 문구, CAPABILITY_DISABLED 설명, 확인 입력칸 44px, 활성 위험 버튼) 및 security 권고(상태 미상은 ACTIVE로 보이지 않음, 사유·메모 500자, 오류는 errorLine) 반영 — 이 커밋의 다음 커밋, mock e2e 전체 재실행.

### 2026-11-13 재검증: 고객 상태 화면 후속 수정 (feat/console-customer-status @ 3f39240, mock)

| 날짜 | 시나리오 | 버전(커밋) | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-13 | 1. 포털 사용자에게 직원 컨트롤 숨김 | 3f39240 | 고객 포털 (as=portal, 1440, 390) | /customers/{mirae,eden,iruda}: Change status 버튼 0개, "Admin role"·"not shown to your role" 문구 0건, 상태 카드 없음. 머리 배지(ACTIVE/SUSPENDED/TERMINATED)와 Incidents/Call order 링크만 보임. 가로 스크롤 없음 | 통과 | `docs/qa/shots/2026-11-13-customer-status-recheck/portal/viewer-{1440,390}-{mirae,eden,iruda}.png` |
| 2026-11-13 | 2. /customers 머리글 | 3f39240 | 포털·관리자 (1440, 390) | "Each customer, its status and open incidents." | 통과 | (본문 출력) |
| 2026-11-13 | 3. Esc 후 초점 | 3f39240 | MSP 관리자 (키보드, 1440, 390) | Suspend 양식 Esc, Terminate 양식 Esc: 초점이 Change status로 복귀. Mark done 입력 Esc: 초점이 Mark done…으로 복귀. 옵션 목록(Suspend…/Terminate…)은 Esc로 닫히지 않음(대화상자 아님, 초점은 유지) | 통과 (참고 1) | (콘솔 출력) |
| 2026-11-13 | 4a. 503 문구 | 3f39240 | MSP 관리자 (1440, 390) | "Alarm deletion can't be sent right now, so the customer was not terminated. Nothing was changed. Try again later or ask the platform team. (requestId …)" 내부 큐 이름 없음. 사유·이름 입력 유지. 1440은 입력칸 바로 아래 보임. 390은 오류가 스크롤 위치 맨 위로 리셋된 대화상자의 아래쪽에 있어 처음 화면에는 얇은 붉은 선만 보이고 스크롤해야 읽힘(고정 하단 버튼이 가림) | 통과 (권고 1) | `.../msp-admin/admin-{1440,390}-27-dasol-503-viewport.png`, `admin-390-27-dasol-503-scrolled.png` |
| 2026-11-13 | 4b. CAPABILITY_DISABLED | 3f39240 | MSP 관리자 (1440, 390) | 쉬운 문장 "This account has no AlarmWriter role. Delete the AlarmOps alarms by hand, then mark this step done." 이 먼저, 코드 줄은 그 아래 | 통과 | `.../msp-admin/admin-{1440,390}-23-iruda.png` |
| 2026-11-13 | 4c. 종료 입력칸·버튼 | 3f39240 | MSP 관리자 (1440, 390) | 390: 입력칸 316x44, 종료 버튼 316x44. 1440: 36px, 30px(데스크톱). 활성 종료 버튼 배경 rgb(180,35,24) 흰 글자(단색 적색), 비활성은 회색 | 통과 | `.../msp-admin/admin-{1440,390}-21-terminate-ready-red.png` |
| 2026-11-13 | 5. 부작용: Responders 제거 확인에 적색 스타일 | 3f39240 | MSP 관리자 (/c/mirae/call-order, 1440, 390) | Remove… 후 모달 "Remove Taemin Jung from Responders of Mirae Pay?" 의 확정 버튼이 같은 단색 적색(rgb 180,35,24), 취소 "Keep …"은 흰 버튼. 초점은 안전한 Keep에서 시작, Esc 후 Remove…로 복귀. 390에서 두 버튼 316x44. 되돌릴 수 있는(Undo) 작업이지만 호출 대상에서 빠지는 삭제성 동작이라 적색이 어울리고 종료 대화상자와 일관 | 통과 (허용) | `.../msp-admin/admin-{1440,390}-25-responders-remove-confirm.png` |
| 2026-11-13 | 역할 회귀 · CSP | 3f39240 | 관리자·온콜(Operator)·포털 (1440, 390) | 관리자: 일시중지/종료/체크리스트/Not paged 이전과 동일. Operator: Change status 비활성+Admin 문구, Mark done 0개. 전 과정 securitypolicyviolation 0건, 콘솔 CSP·페이지 오류·4xx/5xx 0건 | 통과 | (콘솔 출력) |

mock 모드(MOCK_API=1 E2E_ALLOW_MOCK=1 next build 후 next start -p 3191), Chromium /opt/pw-browsers/chromium. 소스를 읽지 않고 화면·측정값만 봄. 판정: P0·P1 없음. 권고 1(390 폭에서 503 오류가 첫 화면에 안 보임), 참고 1(옵션 목록 Esc로 안 닫힘; 같은 줄 Change status 토글로 닫음), 참고 2(오류 후 초점이 body로 감: 재시도 시 Tab 위치 소실). 변경 요청 중 /customers 이외에도 mock 상태가 서버 재시작 사이에 이어진 구간이 있어 일부 단계(체크리스트 알람 삭제)는 이미 완료 상태에서 시작.

2026-11-13 재검증 후속: 대화상자 동작 실패 시 오류 줄(role=alert, tabIndex=-1)로 초점 이동 + scrollIntoView(nearest)로 390px에서 하단 버튼 위에 보이게 함(상태 변경·Mark done 모두), 390px e2e 추가.

### 2026-11-15 D-43/D-45/D-46 화면: 법적 보존·내보내기·삭제 기록·업무시간 요약·지금 에스컬레이션 (feat/console-d45-wiring @ 81e0c5a, mock)

| 날짜 | 시나리오 | 버전(커밋) | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-15 | 법적 보존 카드 (mirae) | 81e0c5a | MSP 관리자 (1440, 390) | "NO HOLD" + 자동 삭제가 멈춘다는 설명. "Place hold"는 사유 비었을 때 비활성, 입력 시 활성. 등록 후 ON HOLD, Placed/By/Reason 표시, 토스트. Release 확인 창 "...may be everything past its retention period. This cannot be undone." 사유 선택. 사유 500자에서 조용히 잘림. 가로 스크롤 없음. By 칸에 원시 사용자 id "usr_haeun" 표시(삭제 기록 표의 By 칸도 동일). 해제 문구 "cannot be undone"은 다시 보존을 걸 수 있어 혼동 소지 | 통과 (권고 2, 참고 1) | `docs/qa/shots/2026-11-15-d45/admin-{1440,390}-{hold-form,hold-placed,hold-release-confirm,hold-released}.png` |
| 2026-11-15 | 종료 고객 내보내기 (iruda, bora) | 81e0c5a | MSP 관리자 (1440, 390) | "Export incident history (CSV)" + "Available until 2026-12-06 (end of the return period)". 다운로드 성공(incidents-cus_iruda-2026-11-08.csv 488B, UTF-8 BOM, 이름·연락처 없음). 버튼 198x32(1440), 198x44(390). 보존 중에도 같은 기한 문구 유지. 기한 경과 상태는 mock에 고객이 없어 화면 확인 불가 | 부분 (기한 경과 비활성·이유는 미검증) | `docs/qa/shots/2026-11-15-d45/admin-{1440,390}-{iruda,iruda-held,export-after}.png`, `docs/qa/shots/2026-11-15-d45/export-{1440,390}.csv` |
| 2026-11-15 | 삭제 기록 표 + 보존 일정 | 81e0c5a | MSP 관리자 (1440, 390) | 단계/건수/시각/주체 표. 1440 표, 390 카드(Stage:/Counts:/Time:/By:). "What was deleted for X, and when. This is the data of the deletion certificate: counts only, no content." 보존 일정 3줄(연락처 12-06, 감사 로그 2028-11-05, 익명 SLA 2031-11-06), 보존 중이면 "Paused by the legal hold". 없을 때 "Nothing has been deleted yet." 1 webhook tokens 단수/복수 오류. "deletion certificate"가 고객 제출용 증빙임은 한 줄로 전달되나 인쇄/내보내기 수단이 없음 | 통과 (권고 1, 참고 1) | `docs/qa/shots/2026-11-15-d45/admin-{1440,390}-iruda.png`, `admin-{1440,390}-hold-placed.png` |
| 2026-11-15 | 업무시간 요약 배지 | 81e0c5a | MSP 관리자·온콜 (1440, 390) | 1440 "Business-hours summary: 2" 184x44, 390 숫자만 "▲ 2" 44x44(aria-label은 전체 문구). 열면 "Summary of ...: the 10:00 summary of the latest business day. Nobody was paged for these." + Suspended customers(Eden) + Cleanup needed(Iruda) 링크. 삼각 기호+숫자만으론 휴대폰에서 의미 추측 불가, 숫자 2가 고객 수인지 인시던트 수인지 불명(항목은 1건씩) | 통과 (권고 1, 참고 1) | `docs/qa/shots/2026-11-15-d45/{admin,operator}-{1440,390}-digest-open.png` |
| 2026-11-15 | 지금 에스컬레이션 비활성 | 81e0c5a | 온콜·관리자 (1440, 390) | 일시중지(mirae)·종료(bora) 고객 인시던트: Escalate now 비활성, 아래에 "This customer is suspended/terminated: nobody will be paged, so there is nobody to escalate to." (aria-describedby 연결). 정상 고객(hanbit)은 활성. 390에서 44px. 일시중지 전에 열린 인시던트에는 여전히 "call Yuna 03:22 → call everyone 03:27" 단계가 보여 문구와 모순. 종료 고객 인시던트에 "even if the customer is resumed" 문구(종료는 재개 불가) | 통과 (권고 1, 참고 1) | `docs/qa/shots/2026-11-15-d45/{operator,admin}-{1440,390}-incident-{mirae-susp,bora-term,hanbit-normal}.png` |
| 2026-11-15 | 보존 관련 통제 노출 | 81e0c5a | 온콜(Operator), 직원 Viewer (1440, 390) | 보존 보류 버튼·내보내기·삭제 기록·보존 상태 모두 없음. 대신 "DATA RETENTION: The legal hold, the incident export and the deletion record need the Admin role. You are signed in as Operator." 한 장. 보존 보류 여부 자체도 볼 수 없음. 배지는 Operator·Viewer(직원)에게 보임 | 통과 (참고 2) | `docs/qa/shots/2026-11-15-d45/{operator,viewer}-{1440,390}-cust-{iruda,eden}.png` |
| 2026-11-15 | 직원 전용 요소 노출 | 81e0c5a | 고객 포털 열람자 (as=portal, 1440, 390) | /customers/{iruda,eden}: 법적 보존·내보내기·삭제 기록·DATA RETENTION 카드·Change status·업무시간 배지 모두 0건. 머리 배지와 Incidents/Call order 링크만 | 통과 | `docs/qa/shots/2026-11-15-d45/portal-{1440,390}-cust-{iruda,eden}.png` |
| 2026-11-15 | CSP · 오류 · 가로 스크롤 | 81e0c5a | 전 역할 (1440, 390) | next build + start. 고객 상세, 인시던트 상세, 보존/내보내기/해제 조작, 배지 열기 전 과정 securitypolicyviolation 0건, 콘솔 CSP 0건, 페이지 오류·4xx/5xx 0건, 가로 스크롤 없음 | 통과 | (콘솔 출력) |

판정: P0·P1 없음. mock 모드(MOCK_API=1 E2E_ALLOW_MOCK=1 next build 후 next start -p 3191), Chromium /opt/pw-browsers/chromium, 소스를 읽지 않고 화면·측정값만 봄(검증자 분리 서브에이전트 사용 불가). 시험 중 mock 상태 변경: mirae 일시중지, bora 종료, mirae·iruda 보존 걸기/풀기(서버는 종료함). 권고: (1) By 칸 원시 id usr_haeun를 이름으로 (2) 휴대폰 배지 의미 불명 (3) 일시중지 이전 인시던트의 호출 단계 문구 모순 (4) 삭제 기록 증빙 출력 수단 없음 (5) 해제 문구 "cannot be undone". 참고: webhook tokens 단복수, 배지 숫자 기준, 보존 중에도 내보내기 기한 표시, 종료 고객에 resumed 문구, Operator는 보존 여부를 못 봄, 기한 경과 내보내기 비활성은 mock으로 검증 못 함.

- Follow-ups of the 81e0c5a review (security 권고 1-4, qa-ux A-E and the cheap items) were made in the commit after 1ee2de6: session-ended export, server-built file name, names in By, phone badge label, paused paging steps, printable deletion record, release text, counters, kumho (return period over) in the mock.

### 2026-11-15 재검증: D-43/D-45/D-46 후속 수정 (feat/console-d45-wiring @ af16c26, mock)

| 날짜 | 시나리오 | 버전(커밋) | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-15 | A. By 칸 이름 | af16c26 | MSP 관리자 (1440, 390) | 보존 걸기/해제·삭제 기록 By = "Haeun Kim (usr_haeun)", 시스템 단계 = "System". 다른 사용자는 원시 id(이름 맵 없음, 이 mock에서는 재현 안 됨) | 통과 (참고) | `docs/qa/shots/2026-11-15-d45-recheck/admin-{1440,390}-{kumho,mirae}-held.png` |
| 2026-11-15 | B. 휴대폰 배지 | af16c26 | 관리자·온콜 (360, 390, 1440) | 360 "Summary 2" 83x44, 로고 마크만(글자 숨김, aria-label "AlarmOps home"), 390 "Summary 2" 2줄 80x44 + AlarmOps 글자 보임, 가로 스크롤 없음. 패널이 "The number 2 in the top bar counts those 1 incidents and 1 customers." 로 기준 설명(단수 "1 incidents/1 customers" 문법 오류) | 통과 (참고 2) | `.../{admin,operator}-{360,390,1440}-{topbar,digest-open}.png` |
| 2026-11-15 | C. 일시중지 고객 인시던트 | af16c26 | 관리자 (1440, 390) | mirae 일시중지 후 "PAGED: Paging paused (customer suspended)", 이전의 "call Yuna 03:22 → call everyone" 단계 사라짐, "no steps are scheduled", Escalate now 비활성+이유. 종료 고객 인시던트는 mock에 없어 미확인 | 통과 | `.../admin-{1440,390}-mirae-incident-susp.png` (전: `admin-1440-mirae-incident-before.png`) |
| 2026-11-15 | D. 삭제 기록 인쇄 | af16c26 | 관리자 (print 미디어) | 인쇄 화면에 제목 "Deletion record: Kumho Clinic" + 표 + 보존 일정만, 내비·사이드바·버튼 없음, 글자 읽힘. A4 PDF 1쪽. 출력일·서명란은 없음 | 통과 (참고 1) | `.../print-kumho-viewport.png`, `print-kumho.pdf`, `print-kumho-pdf-1.png` |
| 2026-11-15 | E. 해제 확인 문구 | af16c26 | 관리자 (1440, 390) | "Automatic deletion resumes on the schedule shown in the deletion record below. Anything already past its date is deleted by the next daily run." 사유 카운터 "0 of 500 characters" | 통과 | `.../admin-{1440,390}-{release-confirm,kumho-release-confirm,mirae-release-confirm}.png` |
| 2026-11-15 | 내보내기 기한 경과(kumho) | af16c26 | 관리자 (1440, 390) | 버튼 비활성(aria-describedby), "The return period ended on 2026-10-01. The incident details were deleted and can no longer be exported." 보존 걸어도 "The legal hold does not extend this window." 표시, 여전히 비활성. 카운터 "30 of 500 characters". "1 webhook token" 단수 | 통과 | `.../admin-{1440,390}-kumho{,-held,-hold-form}.png` |
| 2026-11-15 | 세션 종료 시 내보내기 | af16c26 | 관리자 (1440, 390) | 정상 시 CSV 다운로드. 쿠키 삭제 후 Export: 파일 저장 없음, "Your session ended — sign in again. Nothing was changed." 대화상자+Sign in. export.csv 401은 예상된 응답 | 통과 | `.../admin-{1440,390}-export-session-ended.png` |
| 2026-11-15 | 포털·운영자 회귀 · CSP | af16c26 | 포털, 온콜 (1440, 390) | 포털: kumho/iruda/mirae에 보존·내보내기·삭제 기록·Change status·배지 0건. 온콜: DATA RETENTION 안내만, 조작 버튼 없음. 전 과정 CSP 위반 0건, 페이지 오류 0건 | 통과 | `.../portal-{1440,390}-iruda.png`, `operator-{1440,390}-kumho.png` |

판정: P0·P1 없음. 참고: 타 사용자 By는 이름 맵 없으면 원시 id, 360에서 로고 글자 없이 마크만(접근 이름은 있음), 배지 패널 문구 단수/복수("1 incidents"), 인쇄본에 출력일·서명란 없음, 종료 고객 인시던트의 일시중지 문구는 mock에 데이터가 없어 미확인. mock 상태 변경: mirae 일시중지, kumho/mirae 보존 걸고 풀기.

### 2026-11-16 D-35 번호 공개 · 감사 로그 검토 목록 · 포털 읽기 전용 · 삭제 기록 인쇄 (feat/console-reveal-portal @ ae66c5c, mock)

| 날짜 | 시나리오 | 버전(커밋) | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-16 | Show number/email (응답자 카드, 호출 순서 화면) | ae66c5c | 온콜 준호 (1440, 390, 라이트·다크) | 한 번 눌러 번호 표시: "Number 010-8028-3028 [Hide]" + "Shown to you · logged · hides in 30 s". 문구는 차분함. 버튼 Show number 102x44, Show email 88x44, Hide 47x44 (1440·390 동일). 30초 후 자동 가림, Hide, 이동 후 뒤로가기 시 가림, visibilitychange(hidden) 시 가림 확인(실제 탭 전환은 헤드리스에서 상태가 바뀌지 않아 이벤트 합성으로 확인). 가로 스크롤 없음, CSP 위반 0, 오류 0. 응답자 카드는 패널 맨 아래라 스크롤이 필요하고 390에서는 하단 탭·편집 바에 일부 가려짐. 상태 줄이 role=status라 매초 "hides in N s"를 읽을 수 있음 | 통과 (권고 2, 참고 2) | `docs/qa/shots/2026-11-16-d35/operator-{1440,390}-{light,dark}-{masked,revealed}.png`, `operator-1440-after-30s.png` |
| 2026-11-16 | 긴급 공개 (응답자 아님) | ae66c5c | MSP 관리자 하은 (1440 라이트, 390 다크) | Kumho 담당자에게 "Show number (emergency)…" 190x44. 대화상자(alertdialog): 사유 필수, 빈칸·공백만이면 확인 버튼 비활성, Esc로 닫힘, 포커스가 사유 칸으로 이동. 확인 후 "Emergency reveal · logged · Kumho Clinic's primary responder notified · hides in 30 s". 응답자인 Mirae에서는 일반 Show number. 문제: Kumho는 응답자가 0명인데 "primary responder will be notified/notified"라고 안내하고, 감사 로그 Told 칸은 "—". 접근성 이름이 "Show number for Jieun Kang"이라 긴급임이 전달되지 않음. 비응답자 관리자는 MSP 직원(예: Eden의 Junho, Jiwoo)의 번호를 볼 방법이 없고 이유 설명도 없음 | 부분 (권고 3) | `admin-{1440-light,390-dark}-{kumho-masked,emergency-dialog,emergency-dialog-filled,emergency-revealed}.png` |
| 2026-11-16 | Settings > Audit log 검토 목록 | ae66c5c | MSP 관리자 하은, 온콜, 직원 Viewer (1440, 390, 라이트·다크) | 긴급 우선(기본 "Emergency reveals only"), 유형 ▲ Emergency, KST 표기. 390은 카드, 컨트롤 모두 44px 높이, 가로 스크롤 없음. 모드·고객·날짜(KST) 필터는 URL로 직접 주면 동작(모드 ALL 17건, daon 1건, 11-08 하루 1건, 기간 역전 시 "No reveals match"). **그러나 화면의 Apply filters 는 기본 상태(고객 "All customers")에서 `customer=`(빈 값)를 보내 "Not found" 404 화면이 뜸. 고객을 하나 고르면 정상.** 따라서 "All customers"로 모드·날짜 필터를 걸 수 없음. Viewer는 "The reveal log needs the Operator role" 한 줄. 포털은 404 | P1 (고객 미선택 Apply 404) | `admin-{1440,390}-{light,dark}-auditlog.png`, `admin-{1440,390}-light-auditlog-{daon-all,empty}.png`, `operator-1440-light-auditlog.png`, `viewer-1440-light-auditlog.png` |
| 2026-11-16 | 포털 읽기 전용 (as=portal) | ae66c5c | 고객 포털 소연 (1440, 390, 라이트·다크) | 배지 "Read-only view"(1440, 93x20), 휴대폰 "Read-only". 인시던트 목록·상세, 호출 순서, 응답자, 고객, People, Maintenance, 모니터링, 설정 17개 화면에서 Acknowledge·Edit call order·Edit responders·Change status·Place hold 등 0건, "needs the Admin role" 안내도 0건. 인시던트 목록에 "Read only. Acknowledging is not available in the read-only view." 한 줄. 볼 것은 모두 보임(상태·원인·타임라인·에스컬레이션). 응답자 카드에서 자기 고객 사람(Yuna, Seojun, Hyejin 등)은 Show number/email 가능("Shown to you · logged"), MSP 직원은 버튼 없음(계약대로). 단 인시던트 목록·상세 상단에 "3 alerts from an unmapped AWS account ... Map account →" 배너/링크가 포털에도 보임(직원 전용 조치, 미매핑 계정 번호 노출). 고객 트리에 14개 고객 전체가 보이는 것은 mock 한계로 기록만 | 부분 (권고 1, 참고 1) | `portal-{1440,390}-{light,dark}-{incidents,incident,callorder}.png`, `portal-{1440-light,390-dark}-reveal.png` |
| 2026-11-16 | 직원 Viewer 번호 공개 | ae66c5c | 직원 Viewer (1440) | Show number/email 버튼 없음, Edit 버튼은 비활성 안내. 감사 로그는 Operator 필요 안내 | 통과 | (콘솔 출력), `viewer-1440-light-auditlog.png` |
| 2026-11-16 | 삭제 기록 인쇄 | ae66c5c | MSP 관리자 (print 미디어, A4 PDF) | "Printed at 2026-11-16 13:58:33 KST"와 "Checked by ____ Date ____"가 인쇄에만 나오고 화면에는 없음. 표·보존 일정 읽힘. 문제: By 칸이 좁아 "Syste/m"로 줄바꿈, 출력 시각은 mock 시계(11-09)가 아닌 실제 시계 | 통과 (참고 2) | `print-kumho.pdf`, `print-kumho-pdf-1.png`, `print-mirae.pdf` |
| 2026-11-16 | CSP · 오류 · 가로 스크롤 | ae66c5c | 전 역할 (1440, 390) | next build + start -p 3191. 공개·대화상자·감사 로그·포털·인쇄 전 과정 securitypolicyviolation 0건, 콘솔 CSP 0건, 페이지 오류·4xx/5xx 0건(감사 로그 Apply 404는 앱 화면), 가로 스크롤 없음 | 통과 | (콘솔 출력) |

판정: P1 1건(감사 로그 Apply 시 customer= 빈 값으로 404). 권고: (1) 포털에서 Map account 배너·링크와 미매핑 계정 번호 숨김, (2) 390에서 Show number가 응답자 카드 맨 아래·하단 바에 가려짐(스크롤 필요) + 상태 줄의 매초 갱신, (3) 긴급 버튼의 접근성 이름에 "emergency" 포함, 응답자 0명 고객에서 "primary responder notified" 문구 정정, 비응답자 관리자의 MSP 직원 번호 확인 경로 안내. 참고: Told "—" 의미 설명 없음, 포털에 타 고객 트리 노출(mock 한계), 인쇄 By 칸 줄바꿈과 출력 시각. mock 상태 변경: Kumho 긴급 공개 2건이 감사 로그에 추가됨(서버 종료함).

수정(console, 후속 커밋): 감사 로그 Apply의 빈 customer= 404 해소(빈 값 생략 + 빈 값은 전체), 포털 미매핑 배너·데이터 제거, 비상 열람 버튼 이름·주 Responder 없음 문구, 카운트다운 스크린리더 소음 제거, 인쇄 By 열 최소 폭, Told 범례.

### 2026-11-16 재검증: 번호 공개 · 포털 후속 수정 (feat/console-reveal-portal @ bc2dcc6, mock)

| 날짜 | 시나리오 | 버전(커밋) | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-16 | 감사 로그 Apply (전체 고객) | bc2dcc6 | MSP 관리자 (1440, 390) | 기본 Apply → `?mode=EMERGENCY` 2건(404 해소). "All customers"+All reveals+11-01~11-30 → 4건. 직접 URL `mode=EMERGENCY&customer=` 2건, `customer=daon&mode=ALL` 1건. 390에서 컨트롤 전부 44px, 1440 Apply 32px. Told 범례 "“Told” is who was notified; a dash means nobody (a normal reveal)." 표시. 단 Kumho 긴급 공개(응답자 없음)는 Told가 "—"인데 범례는 "dash = normal reveal"이라 긴급인데 "—"인 경우를 설명하지 못함 | 통과 (참고 1) | `docs/qa/shots/2026-11-16-d35-recheck/admin-{1440,390}-auditlog-{apply,all}.png` |
| 2026-11-16 | 포털 미매핑 배너 | bc2dcc6 | 포털 (1440, 390) | "Map account →" 링크·상단 배너 0건(관리자에는 여전히 있음). 그러나 인시던트 목록에 "UNMAPPED ACCOUNT · Not assigned to a customer · nobody is paged · 3 alarms from unmapped account 481220935017" 행이 포털에 그대로 보임(계정 번호 노출). 390 상세 화면에서는 이 행이 안 보임 | 부분 (권고 1) | `portal-{1440,390}-{incidents,incident}.png`, `portal-1440-incidents-unmapped-row.png` |
| 2026-11-16 | 긴급 공개 명확성 | bc2dcc6 | 관리자 하은 (1440 라이트, 390 다크) | 접근성 이름 "Show number for Jieun Kang (emergency, logged)". Kumho 대화상자: "You are not a responder… Tell us why… No primary responder is set; other admins will be notified." 공개 후 "Emergency reveal · logged · no primary responder is set · hides in 30 s". 사유 공백 시 확인 비활성, Esc 닫힘, 포커스 사유 칸. 비응답자 관리자(Eden 직원 행): 버튼 0개, 카드 하단에 "Numbers of MSP staff are opened only by staff who are Responders of the same customer; an admin who is not gets no button there." 한 줄 | 통과 (참고 2) | `admin-{1440-light,390-dark}-{kumho-masked,emergency-dialog,emergency-dialog-filled,emergency-revealed}.png`, `admin-{1440,390}-eden-staff.png` |
| 2026-11-16 | 390 카운트다운·공지·스크롤 | bc2dcc6 | 온콜 (390 라이트·다크, 1440) | "hides in 27 s"는 aria-hidden. 공개 때 라이브 영역 공지 1회("Number of Haeun Kim shown for 30 seconds. Logged."), 3.5초간 추가 공지 없음, 가리면 1회("Value hidden again."). 값 위치 y=434~455(뷰포트 844), 하단 바 시작 668 위 | 통과 | `operator-{390,1440}-{light,dark}-{revealed,hidden}.png` |
| 2026-11-16 | 인쇄 By 열 | bc2dcc6 | 관리자 (print, A4) | By 열 98px, "System" 한 줄(줄바꿈 해소). 출력 시각은 여전히 실제 시계 | 통과 | `print-kumho-pdf-1.png`, `print-kumho.pdf`, `print-mirae.pdf` |
| 2026-11-16 | 회귀: 온콜 공개, 포털 읽기 전용, CSP | bc2dcc6 | 온콜, 포털 | 온콜 Show number/Hide 정상. 포털 incidents/incident/call order/customer에서 조작 버튼 0건(필터 칩만), 배지 "Read-only view"/"Read-only". CSP 위반 0, 페이지 오류 0, 가로 스크롤 없음 | 통과 | `portal-{1440,390}-*`, (콘솔 출력) |

판정: P0·P1 없음, 이전 P1(Apply 404) 해소. 새 권고: 포털 인시던트 목록에 미매핑 계정 행·계정 번호가 남음(실제 백엔드 범위 필터로 걸러지는지 security 확인 필요). 참고: Told "—" 범례가 응답자 없는 긴급 공개를 설명하지 못함, 직원 행에 Show email 버튼도 없는 것은 안내문이 "numbers"만 언급.
- 허브 확인(11/16): 포털 인시던트 목록의 미매핑 계정 행은 mock 한계다. 실제 API는 포털 scope가 `unmapped: false`라 `customerId == null` 인시던트를 주지 않는다(packages/api/src/auth.ts:43-46, 63).

### 2026-11-18 로그인 화면 Google SSO (#64) (feat/google-sso @ 59c4753)

| 날짜 | 시나리오 | 버전(커밋) | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-18 | 로그인 화면 Google SSO (#64) | 59c4753 | P2 준호·P4 민재(MSP 첫 로그인), P3 소연(미등록 포털 사용자) (1440×900·390×844, 라이트·다크) | 5개 상태(plain, ended=1, sso=refused, failed, unavailable) × 설정됨/미설정. 가로 스크롤 0, 말줄임 0, CSP 위반 0. "Sign in with Google" 링크 314×44/300×44, 미설정은 같은 크기 disabled 버튼 + 설명. ended=role status, 나머지=role alert. 390에서 refused 3줄 줄바꿈·겹침 없음. href=/auth/google/start, next는 안전한 경로만 유지(`//evil.com`·`https://evil.com` 제거). 클릭→302 accounts.google.com. 미설정 start→/login?sso=unavailable. Tab 순서 Skip→Google→dev 링크, 포커스 링 2px. dev 링크 노출 조건 변화 없음 | 통과 (권고 3, 참고 2) | (콘솔 출력) |

권고: (1) refused 문구의 "your administrator"가 포털 사용자에게 모호 (2) 알림이 버튼 위 안내문 앞에 있고 실패가 중립 톤 (3) dev 링크 탭 영역 14px. 참고: 미설정+unavailable 중복 문구; 운영형 화면은 코드로만 확인.

수정(console, 다음 커밋): 권고 1~3과 중복 문구를 반영함. refused 문구를 "contact the person who gave you access."로, 알림을 "Use your Google account." 아래 버튼 바로 위로 옮기고 오류 톤(banner red, role alert), 미설정+unavailable은 한 문구만, dev 링크는 줄마다 최소 44px.
| 2026-11-18 | Settings › Users: 목록·필터·추가·역할·비활성·이동·Google 연결 해제 (#74) | 777fdd4 | P2 준호 (1440×900·390×844, 라이트·다크) | 8명 목록에서 상태(모양+글자)·Staff/Portal·고객명·Never·Google Yes/No가 구분됨; 가로 스크롤 0, 말줄임 0, 390 카드; 이메일 마스킹; 추가(도메인 안/밖 경고/중복/포털); 확인창 6종 평문 설명, 포커스 Cancel → 취소 시 호출 버튼 복귀, 완료 시 role=status; 본인 행 비활성+이유; 필터·빈 결과; 390 컨트롤 ≥44px(1440 확인창 버튼 30px); CSP 위반 0, 콘솔 오류 0 | 통과 (권고 5, 참고 4) | |
| 2026-11-18 | Users 접근 제한 | 777fdd4 | P4 민재(운영자), P3 소연(포털) | /settings/users에서 Not found만 보임 | 통과 (권고 1) | |

권고(Settings › Users, 777fdd4): (1) 운영자·열람자에게 역할 안내 없음(Not found만) (2) 마스킹 이메일이 1440에서 단어 중간 줄바꿈 (3) "Clear Google link…" 비활성 사유가 title 툴팁뿐 (4) 허용 도메인 밖 직원 추가 후 다음 행동이 불분명 (5) Pending 사용자에게 Enable/"again" 문구. 참고: 확인창 버튼 30px, 필터 적용 후 포커스 body, 포털 사용자 고객 선택 목록이 필터와 다름, 미확인: "last admin" 비활성 안내는 mock에서 도달하지 못함.

수정(console, 다음 커밋): 권고 1~5를 이 커밋에서 반영함. 1 "Only admins with access to all customers can manage users."(직원만, 포털은 404 유지) 2 `@` 뒤에서만 줄바꿈 3 사유는 Google 열 글자("No — links at first sign-in")와 행 아래 안내로, title 사용 안 함 4 경고·완료 문구에 "cannot sign in yet … sign-in exception list" 5 Pending은 "Activate…"("They will be able to sign in")와 상태 설명 줄. 참고 항목도 반영(확인창 버튼 44px, 필터 적용 후 포커스는 결과 줄, 고객 선택 규칙 안내문).

### 2026-11-18 고객 온보딩 (#63) (feat/console-onboarding @ 669fcc8)

| 날짜 | 시나리오 | 버전(커밋) | 페르소나 | 측정값 | 판정 | 캡처 |
|---|---|---|---|---|---|---|
| 2026-11-18 | 온보딩 마법사: 새 고객 → 조직 → AWS 계정 → 연결 키트·점검 → 담당자 | 669fcc8 | 관리자 (1440×900, 390×844, 라이트·다크) | 질문 없이 끝까지 진행됨; 오류마다 role=alert와 다음 행동; 점검 결과 401/402/403/404/503과 429 문구; 허용 목록 워크플로 입력값 안내; 새로고침 복원; 복사 알림; 가로 스크롤 0, 말줄임 0, CSP·콘솔 오류 0 | 통과 (권고 6) | |
| 2026-11-18 | 고객 연결 카드 + 운영자(읽기 전용) | 669fcc8 | 관리자, 운영자 (1440, 390) | ExternalId 0건, 저장 버튼 비활성 | 통과 | |
| 2026-11-18 | 공개 확인 페이지 /verify/<token> | 669fcc8 | 고객 담당자 (390×844) | 대기·완료·만료·SMS, 주소 대신 채널만 표시, Confirm 94×44 | 통과 (권고 2) | |
| 2026-11-25 | Monitoring: D-16 확인 필요 처리 (P4-2 빈틈 30초). 재현: /monitoring/alarms → "Needs review" 탭 | a366bc6 | 민재 (1440, 라이트) | 탭 1클릭, 4행에 사유·경과·유지 알람 수·Re-tag·Stop monitoring 표시. Coverage gaps 탭은 "Coming soon" | 통과 (Coverage gaps·임계치 편집은 범위 밖) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/s1-needs-review-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/s1-coverage-1440-light.png |
| 2026-11-25 | Monitoring: Stop monitoring 확인창 → 취소 → 확인. 재현: /monitoring/needs-review → matchmaking-cache 행 Stop monitoring | a366bc6 | 민재 (1440, 라이트·다크) | alertdialog "Delete 3 alarms for checkout-alb? This cannot be undone.", 초기 포커스 Cancel, Esc·Cancel로 닫힘(행 변화 없음). 확인 후 "Stop queued"는 안 보이고 "The command queue is not available yet, so nothing was changed" 오류만 보임(mock 모드에 큐 대역 없음) | P2 (성공 상태 "Stop queued"는 화면으로 미확인) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/s2-confirm-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/s2-cancelled-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/s2-queued-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/s2-queued-1440-dark.png |
| 2026-11-25 | Monitoring: AlarmWriter 꺼진 행 비활성 표시. 재현: /monitoring/needs-review → search-opensearch | a366bc6 | 민재 (1440, 라이트·다크) | Stop monitoring 비활성(disabled, aria-describedby 연결) + "Enable AlarmWriter role" 안내. ledger-db는 Re-tag 비활성 + "Enable TagWriter role". 비활성 글자 대비 라이트 4.20 / 다크 5.26 | 통과 | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/s2-disabled-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/nr-explore.png |
| 2026-11-25 | Monitoring: 색 의존 여부(도형·텍스트 병기), 라이트·다크. 재현: /monitoring/alarms | a366bc6 | 전 페르소나 (1440) | SEV-1 원, SEV-2 삼각형, SEV-3 마름모 + 텍스트, SEV-4는 도형 없이 텍스트만. 상태는 체크(OK)·원(ALARM)·대시(NO DATA) + 텍스트. 색만으로 구분되는 곳 없음 | 통과 (SEV-4 도형 없음은 권고) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/s3-alarms-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/s3-alarms-1440-dark.png |
| 2026-11-25 | Monitoring: 글자 대비(getComputedStyle→WCAG, alarms·needs-review·resources 3화면). 재현: /monitoring/alarms 라이트 | a366bc6 | 전 페르소나 (1440) | 다크 최소 5.17(전부 4.5 이상). 라이트: "No data"·"Not monitored"·SEV-4 12px 3.59, CODE 칩 12px 4.20, 사이드 "Needs review" 11px 4.41, 표 머리글 13px 4.46 (4.5 미만) | P1 (라이트 상태 글자 3.59, 머리글 4.46은 P2) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/s3-alarms-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/s3-resources-1440-light.png |
| 2026-11-25 | Monitoring: 390px 가로 스크롤. 재현: 390×844에서 /monitoring/{alarms,needs-review,resources,coverage-gaps,sync-runs} | a366bc6 | 모바일 (390×844, 라이트·다크) | 5화면×2테마 모두 scrollWidth=clientWidth=390, 페이지 가로 스크롤 0. 표는 카드로 바뀜, 탭 영역 44px 미만 0건. 요약 타일 줄은 안에서만 가로로 잘림("tag removed o…") | 통과 (P2: 요약 타일 잘림) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/s4-needs-review-390-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/s4-alarms-390-dark.png |
| 2026-11-26 | 좌측 범위 트리(#155, PR #157): 그룹 접힘 아래 "No customers." 오표시 제거. 재현: /incidents → "My customers" ▸ 접기(새로고침 후에도) · 펼치기 · 검색 zzzqq · Only with problems · 390/800/1440 | 33016fe | 하은 (1440·800·390, 라이트; 시나리오 3 "내 것만 보기"의 범위 좁히기) | My 접힘·Other 접힘 상태와 새로고침 복원 뒤에도 "No customers." 0회, 그룹 행 유지("MY CUSTOMERS · 7"), 펼치면 7명 목록; 검색 zzzqq는 기존 문구 "No customer, project or service starts with “zzzqq”" 그대로; Only with problems 켬은 5명 표시(mock에 문제 고객 0명인 상태가 없어 그 빈 문구는 화면 미확인); Mirae Pay 선택 시 7 listed → 1 listed, All customers로 복귀 7; 1440·800 트리 272px, 가로 스크롤 0; 390px는 트리 대신 "Choose a customer" 시트(ScopeSheet, 이 변경 범위 밖)이며 "No customers." 0회, 가로 스크롤 0; 콘솔 오류는 미수집 | 통과 (P2: 두 그룹을 모두 접으면 "OTHER CUSTOMERS…" 제목이 UNREACHABLE 태그에 밀려 잘림 — 기준 커밋과 대조하지 않아 이번 변경 때문인지는 미확인) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/scope155/01-collapsed-1440.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/scope155/02-collapsed-after-reload-1440.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/scope155/03-expanded-1440.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/scope155/04-search-nomatch-1440.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/scope155/05-problems-1440.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/scope155/11-800-both-collapsed.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/scope155/13-390-sheet.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/scope155/20-select-mirae-1440.png |

권고: (1) 표의 단어 중간 줄바꿈 (2) 자리표시자가 든 키트를 그대로 보낼 수 있음 (3) 단계 이동 뒤 포커스 유실 (4) SMS 503 안내가 버튼과 멀다 (5) /verify가 누가 요청했는지 말하지 않음 (6) 작은 탭 영역

미확인: 실제 스크린리더 음성, 전체 Tab 순서, 복사 실패 대체 경로, Remediator 확인창·토글, 실제 긴 ARN 줄바꿈, 실제 발송·점검

수정(console, 다음 커밋): 권고 1~6을 이어지는 커밋에서 반영함 (역할 표 nowrap, 불완전 키트 표시와 전체 복사 비활성, 단계 제목 포커스·안내, 경고를 해당 채널 행 아래로, /verify 문구와 "누가"는 API가 고객 이름을 주면(백엔드 후속), 탭 영역 38/44px).
| 2026-11-27 | 연락처 열람 문구(D-35, PR #39): 일반 열람 30초 후 재마스킹·Hide, ADMIN 비상 열람 창/사후 문구, Settings › Audit log "Told". 재현: /c/mirae/call-order 패널 Show number(Yuna Seo), /c/daon/call-order 패널 Show number (emergency)…(Soyeon Choi), /settings/audit-log. PERSONAS.md에 열람을 직접 다루는 시나리오가 없어 하은(P1, Admin·Mirae Responder, 온콜 중 연락처 확인)의 상황으로 수행 | ae5a0af | 하은 (1440·390, 라이트·다크) | 일반: 값 표시+"Shown to you · logged · hides in 30 s", 31초 뒤·Hide 뒤 숫자 없음. 비상: 창 문구 "No alert is sent. The reveal is recorded in the audit log with your name and this reason, under Emergency reveals.", 사유 비면 버튼 비활성, 입력 시 활성, 열람 뒤 "Emergency reveal · logged for review · no alert is sent · hides in 30 s", Hide·31초 뒤 재마스킹, "notified" 표현 없음. Audit log: 문단 "“Told” is who is recorded to be told, the primary Responder; nothing is sent yet.", Told 열 title "Who is recorded to be told (nothing is sent yet). A dash means nobody (a normal reveal)."(툴팁은 title 속성 읽기로 확인, 화면 캡처엔 안 잡힘). 4조합 모두 scrollWidth=뷰포트(가로 스크롤 0), 390 카드·창 줄바꿈 정상. 비상 확인 버튼 이름은 "Show number and log"(docs/ui는 "Reveal and log") | 통과 (P2: docs/ui 버튼 이름 불일치; P2: 390 라이트 재실행 시 Hide 버튼 탐색 타임아웃 1회 — 모의 상태 누적 의심, 미재현 확인 못 함) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/reveal/1-normal-shown-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/reveal/2-normal-remasked-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/reveal/4-emerg-dialog-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/reveal/5-emerg-dialog-filled-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/reveal/6-emerg-shown-390-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/reveal/7-audit-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/reveal/8-audit-told-hover-1440-light.png |
| 2026-11-27 | Responder 템플릿 탭·고객 Template 칸(#28 템플릿, D-64, PR #177). 준호 시나리오 2 "담당 등록 + 순서"(등록과 순서의 역할 구분)의 템플릿 부분. 재현: `/oncall/templates`(→`/call-order/templates` 리다이렉트), Infra core 편집(Junho Park 빼고 Dohyun Kang 추가), `/c/{lumen,mirae,ara,cheong}/call-order` 패널 `Change template…`, dev-login `as=operator`·`as=viewer`, 오류는 관리자 세션 2개를 동시에 써서 재현. 빌드는 `E2E_ALLOW_MOCK=1 MOCK_API=1 next build` 후 `next start -p 3127` | 98babed | 준호 (1440·390, 라이트·다크) | 체크 1 목록·생성: 중복 이름 거절 "Not saved. A template named “Infra core” already exists. Nothing was changed. Choose a different name.". 미리보기 "This change affects 7 customers / 7 will join, 7 will leave." 고객별 `+`·`−` 줄이 흑백에서도 읽힘. 버튼 라벨 "Save template for 7 customers"이고 N=7은 사용 고객 수와 같음. 확인창에 대상 7곳과 효과 목록. 토스트 "Saved “Infra core” for 7 customers · 7 changed. People added directly were not touched." 뒤 Undo를 누르면 "Undone. …"이 뜨고 멤버가 원래대로 돌아옴(4조합). 체크 2 operator·viewer: New template·Edit template가 없고 "Changing a template needs the Admin role. You are signed in as Operator/Viewer." 표시. 고객 `Change template…`은 disabled이고 aria-describedby "Changing Responders needs the Admin role. …". 체크 3: 맨 위에 `Template: Infra core`/`none`. 동작별로 미리보기→확인→토스트→Undo 확인. Attach Night backup(Lumen) "Night backup attached to Lumen Bank · 1 joined, 0 left", Switch to Data desk(Mirae) "Mirae Pay now uses Data desk · 1 joined, 3 left", Detach Infra core(Ara) "Infra core detached from Ara Games · 0 joined, 3 left". 세 경우 모두 새로고침 후 원래 값으로 돌아옴(4조합). 체크 4: 다크 red 5.59(`−`·Unreachable), 차단 상자 제목 rgb(240,100,90)/rgb(42,22,20) ≈5.5, amber 7.86~8.79. 라이트 amber 최저 4.69. 차단 "Can’t save: this would break 1 customer / Cheong Media: nobody could be called after this change. … There is no way around this."가 뜨면 확인 버튼 꺼짐. 390에서 목록은 카드. 템플릿·고객 화면 4조합 모두 scrollWidth=뷰포트. 확인창 목록은 스크롤됨(803/338, scrollTop 0→400). 템플릿·확인창의 44px 미만 대상은 1440 `Edit template` 104×32 하나뿐. 체크 5: PREVIEW_STALE(미리보기 뒤 다른 세션이 Lumen에 연결)에서 "Not saved. The template or its customers changed after the preview was made. Nothing was changed. Review the new preview, then save again."이 뜨고 미리보기·라벨이 8 customers로 갱신됨. VERSION_CONFLICT에서 "Not saved. Someone else changed this in the meantime. Nothing was changed. Reload to see it as it is now, then make your change again." + `Reload`, 누르면 최신 이름이 보임. BUSY·해지 고객·`! step N still names` 줄은 재현 불가(mock 고객 14곳의 템플릿 선택을 전부 미리보기했으나 나오지 않음) | 통과 (P1 0. P2: ① 자기가 바꾼 뒤에도 Responders 카드에 "No longer in Responders · changed by someone else"가 나옴(Switch·Detach·Undo) ② 1440 `Edit template` 104×32 ③ 템플릿이 없는 고객의 확인창에서 아무것도 고르기 전 꺼진 버튼 라벨이 "Detach the template" ④ 쓰는 고객이 0인 템플릿 저장 문구 "for 0 customers · 0 changed", 미리보기 "This change affects 0 customers". 미확인: amber `!` 줄의 다크 대비, BUSY 재시도, 모든 화면 콘솔의 404 1건 출처) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c1-dup-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c1-preview-gray-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c1-dialog-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c1-toast-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c1-undone-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c2-tpl-operator-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c2-tpl-viewer-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c2-cust-btn-operator-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c3-attach-preview-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c3-switch-toast-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c3-switch-preview-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c3-detach-undone-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c4-probe-cheong-No-1440-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c4-tpl-dialog-scrolled-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c5-preview-stale-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl177/c5-version-conflict-390-dark.png |
| 2026-11-27 | Call order 패널 닫힘 뒤 보던 행 고정 재검증(#172, PR #183 새 헤드: 목록이 이미 스크롤됐을 때(scrollTop>0.5)만 행을 붙잡고 맨 위(0)에서는 붙잡지 않음). **71210c9 행(검증 커밋 b50b7a2)을 헤드 186a955 기준으로 대체한다.** 하은 시나리오 3 "내 것만 보기"의 목록 위치 유지 부분. 재현: 71210c9 행과 같은 스크립트(Daon Retail·Iruda Edu를 화면 가운데로 스크롤 → 행 클릭 → 목록을 그 행으로 다시 스크롤 → Edit → Step 2 minutes 변경 → Save/Close/Esc/편집 중 Close) + 새 점검 4(맨 위 scrollTop 0에서 보이는 행 Lumen·Mirae·Mirae›Data platform·Daon을 열고 저장/Close/Esc). 마우스와 키보드(버튼 focus 후 Enter) 둘 다. 빌드는 `E2E_ALLOW_MOCK=1 MOCK_API=1 next build` 후 `next start -p 3185` | 186a955 | 하은 (1440 라이트·다크, reduced-motion) | 1) 스크롤된 목록에서 저장: 행 top을 +0/50/150/300/700/1600/3000ms 측정. Iruda 647.5→647(.page scrollTop 811→1247), Daon 411→410.5(215→376), 3초간 변화 0(라이트·다크·키보드 모두 Δ −0.5px). 포커스는 행 링크 "Call order for …"(@660·@423, 화면 안). 키보드 저장(Enter, Daon은 확인창 Enter)·Esc 뒤 :focus-visible=true, outline solid 2px rgb(20,81,214)(다크 rgb(107,155,255)). 마우스 클릭 저장·Close 뒤에는 같은 링크에 포커스가 가지만 링이 안 보임(:focus-visible=false, 브라우저 기본 동작). 2) 저장 없이 닫기: Close·Esc·키보드 Close 모두 Iruda·Daon Δ −0.5px, 3초간 변화 0. 편집 중 Close는 "Unsaved changes for Iruda Edu" 창, 그동안 행 Δ 0. 3) 저장 직후 사용자 스크롤: Save 뒤 0·40·150·400ms 휠 −100×6, 150ms PageUp. rAF 타임라인에서 보정(811→1247)은 ~110ms에 1회, 그 뒤 사용자 스크롤이 끝까지 반영(휠 1247→647 = 600px 전부, PageUp 1247→540), 되돌림 없음. 71210c9 행의 "0ms 첫 틱이 덮어써짐"은 이번엔 재현 안 됨(0ms에도 600px 전부 반영). 4) 맨 위(scrollTop 0)에서 저장·닫기: 저장 4회(Mirae·Daon 확인창 포함, 다크 1회)·Close·Esc 모두 scrollTop이 0에서 한 번도 안 바뀜(rAF 타임라인 0 고정), 닫힌 뒤 처음 6행 top이 열기 전과 완전히 같음(최대 |Δ| 0px, kumho 376·lumen 508.5·mirae 646.5·daon 786.5). 156px 밀림 없음. 패널이 열려 있는 동안 표가 좁아져 행 높이가 줄었다가(mirae 646.5→533) 닫히면 원래 위치로 돌아오는 것은 자연 배치. 5) reduced-motion(라이트·다크): scroll-behavior html/.page auto/auto, 보정은 한 프레임(811→1247, 중간값 없음), 맨 위 저장도 scrollTop 0 유지. 가로 스크롤 0(1440/1440). 콘솔 오류 0 | 통과 — 이 PR 범위(점검 1~5). 새 P1 없음. P2: ① 마우스로 Save·Close를 누르면 행 링크로 돌아온 포커스 링이 안 보임(키보드 사용 시엔 보임, 기본 :focus-visible 동작이라 의도일 수 있음). 기존 P1(#184, 이 PR 회귀 아님, 재조사 안 함): 1440 아래 행 클릭 시 목록이 맨 위로 돌아감(이번에도 Iruda 647→1458, scrollTop 1247→0), 390에서 저장·닫기 뒤 맨 위로 돌아감. 미확인: 390·실제 터치 스크롤(이번엔 1440만) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co183b/save-1440-light-iruda-pr-3-after.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co183b/saveKey-1440-light-iruda-pr-3-after.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co183b/saveKey-1440-light-daon-pr-3-after.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co183b/escape-1440-dark-daon-pr-3-after.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co183b/closeEdited-1440-light-iruda-pr-3-after.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co183b/fight-wheel-0-1440.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co183b/fight-key-150-1440.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co183b/top0-save-mirae-light-0-list.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co183b/top0-save-mirae-light-2-after.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co183b/top0-escape-lumen-light-2-after.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co183b/top0-save-mirae-light-rm-2-after.png |
| 2026-11-27 | Responders 카드 Template 칸 후속(#178, PR #186: 붙은 템플릿 이름·건너뛴 비활성 직원 문구). 명세 `customer-responders.md` "Responders 카드의 Template 칸". 준호 시나리오 2 "담당 등록 + 순서"의 템플릿 부분을 ADMIN(dev-login `as=admin`)으로 수행. 민재(P4) 시나리오에는 Responders 단계가 없어 같은 ADMIN 관점으로만 봄, 하은은 해당 없음. 재현: 기본 서버에서 New template "QA direct pair"(Junho Park·Minjae Lee, Daon에 둘 다 added directly)를 만들어 `/c/daon/call-order`에 Attach. `E2E_FIXTURE=blocked-saves` 서버의 `/c/quill/call-order`(Verified desk)에서 Desk with leavers로 Switch → Undo, No template(Detach) 선택, Wide bench 선택, Esc. 키보드만: Tab으로 `Change template…` → Enter → Tab/Shift+Tab, select 화살표. 빌드는 `E2E_ALLOW_MOCK=1 MOCK_API=1 next build` 후 `next start -p 3186`(기본)·`-p 3187`(blocked-saves) | cd03208 | 준호·민재 ADMIN (1440·390, 라이트·다크) | 1) 이름: 멤버 전원이 DIRECT인 Daon도 미리보기 "= Junho Park is already in Responders (added directly) — no change" ×2 → 토스트 "QA direct pair attached to Daon Retail · 0 joined, 0 left" → 카드 "Template: QA direct pair"(새로고침·390 다크에서도 같음). Quill "Template: Verified desk", Mirae·Ara "Infra core", 없는 고객 "none". 템플릿 칸에 "a template" 문구 0회(버튼 "Attach a template…"만, 명세대로). 2) 건너뜀: 미리보기 "Quill Labs: 0 will join, 0 will leave. / No change to the list. / Skipped (inactive): Alder Inactive, Birch Inactive — they won't be added.", 확인 "Switch to Desk with leavers" 켜짐. 토스트 "Quill Labs now uses Desk with leavers · 0 joined, 0 left · Skipped (inactive): Alder Inactive, Birch Inactive — not added." + Undo → "Undone · Quill Labs uses Verified desk again"(4조합). 문구는 누가 왜 빠졌는지 바로 읽힘. 3) 막힘: Detach는 "✕ Can’t save: this would break 1 customer / Quill Labs: nobody could be called after this change. / Change the people, or fix those customers’ call orders first. There is no way around this.", Wide bench는 "…a step that calls everyone in Responders would reach more than 20 people."이고 두 경우 모두 확인 버튼 disabled. 버튼이 보일 때 상자도 같은 화면 안(390 Wide: 상자 top 256, 버튼 top 711, vh 844). 버튼에 aria-describedby 없음. 4) 390: 대화상자 358px(16~374), scrollWidth=clientWidth 356, 페이지 scrollWidth 390, 넘치는 요소 0. 건너뜀 줄 316×38(두 줄 줄바꿈, 잘림 없음). 대화상자 안 44px 미만 대상 0(확인·Cancel 316×44), 토스트 Undo 52×44. 1440 토스트 Undo는 52×26. 5) 대비(대화상자 안 글자, 비활성 버튼 제외) 최저: 라이트 5.55, 다크 5.46(차단 상자 포함), 4.5 미만 0. Esc는 4조합 모두 닫히고 포커스는 `Change template…`로 돌아가며 카드는 그대로. 초기 포커스 Cancel, 포커스 링 2px(라이트 rgb(20,81,214), 다크 rgb(107,155,255)). **Tab·Shift+Tab이 버튼 사이만 돎**: 같은 선택이면 Cancel→Cancel…, 확인이 켜지면 Cancel↔Switch/Attach. Template select는 DOM에 있고(tabindex 없음, disabled 아님) Tab으로 한 번도 안 감(blocked-saves Quill·기본 Lumen 둘 다). select에 포커스를 주면 화살표로 바뀌고 미리보기도 돎. 콘솔 오류 0 | P1 1 — 키보드만으로는 Template select에 갈 수 없어 템플릿을 고를 수 없음(포커스 가두기가 select를 빠뜨림. 이번 PR 회귀인지는 기준 커밋과 대조 안 함). 시나리오 1·2·4 통과, 3 통과(P2), 5 P1. P2: ① 차단 상자의 다음 할 일 "Change the people, or fix those customers’ call orders first"는 템플릿 화면 문구라 고객 화면에서는 어느 사람을 바꾸라는지 모호하고 고객이 1곳인데 "those customers’"(Detach면 직접 추가·Call order 수정, Wide bench면 다른 템플릿 선택이 실제 다음 할 일, 바로 가는 링크 없음) ② 꺼진 확인 버튼에 이유가 aria-describedby로 이어지지 않음(화면에는 보임, `Change template…` 버튼은 이어져 있음) ③ 1440 토스트 Undo 52×26 ④ "won't"(곧은 따옴표)와 "Can’t"(둥근 따옴표) 혼용. 미확인: 실제 스크린리더 음성, Undo가 막히는 경우 | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/s1-direct-after-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/s1-direct-reload-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/s1-direct-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/s2-skipped-preview-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/s2-skipped-preview-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/s2-skipped-toast-1440-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/s2-skipped-toast-390-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/s3-detach-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/s3-detach-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/s3-wide-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/s3-wide-390-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/s5-keyboard-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/s5-kb-tab-trap-1440-light.png |
| 2026-11-27 | PR #186 시나리오 5(키보드) 재검증 — 1ca9d8e 행의 P1(Template select에 Tab으로 못 감) 수정 확인(f882fee, ConfirmDialog Tab 순환에 select 추가). 재현: Tab으로 `Change template…`/`Attach a template…` → Enter → Tab·Shift+Tab ×5, Tab으로 select 도달 후 화살표 1회, 다시 Tab·Shift+Tab ×6, Esc(버튼 포커스·select 포커스 각각). blocked-saves `/c/quill`, 기본 `/c/lumen`. 빌드 `E2E_ALLOW_MOCK=1 MOCK_API=1 next build` 후 `next start -p 3186`·`-p 3187` | f882fee | 준호·민재 ADMIN (1440, 라이트·다크) | 4조합 모두 같음. 초기 포커스 Cancel. 같은 선택(확인 꺼짐): Tab Cancel→SELECT→Cancel→SELECT…, Shift+Tab도 SELECT↔Cancel. 화살표로 고르면 미리보기 즉시 실행(Quill→Night backup "2 will join, 1 will leave" +Jiwoo Han·+Sora Yoon·−Haeun Kim, Lumen→Data desk "2 will join, 0 will leave"). 확인 켜진 뒤 Tab SELECT→Switch to Night backup/Attach Data desk→Cancel→SELECT(순환), Shift+Tab은 역순으로 순환. select에 포커스 링 보임. Esc는 버튼 포커스·select 포커스 모두 닫히고 포커스는 트리거 버튼으로, 카드 값 그대로(Verified desk / none) | 통과 — P1 해결. 1ca9d8e 행의 P2 ①~④는 이번 범위 밖(재확인 안 함) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/r5-quill-light-select-focus.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/r5-quill-dark-select-focus.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/r5-lumen-light-select-focus.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/tpl186/r5-lumen-dark-select-focus.png |
| 2026-11-27 | Call order 열기·닫기·저장 때 보던 행 고정(#184 기존 P1 두 건, PR #188, 사용자 결정 11/27 "보던 행 고정"). 하은 시나리오 3 "내 것만 보기"의 목록 위치 유지 부분. 재현: 실제 휠(100px 틱)·PageDown으로 목록을 내린 뒤 Iruda Edu를 행 빈칸 클릭·링크 클릭·`E` 키로 열고 Close·Esc·키보드 Close·Save(Edit → Step 2 minutes 변경)·키보드 Save. 행 top을 +0/50/150/300/700/1600/3000ms와 rAF 프레임마다 측정, scroll 이벤트 기록. 사용자 스크롤 다툼은 열기·저장·닫기 직후 0/10/20/30/40/100/160ms에 휠 ±100×5, 트랙패드식 관성(−8px/16ms가 누름 앞뒤로 600ms 이어짐). 빌드는 `E2E_ALLOW_MOCK=1 MOCK_API=1 next build` 후 `next start -p 3188` | 0144de1 | 하은 (1440·390, 라이트·다크, reduced-motion) | 1) 1440 열기: .page scrollTop 1200에서 Iruda 694 → 행 클릭·링크·E 모두 3초간 693.5~694(최대 \|Δ\| 0.5px, 퍼짐 0.5px). 표가 좁아져 scrollTop 1200→765로 한 번 보정되지만 행은 안 움직임. PageDown으로 맨 끝(1247)까지 내린 #184 예시도 Iruda 647→647.5→647(이전 647→1458). 2) 1440 닫기·저장: Close·Esc·키보드 Close·Save·키보드 Save 모두 끝 위치 693(열기 전 694, Δ −1px, 3초간 변화 0), scrollTop 1200→1201. 포커스는 행 링크 "Call order for Iruda Edu"(@706, 화면 안). 키보드 경로는 :focus-visible=true, outline solid 2px rgb(20,81,214)(다크 rgb(107,155,255)). 마우스 Close·Save는 포커스는 같은 링크지만 링 안 보임(:focus-visible=false, #183 행 P2와 같음). 토스트 "Saved for Iruda Edu · step 2 5 → 3 min · 1 service". 3) 390: scrollTop 3000에서 Iruda 551.6, Ara(1500)에서 389.1 → 링크·행 탭으로 열고 Save·Close·키보드 Save·키보드 Close 뒤 모두 Δ 0px, scrollTop 3000 그대로, 포커스는 행 링크(@564..608·@401..445, 화면 안), 키보드 경로 링 보임. Ara Save는 확인창 거쳐 "· 3 services". rAF에서 목록이 scrollTop 0으로 붙는 프레임 1개가 매번 있고(~80–160ms) 다음 프레임에 3000으로 복원. 화면 프레임(CDP screencast 3회)에는 맨 위 목록이 찍힌 프레임 없음. 4) 맨 위: 1440 Lumen·Mirae 저장, Lumen E→키보드 Close, 390 Lumen 저장, 다크·reduced-motion 포함 모두 scrollTop 0 유지, scroll 이벤트 0건(390 저장은 0→0 2건), 행 위치 열기 전과 같음(Mirae 533→646.5는 패널 닫힘에 따른 표 폭 복원). 5) 다툼: 1440 열기 뒤 40·100·160ms 휠 −500은 499.5px 모두 반영, 저장·닫기 뒤 40·100ms도 499px 반영, 되돌림 0건. 390 저장·닫기 뒤 10·20·30·40·100ms 휠도 500px 모두 반영. 관성(누름 앞뒤로 이어지는 휠)은 1440·390 저장·닫기 모두 복원 뒤 사용자 스크롤이 이어짐(390 3000→2904). **실패:** ① 1440 열기 0ms 휠: 행 클릭 200px, 링크·E 100px 잃음(2회 재현). 저장·닫기 0ms 휠도 100px 잃음(1093/1193). 20ms 이후는 잃지 않음. ② 390 저장·닫기 0ms 휠(위·아래 2회씩 재현): 복원이 취소되어 scrollTop 0(아래 휠이면 500)에 남고 Iruda는 3552(3052), 포커스는 화면 밖 링크(@3564, inVP=false). 결과는 #184 P1과 같지만 10ms 휠부터는 재현 안 됨. 6) reduced-motion 라이트·다크: 보정은 scroll 이벤트 1번에 한 값으로(1440 1200→1201, 390 0→3000), 중간값 없음. 가로 스크롤 0(1440/1440, 390/390). 콘솔 오류 0 | P2 — 시나리오 1·2·3·4·6 통과, 5는 P2 두 건으로 실패. 새 P1 없음(#184 P1 두 건 해소). P2: ① 열기·저장·닫기 뒤 0ms(20ms 미만) 휠의 첫 1~2틱(100~200px)이 복원에 덮어써짐. ② 390에서 Save·Close를 누른 뒤 10ms 안에 휠이 오면 복원이 취소되어 목록이 맨 위로 가고 포커스가 화면 밖에 남음(결과는 #184 P1과 같으나 사람이 내기 어려운 타이밍이라 P2. 관성 스크롤로는 재현 안 됨). ③ 마우스 Close·Save 뒤 행 링크 포커스 링 안 보임(#183 행과 같음, 미해결). ④ 이 PR 범위 밖: Kumho Clinic(Responders 0) 편집에서 Save를 누르면 저장이 막히는데 막힌 이유("Nobody would be called: …", role=alert)가 화면 밖(390 @1264, 1440 @1052, 뷰포트 844·900)에 있어 눈에는 아무 반응이 없음(main에서 같은지 미확인). 미확인: 실제 터치 스와이프(휠·키보드로만 함), 390의 E 키 | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co188/1440-iruda-s1200-key-close-fnone-light-1-open.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co188/1440-iruda-s1200-link-save-fnone-light-2-save.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co188/1440-iruda-s1200-link-saveKey-fnone-light-2-saveKey.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co188/390-iruda-s3000-link-save-fnone-light-1-open.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co188/390-iruda-s3000-link-save-fnone-light-2-save.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co188/390-iruda-s3000-link-closeKey-fnone-dark-rm-2-closeKey.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co188/1440-iruda-s1200-link-save-fnone-dark-rm-2-save.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co188/1440-lumen-s0-link-save-fnone-light-2-save.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co188/kbd-1440-closed.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co188/kumho-save-390.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/co188/cast/strip.png |
| 2026-11-29 | Call order › Rotations 쓰기 화면(#28 2부, PR #199). 명세 `oncall-rotations.md`. 하은(교대·대체)·준호(순서 교체, 담당 등록 + 순서)·민재 ADMIN 관점. 재현: dev-login `as=admin`(Haeun Kim) `/call-order/rotations`에서 MSP night desk `Edit members & order` → `Move Jiwoo Han up`(Junho↔Jiwoo) → 미리보기 → Save → 확인창 → Save. 동시 편집은 관리자 세션 2개(A 순서 교체 저장 뒤 B가 Jiwoo 제거 저장). 사용 중 Delete, New shared rotation "QA desk"(Minjae·Sora) → 같은 이름 → "qa desk " → 둘 다 Delete. `as=viewer`·`as=operator`·`as=portal`. 키보드만, 대비는 main·확인창 글자 전부 계산. 시나리오마다 서버 재시작으로 mock 상태 초기화. 빌드 `E2E_ALLOW_MOCK=1 MOCK_API=1 next build` 후 `next start -p 3199`(기본)·`-p 3200`(`E2E_FIXTURE=blocked-saves`). 검증자 분리용 서브에이전트가 없어 qa-ux가 직접 수행(`apps/` 소스는 읽지 않고 화면만 봄) | 61d77f6 | 하은·준호·민재 ADMIN, operator·viewer·portal (1440·390, 라이트·다크) | 1) 미리보기 "This change affects 6 customers"(Ara·Bora·Dasol·Gaon·Haneul·Mirae, Used by와 같음) + "Next shift: Junho Park → Jiwoo Han", 8행 before → after(지금 교대 "Haeun Kim (no change) ◆ Kept"), "Shifts in progress or with a cover request stay as they are…", "Steps that page everyone in Responders do not change." 버튼 "Save rotation for 6 customers"(1440 204×44, 390 324×44). 확인창 1회(alertdialog, 제목 "Save rotation for 6 customers?", 다음 교대·6곳·"The shift now … stay as they are", 네이티브 dialog 0). 결과 "✓ Saved “MSP night desk” for 6 customers. New order: Haeun Kim → Jiwoo Han → Junho Park", 순서·다음 교대 표가 바로 바뀌고 새로고침에도 유지(4조합 같음). 2) 두 번째 저장: "Not saved. Someone else changed this in the meantime. Nothing was changed. Reload to see their change." + `Reload` 버튼(66×44, 1440·390 다크), 누르면 A의 순서가 보임. blocked-saves 서버에서 순서 교체·이름·인계 시각·추가·제거·Data desk 저장이 모두 성공해 PREVIEW_STALE·BUSY는 화면에서 재현 못 함. 3) 사용 중 Delete: 확인창 "If a call order still uses it, nothing is deleted and you see which ones." → "Not deleted. Call orders still use this rotation. Nothing was deleted. Remove it from those call orders first." + "Still used by 6 customers / Ara Games — step 1, step 2, step 3 …/ Mirae Pay — step 1"(Used by와 같음). 4) 빈 제출 "Enter a name."·"Add at least one person." 필드 아래. "✓ Created “QA desk” with 2 people. No call order uses it yet: choose it in a customer’s call order."(세그먼트 추가, Used by "No call order uses this rotation yet."). 같은 이름 "Not saved. A rotation with that name already exists. Nothing was changed. Choose a different name." Delete "✓ Deleted “QA desk”."(세그먼트 2개로 복귀). 5) viewer·operator(1440·390, 라이트·다크): Edit·Delete·New shared rotation 0개, "Changing a rotation needs the Admin role. You are signed in as Viewer/Operator. You can read every rotation." portal: `/call-order/rotations`·`?r=`·`/oncall/rotations` 모두 404 "Not found", 포털의 call order 화면에 rotations 링크 0(트리 14곳은 기존 mock 한계). 6) 390: scrollWidth 390(보기·편집+미리보기·확인창·결과, 라이트·다크), 넘치는 요소 0, main·확인창 44px 미만 대상 0(확인창 358px, 버튼 316×44). Customer rotations는 카드 324×198(머리행 숨김), 멤버 배지 줄바꿈(Hyunwoo Ahn + Customer 배지). 390에서 편집·확인·저장 동작. 7) 키보드: Tab 26회로 `Edit members & order` → Enter, ↑ 버튼 Enter 뒤 포커스가 옮긴 사람(Jiwoo) 버튼에 남음, select·Add·Save 도달, 확인창 초기 포커스 Cancel, Tab·Shift+Tab이 두 버튼 사이 순환, Esc 닫힘·포커스 Save로 복귀, 저장 뒤 포커스는 결과 메시지. 링 2px rgb(107,155,255)(다크). 대비 최저: 다크 main 5.42·확인창 6.66, 라이트 main 5.16·확인창 5.55, 4.5 미만 0(차단 상자 5.46 포함). 세그먼트 aria-current=page. 8) Cover or swap·Swap with me 모두 disabled(111×44, cursor not-allowed), aria-describedby "Cover and swap come in a later update." 콘솔 오류 0 | 통과 (P1 0). P2: ① Cover/swap 이유 문구가 표 맨 아래라 첫 버튼보다 492px 아래(1440 버튼 top 725·문구 1217, vh 900; 390 898·1866), 꺼진 버튼은 포커스가 안 가 describedby도 들리지 않음 ② 모든 행에 "Cover or swap"과 "Swap with me"가 둘 다 있음(명세: 내 교대 행은 Cover or swap, 남의 행은 Swap with me) ③ 미리보기 "change them with cover or swap"이 아직 없는 기능으로 안내(지금 교대를 바꿀 길 없음), People › Leave & replace 안내 링크 0 ④ 2명 Data desk 순서 교체 시 모든 행 "(no change)"인데 "Next shift: Eunji Kwon → Eunji Kwon"이고 저장 버튼 켜짐 ⑤ N=1 문구 "reaches 1 customer at once. It is saved for all of them together" ⑥ "QA desk"가 있을 때 "qa desk "는 거절 안 되고 "qa desk"로 만들어짐(대소문자만 다른 로테이션 공존), 중복 오류가 이름 칸에 aria-invalid로 이어지지 않음 ⑦ `Edit members & order`를 Enter로 열면 포커스가 BODY로 빠짐 ⑧ 인계 시각만 바꾼 저장의 결과 문구가 "New order: …"만 보여 무엇이 바뀌었는지 안 나옴 ⑨ IN_USE 목록의 고객 이름이 그 고객 호출 순서로 가는 링크가 아님. 미확인: PREVIEW_STALE·BUSY(위), Notify only 멤버 배지(샘플 없음), 실제 스크린리더 | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s1-preview-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s1-confirm-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s1-result-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s1-confirm-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s2-conflict-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s2-conflict-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s3-delete-result-1440-light-3199.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s4-empty-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s4-dup-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s4-deleted-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s5-operator-390-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s5-viewer-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s5-portal-390.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s6-cards-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s6-preview-390-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s7-dialog-focus-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s7-inuse-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s8-coverwhy-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199/s9-datadesk-preview-1440-light.png |
| 2026-11-29 | Call order › Rotations 쓰기 화면 좁은 재검(PR #199, head 9c04fec). **bd143d5에서 기록한 61d77f6 행을 대체한다(이 head 기준).** 61d77f6 이후 바뀐 것: h1 "Rotations"·설명 "Call order · shared rotations", 열린 편집기 아래 미리보기가 페이지를 새로 그리지 않음, 남이 저장한 뒤 원래 순서로 되돌리면 확인용 미리보기가 VERSION_CONFLICT + Reload, 거절된 저장이 같은 자리 가드를 풂, 새 편집 시작 때 이전 결과 문구 지움, Busy desk 3명. 재현: dev-login `as=admin`(민재 ADMIN 관점)·`as=viewer`. 빌드 `E2E_ALLOW_MOCK=1 MOCK_API=1 next build` 후 `next start -p 3199`(기본)·`-p 3200`(`E2E_FIXTURE=blocked-saves`), 시나리오마다 서버 재시작으로 mock 초기화. 검증자 분리용 서브에이전트가 없어 qa-ux가 직접 수행(`apps/` 소스는 읽지 않고 화면만 봄) | 9c04fec | 민재 ADMIN, viewer (1440 라이트·다크, 390 다크) | 1) 제목: h1 1개 "Rotations", 아래 "Call order · shared rotations"(링크 아님, breadcrumb nav 없음). SubNav `nav[aria-label="Call order sections"]` Call order·Rotations*·Templates(aria-current=page는 Rotations), 상단 메뉴 Call order도 current. Call order 탭 → `/call-order` h1 "Call order". 390 scrollWidth 390, 제목·탭 한 줄씩. 2) 같은 페이지 새로고침 없이 연속 편집 2회(Jiwoo ↑ 저장 → 다시 Edit → Junho ↑ 저장): 두 번째 Edit 직후 status·alert 0개, "✓ Saved" 문구 0. 두 미리보기 모두 "This change affects 6 customers"·"Next shift: Junho Park → Jiwoo Han" / "Jiwoo Han → Junho Park", 미리보기 중 요청은 POST action 1건뿐(RSC 새로고침 0), 편집기 Name 입력 DOM이 그대로(재마운트 0). 확인창 "Save rotation for 6 customers?" → 결과 "✓ Saved “MSP night desk” for 6 customers. New order: Haeun Kim → Jiwoo Han → Junho Park" / "… → Junho Park → Jiwoo Han", 새로고침에도 유지(1440 라이트·390 다크 같음). 3) 두 페이지(A·B 관리자): A Jiwoo ↑ 미리보기 → B Jiwoo 제거 저장("New order: Haeun Kim → Junho Park") → A가 Jiwoo ↓로 원래 순서로 되돌림 → 미리보기 자리 "Not saved. Someone else changed this in the meantime. Nothing was changed. Reload to see their change." + 차단 상자(role=alert) 같은 문구 + `Reload`(66×44), Save rotation 꺼짐. Reload 누르면 편집기 닫히고 B의 순서(Haeun·Junho). 되돌리지 않고 Save한 경우도 같은 alert + Reload(1개). 1440 라이트·다크, 390 다크 같음. 4) blocked-saves: Stale desk(Jiwoo ↑) 첫 Save → alert "Not saved. The rotation, its cover requests or the customers that use it changed after the preview. Nothing was changed. We previewed it again: check it, then save." 미리보기가 다시 떠 있고("This change affects 1 customer / Rill Works / Next shift: Junho Park → Junho Park") 편집기 유지, 다른 페이지에서 본 서버 순서는 그대로(Haeun·Junho·Jiwoo). 두 번째 Save → "✓ Saved “Stale desk” for 1 customer. New order: Haeun Kim → Jiwoo Han → Junho Park", 새로고침 유지. Busy desk(3명 Taemin·Eunji·Minjae, Minjae ↑) 첫 Save → alert "The system was busy with another change. Nothing was changed. Try again in a moment." 다른 페이지에서 본 순서 그대로(Taemin·Eunji·Minjae). 두 번째 Save → "✓ Saved “Busy desk” for 1 customer. New order: Taemin Jung → Minjae Lee → Eunji Kwon", 새로고침 유지. 1440 라이트·390 다크 같음. 5) viewer(1440 라이트·390 다크, 기본·blocked-saves 서버): Edit·Delete·New shared rotation 0개, main에서 켜진 버튼 0, "Changing a rotation needs the Admin role. You are signed in as Viewer. You can read every rotation.", Data desk·Busy desk로 바꿔도 0. 콘솔 오류 0(전 시나리오) | 통과 (새 P1 0). 새 P2: ⑩ 3)의 되돌림 경우 같은 충돌 문구가 두 번 보임(미리보기 줄 + 차단 상자), 미리보기 줄에는 `Check again`(1440 93×26, 390 93×44)이 붙어 Reload와 두 길이 나란히 있고, Check again을 눌러도 같은 두 문구가 그대로, 그 아래 "Nothing has changed yet."도 함께 보임 ⑪ Stale desk 재미리보기 "Next shift: Junho Park → Junho Park"(기존 ④와 같은 류). 61d77f6 행의 P2 ①~⑨는 이번 범위 밖이라 다시 보지 않음. 미확인: 키보드·대비 재측정(바뀐 부분이 문구·흐름뿐이라 생략), 실제 스크린리더 | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199b/s1-head-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199b/s1-head-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199b/s2-e2-result-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199b/s2-e2-result-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199b/s3-edge-conflict-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199b/s3-edge-conflict-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199b/s3-save-conflict-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199b/s4-Staledesk-1-msg-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199b/s4-Staledesk-2-msg-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199b/s4-Busydesk-1-msg-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199b/s4-Busydesk-2-msg-1440-light.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199b/s5-viewer-3199-390-dark.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/rot199b/s5-viewer-3200-1440-light.png |
| 2026-11-29 | Call order › Rotations 교대표 탭 대타·교환 요청·수락·거절(#185 PR-2, PR #207, head a50feec). 명세 `oncall-rotations.md` "대타·교환 요청". 화면만 보고 판정. 재현: 기본 서버(`next start`)와 `E2E_FIXTURE=blocked-saves` 서버, 로그인은 dev-login. 기본: `operator`(Minjae)로 Next shifts 버튼·요청 폼(Kind/When/To/Their shift/Your shift/Reason)·PENDING 배너 Accept 확인창, `admin`(Haeun)으로 이미 시작한 교대(Sun Nov 8) Cover→Junho·Sat Nov 14 Cover→Sora, `viewer`(Sora)로 꺼진 버튼. blocked-saves `/call-order/rotations?r=<id>`: `rot_e2e_ov_changed`·`_changed_sw`·`_overlap`·`_expired`·`_cancelled`·`_forbidden`·`_notparty`(operator Accept), `_busy`·`_forbidden`·`_notparty`·`_overlap`(operator 요청 폼), `rot_e2e_ov_main`(admin: 요청자 없는 옛 요청 Accept 꺼짐·Decline+note, 부분 대타, Leave 행). 1440·390, 라이트·다크(390). 페르소나와 mock 역할 대응: 하은(온콜, 요청자) = `admin`(Haeun Kim, ADMIN이라 역할은 다름·이름은 같음), 준호(등록 관리자) = `admin`, 민재(알람 운영자) = `operator`(Minjae Lee, OPERATOR로 역할 일치). 하은을 OPERATOR로는 밟지 못함(mock에 Haeun OPERATOR 로그인이 없음) | a50feec | 하은·준호 (admin 대응), 민재 (operator) | 버튼: 내 교대 Cover or swap만(operator), 남의 교대 Swap with me만, admin은 남의 행에 둘 다, viewer는 전부 aria-disabled + 같은 행 이유 "Asking for a cover or swap needs the Operator role. You are signed in as Viewer."(포커스 가능, 눌러도 폼 안 열림). 폼: Kind·When·To·Reason 모두 보임, Swap with me는 Kind=Swap 고정(비활성)에 To·Their shift·Your shift, Reason 아래 "Shown to the person you ask."(500자 maxlength), 보내기 aria-disabled + "Choose who to ask."(빈 폼 누르면 무반응), 만료 "Expires Wed Nov 11 03:16 KST if nobody answers."(지금+48h), 이미 시작한 교대 "This shift has already started. If Junho Park accepts, they take over from that moment until Mon Nov 9 09:00 KST."(To 고르기 전엔 "the person you ask"). 성공 "✓ Cover requested: Junho Park. It expires … KST…", 행에 "…Cover requested: X" 배지. 배너: "Haeun Kim asks you to cover…"(operator)·"asked Minjae Lee…"(admin), Accept 확인창 포커스 Cancel, 수락 뒤 "✓ Accepted. Minjae Lee is on shift for …"·행 "Cover accepted". 옛 요청 "A Cover request for … asked of Minjae Lee"·"No expiry (older request)"·Accept aria-disabled+이유, Decline(note 선택) → "✓ Declined. Nothing changes on the shifts." 오류 문구 고정 문장 9종 확인: changed(PRIMARY/SWAP)·overlap·expired·cancelled(배너 사라짐)·forbidden·notparty·busy("The rotation is busy. Nothing was changed. Try again."→다음 누름 성공). 오류는 Accept 바로 아래·폼 안에 보임. 390: 가로 스크롤 없음(390>390 아님), 버튼·폼 컨트롤 높이 44px, 라이트·다크 가독 | 하은 FAIL(권고 1: 성공 알림이 화면 밖), 준호 통과(권고 2·3), 민재 통과(권고 4) (이후 ab38880 재확인에서 하은 통과로 갱신, 다음 행) | 권고(차단 없음): (1) [P1·하은] 요청 보낸 뒤 폼이 닫히면 성공 알림(✓ Cover requested…)이 ORDER 카드 머리에 있어 아래 행에서 보내면 화면 밖(1440에서 -425px, 390에서 -1697px)이고 포커스가 그 안보이는 알림 div로 가는데 화면이 따라가지 않음. 요청한 행의 "…Cover requested" 배지도 그 자리에선 안 보여 보냈는지 알 수 없음 → 알림을 그 행 안에 두거나 알림으로 스크롤 (2) [P2·준호] 휴가 대체 행 "Dohyun Kang 09:00–24:00 · Sora Yoon (scheduled: Sora Yoon) for Dohyun Kang (leave)"의 "for Dohyun Kang (leave)"가 Dohyun이 휴가인 듯 읽힘(실제는 Sora의 휴가를 Dohyun이 대체)·"scheduled"가 같은 이름 반복 → "Dohyun Kang covers Sora Yoon's leave" 같은 문구 (3) [P2·준호] 같은 구간에 같은 사람에게 PENDING 요청을 두 번 보낼 수 있고 행에 "…Cover requested: Sora Yoon" 배지가 두 번 뜸(mock이 중복을 막지 않는 것일 수 있음, 서버 규칙 확인 필요) (4) [P2·민재] 기본 mock에서 Minjae의 Swap with me는 "Your shift"가 수락된 대타 구간(11/13) 하나뿐이라 항상 "Another accepted request already covers part of this time."로 거절됨. 문구는 맞지만 내가 맡은 교대를 내놓았는데 겹친다고 해서 혼란 → 이미 수락 대타로 맡은 구간을 Your shift 후보에서 빼거나 이유를 구체화(데이터·서버 규칙에 따라 정상일 수 있음). 그 밖의 메모: Reason 500자 넘으면 조용히 잘림(카운터 없음) | 미확인: 실제 스크린리더 음성·전체 Tab 순서, "{name} has no shift in the next 62 days…" 문구(해당 데이터 없음), 62일 안에 내 교대 없음·Nobody·로그인 미연결(operator-nolink/admin-nolink)·옛 서버(holders 없음) 행, Leave & replace 안내 링크, 요청자 없는 옛 요청 외 부분 대타 행에서 요청 폼의 When 선택, 실제 발송 | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/qa207/ (c-op-cover-form-1440, d-op-swap-390, e-op-swap-junho-1440, f-admin-started-1440/390, g-admin-sent-1440/390, h-op-banner-1440, i-op-banner-390-light/dark, i-op-form-390-light/dark, i-viewer-390, j-rot_e2e_ov_*.png, k-admin-oldreq-1440/390, l-leave-row-1440, l-decline-dialog-1440, m-*.png) |
| 2026-11-29 | Call order › Rotations 교대표 탭 대타 요청 결과 알림 위치 좁힌 재확인(#185 PR-2, PR #207, 하은 FAIL 권고 1 수정 확인). 기본 서버, `admin`(Haeun Kim)으로 로그인, 맨 아래 쪽 행(Sat Nov 14 Haeun Kim 교대·마지막 Sun Nov 15 Junho Park 교대)에서 Cover or swap → To=Sora Yoon → Send request, 1440×900·390×844. 하은 = `admin` 대응(지난번과 같음) | ab38880 | 하은 (admin 대응) | 성공 알림 "✓ Cover requested: Sora Yoon. It expires Wed Nov 11 03:16 KST if nobody answers."가 보낸 행 바로 아래(행 안)에 뜸. 알림 상자 위치: 1440 y=522·높이 37(뷰포트 900 안), 390 y=109·높이 58(844 안), 두 행 모두 동일. 포커스는 role=status 알림 div(문구 "✓ Cover requested…")로 가 있고 화면 안. 행 배지 "…Cover requested: Sora Yoon"은 1440에서 같은 줄(y≈484)에 보임, 390에서도 행 머리에 보임(마지막 행 보낸 직후엔 알림이 보이고 배지는 위쪽 경계). 가로 스크롤 없음. 요청 폼: Kind·When·To·Reason·만료 안내("Expires Wed Nov 11 03:16 KST if nobody answers.")·"Choose who to ask."·Send request 그대로, 390 폼 컨트롤 정상 | 하은 통과 (지난번 FAIL 사유 해소) | 차단 없음. 지난번 권고 1 해소. 남은 메모: (a) 같은 구간에 같은 사람에게 다시 보내면 배지가 겹쳐 쌓임(이번 재확인 중 서버를 재기동하지 않아 Sora Yoon 배지가 2~3개 보임, 지난번 권고 3과 같은 사안·P2) (b) 마지막 행에서 보낸 직후 390에선 행 머리(이름·배지)가 위로 스크롤돼 알림만 보이므로 어느 행인지는 알림 위치로만 알 수 있음(알림이 행 안 버튼 바로 아래라 P2 이하) | 미확인: 준호·민재 흐름은 이번에 다시 안 봄(지난번 a50feec 결과 유지, 이후 커밋 변경이 알림 위치만이라면 영향 적음), 라이트만 확인(다크 미확인), 실제 스크린리더 음성 | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/qa207/ (g-admin-sent-1440/390.png, o-form-1440/390.png, o-sent-last-1440/390.png)
| 2026-11-30 | People 직원 목록·추가 + Settings › Users 로그인↔직원 연결(#209 PR-B, PR #215). 화면만 보고 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3237, dev-login `admin`(Haeun)·`operator`(Minjae)·`viewer`(Sora)·`operator-nolink`(Robin). /people 직원 행(Kind Staff·가린 연락처·Customers 수), Add staff member 폼(빈 제출 오류·저장 후 새 행 포커스·성공 알림), 범위(Mirae Pay) 안내, OPERATOR·VIEWER 목록(연락처·Customers 열 없음, 버튼 aria-disabled+이유 "Adding staff needs the Admin role."), /settings/users Acts as 열, Link…/Change…/Unlink… 확인창, 자기 행 Change…/Unlink… aria-disabled+이유, 이미 연결된 직원 option "(linked to …)" disabled, 관리자 세션 2개로 409 "This person is already linked to another login. Nothing was changed.", Robin→Taemin 연결 뒤 `operator-nolink` Call order › Rotations(Data desk) | e6cd578 (이후 d3d7007: Users Link 선택이 필터된 목록으로 대체되는 실패 경로 + mock 주석, 정상 경로 화면 변화 없음) | 준호 (admin 대응) | 통과(P2 2건): 직원 추가·연결 왕복 없이 끝남, 새 행에 포커스, 409 때 대화창 유지+무변경 문구, 연결된 사람은 option disabled, 현재 사람 선택 시 확인 버튼 꺼짐. P2-1 1440px에서 Kind 열이 좁아 "Staff"가 "Staf/f"로 줄바꿈(전 행). P2-2 409 뒤 대화창의 선택 목록이 새로 고쳐지지 않음(이미 연결된 사람이 계속 선택 가능, 재시도하면 같은 409). 참고: 이름 입력 뒤에도 "Enter a name" 오류가 제출 전까지 남음 | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/qa215/junho/ (원본 scratchpad/qa215/people-admin-desk.png, people-admin-form-empty.png, people-admin-added.png, people-admin-scoped.png, users-admin-link-open.png, users-admin-409.png, users-admin-self-row.png, users-admin-change.png, users-admin-unlink.png) |
| 2026-11-30 | 같은 PR #215, 민재 관점(OPERATOR·VIEWER 읽기 + 연결 후 교대 + 390px). 재현: `operator`·`viewer`로 /people, `operator-nolink`(Robin, 연결 뒤) Rotations Data desk, 390×844 People·Users·Rotations | e6cd578 (d3d7007 주석 동일) | 민재 (operator 대응, ADMIN 쪽은 admin) | 통과: OPERATOR·VIEWER는 "Contact details are not shown to your role."로 연락처·Customers 열이 없고 추가 버튼은 이유와 함께 꺼짐. Robin을 Taemin Jung에 연결하자 Data desk에서 Taemin 교대에 "Cover or swap"(내 교대), Eunji 교대에 "Swap with me"로 보임. 390px 가로 스크롤 없음(scrollWidth 390), 44px 미만 컨트롤 없음, People은 카드형으로 바뀜. 범위 안내 "This list is not filtered yet: it shows all MSP staff…" 표시. 미확인: viewer의 비활성 버튼 대비(캡처에서는 짙은 글자+파란 바탕처럼 보였으나 계산값은 74,72,66 on 244,241,234로 정상, 전환 중 캡처로 추정) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/qa215/minjae/ (원본 scratchpad/qa215/people-operator-desk.png, people-viewer-desk.png, rot-robin-datadesk.png, people-admin-390.png, users-admin-390.png, users-link-390.png) |
| 2026-11-30 | People·Settings › Users 직원 목록 끝까지 읽기 + 잘림 안내(#216-1, PR #217). 화면만 보고 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3247, dev-login `admin`·`operator`·`viewer`, 1440px·390px | 1aa107c | 준호 (admin=Haeun) | 통과: ADMIN /people "8 people. E-mail addresses and numbers are shown masked." 직원 8행(Dohyun·Eunji·Haeun·Jiwoo·Junho·Minjae·Sora·Taemin), Kind Staff·가린 연락처·Customers 수가 #215와 같고 pp-truncated 없음. OPERATOR·VIEWER도 8행, "Contact details are not shown to your role.", 연락처·Customers 열 없음, 비활성 직원 없음. Users Link 대화상자 선택지 = 안내 문구 제외 8명(연결된 4명 "(linked to …)" disabled)으로 People 인원과 같고 us-link-truncated 없음. 390px People·Users 모두 scrollWidth 390=clientWidth(가로 스크롤 없음). 미확인: 1000명 초과 잘림 안내 화면(mock 8명이라 재현 불가) | 통과 | scratchpad/qa217/people-admin.png, people-operator.png, people-viewer.png, users-link.png, m-admin_people.png, m-admin_settings_users.png, m-operator_people.png, m-viewer_people.png |
| 2026-11-30 | Settings › Audit log 탭(열람 기록 기본 / Login ↔ staff links `?view=links`, PR #225). 화면만 보고 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3257, dev-login `admin`(Haeun)·`operator`(Minjae)·`viewer`(Sora), 1440·390·360px | 20c60c3 | 하은·준호 (admin 대응), 민재 (operator), 소연 (viewer) | 하은·준호 통과: 열람 탭 변화 없음(필터·Told 열). 연결 기록 When·Change(◆LINK/◇UNLINK)·By·Login·Staff before/after로 "누가 누구를 언제 연결했나"가 읽힘(System 행, 연락처 값 없음). Action=UNLINK 전부 UNLINK, LINK 50행+Older links→12행, Newest, 기간 필터, 빈 결과·From>To 안내. 360·390px 가로 스크롤 없음, 44px 미만 컨트롤 없음. sent/notified 없음. 민재·소연 FAIL(권고): 안내에 현재 역할·다음 행동 없음, 필터가 켜진 채 보임. P2: 이름 없는 로그인이 `usr_noname`으로 표시 | 차단 없음, 권고 2건(→ d5283b9에서 해결) | scratchpad/qa225/ (admin-*, operator-*, viewer-* .png) |
| 2026-11-30 | 같은 PR #225 재점검(20c60c3 권고 2건). 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3225, dev-login `operator`·`viewer`·`admin` | d5283b9 | 민재 (operator), 소연 (viewer), 하은 (admin 회귀) | operator·viewer `?view=links`: "The link log needs the Admin role. You are signed in as Operator/Viewer. Ask an Admin to review link changes."(현재 역할+다음 행동), Action/From/To/Apply 미노출, 열람 탭 문구 형식과 일치(열람 쪽엔 다음 행동 문장 없음, P2). admin 필터·Older links·360px 가로 스크롤 0 유지(Older links 클릭 뒤 행 증가는 캡처로 미확인, e2e가 단언) | 통과 | scratchpad/qa225b/ (operator-links, viewer-links, operator-access, viewer-access, admin-links, admin-older, admin-360 .png) |
| 2026-12-01 | Settings › Audit log 두 탭 Period(24h 기본/7d/30d/Custom, From/To 제약, URL 뒤집힘 오류, 빈 상태, Older, Clear/뒤로 일치, 탭 간 유지) (PR #230). 화면만 보고 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3231, dev-login `admin`·`operator`·`viewer`, 1440·360px | d54e828 | 하은 (admin), 민재 (operator), 소연 (viewer) | 통과: 24h 기본에 "N reveal(s) in the last 24 hours" 표기; 7d/30d/Custom·Apply 정상; From max=To, To min=From; URL로 from>to면 To 옆 "To must be on or after From."만 보이고 목록 없음(두 탭, 12/1 사용자 캡처 문제 재발 없음); Clear·뒤로 뒤 Period와 목록 일치; 탭 이동·Older가 range 유지; 360px 가로 스크롤 0·44px 미만 컨트롤 0(3역할×2탭). 권고: 필터가 있는 빈 상태가 기간을 말하지 않음(→ 3b39c38에서 해결), 열람 탭 기존 안내문의 "nothing is sent yet"(P2, 후속) | 통과(권고 2) | scratchpad/qa230/ (admin-1-initial, admin-5-flipped-url, admin-12-empty-24h, m360-* .png) |
| 2026-12-01 | 같은 PR #230 재점검(d54e828 권고 1: 필터 있는 빈 결과의 기간 문구). 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3917, dev-login `admin`·`operator`, 1280·360px | 3b39c38 | 하은 (admin), 민재 (operator) | Customer 필터·Custom 기간·연결 기록 Action 필터의 빈 결과가 현재 기간과 다음 행동을 말함("No reveals match in the last 24 hours" / "Showing emergency reveals only. Choose a longer Period, or change or clear the filters…", "No link changes match these filters from … (KST)"); sent/notified 없음; 24h 기본 화면 그대로; From>To는 오류만; 360px 가로 스크롤 없음. 참고: Custom이 이미 선택된 상태의 "Choose a longer Period"는 "widen the dates"가 더 명확(P2) | 통과 | scratchpad/qa230b/ ({admin,operator}-*.png) |
| 2026-12-02 | Settings › Audit log 사람 필터(Who·Contact / Login·Staff·By)·표 이름 링크·Show 50 older (PR #236). 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3236, dev-login `admin`·`operator`·`viewer`, 1440·360px | fead978 | 하은 (admin), 민재 (operator), 소연 (viewer) | Login 필터(`userId`)·이름 링크 거르기·Clear·Show 50 older(50→67, 포커스가 새 행으로) 정상, 360px 가로 스크롤 0·44px 미만 0, 연락처 값 노출 0. P1: 고객 사람을 Contact 상자로 찾으려면 Customer→Apply가 필요한데 안내 없음. P2: OPERATOR가 이름 링크로 건 필터가 보이지 않음. 200건 안내는 mock 최대 67건이라 미확인 | P1·P2(→ bf5f6a9에서 해결) | scratchpad/qa236/ (admin-21-contact-click-nocustomer, admin-31-contact-with-customer, admin-61-older-1, operator-link-click, admin-reveals-360 .png) |
| 2026-12-02 | 같은 PR #236 재점검(fead978 P1·P2). 재현: 같은 빌드, 서버 3917, dev-login `admin`·`operator`, 360·390px | bf5f6a9 | 하은 (admin), 민재 (operator) | ADMIN "Yuna Seo의 번호를 누가 봤나" 4동작(Customer 자동 제출→Contact 입력·선택→Apply, Normal 열람이면 Show=All 1동작 추가), Contact 힌트 'Staff only. Pick a Customer…'/'Staff and Mirae Pay people.', 키보드 화살표 3회 이동 0·Enter/Tab 때 1회 제출, OPERATOR 칩 'Who: Haeun Kim ×'(× 44px)로 해제, 힌트와 팝업 겹침 없음, 360·390 가로 스크롤 0·44px 미만 0, 연락처 값 노출 0 | 통과(fead978 P1·P2 해결). 권고: 힌트에 'then Apply' 안내, Show 기본(Emergency)이 Normal 열람을 숨김 | scratchpad/qa236b/ (03-admin-contact-popup, 05-admin-result, 06-kbd-arrows, 08-operator-chip, 10-*-360/390 .png) |
| 2026-12-02 | Settings › Audit log 필터 줄 정렬(Contact 힌트가 줄을 밀지 않음, Apply/Clear 44px) 두 탭 (PR #238, 이슈 #237). 화면만 보고 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3238, dev-login `admin`·`operator`, 1440·1280·1024·768·390px, Customer 없음/선택, Who·Contact 칩, From>To 오류, 필터 없음(Clear 숨김) | af84c12 | 하은 (admin), 민재 (operator) | 통과: 모든 폭·상태에서 같은 줄의 라벨 상단·상자 상단·상자 높이(44) 일치, Contact 힌트는 상자 아래에만 놓이고 다른 칸을 올리지 않음(Customer 없음/선택 둘 다), Apply·Clear 상단=상자 상단·높이 44, 필터 없음일 때 Clear 미노출, From>To 오류는 전폭 한 줄 뒤 버튼, 폼 하단과 "Showing …" 줄 사이 겹침 0(두 탭), 가로 스크롤 0, Tab 순서(Show→Customer→Who→Contact→Period→Apply→Clear→칩) 변경 없음; `.rr-filters` 사용처는 감사 로그 폼뿐. P2: 1024px 링크 탭·390px 열람 탭에서 Apply와 Clear가 갈라져 Clear만 다음 줄에 외톨이로 남음(의도된 줄바꿈으로 보이기엔 약함); 1024px 상단 메뉴에서 Settings와 Business-hours summary 버튼이 겹침(이 PR 밖, 기존) | 통과(P2 2) | scratchpad/qa238/ (admin-reveals-cust-1280, admin-reveals-chips-390, admin-links-filt-1024, admin-linkrows-390, measure.txt 외 .png) |
| 2026-12-02 | 같은 PR #238 재점검(af84c12 P2-1: Apply·Clear가 갈라져 Clear만 외톨이). Apply·Clear를 한 묶음(`.rr-actions`)으로 감쌈. 화면만 보고 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3239, dev-login `admin`·`operator`, 1440·1280·1024·768·390px, 같은 상태(Customer 없음/선택, Who·Contact 칩, From>To 오류, 필터 없음) 두 탭 | 4b44fd0 | 하은 (admin), 민재 (operator) | P2-1 해결: 모든 폭·상태에서 Apply와 Clear 상단·높이(44) 동일하고 항상 같은 줄(1024 링크 탭·390 열람 탭은 둘이 함께 다음 줄로 내려가 왼쪽 정렬). 회귀 없음: 같은 줄 상자 상단 일치(20/92/164…), 힌트가 다른 칸을 밀지 않음, 폼 하단과 "Showing …" 줄 겹침 0(두 탭), 가로 스크롤 0, Tab 순서(Show→Customer→Who→Contact→Period→Apply→Clear→칩) 그대로, 필터 없음이면 Clear 미노출. 남은 P2: 1024px 상단 메뉴 Settings와 Business-hours summary 겹침(이 PR 밖, 기존) | 통과(P2 1, 이 PR 밖) | scratchpad/qa238b/ (admin-links-filt-1024, admin-reveals-chips-390, admin-linkrows-390, admin-rows-1280, measure.txt 외 .png) |
| 2026-12-02 | 상단 바 겹침·잘림(Incidents·Monitoring·Call order·People·Customers·Settings × 1440·1360·1280·1160·1024·900·768·390, 라이트·다크)과 Audit log 두 탭(1280·1024·390, Period=Custom 포함) (PR #240, 이슈 #239). 화면·DOM 측정만으로 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3240, dev-login `admin`·`operator`, 키보드 Tab·휠·터치 스와이프 | 40d2f00 | 하은 (admin), 민재 (operator) | 이슈 3건 해결: 메뉴와 오른쪽 항목 겹침 0(192조합, 간격 최소 18px), PIPELINE OK는 ≤1360에서 숨김, 요약 버튼 ≤1160에서 'Summary N'·높이 44, 가로 스크롤 0; Type 'Emergency' 단어 끊김 0(1280·1024·390), 줄바꿈된 Apply/Clear 위 빈 간격 없음(margin-top 0, 폼 아래 8px). P1: 메뉴가 잘리는데 알림이 없음(스크롤바 숨김·페이드 없음, 1280에서 Settings 일부, 1024는 'Set'만, 900·768은 'Maintena'에서 끊김; 마우스는 가로 휠/Shift+휠만 가능). P1: Tab으로 일부만 보이는 항목(1280·1024 Settings, 768 People)에 가도 스크롤 안 되어 포커스 링이 잘림(완전히 가려진 항목은 스크롤됨). P1: 900·768에서 People·Customers·Settings 화면은 현재 탭 표시가 잘린 영역 밖이라 안 보임(20조합). 터치 스와이프는 정상(scrollLeft 283). P3: 390 열람 카드의 'SEV-\n1'은 하이픈 줄바꿈(데이터 문구) | P1 3 (상단 메뉴 잘림 안내·포커스·현재 탭) | scratchpad/qa240/ (admin-light-settings-{1440…390}-top, kbd-settings-focus-1024, kbd-admin-light-768-*, scrolled-end-*, touch-768-after, audit-admin-*-{rows,links}[-custom]-{1280,1024,390}, measure.json .png) |
| 2026-12-02 | 같은 PR #240 재점검(40d2f00 P1 3건: 잘린 메뉴 안내 없음·일부만 보이는 항목 Tab 포커스·현재 탭 안 보임). 상단 메뉴가 스크롤 대신 넘치는 항목을 끝에서부터 'More ▾'로 접음, PIPELINE OK는 ≤1500px에서 숨김. Incidents·Customers·Settings·People × 1920·1440·1360·1280·1160·1024·900·768·390, 라이트·다크, 키보드·바깥 클릭·More 항목으로 이동, Audit log 두 탭(1280·1024). 화면·DOM 측정만으로 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3241, dev-login `admin`·`operator` | 009f2f1 | 하은 (admin), 민재 (operator) | P1 3건 해결: 잘린 항목 0·메뉴/오른쪽 항목 겹침 0·가로 스크롤 0·헤더 높이 52(144조합, 라이트·다크 측정값 동일). ≥1360은 7개 모두 표시(More 없음), 1280·1024는 5개+More(Customers·Settings), 900은 4개+More, 768은 2개+More; 1280·1024의 Settings 화면은 필터 버튼이 없어 7개 모두 보임(필요할 때만 More). More 열림: 목록 항목 높이 44, 화면 안에 위치, 현재 항목 밑줄·굵은 글씨, 현재 페이지가 More 안이면 More에 밑줄과 이름 'More, current: X'; Incidents 배지(4)는 항상 보이는 항목에 있어 More 안에는 배지 없음(Incidents는 끝이 아니라 접히지 않음). 키보드: Tab으로 More 도달, Enter·Space 열림, Tab으로 항목 순회 후 벗어나면 닫힘, Esc로 닫히고 포커스 More로 복귀, 바깥·헤더 빈곳 클릭 닫힘, More 항목 클릭 이동 후 More 활성, 390은 하단 내비 그대로(상단 메뉴 없음). Audit log 두 탭: Type 'Emergency' 단어 끊김 없음, 필터 상자 상단 일치(386/44), 가로 스크롤 0. P2: More 열림에서 화살표 키로 항목 이동 안 됨(Tab만); P2: 1280·1024 같은 앱 안에서 Settings 화면만 7개가 보이고 다른 화면은 More로 접혀 화면마다 메뉴 배치가 달라짐(필터 버튼 유무 때문) | 통과(P2 2) | scratchpad/qa240b/ (*-open, *-top, kbd-*, navigated-*, audit-admin-{1280,1024}-{rows,links}, measure.json .png) |
| 2026-12-03 | Settings 하위 탭 6개와 Audit log 두 탭: 현재 탭 스크롤·가장자리 페이드·키보드 포커스 스크롤, 단수형 문구 (PR #244, 이슈 #241). 화면·DOM 측정만으로 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3244, dev-login `admin`·`operator`, 390·768·1024·1440px, 라이트·다크(96조합), Tab 키 순회 1180회 | d4212a8 | 하은 (admin), 민재 (operator) | 통과: 현재 탭 완전 표시 96/96, 페이드는 넘칠 때만 넘치는 쪽에만(390: 처음 end, 가운데 양쪽, Audit log 탭에서 start만; 768 이상은 모두 맞아 페이드 없음), 페이드 pointer-events none·탭 가림 0, Tab으로 포커스된 탭 전부 완전 표시·페이드 아래 0, 가로 스크롤 0, 로드 중 스트립 세로 이동 0. 단수형: 'Responder for 1 customer', '1 open incident', '1 CUSTOMER'; 범위 줄은 mock에서 'all 14 customers'뿐이라 1개 경우는 화면에서 재현 못 함. P1: 포커스 링(2px, offset 2px)이 스트립 overflow에 잘려 한쪽 세로선만 보임(Settings·Audit log views 탭 전부, 390·1440 동일) | P1 1 (탭 포커스 링 잘림) | scratchpad/qa244/ (ring-1440-18, ring-390-*, admin-dark-390-integrations, operator-light-390-audit-log, measure.json .png) |
| 2026-12-03 | PR #244 재확인(85686b5 이후 변경): Settings 하위 탭 6개·Audit log 탭(상위 2 + 하위 2)의 키보드 포커스 링(안쪽으로 그림, outline-offset -2px)과 단수형 문구(Incident detail 'alert'). 390·1440px, 라이트·다크, ADMIN. 화면·DOM 측정만으로 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3255, dev-login `admin`, Tab 키 순회 | 408c754 | 하은 (admin) | 통과: 포커스된 탭 28개 조합 모두 outline solid 2px / offset -2px, 네 변 모두 보임(확대 캡처로 확인, 390에서 맨 끝 Audit log 탭도 오른쪽 변 잘림 없음), 포커스 전후 탭 위치·크기 변화 0, 다크 링 rgb(107,155,255) on 어두운 배경으로 뚜렷. Incident detail(1건짜리 incident)은 'opened 03:14:01 KST · 1 alert'(4조합). P2: 선택된 탭에 포커스가 있으면 링 아래 변이 2px 밑줄 자리와 겹쳐 밑줄이 따로 안 보임(선택은 글자색·굵기로 구분됨, 링은 accent 파랑·밑줄은 본문색이라 링 자체는 구분됨). 범위 트리·범위 줄 툴팁·Incidents 미매핑 배너의 단수형은 mock에서 1개 경우를 만들 수 없어 화면 확인 못 함(코드·단위 테스트 영역) | P2 1 (선택 탭 포커스 시 밑줄 가려짐) | scratchpad/qa244b/ (montage-rings, light·dark-390·1440 settings·audit 탭별 png, *-incident.png) |
| 2026-12-03 | Settings › Users 표: 단어 중간 줄바꿈·Actions 2열 격자·표 스크롤 영역(role=region, 포커스 가능) (PR #258, 이슈 #256). 390·768·1024·1440px, 라이트·다크, ADMIN. 화면·DOM 측정으로 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3258, dev-login `admin`, Tab 순회 | 30e3bec | 하은 (admin) | 8조합 모두 단어 중간 끊김 0, 페이지 가로 넘침 0, 버튼 높이 최소 44, 390 카드 변화 없음(표 스크롤 없음), 1024·1440은 표가 카드 안에 다 들어와 스크롤 없음, 행 높이 115~275px(768·1024·1440, Haeun 본인 행이 최대: 버튼 3줄+안내 2문장), 390은 349~489. 768: 표 폭 924 > 686으로 카드 안 가로 스크롤; Tab으로 영역 포커스 시 2px 링(라이트 rgb(20,81,214)·다크 rgb(107,155,255)) 보이고, 이어 Tab이 버튼에 가면 scrollLeft 238로 자동 이동해 보임. P1: 768에서 Actions가 잘려(버튼 글자 'Change role'이 오른쪽에서 끊김) 있는데 스크롤 안내(페이드·그림자·화살표·문구)가 없음(마우스 사용자는 가로 스크롤 가능 여부를 알 수 없음). P2: 스크롤하면 Name 열이 사라져 Actions 버튼이 누구 행인지 알 수 없음(고정 열 없음). P2: 영역 포커스 시 첫 Tab 후 첫 버튼('Change role…')이 일부 잘린 채 한 번 더 Tab해야 스크롤됨 | P1 1 (768 스크롤 안내 없음), P2 2 | scratchpad/qa258/ (kbd-768-region, kbd-768-after, initial-768-top, {light,dark}-{390,768,1024,1440}-{top,full}, *-768-regionfocus, *-768-scrolledend, measure.json .png) |
| 2026-12-03 | PR #258 재점검(30e3bec P1 스크롤 단서 없음, P2 Name 사라짐·첫 버튼 잘림): 넘칠 때만 끝 페이드, Name 열 sticky, 영역 안 포커스 시 scrollIntoView. 390·768·1024·1440px, 라이트·다크, ADMIN. 화면·DOM 측정으로 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 서버 3259, dev-login `admin`, Tab 순회 | a6fd6b5 | 하은 (admin) | P1 해소: 768에서 처음 오른쪽 페이드만 켜져 Actions가 더 있음이 보임, 가운데는 양쪽, 끝에서는 왼쪽만; 390·1024·1440은 넘치지 않아 페이드 둘 다 꺼짐(opacity 0). 페이드 pointer-events none, 오른쪽 페이드 중앙 지점의 최상위 요소는 버튼(클릭 가림 없음). Name 열 sticky 동작, 배경 불투명(라이트 rgb(255,255,255)·다크 rgb(26,25,22)), 다크 스크롤 캡처에서 비침 없음. Tab: 영역 포커스 링 2px 보임 → 첫 버튼 'Change role…' 완전히 보임(영역 오른쪽 32px 안쪽, scrollLeft 58)·이후 12개 버튼 모두 완전히 보이고 링 solid 2px, 오른쪽 여백 32px 이상이라 페이드에 안 가림. 8조합 단어 중간 끊김 0, 페이지 가로 넘침 0, 버튼 높이 최소 44, 행 높이 115~275(390 카드 349~489 그대로). P2: 스크롤 시 왼쪽 페이드가 sticky Name 첫 글자(D·H·J)를 흐리게 덮음(읽을 수는 있음). P2: 스크롤한 상태에서 E-mail 열 끝 조각(예 '.e')이 Name 칸과 Type 칸 사이에 잠깐 보임(스크롤 중 자연스러운 잘림) | 통과(P2 2) | scratchpad/qa258b/ ({light,dark}-768-{initial,mid,end,regionfocus,firstbtn}, *-{390,1024,1440}-initial, measure.json .png) |
| 2026-12-03 | Settings › Users의 Scope 열(MSP 직원 'All customers', 포털 사용자 '1 customer', 폰 카드 'Scope: …')과 Incident detail 채널 라벨(Slack webhook 문구 제거) (PR #253, 브랜치 feat/39-console-senders). GO-LIVE 과제 'Slack 채널 멤버가 MSP 직원뿐인지 확인'에 이 열이 쓸 만한지 포함. 화면·DOM 측정만으로 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1 SSO_ALLOWED_DOMAINS=msp.example`, 서버 3253, dev-login `admin`·`operator`, 390·768·1024·1440px, 라이트·다크, deviceScaleFactor 2 | f4ce785 | 하은 (admin), 민재 (operator) | (P1) Scope 열이 늘어난 뒤 768~1024px에서 단어 중간 줄바꿈: 768px 라이트에서 'Ope/rato/r'·'cust/omers'·'Haeu/n Kim'·'Nob/ody yet'·날짜 '2026/-09-/02', 1024px에서 'Operat/or'·'custom/ers'·'Haeu/n Kim'·'Yo/u' 배지, 1440px에서도 'customer/s' 한 글자 줄바꿈(표 폭 한계: 768px 열 너비 Role 38px·Scope 49px). 페이지 가로 넘침은 8조합 모두 0, 헤더·셀 정렬 이상 없음, 390px 폰 카드는 'Scope: All customers/1 customer'가 한 줄로 읽힘(잘림 없음). (P2) 직원/포털 구분은 Type 열('Staff' vs 'Portal · Daon Retail')이 이미 하고 Scope 열은 같은 정보를 반복하고 '1 customer'는 어느 고객인지 말하지 않음: GO-LIVE 과제는 Type 열만으로도 가능, Scope 열은 부가. 단어 중간 줄바꿈 때문에 '직원만 남았는지'를 훑어보기 어려움. OPERATOR는 Users 화면이 'Not available for your role'(의도된 권한 제한)이라 열을 보지 못함. Incident detail: Notifications 탭에 'Slack → #mirae-ops'·'Slack DM → Haeun Kim'·'Voice call → Haeun Kim'·'Open Slack thread ↗'로 표시되고 'Slack webhook' 문구 없음, 가로 넘침 0(390·1440) | P1 (Scope 열 단어 중간 줄바꿈 768~1440px), P2 (열 중복), 나머지 통과 | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/qa253/ (예: admin-light-768-users.png, admin-dark-1024-users.png, admin-light-390-users.png, operator-light-1440-users.png, admin-light-1440-incident.png) |
| 2026-12-03 | persona-check #253 재확인: Settings › Users Scope 열 제거 뒤 표 레이아웃, Type 열의 직원/포털 구분, Incident detail 채널 라벨 (PR #253, 브랜치 feat/39-console-senders). 화면·DOM 측정으로 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1 SSO_ALLOWED_DOMAINS=msp.example`, 서버 3254, dev-login `admin`·`operator`, 390·768·1024·1440px, 라이트·다크, deviceScaleFactor 2 | f1deb49 | 하은 (admin), 민재 (operator) | P1 2건. (P1-a) 768·1024px에서 단어 중간 줄바꿈이 그대로 남음(Scope 제거 전 qa253과 동일 수준): 768px 'Oper/ator'·'Admi/n'·'Haeu/n Kim'·'Nob/ody yet'·날짜 '2026-/09-02'·'14:00/:00', 1024px 'Operato/r'·'Nobo/dy yet'·'Yo/u' 배지; 원인은 Actions 열이 폭을 독차지해(768px 180px, 1024px 277px) Role·Acts as·날짜 열이 좁아짐. 1440px는 줄바꿈 0, 페이지 가로 넘침은 8조합 모두 0. (P1-b) 커밋 f1deb49가 apps/console/node_modules 심볼릭 링크(대상 /home/user/alarmops/apps/console/node_modules, 로컬 절대경로)를 저장소에 추가함(main에는 없음): 새 클론·CI에서 npm ci가 ENOTDIR로 실패, 코드 외 파일이므로 제거 필요. 통과: Type 열이 'Staff' vs 'Portal · <고객>'을 모든 폭에서 분명히 구분해 GO-LIVE 5-2 '채널 멤버는 Type=Staff'를 Type 열만으로 확인 가능(Scope 열 불필요, 안내문 일치). 390px 폰 카드는 'Type: Staff/Portal · Daon Retail'이 한 줄로 읽히고 잘림 없음. Incident detail 채널 라벨 이상 없음, 가로 넘침 0. OPERATOR는 Users가 'Not available for your role'(의도) | P1 2건 | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/qa253b/ (admin-light-768-users.png, admin-light-1024-users.png, admin-dark-768-users.png, admin-light-390-users.png, admin-light-1440-users.png) |
| 2026-12-03 | Settings › Integrations "MSP Slack channel" (PR #259): 추가(C/G 검증)·Send test(성공/거부/시간초과/429 대기)·Enable 사유·확인 대화상자·Change ID·멤버 안내. 하은 GO-LIVE 5-2 step 6 흐름과 민재 열람. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 조합마다 새 서버 3961, dev-login `admin`·`operator`, 390/768/1024/1440 라이트·다크 | 7089799 | 하은 (admin), 민재 (operator) | 흐름 혼동 없음: 추가 후 "off and not verified: send a test message, then enable it", Enable은 aria-disabled+사유 13px 상시 노출(누르면 대화상자 안 열림), 테스트 성공 후 "not enabled yet", 재전송 "Wait 59 seconds", CFAIL "Slack refused it…/invite", CTIME "did not answer within 10 seconds. Wait a minute", 코드명(PROVIDER_REJECTED) 노출 없음. 대화상자 44px·Tab 순환·Esc 닫힘·포커스 복귀·링 2px, 가로 스크롤 0(8조합), 44px 미만 0. 민재는 "Not available for your role" 안내만(목록·추가 없음). P1: 768·1024px에서 채널 ID(C0SEEDMAIN01)와 Enabled/Disabled가 단어 중간에서 끊김(예 "Enabl/ed", "Disab/led"; 390·1440은 정상). P2: 민재 화면이 "Only admins…"만 말하고 누구에게 요청할지 없음 | P1·P2 | scratchpad/qa259/ (admin-light-768-3-added, admin-dark-1024-3-added, admin-*-6-enable-dialog, admin-*-10-CFAIL, operator-390/1440 .png) |
| 2026-12-03 | 같은 PR #259 재점검(7089799 P1·P2). 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, 새 서버 3961, dev-login `admin`·`operator`, 768·1024 라이트·다크 + OPERATOR 1440 | b6a6f1c | 하은 (admin), 민재 (operator) | 단어 중간 끊김 0(ID·Enabled/Disabled·Not verified, 채널 5개·테스트 후 상태 포함), 페이지 가로 넘침 0, 버튼 44px(3개), 표 영역 role=region "MSP Slack channels list" tabIndex 0·포커스 링 2px. 이 폭에선 버튼이 줄바꿈되어 영역이 넘치지 않아(sw=cw) 가로 스크롤 단서(끝 흐림)는 실제로 확인 못 함; CSS상 마스크·그림자 없음(P2 권고). OPERATOR는 "Ask an admin with access to all customers." 다음 행동 표시 | 통과(P1·P2 해결, 권고 1) | scratchpad/qa259b/ ({light,dark}-{768,1024}-after, operator-1440 .png) |
| 2026-12-06 | Settings › Integrations MSP 채널 표 가장자리 페이드·ID 고정 열·포커스 스크롤, 공용 ScrollRegion 추출(Users 표 무변경) (PR #262). 화면만 보고 판정. 재현: 빌드 `MOCK_API=1 E2E_ALLOW_MOCK=1`, dev-login `admin`, 390·761·768·1024·1440px 라이트·다크, 같은 스크립트로 origin/main 빌드와 대조 | 4d023d2 | 하은 (admin) | MSP: 기본 데이터는 표가 카드에 들어가 페이드 0(정상), 가로 스크롤 없음·페이지 가로 넘침 0·44px 미만 0·단어 중간 줄바꿈 0, 390px는 카드형(고정 열 없음). 강제 overflow(표 min-width 980px 주입, 761/768/1024): 시작 시 오른쪽만, 끝에서 왼쪽만 페이드(좌우 토글 정상), ID 열 sticky 배경 불투명(라이트 rgb(255,255,255)·다크 rgb(26,25,22)), 마지막 버튼 Tab 포커스는 보이는 영역 안으로 스크롤되고 2px 링 유지. Users: 메트릭 20개 조합(5폭×2테마) main과 동일(768 페이드·Name 고정·1024/1440 넘침 없음), 스크린샷 픽셀 동일(라이트 761만 서브픽셀 1px 글꼴 차이, 레이아웃·메트릭 동일). P2: 스크롤 끝에서 시작 페이드(24px)가 고정 ID 열의 첫 글자를 흐리게 덮고(Users Name도 동일, 기존 동작) State·Verification 열이 고정 열 옆에 한 조각 비침; 기본 데이터로는 MSP 표 overflow를 UI로 재현 못 해 강제 CSS로 확인 | 통과(P2 1) | scratchpad/qa247/ (head-mspwide-{light,dark}-{761,768,1024}-{start,end,focus}, head-integrations-*, head-users-*, base-users-* .png) |
| 2026-12-07 | People › Mark e-mail verified… 재검증(P1 수정): 대화상자 규칙 문구, 토스트 분기 | cdcf989 | 준호 | 대화상자: "…sign-in is linked to this person (Settings › Users › Link…) and active, whose e-mail is verified and on the company domain" (active 추가, 규칙과 일치). 미연결 Dohyun 토스트: "they also need a sign-in linked to them" + Open Settings › Users (맞음). 연결된 Junho Test 토스트(#290 병합 상태): "Summary copies now apply, if their sign-in is active and the address is on the company domain." (분기 확인) | 통과 (이전 P1 해소) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-285-08-verify-Dohyun.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-285-09-toast-Dohyun.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-290-11-combined-toast-Junho.png |
| 2026-12-07 | People Kind 열 줄바꿈("Staf/f") | cdcf989 | 준호 | 1440px에서 모든 직원 행에서 여전히 줄바꿈 | P2 (이월, 이 PR 원인 아님) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-290-11-combined-toast-Junho.png |
| 2026-12-07 | Users › Link… 재검증(P1 수정): 목적 문장 | 93a7a7b | 준호 | "Linking connects this sign-in to a staff member on the People page, so they are recognised when they sign in (their own shifts and contact numbers) and get the summary e-mail copies (they also need a verified company e-mail)." 당번·호출을 연결에 묶지 않음, 요약 사본 조건과 일치 | 통과 (이전 P1 해소) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-286-02-link-dialog.png |
| 2026-12-07 | Users › Link… 기존 직원 선택 결과 | 93a7a7b | 준호 | 미확인 e-mail(Dohyun)이면 "Next: confirm the e-mail on People (Mark e-mail verified…) so they receive summary copies. … Open People" 표시(이전 P2 해소). 단 이 브랜치에는 People에 그 버튼이 없음(버튼 0개) → #285를 먼저 머지해야 문구가 맞음 | 통과 (머지 순서 전제: #285 먼저) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-286-03-link-result.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-286-07-people.png |
| 2026-12-07 | Users › Link… 용어 | 93a7a7b | 준호 | 대화상자 안에서 "sign-in"과 "login" 혼용(예: "already linked to login Haeun Kim", "this login acts as"). #290에서는 통일됨 | P2 (#290 병합 시 해소) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-286-02-link-dialog.png |
| 2026-12-07 | Settings › Users › Add user "Also add them as a staff member on People (recommended)" + 결과 문구, 합친 5-2 흐름 | 24a008b (+cdcf989) | 준호 | 체크 설명 "Without it they get no summary e-mail, and they are not on People at all, so they can't be put on a shift."(정확). 결과: "Also added to People as a staff member. For summary e-mail copies, confirm their e-mail on People (Mark e-mail verified…) and make sure it is on the company domain." 합친 상태에서 People에 Junho Test 행 + "Mark e-mail verified…" 버튼 있음(1개), 확인 후 토스트 분기 정상. 용어: Link 대화상자·옵션 모두 "sign-in" 통일, 경고 "▲ No staff member linked: no summary e-mail. Use Link… to fix this."(활성·미연결만 표시) | 통과 (이전 P1·P2 해소) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-290-04-addform.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-290-05-add-result.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-290-06-nolink-row.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-290-10-combined-people.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-290-11-combined-toast-Junho.png |
| 2026-12-07 | 연결 용어 잔여: Users 열 "Google linked: – No — links at first sign-in" vs 경고 "No staff member linked" vs People "No sign-in linked" | 24a008b | 준호 | 경고 문구는 구분됐으나 "Google linked" 열 값이 그대로여서 한 행이 "Acts as Junho"와 "Google linked: No"를 함께 보임. 열 머리글/값을 "Google sign-in seen: Not yet"처럼 바꾸면 해소 | P2 | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-290-01-users.png, /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-290-06-nolink-row.png |
| 2026-12-07 | 연결됐지만 e-mail 미확인인 직원(Users)에 경고 없음 | 24a008b | 준호 | 경고는 미연결만. 연결+미확인(Junho Test)은 요약 사본이 없지만 Users에는 표시 없음(People 행과 Add 결과 문구로는 안내됨) | P2 (이월) | /tmp/claude-0/-home-user-alarmops/b3c41ff6-9165-5f37-ab89-24b7a6f2ab26/scratchpad/shots/qa3-290-05-add-result.png |
| 2026-12-10 | People › 직원 행 Edit…·Mark Slack verified… (PR #308, 이슈 #306): 저장 전 경고, 'Slack: Needs action: not verified' 칩, 확인 후 칩 소멸, 오류 문구, D-35, 44px, 가로 스크롤, 권한별 버튼 노출 | c221686 | 준호(전 고객 ADMIN), 민재(OPERATOR), VIEWER, 소연(포털) | 데스크톱·390px 모두 흐름 통과: Slack id 입력 시 저장 전 경고 → 저장 토스트와 칩 → Mark verified 후 칩 사라짐. 잘못된 값 문구는 사람 말("Enter a Slack member ID that starts with U, like U01ABCDEF, or leave it empty."). 입력한 Slack id 원문은 화면·HTML에 없음(Now: Set), 이메일·전화는 마스킹. 390px에서 모든 버튼 44px, 가로 스크롤 없음. OPERATOR·VIEWER·포털은 Edit…/Mark…verified… 버튼 0개. 단 1280px에서 편집 Save/Cancel과 확인창 버튼 높이 30px, 오류 문구는 "Slack member ID" vs 필드 "Slack user id", 오류 후 올바른 값 입력해도 오류 문구 유지, 390px 경고 문구 하단 잘림 | 통과 (P0·P1 없음, P2 4건: 데스크톱 버튼 30px / 용어 불일치 / 오류 문구 잔존 / 390px 경고 잘림. Kind 열 줄바꿈은 이월 P2) | /tmp/claude-0/s/182300212207/scratchpad/shots/306-admin-1280-4-slack-typed.png, /tmp/claude-0/s/182300212207/scratchpad/shots/306-admin-1280-5-saved.png, /tmp/claude-0/s/182300212207/scratchpad/shots/306-admin-1280-7-marked.png, /tmp/claude-0/s/182300212207/scratchpad/shots/306-admin-390-12-error.png, /tmp/claude-0/s/182300212207/scratchpad/shots/306-admin-390-15-marked.png |
| 2026-12-15 | #339 (PR #352) 시나리오 1: 연결 화면 What you do next 순서(D-68) | dd80906 | 준호 | 순서: 키트 전달 → 고객이 ap-northeast-2에 스택 생성 → Check connection → 자동 add 확인(Bus allow list 행, describe-event-bus acct-<12자리>) → 접힌 "Emergency / pilot / old-stack only: bus-allowlist"(열면 action/account_id/reference/confirm 복사 칸, 콘솔은 워크플로를 실행하지 않는다, 수동 중 확인·해지 금지 안내). 수동 add가 맨 앞이 아님 | 통과 | docs/qa/shots/2026-12-15/junho-339/02-onboarding-none-1440-light.png, docs/qa/shots/2026-12-15/junho-339/03-onboarding-emergency-open-1440-light.png, docs/qa/shots/2026-12-15/junho-339/03-onboarding-emergency-open-390-dark.png |
| 2026-12-15 | #339 시나리오 2: 허용 목록 상태 표시 | dd80906 | 준호 | ALLOWED(✓ "On the bus allow list", 기록 시각)와 NONE(▲ "No allow-list record yet", 가능한 원인 4개 나열, "수동 허용은 이렇게 보일 수 있고 describe-event-bus로 확인" 안내, '허용 안 됨' 단정 없음) 확인. 단 NONE 문구가 Check connection 직후(Reader OK)에도 "Check connection after the customer's stack exists"를 권하고 "Reader check failed so no add was tried"를 원인으로 나열해 직후 상태에서는 다음 행동이 덜 선명함. 모의 데이터에서 ADD_FAILED, 스택 갱신 필요(ASSUME_ROLE_FAILED), REMOVE_PENDING, REMOVED는 화면에서 만들 수 없어 미확인 | 통과 (P0·P1 없음, P2 1건: NONE 문구 직후 상태 / ADD_FAILED·스택 갱신 필요 미확인) | docs/qa/shots/2026-12-15/junho-339/01-onboarding-allowed-1440-light.png, docs/qa/shots/2026-12-15/junho-339/02-onboarding-none-1440-light.png, docs/qa/shots/2026-12-15/junho-339/04-customer-connection-allowed-1440-light.png |
| 2026-12-15 | #339 시나리오 3: 해지 카드(Iruda Edu) ④·⑤ | dd80906 | 준호 | ④ 행 설명에 "Mark done disables ALL of this customer's AWS accounts ... cannot be undone from the console" 상시 표시. 그러나 모의 데이터의 ④가 이미 DONE이라 ④ 확인 창, Overdue N days, ⑤ 대기(auto K/N)·실패(12자리 번호) 문구는 못 봄(미확인). ⑤ detail 없음 경로만 확인, 확인 창에 "describe-event-bus에 acct- 문장이 없을 때만" 경고 있음. 문제: ④가 DONE인데 ⑤ 안내가 "Finish step 4 first"라 하고, 계정을 "찾지 못했다"면서 "For each of those accounts"로 이어져 읽기 혼란, ② 행에는 481220935017 계정이 보임 | P2 (④ 경고·⑤ detail 없음 안내·확인 창은 통과, 안내 문구 모순 P2, ④ 확인 창·Overdue·⑤ 대기/실패 미확인) | docs/qa/shots/2026-12-15/junho-339/05-iruda-offboarding-1440-light.png, docs/qa/shots/2026-12-15/junho-339/06-iruda-step5-dialog-1440-light.png, docs/qa/shots/2026-12-15/junho-339/07-iruda-step2-dialog-1440-light.png |
| 2026-12-15 | #339 시나리오 4: 색 외 구분, 대비, 44px, 390px 가로 스크롤 | dd80906 | 준호 | 상태 칩 모두 도형+글자(✓ ▲ ─ ◆). 대비 4.5:1 미달 0건(라이트·다크, 두 폭). 390px 해지 카드(Iruda): 문서 폭 426px로 가로 스크롤 발생, ⑤ 등 단계 행의 "Mark done…" 버튼이 오른쪽 밖(r=426)으로 밀리고 본문이 한 글자 폭에 가깝게 좁아져 ⑤ 안내가 매우 긴 세로 줄이 됨(라이트·다크 동일). 연결 화면 390px은 가로 스크롤 없음. 터치 영역: 데스크톱 Copy·Check connection·Mark done… 등 26~38px, 390px 연결 화면의 접힌 항목 제목 39px·선택 역할 체크박스 22px(행 전체가 눌리는지 미확인), 해지 카드 390px 버튼은 44px 이상 | P1 (390px 해지 체크리스트 가로 스크롤·본문 폭 붕괴) · P2 (데스크톱 버튼 높이 26~38px, 접힌 제목 39px) | docs/qa/shots/2026-12-15/junho-339/05-iruda-offboarding-390-light.png, docs/qa/shots/2026-12-15/junho-339/05-iruda-offboarding-390-dark.png, docs/qa/shots/2026-12-15/junho-339/06-iruda-step5-dialog-390-light.png |
| 2026-12-15 | #339 시나리오 5: 비ADMIN 노출(operator, viewer) | dd80906 | 준호 | 연결 화면은 "Onboarding needs the Admin role" 안내만, 계정 번호·Bus allow list·acct-·account_id 입력값·Mark done 0건. 고객 상세에도 Connection 카드 없음, 해지 고객에는 체크리스트 자체가 없음. 390px 가로 스크롤 없음 | 통과 | docs/qa/shots/2026-12-15/junho-339/08-nonadmin-operator-onboarding-1440-light.png, docs/qa/shots/2026-12-15/junho-339/08-nonadmin-viewer-iruda-1440-light.png, docs/qa/shots/2026-12-15/junho-339/08-nonadmin-operator-iruda-390-light.png |
| 2026-12-15 | #339 재검증 R2: 지난 P1·P2 해소 확인 (390px 해지 체크리스트, ④ DONE일 때 ⑤ 안내, 계정 0개/있음 문장, Check connection 직후 NONE 문구) | ee4916b | 준호 | 해지 5개 고객(iruda·kumho·saebyeok·pureun) 상세 390px 라이트·다크: 가로 스크롤 0건(전체 40개 캡처), 단계 행이 세로로 쌓여 본문 폭 정상, Mark done… 버튼 44px 이상(이전 P1 해소). iruda ④ DONE 상태에서 ⑤ 안내가 "계정 번호 123456789601, 123456789602 … account_id와 confirm에 같은 번호, reference에 off_iruda, central-bus 승인자 승인, describe-event-bus 확인 후 Mark done"로 바뀌어 모순 사라짐(P2 해소). 계정 0개 문장은 모의에 없어 미확인(계정 있음 문장은 확인). NONE: 생성+Check connection 직후 "The Reader check passed, but the automatic add has not been recorded yet. Look again in a minute or two ... tell the hub / platform team"로 바뀜(P2 해소). 단 같은 문단에 수동 허용 고지가 중복 반복됨 | 통과 (이전 P1 1·P2 3 해소, 잔여 P2: NONE 직후 문단의 수동 고지 문장 중복) | docs/qa/shots/2026-12-15/junho-339-r2/10-detail-iruda-390-light.png, docs/qa/shots/2026-12-15/junho-339-r2/10-detail-pureun-390-dark.png, docs/qa/shots/2026-12-15/junho-339-r2/14-none-after-check-1440-light.png |
| 2026-12-15 | #339 R2: 지난 미확인 상태 (ADD_FAILED, 스택 갱신 필요, ④ 확인 창·Overdue, ⑤ 대기·실패) | ee4916b | 준호 | namu: ▲/● ADD FAILED + "Customer stack update needed ... GO-LIVE 7-3, 그 전에는 비상 수동 add", code ASSUME_ROLE_FAILED 표기. onnuri: PUT_FAILED는 "중앙 쪽 문제, hub/플랫폼 팀에 알리고 급하면 수동 add"로 구분됨. kumho: ④ "Overdue · 105 days since offboarding started"(▲+글자), ④ 확인 창 "Disables all accounts ... cannot be undone from the console" 경고. kumho·saebyeok ⑤ 대기: "normal waiting state ... Do not Mark done now", auto 0/1·1/2 표시, saebyeok는 "Step 4 is done, so wait for the next sweep". pureun ⑤ 실패: 12자리 123456789607만 표시(내부 id acc_pureun_b는 detail 원문 줄에만), 수동 remove 안내에 account_id와 confirm 같은 12자리, reference off_pureun, central-bus 환경 승인자 승인, describe-event-bus 확인 포함. 미확인: REMOVE_PENDING·REMOVED 배지는 계정 행 형태로 고객 화면에 나오지 않아 직접 못 봄(해지 고객 화면에 계정 목록 없음). 고객 상세 카드의 namu ADD FAILED는 "스택 없음/옛 템플릿/ExternalId 다름" 3가지 나열이고 "update needed" 분류는 연결 화면에서만 나옴 | 통과 (P0·P1 없음, P2: 고객 상세 카드와 연결 화면의 namu 안내 수준 차이, REMOVE_PENDING·REMOVED 미확인) | docs/qa/shots/2026-12-15/junho-339-r2/11-wizard-namu-1440-light.png, docs/qa/shots/2026-12-15/junho-339-r2/11-wizard-onnuri-1440-light.png, docs/qa/shots/2026-12-15/junho-339-r2/12-kumho-step4-dialog-1440-light.png, docs/qa/shots/2026-12-15/junho-339-r2/10-detail-kumho-1440-light.png, docs/qa/shots/2026-12-15/junho-339-r2/10-detail-saebyeok-1440-light.png, docs/qa/shots/2026-12-15/junho-339-r2/10-detail-pureun-1440-light.png |
| 2026-12-15 | #339 R2: 접근성·비ADMIN 재점검 | ee4916b | 준호 | 대비 4.5:1 미달 0건, 가로 스크롤 0건(1440·390, 라이트·다크 40개 캡처). 데스크톱 Mark done… 26px·Copy/Check connection 38px, 390px 연결 화면의 접힌 제목 39px·체크박스 22px는 그대로(P2 이월). 비ADMIN(operator·viewer): kumho·pureun·namu 상세와 연결 화면에 12자리 계정, 허용 목록 상태, BUS_REMOVE_FAILED, acc_/off_ id, Overdue, Mark done 모두 0건 | 통과 (P2 이월: 터치 영역) | docs/qa/shots/2026-12-15/junho-339-r2/15-nonadmin-operator-pureun-1440-light.png, docs/qa/shots/2026-12-15/junho-339-r2/15-nonadmin-viewer-pureun-1440-light.png, docs/qa/shots/2026-12-15/junho-339-r2/10-detail-iruda-1440-light.png |
| 2026-12-15 | #355 (PR #358) 시나리오 1: 고객 상세 Connection 카드 스택 갱신 필요 (namu) | 05a30d5 | 준호 | namu ACTIVE: ● ADD FAILED 옆 "▲ Customer stack update needed" 강조 블록(도형+글자), 고객이 스택을 한 번 갱신(GO-LIVE 7-3), 그 전엔 비상 수동 add, 수동 add 후에도 보일 수 있음, describe-event-bus로 acct-<12자리> 확인까지 한 블록에 있음. 연결 화면과 안내 수준 일치(지난 P2 해소). 사소: 제목 문장과 본문 첫 문장이 같은 말을 반복 | 통과 (지난 P2 "상세 카드/연결 화면 안내 수준 차이" 해소) | docs/qa/shots/2026-12-15/junho-355/10-detail-namu-1440-light.png, docs/qa/shots/2026-12-15/junho-355/10-detail-namu-390-dark.png, docs/qa/shots/2026-12-15/junho-355/11-wizard-namu-390-dark.png |
| 2026-12-15 | #355 시나리오 2: Check connection 직후 NONE 문단 | 05a30d5 | 준호 | 신규 고객+계정 저장+Check connection 직후(1440·390, 라이트·다크 4벌): "Reader check passed, ... Look again in a minute or two", 수동 허용 고지("added by hand ... can still show this") 1회, describe-event-bus 확인 문장 1회, 마지막에 "tell the hub / platform team". 지난 중복 해소. 잔여 사소: 바로 위 원인 나열에 "Reader check failed so no add was tried"가 그대로 있어 직후 상태와 약간 어긋남 | 통과 (지난 P2 "수동 고지 중복" 해소) | docs/qa/shots/2026-12-15/junho-355/14-none-after-check-1440-light.png, docs/qa/shots/2026-12-15/junho-355/14-none-after-check-390-dark.png |
| 2026-12-15 | #355 시나리오 3: 터치 영역 44px | 05a30d5 | 준호 | 1440: Mark done… 93x44, Copy 57x44, Check connection 135x44. 390: 접힌 Emergency 제목 304x44, Check connection 324x44. 선택 역할 행은 행 전체가 라벨(1086x65~106 / 324x104~262)이고 위·아래·오른쪽 끝을 눌러도 토글(AlarmWriter·TagWriter 확인), Remediator는 행을 눌러도 켜기 확인 창("Turn on Remediator for ...")이 뜸. 체크박스 자체는 22px이나 행이 대신함 | 통과 (지난 P2 터치 영역 해소) | docs/qa/shots/2026-12-15/junho-355/11-wizard-namu-1440-light.png, docs/qa/shots/2026-12-15/junho-355/11-wizard-namu-390-light.png, docs/qa/shots/2026-12-15/junho-355/10-detail-iruda-1440-light.png |
| 2026-12-15 | #355 시나리오 4: 지난 미확인 상태 (taeyang 계정 배지, uri 계정 0개 ⑤) | 05a30d5 | 준호 | taeyang: 계정 3개에 "— REMOVED FROM ALLOW LIST", "▲ REMOVAL PENDING", "✓ ON THE BUS ALLOW LIST" 도형+글자로 구분되어 보임(1440·390, 라이트·다크). uri(TERMINATED): ⑤ "The console lists no AWS account for this customer, so there is nothing to remove by hand. Run describe-event-bus and check that no acct- statement is left ... Only then press Mark done" 계정 0개에 맞음. 새 P2: taeyang_a·b 행 위쪽 칩이 "▲ NOT CHECKED YET"인데 아래에 Last checked/Last event 시각이 있고 REMOVED/PENDING이라 모순처럼 읽힘. uri ⑤ 문구는 "central function not set, 0 accounts, or first sweep" 세 가지를 나열해 0개 확정인데도 다소 장황 | 통과 (지난 미확인 2건 해소, 신규 P2 1건) | docs/qa/shots/2026-12-15/junho-355/10-detail-taeyang-1440-light.png, docs/qa/shots/2026-12-15/junho-355/10-detail-taeyang-390-dark.png, docs/qa/shots/2026-12-15/junho-355/10-detail-uri-1440-light.png, docs/qa/shots/2026-12-15/junho-355/10-detail-uri-390-light.png |
| 2026-12-15 | #355 시나리오 5: 대비·가로 스크롤·비ADMIN | 05a30d5 | 준호 | 캡처 32개(namu·taeyang·uri·kumho·iruda 상세, 연결 화면, 신규 고객, NONE 직후; 1440·390 라이트·다크): 대비 4.5:1 미달 0건, 가로 스크롤 0건. 비ADMIN(operator·viewer, 1440·390): namu·taeyang·uri·kumho 상세와 연결 화면에 12자리 계정, allow list/ADD FAILED/REMOVED 상태, 스택 갱신 문구, Mark done 모두 0건, 가로 스크롤 없음 | 통과 | docs/qa/shots/2026-12-15/junho-355/15-nonadmin-operator-taeyang-1440-light.png, docs/qa/shots/2026-12-15/junho-355/15-nonadmin-viewer-uri-390-light.png |
| 2026-12-15 | #355 (PR #358) R2: 펼침 표시, 상세 카드 노트, NONE 원인 나열, 접근성·비ADMIN | bfa94c6 | 준호 | (1) 접힌 Emergency 제목에 닫힘 ▸·열림 ▾ 표시(1440·390, 라이트·다크 4벌 모두), 높이 44px 유지(1066x44 / 304x44). 표시는 작고 흐린 편이나 보임. (2) namu 상세 카드: 제목 "Customer stack update needed" 아래 본문이 "The customer updates the stack once ..."로 시작해 반복 없음. (3) Check connection 직후 NONE 원인 나열이 "central function not set, or the add was put off" 둘뿐으로 "Reader check failed" 없음, 수동 고지·describe-event-bus 문장 각 1회 유지(4벌). (4) 캡처 32개 대비 4.5:1 미달 0건, 가로 스크롤 0건, 비ADMIN(operator·viewer, 1440·390) 12자리 계정·허용 목록 상태·스택 갱신 문구·Mark done 0건. taeyang 칩 불일치는 #359로 이관해 제외 | 통과 | docs/qa/shots/2026-12-15/junho-355-r2/01-emergency-closed-390-dark.png, docs/qa/shots/2026-12-15/junho-355-r2/02-emergency-open-1440-light.png, docs/qa/shots/2026-12-15/junho-355-r2/10-detail-namu-1440-light.png, docs/qa/shots/2026-12-15/junho-355-r2/14-none-after-check-390-dark.png |
| 2026-12-16 | #359 시나리오 4: 비활성 계정 Disabled 칩 (taeyang a·b·c) | 656b993 | 준호 | taeyang 상세 Connection 카드: a·b는 '— DISABLED' 칩(도형+글자)과 'Last checked before disabling: 2026-11-09 ...', c는 '✓ CONNECTED'와 'Last checked ...' 기존 그대로. 허용 목록 배지(a '— REMOVED FROM ALLOW LIST', b '▲ REMOVAL PENDING', c '✓ ON THE BUS ALLOW LIST')와 칩이 서로 맞음(지난 P2 해소). 연결 화면(계정 선택 a·b·c)도 같은 문구. 잔여 P2: 연결 화면 칩 자리는 도형 없는 평문 'Disabled.'(카드와 달리 ─ 없음), 키트·'What you do next'가 비활성 계정에도 그대로 나옴 | 통과 (지난 P2 해소, 신규 P2 2건) | docs/qa/shots/2026-12-16/junho-359/10-detail-taeyang-1440-light.png, docs/qa/shots/2026-12-16/junho-359/10-detail-taeyang-390-dark.png, docs/qa/shots/2026-12-16/junho-359/21-conn-select-b-1440-light.png |
| 2026-12-16 | #359 시나리오 4: 해지 고객 계정 표시 (iruda·pureun·saebyeok) | 656b993 | 준호 | 해지 고객 상세에는 Connection 카드 없음(명세대로), 연결 화면에서 3곳 모두 'Disabled.' + 'Last checked before disabling'. 체크리스트 ④ DONE과 맞음. iruda_a는 허용 목록 'ON THE BUS ALLOW LIST'(제거 전 sweep 대기)인데 Disabled와 나란히 나와 ⑤ 안내(auto/대기)를 안 읽으면 약간 어긋나 보임. 해지 고객 연결 화면에 새 스택 만들라는 키트·ExternalId가 그대로 나옴(기존 동작) | 통과 (P2 1건) | docs/qa/shots/2026-12-16/junho-359/11-conn-iruda-1440-light.png, docs/qa/shots/2026-12-16/junho-359/11-conn-pureun-1440-light.png, docs/qa/shots/2026-12-16/junho-359/11-conn-saebyeok-390-dark.png |
| 2026-12-16 | #359 시나리오 4: 비활성 계정 Check connection | 656b993 | 준호 | a·b에서 버튼은 활성, 누르면 빨간 띠 'This account is disabled, so its connection cannot be checked.'(이해 가능, 칩·시각 그대로). 단 바로 아래 역할 표가 'Reader ✓ OK · Nothing to do / EventForwarder ✓ OK'로 남아 확인 불가 문구와 모순(옛 값). c는 정상 Connected, Last checked 갱신. 버튼을 비활성/설명 병기하지 않아 눌러야 알게 됨 | P2 (역할 표가 비활성인데 OK 표시) | docs/qa/shots/2026-12-16/junho-359/22-check-b-1440-light.png, docs/qa/shots/2026-12-16/junho-359/20-check-0-1440-light.png, docs/qa/shots/2026-12-16/junho-359/20-check-0-390-dark.png |
| 2026-12-16 | #359 시나리오 5: 대비·가로 스크롤·비ADMIN | 656b993 | 준호 | 캡처 40여 장(taeyang·iruda·pureun·saebyeok·namu 상세·연결 화면; 1440·390 라이트·다크): 대비 4.5:1 미달 0건, 가로 스크롤 0건. ─ 도형+글자로 색 외 구분됨. 비ADMIN(operator·viewer, 1440·390): taeyang 상세·연결 화면, iruda 상세에 12자리 계정, Disabled/before disabling/허용 목록 상태 0건 | 통과 | docs/qa/shots/2026-12-16/junho-359/30-nonadmin-operator-390-light.png, docs/qa/shots/2026-12-16/junho-359/30-nonadmin-viewer-1440-light.png |
| 2026-12-17 | #362 (PR #372) 범위 좁은 ADMIN(admin-narrow) /customers·/people | ce8877e | 준호 | (캡처는 로컬, `docs/qa/shots/`는 .gitignore로 저장소 밖) /customers: "New customer" 0개, 이유 문구 1회(13px, "Accounts limited to some customers cannot change MSP-wide settings. Ask an admin with access to all customers."). /people: "Add staff member" 비활성 + 같은 문구 14px. 1440·390 라이트·다크 4벌, 가로 스크롤 0 | 통과 | docs/qa/shots/2026-12-17/junho-362/admin-narrow-customers-1440-light.png, docs/qa/shots/2026-12-17/junho-362/admin-narrow-people-1440-light.png, docs/qa/shots/2026-12-17/junho-362/admin-narrow-people-390-dark.png |
| 2026-12-17 | #362 (PR #372) admin-narrow /call-order/templates | ce8877e | 준호 | 목록·"Data desk" 상세 모두 "New template"·"Edit template" 0개, 이유 문구 + "You can read every template."(13px). 4벌, 가로 스크롤 0 | 통과 | docs/qa/shots/2026-12-17/junho-362/admin-narrow-1440-light-templates-open.png, docs/qa/shots/2026-12-17/junho-362/admin-narrow-390-dark-tpl-open.png |
| 2026-12-17 | #362 (PR #372) admin-narrow /call-order?customer=namu Responders 카드 | ce8877e | 준호 | "Change template…" 비활성 + 바로 아래 이유 문구(13px). 고객 단위 "Edit responders"·"Edit call order"는 활성. 4벌, 가로 스크롤 0 | 통과 | docs/qa/shots/2026-12-17/junho-362/admin-narrow-1440-light-co-open.png, docs/qa/shots/2026-12-17/junho-362/admin-narrow-390-dark-co-open.png |
| 2026-12-17 | #362 (PR #372) admin-narrow /settings/integrations·/settings/users | ce8877e | 준호 | 두 화면 모두 이유 문구 1회(13px). ADMIN 화면의 "Only admins with access to all customers see this page."와 문장이 다름(P2). 4벌, 가로 스크롤 0 | 통과(P2 1건) | docs/qa/shots/2026-12-17/junho-362/admin-narrow-integrations-1440-light.png, docs/qa/shots/2026-12-17/junho-362/admin-narrow-users-390-dark.png |
| 2026-12-17 | #362 (PR #372) 대조군 admin·operator·viewer | ce8877e | 준호 | admin: New customer·New template·Edit template·Change template…·Add staff member·Edit…(8명) 모두 활성, 이유 문구 0건. operator·viewer: 기존 "Read only… needs the Admin role" 문구 유지, 새 narrow 문구 없음 | 통과 | docs/qa/shots/2026-12-17/junho-362/admin-customers-1440-light.png, docs/qa/shots/2026-12-17/junho-362/admin-1440-light-co-open.png, docs/qa/shots/2026-12-17/junho-362/operator-1440-light-co-open.png, docs/qa/shots/2026-12-17/junho-362/viewer-390-dark-co-open.png |
| 2026-12-17 | #367 (PR #374) 비활성 계정 연결 화면: Check 칩·버튼 | f4ca908 | 준호 | iruda 연결 화면(`/customers/iruda/onboarding?step=connection`): Check 영역 '– DISABLED' 칩(대비 5.16 라이트·5.17 다크). Check connection 버튼 disabled, 옆 'Not available: this account is disabled.', aria-describedby="check-status check-why"(이유 대비 17.4·14.64) | 통과 | (로컬 캡처, `docs/qa/shots/`는 .gitignore로 저장소 밖) docs/qa/shots/2026-12-17/junho-367/iruda-d.png. 0d65671에서 카드 문구 "(its customer was terminated)"만 빠짐, 그 외 동일 |
| 2026-12-17 | #367 (PR #374) 키트·ExternalId·안내 숨김, 허용 목록 설명 | f4ca908 | 준호 | 키트·ExternalId·What you do next·Optional roles 없음(키트 testid 0개), 'Disabled account: no connection work' 카드. 'ON THE BUS ALLOW LIST' 아래 'Removal pending after step 4: the engine removes it on its next sweep.' 손댈 일이 없다는 뜻이 읽힘 | 통과 | docs/qa/shots/2026-12-17/junho-367/iruda-d.png, iruda-m.png |
| 2026-12-17 | #367 (PR #374) 대조군·390·다크·글자 크기 | f4ca908 | 준호 | 활성 kumho: 키트·ExternalId·Check 버튼 활성, 비활성 문구 없음(기존 그대로). 390px scrollWidth=clientWidth=390(4벌), 다크 대비 통과. 11px는 기존 카드 제목·내비 라벨(디자인 토큰, 이 PR 밖, P2) | 통과(P2 1건 기존) | docs/qa/shots/2026-12-17/junho-367/kumho-d.png, iruda-mdark.png |
| 2026-12-17 | #373 (PR #385) admin-narrow /call-order/rotations·/people | 7a36a78 | 준호 | 좁은 ADMIN(`?as=admin-narrow`): Rotations에 New shared rotation·Edit members & order·Delete 0개, 이유 문구 "Accounts limited to some customers cannot change MSP-wide settings. Ask an admin with access to all customers. You can read every rotation." 1회. People에 Mark e-mail verified 0개, 같은 계열 문구 1회, Add staff member는 aria-disabled(이유 문구 연결). 390·1440 라이트·다크 8벌 scrollWidth=clientWidth. AddStaff 거절(FORBIDDEN/NOT_FOUND)의 MSP_WIDE_FORBIDDEN 문구는 버튼이 꺼져 있어 화면에서 못 냄(단위 테스트 몫) | 통과 | (로컬 캡처, `docs/qa/shots/`는 .gitignore로 저장소 밖) docs/qa/shots/2026-12-17/junho-373/admin-narrow-rot-1440-light.png, admin-narrow-people-390-dark.png |
| 2026-12-17 | #373 (PR #385) 대조군 admin·operator·viewer | 7a36a78 | 준호 | admin(mspWide): Rotations 세 버튼 각 1개 활성, People Mark e-mail verified 활성, narrow 문구 0건. operator·viewer: 세 버튼·Mark verified 0개, 기존 "Changing a rotation needs the Admin role…" 유지, narrow 문구 0건. 390·1440 라이트·다크 가로 스크롤 0 | 통과 | (로컬 캡처, `docs/qa/shots/`는 .gitignore로 저장소 밖) docs/qa/shots/2026-12-17/junho-373/admin-rot-1440-light.png, operator-rot-390-dark.png, viewer-people-390-light.png |
| 2026-12-17 | #393 (PR #402) admin-narrow /call-order/rotations 다음 근무·대체 요청 | d2e6e3e | 준호 | 좁은 ADMIN(`?as=admin-narrow`): NextShifts 8행 모두 Cover or swap·Swap with me가 보이되 aria-disabled=true(실제 disabled 아님, 점선 테두리), 전부 aria-describedby로 이유 문구 연결. 남에게 온 요청(Haeun→Minjae)의 Accept·Decline도 aria-disabled+이유 연결. 포커스 가능(2px 파란 외곽선), 클릭해도 대화상자 0. 비활성 글자 대비 라이트 8.11·다크 9.59. 이유 문구 "Accounts limited to some customers cannot change MSP-wide settings. …"가 화면에 10회 반복(탭 줄 1 + 요청 카드 1 + 근무 행마다 8). 390px에서는 행마다 3줄을 차지해 목록이 길어짐 | P2(이유 문구 행마다 반복) | (로컬 캡처, `docs/qa/shots/`는 .gitignore로 저장소 밖) docs/qa/shots/2026-12-17/junho-393/admin-narrow-rot-1440-light.png, admin-narrow-rot-390-dark.png, focus-disabled.png |
| 2026-12-17 | #393 (PR #402) 대조군 admin·operator·viewer, 콜오더 Edit, 390·1440 라이트·다크 | d2e6e3e | 준호 | admin(usr-haeun): Edit members & order 1, Accept·Decline 활성, Cover or swap 8·Swap with me 5(본인 근무 제외) 모두 활성, 이유 문구 0회. operator(Minjae, 본인에게 온 요청): Accept·Decline 활성, 이유 문구 0회. viewer: Swap with me만 aria-disabled(이유 연결), narrow 문구 0회. 콜오더 단계 편집(`/c/daon/call-order`의 Edit responders/Edit call order): admin-narrow 활성(라이트·다크), admin 활성, operator·viewer disabled. 4역할×390·1440×라이트·다크 /call-order/rotations·/call-order scrollWidth=clientWidth(390 및 1440) | 통과 | (로컬 캡처, `docs/qa/shots/`는 .gitignore로 저장소 밖) docs/qa/shots/2026-12-17/junho-393/admin-narrow-coedit-1440-light.png, operator-rot-390-light.png, viewer-rot-1440-dark.png |
| 2026-12-17 | #393 (PR #402) 재검증: 좁은 ADMIN 이유 문구 1회화 + 대조군(admin·operator·viewer), 390·1440 라이트·다크 | 09f6bfe | 준호 | admin-narrow /call-order/rotations: 이유 문구 화면 전체 2회(탭 줄 1 + 목록 위 `rot-narrowed-why` 1), 행·배너 안 0회(이전 10회). Cover or swap 8·Swap with me 8·Accept 1·Decline 1 모두 aria-disabled=true이고 aria-describedby가 `rot-narrowed-why`를 가리킴(다른 사유 0). 390px scrollWidth=clientWidth, 페이지 높이 3835→3325px로 감소. 라이트·다크 동일. 대조군: admin·operator는 이유 문구 0회·버튼 활성(admin Cover 8·Swap 5, operator Swap 7·Cover 1), viewer는 Swap with me 8개 aria-disabled에 행별 "Asking for a cover or swap needs the Operator role" 유지·narrow 문구 0회. 4역할×390·1440×라이트·다크 가로 스크롤 0 | 통과 (직전 P2 해소) | (로컬 캡처, `docs/qa/shots/`는 .gitignore로 저장소 밖) docs/qa/shots/2026-12-17/junho-393/v2-admin-narrow-rot-1440-dark.png, v2-admin-narrow-rot-390-light.png, v2-viewer-rot-1440-light.png |
| 2026-12-17 | #388 (PR #390) 마법사 5단계 People: "Role in Call order" 라디오, 키보드만 | 7dc9490 | 준호 | /auth/dev-login?as=admin(아바타 "HK", 화면에서 usr-haeun 여부는 확인 불가). /customers/new에서 고객 생성 후 `?step=people` 직접 이동. 전화 칸에서 Tab 1회 → 기본 Notify only 포커스, ArrowUp → Pageable, Tab → "Add person" Enter. 둘째는 Tab 2회 + ArrowDown으로 Notify only. 확인 문구(aria-live): "Kim Pager added to <고객> as Pageable, and listed in Call order. Their e-mail and number are stored and shown masked." / "...as Notify only...". 라디오 행 높이 1440=65px, 390=84px(모두 44 이상), 4벌 가로 스크롤 0 | 통과(P1 2건, P2 2건) | docs/qa/shots/2026-12-17-388/people-form-1440-light.png, docs/qa/shots/2026-12-17-388/people-pageable-filled-1440-dark.png, docs/qa/shots/2026-12-17-388/people-after-notify-390-dark.png |
| 2026-12-17 | #388 (PR #390) 마법사 People: 추가 후 기본값·포커스 | 7dc9490 | 준호 | P1: 첫 사람을 Pageable로 추가하면 폼의 역할이 Pageable로 남는다(기본값 Notify only로 돌아오지 않음). 둘째를 그냥 추가하면 Pageable로 저장됨(처음 실행에서 재현, 목록 pill PAGEABLE). 확인 문구가 역할을 말해서 알아챌 수는 있음. P1: 추가(Enter) 후 포커스가 BODY(문서 맨 앞)로 초기화 → 키보드 사용자는 다음 사람을 넣으려면 Tab을 수십 번 | P1 2건 | docs/qa/shots/2026-12-17-388/people-after-pageable-1440-light.png, docs/qa/shots/2026-12-17-388/people-after-notify-390-light.png |
| 2026-12-17 | #388 (PR #390) 마법사 People: Send E-mail link, Mark as verified by hand | 7dc9490 | 준호 | "Send E-mail link" → "LINK SENT · expires 2026-12-18 13:39 KST"와 "Link sent to Kim Pager by E-mail." 표시, 버튼은 "Send E-mail link again"으로 바뀜. "Mark as verified by hand…" → "How did you check the E-mail of Kim Pager?" 확인 폼(Mark E-mail ... as verified / Cancel) 열림(확정까지는 누르지 않음). 4벌 모두 동일 | 통과 | docs/qa/shots/2026-12-17-388/people-send-link-1440-light.png, docs/qa/shots/2026-12-17-388/people-mark-dialog-390-dark.png |
| 2026-12-17 | #388 (PR #390) /c/<slug>/call-order Responders 카드 개수·pill | 7dc9490 | 준호 | 1440·390 라이트·다크 4벌 모두 "<고객> PEOPLE (2)", Kim Pager = PAGEABLE pill, Lee Notify = NOTIFY ONLY pill, 둘 다 "Added just now". 카드 문구 "this 1 person: ... the Pageable people of <고객>" 은 Pageable 1명과 일치. 같은 패널 위쪽은 "Paged (0) · Also notified (1): Lee Notify"(Kim은 미검증이라 Paged 0). P2: 아직 링크를 보낸 적 없는 고객(qa-wizard-two)도 칩이 "Email · SMS · Call · link sent"로 보임(mock 값인지 이 PR 변경인지 화면만으로 구분 불가). 가로 스크롤 0 | 통과(P2 1건) | docs/qa/shots/2026-12-17-388/call-order-responders-1440-light.png, docs/qa/shots/2026-12-17-388/call-order-responders-1440-dark.png, docs/qa/shots/2026-12-17-388/call-order-390-light.png, docs/qa/shots/2026-12-17-388/call-order-390-dark.png |
| 2026-12-17 | #388 (PR #390) 처음 쓰는 MSP 관리자: Pageable vs Notify only가 이해되는가 | 7dc9490 | 준호 | "Pageable (calls, SMS): Can be called and sent SMS. Can be named in a Call order step." / "Notify only: Gets status e-mail for incidents in their scope. Never called." Notify only는 한 문장에 뜻이 선다. Pageable은 "named in a Call order step"가 아직 보지 않은 화면(Call order)을 전제하고, 검증 전에는 실제로 호출되지 않는다는 점은 위 소개 문장("Verify a channel before anyone is paged")에만 있음. 확인 문구 "listed in Call order"는 Pageable 미검증이어도 같아서 Paged (0)과 어긋나 보일 수 있음 | 통과(P2 2건) | docs/qa/shots/2026-12-17-388/people-form-1440-light.png, docs/qa/shots/2026-12-17-388/people-form-390-light.png |
| 2026-12-17 | #388 (PR #390) Incidents 타일 Resolved·Muted 부문구(mock, meta 있음) | 7dc9490 | 하은 | operator(as=operator). RESOLVED · 24H 17 "9 auto · 8 manual", MUTED 5 "2 maintenance windows", OPEN 4 "3 triggered · 1 escalated · 1 SEV-1 · oldest 26m · next step 03:17", ACKNOWLEDGED 3 "median ack 1m 10s". 1440 라이트·다크 모두 표시. "—" 경로(meta 없음)는 mock이 항상 meta를 보내 화면 검증 불가, 단위 테스트로만 확인됨. P2: 390에서는 Open 외 타일 부문구가 보이지 않음(이 PR 이전부터인지 화면만으로 구분 불가). 가로 스크롤 0 | 통과(P2 1건) | docs/qa/shots/2026-12-17-388/incidents-tiles-operator-1440-light.png, docs/qa/shots/2026-12-17-388/incidents-tiles-operator-1440-dark.png, docs/qa/shots/2026-12-17-388/incidents-tiles-operator-390-light.png |
| 2026-12-17 | #388 (PR #390) 라운드2 People 단계: 키보드로 Pageable 추가 후 라디오·포커스 | 434fe04 | 준호 | 1440·390 모두: ArrowUp으로 Pageable 선택 → Tab → Enter 후 라디오가 "Notify only"로 복귀, document.activeElement = Name 입력(id ct-name). 이전 P1 2건 해소 | 통과 | docs/qa/shots/2026-12-17-388/r2-pageable-filled-1440-light.png, r2-after-pageable-1440-light.png, r2-after-pageable-390-light.png |
| 2026-12-17 | #388 (PR #390) 라운드2 두 번째 사람(라디오 변경 없음)·확인 문구 | 434fe04 | 준호 | 라디오 건드리지 않고 Lee Notify 추가 → 확인 "added … as Notify only, and listed in Call order." 목록(People of …)에 NOTIFY ONLY 칩으로 저장, 연락처 e-mail만. Pageable 확인 문구 "…listed in Call order; paged once a channel is verified. Their e-mail and number are stored and shown masked." 표시(P2 해소). 가로 스크롤 0(1440·390). 두 번째 추가 후 포커스도 Name | 통과 | docs/qa/shots/2026-12-17-388/r2-after-second-1440-light.png, r2-list-1440-light.png, r2-after-second-390-light.png, r2-list-390-light.png |
| 2026-12-17 | #398 People: Find in Slack…(NOT_SET·EMAIL VERIFIED 행에만), 확인 대화상자, LINKED 토스트·갱신, EMAIL_LOOKUP 표시 (mock) | a1db25f | 준호(MSP 전체 ADMIN) | 버튼 1개(Eunji Kwon만) 110x44px; 키보드 Enter로 열림, 초기 포커스 Cancel, Tab이 대화상자 안에서 순환, Esc로 닫고 포커스가 버튼으로 복귀; 확인 후 "Working…" → 대화상자 닫힘 → 토스트 "Slack of Eunji Kwon is linked and verified (found by e-mail). Recorded in the audit log." → 행에 "✓ Slack found by e-mail", 버튼 사라짐; 1440·390 x 라이트·다크 가로 스크롤 0 | 통과 | `docs/qa/shots/2026-12-17-398/s1-*.png` (로컬 캡처, `docs/qa/shots/`는 .gitignore로 저장소 밖) |
| 2026-12-17 | #398 People: NOT_LINKED는 대화상자에 이유 문구가 열린 채 (mock 응답을 Playwright route로 가로채 이유 코드 주입: users_not_found, missing_scope, not_configured, not_eligible, already_linked, rate_limited, slack_error, dm_failed, timeout, 규격 밖 코드, HTTP 429) | a1db25f | 준호(MSP 전체 ADMIN) | 11개 모두 대화상자 유지, role=alert, 문구가 명세 표와 일치("Nothing was changed" / timeout은 DM 1통이 갔을 수 있다고 안내); 다시 누를 수 있게 확인 단추 재활성; 1440·390 x 라이트·다크 가로 스크롤 0. 한계: 서버 액션 응답을 가로챈 값이라 mock 자체는 not_eligible만 낸다 | 통과 (P2 2건: 아래) | `docs/qa/shots/2026-12-17-398/s1-notlinked-*.png` (로컬 캡처, `docs/qa/shots/`는 .gitignore로 저장소 밖) |
| 2026-12-17 | #398 People: 오래된 화면에서 NOT_LINKED(not_eligible) | a1db25f | 준호 | 다른 탭에서 먼저 같은 사람을 연결한 뒤 오래된 탭에서 확인 → 응답과 함께 목록이 다시 읽혀 행이 바뀌면 대화상자가 약 100ms 만에 사라지고 이유 문구를 읽을 수 없음(토스트도 없음) | P2 | `docs/qa/shots/2026-12-17-398/s1-notlinked-working.png` (로컬 캡처, `docs/qa/shots/`는 .gitignore로 저장소 밖) |
| 2026-12-17 | #398 People: 실패 뒤 키보드 포커스 | a1db25f | 준호 | 확인 단추가 "Working…"으로 비활성이던 동안 포커스를 잃어, 실패 문구가 뜬 뒤 document.activeElement가 BODY(대화상자 안에 없음). Esc·Tab으로 복구되지만 Tab 첫 이동이 어디로 갈지 불확실 | P2 | `docs/qa/shots/2026-12-17-398/s1-notlinked-*.png` (로컬 캡처, `docs/qa/shots/`는 .gitignore로 저장소 밖) |
| 2026-12-17 | #398 People: 좁혀진 ADMIN·OPERATOR·VIEWER | a1db25f | 하은(OPERATOR)·민재(VIEWER)·좁혀진 ADMIN(Nara Scoped) | 세 계정 모두 pp-slack-find-btn 0개(1440 라이트·390 다크); 좁혀진 ADMIN에게 "Accounts limited to some customers cannot change MSP-wide settings. Ask an admin with access to all customers."가 Add staff member 아래에 보임(버튼 대신 이유 문구 충족); 가로 스크롤 0 | 통과 (P2: 아래) | `docs/qa/shots/2026-12-17-398/s2-*.png` (로컬 캡처, `docs/qa/shots/`는 .gitignore로 저장소 밖) |
| 2026-12-17 | #398 Settings › Users: staff-contact 생성 시 Slack DM 1통 안내 | a1db25f | 준호(ADMIN) | 이메일이 Google로 확인된 로그인(Dana Choi, Enable 후 Create and link)에서 "Because the e-mail is verified, one Slack DM may be sent to them to link their Slack by itself (this can take a few seconds)." 표시. 이메일 미확인(Robin Operator)이면 DM 문구 없이 "Mark e-mail verified…" 안내만(명세대로). 1440 라이트·390 다크 가로 스크롤 0, 문구 읽힘 | 통과 | `docs/qa/shots/2026-12-17-398/s3-*.png` (로컬 캡처, `docs/qa/shots/`는 .gitignore로 저장소 밖) |
| 2026-12-17 | #398 화면 전반 자동 점검 | a1db25f | 전체 | 가로 스크롤 전 조합 0; 모바일 확인·취소 단추 316x44; 데스크톱 확인·취소 단추 높이 30px(44px 미만, 마우스 사용 기준); People 표 1440에서 Kind 열이 좁아 "Staff"가 "Staf/f"로 줄바꿈(#398 이전부터 있던 것으로 보이나 베이스 미대조); 대비는 육안만(캡처에서 이상 없음), 자동 4.5:1 측정은 하지 않음 | P2 | `docs/qa/shots/2026-12-17-398/` (로컬 캡처, `docs/qa/shots/`는 .gitignore로 저장소 밖) |
