"""Tests for .github/scripts/deploy_gate.py (gate of deploy-central / deploy-console: range since the last deploy)."""
import contextlib
import importlib.util
import io
import os
import subprocess
import tempfile
import unittest
from types import SimpleNamespace
from pathlib import Path
from unittest import mock

SCRIPT = Path(__file__).resolve().parents[2] / ".github" / "scripts" / "deploy_gate.py"
spec = importlib.util.spec_from_file_location("deploy_gate", SCRIPT)
dg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dg)

CENTRAL = r"^(infra/aws/|services/|packages/(core|api|store-sql)/|package[^/]*\.json$)"
A, B = "a" * 40, "b" * 40
# #459: the gate reads the main tip up to 4 times, waiting these seconds in between.
WAITS = [5, 10, 15]
FAILED = "::error::deploy gate failed:"
# A real process that runs the script as __main__ with time.sleep doing nothing: no 30 s wait and no switch in the script.
NO_SLEEP = ("import runpy, sys, time; time.sleep = lambda s: None; sys.argv = sys.argv[1:]; "
            "runpy.run_path(sys.argv[0], run_name='__main__')")


def fake_gh(body):
    """Directory holding an executable `gh` (shell `body`); $d is that directory, every call is appended to $d/calls."""
    d = Path(tempfile.mkdtemp())
    gh = d / "gh"
    gh.write_text('#!/bin/sh\nd=$(dirname "$0")\nprintf \'%s\\n\' "$*" >> "$d/calls"\n' + body + "\n")
    gh.chmod(0o755)
    return d


def gh_calls(d):
    f = d / "calls"
    return f.read_text().splitlines() if f.exists() else []


def tip_body(sha):
    return 'echo \'{"object": {"sha": "%s"}}\'' % sha


def git(cwd, *args):
    return subprocess.run(["git", "-C", str(cwd), "-c", "user.name=t", "-c", "user.email=t@example.invalid",
                           "-c", "commit.gpgsign=false", *args], capture_output=True, text=True, check=True).stdout.strip()


class Repo:
    """A real git repo; commit(files) returns the sha."""
    def __init__(self):
        self.dir = Path(tempfile.mkdtemp())
        git(self.dir, "init", "-q", "-b", "main")

    def commit(self, *files):
        for f in files:
            p = self.dir / f
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(p.read_text() + "x" if p.exists() else "x")
        git(self.dir, "add", "-A")
        git(self.dir, "commit", "-q", "-m", "c", "--allow-empty")
        return git(self.dir, "rev-parse", "HEAD")

    def judge(self, base, head):
        old = os.getcwd()
        os.chdir(self.dir)
        try:
            return dg.decide(base, head, dg.git_is_ancestor, dg.git_changed_files, CENTRAL)
        finally:
            os.chdir(old)


