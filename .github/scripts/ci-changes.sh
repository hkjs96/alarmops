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
    # ci-changes.test.mjs checks that every path the tests read (and every directory scan) is covered by a job that runs that test (#455).
    docs/specs/alarm-rules.md) set_flags engine infra ;;                  # services/alarm-engine/tests/test_golden_alarm_rules.py, infra repo-wide scans
    docs/SETUP-PROD-DB.md) set_flags infra ;;                             # infra/test/test_templates.py
    docs/GO-LIVE.md) set_flags infra test ;;                              # infra/test/test_rehearsal_harness.py (and others), db/scripts/demo-data.test.mjs (npm test)
    docs/SETUP-SUPABASE.md) set_flags test infra ;;                             # db/scripts/demo-data.test.mjs (npm test)
    docs/decisions/DECISIONS.md) set_flags infra ;;                       # infra/test/test_replica_check.py, test_pr_risk.py
    docs/qa/rehearsal-e2e.md) set_flags infra ;;                          # infra/test/test_central_ingest_rejected_alarm.py (R2-9 row)
    docs/API-CONTRACT.md) set_flags engine test db infra ;;               # services/alarm-engine/tests/test_periodic_sync_repo_checks.py, db/scripts/test-tick-cron.mjs (test:db in the db job), infra/test/test_identity_secrets_422.py
    docs/SETUP-GOOGLE-SSO.md) set_flags infra ;;                          # infra/test/test_identity_secrets_422.py (#422)
    harness/*) set_flags infra ;;  # tools/claude-next/test loads the root harness suite
    CLAUDE.md|.gitignore) set_flags infra ;;                              # infra/test/test_pr_risk.py (CLAUDE.md), test_rehearsal_harness.py (.gitignore)
    # Command fixtures are read by both sides, by name or by template path (sqs-command-publisher.test.ts:123-125, test_command_contract.py:39-55).
    # These cover offboard-account, stop-monitoring, set-monitoring-tag and any new fixture; they sit above the area rules.
    packages/api/test/fixtures/*.command.json) set_flags test e2e e2e_live engine db infra ;;
    services/alarm-engine/tests/fixtures/*.command.json) set_flags test engine infra ;;
    tools/vercel-cli/*) set_flags infra ;;                                # infra/test/test_templates.py
    docs/SETUP-VERCEL.md) set_flags infra ;;                              # check-config.test.mjs (name table)
    docs/CONFIG-VARIABLES.md) set_flags infra ;;                          # check-config.test.mjs (name table)
    config/*) set_flags infra ;;                                          # check-config.mjs (D-69 config files)
    tools/poc/*|tools/claude-next/*) set_flags infra ;;                   # local PoC diagnostics and harness tests
    # .claude/worktrees/* stays docs_only: it is gitignored, so normally not in a PR diff (if force-added, pr_risk says human: .claude/**).
    .claude/worktrees/*) ;;
    # #460: infra/test/test_trust_anchor_docs_135.py reads every git ls-files path (tracked_files()), .env.example included.
    .env.example) set_flags infra ;;
    # #455: infra tests scan the docs folder (bus_allowlist_docs, identity_secrets_422, trust_anchor_135), whatever the extension.
    docs/*) set_flags infra ;;
    # test_identity_secrets_422 walks the whole repo for .md/.sh/.yml/.yaml/.txt, so those files in an area also run infra.
    # Every alternative carries its prefix: a bare *.sh would match every path.
    apps/*.md|apps/*.txt|apps/*.sh|apps/*.yml|apps/*.yaml) set_flags test e2e e2e_live infra ;;
    apps/*) set_flags test e2e e2e_live ;;
    packages/store-sql/*) set_flags test e2e e2e_live db infra ;;
    # store-sql contract/sql tests and monitor digest tests read core and api sources; rehearsal/lib.test.mjs reads businessHours and koreanHolidays;
    # preflight-db.test.mjs reads tick.ts and dbTls.ts; the central deploy gate matches packages/(core|api|store-sql)/ and runs infra/test.
    packages/core/*|packages/api/*) set_flags test e2e e2e_live db infra ;;
    packages/*.md|packages/*.txt|packages/*.sh|packages/*.yml|packages/*.yaml) set_flags test e2e e2e_live infra ;;
    packages/*) set_flags test e2e e2e_live ;;
    # test_central_ingest_rejected_alarm.py reads the sources, store-sql tests run in db, and the central deploy gate matches services/.
    services/ingest/*) set_flags test db infra ;;
    services/alarm-engine/*) set_flags engine infra ;;
    db/sql/*) set_flags test e2e_live engine db infra ;;
    db/*.md|db/*.txt|db/*.sh|db/*.yml|db/*.yaml) set_flags test e2e_live engine db infra ;;
    db/*) set_flags test e2e_live engine db ;;
    # Engine tests read these templates (test_periodic_sync_repo_checks.py, test_alarm_writer_policy.py), so engine runs too.
    infra/test/test_central_alerts.py) set_flags infra test ;;            # db/scripts/demo-data.test.mjs reads GOLIVE_D57_LINE_NO from it
    infra/aws/*|infra/customer-stack/*) set_flags engine infra ;;
    infra/*) set_flags infra ;;
    # #450: workflow scripts. Exact names only (no prefix globs), so a new file falls through to the wide rule below.
    # DB-related scripts: infra and db. check-migration-drift.mjs is imported by db/scripts/check.mjs (npm test), so it also runs test.
    .github/scripts/check-migration-drift.mjs) set_flags infra db test ;;
    .github/scripts/dev-roles.mjs|.github/scripts/dev-roles.test.mjs|.github/scripts/register-tick.mjs|.github/scripts/register-tick.test.mjs|.github/scripts/check-migration-drift.test.mjs|.github/scripts/preflight-db.mjs|.github/scripts/preflight-db.test.mjs|.github/scripts/mask-db-urls.mjs|.github/scripts/mask-db-urls.test.mjs|.github/scripts/pg-guard.mjs) set_flags infra db ;;
    # Scripts that do not touch the database: the infra job runs their tests (the only job that does).
    .github/scripts/bus-allowlist.mjs|.github/scripts/bus-allowlist.test.mjs|.github/scripts/bus-policy.mjs|.github/scripts/bus-policy.test.mjs|.github/scripts/bus-policy-cli.test.mjs) set_flags infra ;;
    .github/scripts/check-console-deploy-env.mjs|.github/scripts/check-console-deploy-env.test.mjs|.github/scripts/smoke-console.mjs|.github/scripts/smoke-console.test.mjs|.github/scripts/rollback-console.mjs|.github/scripts/rollback-console.test.mjs|.github/scripts/strip-deploy-env.mjs|.github/scripts/strip-deploy-env.test.mjs) set_flags infra ;;
    .github/scripts/preflight-aws.mjs|.github/scripts/preflight-aws.test.mjs|.github/scripts/preflight-vars.mjs|.github/scripts/preflight-vars.test.mjs|.github/scripts/preflight-vars-secrets.test.mjs|.github/scripts/preflight-workflow.test.mjs) set_flags infra ;;
    .github/scripts/check-config.mjs|.github/scripts/check-config.test.mjs|.github/scripts/config-schema.mjs|.github/scripts/config-schema-digits.test.mjs|.github/scripts/central-params.mjs|.github/scripts/central-params.test.mjs|.github/scripts/central-params-variables.test.mjs) set_flags infra ;;
    .github/scripts/warn-test-edits.mjs|.github/scripts/warn-test-edits.test.mjs|.github/scripts/warn-self-check.mjs|.github/scripts/warn-self-check.test.mjs|.github/scripts/gate-ready-reset.test.mjs|.github/scripts/harness-ci.test.mjs) set_flags infra ;;
    .github/scripts/bootstrap_update_check.py|.github/scripts/bundle_manifest.py|.github/scripts/check_trust_principals.py|.github/scripts/check_vercel_oidc_params.py|.github/scripts/pr_risk.py|.github/scripts/pr_risk_check.sh) set_flags infra ;;
    .github/scripts/rehearsal/aws.mjs|.github/scripts/rehearsal/aws.test.mjs|.github/scripts/rehearsal/lib.mjs|.github/scripts/rehearsal/lib.test.mjs|.github/scripts/rehearsal/summary.mjs|.github/scripts/rehearsal/summary.test.mjs|.github/scripts/rehearsal/docs.test.mjs) set_flags infra ;;
    # Everything else (entry-guard.*, rehearsal/db.*, new or unlisted files): wide, infra and db.
    .github/scripts/*) set_flags infra db ;;
    # Paths that tests read but no area rule covers (#434). Sub-folders of .claude are named, so .claude/worktrees (ignored above),
    # new .claude folders and .claude/settings.local.json stay unmapped (everything runs).
    .claude/agents/*|.claude/hooks/*|.claude/skills/*|.claude/tools/*|.claude/workflows/*|.claude/settings.json) set_flags infra ;;  # test_pr_risk.py, ci-changes.test.mjs, harness-ci.test.mjs, tools/claude-next/test/hooks.test.mjs, mutate.test.mjs
    services/monitor/*) set_flags test db infra ;;                        # npm test (vitest), test:sql (db job), store-sql staff-contact-auto.sql.test.ts imports src/repo.js, infra/test/test_central_monitor_watcher.py, test_identity_secrets_422.py
    tools/docs-site/*) set_flags infra ;;                                 # ci-changes.test.mjs uses this path; CI has no docs-site build, so the wide side is chosen
    .github/CODEOWNERS|.github/dependabot.yml|.github/pull_request_template.md) set_flags infra ;;  # infra/test/test_config_check_wiring.py (CODEOWNERS), test_ci_base.py (dependabot.yml), warn-self-check.test.mjs (the template)
    */*) fail_safe "unmapped path: $f" ;;
    *.md) set_flags infra ;;  # root-level markdown: README.md is read by infra tests (#455)
    *) fail_safe "unmapped path: $f" ;;
  esac
done < "$list"

# Only no-CI paths changed -> nothing to run.
any=false
for j in "${JOBS[@]}"; do
  eval "[ \"\$flag_$j\" = true ]" && any=true
done
if [ "$any" = false ]; then emit none; else emit selected; fi
