"""A re-run of an old run must not deploy an old commit, nor cancel the latest main CI (issue #458).

Written from the acceptance criteria, before the implementation. Offline: `gh` is a fake on PATH, workflows are read as YAML.
Fixed by these tests:
  script     `deploy_gate.py --require-main-tip`: exit 0 only when HEAD_SHA is the main tip, else exit 1 with one
             `::error::deploy stopped:` line. Reads the tip with main_tip, writes nothing to GITHUB_OUTPUT.
  workflows  one such step in deploy-central plan and apply, two in deploy-console deploy.
  ci         the concurrency group of a re-run differs from the group of a first attempt on main.
Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import ast
import contextlib
import importlib.util
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import yaml

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / ".github" / "scripts" / "deploy_gate.py"
WORKFLOWS = ROOT / ".github" / "workflows"

spec = importlib.util.spec_from_file_location("deploy_gate", SCRIPT)
dg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dg)

FLAG = "--require-main-tip"
RUN_LINE = f"python3 -I .github/scripts/deploy_gate.py {FLAG}"
STOPPED = "::error::deploy stopped:"
TIP, OTHER, OLD = "a" * 40, "b" * 40, "c" * 40
NO_EVENT = None
EVENTS = ("workflow_run", "workflow_dispatch", NO_EVENT)


def tip_json(sha):
    return json.dumps({"object": {"sha": sha}})


class FakeGh:
    """A `gh` executable in its own directory: fixed stdout, stderr and exit code; every call is recorded."""

    def __init__(self, stdout=tip_json(TIP), stderr="", rc=0):
        self.dir = Path(tempfile.mkdtemp())
        (self.dir / "stdout").write_text(stdout)
        (self.dir / "stderr").write_text(stderr)
        gh = self.dir / "gh"
        gh.write_text('#!/bin/sh\nd=$(dirname "$0")\nprintf \'%s\\n\' "$*" >> "$d/calls"\n'
                      f'cat "$d/stdout"\ncat "$d/stderr" >&2\nexit {int(rc)}\n')
        gh.chmod(0o755)

    @property
    def path(self):
        return str(self.dir) + os.pathsep + os.environ["PATH"]

    def calls(self):
        f = self.dir / "calls"
        return f.read_text().splitlines() if f.exists() else []


def run_script(args, gh=None, head=TIP, event="workflow_run", path=None):
    """-> (CompletedProcess, text written to GITHUB_OUTPUT). head=None / event=None leave the variable unset."""
    gh = gh or FakeGh()
    d = Path(tempfile.mkdtemp())
    out = d / "out"
    env = {"PATH": path if path is not None else gh.path, "GITHUB_OUTPUT": str(out), "GITHUB_REPOSITORY": "o/r",
           "GITHUB_RUN_ID": "99", "GH_TOKEN": "x"}
    if head is not None:
        env["HEAD_SHA"] = head
    if event is not None:
        env["EVENT"] = event
    r = subprocess.run([sys.executable, "-I", str(SCRIPT), *args], capture_output=True, text=True, env=env, cwd=d,
                       timeout=60)
    return r, out.read_text() if out.exists() else ""


class Stopped(unittest.TestCase):
    def assert_stopped(self, r, msg=None):
        self.assertEqual(r.returncode, 1, f"{msg}: stdout={r.stdout!r} stderr={r.stderr!r}")
        lines = [x for x in r.stdout.splitlines() if x.startswith(STOPPED)]
        self.assertEqual(len(lines), 1, f"{msg}: {r.stdout!r}")


class RequireMainTip(Stopped):
    def test_head_equal_to_the_tip_exits_0_for_every_event(self):
        for event in EVENTS:
            r, out = run_script([FLAG], event=event)
            self.assertEqual(r.returncode, 0, f"{event}: {r.stdout!r} {r.stderr!r}")
            self.assertNotIn(STOPPED, r.stdout, event)
            self.assertEqual(out, "", event)

    def test_head_different_from_the_tip_stops_for_every_event(self):
        for event in EVENTS:
            r, out = run_script([FLAG], head=OTHER, event=event)
            self.assert_stopped(r, event)
            self.assertEqual(out, "", event)

    def test_gh_failure_stops(self):
        for event in EVENTS:
            # even with a matching body on stdout: a failed gh confirms nothing
            r, _ = run_script([FLAG], gh=FakeGh(stderr="HTTP 502", rc=1), event=event)
            self.assert_stopped(r, event)

    def test_gh_missing_stops(self):
        r, _ = run_script([FLAG], path=tempfile.mkdtemp())
        self.assert_stopped(r)

    def test_response_without_a_sha_stops(self):
        for body in ("{}", '{"object": {}}', '{"object": null}', "[]", "not json", ""):
            r, _ = run_script([FLAG], gh=FakeGh(stdout=body))
            self.assert_stopped(r, repr(body))

    def test_tip_that_is_not_a_lowercase_40_hex_sha_stops(self):
        for tip in ("", "a" * 39, "a" * 41, "A" * 40, "g" * 40, "main", TIP + "\n", None, 1):
            r, _ = run_script([FLAG], gh=FakeGh(stdout=tip_json(tip)))
            self.assert_stopped(r, repr(tip))

    def test_newlines_in_the_error_text_still_give_one_line(self):
        r, _ = run_script([FLAG], gh=FakeGh(stderr="boom\n::error::injected\n::set-output name=x::y\n", rc=1))
        self.assert_stopped(r)
        self.assertEqual(len(r.stdout.splitlines()), 1, r.stdout)
        self.assertNotIn("::", r.stderr)  # the runner reads workflow commands on stderr too

    def test_stopped_line_is_also_in_the_step_summary(self):
        summary = Path(tempfile.mkdtemp()) / "summary"
        env = {"PATH": FakeGh().path, "GITHUB_REPOSITORY": "o/r", "HEAD_SHA": OTHER, "GITHUB_STEP_SUMMARY": str(summary)}
        r = subprocess.run([sys.executable, "-I", str(SCRIPT), FLAG], capture_output=True, text=True, env=env, timeout=60)
        self.assert_stopped(r)
        self.assertEqual("::error::" + summary.read_text(), r.stdout)

    def test_the_tip_of_main_is_what_gh_is_asked_for(self):
        gh = FakeGh()
        run_script([FLAG], gh=gh)
        self.assertEqual(gh.calls(), ["api repos/o/r/git/ref/heads/main"])

    def test_bad_head_sha_stops_even_when_the_tip_matches_it(self):
        for head in (None, "", "a" * 39, "a" * 41, "A" * 40, "g" * 40, "main", TIP + "\n"):
            gh = FakeGh(stdout=tip_json(head))
            r, out = run_script([FLAG], gh=gh, head=head)
            self.assertEqual(r.returncode, 1, f"{head!r}: {r.stdout!r} {r.stderr!r}")
            self.assertEqual(out, "", repr(head))
        r, _ = run_script([FLAG], head="")  # good tip, empty head
        self.assertEqual(r.returncode, 1)


def run_with_main_tip(fake_tip, head, event="workflow_dispatch"):
    """Run the script's `__main__` block in-process with main_tip replaced. -> (exit code, stdout, GITHUB_OUTPUT text).

    Everything above the `if __name__ == "__main__":` block is executed first, then main_tip is swapped, then the block
    runs, so the test does not depend on which function handles the flag. No `gh` is on PATH.
    """
    tree = ast.parse(SCRIPT.read_text(encoding="utf-8"))
    guard = tree.body[-1]
    assert isinstance(guard, ast.If) and "__main__" in ast.dump(guard.test), "the script must end with its __main__ block"
    ns = {"__name__": "__main__", "__file__": str(SCRIPT), "__doc__": ast.get_docstring(tree, clean=False)}
    exec(compile(ast.Module(body=tree.body[:-1], type_ignores=[]), str(SCRIPT), "exec"), ns)
    ns["main_tip"] = fake_tip
    d = Path(tempfile.mkdtemp())
    out = d / "out"
    env = {"PATH": str(d), "GITHUB_OUTPUT": str(out), "GITHUB_REPOSITORY": "o/r", "HEAD_SHA": head, "EVENT": event}
    buf, code = io.StringIO(), 0
    with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(sys, "argv", [str(SCRIPT), FLAG]), \
            contextlib.redirect_stdout(buf), contextlib.redirect_stderr(io.StringIO()):
        try:
            exec(compile(ast.Module(body=[guard], type_ignores=[]), str(SCRIPT), "exec"), ns)
        except SystemExit as e:
            code = 0 if e.code is None else e.code
    return code, buf.getvalue(), out.read_text() if out.exists() else ""


class RequireMainTipReadsMainTip(unittest.TestCase):
    def judge(self, tip, head):
        calls = []

        def fake(repo):
            calls.append(repo)
            if isinstance(tip, Exception):
                raise tip
            return tip

        code, stdout, out = run_with_main_tip(fake, head)
        self.assertTrue(calls, "main_tip was not used")
        self.assertEqual(set(calls), {"o/r"})
        self.assertEqual(out, "", "nothing may be written to GITHUB_OUTPUT")
        return code, stdout

    def test_the_replaced_value_decides(self):
        self.assertEqual(self.judge(OLD, OLD)[0], 0)
        code, stdout = self.judge(OLD, OTHER)
        self.assertEqual(code, 1, stdout)
        self.assertIn(STOPPED, stdout)

    def test_an_exception_with_newlines_gives_one_line(self):
        code, stdout = self.judge(RuntimeError("line one\nline two\r\n::error::line three"), TIP)
        self.assertEqual(code, 1, stdout)
        self.assertEqual(len(stdout.splitlines()), 1, stdout)
        self.assertTrue(stdout.startswith(STOPPED), stdout)


class RecheckAsksOnce(Stopped):
    """#459 adds retries to the gate only: the re-check right before a deploy still asks once and stops."""

    def test_failed_read_is_not_retried(self):
        gh = FakeGh(stderr="HTTP 502", rc=1)
        r, _ = run_script([FLAG], gh=gh)
        self.assert_stopped(r)
        self.assertEqual(len(gh.calls()), 1)

    def test_exception_is_not_retried_and_does_not_wait(self):
        calls = []

        def fake(repo):
            calls.append(repo)
            raise RuntimeError("api down")

        with mock.patch("time.sleep") as sleep:
            code, stdout, _ = run_with_main_tip(fake, TIP)
        self.assertEqual((code, len(calls)), (1, 1), stdout)
        sleep.assert_not_called()


