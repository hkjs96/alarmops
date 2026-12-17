"""Gate of deploy-central / deploy-console: deploy only when something changed SINCE THE LAST SUCCESSFUL DEPLOY.
Standard library only; run as `python3 -I .github/scripts/deploy_gate.py <deploy-workflow-file> <deploy-job> <path-regex> [<noop-job>]`.

Why not "the files of the merged commit": two merges one minute apart can cancel the first `ci` run (concurrency), so that
commit is never deployed; judging only the second commit then skips the first one's changes for good.

Base commit = the head_sha of the newest run of the SAME workflow on main whose real deploy job (<deploy-job>: `apply` /
`deploy`) ended in success. A run where only `gate` ran and the rest was skipped is not a base. Exception (optional
<noop-job>, deploy-central: `plan`): <noop-job> success and <deploy-job> skipped also counts. apply's `if` is only
"main and the change set is non-empty", and plan needs a successful build, so that combination means "change set empty":
the stack already equals that commit. A failed or cancelled plan/apply never counts. The deploy workflows set
`run-name` to the commit they deploy (a workflow_run run's own head_sha is the latest main commit, not ci's head_sha), so
the commit is read from the run's display_title, which must be exactly `<workflow name without .yml> <40-hex sha>`. Decision (decide()):
  no base                      -> deploy   (fail-safe)
  base is not an ancestor      -> deploy   (fail-safe; also when git cannot tell)
  diff <base>..<head> fails    -> deploy   (fail-safe)
  a changed file matches regex -> deploy
  otherwise                    -> skip (also when base == head: nothing new)
Environment: EVENT (github.event_name), HEAD_SHA (commit to deploy), GITHUB_SHA (the commit of a manual run), GITHUB_REPOSITORY,
GITHUB_RUN_ID (excluded), GH_TOKEN (GITHUB_TOKEN with `actions: read`), GITHUB_OUTPUT, GITHUB_STEP_SUMMARY.
Writes `deploy=true|false` and `sha=<40 hex>` (#391 required condition 1): the commit every later job checks out. For a workflow_run
it is HEAD_SHA (the commit ci succeeded for), for a manual run GITHUB_SHA. A sha that is not 40 lowercase hex characters makes the gate
FAIL (exit 1, nothing written to GITHUB_OUTPUT), so no deploy job can start with an empty or odd ref (an empty checkout ref means the
latest main). A judgement problem (API, git) still never fails the gate: the answer is then deploy=true.
"""
import json
import os
import re
import subprocess
import sys

SHA_RE = re.compile(r"[0-9a-f]{40}")
MAX_RUNS_CHECKED = 30


def sha_from_title(title, stem):
    """The commit a run deployed, from its run-name `<stem> <40-hex sha>` (full match); None for any other title."""
    m = re.fullmatch(re.escape(stem) + r" ([0-9a-f]{40})", title or "")
    return m.group(1) if m else None


def find_base(runs, jobs_of, deploy_job, stem, current_run_id=None, noop_job=None):
    """runs: newest first (API order). jobs_of(run_id) -> list of job dicts. Returns a sha or None."""
    checked = 0
    for run in runs:
        if str(run.get("id")) == str(current_run_id) or run.get("conclusion") != "success":
            continue
        sha = sha_from_title(run.get("display_title"), stem)
        if not sha:
            continue
        checked += 1
        if checked > MAX_RUNS_CHECKED:
            return None
        c = {j.get("name"): j.get("conclusion") for j in jobs_of(run["id"])}
        if c.get(deploy_job) == "success" or (noop_job and c.get(noop_job) == "success" and c.get(deploy_job) == "skipped"):
            return sha
    return None


def decide(base, head, is_ancestor, changed_files, path_re):
    """-> (deploy: bool, reason). changed_files(base, head) -> list or None on error."""
    if not base:
        return True, "no earlier successful deploy found; deploying (fail-safe)."
    if not is_ancestor(base, head):
        return True, f"last deployed commit {base[:12]} is not an ancestor of {head[:12]}; deploying (fail-safe)."
    files = changed_files(base, head)
    if files is None:
        return True, "Cannot judge the diff; deploying (fail-safe)."
    rx = re.compile(path_re)
    hit = [f for f in files if rx.search(f)]
    if hit:
        return True, f"changed since the last deploy {base[:12]}: {hit[0]}" + (f" (+{len(hit) - 1} more)" if len(hit) > 1 else "")
    return False, f"no deploy path changed in {base[:12]}..{head[:12]}; skipping the deploy."


def _git(*args):
    return subprocess.run(["git", *args], capture_output=True, text=True)


def git_is_ancestor(base, head):
    return _git("merge-base", "--is-ancestor", base, head).returncode == 0


def git_changed_files(base, head):
    r = _git("diff", "--name-only", "--no-renames", f"{base}..{head}")
    return r.stdout.splitlines() if r.returncode == 0 else None


def gh_json(path):
    r = subprocess.run(["gh", "api", path], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip()[:200])
    return json.loads(r.stdout)


def main(argv, env):
    workflow, deploy_job, path_re, *rest = argv
    noop_job = rest[0] if rest else None
    out = env.get("GITHUB_OUTPUT")

    event = env.get("EVENT")
    head = env.get("HEAD_SHA", "") if event == "workflow_run" else env.get("GITHUB_SHA", "")
    if not SHA_RE.fullmatch(head):
        # fail closed: a deploy job would otherwise check out an unpinned ref
        print("::error::deploy_gate: the commit to deploy is not a 40 character lowercase hex sha")
        return 1

    def emit(deploy, reason):
        print(reason)
        for f, lines in ((out, [f"deploy={'true' if deploy else 'false'}", f"sha={head}"]), (env.get("GITHUB_STEP_SUMMARY"), [reason])):
            if f:
                with open(f, "a", encoding="utf-8") as fh:
                    for line in lines:
                        fh.write(line + "\n")
        return 0

    if event != "workflow_run":
        return emit(True, "Manual run; deploying.")
    repo = env.get("GITHUB_REPOSITORY", "")
    try:
        runs = gh_json(f"repos/{repo}/actions/workflows/{workflow}/runs?branch=main&status=success&per_page=50")["workflow_runs"]
        base = find_base(runs, lambda i: gh_json(f"repos/{repo}/actions/runs/{i}/jobs?per_page=100")["jobs"],
                         deploy_job, workflow.removesuffix(".yml"), env.get("GITHUB_RUN_ID"), noop_job)
        deploy, reason = decide(base, head, git_is_ancestor, git_changed_files, path_re)
    except Exception as e:  # any failure to judge deploys
        deploy, reason = True, f"Cannot judge ({type(e).__name__}: {e}); deploying (fail-safe)."
    return emit(deploy, reason)


if __name__ == "__main__":
    if len(sys.argv) not in (4, 5):
        print(__doc__.split("\n")[1], file=sys.stderr)
        sys.exit(2)
    sys.exit(main(sys.argv[1:], os.environ))
