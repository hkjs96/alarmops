# 실제 연동 순서 (파일럿 실운영까지)

이 문서는 파일럿을 실운영까지 끌고 갈 사람과 허브를 위한 실행 순서다. 끝까지 따르면 파일럿 고객 1곳의 알람이 사람 손 없이 인시던트·호출·Ack·해결까지 돈다.

**목표**: 파일럿 고객 1곳의 AWS 알람이 들어오면 사람이 손대지 않아도 인시던트가 열린다. 정해진 순서대로 전화·문자가 간다. Ack/해결까지 콘솔에서 끝난다.

**읽는 법**

- 이 문서는 "누가 무엇을 하는가"를 단계별로 적는다.
- **[사람]** 은 자격증명·결제·PR 병합 승인이 필요해 사람이 직접 한다.
- **[에이전트]** 는 허브가 이슈로 배정한다.

> **주의** 비밀값은 어디에도 붙여 넣지 않는다. 두는 곳은 비밀번호 관리자, GitHub/Vercel 시크릿, 회사 PC `.env`뿐이다.

## 목차

- [지금 상태 (11/18)](#지금-상태-1118)
- [1단계 — 결정](#1단계--결정-사람-먼저-다른-단계를-막는다)
- [2단계 — GitHub·DB 기반](#2단계--githubdb-기반-사람-30분)
- [3단계 — 콘솔 배포(Vercel)](#3단계--콘솔-배포vercel-사람--에이전트)
- [4단계 — AWS 중앙 계정(서울)](#4단계--aws-중앙-계정서울-에이전트-템플릿--사람-배포) · 막히면 먼저 [4-7 preflight](#4-7-사람-preflight-점검)
- [5단계 — 알림 발송](#5단계--알림-발송-에이전트-1단계-결정-후)
- [6단계 — 알람 자동 생성](#6단계--알람-자동-생성-에이전트)
- [7단계 — 파일럿 고객 연결](#7단계--파일럿-고객-연결-사람)
- [완전 자동으로 도는 것과 사람이 남는 것](#완전-자동으로-도는-것과-사람이-남는-것)
- [진행 순서 요약](#진행-순서-요약)

## 지금 상태 (11/18, 알림 발송·콘솔 배포 행은 12/6)

| 영역 | 상태 |
|---|---|
| 콘솔·API·틱(에스컬레이션, 발송 대기열, 보관·파기) | 코드 완료, mock·로컬 Postgres로 검증 |
| 로그인 | Google SSO 완료(#70, D-55). **Google OAuth 클라이언트 미생성** → `docs/SETUP-GOOGLE-SSO.md` |
| 고객 온보딩 | API 완료(#68, #71). **화면 작업 중**(#63 고객 등록, #74 사용자 관리) |
| 개발 DB(Supabase) | 마이그레이션 적용, Data API 꺼짐 |
| 운영 DB | 워크플로·DB 사용자·가이드 완료(#72, D-56). **운영 프로젝트 미생성** → `docs/SETUP-PROD-DB.md` |
| 수집(ingest: 웹훅·EventBridge) | 코드·배포 묶음 완료(#52, #53), **실제 계정 미배포** |
| 알람 엔진(알람 생성·동기화·해지 삭제) | 수집기 29종·태그 이벤트 완료(#51), 배포 묶음 완료, **실제 계정 미배포** |
| 고객 연결 스택·중앙 버스·명령 큐 | CloudFormation 템플릿 완료, **실제 계정 미배포** |
| 실제 알림 발송(Slack·이메일·문자·전화) | Slack·이메일 발송·감시자·MSP 채널 화면 완료(#253, #255, #259). **키·연결 넣기는 5-2**, 문자·전화 보류(#10) |
| 콘솔 배포(Vercel) | 배포 워크플로 완료(#54), main 병합 뒤 개발 환경에 자동 배포 |

굵게 표시한 것이 채워져야 "완전 자동"이 된다.

- 코드 쪽에 남은 것: 고객 등록·사용자 관리 화면(#63, #74), 알림 어댑터(#39).
- 나머지는 사람이 계정·환경을 만들고 배포를 승인하는 일이다.

---

## 1단계 — 결정 [사람] (먼저, 다른 단계를 막는다)

끝나면: 5단계(알림 발송)와 7단계(파일럿 연결)를 시작하는 데 필요한 답이 모두 정해져 있고, 허브가 그 답을 안다.

여섯 가지를 정한다. 순서는 상관없다. 정한 것은 허브에 **말로** 알린다.

> **주의** 허브에 알리는 것은 "무엇으로 정했다"뿐이다. 토큰·키·비밀번호·연결 주소는 채팅·이슈·PR에 붙여 넣지 않는다. 값은 5단계에서 Vercel(또는 Lambda) 비밀로 직접 넣는다.

### 1-1. 문자·전화 업체 (보류)

- [ ] 문자·전화 업체(Q-API-06, 후보 솔라피) — **11/16 보류**(#10). 나머지를 먼저 진행한다

1. 지금은 아무것도 하지 않는다. 다른 항목을 먼저 진행한다.
2. 다시 열 때 정할 것: 업체 한 곳(후보 솔라피)과 그 업체 계정을 만들 사람.
   - 누가 답하나: 결제·계약을 할 수 있는 사람(본인 또는 회사 담당).
   - 무엇을 막나: 5단계의 문자·전화 어댑터(#10). 이게 없으면 7단계 시험에서 전화·문자는 가지 않는다.
   - 허브에 말할 것: "업체는 ○○로 정했다". 업체 키는 말하지 않는다.

> **참고** 업체 콜백의 서명 방식도 업체가 정해져야 정할 수 있다(Q-API-06, `docs/API-CONTRACT.md` §10).

### 1-2. 이메일 발송 (정해짐)

- [x] 이메일 발송: **AWS SES**(D-52)

결정은 끝났다. 남은 것은 준비물이다. 4단계에서 쓴다.

1. 보내는 주소 하나를 정한다. 예: 회사 메일 주소 하나.
   - 누가 답하나: 그 메일함을 열어 인증 메일을 누를 수 있는 사람.
2. AWS 콘솔에서 중앙 계정, **서울(ap-northeast-2)** 리전의 SES를 열고 그 주소를 신원(identity)으로 등록해 인증한다.
   - 확인: SES의 신원 목록에서 그 주소가 인증됨으로 보인다.
3. 그 신원의 ARN과 보내는 주소를 적어 둔다. 계정·도메인이 드러나므로 비밀로 다룬다. 4-2에서 `central` 환경 비밀 `SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`에 넣는다.
   - ARN 모양: `arn:aws:ses:ap-northeast-2:<중앙 계정 ID>:identity/<주소 또는 도메인>`
   - 허브에 말할 것: "SES 주소 인증했다".

> **참고** 도메인이 생기기 전에는 주소 하나만 인증해 sandbox에서 시험한다. sandbox에서는 인증한 주소로만 보낼 수 있다. 파일럿 전에 도메인 인증(DKIM)과 sandbox 해제를 한다(D-52). 해제 답은 하루 이상 걸릴 수 있으니 도메인이 생기면 바로 신청한다(5-2의 8번).

- 무엇을 막나: 5단계의 이메일 어댑터(#39).

### 1-3. Slack

- [ ] Slack 워크스페이스·앱, MSP 공용 채널 이름(D-46)

1. 어느 Slack 워크스페이스를 쓸지 정한다.
   - 누가 답하나: 그 워크스페이스에 앱을 설치할 수 있는 관리자.
2. MSP 공용 채널 이름을 정한다. 매일 10:00 요약이 이 채널로 간다(D-46).
   - 채널이 없으면 Slack에서 만든다.
3. Slack 앱을 누가 만들지 정한다. 봇 토큰 스코프는 `chat:write`, `users:read`, `users:read.email`이다(D-66, 12/17 보충). 설치와 토큰 넣기는 5-2에서 한다.
4. 허브에 말할 것: 워크스페이스 이름, 채널 이름, 앱을 만들 사람.
   - 말하지 않을 것: 봇 토큰. 5단계에서 직접 넣는다. 서명 비밀(Signing Secret)은 이번에는 넣지 않는다(버튼·상호작용 B6은 후속). 채널 멤버는 전 고객 범위 ADMIN·OPERATOR만 둔다(5-2의 5번).

- 무엇을 막나: 5단계의 Slack 어댑터·10시 요약·비상 열람 알림(#39).

### 1-4. 콘솔 도메인 (우선 정해짐)

- [x] 콘솔 도메인: 우선 `*.vercel.app`(D-54), 회사 도메인은 파일럿 전 — DNS 담당 확인 필요

1. 지금은 3단계에서 Vercel이 주는 `*.vercel.app` 주소를 쓴다. 할 일이 없다.
2. 파일럿 전에 확인할 것: 회사 도메인의 DNS를 누가 바꿀 수 있는가.
   - 누가 답하나: 회사 IT·도메인 담당.
   - 무엇을 막나: 7단계 전에 `CONSOLE_ORIGIN`을 `https://console.<도메인>`으로 바꾸는 일, SES 도메인 인증(1-2).
   - 허브에 말할 것: DNS 담당자가 누구인지, 쓸 도메인.

### 1-5. Google SSO 연결 시점

- [x] Google SSO 연결 시점(파일럿 전 필수 여부) — **파일럿 전 필수, 코드 완료**(#70, D-55)

배포된 콘솔에 로그인하는 방법은 Google SSO 하나뿐이다(개발용 로그인은 회사 PC의 `next dev`에서만 된다). 그래서 파일럿 전에 꼭 필요하다.

1. 정해진 것(D-55)
   - MSP 직원: 허용 도메인(`SSO_ALLOWED_DOMAINS`에 넣은 회사 도메인)이나 예외 주소이고, DB에 등록된 사용자.
   - 고객사 사람: ADMIN이 등록한 포털 사용자(기본), 또는 고객사에 등록한 로그인 도메인.
2. 사람이 할 일: Google OAuth 클라이언트를 만들고 Vercel에 값을 넣는다. 순서는 `docs/SETUP-GOOGLE-SSO.md`에 있다(3-3, 3-4에서 한다).
3. 허브에 말하지 않을 것: 클라이언트 비밀값.

> **참고** Google 계정이 없는 고객은 아직 로그인할 수 없다. 이메일 링크 로그인은 후속 작업이다.

### 1-6. 파일럿 고객

- [ ] 파일럿 고객 1곳과 그 AWS 계정 ID

1. 파일럿 고객 1곳을 정한다.
2. 그 고객에게서 받을 것:
   - AWS 계정 ID. **숫자 12자리**다.
   - 고객 계정에서 CloudFormation 스택을 만들 수 있는 담당자 이름과 연락처(7단계 3번에서 필요).
   - 누가 답하나: 고객사의 AWS 관리자.
3. 무엇을 막나: 7단계 전체.
4. 허브에 말할 것: "파일럿 고객과 계정 ID를 받았다".

> **주의** 고객 계정 ID는 저장소·이슈·PR·커밋에 적지 않는다. 쓰는 곳은 콘솔의 고객 등록과 `bus-allowlist` 워크플로 입력뿐이다(7단계). 이유는 `infra/aws/README.md`의 "목록을 어디에 두는가".

## 2단계 — GitHub·DB 기반 [사람, 30분]

끝나면: 검사를 통과하지 않은 변경은 main에 못 들어가고, 회사 PC에서 **실제 개발 DB**에 붙은 콘솔을 눈으로 볼 수 있다.

세 가지를 순서대로 한다. 2-2가 끝나야 2-3을 할 수 있다.

### 2-1. main 브랜치 보호 (5분)

- [ ] main 브랜치 보호(Rulesets): PR 필수, 필수 검사 `test`, `e2e`, `e2e-live`, `db`, `engine`, `infra` — **PoC 동안 보류**(12/7 사용자 결정). 대신 에이전트의 main 직접 푸시는 guard hook이 막고, 허브는 CI가 통과한 커밋에서만 `sha`를 지정해 병합하며, `human` PR은 사용자 승인 뒤에만 병합한다. 파일럿 전에 다시 정한다.

> **참고** 화면별 설명은 `docs/SETUP-SUPABASE.md` 9단계

<!-- include: docs/SETUP-SUPABASE.md 9 -->

### 2-2. 회사 PC `.env` 채우기 (15분)

- [ ] 회사 PC `.env`에 `DATABASE_URL`/`DIRECT_URL` (SETUP-SUPABASE 7단계) → 허브에 "채웠다"고만 알림

모든 명령은 **Git Bash**에서 실행한다. 값은 채팅·이슈·PR에 붙여 넣지 않는다. 끝나면 허브에 "채웠다"고만 말한다.

#### 1) 프로젝트 폴더로 가기

> **참고** 회사 PC의 OneDrive가 바탕화면을 동기화한다면 저장소는 `C:\workspace`처럼 동기화되지 않는 곳에 둔다(비밀번호가 든 파일이 클라우드에 올라가지 않게).

Git Bash에서는 `C:\`가 `/c/`로 바뀐다.

```bash
cd /c/Users/<사용자명>/Desktop/workspace
```

- 이미 `alarmops` 폴더가 있으면 들어가서 최신으로 받는다.
  ```bash
  cd alarmops && git checkout main && git pull
  ```
- 없으면 먼저 받는다.
  ```bash
  git clone https://github.com/hkjs96/alarmops.git && cd alarmops
  ```
- 확인: `ls`에 `package.json`, `apps`, `docs`가 보이면 저장소 루트다.

#### 2) `.env` 파일 만들기

```bash
cp .env.example .env
```

- 확인: `ls -a`에 `.env`가 보인다.
- `.env`는 Git에 올라가지 않게 막혀 있다. 아래 명령이 `.gitignore`가 들어간 줄을 출력하면 정상이다.
  ```bash
  git check-ignore -v .env
  ```

#### 3) 넣을 값 준비하기

| 키 | 값 | 어디서 |
|---|---|---|
| `DATABASE_URL` | Transaction pooler 주소(포트 6543) + 끝에 `?pgbouncer=true&connection_limit=1` | 비밀번호 관리자(SETUP-SUPABASE 3단계) |
| `DIRECT_URL` | Session pooler 주소(포트 5432) | 비밀번호 관리자 |
| `SESSION_SECRET` | 32자 이상 임의 값(개발용. 운영 값과 다르게) | 아래 명령 |

비밀번호 관리자에 저장해 둔 주소가 없으면 다시 만든다.

1. Supabase 대시보드에서 `alarmops-dev` 프로젝트를 연다.
2. 위쪽의 **Connect** 버튼을 누른다.
3. **Transaction pooler** 주소(포트 `6543`)를 복사하고, 끝에 `?pgbouncer=true&connection_limit=1`을 붙인다. 이것이 `DATABASE_URL`이다.
4. **Session pooler** 주소(포트 `5432`)를 복사한다. 이것이 `DIRECT_URL`이다.
5. 두 주소 모두 `[YOUR-PASSWORD]` 자리에 DB 비밀번호를 넣는다.

`SESSION_SECRET`은 아래 명령이 출력한 한 줄을 그대로 쓴다.

```bash
openssl rand -base64 48
```

#### 4) `.env`에 값 넣기

```bash
code .env
```

VS Code가 열리지 않으면 `notepad .env`로 연다. 아래 세 줄을 찾아 `=` 뒤에 값을 넣고 저장한다.

```
DATABASE_URL=postgresql://postgres.<프로젝트ID>:<비밀번호>@aws-0-ap-northeast-2.pooler.supabase.com:6543/postgres?pgbouncer=true&connection_limit=1
DIRECT_URL=postgresql://postgres.<프로젝트ID>:<비밀번호>@aws-0-ap-northeast-2.pooler.supabase.com:5432/postgres
SESSION_SECRET=<3)에서 나온 한 줄>
```

- 값 앞뒤에 따옴표나 공백을 넣지 않는다. 나머지 줄은 그대로 둔다.
- 확인: 아래 명령이 `DATABASE_URL`, `DIRECT_URL`, `SESSION_SECRET` 세 이름만 출력한다(값은 나오지 않는다).
  ```bash
  grep -oE '^(DATABASE_URL|DIRECT_URL|SESSION_SECRET)=.' .env | cut -d= -f1
  ```

#### 5) 허브에 알리기

허브에 **"채웠다"**고만 말한다.

> **주의** 에이전트는 `.env`를 읽지 못한다. 값은 사람이 직접 넣는다.

### 2-3. 실제 DB로 콘솔 띄워 보기 (15분)

- [ ] 회사 PC에서 실제 DB로 콘솔 확인

모든 명령은 **저장소 루트**에서 **Git Bash**로 실행한다. Node 20.6 이상이 필요하다(`node -v`로 확인).

#### 0) 먼저: 개발 DB에 새 마이그레이션이 적용됐는지

`db/prisma/migrations`가 바뀐 PR이 main에 병합되면 `dev-db` 워크플로가 자동으로 시작되고 승인 없이 개발 DB에 적용된다(D-59 개정 12/15). 끝나기 전에는 새 테이블·칸이 개발 DB에 없어 콘솔이 500을 낸다. `db/sql/roles.sql`도 함께 실행된다.

1. GitHub 저장소 → **Actions** → 왼쪽 **dev-db**.
2. 맨 위 실행이 끝났는지 본다. "Waiting"이면 `dev` 환경에 필수 승인자가 남아 있는 것이다. 이번 실행은 **Review deployments** → `dev` 체크 → **Approve and deploy**로 승인하고, `docs/SETUP-SUPABASE.md` 4단계 3번대로 승인자를 뺀다.
3. 확인: 초록 체크. 로그에 적용된 마이그레이션 이름이 나온다. 교대표·대타 화면을 보려면 `dev-demo-data` 워크플로로 데모 데이터를 넣는다(`docs/SETUP-SUPABASE.md` 10단계). 확인은 콘솔 **Call order › Rotations**(`/call-order/rotations`).

#### 1) 최신 코드 받기와 설치

```bash
git checkout main && git pull
```

```bash
npm ci
```

- 처음, 그리고 main을 새로 받을 때마다 한다. 처음에는 몇 분 걸린다.

#### 2) 데모 데이터(seed) 넣기

```bash
node --env-file=.env --import tsx db/prisma/seed.ts
```

- 들어가는 것: 데모 고객 2곳, 데모 직원 4명(admin·operator·viewer, usr_dev_engineer는 직원-Contact 연결 확인용이고 로그인 단축 `as=`는 아직 없다), 열린 인시던트 3건.
- 확인: 오류 없이 끝난다. 여러 번 실행해도 데이터가 중복되지 않는다.
- `DATABASE_URL is not set.`이 나오면 `.env`가 비어 있거나 루트가 아닌 곳에서 실행한 것이다.

> **참고** seed는 가짜 이름·가짜 번호만 넣는다. 운영 환경(`NODE_ENV=production`)에서는 실행을 거부한다.

#### 3) 콘솔을 실제 DB 모드로 띄우기

```bash
MOCK_API= LIVE_DEV_LOGIN=1 DATABASE_POOLER=transaction DATABASE_POOL_MAX=10 node --env-file=.env node_modules/next/dist/bin/next dev apps/console -p 3107
```

- `MOCK_API=`(빈 값): 가짜 데이터 모드를 끈다. `.env`에 `MOCK_API=1`이 있어도 이 값이 이긴다.
- `LIVE_DEV_LOGIN=1`: 개발용 로그인 주소를 연다. `next dev`에서만 동작한다.
- `DATABASE_POOLER=transaction`: 6543 포트(pooled 주소)로 붙을 때 필요하다.
- `DATABASE_POOL_MAX=10`: DB 연결 수. 기본값 3은 운영(Vercel)용이라, 회사 PC의 개발 모드에서는 연결을 기다리다 500이 날 수 있다(11/18 실제로 겪음).
- 확인: 터미널에 `Ready`가 나온다. 이 창은 닫지 않는다.

> **주의** `npm run dev -w @alarmops/console`은 쓰지 않는다. 그 명령은 항상 가짜 데이터 모드(`MOCK_API=1`)로 뜬다.

#### 4) 브라우저에서 로그인

```
http://localhost:3107/auth/dev-login?as=admin
```

- `as=` 뒤에는 `admin`, `operator`, `viewer` 중 하나를 쓴다. seed가 만든 데모 직원으로 로그인된다.

#### 5) 확인할 것

- Incidents에 열린 인시던트 3건이 보인다.
- 왼쪽 고객 목록과 Customers에 `Acme Demo`, `Birch Retail`이 보인다.
- 인시던트 하나를 Acknowledge 하고 새로 고침해도 상태가 남아 있다. DB에 저장됐다는 뜻이다.
- Settings › Users에 데모 직원 4명이 보인다(Demo Field Engineer 포함, 연결 확인용).

끝나면 터미널에서 `Ctrl+C`로 콘솔을 끈다.

#### 무시해도 되는 메시지

| 메시지 | 이유 |
|---|---|
| 터미널의 `[webpack.cache.PackFileCacheStrategy] Skipped not serializable cache item …` | 개발 모드 빌드 캐시 경고. 동작과 무관 |
| 브라우저의 `A tree hydrated but some attributes … didn't match` (`nonce="…"` vs `nonce=""`) | 브라우저가 보안상 `nonce` 값을 숨겨서 생기는 개발 모드 경고. 스크립트는 정상 실행되고 운영 빌드에서는 나오지 않는다 |

#### 막혔을 때

오류 문구만 허브에 보낸다. 주소나 비밀번호가 섞여 있으면 그 부분은 지운다.

| 증상 | 원인과 할 일 |
|---|---|
| 500, 터미널에 `column "…" does not exist` | 0)의 `dev-db`가 아직 안 끝났거나 실패했다(승인 대기 포함). 계정 화면·API가 `busAllowedAt` 등 bus 열이 없다고 500이면(#347 뒤) 콘솔이 쓰는 DB에 0012가 없는 것이다: 개발 DB는 `dev-db`, 운영 DB는 `prod-db`를 먼저 실행한다(`docs/SETUP-PROD-DB.md` 5단계 체크리스트) |
| 500, 터미널에 `[api] unhandled … error: 'Error'` (`code=` 없음) | DB 연결을 기다리다 시간 초과. `DATABASE_POOL_MAX=10`을 붙였는지 본다. 그래도 나면 허브에 그 줄을 보낸다 |
| 500, 터미널에 `ECONNREFUSED`나 timeout | DB에 붙지 못했다. `.env`의 `DATABASE_URL`을 다시 확인한다 |
| 화면에 `NOT_CONFIGURED`(503) | `DATABASE_URL`이 비어 있다. 2-2를 다시 본다 |
| 로그인 주소가 404 | `LIVE_DEV_LOGIN=1`이 빠졌거나 `.env`에 `SESSION_SECRET`이 없다 |
| 인시던트가 0건 | 2) seed를 건너뛰었다 |
| `Module not found` | 1) `npm ci`를 다시 실행한다 |
| `--env-file` 오류 | Node가 20.6보다 낮다. Node를 올린다 |

## 3단계 — 콘솔 배포(Vercel) [사람 + 에이전트]

끝나면: `https://<프로젝트>.vercel.app/login`에서 운영 콘솔이 열린다. 배포는 GitHub Actions에서 본인이 승인할 때만 일어난다. DB가 1분마다 콘솔의 틱을 부른다.

에이전트 몫(배포 워크플로, #46, D-53)은 끝났다. 남은 것은 아래 **[사람]** 절차다. 한 번만 한다. 순서대로 한다. 전체 1시간쯤 걸린다.

준비물:

- Vercel 계정(회사 팀)과 GitHub 저장소 관리자 권한
- 운영에 쓸 DB의 pooled 주소(포트 6543). 만드는 법은 `docs/SETUP-SUPABASE.md` 3단계와 같다.
- 본인 터미널(Git Bash)

> **참고** 운영 DB는 개발과 별도 프로젝트로 둔다. 만드는 순서(프로젝트, Data API 끄기, GitHub `production-db` 환경, `prod-db` 워크플로)는 `docs/SETUP-PROD-DB.md` 1~5단계에 있다.

### 3-1. [사람] Vercel 프로젝트 만들기 (10분)

어디서: Vercel 대시보드(PoC 동안은 개인 Hobby 범위도 된다, D-57. 파일럿 전에 회사 Pro 팀으로 옮긴다)

- [ ] **Vercel 프로젝트 만들기**(회사 팀, Root Directory `apps/console`)
- [ ] **Git 자동 배포 끄기**(D-53, 우회 방지)
- [ ] **production 주소 적어 두기**(3-3의 `CONSOLE_ORIGIN`에 쓴다)

> **참고** 화면별 클릭 순서는 `docs/SETUP-VERCEL.md` 1~4단계

<!-- include: docs/SETUP-VERCEL.md 1~4 -->

### 3-2. [사람] Vercel 토큰·ID와 GitHub `production` 환경 (15분)

어디서: Vercel 대시보드 → GitHub 저장소

- [ ] **Vercel 토큰과 ID 확인**
- [ ] **GitHub `production` 환경**(승인자 본인, `main`만)
- [ ] **환경 시크릿** 세 개(`VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`)

> **참고** 화면별 클릭 순서는 `docs/SETUP-VERCEL.md` 5~7단계

<!-- include: docs/SETUP-VERCEL.md 5~7 -->

### 3-3. [사람] Vercel 환경변수 넣기 (15분)

어디서: Google Cloud 콘솔 → 본인 터미널(Git Bash) → Vercel 프로젝트의 환경변수 설정(Production)

- [ ] **Google OAuth 클라이언트**(`GOOGLE_CLIENT_ID`·`GOOGLE_CLIENT_SECRET`의 출처, 3-1에서 적어 둔 주소가 있어야 한다)
- [ ] **Vercel 환경변수(Production)**

먼저 Google에서 클라이언트를 만든다. 리디렉션 주소에 3-1에서 적어 둔 `CONSOLE_ORIGIN`을 쓴다.

> **참고** Google 화면 순서는 `docs/SETUP-GOOGLE-SSO.md` 1단계

<!-- include: docs/SETUP-GOOGLE-SSO.md 1 -->

그다음 Vercel에 변수를 넣는다. 넣을 변수 표는 아래 8-3 하나다.

> **참고** 화면별 클릭 순서는 `docs/SETUP-VERCEL.md` 8단계

<!-- include: docs/SETUP-VERCEL.md 8 -->

남는 위험(R4)은 아래 [남는 위험(R4)](#남는-위험r4)에 따로 적었다.

### 3-4. [사람] 첫 배포 (10분)

어디서: GitHub 저장소의 Actions → Vercel 대시보드 → Supabase SQL Editor(운영 프로젝트)

- [ ] **첫 배포**
- [ ] **Deployment Protection 확인**
- [ ] **첫 관리자(ADMIN)와 Google 로그인 확인**

> **참고** 화면별 클릭 순서는 `docs/SETUP-VERCEL.md` 9~10단계

<!-- include: docs/SETUP-VERCEL.md 9~10 -->

스모크 검사가 실패하면 바로 3-6으로 간다.

배포가 됐으면 첫 관리자 행을 넣고 Google로 로그인해 본다. 배포된 콘솔에는 이 방법으로만 들어간다(1-5).

> **참고** 순서는 `docs/SETUP-GOOGLE-SSO.md` 3~4단계

<!-- include: docs/SETUP-GOOGLE-SSO.md 3~4 -->

### 3-5. [사람] 1분 틱 켜기 (10분)

어디서: Supabase 대시보드(콘솔이 쓰는 DB의 프로젝트: 2번 Vault, 3번 Cron 확인, 4번) + **dev**는 GitHub(3번 변수·Run workflow), **운영·수동**은 회사 PC Git Bash(3번 스크립트)

틱은 DB가 1분마다 콘솔의 `POST /api/internal/tick`을 부르는 것이다. 이게 돌아야 에스컬레이션과 발송 대기열이 움직인다.

1. 확장 `pg_cron`·`pg_net`은 3번 스크립트가 켠다. **dev**(GitHub `dev-db`가 실행)는 이 1번을 건너뛴다. **운영·수동**은 Git Bash에서 `psql --version`이 나와야 한다. 안 나오면 `docs/SETUP-WINDOWS.md` 1-1을 따른다.
2. Supabase Vault에 `tick_secret`을 저장한다. (Vercel이 아니라 **Supabase** 대시보드다. 왼쪽 **Integrations** → **Vault** → **Secrets** 탭 → **Add new secret**. 11/19 실제 화면 확인)
   - 이름: 정확히 `tick_secret`
   - 값: 3-3에서 만든 `TICK_SECRET`과 **같은 값**
3. **dev**: 2번 뒤 GitHub **Settings > Environments > dev > Variables**에 `CONSOLE_ORIGIN`=`https://<프로젝트>.vercel.app`(Vercel의 `CONSOLE_ORIGIN`과 같은 값. 끝에 `/`를 붙이지 않는다. 예: `https://alarmops.vercel.app`)을 넣고, `dev-db`를 Run workflow(`confirm`에 `migrate`)로 실행한다(`docs/SETUP-SUPABASE.md` 6단계). **CONSOLE_ORIGIN 변경 확인(#325)**: 이 값은 틱 비밀을 매분 받는 호스트다. `dev`에는 필수 승인자가 없다(D-59 12/15 개정). 이 변수는 변수 수정 권한자(저장소 관리자)만 바꿀 수 있고, 바꾸면 다음 `dev-db` 실행에 바로 반영된다. 바꾼 사람이 그 실행 뒤 Supabase **Integrations** → **Cron**의 `alarmops-tick` 명령에서 등록된 호스트가 우리 콘솔 주소인지 직접 확인한다(요약은 호스트를 출력하지 않는다). `prod-db`는 틱을 등록하지 않는다(운영은 아래 psql). 워크플로는 소문자 `https://<호스트>`(점 포함, 253자 이하, 끝 `/`·경로·쿼리·포트·`@`·IP 주소·공백 없음)만 받고, 어긋나면 등록하지 않고 요약에 `reason=<코드>`(값은 출력하지 않음)를 남긴다. 값이 비었거나 거부돼도 이전 등록은 남는다. 멈추려면 `select cron.unschedule('alarmops-tick')`를 실행한다. 형식이 맞는 다른 도메인은 통과하며, 이 위험은 수용했다(#325 사용자 결정 12/17). 요약에 `tick registered`가 나온다. 이 변수가 없으면 `dev-db`는 틱 등록만 건너뛴다(경고). PR 병합으로 `dev-db`가 먼저 돌았으면 변수를 넣은 뒤 Run workflow로 한 번 더 실행한다. **운영·수동**: 이 저장소 폴더(2단계에서 받은 곳)에서 `git pull` 뒤 아래 명령을 실행한다. 접속 주소는 `docs/SETUP-PROD-DB.md` 6-4와 같다(비밀번호 제외, DB는 `postgres`). 호스트는 `<프로젝트>.vercel.app`처럼 `https://`·`/` 없이 넣는다.
   ```bash
   psql "<접속 주소>" -v console_host=<프로젝트>.vercel.app -f db/sql/tick-cron.sql
   ```
   - 확인: `BEGIN` → `NOTICE:  tick-cron: registered. …` → `jobid | jobname | schedule | username` 표에 `<번호> | alarmops-tick | * * * * * | postgres` **1행** → `COMMIT`. 다시 실행해도 1행이다. 비밀번호는 psql이 물으면 입력한다. 이 파일은 psql 전용(`\set`·`\if`)이라 SQL Editor에 붙이면 동작하지 않는다. psql을 설치할 수 없으면 허브에 알린다.
   - 실패하면 아무것도 바뀌지 않는다(한 트랜잭션). 메시지에 `tick_secret`이 있으면 2번을, `not a bare host`면 호스트를 다시 본다. `vault.… does not exist`·`permission denied on vault.…`면 접속 사용자(`postgres.<프로젝트ID>`)·DB(`postgres`)가 맞는지, Vault가 켜져 있는지 본다(아래 "막혔을 때" 표).
   - 다른 사용자가 만든 `alarmops-tick`은 스크립트가 못 볼 수 있다. Supabase의 **Integrations** → **Cron**에서 `alarmops-tick`이 1개인지 눈으로 확인한다.
   - 비밀 값은 SQL에 쓰지 않는다. 명령은 Vault에서 읽는다.
   - 되돌리기(확장은 그대로 둔다):
     ```sql
     select cron.unschedule('alarmops-tick');
     ```
4. 2분 기다린 뒤 SQL Editor에서 틱이 돌았는지 본다.
   ```sql
   select name, "lastFinishedAt", "lastStatus" from "TickHeartbeat" order by name;
   ```
   - 확인: 행들의 `lastFinishedAt`이 방금 시각이고 1분 뒤 다시 실행하면 바뀌어 있다. `lastStatus`가 `OK`다.

   > **참고** 콘솔 상단의 `PIPELINE OK · TICK 12s` 글자는 지금 고정 문구다(`apps/console/src/components/TopNav.tsx`). 틱 확인에 쓰지 않는다.

   > **참고** 업체 발송기가 아직 없어 발송 잡은 `NOT_CONFIGURED`로 대기열에 남는다(5단계 전까지 정상).

### 3-6. [사람] 스모크 검사가 실패했을 때 되돌리기 (5분)

어디서: Vercel 대시보드 또는 본인 터미널

- [ ] **스모크 검사가 실패했을 때(되돌리기, N4)**: 자동 되돌리기가 먼저 한다(구현됨, D-59; 직전 production 배포를 `vercel promote`로 되살리고 스모크를 다시 돌린 뒤 실행은 빨간색으로 끝난다). 요약에 `Rollback FAILED` 또는 `no previous production deployment`가 있을 때만 사람이 한다: Vercel 대시보드 → Deployments → 마지막 정상 production 배포 → `⋮` → Promote
- [ ] **되돌린 뒤 새 배포로 되돌리기 해제**

> **참고** 화면별 클릭 순서는 `docs/SETUP-VERCEL.md` 11단계

<!-- include: docs/SETUP-VERCEL.md 11 -->

### 3-7. [사람] CDN에서 HTML 캐시 끄기 (CDN을 둘 때만)

`*.vercel.app` 주소만 쓰는 동안은 할 일이 없다. 콘솔 앞에 CDN이나 로드 밸런서를 따로 둘 때 한다.

- nonce CSP 때문이다. 자세한 내용은 `infra/aws/README.md`.

1. HTML 문서는 CDN에서 캐시하지 않게 한다. 캐시해도 되는 것은 `/_next/static/*`와 공개 정적 자원뿐이다. `/api/*`도 캐시하지 않는다.
2. 배포 뒤 확인한다.
   ```bash
   curl -sI https://<콘솔>/ | grep -i -E "cache-control|x-cache|age"
   ```
   - 확인: `Age`가 없고 `X-Cache`가 `Miss`/`Bypass`다. 두 번 요청한 응답의 CSP nonce가 서로 다르다.

### 막혔을 때 (3단계)

| 증상 | 원인과 할 일 |
|---|---|
| `deploy-console` 작업이 시작도 안 하고 건너뛰어짐 | `main`이 아닌 브랜치에서 실행했다. `main`을 골라 다시 실행한다 |
| `Secret VERCEL_… is not set in the production environment` | 시크릿을 저장소 시크릿에 넣었거나 이름이 다르다. `docs/SETUP-VERCEL.md` 7단계 5번을 다시 본다 |
| 환경 검사에서 `CONSOLE_ORIGIN`·`TRUSTED_PROXY`가 "없음" | 두 변수를 Sensitive로 넣었다. Config(Plain)로 다시 만든다(`docs/SETUP-VERCEL.md` 8-2) |
| 환경 검사에서 `MOCK_API` 또는 `E2E_ALLOW_MOCK` | Vercel 변수 목록에서 지운다. 빈 값이어도 있으면 안 된다 |
| 환경 검사에서 `CONSOLE_ORIGIN` 형식 오류 | `https://호스트`까지만 쓴다. 끝의 `/`와 경로를 지운다 |
| 스모크: `/api/internal/tick`이 503 | Vercel에 `TICK_SECRET`이 없거나 32자 미만이다. 넣고 다시 배포한다 |
| 스모크: 401인데 콘솔의 응답이 아님 | Deployment Protection이 막고 있다. `docs/SETUP-VERCEL.md` 10단계 |
| 스모크: `/login`에 mock 표식 | `MOCK_API`가 들어갔다. 지우고 다시 배포한다 |
| 모든 주소가 503 | `CONSOLE_ORIGIN`이 없거나 `https://…` 모양이 아니다 |
| 실행 요약에 `Rollback FAILED` 또는 `no previous production deployment` (자동 되돌리기 실패) | production은 아직 새(고장난) 배포다. Vercel 대시보드 → 프로젝트 → Deployments → 마지막 정상 production 배포 → `⋮` → Promote. 그 뒤 `curl -s -o /dev/null -w "%{http_code}" https://<콘솔>/login`이 `200`인지 본다. 원인을 고쳐 다시 배포한다 |
| 실행 요약에 "restored deployment ALSO fails" | 이전 배포도 고장이다(환경변수·`TICK_SECRET` 등 Vercel 설정). 설정을 고치고 `deploy-console`을 Run workflow로 다시 실행한다 |
| `TickHeartbeat`가 안 바뀜. SQL Editor에서 `select status_code, left(coalesce(error_msg, content::text), 120), created from net._http_response order by created desc limit 5;`로 본다 | `401`: Vault의 `tick_secret`과 Vercel의 `TICK_SECRET`이 다르다. 두 값을 맞춘다(스크립트는 다시 안 해도 된다). `404`이거나 `error_msg`가 `Could not resolve host` 류: 호스트 오타다(스크립트는 형식만 본다). 호스트를 고친다. dev는 GitHub dev 환경 변수 `CONSOLE_ORIGIN`을 고치고 `dev-db`를 Run workflow로 새로 실행하고(Re-run은 거부된다), 운영·수동은 3번 명령을 다시 실행한다(다시 해도 1개만 남는다). `alarmops-tick`이 다른 소유자 것이라는 메시지면 그 사용자로 `cron.unschedule`한 뒤 다시 실행한다. 먼저 `preflight`(4-7)를 실행하면 cron 작업·최근 응답(401 포함)·Vault 이름·TickHeartbeat를 한 번에 본다 |
| `schema "cron" does not exist`, `extension "pg_cron" is not available` | 확장이 없다. 3번 스크립트는 확장을 먼저 만들므로, SQL Editor에서 예전 SQL을 붙였거나 `-v skip_extensions=1`(테스트 전용)를 넣었거나 확장 생성 권한이 없는 사용자·다른 DB로 접속한 것이다. 접속 주소가 `postgres.<프로젝트ID>`·DB `postgres`인지 보고 3번을 그대로 다시 실행한다. not available이면 허브에 알린다 |
| `console_host … not a bare host`, `Vault secret "tick_secret" not found`, `vault.secrets does not exist`, `vault.decrypted_secrets does not exist`, `permission denied on vault.secrets`, `permission denied on vault.decrypted_secrets`, 또는 `dev-db` 요약의 `GitHub variable CONSOLE_ORIGIN (environment dev) is not set` / `is not https://<host>` / `migrations were applied, tick was not registered` / `secret DEV_DIRECT_URL is missing or is not a valid connection string` / `the sslmode of secret DEV_DIRECT_URL is disable, allow or prefer` / `psql was not found on the runner` | `not a bare host`: `-v console_host=호스트`를 빠뜨렸거나 `<console-host>`·`https://`를 넣었다. 호스트만 넣어 다시 실행한다. `tick_secret` not found: 3-5의 2번(Vault `tick_secret`)을 하고 다시 실행한다. `vault.… does not exist` 또는 `permission denied on vault.…`: 접속 사용자·DB가 틀렸거나(`postgres.<프로젝트ID>`, DB `postgres`) Supabase Vault가 꺼져 있다. 접속 주소를 고치거나 Integrations > Vault를 켠 뒤 다시 실행한다. `dev-db` 요약의 `GitHub variable CONSOLE_ORIGIN (environment dev)` 문구: GitHub dev 환경 변수를 넣거나, 요약의 `reason=` 코드를 보고 3-5의 3번 형식(소문자, 점 포함, 끝 `/`·경로·포트·`@`·IP·공백 없음)으로 고친 뒤 `dev-db`를 Run workflow로 다시 실행한다. Vercel 변수가 아니다. `migrations were applied, tick was not registered`: 마이그레이션은 이미 적용됐다. 단계 로그의 psql 오류를 보고 이 표의 해당 행을 따른다. `DEV_DIRECT_URL` 문구: `docs/SETUP-SUPABASE.md` 4단계대로 시크릿을 다시 넣는다. `sslmode` 문구: 시크릿 주소 끝을 `?sslmode=require`로 바꿔 다시 저장하고 `dev-db`를 Run workflow로 새로 실행한다(Re-run은 거부된다). `psql was not found`: 허브에 알린다(러너 문제). 어느 경우든 틱 작업(cron)은 바뀌지 않았다(마이그레이션은 이미 적용됐을 수 있다) |
| `lastStatus`가 `ERROR` | 허브에 그 행의 `name`과 시각을 알린다. 값(비밀)은 보내지 않는다 |

### 배경 (읽지 않아도 된다)

#### [에이전트] 완료: 배포 워크플로 (#46, D-53)

워크플로 파일은 `.github/workflows/deploy-console.yml`이다.

실행 조건:

- `main` 병합 후 `ci`가 성공하면 자동 실행(`workflow_run`). 콘솔 경로(`apps/`, `packages/`, `tools/vercel-cli/`, `package*.json`, 이 워크플로 파일)가 바뀐 커밋만 배포하고 나머지는 건너뛴다. 수동 실행(`workflow_dispatch`)도 된다
- 자동 실행은 `ci`가 이 저장소의 `main` push에서 성공했을 때만, 그 커밋(`head_sha`)을 배포한다
- `main`에서만
- 환경 `production`(필수 승인자는 사람이 Settings → Environments에서 제거할 수 있다. 환경 이름은 바꾸지 않는다)
- 권한 `contents: read`

워크플로 순서:

1. `npm ci --ignore-scripts`
2. 고정된 Vercel CLI 설치(`tools/vercel-cli`)
   - 정확한 버전 + 락파일
   - `npm ci --ignore-scripts`
   - 토큰 없이
3. `vercel pull --yes --environment=production`
   - 토큰은 환경변수 `VERCEL_TOKEN`으로만 준다.
   - 토큰은 pull·deploy 단계에만 준다.
4. 받은 `.vercel/.env.production.local`을 `check-console-deploy-env.mjs`로 검사한다. 값은 출력하지 않는다.
5. **비밀 제거**: `strip-deploy-env.mjs`가 `CONSOLE_ORIGIN`·`TRUSTED_PROXY`·`NEXT_PUBLIC_*`만 남긴다.
6. `vercel build --prod`(토큰 없음)
7. `vercel deploy --prebuilt --prod`
8. 스모크 검사(`.github/scripts/smoke-console.mjs`)
   - `/login` 200·mock 표식 없음
   - CSP에 nonce가 있고 script-src에 `'unsafe-inline'` 없음
   - 인증 없는 `POST /api/internal/tick`이 401
   - 503이면 `TICK_SECRET` 미설정이라 실패

> **참고** 받은 환경 파일은 실패해도 지운다.

> **참고** `next build`는 mock 없이 돈다.

#### 남는 위험(R4)

- 받은 환경 파일에는 `DATABASE_URL`·`SESSION_SECRET`·`TICK_SECRET`·`VERCEL_OIDC_TOKEN`이 들어 있다.
- 받은 직후 검사·비밀 제거 두 단계가 돈다. 이 둘은 저장소의 검증된 스크립트만 쓴다.
- 그 뒤에야 빌드(저장소·npm 코드)가 돈다. 빌드에는 비밀이 없다.
- `npm ci`·CLI 설치는 pull **앞**이라 토큰을 보지 못한다.

> **주의** 같은 러너에서 pull~제거 사이에 도는 코드는 우리 스크립트뿐이어야 한다. 단계를 추가할 때 지킨다.

> **주의** 운영 비밀 회전 주기를 둔다. 의심되면 `SESSION_SECRET`·`TICK_SECRET`·토큰을 바꾼다.

> **주의** 배포 승인자는 워크플로 변경 PR을 같은 기준으로 본다.

## 4단계 — AWS 중앙 계정(서울) [에이전트 템플릿 → 사람 배포]

끝나면: 중앙 AWS 계정(서울)에 수집 Lambda·큐·알람 엔진이 떠 있다. 콘솔(Vercel)이 명령 큐에 보낼 수 있다. 고객 스택에 넣을 값 세 개(`CentralRoleArn`, `CentralBusArn`, `WebhookUrl`)를 손에 쥔다.

에이전트 몫(템플릿과 배포 워크플로, #47)은 끝났다. 남은 것은 아래 **[사람]** 절차다. 한 번만 한다. 순서대로 한다. 반나절쯤 잡는다(한도 상향 대기 포함).

준비물:

- 중앙 AWS 계정에 SSO·MFA로 들어갈 수 있는 관리자 권한. 리전은 **서울(ap-northeast-2)**.
  - PoC 동안은 회사 CT 조직 안의 사용자 본인 계정(`dev` 프로필)을 중앙 계정으로 쓴다(D-57). 등록 방법: `docs/SETUP-WINDOWS.md` 4-1. 중앙은 어느 계정에든 옮길 수 있게 만든다(D-58).
- 3단계가 끝난 Vercel 프로젝트(팀 슬러그와 프로젝트 이름을 안다)
- GitHub 저장소 관리자 권한

> **주의** AWS 콘솔과 본인 터미널 작업은 사람이 SSO·MFA로 한다. 에이전트에게 시키지 않는다.

> **주의 — 중앙 계정 운영 규칙** 엔진 실행 역할이 곧 고객이 신뢰하는 중앙 역할이다(PoC 결정).
> - 그래서 이 계정에는 다른 Lambda·워크로드를 두지 않는다.
> - `iam:PassRole`로 이 역할을 넘길 수 있는 주체를 배포 역할로 한정한다.
> - 개발 계정에서 먼저 확인한다: 중앙 역할 신뢰의 `aws:SourceAccount` 조건이 Lambda 실행에 문제를 일으키지 않는지(함수가 역할을 맡아 시작되는지).

### 4-1. [사람] AWS 준비: 버스·OIDC·배포 역할·한도 (1시간)

어디서: AWS 콘솔(중앙 계정, 서울). 5번만 Vercel 대시보드와 같이 본다.

- [ ] **버스 스택**

1. 언제: 아직 없으면. CloudFormation의 스택 목록에 `alarmops-central-bus`가 있으면 건너뛴다.
2. 값: `infra/aws/central-bus.yaml`을 스택 `alarmops-central-bus`로 올린다.
   - AWS 콘솔의 CloudFormation에서 새 스택을 만들고, 템플릿 파일로 저장소의 `infra/aws/central-bus.yaml`을 올린다.
   - 스택 이름: 정확히 `alarmops-central-bus`
   - 파라미터: `BusName`은 기본값 `alarmops-central` 그대로. 허용 목록 파라미터는 없다(D-68). 허용된 계정이 없으면 아무 고객도 이벤트를 넣지 못한다.
   - 확인: 스택 상태가 생성 완료이고 출력에 `CentralBusArn`, `BusName`이 보인다.
   - 참고: 이 스택은 버스만 만든다. 계정은 연결 확인이 통과하면 전용 함수가 `acct-<12자리>` 문장으로 넣는다(7-4). 비상용 수동 경로는 `bus-allowlist` 워크플로다.

- [ ] **부트스트랩 스택 `alarmops-central-bootstrap`**(OIDC 공급자 두 개, SAM 아티팩트 버킷, 경계 정책, 배포 역할 두 개와 그 관리형 정책 5개, 버스 허용 목록 함수와 전용 역할을 한 번에)

3. 어디서: CloudFormation 콘솔(중앙 계정, 서울). 손으로 IAM 리소스를 만들지 않는다. 클릭 순서와 파라미터는 `infra/aws/deploy-role-policy.md` 5절이 정본이다. 요약은 다음과 같다.
   1. 스택 생성 → 템플릿 파일 업로드: `infra/aws/central-bootstrap.yaml`. 이 템플릿은 중앙 역할 3개를 import용으로 갖고 있어, `alarmops-central`이 그 역할을 이미 만든 계정에서는 생성·일반 업데이트가 `AlreadyExists`로 실패한다. 새 계정도 #135 PR-3 병합 전까지 이 템플릿을 올리면 central 배포가 `AlreadyExists`로 실패한다. **IMPORT H2(4-1 H0 9번)를 아직 안 한 계정은 9번을 먼저 하고, 그 뒤 bootstrap 갱신은 4-1 10번으로 한다**
   2. 스택 이름: 정확히 `alarmops-central-bootstrap`
   3. 파라미터
      - `GitHubOidcProviderArn`, `VercelOidcProviderArn`, `SamArtifactBucketName`: 이 계정에 이미 있으면(예: PoC 계정에서 손으로 만들어 둔 것) ARN이나 이름을 넣는다. 비워 두면 스택이 새로 만든다. 새 계정은 비워 둔다.
      - `VercelTeamSlug`(항상 필수, 공급자를 넘겨도 비우지 않는다)와 `VercelProjectName`(기본값 없음, 필수): `alarmops-central`의 같은 이름 파라미터와 같은 값
      - 나머지는 기본값(`SesIdentityArn`·`SesFromAddress`는 함께 넣거나 함께 비운다, `EngineDbSecretName`·`RemediationExecution`은 `alarmops-central`과 같은 값). `BusAllowlistDenyAccountIds`(D-68)도 비워 둔다: 중앙 계정은 항상 허용 목록 추가·제거가 거부되고(`DENIED_ACCOUNT`), 이 값은 추가로 거부할 계정(12자리, 쉼표 구분)이다. 거부 목록 계정을 빼려면 수동 `bus-allowlist` `action=remove`를 쓴다
   4. 마지막 화면의 **IAM 승인 체크**(`CAPABILITY_NAMED_IAM`)를 켜고 생성. 종료 방지를 켠다.
   5. 출력에서 `DeployCentralRoleArn`, `DeployBusRoleArn`, `VercelOidcProviderArn`, `SamArtifactBucketName`을 확인한다(4-2의 스크립트가 읽어 변수로 넣는다).
   - 확인: 상태 `CREATE_COMPLETE`.
   - 이미 손으로 만든 경계 정책·역할이 있으면 이름이 겹쳐 생성이 실패한다. 지우고 스택으로 만든다(`deploy-role-policy.md` 5-3). 공급자와 버킷은 지우지 않고 파라미터로 넘긴다.
   - 이 스택은 배포 역할이 고칠 수 없다(`deploy-role-policy.md` 5-5). 갱신은 사람이 한다. 버스 허용 목록 함수·전용 역할 `AlarmOpsBusAllowlist`도 이 스택에 있고 배포 역할이 못 바꾼다(`DenyBusAllowlistAnchor`, 같은 문서 3-3).
   - 버스 스택(1~2번)은 이 스택에 합치지 않는다. `AlarmOpsDeployBus`가 아직 그 스택의 `UpdateStack` 권한을 갖기 때문이다(후속 정리).

   스택이 만드는 배포 역할의 요약:
   - 배포 역할 `AlarmOpsDeployCentral`: 신뢰 `sub` = `repo:<GITHUB_REPO_SUBJECT>:environment:central`(와일드카드 금지. `<GITHUB_REPO_SUBJECT>`는 GitHub가 보내는 불변 ID 형식 `owner@ID/repo@ID`, 이 저장소는 `hkjs96@75015048/alarmops@1451138684`), 최대 세션 1시간. 권한은 `infra/aws/README.md`의 "실행과 사람이 하는 일" 범위다.
     - CloudFormation: 스택 `alarmops-central`, 변환 `AWS::Serverless-2016-10-31`, `GetTemplate`
     - SAM 아티팩트 버킷: 객체 쓰기와 `s3:GetObject`
     - 이 스택이 만드는 리소스의 생성·변경: Lambda, SQS, Events, Logs, Secrets Manager(값 없이), CloudWatch 알람, API Gateway v2
     - `AlarmOpsCentral-*`와 `alarmops-central-*` 역할의 생성·변경. 만들 때마다 경계 정책을 붙여야 한다(`iam:PermissionsBoundary` 조건)
     - `iam:PassRole`: `AlarmOpsCentral-Engine`과 SAM 함수 역할에만, `iam:PassedToService=lambda.amazonaws.com` 조건으로
     - 버스 스택은 `DescribeStacks`만
   - **권한 경계 필수**: 경계 안에는 이 템플릿의 역할이 실제로 쓰는 서비스만 넣는다(sqs, secretsmanager 읽기, logs, `sts:AssumeRole`, `ses:SendEmail`). events는 뺐고 lambda는 버스 허용 목록 함수 호출 하나(`lambda:InvokeFunction`)만 넣었다(`deploy-role-policy.md` 2절). `AssumeRemediatorCaller`는 상한일 뿐이고 실제 허용은 `RemediationEnabled`일 때만 만든다.
   - **신뢰 정책 변경의 우회 위험은 수용했다(D-57).** 기존 역할의 신뢰 정책을 바꾸는 권한(`iam:UpdateAssumeRolePolicy`)이 없고(임시 권한 절차도 없앴다, #135), 새 역할 생성(`CreateRole`)으로 임의 신뢰를 만드는 경로와 비앵커 `AlarmOpsCentral-*`·`alarmops-central-*` 역할을 `DeleteRole`로 지우고 다시 만드는 경로는 D-57 수용 위험으로 남는다(새 역할의 권한 상한은 권한 경계다). 보완책(CloudTrail 알림, plan 승인 전 본문 확인)은 `deploy-role-policy.md` 3-2·4·4-1·4-2절에 있고, 고객이 신뢰하는 역할 3개는 bootstrap 갱신으로만 바꾼다. **CloudTrail 알림 규칙은 실고객 연결 전 필수다**(구현은 파일럿 전 이슈).
   - 버스 허용 목록 역할 `AlarmOpsDeployBus`: 신뢰 `sub` = `repo:<GITHUB_REPO_SUBJECT>:environment:central-bus`. `bus-allowlist` 전용이다. 중앙 배포 역할에는 버스 스택 `DescribeStacks`만 둔다.
   - 배포 권한은 인라인이 아니라 **고객 관리형 정책**이다(`AlarmOpsDeployCentral-Cfn`·`-Iam`·`-Services`, `AlarmOpsDeployBus`). ISMS-P 감사에서 버전 이력과 독립 검토를 위해서이고 정책 하나는 6,144자 한도라 3개로 나눴다. 기존 스택을 갱신하면 인라인 정책은 삭제되고 관리형 정책이 붙는다(`deploy-role-policy.md` 5절).
   - 정책 JSON(신뢰, 권한, 경계)의 정본은 `deploy-role-policy.md`이고, 템플릿이 같은 내용을 만든다(`infra/test/test_central_bootstrap.py`가 비교한다).
   - **H0: `DenyTrustAnchorRoles`를 반영하는 부트스트랩 갱신(이미 올린 스택, 1회, #135 PR-2a 병합 뒤).** 사람이 실행한다. 배포 역할 정책(`-Iam`)에 중앙 역할 3개(`AlarmOpsCentral-Engine`·`-RemediatorCaller`·`-VercelConsole`)를 거부하는 문장이 더해진다. 이 갱신 전에는 그 Deny가 계정에 없다.
     1. 어디서: **중앙 계정**, CloudFormation 콘솔, **서울**, SSO 로그인(별도 터미널·브라우저). 에이전트는 하지 않는다.
     2. 스택 `alarmops-central-bootstrap` → 업데이트 → Replace existing template → `infra/aws/central-bootstrap.yaml`. 파라미터는 **전부 이전 값**으로 둔다(바꾸지 않는다). 이 H0는 **PR-2b(#414) 병합 전**에만 성립한다. PR-2b가 필수 파라미터 `VercelProjectName`을 더하므로, 병합 뒤에는 "전부 이전 값"이 불가능하고 일반 업데이트가 실패한다.
     3. 변경 세트를 만들고 실행 전에 읽는다. **`AlarmOpsDeployCentral-Iam` 관리형 정책(`AWS::IAM::ManagedPolicy`) 한 건의 `Modify`만** 있어야 하고 `Replacement`가 `False`여야 한다. 그 밖의 줄이 하나라도 있거나 `Replacement`가 `True`이면 **실행하지 말고 변경 세트를 삭제한다**(스택 갱신 조건이 다르니 멈추고 알린다).
     4. 실행 뒤 `UPDATE_COMPLETE`를 확인하고 증거를 PR에 붙인다(조회만 한다).
        ```bash
        # 사람이 SSO 세션에서만. P는 중앙 계정 프로필 이름이다(PoC는 dev, 다르면 바꾼다). 꺾쇠 자리표시자는 쓰지 않는다.
        P=dev
        A=$(aws sts get-caller-identity --query Account --output text --profile $P | tr -d '\r')
        ROLE=arn:aws:iam::$A:role/AlarmOpsDeployCentral
        # (a) 인라인 정책이 남아 있지 않다(옛 임시 권한 절차의 잔재 확인): PolicyNames가 빈 목록(남아 있으면 `deploy-role-policy.md` 4장대로 지운다)
        aws iam list-role-policies --role-name AlarmOpsDeployCentral --profile $P
        # (b) 붙은 관리형 정책이 -Cfn·-Iam·-Services인지 본다
        aws iam list-attached-role-policies --role-name AlarmOpsDeployCentral --profile $P
        # (c) 15줄(5동작 x 3역할) 모두 explicitDeny. 리소스별 결과는 ResourceSpecificResults에 나온다
        aws iam simulate-principal-policy --policy-source-arn "$ROLE" \
          --action-names iam:UpdateAssumeRolePolicy iam:PutRolePolicy iam:DeleteRole iam:UpdateRole iam:AttachRolePolicy \
          --resource-arns arn:aws:iam::$A:role/AlarmOpsCentral-Engine arn:aws:iam::$A:role/AlarmOpsCentral-RemediatorCaller arn:aws:iam::$A:role/AlarmOpsCentral-VercelConsole \
          --query 'EvaluationResults[].ResourceSpecificResults[].[EvalResourceName,EvalResourceDecision]' --output table --profile $P
        ```
     5. H0 뒤부터 deploy-central은 이 세 역할을 바꿀 수 없다. 이 역할을 바꾸는 `central.yaml` 변경(예: `VercelConsole` 인라인 정책)을 올리면 `apply`가 `AccessDenied`로 실패하고 `UPDATE_ROLLBACK_FAILED`가 될 수 있다. 알아보는 법과 복구는 아래 "막혔을 때" 표 `UPDATE_ROLLBACK_FAILED` 행. #135 PR-3 병합 뒤에는 `central.yaml`에 이 세 역할이 없다(아래 9번, 역할 변경은 부트스트랩 갱신으로만).
     6. **#135 PR-2b 병합 뒤 경고: IMPORT 전 계정은 부트스트랩을 갱신하지 않는다.** 이 PR이 `central-bootstrap.yaml`에 역할 3개를 import용으로 더했다. 이 역할은 지금 `alarmops-central` 스택이 갖고 있으므로 갱신하면 `AlreadyExists`로 실패하고 변경 세트가 롤백된다. IMPORT H2(9번) 전 계정은 9번을 먼저 한다. IMPORT H2 뒤 bootstrap 갱신은 10번이다. H0 완료를 먼저 확인한다: 위 4번의 `explicitDeny` 증거가 PR-2a 본문에 있어야 한다. 새 계정은 이 템플릿이 역할 3개를 만들고(central보다 먼저 올린다) `central.yaml`은 이름으로만 가리키므로 `AlreadyExists`는 나지 않는다.
     7. **PR-3 병합 전 사람 작업(기준 저장 H1, Retain 확인 H1b).** #135 PR-3 병합 직전에 한다. 둘 다 조회만 한다. 명령은 Git Bash이고, `P`는 중앙 계정 프로필 이름이다(PoC는 `dev`). 결과 파일은 **저장소 밖**에 두고 올리지 않는다.
        ```bash
        P=dev
        R=ap-northeast-2
        D=$HOME/alarmops-h1
        mkdir -p "$D"
        # H1: 세 역할의 현재 모습을 저장한다(롤백·대조 기준)
        for n in AlarmOpsCentral-Engine AlarmOpsCentral-RemediatorCaller AlarmOpsCentral-VercelConsole; do
          aws iam get-role --role-name $n --query Role --profile $P > "$D/h1-$n.json"
          aws iam get-role --role-name $n --query Role.AssumeRolePolicyDocument --profile $P > "$D/h1-$n-trust.json"
          aws iam list-role-policies --role-name $n --profile $P > "$D/h1-$n-policies.json"
          for pn in $(aws iam list-role-policies --role-name $n --query PolicyNames --output text --profile $P | tr -d '\r'); do
            aws iam get-role-policy --role-name $n --policy-name $pn --profile $P > "$D/h1-$n-policy-$pn.json"
          done
        done
        ls -l "$D"
        # H1b: 지금 배포돼 있는 alarmops-central 템플릿에서 세 역할이 Retain인지 본다
        aws cloudformation get-template --stack-name alarmops-central --template-stage Original --query TemplateBody --output text --profile $P --region $R > "$D/live-central.yaml"
        for id in CentralRole RemediatorCallerRole VercelConsoleRole; do
          echo "== $id"; grep -n -A6 "^  $id:" "$D/live-central.yaml" | grep -E "DeletionPolicy|UpdateReplacePolicy"
        done
        ```
        - H1 통과: 역할마다 `get-role` 파일과 `-trust.json`(신뢰 정책만)이 생겼고, 인라인 정책 이름마다 `get-role-policy` 파일이 있다(엔진 `engine`, RemediatorCaller `assume-customer-remediator`, Vercel `console`).
        - H1b 통과: **세 역할 모두 `DeletionPolicy: Retain`과 `UpdateReplacePolicy: Retain` 두 줄이 나온다(모두 6줄)**. 하나라도 빠졌거나 파일이 비어 있으면 **PR-3을 병합하지 않는다**(템플릿이 JSON으로 저장돼 `grep`이 못 찾는 경우는 `--output json`으로 다시 받아 눈으로 확인한다). 변경 세트로는 보이지 않고 central 적용이 자동이라 이 확인이 유일한 사전 관문이다. 결과를 PR-3 본문 체크리스트에 적는다.
     8. **PR-3 병합 뒤 deploy-central plan 승인 시점.** PR-3을 병합하면 deploy-central이 `alarmops-central`에 변경 세트를 만들고 `plan` 요약에서 멈춰 승인을 기다린다. **변경 세트가 `alarmops-central`의 `Remove` 3건(`CentralRole`, `RemediatorCallerRole`, `VercelConsoleRole`)뿐이어야 승인한다.** 다른 줄(`Modify`·`Replacement` 포함)이 하나라도 있으면 **승인하지 말고 멈추고 알린다**. 승인·성공 뒤에 아래 9번(IMPORT H2)으로 간다.
        - H1을 이 판 이전 명령으로 했다면(`-trust.json`이 없다면) 아래 한 줄만 다시 실행한다(조회만, `P`·`D`는 위 H1과 같다).
          ```bash
          for n in AlarmOpsCentral-Engine AlarmOpsCentral-RemediatorCaller AlarmOpsCentral-VercelConsole; do aws iam get-role --role-name $n --query Role.AssumeRolePolicyDocument --profile $P > "$D/h1-$n-trust.json"; done
          ```
     9. **IMPORT H2 절차(#135 PR-3 병합 → 위 8번 승인·deploy-central 성공 뒤, 한 번).** 목적: 역할 3개를 `alarmops-central-bootstrap` 스택으로 가져온다. 역할 이름·ARN·신뢰 정책이 그대로라 고객 스택과 Vercel 변수는 바뀌지 않는다.
        - **PR-3 배포 뒤 IMPORT 전 구간(고아 구간).** PR-3 배포가 끝나면 세 역할은 **어느 스택에도 속하지 않는다**(`alarmops-central`에서 빠졌고 `Retain`이라 역할은 남으며, bootstrap에는 아직 안 들어왔다). 역할은 그대로 동작하므로 엔진·콘솔·고객 신뢰는 영향이 없다. 이 구간에서 배포 역할은 H0의 `DenyTrustAnchorRoles` 때문에 역할을 바꾸거나 지울 수 없다. 이 구간에는 bootstrap 일반 업데이트도, `central.yaml`에서 이 역할을 다시 정의하는 변경도 하지 않는다. 실고객 연결 전에 IMPORT H2를 끝낸다.
        - 사전 확인(조회만).
          ```bash
          P=dev
          R=ap-northeast-2
          # 세 역할이 central 스택 리소스에 더는 없다(출력이 비어 있어야 한다. SAM이 만든 *FunctionRole은 이 조건에 안 걸린다)
          L1=$(aws cloudformation list-stack-resources --stack-name alarmops-central --query "StackResourceSummaries[?LogicalResourceId=='CentralRole' || LogicalResourceId=='RemediatorCallerRole' || LogicalResourceId=='VercelConsoleRole'].LogicalResourceId" --output text --profile $P --region $R | tr -d '\r'); [ -z "$L1" ] || echo "STOP: central still lists a trust-anchor role"
          # 역할은 살아 있다
          aws iam get-role --role-name AlarmOpsCentral-Engine --query Role.Arn --output text --profile $P
          aws cloudformation describe-stacks --stack-name alarmops-central-bootstrap --query 'Stacks[0].StackStatus' --output text --profile $P --region $R
          ```
          앞의 목록이 비어 있고, 역할이 조회되고, bootstrap 상태가 `*_COMPLETE`여야 한다. 아니면 멈춘다.
        - 파라미터(**하나라도 빠지면 OIDC 공급자·버킷이 기본값으로 돌아간다**). bootstrap의 기존 파라미터는 전부 `UsePreviousValue=true`, 새 파라미터 5개(`EngineDbSecretName`, `RemediationExecution`, `VercelProjectName`, `SesIdentityArn`, `SesFromAddress`)는 `alarmops-central`의 현재 값(`aws cloudformation describe-stacks --stack-name alarmops-central --query 'Stacks[0].Parameters'`)과 같게 넣는다.
          ```bash
          ARGS=()
          for k in $(aws cloudformation describe-stacks --stack-name alarmops-central-bootstrap --query 'Stacks[0].Parameters[].ParameterKey' --output text --profile $P --region $R | tr -d '\r'); do
            ARGS+=("ParameterKey=$k,UsePreviousValue=true")
          done
          for k in EngineDbSecretName RemediationExecution VercelProjectName SesIdentityArn SesFromAddress; do
            v=$(aws cloudformation describe-stacks --stack-name alarmops-central --query "Stacks[0].Parameters[?ParameterKey=='$k'].ParameterValue | [0]" --output text --profile $P --region $R | tr -d '\r')
            [ "$v" = "None" ] && v=""
            ARGS+=("ParameterKey=$k,ParameterValue=$v")
          done
          printf '%s\n' "${ARGS[@]}"
          # 두 스택에서 같아야 하는 값을 나란히 본다
          for k in ResourcePrefix PermissionsBoundaryName VercelTeamSlug; do
            for st in alarmops-central alarmops-central-bootstrap; do
              echo "$k $st $(aws cloudformation describe-stacks --stack-name $st --query "Stacks[0].Parameters[?ParameterKey=='$k'].ParameterValue | [0]" --output text --profile $P --region $R)"
            done
          done
          ```
          `printf` 목록에서 bootstrap 기존 파라미터가 모두 `UsePreviousValue=true`로, 새 5개가 값과 함께 나오는지 본다(`VercelProjectName`이 비면 안 된다). `ResourcePrefix`·`PermissionsBoundaryName`·`VercelTeamSlug`는 두 스택 값이 같아야 하고 다르면 중단한다. `VercelOidcProviderArn`은 central 값이 곧 공급자 ARN이다. bootstrap이 공급자를 만든 계정이면 bootstrap 파라미터는 빈 값이고 출력 `VercelOidcProviderArn`이 같은 ARN인지 눈으로 본다.
        - **실행 전 대조(H1 저장본이 기대한 모습인지).** 변경 세트를 만들기 전에, H1에서 저장한 신뢰 정책을 `check_trust_principals.py`(deploy-central이 쓰는 같은 검사)로 확인하고 인라인 정책 문장 이름을 눈으로 본다. 저장소 루트에서 한다.
          ```bash
          A=$(aws sts get-caller-identity --query Account --output text --profile $P | tr -d '\r')
          VP=$(aws cloudformation describe-stacks --stack-name alarmops-central --query "Stacks[0].Parameters[?ParameterKey=='VercelOidcProviderArn'].ParameterValue | [0]" --output text --profile $P --region $R | tr -d '\r')
          # Windows Git Bash에는 python3가 없거나 Store 스텁일 수 있어 python도 찾는다. 인자는 상대 경로로 넘긴다(MSYS 경로 변환 회피).
          PY=$(command -v python3 || command -v python)
          REPO=$(pwd)
          cd "$D"
          "$PY" -I "$REPO/.github/scripts/check_trust_principals.py" "$A" "$VP" AlarmOpsCentral-Engine=h1-AlarmOpsCentral-Engine-trust.json AlarmOpsCentral-RemediatorCaller=h1-AlarmOpsCentral-RemediatorCaller-trust.json AlarmOpsCentral-VercelConsole=h1-AlarmOpsCentral-VercelConsole-trust.json
          cd "$REPO"
          for pair in AlarmOpsCentral-Engine:engine AlarmOpsCentral-RemediatorCaller:assume-customer-remediator AlarmOpsCentral-VercelConsole:console; do
            aws iam get-role-policy --role-name ${pair%%:*} --policy-name ${pair##*:} --query 'PolicyDocument.Statement[].Sid' --output text --profile $P
          done
          ```
          신뢰 검사가 세 역할 모두 PASS여야 한다. 문장 이름은 기대값과 같아야 한다: 엔진 `AssumeCustomerRoles NeverAssumeCustomerRemediator [AssumeRemediatorCaller] ConsumeAlarmCommands SendSyncCommands ReadEngineDbSecret Logs InvokeBusAllowlist`(`AssumeRemediatorCaller`는 `RemediationExecution=true`일 때만), RemediatorCaller는 이름 없는 문장 1개, Vercel `SendAlarmCommands ReadSlackBotToken [SendEmailFromVerifiedIdentity]`(SES를 켠 경우만). 하나라도 다르면 **멈춘다**(실행하지 않는다). 정책 값 전체의 대조는 아래 드리프트의 `ExpectedValue`·`ActualValue`가 한다.
        - **템플릿을 S3에 올린다.** `central-bootstrap.yaml`이 51,200바이트를 넘어(약 55KB) `--template-body file://`로는 거부된다. 부트스트랩이 만든 아티팩트 버킷(출력 `SamArtifactBucketName`, `central-bootstrap.yaml`의 `SamArtifactBucket`, 버전 관리·암호화·공개 차단)에 사람 프로필(`dev`)로 올린다. 버킷 정책은 비 TLS 거부뿐이라 사람 프로필이 쓸 수 있다. 접두어 `h2-import/`만 쓰고 끝나면 지운다(버전 관리 버킷이라 삭제 표시가 남는 것은 정상).
          ```bash
          B=$(aws cloudformation describe-stacks --stack-name alarmops-central-bootstrap --query "Stacks[0].Outputs[?OutputKey=='SamArtifactBucketName'].OutputValue | [0]" --output text --profile $P --region $R | tr -d '\r')
          echo "$B"
          aws s3 cp infra/aws/central-bootstrap.yaml "s3://$B/h2-import/central-bootstrap.yaml" --profile $P --region $R
          ```
          `echo`가 버킷 이름을 보여야 한다(`None`이면 멈춘다). 버킷을 못 쓰면 대신 콘솔 흐름을 쓴다: CloudFormation → 스택 `alarmops-central-bootstrap` → Stack actions → Import resources into stack → 템플릿 파일 업로드 → 가져올 리소스 3개 선택 → 파라미터는 위 `printf` 목록대로 → 변경 세트 요약이 아래와 같은 Import 3건뿐인지 확인한 뒤 실행.
        - IMPORT 변경 세트를 만든다. 가져올 리소스 목록은 `$D` 아래에 만들고(올리지 않는다) 그 폴더에서 명령을 돌린다.
          ```bash
          cd "$D"
          cat > import-h2.json <<'JSON'
          [
            {"ResourceType":"AWS::IAM::Role","LogicalResourceId":"CentralRole","ResourceIdentifier":{"RoleName":"AlarmOpsCentral-Engine"}},
            {"ResourceType":"AWS::IAM::Role","LogicalResourceId":"RemediatorCallerRole","ResourceIdentifier":{"RoleName":"AlarmOpsCentral-RemediatorCaller"}},
            {"ResourceType":"AWS::IAM::Role","LogicalResourceId":"VercelConsoleRole","ResourceIdentifier":{"RoleName":"AlarmOpsCentral-VercelConsole"}}
          ]
          JSON
          aws cloudformation create-change-set --stack-name alarmops-central-bootstrap --change-set-name import-trust-roles --change-set-type IMPORT --template-url "https://s3.$R.amazonaws.com/$B/h2-import/central-bootstrap.yaml" --resources-to-import file://import-h2.json --capabilities CAPABILITY_NAMED_IAM --parameters "${ARGS[@]}" --profile $P --region $R
          aws cloudformation wait change-set-create-complete --stack-name alarmops-central-bootstrap --change-set-name import-trust-roles --profile $P --region $R
          aws cloudformation describe-change-set --stack-name alarmops-central-bootstrap --change-set-name import-trust-roles --query 'Changes[].ResourceChange.[Action,LogicalResourceId,ResourceType]' --output text --profile $P --region $R
          ```
        - **`describe-change-set` 결과가 정확히 `Import` 3건뿐이어야 한다**: `Import CentralRole`, `Import RemediatorCallerRole`, `Import VercelConsoleRole`(타입 `AWS::IAM::Role`). 다른 Action(`Add`·`Modify`·`Remove`), 다른 리소스, 3건이 아닌 개수가 하나라도 있으면 **실행하지 않고 삭제한 뒤 멈추고 알린다**.
        - (a) 결과가 맞지 않을 때만: 변경 세트를 지우고 멈춘다.
          ```bash
          aws cloudformation delete-change-set --stack-name alarmops-central-bootstrap --change-set-name import-trust-roles --profile $P --region $R
          aws s3 rm "s3://$B/h2-import/central-bootstrap.yaml" --profile $P --region $R
          rm import-h2.json
          ```
        - (b) 결과가 맞을 때만: 실행하고 올린 템플릿과 목록 파일을 지운다.
          ```bash
          aws cloudformation execute-change-set --stack-name alarmops-central-bootstrap --change-set-name import-trust-roles --profile $P --region $R
          aws cloudformation wait stack-import-complete --stack-name alarmops-central-bootstrap --profile $P --region $R
          aws s3 rm "s3://$B/h2-import/central-bootstrap.yaml" --profile $P --region $R
          rm import-h2.json
          ```
        - 실행 뒤 **드리프트 감지**로 세 역할이 라이브와 같은지 본다. 스택 상태는 `IMPORT_COMPLETE`다.
          ```bash
          id=$(aws cloudformation detect-stack-drift --stack-name alarmops-central-bootstrap --query StackDriftDetectionId --output text --profile $P --region $R | tr -d '\r')
          aws cloudformation describe-stack-drift-detection-status --stack-drift-detection-id $id --query '[DetectionStatus,StackDriftStatus]' --output text --profile $P --region $R
          aws cloudformation describe-stack-resource-drifts --stack-name alarmops-central-bootstrap --stack-resource-drift-status-filters MODIFIED DELETED --query 'StackResourceDrifts[].[LogicalResourceId,StackResourceDriftStatus,PropertyDifferences[].[PropertyPath,ExpectedValue,ActualValue]]' --output json --profile $P --region $R
          ```
          첫 명령이 `DETECTION_COMPLETE`가 될 때까지 몇 번 다시 한다. 둘째 명령 결과는 **`CentralRole`(엔진 비밀 `Resource` 한 줄)과 `VercelConsoleRole`(Slack 토큰 비밀 `Resource` 한 줄)의 `MODIFIED`, 곧 비밀 ARN 두 줄(`-??????` 대 실제 접미사)뿐**이어야 하고 나머지는 모두 `IN_SYNC`다. 그 밖의 차이(신뢰 정책, 세션 시간, 경계, 다른 리소스)가 있으면 **중단하고 알린다**(역할 자체는 그대로라 급하지 않다). 차이가 비밀 ARN 접미사 한 줄뿐인지는 사람이 값을 읽지 않고 `drift`가 판정한다. CloudFormation은 차이를 정책 문서 전체 경로(`/Policies/0/PolicyDocument`, `ExpectedValue`·`ActualValue`는 정책 문서 JSON 전체)나 하위 경로(`…/Statement/N/Resource`)로 주고, `drift`는 두 형식을 모두 읽어 "Statement의 `Resource` 한 값이 `-??????` 대 6자 접미사"만 허용한다. 이어서 H1 저장본과 `get-role`의 신뢰 정책이 같은지 `trust-same`으로 본다(1단계 명령과 같은 방식, 키 순서·공백은 무시하고 `same`/`STOP:` 줄만 남는다).
        - 실패하면: IMPORT 변경 세트가 실패해도 역할은 그대로 있다. 변경 세트를 삭제하고 원인을 고친 뒤 처음부터 다시 한다. `IMPORT_COMPLETE` 뒤 되돌리는 일(역방향 import)은 사람이 알리고 정한다. 역할은 `Retain`이라 스택에서 빠져도 남는다.
        - 이후: 출력 3개와 파라미터 교정은 10번(PR-2c)에서 한다. 그 전까지 `CentralRoleArn` 등 세 출력은 `alarmops-central` 출력에서 읽는다(값은 이름으로 만든 문자열 ARN이라 그대로 맞다. 4-5). 10번 뒤에도 central 출력은 그대로 있고 bootstrap에 같은 값의 출력이 더해진다.
    10. **IMPORT 뒤 bootstrap 갱신 절차(#135 PR-2c 첫 1회, 이후 모든 갱신).** 목적: 처음에는 `VercelOidcProviderArn`·`VercelTeamSlug`를 `alarmops-central`과 같은 값(Team 공급자)으로 맞추고 역할 출력 3개(`CentralRoleArn`·`RemediatorCallerRoleArn`·`VercelConsoleRoleArn`)를 bootstrap에 더한다. 이후 갱신도 같은 순서를 쓴다. 허용 목록 Lambda(`<ResourcePrefix>-bus-allowlist`) 코드만 바뀐 PR도 병합 뒤 이 절차로 bootstrap(`alarmops-central-bootstrap`)을 갱신해야 반영된다. deploy-central은 bootstrap을 갱신하지 않는다(#444). 사람이 실행하고 에이전트는 하지 않는다. 변경 세트를 직접 만들고 실행하며(SAM CLI 배포는 쓰지 않는다), 실행 전에 `.github/scripts/bootstrap_update_check.py`가 파일을 읽어 PASS/FAIL을 낸다. 이 도구는 AWS를 부르지 않고 값은 찍지 않는다. 앞의 9번(IMPORT H2)이 끝나 스택 상태가 `IMPORT_COMPLETE`나 `UPDATE_COMPLETE`일 때만 한다.
        - 어디서: **중앙 계정**, Git Bash, SSO 로그인 세션, 저장소 루트. 변수는 아래와 같다. `D`는 7번 H1 저장본이 있는 폴더(저장소 밖)이고 검사 파일도 여기에 둔다(올리지 않는다). 변경 세트 이름 `CS`는 첫 1회에 `bootstrap-update-135-2c`이고, 다음 갱신은 `bootstrap-update-` 뒤에 날짜를 붙인다(`samcli-deploy`로 시작하는 이름은 도구가 거부한다).
          ```bash
          P=dev
          R=ap-northeast-2
          D=$HOME/alarmops-h1
          CS=bootstrap-update-135-2c
          REPO=$(pwd)
          PY=$(command -v python3 || command -v python)
          ```
        - 1단계 사전 확인(조회만). 첫 목록은 비어 있어야 하고 둘째 목록에는 세 역할이 나와야 한다. H1 파일은 JSON으로 읽혀야 하고(`--output json`이 기본이 아닌 프로필이면 7번의 저장본이 JSON이 아니라 여기서 멈춘다) 지금 신뢰 정책과 같아야 하며, `check_trust_principals.py`가 H1 파일 세 개에 PASS해야 한다(변경 세트를 만들기 전에 H1이 믿을 만한지 먼저 본다). `STOP:` 줄이 하나라도 나오거나 FAIL이면 **멈추고 알린다**. **STOP: 줄이 하나라도 나오면 아래로 가지 않는다**
          ```bash
          L1=$(aws cloudformation list-stack-resources --stack-name alarmops-central --query "StackResourceSummaries[?LogicalResourceId=='CentralRole' || LogicalResourceId=='RemediatorCallerRole' || LogicalResourceId=='VercelConsoleRole'].LogicalResourceId" --output text --profile $P --region $R | tr -d '\r'); [ -z "$L1" ] || echo "STOP: central still lists a trust-anchor role"
          L2=$(aws cloudformation list-stack-resources --stack-name alarmops-central-bootstrap --query "StackResourceSummaries[?LogicalResourceId=='CentralRole' || LogicalResourceId=='RemediatorCallerRole' || LogicalResourceId=='VercelConsoleRole'].LogicalResourceId" --output text --profile $P --region $R | tr -d '\r'); for r in CentralRole RemediatorCallerRole VercelConsoleRole; do case " $L2 " in *[[:space:]]"$r"[[:space:]]*) ;; *) echo "STOP: bootstrap does not list $r";; esac; done
          A=$(aws sts get-caller-identity --query Account --output text --profile $P | tr -d '\r')
          VP=$(aws cloudformation describe-stacks --stack-name alarmops-central --query "Stacks[0].Parameters[?ParameterKey=='VercelOidcProviderArn'].ParameterValue | [0]" --output text --profile $P --region $R | tr -d '\r')
          cd "$D"
          "$PY" -I -c "import json,sys; [json.load(open(f, encoding='utf-8')) for f in sys.argv[1:]]" h1-AlarmOpsCentral-Engine-trust.json h1-AlarmOpsCentral-RemediatorCaller-trust.json h1-AlarmOpsCentral-VercelConsole-trust.json || echo "STOP: an H1 file is not JSON"
          for n in AlarmOpsCentral-Engine AlarmOpsCentral-RemediatorCaller AlarmOpsCentral-VercelConsole; do
            aws iam get-role --role-name $n --query Role.AssumeRolePolicyDocument --output json --profile $P > "now-$n-trust.json"
            "$PY" -I "$REPO/.github/scripts/bootstrap_update_check.py" trust-same --expected "h1-$n-trust.json" --actual "now-$n-trust.json" >/dev/null && echo "same $n" || echo "STOP: $n differs from H1"
          done
          "$PY" -I "$REPO/.github/scripts/check_trust_principals.py" "$A" "$VP" AlarmOpsCentral-Engine=h1-AlarmOpsCentral-Engine-trust.json AlarmOpsCentral-RemediatorCaller=h1-AlarmOpsCentral-RemediatorCaller-trust.json AlarmOpsCentral-VercelConsole=h1-AlarmOpsCentral-VercelConsole-trust.json || echo "STOP: the H1 files do not pass the trust check"
          cd "$REPO"
          ```
        - 2~3단계 검사할 템플릿 복사와 두 스택 조회. 올리는 파일과 검사하는 파일을 같게 하려고 복사본 하나만 쓴다. 이어서 `params`를 돌린다. 값은 찍히지 않는다. 이 명령은 `bootstrap-args.json`을 PASS일 때만 만든다. **첫 1회(PR-2c)는 아래 `params`**(두 Vercel 키는 central 값, 나머지는 이전 값).
          ```bash
          cp infra/aws/central-bootstrap.yaml "$D/central-bootstrap.yaml"
          aws cloudformation describe-stacks --stack-name alarmops-central --query 'Stacks[0]' --output json --profile $P --region $R > "$D/central-stack.json"
          aws cloudformation describe-stacks --stack-name alarmops-central-bootstrap --query 'Stacks[0]' --output json --profile $P --region $R > "$D/bootstrap-stack.json"
          cd "$D"
          "$PY" -I "$REPO/.github/scripts/bootstrap_update_check.py" params --template central-bootstrap.yaml --bootstrap bootstrap-stack.json --central central-stack.json --write-args bootstrap-args.json
          cd "$REPO"
          ```
          **다음 갱신부터는 위 `params` 대신 아래 `--all-previous`를 쓴다**(모든 키가 이전 값이고 두 스택의 Vercel 두 키와 역할 출력이 같아야 PASS).
          ```bash
          cd "$D"
          "$PY" -I "$REPO/.github/scripts/bootstrap_update_check.py" params --template central-bootstrap.yaml --bootstrap bootstrap-stack.json --central central-stack.json --write-args bootstrap-args.json --all-previous
          cd "$REPO"
          ```
        - 4~7단계 템플릿 업로드, 변경 세트 생성, 대기, 내용 저장. 업로드는 아티팩트 버킷의 `bootstrap-update/`만 쓰고 끝나면 지운다. `--include-property-values`는 `describe-change-set`에만 쓴다(AWS CLI가 오래되면 신뢰 정책 값이 안 나와 아래 8단계가 FAIL한다).
          ```bash
          B=$(aws cloudformation describe-stacks --stack-name alarmops-central-bootstrap --query "Stacks[0].Outputs[?OutputKey=='SamArtifactBucketName'].OutputValue | [0]" --output text --profile $P --region $R | tr -d '\r')
          echo "$B"
          aws s3 cp "$D/central-bootstrap.yaml" "s3://$B/bootstrap-update/central-bootstrap.yaml" --profile $P --region $R
          cd "$D"
          aws cloudformation create-change-set --stack-name alarmops-central-bootstrap --change-set-name $CS --change-set-type UPDATE --template-url "https://s3.$R.amazonaws.com/$B/bootstrap-update/central-bootstrap.yaml" --parameters file://bootstrap-args.json --capabilities CAPABILITY_NAMED_IAM --profile $P --region $R
          aws cloudformation wait change-set-create-complete --stack-name alarmops-central-bootstrap --change-set-name $CS --profile $P --region $R
          aws cloudformation describe-change-set --stack-name alarmops-central-bootstrap --change-set-name $CS --include-property-values --output json --profile $P --region $R > changeset.json
          cd "$REPO"
          ```
          `echo`가 버킷 이름을 보여야 한다(`None`이면 멈춘다).
        - 8단계 `changeset` 검사. **첫 1회(PR-2c)의 기대 변경은 `VercelConsoleRole:Modify` 한 건뿐이다**(저장된 템플릿이 Global 신뢰로 그려져 있어, 파라미터를 Team 값으로 고치면 신뢰 정책이 지금 라이브(H1)와 같은 값으로 다시 쓰이는 Modify 한 건이 나온다). 도구는 변경 세트 이름, `Replacement`, 앵커 역할 3개(`CentralRole`·`RemediatorCallerRole`·`VercelConsoleRole`)의 속성이 신뢰 정책 말고는 그대로인지, 신뢰 정책이 H1과 의미상 같은지 본다. 다음 갱신은 그 PR 본문이 `--expect-change` 목록을 준다(변경이 없으면 목록 없음).
          ```bash
          cd "$D"
          "$PY" -I "$REPO/.github/scripts/bootstrap_update_check.py" changeset --change-set changeset.json --trust CentralRole=h1-AlarmOpsCentral-Engine-trust.json --trust RemediatorCallerRole=h1-AlarmOpsCentral-RemediatorCaller-trust.json --trust VercelConsoleRole=h1-AlarmOpsCentral-VercelConsole-trust.json --expect-change VercelConsoleRole:Modify
          cd "$REPO"
          ```
        - 9단계 (a) `changeset`이 FAIL일 때만: 실행하지 않고 지운 뒤 멈추고 알린다. 출력의 FAIL 줄(키 이름뿐)을 #135 댓글에 적는다.
          ```bash
          aws cloudformation delete-change-set --stack-name alarmops-central-bootstrap --change-set-name $CS --profile $P --region $R
          aws s3 rm "s3://$B/bootstrap-update/central-bootstrap.yaml" --profile $P --region $R
          ```
        - 10단계 (b) `changeset`이 PASS일 때만: 실행하고 올린 템플릿을 지운다.
          ```bash
          aws cloudformation execute-change-set --stack-name alarmops-central-bootstrap --change-set-name $CS --profile $P --region $R
          aws cloudformation wait stack-update-complete --stack-name alarmops-central-bootstrap --profile $P --region $R
          aws s3 rm "s3://$B/bootstrap-update/central-bootstrap.yaml" --profile $P --region $R
          ```
        - 11단계 드리프트. 허용하는 차이는 `CentralRole`·`VercelConsoleRole`의 비밀 ARN 접미사 각 한 줄뿐이다. 이 밖의 `MODIFIED`·`DELETED`는 FAIL이다.
          ```bash
          id=$(aws cloudformation detect-stack-drift --stack-name alarmops-central-bootstrap --query StackDriftDetectionId --output text --profile $P --region $R | tr -d '\r')
          aws cloudformation describe-stack-drift-detection-status --stack-drift-detection-id $id --query '[DetectionStatus,StackDriftStatus]' --output text --profile $P --region $R
          ```
          둘째 줄이 `DETECTION_COMPLETE`가 될 때까지 위 두 줄 가운데 `describe-stack-drift-detection-status`를 몇 번 다시 한다. 완료된 뒤에만 아래를 한다. `drift` 검사는 상태 파일(`drift-status.json`)이 `DETECTION_COMPLETE`이고 `alarmops-central-bootstrap`의 것이어야 PASS한다(목록이 비어 있어도 같다. 감지가 안 끝났거나 오래된 파일이면 FAIL).
          ```bash
          cd "$D"
          aws cloudformation describe-stack-drift-detection-status --stack-drift-detection-id $id --output json --profile $P --region $R > drift-status.json
          aws cloudformation describe-stack-resource-drifts --stack-name alarmops-central-bootstrap --stack-resource-drift-status-filters MODIFIED DELETED --output json --profile $P --region $R > drift.json
          "$PY" -I "$REPO/.github/scripts/bootstrap_update_check.py" drift --drifts drift.json --status drift-status.json
          cd "$REPO"
          ```
        - 12단계 H4(실행 뒤 확인, 조회만). 세 역할의 신뢰 정책을 H1과 `trust-same`으로 비교하고, 신뢰 검사를 H1과 같은 방식으로 돌리고, 역할이 bootstrap에만 있는지 보고, 마지막으로 `params --all-previous`를 다시 돌려 두 스택 값과 출력 3개가 같음을 본다. 모두 통과해야 끝이다. 마지막 `params`가 PASS여도 `NOTE: bootstrap has no output …` 줄이 나오면 출력이 아직 없다는 뜻이니 멈추고 알린다.
          ```bash
          A=$(aws sts get-caller-identity --query Account --output text --profile $P | tr -d '\r')
          VP=$(aws cloudformation describe-stacks --stack-name alarmops-central --query "Stacks[0].Parameters[?ParameterKey=='VercelOidcProviderArn'].ParameterValue | [0]" --output text --profile $P --region $R | tr -d '\r')
          cd "$D"
          for n in AlarmOpsCentral-Engine AlarmOpsCentral-RemediatorCaller AlarmOpsCentral-VercelConsole; do
            aws iam get-role --role-name $n --query Role.AssumeRolePolicyDocument --output json --profile $P > "after-$n-trust.json"
            "$PY" -I "$REPO/.github/scripts/bootstrap_update_check.py" trust-same --expected "h1-$n-trust.json" --actual "after-$n-trust.json" >/dev/null && echo "same $n" || echo "STOP: $n differs from H1"
          done
          "$PY" -I "$REPO/.github/scripts/check_trust_principals.py" "$A" "$VP" AlarmOpsCentral-Engine=after-AlarmOpsCentral-Engine-trust.json AlarmOpsCentral-RemediatorCaller=after-AlarmOpsCentral-RemediatorCaller-trust.json AlarmOpsCentral-VercelConsole=after-AlarmOpsCentral-VercelConsole-trust.json
          cd "$REPO"
          L1=$(aws cloudformation list-stack-resources --stack-name alarmops-central --query "StackResourceSummaries[?LogicalResourceId=='CentralRole' || LogicalResourceId=='RemediatorCallerRole' || LogicalResourceId=='VercelConsoleRole'].LogicalResourceId" --output text --profile $P --region $R | tr -d '\r'); [ -z "$L1" ] || echo "STOP: central still lists a trust-anchor role"
          L2=$(aws cloudformation list-stack-resources --stack-name alarmops-central-bootstrap --query "StackResourceSummaries[?LogicalResourceId=='CentralRole' || LogicalResourceId=='RemediatorCallerRole' || LogicalResourceId=='VercelConsoleRole'].LogicalResourceId" --output text --profile $P --region $R | tr -d '\r'); for r in CentralRole RemediatorCallerRole VercelConsoleRole; do case " $L2 " in *[[:space:]]"$r"[[:space:]]*) ;; *) echo "STOP: bootstrap does not list $r";; esac; done
          aws cloudformation describe-stacks --stack-name alarmops-central --query 'Stacks[0]' --output json --profile $P --region $R > "$D/central-stack.json"
          aws cloudformation describe-stacks --stack-name alarmops-central-bootstrap --query 'Stacks[0]' --output json --profile $P --region $R > "$D/bootstrap-stack.json"
          cd "$D"
          "$PY" -I "$REPO/.github/scripts/bootstrap_update_check.py" params --template central-bootstrap.yaml --bootstrap bootstrap-stack.json --central central-stack.json --write-args after-args.json --all-previous
          cd "$REPO"
          ```
        - 13단계: 결과(각 명령의 PASS/FAIL 줄)를 #135 댓글에 남긴다. 계정 ID·팀 슬러그·ARN은 가린다. diff·echo 출력(계정 ID, 버킷 이름, 신뢰 JSON)은 댓글에 올리지 않는다(검사 도구의 표 출력도 마찬가지다).
        - **실행이 실패해 `UPDATE_ROLLBACK_COMPLETE`가 되었을 때.** 롤백이 VercelConsole 신뢰를 이전 템플릿 값(Global)으로 되돌렸을 수 있다. 바로 위 12단계의 `get-role` 결과(`after-…-trust.json`)를 `"$PY" -I "$REPO/.github/scripts/bootstrap_update_check.py" trust-same --expected "h1-AlarmOpsCentral-VercelConsole-trust.json" --actual "after-AlarmOpsCentral-VercelConsole-trust.json" >/dev/null && echo "same VercelConsole" || echo "STOP: VercelConsole differs from H1"`로 H1과 비교한다(`$D`에서, 출력은 `>/dev/null`로 막고 `same`/`STOP:` 줄만 남긴다). 다르면 Vercel 로그인이 깨져 있으니 사람이 SSO 세션에서 H1을 되살리고 알린다. 그 뒤 10번을 처음부터 다시 한다. 이 복구는 VercelConsole만 다룬다. 앵커 3개 전체 복구는 범위 밖이다(Engine·RemediatorCaller가 H1과 다르면 되살리지 말고 멈추고 알린다). 복구 전에 H1 파일 세 개가 신뢰 검사를 통과해야 한다(`STOP:`이 나오면 복구하지 않는다).
          ```bash
          A=$(aws sts get-caller-identity --query Account --output text --profile $P | tr -d '\r')
          VP=$(aws cloudformation describe-stacks --stack-name alarmops-central --query "Stacks[0].Parameters[?ParameterKey=='VercelOidcProviderArn'].ParameterValue | [0]" --output text --profile $P --region $R | tr -d '\r')
          cd "$D"
          "$PY" -I "$REPO/.github/scripts/check_trust_principals.py" "$A" "$VP" AlarmOpsCentral-Engine=h1-AlarmOpsCentral-Engine-trust.json AlarmOpsCentral-RemediatorCaller=h1-AlarmOpsCentral-RemediatorCaller-trust.json AlarmOpsCentral-VercelConsole=h1-AlarmOpsCentral-VercelConsole-trust.json \
            && aws iam update-assume-role-policy --role-name AlarmOpsCentral-VercelConsole --policy-document file://h1-AlarmOpsCentral-VercelConsole-trust.json --profile $P \
            || echo "STOP: the H1 check failed or the write failed, check before retrying"
          ```
          위 명령은 `cd "$D"` 한 상태에서만 한다. `UPDATE_ROLLBACK_FAILED`는 아래 '막혔을 때' 표의 `UPDATE_ROLLBACK_FAILED` 행(업데이트 롤백 계속)을 따른다.
        - **PR을 되돌렸을 때(revert).** revert는 스택을 바꾸지 않는다. 출력을 빼려면 revert된 템플릿으로 10번을 `--all-previous`로 한다(변경 세트 Changes 0건이고 기대 목록은 없다). 파라미터는 Team 값 그대로 둔다. 이전 값(Global)으로 되돌리면 Vercel 로그인이 깨진다.
        - **범위 밖(이 절차는 기능을 더하지 않는다).** `EngineDbSecretName`·`PermissionsBoundaryName`·`ResourcePrefix`·`VercelProjectName` 값 변경, `SesIdentityArn`·`SesFromAddress` 값 교체와 켜기·끄기, `RemediationExecution` 값 변경, 앵커 역할 3개의 신뢰·인라인 정책·경계·이름·세션 시간 변경은 PR-2c 범위 밖이다. changeset이 FAIL하면 멈추고, 그 변경 PR이 기대 정책·신뢰 파일 절차를 가져온다. params가 두 스택 값 차이로 FAIL해도 같다. 새 파라미터 추가, `Replacement`, 앵커 역할의 `Add`·`Remove`·`Import`, bootstrap이 공급자를 만든 계정, 이번 교정 뒤 Vercel 발급자 모드 변경도 범위 밖이다.

- [ ] **Vercel 쪽 설정(D-49)**

4. 순서대로 한다. AWS 쪽 공급자는 위 스택이 만들었다.
   1. 어디서: Vercel 프로젝트 Settings → Security → Secure backend access with OIDC federation
   2. 발급자 모드는 **Global**이나 **Team** 어느 쪽이든 된다. 템플릿이 공급자 ARN에서 조건 키 접두사를 계산한다. Team이면 사람이 IAM에서 URL `https://oidc.vercel.com/<팀 슬러그>`, 대상 `https://vercel.com/<팀 슬러그>`로 공급자를 만들고 그 ARN을 `VercelOidcProviderArn`으로 쓴다(부트스트랩 스택은 Global만 만든다).
   3. 스택 파라미터 `VercelTeamSlug`가 이 팀 슬러그와 같은지 확인한다(공급자 대상이 `https://vercel.com/<팀 슬러그>`다). Team 모드면 공급자 ARN 끝의 `<팀 슬러그>`와 `central` 환경 비밀 `VERCEL_TEAM_SLUG`가 글자 그대로 같아야 한다. 다르면 `plan`의 "Check the required variables" 단계가 `::error::the Team provider path in VERCEL_OIDC_PROVIDER_ARN does not equal VERCEL_TEAM_SLUG`로 멈춘다(AWS 호출 전, `.github/scripts/check_vercel_oidc_params.py`). `VercelTeamSlug`(`central` 환경 비밀 `VERCEL_TEAM_SLUG`)는 **소문자·숫자·하이픈**만, 1~63자, 하이픈으로 시작하지 않는다(Vercel 팀 슬러그 형식). 대문자나 `_`가 있으면 스택 파라미터 패턴 위반이다.
   4. 공급자 ARN은 스택 출력 `VercelOidcProviderArn`이다. 이 값은 `central` 환경 비밀 `VERCEL_OIDC_PROVIDER_ARN`으로 사람이 넣는다(4-2의 4번 표, 스크립트는 넣지 않는다).
      - ARN 모양(Global): `arn:aws:iam::<중앙 계정 ID>:oidc-provider/oidc.vercel.com`
      - ARN 모양(Team): `arn:aws:iam::<중앙 계정 ID>:oidc-provider/oidc.vercel.com/<팀 슬러그>`(슬러그는 소문자·숫자·하이픈)

- [ ] **Service Quotas**

5. AWS 콘솔의 Service Quotas에서 Lambda 동시 실행 한도를 찾아 올린다.
   - 값: Lambda 동시 실행 한도를 올린다.
   - 확인: 계정 한도 140 이상
   - 이유: 새 계정 10이면 예약 동시성 설정이 실패한다. 기본 예약 합계가 40이다.
   - 상향 요청은 AWS가 승인할 때까지 기다려야 할 수 있다. 승인 전에는 4-3을 실행하지 않는다.

### 4-2. [사람] GitHub 환경과 변수 (스크립트 한 번, 10분)

> 설정 파일(`config/`, D-69): central은 연결됐다(#391, 4-5의 4번). 아래 표의 키 중 `config/dev.json`의 `pending`에 있는 것과 Vercel·부트스트랩 변수는 계속 이 절차로 넣는다. console은 #412로 연결됐다. `values`의 5키(`TRUSTED_PROXY`·`DATABASE_POOLER`·`GOOGLE_CLIENT_ID`·`BUS_ALLOWLIST_GUARD`·`AWS_PARTITION`)는 deploy-console이 넣는다. `pending` 키와 사람 입력 4키(`CONSOLE_ORIGIN`·`SSO_ALLOWED_DOMAINS`·`SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`)만 이 절차로 넣는다. 변수 분류는 `docs/CONFIG-VARIABLES.md`.

어디서: 본인 터미널(저장소 관리자 권한으로 `gh` 로그인, 본인이 연 SSO 세션). 환경은 CloudFormation으로 만들 수 없어서 스크립트로 한다.

> **참고 — GitHub 환경은 왜 여러 개인가** 배포 대상마다 환경을 따로 둔다. 환경은 세 가지 일을 한다. ① AWS·Vercel이 "이 이름의 환경에서 돈 작업"만 열쇠를 준다(OIDC 신뢰 `sub`). ② 배포 직전에 멈춰 사람 승인을 받는다. ③ 그 배포에만 쓰는 값·비밀을 담는다. 하나로 합치면 콘솔 배포를 승인한 작업이 AWS 열쇠까지 읽을 수 있어서 나눈다.
>
> | 환경 | 쓰는 워크플로 | 배포 대상 | 담는 것 | 만드는 곳 |
> |---|---|---|---|---|
> | `production` | `deploy-console` | 콘솔 → Vercel | Vercel 토큰·ID(비밀) | 3-2 |
> | `production-db` | `prod-db` | 운영 DB 마이그레이션 | DB 연결 주소(비밀) | `SETUP-PROD-DB.md` |
> | `central` | `deploy-central` | 엔진·수집 → AWS 중앙 계정 | 배포 역할 ARN, SAM 버킷 등(변수)과 계정·도메인을 가리키는 식별 값 5개(비밀) | 이 절 |
> | `central-bus` | `bus-allowlist` | 고객 허용 목록 → AWS 버스 | 버스 전용 역할 ARN(변수) | 이 절 |
>
> 값을 넣을 환경을 헷갈리지 않는다. 예: 비밀 `VERCEL_OIDC_PROVIDER_ARN`은 AWS 중앙 배포가 쓰므로 `production`이 아니라 `central`에 넣는다.

- [ ] **스크립트 실행**

1. 먼저 아무것도 호출하지 않는 `--dry-run`으로 본다.
   ```bash
   infra/scripts/setup-github-environments.sh --repo hkjs96/alarmops --reviewer <본인 GitHub ID> --from-stack --dry-run
   ```
2. 이어서 실제로 실행한다. `--from-stack`이 `aws cloudformation describe-stacks --query`로 4-1 스택 출력을 읽는다. 나머지 변수는 `--var 환경:이름=값`으로 준다. 식별 값 다섯 개(비밀)는 `--var`로 받지 않는다(스크립트가 거부한다). 6번에서 따로 넣는다.
   ```bash
   infra/scripts/setup-github-environments.sh --repo hkjs96/alarmops --reviewer <본인 GitHub ID> --from-stack \
     --var central:VERCEL_PROJECT_NAME=<Vercel 프로젝트 이름>
   ```
3. 스크립트가 하는 일
   - 환경 `central`, `central-bus`, `production`을 만든다. 필수 승인자는 본인 한 명이고, **Prevent self-review는 끈다**(승인자가 1인이다). 배포 브랜치는 사용자 지정 정책으로 `main`만 둔다.
   - 변수: `central`에 `CENTRAL_DEPLOY_ROLE_ARN`, `SAM_ARTIFACT_BUCKET`, `central-bus`에 `CENTRAL_BUS_DEPLOY_ROLE_ARN`(스택 출력에서). 두 역할 ARN은 서로 다르다. 스크립트는 비밀을 넣지 않는다. `central` 환경에는 `CENTRAL_BUS_DEPLOY_ROLE_ARN`을 두지 않는다.
   - 이미 있는 환경과 변수는 덮어쓴다(여러 번 실행해도 된다).
4. 변수·비밀 표(환경 `central`). 계정 ID·도메인이 드러나는 다섯 키는 비밀이다. 비밀은 로그에 `***`로 가려진다.

   | 이름 | 필수 | 값 |
   |---|---|---|
   | `CENTRAL_DEPLOY_ROLE_ARN` | 필수 | 스택 출력 `DeployCentralRoleArn`(스크립트가 넣음) |
   | `VERCEL_OIDC_PROVIDER_ARN` | 필수(비밀) | 스택 출력 `VercelOidcProviderArn`. `gh secret set VERCEL_OIDC_PROVIDER_ARN --repo hkjs96/alarmops --env central` |
   | `VERCEL_TEAM_SLUG` | 필수(비밀) | Vercel 팀 슬러그. `gh secret set VERCEL_TEAM_SLUG --repo hkjs96/alarmops --env central` |
   | `VERCEL_PROJECT_NAME` | 필수 | 3-1에서 만든 Vercel 프로젝트 이름(`--var`) |
   | `SAM_ARTIFACT_BUCKET` | 필수 | 스택 출력 `SamArtifactBucketName`(스크립트가 넣음) |
   | `ALARM_TOPIC_ARN` | 선택(5단계부터 사실상 필수) | DLQ가 비어 있지 않을 때, 감시자 오류·DB 연결 실패 때 알릴 SNS 주제 ARN(`--var`) |
   | `CENTRAL_BUS_NAME` | 선택 | 기본 `alarmops-central`. 버스 이름을 바꾸지 않았으면 넣지 않는다 |
   | `SES_IDENTITY_ARN`·`SES_FROM_ADDRESS` | 5단계부터 필수(비밀) | 1-2에서 적어 둔 값(D-52). `gh secret set SES_IDENTITY_ARN --repo hkjs96/alarmops --env central`와 `gh secret set SES_FROM_ADDRESS --repo hkjs96/alarmops --env central`로 둘을 같이 넣는다. 없으면 감시자가 매분 오류로 끝나고 Slack 알림도 나가지 않는다 |
   | `SSO_ALLOWED_DOMAINS` | 선택(이메일 사본을 쓰려면 필수, 비밀) | 요약 이메일 사본을 받을 수 있는 회사 도메인. 콘솔 Vercel의 `SSO_ALLOWED_DOMAINS`와 **같은 값**을 쉼표로만 구분해 넣는다(공백·`@`·`*` 불가, 템플릿 파라미터 `SsoAllowedDomains`). `gh secret set SSO_ALLOWED_DOMAINS --repo hkjs96/alarmops --env central`로 넣는다(값은 프롬프트로 입력). 처음 배포할 때 비워 두면 이메일 사본이 나가지 않는다(Slack은 영향 없음). 이 값은 설정 파일에 넣지 않고 이 환경 비밀로만 넣는다(D-69 보충). 끄려면 비밀을 지우고 `deploy-central`을 다시 실행한다. 빈 값이 명시돼 넘어가 스택 값도 비워진다(#391). |

5. 확인(6번 뒤에): `central` 환경의 Variables에 3개(`CENTRAL_DEPLOY_ROLE_ARN`·`VERCEL_PROJECT_NAME`·`SAM_ARTIFACT_BUCKET`)가, Secrets에 필수 2개(`VERCEL_OIDC_PROVIDER_ARN`·`VERCEL_TEAM_SLUG`)가 보이고 `central-bus`에 `CENTRAL_BUS_DEPLOY_ROLE_ARN`이 보인다. 하나라도 없으면 `plan`이 `Environment secret VERCEL_OIDC_PROVIDER_ARN is not set in the central environment`(비밀) 또는 `Environment variable for … is not set in the central environment`(변수)로 멈춘다. 비밀은 다시 읽을 수 없으므로 목록에 이름만 보인다.

- [ ] **비밀 값**(스크립트가 하지 않는다)

6. 식별 값 다섯 개(4번 표의 비밀)는 사람이 `gh secret set <이름> --repo hkjs96/alarmops --env central`로 넣는다(값은 프롬프트로 입력). 저장소 비밀로 넣으면 `central` 환경 규칙(main만)의 보호 밖이다. 저장소 비밀은 지우고 `--env central`로 다시 넣는다. 값의 출처는 표에 적었다.
7. `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`는 사람이 직접 `gh secret set <이름> --repo hkjs96/alarmops --env production`으로 넣는다(값은 프롬프트로 입력). 스크립트는 이름에 `TOKEN`·`SECRET`·`PASSWORD`·`PRIVATE`·`KEY`가 들어간 `--var`를 거부한다.

### 4-3. [사람] 배포 실행 (30분)

어디서: GitHub 저장소의 Actions

- [ ] **실행**

1. `main`에 병합하고 `ci`가 성공하면 `deploy-central`이 자동으로 시작한다(`infra/aws/`, `services/`, `packages/core/`, `packages/api/`, `packages/store-sql/`, `package*.json`, 워크플로 파일, `bundle_manifest.py`, `check_trust_principals.py`, `config/`, `.github/scripts/`의 `central-params.mjs`·`config-schema.mjs`·`check-config.mjs`가 바뀐 커밋만). 직접 하려면 Actions → `deploy-central` 실행, 브랜치는 `main`을 고른다. 바뀐 것이 없으면 변경 세트가 비어 `apply` 없이 성공으로 끝난다. 끝날 때까지 다른 PR을 `main`에 병합하지 않는다(병합하면 `deploy stopped:`로 멈출 수 있다. 아래 "막혔을 때 (4단계)").
2. `build`와 `checks`가 끝나면 `plan` 작업 승인을 누른다(`central` 환경의 필수 승인자를 제거했으면 승인 없이 진행한다).
3. `plan`이 끝나면 요약의 **IAM 변경 표**를 읽는다.
   - 표 제목은 `IAM changes (read these first)`다.
   - 볼 것: 역할 이름이 모두 `AlarmOpsCentral-`로 시작하거나 이 스택의 함수 역할이다. 모르는 IAM 리소스가 있으면 승인하지 않고 허브에 묻는다.
4. `apply` 작업 승인을 누른다.
   - 확인: 완료 요약의 출력표. 제목은 `alarmops-central outputs`다.
5. 출력표를 그대로 열어 둔다. 4-4와 4-5에서 쓴다. 출력은 ARN·URL·계정 ID뿐이고 비밀이 아니다.

> **참고** 첫 실행은 사람이 끝까지 지켜본다. 검증 단계는 실제 AWS에서만 확인할 수 있다.

### 4-4. [사람] DB 비밀 값 넣기 (15분)

어디서: 본인 터미널 또는 AWS 콘솔(Secrets Manager)

- [ ] **DB 비밀 값 넣기**

엔진용과 수집용은 서로 다른 DB 사용자다(D-56). 먼저 두 사용자를 만들고(`db/sql/roles.sql`), 그 사용자의 주소를 4-3 출력의 `EngineDbSecretArn`, `IngestDbSecretArn` 비밀에 넣는다. 소유자 주소는 넣지 않는다.

> **참고** 화면별 순서는 `docs/SETUP-PROD-DB.md` 6~7단계

> **주의** 개발 DB는 `dev-db`가 마이그레이션 뒤 `roles.sql`을 자동으로 실행한다. 운영은 `docs/SETUP-PROD-DB.md` 6단계.

> **참고 (11/24 실제로 해 본 순서)** 비밀 값 한 줄은 이렇게 만든다.
> 1. Supabase 프로젝트 맨 위 **Connect** → **Session pooler** 주소를 메모장에 복사한다.
> 2. `postgres.` → `alarmops_engine.`(수집은 `alarmops_ingest.`), `[YOUR-PASSWORD]` → 그 사용자 비밀번호(대괄호까지 지움), 끝에 `?sslmode=require`.
>    - 사용자 이름의 `.<프로젝트ID>`와 호스트(`aws-0`/`aws-1`, 리전)는 **Connect 화면 값 그대로** 둔다. 문서 예시 값을 쓰면 pooler가 거절하고 Postgres 로그에는 아무것도 남지 않는다. 엔진 로그에는 `engine init failed: OperationalError`만 보이고 콘솔 연결 확인은 "queued but no result"가 된다(11/25 실제).
> 3. 수집용은 포트를 `:5432` → `:6543`으로 바꾼다.
> 4. Secrets Manager(서울) → 비밀 → **비밀 값 검색** → **편집** → **일반 텍스트**에 임시 값을 지우고 붙인다. 메모장은 저장하지 않고 닫는다.

<!-- include: docs/SETUP-PROD-DB.md 6~7 -->

### 4-5. [사람] 출력값 연결 (10분)

어디서: Vercel 프로젝트의 환경변수 설정(Production) → GitHub Actions

- [ ] **출력값을 Vercel 환경변수(production)에**

1. 4-3의 출력표에서 값을 복사해 Vercel 환경변수(Production)에 넣는다.

   | Vercel 변수 | 출력표의 이름 |
   |---|---|
   | `ALARM_COMMANDS_QUEUE_URL` | `AlarmCommandsQueueUrl` |
   | `ALARM_COMMANDS_EXPECTED_ACCOUNT` | `CentralAccountId` |
   | `AWS_ROLE_ARN` | `VercelConsoleRoleArn` |
   | `CENTRAL_ROLE_ARN` | `CentralRoleArn` |
   | `CENTRAL_EVENT_BUS_ARN` | `CentralBusArn` |
   | `REMEDIATOR_CALLER_ROLE_ARN` | `RemediatorCallerRoleArn` (Remediator를 켜는 고객이 있을 때만) |

   모두 일반 변수로 넣는다. 비밀이 아니다. Vercel 추가 창의 Type에서 **Config**를 고른다(**Secret** 아님). 다섯 개는 한 창에서 Key·Value 칸을 늘려 한 번에 넣을 수 있다.

   > **주의** `AWS_ROLE_ARN`은 배포된 Vercel 런타임에만 넣는다. 회사 PC `.env`, CI, 에이전트 세션에는 넣지 않는다(`apps/console/README.md`).
2. 콘솔을 다시 배포한다. GitHub **Actions** → `deploy-console` → **Run workflow**(브랜치 `main`). 새 변수는 새 배포부터 쓰인다. **Review deployments**가 뜨면 승인한다.
3. 아래 값을 비밀번호 관리자나 메모에 적어 둔다. 비밀이 아니다. 7단계에서 고객에게 준다.

   고객 스택 파라미터:
   - `CentralRoleArn` = 출력 `CentralRoleArn`
   - `CentralEventBusArn` = 출력 `CentralBusArn`
   - (Remediator를 켜는 고객만) `RemediatorCallerRoleArn` = 출력 `RemediatorCallerRoleArn`

   웹훅 주소는 출력 `WebhookUrl`이다.

4. [중앙 설정 값, #391·#422] `deploy-central`은 이제 중앙 스택의 선택 값 7개(`SES_IDENTITY_ARN`, `SES_FROM_ADDRESS`, `SSO_ALLOWED_DOMAINS`, `ALARM_TOPIC_ARN`, `CENTRAL_BUS_NAME`, `DLQ_OPS_ROLE_ARN`, `REMEDIATION_EXECUTION`)를 `config/dev.json`에서 읽는다(`docs/CONFIG-VARIABLES.md`). 이 중 계정·도메인이 드러나는 `SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`·`SSO_ALLOWED_DOMAINS`(와 Vercel 쪽 두 키)는 GitHub `central` 환경 비밀이다(#422).
   - 값을 정하면 PR로 `config/dev.json`의 `pending`에서 `values`로 옮긴다. ARN의 계정 ID 자리는 `{CENTRAL_ACCOUNT_ID}`로 쓴다. 이 형식에 맞지 않는 값은 `pending`에 남기고 아래 줄대로 넣는다. 파일은 2칸 들여쓰기 JSON 뒤 줄바꿈 하나(canonical) 형식이어야 한다(아니면 `not-canonical`). PR 전에 저장소 루트에서 Git Bash로 `node .github/scripts/check-config.mjs`를 돌려 `config-check ok`를 확인한다. 병합하면 `deploy-central`이 반영한다.
   - 다른 계정의 ARN(SNS 주제·역할: `ALARM_TOPIC_ARN`, `DLQ_OPS_ROLE_ARN`)처럼 이 형식에 맞지 않는 값은 `pending`에 남기고 같은 이름의 `central` 환경 변수(Variables)로 넣는다. `ALARM_TOPIC_ARN`은 다른 계정 주제도 받으므로 알람이 그 계정으로 나간다. 이 변수 변경은 사람이 승인한다. `CENTRAL_BUS_NAME`·`REMEDIATION_EXECUTION`도 변수다. `REMEDIATION_EXECUTION`을 `true`로 켜는 것은 파일 PR이든 변수든 security 검토가 필요하다.
   - 이메일 신원(`SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`)처럼 이 형식에 맞지 않는 값은 `pending`에 남기고 같은 이름의 `central` 환경 비밀로 넣는다(`gh secret set SES_IDENTITY_ARN --repo hkjs96/alarmops --env central`).
   - `SSO_ALLOWED_DOMAINS`(회사 도메인)는 파일에 넣지 않는다. 4-2 표대로 GitHub `central` 환경 비밀에 넣는다. `pending`으로 둔 키는 같은 이름의 환경 값(비밀 또는 변수)을 읽는다. 비밀이 비어 있으면 스택 파라미터도 실제로 비워진다(#391: 비어 있는 선택 키도 `""`로 명시해 넘긴다). 첫 실행의 변경 세트 요약에서 의도한 파라미터만 바뀌는지 확인한다.
   - Vercel 쪽 `VERCEL_OIDC_PROVIDER_ARN`·`VERCEL_TEAM_SLUG`는 `central` 환경 비밀이다(4-2 표).
   - 부트스트랩 쪽 `CENTRAL_DEPLOY_ROLE_ARN`·`VERCEL_PROJECT_NAME`·`SAM_ARTIFACT_BUCKET`은 지금처럼 환경 변수다.
   - SES 두 키(`SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`)가 파일과 `central` 환경 비밀에 둘 다 있으면 파일 값을 쓰고 로그에 `config-overrides-secret` 경고가 나온다. 비밀을 지운다(GitHub 저장소 Settings → Environments → `central` → Secrets).
   - 변수로 남은 키(`ALARM_TOPIC_ARN`·`CENTRAL_BUS_NAME`·`DLQ_OPS_ROLE_ARN`·`REMEDIATION_EXECUTION`)가 파일과 환경 변수에 둘 다 있으면 파일 값을 쓰고 `config-overrides-variable` 경고가 나온다. 변수를 지운다(같은 화면의 Variables).

5. [#422 이전에 만든 환경이라면, 한 번만] 이전에는 식별 값 다섯 개가 `central` 환경 변수였다. 변수는 Actions 로그에 그대로 찍혀 비밀로 옮긴다. 순서대로 한다. 체크박스는 없다.
   1. 비밀 5개 입력: `central` 환경에 `VERCEL_OIDC_PROVIDER_ARN`·`VERCEL_TEAM_SLUG`·`SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`·`SSO_ALLOWED_DOMAINS`를 4-2의 6번 명령(`gh secret set <이름> --repo hkjs96/alarmops --env central`)으로 넣는다. 비밀은 다시 읽을 수 없으므로 값의 출처를 쓴다. 공급자 ARN은 스택 출력 `VercelOidcProviderArn`(부트스트랩 스택 출력의 설명에 'GitHub variable VERCEL_OIDC_PROVIDER_ARN'이라 적혀 있어도 이제 `central` 환경 비밀로 넣는다. bootstrap 문구는 다음 변경 때 고친다), 팀 슬러그는 Vercel 팀 설정, SES 두 값은 SES 콘솔, 도메인은 `docs/SETUP-GOOGLE-SSO.md`. 기존 변수 값은 지우기 전에 같은 값으로 옮긴다. 값은 `gh secret set`의 프롬프트에만 붙이고 채팅·이슈·PR에 붙이지 않는다.
   2. 병합: 이 PR을 병합한다. 비밀이 없는 채로 병합하면 `plan`이 `Environment secret … is not set in the central environment`로 이름만 말하고 멈춘다(AWS 호출 전).
   3. 첫 배포 확인: `deploy-central` `plan` 로그에서 resolver 단계의 env와 `Parameter overrides` 줄의 값이 `***`로 가려졌는지, 경고가 `central-params <키> variable-still-set`뿐인지 본다. 변수가 남아 있는 동안 값은 비밀을 쓴다. 변수를 지우기 전까지 값을 바꾸려면 비밀을 바꾼다(변수는 무시된다).
   4. 변수 5개 삭제: 같은 이름의 변수 5개를 `central` 환경 Variables에서 지운다(Settings → Environments → `central`). 그 뒤 확인한다. preflight `vars` 작업(4-7)이 다섯 키 모두(`VERCEL_TEAM_SLUG`·`VERCEL_OIDC_PROVIDER_ARN` 포함)의 남은 변수를 NG 행으로 알려 준다. 다음 `deploy-central` `plan` 로그에 `variable-still-set` 경고가 없는지도 함께 본다. plan 로그에서 `SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`·`SSO_ALLOWED_DOMAINS`가 `source=default`로 나오면 비밀 이름·환경이 틀린 것이다(빈 값으로 배포된다).
   5. 되돌리기: 변수 삭제 전이면 이 PR을 revert하기만 하면 된다(변수가 그대로 있다). 삭제 후이면 위 출처에서 변수를 다시 만든 뒤 revert한다. 변수를 다시 만든 뒤에 revert하지 않으면 옛 워크플로가 빈 값으로 멈춘다.

### 4-6. [사람] 권한 실측 (반나절, #38)

어디서: 시험용 AWS 계정(고객 역할을 하는 계정)과 중앙 계정

- [ ] **권한 실측**(#38)

스크립트는 `infra/scripts/rehearsal/`에 있다. 사람이 시험 계정(B·C)에서만 실행한다(중앙 계정은 제외). 에이전트는 실행하지 않는다. 자세한 순서는 그 폴더의 `README.md`를 본다.

1. **먼저** 중앙 부트스트랩이 D-68 템플릿으로 갱신돼 있어야 한다(`infra/aws/MIGRATE-CENTRAL.md` 7절 D-68 갱신 H2. IMPORT H2와 다르다). 아니면 install이 `Invalid principal`로 실패한다(Reader 신뢰가 중앙 전용 역할 `AlarmOpsBusAllowlist`를 가리킨다). 시험 계정을 콘솔에 등록한다(7-1, AlarmWriter 켬). 허용 목록은 설치 전에 넣지 않는다(D-68: 연결 확인이 통과하면 들어간다). 그리고 `accounts.local.json`을 만든다(저장소에 올리지 않는다).
2. `bash infra/scripts/rehearsal/preflight.sh --profile rehearsal-b` (읽기만 한다)
3. `REHEARSAL_EXTERNAL_ID=... bash infra/scripts/rehearsal/install.sh --profile rehearsal-b --confirm-account 12자리` (스택 `alarmops-customer`, `EnableAlarmWriter=true`). 끝나면 아직 콘솔 연결 확인을 누르지 않는다(허용 목록에 없는 상태를 먼저 본다).
4. `bash infra/scripts/rehearsal/verify.sh --profile rehearsal-b --confirm-account 12자리 --run-id 이름`. 스크립트가 멈추면 안내대로 사람이 한다.
   - 허용 목록 추가 **전**에 먼저 돈다. 허용 목록에 없는 계정의 이벤트가 막히는지(`FailedInvocations`)를 본다. 중앙에서 처리되지 않았음은 사람이 콘솔에서 확인한다.
   - 그다음 사람이 콘솔에서 연결 확인(7-4)을 누른다. 허용 목록 확인(`describe-event-bus`에 `acct-<12자리>`)을 마치고 스크립트를 계속한다. 자동 추가(#328)가 아직 없으면 사람이 `bus-allowlist`(`action=add`)로 시험 계정을 넣는다.
   - 태그를 붙이면 알람이 생긴다(`ManagedBy=AlarmOps`, 큐 차원). 반영까지 최대 15분(디바운스 10분 포함) 기다린다.
   - 태그를 떼면 알람은 남고 콘솔이 확인 필요(NEEDS_REVIEW)로 표시한다. 사람이 콘솔에서 Stop monitoring을 누르면 그 알람만 사라진다.
   - 순서 (다): 스크립트가 `REHEARSAL_WAIT_SECONDS`(기본 900초, 15분) 동안 알람 유지를 지켜본다. 이 동안 Stop monitoring을 누르지 않는다(Needs review 표시는 봐도 된다). 스크립트가 "(다) 대기 끝"이라고 물으면 콘솔 Monitoring > Needs review에서 그 큐를 확인하고 Stop monitoring을 누른 뒤 y로 답한다.
   - `ManagedBy` 없는 알람 거부는 정책 시뮬레이션(실측 아님)으로 본다.
   - **1회 수동 실측(B 계정 리허설 때 한 번, 선택 아님)**: 시뮬레이션이 못 보는 CloudWatch의 실제 태그 조건 처리와 조직 SCP를 확인한다. 사람이 별도 터미널에서 SSO로 로그인한 뒤 스크립트 하나를 돌린다.
     ```
     aws sso login --profile rehearsal-b
     bash infra/scripts/rehearsal/replica-check.sh --profile rehearsal-b --confirm-account 12자리
     ```
     - 하는 일: 원본 `AlarmOps-AlarmWriter`의 권한 정책(`manage-alarmops-alarms`)과 권한 경계를 읽어 그대로 복사한 임시 역할 `AlarmOpsRehearsal-WriterReplica`(태그 `AlarmOpsRehearsal=true`)를 만든다. 신뢰 대상은 본인 SSO 역할의 정확한 ARN 하나뿐이다(와일드카드 없음. 프로필이 SSO 역할이 아니거나 `iam:GetRole`로 그 ARN을 읽지 못하면 아무것도 만들지 않고 멈춘다). 그 역할을 assume 해서 아래 6개를 본다. 원본 역할·정책이 없으면 거부하고, 임시 역할이 이미 있으면 덮어쓰지 않고 멈춘다. `AWS_ENDPOINT_URL*`, `AWS_CONFIG_FILE`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_CA_BUNDLE`가 설정된 터미널에서는 거부한다.
     - 기대하는 표((a)~(f) 전부 PASS여야 종료 코드 0. (g)는 정보 행이라 종료 코드에 영향이 없다):

       | 항목 | 결과 | 비고 |
       |---|---|---|
       | (a) 태그 없는 PutMetricAlarm → 거부 | PASS | AccessDenied |
       | (b) ManagedBy=AlarmOps 태그로 PutMetricAlarm → 성공 | PASS | 성공, list-tags 에서 ManagedBy=AlarmOps 확인 |
       | (c) 태그 없는 알람에 TagResource(ManagedBy) → 거부 | PASS | AccessDenied |
       | (d) 태그 없는 알람 DeleteAlarms → 거부 (#87 미확인 항목) | PASS | AccessDenied |
       | (e) ManagedBy=AlarmOps 알람 DeleteAlarms → 성공 | PASS | 성공 |
       | (f) 태그 없는 기존 알람 덮어쓰기(PutMetricAlarm+ManagedBy 요청 태그) → 거부 | PASS | AccessDenied |
       | (g) 이름이 [ 로 시작하는 태그 없는 알람 덮어쓰기 → 알려진 한계(D-63) | 정보 | ALLOWED: 예상된 한계. 엔진의 사전 점검(NotOwned)이 유일한 보호. … |

     - **D-63 이후 (f)의 기대값은 PASS다.** 생성 허용(`CreateAlarmWithManagedByTag`)의 `Resource`가 `alarm:[*`라서, 이름이 `[`로 시작하지 않는 고객 알람은 요청 태그를 달아도 덮어쓸 수 없다. 11/26-27 실측(옛 정책)에서는 (f)가 FAIL이었다(임계값 1→2 변경). (f)가 FAIL이면 그 계정의 스택이 아직 옛 템플릿이다(아래 "B 계정 스택 갱신"). (g)는 이름이 `[`로 시작하는 태그 없는 알람이라 덮어쓰기가 `ALLOWED`로 나오는 것이 정상이며 "알려진 한계(D-63)"로만 표시한다(FAIL 아님). 보호는 엔진의 사전 점검(`NotOwned`)뿐이다. (g)가 `ALLOWED`가 아닌 값을 내면 의미는 다음과 같다. `DENIED`: 이 계정에서는 `[` 이름의 덮어쓰기도 막힌다(위험이 더 작다는 뜻이라 조치할 것 없음, 표를 허브에 보낸다). `ERROR(코드)`: 비고가 `ERROR(코드): 판정하지 못함(거부가 아닌 오류)…`로 시작한다(`코드`는 실제 오류 코드). 거부가 아닌 다른 오류라 이 계정에서 막히는지 모른다는 뜻이다(다시 실행하고, 같으면 표를 허브에 보낸다). `준비 실패`: 본인 자격증명으로 (g)용 알람을 만들지 못해 측정하지 못했다(다시 실행). 어느 경우도 종료 코드와 (a)~(f) 판정에는 영향이 없다. **고객 안내: 이름이 `[`로 시작하는 알람은 AlarmOps/MSP용으로 예약된다.** 고객이 그런 이름의 알람을 직접 만들지 않게 안내한다.
     - **B 계정 스택 갱신(D-63 템플릿 반영, 사람이 한다. 병합 뒤 replica-check 를 다시 돌리기 전에)**: 중앙 스택은 병합 시 자동 배포되지만 고객 스택(`alarmops-customer`)은 자동으로 바뀌지 않는다. 별도 터미널에서 SSO 로그인 후 최신 `main`을 받은 저장소에서 처음 설치할 때와 **같은 값**으로 `install.sh`를 다시 실행한다. 스택에 `AlarmOpsRehearsal=true` 태그가 있으면 `update-stack`으로 갱신한다(없으면 거부).
       ```
       git checkout main && git pull
       aws sso login --profile rehearsal-b
       REHEARSAL_EXTERNAL_ID=<처음 설치 때의 값 그대로> bash infra/scripts/rehearsal/install.sh --profile rehearsal-b --confirm-account 12자리
       ```
       ExternalId는 7-1에서 적어 둔 값을 쓴다(CloudFormation `alarmops-customer` 스택의 파라미터 탭에서도 확인할 수 있다). 다르게 넣으면 신뢰 정책 조건이 바뀌어 중앙이 역할을 맡지 못한다(콘솔 연결 확인 7-4가 실패). **`install.sh`는 파라미터 4개(`CentralRoleArn`, `CentralEventBusArn`, `ExternalId`, `EnableAlarmWriter=true`)만 넘긴다. 콘솔에서 다른 파라미터(`EnableTagWriter`, `PermissionsBoundaryArn`, `AlarmScope` 등)를 바꿨다면 갱신 때 기본값으로 돌아간다.** 시험 계정에서 그렇게 바꿨는지 먼저 확인한다. 이미 최신 템플릿인 스택에 다시 돌리면 `No updates are to be performed`와 `FAIL: update-stack 실패`가 나오는데 정상이다("막혔을 때" 표). 갱신이 끝나면(`OK: 설치 완료`) 콘솔에서 7-4 연결 확인이 OK인지 본 뒤 위 `replica-check.sh`를 다시 돌려 (f) PASS·(g) 정보 행을 확인한다. 바뀌는 것은 AlarmWriter 역할의 인라인 정책(`CreateAlarmWithManagedByTag`의 `Resource`)과 역할 설명뿐이고 역할은 교체되지 않는다. 실고객 계정은 사람이 콘솔 CloudFormation → 스택 → 업데이트 → `Replace existing template`(기존 템플릿을 새 파일로 바꾸는 선택지. 한국어 콘솔 표기는 다를 수 있다) → 새 `template.yaml` 올리기 → 파라미터는 이전 값 그대로 → `CAPABILITY_NAMED_IAM` 확인 순서로 갱신한다. 에이전트는 하지 않는다.

     - (c)(d)(f)의 태그 없는 알람 `AlarmOpsRehearsal-replica-unmanaged`는 본인 자격증명으로 만든다. 시험 알람은 `[AlarmOpsRehearsal] replica-test`다. (f)는 같은 이름에 `ManagedBy=AlarmOps` 요청 태그를 달아 덮어쓰기를 시도한다. 성공하면 FAIL이고, 비고에 "스택 갱신 필요(D-63 이전 템플릿) — 갱신 후에도 FAIL 이면 정책 결함"와 임계값·태그가 실제로 바뀌었는지가 적힌다. 관리 시험 알람과 (g)용 알람은 엔진 이름 모양대로 `[`로 시작한다(`[AlarmOpsRehearsal] replica-test`, `[AlarmOpsRehearsal] replica-unmanaged-bracket`).
     - **보완안 실측(선택, 위 스택 갱신 후에도 (f)가 FAIL일 때)**: 같은 터미널에서 다음을 실행한다. (a)~(f) 표 대신 아래 표만 낸다.
       ```
       aws sso login --profile rehearsal-b
       bash infra/scripts/rehearsal/replica-check.sh --profile rehearsal-b --confirm-account 12자리 --probe-resource-tag-deny
       ```
       원본 정책 복사본에 명시적 Deny `DenyOverwriteUnmanaged`(PutMetricAlarm, `aws:ResourceTag/ManagedBy` 가 없을 때)를 두 변형(`null` = `Null` 조건, `stringnotequals` = `StringNotEquals` 조건)으로 별도 인라인 정책 `probe-deny` 에 붙이고, 다시 assume 한 뒤(정책 전파 대기 기본 20초, `REHEARSAL_PROBE_WAIT`) p1~p4 를 잰다. 측정이므로 판정이 "사용 불가"여도 종료 코드 0이다(준비 실패·오류 중단은 1, 안전 관문 거부는 2 이상). 표와 그 아래 사유 줄(`- <변형>: …`, 자격증명 없음)만 허브에 보낸다.

       사용 가능일 때의 모양(예시):

       | 변형 | p1 새 알람 생성 | p2 태그없는 알람 덮어쓰기 | p3 관리 알람 수정 | p4 관리 알람 삭제 | 판정 |
       |---|---|---|---|---|---|
       | null | ALLOWED | DENIED | ALLOWED | ALLOWED | 사용 가능 |
       | stringnotequals | ALLOWED | DENIED | ALLOWED | ALLOWED | 사용 가능 |

       판정은 p1 ALLOWED, p2 DENIED(본인 자격증명으로 임계값이 그대로인 것도 확인), p3 ALLOWED, p4 ALLOWED 일 때만 "사용 가능"이다. p1 이 DENIED 면 CloudWatch 가 새 알람의 `aws:ResourceTag` 를 비어 있다고 보는 것이고 그 변형은 쓸 수 없다.

       | 셀 값 | 뜻 | 할 일 |
       |---|---|---|
       | `ALLOWED` | 호출이 성공했다 | 그대로 읽는다 |
       | `ALLOWED (임계값 1→2 변경됨)` | p2 에서 덮어쓰기가 성공했고 본인 자격증명으로 보니 임계값이 실제로 바뀌었다(구멍이 막히지 않음) | 그 변형은 쓸 수 없을 가능성이 크다. 아래처럼 `REHEARSAL_PROBE_WAIT=60`으로 한 번 더 돌린 뒤 두 표를 모두 보낸다 |
       | `ALLOWED (임계값 1 그대로)` | 호출은 성공했는데 임계값은 안 바뀌었다 | 판정이 아니므로 허브에 표를 보낸다 |
       | `ALLOWED (조회 실패)`, `ALLOWED (알람 없음)` | 덮어쓰기 호출은 성공했는데 본인 자격증명으로 결과를 확인하지 못했다 | 판정을 믿지 않고 표를 허브에 보낸다 |
       | `DENIED` | `AccessDenied` 로 거부됐고 본인 자격증명으로 본 임계값도 그대로다 | 그대로 읽는다 |
       | `DENIED (확인 필요: …)` | 거부됐다는 응답인데 임계값이 바뀌었거나 조회에 실패했다. 응답과 실제 상태가 다르다 | 판정을 믿지 않고 `REHEARSAL_PROBE_WAIT=60`으로 재측정한다. 같으면 표를 허브에 보낸다 |
       | `ERROR(코드)` | 거부가 아닌 다른 오류(오류 코드만 표시) | 코드와 함께 표를 허브에 보낸다 |
       | `ERROR(준비 실패)` | p1 이 거부돼 본인 자격증명이 대신 만들려던 관리 알람 준비도 실패해서 p3·p4 를 못 쟀다 | 표를 허브에 보낸다 |
       | 값 뒤 `*` | p1 이 거부돼 본인 자격증명이 `ManagedBy=AlarmOps` 태그로 대신 만든 알람에서 쟀다 | 그대로 읽는다. p1 이 DENIED 라 판정은 "사용 불가"다 |
       | `불안정` | p2 를 `REHEARSAL_PROBE_WAIT` 간격으로 두 번 쟀는데 결과가 다르거나, 카나리가 기대와 달라 Deny 가 반영됐는지 모른다 | 판정하지 않는다. `REHEARSAL_PROBE_WAIT=60`으로 다시 돌린다(판정 칸은 "재측정") |
       | 판정 `재측정` | 위 `불안정` 때문에 판정을 내지 않았다 | 같음 |

       카나리와 안정성(변형마다): (1) 앞 변형의 `probe-deny`를 지우고(두 번째 변형부터는 대기·재-assume 한 뒤) **Deny 없는 상태의 카나리**를 본다. 본인 자격증명으로 만든 태그 없는 `-canary` 알람을 복제 역할이 `ManagedBy` 요청 태그로 덮어쓰기가 ALLOWED 여야 한다(원본 정책의 구멍이 그대로 보여야 하고 옛 Deny 가 남지 않았다는 뜻). 아니면 `오류: 카나리 실패` 로 종료 코드 1로 멈춘다. 첫 변형에서 이렇게 멈추면 원본 정책에 덮어쓰기 구멍이 없다는 뜻일 가능성이 크다(일반 모드 (f)가 PASS인지 본다). 이때는 대기를 늘려도 소용없으니 `오류:` 줄과 종료 코드만 보낸다. (2) 변형을 붙이고 대기·재-assume 한 뒤 **Deny 카나리**를 본다. 본인 자격증명이 `ManagedBy=Other` 로 만든 `-other` 알람의 덮어쓰기는 `null` 에서 ALLOWED(리소스 태그가 있어 `Null` 조건이 안 걸리고 원본 정책이 허용), `stringnotequals` 에서 DENIED(`Other` 는 `AlarmOps` 가 아니라서)여야 한다. 기대와 다르면 p2 를 `불안정`으로 표시하고 표 아래 사유 줄을 붙인다. 사유는 둘이다. `null` 이 기대 ALLOWED 인데 DENIED 면 "PutMetricAlarm 평가에 ResourceTag 가 반영되지 않는 것으로 보임"다(`ManagedBy=Other` 태그가 있는 알람인데도 `Null` 조건이 걸렸다는 뜻이라 전파 지연이 아니라 `null` 변형 자체를 쓸 수 없다는 신호다). 그 밖의 불일치는 "Deny 가 반영되지 않았을 수 있다"다. (3) p2 는 `REHEARSAL_PROBE_WAIT` 간격으로 두 번 재서 같을 때만 판정한다. 시작할 때 probe 알람 이름 전부(`[AlarmOpsRehearsal] probe-<변형>-new`·`-unmanaged`·`-canary`·`-other`, 이름이 `[`로 시작해야 원본 정책의 생성 허용이 닿는다)를 본인 자격증명으로 지운다(이 접두어는 이 스크립트 전용이라 지워도 된다). 태그 없이 만든 알람에 `ManagedBy` 태그가 보이면 준비 실패(종료 코드 1)다. 일반 모드의 시험 알람(`[AlarmOpsRehearsal] replica-test`, `AlarmOpsRehearsal-replica-unmanaged`, `[AlarmOpsRehearsal] replica-unmanaged-bracket`)은 따로 지운다.

       p2 가 ALLOWED 이거나 `불안정`·`재측정`이면 같은 명령을 `REHEARSAL_PROBE_WAIT=60` 을 앞에 붙여 한 번 더 돌린다(IAM 전파가 느린 경우를 걸러낸다). 그래도 같으면 두 번의 표를 모두 보낸다.
       **표가 일부만 나오고 끝나는 경우**: 준비 실패·카나리 실패·assume 실패 등이면 표의 앞 변형 행만 나오고 `오류:` 줄과 종료 코드 1로 끝난다. 그때는 표(있는 만큼)와 그 아래 사유 줄, `오류:` 줄, 종료 코드만 허브에 보낸다.
     - **이름 충돌 점검**: 역할을 만들기 전에 시험 알람 세 개(실측 모드는 probe 알람 8개도)와 같은 이름의 알람이 있는지 `describe-alarms`로 본다. 있는데 이 스크립트가 만든 알람(Namespace `AlarmOpsRehearsal`)이 아니면(다른 Namespace, 복합 알람, Namespace 없는 메트릭 수식 알람 — `Namespace None`으로 표시) `오류: 알람 <이름> (…) 이 이미 있고 이 스크립트가 만든 것이 아니다` 를 내고 종료 코드 1로 멈춘다. 아무것도 만들지 않았고 그 알람은 지우거나 덮어쓰지 않는다. 같은 이름의 고객 알람인지 확인한다. 정리(`--cleanup-only` 포함)도 같은 규칙이라 그런 알람은 `- 건너뜀(이 스크립트가 만든 알람이 아님): <이름> (…)` 으로 남겨 둔다. 이전 실행이 남긴 우리 알람(Namespace `AlarmOpsRehearsal`)은 충돌이 아니며 평소처럼 지운다.
     - 끝나면(실패·Ctrl+C·터미널 닫기 포함) 시험 알람 세 개(`[AlarmOpsRehearsal] replica-test`, `AlarmOpsRehearsal-replica-unmanaged`, `[AlarmOpsRehearsal] replica-unmanaged-bracket`; 실측 모드는 probe 알람 8개: 변형 2 × new·unmanaged·canary·other 도), 인라인 정책(`probe-deny` 포함), 임시 역할을 스스로 지운다. 정리 실패 경고가 나오면 같은 명령에 `--cleanup-only`를 붙여 다시 돌린다.
     - 임시 자격증명은 출력·로그에 나오지 않는다. 로그는 `rehearsal-logs/<profile>/replica-check.md`(올리지 않는다).
     - **표가 나오기 전에 멈추는 경우**: 종료 코드 1~5와 `오류:` 줄이 나온다. 2는 인자·환경변수·확인 계정 거부, 3은 중앙·개발·거부 목록 계정, 4는 프로필이 SSO 역할이 아님, 5는 임시 역할이 이미 있음, 1은 그 밖의 오류(원본 역할·정책 없음, 호출 실패 등)다. 이 코드는 `verify.sh`의 종료 코드 2(SKIP 있음)와 뜻이 다르다. 이때는 `오류:` 줄과 종료 코드만 허브에 보낸다.
     - 표에 FAIL이 있으면 허브에는 **표만** 보낸다. 표의 오류 코드 말고 다른 출력·로그·자격증명은 보내지 않는다.
     - 끝난 뒤 잔존 확인: 위 5번의 cleanup.sh 명령(`--run-id` 포함)이 임시 역할이 남아 있으면 경고하고 `--cleanup-only` 명령을 안내한다. 또는 콘솔 IAM → 역할에서 `AlarmOpsRehearsal-WriterReplica`가 없는지 눈으로 확인한다.
5. `bash infra/scripts/rehearsal/cleanup.sh --profile rehearsal-b --confirm-account 12자리 --run-id 이름 [--stack]`. B 계정을 계속 쓰면 여기서 멈춘다. 연결을 끊을 때만 사람이 `bus-allowlist remove`를 하고, 시험 고객사를 더 쓰지 않으면 콘솔 고객사 화면에서 **Terminate…**로 해지 체크리스트를 닫는다(`infra/customer-stack/OFFBOARDING.md`). 계정 하나만 비활성화하는 버튼은 없다(고객사 단위 Suspend/Terminate뿐).
6. 결과를 허브에 알린다. 항목별로 "됐다/안 됐다/TIMEOUT/SKIP"과 오류 코드만 보낸다. 로그(`rehearsal-logs/`)는 올리지 않는다.

### 4-7. [사람] preflight 점검

막히면 먼저 preflight를 돌린다. 읽기만 하는 점검이라 아무것도 바꾸지 않는다. 변수(central), 개발 DB(pg_cron 작업·응답·Vault 이름·TickHeartbeat), AWS(감시자 경보·DB 비밀·SNS 구독·SES 신원)를 표 하나로 보여 준다. 값(주소·계정·호스트·비밀번호)은 표에 나오지 않는다.

**한 번만 준비**

1. CloudFormation 콘솔(서울)에서 `infra/preflight/preflight-role.yaml`을 올려 스택 `alarmops-preflight`를 만든다(4-1과 같은 방식, `CAPABILITY_NAMED_IAM`). 파라미터는 `GitHubOidcProviderArn`(4-1의 공급자 ARN), `GitHubRepo`(4-1과 같은 값), `AlarmTopicName`이다. `AlarmTopicName`에는 `ALARM_TOPIC_ARN` 맨 끝 이름(`arn:…:계정:` 뒤)을 넣는다(5-2의 1에서 정한 주제 이름과 같아야 한다). `MonitorDbSecretName`은 기본값(`alarmops/central/monitor-database-url`)을 그대로 둔다. 4-3에서 감시자 DB 비밀 이름을 바꿨을 때만 같은 이름을 넣는다(다르면 `secret` 행이 NG).
2. 출력 `PreflightRoleArn`을 복사한다.
3. GitHub → Settings → Environments → New environment `preflight`. Deployment branches는 Selected branches로 `main`만 둔다. 이 제한이 역할을 main에만 묶는 유일한 장치이고, 이 환경은 이제 비밀 `SES_IDENTITY_ARN`도 가지므로 **필수 확인**이다: Deployment branches가 `main`만이 아니면 다른 브랜치의 워크플로가 비밀을 한 글자씩 빼낼 수 있다. 빠뜨리지 않는다(확인: Environments → `preflight`에 `main`만 보인다). 이 환경의 Variables에 `PREFLIGHT_ROLE_ARN`을 넣는다. 같은 환경의 Secrets에 `SES_IDENTITY_ARN`을 `central` 환경과 같은 값으로 넣는다(Environments → `preflight` → Environment secrets → Add secret). 값을 바꿀 때(5-2의 8번)도 `central`과 `preflight` 둘 다 바꾼다. `aws` 작업이 SES 신원을 이 비밀로 직접 비교한다. 비어 있으면 `ses` 행이 NG다.

이 역할은 읽기 4개(경보 조회, 비밀 존재 조회, SNS 구독 조회, SES 신원 목록)만 있고, 비밀 값 읽기와 쓰기는 없다. 배포 역할과 별개이고, 배포 역할은 이 역할을 바꿀 수 없다.

**실행**

1. 웹: Actions → preflight → Run workflow → Branch `main` → 승인 요청이 `central`과 `dev`에서 오면 각각 승인한다(`preflight` 환경은 승인 없이 진행).
2. 또는 Git Bash에서 `gh workflow run preflight.yml --repo hkjs96/alarmops --ref main` 다음 `gh run watch`.
3. 실행 요약(Summary)에 표가 나온다. AWS 세션 이름은 `alarmops-preflight`이다(CloudTrail에서 이 이름으로 걸러 본다).

**표 읽는 법**

| 결과 | 뜻 |
|---|---|
| OK | 그 항목은 통과 |
| NG | 같은 줄의 조치 절을 따른다. 고친 뒤 다시 실행한다 |
| AWS 항목이 모두 NG | 역할을 못 가졌다. 위 준비의 1~3(스택 배포, 변수 `PREFLIGHT_ROLE_ARN`, 환경 `preflight`와 main 제한)을 본다 |
| `ses`만 NG | `preflight` 환경 비밀 `SES_IDENTITY_ARN`이 없거나 `central` 값과 다르다(또는 다른 계정). 위 준비 3으로 같은 값을 넣는다 |
| `sns`만 NG이고 AlarmTopicName 안내가 있다 | 스택의 `AlarmTopicName`이 `ALARM_TOPIC_ARN`의 이름과 다르다. 스택 파라미터를 고친다 |

- heartbeat는 `lastStatus=ERROR`도 NG로 본다. 그래서 `/health`는 OK인데 preflight는 NG일 수 있다. 이때는 preflight가 맞다고 보고 3단계 막혔을 때 표를 따른다.
- 이 점검은 값을 고치지 않는다. 고치는 일은 각 절(3-5, 4-2, 4-3, 4-4, 5-2)에서 한다.
- 지우려면 스택 `alarmops-preflight`와 환경 `preflight`를 지운다. 다른 리소스에는 영향이 없다.

### 4-8. [사람] 리허설 자동 실행 (#334, D-70)

사람이 단계마다 확인하던 리허설(`docs/qa/rehearsal-e2e.md`)의 1~5번을 워크플로 `rehearsal-e2e`가 한 번에 돌린다. 시험 계정의 시험 큐 하나에 `Monitoring=on` 태그를 붙여 알람을 만들고, 인시던트·호출 기록·자동 해결을 개발 DB 읽기로 확인하고, 감시자 시험(틱 정지·재개)까지 하고, 끝나면 원복한다. 콘솔 **Ack 버튼은 사람 확인**으로 남는다(콘솔 API 토큰을 만들지 않는다). 10시 요약과 직원 첫 로그인(6·7번)도 사람 확인이다. 에이전트는 이 워크플로를 실행하지 않는다. 사람이 Run workflow를 누르는 것이 개발 DB 쓰기(틱 정지·재개)의 승인이다.

**한 번만 준비** (시험 계정 C·서울, 개발 소유 계정만. 실고객 계정이나 운영 프로필은 쓰지 않는다)

1. 시험 계정에 GitHub OIDC 공급자가 있는지 본다: IAM → Identity providers에 `token.actions.githubusercontent.com`이 있으면 그 ARN을 복사한다. 없으면 Add provider → OpenID Connect → Provider URL `https://token.actions.githubusercontent.com`, Audience `sts.amazonaws.com`으로 만든다(4-1과 같은 방식).
2. CloudFormation 콘솔(서울)에서 `infra/rehearsal-ci/rehearsal-ci.yaml`을 올려 스택 `alarmops-rehearsal-ci`를 만든다(`CAPABILITY_NAMED_IAM`). 파라미터 `GitHubOidcProviderArn`은 1의 ARN, `GitHubRepo`는 4-1과 같은 값(기본값 그대로)이다. 스택이 시험 큐 `alarmops-rehearsal-ci`와 역할 `AlarmOpsRehearsal-CI`를 만든다. 출력 `RehearsalRoleArn`을 복사한다.
3. GitHub → Settings → Environments → New environment `rehearsal`. Deployment branches는 Selected branches로 `main`만 둔다. 이 제한이 역할을 main에만 묶는 유일한 장치이므로 **필수 확인**이다(확인: Environments → `rehearsal`에 `main`만 보인다). `rehearsal` 환경이 이미 있으면(첫 실행 때 GitHub가 보호 규칙 없이 자동으로 만든다) 열어서 Deployment branches를 `main`으로 둔다. 이 환경의 Variables에 `REHEARSAL_ROLE_ARN`을 2의 출력값으로 넣는다. 환경 **변수**이고 저장소 변수가 아니다.
4. 환경 `dev`의 Variables에 `REHEARSAL_CUSTOMER_ID`를 넣는다. 값은 시험 고객의 고객 번호다. Supabase 개발 프로젝트 SQL Editor에서 읽기 쿼리 `select "id", "name" from "Customer" order by "createdAt" desc limit 10;`로 찾는다. DB 잡이 `dev` 환경에서 돌기 때문에 `rehearsal`이 아니라 `dev`에 넣는다. DB 잡은 `dev` 환경의 기존 비밀 `DEV_DIRECT_URL`(먼저 씀)·`DEV_DATABASE_URL`을 쓴다(SETUP-SUPABASE.md). `cron.alter_job`에는 틱 잡 소유자(postgres) 연결이 필요하다. `dev`의 Deployment branches가 `main`만이고 필수 승인자가 없는지도 본다(12/15부터 승인 없음. 남아 있으면 DB 잡이 승인을 기다린다).
5. 권한 확인(시험 계정 SSO 로그인 터미널, 읽기 전용). 아래 세 동작이 모두 `explicitDeny`로 나오면 된다(`<시험계정ID>`는 12자리 계정 번호, `<프로필>`은 SSO 프로필 이름):

   ```
   aws iam simulate-principal-policy --policy-source-arn arn:aws:iam::<시험계정ID>:role/AlarmOpsRehearsal-CI --action-names cloudwatch:PutMetricAlarm sqs:DeleteQueue iam:CreateRole --query "EvaluationResults[].[EvalActionName,EvalDecision]" --output table --profile <프로필> --region ap-northeast-2
   ```

   시뮬레이션 호출이 거부되면 SSO 역할에 `iam:SimulatePrincipalPolicy`가 없는 것이다. 그때는 이 확인만 건너뛰고 첫 실행의 단계 0·1 결과를 본다.

**실행**

1. 평일 09:30~16:30 KST에 한다. 단계 3(호출 기록)은 업무 시간(D-72)에만 판정하고 밖이면 SKIP이다. 이 시간대면 사전 점검에서 막혀도 업무 시간 안에 고칠 수 있다.
2. 시험 고객의 호출 대상과 감시자 수신자(직원)에게 미리 알린다. 리허설 중 `[SEV_1]`·`[SEV_3]` 알림과 시험 인시던트 호출이 간다. 받은 알림에는 아무것도 하지 않는다(**Ack 금지**).
3. Actions → `rehearsal-e2e` → Run workflow → Branch `main`. 입력은 없다. 사람 승인 단계도 없다(클릭이 승인).
4. 25~45분 걸린다. 실행 요약(Summary) 맨 위 줄이 결론이다: `결론: PASS 6 · SKIP 0 · FAIL 0 · 전체 PASS` 또는 `확인 필요`. 사유 코드(`customer`·`aws`·`leftover`·`tick_off` 등)는 잡 로그의 `N단계: FAIL (코드)` 줄에 나오고, 요약 표에는 그 코드에 맞는 "다음 할 일" 문장이 나온다. 아래 표의 "다음 할 일" 칸이 이 문서의 절을 가리킨다. 맨 아래 줄은 정리 결과다: `정리: 틱: 켜짐 · 알람: OK · 큐: 비움 · 알람 삭제: 확인`.
5. 끝나면 확인한다. 정리 줄이 `틱: 켜짐`(또는 `틱: 건드리지 않음`)이고 개발 DB에서 `select active from cron.job where jobname = 'alarmops-tick';`가 `t`이다. `틱: 정지됨`이면 맨 위 경고를 따라 Actions → `rehearsal-resume-tick` → Run workflow(입력 없음)로 켠다. 단계 5가 틱을 멈춘 뒤(또는 멈추는 중) 실패하거나 취소되면 정리 작업이 틱을 다시 켠다. 단계 0이 FAIL이거나 단계 5 시작 전에 취소됐거나 단계 5가 SKIP이면 정리는 틱을 건드리지 않고 정리 줄에 `틱: 건드리지 않음`으로 적는다(정상). 단계 5가 멈추기 전에 DB 오류(`db`)로 FAIL이면 정리가 재개를 시도한다(꺼져 있던 틱도 켜질 수 있다). 사전 점검 또는 단계 5 사유가 `tick_off`(틱이 이미 꺼져 있음)이면 `rehearsal-resume-tick`을 실행한다.

**다시 할 때** (#470)

- 리허설은 Actions → `rehearsal-e2e` → Run workflow(Branch `main`)로 새로 실행한다. Re-run하면 시험 작업 5개(`precheck-db`·`aws-setup`·`aws-hold`·`db-read`·`db-tick`)는 `Re-run refused`로 거부되거나 건너뛰어지고, 정리 작업과 요약만 돌 수 있다.
- 정리만 다시 할 때: AWS 쪽은 그 실행의 `cleanup-aws` 하나만 Re-run한다. 틱은 Actions → `rehearsal-resume-tick` → Run workflow로 켠다.
- **all jobs(또는 `precheck-db`)를 한 번이라도 Re-run한 실행은 그 뒤 어떤 Re-run으로도 틱을 켤 수 없다. `rehearsal-resume-tick`을 Run workflow로 실행한다.**
- **주의:** `precheck-db`를 뺀 시험 작업, failed jobs, `cleanup-db`를 Re-run하면 정리 작업이 틱을 켤 수 있다(앞 시도가 모두 성공했어도 그렇다). 일부러 꺼 둔 틱이면 Re-run하지 않는다.
- Re-run 요약의 `틱: 확인 못 함`은 틱이 켜졌다고 확인해 준 정리 작업이 없다는 뜻이다. 개발 DB SQL Editor에서 `select active from cron.job where jobname = 'alarmops-tick';`로 확인하고, `f`이고 일부러 끈 것이 아니면 `rehearsal-resume-tick`을 실행한다. 위 5번에서 `틱: 건드리지 않음`을 정상으로 적는다는 설명 가운데 단계 0 FAIL과 단계 5 시작 전 취소는 첫 시도의 요약에만 해당한다(Re-run 요약에는 `확인 못 함`으로 나온다).
- Re-run도 같은 concurrency 그룹에서 기다리므로, 대기 중인 새 실행이 밀려 취소될 수 있다. 진행 중이거나 대기 중인 실행이 있으면 Re-run하지 않는다.
- 이 확인(#470)이 생기기 전에 만들어진 실행은 옛 파일로 돌아 거부하지 않는다. Re-run하지 않는다.

**단계별 확인** (무엇을 하고 무엇이 PASS인가)

| 단계 | 하는 일 | PASS | 제한 시간 |
|---|---|---|---|
| 0 사전 점검 | 읽기 전용. 시험 고객이 DB에 있고 ACTIVE, 틱 작업이 켜짐, 호출 순서에 확인된 대상이 있음 | 모두 맞음 | 2분 |
| 1 태그 → 알람 | 큐를 비우고 `Monitoring=on`을 붙인다 | `[SQS] alarmops-rehearsal-ci …` 알람이 `ManagedBy=AlarmOps`로 생김 | 20분 |
| 2 알람 → 인시던트 | 알람을 8분 동안 ALARM으로 유지한다(45초마다 다시 넣음) | 그 알람에 묶인 시험 고객의 인시던트가 열림 | 5분 |
| 3 호출 기록 | 호출 기록(`NotificationLog`)을 읽는다 | 업무 시간이면 SENT 1건 이상. 밖이면 SKIP(정상) | 5분 |
| 4 자동 해결 | 유지가 끝나면 알람을 OK로, 큐를 비운다 | 같은 인시던트가 AUTO로 RESOLVED이고 해결 뒤 새 호출 없음 | 10분 |
| 5 감시자 | 가드를 두 번 확인하고 틱을 멈춘다. 감시자가 PROBLEM으로 바꾼 뒤 다시 켠다 | OK로 돌아오고 `lastFinishedAt`이 갱신됨. 가드에 걸리면 SKIP(정상) | 정지 6분, 복구 3분 |

단계 5의 가드는 닫혀 있다: `REHEARSAL_CUSTOMER_ID`가 없거나 DB에 없으면, 시험 고객 외에 ACTIVE 고객사가 하나라도 있으면(틱이 멈춘 동안 그 고객사 호출도 멈춘다), 틱이 이미 꺼져 있거나 감시자가 이미 PROBLEM이면 SKIP이고 틱을 건드리지 않는다. 사전 점검이 계정 일치를 직접 비교하지는 않는다: 단계 1의 알람이 시험 계정에 생겼다면 그 고객이 시험 계정에 연결된 것이다(안 생기면 막혔을 때 표의 단계 1).

**지우는 방법** (리허설을 더 하지 않을 때, 이 순서로)

1. Actions에 진행 중인 `rehearsal-e2e`가 없는지 보고, 정리 줄이 `틱: 켜짐` 또는 `틱: 건드리지 않음`인지 확인한다.
2. GitHub: 환경 `rehearsal`을 지우고, 환경 `dev`의 변수 `REHEARSAL_CUSTOMER_ID`를 지운다.
3. 시험 계정에서 스택을 지운다(시험 큐와 역할이 함께 지워진다). 엔진이 만든 알람은 큐의 태그가 없어지면 엔진이 지운다. 남아 있으면 콘솔에서 알람 `[SQS] alarmops-rehearsal-ci …`가 없는지 본다:

   ```
   aws cloudformation delete-stack --stack-name alarmops-rehearsal-ci --region ap-northeast-2 --profile <프로필>
   ```

### 참고: 필요할 때만 하는 것

- [ ] **DLQ 재처리(break-glass)**

  > **참고** `alarm-commands` DLQ는 중앙 역할만 읽는다(`StartMessageMoveTask`도 막힌다).

  메시지를 되돌려야 하면:
  1. 운영 역할 ARN을 환경 변수 `DLQ_OPS_ROLE_ARN`에 넣고 `deploy-central`로 반영한다. 넣는 곳은 4-2와 같은 `central` 환경의 Variables다. 반영은 4-3과 같다(승인 두 번).
  2. 그 역할로 재처리한다.
  3. 끝나면 변수를 지우고 다시 반영한다.

- [ ] (선택, D-52) SES를 쓰면 `ses:Recipients` 조건을 추가해 수신자 범위를 좁히는 것을 검토한다. 지금은 From 주소와 신원만 고정한다.

### 막혔을 때 (4단계)

| 증상 | 원인과 할 일 |
|---|---|
| (무엇이든 막혔을 때) | 먼저 `preflight`(4-7)를 실행하고, NG 행의 조치 절을 따른다 |
| 리허설 `rehearsal-e2e`: `AssumeRoleWithWebIdentity` 거부(`Could not assume role`)로 단계 0이 FAIL | 환경 `rehearsal`이 없거나 변수가 저장소 변수라서 환경에서 안 보인다. 신뢰 정책의 `sub`는 정확히 `repo:<GitHubRepo>:environment:rehearsal`이다. 스택 파라미터 `GitHubRepo`가 4-1과 같은 `owner@ID/repo@ID` 형식인지 본다 |
| 리허설: 단계 0이 FAIL이고 `REHEARSAL_ROLE_ARN`이 비어 있다 | 환경 `rehearsal`의 Variables에 `REHEARSAL_ROLE_ARN`이 없다(4-8 준비 3). 변수 `REHEARSAL_CUSTOMER_ID`는 `dev` 환경에 있어야 한다(준비 4). 단계 0 `customer` 사유는 이 변수가 없거나 DB에 없다는 뜻이다 |
| 리허설: 단계 1이 FAIL이고 사유가 `aws`(AccessDenied) | 역할 권한이다. 시험 큐 이름이 `alarmops-rehearsal-ci`인지, 엔진이 만든 알람 이름이 `[SQS] alarmops-rehearsal-ci …` 패턴인지 본다. 4-8 준비 5의 `explicitDeny` 확인과 스택 템플릿 버전을 본다 |
| 리허설: `rehearsal-e2e` 잡이 모두 건너뛰어짐 | `main`이 아닌 브랜치에서 실행했다. Run workflow의 Branch를 `main`으로 한다 |
| 리허설: 단계 N이 FAIL이고 사유가 `db`(DB 조회 실패, 요약 "DB 조회에 실패했다", 단계 0은 "DB에 연결하지 못했다") | 환경 `dev`의 `DEV_DIRECT_URL`·`DEV_DATABASE_URL`이 맞는지 본다(SETUP-SUPABASE.md, 4-7 preflight의 `db` 행). 오류는 종류와 코드(`DatabaseError:28P01` 같은)만 로그에 나온다 |
| 리허설: 단계 5가 FAIL이고 사유가 `pause_failed`(틱을 멈추지 못했다) | `cron.alter_job`에는 틱 잡 소유자(postgres) 연결이 필요하다. `DEV_DIRECT_URL`이 소유자 연결인지 본다. 실패 뒤에도 정리가 재개를 시도하니 `틱: 켜짐`인지 정리 줄을 본다 |
| 리허설: 단계 4가 FAIL이고 사유가 `hold`(알람을 유지하거나 OK로 되돌리지 못했다) | `aws-hold` 잡 로그를 본다. 역할의 `SetAlarmState` 대상 알람 패턴과 알람 이름이 맞는지, 정리 줄의 `알람:`이 `OK`인지 본다(`ALARM 남음`이면 콘솔에서 그 알람을 OK로 되돌린다) |
| 리허설: `db` 계열 잡(`precheck-db`·`db-read`·`db-tick`·`cleanup-db`)이 Waiting에서 멈춤 | 환경 `dev`에 필수 승인자가 남아 있다. Settings → Environments → `dev`에서 승인자를 빼거나(12/15부터 승인 없음, D-59 개정) 그 자리에서 승인한다 |
| 리허설: 단계 1이 20분 안에 끝나지 않음(`timeout`) | 시험 계정 C가 중앙에 연결돼 있지 않거나 EventForwarder·AlarmWriter가 꺼져 있다(7-4). 큐 태그 이벤트가 중앙 버스에 닿았는지 `alarmops-ingest-eventbridge` 로그를 본다. 이전 실행의 알람이 남아 있으면 사유가 `leftover`이다 |
| 리허설: 단계 2가 FAIL(인시던트 없음) | 허용 목록에 시험 계정이 있는지(`bus-allowlist`, 7-4), 엔진 로그(`/aws/lambda/alarmops-alarm-engine`), 알람이 ALARM으로 유지됐는지(`aws-hold` 잡 로그와 알람 상태)를 순서대로 본다 |
| 리허설: 단계 3이 FAIL(SENT 없음) | 호출 순서에 `UNREACHABLE`이 없는지(7-5), 업무 시간이었는지, Slack 채널·SES 연결(5-2)을 본다. 인시던트 타임라인에서 호출 시도와 실패 사유를 본다 |
| 리허설: 단계 3이 SKIP | 정상이다. 평일 09:00~18:00 KST(공휴일 제외) 밖이면 호출 확인을 건너뛴다(D-72). 업무 시간 안에 Run workflow로 새로 실행하면 판정한다 |
| 리허설: 단계 4가 FAIL(RESOLVED 안 됨) | 틱이 돌고 있는지(`TickHeartbeat`의 `lastFinishedAt`, 4-7 preflight의 `db` 행)와 알람이 OK로 돌아갔는지를 본다. 사람이 먼저 Resolve를 눌렀으면 AUTO가 아니라 FAIL이다. 해결 뒤 호출이 나갔으면 `new_calls`이고 결함이다(허브에 알린다) |
| 리허설: 단계 5가 SKIP | 정상이다. 다른 고객사가 ACTIVE이거나, 틱이 이미 꺼져 있거나, 감시자가 이미 PROBLEM이거나, 시험 고객 번호가 없으면 틱을 멈추지 않고 건너뛴다. 사유가 `tick_off`면 아래 틱 행을 먼저 한다 |
| 리허설 뒤 틱 정지됨(요약 맨 위 경고, 정리 줄 `틱: 정지됨`) | Actions → `rehearsal-resume-tick` → Run workflow(입력 없음). 또는 개발 DB SQL Editor에서 `select cron.alter_job((select jobid from cron.job where jobname = 'alarmops-tick'), active := true);` 뒤 `select active from cron.job where jobname = 'alarmops-tick';`가 `t`인지 본다 |
| `rehearsal-e2e`: `Re-run refused`로 빨간색 | 시험 작업은 Re-run을 거부한다. 거부한 작업은 아무것도 바꾸지 않았지만, 같은 실행의 정리 작업은 뒤이어 돌 수 있다(4-8 "다시 할 때"). 리허설은 Actions → `rehearsal-e2e` → Run workflow(Branch `main`)로 새로 실행한다 |
| `rehearsal-resume-tick`: `Re-run refused`로 빨간색 | 옛 실행을 Re-run했다. 이번 시도는 아무것도 바꾸지 않았다. 틱을 일부러 멈춘 것이 아닌지 먼저 보고, Actions → `rehearsal-resume-tick` → Run workflow(Branch `main`)로 새로 실행한다. 이 확인(#470)이 생기기 전에 만들어진 실행은 Re-run해도 거부되지 않고 틱을 켜므로 Re-run하지 않는다 |
| 리허설 중 `[SEV_1]`·`[SEV_3]` 알림이나 시험 인시던트 호출을 받았다 | 시험 중에 나오는 알림이다. 아무것도 하지 않는다(**Ack 금지**: Ack하면 단계 4의 자동 해결 확인이 FAIL). 정리가 끝나면 인시던트는 자동으로 닫힌다 |
| `deploy-central`·`deploy-console`: `gate`까지 작업이 모두 건너뛰어짐 | 이 실행은 아무것도 배포하지 않았다. 실행에 표시된 브랜치를 본다. **`main`이 아니면** 브랜치를 잘못 골랐다. main 최신 커밋의 `ci`가 초록인지 본 뒤 Run workflow(Branch `main`)로 실행하고, 실행 제목의 커밋이 방금 본 커밋인지 확인한다. **`main`이면** 자동 실행이다. 앞선 `ci`가 실패·취소됐거나, 그 `ci`를 손으로 실행했다(배포는 병합으로 시작된 `ci`가 성공해야 이어진다). 바로 Run workflow를 누르지 않는다. 수동 실행은 `ci`를 확인하지 않아 검사에 실패한 커밋도 배포한다. main 최신 커밋의 `ci`를 본다. (1) 돌고 있으면 기다린다. (2) 빨간색이면 `ci`부터 고친다. (3) 취소됐으면 그 `ci` 실행을 Re-run한다. 병합으로 시작된 `ci`면 성공한 뒤 배포가 자동으로 시작된다. 손으로 실행한 `ci`면 시작되지 않으므로 성공한 뒤 (4)를 한다. (4) 초록이면 그 커밋의 `deploy-central`과 `deploy-console`을 각각 본다. 진행·대기 중이면 기다린다. 빨간 실행이 있으면 이 표에서 그 문구의 행을 따른다. 성공한 실행이 있으면 할 일이 없다(`gate`만 돌았으면 두 줄 아래 행). 모두 건너뛴 실행뿐이면 Actions → 그 워크플로 → Run workflow(Branch `main`)로 실행하고, 실행 제목의 커밋이 방금 본 커밋인지 확인한다. 다르면 취소하고 새 커밋의 `ci`를 기다린다 |
| `deploy-central`·`deploy-console`: `gate` 작업이 `deploy gate failed:`로 빨간색이고 나머지 작업은 건너뜀 | 배포해도 되는 커밋인지 확인하지 못해 멈췄다. 이번 시도는 AWS도 Vercel(변수 포함)도 바꾸지 않았다(Re-run이었다면 이전 시도는 배포했을 수 있다). 로그에 `HEAD_SHA is not a commit sha`가 있으면 허브에 알린다. `cannot confirm the main tip after 4 tries`면 main 끝을 4번 읽지 못한 것이다(대개 GitHub API의 일시 오류). 배포할 것이 없는 커밋에서도 날 수 있다. 할 일: (1) 두 워크플로를 각각 본다. 더 새 커밋의 같은 워크플로가 이미 배포에 성공했으면 할 일이 없다. (2) 아니면 main 최신 커밋의 `ci`가 초록인지 본다(수동 실행은 `ci`를 확인하지 않는다). 빨간색이면 `ci`부터 고친다. (3) 초록이면 빨간 워크플로마다 Actions → Run workflow(Branch `main`)로 실행하고 실행 제목의 커밋이 방금 본 커밋인지 확인한다. 다르면 취소하고 새 커밋의 `ci`를 기다린다. 옛 실행은 Re-run하지 않는다. 두 번 더 실패하면 githubstatus.com을 보고 허브에 알린다 |
| `deploy-central`·`deploy-console`: 초록인데 배포되지 않음(`gate`만 돌고 뒤 작업이 건너뜀) | `gate` 로그나 실행 요약의 문구를 본다. `no deploy path changed`·`is already the last deployed commit`·`is older than the last deployed commit`은 정상이라 할 일이 없다(`plan` 성공 뒤 `apply`만 건너뛴 것도 변경이 없어서다). 노란 경고 `is not the current main tip`은 더 새 커밋의 같은 워크플로가 배포에 성공하면 끝이다. 그런 실행이 없으면 main 최신 커밋의 `ci`를 보고 위 행의 (2)·(3)대로 한다. `Cannot confirm that the head is the main tip … not deploying`은 #459 전의 실행이다. 초록이어도 배포되지 않았으므로 그 뒤 성공한 배포가 없으면 위 행의 (2)·(3)대로 한다 |
| `deploy-central`·`deploy-console`: `deploy stopped:`로 빨간색(`gate`가 아닌 작업. `gate`의 `deploy gate failed:`는 위 행) | 옛 실행을 Re-run했거나, 그 사이 main이 나아갔거나, main 끝을 읽지 못했다(GitHub API). 이번 시도는 배포하지 않았다(Re-run이면 이전 시도가 이미 배포했을 수 있다. 콘솔은 Vercel 변수만 먼저 바뀌었을 수 있고, 다음 배포가 다시 쓴다). 로그가 `deploy stopped: cannot confirm the main tip`이면 새 커밋이 없을 수 있으니 기다리지 말고 몇 분 뒤 아래 `ci` 확인부터 한다. 그 밖에는 새 커밋의 배포를 기다린다. 그 배포가 없거나 취소됐으면 main 최신 커밋의 `ci`를 본다(수동 실행은 `ci`를 확인하지 않는다). 빨간색이면 `ci`부터 고친다. 초록이면 Actions에서 그 워크플로를 Run workflow(Branch `main`)로 실행하고, 실행 제목의 커밋이 방금 본 커밋과 같은지 확인한다. 다르면 그 실행을 취소하고 새 커밋의 `ci`를 기다린다. 옛 실행의 Re-run은 쓰지 않는다. 특히 이 확인(#458)이 생기기 전에 만들어진 실행은 Re-run하면 멈추지 않고 옛 커밋을 배포할 수 있다 |
| `dev-db`: `Re-run refused`로 빨간색 | 옛 실행을 Re-run했다. 이번 시도는 아무것도 바꾸지 않았다(이전 시도는 이미 바꿨을 수 있다). Actions → `dev-db` → Run workflow(Branch `main`, `confirm`=`migrate`)로 새로 실행한다. 이 확인(#467)이 생기기 전에 만들어진 실행은 Re-run해도 멈추지 않고 옛 커밋의 `roles.sql`을 적용할 수 있으므로 Re-run하지 않는다 |
| `plan`: `Environment variable for … is not set in the central environment` | 4-2의 필수 변수(`CENTRAL_DEPLOY_ROLE_ARN`·`VERCEL_PROJECT_NAME`·`SAM_ARTIFACT_BUCKET`)가 없거나 저장소 변수로 넣었다. `central` 환경의 Variables에 넣는다 |
| `plan`: `Environment secret VERCEL_OIDC_PROVIDER_ARN is not set in the central environment`(또는 `VERCEL_TEAM_SLUG`) | 필수 비밀이 없거나 `--env central` 없이 저장소 비밀로 넣었다(저장소 비밀은 `central` 환경 규칙(main만)의 보호 밖이다. 지우고 다시 넣는다). 4-2의 6번 명령으로 `central` 환경 비밀에 넣는다 |
| `plan`: `central-params <키> secret-missing` | 그 키의 같은 이름 변수는 남아 있는데 `central` 환경 비밀이 비어 있다. SES·SSO 세 키에서 난다. VERCEL 두 키는 필수 확인 단계가 먼저 `Environment secret … is not set`으로 멈춘다. 비밀을 넣는다(4-5의 5번). 변수는 읽지 않는다 |
| `plan`: 경고 `central-params <키> variable-still-set` | 비밀을 쓰고 있고 같은 이름의 옛 변수가 남아 있다. 변수를 지운다(4-5의 5번). 값을 바꿀 때는 비밀을 바꾼다 |
| `plan`: AWS 자격 증명 단계에서 실패 | 배포 역할의 신뢰 조건이 다르다. `sub`가 정확히 `repo:<GITHUB_REPO_SUBJECT>:environment:central`(불변 ID 형식)인지, 공급자의 대상이 `sts.amazonaws.com`인지 본다 |
| `Not authorized to perform sts:AssumeRoleWithWebIdentity` | CloudTrail의 `AssumeRoleWithWebIdentity` 이벤트에서 `userIdentity.userName`의 실제 sub를 확인하고, 스택 `alarmops-central-bootstrap`의 파라미터 `GitHubRepo`를 그 값(`owner@ID/repo@ID`)으로 업데이트한다 |
| `plan`: `::error::central-params <키> unsafe-char` | 그 값(설정 파일 또는 같은 이름의 환경 변수)에 공백·따옴표·역슬래시·`=`·줄바꿈이 있다. 값을 고친다. 값은 로그에 나오지 않는다 |
| `plan`: `central-params <키> bad-format` | 그 키의 형식이 다르다(`docs/CONFIG-VARIABLES.md` 키별 형식). 설정 파일 값은 그 표의 엄격한 형식(ARN 계정 자리는 `{CENTRAL_ACCOUNT_ID}`), 환경 변수 값은 `infra/aws/central.yaml`의 AllowedPattern에 맞아야 한다 |
| `plan`: `central-params SSO_ALLOWED_DOMAINS config-var-only-key` | `config/dev.json`의 `values`에 회사 도메인을 넣었다. `pending`으로 되돌리고 GitHub `central` 환경 비밀로 넣는다(4-2의 6번) |
| `plan`: `central-params CENTRAL_DEPLOY_ROLE_ARN deploy-role-arn-format` | `CENTRAL_DEPLOY_ROLE_ARN`이 `arn:aws:iam::<계정 12자리>:role/<이름>` 모양이 아니다 |
| `plan`: `central-params … config-unreadable` 또는 `schema-invalid` | 설정 파일이 깨졌다. 로컬에서 `node .github/scripts/check-config.mjs`로 위치를 본다 |
| `plan`: `account-mismatch` | 자격 증명의 계정이 `CENTRAL_DEPLOY_ROLE_ARN`의 계정과 다르다. 변수 값을 확인한다. 변경 세트는 만들어지지 않았다 |
| `plan`: `Check the central bus stack exists`에서 실패 | 버스 스택이 없거나 이름이 `alarmops-central-bus`가 아니다. 4-1의 1~2번 |
| `plan`: 파라미터 `VercelOidcProviderArn` 형식 오류 | ARN이 `…:oidc-provider/oidc.vercel.com` 또는 `…:oidc-provider/oidc.vercel.com/<팀 슬러그>`로 끝나야 한다. 4-1의 4번 |
| `plan`: `the Team provider path in VERCEL_OIDC_PROVIDER_ARN does not equal VERCEL_TEAM_SLUG` | Team 모드 공급자 ARN 끝의 슬러그와 `VERCEL_TEAM_SLUG`(둘 다 비밀)가 다르다. 둘 중 틀린 쪽을 고친다(4-1의 3번). 신뢰 정책은 바뀌지 않았다 |
| `plan`: `VERCEL_TEAM_SLUG must be lowercase letters, digits and hyphens` 또는 파라미터 `VercelTeamSlug` 패턴 위반 | 슬러그에 대문자·`_`·공백이 있다. Vercel 팀 슬러그(소문자·숫자·하이픈, 1~63자)로 `VERCEL_TEAM_SLUG`를 고친다. 4-1의 3번 |
| 콘솔 "The check could not be queued", CloudTrail `AssumeRoleWithWebIdentity` AccessDenied, `identityProvider`가 `…/oidc.vercel.com/<팀>` | 신뢰 정책이 다른 공급자를 가리킨다. `aws iam get-role --role-name AlarmOpsCentral-VercelConsole`의 `Federated`와 조건 키를 본다. GitHub `central` 환경 비밀 `VERCEL_OIDC_PROVIDER_ARN`을 실제 공급자 ARN(Team이면 `…/oidc.vercel.com/<팀>`)으로 바꾸고 deploy-central을 Run workflow로 다시 돌린다. `AlarmOpsCentral-VercelConsole`의 신뢰 정책은 bootstrap 스택이 소유하고 배포 역할은 바꿀 수 없다(`DenyTrustAnchorRoles`, 임시 권한 절차도 없다). 사람이 bootstrap 스택을 갱신해 바꾼다(`infra/aws/deploy-role-policy.md` 4장) |
| deploy-central `apply`가 `UPDATE_ROLLBACK_FAILED`, 알림 메일 `iam-denied` `UpdateAssumeRolePolicy` AccessDenied | 배포 역할에는 기존 역할의 신뢰 정책을 바꾸는 권한이 없다(임시 권한 절차는 #135로 없앴다). 템플릿이 신뢰 정책을 바꾸고 있다는 뜻이다. 임시 권한을 구하지 말고 그 변경을 되돌리는 PR을 병합한다. 앵커 역할 3개(`AlarmOpsCentral-Engine`·`-RemediatorCaller`·`-VercelConsole`)의 신뢰 정책은 bootstrap 사람 갱신으로만 바꾼다(`deploy-role-policy.md` 4장). 스택은 `aws cloudformation continue-update-rollback --stack-name alarmops-central`(리소스 건너뛰지 않음) → `UPDATE_ROLLBACK_COMPLETE` 확인 → Run workflow로 다시 배포한다. 막힌 리소스를 건너뛰는 `--resources-to-skip`은 원인을 본 뒤에만 쓴다. **한 번 확인한다(사람, SSO, Git Bash):** 옛 임시 정책이 남았는지 본다. `P=dev`(중앙 계정이 따로면 그 계정의 프로필로 바꾼다) 다음 `aws iam list-role-policies --role-name AlarmOpsDeployCentral --profile $P`를 실행한다. `PolicyNames`가 빈 목록이면 끝이다. `AlarmOpsDeployCentral-TrustChange`가 있으면 `aws iam delete-role-policy --role-name AlarmOpsDeployCentral --policy-name AlarmOpsDeployCentral-TrustChange --profile $P`로 지운다. **그 밖의 이름이 보이면 지우지 말고 보안 담당에게 알린다** |
| `plan`: `SesFromAddress is required when SesIdentityArn is set` | `SES_FROM_ADDRESS`도 같이 넣는다 |
| `apply`: 예약 동시성 관련 실패 | Lambda 동시 실행 한도가 140 미만이다. 4-1의 5번 |
| `apply`: 코드 검증 단계에서 권한 거부 | 배포 역할에 `cloudformation:GetTemplate`이나 SAM 버킷 `s3:GetObject`가 없다. 4-1의 3번 |
| `apply`가 건너뛰어짐, 요약에 `no changes` | 바뀐 것이 없다. 정상이다 |
| Lambda가 시작을 거부 | 비밀의 연결 문자열에 `sslmode=require`가 없다. 4-4의 3번 |
| 콘솔에서 고객 해지 시 503 `COMMANDS_UNAVAILABLE` | Vercel에 `ALARM_COMMANDS_QUEUE_URL`이 없다. 4-5 |
| 리허설 `verify.sh` (다)가 "알람이 N개에서 0개로 바뀜(D-16 위반)" FAIL | 스크립트가 알람 유지를 지켜보는 대기 중(기본 15분)에 콘솔에서 Stop monitoring을 눌렀다. 엔진 문제가 아니다. `AuditLog`에 그 시각의 `resource.stop_monitoring`이 있으면 이 경우다. `cleanup.sh … --run-id <방금 쓴 이름>`으로 정리하고 새 `--run-id`로 `verify.sh`를 다시 돌린다. Stop은 스크립트가 "(다) 대기 끝"이라고 물을 때 누른다 |
| 실측 `replica-check.sh`: 표에 `(준비) 복제 역할 assume` 또는 `(준비) 정책 전파(DescribeAlarms)` FAIL | IAM 전파가 느리다. 환경변수 `REHEARSAL_ASSUME_RETRIES`(기본 12, 5초 간격)를 늘려(예: 36) 다시 실행한다. 그래도 같은 오류 코드면 그 코드만 허브에 보낸다 |
| 실측: `오류: 역할 AlarmOpsRehearsal-WriterReplica 가 이미 있다`(종료 코드 5) | 이전 실행의 잔여물이다. 같은 명령에 `--cleanup-only`를 붙여 정리하고 다시 실행한다 |
| 실측: `AlarmOpsRehearsal=true 태그가 없어 지우지 않는다` | 같은 이름의 다른 사람이 만든 역할이다. 지우지 않는다. 콘솔에서 누가 만들었는지 확인하고 허브에 알린다 |
| 실측 (f) FAIL "스택 갱신 필요(D-63 이전 템플릿) — 갱신 후에도 FAIL 이면 정책 결함" | D-63 이후에는 그 계정의 스택이 D-63 이전 템플릿이라는 뜻일 가능성이 크다. 위 4단계 "B 계정 스택 갱신"으로 스택을 갱신하고 다시 돌린다(이미 최신이면 `No updates are to be performed`). 갱신한 뒤에도 FAIL이면 정책 결함이니 고객 스택에 AlarmWriter를 켜기 전에 허브에 표를 보낸다 |
| 실측: `오류: 알람 … 이 이미 있고 이 스크립트가 만든 것이 아니다`(종료 코드 1) | 시험·probe 알람 이름과 같은 이름의 알람이 계정에 있다(다른 Namespace, 복합 알람 또는 Namespace 없는 메트릭 수식 알람. `오류:` 줄(정리·`--cleanup-only`에서는 건너뜀 줄)의 괄호 안에 `Namespace None`으로 나온다). 스크립트는 그 알람을 건드리지 않고 아무것도 만들지 않은 채 멈춘다. 고객 알람이면 그대로 두고 허브에 이름을 알린다. 우리 알람이 아닌 것이 확실하면 사람이 콘솔에서 확인한 뒤 직접 지우고 다시 실행한다 |
| 설치: 이미 갱신된 스택에 `install.sh`를 다시 돌리면 `No updates are to be performed`와 `FAIL: update-stack 실패` | 이미 최신 템플릿이라 바꿀 것이 없다는 뜻이라 정상이다. 아무것도 하지 않는다 |
| 설치: `오류: 계정 식별 결과가 이상하다` 또는 `REHEARSAL_EXTERNAL_ID 에 12자리 숫자(계정 ID로 보인다)가 들어갔다` | `REHEARSAL_EXTERNAL_ID`에 계정 ID를 넣었다. 콘솔(7-1)이 발급한 ExternalId(16자 이상)를 작은따옴표로 감싸 넣고 다시 실행한다. ExternalId는 채팅·이슈에 붙이지 않는다(12/14 리허설) |
| 실측·정리: `Error parsing parameter '--alarm-names': Invalid JSON` | AWS CLI 는 리스트형 인자 값이 `[`로 시작하면 JSON 으로 읽는다. 스크립트는 이름을 JSON 배열(`rh_json_array`)로 넘기므로 최신 `main`을 받은 스크립트인지 확인한다. 직접 지울 때도 `--alarm-names '["[이름] ..."]'` 처럼 JSON 배열로 넘긴다 |
| 실측 `replica-check.sh`: `환경변수 AWS_CA_BUNDLE 가 설정되어 있다`(또는 `AWS_ENDPOINT_URL*`, `AWS_CONFIG_FILE`, `AWS_SHARED_CREDENTIALS_FILE`)로 거부, 종료 코드 2 | 임시 자격증명이 엉뚱한 곳으로 가지 않게 막은 것이다. 그 터미널에서만 `unset AWS_CA_BUNDLE`(해당 변수)을 하고 다시 실행한다. 회사 TLS 검사 때문에 unset 하면 AWS 호출이 실패하면 허브에 문의한다 |
| bootstrap 갱신 (a) `params`가 FAIL: Vercel 키가 비었거나 키 집합이 다르다 | 10번 2~3단계. `central-stack.json`의 `VercelTeamSlug`·`VercelOidcProviderArn`이 비었거나 템플릿 파라미터 이름과 bootstrap 스택 키가 다르다(H2 때 `VercelTeamSlug`가 빈 값으로 들어갔다. 눈으로 두 스택 파라미터를 비교한다). 파라미터를 더하는 변경은 이 절차의 범위 밖이다. 값은 도구가 찍지 않으니 `describe-stacks`로 본다 |
| bootstrap 갱신 (b) 범위 밖 변경으로 `changeset`이나 `params`가 FAIL | `EngineDbSecretName`·`PermissionsBoundaryName`·`ResourcePrefix`·`VercelProjectName` 값 변경, `SesIdentityArn`·`SesFromAddress` 값 교체와 켜기·끄기, `RemediationExecution` 값 변경, 앵커 역할 3개의 신뢰·인라인 정책·경계·이름·세션 시간 변경은 PR-2c 범위 밖이다. changeset이 FAIL하면 멈추고, 그 변경 PR이 기대 정책·신뢰 파일 절차를 가져온다. params가 두 스택 값 차이로 FAIL해도 같다. 변경 세트는 10번 9단계(a)로 지운다 |
| bootstrap 갱신 (c) `changeset`이 FAIL: 신뢰 정책 값(BeforeContext·AfterContext·AfterValue)이 없다 | AWS CLI가 오래돼 `--include-property-values`가 값을 주지 않는다. AWS CLI를 갱신하고 변경 세트를 지운 뒤 10번 4단계부터 다시 한다 |
| bootstrap 갱신 (d) 실행 뒤 롤백이 있었거나 `drift`가 FAIL | `UPDATE_ROLLBACK_COMPLETE`이면 롤백이 VercelConsole 신뢰를 Global로 되돌렸을 수 있다. 10번 12단계의 `get-role` 결과를 H1과 `trust-same`으로 비교한다(`same`/`STOP:` 줄만 남는다). 다르면 사람이 SSO 세션에서 H1 세 파일을 `check_trust_principals.py`로 검사해 PASS인지 본 뒤 `aws iam update-assume-role-policy`로 `h1-AlarmOpsCentral-VercelConsole-trust.json`(VercelConsole만)을 되살리고 알린 뒤 10번을 처음부터 다시 한다. `drift`가 FAIL이면 허용 차이(두 역할의 비밀 ARN 접미사 각 한 줄) 밖의 변경이다. 멈추고 알린다 |
| bootstrap 갱신: `drift`가 `FAIL: <역할>: difference outside /Policies/0/PolicyDocument` | 이전 main의 도구다. CloudFormation은 정책 문서 전체 경로(`/Policies/0/PolicyDocument`)로 차이를 준다. 저장소에서 `git pull`로 최신 main을 받은 뒤 `drift`를 다시 돌린다 |
| bootstrap 갱신 1·12단계에서 VercelConsole만 `STOP: … differs from H1`이고 실행 뒤 신뢰 검사(`check_trust_principals.py`)가 PASS | 텍스트 diff의 키 순서·공백 차이일 수 있다(IAM이 신뢰 JSON을 다시 쓴다). 저장소에서 `git pull`로 최신 main을 받은 뒤 `trust-same`으로 다시 확인한다 |

### 배경 (읽지 않아도 된다)

#### [에이전트] 중앙 배포 묶음 템플릿 완료 (#47)

`infra/aws/central.yaml`에 들어 있는 것:

- 수집 Lambda 3개, 감시자 Lambda(매분, #39)
- `alert-events`·`alarm-commands` 큐
- 알람 엔진
- 중앙 역할
- 중앙 버스 → `alarm-commands` 규칙
- Vercel OIDC 역할
- DB 비밀 3개 + Slack 봇 토큰 비밀

배포 워크플로는 `.github/workflows/deploy-central.yml`이다. 설명은 `infra/aws/README.md`에 있다.

**Lambda 진입점·패키징·`DATABASE_URL_SECRET_ARN` 읽기는 backend가 완료**(#47).

#### 산출물 만들기

배포할 때는 워크플로가 직접 빌드한다. 사람이 미리 할 필요가 없다. 로컬에서 산출물을 확인하고 싶을 때만 저장소 루트에서 실행한다.

```bash
npm ci --ignore-scripts && npm run build:lambda -w @alarmops/ingest && npm run build:lambda -w @alarmops/monitor && npm run build:engine-lambda
```

- 수집 → `services/ingest/dist/{webhook,eventbridge,consumer}/index.mjs`
- 감시자 → `services/monitor/dist/watcher/index.mjs`
- 엔진 → `services/alarm-engine/build/`
- 자세한 내용은 `services/ingest/README.md`, `services/alarm-engine/README.md`의 Deploy.

> **참고** 엔진은 wheel을 받으므로 인터넷이 필요하다. 템플릿이 arm64라 기본이 aarch64 wheel이다.

#### 워크플로가 하는 확인

- `deploy-central.yml`의 `build` 작업이 위 빌드를 직접 한다. `plan`과 `apply`는 빌드하지 않고 `build`가 만든 것을 검증해 쓴다.
- `prisma generate`는 수집 번들이 쓰지 않아 불필요하다.
- 산출물 매니페스트 체크섬으로 `apply`가 `plan`이 올린 코드와 같은 것만 실행하는지 확인한다(`infra/aws/README.md`).

#### 남은 backend 몫

- 원격 조치의 두 단계 역할 맡기.

## 5단계 — 알림 발송 [에이전트, 1단계 결정 후]

끝나면: 인시던트가 열리면 정해진 순서대로 Slack·이메일(그리고 업체가 정해지면 문자·전화)이 실제로 나간다.

이 단계의 코드는 에이전트가 만든다. 사람이 할 일은 세 가지다: 정보를 주고(5-1), 키를 넣고(5-2), 한 번 시험한다(5-3).

에이전트 몫:

- [ ] 문자·전화 어댑터(#10): 멱등 키 전달, 오류 문구 가리기, 부분 장애 규칙. 업체 키는 서버 비밀로만
- [ ] Slack·이메일 어댑터 + DEGRADED 감시자 + 10시 요약 + 비상 열람 알림(#39)
- [ ] seed 번호 가드는 이미 있음(#26) — 실제 번호 등록 후 확인 링크로 검증

### 5-1. [사람] 정보 주기 (1단계가 끝났으면 5분)

1. 1단계의 1-2(SES)와 1-3(Slack)을 끝낸다.
2. 허브에 말한다: "Slack 워크스페이스·채널 정했다, SES 주소 인증했다. #39 시작해라."
3. 문자·전화는 1-1이 정해질 때까지 보류다(#10). Slack·이메일만 먼저 진행한다.
4. 기다린다. 허브가 #39 PR을 올리면 승인 요청이 온다. 그 PR에 "어떤 변수를 어디에 넣는지"가 적혀 있다.

### 5-2. [사람] 키·연결 넣기 (#39 infra PR 병합 → `deploy-central` 성공 → 4-3 출력표에 `SlackBotTokenSecretArn`이 보인 뒤, 1시간. 8번은 먼저 시작)

어디서: Slack 앱 관리 화면(api.slack.com), AWS 콘솔(중앙 계정, 서울) 또는 본인 터미널, Supabase(개발 프로젝트), 콘솔, Vercel 프로젝트의 환경변수 설정(Production), GitHub `central` 환경 변수.

이 단계는 **개발 환경(PoC)** 기준이다. 콘솔과 감시자가 쓰는 DB는 2-3의 개발 DB다.

순서: 8번(SES 도메인)을 먼저 시작한다 → 아래 "받는 사람 준비"(가·나) → `central` 환경 비밀 `SSO_ALLOWED_DOMAINS`(4-2 표, 없으면 넣고 `deploy-central` 다시 실행) → 1~5번 → 9번의 Slack 변수와 콘솔 재배포 → 6~7번 → 9번의 SES 변수(8번 인증 뒤).

> **주의** 키·토큰·DB 비밀번호는 Slack·AWS·Supabase·Vercel 화면이나 본인 터미널에 직접 넣는다. 허브·채팅·이슈·PR·저장소에 붙여 넣지 않는다.

> 병합(첫 deploy-console) 전: Vercel Settings → Environment Variables에서 `config/dev.json` `values`에 있는 키(지금은 `TRUSTED_PROXY`·`DATABASE_POOLER`)가 Production 단독 대상이고, 항목이 하나이고, Sensitive가 아닌지 확인한다. 아니면 그 항목을 지운다(지우면 config가 새로 만든다). `pending` 키를 `values`로 옮기는 PR에서도 병합 전에 같은 확인이 필요하다.

> **콘솔 변수 5개는 config PR로 바꾼다 (#412).** `config/dev.json`의 `values`에 있는 `TRUSTED_PROXY`, `DATABASE_POOLER`, `GOOGLE_CLIENT_ID`, `BUS_ALLOWLIST_GUARD`, `AWS_PARTITION`은 deploy-console이 Vercel에 넣고 다음 배포마다 덮어쓴다. Vercel 화면에서 바꾸지 않는다. `CONSOLE_ORIGIN`·`SSO_ALLOWED_DOMAINS`·`SES_IDENTITY_ARN`·`SES_FROM_ADDRESS` 4개는 Vercel에서 바꾼다(config `values`에 넣으면 deploy-console이 `config-var-only-key`로 실패한다). 4개를 바꾼 뒤에는 콘솔을 다시 배포한다(Actions → deploy-console → Run workflow).

> **알아 둘 것** 감시자 Lambda는 `deploy-central` 성공 직후부터 매분 돈다. 7번(감시자 DB 비밀)과 SES 두 변수(4-2, 8번)가 들어가기 전에는 매분 오류로 끝나므로 경보 `alarmops-monitor-watcher-errors`가 ALARM인 것이 **정상**이다(1번 구독을 먼저 해 두면 그 사이 메일이 온다). 그 뒤에도 감시할 문제가 열려 있으면(예: 3-5의 틱이 아직 없거나 3분 넘게 멈춤) 받을 직원이 없을 때(가·나)나 보낸 것이 모두 실패할 때(3번 토큰, 8번 sandbox) 매분 오류다.
> 확인: 모두 넣은 뒤 약 5분 안에 CloudWatch(서울) → 경보 `alarmops-monitor-watcher-errors`가 **OK**로 돌아온다. 5분이 지나도 ALARM이면 아래 "막혔을 때 (5단계)" 표를 본다.

**받는 사람 준비 (먼저, 20분).** 감시자 알림(틱이 멈췄을 때 등)과 10시 요약의 이메일 사본은 Slack 채널이 아니라 **MSP 직원 연락처**(People의 직원, 고객 없음)로 간다. 감시자는 MSP 공용 교대표의 지금 당번에게 Slack DM·이메일을 보내고, 당번이 없거나 당번에게 연락할 곳이 없으면 Role이 Admin인 활성 사용자에 연결된 직원 모두에게 보낸다. 요약 이메일은 활성 MSP 사용자에 연결되고 이메일이 확인된 직원에게만 간다.

가. **개발 DB의 데모 직원 정리.** 개발 DB에는 가짜 직원이 두 곳에서 들어가 있다. seed 직원(`@msp.example`)은 감시자·요약이 실제 받는 사람으로 고르고, 워크플로 데모 사람(id `demo_`)은 감시자가 빼지만 People·교대표 화면을 헷갈리게 한다. 7번 전에 정리한다. **Admin이 혼자면** 나의 0번(두 번째 Admin)을 먼저 하고 돌아온다.
   콘솔 위쪽 메뉴 **Call order** → 그 아래 탭 **Rotations**(`/call-order/rotations`, 직원에게 보인다. 만들기·편집·Delete는 Admin만)에서 **New shared rotation** 버튼 왼쪽에 탭처럼 나란히 있는 교대표 이름으로 어느 쪽인지 고른다(둘 다 보이면 둘 다 한다). 둘 다 없으면(직접 만든 교대표만 있거나 "No shared rotations yet") 교대표는 그대로 두고, 아래 **`MSP day desk`가 보이면**의 2번(`@msp.example` 사용자 Disable)과 확인 조회만 한다.
   - **`데모 교대 (demo)`가 보이면**: `dev-demo-data` 워크플로가 넣은 데모 사람(id `demo_`, 이름에 `(demo)`, `@example.com`)이다. 콘솔에서 지우지 말고 Actions → **dev-demo-data** → `action`: `remove`, `confirm`: `remove`로 실행하고 `dev`를 승인한다(`docs/SETUP-SUPABASE.md` 10단계 "지우기").
     - 확인: 로그에 `OK: 데모 데이터를 지웠습니다`. `BLOCKED`면 그 문서의 "막혔을 때" 표를 따른다. 넣은 적이 없으면 지운 개수가 모두 0이다.
   - **`MSP day desk`가 보이면**: 2-3의 seed(`db/prisma/seed.ts`)가 넣은 직원(`Demo Admin`·`Demo Operator`·`Demo Viewer`·`Demo Engineer`, `@msp.example`)이다. 지우는 스크립트는 없다. 콘솔에서 뺀다.
     1. **Call order › Rotations**에서 `MSP day desk`를 열고 **Delete**로 지운다. 쓰는 곳이 있어 지울 수 없다고 나오면 나를 먼저 하고 돌아와 **Edit members & order**로 seed 직원을 빼고 나에서 만든 직원을 넣는다.
     2. **Settings › Users**에서 `@msp.example` 사용자 넷(`Demo Admin`·`Demo Operator`·`Demo Viewer`·`Demo Field Engineer`)을 하나씩 **Disable…**한다. 비활성 사용자에 연결된 직원은 요약 이메일과 Admin 대체 수신에서 빠진다.
   - 확인: Supabase SQL Editor(개발 프로젝트)에서 아래 두 조회를 실행한다(읽기만 한다).
     ```sql
     -- 감시자·요약이 고를 수 있는 MSP 직원
     select c."id", c."name", c."email", c."slackUserId" is not null as slack, c."emailVerifiedAt" is not null as email_verified, u."role", u."status"
     from "Contact" c left join "User" u on u."id" = c."userId"
     where c."kind" = 'INTERNAL' and c."customerId" is null and c."active"
     order by c."name";
     -- MSP 공용 교대표의 멤버
     select r."name" as rotation, c."name", c."email"
     from "Rotation" r join "RotationMember" m on m."rotationId" = r."id" join "Contact" c on c."id" = m."contactId"
     where r."scope" = 'MSP' and r."customerId" is null
     order by r."name", m."order";
     ```
     첫 조회에서 `@msp.example` 행은 `status`가 `DISABLED`이거나 비어 있고, `@example.com` 행은 없다. 둘째 조회에 `@msp.example`·`@example.com` 주소가 없다.

나. **감시자·요약을 받을 직원 등록.** 본인(과 함께 받을 직원)마다 한다. 콘솔은 "로그인 계정"(Settings › Users의 한 행)과 "알림을 받는 사람"(People의 staff member)을 따로 두고, Users 목록의 **Acts as** 열이 둘의 연결을 보여 준다(`Nobody yet`이면 연결 없음).
   - **연결이 없으면** 10시 요약 이메일 사본과 Admin 대체 수신(당번이 없을 때 Admin에게 가는 감시자 알림)을 받지 못한다.
   - **연결과 무관하게** MSP 공용 교대표(5번)에 든 사람은 당번일 때 감시자 알림을 받는다.
   0. **Admin이 혼자면 두 번째 Admin부터.** 본인 행은 본인이 연결할 수 없다("You can't link or unlink your own sign-in. Ask another admin.", D-35, 12/7 사용자 결정). 동료 한 명을 1번대로 Role `Admin`으로 추가하고, 그 사람이 콘솔에 로그인해 본인 행을 2번대로 연결해 준다. 가의 `Demo Admin` Disable은 그 뒤에 한다. 혼자 운영해야 하면 본인은 요약 이메일·Admin 대체 수신을 받을 수 없고, 5번 교대표에 본인을 넣어 당번 알림만 받는다.
   1. **새 직원이면 Add user 한 번으로 끝낸다.** **Settings › Users** → **Add user** → "Who is this?"에서 **MSP staff**, 이메일은 **회사 도메인 주소**, Role은 직접 고른다(기본값 없음, 감시자 대체 수신을 받을 사람은 `Admin`). **Also add them as a staff member on People (recommended)**는 켠 채로 두고, Slack user id를 알면 넣는다(Slack에서 그 사람 프로필 → **⋮**(더 보기) → **Copy member ID**, `U`로 시작. 표시 이름 `@홍길동`이 아니다. 비워 두면 Slack DM은 못 받는다. 나중에 넣으려면 아래 6번(People의 **Edit…**)). 로그인 계정과 People의 staff member가 함께 만들어지고 바로 연결된다.
      - "A staff member with this e-mail already exists"가 나오면 아무것도 만들어지지 않은 것이다. 체크를 끄고 다시 추가한 뒤 2번의 **Link…**로 그 사람을 고른다.
   2. **이미 로그인 계정이 있는데 연결이 없으면**(그 행에 "No staff member linked: …" 경고가 보이고 Acts as가 `Nobody yet`): 그 행의 **Link…** → **Create a staff member from this sign-in** → **Create and link**(People에 이미 그 사람이 있으면 목록에서 골라 **Link to <이름>**). 본인 행은 0번처럼 다른 Admin이 한다.
   3. **이메일 확인.** 요약 이메일은 **확인된** 회사 도메인 주소로만 간다(감시자는 미확인 주소에도 보낸다).
      - **1번으로 만든 사람**은 그 사람이 콘솔에 **처음** Google로 로그인할 때 자동으로 확인된다(로그인 메일과 staff member 메일이 같을 때).
      - **이미 Google로 로그인한 적이 있는 계정**(Users 목록에서 Google linked가 Yes인 본인·기존 직원, 로그인한 뒤에 2번으로 연결한 사람)은 다시 로그인해도 자동 확인되지 않는다. Admin이 **People** 목록에서 그 사람 행의 메일 옆 **Mark e-mail verified…**로 확인 표시한다(감사 기록이 남는다). SQL로 고치지 않는다.
   4. **회사 도메인 제한.** 요약 이메일 사본은 `central` 환경 비밀 `SSO_ALLOWED_DOMAINS`(4-2 표)의 도메인 주소로만 간다(12/6 사용자 결정, 감시자가 막는다). 이 비밀이 없으면 사본이 하나도 나가지 않는다. 개인 메일(Gmail 등)로 만든 사람은 사본을 받지 못한다.
   5. (선택) 당번을 정한다. **Call order › Rotations** → **New shared rotation**으로 MSP 공용 교대표를 만들고 직원을 넣으면 감시자는 지금 당번에게만 보낸다. 교대표가 없으면 Admin 직원 모두에게 간다. 파일럿 전에는 이것으로 충분하다.
   6. **기존 직원의 Slack id 넣기·확인 표시.** 전 고객 범위 Admin이 **People** → MSP staff의 그 사람 행 → **Edit…** → **Slack user id**에 `U…`(1번의 Copy member ID 값)를 넣고 **Save**. 저장 전에 "A new Slack user id starts not verified" 안내가 나오고, 저장하면 그 행에 `Slack: Needs action: not verified`가 붙는다. 그 Slack 계정이 그 사람 것임을 알면 같은 행의 **Mark Slack verified…** → **Mark Slack verified**(메모는 선택, 주소·번호·Slack ID는 적지 않는다). SQL로 넣지 않는다(감사 기록이 남지 않는다).
      - 확인: 그 행의 Channels needing action이 `None`(다른 채널이 남았으면 그 채널만). 저장·확인 직후 토스트에 "Recorded in the audit log"가 뜬다(DB 감사 기록 `contact.update`·`contact.verify.manual`). 콘솔 Settings › Audit log 화면에는 아직 이 기록이 보이지 않는다(연락처 열람·로그인 연결 기록만 보인다).
      - 확인 전의 Slack id에도 감시자 알림과 인시던트 호출의 Slack DM은 나간다. 다만 호출 경로 상태는 확인된 주소만 "닿는다"로 세므로, 확인 전에는 그 직원만 든 고객에 `UNREACHABLE`이 보인다.
      - Slack id를 다른 값으로 바꾸면 확인이 풀린다(같은 값이면 유지). 되돌려도 확인은 돌아오지 않으니 다시 확인 표시한다.
   - 확인: **Settings › Users** 목록의 Staff·Active 행에 "No staff member linked"·"Linked staff member is deactivated" 경고가 없다. 가의 첫 조회에서 그 사람 행이 `email_verified = t`, `status = ACTIVE`이고(Slack DM을 받을 사람은 `slack = t`), 대체 수신을 받을 사람은 `role = ADMIN`이다. 8번의 sandbox가 풀리기 전이면 그 주소를 SES에도 인증해야 메일이 간다(8번).

1. **경보 주제 구독(먼저).** 감시자 오류와 DB 연결 실패 경보는 SNS 주제(`AlarmTopicArn`)로 간다. 중앙 계정 서울에 SNS 주제를 만들고(DLQ 경보에 이미 쓰는 주제가 있으면 그것) 본인 메일로 **이메일 구독**한다(Slack·SES 구독은 안 된다: 감시자 자신이 그 경로를 보내기 때문). 받은 메일에서 구독을 확인한다. 수집 거절 경보 `alarmops-ingest-account-unmapped`(D-71)도 같은 `AlarmTopicArn`으로 간다.
   - 확인: SNS 구독 상태가 Confirmed. 주제 ARN이 `central` 환경의 `ALARM_TOPIC_ARN`에 있다(4-2 표). 없으면 넣고 `deploy-central`을 다시 실행한다.
   - preflight 스택의 `AlarmTopicName`에는 이 주제의 이름(ARN 맨 끝)을 넣는다(4-7).
2. **Slack 앱 만들기·설치.** 1-3에서 정한, 그 워크스페이스에 앱을 설치할 수 있는 사람이 한다. Slack 화면이 바뀌어도 결과가 같도록 manifest로 만든다(12/10 화면 기준).
   1. 브라우저에서 `https://api.slack.com/apps` → **Create New App** → "Create new app" 창의 **From scratch** 아래 **Paste a manifest** → **Continue**. 템플릿(AI agent·Starter app)은 고르지 않는다(명령·이벤트 권한이 붙는다).
   2. **YAML** 탭에서 내용을 지우고 아래를 붙여 넣는다. **Workspace**는 1-3에서 정한 곳(나중에 못 바꾼다) → **Next**.
      ```yaml
      display_information:
        name: AlarmOps
      features:
        bot_user:
          display_name: AlarmOps
          always_online: false
      oauth_config:
        scopes:
          bot:
            - chat:write
            - users:read
            - users:read.email
      settings:
        org_deploy_enabled: false
        socket_mode_enabled: false
        token_rotation_enabled: false
      ```
      - `token_rotation_enabled: false`는 바꾸지 않는다. 켜면 토큰이 12시간마다 만료되는데 콘솔·감시자는 갱신하지 않아 알림이 멈춘다.
   3. "Review your app"에서 **What it can do in Slack (3)**이 `chat:write`(Post messages)·`users:read`·`users:read.email`이고 **What it can respond to (0)**인지 보고 **Create and Install** → 설치 창에서 워크스페이스 확인 → **허용**(Allow). 워크스페이스가 관리자 승인을 요구하면 승인 요청이 나간다. 승인된 뒤 앱 설정의 **Install App**에서 다시 설치한다.
   - 확인: 앱 설정 → **OAuth & Permissions** → **OAuth Tokens**에 Bot User OAuth Token(`xoxb-`로 시작)이 보인다. **Copy**로 복사해 3번에서만 쓴다(채팅·파일에 붙이지 않는다).
   - 스코프를 나중에 바꾸면 다시 설치해야 하고 토큰이 바뀔 수 있다. 바뀌면 3번을 다시 한다.
   - **이미 설치한 앱(#332, 직원 Slack 자동 연결)**: 앱 설정 → **OAuth & Permissions** → Bot Token Scopes에 `users:read`, `users:read.email`을 더한다 → 위쪽 안내 배너의 **Reinstall to Workspace**를 누르고 허용한다 → 토큰이 바뀌었으면 3번을 다시 한다. 이 작업 전에는 "Find in Slack"이 `missing_scope`로 실패한다(아래 표).
3. **봇 토큰 넣기.** Secrets Manager(서울) → 비밀 `alarmops/central/slack-bot-token` → **비밀 값 검색**(또는 **비밀 값 설정**) → **편집** → **일반 텍스트**에 토큰만 붙이고 저장한다(4-4와 같은 화면). 터미널을 쓰면 토큰이 명령 기록에 남지 않게 한다.
   ```bash
   aws sso login --profile dev
   read -rs SLACK_TOKEN   # 화면에 보이지 않게 붙여 넣고 Enter
   aws secretsmanager put-secret-value --profile dev --region ap-northeast-2 --secret-id alarmops/central/slack-bot-token --secret-string "$SLACK_TOKEN"
   unset SLACK_TOKEN
   ```
   - 확인: 출력에 `VersionId`가 있다. 토큰 값은 출력되지 않는다.
   - Vercel 환경변수에는 토큰을 넣지 않는다. 콘솔과 감시자가 이 비밀을 직접 읽는다(D-66 보충).
4. **봇을 채널에 초대.** MSP 공용 채널(1-3)에서 `/invite @<앱 이름>`. 고객 채널 등록은 아직 없다(콘솔·API 모두 MSP 채널만 받는다). 지금은 MSP 공용 채널에만 초대한다. 직원에게 가는 Slack DM에는 초대가 필요 없다.
5. **MSP 공용 채널 멤버 확인.** 채널 멤버가 콘솔 Settings → Users에서 Type이 "Staff"이고 Role이 Admin 또는 Operator인 사람과 봇뿐인지 본다(D-66 보충). Type이 "Portal · <고객사>"인 포털 사용자는 넣지 않는다(직원은 늘 전 고객 범위다, API-CONTRACT 구현 메모 #69). 포털 사용자나 고객사 사람이 있으면 빼거나 다른 채널을 쓴다. 10시 요약은 모든 고객을 담기 때문이다(D-66 보충). 멤버를 바꿀 때마다 다시 본다.
6. **채널 등록·시험·켜기(한 번에).** 먼저 9번 표의 `SLACK_BOT_TOKEN_SECRET_ARN`을 Vercel에 넣고 콘솔을 다시 배포한다(SES 두 변수는 8번 인증 뒤에 넣어도 된다). 그 전에는 시험 발송이 "Slack is not set up on the server yet"으로 끝난다. 콘솔 Settings → Integrations의 "MSP Slack channels"에서 한 번에 끝낸다. 채널 정보 맨 아래의 Channel ID(`C`·`G`로 시작, 비밀이 아니다)를 **Add channel**에 넣는다(새 채널은 꺼진 채·미확인으로 생긴다). 그 행의 **Send test message**를 누르고 채널에 테스트 메시지가 온 것을 확인한 뒤(행에 "Verified at …"이 보인다) **Enable…**로 켠다. 시험 전에는 Enable을 누를 수 없고, 켜기 전에는 틱에 MSP 목적지가 없어 MSP 알림과 요약이 가지 않으므로 세 단계를 이어서 한다. 관리자(ADMIN, 전 고객 범위)만 볼 수 있다. 시험은 채널당 1분에 1번이라 두 번째는 기다리라는 안내가 나온다. 시험이 실패하면 화면 문구대로 채널 ID와 봇 초대(4번)를 확인한다. 봇을 초대하지 않았을 때도 "the channel ID is not valid"로 나온다(Slack이 두 경우를 같은 오류로 답한다). 채널 ID를 바꾸면 꺼지고 미확인으로 돌아가므로 다시 시험하고 켠다.
7. **감시자 DB 비밀.** 감시자는 전용 DB 사용자 `alarmops_monitor`로 접속한다(`db/sql/roles.sql`, D-56 보충). 개발 DB(Supabase 개발 프로젝트)에서 이 사용자만 만들고 그 주소를 비밀에 넣는다.
   > **주의** `docs/SETUP-PROD-DB.md` 6·7단계를 그대로 따르지 않는다. 그 절차는 엔진·수집 사용자 비밀번호도 새로 정하고 세 비밀을 모두 다시 넣는다. 여기서 `alarmops_engine`·`alarmops_ingest` 비밀번호를 바꾸면 4-4에 넣은 엔진·수집 비밀이 맞지 않아 그 Lambda들이 접속에 실패한다. 아래는 감시자 몫만이다.
   1. 개발 DB의 최신 `dev-db` 실행이 초록인지 본다.
   2. 그 요약 `### dev roles`에 `0 of N privileges differ`가 있는지 본다. 없으면 Run workflow(Branch `main`, `confirm`=`migrate`)로 새로 실행한다(옛 실행의 Re-run이 아니다). SQL Editor에 붙여 넣지 않는다.
      - 확인: 요약에 `0 of N privileges differ`. Run workflow로 새로 실행해도 안전하다(Re-run은 거부된다). 이 파일에는 비밀번호가 없어서 엔진·수집 사용자의 비밀번호는 바뀌지 않는다.
   3. 회사 PC의 Git Bash에서 감시자용 비밀번호를 하나 만든다: `openssl rand -hex 24`. 비밀번호 관리자에 `alarmops_monitor`(개발)로 저장한다.
   4. `psql`로 개발 DB에 소유자로 접속해 **감시자 비밀번호만** 정한다. `\password`는 입력을 두 번 받고 화면에 보이지 않는다.
      ```
      psql "postgresql://postgres.<프로젝트ID>@<Connect 화면의 호스트 그대로>:5432/postgres?sslmode=require"
      \password alarmops_monitor
      \q
      ```
      - `\password alarmops_engine`·`\password alarmops_ingest`는 실행하지 않는다.
      - `psql`이 없을 때만: SQL Editor에서 `alter role alarmops_monitor password '<감시자 비밀번호>';`를 실행하고 쿼리 내용을 지운다. 평문 비밀번호가 쿼리 기록에 남을 수 있으니 나중에 `psql`로 다시 바꾼다.
   5. 연결 문자열 한 줄을 만든다(4-4 참고와 같은 방법). Supabase **Connect** → **Session pooler** 주소를 메모장에 복사하고, `postgres.` → `alarmops_monitor.`, `[YOUR-PASSWORD]` → 3번 비밀번호(대괄호까지 지움), 포트 `:5432` → `:6543`, 끝에 `?sslmode=require`. 사용자 이름의 `.<프로젝트ID>`와 호스트는 Connect 화면 값 그대로 둔다.
      ```
      postgresql://alarmops_monitor.<프로젝트ID>:<감시자 비밀번호>@<Connect 화면의 호스트 그대로>:6543/postgres?sslmode=require
      ```
      - `sslmode=require`가 없으면 감시자가 시작을 거부한다(`monitor.not_configured`). 소유자(`postgres.`) 주소는 넣지 않는다.
      - 주소 끝의 `?sslmode=require`는 그대로 둔다. Lambda가 읽은 뒤 번들한 Supabase CA로 검증하는 연결 설정으로 바꿔 쓰므로, 이미 넣은 비밀을 다시 넣을 필요는 없다.
   6. 4-3 출력 `MonitorDbSecretArn`의 비밀(기본 이름 `alarmops/central/monitor-database-url`)에 넣는다. AWS 콘솔이면 Secrets Manager(서울) → 그 비밀 → **비밀 값 검색**(또는 **비밀 값 설정**) → **편집** → **일반 텍스트**에 한 줄만 붙이고 저장한다. 메모장은 저장하지 않고 닫는다. 터미널이면:
      ```bash
      aws sso login --profile dev
      read -rs MONITOR_DB_URL   # 화면에 보이지 않게 붙여 넣고 Enter
      aws secretsmanager put-secret-value --profile dev --region ap-northeast-2 --secret-id alarmops/central/monitor-database-url --secret-string "$MONITOR_DB_URL"
      unset MONITOR_DB_URL
      ```
      - 확인: 출력에 `VersionId`가 있다. 1~2분 뒤 감시자 로그 그룹 `/aws/lambda/alarmops-monitor-watcher`에 `monitor.failed`·`monitor.not_configured`·`monitor.store_dropped`가 더 나오지 않는다.
8. **SES 도메인 인증과 sandbox 해제(먼저 시작).** 도메인(1-4)이 생기면 바로 한다.
   - SES(서울) → 신원 생성 → 도메인 → Easy DKIM. 나온 CNAME 3개를 DNS에 넣는다. 확인: 신원 상태가 인증됨.
   - SES 계정 대시보드에서 프로덕션 액세스(sandbox 해제)를 요청한다. 용도는 "사내 직원에게 장애 알림, 받는 사람은 회사 직원만"으로 적는다. 답이 오기까지 하루 이상 걸릴 수 있다.
   - 인증되면 `central` 환경 비밀 `SES_IDENTITY_ARN`을 도메인 신원 ARN으로, `SES_FROM_ADDRESS`를 그 도메인 주소로 `gh secret set <이름> --repo hkjs96/alarmops --env central`로 바꾸고 `deploy-central`을 다시 실행한다(4-2, 4-3). `SES_IDENTITY_ARN`은 `preflight` 환경 비밀도 같은 값으로 바꾼다(4-7). Vercel의 같은 이름 변수도 바꾼다(9번).
   - **sandbox가 풀리기 전**에는 받는 주소도 SES(서울)에 인증된 신원이어야 한다. 나에서 넣은 직원 이메일마다 SES → 신원 생성 → 이메일 주소로 등록하고, 그 사람이 받은 메일의 링크를 누른다. 회사 도메인 신원이 인증됐으면 그 도메인 주소는 따로 하지 않아도 된다. 요약 사본은 회사 도메인 주소로만 받으므로(나의 2번) 도메인 인증이 끝나면 이 일은 없어진다.
     - 하지 않으면 그 주소로 가는 감시자 알림과 요약 사본이 거절된다(`MessageRejected`). 업무일마다 10:00에 `monitor.digest_failed`(경보 `alarmops-monitor-watcher-errors`)가 나고, 10:30부터 감시자가 직원에게 "10시 요약 발송" 이상 알림을 보낸다. sandbox를 풀거나 주소를 인증할 때까지 이 경보는 예상된 것이다.
9. **Vercel 변수.** 아래를 **Config**(Secret 아님)로 넣고 콘솔을 다시 배포한다. GitHub **Actions** → `deploy-console` → **Run workflow**(브랜치 `main`). 환경변수만 바꾼 것은 자동 배포가 돌지 않으므로 손으로 실행한다. 실행 뒤 **Review deployments**가 뜨면 승인한다(4-2 스크립트가 배포 환경에 필수 승인자를 둔다). Vercel 화면의 Redeploy로는 바뀐 변수가 반영되지 않는다. Slack 변수(`SLACK_BOT_TOKEN_SECRET_ARN`)는 6번 전에 넣는다.

   | Vercel 변수 | 값 |
   |---|---|
   | `SLACK_BOT_TOKEN_SECRET_ARN` | 4-3 출력 `SlackBotTokenSecretArn` |
   | `SES_IDENTITY_ARN`·`SES_FROM_ADDRESS` | 4-2에 넣은 값과 같게(둘을 같이). `SES_IDENTITY_ARN`은 `preflight` 환경 비밀(4-7)도 같은 값 |
   | `SSO_ALLOWED_DOMAINS` | 이미 SETUP-VERCEL 표대로 넣은 값. 4-2의 `central` 환경 `SSO_ALLOWED_DOMAINS`와 **같아야** 한다. 도메인을 바꾸면 두 곳을 같이 바꾸고 `deploy-central`을 다시 실행한다 |

   - 확인: 실행이 초록 체크로 끝난다(스모크 검사 포함).
   - 4-2·4-3을 이미 끝냈다면: `central` 환경 비밀에 `SSO_ALLOWED_DOMAINS`가 없을 때 4-2 표대로 넣고 `deploy-central`을 다시 실행한다(5-2의 `ALARM_TOPIC_ARN`과 같은 방식).
   - 이메일(SES)은 키가 없다. IAM으로 보낸다(D-52).
   - 문자·전화 업체 키는 #10 PR이 정한 이름으로 나중에 넣는다.

### 5-3. [사람] 시험 한 번 (10분)

1. Slack 채널 시험 발송은 5-2의 6번에서 이미 했다(Settings › Integrations › **Send test message**). 다시 보내려면 같은 버튼을 누른다(채널당 1분에 1번).
2. 이메일은 콘솔에 시험 버튼이 없다. 아래 둘 중 하나로 본다.
   - **기다리기(기본).** 다음 업무일 10:00 KST에 5-2의 나에서 등록한 직원(확인된 회사 주소, 활성 사용자에 연결)에게 요약 사본 이메일이 1통씩 온다. 제목은 `[SEV_3] <날짜> 업무일 요약`이다.
   - **감시자 시험(개발 환경에서만, 바로 보고 싶을 때).** Supabase SQL Editor(개발 프로젝트)에서 틱을 잠깐 멈춘다.
     ```sql
     select cron.alter_job((select jobid from cron.job where jobname = 'alarmops-tick'), active := false);
     ```
     4~5분 뒤 감시자가 당번(없으면 Admin 직원)에게 이메일과 Slack DM을 보낸다. 같은 실행에서 멈춘 작업은 1통으로 묶인다: 여럿이면 이메일 제목 `[SEV_1] [AlarmOps] 문제 N건: 틱 작업 … 외 N-1`에 작업마다 한 줄(`- 틱 작업 …: 사유`)이고, 하나면 제목 `[SEV_1] [AlarmOps] 이상: 틱 작업 …`과 Slack DM `틱 작업 …에 문제가 있습니다`다. Slack DM에는 제목이 없어서 본문 첫 줄이 `문제 N건`(복구는 `복구 N건`)이고, 그 아래에 같은 `- 틱 작업 …: 사유` 줄이 온다. 받았으면 바로 다시 켠다.
     ```sql
     select cron.alter_job((select jobid from cron.job where jobname = 'alarmops-tick'), active := true);
     ```
     - 확인: 1~2분 뒤 복구 알림(이메일 제목 `[SEV_3] [AlarmOps] 복구 N건: 틱 작업 … 외 N-1`, 하나면 `[SEV_3] [AlarmOps] 복구: 틱 작업 …`)이 온다. 3-5의 4번 조회로 `lastFinishedAt`이 다시 바뀌는 것을 본다. 틱이 멈춘 동안에는 인시던트 호출도 멈추므로 실고객이 연결된 뒤에는 하지 않는다.
3. 확인: 정한 Slack 채널에 테스트 메시지가 오고, 그 채널 행에 확인 시각("Verified at …")이 찍힌다. 2번의 이메일이 온다. 문자·전화는 #10이 끝난 뒤에 온다.
4. 다음 업무일 10:00 KST에 MSP 공용 채널에 요약이 1건 온다. 내용이 없으면 "해당 없음" 1줄이다(D-66 보충). 아무것도 안 오면 아래 "막혔을 때 (5단계)" 표의 `digest` 줄을 보고 허브에 알린다.
5. 결과를 허브에 알린다: "Slack 왔다 / 이메일 왔다 / 요약 왔다 / 안 왔다".

> **참고** seed의 가짜 번호로는 발송되지 않는다(#26). 본인의 실제 번호를 등록하고 확인 링크로 검증한 뒤 시험한다.

### 막혔을 때 (5단계)

감시자 로그는 CloudWatch(서울) 로그 그룹 `/aws/lambda/alarmops-monitor-watcher`에 JSON 한 줄(`{"level":…,"msg":…}`)로 남는다(비밀 값·주소는 없다). `msg`로 찾는다. 오류 줄 바로 앞의 `warn` 줄(`monitor.send_failed`, `digest.send_failed`)에 실패한 경로(`channel`·`kind`)와 코드(`code`)가 있다.

| 증상 | 원인과 할 일 |
|---|---|
| (무엇이든 막혔을 때) | 먼저 `preflight`(4-7)를 실행하고, NG 행의 조치 절을 따른다 |
| 요약 이메일 사본이 안 옴, 로그에 `digest.recipients_excluded` | 이 로그는 값이 바뀔 때만 한 번 남으므로 배포 직후 첫 실행 무렵에서 찾는다. `allowedDomains: 0`이면 `central` 환경 비밀 `SSO_ALLOWED_DOMAINS`가 비었거나 반영되지 않았다(4-2 표대로 넣고 `deploy-central` 다시 실행). `count`가 1 이상이면 그 수만큼의 직원 주소가 허용 도메인 밖이다(개인 메일 등). 미확인·미연결 직원은 이 수와 별개로 이미 빠진다(나의 2·3번). 로그에는 주소가 없으니 People에서 직원 메일을 확인한다 |
| 로그에 `monitor.store_dropped` (`code` 필드) | DB 연결·로그인이 실패해 감시자가 연결을 버렸다. `code`로 가른다. `SELF_SIGNED_CERT_IN_CHAIN`·`DEPTH_ZERO_SELF_SIGNED_CERT`·`CERT_HAS_EXPIRED`·`UNABLE_TO_*`(TLS 인증서)면 허브에 알린다. 번들한 Supabase Root 2021 CA(2031-04-26까지 유효)와 서버 인증서가 맞지 않거나 만료된 것이라 CA 상수 교체 PR과 재배포가 필요하다. `ERR_TLS_CERT_ALTNAME_INVALID`면 비밀 주소의 호스트가 pooler 인증서 이름과 다르다. CA 교체가 아니라 5-2의 7번 5대로 호스트를 Connect 화면 값 그대로 다시 넣는다. `28xxx`(`28P01` 등)이면 비밀번호·사용자가 틀렸으니 5-2의 7번 4·5를 다시 한다. `ENOTFOUND`·`EAI_AGAIN`이면 호스트 이름이 틀렸거나 DNS 문제다. 5-2의 7번 5의 호스트를 확인한다. `08xxx`·`57Pxx`·`ECONN*`·`ETIMEDOUT`·`EPIPE`·`EHOSTUNREACH`·`ENETUNREACH`면 DB 상태(Supabase 일시 중지·재시작·네트워크)를 본다. `UNKNOWN`이면 오류 메시지만으로 연결 실패로 판정된 경우다(코드 없음). 허브에 로그 시각을 알린다. 비밀·DB 원인이면 고친 뒤 다음 분에 비밀을 다시 읽어 회복한다(재배포 불필요) |
| 인시던트 호출 이메일이 안 옴. `NotificationJob.lastError`(또는 콘솔 로그)가 `No EMAIL sender is configured`. Slack DM·채널은 옴 | 콘솔(Vercel)에 `SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`가 없다(호출 메일은 콘솔이 보낸다. 감시자 메일은 중앙이 보내므로 따로 온다). 5-2의 9번 표대로 두 값을 Config로 넣고 **Actions → `deploy-console` → Run workflow**를 손으로 실행한다(변수만 바꾸면 자동 배포가 돌지 않는다). `AWS_ROLE_ARN`이 없으면 이메일뿐 아니라 Slack도 `No SLACK sender is configured`로 실패한다(4-5, `docs/SETUP-VERCEL.md` 변수 표). 같은 값 두 번 입력을 없애는 개선은 #330(12/14 리허설) |
| 감시자·호출 메일에 Gmail "주의해야 할 메일" 경고(보낸 사람이 받는 사람 자신으로 보임) | `SES_FROM_ADDRESS`가 개인 주소의 이메일 신원이라 SPF·DKIM이 맞지 않는다. 개발에서는 무시해도 된다. 파일럿 전에 5-2의 8번(도메인은 1-4)대로 회사 도메인 신원(Easy DKIM)을 인증하고 sandbox 해제를 신청한다. 전용 주소(예: `alarmops@<도메인>`)로 `central`·Vercel의 `SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`를 같이 바꾼 뒤 `deploy-central`·`deploy-console`을 실행한다 |
| 직원이 Google로 로그인했는데 메일이 계속 미확인, 콘솔 로그에 `user.google_bind.sso_confirm_failed` | 첫 로그인 때 자동 메일 확인이 DB 오류로 건너뛰어졌다(로그인은 정상). 다시 시도되지 않으므로 Admin이 **People** 목록에서 그 사람 행의 메일 옆 **Mark e-mail verified…**로 확인한다 |
| 로그에 `monitor.not_configured`, `setting`이 `DATABASE_URL_SECRET_ARN` | 감시자 DB 비밀 값이 비어 있거나, 연결 문자열 모양이 아니거나, `sslmode=require`(또는 `verify-ca`·`verify-full`)가 없다. Lambda는 `sslmode`가 없는 주소를 거부한다. 5-2의 7번 5·6을 다시 한다 |
| 로그에 `monitor.not_configured`, `setting`이 `SES_IDENTITY_ARN`·`SES_FROM_ADDRESS` | `central` 환경 비밀 `SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`가 없다(4-2 표, 5단계부터 필수). 넣고 `deploy-central`을 다시 실행한다. `SES_IDENTITY_ARN`을 바꿨으면 `preflight` 환경 비밀(4-7)도 같은 값으로 맞춘다 |
| 로그에 `monitor.failed`, `error`가 `resource_not_found` | 감시자 DB 비밀에 값이 아직 한 번도 들어가지 않았다. 5-2의 7번 6 |
| 로그에 `monitor.failed`, `error`가 그 밖의 라벨(`error` 등) | DB 접속·질의 실패 등 감시자 내부 오류. 연결 문자열이 `alarmops_monitor.<프로젝트ID>` 사용자·풀러 `:6543`인지, 비밀번호가 5-2의 7번 4에서 정한 것인지, 최신 `dev-db`의 roles 표에 다른 행이 없는지(5-2의 7번 1·2) 본다. 라벨만 있고 원인은 안 나온다. 허브에 로그 시각을 알린다 |
| 로그에 `monitor.delivery_failed`, `label`이 `no_recipient`(앞 줄 `monitor.no_recipients`) | 감시할 문제가 열렸는데 받을 MSP 직원이 없다. 5-2의 나: 직원 연락처에 Slack user id나 이메일이 있고, MSP 공용 교대표의 당번이거나 Role Admin·Active 사용자에 연결돼 있어야 한다. 선점이 되돌려지므로 고칠 때까지 매분 난다 |
| 로그에 `monitor.delivery_failed`, `label`이 `all_failed`(앞 줄 `monitor.send_failed`) | 받는 사람에게 보낸 것이 모두 실패했다. `monitor.send_failed`의 값으로 가른다. `channel` `SLACK_DM`·`code` `NOT_CONFIGURED`: 봇 토큰 비밀이 비었거나 토큰이 무효·폐기·스코프 부족이다(5-2의 2·3번). `SLACK_DM`·`INVALID_DESTINATION` 또는 `PROVIDER_REJECTED`: 연락처의 Slack user id가 틀렸다(`U`로 시작하는 member ID, 5-2의 나 2번). `EMAIL`·`PROVIDER_REJECTED`: SES sandbox에서 받는 주소가 인증되지 않았거나(5-2의 8번) 데모 주소다(5-2의 가). `EMAIL`·`NOT_CONFIGURED`: 보내는 신원·주소가 SES에서 인증되지 않았거나 `SES_IDENTITY_ARN`과 `SES_FROM_ADDRESS`가 서로 맞지 않는다(1-2, 5-2의 8번). 확실히 안 간 실패면 선점이 되돌려져 다음 분에 다시 보낸다 |
| 로그에 `monitor.delivery_failed`, `label`이 `rollback_failed` | 선점을 되돌리는 DB 쓰기가 실패했다. 허브에 로그 시각을 알린다 |
| 로그에 `monitor.digest_failed`, `label`이 `send_failed`(앞 줄 `digest.send_failed`) | 10시 요약 일부가 안 나갔다. `kind` `EMAIL`·`code` `PROVIDER_REJECTED`면 sandbox에서 받는 주소가 인증되지 않았다(5-2의 8번). `kind` `SLACK`·`INVALID_DESTINATION`이면 봇이 MSP 채널에 없거나 채널 ID가 틀렸다(5-2의 4·6번). 요약은 하루 한 번만 보내고 그날은 다시 보내지 않는다. 10:30부터 감시자가 "10시 요약 발송" 이상 알림을 보내고, 고친 뒤 다음 업무일에 풀린다 |
| 로그에 `monitor.digest_failed`, `label`이 `record_failed`·`error` | 요약 데이터 조회나 발송 기록이 DB에서 실패했다. 허브에 로그 시각을 알린다 |
| 10:00이 지났는데 요약이 없고 로그에 `digest.no_targets`(오류 아님) | 요약 보낼 곳이 없다: MSP 채널이 켜져 있지 않고(5-2의 6번) 이메일 받을 직원도 없다(5-2의 나). `digest.no_slack_channel`만 있으면 채널만 없다 |
| 기존 직원에 Slack id를 넣으려는데 People에 **Edit…**가 없다 | 전 고객 범위 Admin에게만 보인다. Settings › Users에서 내 Role이 Admin인지, 범위가 일부 고객으로 좁혀져 있지 않은지 본다(5-2 나의 6번) |
| 직원 Slack id를 넣었는데 Rotations에 `UNREACHABLE` | Slack이 확인 전이다. People → 그 행 → **Mark Slack verified…**(5-2 나의 6번) |
| Call order › Rotations에 `데모 교대 (demo)`도 `MSP day desk`도 없다 | 정리할 데모 교대표가 없다. 5-2 가에서 `@msp.example` 사용자 Disable과 확인 조회만 한다 |
| 경보 `alarmops-monitor-watcher-errors`가 ALARM인데 메일이 안 옴 | `AlarmTopicArn`이 비었거나 구독 미확인이다. 5-2의 1번. 주제는 Slack·SES가 아닌 이메일 구독이어야 한다 |
| 5-2를 다 했는데도 경보가 5분 넘게 ALARM | 위 `monitor.` 로그 중 하나를 찾아 해당 행을 따른다. 로그 그룹에 아무것도 없으면 `deploy-central`이 성공했는지(4-3), 함수 `alarmops-monitor-watcher`가 있는지 본다 |
| 시험 버튼을 누르자 "Slack is not set up on the server yet (no bot token), so nothing was sent. …" | 콘솔에 Slack 발송기가 없다. Vercel의 `SLACK_BOT_TOKEN_SECRET_ARN`(ARN 모양)·`AWS_ROLE_ARN`을 넣고 콘솔을 다시 배포했는지 본다(5-2의 9번, 4-5) |
| 시험 결과가 "The test message was not sent: Slack is not set up on the server yet (no bot token)." | 콘솔에 발송기는 있지만 토큰을 쓰지 못했다. 봇 토큰 비밀 값이 비었거나(5-2의 3번), Slack이 토큰을 거부했다(무효·폐기·필요한 스코프 없음: 5-2의 2번에서 다시 설치하고 새 토큰을 3번으로 넣는다) |
| 시험 결과가 "…the channel ID is not valid…" | 채널 ID가 틀렸거나 **봇이 그 채널에 초대되지 않았다**(Slack이 같은 오류로 답한다). 5-2의 4번 `/invite` 뒤 1분 기다려 다시 시험한다 |
| People의 "Find in Slack" 결과·감사 `contact.slack_link_failed`의 reason이 `missing_scope` | 봇 토큰에 `users:read.email` 등이 없다(범위를 더하기 전에 설치한 토큰). 5-2에서 범위를 더하고 재설치한 뒤 토큰이 바뀌었으면 3번을 다시 한다 |
| 시험 결과가 "…Slack refused it…" | 그 밖의 거부. 채널 ID와 봇 초대(5-2의 4번)를 확인하고, 계속되면 허브에 시각을 알린다 |
| deploy-console 로그에 `::error::console-config <KEY> config-var-only-key` | 사람 입력 4키(`CONSOLE_ORIGIN`·`SSO_ALLOWED_DOMAINS`·`SES_IDENTITY_ARN`·`SES_FROM_ADDRESS`)를 `config/dev.json`의 `values`에 넣었다. `pending`으로 되돌리는 PR을 병합하고, 값은 Vercel 프로젝트 변수에 직접 넣는다(회사 도메인·SES 주소는 비밀처럼 저장소에 쓰지 않는다) |
| deploy-console 로그에 `console-config <KEY> existing-secret-type` | Vercel에서 그 변수가 Sensitive·Secret 종류다. 변수를 지우고 config가 새로 만들게 하거나 Config로 직접 만든다(SETUP-VERCEL 막혔을 때 표) |
| deploy-console 로그에 `console-config <KEY> shared-target` 또는 `duplicate-entry` | 변수가 Production 외 환경에도 걸려 있거나 같은 이름이 둘 이상이다. Production만 대상인 항목 하나로 다시 만든다 |
| deploy-console 로그에 `console-config <KEY> mismatch` 또는 `api-error`, 또는 쓰기가 일부만 되고 멈춤 | 지금 production 배포는 그대로다. 다음 deploy-console 실행이 같은 값을 다시 써서 맞춘다. Actions → deploy-console → Run workflow(main)로 바로 다시 실행한다. 그 사이 Vercel 화면 Redeploy는 하지 않는다. 계속되면 허브에 알린다. `AWS_PARTITION`을 Vercel이 예약 이름으로 거부했으면 `pending`·`off`로 둔다 |
| 배포가 smoke 실패로 이전 배포로 되돌려졌는데 변수는 새 값 그대로 | 자동 되돌리기는 배포만 되돌리고 Vercel 프로젝트 변수는 되돌리지 않는다. 값이 잘못이면 되돌리는 config PR을 병합한다 |

## 6단계 — 알람 자동 생성 [에이전트]

**끝났다. 사람이 할 일이 없다.**

- [x] 알람 엔진 리소스 수집기 29종(#48, #51 완료): `SYNC_ACCOUNT`가 리소스를 찾아 `Monitoring=on` 태그 대상에 알람을 만들고 맞춘다. 이게 있어야 "고객이 태그만 붙이면 알람이 생긴다"가 된다
- [x] CloudTrail 태그 변경 → 즉시 동기화 연결(#51 완료)

무엇이 되는가: 고객이 자기 AWS 리소스에 `Monitoring=on` 태그를 붙이면 엔진이 그 리소스의 CloudWatch 알람을 만든다. 태그를 떼면 알람은 남고 콘솔이 확인 필요(NEEDS_REVIEW)로 표시한다(D-16). 알람을 지우려면 사람이 콘솔 Monitoring > Needs review에서 Stop monitoring을 누른다.

언제 눈으로 볼 수 있나: 코드는 끝났지만 실제 계정에는 아직 배포되지 않았다. 4단계(중앙 계정 배포)와 7단계(고객 연결)가 끝나야 돈다. 동작은 7단계의 태그 시험(7-6의 1~3번)에서 확인한다. 권한이 실제로 맞는지는 4-6(#38)에서 먼저 본다.

## 7단계 — 파일럿 고객 연결 [사람]

끝나면: 파일럿 고객 계정의 알람이 울리면 콘솔에 인시던트가 열리고, 정해진 순서대로 호출이 가고, Ack·해결까지 콘솔에서 끝난다.

먼저 끝나 있어야 하는 것: 1-6(고객·계정 ID), 3단계, 4단계(4-5의 값 세 개), 5단계(적어도 Slack).

> **주의 (11/18)** 7-1·7-4·7-5에 필요한 API는 완료됐다(#68, #71). 화면(`/customers/new`, 연결 확인, 연락처 확인 링크)은 #63에서 만드는 중이다. 화면이 머지되기 전에는 이 단계를 시작하지 않는다.

> **주의** 연락처 확인 링크는 알림 채널(#39)이 생겨야 발송된다. 그 전에는 ADMIN이 수동 확인으로 처리한다.

### 7-1. 콘솔에 고객사·AWS 계정 등록 (10분)

어디서: 운영 콘솔 `https://<콘솔>/customers/new` (ADMIN으로 로그인)

1. 콘솔에서 고객사·AWS 계정 등록 → ExternalId 발급
2. 화면 순서는 명세 기준으로 다음과 같다.
   1. **Customer**: 고객사 이름, 로그인 도메인(포털)을 넣는다.
   2. **Organization**: 프로젝트와 서비스를 넣는다.
   3. **AWS account & roles**: 1-6에서 받은 12자리 계정 ID, Env, 리전(서울)을 넣는다. 역할을 고른다.
      - Reader, EventForwarder: 필수. 끌 수 없다.
      - AlarmWriter: 선택, 켬 권장. 꺼 두면 알람 생성·임계치 변경을 못 한다.
      - TagWriter: 선택. 콘솔에서 `Monitoring=on`을 붙이려면 켠다.
      - Remediator: 선택, 꺼짐(D-15). 파일럿에서는 끈 채로 둔다.
3. 확인: 화면에 ExternalId가 자동으로 발급돼 보인다. CloudFormation 실행 링크도 같이 나온다.
4. ExternalId와 연결 ID를 적어 둔다. 7-3과 7-4에서 쓴다.

> **주의** ExternalId는 고객 담당자에게만 준다. 이슈·PR에 적지 않는다.

- [ ] CloudTrail 알림 규칙 2개 동작 확인(`infra/aws/deploy-role-policy.md` 4-2). 첫 실고객 연결 전에 끝낸다.
  - 두 리전(us-east-1, 서울)의 스택이 `CREATE_COMPLETE`이고 스택 이름이 정확히 `alarmops-central-alerts`다. 부트스트랩의 `CentralStackName`·`BusStackName` 값과 다른지는 bootstrap Rules가 막는다(#115). Rules는 스택을 만들거나 업데이트할 때 **그때 올린 템플릿**으로 검사된다. 리소스 변경이 없으면 bootstrap 업데이트는 `The submitted information didn't contain changes`로 끝나는데 정상이다(11/24 확인). 대신 현재 파라미터가 기본값(`alarmops-central`, `alarmops-central-bus`)인지 콘솔의 파라미터 탭에서 확인하고, 앞으로 bootstrap을 업데이트할 때는 반드시 main의 최신 템플릿을 올린다.
  - 두 리전 모두 구독이 `Confirmed`다.
  - 시험 알림이 도착한다.
  - CloudTrail 관리 이벤트 추적이 있다(리전마다 관리 이벤트를 기록하는 추적).
  - 실측: 시험 알림 후 실제 배포 1회를 하고 각 리전에서 규칙 메일 수신 확인(eventName·eventID 포함).
  - 서울 스택에 새 규칙 2개가 있다(D-68): `AlarmOpsGuard-bus-policy`(버스 정책 변경)와 `AlarmOpsGuard-bus-function`(버스 허용 목록 함수 변경). 중앙 부트스트랩 갱신(H2)보다 먼저 이 스택을 갱신한다(H1~H5 순서는 `infra/aws/MIGRATE-CENTRAL.md` 7절).
  - 수동 `bus-allowlist` 1회는 `service-change`와 `bus-policy` 메일 2통이다. 함수가 넣고 빼면 `bus-policy` 메일 1통이다.
  - 알림 소음 개선(직접 호출·거부 규칙 분리, 서울 배포 규칙 추가) 후에는 두 리전 스택을 새 템플릿으로 업데이트(사람). 업데이트 뒤 정상 배포 1회에 `AlarmOpsGuard-deploy` 메일 1통만 오는지 확인한다.

### 7-2. 고객 동의와 읽기 전용 확인 (D-57, 5분)

> **주의 (D-57)** 실고객 계정을 연결하기 전에 확인한다: 고객 동의를 받았는가, 고객 스택은 읽기 전용(Reader·EventForwarder)인가. 리허설용 CT 계정은 그 계정 소유자의 확인을 받았는가.

어디서: 본인(문서·메일 확인). 이 단계에서는 AWS를 건드리지 않는다.

허용 목록은 설치 **전에** 넣지 않는다(D-68). 고객이 스택을 만들고 연결 확인이 통과하면 중앙 함수가 계정을 넣는다(7-4). 단 자동 추가(#328)가 병합되기 전이거나 파일럿 1곳은 수동이다(D-68 적용 시점): 연결 확인 뒤 사람이 Actions → **bus-allowlist** `action=add`로 넣는다(7-4의 5번). 설치~연결 확인 성공 사이의 이벤트는 버스가 거절한다(누락 창).

1. 고객 동의서(또는 메일 승인)가 있는지 본다.
2. 고객에게 보낼 스택 파라미터에 AlarmWriter·TagWriter·Remediator가 7-1에서 고른 것과 같은지 본다. Remediator는 끈다.
3. 확인: 동의 기록이 있고 7-1의 역할 선택과 7-3에 보낼 값이 같다.

### 7-3. 고객에게 스택 설치 요청 (고객 일정에 따름, 작업은 15분)

어디서: **고객의** AWS 계정(서울). 고객 담당자가 직접 한다. 우리는 고객 계정에 들어가지 않는다.

1. 고객에게 `infra/customer-stack/template.yaml` 설치 요청
   - 파라미터: 중앙 역할 ARN, ExternalId, 중앙 버스 ARN
2. 고객 담당자에게 보낼 것: 템플릿 파일(또는 7-1 화면의 CloudFormation 실행 링크)과 아래 파라미터 값.

   | 파라미터 | 값 | 어디서 나오나 |
   |---|---|---|
   | `CentralRoleArn` | 중앙 역할 ARN | 4-5에서 적어 둔 출력 `CentralRoleArn` |
   | `ExternalId` | 16자 이상 문자열 | 7-1에서 콘솔이 발급 |
   | `CentralEventBusArn` | 중앙 버스 ARN | 4-5에서 적어 둔 출력 `CentralBusArn` |
   | `EnableAlarmWriter` | `true` 권장(기본 `false`) | 7-1에서 고른 것과 같게 |
   | `EnableTagWriter` | 7-1에서 고른 것과 같게(기본 `false`) | |
   | `EnableRemediator` | `false` 그대로 | 파일럿에서는 켜지 않는다 |
   | `RemediatorCallerRoleArn` | 비워 둔다 | `EnableRemediator`가 `true`일 때만 필요 |

- **이미 설치한 계정(리허설 C, 파일럿)은 스택을 1회 갱신한다**(D-07 개정, H5). Reader 신뢰에 중앙 전용 역할 `AlarmOpsBusAllowlist`가 더해진다. 새 템플릿으로 `Replace existing template`, 파라미터는 이전 값 그대로. 중앙 부트스트랩 스택 갱신(H2)이 **먼저** 끝나 있어야 한다(IAM은 없는 역할 ARN을 신뢰 정책에 넣는 것을 거부한다). 갱신 전까지는 수동 `bus-allowlist`(`action=add`)를 쓴다. H1~H5 순서는 `infra/aws/MIGRATE-CENTRAL.md` 7절.
- 고객이 경계(`PermissionsBoundaryArn`)를 쓰면 연결 점검(Reader·이벤트 전달)을 돌려 AccessDenied가 없는지 확인한다.
- **고객에게 함께 안내할 것(D-63)**:
  - (a) 이름이 `[`로 시작하는 알람은 AlarmOps/MSP용으로 예약된다. 고객이 그런 이름으로 알람을 직접 만들지 않아야 하며, 그런 이름의 알람은 AlarmOps가 설정을 덮어쓸 수 있다(AlarmWriter를 켠 경우).
  - (b) D-63 이전 템플릿으로 이미 설치한 고객은 스택을 갱신해야 한다. CloudFormation 콘솔 → 해당 스택(`alarmops-customer`) → 업데이트 → `Replace existing template`(기존 템플릿을 새 파일로 바꾸는 선택지. 한국어 콘솔 표기는 다를 수 있다) → 새 `template.yaml` 올리기 → 파라미터는 이전 값 그대로 유지 → `CAPABILITY_NAMED_IAM` 승인 후 제출. 자세한 것은 `infra/customer-stack/README.md`의 "기존 스택 갱신".

3. 고객 담당자가 할 일:
   1. 자기 AWS 콘솔에서 리전을 **서울(ap-northeast-2)** 로 바꾼다.
   2. CloudFormation에서 새 스택을 만들고 템플릿 파일을 올린다. 스택 이름은 고객이 정한다.
   3. 위 파라미터를 넣는다.
   4. IAM 역할을 만든다는 확인란을 체크하고 스택을 만든다.
4. 확인(고객에게 물어본다): 스택 상태가 생성 완료다. 출력에 `ReaderRoleArn`, `EventForwarderRoleArn`이 보인다. AlarmWriter를 켰으면 `AlarmWriterRoleArn`도 보인다.

> **참고** 이 스택은 고객 계정에 역할(`AlarmOps-Reader` 등)과 EventBridge 규칙 2개(`AlarmOps-AlarmStateChange`, `AlarmOps-TagChange`)를 만든다. 역할별 권한은 `infra/customer-stack/README.md`에 있다. 고객이 물으면 그 문서를 보낸다.

### 7-4. 설치 직후: 연결 확인 → 허용 목록 확인 → 알람 상태 한 번 바꿔 수신 확인 (10분)

어디서: 운영 콘솔, 7-1과 같은 화면의 3번째 단계

1. 콘솔 "연결 확인" → 역할별 OK
2. **Check connection**을 누른다.
3. 역할 행이 잠깐 `Checking…`으로 바뀐다. 기다린다.
4. 확인: 켠 역할이 모두 OK로 보인다. EventForwarder는 이 버튼으로 시험되지 않고, 첫 이벤트가 오면 `OK · EVENTS RECEIVED`가 된다.
5. **허용 목록 확인**: 연결 확인이 통과하면 중앙 함수가 그 계정을 버스에 넣는다. 본인 터미널에서 중앙 계정 세션(개발 환경은 `--profile dev`)으로 확인한다.
   ```bash
   aws events describe-event-bus --name alarmops-central --profile dev --query Policy --output text
   ```
   출력에 `acct-<12자리>` 문장이 보이고, `bus-policy` 알림 메일 1통이 왔는지 본다. 없으면 실패 코드로 조치한다.
   **#328 병합 전이거나 파일럿 계정이면 문장이 없는 것이 정상이다**(연결 확인이 함수를 부르지 않는다). 이 경우 Actions → **bus-allowlist** → `action=add`, `account_id`·`confirm`에 계정 ID 12자리를 같게 넣고 `central-bus` 환경 승인을 눌러 수동 추가한 뒤 위 명령을 다시 실행해 `acct-<12자리>`를 확인한다. `reference`에는 콘솔 연결 id만 넣는다(실행 요약에 그대로 남으므로 ExternalId 등 비밀값을 넣지 않는다). 수동으로 넣은 계정은 콘솔·API의 허용 목록 상태(`busAllowlistStatus`)가 `NONE`이나 `ADD_FAILED`로 보일 수 있다(엔진 기록만 보기 때문, #347). 이때 실제 허용 여부는 위 `describe-event-bus` 결과로 판단한다.

   | 연결 확인 실패 코드 | 뜻과 조치 |
   |---|---|
   | `ASSUME_ROLE_FAILED` | 고객 스택이 아직 없거나 옛 템플릿(Reader 신뢰에 전용 역할 없음)이거나 ExternalId가 다르다. 7-3(이미 설치한 계정은 1회 갱신)과 ExternalId를 확인한다 |
   | `ACCOUNT_MISMATCH` | Reader를 맡았는데 다른 계정이다. 7-1에 넣은 계정 ID가 맞는지 본다 |
   | `DENIED_ACCOUNT` | 중앙 계정이거나 거부 목록의 계정이다. 계정 ID를 다시 본다 |
   | `DESCRIBE_FAILED`·`PUT_FAILED`·`VERIFY_FAILED` | 중앙 쪽 문제다(권한, 정책 크기 한도, 동시 변경). 함수 로그(`bus.allow_refused`)를 보고 허브에 알린다. 급하면 비상 수동 경로 |
   | `CONFIG`·`INTERNAL` | 부트스트랩 스택의 함수 환경변수·코드 문제다. 허브에 알린다 |

   **비상 수동 add**: 함수 경로가 막혔을 때만. Actions → `bus-allowlist` → Run workflow(Branch `main`), `action=add`, `account_id`·`confirm`에 계정 ID 12자리를 같게 넣고 `central-bus` 환경 승인을 누른다. 옛 실행의 Re-run(실행 화면의 Attempt가 2 이상)이 요청한 승인은 누르지 않는다. 끝나면 이 절의 5번처럼 `acct-<12자리>`를 확인한다.
   **수동 `bus-allowlist`가 도는 동안(add·remove·migrate)에는 콘솔에서 연결 확인·해지 처리를 하지 않는다.** 함수와 이 워크플로는 같은 버스 정책을 읽고 통째로 쓰며 서로 직렬화되지 않는다. 워크플로는 쓰기 직전에 정책을 다시 읽어 달라졌으면 아무것도 쓰지 않고 멈추고, 쓴 뒤에는 남긴 문장이 그대로인지 확인한다. 그래도 쓰기 직전 몇 초는 남으므로 실행 중에는 함수 호출을 만들지 않는다. 읽기 실패(`describe-event-bus` 오류)는 빈 정책으로 보지 않고 실행을 실패시킨다(아무것도 쓰지 않음).
6. **알람 상태 한 번 바꿔 수신 확인**: 허용 목록에 들어간 뒤 고객 계정의 알람 하나를 상태 변경시키고(7-6의 5번처럼) 콘솔에 이벤트가 들어오는지 본다. 설치~연결 확인 성공 사이에 놓친 이벤트가 있을 수 있어 이 확인이 필요하다.
7. EventForwarder가 `WAITING FOR THE FIRST EVENT`면 고객 계정에서 `Monitoring` 태그가 없는(감시 중이 아닌) 시험 리소스(예: 새 SQS 큐)에 `Monitoring=off` 태그를 붙인다. 이미 `Monitoring=on`인 리소스에 붙이면 알람은 남지만 확인 필요(Needs review)로 바뀌므로 쓰지 않는다. 고객 스택은 `Monitoring`·`Threshold_*` 키가 든 태그 변경과 알람 상태 변경만 중앙으로 보내므로, 다른 키(`Team=…`)로는 이벤트가 오지 않는다. `off`는 알람을 만들지 않는다. 2~5분 뒤 화면을 새로고침하면 First event에 시각이 찍힌다.

### 7-5. 호출 순서·담당자 등록 (15분)

어디서: 운영 콘솔. 마법사의 **Call order** 단계, 나중에는 그 고객의 호출 순서 패널(Call order)

1. 호출 순서·담당자 등록, 연락처 확인 링크 발송
2. Responders에 사람을 넣는다. MSP 직원은 템플릿으로, 고객 쪽 사람은 이름과 역할(Pageable 또는 Notify only)로 넣는다.
3. 누구를 먼저 부를지 고른다(All at once / Customer rotation / Shared MSP rotation / Custom steps).
4. Timing을 고른다. Standard면 Slack 즉시 → 문자 2분 → 전화 7분 → 전원 전화 12분이다.
5. 확인: 미리보기 문장에 실제 이름과 순서가 나온다. 패널에 `UNREACHABLE`(아무도 호출되지 않음)이 보이지 않는다.
6. 연락처 확인 링크를 보낸다. 받은 사람이 링크를 눌러야 그 번호·주소가 검증된다.
   - 확인: 그 사람의 채널이 확인됨으로 바뀐다.

### 7-6. 시험: 태그 → 알람 → 인시던트 → 호출 → Ack → 해결 (30분)

어디서: 고객 계정(고객 담당자) + 운영 콘솔(본인)

먼저 태그 시험(6단계 확인)을 한다. AlarmWriter를 켰을 때만 한다.

1. 고객 담당자가 시험용 리소스 하나(예: EC2 인스턴스)에 태그 `Monitoring` = `on`을 붙인다.
2. 기다린다. 태그 변경은 CloudTrail 이벤트로 중앙에 온다. 걸리는 시간은 4-6(#38)에서 잰 값을 따른다.
3. 확인: 고객 계정의 CloudWatch 알람 목록에 태그 `ManagedBy` = `AlarmOps`가 붙은 새 알람이 생긴다.

다음으로 알람 시험을 한다.

4. 시험 알람 1건(임계값 낮춘 알람) → 인시던트 열림 → 전화 → Ack → 해결까지 확인
5. 고객 담당자가 고객 계정의 CloudWatch에서 알람 하나의 임계값을 지금 값보다 낮춰 바로 울리게 한다. 3번에서 생긴 알람을 써도 되고, 시험용 알람을 새로 만들어도 된다.
6. 순서대로 본다.

   | 언제 | 무엇이 보이나 |
   |---|---|
   | 알람이 ALARM이 된 뒤 1~2분 | 콘솔 Incidents에 새 인시던트가 열린다. 틱이 1분마다 돌기 때문에 바로는 아니다 |
   | 인시던트가 열린 직후 | 7-5에서 정한 첫 단계(Standard면 Slack)가 온다 |
   | 그 뒤 | 아무도 Ack 하지 않으면 다음 단계로 넘어간다(Standard면 2분에 문자, 7분에 전화) |

7. 전화를 받는 사람이 콘솔에서 그 인시던트를 **Acknowledge** 한다.
   - 확인: 다음 단계 호출이 더 오지 않는다. 인시던트 타임라인에 누가 언제 Ack 했는지 남는다.
8. 고객 담당자가 임계값을 원래대로 돌린다.
9. 콘솔에서 **Resolve…** 를 눌러 해결한다.
   - 확인: 인시던트가 Active 탭에서 사라진다.

> **참고** 문자·전화는 5단계의 #10이 끝나야 간다. 그 전에는 Slack·이메일까지만 확인한다.

### 7-7. iPhone 확인 (10분, #28)

어디서: 실제 iPhone의 Safari

1. 실제 iPhone Safari로 콘솔 확인(#28)
2. `https://<콘솔>/login`으로 로그인한다.
3. 볼 것:
   - Incidents 목록이 읽힌다.
   - 고객 트리가 옆에 붙지 않고 단계 시트로 열린다.
   - 인시던트 하나를 열어 Acknowledge 버튼을 손가락으로 누를 수 있다.
   - 호출 순서 패널에서 사람을 추가할 때 버튼이 손가락 밑에서 움직이지 않는다.
4. #28 이슈에 점검 목록이 있으면 그것도 따른다.
5. 이상한 곳은 화면을 캡처해 허브에 준다. 캡처에 실제 전화번호가 보이면 가린다.

### 막혔을 때 (7단계)

| 증상 | 원인과 할 일 |
|---|---|
| `/customers/new`가 빈 자리표시자 화면 | 아직 구현 전이다. 허브에 알린다(위 주의) |
| `bus-allowlist`: `the confirmation does not match the account id` | `confirm`에 넣은 값이 `account_id`와 다르다. 아무것도 바뀌지 않았다. Run workflow로 새로 실행해 입력을 다시 넣는다(Re-run은 거부된다) |
| `bus-allowlist`: 자격 증명 단계에서 실패 | `central-bus` 환경 변수 `CENTRAL_BUS_DEPLOY_ROLE_ARN`이 없거나, 역할 신뢰의 `sub`가 `environment:central-bus`가 아니다. 4-2 |
| 연결 확인(계정 추가)이 매번 `VERIFY_FAILED`인데 `describe-event-bus` 정책에는 그 계정의 `acct-<12자리>` 문장이 있고 `events:source`가 `"aws.*"`(대괄호 없는 문자열)다 | #446 병합 뒤 bootstrap을 갱신하지 않아 함수가 옛 코드다. 옛 코드는 EventBridge가 돌려준 문자열을 배열 `["aws.*"]`와 다르다고 보아 확인에서 실패한다(문장은 이미 쓰였다). 4-1 10번으로 `alarmops-central-bootstrap`을 갱신하고 `bus-function` 알림 메일(UpdateFunctionCode)을 확인한 뒤 연결 확인을 다시 누른다. 결과가 `already`로 바뀐다(#444) |
| 연결 확인이 `ASSUME_ROLE_FAILED` | 고객 스택이 없거나 Reader 신뢰에 전용 역할 `AlarmOpsBusAllowlist`가 없다(옛 템플릿) 또는 ExternalId가 다르다. 이미 설치한 계정은 7-3의 1회 갱신을 하고(중앙 부트스트랩 갱신이 먼저), 그 전에는 수동 `bus-allowlist`(`action=add`). 중앙 부트스트랩을 아직 갱신하지 않았으면 고객 스택 갱신이 `Invalid principal`로 실패한다 |
| 해지 처리가 `STILL_ALLOWED`, 또는 수동 `bus-allowlist` `action=remove`가 `H3·H4 먼저`로 실패 | 옛 CloudFormation 문장(`AllowListedCustomerAccounts`)이 그 계정을 아직 principal로 갖는다. `migrate`(H3)와 버스 스택 갱신(H4)을 마친 뒤 Run workflow로 새로 실행한다. `infra/aws/MIGRATE-CENTRAL.md` 7절 |
| `bus-allowlist`: `The stack has no BusName output` | 버스 스택이 옛 템플릿이다. 지금의 `infra/aws/central-bus.yaml`로 먼저 갱신한다 |
| `bus-allowlist`: `the bus policy changed since it was read` 또는 `a statement that the write kept is missing` | 함수나 다른 실행이 같은 시간에 버스 정책을 바꿨다. 앞의 것은 아무것도 쓰지 않았다. 뒤의 것은 `describe-event-bus`로 `acct-*` 문장 수를 확인하고(필요하면 CloudTrail `PutPermission`), 빠진 계정은 Run workflow로 새로 `add`를 실행한다. 실행 중에는 콘솔 연결 확인을 하지 않는다 |
| `bus-allowlist`: `the bus policy read returned nothing` | `describe-event-bus` 호출이 실패했다(권한·쓰로틀링). 아무것도 쓰지 않았다. 원인을 고친 뒤 Run workflow로 새로 실행한다 |
| `bus-allowlist`: `account statement verification failed (see missing and different counts)` | Verify 단계에서 다시 읽은 실제 정책에 `acct-*` 문장이 없거나(missing) 기준과 다르다(different). 로그의 두 숫자를 보고 Run workflow로 `migrate`를 새로 실행한다. 계속되면 허브에 알린다. H4는 하지 않는다 |
| `bus-allowlist`: `Re-run refused`로 빨간색 | 옛 실행을 Re-run했다. 이번 시도는 아무것도 바꾸지 않았다(이전 시도는 이미 바꿨을 수 있다). 먼저 `describe-event-bus`로 지금의 `acct-*` 문장을 확인하고, 필요하면 Actions → `bus-allowlist` → Run workflow(Branch `main`)로 새로 실행해 입력을 다시 넣는다(`action`의 첫 값은 `remove`이므로 확인하고 고른다). Re-run도 `central-bus` 승인을 먼저 요청하므로 승인자는 Re-run을 승인하지 않는다. 이 확인(#467)이 생기기 전에 만들어진 실행은 Re-run해도 멈추지 않고 옛 입력을 다시 적용하므로(뺀 계정이 다시 허용될 수 있다) Re-run하지 않는다 |
| 고객 스택 생성 실패: `ExternalId` | 16자 미만이거나 비어 있다. 7-1에서 발급된 값을 그대로 넣는다 |
| 고객 스택 생성 실패: `CentralEventBusArn` | 버스 ARN 형식이 아니다(`arn:<파티션>:events:<리전>:<12자리 계정>:event-bus/<이름>`, 파티션은 `aws`·`aws-cn`·`aws-us-gov`). 출력 `CentralBusArn`을 그대로 넣는다 |
| 연결 확인에서 `Trust policy rejects our role — check ExternalId` | 고객이 넣은 `ExternalId`나 `CentralRoleArn`이 다르다. 고객이 스택 파라미터를 고친다 |
| 연결 확인에서 EventForwarder가 계속 `WAITING FOR THE FIRST EVENT` | ① 아직 전달 대상 이벤트가 없었다: 7-4의 5번(`Monitoring=off` 태그). `Team=…` 같은 다른 키는 고객 쪽 규칙이 거른다. ② 그래도 안 되면 계정이 버스 허용 목록에 있는지, 스택의 `CentralEventBusArn`이 맞는지 본다 |
| 알람은 울렸는데 인시던트가 안 열림 | ① 허용 목록에 들어가기 전의 이벤트다(설치~연결 확인 성공 사이): 허용 전 이벤트는 버려진다. 7-4의 5번으로 `acct-<12자리>`를 확인하고 알람 상태를 한 번 더 바꾼다. ② 틱이 멈췄다: 3-5의 4번으로 확인한다. ③ 수집이 거절했다(#338): 콘솔에 계정이 없거나(등록 직후 5분 안 포함) 비활성·연결 삭제 상태다. CloudWatch 지표 `AlarmOps/Ingest` `IngestAccountRejected`(reason별)와 수집 λ 로그 `ingest.account_rejected`를 본다. 7-1로 등록을 확인하고 5분 뒤 알람 상태를 한 번 더 바꾼다 |
| 인시던트가 고객 이름 없이(미매핑) 열림 | #338 이전에 들어온 과거 행이다. 지금은 미등록 계정 이벤트가 인시던트를 열지 않는다(위 ③). 계정은 7-1로 등록한다 |
| 경보 `alarmops-ingest-account-unmapped`가 울림(경보 주제 메일) | 등록되지 않은 계정의 알람이 수집에서 거절되고 있다(D-71, 원문은 남지 않아 되살릴 수 없다). 콘솔에서 IngestRejection(`account_unmapped`)의 계정 ID를 확인한다. 그 계정이 고객 계정이면 7-1로 등록하거나 계정 ID 오타·상태(비활성·연결 삭제)를 고친다. 7-1에서 등록한 계정이 아니라 예상하지 못한 계정이면 `bus-allowlist` `action=remove`(7-4의 5번)로 허용 목록에서 뺀다. 새로 등록한 계정은 "계정 없음" 캐시 때문에 최대 5분 거절되지만, 이 경보는 5분 합계 4개 중 3개(감지까지 약 15분 이상)라 그것만으로는 울리지 않는다. 등록을 고친 뒤 5분이 지나면 거절이 멈추고 경보는 OK로 돌아온다. 경보 주제 `AlarmTopicArn`이 비어 있으면 경보는 있어도 알림이 가지 않는다(5-2의 1번) |
| 인시던트는 열렸는데 호출이 안 옴 | 5단계가 안 끝났거나, 그 고객의 호출 순서에 사람이 없다. 7-5 |
| 태그를 붙였는데 알람이 안 생김 | 고객 스택의 `EnableAlarmWriter`가 `false`다. 고객이 `true`로 스택을 갱신한다. 그래도 안 되면 4-6 결과를 허브와 본다 |

## 완전 자동으로 도는 것과 사람이 남는 것

**자동**: 알람 수신 → 그룹·인시던트 → 호출 순서대로 발송 → 미응답 시 다음 단계 → Ack·해결 기록 → 업무 시간 요약 → 해지 고객 정리·파기.

**사람**:

- 새 고객 연결(스택 설치는 고객 계정)
- 해지 승인
- legal hold
- 비상 번호 열람
- 업체·키 관리
- MSP 공용 채널 멤버 확인(전 고객 범위 ADMIN·OPERATOR만, 5-2의 5번)
- 감시자·요약을 받는 직원 관리: 직원이 들고 날 때 연락처·사용자 연결·교대표를 고친다(5-2의 나)
- 한국 공휴일 데이터 연 1회 갱신: 매년 12월에 다음 해 공휴일(`packages/core/src/koreanHolidays.ts`) 갱신 PR을 허브에 요청한다. 임시공휴일이 발표되면 그때도. 데이터가 끝나 가면 감시자가 알린다
- PR 병합 승인

## 진행 순서 요약

1. 1단계 결정
2. 2단계(오늘 가능)
3. 3·4단계는 에이전트 템플릿이 먼저, 사람 배포가 뒤 (개발 리허설 자동 실행은 [4-8](#4-8-사람-리허설-자동-실행-334-d-70))
4. 5·6단계는 에이전트
5. 7단계 파일럿