class PositionalCallUnchanged(unittest.TestCase):
    ARGS = ["deploy-central.yml", "apply", "^infra/"]

    def test_not_the_tip_exits_0_with_deploy_false(self):
        r, out = run_script(self.ARGS, head=OTHER)
        self.assertEqual((r.returncode, out), (0, "deploy=false\n"), r.stdout)

    def test_unreadable_tip_exits_1_with_deploy_false(self):
        # [기존 기대 변경] #459 사용자 결정: 위치 인자 호출도 main 끝을 끝내 못 읽으면 종료 0이 아니라 1이다.
        # Run as __main__ in a real process with time.sleep doing nothing (the gate waits 30 s between its tries).
        gh = FakeGh(rc=1)
        d = Path(tempfile.mkdtemp())
        out = d / "out"
        code = ("import runpy, sys, time; time.sleep = lambda s: None; sys.argv = sys.argv[1:]; "
                "runpy.run_path(sys.argv[0], run_name='__main__')")
        env = {"PATH": gh.path, "GITHUB_OUTPUT": str(out), "GITHUB_REPOSITORY": "o/r", "HEAD_SHA": TIP,
               "EVENT": "workflow_run"}
        r = subprocess.run([sys.executable, "-I", "-c", code, str(SCRIPT), *self.ARGS], capture_output=True, text=True,
                           env=env, cwd=d, timeout=60)
        self.assertEqual((r.returncode, out.read_text()), (1, "deploy=false\n"), r.stdout + r.stderr)
        self.assertEqual(len(gh.calls()), 4)

    def test_workflow_dispatch_deploys_without_reading_the_tip(self):
        gh = FakeGh(rc=1)
        r, out = run_script(self.ARGS, gh=gh, head=OTHER, event="workflow_dispatch")
        self.assertEqual((r.returncode, out), (0, "deploy=true\n"), r.stdout)
        self.assertEqual(gh.calls(), [])

    def test_wrong_argument_count_exits_2(self):
        for args in ([], ["deploy-central.yml"], ["deploy-central.yml", "apply"], ["a.yml", "apply", "x", "plan", "extra"]):
            r, out = run_script(args)
            self.assertEqual((r.returncode, out), (2, ""), args)


