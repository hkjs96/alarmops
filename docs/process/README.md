# D-60 개발 프로세스 파일

실제 파일은 `.claude/`에 있다. `.claude/`는 에이전트가 쓸 수 없게 막혀 있어(자기 규칙을 고치지 못하게), 바꿀 때는 허브가 초안을 PR로 올리고 사람이 `.claude/`로 옮긴다.

| 파일 | 역할 |
|---|---|
| `.claude/agents/verifier.md` | 5단계 기능 검증. **보류**(D-60 v4: 실행 결과 검증은 개발 환경 종단 리허설로) |
| `.claude/agents/pr-auditor.md` | 6단계 PR 감사. 기준↔테스트↔CI↔증거 대조 |
| `.claude/hooks/readonly-bash.mjs` | 두 에이전트의 Bash를 읽기·실행 명령으로 제한(`audit`/`verify`) |
| `.claude/workflows/dev-process.js` | 1~6단계 워크플로. **보류**(D-60 v4) |

워크플로는 전체 단계가 필요한 PR(권한·IAM·DB·워크플로·새 기능)에만 쓴다.

구현 지시를 쓸 때는 `docs/process/self-check.md`(PR 전 자가 점검표 9개와 허브 점검표, 12/7)와 `docs/process/pitfalls.md`의 "검토 진행"·"문서와 스크립트" 절(모든 지시문), 해당 영역 절을 지시문에 붙인다(11/27·12/7, 검토 왕복을 줄이려고 둔다). PR 본문은 `.github/pull_request_template.md`의 "자가 점검"·"D-60 기록" 칸을 채운다.

## `.claude/agents` 수정 초안 (12/7, 사람이 옮긴다)
에이전트는 `.claude/`에 쓸 수 없다. 아래를 각 파일 본문 끝에 **별도 제목과 함께** 붙인다(infra.md 끝의 "TagWriter 검증 과제" 목록에 섞이지 않게).
- `backend.md`·`console.md`·`infra.md`, 제목 `## PR 전 자가 점검`: "PR을 열기 전에 `docs/process/self-check.md`의 9개를 확인하고, 보고 끝에 '자가 점검' 절로 항목마다 증거(명령 출력·테스트 이름·커밋·고친 줄)를 붙인다. 해당 없으면 '해당 없음: 이유'. 증거 없는 '확인함'은 빈 칸으로 본다."
- `qa-ux.md`, 제목 `## 계획 단계 점검`: "허브가 계획·사람 작업 문서를 주면(화면이 아직 없을 때), '처음 하는 사람'으로 읽고 막히는 단계와 '왜 하는지'가 빠진 곳을 짚는다. 이 경우에 한해 화면 대신 문서를 본다."
- 검토자(`security.md`·`pr-auditor.md`, docs-auditor)는 바꾸지 않는다. 자가 점검 칸은 허브가 확인하고 검토자에게 넘기지 않는다(D-60 원칙 2 유지, 12/7 사용자 결정).

