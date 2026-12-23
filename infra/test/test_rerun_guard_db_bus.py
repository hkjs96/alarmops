"""A re-run of an old dev-db or bus-allowlist run must change nothing (issue #467).

A re-run repeats the old commit and the old inputs: dev-db would re-apply an old db/sql/roles.sql, bus-allowlist would
allow a removed account again. Written from the acceptance criteria, before the implementation. Offline: the workflows are
read as YAML and the `run` text of the refusal step is executed by bash in an empty directory.
Fixed by these tests:
  workflows  the first step of every job refuses unless RUN_ATTEMPT (env, from github.run_attempt) is exactly 1,
             with one `::error::` line. A re-run gets its own concurrency group; a first attempt keeps the fixed one.
  docs       GO-LIVE stage 4 and 7 tables and SETUP-SUPABASE step 6 say what to do after `Re-run refused`.
Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

# the GitHub expression evaluator written for the ci.yml concurrency tests (#458)
from test_rerun_guard import github, render

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"


def load(name):
    return yaml.safe_load((WORKFLOWS / f"{name}.yml").read_text(encoding="utf-8"))


DEV, BUS = "dev-db", "bus-allowlist"
WF = {DEV: load(DEV), BUS: load(BUS)}
JOB = {DEV: "migrate", BUS: "update"}

RE_RUNS = ("2", "3", "10")
NOT_A_FIRST_ATTEMPT = (None, "", "0", "-1", "01", "1.0", " 1", "1 ", " 1 ", "\t1", "1\n", "a", "one", "1a")
STATUS_FUNCTION = re.compile(r"\b(always|failure|cancelled|success)\s*\(", re.IGNORECASE)
# values a step of these workflows could see; a refusal must not depend on them or print them
SENTINELS = {"ACCOUNT_ID": "111122223333", "CONFIRM": "444455556666", "REFERENCE": "ref-SENTINEL-467"}


def triggers(wf):
    # PyYAML reads the key `on` as the boolean True
    return wf["on"] if "on" in wf else wf[True]


def squash(value):
    """'${{ a }}' -> 'a' without spaces, double quotes as single quotes."""
    s = re.sub(r"\s+", "", str(value)).replace('"', "'")
    m = re.fullmatch(r"\$\{\{(.*)\}\}", s)
    return m.group(1) if m else s


def execute(step, attempt, extra=None):
    """Run the step's `run` as the runner does without `shell:` (bash -e). attempt=None leaves RUN_ATTEMPT unset.
    -> (CompletedProcess, everything written to the summary / output / env files)."""
    d = Path(tempfile.mkdtemp())
    files = {k: d / k for k in ("GITHUB_STEP_SUMMARY", "GITHUB_OUTPUT", "GITHUB_ENV")}
    env = {"PATH": os.environ["PATH"], **{k: str(v) for k, v in files.items()}, **(extra or {})}
    if attempt is not None:
        env["RUN_ATTEMPT"] = attempt
    r = subprocess.run(["bash", "--noprofile", "--norc", "-e", "-c", step["run"]], cwd=d, env=env, capture_output=True,
                       text=True, timeout=60)
    return r, "".join(f.read_text() for f in files.values() if f.exists())


class GuardCase(unittest.TestCase):
    def assert_guard_shape(self, step, where):
        """The step takes RUN_ATTEMPT from github.run_attempt and nothing can skip it or swallow its exit code."""
        env = step.get("env") or {}
        self.assertIn("RUN_ATTEMPT", env, f"{where}: not the refusal step: {step.get('name') or step.get('uses')}")
        self.assertEqual(squash(env["RUN_ATTEMPT"]), "github.run_attempt", where)
        self.assertIn("run", step, where)
        self.assertNotIn("${{", step["run"], where)
        for key in ("if", "continue-on-error", "shell", "uses"):
            self.assertNotIn(key, step, where)

    def guard(self, name):
        """The first step of the job, which must be the refusal step."""
        step = WF[name]["jobs"][JOB[name]]["steps"][0]
        self.assert_guard_shape(step, name)
        return step

    def assert_passes(self, step, extra=None, msg=""):
        r, _ = execute(step, "1", extra)
        self.assertEqual(r.returncode, 0, f"{msg}: stdout={r.stdout!r} stderr={r.stderr!r}")
        self.assertNotIn("::error::", r.stdout + r.stderr, msg)

    def assert_refused(self, step, attempt, extra=None, msg=""):
        r, _ = execute(step, attempt, extra)
        self.assertEqual(r.returncode, 1, f"{msg} RUN_ATTEMPT={attempt!r}: stdout={r.stdout!r} stderr={r.stderr!r}")


class DevDbReRun(GuardCase):
    # CONFIRM=migrate: the refusal must come from the attempt number, not from the confirmation check
    OTHER_ENV = {"CONFIRM": "migrate"}

    def test_first_step_of_migrate_refuses_a_re_run(self):
        step = self.guard(DEV)
        self.assert_passes(step, self.OTHER_ENV, DEV)
        for attempt in RE_RUNS:
            self.assert_refused(step, attempt, self.OTHER_ENV, DEV)

    def test_first_attempt_passes_without_an_error_line(self):
        step = self.guard(DEV)
        self.assert_passes(step, msg="push (no confirm)")
        self.assert_passes(step, self.OTHER_ENV, "workflow_dispatch")

    def test_no_main_tip_check(self):
        # a newer commit without migrations starts no dev-db run, so a main tip check would lose the migration
        self.assertNotIn("--require-main-tip", json.dumps(list(WF[DEV]["jobs"].values()), default=str))

    def test_triggers_and_inputs_are_unchanged(self):
        on = triggers(WF[DEV])
        self.assertEqual(set(on), {"push", "workflow_dispatch"})
        self.assertEqual(on["push"], {"branches": ["main"],
                                      "paths": ["db/prisma/**", "db/sql/roles.sql", "db/sql/tick-cron.sql"]})
        self.assertEqual(on["workflow_dispatch"], {"inputs": {"confirm": {
            "description": 'Type "migrate" to apply pending migrations to the dev database',
            "required": True, "type": "string"}}})


class BusAllowlistReRun(GuardCase):
    def test_first_step_of_update_refuses_a_re_run(self):
        step = self.guard(BUS)
        self.assert_passes(step, msg=BUS)
        for attempt in RE_RUNS:
            self.assert_refused(step, attempt, msg=BUS)

    def test_the_refusal_does_not_look_at_the_action(self):
        step = self.guard(BUS)
        self.assertEqual(set(step["env"]), {"RUN_ATTEMPT"})
        text = json.dumps(step)
        for expression in re.findall(r"\$\{\{(.*?)\}\}", text):
            self.assertNotIn("inputs", expression)
            self.assertNotIn("github.event", expression)
        self.assertNotIn("GITHUB_EVENT_PATH", text)
        for action in ("add", "remove", "migrate"):
            env = {"ACTION": action, "INPUT_ACTION": action}
            self.assert_passes(step, env, action)
            for attempt in RE_RUNS:
                self.assert_refused(step, attempt, env, action)


class BothRefusals(GuardCase):
    def test_anything_but_exactly_1_is_refused(self):
        for name in WF:
            step = self.guard(name)
            self.assert_passes(step, {"CONFIRM": "migrate"}, name)
            for value in NOT_A_FIRST_ATTEMPT:
                with self.subTest(workflow=name, value=value):
                    self.assert_refused(step, value, {"CONFIRM": "migrate"}, name)

    def test_the_refusal_is_before_checkout_secrets_and_aws_credentials(self):
        for name, wf in WF.items():
            job = wf["jobs"][JOB[name]]
            steps = job["steps"]
            found = [i for i, s in enumerate(steps) if "RUN_ATTEMPT" in (s.get("env") or {})]
            self.assertEqual(len(found), 1, f"{name}: refusal steps")
            at = found[0]
            self.assert_guard_shape(steps[at], name)
            self.assertNotIn("secrets.", json.dumps(steps[at]), name)
            self.assertNotIn("continue-on-error", job, name)
            # a custom default shell could swallow the exit code
            self.assertNotIn("defaults", job, name)
            self.assertNotIn("defaults", wf, name)
            later = [i for i, s in enumerate(steps)
                     if str(s.get("uses", "")).startswith(("actions/checkout@", "aws-actions/configure-aws-credentials@"))
                     or "secrets." in json.dumps(s)]
            self.assertTrue(later, f"{name}: no checkout, secret or credential step found")
            self.assertTrue(all(at < i for i in later), f"{name}: refusal at {at}, protected steps at {later}")

    def test_every_job_starts_with_the_refusal(self):
        for name, wf in WF.items():
            self.assertIn(JOB[name], wf["jobs"], name)
            for job_name, job in wf["jobs"].items():
                where = f"{name}/{job_name}"
                self.assertTrue(job.get("steps"), f"{where}: a job without its own steps cannot refuse")
                step = job["steps"][0]
                self.assert_guard_shape(step, where)
                self.assert_passes(step, {"CONFIRM": "migrate"}, where)
                for attempt in RE_RUNS:
                    self.assert_refused(step, attempt, {"CONFIRM": "migrate"}, where)

    def test_the_message_is_one_error_line_and_says_what_to_do(self):
        for name in WF:
            step = self.guard(name)
            for attempt in RE_RUNS:
                r, _ = execute(step, attempt, {"CONFIRM": "migrate"})
                self.assertEqual(r.returncode, 1, name)
                lines = (r.stdout + r.stderr).splitlines()
                self.assertEqual(len(lines), 1, f"{name}: {lines}")
                self.assertTrue(lines[0].startswith("::error::"), f"{name}: {lines[0]!r}")
                self.assertIn("Nothing was changed by this attempt", lines[0], name)
                self.assertIn("Run workflow", lines[0], name)

    def test_the_bus_refusal_prints_no_input_value(self):
        step = self.guard(BUS)
        for attempt in RE_RUNS:
            r, written = execute(step, attempt, SENTINELS)
            self.assertEqual(r.returncode, 1)
            for key, value in SENTINELS.items():
                self.assertNotIn(value, r.stdout + r.stderr + written, key)


class LaterStepsStaySkipped(unittest.TestCase):
    """A failed first step skips every later step, unless its `if` uses a status function."""

    @staticmethod
    def with_status_function(name):
        return [s for job in WF[name]["jobs"].values() for s in job["steps"]
                if STATUS_FUNCTION.search(str(s.get("if", "")))]

    def test_dev_db_only_roles_and_tick_and_both_need_the_migrations(self):
        found = self.with_status_function(DEV)
        self.assertEqual([s.get("run", "").strip() for s in found],
                         ["node .github/scripts/dev-roles.mjs", "node .github/scripts/register-tick.mjs"])
        for step in found:
            cond = squash(step["if"])
            self.assertNotIn("||", cond, step.get("name"))
            self.assertIn("steps.deploy.outcome=='success'", cond.split("&&"), step.get("name"))
        deploy = [s for s in WF[DEV]["jobs"][JOB[DEV]]["steps"] if s.get("id") == "deploy"]
        self.assertEqual(len(deploy), 1)
        self.assertIn("prisma migrate deploy", deploy[0]["run"])
        self.assertNotIn("if", deploy[0])

    def test_bus_allowlist_has_no_status_function(self):
        self.assertEqual(self.with_status_function(BUS), [])


# ---- concurrency ----

def group(name, attempt, run_id=100, event="workflow_dispatch"):
    context = github(event, run_id=run_id)
    context["github"].update(workflow=name, run_attempt=attempt)
    context["inputs"] = {}
    return render(WF[name]["concurrency"]["group"], context)


def events(name):
    return ("push", "workflow_dispatch") if name == DEV else ("workflow_dispatch",)


class Concurrency(GuardCase):
    def test_first_attempt_group_is_the_fixed_name_and_nothing_is_cancelled(self):
        for name, wf in WF.items():
            for event in events(name):
                for run_id in (100, 200):
                    self.assertEqual(group(name, "1", run_id, event), name, event)
            self.assertEqual(set(wf["concurrency"]), {"group", "cancel-in-progress"}, name)
            self.assertIs(wf["concurrency"]["cancel-in-progress"], False, name)
            for job in wf["jobs"].values():
                self.assertNotIn("concurrency", job, name)

    def test_the_group_depends_on_nothing_but_the_attempt_and_the_run(self):
        # an input, ref or actor in the group would let two first attempts (an add and a remove) write at the same time;
        # evaluating with empty inputs does not show that, so the text itself is fixed
        for name, wf in WF.items():
            self.assertEqual(wf["concurrency"]["group"],
                             name + "${{ github.run_attempt > 1 && format('-rerun-{0}', github.run_id) || '' }}")

    def test_re_run_leaves_the_group_of_the_first_attempts(self):
        # GitHub keeps one pending run per group: a re-run in the fixed group would push out the latest waiting run
        for name in WF:
            for event in events(name):
                for attempt in RE_RUNS:
                    self.assertNotEqual(group(name, attempt, event=event), group(name, "1", event=event),
                                        (name, event, attempt))

    def test_re_runs_of_different_runs_are_in_different_groups(self):
        for name in WF:
            for event in events(name):
                for a in RE_RUNS:
                    for b in RE_RUNS:
                        self.assertNotEqual(group(name, a, 100, event), group(name, b, 200, event), (name, a, b))

    def test_every_attempt_that_leaves_the_fixed_group_is_refused(self):
        # a run outside the fixed group is not serialized with the others, so it must not be able to change anything
        values = ("1", *RE_RUNS, "4", "11", "100", *NOT_A_FIRST_ATTEMPT)
        for name in WF:
            for event in events(name):
                outside = [v for v in values if group(name, v, event=event) != name]
                self.assertTrue(outside, f"{name}/{event}: no attempt value leaves the fixed group")
                step = self.guard(name)
                for value in outside:
                    with self.subTest(workflow=name, event=event, value=value):
                        self.assert_refused(step, value, {"CONFIRM": "migrate"}, name)


# ---- person's runbooks ----

class Runbooks(unittest.TestCase):
    def section(self, doc, heading):
        text = (ROOT / "docs" / doc).read_text(encoding="utf-8")
        self.assertIn(f"\n{heading}\n", text)
        return re.split(r"(?m)^#{1,3} ", text.split(f"\n{heading}\n", 1)[1])[0]

    def assert_row(self, stage, workflow):
        section = self.section("GO-LIVE.md", f"### 막혔을 때 ({stage}단계)")
        rows = [x for x in section.splitlines() if x.startswith("|")]
        needles = (workflow, "Re-run refused", "Run workflow")
        self.assertTrue([r for r in rows if all(n in r for n in needles)],
                        f"stage {stage}: no table row with all of {needles}")

    def test_go_live_stage_4_row_for_dev_db(self):
        self.assert_row(4, DEV)

    def test_go_live_stage_7_row_for_bus_allowlist(self):
        self.assert_row(7, BUS)

    def test_setup_supabase_result_guide_has_a_re_run_item(self):
        step_6 = (ROOT / "docs" / "SETUP-SUPABASE.md").read_text(encoding="utf-8").split("\n## 6. ", 1)[1]
        step_6 = step_6.split("\n## ", 1)[0]
        self.assertIn("\n### 결과 읽는 법\n", step_6)
        guide = re.split(r"(?m)^#{1,3} ", step_6.split("\n### 결과 읽는 법\n", 1)[1])[0]
        # one item: a bold title and its lines, up to the next blank line
        items = [b for b in re.split(r"\n\s*\n", guide.strip()) if b.startswith("**") and "Re-run refused" in b]
        self.assertTrue(items, "no result item for 'Re-run refused'")
        self.assertTrue([b for b in items if "Run workflow" in b and "새로" in b],
                        f"the item must say to start a new run with Run workflow: {items}")


if __name__ == "__main__":
    unittest.main()