# ---- workflows ----

def load(name):
    return yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))


CENTRAL = load("deploy-central.yml")
CONSOLE = load("deploy-console.yml")
# (workflow, job, expected number of re-check steps)
JOBS = ((CENTRAL, "plan", 1), (CENTRAL, "apply", 1), (CONSOLE, "deploy", 2))


def steps_of(wf, job):
    return wf["jobs"][job]["steps"]


def is_recheck(step):
    return FLAG in step.get("run", "")


def recheck_indexes(wf, job):
    return [i for i, s in enumerate(steps_of(wf, job)) if is_recheck(s)]


def only_index(steps, pred, what):
    found = [i for i, s in enumerate(steps) if pred(s)]
    assert len(found) == 1, f"expected exactly one step: {what}, found {len(found)}"
    return found[0]


def uses(prefix):
    return lambda s: str(s.get("uses", "")).startswith(prefix)


def is_execute(s):
    return "execute-change-set" in s.get("run", "")


def is_prebuilt_deploy(s):
    return s.get("name") == "Deploy the prebuilt output"


class RecheckCase(unittest.TestCase):
    def rechecks(self):
        """All four (job name, step); fails while any is missing."""
        found = []
        for wf, job, count in JOBS:
            idx = recheck_indexes(wf, job)
            self.assertEqual(len(idx), count, f"{job}: re-check steps")
            found += [(job, wf, steps_of(wf, job)[i]) for i in idx]
        return found


