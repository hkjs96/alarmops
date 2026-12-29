# Supabase 개발 DB 설정

이 문서는 개발 DB를 처음 만드는 사람을 위한 순서다. 끝까지 하면 Supabase(서울)에 개발 DB가 생기고, GitHub가 그 DB에 테이블을 만들 수 있게 연결된다.

- 처음 한 번만 하면 된다.
- 30분쯤 걸린다.

> **참고** Supabase 화면의 메뉴 이름은 자주 바뀐다. 아래 설명과 이름이 조금 달라도 **용도**가 같은 것을 고르면 된다.

> **주의** 비밀번호와 연결 주소는 채팅, 이슈, PR, 커밋 어디에도 붙여 넣지 않는다. 비밀번호 관리자, GitHub 시크릿, 회사 PC의 `.env` 세 곳에만 둔다.

> **주의** 테이블은 항상 `prisma migrate`로만 만든다. `prisma db push`는 쓰지 않는다(D-10).

> **주의** **5단계(Data API 끄기)와 4단계의 4번(main만 허용)은 건너뛸 수 없다.** 이 둘을 하기 전에는 6단계(테이블 만들기)를 실행하지 않는다. 4단계 3번(승인자)은 D-59 개정(12/15)으로 두지 않는다.

## 목차

1. [Supabase 프로젝트 만들기](#1-supabase-프로젝트-만들기)
2. [요금제와 백업 확인](#2-요금제와-백업-확인-d-10)
3. [연결 주소 두 개 찾기](#3-연결-주소-두-개-찾기)
4. [GitHub에 환경과 시크릿 만들기](#4-github에-환경과-시크릿-만들기)
5. [테이블을 만들기 전에: Data API 끄기 (필수)](#5-테이블을-만들기-전에-data-api-끄기-필수)
6. [개발 DB에 테이블 만들기](#6-개발-db에-테이블-만들기-dev-db-워크플로)
7. [회사 PC의 `.env`에 같은 값 넣기](#7-회사-pc의-env에-같은-값-넣기-나중에)
8. [비밀번호 바꾸기](#8-비밀번호-바꾸기)
9. [main 브랜치 보호](#9-main-브랜치-보호-권장)
10. [데모 데이터 넣기/지우기](#10-데모-데이터-넣기지우기-dev-demo-data-워크플로)

## 1. Supabase 프로젝트 만들기

1. https://supabase.com 에 회사 계정으로 로그인하고 새 프로젝트를 만든다.
2. 이름을 짓는다.
   - 값: `alarmops-dev`처럼 개발용임이 드러나게
3. 리전을 고른다.
   - 값: **Northeast Asia (Seoul)**, 코드로는 `ap-northeast-2`

   > **주의** 리전은 나중에 바꿀 수 없다.
4. 데이터베이스 비밀번호를 화면의 자동 생성 버튼으로 만든다.

   > **참고** 직접 지으면 `@`, `/`, `#` 같은 기호 때문에 주소가 깨질 수 있다.
5. 만든 비밀번호를 **바로** 비밀번호 관리자에 저장한다.

   > **주의** 이 화면을 떠나면 다시 볼 수 없다. 잊으면 8단계처럼 새로 만들어야 한다.
6. 프로젝트가 준비될 때까지 1~2분 기다린다.
7. Postgres 버전을 확인한다.
   - 어디서: 프로젝트 설정의 데이터베이스 정보
   - 확인: **15 이상**. 새 프로젝트는 보통 15 또는 17이다.

## 2. 요금제와 백업 확인 (D-10)

- [ ] 조직 요금제가 **Pro**다. 무료 요금제는 한동안 쓰지 않으면 프로젝트가 멈춘다.
- [ ] 백업 설정에서 **PITR(Point in Time Recovery, 특정 시각으로 되돌리기)** 을 켤 수 있는지 본다. PITR은 Pro의 유료 추가 기능이다. 먼저 컴퓨트 크기를 Small 이상으로 올려야 켤 수 있다.
- [ ] 개발 프로젝트는 PITR 없이 하루 한 번 자동 백업만으로 시작해도 된다. **파일럿 고객 데이터가 들어가는 운영 프로젝트는 PITR을 켠 뒤에 연다.** 비용이 붙으므로 켜는 시점은 직접 정한다.

## 3. 연결 주소 두 개 찾기

- 어디서: 프로젝트 화면 위쪽의 **Connect** 버튼(또는 프로젝트 설정의 Database)
- 연결 주소가 여러 개 나온다. 그중 두 개가 필요하다.

| 우리가 부르는 이름 | Supabase에서 고를 것 | 포트 |
|---|---|---|
| `DATABASE_URL` | 풀링 연결 중 **Transaction** 방식 (Transaction pooler) | 6543 |
| `DIRECT_URL` | 풀링 연결 중 **Session** 방식 (Session pooler) | 5432 |

- `DATABASE_URL` 용도: 앱이 평소에 쓰는 연결. 짧은 연결을 많이 받는다.
- `DIRECT_URL` 용도: 테이블을 만들고 바꾸는 작업(마이그레이션) 전용.

순서:

1. 두 주소를 각각 복사한다.
   - 모양은 아래와 비슷하다.
     ```
     postgresql://postgres.<프로젝트ID>:[YOUR-PASSWORD]@aws-0-ap-northeast-2.pooler.supabase.com:<포트>/postgres
     ```
2. 두 주소의 `[YOUR-PASSWORD]` 자리(대괄호 포함)를 1단계의 비밀번호로 바꾼다.
3. `DATABASE_URL`(포트 6543) 끝에 아래를 붙인다. Prisma가 풀링 연결에서 동작하려면 꼭 필요하다.
   ```
   ?pgbouncer=true&connection_limit=1
   ```
   - 주소에 이미 `?`가 있으면 `?` 대신 `&`로 이어 붙인다.
4. `DIRECT_URL`(포트 5432)에는 아무것도 붙이지 않는다(`sslmode`가 없으면 `require`로 본다). `sslmode`를 직접 넣었다면 `require` 이상이어야 한다. `disable`·`allow`·`prefer`면 `dev-db`가 거부한다.
5. 완성한 두 주소를 비밀번호 관리자에 같이 저장한다.

> **참고** "Direct connection"이라고 적힌 주소(`db.<프로젝트ID>.supabase.co`)도 포트가 5432다. 하지만 IPv6 전용이라 GitHub Actions에서는 접속이 안 된다. `DIRECT_URL`에는 Session 방식 주소를 쓴다.

## 4. GitHub에 환경과 시크릿 만들기

1. `dev` 환경을 만든다.
   - 어디서: GitHub 저장소 **Settings > Environments > New environment**
   - 값: 이름을 정확히 `dev`로
2. 시크릿 두 개를 넣는다.
   - 어디서: `dev` 환경 화면의 **Environment secrets** → **Add environment secret**
   - 값: 이름은 글자 그대로여야 한다.
     - `DEV_DATABASE_URL` : 3단계의 `DATABASE_URL` (포트 6543, 끝에 `?pgbouncer=true&connection_limit=1`)
     - `DEV_DIRECT_URL` : 3단계의 `DIRECT_URL` (포트 5432). `sslmode`를 넣었다면 `require` 이상
3. 필수 승인자는 **두지 않는다**(D-59 개정 12/15, 개발 DB 한정).
   - 어디서: 같은 화면의 **Required reviewers**(필수 승인자). 켜져 있으면 체크를 끄고 저장한다.
   - 효과: `db/prisma/`나 `db/sql/roles.sql`·`db/sql/tick-cron.sql` 변경이 main에 병합되면 `dev-db`가 승인 없이 바로 개발 DB에 적용된다.
   - 운영 DB(`production-db` 환경)는 필수 승인자를 그대로 둔다(`docs/SETUP-PROD-DB.md` 4단계).
4. **(필수)** 배포 가능한 브랜치를 제한한다.
   - 어디서: 같은 화면의 **Deployment branches**(배포 가능한 브랜치)
   - 값: "선택한 브랜치만"으로 바꾸고 `main` 하나만 추가
5. 저장한다.
   - 확인: 화면을 다시 열어 두 설정이 남아 있다.

> **참고** 이 단계에서는 dev 환경 변수 `CONSOLE_ORIGIN`을 넣지 않는다. `docs/GO-LIVE.md` 3-5의 2번(Vault) 뒤 3번에서 넣는다. 일찍 넣으면 `db/prisma` 변경을 병합할 때마다 `dev-db`가 Vault에 `tick_secret`이 없다며 `tick was not registered`로 실패한다. 변수가 없으면 `dev-db`는 틱 등록만 건너뛴다.

### 4번이 필수인 이유

- dev-db 작업은 수동으로 시작할 때 **시작한 브랜치에 있는 워크플로 파일**로 돈다.
- 브랜치 제한이 없으면, 저장소에 쓸 수 있는 사람이나 에이전트가 자기 브랜치에서 그 파일을 고쳐 실행할 수 있다. 그러면 위 두 시크릿(DB 주소와 비밀번호)을 읽어 낼 수 있다.
- `main`만 허용하면 리뷰를 거쳐 머지된 파일만 시크릿을 받는다.
- 개발 DB는 승인자를 두지 않는다(D-59 개정). 그래서 이 브랜치 제한이 시크릿을 지키는 유일한 장치다. 빼지 않는다.

## 5. 테이블을 만들기 전에: Data API 끄기 (필수)

Supabase는 프로젝트마다 **Data API**를 기본으로 켜 둔다. Data API는 데이터베이스를 인터넷 주소로 바로 읽고 쓰게 해 주는 기능이다. PostgREST라고도 부른다. 6단계 **전에** 반드시 끈다.

### 왜 필요한가

- Data API가 켜져 있으면 `public` 스키마의 테이블은 **anon 키**만으로 인터넷에서 읽고 쓸 수 있다.
- 마이그레이션이 권한을 거두고 RLS를 켠다(아래 "알아 둘 것"). 그래도 Data API를 꺼 두는 것이 첫 방어선이다.
- anon 키는 비밀값이 아니다. 원래 웹 페이지에 넣어 공개하라고 만든 키다. 프로젝트 주소만 알면 누구나 쓸 수 있다고 봐야 한다.
- 즉 Data API를 켠 채 6단계를 실행하면 연락처(`Contact`), 인시던트 등 모든 테이블이 인터넷에 열린 채로 만들어진다.
- AlarmOps 콘솔과 백엔드는 Prisma로 데이터베이스에 직접 접속한다(3단계의 두 주소). Data API는 쓰지 않으므로 꺼도 아무것도 멈추지 않는다.

### 순서

1. Data API 설정 화면을 연다.
   - 어디서: Supabase 프로젝트 설정의 **API** 또는 **Data API** 항목
   - 메뉴 이름은 다를 수 있다. "Data API", "PostgREST", "Exposed schemas(노출 스키마)"라는 말이 있는 화면이다.
2. **Data API를 끈다.**
   - 값: Enable Data API 같은 스위치를 끔으로
   - 저장한다.
3. 끄는 스위치가 없으면 노출 스키마에서 `public`을 **뺀다**.
   - 어디서: 같은 화면의 **노출 스키마(Exposed schemas)** 목록
   - 목록이 비어도 된다.
   - 저장한다.
4. 같은 화면을 다시 열어 설정이 남아 있는지 확인한다.
5. Postgres 버전을 한 번 더 확인한다.
   - 어디서: Supabase의 **SQL Editor**(SQL 편집기)
     ```sql
     select version();
     ```
   - 확인: **15 이상**
   - 14 이하면 6단계가 실패한다(15부터 있는 문법을 쓴다). 이 경우 멈추고 허브에 알린다.
6. 새 프로젝트가 맞는지(이전에 마이그레이션이 적용된 적이 없는지) 확인한다.
   - 어디서: 같은 SQL Editor에서 아래 두 줄을 실행한다.
     ```sql
     select to_regclass('public._prisma_migrations');
     select count(*) from pg_tables where schemaname = 'public';
     ```
   - 첫 줄 결과가 **비어 있고(NULL)** 둘째 줄이 **0**이면 새 프로젝트다. 6단계로 간다.
   - 첫 줄에 `_prisma_migrations`가 나오면 이미 누군가 마이그레이션을 적용한 DB다. 아래를 실행한다.
     ```sql
     select migration_name, finished_at from _prisma_migrations;
     ```
     - 결과가 0행일 때만 계속한다.
     - 1행이라도 있으면 **6단계를 실행하지 말고** 결과를 허브에 전달한다(`db/README.md` 마지막 항목).
   - 둘째 줄이 0이 아니면 `public`에 우리가 만들지 않은 테이블이 있다. 멈추고 허브에 알린다.

### 알아 둘 것

방어선은 세 겹이다.

1. 이 단계(Data API 끄기)
2. 마이그레이션 `0001_init`·`0002_rls`가 `anon`·`authenticated`의 테이블·시퀀스·함수 권한을 거둔다(REVOKE, 앞으로 만들 테이블의 기본 권한 포함).
3. `0002_rls`가 `public`의 모든 테이블에 RLS를 켠다(D-40).
   - 정책은 없고 FORCE하지 않는다.
   - 그래서 테이블 소유자(`postgres`, 앱이 접속하는 역할)만 행을 본다.

그래도 Data API는 계속 꺼 둔다.

> **주의(D-40)** 앱 접속 역할을 소유자가 아닌 역할로 바꾸면 BYPASSRLS가 없는 한 모든 조회가 0행이 된다. 바꾸기 전에 허브에 묻는다.

> **참고** 새 테이블을 만드는 마이그레이션은 그 테이블에 `ENABLE ROW LEVEL SECURITY`를 넣어야 한다. 빠지면 CI의 db 작업(`npm run check:rls -w @alarmops/db`)이 실패한다.

## 6. 개발 DB에 테이블 만들기 (dev-db 워크플로)

`dev-db`는 마이그레이션 뒤에 `db/sql/roles.sql`(엔진·수집·감시자 DB 사용자의 권한)도 실행하고, 권한이 `db/scripts/roles-expected.mjs`의 기대값과 같은지 확인한다. 순서는 마이그레이션, roles, 틱 등록이다. 이 DB 사용자들의 비밀번호는 이 워크플로가 만들거나 바꾸지 않는다(`docs/GO-LIVE.md` 5-2의 7번).

시작하기 전에 확인한다. 하나라도 아니면 실행하지 않는다.

- [ ] 4단계 3·4번: `dev` 환경에 필수 승인자가 없고(D-59 개정), 배포 가능한 브랜치가 `main`뿐이다.
- [ ] 5단계: Data API가 꺼져 있다(또는 노출 스키마에 `public`이 없다).
- [ ] 5단계: Postgres 15 이상이고, `_prisma_migrations`가 없거나 비어 있다.
- [ ] 이미 데이터가 있는 개발 DB에 0010(감시자·요약 표)을 올리기 전: SQL Editor에서 `SELECT count(*) FROM "NotificationChannel" WHERE "customerId" IS NULL;`이 `0`인지 본다. 0이 아니면 실행하지 말고 허브에 알린다(0010의 범위 CHECK가 실패한다). 새 DB에서는 건너뛴다.

### 실행

1. 저장소의 **Actions** 탭 왼쪽 목록에서 **dev-db**를 고른다.
2. 오른쪽 **Run workflow**를 누른다.
   - 값: 브랜치는 `main`
   - 값: 입력칸에 `migrate`
   - 초록색 **Run workflow** 버튼을 누른다.
3. 승인 없이 바로 실행된다(D-59 개정 12/15).

   > **주의** **Review deployments** 버튼이 뜨고 "Waiting"에서 멈추면 `dev` 환경에 필수 승인자가 남아 있는 것이다. 이번 실행은 승인하고, 4단계 3번대로 승인자를 뺀다.
4. 1~2분 뒤 결과를 본다.

### 결과 읽는 법

**초록 체크. 요약에 "Applied in this run"과 마이그레이션 이름 목록**
- 뜻: 성공. 개발 DB가 저장소의 스키마와 같아졌다.
- 할 일: 없음

**초록 체크. "(none, already up to date)"**
- 뜻: 성공. 새로 적용할 것이 없었다.
- 할 일: 없음

**빨간 X, `Nothing was changed. To run this, type exactly: migrate`**
- 뜻: 입력칸에 `migrate`를 정확히 적지 않았다. DB는 그대로다.
- 할 일: Run workflow로 새로 실행(옛 실행의 Re-run이 아니다)

**빨간 X, `Re-run refused`**
- 뜻: 옛 실행을 Re-run했다. 이번 시도는 아무것도 바꾸지 않았다(이전 시도는 이미 바꿨을 수 있다).
- 할 일: Actions → `dev-db` → Run workflow(Branch `main`, `confirm`=`migrate`)로 새로 실행한다. 이 확인(#467)이 생기기 전에 만들어진 실행은 Re-run해도 멈추지 않으므로 Re-run하지 않는다.

**빨간 X, `Missing secret DEV_… in the GitHub environment 'dev'`**
- 뜻: 메시지에 나온 이름의 시크릿이 없다. DB에는 접속하지 않았다.
- 할 일: 4단계 2번

**빨간 X, `DEV_… is not a valid connection string` 또는 `still has the [YOUR-PASSWORD] placeholder`**
- 뜻: 시크릿 값이 연결 주소 모양이 아니다. DB에는 접속하지 않았다.
- 흔한 원인: 공백·줄바꿈이 끼었거나, 일부만 복사했거나, 비밀번호 자리를 안 바꿨다.
- 할 일: 3단계대로 주소를 다시 만들어 시크릿을 새로 저장

**빨간 X, `Could not read the migration status …` 또는 `P1000`, `P1001`**
- 뜻: DB에 접속하지 못했다. 주소나 비밀번호가 틀렸다.
- 할 일: 3단계를 다시 하고 시크릿을 새로 저장

**빨간 X, "Apply migrations" 단계에서 실패**
- 뜻: 마이그레이션 SQL이 실패했다. 실패한 지점 이후는 적용되지 않았다.
- 할 일: 다시 실행하지 말고 로그의 해당 단계 내용을 허브에 전달

**초록 체크. 요약 `### dev roles`에 `0 of N privileges differ`**
- 뜻: `roles.sql`이 적용됐고 세 DB 사용자의 권한이 기대값과 모두 같다.
- 할 일: 없음

요약의 `All checked privileges`를 펼치면 행 종류가 이렇다. 표의 `target`·`privilege` 칸으로 무엇을 본 행인지 알 수 있다. 값은 모두 `db/scripts/roles-expected.mjs`에서 읽는다.
- 테이블·열 행: `SELECT`·`INSERT`·`UPDATE`·`DELETE`·`TRUNCATE`·`REFERENCES`·`TRIGGER`. 허용된 테이블마다 한 줄이다
- `(role)` 행: `LOGIN`·`CREATEDB`·`CONNECTION LIMIT`(20)·`BYPASSRLS`·`SUPERUSER`·`CREATEROLE`·`REPLICATION`·`INHERIT`·`MEMBER OF ANY ROLE`(다른 역할의 구성원이 아님)
- `(any object)` `WITH GRANT OPTION`: 세 사용자 중 누구도 자기 권한을 남에게 넘길 수 없다(테이블·열·스키마·데이터베이스·함수·타입·기본 권한 ACL을 본다. 언어·FDW·외부 서버·large object ACL은 보지 않는다)
- `database` `CONNECT`·`TEMP`: 데이터베이스 접속과 임시 테이블 권한. 둘 다 `t`가 정상이다(`PUBLIC` 기본값. `roles.sql`은 건드리지 않는다). `TEMP=t`는 역할이 임시 테이블(TEMP 테이블)을 만들 수 있다는 뜻이다
- `schema public`·`(other tables)`: `public` 스키마 사용만 되고 만들 수는 없으며, 목록 밖 테이블에는 어떤 권한도 없다

**빨간 X, roles 단계에서 `roles.sql was not applied`**
- 뜻: `roles.sql` 실행이 실패했다. 한 트랜잭션이라 DB 권한은 바뀌지 않았다. 마이그레이션은 이미 적용됐다.
- 할 일: 로그의 해당 단계 내용을 허브에 전달

**빨간 X, 요약에 `K of N privileges differ`와 다른 행 표**
- 뜻: `roles.sql`은 적용됐지만 표의 행이 기대값과 다르다.
- 할 일: 표의 다른 행을 허브에 전달. 임의로 `GRANT`·`REVOKE`하지 않는다

**빨간 X, roles 단계에서 `roles.sql was not run and the privileges were not checked`**
- 뜻: `DEV_DIRECT_URL`이 없거나 모양이 틀렸거나, 러너에 `psql`(`/usr/bin/psql`)이 없다. 호스트가 `localhost`가 아닌데 `sslmode`가 `disable`·`allow`·`prefer`일 때도 같은 문구가 나온다(요약에 `sslmode`가 적힌다). `roles.sql`은 실행되지 않았고 권한도 확인하지 않았다. 마이그레이션은 상관없다.
- 할 일: 요약의 이유를 본다. 시크릿 문제면 4단계 2번대로 고친 뒤 Run workflow로 새로 실행한다. `sslmode` 문구면 주소 끝을 `?sslmode=require`로 바꿔 시크릿을 다시 저장한다. `psql`이 없다는 문구면 허브에 알린다

**빨간 X, 요약에 `privileges could not be checked` 또는 `stopped on an unexpected error`**
- 뜻: 권한을 확인하는 질의나 스크립트 자체가 실패했다. **권한이 다르다는 뜻이 아니다**(그때는 `privileges differ`가 나온다).
- 할 일: `could not be checked`이면서 종료 코드가 나오면 Run workflow로 한 번 새로 실행한다. 반복되거나 `unexpected format`·`unexpected error`이면 로그를 허브에 전달한다

**초록 체크인데 노란 경고 `Tick not registered: GitHub variable CONSOLE_ORIGIN (environment dev) is not set`**
- 뜻: 마이그레이션은 성공했다. 1분 틱 등록만 건너뛰었다(변수가 아직 없다).
- 할 일: GO-LIVE 3-5의 2번(Vault)·3번(`CONSOLE_ORIGIN` 변수)을 한 뒤 Run workflow로 새로 실행. 3-5 전이라면 그대로 둔다

**초록 체크. 요약에 `tick registered`**
- 뜻: 마이그레이션과 1분 틱 등록이 모두 성공했다.
- 할 일: GO-LIVE 3-5의 4번으로 TickHeartbeat 확인

**빨간 X, 마지막 단계(틱 등록)에서 `tick was not registered`, `CONSOLE_ORIGIN … is not https://<host>`(요약의 `reason=` 코드 확인), `DEV_DIRECT_URL … is missing`, `sslmode … is below require` 또는 `psql was not found`**(같은 원인이면 roles 단계도 위 `roles.sql was not run`으로 함께 실패한다)
- 뜻: 마이그레이션은 이미 적용됐다. 틱 작업(cron)만 바뀌지 않았다. 위 "Apply migrations" 실패와 다르다.
- 할 일: GO-LIVE "막혔을 때" 표의 해당 행을 따르고 고친 뒤 Run workflow로 새로 실행해도 된다(다시 해도 틱은 1개만 남는다)
- 참고: roles 단계가 실패해도 틱 단계는 돈다(두 단계는 서로 막지 않는다). `Status after`·`Applied migrations` 단계가 실패해도 마이그레이션이 적용됐으면 틱 단계는 돈다. 마이그레이션이 실패하면 roles·틱 둘 다 건너뛴다. 하나라도 실패하면 실행은 빨간색이다

**노란 경고(Annotations)에 포트나 `pgbouncer` 언급**
- 뜻: 두 주소가 뒤바뀌었거나 꼬리표가 빠졌다.
- 할 일: 3단계 3번 확인

> **주의** 로그에는 주소와 비밀번호가 `***`로 가려져 나온다. 가려지지 않은 주소가 보이면 8단계대로 비밀번호를 바꾸고 허브에 알린다.

> **주의** 이 저장소를 받기 전에 손으로 만든 개발 DB에 이미 `0001_init`이 들어 있다면, 이 워크플로를 돌리기 전에 `db/README.md`의 마지막 항목을 먼저 본다. 5단계 6번에서 새 프로젝트임을 확인했다면 해당 없다.

### 첫 실행 뒤 확인: anon 키로는 읽히지 않는다 (필수)

처음 초록 체크가 나온 직후 한 번 한다. Data API를 정말 껐는지 밖에서 두드려 보는 것이다.

1. anon 키를 복사한다.
   - 어디서: Supabase 프로젝트 설정의 API 키 화면
   - 값: **anon**(또는 "publishable", 공개용) 키

   > **주의** `service_role`(또는 "secret") 키는 쓰지 않는다. 복사하지도 않는다.
2. 회사 PC의 Git Bash에서 아래 한 줄을 실행한다. `<프로젝트ID>`와 `<anon 키>`를 바꿔 넣는다.
   ```bash
   curl -s -w "\n%{http_code}\n" "https://<프로젝트ID>.supabase.co/rest/v1/Contact?select=id&limit=1" -H "apikey: <anon 키>"
   ```

   > **주의** 키를 넣은 명령은 채팅·이슈에 붙여 넣지 않는다.
3. 마지막 줄의 숫자를 본다.

| 마지막 줄 | 뜻 |
|---|---|
| `200` (그 위에 `[]` 또는 `[{"id":…}]`) | **열려 있다.** 아래 할 일 |
| `200`이 아닌 숫자 (`401`, `403`, `404` 등)와 오류 문구 | 거부됐다. 정상 |
| 숫자 없이 접속 오류 | 프로젝트 ID가 틀렸거나 네트워크 문제 |

할 일:

- **`200`일 때**
  - `[]`처럼 비어 있어도 읽힌 것이다.
  - 5단계 2·3번을 다시 하고 이 확인을 반복한다.
  - 그래도 200이면 허브에 바로 알린다.
  - 그때까지 실제 연락처·고객 데이터를 넣지 않는다.
- **거부됐을 때(정상)**: 숫자와 날짜를 PR이나 이슈에 한 줄로 남긴다(키는 빼고).
- **접속 오류일 때**: 주소를 확인하고 다시 실행한다.

거부될 때의 숫자와 문구는 Supabase 버전에 따라 다르다. 기준은 하나다: **200이면 안 된다.**

> **참고** 2026-11 화면 기준, Data API를 끈 프로젝트는 `503`과 `{"code":"PGRST002",...,"message":"Could not query the database for the schema cache. Retrying."}`를 돌려준다. 설정 화면의 경고("You will see errors from the Postgrest endpoint /rest/v1/")와 같은 뜻이며 정상이다. 설정 화면에서 **Enable Data API**가 꺼져 있는지 한 번 더 본다.

> **주의** 새 `sb_publishable_…` 키는 `apikey` 헤더 하나만 보낸다. `Authorization: Bearer`에 넣으면 Data API가 켜져 있어도 거부될 수 있어 확인이 틀린다.

- 기록: alarmops-dev, 2026-11-13, `503 PGRST002`, Data API 꺼짐 확인.

## 7. 회사 PC의 `.env`에 같은 값 넣기 (나중에)

> **참고** 값 만드는 법, 확인 명령까지 자세한 순서는 `docs/GO-LIVE.md` 2-2에 있다. 그다음 실제 DB로 콘솔을 띄우는 것은 2-3.

1. 저장소 루트의 `.env.example`을 복사해 `.env`를 만든다. Git Bash에서:
   ```bash
   cp .env.example .env
   ```
2. `.env`를 메모장이나 VS Code로 열어 두 줄을 비밀번호 관리자에 저장해 둔 값으로 바꾼다.
   ```
   DATABASE_URL=<3단계의 DATABASE_URL>
   DIRECT_URL=<3단계의 DIRECT_URL>
   ```
3. 나머지 키(`SESSION_SECRET`, `CONSOLE_ORIGIN`, `TRUSTED_PROXY`, `MOCK_API` 등)는 `.env.example`의 설명대로 채운다.

   > **참고** 화면만 볼 때는 `MOCK_API=1`이면 DB 없이도 콘솔이 뜬다.

> **참고** `.env`는 커밋되지 않게 이미 막혀 있다(`.gitignore`).

> **주의** 에이전트는 `.env`를 읽지 못한다. 값은 직접 넣는다.

## 8. 비밀번호 바꾸기

언제: 비밀번호가 채팅·로그·화면 공유에 노출됐거나, 담당자가 바뀌었을 때.

1. 새 비밀번호를 만든다.
   - 어디서: Supabase 프로젝트 설정의 Database → **Reset database password**(데이터베이스 비밀번호 재설정)
   - 값: 새 비밀번호를 자동 생성

   > **주의** 이 순간부터 옛 비밀번호로는 접속이 안 된다.
2. 새 비밀번호를 비밀번호 관리자에 저장한다. 저장해 둔 두 주소의 비밀번호 부분도 새 값으로 바꾼다.
3. GitHub 시크릿 두 개를 새 주소로 덮어쓴다.
   - 어디서: GitHub **Settings > Environments > dev** (연필 아이콘)
   - 값: `DEV_DATABASE_URL`, `DEV_DIRECT_URL`
4. 회사 PC `.env`의 `DATABASE_URL`, `DIRECT_URL`을 같은 값으로 바꾼다.
5. 나중에 Vercel 등 다른 곳에도 이 값을 넣게 되면 그곳도 같이 바꾼다.
6. 확인: 6단계대로 **dev-db**를 한 번 실행해 초록 체크("already up to date")가 나오면 끝이다.

## 9. main 브랜치 보호 (권장)

테스트가 통과하지 않은 변경이 main에 들어가지 않게 한다. 저장소 관리자만 설정할 수 있다.

1. `main`에 대한 규칙을 만든다.
   - 어디서: **Settings > Branches**(또는 Rules > Rulesets)
2. **Require a pull request before merging**을 켠다. main 직접 푸시가 막힌다.
3. **Require status checks to pass**를 켜고 아래 여섯 개를 필수로 추가한다.
   - `ci / test` : 타입 검사, 린트, 단위 테스트, 콘솔 빌드
   - `ci / e2e` : 브라우저로 화면을 실제로 눌러 보는 테스트(가짜 데이터)
   - `ci / e2e-live` : 실제 Postgres 16에 붙여 화면을 눌러 보는 테스트
   - `ci / db` : 실제 Postgres 16에 마이그레이션을 적용해 보고, 스키마 파일과 맞는지 확인
   - `ci / engine` : 알람 엔진(Python) 테스트·린트·타입 검사
   - `ci / infra` : CloudFormation 템플릿·워크플로 구조 검사

   > **참고** PR 화면에는 `ci / test`처럼 보인다. 검색창에서는 `test`, `e2e`, `e2e-live`, `db`, `engine`, `infra`로 찾는다.

   > **참고** 이 목록에는 한 번이라도 실행된 검사만 나온다. 워크플로가 든 PR을 먼저 하나 올린 뒤에 설정한다.
4. `dev-db`는 필수 검사에 넣지 않는다. PR에서는 돌지 않는다.
5. 확인: 아무 PR이나 열면 병합 버튼 위에 여섯 검사가 "Required"로 보인다.

## 10. 데모 데이터 넣기/지우기 (dev-demo-data 워크플로)

언제: 개발 DB에서 교대표·대타 요청 화면과 Audit log(열람 기록·연결 기록)를 눈으로 보고 싶을 때. 6단계(테이블 만들기)가 끝난 뒤에 한다.

넣는 것은 두 동작으로 나뉜다. 순서대로 실행한다.

- `seed`: 데모 사람 4명, 교대표 1개, 대타 요청 1건. 이것만 있으면 교대표·대타 화면이 보인다.
- `seed-history`: 데모 로그인 계정 2명, 연결 기록 60건, 열람 기록 60건(같은 수의 `contact.reveal` 감사 행 포함). **`seed`를 먼저 실행해야 한다.** 데모 사람(`demo_ct_1`~`demo_ct_3`)이 없으면 아무것도 넣지 않고 멈춘다. `link_email`은 받지 않는다. 넣으면 실행이 멈춘다(아무것도 바꾸지 않는다).

모두 id가 `demo_`로 시작하고 이름에 `(demo)`가 붙는다. 전화번호는 걸 수 없는 번호(`+82 10-0000-00NN`)이고 이메일은 `@example.com`뿐이다(데모 로그인 계정은 `demo-reviewer-1@example.com`, `demo-reviewer-2@example.com`). 알림은 나가지 않는다.

- `seed-history`가 넣는 데모 로그인 계정 2명(`Demo reviewer 1 (demo)`, `Demo reviewer 2 (demo)`)은 비활성(Disabled) 상태라 로그인할 수 없다. **Settings › Users**에 Disabled로 보인다. 열람 기록의 작성자 이름이 되는 용도뿐이다.
- `seed-history`가 넣는 열람·연결 기록은 화면을 채우는 **견본**이다. 앱이 실제로 남기는 기록과 다른 점이 있다.
  - **Customer** 열이 `—`다(고객이 없다). 그래서 전 고객 범위의 ADMIN만 이 행을 본다. Customer 필터로 고객을 고르면 보이지 않는다.
  - 비상(Emergency) 열람이 직원 연락처에 붙어 있다.
  - **Told** 열이 `—`(NO_RECIPIENT)다.
  - 연결 기록의 **By**가 `System`이다.

### 넣기

> **먼저 확인** `dev-demo-data`의 `action` 선택지는 `seed`·`seed-history`·`remove`다.

1. 저장소의 **Actions** 탭 왼쪽 목록에서 **dev-demo-data**를 고른다.
2. 오른쪽 **Run workflow**를 누른다.
   - 브랜치는 `main`
   - `action`: `seed`
   - `confirm`: `seed` (action과 같은 글자를 다시 적는다)
   - `link_email`(선택): 대타 요청을 받을 **회사 계정 이메일**. 그 계정으로 먼저 콘솔에 한 번 로그인해 둬야 한다. 비워 두면 데모 사람끼리만 만든다.
3. 승인 없이 바로 실행된다(D-59 개정 12/15).

   > **주의** **Review deployments** 버튼이 뜨고 "Waiting"에서 멈추면 `dev` 환경에 필수 승인자가 남아 있는 것이다. 이번 실행은 승인하고, 4단계 3번대로 승인자를 뺀다.
4. 로그에서 `OK: 데모 데이터를 넣었습니다` 줄을 확인한다. 아래에 표별 개수와 `link`, `request` 값이 나온다.
5. **Run workflow**를 다시 눌러 `action`: `seed-history`, `confirm`: `seed-history`로 실행한다(승인 없음). `link_email`은 비워 둔다(넣으면 실행이 멈춘다). 로그에서 `OK: 데모 이력을 넣었습니다` 줄과 `User`, `ContactRevealLog`, `AuditLog` 개수를 확인한다. 처음에는 `User: 2, ContactRevealLog: 60, AuditLog: 120`이고, 새로 실행하면 모두 `0`이다. `BLOCKED`가 나오면 아래 "막혔을 때" 표를 본다.
6. `link_email`을 넣었다면 그 계정으로 콘솔에 로그인해 **Call order › Rotations**(`/call-order/rotations`)를 연다. `데모 교대 (demo)`와 대타 요청 배너가 보이면 끝이다. 배너에서 수락·거절을 눌러 볼 수 있다.
7. ADMIN(전 고객 범위)으로 **Settings › Audit log**를 연다.
   - **Contact reveals** 탭: **Show**를 `All reveals`, **Period**를 `Last 30 days`로 고르고 **Apply filters**를 누른다. `Showing 50 reveals in the last 30 days · …`와 **Show 50 older** 버튼이 보이고, 누르면 표 아래에 나머지가 이어 붙는다(데모 60건이면 `Showing 60 reveals`). 한 화면은 200건까지이고 넘으면 Period나 필터를 좁히라는 안내가 나온다.
   - **Login ↔ staff links** 탭: **Action**을 `All`, **Period**를 `Last 30 days`로 고르고 **Apply**를 누른다. **Show 50 older** 버튼이 보인다.
   - 기본값(Emergency reveals only, Last 24 hours)에서는 최근 24시간의 일부만 보인다.
8. 다 봤으면 아래 "지우기"로 `remove`를 실행한다.

같은 값으로 새로 실행해도 안전하다. 이미 있는 행은 그대로 두고, 대타 요청만 수락·거절·만료됐거나, 받는 사람이 바뀌었거나(`link_email`을 나중에 넣은 경우 포함), 콘솔에서 건 고정(pin)·수락된 대타·휴가 때문에 담당자가 달라졌을 때 새 요청으로 되돌린다(`request: REFRESHED`).

### 지우기

같은 방법으로 `action`: `remove`, `confirm`: `remove`를 넣는다. 로그에 `OK: 데모 데이터를 지웠습니다`가 나오면 끝이다.

- 지우는 것: id가 `demo_`로 시작하는 연락처·교대표·대타 요청, 데모 교대표에 달린 멤버·고정(pin)·요청(콘솔에서 만든 것 포함), 데모 연락처의 연락 범위·인증 기록, `seed-history`가 넣은 id가 `demo_`로 시작하는 열람 기록(ContactRevealLog)·감사 기록(AuditLog).
- 지우지 않는 것: 데모 로그인 계정 2명(사용자는 삭제하지 않는 계약이라 Disabled로 남는다. 다시 `seed-history`해도 같은 계정을 쓴다). 연결했던 실제 로그인 계정(User)도 그대로이고, 연락처가 지워져 연결만 끊긴다. id가 `demo_`로 시작하지 않는 감사·열람 이력은 데모 연락처·계정을 가리켜도 실제 이력이라 지우지 않는다.
- 데모 데이터가 다른 곳에서 쓰이고 있으면 아무것도 지우지 않고 멈춘다(아래 표의 `BLOCKED`).

### 알아 둘 것

> **주의** 워크플로 입력값은 로그에서는 가려지지만, 실행 기록(event payload)에는 남고 저장소 읽기 권한이 있는 사람이 API로 볼 수 있다. `link_email`에는 **회사 계정 이메일만** 넣는다. 개인 이메일은 넣지 않는다.

- 마이그레이션은 하지 않는다. 데이터만 넣고 지운다.
- 이 워크플로는 `dev-db`와 따로 돈다(concurrency 그룹 `dev-demo-data`). 마이그레이션과 겹치면 DB 쪽에서 `lock_timeout`(5초)으로 막혀 실패하고 되돌린다. 실패하면 마이그레이션이 끝난 뒤 새로 실행한다. 반대로 seed·seed-history·remove가 도는 동안(최대 30초) 마이그레이션이 그 잠금을 기다릴 수 있다. 같은 워크플로를 두 번 누르면 뒤의 것이 앞의 것이 끝나길 기다린다.
- 되돌리기: 데이터는 `remove`로 지운다. 이 워크플로를 없애려면 먼저 `remove`를 실행한 뒤 되돌리는 PR을 올린다.

### 막혔을 때

아래 표의 "새로 실행"과 "다시 `seed`·`remove`"는 모두 **Run workflow**로 새 실행을 만든다는 뜻이다. Re-run은 거부된다.

| 증상(로그) | 원인 | 해결 |
|---|---|---|
| `Re-run refused` | 옛 실행을 Re-run했다. 옛 선택이 다시 적용되지 않게 첫 step이 거부한다. 이번 시도는 아무것도 바꾸지 않았다(이전 시도는 바꿨을 수 있다) | **Run workflow**로 새로 실행한다. 이 확인(#470)이 생기기 전에 만들어진 실행은 Re-run해도 거부되지 않으므로 Re-run하지 않는다 |
| `BLOCKED: 데모 데이터가 다른 곳에서 쓰이고 있어 아무것도 지우지 않았습니다` 아래 `EscalationStep.targetId` | Call order의 호출 순서 단계가 데모 사람·데모 교대표를 가리킨다 | 콘솔 **Call order**에서 그 단계를 빼고 다시 `remove` |
| 같은 줄 아래 `Responder.contactId`, `ResponderTemplateMember.contactId`, `Assignment.contactId` | 담당자(Responders)·템플릿·배정에 데모 사람이 들어 있다 | 해당 화면에서 데모 사람을 빼고 다시 `remove` |
| 같은 줄 아래 `RotationMember`, `RotationPin`, `Override` | 다른 교대표가 데모 사람을 멤버·고정·대타로 쓴다 | 그 교대표에서 데모 사람을 빼고 다시 `remove` |
| 같은 줄 아래 `Leave` | 데모 사람의 휴가가 있다 | 휴가를 지우고 다시 `remove` |
| 같은 줄 아래 `NotificationJob`, `NotificationLog`, `RemediationRequest.decidedBy` | 알림 이력·조치 결정에 데모 사람이 남아 있다. 지우면 이력이 비게 된다 | 지우지 말고 허브에 알린다(이력을 비울지는 사용자가 정한다) |
| `BLOCKED: 같은 이름의 데모가 아닌 로테이션이 있어 아무것도 넣지 않았습니다` | `데모 교대 (demo)`라는 이름의 다른 교대표가 있다 | 그 교대표 이름을 바꾼 뒤 다시 `seed` |
| `BLOCKED: 데모 기본 데이터가 없어 이력을 넣지 않았습니다. 먼저 seed를 실행하세요` | `seed-history`를 `seed`보다 먼저 실행했거나, 데모 사람(`demo_ct_1`~`demo_ct_3`)이 지워졌다. 아무것도 넣지 않았다 | `seed`를 실행한 뒤 `seed-history`를 새로 실행 |
| `BLOCKED: 데모 계정과 같은 이메일의 다른 계정이 있어 아무것도 넣지 않았습니다` | 데모 로그인 계정이 쓰는 이메일(`demo-reviewer-N@example.com`, 대소문자 무관)을 가진 다른 계정이 있다. 아무것도 넣지 않았다 | **Settings › Users**에서 그 이메일의 계정을 확인하고 허브에 알린다 |
| `BLOCKED: 데모 계정(demo_usr_*)이 비활성 상태가 아니거나 VIEWER 권한이 아니어서 아무것도 넣지 않았습니다` | 콘솔에서 데모 로그인 계정을 활성화했거나 역할을 VIEWER가 아닌 것으로 바꿨다(다시 활성화하면 권한이 넓어지므로 막는다). 아무것도 넣지 않았다 | 역할이 바뀌었으면 **Settings › Users**에서 `Demo reviewer` 계정의 역할을 Viewer로 되돌리고(**Change role…**), 상태가 Disabled인지 확인한다(Active면 **Disable…**). 그 뒤 `seed-history`. `googleSub`가 붙었으면 같은 화면의 **Clear Google link…**로 푼다. 고객이 붙은 경우만 허브(개발 담당)에 알린다 |
| **Audit log**에서 **Show 50 older** 버튼이 안 보임 | `seed-history`를 실행한 시점 기준으로 30일이 지나 기록이 Period 밖으로 밀렸거나, **Customer** 필터를 골랐다(데모 행은 고객이 없다) | **Customer**를 `All customers`로 두거나, `seed-history` 재실행은 이미 있는 id라 0건이므로 `remove` → `seed` → `seed-history` 순서로 다시 넣는다 |
| `먼저 그 계정으로 한 번 로그인하세요` | `link_email`의 계정이 아직 콘솔에 로그인한 적이 없다 | 그 계정으로 로그인한 뒤 `seed`를 새로 실행(연결만 건너뛰고 데이터는 들어갔다) |
| `이 계정은 이미 다른 연락처에 연결돼 있어 연결을 바꾸지 않았습니다` | 그 계정에 이미 본인 연락처가 있다 | 연결은 바뀌지 않는다. 그 계정의 실제 연락처는 데모 교대표에 넣지 않고, 대타 요청은 데모 직원에게 간다. 그래서 이 계정으로는 대타 요청 배너가 보이지 않는다. 배너를 보려면 다른 계정의 `link_email`로 새로 실행하거나, 콘솔에서 이 계정의 연결을 확인한다 |
| `Nothing was changed. To run this, type the chosen action again (seed, seed-history or remove).` | `confirm`이 `action`과 다르다. 아무것도 바꾸지 않았다 | `confirm`에 `action`과 같은 값(`seed`, `seed-history` 또는 `remove`)을 적어 새로 실행 |
| `Nothing was changed. link_email is for seed only; leave it empty for seed-history.` | `seed-history`인데 `link_email`에 값을 넣었다. 아무것도 바꾸지 않았다 | `link_email`을 비우고 새로 실행(연결은 `seed`에서만 한다) |
| `link: SLOT_IN_USE` | 연결 자리인 `demo_ct_4`를 담당자(Responders)·템플릿·연락 범위·배정·호출 순서 단계가 이미 가리킨다. 연결하면 그 계정에 알림이 가기 시작하므로 연결하지 않았다 | 해당 화면에서 `demo_ct_4`를 뺀 뒤 `seed`를 새로 실행(데이터는 들어갔다) |
| `link: NOT_ACTIVE` | `link_email` 계정이 승인(ACTIVE) 상태가 아니다(대기 또는 비활성) | ADMIN이 콘솔 **Settings › Users**에서 그 계정의 **Activate…**(비활성이면 **Enable…**)를 누른 뒤 `seed`를 새로 실행. 로그인만으로는 활성화되지 않는다 |
| `link: NOT_INTERNAL` | `link_email` 계정이 고객 계정이다. 데모 연결은 회사(내부) 계정만 된다 | 회사 계정 이메일로 `seed`를 새로 실행 |
| `link: DEMO_SLOT_TAKEN` | `demo_ct_4`가 이미 다른 계정에 연결돼 있거나 비활성이다 | 연결된 계정이 의도한 것이면 그대로 둔다. 아니면 `remove` 뒤 `seed` |
| `ERROR: 입력이 맞지 않아 아무것도 바꾸지 않았습니다` | `action`·`confirm`이 다르거나 이메일 모양이 틀렸다 | 값을 고쳐 새로 실행. DB는 그대로다 |
| `ERROR: DB 작업이 실패해 되돌렸습니다` | 연결 실패, 시간 초과(다른 작업이 잠금을 잡고 있음) 등. DB는 그대로다 | 잠시 뒤 새로 실행. 반복되면 허브에 알린다(로그에 주소는 안 나온다) |
| `dev-db`가 "Waiting"에서 멈춤(**Review deployments** 버튼이 뜸) | `dev` 환경에 필수 승인자가 아직 있다 | 이번 실행은 승인하고, 4단계 3번대로 승인자를 뺀다 |
| 실행이 계속 pending | 앞서 누른 `dev-demo-data` 실행이 아직 돌고 있다(같은 그룹). 승인 대기라면 `dev`에 필수 승인자가 남은 것이다 | 끝나기를 기다린다. 승인 대기면 그 실행을 승인하고 4단계 3번대로 승인자를 뺀다. `dev-db`와는 상관없다 |
| 빨간 X, `Missing secret DEV_…` 또는 `is not a valid connection string` | `DEV_*` 시크릿이 없거나 모양이 틀렸다 | 6단계의 같은 증상 항목 |
| 콘솔에 배너가 안 보임 | 대타 요청이 만료됐거나 로그인한 계정이 `link_email` 계정이 아니다 | `seed`를 새로 실행(`request: REFRESHED`)하고 그 계정으로 로그인 |
