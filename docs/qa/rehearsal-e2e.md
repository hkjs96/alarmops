# 개발 환경 종단 리허설 (#292, D-60 v4)

목적: PR별 기능 검증 대신 실제 개발 환경에서 처음부터 끝까지 한 번 돌려, 파일럿 전에 통합 결함을 찾는다. 이번 주에 1회, 파일럿 전에 1회 한다.

- 범위: 개발 AWS 계정(서울), 개발 DB(Supabase 개발 프로젝트), 개발 콘솔(Vercel). 실고객 계정은 쓰지 않는다.
- 역할:
  - 사람: 설정, 실계정 동작, 화면 조작
  - 허브: 진행, 기록, 결함 이슈 만들기
  - qa-ux: 필요하면 화면 확인
- 기록: 이 문서의 "기록" 표를 그날 날짜로 복사해 채운다. 결과는 #292 댓글에 남긴다.
- 증거: 기계가 만든 것만 쓴다(스크린샷, 로그 키, SQL 결과, Actions 실행 링크). 비밀값, ExternalId, 전화번호, 개인 이메일은 가리고 올린다.

## 0. 시작 전 점검 (전제)

모두 ✅이어야 시작한다. "누가 봄"이 허브인 것은 허브가 Actions 기록·저장소로 확인한다. 사람인 것은 사람이 화면에서 보고 허브에 알려 준다.