class RecheckPlacement(RecheckCase):
    def test_central_plan_and_apply_between_checkout_and_credentials(self):
        for job in ("plan", "apply"):
            steps = steps_of(CENTRAL, job)
            idx = recheck_indexes(CENTRAL, job)
            self.assertEqual(len(idx), 1, job)
            self.assertLess(only_index(steps, uses("actions/checkout"), "checkout"), idx[0], job)
            self.assertLess(idx[0], only_index(steps, uses("aws-actions/configure-aws-credentials"), "credentials"), job)

    def test_central_apply_before_execute(self):
        idx = recheck_indexes(CENTRAL, "apply")
        self.assertEqual(len(idx), 1)
        self.assertLess(idx[0], only_index(steps_of(CENTRAL, "apply"), is_execute, "execute-change-set"))

    def test_console_one_before_config_apply_and_one_right_before_deploy(self):
        steps = steps_of(CONSOLE, "deploy")
        idx = recheck_indexes(CONSOLE, "deploy")
        self.assertEqual(len(idx), 2)
        first, second = idx
        checkout = only_index(steps, uses("actions/checkout"), "checkout")
        apply = only_index(steps, lambda s: s.get("name") == "Apply console config to Vercel", "config apply")
        build = only_index(steps, lambda s: re.search(r"\bbuild --prod\b", s.get("run", "")), "build")
        deploy = only_index(steps, is_prebuilt_deploy, "deploy")
        self.assertLess(checkout, first)
        self.assertLess(first, apply)
        self.assertLess(build, second)
        self.assertEqual(second, deploy - 1)


