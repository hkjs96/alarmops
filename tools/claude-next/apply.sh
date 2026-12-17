#!/usr/bin/env bash
# 사람이 실행한다(에이전트는 .claude/ 에 쓸 수 없다). #289, #293(1단계), #294(2단계), #394(병합 sha 고정)
# 저장소 루트에서: bash tools/claude-next/apply.sh
# Windows Git Bash 호환: GNU 전용 옵션 없음, cp -f 만 사용. .claude/settings*.json 은 건드리지 않는다.
set -euo pipefail

if [ ! -f tools/claude-next/apply.sh ] || [ ! -d .claude ]; then
  echo "저장소 루트에서 실행하세요: bash tools/claude-next/apply.sh" >&2
  exit 1
fi

# 복사 대상 허용 목록(이 이름만 복사한다)
FILES="agents/backend.md agents/console.md agents/infra.md agents/qa-ux.md agents/pr-auditor.md agents/security.md agents/docs-auditor.md hooks/guard.mjs hooks/readonly-bash.mjs tools/mutate.mjs"

echo "== 1/4 hook 시험"
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    echo "Windows(Git Bash)에서는 시험을 건너뛴다(시험은 Linux 컨테이너 기준)."
    echo "시험은 허브가 Linux에서 돌린 결과를 PR에서 확인하라."
    ;;
  *)
    # Node 22 는 디렉터리 인자를 받지 못하므로 시험 파일을 직접 지정한다.
    node --test tools/claude-next/test/hooks.test.mjs tools/claude-next/test/readonly.test.mjs tools/claude-next/test/mutate.test.mjs
    ;;
esac

echo "== 2/4 변경 미리보기 (diff -u)"
changed=""
for f in $FILES; do
  src="tools/claude-next/$f"
  dst=".claude/$f"
  [ -f "$src" ] || { echo "원본 없음: $src" >&2; exit 1; }
  if [ ! -f "$dst" ]; then
    echo "--- 새 파일: $dst"
    changed="$changed$dst
"
  elif ! cmp -s "$src" "$dst"; then
    diff -u "$dst" "$src" || true
    changed="$changed$dst
"
  fi
done

echo "== 3/4 복사"
mkdir -p .claude/agents .claude/hooks .claude/tools
for f in $FILES; do
  cp -f "tools/claude-next/$f" ".claude/$f"
done

echo "== 4/4 바뀐 파일"
if [ -z "$changed" ]; then
  echo "(바뀐 파일 없음: 이미 적용됨)"
else
  printf '%s' "$changed"
fi
echo
echo "git diff .claude 로 확인하고 커밋하라."
echo "병합 sha 고정 규칙(#394) 확인: tools/claude-next/README.md 의 '적용 뒤 확인 (사람)' 3·4번."
echo "(.claude/settings*.json 은 바꾸지 않았다.)"