class Decide(unittest.TestCase):
    def setUp(self):
        self.r = Repo()
        self.base = self.r.commit("README.md")

    def test_no_base_deploys(self):
        self.assertTrue(self.r.judge(None, self.base)[0])

    def test_base_not_an_ancestor_deploys(self):
        git(self.r.dir, "checkout", "-q", "-b", "side")
        side = self.r.commit("docs/side.md")
        git(self.r.dir, "checkout", "-q", "main")
        head = self.r.commit("docs/a.md")
        deploy, why = self.r.judge(side, head)  # no central path in the diff, still deploys
        self.assertTrue(deploy)
        self.assertIn("not an ancestor", why)

    def test_unknown_base_deploys(self):
        self.assertTrue(self.r.judge("f" * 40, self.base)[0])

    def test_central_path_in_range_deploys(self):
        head = self.r.commit("services/ingest/a.ts")
        self.assertTrue(self.r.judge(self.base, head)[0])

    def test_no_change_in_range_skips(self):
        self.r.commit("docs/a.md")
        head = self.r.commit("apps/console/page.tsx")
        self.assertFalse(self.r.judge(self.base, head)[0])

    def test_same_commit_skips(self):
        self.assertFalse(self.r.judge(self.base, self.base)[0])

    def test_change_in_an_earlier_commit_of_the_range_deploys(self):
        # the 11/25 bug: the cancelled commit touched services/, the last commit only the console
        self.r.commit("services/ingest/a.ts")
        head = self.r.commit("apps/console/page.tsx")
        self.assertTrue(self.r.judge(self.base, head)[0])
        # judging only the last commit (HEAD^..HEAD) would have skipped
        self.assertFalse(self.r.judge(git(self.r.dir, "rev-parse", "HEAD^"), head)[0])

    def test_git_diff_failure_deploys(self):
        deploy, why = dg.decide(A, B, lambda a, b: True, lambda a, b: None, CENTRAL)
        self.assertTrue(deploy)
        self.assertIn("fail-safe", why)

    # ---- #456: head older than the last deployed commit; ancestry unknown vs diverged ----
    def test_old_head_is_not_deployed(self):
        a = self.r.commit("services/a.ts")
        b = self.r.commit("services/b.ts")
        deploy, why = self.r.judge(b, a)  # last deployed = b, candidate head = a (an ancestor of b)
        self.assertFalse(deploy)
        self.assertRegex(why.lower(), r"older|ancestor")
        self.assertIn(a[:12], why)

    def test_unknown_base_cannot_tell_deploys_with_exit_code(self):
        deploy, why = self.r.judge("f" * 40, self.base)  # not in the repo: merge-base exits 128
        self.assertTrue(deploy)
        self.assertIn("cannot tell", why.lower())
        self.assertIn("128", why)

    def test_is_ancestor_none_in_any_direction_deploys(self):
        for name, fn in (("always", lambda x, y: None),
                         ("base->head", lambda x, y: None if (x, y) == (A, B) else False),
                         ("head->base", lambda x, y: None if (x, y) == (B, A) else False)):
            deploy, why = dg.decide(A, B, fn, lambda a, b: ["README.md"], CENTRAL)
            self.assertTrue(deploy, name)

    def test_diverged_deploys_and_is_told_apart_from_cannot_tell(self):
        git(self.r.dir, "checkout", "-q", "-b", "side")
        side = self.r.commit("docs/side.md")
        git(self.r.dir, "checkout", "-q", "main")
        head = self.r.commit("docs/a.md")
        deploy, why = self.r.judge(side, head)
        self.assertTrue(deploy)
        self.assertIn("not an ancestor", why)
        self.assertIn("diverged", why)
        self.assertNotIn("cannot tell", why.lower())

    def test_forward_path_judgement_unchanged(self):
        self.assertTrue(dg.decide(A, B, lambda x, y: (x, y) == (A, B), lambda a, b: ["services/x.ts"], CENTRAL)[0])
        self.assertFalse(dg.decide(A, B, lambda x, y: (x, y) == (A, B), lambda a, b: ["docs/x.md"], CENTRAL)[0])


class GitIsAncestor(unittest.TestCase):
    def test_true_false_none_against_real_git(self):
        r = Repo()
        a = r.commit("a.md")
        b = r.commit("b.md")
        git(r.dir, "checkout", "-q", "-b", "side", a)
        side = r.commit("s.md")
        old = os.getcwd()
        os.chdir(r.dir)
        try:
            self.assertIs(dg.git_is_ancestor(a, b), True)
            self.assertIs(dg.git_is_ancestor(b, a), False)
            self.assertIs(dg.git_is_ancestor(side, b), False)
            self.assertIsNone(dg.git_is_ancestor("f" * 40, b))
            self.assertIsNone(dg.git_is_ancestor(a, "f" * 40))
        finally:
            os.chdir(old)

    def test_other_return_code_is_none(self):
        saved = dg._git
        dg._git = lambda *a: SimpleNamespace(returncode=2, stdout="", stderr="boom")
        try:
            self.assertIsNone(dg.git_is_ancestor(A, B))
        finally:
            dg._git = saved