class RecheckStepShape(RecheckCase):
    def test_head_sha_is_the_checkout_ref_and_run_is_exact(self):
        for job, wf, st in self.rechecks():
            steps = steps_of(wf, job)
            ref = steps[only_index(steps, uses("actions/checkout"), "checkout")]["with"]["ref"]
            self.assertEqual((st.get("env") or {}).get("HEAD_SHA"), ref, job)
            self.assertEqual(st["run"].strip(), RUN_LINE, job)
            self.assertNotIn("${{", st["run"], job)

    def test_no_if_and_no_continue_on_error(self):
        for job, wf, st in self.rechecks():
            self.assertNotIn("if", st, job)
            self.assertNotIn("continue-on-error", st, job)
            self.assertNotIn("continue-on-error", wf["jobs"][job], job)
            # a custom shell could swallow the exit code
            self.assertNotIn("shell", st, job)
            self.assertNotIn("defaults", wf["jobs"][job], job)
            self.assertNotIn("defaults", wf, job)

    def test_github_token_only_in_the_recheck_env_and_no_secrets_there(self):
        for job, _, st in self.rechecks():
            self.assertEqual((st.get("env") or {}).get("GH_TOKEN"), "${{ github.token }}", job)
            self.assertNotIn("secrets.", json.dumps(st), job)
        for wf, job, _ in JOBS:
            body = dict(wf["jobs"][job])
            body["steps"] = [{k: v for k, v in s.items() if not (is_recheck(s) and k == "env")} for s in body["steps"]]
            self.assertNotIn("github.token", json.dumps(body), job)
            self.assertNotIn("github.token", json.dumps(wf.get("env") or {}), job)


class RecheckRuns(RecheckCase):
    """The `run` text taken from the YAML, executed by bash against a fake gh."""

    def execute(self, st, gh, head):
        d = Path(tempfile.mkdtemp())
        env = {k: "x" for k in (st.get("env") or {})}
        env.update({"PATH": gh.path, "HEAD_SHA": head, "GITHUB_REPOSITORY": "o/r", "GITHUB_OUTPUT": str(d / "out"),
                    "GITHUB_STEP_SUMMARY": str(d / "summary")})
        if "EVENT" in env:
            env["EVENT"] = "workflow_run"
        self.assertNotIn("working-directory", st)
        return subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", st["run"]], cwd=ROOT, env=env,
                              capture_output=True, text=True, timeout=60)

    def test_exit_code_of_each_of_the_four_steps(self):
        for job, _, st in self.rechecks():
            gh = FakeGh()
            ok = self.execute(st, gh, TIP)
            self.assertEqual(ok.returncode, 0, f"{job}: {ok.stdout} {ok.stderr}")
            self.assertTrue(gh.calls(), f"{job}: gh was not asked for the tip")
            moved = self.execute(st, FakeGh(), OTHER)
            self.assertNotEqual(moved.returncode, 0, job)
            self.assertIn(STOPPED, moved.stdout, job)
            failed = self.execute(st, FakeGh(rc=1), TIP)
            self.assertNotEqual(failed.returncode, 0, job)
            self.assertIn(STOPPED, failed.stdout, job)


