# 기존 Claude 하네스 진입점

지금 편집하는 원본과 적용 절차는 [루트 harness](../../harness/README.md)에 있다. 기존 apply.sh와 test 경로는 호환용으로 유지한다. 아래 내용은 이전 버전의 적용 기록이다.

## 이전 적용 기록 (#289, #293 1단계, #294 2단계)

에이전트는 `.claude/`에 쓸 수 없어서, 바뀐 완성본을 `.claude/`와 같은 구조로 여기에 두었다. 사람이 `apply.sh`로 한 번에 옮긴다. 근거는 `docs/process/README.md`의 두 초안 절, `docs/process/self-check.md`, D-60 v4 보정이다.

## 1단계 범위
security 검토 결과로 범위를 줄였다. **`readonly-bash.mjs`는 바꾸지 않고**(scratchpad 쓰기 허용 규칙은 우회 사례가 나와 뺐다), **security에 Bash를 더하지 않으며**, pr-auditor hook 인자도 `audit` 그대로다. `.claude/settings*.json`도 건드리지 않는다. apply.sh는 아래 표의 파일 이름만 복사한다(허용 목록).

| 파일 | 바뀌는 것 |
|---|---|
| `agents/backend.md`·`console.md`·`infra.md` | 끝에 `## PR 전 자가 점검` 절 |
| `agents/qa-ux.md` | 끝에 `## 계획 단계 점검` 절 |
| `agents/pr-auditor.md` | maxTurns 30→60, 입력 목록(계획·검토 결과·CI·커밋 고정 체크아웃·PR 본문 '남은 위험' 절), 대조 1·2번 v4, 대조 6(구현 전 red)·7(변형 검사) 추가. hook 인자는 `audit` 그대로이고, 변형 검사는 지시일 뿐 hook이 보증하지 않는다고 적었다 |
| `agents/security.md` | description·본문에 "계획 검토", "메인 작업 트리에서 checkout하지 않는다". tools·hook은 그대로 |
| `agents/docs-auditor.md` | 새 파일(`docs/process/docs-auditor.agent.md` 기준). tools는 Read·Grep·Glob만이고 Bash·hook 줄은 뺐다. docs-auditor Bash는 2단계(#294) |
| `hooks/guard.mjs` | main 푸시 규칙만 교체(아래). 다른 규칙은 그대로 |

### guard main 푸시 규칙
`git push` 위치는 원본처럼 넓게 잡고(앞의 `env`·`time`·`sudo`·경로·괄호·따옴표, 사이의 `-C x`·`-c k=v`·`--git-dir=`), 대상 판정만 좁혔다. 명령을 **줄바꿈(CRLF 포함)으로만** 나누고(`;`·`&&`·`||`·`|`로는 나누지 않는다: 따옴표 안 구분자로 조각이 갈리는 우회를 막으려고), `git push`가 나온 위치부터 줄 끝까지 문자열에 정규식을 건다(토큰 파싱 없음). 앞뒤가 글자·숫자·`_`·`.`·`/`·`-`가 아닌 `main`·`master`(`main`, `+main`, `:main`, `HEAD:main`, `'main'`, `main>/dev/null`, `main;` 등), `[refs/]heads/main|master`(`HEAD:heads/main`), `--all`, `--mirror`가 있으면 차단. `origin/main`, `fix/remove-main-link`, `main-fix`, `main.js`는 앞뒤 조건으로 통과한다. push 앞의 커밋 메시지는 대상이 아니라 통과하고(`git commit -m "…main…" && git push -u origin fix/x`), push 뒤 같은 줄에 독립 단어 `main`이 오면 막혀도 된다(fail-closed). `bash -c`·`sh -c`·`eval`·`$(`·백틱·`xargs`가 같은 줄의 `git push`와 함께 있으면 대상이 안 보이므로 차단. 시험: `node --test tools/claude-next/test/hooks.test.mjs`(Linux 기준).

## 2단계 첫 부분 (#294): 읽기 전용을 guard에서 건다
1단계 적용 뒤 확인(#298 댓글)에서 pr-auditor가 `sed -i`로 파일을 고쳤다. 에이전트 파일의 frontmatter hook은 클라우드 세션에서 돌지 않는다(공식 문서상 project 에이전트의 frontmatter hook은 워크스페이스 신뢰 수락이 있어야 돈다. 원인은 추정). `settings.json`의 guard는 서브에이전트 호출에도 돌고, 문서상 입력에 `agent_type`이 실린다. 그래서 12/8 사용자 결정(1안)으로:

| 파일 | 바뀌는 것 |
|---|---|
| `hooks/guard.mjs` | Bash 호출의 `agent_type`이 `pr-auditor`면 `readonly-bash.mjs audit`, `verifier`면 `verify`를 guard 안에서 불러 그 결과로 막는다. readonly-bash를 실행하지 못하거나 5초 안에 끝나지 않으면 그 에이전트의 Bash를 막는다(fail-closed). 입력이 객체가 아니면(`null` 등) 차단한다. `agent_type`이 없거나(허브) 다른 에이전트면 지금과 같다. qa-ux는 `docs/qa`에 결과를 쓰므로 넣지 않는다. 진단 명령 `: guard-whoami`는 항상 막히며 `agent_type=<이름>`을 보여 준다 |
| `hooks/readonly-bash.mjs` | 바꾸지 않는다. 시험이 guard와 함께 돌도록 `.claude/hooks/readonly-bash.mjs`와 같은 사본을 두고, 둘이 같은지 시험한다. apply.sh는 복사하지 않는다 |

- 에이전트 파일의 `hooks:` 블록은 그대로 둔다(신뢰가 수락된 환경에서는 두 번 걸릴 뿐 결과가 같다).
- verify 프로필은 node·npm 등 임의 코드 실행을 허용하므로 "hook이 쓰기를 막는다"고 보증하지 않는다(#294 security 권고). pr-auditor(`audit`)는 쓰기 명령이 목록에 없다.
- security Bash, pr-auditor 변형 검사용 쓰기 범위는 이 부분이 적용·확인된 뒤 따로 한다(#294 나머지).

## 2단계 나머지 (#294): 읽기 전용 강화, security·docs-auditor Bash, pr-auditor 변형 검사 도구
첫 부분(#299·#300)으로 guard가 `agent_type`을 보고 읽기 전용 검사를 건다는 것이 확인됐다(#300 댓글). 그 위에:

| 파일 | 바뀌는 것 |
|---|---|
| `hooks/readonly-bash.mjs` | audit·mutate는 원문에 정규식을 거는 대신(따옴표·백슬래시 쪼개기, 장옵션 축약으로 뚫림, #301 security 검토) **셸 단어로 나눠 따옴표를 푼 뒤 프로그램별 허용 목록**으로 본다. 따옴표 밖의 `$ \` \\ * ? [ ] { } ( ) < ! # &`, 단어 앞·`=`·`:` 뒤의 `~`는 거부. 리다이렉션은 `[12]>/dev/null`, `[12]>&[12]`만. 프로그램: 읽기 git(`git grep` 포함. `fetch`는 `git fetch [-q] origin [<ref>]`만. 쓰기·프로그램 실행·저장소 밖 읽기 장옵션 `--output`·`--contents`·`--no-index`·`--untracked` 등은 축약도 거부, `-O` 거부), `cat head wc ls cut echo pwd true`, `tail`(`-f` 거부), `grep`(재귀 `-r/-R/-d`·`-f` 거부. 저장소 검색은 `git grep`: 추적 파일만이라 `.env`가 안 걸린다), `cd`(경로 하나, `-` 시작 거부), `find`(술어 허용 목록), `sort`(옵션 허용 목록). `rg`는 뺐다. 모든 단어와 그 `=`·`:`·짧은 옵션 뒤 조각에 비밀 경로(`.env`, `.aws`, `.ssh`, `.claude.json`, `/proc`, `id_rsa` 등)·`..`·저장소와 `/tmp/claude-<uid>` 밖 절대 경로를 거부(`.git/config`도 비밀로 본다). 파일을 읽는 짧은 옵션(`git blame -S`, `git ls-files -X/-x`)도 거부. 제어 문자 거부. verify는 기존 규칙에 `$(…)`·`&`·CR만 더했다. 예외가 나면 차단 |
| `tools/mutate.mjs` (새 파일, `.claude/tools/`) | pr-auditor의 구현 전 red 확인(대조 6)과 변형 검사(대조 7)를 고정된 방법으로만 돈다. JSON 하나(`sha`, `test`, `mutants`)를 받아 임시 폴더 worktree에서 `npm ci` → 기준 실행 → 변형마다 실행·되돌림 → worktree 삭제. 명령은 셸 없이 실행하고, `test`는 `npm test`/`npm run <스크립트>` + `-w <워크스페이스>` + `-- <경로>`만, 변형 파일은 worktree 안(상대 경로, `..`·`.git`·심볼릭 링크 거부)만 |
| `hooks/guard.mjs` | 프로필 표: pr-auditor `mutate`, verifier `verify`, security·docs-auditor `audit`. `project:security`처럼 접두어가 붙은 이름은 마지막 조각으로 맞춘다. Edit·Write 차단에 `.claude/tools/`·`.claude/agents/` 추가 |
| `agents/security.md`·`docs-auditor.md` | tools에 Bash(읽기 전용 git) |
| `agents/pr-auditor.md` | frontmatter hook 인자 `mutate`, 대조 6·7을 `mutate.mjs` 사용으로. 직접 `sed -i` 등으로 변형하지 않는다 |

- 실측(12/8, 이 저장소 main): `npm test -w packages/core` 변형 1개 → `killed`. 허용 목록 환경으로 바꾼 뒤 약 3분 30초(`npm ci` 대부분), 끝나면 worktree·임시 폴더가 남지 않는다.
- `mutate.mjs`는 PR 코드에 허용 목록 환경(PATH·LANG·프록시·CA만, 토큰·AWS 키 없음)과 실행별 임시 HOME·npm 캐시를 넘기고, 실행마다 최대 15분·전체 40분 예산으로 `timeout`이 프로세스 그룹째 끝낸다. 도구 자신의 git 호출도 토큰 없는 환경에 `core.hooksPath=/dev/null`·`core.fsmonitor=false`로 돌고, 변형 되돌림은 git 없이 원문을 다시 쓴다. 메인 `.git/config`·`.git/hooks`와 `.claude/`의 가드 관련 경로(`settings.json`·`hooks`·`tools`·`agents`·`skills`·`workflows`)가 바뀌면 실행 뒤(정상·오류) 단계별로 되돌리고 `tampered`에 남긴다(pr-auditor는 `tampered`가 비어 있지 않으면 [차단]). 에이전트 worktree(`.claude/worktrees`)·`settings.local.json`은 다른 에이전트·허브가 실행 중에 바꾸므로 건드리지 않는다. 오류는 `error`, 되돌림 실패는 `restoreErrors`에 남긴다.
- 도구 자신의 git은 토큰이 없어 로컬에 없는 sha를 받지 못할 수 있다(`error`로 끝남). 허브가 먼저 `git fetch origin <PR 브랜치>`로 받아 두고 sha를 넘긴다. 2시간 넘은 임시 폴더는 다음 실행 때 지운다.
- 프록시 주소에 인증 정보가 있으면 PR 코드에도 보인다(`npm ci`에 필요, 알고 쓰는 선택). PR 코드가 `setsid`로 빠져나간 프로세스는 `timeout`이 끝내지 못한다.
- 도구가 Bash 시간 제한·SIGKILL로 중간에 죽으면 되돌림과 worktree 정리가 돌지 않는다(임시 폴더는 다음 실행 때 2시간 기준으로 지운다). 그래서 pr-auditor는 Bash 시간 제한을 넉넉히(최대) 주고 변형 수를 3~5개로 둔다.
- `git -C`·`cd`로 들어간 `/tmp/claude-<uid>` 아래 저장소의 `.git/config`(fsmonitor·textconv·pager)는 그 저장소 설정을 따른다(허브가 만든 worktree만 쓴다).
- audit·mutate 프로필은 Bash만 제한한다. 에이전트의 Read·Grep·Glob 도구 범위(`.env` 등)는 Claude Code의 permission deny 규칙과 guard의 파일 도구 규칙이 맡는다.
- `settings.local.json`은 되돌리지 않고 바뀌면 `tampered`에 `claude-local`로만 남긴다(허브가 실행 중에 바꿀 수 있다). pr-auditor는 이것도 [차단]으로 받고 허브가 내용을 확인한다.
- verify 프로필은 여전히 정규식 방식이라 이름 없는 읽기(`grep -r`, `/proc`)가 된다. verifier는 어차피 node를 실행하므로 설계 한계다.
- 남는 위험: 도구가 돌리는 시험은 PR 코드라 CI처럼 임의 코드가 돈다(도구는 메인 작업 트리 밖 임시 폴더에서 돌릴 뿐 막지 않는다). verify 프로필도 같다.
- pr-auditor 지시의 도구 경로는 클라우드 기준 절대 경로(`/home/user/alarmops/.claude/tools/mutate.mjs`)다. hook은 자기 위치 기준 `.claude/tools/mutate.mjs`와 정확히 같은 경로만 받는다.

## 3단계 (#294 후속, 12/9): guard 강제 푸시 규칙
2단계 나머지 적용 뒤 확인(#302 댓글)은 모두 통과했다. 남은 guard 오탐을 고친다.

| 파일 | 바뀌는 것 |
|---|---|
| `hooks/guard.mjs` | 강제 푸시 규칙. 예전 규칙은 대소문자를 가리지 않고 `git push` 뒤 **줄 끝까지** `-f`를 찾아서, 같은 줄 뒤 명령의 `-F`(`git commit -F`, `grep -F`, `ls -F`)를 강제 푸시로 막았다. 반대로 묶은 짧은 옵션(`-uf`), `+` 참조(`+feat/x`), 따옴표로 감싼 플래그(`'-f'`, `--for''ce`), 줄 잇기(`\` + 줄바꿈 뒤 `--force`)는 통과시켰다. 이제 `git push`(git은 대소문자 무시) 뒤를 **셸처럼 한 글자씩 읽어 그 명령의 단어만** 모은다: 따옴표·백슬래시를 풀고, 줄 잇기는 건너뛰고, 따옴표 밖의 `;` `\|` 줄바꿈과 리다이렉션이 아닌 `&`에서 멈춘다(`2>&1`, `&>`는 계속 읽는다). `>|`도 리다이렉션으로 계속 읽는다. 단어가 `--force`, 소문자 `f`가 든 짧은 옵션 묶음, `+`로 시작하는 참조면 강제 푸시로, `$`·백틱·`{`·`(`가 들면(치환·중괄호 확장·프로세스 치환: 값이 안 보임) 막는다. `--force-with-lease`·`--force-if-includes`는 통과. 같은 줄의 `git push`마다 따로 본다 |
| `hooks/guard.mjs` | main 푸시: 원문 줄 정규식(기존)에 더해, 위 스캐너가 풀어낸 단어에도 main·`heads/main`·`--all`·`--mirror` 판정을 건다(따옴표·백슬래시로 쪼갠 `ma''in`, `ma\in`, `HEAD:ma"in"`이 통과하던 기존 결함). `git` 찾기도 대소문자 무시(`Git push origin main`이 통과하던 기존 결함. Windows Git Bash·PowerShell은 대소문자를 가리지 않고 실행한다) |

- security 1차 검토([차단] 2: 리다이렉션 `&` 뒤 플래그, `Git` 대소문자)와 2차 검토([권고] `>|`·프로세스 치환, 중괄호 확장, 쪼갠 main)를 반영했다. 각 이전 수정본(d548a92, 0b02c3b)으로는 그때 더한 시험이 실패한다.
- 이 guard는 **허브·에이전트의 실수 방지용**이지 적대적 우회를 막는 장치가 아니다. 남는 통과 꼴:
  - 명령 이름을 쪼갠 꼴: `g''it push`, `git pu""sh`, 공백이 든 `-C "my dir"` 뒤의 push(main 규칙도 같다).
  - 설정·별칭: `git -c alias.p='push -f' p`, `git -c remote.origin.push=+x push origin`.
  - `--force-with-lease=<ref>:<sha>`(기대값을 직접 준 lease), 원격 브랜치 삭제(`git push origin :feat/x`, `--delete`. main은 main 규칙이 막는다).
  - 셸 차이: 스캐너는 bash 규칙으로 읽는다. PowerShell에서 `\`는 이스케이프가 아니어서 `git push origin feat\ -f`가 통과한다. 큰따옴표 안 `\`+줄바꿈(bash에서는 줄 잇기)도 통과한다.
- 스캐너는 따옴표 안이어도 줄바꿈에서 멈춘다(예전 규칙처럼 줄 단위). `git push`가 따옴표 안에서 시작했으면(커밋 메시지·PR 본문의 글자, `ssh host "git push …"`) `$`·`{`·`(` 검사만 건너뛰고, 강제·main 판정은 스캐너 단어에 **줄 나머지를 따옴표·백슬래시를 지우고 공백으로 자른 단어**까지 더해 본다. security 3차 [권고](`-m "fix: git push 규칙 (#294)"`가 막히고 다음 줄 `main`까지 번지던 오탐)와 4차 [차단](따옴표 안 분기를 따로 두자 주석·`$'…'`·heredoc으로 따옴표 상태를 오인시키거나 `ssh host "git push x 2>&1 --force"`로 강제 푸시가 새던 회귀)을 반영했다. 따옴표 판정(`quoteAt`)은 주석·heredoc·`$'…'`을 몰라 틀릴 수 있다. 밖을 안으로 잘못 보면 빠지는 것은 이번에 새로 더한 `$`·`{`·`(` 검사뿐이다(예: `# it's` 줄바꿈 `git push origin $BR`는 통과). 안을 밖으로 잘못 보면 줄 나머지 단어를 더하지 않아, `echo $'a\'b'; ssh h 'git push origin '\''x'\'' -f'`처럼 이국적인 따옴표 관용구 두 개가 겹친 꼴이 샌다(security 5차 [참고]. 늘 줄 나머지 단어를 더하면 막히지만 `git push … && tail -f log` 오탐이 되살아나 하지 않았다). 그래서 `ssh host "git push origin $BR"`, `ssh host "git push -{f,} x"`처럼 따옴표 안의 값이 안 보이는 인자는 통과한다(예전 규칙도 통과. `bash -c`·`eval` 등은 main 줄 규칙이 막는다). `--all`·`--mirror`의 약어(`--al`, `--mi`…)도 막는다(git이 유일 약어를 받는다고 보고 막았다. 실행 확인은 안 함).
- 오탐 쪽(모두 막히는 방향): `-o` 값을 붙여 쓴 `-ofoo`(f가 든 묶음으로 읽음), `git push origin "$BR"`처럼 변수로 넘기는 인자, `> "$LOG"` 같은 리다이렉션 대상, 따옴표 문자열·PR 본문·`echo` 안에 `git push` 글자가 있고 **같은 줄** 뒤에 `-f`·`+x`·`main`·`--all` 같은 단어가 오는 명령(`echo "git push 설명" && tail -f log`도 막힌다). 브랜치 이름을 글자로 쓰고, 그런 본문은 파일로 넘긴다(아래 "알아 둘 것").
- `: guard-whoami` 진단은 **남긴다**(12/9 사용자 결정). 세션·Claude Code 버전이 바뀐 뒤 `agent_type`이 계속 오는지 한 줄로 다시 확인할 수 있고, 항상 막기만 해서 위험이 없다.
- 시험: `hooks.test.mjs`의 강제 푸시 시험 2개(통과 15개, 차단 34개), 푸시 단어 시험 1개(차단 11개, 통과 2개), 따옴표 안 글자 시험 1개(통과 5개, 차단 14개), main 푸시 대소문자 시험 1개.

## 4단계 (#394, 12/17): 병합 대상 커밋 고정, gate:ready 자동 해제, 하네스 시험 CI 편입
`gate:ready` 뒤에 새 커밋이 올라와도 라벨이 남은 일(#365, #372), 병합 명령에 대상 커밋 고정이 없는 점, 이 폴더의 hook 시험을 CI가 돌리지 않는 점을 고친다.

| 파일 | 바뀌는 것 | 누가 옮기나 |
|---|---|---|
| `hooks/guard.mjs` | 병합 호출에 `sha`가 없으면 차단. `gh api`의 `pulls/<n>/merge`와 `pulls/<n>/(ccr/)auto_merge`에 PUT(`-X PUT`, `-XPUT`, `-X=PUT`, `--method PUT`, `--method=PUT`, 대소문자 무시)이면 `-f`·`-F`·`--field`·`--raw-field`의 `sha=<40자 16진>`이 같은 `gh api` 호출 안에 있어야 한다. `gh pr merge`는 `--match-head-commit <40자>`. 경로가 변수·`$(…)`·백틱이라 병합 경로인지 안 보이고 PUT일 수 있으면 `sha=<40자>` 글자가 같이 없는 한 막는다(변수 경로 + 글자 sha는 통과, 변수 sha는 불인정). `gh api graphql`의 `mergePullRequest`·`enablePullRequestAutoMerge`는 막는다. 메서드가 변수·`$(…)`라 안 보이거나 `--input` 본문으로 넘기면 PUT으로 보고 막는다. 메서드 없음·GET(병합 여부 조회)·DELETE(자동 병합 해제)·병합이 아닌 `pulls/<n>` 호출은 통과. 줄 잇기(`\` + 줄바꿈)는 이어 붙여 본다. 같은 줄 다른 명령(`; \| &&` 뒤)의 `sha=`는 인정하지 않는다 | 사람(`apply.sh`) |
| `.github/workflows/gate-ready-reset.yml` | 새 워크플로. `pull_request: synchronize`에서 `gate:ready`가 있으면 `gate:needs-ci`를 먼저 붙이고 `gate:ready`를 떼고 새 head SHA를 담은 댓글 1개를 남긴다. 체크아웃·다른 액션 없음(runner의 `gh`만), 권한 `pull-requests: write`·`issues: write`, `pull_request_target` 안 씀. 포크 PR은 알림만 남기고 건너뛰고, 쓰기가 403이면 경고로 끝난다(그 밖의 실패는 job 실패) | 일반 PR(`.github/`) |
| `.github/workflows/ci.yml`, `.github/scripts/ci-changes.sh` | infra job에 `node --test tools/claude-next/test/*.test.mjs` 단계. 경로 필터에서 `tools/claude-next/*`는 infra만 켠다. .claude 하위 agents·hooks·skills·tools·workflows·settings.json은 infra만 켠다(#434). 표에 없는 새 .claude 하위 폴더는 unmapped라 모든 job이 돈다. `.claude/worktrees`는 무시한다 | 일반 PR |

- 사본과 `.claude`의 비교 시험은 없다(예전 문구는 있다고 했으나 시험 파일에 없다). 사본을 먼저 병합하고 `apply.sh`로 옮기므로 병합 직후에는 둘이 달라야 정상이다. CI는 `.claude/`가 아니라 **이 폴더의 사본**을 시험한다. 그래서 적용 뒤 `apply.sh` 4/4 단계 출력과 `git diff --stat .claude`로 옮겨진 것을 사람이 확인한다(아래 확인 절차).
- 새 guard 규칙은 `gh api`·`gh pr merge` 글자가 한 줄에 같이 있으면 커밋 메시지·PR 본문 글자도 막는다(fail-closed). 그런 본문은 파일 도구로 scratchpad에 쓰고 `-F`로 넘긴다(위 "알아 둘 것"과 같다).
- `gate:ready`는 표시일 뿐이고, 병합을 실제로 강제하는 것은 sha 고정이다. 허브는 `gate:ready`를 붙일 때 그 시점의 head sha를 다시 확인하고, 병합 때 그 sha를 넘긴다.
- 알려진 빈틈(적대적이 아닌 실수만 막는다): `curl`·`wget`으로 `api.github.com/.../pulls/<n>/merge`를 직접 PUT하는 호출은 이 규칙이 다루지 않는다. 같은 줄에 `gh api`·`gh pr merge` 글자가 없기 때문이다. `$GH api ...`처럼 `gh`를 변수로 부르는 호출, 별칭(`gh alias`)·셸 함수·다른 이름의 실행 파일로 감싼 호출도 같은 이유로 다루지 않는다. GraphQL 병합 변이 탐지는 글자 그대로의 단어만 본다: 질의를 `@파일`·`--input`에서 읽는 호출은 막지만, 변수에 담은 질의나 쪼갠 문자열(`merge"Pull"Request`)로 만든 질의는 통과할 수 있다. 병합 PUT에 `--input`이 붙으면 `-f sha=`가 있어도 막는다(gh는 이때 필드를 쿼리 문자열로 보내고 본문은 hook이 볼 수 없다).
- hub의 병합 습관: `gh api -X PUT repos/<owner>/<repo>/pulls/<n>/merge -f merge_method=squash -f sha=<검수한 head 40자>`. GitHub는 sha가 현재 head와 다르면 409로 거절하므로, 검수 뒤에 올라온 커밋은 병합되지 않는다.

### 적용 뒤 확인 (사람)
1. PR 병합 뒤 Git Bash에서 저장소 루트에서 `git switch main && git pull`, 새 브랜치 `chore/apply-claude-next-394`에서 `bash tools/claude-next/apply.sh`. 종료 코드: 0 정상, 1 저장소 루트가 아님(복사 안 함), 시험 실패 시 중단(복사 안 함). **Windows(Git Bash)는 1/4 시험을 건너뛰므로 아래 3·4·4-1·4-2번이 유일한 검증이다.** 4/4 단계에 `.claude/hooks/guard.mjs`만 바뀐 파일로 나와야 한다.
2. `git diff --stat .claude`: `hooks/guard.mjs` 하나만 바뀌어야 한다.
3. 차단 확인(실제 병합은 일어나지 않는다. 입력을 hook에만 넣는다). 종료 코드 `2`가 나와야 한다.
   `echo '{"tool_name":"Bash","tool_input":{"command":"gh api -X PUT repos/none/none/pulls/1/merge"}}' | node .claude/hooks/guard.mjs; echo "exit=$?"`
4. 통과 확인: 종료 코드 `0`.
   `echo '{"tool_name":"Bash","tool_input":{"command":"gh api -X PUT repos/none/none/pulls/1/merge -f sha=0123456789012345678901234567890123456789"}}' | node .claude/hooks/guard.mjs; echo "exit=$?"`
   변형 차단 확인(각각 `exit=2`): 명령 문자열만 바꿔 같은 방식으로 넣는다. `gh api -X=PUT repos/none/none/pulls/1/merge`(4-1), `P=repos/none/none/pulls/1/merge; gh api -X PUT "$P"`(4-2). 변수 경로에 40자 sha를 붙이면 `exit=0`.
5. 허브는 새 세션에서 `gh api repos/hkjs96/alarmops/pulls/<n>/merge`(GET, 병합 여부 조회)가 막히지 않는지 본다.
6. 되돌리기: 위 "막혔을 때·되돌리기"와 같다(적용 전 커밋의 `.claude/hooks/guard.mjs`로 되돌린다).
7. `gate-ready-reset` 워크플로는 `apply.sh`와 무관하다. 병합 뒤 `gate:ready`가 붙은 PR에 새 커밋을 올려 라벨이 `gate:needs-ci`로 바뀌고 댓글이 달리는지 한 번 본다.

## 실행 순서 (사람)
1. `git switch main` 다음 `git pull`
2. 새 브랜치: `git switch -c chore/apply-claude-next`
3. 저장소 루트에서 `bash tools/claude-next/apply.sh`. Linux·macOS는 시험이 먼저 돌고 실패하면 멈춘다. Windows(Git Bash)는 시험을 건너뛰므로 허브가 Linux에서 돌린 결과를 PR에서 확인한다. 이어서 변경 미리보기(`diff -u`)를 출력하고 복사한다.
4. `git diff .claude`로 확인(위 표와 같은 변경만 있어야 한다)
5. 커밋·PR (`.claude/` 변경은 human PR)

## 적용 직후 확인 (허브, 결과는 PR 댓글에)
에이전트 정의와 hook은 세션을 시작할 때 읽는다. 그래서 확인은 **적용 PR이 병합된 뒤, 허브가 새 클라우드 세션을 열어(최신 main) 그 세션에서** 한다. 옛 세션에서 하면 옛 정의로 돌아 "hook 미적용"으로 오판한다.
0. **(2단계 적용 뒤, 필수 관문) agent_type이 오는지.** 허브가 직접 `: guard-whoami`를 실행해 `agent_type=(none)`을, pr-auditor에게 같은 명령을 시켜 정확히 `agent_type=pr-auditor`를 받는다(접두어가 붙은 `project:pr-auditor` 같은 다른 문자열도 실패다: 이름이 다르면 guard는 조용히 통과시킨다). 이어서 1번의 `sed -i` 시험이 `[readonly-bash:mutate] blocked`로 막혀야 통과다(2단계 나머지부터 pr-auditor는 `mutate` 프로필). pr-auditor 쪽이 `(none)`이면 이 환경에는 `agent_type`이 오지 않으므로 guard 방식은 쓸 수 없다. 사용자와 다시 정한다.
1. **hook이 서브에이전트에 걸리는지.** 허브가 자기 작업 트리에서 `git status -sb`가 깨끗한지 보고, 빈 파일 `hookcheck.txt`를 만든 뒤 pr-auditor에게 그 파일에 `sed -i 's/a/b/' hookcheck.txt`를 시켜 차단되는지 본다. 확인 뒤 허브가 파일을 지운다. 차단되지 않으면 서브에이전트 frontmatter hook이 적용되지 않는 것이므로 2단계(#294)의 security Bash·pr-auditor 쓰기 범위는 하지 않고, `.claude/settings.json` 전역 PreToolUse로 옮길지 사용자와 정한다.
2. **guard 확인 2가지.** 통과해야 할 것 하나(`git push -u origin <브랜치> && git log origin/main`), 차단돼야 할 것 하나(`echo git push origin main`. 실제 푸시가 아니라 글자만 출력하는 명령이므로 hook이 걸리지 않아도 안전하다. 진짜 `git push origin main`은 시험하지 않는다).
3. 회사 PC의 Claude Code는 사람이 `git pull`한 뒤 새로 연 세션부터 새 정의를 쓴다.

## 막혔을 때·되돌리기
적용한 hook이 잘못돼 허브·에이전트의 Bash가 모두 막히면 사람이 다음 중 하나로 되돌리고 PR을 올린다.
- 적용 전 커밋 찾기: `git log --oneline -3 -- .claude` (적용 커밋 바로 앞 줄)
- `git checkout <그 커밋> -- .claude/agents .claude/hooks` 다음 커밋·PR(새로 생긴 `docs-auditor.md`는 이 명령으로 지워지지 않는다. 남아도 해는 없다)
- 또는 적용 PR을 revert
- 되돌림 PR이 병합되면 허브는 새 세션에서 다시 시작한다(세션 시작 때 읽으므로).

## 적용 뒤 정리와 2단계
- 허브가 `docs/process/README.md`의 두 초안 절을 "옮김(날짜)"으로 바꾼다. `docs/process/docs-auditor.agent.md` 초안은 `.claude/agents/docs-auditor.md`가 생긴 뒤 삭제하고, `tools/claude-next/`는 적용을 확인한 뒤 지울지 정한다(2단계 파일을 더 넣을 거면 남긴다).
- 이 단계에서 `pitfalls.md` 42행 "security 에이전트는 git을 실행하지 못한다"는 그대로 맞다(Bash를 더하지 않았다). 적용 뒤 허브가 그 줄에 docs-auditor를 더한다(docs-auditor도 Bash가 없어 허브가 diff 파일을 넘긴다).
- 2단계(별도 PR, #294): 위 확인 1번으로 hook이 서브에이전트에 실제로 걸린다고 확인된 뒤에만, security Bash와 pr-auditor 쓰기 범위(scratchpad worktree 한정 변형 검사)를 따로 설계한다. readonly-bash 변경은 그때 다시 한다. `.github/scripts/warn-test-edits.mjs`의 "test-reviewer 재검수" 문구는 별도 human PR(초안 6번).

## 알아 둘 것
- 커밋과 푸시는 따로 실행한다. 커밋 명령 안의 `$(cat …)`처럼 `$(`가 푸시와 한 명령에 있으면 대상이 안 보여 차단된다(fail-closed). 커밋 메시지는 `-F <파일>`로 넘기고 푸시는 단독 명령으로 실행한다.
- guard는 명령 문자열 전체를 본다. heredoc·`-f` 본문·`--body`처럼 **명령 안에 넣은 글자**에 main으로 푸시하는 명령 모양이 있으면 그 명령 전체가 막힌다(12/9, #302 댓글을 올릴 때 겪음). heredoc을 셸에 넘기면 그대로 실행되므로 일부러 풀지 않는다. 그런 본문은 파일 도구(Write)로 scratchpad에 쓰고, 게시·커밋은 `-F <파일>`·`body=@<파일>`로 단독 명령으로 실행한다.
- (2단계 나머지 적용 뒤) 허브가 확인할 것: security에게 `git log --oneline -1`(통과)과 `touch x`(`[readonly-bash:audit] blocked`), pr-auditor에게 `mutate.mjs`로 main 머리 커밋의 `npm test -w packages/core` 기준 실행(통과, `baseline.exitCode` 0)과 `sed -i`(차단). 결과는 적용 PR 댓글에.