class MainTip(unittest.TestCase):
    def test_reads_the_main_ref_once(self):
        calls = []
        saved = dg.gh_json
        dg.gh_json = lambda path: (calls.append(path), {"object": {"sha": A}})[1]
        try:
            self.assertEqual(dg.main_tip("o/r"), A)
        finally:
            dg.gh_json = saved
        self.assertEqual(calls, ["repos/o/r/git/ref/heads/main"])


class FindBase(unittest.TestCase):
    STEM = "deploy-central"

    def run_(self, sha, conclusion="success", title=None):
        return {"id": int(sha[0]) * 1000, "conclusion": conclusion, "display_title": title or f"deploy-central {sha}"}

    def find(self, runs, jobs, deploy_job="apply", **kw):
        return dg.find_base(runs, lambda i: jobs[i], deploy_job, self.STEM, **kw)

    def test_newest_run_whose_deploy_job_succeeded(self):
        r1, r2, r3 = self.run_("1" * 40), self.run_("2" * 40), self.run_("3" * 40)
        jobs = {r1["id"]: [{"name": "apply", "conclusion": "success"}],
                r2["id"]: [{"name": "gate", "conclusion": "success"}, {"name": "apply", "conclusion": "skipped"}],
                r3["id"]: [{"name": "gate", "conclusion": "success"}, {"name": "build", "conclusion": "skipped"}]}
        # r3 (gate only) and r2 (apply skipped) are not bases
        self.assertEqual(self.find([r3, r2, r1], jobs), "1" * 40)

    def test_empty_change_set_run_is_a_base_when_noop_job_given(self):
        # plan success + apply skipped = empty change set = the stack equals that commit
        r = self.run_("2" * 40)
        jobs = {r["id"]: [{"name": "gate", "conclusion": "success"}, {"name": "plan", "conclusion": "success"},
                          {"name": "apply", "conclusion": "skipped"}]}
        self.assertEqual(self.find([r], jobs, noop_job="plan"), "2" * 40)
        self.assertIsNone(self.find([r], jobs))  # console: no such case

    def test_failed_or_skipped_plan_is_never_a_base(self):
        for plan in ("failure", "cancelled", "skipped"):
            r = self.run_("2" * 40)
            jobs = {r["id"]: [{"name": "plan", "conclusion": plan}, {"name": "apply", "conclusion": "skipped"}]}
            self.assertIsNone(self.find([r], jobs, noop_job="plan"), plan)

    def test_failed_apply_after_good_plan_is_not_a_base(self):
        r = self.run_("2" * 40)
        for apply in ("failure", "cancelled"):
            jobs = {r["id"]: [{"name": "plan", "conclusion": "success"}, {"name": "apply", "conclusion": apply}]}
            self.assertIsNone(self.find([r], jobs, noop_job="plan"), apply)

    def test_deploy_job_name_must_match(self):
        r = self.run_("1" * 40)
        self.assertIsNone(self.find([r], {r["id"]: [{"name": "deploy", "conclusion": "success"}]}))

    def test_current_run_and_untitled_runs_are_ignored(self):
        cur, old = self.run_("1" * 40), {"id": 7, "conclusion": "success", "display_title": "Merge pull request #1"}
        ok = {cur["id"]: [{"name": "apply", "conclusion": "success"}], 7: [{"name": "apply", "conclusion": "success"}]}
        self.assertIsNone(self.find([cur, old], ok, current_run_id=cur["id"]))

    def test_title_ending_in_hex_is_not_a_base(self):
        # an old commit message (display_title before run-name existed) that happens to end in 40 hex characters
        ok = lambda r: {r["id"]: [{"name": "apply", "conclusion": "success"}]}
        for title in (f"Revert {A}", f"deploy-central {A} extra", f" deploy-central {A}", f"deploy-console {A}",
                      f"x deploy-central {A}", f"deploy-central {A.upper()}"):
            r = self.run_("1" * 40, title=title)
            self.assertIsNone(self.find([r], ok(r)), title)

    def test_no_runs_no_base(self):
        self.assertIsNone(self.find([], {}))

    def test_sha_from_title(self):
        self.assertEqual(dg.sha_from_title(f"deploy-console {A}", "deploy-console"), A)
        self.assertIsNone(dg.sha_from_title(f"deploy-console {A}", "deploy-central"))
        self.assertIsNone(dg.sha_from_title("deploy-console abc", "deploy-console"))
        self.assertIsNone(dg.sha_from_title(None, "deploy-console"))


