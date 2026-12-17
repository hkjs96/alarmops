# Customer onboarding wizard

| 항목 | 내용 |
|---|---|
| 경로 | `/customers/new` (단계별 저장, 중간 이탈 후 이어하기) |
| 목적 | 새 고객사를 왕복 없이 5분 안에: 고객사 → 조직 → AWS 계정·IAM 역할 → On-call(Responders·순서) → 확인 |
| 페르소나 | 준호 P2-1, P2-2 / 민재 P4-1 |


## 셸·범위 (D-33, `shell-scope.md`)
- 마법사는 트리 필터를 쓰지 않는다. 진행 중에는 트리가 띠로 접힌다. 범위는 1단계에서 만드는 고객 하나로 고정이고 모든 단계 머리에 고객 이름이 있다.
- 생성 흐름이므로 읽기 화면 없이 바로 입력한다. 단계마다 저장 버튼에 고객 이름(`Save organization for <고객>`).
- 완료하면 트리의 `My customers`에 새 고객이 생기고 Call order가 그 고객으로 좁혀진 채 열린다.
- 새 셸 시안은 아직 없다(`mockups/index.html`의 화면 내용이 기준).

## 단계
| # | 단계 | 입력 | API |
|---|---|---|---|
| 1 | Customer | 이름, 로그인 도메인(포털) | POST `/customers` |
| 2 | Organization | 프로젝트 → 서비스(인라인 추가) | POST `/customers/{id}/projects`, `/projects/{id}/services` |
| 3 | AWS account & roles | 12자리 계정, Env, 리전. **필수** Reader · EventForwarder(끌 수 없음). **선택** AlarmWriter · TagWriter(`Monitoring` 키만, S3·Route53 제외) · Remediator(D-15 기본 꺼짐). ExternalId 자동 발급, CloudFormation 실행 링크, Check connection | POST `/customers/{id}/accounts`, POST `/accounts/{id}/check`, GET `/accounts/{id}/status` |
| 3b | (선택) Prometheus/Grafana | 웹훅 소스 생성, 토큰 1회 | POST `/customers/{id}/integrations` |
| 4 | Call order (D-30·D-31 개정) | ① MSP 직원 템플릿(선택: No template / Infra core / Data desk / Night backup, 멤버 이름 표시, 템플릿 변경 시 함께 바뀜 안내) ② <고객> 사람 추가 + 역할(Pageable (calls, SMS) / Notify only) ③ Who is paged first: All at once / Customer rotation(멤버 순서, 직원·고객 섞임) / Shared MSP rotation(선택, 사용 고객 수·지금 당번) / Custom steps(단계 편집기) ④ Timing: Standard/Urgent/Quiet(시작 템플릿). 실명 문장 미리보기 "Slack on shift in MSP night desk (Haeun now) now → … → call everyone in Responders (4: Haeun, Junho, Minjae, Minseo) at 12 min". 나중에 그 고객의 호출 순서 패널(Call order)에서 수정·덮어쓰기 | POST `/customers/{id}/responders`, PUT `/customers/{id}/paging` |
| 5 | Review | 체크리스트: 역할별 상태, 첫 이벤트, 채널 확인, 기본값 출처. 미완료 항목은 "Finish later"로 고객 상세 Setup checklist에 남음 | GET `/accounts/{id}/status` |