class RecheckDoesNotSkipOrBlockLaterSteps(RecheckCase):
    def test_apply_and_deploy_job_conditions_do_not_depend_on_the_recheck(self):
        ids = [st["id"] for _, _, st in self.rechecks() if "id" in st]
        for wf, job in ((CENTRAL, "apply"), (CONSOLE, "deploy")):
            cond = str(wf["jobs"][job].get("if", ""))
            self.assertNotIn("steps.", cond, job)
            needs = wf["jobs"][job]["needs"]
            for dep in [needs] if isinstance(needs, str) else needs:
                outputs = json.dumps(wf["jobs"][dep].get("outputs") or {})
                for i in ids:
                    self.assertNotIn(f"steps.{i}.", outputs, f"{job} <- {dep}")
        # a re-check in any other job would turn apply / deploy into "skipped"
        for wf, allowed in ((CENTRAL, {"plan", "apply"}), (CONSOLE, {"deploy"})):
            self.assertEqual({j for j in wf["jobs"] if recheck_indexes(wf, j)}, allowed)

    def test_no_recheck_after_the_deploy_has_started(self):
        self.rechecks()
        for wf, job, started in ((CENTRAL, "apply", is_execute), (CONSOLE, "deploy", is_prebuilt_deploy)):
            steps = steps_of(wf, job)
            start = only_index(steps, started, "start of the deploy")
            self.assertTrue(all(i < start for i in recheck_indexes(wf, job)), job)

    def test_smoke_rollback_and_trust_conditions_do_not_reference_the_recheck(self):
        ids = [st["id"] for _, _, st in self.rechecks() if "id" in st]
        for wf, job, started in ((CENTRAL, "apply", is_execute), (CONSOLE, "deploy", is_prebuilt_deploy)):
            steps = steps_of(wf, job)
            for st in steps[only_index(steps, started, "start of the deploy") + 1:]:
                cond = str(st.get("if", ""))
                self.assertNotIn(FLAG, cond)
                for i in ids:
                    self.assertNotIn(f"steps.{i}.", cond, st.get("name"))


class StoppedRunIsNotABase(unittest.TestCase):
    """A run stopped by the re-check must not move the base of the next gate: the older successful deploy stays the base."""

    def base(self, stem, deploy_job, newer_jobs, noop_job=None):
        for newer_conclusion in ("failure", "success"):  # judged by the jobs too, not only by the run conclusion
            runs = [{"id": 2, "conclusion": newer_conclusion, "display_title": f"{stem} {OTHER}"},
                    {"id": 1, "conclusion": "success", "display_title": f"{stem} {OLD}"}]
            jobs = {2: [{"name": n, "conclusion": c} for n, c in newer_jobs.items()],
                    1: [{"name": deploy_job, "conclusion": "success"}]}
            got = dg.find_base(runs, lambda i: jobs[i], deploy_job, stem, noop_job=noop_job)
            self.assertEqual(got, OLD, (stem, newer_jobs, newer_conclusion))

    def test_central_plan_stopped(self):
        self.base("deploy-central", "apply", {"gate": "success", "plan": "failure", "apply": "skipped"}, noop_job="plan")

    def test_central_apply_stopped(self):
        self.base("deploy-central", "apply", {"gate": "success", "plan": "success", "apply": "failure"}, noop_job="plan")

    def test_console_deploy_stopped(self):
        self.base("deploy-console", "deploy", {"gate": "success", "deploy": "failure"})


class GateFailureStopsTheRun(unittest.TestCase):
    """#459: the gate's exit code now matters. Nothing may turn a failed gate green or run a later job after it."""

    def test_gate_job_cannot_swallow_the_exit_code(self):
        for wf in (CENTRAL, CONSOLE):
            gate = wf["jobs"]["gate"]
            self.assertNotIn("continue-on-error", gate)
            self.assertNotIn("defaults", gate)
            self.assertNotIn("defaults", wf)
            for st in gate["steps"]:
                self.assertNotIn("continue-on-error", st, st.get("name"))
                self.assertNotIn("shell", st, st.get("name"))
            # the script is the whole command: nothing like `|| true` after its last quoted argument
            runs = [st["run"] for st in gate["steps"] if "deploy_gate.py" in st.get("run", "")]
            self.assertEqual(len(runs), 1)
            self.assertRegex(runs[0].rstrip("\n"), r"\Apython3 -I \.github/scripts/deploy_gate\.py [\w.-]+ \w+ '[^'\n]*'( \w+)?\Z")

    def test_every_later_job_needs_the_gate_and_has_no_status_function(self):
        for wf in (CENTRAL, CONSOLE):
            jobs = wf["jobs"]

            def needs(name):
                direct = jobs[name].get("needs") or []
                direct = [direct] if isinstance(direct, str) else direct
                return set(direct).union(*(needs(n) for n in direct))

            for name, job in jobs.items():
                if name == "gate":
                    continue
                self.assertIn("gate", needs(name), name)
                self.assertNotRegex(str(job.get("if", "")), r"(always|failure|cancelled)\s*\(", name)