class MainWithMockedApi(unittest.TestCase):
    """main() end to end with gh_json and the git helpers replaced: the API queries and the decision wiring."""

    def run_main(self, argv, runs, jobs, ancestor=True, files=("README.md",), event="workflow_run", tip=B, head=B):
        """tip: the mocked main tip (a sha, an Exception instance to raise, or a list of those, one per call).
        main_tip calls are counted apart from self.calls. Sets self.code (exit code), self.sleeps, self.summary, self.stdout."""
        self.calls = []
        self.tip_calls = 0
        self.stdout = ""

        def fake_gh(path):
            self.calls.append(path)
            if "/jobs" in path:
                return {"jobs": jobs[int(path.split("/runs/")[1].split("/")[0])]}
            if isinstance(runs, Exception):
                raise runs
            return {"workflow_runs": runs}

        def fake_tip(repo):
            self.tip_calls += 1
            # past the end of a list: fail the test (BaseException is not caught by the script)
            if isinstance(tip, list) and self.tip_calls > len(tip):
                raise KeyboardInterrupt("main tip asked more often than expected")
            value = tip[self.tip_calls - 1] if isinstance(tip, list) else tip
            if isinstance(value, Exception):
                raise value
            return value

        # a plain value describes base->head; head->base is then False (forward history) unless the value is None/False
        anc = ancestor if callable(ancestor) else (lambda x, y: ancestor if y == head else (False if ancestor else ancestor))
        saved = (dg.gh_json, dg.git_is_ancestor, dg.git_changed_files, dg.main_tip)
        dg.gh_json = fake_gh
        dg.git_is_ancestor = anc
        dg.git_changed_files = lambda b, h: list(files)
        dg.main_tip = fake_tip
        d = Path(tempfile.mkdtemp())
        buf = io.StringIO()
        try:
            with contextlib.redirect_stdout(buf), mock.patch("time.sleep") as sleep:
                self.code = dg.main(argv, {"EVENT": event, "HEAD_SHA": head, "GITHUB_REPOSITORY": "o/r", "GITHUB_RUN_ID": "99",
                                           "GITHUB_OUTPUT": str(d / "out"), "GITHUB_STEP_SUMMARY": str(d / "summary")}) or 0
            self.sleeps = [c.args[0] for c in sleep.call_args_list]
        finally:
            dg.gh_json, dg.git_is_ancestor, dg.git_changed_files, dg.main_tip = saved
        self.stdout = buf.getvalue()
        self.summary = (d / "summary").read_text() if (d / "summary").exists() else ""
        return (d / "out").read_text()

    def commands(self):
        """Lines of stdout that the runner would read as workflow commands."""
        return [x for x in self.stdout.splitlines() if x.startswith("::")]

    def test_query_filters_and_skip(self):
        run = {"id": 5, "conclusion": "success", "display_title": f"deploy-central {A}"}
        out = self.run_main(["deploy-central.yml", "apply", CENTRAL, "plan"], [run],
                            {5: [{"name": "apply", "conclusion": "success"}]})
        self.assertEqual(out, "deploy=false\n")
        q = self.calls[0]
        self.assertTrue(q.startswith("repos/o/r/actions/workflows/deploy-central.yml/runs?"), q)
        self.assertIn("branch=main", q)
        self.assertIn("status=success", q)
        self.assertEqual(self.calls[1], "repos/o/r/actions/runs/5/jobs?per_page=100")

    def test_changed_path_deploys(self):
        run = {"id": 5, "conclusion": "success", "display_title": f"deploy-central {A}"}
        out = self.run_main(["deploy-central.yml", "apply", CENTRAL], [run],
                            {5: [{"name": "apply", "conclusion": "success"}]}, files=["services/a.ts"])
        self.assertEqual(out, "deploy=true\n")

    def test_no_base_deploys_and_empty_changeset_run_counts_as_base(self):
        run = {"id": 5, "conclusion": "success", "display_title": f"deploy-central {A}"}
        noop = {5: [{"name": "plan", "conclusion": "success"}, {"name": "apply", "conclusion": "skipped"}]}
        self.assertEqual(self.run_main(["deploy-central.yml", "apply", CENTRAL], [run], noop), "deploy=true\n")
        self.assertEqual(self.run_main(["deploy-central.yml", "apply", CENTRAL, "plan"], [run], noop), "deploy=false\n")

    def test_own_run_is_excluded_and_base_not_ancestor_deploys(self):
        own = {"id": 99, "conclusion": "success", "display_title": f"deploy-central {A}"}
        jobs = {99: [{"name": "apply", "conclusion": "success"}]}
        self.assertEqual(self.run_main(["deploy-central.yml", "apply", CENTRAL], [own], jobs), "deploy=true\n")
        run = dict(own, id=5)
        self.assertEqual(self.run_main(["deploy-central.yml", "apply", CENTRAL], [run], {5: jobs[99]}, ancestor=False),
                         "deploy=true\n")


    # ---- #456: only the current main tip may be deployed ----
    ARGV = ["deploy-central.yml", "apply", CENTRAL]

    def ok_run(self, sha=A, rid=5):
        return {"id": rid, "conclusion": "success", "display_title": f"deploy-central {sha}"}

    def test_head_not_main_tip_skips_without_api_queries(self):
        out = self.run_main(self.ARGV, [self.ok_run()], {5: [{"name": "apply", "conclusion": "success"}]},
                            files=["services/a.ts"], tip=A, head=B)
        self.assertEqual(out, "deploy=false\n")
        self.assertIn("::warning::", self.stdout)
        self.assertIn("not the current main tip", self.stdout)
        self.assertEqual(self.calls, [])
        # #459: a moved main is a normal skip: green, asked once, no waiting, no error
        self.assertEqual((self.code, self.tip_calls, self.sleeps), (0, 1, []))
        self.assertNotIn("::error::", self.stdout)
        self.assertIn("not the current main tip", self.summary)  # GO-LIVE tells people to read it there

    def test_rerun_of_an_old_run_does_not_redeploy(self):
        # earlier deploy-central <A> succeeded; Re-run of the run for head B while main is at A
        out = self.run_main(self.ARGV, [self.ok_run(A)], {5: [{"name": "apply", "conclusion": "success"}]},
                            files=["services/a.ts"], tip=A, head=B)
        self.assertEqual(out, "deploy=false\n")

    def test_main_tip_check_failure_is_fail_closed(self):
        run = self.ok_run()
        jobs = {5: [{"name": "apply", "conclusion": "success"}]}
        for bad in (RuntimeError("api down"), KeyError("object"), "not-a-sha", "", "A" * 40, "a" * 39, None):
            out = self.run_main(self.ARGV, [run], jobs, ancestor=False, files=["services/a.ts"], tip=bad)
            self.assertEqual(out, "deploy=false\n", repr(bad))
            # [기존 기대 변경] #459 사용자 결정: 확인 실패는 초록+::warning::이 아니라 재시도 뒤 종료 1+::error::이다.
            self.assertEqual(self.code, 1, repr(bad))
            self.assertEqual(len(self.commands()), 1, self.stdout)
            self.assertTrue(self.commands()[0].startswith(FAILED), self.stdout)
            self.assertEqual((self.tip_calls, self.sleeps), (4, WAITS), repr(bad))
            self.assertEqual(self.calls, [], repr(bad))

    def test_tip_equals_head_ancestor_unknown_deploys(self):
        out = self.run_main(self.ARGV, [self.ok_run()], {5: [{"name": "apply", "conclusion": "success"}]},
                            ancestor=None, tip=B, head=B)
        self.assertEqual(out, "deploy=true\n")

    def test_tip_equals_head_forward_follows_paths(self):
        jobs = {5: [{"name": "apply", "conclusion": "success"}]}
        self.assertEqual(self.run_main(self.ARGV, [self.ok_run()], jobs, ancestor=True, files=["services/a.ts"]), "deploy=true\n")
        self.assertEqual(self.run_main(self.ARGV, [self.ok_run()], jobs, ancestor=True, files=["docs/a.md"]), "deploy=false\n")

    def test_main_rewound_to_an_ancestor_of_the_base_skips(self):
        # tip == head == B, but the last deployed commit A is ahead of B (B is an ancestor of A)
        out = self.run_main(self.ARGV, [self.ok_run(A)], {5: [{"name": "apply", "conclusion": "success"}]},
                            ancestor=lambda x, y: (x, y) == (B, A), files=["services/a.ts"], tip=B, head=B)
        self.assertEqual(out, "deploy=false\n")

    def test_same_commit_as_base_skips(self):
        out = self.run_main(self.ARGV, [self.ok_run(B)], {5: [{"name": "apply", "conclusion": "success"}]},
                            ancestor=True, files=[], tip=B, head=B)
        self.assertEqual(out, "deploy=false\n")

    def test_failure_after_tip_check_still_deploys_fail_safe(self):
        out = self.run_main(self.ARGV, RuntimeError("runs api down"), {}, tip=B, head=B)
        self.assertEqual(out, "deploy=true\n")
        self.assertIn("fail-safe", self.stdout)
        self.assertEqual((self.code, self.tip_calls, self.sleeps), (0, 1, []))
        # a multi-line API error stays one line here too: it must not become a workflow command
        out = self.run_main(self.ARGV, RuntimeError("boom\n::error::injected"), {}, tip=B, head=B)
        self.assertEqual((out, self.code, self.commands()), ("deploy=true\n", 0, []), self.stdout)
        self.assertEqual(len(self.summary.splitlines()), 1, self.summary)

    def test_workflow_dispatch_never_asks_for_the_tip(self):
        out = self.run_main(self.ARGV, [], {}, event="workflow_dispatch", tip=RuntimeError("must not be called"))
        self.assertEqual(out, "deploy=true\n")
        self.assertEqual((self.code, self.tip_calls, self.sleeps), (0, 0, []))

    # ---- #459: retry the main tip read, then fail the run ----
    def test_transient_failure_then_success_judges_normally(self):
        jobs = {5: [{"name": "apply", "conclusion": "success"}]}
        for failures in (1, 2, 3):
            for bad in (RuntimeError("HTTP 502"), "not-a-sha", None):
                for files, want in ((["services/a.ts"], "deploy=true\n"), (["docs/a.md"], "deploy=false\n")):
                    what = (failures, bad, files)
                    out = self.run_main(self.ARGV, [self.ok_run()], jobs, files=files, tip=[bad] * failures + [B])
                    self.assertEqual((out, self.code), (want, 0), what)
                    self.assertEqual((self.tip_calls, self.sleeps), (failures + 1, WAITS[:failures]), what)
                    self.assertNotIn("::error::", self.stdout, what)
                    self.assertEqual(self.stdout.count("trying again in"), failures, what)

    def test_transient_failure_then_moved_main_is_a_green_skip(self):
        out = self.run_main(self.ARGV, [], {}, tip=[RuntimeError("HTTP 502"), A])
        self.assertEqual((out, self.code, self.tip_calls, self.sleeps), ("deploy=false\n", 0, 2, [5]))
        self.assertEqual(len(self.commands()), 1, self.stdout)
        self.assertTrue(self.commands()[0].startswith("::warning::"), self.stdout)
        self.assertIn("not the current main tip", self.stdout)

    def test_four_failures_stop_after_the_fourth_try(self):
        # a 5th answer would be good: it must not be asked for
        out = self.run_main(self.ARGV, [], {}, tip=[RuntimeError("HTTP 502")] * 4 + [B])
        self.assertEqual((out, self.code, self.tip_calls, self.sleeps), ("deploy=false\n", 1, 4, WAITS))

    def test_failure_line_says_what_happened_and_what_to_do(self):
        self.run_main(self.ARGV, [], {}, tip=RuntimeError("HTTP 502"))
        self.assertEqual(len(self.commands()), 1, self.stdout)
        line = self.commands()[0]
        self.assertTrue(line.startswith(FAILED), line)
        for part in ("cannot confirm the main tip", "4 tries", "HTTP 502", "Nothing was deployed", "ci ", "green",
                     "Run workflow", "Do not re-run"):
            self.assertIn(part, line)
        self.assertNotIn("deploy stopped", self.stdout)  # that is the re-check's text (other GO-LIVE row)
        self.assertEqual(self.summary, line.removeprefix("::error::") + "\n")

    def test_failure_line_names_the_workflow_that_failed(self):
        for name, job in (("deploy-central", "apply"), ("deploy-console", "deploy")):
            self.run_main([f"{name}.yml", job, CENTRAL], [], {}, tip=RuntimeError("HTTP 502"))
            self.assertIn(f"Actions -> {name} -> Run workflow (Branch main)", self.commands()[0])

    def test_bad_head_sha_fails_at_once(self):
        for head in ("", "a" * 39, "a" * 41, "A" * 40, "g" * 40, "main", B + "\n"):
            out = self.run_main(self.ARGV, [], {}, head=head, tip=B)
            self.assertEqual((out, self.code, self.tip_calls, self.sleeps), ("deploy=false\n", 1, 0, []), repr(head))
            self.assertEqual(len(self.commands()), 1, self.stdout)
            line = self.commands()[0]
            self.assertTrue(line.startswith(FAILED), line)
            self.assertIn("HEAD_SHA is not a commit sha", line)
            self.assertNotIn("tries", line)
            self.assertIn("Nothing was deployed", self.summary)


