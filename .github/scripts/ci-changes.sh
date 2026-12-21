#!/usr/bin/env bash
# Decides which ci.yml jobs a change needs. Prints "name=true|false" lines (appended to $GITHUB_OUTPUT by the workflow).
#
# Usage:
#   ci-changes.sh            reads EVENT_NAME, BASE_SHA, HEAD_SHA from the environment and runs git diff BASE...HEAD
#   ci-changes.sh --stdin    reads NUL-separated changed file names from stdin; EVENT_NAME still applies
#
# Fail-safe: anything that cannot be judged (not a pull_request event, no base/head, git diff fails, empty file list,
# a path that matches no rule, the decision code itself failing or printing an incomplete answer) turns every job on.
# Renames are reported as a delete of the old path plus an add of the new one (--no-renames), so both are judged.
# The mapping table lives in the header of ci.yml; keep both in sync.
set -uo pipefail

JOBS=(test e2e e2e_live engine db infra)

all_true() {
  local j
  for j in "${JOBS[@]}"; do echo "$j=true"; done
  echo "all=true"
  echo "docs_only=false"
}

# Outer layer: run the decision in a child and accept only a complete answer.
if [ -z "${CI_CHANGES_INNER:-}" ]; then
  out=$(CI_CHANGES_INNER=1 bash "$0" "$@")
  rc=$?
  ok=true
  [ "$rc" -eq 0 ] || ok=false
  # No pipe here: with pipefail, `printf | grep -q` fails when grep exits before printf finishes writing (SIGPIPE), which
  # made a good answer look incomplete under load (#252). Match in-process instead.
  nl=$'\n'
  for k in "${JOBS[@]}" all docs_only; do
    case "$nl$out$nl" in
      *"$nl$k=true$nl"*|*"$nl$k=false$nl"*) ;;
      *) ok=false ;;
    esac
  done
  if [ "$ok" = true ]; then printf '%s\n' "$out"; else echo "ci-changes: failed or incomplete (rc=$rc) -> running everything" >&2; all_true; fi
  exit 0
fi

emit() { # emit <all|none|selected>; selected reads the flag_* variables
  local j v
  for j in "${JOBS[@]}"; do
    case "$1" in
      all) v=true ;;
      none) v=false ;;
      *) eval "v=\${flag_$j:-false}" ;;
    esac
    echo "$j=$v"
  done
  echo "all=$([ "$1" = all ] && echo true || echo false)"
  echo "docs_only=$([ "$1" = none ] && echo true || echo false)"
}

fail_safe() { echo "ci-changes: $1 -> running everything" >&2; emit all; exit 0; }

# pull_request: diff against the merge base. push to main: diff the pushed range (before..after); a new branch or
# a force push (before is all zeros or not an ancestor) runs everything. Any other event runs everything.
case "${EVENT_NAME:-}" in
  pull_request) RANGE="${BASE_SHA:-}...${HEAD_SHA:-}" ;;
  push)
    case "${BASE_SHA:-}" in ''|*[!0]*) [ -n "${BASE_SHA:-}" ] || fail_safe "push without a previous commit" ;; *) fail_safe "push without a previous commit" ;; esac
    [ "${1:-}" = "--stdin" ] || git merge-base --is-ancestor "${BASE_SHA:-x}" "${HEAD_SHA:-x}" 2>/dev/null \
      || fail_safe "push range is not linear (force push or missing commit)"
    RANGE="${BASE_SHA:-}..${HEAD_SHA:-}" ;;
  *) fail_safe "event '${EVENT_NAME:-unset}' runs everything" ;;
esac

list=$(mktemp) || fail_safe "mktemp failed"
trap 'rm -f "$list"' EXIT
if [ "${1:-}" = "--stdin" ]; then
  cat > "$list" || fail_safe "reading stdin failed"
else
  if [ -z "${BASE_SHA:-}" ] || [ -z "${HEAD_SHA:-}" ]; then fail_safe "BASE_SHA or HEAD_SHA missing"; fi
  git -c core.quotepath=false diff --name-only --no-renames -z "$RANGE" > "$list" || fail_safe "git diff failed"
fi

if [ ! -s "$list" ]; then fail_safe "empty file list"; fi

for j in "${JOBS[@]}"; do eval "flag_$j=false"; done
set_flags() { local j; for j in "$@"; do eval "flag_$j=true"; done; }

