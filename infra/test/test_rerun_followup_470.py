"""Re-run follow-up (issue #470): the other manual workflows refuse a re-run, and the runbooks say what to do instead.

Written from the acceptance criteria, before the implementation. Offline: the workflows are read as YAML, the `run` text of a
refusal step is executed by bash in an empty directory, and a re-run of rehearsal-e2e is simulated from its real `needs` and
`if` expressions. Expected values come from the criteria; "unchanged" values are the ones of main before #470.
Fixed by these tests:
  workflows  prod-db, dev-demo-data, rehearsal-resume-tick (every job) and the five test jobs of rehearsal-e2e start with
             `Refuse a re-run`. cleanup-aws, cleanup-db and summary of rehearsal-e2e do not.
  docs       GO-LIVE rows 481/483, stage 4 table and 4-8, SETUP-PROD-DB, SETUP-SUPABASE step 10, docs/qa/rehearsal-e2e.md.
Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import hashlib
import json
import re
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import test_rerun_guard as expressions  # the GitHub expression evaluator (#458)
from test_rerun_guard_db_bus import (NOT_A_FIRST_ATTEMPT, RE_RUNS, STATUS_FUNCTION, GuardCase, execute, load, squash,
                                     triggers)

ROOT = Path(__file__).resolve().parents[2]
STEP_NAME = "Refuse a re-run"

PROD, DEMO, RESUME, E2E = "prod-db", "dev-demo-data", "rehearsal-resume-tick", "rehearsal-e2e"
WF = {name: load(name) for name in (PROD, DEMO, RESUME, E2E)}
WHOLE = (PROD, DEMO, RESUME)  # every job refuses
TEST_JOBS = ("precheck-db", "aws-setup", "aws-hold", "db-read", "db-tick")
NO_REFUSAL = ("cleanup-aws", "cleanup-db", "summary")
REFUSING = [(n, j) for n in WHOLE for j in WF[n]["jobs"]] + [(E2E, j) for j in TEST_JOBS]

ALWAYS_MAIN = "${{ always() && github.ref == 'refs/heads/main' }}"
DB_TICK_IF = "${{ !cancelled() && github.ref == 'refs/heads/main' && needs.precheck-db.result == 'success' }}"
CLEANUP_DB_IF = ("${{ always() && github.ref == 'refs/heads/main' && needs.db-tick.result != 'skipped' && "
                 "!(needs.db-tick.result == 'success' && needs.db-tick.outputs.paused == 'false') }}")


class Refusal(GuardCase):
    def refusal(self, name, job):
        step = WF[name]["jobs"][job]["steps"][0]
        where = f"{name}/{job}"
        self.assertEqual(step.get("name"), STEP_NAME, f"{where}: the first step must refuse a re-run")
        self.assert_guard_shape(step, where)
        self.assertEqual(set(step["env"]), {"RUN_ATTEMPT"}, where)
        return step

    def output(self, step, attempt, extra=None):
        r, written = execute(step, attempt, extra)
        return r, r.stdout + r.stderr, written


class Placement(Refusal):
    def test_every_refusing_job_starts_with_the_refusal(self):
        # first step, so it is before checkout, every secret and every AWS credential step
        for name, job in REFUSING:
            with self.subTest(workflow=name, job=job):
                self.refusal(name, job)
                body = WF[name]["jobs"][job]
                # nothing may swallow the failure, and the step is there once
                self.assertNotIn("continue-on-error", body)
                self.assertNotIn("defaults", body)
                self.assertNotIn("defaults", WF[name])
                self.assertEqual([s.get("name") for s in body["steps"]].count(STEP_NAME), 1)

    def test_the_jobs_are_the_ones_of_main(self):
        self.assertEqual({n: set(WF[n]["jobs"]) for n in WHOLE},
                         {PROD: {"migrate"}, DEMO: {"demo-data"}, RESUME: {"resume"}})
        self.assertEqual(set(WF[E2E]["jobs"]), set(TEST_JOBS) | set(NO_REFUSAL))

    def test_cleanup_and_summary_do_not_refuse(self):
        for job in NO_REFUSAL:
            for step in WF[E2E]["jobs"][job]["steps"]:
                self.assertNotEqual(step.get("name"), STEP_NAME, job)
                self.assertNotIn("Re-run refused", step.get("run", ""), job)
        # so that this is not satisfied by having no refusal at all
        for job in TEST_JOBS:
            self.refusal(E2E, job)


class Behaviour(Refusal):
    def test_only_exactly_1_passes(self):
        for name, job in REFUSING:
            with self.subTest(workflow=name, job=job):
                step = self.refusal(name, job)
                r, text, _ = self.output(step, "1")
                self.assertEqual(r.returncode, 0, text)
                self.assertNotIn("::error::", text)
                for value in (*RE_RUNS, *NOT_A_FIRST_ATTEMPT):
                    with self.subTest(value=value):
                        self.assert_refused(step, value, msg=f"{name}/{job}")

    def refusal_line(self, name, job):
        step = self.refusal(name, job)
        r, text, _ = self.output(step, "2")
        self.assertEqual(r.returncode, 1, f"{name}/{job}: {text}")
        lines = text.splitlines()
        self.assertEqual(len(lines), 1, f"{name}/{job}: {lines}")
        self.assertTrue(lines[0].startswith("::error::"), lines[0])
        self.assertIn("Re-run refused", lines[0], f"{name}/{job}")
        self.assertIn("Run workflow", lines[0], f"{name}/{job}")
        return lines[0]

    def test_the_message_of_the_single_job_workflows(self):
        for name in WHOLE:
            for job in WF[name]["jobs"]:
                with self.subTest(workflow=name, job=job):
                    self.assertIn("Nothing was changed by this attempt", self.refusal_line(name, job))

    def test_the_message_of_the_rehearsal_jobs_speaks_for_the_job_only(self):
        for job in TEST_JOBS:
            with self.subTest(job=job):
                line = self.refusal_line(E2E, job)
                self.assertIn("This job changed nothing", line)
                self.assertRegex(line, r"(?i)clean[- ]?up")  # the cleanup jobs may run next
                self.assertNotIn("Nothing was changed by this attempt", line)

    def test_dev_demo_data_refuses_before_the_e_mail_step_and_shows_no_input(self):
        step = self.refusal(DEMO, "demo-data")
        names = [s.get("name") for s in WF[DEMO]["jobs"]["demo-data"]["steps"]]
        self.assertLess(names.index(STEP_NAME), names.index("Hide the e-mail in the log"))
        text = json.dumps(step)
        for forbidden in ("inputs", "github.event", "GITHUB_EVENT_PATH"):
            self.assertNotIn(forbidden, text)
        markers = {"ACTION": "marker-action-470", "CONFIRM": "marker-confirm-470", "LINK_EMAIL": "marker-470@example.test",
                   "DEMO_ACTION": "marker-demo-470", "INPUT_LINK_EMAIL": "marker-input-470@example.test"}
        event = Path(tempfile.mkdtemp()) / "event.json"
        event.write_text(json.dumps({"inputs": {"action": markers["ACTION"], "confirm": markers["CONFIRM"],
                                                "link_email": markers["LINK_EMAIL"]}}))
        for attempt in RE_RUNS:
            r, out, written = self.output(step, attempt, {**markers, "GITHUB_EVENT_PATH": str(event)})
            self.assertEqual(r.returncode, 1, out)
            for value in markers.values():
                self.assertNotIn(value, out + written)


class AfterTheRefusal(Refusal):
    def test_only_the_result_upload_of_the_rehearsal_test_jobs_runs_after_a_failure(self):
        for name, job in REFUSING:
            with self.subTest(workflow=name, job=job):
                self.refusal(name, job)
                found = [s for s in WF[name]["jobs"][job]["steps"] if STATUS_FUNCTION.search(str(s.get("if", "")))]
                if name != E2E:
                    self.assertEqual(found, [])
                    continue
                for step in found:
                    self.assertTrue(str(step.get("uses", "")).startswith("actions/upload-artifact@"), step)
                    self.assertEqual(step["with"].get("if-no-files-found"), "ignore")


# ---- concurrency ----

def group(name, attempt, run_id=100):
    context = expressions.github("workflow_dispatch", run_id=run_id)
    context["github"].update(workflow=name, run_attempt=attempt)
    context["inputs"] = {}
    return expressions.render(WF[name]["concurrency"]["group"], context)


class Concurrency(Refusal):
    def test_single_job_workflows_move_a_re_run_out_of_the_fixed_group(self):
        for name in WHOLE:
            with self.subTest(workflow=name):
                self.assertEqual(WF[name]["concurrency"]["group"],
                                 name + "${{ github.run_attempt > 1 && format('-rerun-{0}', github.run_id) || '' }}")
                self.assertIs(WF[name]["concurrency"]["cancel-in-progress"], False)
                for run_id in (100, 200):
                    self.assertEqual(group(name, "1", run_id), name)
                for a in RE_RUNS:
                    self.assertNotEqual(group(name, a, 100), name)
                    for b in RE_RUNS:
                        self.assertNotEqual(group(name, a, 100), group(name, b, 200), (a, b))

    def test_rehearsal_e2e_keeps_one_group_for_every_attempt(self):
        self.assertEqual(WF[E2E]["concurrency"], {"group": "rehearsal-e2e", "cancel-in-progress": False})
        for job in WF[E2E]["jobs"].values():
            self.assertNotIn("concurrency", job)

    def test_an_attempt_outside_the_fixed_group_is_refused_by_every_job(self):
        values = ("1", *RE_RUNS, "4", "11", "100", *NOT_A_FIRST_ATTEMPT)
        for name, wf in WF.items():
            outside = [v for v in values if group(name, v) != group(name, "1")]
            if name != E2E:
                self.assertTrue(outside, name)
            for value in outside:
                for job in wf["jobs"]:
                    with self.subTest(workflow=name, job=job, value=value):
                        self.assert_refused(self.refusal(name, job), value, msg=f"{name}/{job}")


class Unchanged(unittest.TestCase):
    def test_triggers_and_inputs(self):
        for name in (RESUME, E2E):
            self.assertEqual(triggers(WF[name]), {"workflow_dispatch": None}, name)
        self.assertEqual(triggers(WF[PROD]), {"workflow_dispatch": {"inputs": {"confirm": {
            "description": 'Type "migrate-production" to apply pending migrations to the PRODUCTION database',
            "required": True, "type": "string"}}}})
        demo = triggers(WF[DEMO])
        self.assertEqual(set(demo), {"workflow_dispatch"})
        inputs = demo["workflow_dispatch"]["inputs"]
        self.assertEqual({k: (v["required"], v["type"], v.get("options")) for k, v in inputs.items()},
                         {"action": (True, "choice", ["seed", "seed-history", "remove"]),
                          "confirm": (True, "string", None), "link_email": (False, "string", None)})

    def test_permissions_and_environments(self):
        read, oidc = {"contents": "read"}, {"contents": "read", "id-token": "write"}
        expected = {
            PROD: {"migrate": (read, "production-db")},
            DEMO: {"demo-data": (None, "dev")},
            RESUME: {"resume": (read, "dev")},
            E2E: {"precheck-db": (read, "dev"), "aws-setup": (oidc, "rehearsal"), "aws-hold": (oidc, "rehearsal"),
                  "db-read": (read, "dev"), "db-tick": (read, "dev"), "cleanup-aws": (oidc, "rehearsal"),
                  "cleanup-db": (read, "dev"), "summary": (read, None)},
        }
        for name, jobs in expected.items():
            self.assertEqual(WF[name]["permissions"], read, name)
            self.assertEqual({j: (b.get("permissions"), b.get("environment")) for j, b in WF[name]["jobs"].items()},
                             jobs, name)

    def test_cleanup_conditions_and_the_paused_output(self):
        jobs = WF[E2E]["jobs"]
        self.assertEqual(jobs["cleanup-aws"]["if"], ALWAYS_MAIN)
        self.assertEqual(jobs["summary"]["if"], ALWAYS_MAIN)
        self.assertEqual(jobs["cleanup-db"]["if"], CLEANUP_DB_IF)
        self.assertEqual(jobs["db-tick"]["if"], DB_TICK_IF)
        self.assertEqual(jobs["db-tick"]["outputs"], {"paused": "${{ steps.run.outputs.paused }}"})

    def test_the_summary_step_gets_the_attempt_number(self):
        steps = [s for s in WF[E2E]["jobs"]["summary"]["steps"] if "summary.mjs" in s.get("run", "")]
        self.assertEqual(len(steps), 1)
        self.assertEqual(squash(steps[0]["env"].get("RUN_ATTEMPT", "")), "github.run_attempt")


# ---- a re-run of rehearsal-e2e, from its real `needs` and `if` ----

JOBS = WF[E2E]["jobs"]


def needs_of(job):
    n = JOBS[job].get("needs", [])
    return [n] if isinstance(n, str) else list(n)


def ancestors(job):
    found = set()
    for n in needs_of(job):
        found |= {n} | ancestors(n)
    return found


ORDER = sorted(JOBS, key=lambda j: len(ancestors(j)))


def condition(job, state):
    """Would GitHub start the job, given the latest result and outputs of the jobs before it (no cancel in progress)?"""
    text = str(JOBS[job].get("if", "true")).strip()
    text = re.sub(r"^\$\{\{(.*)\}\}$", r"\1", text)
    context = {"github": {"ref": "refs/heads/main"},
               "needs": {n: {"result": state[n][0], "outputs": state[n][1]} for n in needs_of(job)}}
    with mock.patch.dict(expressions.FUNCTIONS, {"always": lambda: True, "cancelled": lambda: False}):
        value = expressions.truthy(expressions.evaluate(text, context))
    if not STATUS_FUNCTION.search(text):  # implicit success(): every job up the chain succeeded
        value = value and all(state[a][0] == "success" for a in ancestors(job))
    return value


def refuses(job, attempt):
    step = JOBS[job]["steps"][0]
    if "RUN_ATTEMPT" not in (step.get("env") or {}):
        return False
    return execute(step, str(attempt))[0].returncode != 0


def state_of(tick_paused="true", **results):
    """A finished first attempt: every job success unless named (`db_tick="failure"`)."""
    results = {k.replace("_", "-"): v for k, v in results.items()}
    state = {j: (results.get(j, "success"), {}) for j in JOBS}
    if state["db-tick"][0] == "success":
        state["db-tick"] = ("success", {"paused": tick_paused})
    return state


def rerun(state, what, attempt=2):
    """-> (new state, jobs that started). what: 'all', 'failed' or one job; GitHub adds every job that depends on them."""
    if what == "all":
        chosen = set(JOBS)
    elif what == "failed":
        chosen = {j for j in JOBS if state[j][0] in ("failure", "cancelled")}
    else:
        chosen = {what}
    chosen |= {j for j in JOBS if ancestors(j) & chosen}
    new, started = dict(state), set()
    for job in ORDER:
        if job not in chosen:
            continue
        if not condition(job, new):
            new[job] = ("skipped", {})
            continue
        started.add(job)
        if refuses(job, attempt):
            new[job] = ("failure", {})
        else:
            new[job] = ("success", {"paused": "true"} if job == "db-tick" else {})
    return new, started


# first attempts in which the pre-check passed
PRECHECK_OK = {
    "all success": state_of(),
    "guard SKIP": state_of(tick_paused="false", cleanup_db="skipped"),
    "db-tick failed": state_of(db_tick="failure"),
    "cleanup-db failed": state_of(cleanup_db="failure"),
    "summary failed after a guard SKIP": state_of(tick_paused="false", cleanup_db="skipped", summary="failure"),
}
STEP_0_FAILED = state_of(precheck_db="failure", aws_setup="skipped", aws_hold="skipped", db_read="skipped",
                         db_tick="skipped", cleanup_db="skipped", summary="failure")


class Simulation(unittest.TestCase):
    def test_re_run_of_all_jobs_or_the_pre_check(self):
        for label, state in PRECHECK_OK.items():
            for what in ("all", "precheck-db"):
                with self.subTest(state=label, what=what):
                    new, started = rerun(state, what)
                    self.assertEqual(new["precheck-db"][0], "failure")
                    for job in ("aws-setup", "aws-hold", "db-read", "db-tick", "cleanup-db"):
                        self.assertEqual(new[job][0], "skipped", job)
                    self.assertLessEqual({"cleanup-aws", "summary"}, started)

    def assert_tick_refused_and_cleaned(self, state, what):
        new, started = rerun(state, what)
        self.assertIn("db-tick", started)
        self.assertEqual(new["db-tick"], ("failure", {}))
        self.assertLessEqual({"cleanup-aws", "cleanup-db"}, started)
        for job in TEST_JOBS:  # no test job did anything
            if job in started:
                self.assertEqual(new[job][0], "failure", job)

    def test_re_run_of_one_later_test_job(self):
        for label, state in PRECHECK_OK.items():
            for what in ("aws-setup", "aws-hold", "db-read", "db-tick"):
                with self.subTest(state=label, what=what):
                    self.assert_tick_refused_and_cleaned(state, what)

    def test_re_run_of_failed_jobs_with_a_failed_test_job(self):
        for job in ("aws-setup", "aws-hold", "db-read", "db-tick"):
            for paused in ("true", "false"):
                with self.subTest(failed=job, paused=paused):
                    state = state_of(tick_paused=paused, **{job.replace("-", "_"): "failure"})
                    self.assert_tick_refused_and_cleaned(state, "failed")

    def test_a_failed_cleanup_db_can_be_re_run(self):
        for what in ("failed", "cleanup-db"):
            new, started = rerun(PRECHECK_OK["cleanup-db failed"], what)
            self.assertIn("cleanup-db", started, what)
            self.assertEqual(new["cleanup-db"][0], "success", what)
            self.assertEqual(started & set(TEST_JOBS), set(), what)

    def test_failed_summary_of_a_guard_skip_run_starts_no_cleanup(self):
        _, started = rerun(PRECHECK_OK["summary failed after a guard SKIP"], "failed")
        self.assertEqual(started, {"summary"})

    def test_after_a_re_run_of_all_jobs_no_further_re_run_starts_cleanup_db(self):
        for label, state in {**PRECHECK_OK, "step 0 failed": STEP_0_FAILED}.items():
            after, started = rerun(state, "all")
            with self.subTest(state=label, then="(first re-run)"):
                self.assertNotIn("cleanup-db", started)
                self.assertEqual(after["precheck-db"][0], "failure")  # the re-run was refused
            for what in ("all", "failed", *JOBS):
                with self.subTest(state=label, then=what):
                    _, again = rerun(after, what, attempt=3)
                    self.assertNotIn("cleanup-db", again)

    def test_first_attempt_condition_of_cleanup_db(self):
        def runs(result, outputs):
            state = state_of()
            state["db-tick"] = (result, outputs)
            return condition("cleanup-db", state)

        self.assertTrue(runs("failure", {}))
        self.assertTrue(runs("cancelled", {}))
        self.assertTrue(runs("success", {}))
        self.assertTrue(runs("success", {"paused": "true"}))
        self.assertFalse(runs("skipped", {}))
        self.assertFalse(runs("success", {"paused": "false"}))


# ---- person's runbooks ----

DOC_GO_LIVE = ROOT / "docs" / "GO-LIVE.md"
DOC_SETUP_PROD_DB = ROOT / "docs" / "SETUP-PROD-DB.md"
DOC_SETUP_SUPABASE = ROOT / "docs" / "SETUP-SUPABASE.md"
DOC_REHEARSAL = ROOT / "docs" / "qa" / "rehearsal-e2e.md"
NOT_PRESS = r"(누르지|승인하지)\s*않"

# the two phrases of lines 481 and 483 that #470 may change
SLOT_481 = re.compile(r"(?<=dev는 ).*?(?=운영·수동은)")
SLOT_483 = re.compile(r"(?<=`sslmode` 문구: ).*?(?=`psql was not found`)")
# sha256 of lines 1..596 of docs/GO-LIVE.md on main before #470 (d94f4e5), the two phrases replaced by <481> and <483>
HEAD_WITHOUT_THE_TWO_PHRASES = "d918de0bfe264b520c9309462e648910021bb200c16cabb646669ee4ed59b847"


def section(text, heading_re):
    """From the heading line that matches to the next heading of the same or a higher level."""
    lines = text.split("\n")
    start = next((i for i, x in enumerate(lines) if re.match(heading_re, x)), None)
    assert start is not None, f"heading {heading_re}"
    level = len(lines[start]) - len(lines[start].lstrip("#"))
    end = next((i for i in range(start + 1, len(lines)) if re.match(r"#{1,%d} " % level, lines[i])), len(lines))
    return "\n".join(lines[start:end])


def rows(text):
    return [x for x in text.split("\n") if x.startswith("|")]


class GoLive(unittest.TestCase):
    TEXT = DOC_GO_LIVE.read_text(encoding="utf-8")
    LINES = TEXT.split("\n")

    def assert_new_run(self, line_number, slot):
        found = slot.findall(self.LINES[line_number - 1])
        self.assertEqual(len(found), 1, f"line {line_number}: {slot.pattern}")
        self.assertIn("Run workflow", found[0], f"line {line_number}")
        self.assertIn("새로", found[0], f"line {line_number}")

    def test_line_481_dev_db(self):
        self.assert_new_run(481, SLOT_481)

    def test_line_483_sslmode(self):
        self.assert_new_run(483, SLOT_483)

    def test_nothing_else_in_lines_1_to_596_changed(self):
        # the pinned HEAD_SHA of the whole head is checked by test_identity_secrets_422 (re-pinned with #470)
        head = self.LINES[:596]
        head[480] = SLOT_481.sub("<481>", head[480])
        head[482] = SLOT_483.sub("<483>", head[482])
        self.assertEqual(hashlib.sha256("\n".join(head).encode("utf-8")).hexdigest(), HEAD_WITHOUT_THE_TWO_PHRASES)
        self.assertEqual(len(re.findall(r"^\s*- \[ \]", self.TEXT, re.M)), 35)

    def test_stage_4_table_has_a_row_for_each_rehearsal_workflow(self):
        table = rows(section(self.TEXT, r"### 막혔을 때 \(4단계\)"))
        for workflow in (E2E, RESUME):
            with self.subTest(workflow=workflow):
                # the first cell (the symptom) names the workflow and the message
                found = [r for r in table if workflow in r.split("|")[1] and "Re-run refused" in r.split("|")[1]]
                self.assertTrue(found, f"no row whose symptom names {workflow} and 'Re-run refused'")
                self.assertIn("Run workflow", found[0])

    def test_4_8_says_what_a_re_run_can_and_cannot_do(self):
        lines = section(self.TEXT, r"### 4-8\.").split("\n")
        for needles in (("all jobs", "Re-run", "틱", "rehearsal-resume-tick", "Run workflow"),
                        ("Re-run", "일부러", "틱", "(켜|켤|켭|켠)"),
                        ("Re-run", "대기", "새 실행", "밀려|밀릴|밀린|밀어")):
            with self.subTest(needles=needles):
                self.assertTrue([x for x in lines if all(re.search(n, x) for n in needles)], f"no line in 4-8 with {needles}")


class OtherRunbooks(unittest.TestCase):
    def test_setup_prod_db(self):
        text = DOC_SETUP_PROD_DB.read_text(encoding="utf-8")
        step_5 = section(text, r"## 5\. ")
        self.assertTrue([x for x in step_5.split("\n") if "Re-run" in x and re.search(NOT_PRESS, x)], "step 5")
        found = [r for r in rows(section(text, r"## 막혔을 때")) if "Re-run refused" in r]
        self.assertTrue(found, "no 'Re-run refused' row")
        self.assertIn("Re-run", found[0])
        self.assertRegex(found[0], NOT_PRESS)

    def test_setup_supabase_step_10(self):
        step_10 = section(DOC_SETUP_SUPABASE.read_text(encoding="utf-8"), r"## 10\. ")
        table = rows(section(step_10, r"### 막혔을 때"))
        self.assertTrue([r for r in table if "Re-run refused" in r and "Run workflow" in r])
        self.assertNotIn("다시 실행", step_10)

    def test_rehearsal_e2e_guide(self):
        part = section(DOC_REHEARSAL.read_text(encoding="utf-8"), r"## 자동 실행")
        self.assertTrue([x for x in part.split("\n") if all(n in x for n in ("Re-run", "Run workflow", "새로"))])


if __name__ == "__main__":
    unittest.main()