class GhTimeout(unittest.TestCase):
    """#459: a `gh` that hangs must end as an API error, or the retries never run. Real gh_json, fake `gh` on PATH.
    The limit is 1.5 s here: far above the few ms a fake `gh` that answers needs, also on a busy runner."""

    def run_hanging(self, body, argv=("deploy-central.yml", "apply", CENTRAL)):
        d = fake_gh(body)
        out = Path(tempfile.mkdtemp()) / "out"
        env = {"PATH": str(d) + os.pathsep + os.environ["PATH"], "EVENT": "workflow_run", "HEAD_SHA": A,
               "GITHUB_REPOSITORY": "o/r", "GITHUB_OUTPUT": str(out)}
        buf = io.StringIO()
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(dg, "GH_TIMEOUT", 1.5, create=True), \
                mock.patch("time.sleep") as sleep, contextlib.redirect_stdout(buf):
            code = dg.main(list(argv), dict(os.environ)) or 0
        # subprocess itself may call time.sleep with tiny values while waiting for a child
        waits = [c.args[0] for c in sleep.call_args_list if c.args[0] >= 1]
        return code, buf.getvalue(), out.read_text(), waits, gh_calls(d)

    def test_each_gh_call_is_limited_to_30_seconds(self):
        done = SimpleNamespace(returncode=0, stdout="{}", stderr="")
        with mock.patch.object(dg.subprocess, "run", return_value=done) as run:
            dg.gh_json("x")
        self.assertEqual(run.call_args.kwargs.get("timeout"), 30)

    def test_hanging_tip_read_is_retried_then_fails(self):
        code, stdout, out, waits, calls = self.run_hanging("exec sleep 20")
        self.assertEqual((code, out, waits, len(calls)), (1, "deploy=false\n", WAITS, 4), stdout)
        self.assertIn(FAILED, stdout)
        self.assertIn("TimeoutExpired", stdout)

    def test_hang_after_the_tip_is_confirmed_deploys_fail_safe(self):
        body = 'case "$2" in */git/ref/heads/main) %s ;; *) exec sleep 20 ;; esac' % tip_body(A)
        code, stdout, out, waits, _ = self.run_hanging(body)
        self.assertEqual((code, out, waits), (0, "deploy=true\n", []), stdout)
        self.assertIn("TimeoutExpired", stdout)
        self.assertIn("fail-safe", stdout)


