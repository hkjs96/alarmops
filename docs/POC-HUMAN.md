# PoC에서 직접 할 일

## 버스 승인 완료, H4 보류

[GitHub 전환 실행](https://github.com/hkjs96/alarmops/actions/runs/50732349728)은 쓰기 성공 후 검증에서 실패했다. 재조회 결과 B·C 개별 문장과 공통 문장 모두 존재한다. [#444](https://github.com/hkjs96/alarmops/issues/444)의 수정이 main에 반영되기 전에는 이전 실행을 재시도하지 않는다. 수정 후 새 실행의 Verify 성공을 확인하기 전에는 기존 정책을 제거하지 않는다.

## 직접 필요한 DB 인증

저장소 루트에서 `npm run poc:db`를 실행한다. 서울 개발용 Supabase 프로젝트의 Connect → Session pooler에서 포트 5432의 전체 PostgreSQL URL을 복사하고 실제 비밀번호를 URL 인코딩해 넣는다. 쿼리 문자열 없이 로컬 숨김 프롬프트에만 입력한다. 채팅이나 명령행 인자로 보내지 않는다.

DB 도구는 서울 프로젝트 참조, 두 포트의 TLS 인증과 스키마 조회를 확인한 뒤 로컬 .env의 두 URL을 바꾼다. C가 유일한 활성 고객에 연결된 경우 누락된 GitHub dev의 REHEARSAL_CUSTOMER_ID를 채운다. 기존 값이 다르거나 활성 고객이 여러 곳이면 중단한다. 이 경우 DB 주소 변경은 이미 완료됐을 수 있다. GitHub DB 시크릿, Vercel, AWS DB 비밀값은 변경하지 않는다.

## 지금 하지 않을 일

- A·C 스택, DB, 공동 허용 정책, GitHub 중복 변수는 삭제하지 않는다. 점검에 중복 변수가 남아도 삭제 없이 통과시키도록 검사 기준을 완화하지 않는다.
- D-68 H4는 옛 공통 허용 정책을 제거하므로 별도 결정까지 보류한다. H5의 고객 Reader 갱신과 H6의 Vercel 가드 활성화는 [전환 순서](../infra/aws/MIGRATE-CENTRAL.md)에 따라 처리한다.
- 실제 호출과 개발 tick 중지를 포함하는 rehearsal-e2e 실행은 수신자와 시간을 정한 뒤에 한다.

## 결과 확인

`npm run poc:check`로 남은 항목을 조회한다. [GitHub 사전 점검 결과](https://github.com/hkjs96/alarmops/actions/runs/50731964992)에서 DB와 AWS는 통과했다. central의 중복 변수는 5개가 확인됐다. 이전 버전의 시크릿을 읽거나 두 값을 비교하지 않았다.