| # | 전제 | 확인 방법 | 누가 봄 |
|---|---|---|---|
| P1 | 개발 DB에 최신 마이그레이션 적용(`0011_msp_channel_guard`까지) | Actions → `dev-db`의 최신 실행이 초록(12/15부터 승인 없이 자동). 승인 대기(`waiting`)면 `dev`에 필수 승인자가 남은 것이니 사람이 승인하고 빼게 한다 | 허브(기록) |
| P2 | 최신 main이 콘솔·중앙에 배포됨 | `deploy-console`·`deploy-central` 최신 실행이 초록이고 main 머리 커밋과 같음 | 허브 |
| P3 | 데모 데이터 정리 | GO-LIVE 5-2 가의 SQL 두 개. `@example.com` 행 없음, `@msp.example`은 DISABLED | 사람 |
| P4 | 감시자·요약 받는 직원 | GO-LIVE 5-2 나. 본인 행이 `email_verified = t`, `status = ACTIVE`, `slack = t`, `role = ADMIN` | 사람 |
| P5 | 경보 주제 구독 | SNS 구독 Confirmed, `central`의 `ALARM_TOPIC_ARN` | 사람 |
| P6 | Slack 봇 토큰·MSP 채널 | Settings › Integrations에서 채널 행이 Verified이고 Enabled | 사람 |
| P7 | 감시자 DB 비밀 | 경보 `alarmops-monitor-watcher-errors`가 OK | 사람 |
| P8 | SES | 도메인 신원 인증됨. 또는 sandbox면 받는 주소마다 이메일 신원 인증됨 | 사람 |
| P9 | `SSO_ALLOWED_DOMAINS` | 설정 파일 `config/production.json`의 `SSO_ALLOWED_DOMAINS`가 CI `config` 작업을 통과하고 병합돼 있음. 같은 값 하나가 중앙 스택과 콘솔에 쓰인다(GO-LIVE 3-3). 옛 `central` 변수는 없어도 된다 | 사람 |
| P10 | 시험 AWS 계정 연결(7-1~7-4 축소판) | 콘솔에 시험 고객사·계정이 있고, 고객 스택 설치됨, Check connection이 OK 뒤 허용 목록에 `acct-<12자리>`가 생김(#328 전이면 `bus-allowlist`로 추가), EventForwarder가 `OK · EVENTS RECEIVED` | 사람 |
| P11 | 시험 고객의 호출 순서 | 7-5. Responders에 본인(Slack DM·이메일 확인됨)이 있고 패널에 `UNREACHABLE`이 없음. Slack이 확인 전이면 `UNREACHABLE`이 남으니 People → 본인 행 → **Mark Slack verified…**를 먼저 한다(GO-LIVE 5-2 나의 6번) | 사람 |

> **주의 (D-57)** P10의 시험 계정은 개발 소유 계정이어야 한다. 그 계정 소유자의 확인을 받았어야 하고, 실고객 계정은 쓰지 않는다. 고객 스택의 AlarmWriter는 1번 시나리오에만 필요하다. Remediator는 끈다.

## 1~7. 시나리오

각 단계는 GO-LIVE 절차를 따른다. 아래 표에는 무엇을 하고, 무엇을 보면 PASS인지와 남길 증거만 적는다.

| # | 단계 | 하는 일 (근거) | PASS 기준 | 증거 |
|---|---|---|---|---|
| 1 | 태그 → 알람 | 시험 계정의 리소스 하나에 `Monitoring=on`을 붙인다(7-6의 1~3) | 시험 계정 CloudWatch에 `ManagedBy=AlarmOps` 알람이 생김. 걸린 시간 기록 | 알람 목록 스크린샷, `/aws/lambda/alarmops-alarm-engine` 로그의 처리 줄 시각 |
| 2 | 알람 → 인시던트 | 그 알람의 임계값을 낮춰 ALARM으로 만든다(7-6의 5). SQS 큐면 메시지 1건을 넣고 `ApproximateNumberOfMessagesVisible` 알람의 임계값을 `1000`에서 `0`으로 낮춘다. SEV-5 기본은 5분 × 5중 3이라 ALARM까지 약 15분 걸린다(12/14). 이메일만 다시 볼 때는 `aws cloudwatch set-alarm-state --state-value ALARM`으로 바로 울린다 | 1~2분 안에 콘솔 Incidents에 고객 이름이 붙은 인시던트가 열림 | 인시던트 화면, `alarmops-ingest-eventbridge`·`alarmops-alert-consumer` 로그 키 |
| 3 | 호출 | 아무도 Ack하지 않고 둔다 | 호출 순서대로 Slack DM과 이메일이 옴. 문자·전화는 #10 전이라 제외 | Slack DM·메일 수신 시각, 인시던트 타임라인 |
| 4 | Ack → 해결 | 콘솔에서 Acknowledge한다. 임계값을 되돌리고 Resolve… 한다(7-6의 7~9) | Ack 뒤 다음 단계 호출이 없음. 타임라인에 Ack한 사람·시각이 남음. Active 탭에서 사라짐 | 타임라인 스크린샷 |
| 5 | 감시자 | 틱을 멈추고, 알림을 받은 뒤 다시 켠다(5-3의 2번 "감시자 시험") | 4~5분 뒤 `[SEV_1] … 문제 N건: 틱 작업 group 외 N-1` 메일(틱 전체를 멈추면 group·reconcile·escalation·notify 4건이 1통)과 Slack DM이 옴. 다시 켜고 1~2분 뒤 `[SEV_3] … 복구 N건` 메일이 옴. `lastFinishedAt`이 다시 바뀜 | 메일 제목·시각, `/aws/lambda/alarmops-monitor-watcher` 로그 키 |
| 6 | 10시 요약 | 다음 업무일 10:00 KST까지 기다린다 | MSP 채널에 요약 1건. P4 직원에게 사본 메일 1통(`[SEV_3] <날짜> 업무일 요약`) | 채널 메시지, 메일 제목 |
| 7 | 직원 등록 흐름 | 동료 1명: Add user(MSP staff, 회사 도메인) → 그 사람이 첫 Google 로그인(5-2 나의 1·3) | Users의 Acts as가 그 사람. 경고 없음. 5-2 가의 첫 조회에서 `email_verified = t`. 다음 10시 요약 사본을 받음 | Users 화면, SQL 결과 행(이메일은 가림) |

- 5번은 시험 고객 외에 실고객이 연결돼 있으면 하지 않는다(틱이 멈춘 동안 모든 호출이 멈춘다). 끝나면 반드시 다시 켠다.
- 6·7번은 다음 날 아침에 결과가 나온다. 1~5번을 하루에 하고, 6·7번은 이튿날 10시 뒤에 기록한다.

## 멈추는 기준

- 어느 단계든 실고객 계정이나 운영 프로필이 필요해지면 멈춘다.
- 비밀값을 화면 공유나 채팅에 붙여야 할 것 같으면 멈춘다.
- 감시자 시험에서 틱을 다시 켰는데 2분 안에 `lastFinishedAt`이 바뀌지 않으면 다른 단계보다 먼저 이것을 해결한다.

## 결함 처리

- FAIL이 나면 증상, 단계 번호, 증거를 허브에 준다. 허브는 원인을 나눠 처리한다.
  - **사람 절차 문제**(문서대로 했는데 막힘, 문서가 틀림): 그날 안에 GO-LIVE의 "막혔을 때" 표와 해당 절차를 고치는 문서 PR을 낸다.
  - **코드·인프라 결함**: 담당 폴더별로 이슈를 만들어 에이전트에 배정한다(CLAUDE.md 배정 기준).
- 막혀서 다음 단계를 못 하면 그 단계는 BLOCKED로 적고, 영향이 없는 다음 단계로 넘어간다.

## 기록 (복사해서 쓴다)

| # | 결과 (PASS / FAIL / BLOCKED / 건너뜀) | 시각 | 증거 링크·로그 키 | 비고 |
|---|---|---|---|---|
| P1~P11 | | | | |
| 1 | | | | |
| 2 | | | | |
| 3 | | | | |
| 4 | | | | |
| 5 | | | | |
| 6 | | | | |
| 7 | | | | |