while IFS= read -r -d '' f; do
  [ -n "$f" ] || continue
  case "$f" in
    # Shared config, the workflows and this decision code itself: everything runs.
    .github/workflows/*|.github/scripts/ci-changes.*|.github/scripts/ci_base.py|.github/scripts/deploy_gate.py|package.json|package-lock.json|tsconfig*|*/tsconfig*|.npmrc|.nvmrc|.node-version|.python-version)
      fail_safe "shared file changed: $f" ;;
    # Not code, but a test reads it (found by grepping the tests for paths outside their own area).
    # ci-changes.test.mjs checks that every docs/ path the tests read is listed here.
    docs/specs/alarm-rules.md) set_flags engine ;;                        # services/alarm-engine/tests/test_golden_alarm_rules.py
    docs/SETUP-PROD-DB.md) set_flags infra ;;                             # infra/test/test_templates.py
    docs/GO-LIVE.md) set_flags infra test ;;                              # infra/test/test_rehearsal_harness.py (and others), db/scripts/demo-data.test.mjs (npm test)
    docs/SETUP-SUPABASE.md) set_flags test ;;                             # db/scripts/demo-data.test.mjs (npm test)
    docs/decisions/DECISIONS.md) set_flags infra ;;                       # infra/test/test_replica_check.py, test_pr_risk.py
    docs/qa/rehearsal-e2e.md) set_flags infra ;;                          # infra/test/test_central_ingest_rejected_alarm.py (R2-9 row)
    docs/API-CONTRACT.md) set_flags engine test db infra ;;               # services/alarm-engine/tests/test_periodic_sync_repo_checks.py, db/scripts/test-tick-cron.mjs (test:db in the db job), infra/test/test_identity_secrets_422.py
    docs/SETUP-GOOGLE-SSO.md) set_flags infra ;;                          # infra/test/test_identity_secrets_422.py (#422)
    harness/*) set_flags infra ;;  # tools/claude-next/test loads the root harness suite
    CLAUDE.md|.gitignore) set_flags infra ;;                              # infra/test/test_pr_risk.py (CLAUDE.md), test_rehearsal_harness.py (.gitignore)
    packages/api/test/fixtures/offboard-account.command.json) set_flags test e2e e2e_live engine ;;   # alarm-engine test_command_contract.py
    services/alarm-engine/tests/fixtures/offboard-account.command.json) set_flags test engine infra ;; # packages/api sqs-command-publisher test
    tools/vercel-cli/*) set_flags infra ;;                                # infra/test/test_templates.py
    docs/SETUP-VERCEL.md) set_flags infra ;;                              # check-config.test.mjs (name table)
    docs/CONFIG-VARIABLES.md) set_flags infra ;;                          # check-config.test.mjs (name table)
    config/*) set_flags infra ;;                                          # check-config.mjs (D-69 config files)
    tools/claude-next/*) set_flags infra ;;                               # the infra job runs tools/claude-next/test/*.test.mjs (#394)
    # Docs folder and root-level markdown/dotfiles: no job checks them. (*.md inside an area follows the area rule.)
    docs/*|.claude/worktrees/*|.env.example) ;;
    apps/*) set_flags test e2e e2e_live ;;
    packages/store-sql/*) set_flags test e2e e2e_live db ;;
    # preflight-db.test.mjs reads these two sources as text (drift check), so a change must run the infra job too.
    packages/core/src/tick.ts|packages/core/src/dbTls.ts) set_flags test e2e e2e_live infra ;;
    packages/*) set_flags test e2e e2e_live ;;
    services/ingest/*) set_flags test ;;
    services/alarm-engine/*) set_flags engine infra ;;
    db/sql/*) set_flags test e2e_live engine db infra ;;
    db/*) set_flags test e2e_live engine db ;;
    # Engine tests read these templates (test_periodic_sync_repo_checks.py, test_alarm_writer_policy.py), so engine runs too.
    infra/aws/*|infra/customer-stack/*) set_flags engine infra ;;
    infra/*) set_flags infra ;;
    .github/scripts/*) set_flags infra db ;;
    # Paths that tests read but no area rule covers (#434). Sub-folders of .claude are named, so .claude/worktrees (ignored above),
    # new .claude folders and .claude/settings.local.json stay unmapped (everything runs).
    .claude/agents/*|.claude/hooks/*|.claude/skills/*|.claude/tools/*|.claude/workflows/*|.claude/settings.json) set_flags infra ;;  # test_pr_risk.py, ci-changes.test.mjs, harness-ci.test.mjs, tools/claude-next/test/hooks.test.mjs, mutate.test.mjs
    services/monitor/*) set_flags test db infra ;;                        # npm test (vitest), test:sql (db job), store-sql staff-contact-auto.sql.test.ts imports src/repo.js, infra/test/test_central_monitor_watcher.py, test_identity_secrets_422.py
    tools/docs-site/*) set_flags infra ;;                                 # ci-changes.test.mjs uses this path; CI has no docs-site build, so the wide side is chosen
    .github/CODEOWNERS|.github/dependabot.yml|.github/pull_request_template.md) set_flags infra ;;  # infra/test/test_config_check_wiring.py (CODEOWNERS), test_ci_base.py (dependabot.yml), warn-self-check.test.mjs (the template)
    */*) fail_safe "unmapped path: $f" ;;
    *.md) ;;  # root-level markdown (README.md, CLAUDE.md)
    *) fail_safe "unmapped path: $f" ;;
  esac
done < "$list"

# Only no-CI paths changed -> nothing to run.
any=false
for j in "${JOBS[@]}"; do
  eval "[ \"\$flag_$j\" = true ]" && any=true
done
if [ "$any" = false ]; then emit none; else emit selected; fi