완성본: tools/claude-next/ (#289)

## `.claude/hooks`·에이전트 수정 초안 (12/7 운영 점검, 사람이 옮긴다, #289)
점검 결과(허브 세션·서브에이전트 기록 기준): guard의 main 푸시 차단 26건이 모두 오탐이었다. 명령 어딘가에 `origin/main`이나 브랜치 이름의 `-main`만 있어도 걸렸고, 에이전트가 글자를 쪼개 피한 사례도 있다(12/7 이 PR의 커밋도 메시지 속 글자 때문에 막혔다). pr-auditor의 readonly-bash hook은 한 번도 걸리지 않았다(npm·npx 136회, `git worktree` 51회, 차단 0 — 원인 추정: 서브에이전트 frontmatter hook 미적용). 그리고 v4에서 pr-auditor는 테스트 실행·변형 검사를 맡는다.
1. **guard.mjs 30행 main 푸시 규칙**: 명령 전체가 아니라 `git push`의 대상만 본다. 명령을 `;`·`&&`·`||`·`|`로 나누고, `git push` 조각에서 옵션을 뺀 마지막 인자가 `main`·`master`·`HEAD:main`·`<무엇>:main`·`refs/heads/main`일 때만 막는다. 회귀 시험: `git push -u origin fix/x && git log origin/main`(통과), `git push -u origin fix/remove-main-link`(통과), 커밋 메시지에 "main 푸시"가 든 `git commit`(통과), `git push origin main`(차단), `git push origin HEAD:main`(차단).
2. **pr-auditor.md**
   - 입력 목록(18행 "계획 검수·테스트 검수·코드 검수·보안·검증")을 v4에 맞게: "계획(이슈 본문), 보안·docs·qa-ux 검토 결과, CI 결과, 커밋 고정 체크아웃".
   - 대조 1번의 "verifier가 PASS를 냈는가 … 이어지지 않으면 [차단]"을 "CI 테스트가 기준을 덮는가, 실환경 확인은 리허설(#292) 몫으로 PR '남은 위험'에 적혔는가"로 바꾼다(D-60 v4 원칙 4 보정).
   - 대조 2번(22행 "그 변경이 test-reviewer의 재검수를 받았는지. 아니면 [차단]")을 "바꿨다면 바뀐 기대가 약화(단언 삭제·skip·범위 축소·기대값을 구현 출력으로 바꿈)가 아닌지 직접 본다. 약화면 [차단]"으로 바꾼다(test-reviewer 몫은 pr-auditor, v4).
   - 할 일에 "테스트 커밋에서 구현 전 red 확인, 변형 검사(격리 worktree에서 핵심 조건 3~5곳을 일부러 망가뜨려 테스트가 잡는지, 되돌리고 기록)"를 넣는다. "파일을 수정하지 않는다"는 "제품 브랜치·메인 작업 트리를 수정하지 않는다(변형 검사는 scratchpad 아래 격리 worktree에서만)"로 바꾼다.
   - **변형 검사를 hook 아래에서 할 수 있게**: hook 인자를 `audit` → `verify`로 바꾸고, readonly-bash.mjs에 **scratchpad 경로(`/tmp/claude-*/**/scratchpad/`) 안의 worktree에서만** 허용하는 규칙을 더한다: `git worktree (add|remove|prune)`, `git -C <scratchpad 경로> (apply|checkout -- .|diff|status)`, 그 경로 안 파일에 한한 `sed -i`·`perl -i -pe`(변형 주입), `git -C <같은 경로> checkout -- .`(되돌리기). 메인 작업 트리(`/home/user/alarmops`)와 다른 경로에 대한 쓰기·`git apply`는 지금처럼 DENY. 회귀 시험: scratchpad worktree에서 `sed -i` 성공, 메인 작업 트리에서 `sed -i` 차단, `git -C /home/user/alarmops checkout -- .` 차단.
3. **security.md**: tools에 `Bash`를 더하고 readonly-bash `audit` hook을 단다(`git show`·`git diff`만 필요). 본문에 "계획 검토(코드 전): 이슈 계획을 받아 권한·격리·D-xx 충돌과 빠진 실패 경우를 [차단]/[권고]로"를 더한다. 옮긴 뒤 `pitfalls.md` 42행 "security 에이전트는 git을 실행하지 못한다"를 고친다.
4. **docs-auditor**: `docs/process/docs-auditor.agent.md`를 `.claude/agents/docs-auditor.md`로 옮긴다.
5. **적용 확인**: 옮긴 뒤 pr-auditor에게 메인 작업 트리 파일 쓰기 한 번을 시켜 막히는지 본다. 막히지 않으면 hook이 적용되지 않는 것이므로 `.claude/settings.json`의 전역 PreToolUse로 옮길지 허브와 정한다.
6. **CI 경고 문구**: `.github/scripts/warn-test-edits.mjs` 57·61행의 "test-reviewer 재검수"를 "pr-auditor 재확인"으로(별도 human PR).

완성본: tools/claude-next/ (#289). **1단계 범위(#293)**: 1번 guard, 2번 중 입력 목록·대조 1·2번·할 일·maxTurns, 3번 중 "계획 검토" 문장과 checkout 금지 문장, 4번(Bash 없이 Read·Grep·Glob만, docs-auditor Bash는 2단계 #294)만 옮긴다. readonly-bash 변경(2번의 hook 인자 `verify`·scratchpad 규칙)과 security Bash는 2단계(#294, hook이 서브에이전트에 실제로 걸리는 것이 5번으로 확인된 뒤 별도 PR). maxTurns 60 근거: pr-auditor가 12/7 두 번(#283, #288) 30턴 한도에서 보고 없이 멈췄고, v4에서 테스트 실행·변형 검사까지 맡는다. 입력 목록에는 PR 본문 '남은 위험' 절(허브가 넘김, 자가 점검 칸 제외)을 더했다.

## 형식 근거 (Claude Code 공식 문서 sub-agents, 11/24 확인)
- 파일 = YAML frontmatter + 본문(시스템 프롬프트). 필수는 `name`, `description`뿐이다.
- `description`은 "언제 맡길지"를 짧게. 모든 설명의 합이 15,000 토큰을 넘으면 경고가 난다.
- 도구는 필요한 것만 준다. "읽기 전용"은 본문 지시로 강제되지 않아 frontmatter `hooks.PreToolUse`로 Bash를 검사한다.
- `isolation: worktree`는 기본 브랜치에서 갈라진다.
- 모르는 필드는 오류 없이 무시된다. 필드 이름(camelCase)을 정확히 맞춘다.
- 출처: https://code.claude.com/docs/en/sub-agents

## 수정 초안 (11/24, #115 첫 실행에서 나온 것)
`.claude/workflows/dev-process.js`에 반영됨(#119). 바뀐 점:
- 만드는 쪽은 반려 사유를 원문으로 확인해 맞으면 고치고, 틀리면 `반박:`으로 근거를 남긴다(검수자 오판 2건이 그대로 반영된 일이 있었다).
- 검수자는 [차단]마다 파일:줄 근거를 붙인다. 근거 없는 [차단]은 무효.
- 재검수는 이전 [차단]의 해결 여부와 새 보안 결함·명세 위반·검사 불가 기준만 [차단]으로 본다. 나머지는 [권고]로 다음 단계에 넘긴다.
- `hints`(허브 판정)와 `plan`·`criteria`(허브가 확정한 계획이면 Plan 단계를 건너뜀) 인자.

알려진 빈틈(다음 수정): 감사(6단계)가 PR·CI 전에 돌아 "CI 증거 없음"으로 항상 막힌다. PR을 연 뒤 CI 결과를 넣어 감사하도록 순서를 바꿔야 한다.

## 측정 기록 (D-60)
| 이슈 | 계획 단계 | 이후 단계 | 잡은 결함(진짜/오판) | 비고 |
|---|---|---|---|---|
| #115 CloudTrail 알림 (PR #117) | 4회 실행, 모두 2회 반려로 중단, 약 124만 토큰. 허브가 확정 | 7 에이전트 약 33만 토큰 + 수정·재검수 4 에이전트 | 계획 검수 [차단] 약 15건 중 오판 2건(D-57 인용). 코드 검수: 허브 판정 오류 1건(스택 이름 가드를 Rules로 막을 수 있었음). 재검수: 커밋되지 않은 테스트 파일(자기 보고 거짓) 1건, 동어반복 테스트 1건 | 자기 보고 불신·기계 확인(의도적 변이)이 실제로 결함을 잡음. 계획 재검수 범위 제한 필요 |

## v3 초안 (11/25)
`.claude/workflows/dev-process.js`로 옮겼다(#128). 바뀐 점은 D-60 "v3 보정" 참고. 초안 사본은 지웠다.

## docs-auditor 초안 (11/25)
`docs/process/docs-auditor.agent.md`를 `.claude/agents/docs-auditor.md`로 복사한다(사람, 에이전트는 `.claude/`에 쓸 수 없다). 옮긴 뒤 허브가 초안을 지운다. 관문은 CLAUDE.md "머지 전 관문" 4번. 계기: 11/25 문서와 실제가 어긋난 3건(DB 주소 예시, `VERCEL_OIDC_PROVIDER_ARN`, 신뢰 정책 변경의 임시 권한).

| 이슈 (PR) | 계획 | 테스트 | 이후 | 잡은 결함 | 비고 |
|---|---|---|---|---|---|
| #122 리허설 하네스 (#124) | 허브 확정(검수자 [차단] 10건 반영) | 2회 반려 ×2, 마지막은 '구현 전 red' 오판 | 코드 검수 [차단] 5 + 보안 권고 2, CI 경로 필터 1 | ExternalId 임시 파일 잔존, D-16 판정 30초, 조회 실패=없음, 기준선 없음, 큐 소유 순서 | 감사가 CI·verifier 기록을 요구해 반복 |
| #123 주기 동기화 (#125) | 2회 반려 후 허브 확정 | 2회 반려 후 허브 판정(diff 기준은 감사로) | 코드 [차단] 4, 재검수 [차단] 2+1, CI 고정 테스트 3, PG 픽스처 6, 감사 지적 | 해지 고객 재동기화, 중복 실행, ON_DEMAND 유실, 설정 오류 전체 정지, 조용한 유실, 권한 테스트 빈틈 | PG 테스트가 CI에서 처음 돌아 실패 |