## 3단계 Check connection: 다음에 할 일과 버스 허용 목록 상태 (D-68, #339)
- **What you do next 순서:** ① 키트를 고객에게 보낸다 → ② 고객이 ap-northeast-2에 스택을 만든다 → ③ Check connection → ④ 자동 add 확인(허용 목록 상태가 `ALLOWED`인지, 필요하면 describe-event-bus의 `acct-<12자리>`). 수동 add를 맨 앞에 두지 않는다.
- **수동 `bus-allowlist`는 접힌 하위 항목** "Emergency / pilot / old-stack only"로 낮춘다(함수 경로가 막혔을 때, 파일럿 1곳, 옛 스택 갱신 전). `allowlist-inputs`(action=add, account_id, reference, confirm)는 그 안에만 둔다. 수동 실행 중에는 연결 확인·해지 처리를 하지 않는다(GO-LIVE 7-4).
- **Bus allow list 행**(역할 표 아래, `data-testid=bus-state`): `/status`의 `busAllowlistStatus`와 같은 응답의 Reader 상태로 판정한다. 값이 없으면(옛 API) `Unknown`(mute, ─). ADMIN이 보는 연결 화면과 고객 상세 Connection 카드(계정 행마다)에만 둔다. 계정·`/status` 로딩 범위는 넓히지 않는다.
| state | 톤·도형 | 문구 |
|---|---|---|
| `ALLOWED` | ok ✓ | On the bus allow list + 시각 |
| `NONE` | wait ▲ | No allow-list record yet. "허용 안 됨"이라고 단정하지 않는다. 연결 확인 전, Reader 실패로 add 미시도, 함수 미설정(파일럿·수동 경로), 미룸이 구분되지 않는다. 수동 `bus-allowlist`로 넣은 계정도 이렇게 보일 수 있으니 describe-event-bus의 `acct-<12자리>`로 확인. 이 문장과 확인 방법은 **한 번만** 쓴다(Reader `OK` 안내도 같다, #355) |
| `ADD_FAILED` | fail ● | Add failed + code별 7-4 표 문구. code 원문 대신 고정 목록 또는 `OTHER`만 다룬다 |
| `REMOVE_PENDING` | wait ▲ | Removal pending, 다음 sweep이 다시 시도 |
| `REMOVED` | off ─ | Removed from allow list + 시각 |
- **스택 갱신 필요 분류:** `ADD_FAILED` + `ASSUME_ROLE_FAILED` + 같은 `/status`의 Reader `OK` → "Customer stack update needed"(GO-LIVE 7-3, 이미 설치한 계정은 1회 갱신. 갱신 전에는 비상 수동 add). Reader가 `OK`가 아니면 스택 없음·옛 템플릿·ExternalId 다름 문구. 고객 상세 Connection 카드도 같은 함수(`describeBusAllowlist`)에 같은 `/status`의 Reader 결과를 넘겨 같은 분류를 보인다: 계정 행 아래 `conn-stack-update` 노트(▲ + 글자 "Customer stack update needed" + 같은 안내; 노트 제목과 본문이 같은 말을 되풀이하지 않도록 본문은 행동부터 시작). 같은 `/status`의 Reader가 `OK`이면 NONE 사유에서 "연결 확인 전"·"Reader check failed" 원인은 뺀다. `roles`가 없는 응답에서도 화면이 깨지지 않는다. 카드가 이미 부르는 `/accounts/{id}/status`만 쓰고 API 계약은 바뀌지 않는다(#355).
- **비활성 계정(#359):** `/status`의 `disabled=true`이면 연결 요약(`connectionOf`)은 `DISABLED`이고 칩은 "Disabled"(─ 도형 + 글자, mute 톤, 새 색 없음)다. 확인 기록 때문에 "Not checked yet"이 나오지 않는다. Last checked 줄은 "Last checked before disabling: …"(기록이 없으면 "Not checked yet")로, 연결 화면(`last-checked`)·고객 상세 Connection 카드·Setup 요약이 같은 함수(`connectionOf`·`lastCheckedText`)를 쓴다. 비활성 계정(`/status`·계정 기록의 `disabled=true`, 또는 Check가 409 `ACCOUNT_DISABLED`를 받은 뒤)의 연결 화면은 다음과 같다(#367): (1) Check 영역의 상태는 평문이 아니라 "Disabled" 칩(─ 도형 + 글자, `check-state`)이다. (2) Check connection 버튼은 비활성이고 이유 "Not available: this account is disabled."(`check-why`)가 글자로 붙는다(`aria-describedby`). 409가 와도 역할 표는 옛 OK 값을 보이지 않도록 숨기고 오류 줄만 남긴다. (3) 새 스택 키트·ExternalId·Optional roles·"What you do next"는 숨기고 "Disabled account: no connection work" 카드(`disabled-note`)로 바꾼다(ExternalId는 비활성 계정에서 쓸 곳이 없어 보이지 않는다). (4) 허용 목록 배지가 "On the bus allow list"이면 옆에 "Removal pending after step 4: the engine removes it on its next sweep."(`bus-removal-note`)를 붙인다(해지 ⑤ 안내와 같은 뜻). 허용 목록 상태 배지는 그대로 보인다. 권한 조건(ADMIN)과 새 색은 바뀌지 않는다. 비활성이 아닌 계정은 이전과 같다.
- **터치 영역(#355):** Copy·Check connection 등 마법사 버튼은 데스크톱에서도 44px 이상(`.ob-btn` 계열 min-height 44px). 접힌 "Emergency / pilot / old-stack only" 제목(`summary.ob-sum`)은 44px이고, 펼침 표시를 글자로 직접 그린다(닫힘 ▸, 열림 ▾; `display:flex`가 브라우저 기본 마커를 없애므로 `::before`). 선택 역할은 행 전체가 `label`이라 행 어디를 눌러도 켜지고 끄며 행 높이는 44px 이상(체크박스 22px은 그대로).
- **모의 데이터(`MOCK_CUSTOMERS=34`):** `taeyang`(ACTIVE, 계정 3개: REMOVED·REMOVE_PENDING·ALLOWED — 고객 상세 Connection 카드에 Removed from allow list·Removal pending 배지가 함께 보인다), `uri`(TERMINATED, 계정 0개, ⑤ MANUAL detail 없음). 계정 번호는 `1234567896xx`. 14 세트는 그대로.

## 역할 카드 (3단계)
| 역할 | 기본 | 켜면 가능한 것 | 끄면 |
|---|---|---|---|
| Reader | 필수 | 리소스 발견, 알람 상태 확인, RCA(읽기 전용) | — |
| EventForwarder | 필수 | 알람 상태 이벤트·CloudTrail 변경을 중앙 버스로 | — |
| AlarmWriter | 선택, 켬 권장 | 알람 생성·임계치 변경 | 임계치 편집 비활성 |
| TagWriter | 선택 | 콘솔에서 `Monitoring=on` 붙이기 | Re-tag 비활성, 고객이 태그 |
| Remediator | 선택, 꺼짐 | 무단 변경 시 EC2·RDS 중지, ELB 삭제(Slack 승인) | 알림만 |

## 상태
| 상태 | 표시 |
|---|---|
| 점검 중 | 역할 행 "Checking…" (202 commandId 후 폴링, 완료 시 중지) |
| 실패 | DENIED → "Trust policy rejects our role — check ExternalId" |
| 중복 | 409 ALREADY_EXISTS → 기존 고객사 링크 |

## 미결
- 선택 역할을 나중에 켤 때 스택 업데이트 흐름(ROLE_UPDATE_REQUIRED)
- 마법사 단계 저장 위치(초안 상태 컬럼 없음)