# ---- ci concurrency ----

TOKEN = re.compile(r"\s*(?:(?P<str>'(?:[^']|'')*')|(?P<num>\d+(?:\.\d+)?)|(?P<op>\|\||&&|==|!=|<=|>=|[<>!(),])"
                   r"|(?P<name>[A-Za-z_][\w\-]*(?:\.[A-Za-z_][\w\-]*)*))")


def truthy(v):
    return v not in (None, False, 0, "")


def to_text(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v)


def to_number(v):
    if v is None or v == "":
        return 0.0
    try:
        return float(v)
    except (TypeError, ValueError):
        return float("nan")


def compare(op, a, b):
    if isinstance(a, str) and isinstance(b, str):
        a, b = a.lower(), b.lower()
    elif type(a) is not type(b) or a is None:
        a, b = to_number(a), to_number(b)
    return {"==": a == b, "!=": a != b, "<": a < b, "<=": a <= b, ">": a > b, ">=": a >= b}[op]


FUNCTIONS = {
    "format": lambda f, *a: re.sub(r"\{(\d+)\}", lambda m: to_text(a[int(m.group(1))]), to_text(f)),
    "startswith": lambda a, b: to_text(a).lower().startswith(to_text(b).lower()),
    "endswith": lambda a, b: to_text(a).lower().endswith(to_text(b).lower()),
    "contains": lambda a, b: to_text(b).lower() in to_text(a).lower(),
}


def evaluate(expr, context):
    """The subset of GitHub Actions expressions a concurrency group uses; anything else raises."""
    tokens, pos = [], 0
    expr = expr.strip()
    while pos < len(expr):
        m = TOKEN.match(expr, pos)
        if not m:
            raise ValueError(f"cannot read expression at: {expr[pos:]!r}")
        tokens.append((m.lastgroup, m.group(m.lastgroup)))
        pos = m.end()
    tokens.append(("end", ""))
    i = 0

    def take(op=None):
        nonlocal i
        t = tokens[i]
        if op is not None and t != ("op", op):
            raise ValueError(f"expected {op!r}, got {t[1]!r} in {expr!r}")
        i += 1
        return t

    def binary(ops, operand, combine):
        v = operand()
        while tokens[i][0] == "op" and tokens[i][1] in ops:
            op = take()[1]
            v = combine(op, v, operand())
        return v

    def either():
        return binary({"||"}, both, lambda _, a, b: a if truthy(a) else b)

    def both():
        return binary({"&&"}, comparison, lambda _, a, b: b if truthy(a) else a)

    def comparison():
        return binary({"==", "!=", "<", "<=", ">", ">="}, unary, compare)

    def unary():
        if tokens[i] == ("op", "!"):
            take()
            return not truthy(unary())
        kind, text = take()
        if kind == "str":
            return text[1:-1].replace("''", "'")
        if kind == "num":
            return float(text)
        if (kind, text) == ("op", "("):
            v = either()
            take(")")
            return v
        if kind != "name":
            raise ValueError(f"unexpected {text!r} in {expr!r}")
        if tokens[i] == ("op", "("):
            take()
            args = []
            while tokens[i] != ("op", ")"):
                args.append(either())
                if tokens[i] == ("op", ","):
                    take()
            take(")")
            return FUNCTIONS[text.lower()](*args)
        if text in ("true", "false", "null"):
            return {"true": True, "false": False, "null": None}[text]
        v = context
        for part in text.split("."):
            v = v.get(part) if isinstance(v, dict) else None
        return v

    value = either()
    if tokens[i][0] != "end":
        raise ValueError(f"trailing text in {expr!r}")
    return value


