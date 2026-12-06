"""Base commit for the `changes` job of ci.yml. Standard library only; run as `python3 -I .github/scripts/ci_base.py`.

Why not `github.event.before`: ci.yml cancels in-progress runs (concurrency), so with two merges to main one minute apart the
first run is cancelled and its jobs never finish; diffing only before..after of the second push then skips the first push's
tests for good. Same idea as deploy_gate.py ("since the last SUCCESSFUL one"), applied to ci:

  pull_request  -> BASE_SHA unchanged (the PR base; the script ci-changes.sh diffs base...head)
  push          -> head_sha of the newest run of ci.yml on main, event push, that ended in success (this run excluded)
  none found / API error -> 40 zeros, which ci-changes.sh treats as "no previous commit": every job runs (fail-safe)
A base that is not an ancestor of the pushed commit is handled by ci-changes.sh (not linear -> everything runs).

A ci run is named after its commit message, so deploy_gate.find_base (which reads the commit from a run-name) cannot be
used as is; the helpers (gh_json, SHA_RE, MAX_RUNS_CHECKED) are shared with it.
Environment: EVENT_NAME, BASE_SHA, GITHUB_REPOSITORY, GITHUB_RUN_ID (excluded), GH_TOKEN (`actions: read`), GITHUB_OUTPUT.
Writes `sha=<commit>`. Never exits non-zero.
"""
import importlib.util
import os
import sys
from pathlib import Path

ZERO = "0" * 40

_spec = importlib.util.spec_from_file_location("deploy_gate", Path(__file__).resolve().with_name("deploy_gate.py"))
_dg = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_dg)


def pick_base(runs, current_run_id=None):
    """runs: newest first (API order). The head_sha of the first successful push run on main, or None."""
    for n, run in enumerate(runs):
        if n >= _dg.MAX_RUNS_CHECKED:
            break
        if str(run.get("id")) == str(current_run_id):
            continue
        if run.get("conclusion") != "success" or run.get("event") != "push" or run.get("head_branch") != "main":
            continue
        sha = run.get("head_sha") or ""
        if _dg.SHA_RE.fullmatch(sha):
            return sha
    return None


def main(env, gh_json=_dg.gh_json):
    if env.get("EVENT_NAME") != "push":
        sha = env.get("BASE_SHA", "")
    else:
        try:
            repo = env.get("GITHUB_REPOSITORY", "")
            runs = gh_json(f"repos/{repo}/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=50")["workflow_runs"]
            sha = pick_base(runs, env.get("GITHUB_RUN_ID")) or ZERO
        except Exception as e:  # any failure to judge: run everything
            print(f"ci_base: cannot judge ({type(e).__name__}: {e}); running everything", file=sys.stderr)
            sha = ZERO
    print(f"base={sha}")
    out = env.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as fh:
            fh.write(f"sha={sha}\n")


if __name__ == "__main__":
    main(os.environ)
