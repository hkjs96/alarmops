#!/usr/bin/env bash
# 사람이 실행한다(에이전트는 .claude/ 에 쓸 수 없다). #289
# 저장소 루트에서: bash tools/claude-next/apply.sh
# Windows Git Bash 호환: GNU 전용 옵션을 쓰지 않고 cp -f 만 쓴다. .claude/settings*.json 은 건드리지 않는다.
set -euo pipefail

if [ ! -f tools/claude-next/apply.sh ] || [ ! -d .claude ]; then
  echo "저장소 루트에서 실행하세요: bash tools/claude-next/apply.sh" >&2
  exit 1
fi

echo "== 1/3 hook 시험 (node --test)"
# Node 22 는 디렉터리 인자를 모듈로 읽으려다 실패하므로 시험 파일을 직접 지정한다.
node --test tools/claude-next/test/hooks.test.mjs

echo "== 2/3 복사"
mkdir -p .claude/agents .claude/hooks
changed=""
for kind in agents hooks; do
  for src in tools/claude-next/"$kind"/*; do
    [ -f "$src" ] || continue
    dst=".claude/$kind/$(basename "$src")"
    if [ ! -f "$dst" ] || ! cmp -s "$src" "$dst"; then
      cp -f "$src" "$dst"
      changed="$changed$dst
"
    fi
  done
done

echo "== 3/3 바뀐 파일"
if [ -z "$changed" ]; then
  echo "(바뀐 파일 없음: 이미 적용됨)"
else
  printf '%s' "$changed"
fi
echo
echo "git diff .claude 로 확인하고 커밋하라."
echo "(.claude/settings*.json 은 바꾸지 않았다.)"