class FailedRunIsNotABase(unittest.TestCase):
    """#459: the run the gate failed does not become the base, so the next run still sees the missed change."""

    def test_next_run_judges_from_the_last_successful_deploy(self):
        r = Repo()
        base = r.commit("README.md")
        missed = r.commit("services/ingest/a.ts")  # its gate failed: nothing deployed
        head = r.commit("docs/a.md")
        runs = [{"id": 2, "conclusion": "failure", "display_title": f"deploy-central {missed}"},
                {"id": 1, "conclusion": "success", "display_title": f"deploy-central {base}"}]
        jobs = {1: [{"name": "apply", "conclusion": "success"}]}  # asking for run 2 is a KeyError
        found = dg.find_base(runs, lambda i: jobs[i], "apply", "deploy-central", noop_job="plan")
        self.assertEqual(found, base)
        self.assertTrue(r.judge(found, head)[0])
        self.assertFalse(r.judge(missed, head)[0])  # with the failed run as base the change would be lost


class Cli(unittest.TestCase):
    def run_cli(self, env, gh=None, no_sleep=False):
        out = Path(tempfile.mkdtemp()) / "out"
        path = os.environ["PATH"] if gh is None else str(gh) + os.pathsep + os.environ["PATH"]
        e = {"PATH": path, "GITHUB_OUTPUT": str(out), **env}
        runner = ["-c", NO_SLEEP] if no_sleep else []
        r = subprocess.run(["python3", "-I", *runner, str(SCRIPT), "deploy-central.yml", "apply", CENTRAL],
                           capture_output=True, text=True, env=e, cwd=tempfile.mkdtemp(), timeout=60)
        return r, out.read_text() if out.exists() else ""

    def test_manual_run_deploys(self):
        r, out = self.run_cli({"EVENT": "workflow_dispatch"})
        self.assertEqual((r.returncode, out), (0, "deploy=true\n"))

    ENV = {"EVENT": "workflow_run", "HEAD_SHA": A, "GITHUB_REPOSITORY": "o/r"}

    def test_unverifiable_main_tip_does_not_deploy(self):
        # the main tip cannot be read -> fail closed. Multi-line stderr must not add workflow commands.
        gh = fake_gh('printf \'boom\\n::error::injected\\n::set-output name=x::y\\n\' >&2\nexit 1')
        r, out = self.run_cli(self.ENV, gh=gh, no_sleep=True)
        # [기존 기대 변경] #459 사용자 결정: 확인 실패는 종료 0·::warning::이 아니라 종료 1·::error::이다.
        self.assertEqual((r.returncode, out), (1, "deploy=false\n"), r.stdout + r.stderr)
        commands = [x for x in r.stdout.splitlines() if x.startswith("::")]
        self.assertEqual(len(commands), 1, r.stdout)
        self.assertTrue(commands[0].startswith(FAILED), r.stdout)
        self.assertNotIn("::", r.stderr)  # the runner reads workflow commands on stderr too
        self.assertEqual(len(gh_calls(gh)), 4)

    def test_moved_main_exits_0(self):
        # the other side of the same process-level check: a moved main stays green
        r, out = self.run_cli(self.ENV, gh=fake_gh(tip_body(B)))
        self.assertEqual((r.returncode, out), (0, "deploy=false\n"), r.stdout + r.stderr)
        self.assertIn("::warning::", r.stdout)
        self.assertNotIn("::error::", r.stdout)

    def test_bad_head_sha_does_not_deploy(self):
        r, out = self.run_cli({"EVENT": "workflow_run", "HEAD_SHA": ""})
        # [기존 기대 변경] #459 사용자 결정(계획 3): 확인할 수 없는 HEAD_SHA도 초록이 아니라 종료 1이다.
        self.assertEqual((r.returncode, out), (1, "deploy=false\n"), r.stdout + r.stderr)


if __name__ == "__main__":
    unittest.main()
