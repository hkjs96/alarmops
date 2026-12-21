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
the commit is read from the run's display_title, which must be exactly `<workflow name without .yml> <40-hex sha>`. Decision (main(), then decide() in this order):
  not a workflow_run               -> deploy   (manual run)
  main tip unknown / head not tip  -> NO deploy (::warning::; an older commit's ci was re-run, or main moved on)
  no base                          -> deploy   (fail-safe)
  base == head                     -> skip     (nothing new)
  base is an ancestor of head      -> path check: diff <base>..<head> fails -> deploy (fail-safe);
                                      a changed file matches regex -> deploy; otherwise skip
  head is an ancestor of base      -> NO deploy (head is older than the last deployed commit)
  diverged, or git cannot tell     -> deploy   (head is the main tip; the two cases have different log texts)
Environment: EVENT (github.event_name), HEAD_SHA (commit to deploy), GITHUB_REPOSITORY, GITHUB_RUN_ID (excluded),
GH_TOKEN (GITHUB_TOKEN with `actions: read` and `contents: read`), GITHUB_OUTPUT, GITHUB_STEP_SUMMARY. Writes `deploy=true|false`.
If the main tip cannot be confirmed or head is not the main tip: deploy=false (with a ::warning:: line). Any later judgement problem:
deploy=true. In no case does it exit non-zero.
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
    """-> (deploy: bool, reason). is_ancestor(a, b) -> True / False / None (git cannot tell). changed_files(base, head) -> list or None."""
    if not base:
        return True, "no earlier successful deploy found; deploying (fail-safe)."
    if base == head:
        return False, f"{head[:12]} is already the last deployed commit; skipping the deploy."
    fwd = is_ancestor(base, head)
    if fwd is None:
        return True, _cannot_tell(base, head)
    if not fwd:
        back = is_ancestor(head, base)
        if back is None:
            return True, _cannot_tell(base, head)
        if back:
            return False, f"{head[:12]} is older than the last deployed commit {base[:12]} (an ancestor of it); not deploying."
        return True, (f"last deployed commit {base[:12]} is not an ancestor of {head[:12]} and {head[:12]} is not an ancestor of it "
                      "(diverged history); head is the main tip; deploying.")
    files = changed_files(base, head)
    if files is None:
        return True, "Cannot judge the diff; deploying (fail-safe)."
    rx = re.compile(path_re)
    hit = [f for f in files if rx.search(f)]
    if hit:
        return True, f"changed since the last deploy {base[:12]}: {hit[0]}" + (f" (+{len(hit) - 1} more)" if len(hit) > 1 else "")
    return False, f"no deploy path changed in {base[:12]}..{head[:12]}; skipping the deploy."


def _cannot_tell(base, head):
    return (f"cannot tell whether {base[:12]} is an ancestor of {head[:12]} (git error, exit code {_last_rc[0]}); "
            "head is the main tip; deploying.")


_last_rc = [None]  # exit code of the last git_is_ancestor call that could not tell


def _git(*args):
    return subprocess.run(["git", *args], capture_output=True, text=True)


def git_is_ancestor(base, head):
    """True (exit 0), False (exit 1) or None (any other exit code, e.g. 128: unknown commit)."""
    rc = _git("merge-base", "--is-ancestor", base, head).returncode
    if rc in (0, 1):
        return rc == 0
    _last_rc[0] = rc
    return None


def git_changed_files(base, head):
    r = _git("diff", "--name-only", "--no-renames", f"{base}..{head}")
    return r.stdout.splitlines() if r.returncode == 0 else None


def gh_json(path):
    r = subprocess.run(["gh", "api", path], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip()[:200])
    return json.loads(r.stdout)


def main_tip(repo):
    """sha of the current tip of main (GitHub API; works with a read-only token even when checkout keeps no credentials)."""
    return gh_json(f"repos/{repo}/git/ref/heads/main")["object"]["sha"]


def main(argv, env):
    workflow, deploy_job, path_re, *rest = argv
    noop_job = rest[0] if rest else None
    out = env.get("GITHUB_OUTPUT")

    def emit(deploy, reason, warn=False):
        reason = " ".join(reason.split())  # one line: a newline could start a workflow command
        print(("::warning::" if warn else "") + reason)
        for f, line in ((out, f"deploy={'true' if deploy else 'false'}"), (env.get("GITHUB_STEP_SUMMARY"), reason)):
            if f:
                with open(f, "a", encoding="utf-8") as fh:
                    fh.write(line + "\n")

    if env.get("EVENT") != "workflow_run":
        return emit(True, "Manual run; deploying.")
    head = env.get("HEAD_SHA", "")
    repo = env.get("GITHUB_REPOSITORY", "")
    # Main tip check first, outside the fail-safe try: not being able to confirm it must not fall through to deploy=true.
    try:
        if not SHA_RE.fullmatch(head):
            raise ValueError("HEAD_SHA is not a commit sha")
        tip = main_tip(repo)
        if not isinstance(tip, str) or not SHA_RE.fullmatch(tip):
            raise ValueError("main tip is not a commit sha")
    except Exception as e:
        return emit(False, f"Cannot confirm that the head is the main tip ({type(e).__name__}: {e}); not deploying.", warn=True)
    if tip != head:
        return emit(False, f"head {head[:12]} is not the current main tip {tip[:12]}; not deploying "
                           "(an older commit's ci was re-run, or main moved on).", warn=True)
    try:
        runs = gh_json(f"repos/{repo}/actions/workflows/{workflow}/runs?branch=main&status=success&per_page=50")["workflow_runs"]
        base = find_base(runs, lambda i: gh_json(f"repos/{repo}/actions/runs/{i}/jobs?per_page=100")["jobs"],
                         deploy_job, workflow.removesuffix(".yml"), env.get("GITHUB_RUN_ID"), noop_job)
        deploy, reason = decide(base, head, git_is_ancestor, git_changed_files, path_re)
    except Exception as e:  # any failure to judge deploys
        deploy, reason = True, f"Cannot judge ({type(e).__name__}: {e}); deploying (fail-safe)."
    emit(deploy, reason)


if __name__ == "__main__":
    if len(sys.argv) not in (4, 5):
        print(__doc__.split("\n")[1], file=sys.stderr)
        sys.exit(2)
    main(sys.argv[1:], os.environ)
