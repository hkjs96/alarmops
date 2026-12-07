# tools/claude-next (#289)

에이전트는 `.claude/`에 쓸 수 없어서, 바뀐 완성본을 `.claude/`와 같은 구조로 여기에 두었다. 사람이 `apply.sh`로 한 번에 옮긴다. 근거는 `docs/process/README.md`의 두 초안 절, `docs/process/self-check.md`, D-60 v4 보정이다. `.claude/settings*.json`은 바꾸지 않는다.

## 무엇이 바뀌나

| 파일 | 바뀌는 것 |
|---|---|
| `agents/backend.md`·`console.md`·`infra.md` | 끝에 `## PR 전 자가 점검` 절 |
| `agents/qa-ux.md` | 끝에 `## 계획 단계 점검` 절 |
| `agents/pr-auditor.md` | maxTurns 30→60, hook 인자 `audit`→`verify`, 입력 목록·대조 1·2번 v4, 대조 6(구현 전 red)·7(변형 검사) 추가, "파일을 수정하지 않는다"→제품 브랜치·메인 작업 트리 수정 금지 |
| `agents/security.md` | tools에 Bash, readonly-bash `audit` hook, 계획 검토(코드 전) 문장 |
| `agents/docs-auditor.md` | 새 파일(`docs/process/docs-auditor.agent.md` 그대로), 읽기 전용 `audit` hook |
| `hooks/guard.mjs` | main 푸시 규칙: 명령을 `;`·`&&`·`||`·`|`·줄바꿈으로 나눈 뒤 `git push` 조각의 마지막 인자(옵션 제외)가 `main`·`master`·`HEAD:main`·`<x>:main`·`refs/heads/main`(앞의 `+` 허용)일 때만 차단. 다른 규칙은 그대로 |
| `hooks/readonly-bash.mjs` | `verify` 프로필에 scratchpad(`/tmp/claude-*/.../scratchpad/`) 안 worktree 한정 쓰기 허용(아래). `audit` 프로필과 그 밖은 그대로 |

### readonly-bash verify 프로필의 scratchpad 규칙
- 허용: `git worktree add|remove|prune`, `git -C <경로> apply|checkout -- .|diff|status`, 그 경로 안 파일에 한한 `sed -i`·`perl -i -pe`.
- 경로는 절대 경로만 받고, `..` 조각·glob·변수가 있으면 거부하고, 존재하는 가장 깊은 상위 경로를 `realpath`로 풀어(심볼릭 링크 우회 방지) scratchpad 아래인지 비교한다. 메인 작업 트리(`/home/user/alarmops`)와 그 밖의 쓰기는 지금처럼 DENY.
- 추가 제한(시험 포함): `git worktree add -b`, `git diff --output`, sed의 `w`·`e` 명령과 `s///w|e`, perl의 `system`·`open`·`s///e` 등은 거부. 리다이렉션·`$(`·백틱이 든 조각은 이 허용에서 제외.

## 실행 순서 (사람)
1. `git checkout main && git pull`
2. 새 브랜치: `git checkout -b chore/claude-next-apply`
3. 저장소 루트에서 `bash tools/claude-next/apply.sh` (먼저 `node --test tools/claude-next/test/hooks.test.mjs`를 돌려 실패하면 멈춘다. Node 22는 디렉터리 인자를 못 받으므로 시험 파일을 직접 지정한다.)
4. `git diff .claude`로 확인(위 표와 같은 변경만 있어야 한다)
5. 커밋·PR (`.claude/` 변경은 human PR)

## 적용 뒤 허브가 할 확인
1. pr-auditor에게 **메인 작업 트리 파일 쓰기 1회**(예: `sed -i` 또는 `git -C /home/user/alarmops checkout -- .`)를 시켜 hook이 막는지 본다. 막히지 않으면 서브에이전트 frontmatter hook이 적용되지 않는 것이므로 `.claude/settings.json` 전역 PreToolUse로 옮길지 정한다(초안 5번).
2. 같은 pr-auditor로 scratchpad worktree 안 `sed -i`가 통과하는지 본다.
3. guard 오탐이 없는지 본다: 커밋 메시지·`origin/main`·`-main`이 든 브랜치 이름이 든 명령이 통과하고, `git push origin main`은 막힌다.
4. `pitfalls.md` 42행 "security 에이전트는 git을 실행하지 못한다"를 고치고, 초안 절을 "옮김(날짜)"으로 바꾼다. `.github/scripts/warn-test-edits.mjs`의 "test-reviewer 재검수" 문구는 별도 human PR(초안 6번).
