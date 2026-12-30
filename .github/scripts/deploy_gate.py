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
  main tip unknown                 -> NO deploy, run FAILS (::error::, exit 1; after 4 tries 5/10/15 s apart, #459)
  head not the main tip            -> NO deploy (::warning::; an older commit's ci was re-run, or main moved on)
  no base                          -> deploy   (fail-safe)
  base == head                     -> skip     (nothing new)
  base is an ancestor of head      -> path check: diff <base>..<head> fails -> deploy (fail-safe);
                                      a changed file matches regex -> deploy; otherwise skip
  head is an ancestor of base      -> NO deploy (head is older than the last deployed commit)
  diverged, or git cannot tell     -> deploy   (head is the main tip; the two cases have different log texts)
Environment: EVENT (github.event_name), HEAD_SHA (commit to deploy), GITHUB_REPOSITORY, GITHUB_RUN_ID (excluded),
GH_TOKEN (GITHUB_TOKEN with `actions: read` and `contents: read`), GITHUB_OUTPUT, GITHUB_STEP_SUMMARY. Writes `deploy=true|false`.
If the main tip cannot be confirmed (HEAD_SHA is not a commit sha: at once; the tip cannot be read, or is not a sha: after
4 tries): deploy=false, one `::error::deploy gate failed:` line (also in GITHUB_STEP_SUMMARY) and exit 1, so the run is red and
is not the next base. If head is not the main tip: deploy=false with a ::warning:: line, exit 0. Any later judgement problem:
deploy=true, exit 0. Every `gh` call is limited to GH_TIMEOUT seconds and a timeout counts as any other API error.

Re-check mode (#458): `python3 -I .github/scripts/deploy_gate.py --require-main-tip`. The deploy jobs run it right before they
change anything outside the runner: a re-run of an old run (manual runs included: EVENT is not read) keeps its old commit, and
"Re-run failed jobs" keeps the old gate output. Exit 0 only when HEAD_SHA is the main tip; otherwise (also when the tip cannot
be confirmed) exit 1 with one `::error::deploy stopped:` line, also written to GITHUB_STEP_SUMMARY. GITHUB_OUTPUT is not written.
A failed job (not a skipped one) is what keeps such a run from becoming the next base.
Environment: HEAD_SHA, GITHUB_REPOSITORY, GH_TOKEN (`contents: read`), GITHUB_STEP_SUMMARY.
"""
import json
import os
import re
import subprocess
import sys
import time

SHA_RE = re.compile(r"[0-9a-f]{40}")
MAX_RUNS_CHECKED = 30
GH_TIMEOUT = 30  # seconds per `gh` call: a hanging call would otherwise never reach the retry
TIP_RETRY_WAITS = (5, 10, 15)  # seconds before the 2nd, 3rd and 4th read of the main tip (gate only)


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
    r = subprocess.run(["gh", "api", path], capture_output=True, text=True, timeout=GH_TIMEOUT)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip()[:200])
    return json.loads(r.stdout)


def main_tip(repo):
    """sha of the current tip of main (GitHub API; works with a read-only token even when checkout keeps no credentials)."""
    return gh_json(f"repos/{repo}/git/ref/heads/main")["object"]["sha"]


def confirmed_tip(head, repo):
    """The main tip, to compare with head. Raises when head or the tip is not a commit sha, or the tip cannot be read."""
    if not SHA_RE.fullmatch(head):
        raise ValueError("HEAD_SHA is not a commit sha")
    tip = main_tip(repo)
    if not isinstance(tip, str) or not SHA_RE.fullmatch(tip):
        raise ValueError("main tip is not a commit sha")
    return tip


def require_main_tip(env):
    """-> exit code: 0 when HEAD_SHA is the main tip, 1 otherwise (fail-closed)."""
    head = env.get("HEAD_SHA", "")
    try:
        tip = confirmed_tip(head, env.get("GITHUB_REPOSITORY", ""))
    except Exception as e:
        reason = f"cannot confirm the main tip ({type(e).__name__}: {e})"
    else:
        if tip == head:
            print(f"{head[:12]} is the current main tip.")
            return 0
        reason = f"{head[:12]} is not the current main tip {tip[:12]}"
    line = " ".join(f"deploy stopped: {reason}. Do not re-run this run; wait for the newest main commit's deploy, or use Run workflow on main once the newest main commit's ci is green.".split())
    print("::error::" + line)
    if env.get("GITHUB_STEP_SUMMARY"):
        with open(env["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    return 1


def main(argv, env):
    workflow, deploy_job, path_re, *rest = argv
    noop_job = rest[0] if rest else None
    out = env.get("GITHUB_OUTPUT")

    def emit(deploy, reason, level=None):
        reason = " ".join(reason.split())  # one line: a newline could start a workflow command
        print((f"::{level}::" if level else "") + reason)
        for f, line in ((out, f"deploy={'true' if deploy else 'false'}"), (env.get("GITHUB_STEP_SUMMARY"), reason)):
            if f:
                with open(f, "a", encoding="utf-8") as fh:
                    fh.write(line + "\n")

    def fail(cause):
        workflow_name = workflow.removesuffix(".yml")
        emit(False, f"deploy gate failed: {cause}. Nothing was deployed. Check that ci of the newest main commit is green, "
                    f"then Actions -> {workflow_name} -> Run workflow (Branch main). Do not re-run this run.", level="error")
        return 1

    if env.get("EVENT") != "workflow_run":
        emit(True, "Manual run; deploying.")
        return 0
    head = env.get("HEAD_SHA", "")
    repo = env.get("GITHUB_REPOSITORY", "")
    # Main tip check first, outside the fail-safe try: not being able to confirm it must not fall through to deploy=true.
    if not SHA_RE.fullmatch(head):  # trying again cannot change this
        return fail("HEAD_SHA is not a commit sha")
    tries = len(TIP_RETRY_WAITS) + 1
    for attempt, wait in enumerate((*TIP_RETRY_WAITS, None), 1):
        try:
            tip = confirmed_tip(head, repo)
            break
        except Exception as e:
            error = " ".join(f"{type(e).__name__}: {e}".split())
            if wait is None:
                return fail(f"cannot confirm the main tip after {tries} tries ({error})")
            print(f"main tip read {attempt} of {tries} failed ({error}); trying again in {wait} s.", flush=True)
            time.sleep(wait)
    if tip != head:
        emit(False, f"head {head[:12]} is not the current main tip {tip[:12]}; not deploying "
                    "(an older commit's ci was re-run, or main moved on).", level="warning")
        return 0
    try:
        runs = gh_json(f"repos/{repo}/actions/workflows/{workflow}/runs?branch=main&status=success&per_page=50")["workflow_runs"]
        base = find_base(runs, lambda i: gh_json(f"repos/{repo}/actions/runs/{i}/jobs?per_page=100")["jobs"],
                         deploy_job, workflow.removesuffix(".yml"), env.get("GITHUB_RUN_ID"), noop_job)
        deploy, reason = decide(base, head, git_is_ancestor, git_changed_files, path_re)
    except Exception as e:  # any failure to judge deploys
        deploy, reason = True, f"Cannot judge ({type(e).__name__}: {e}); deploying (fail-safe)."
    emit(deploy, reason)
    return 0


if __name__ == "__main__":
    if sys.argv[1:] == ["--require-main-tip"]:
        sys.exit(require_main_tip(os.environ))
    if len(sys.argv) not in (4, 5):
        print(__doc__.split("\n")[1], file=sys.stderr)
        sys.exit(2)
    sys.exit(main(sys.argv[1:], os.environ))