def render(template, context):
    return re.sub(r"\$\{\{(.*?)\}\}", lambda m: to_text(evaluate(m.group(1), context)), str(template))


def github(event_name="push", run_id=100, attempt=1, sha=TIP, ref="refs/heads/main", pr=None, head_ref=""):
    event = {"pull_request": {"number": pr}} if pr is not None else {}
    return {"github": {"workflow": "ci", "event_name": event_name, "ref": ref, "ref_name": ref.split("/", 2)[-1],
                       "run_id": str(run_id), "run_attempt": str(attempt), "run_number": str(run_id), "sha": sha,
                       "head_ref": head_ref, "base_ref": "main" if pr is not None else "", "event": event}}


def pull(pr, **kw):
    return github("pull_request", ref=f"refs/pull/{pr}/merge", pr=pr, **{"head_ref": "feature", **kw})


CI = load("ci.yml")


def group(context):
    return render(CI["concurrency"]["group"], context)


class CiConcurrency(unittest.TestCase):
    def test_retry_of_a_main_push_is_not_in_the_group_of_a_first_attempt(self):
        for attempt in (2, 3, 10):
            retry = group(github(run_id=100, attempt=attempt, sha=OLD))
            for first in (github(run_id=100, sha=OLD), github(run_id=200, sha=TIP), github(run_id=200, sha=OLD)):
                self.assertNotEqual(retry, group(first), attempt)

    def test_retries_of_different_runs_are_in_different_groups(self):
        for a, b in ((2, 2), (2, 3)):
            self.assertNotEqual(group(github(run_id=100, attempt=a)), group(github(run_id=200, attempt=b)), (a, b))

    def test_retry_of_a_manual_run_on_main_is_not_in_the_group_of_a_first_push(self):
        for attempt in (2, 5):
            retry = group(github("workflow_dispatch", run_id=300, attempt=attempt, sha=OLD))
            for first in (github(run_id=300, sha=OLD), github(run_id=200, sha=TIP)):
                self.assertNotEqual(retry, group(first), attempt)

    def test_first_attempts_of_main_pushes_share_a_group_and_cancel(self):
        a, b = github(run_id=100, sha=OLD), github(run_id=200, sha=TIP)
        self.assertEqual(group(a), group(b))
        for ctx in (a, b):
            self.assertEqual(render(CI["concurrency"]["cancel-in-progress"], ctx).lower(), "true")

    def test_pull_request_group_depends_on_the_number_only(self):
        same = {group(pull(7, run_id=run_id, attempt=attempt, sha=sha))
                for run_id, attempt, sha in ((100, 1, OLD), (200, 1, TIP), (100, 2, OLD), (300, 5, OTHER))}
        self.assertEqual(len(same), 1, same)
        for attempt in (1, 2):
            self.assertNotEqual(group(pull(7, attempt=attempt)), group(pull(8, attempt=attempt)), attempt)


# ---- person's runbook ----

class GoLiveRunbook(unittest.TestCase):
    def test_stage_4_table_has_a_row_for_a_stopped_deploy(self):
        text = (ROOT / "docs" / "GO-LIVE.md").read_text(encoding="utf-8")
        heading = "### 막혔을 때 (4단계)\n"
        self.assertIn(heading, text)
        section = re.split(r"(?m)^#{1,3} ", text.split(heading, 1)[1])[0]
        rows = [x for x in section.splitlines() if x.startswith("|")]
        needles = ("deploy stopped:", "deploy-central", "deploy-console", "Run workflow")
        self.assertTrue([r for r in rows if all(n in r for n in needles)], f"no table row with all of {needles}")


if __name__ == "__main__":
    unittest.main()
