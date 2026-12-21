"""Rehearsal workflows (#334, D-70): .github/workflows/rehearsal-e2e.yml and rehearsal-resume-tick.yml (acceptance criteria 2 and 8).

Static checks of the YAML shape. Expected values come from the issue plan, never from the files' own output.
Offline; needs PyYAML. Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import re
import unittest
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parents[2]
WF = REPO / ".github" / "workflows"
E2E = WF / "rehearsal-e2e.yml"
RESUME = WF / "rehearsal-resume-tick.yml"
DEPLOY = WF / "deploy-central.yml"

AWS_JOBS = {"aws-setup", "aws-hold", "cleanup-aws"}
DB_JOBS = {"precheck-db", "db-read", "db-tick", "cleanup-db"}
ALL_JOBS = AWS_JOBS | DB_JOBS | {"summary"}
ALLOWED_ACTIONS = {
    "actions/checkout", "actions/setup-node", "aws-actions/configure-aws-credentials",
    "actions/upload-artifact", "actions/download-artifact",
}


def _on(w: dict) -> dict:
    return w.get("on", w.get(True))  # PyYAML reads the key `on` as True


def _uses(text: str):
    return [(m.group(1), m.group(2)) for m in re.finditer(r"^\s*(?:-\s+)?uses:\s*([^\s@]+)@(\S+)", text, re.M)]


def _run_blocks(w: dict):
    for name, job in w["jobs"].items():
        for step in job.get("steps", []):
            if "run" in step:
                yield name, step["run"]


class E2eWorkflow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = E2E.read_text(encoding="utf-8")
        cls.code = "\n".join(l for l in cls.text.splitlines() if not l.lstrip().startswith("#"))
        cls.w = yaml.safe_load(cls.text)
        cls.jobs = cls.w["jobs"]

    def test_only_manual_trigger_without_inputs(self):
        on = _on(self.w)
        self.assertEqual(set(on), {"workflow_dispatch"})
        self.assertFalse(on["workflow_dispatch"] and on["workflow_dispatch"].get("inputs"))
        for bad in ("pull_request", "pull_request_target", "workflow_run", "schedule", "push", "workflow_call"):
            self.assertNotIn(bad, set(on))

    def test_no_inherited_secrets_and_no_untrusted_events(self):
        self.assertNotRegex(self.code, r"secrets:\s*inherit")
        self.assertNotRegex(self.code, r"pull_request_target|workflow_run|github\.event\.(pull_request|issue|comment)")

    def test_the_eight_jobs(self):
        self.assertEqual(set(self.jobs), ALL_JOBS)

    def test_permissions_least_privilege_and_id_token_only_in_aws_jobs(self):
        self.assertEqual(self.w["permissions"], {"contents": "read"})
        for name, job in self.jobs.items():
            perms = job.get("permissions", {})
            self.assertEqual("id-token" in perms, name in AWS_JOBS, name)
            if name in AWS_JOBS:
                self.assertEqual(perms.get("id-token"), "write", name)
            for k, v in perms.items():
                self.assertIn((k, v), {("contents", "read"), ("id-token", "write")}, f"{name}: {k}")

    def test_every_job_runs_from_main_only_and_has_a_timeout(self):
        for name, job in self.jobs.items():
            self.assertIn("github.ref == 'refs/heads/main'", str(job.get("if", "")), name)
            self.assertIsInstance(job.get("timeout-minutes"), int, name)
            self.assertLessEqual(job["timeout-minutes"], 40, name)

    def test_one_run_at_a_time(self):
        c = self.w["concurrency"]
        self.assertEqual(c["group"], "rehearsal-e2e")
        self.assertIs(c["cancel-in-progress"], False)

    def test_environments(self):
        for name in AWS_JOBS:
            e = self.jobs[name]["environment"]
            self.assertEqual(e["name"] if isinstance(e, dict) else e, "rehearsal", name)
        for name in DB_JOBS:
            e = self.jobs[name]["environment"]
            self.assertEqual(e["name"] if isinstance(e, dict) else e, "dev", name)
        self.assertNotIn("environment", self.jobs["summary"])

    def test_aws_and_db_jobs_are_not_mixed(self):
        for name in AWS_JOBS:
            body = yaml.safe_dump(self.jobs[name])
            self.assertNotRegex(body, r"DEV_DATABASE_URL|DEV_DIRECT_URL|secrets\.", name)
            self.assertNotRegex(body, r"rehearsal/db\.mjs|mask-db-urls|npm ci", name)
            self.assertIn("configure-aws-credentials", body, name)
        for name in DB_JOBS:
            body = yaml.safe_dump(self.jobs[name])
            self.assertNotRegex(body, r"configure-aws-credentials|id-token|REHEARSAL_ROLE_ARN|rehearsal/aws\.mjs", name)
            self.assertIn("DEV_DATABASE_URL", body, name)
            self.assertIn("mask-db-urls.mjs", body, name)
        summary = yaml.safe_dump(self.jobs["summary"])
        self.assertNotRegex(summary, r"DEV_DATABASE_URL|configure-aws-credentials|secrets\.|id-token")

    def test_each_job_runs_its_script_mode(self):
        expect = {
            "aws-setup": "aws.mjs setup", "aws-hold": "aws.mjs hold", "cleanup-aws": "aws.mjs cleanup",
            "precheck-db": "db.mjs precheck", "db-read": "db.mjs read", "db-tick": "db.mjs tick", "cleanup-db": "db.mjs cleanup",
            "summary": "summary.mjs",
        }
        runs = {}
        for name, run in _run_blocks(self.w):
            runs.setdefault(name, []).append(run)
        for name, frag in expect.items():
            self.assertTrue(any(f".github/scripts/rehearsal/{frag}" in r for r in runs.get(name, [])), name)

    def test_cleanup_db_does_not_touch_a_tick_the_run_never_paused(self):
        # #443 security R2: when db-tick was skipped (e.g. the pre-check found the tick already off on purpose), the
        # cleanup must not switch it on. A failed or cancelled db-tick still resumes (it is not 'skipped').
        cond = str(self.jobs["cleanup-db"]["if"])
        self.assertIn("always()", cond)
        self.assertIn("needs.db-tick.result != 'skipped'", cond)

    def test_cleanup_db_skips_a_tick_that_db_tick_reported_as_not_paused(self):
        # #443 docs-auditor A1: db-tick ends 'success' on a guard SKIP; its output paused=false then keeps the cleanup away from the tick.
        # Failure, cancel, and a missing output still resume (the safe side).
        cond = str(self.jobs["cleanup-db"]["if"])
        self.assertIn("!(needs.db-tick.result == 'success' && needs.db-tick.outputs.paused == 'false')", cond)
        self.assertEqual(self.jobs["db-tick"]["outputs"], {"paused": "${{ steps.run.outputs.paused }}"})
        step = [s for s in self.jobs["db-tick"]["steps"] if s.get("id") == "run"]
        self.assertEqual(len(step), 1)
        self.assertIn("db.mjs tick", step[0]["run"])

    def test_cleanup_runs_even_when_cancelled_and_waits_for_the_work_jobs(self):
        work = {"precheck-db", "aws-setup", "aws-hold", "db-read", "db-tick"}
        for name in ("cleanup-aws", "cleanup-db", "summary"):
            job = self.jobs[name]
            self.assertIn("always()", str(job["if"]), name)
            self.assertNotIn("!cancelled()", str(job["if"]), name)
            needs = set(job["needs"]) if isinstance(job["needs"], list) else {job["needs"]}
            self.assertTrue(work <= needs, name)

    def test_summary_needs_everything(self):
        self.assertEqual(set(self.jobs["summary"]["needs"]), ALL_JOBS - {"summary"})

    def test_order_of_the_jobs(self):
        need = lambda n: set(self.jobs[n].get("needs", []) if isinstance(self.jobs[n].get("needs", []), list) else [self.jobs[n]["needs"]])
        self.assertEqual(need("precheck-db"), set())
        self.assertIn("precheck-db", need("aws-setup"))
        self.assertIn("aws-setup", need("aws-hold"))
        self.assertIn("aws-setup", need("db-read"))
        self.assertTrue({"db-read", "aws-hold"} <= need("db-tick"))
        for c in ("cleanup-aws", "cleanup-db"):
            self.assertTrue({"precheck-db", "aws-setup", "aws-hold", "db-read", "db-tick"} <= need(c), c)

    def test_db_tick_is_not_skipped_by_a_failed_earlier_job_but_not_by_cancel(self):
        cond = str(self.jobs["db-tick"]["if"])
        self.assertIn("!cancelled()", cond)
        self.assertIn("needs.precheck-db.result == 'success'", cond)

    def test_actions_are_pinned_to_the_same_sha_as_deploy_central(self):
        mine = _uses(self.text)
        self.assertTrue(mine)
        theirs = dict(_uses(DEPLOY.read_text(encoding="utf-8")))
        for action, ref in mine:
            self.assertIn(action, ALLOWED_ACTIONS)
            self.assertRegex(ref, r"^[0-9a-f]{40}$", f"{action}@{ref}")
            self.assertEqual(ref, theirs.get(action), action)

    def test_checkout_does_not_persist_credentials(self):
        n = 0
        for name, job in self.jobs.items():
            for step in job.get("steps", []):
                if str(step.get("uses", "")).startswith("actions/checkout@"):
                    n += 1
                    self.assertIs(step.get("with", {}).get("persist-credentials"), False, name)
        self.assertGreaterEqual(n, 1)

    def test_no_expression_inside_run_blocks(self):
        runs = list(_run_blocks(self.w))
        self.assertTrue(runs)
        for name, run in runs:
            self.assertNotIn("${{", run, name)

    def test_the_role_is_assumed_with_a_named_session_and_failure_is_a_result(self):
        for name in AWS_JOBS:
            steps = self.jobs[name]["steps"]
            cred = [s for s in steps if str(s.get("uses", "")).startswith("aws-actions/configure-aws-credentials@")]
            self.assertEqual(len(cred), 1, name)
            self.assertEqual(cred[0]["with"]["role-to-assume"], "${{ vars.REHEARSAL_ROLE_ARN }}", name)
            self.assertEqual(cred[0]["with"]["aws-region"], "ap-northeast-2", name)
            self.assertTrue(cred[0].get("continue-on-error"), name)
            self.assertTrue(cred[0].get("id"), name)

    def test_customer_id_comes_from_the_dev_environment_variable(self):
        for name in ("precheck-db", "db-read", "db-tick"):
            self.assertIn("vars.REHEARSAL_CUSTOMER_ID", yaml.safe_dump(self.jobs[name]), name)
        self.assertNotIn("REHEARSAL_CUSTOMER_ID", yaml.safe_dump({n: self.jobs[n] for n in AWS_JOBS}))

    def test_job_outputs_are_only_validated_values(self):
        # [기존 기대 변경] db-tick may also hand on `paused` (true|false, validated in db.mjs); still no other value crosses jobs.
        allowed = {"db-read": {"incident_id"}, "db-tick": {"paused"}}
        for name, job in self.jobs.items():
            self.assertEqual(set(job.get("outputs", {})), allowed.get(name, set()), name)

    def test_every_job_uploads_its_result_file_even_after_failure(self):
        for name in ALL_JOBS - {"summary"}:
            ups = [s for s in self.jobs[name]["steps"] if str(s.get("uses", "")).startswith("actions/upload-artifact@")]
            self.assertEqual(len(ups), 1, name)
            self.assertIn("always()", str(ups[0].get("if", "")), name)
            self.assertEqual(ups[0]["with"]["name"], f"rehearsal-result-{name}", name)

    def test_summary_job_gets_job_results_through_env(self):
        env = {}
        for step in self.jobs["summary"]["steps"]:
            env.update(step.get("env", {}) or {})
        for n in ALL_JOBS - {"summary"}:
            key = "R_" + n.upper().replace("-", "_")
            self.assertEqual(env.get(key), "${{ needs.%s.result }}" % n, key)


class ResumeWorkflow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = RESUME.read_text(encoding="utf-8")
        cls.w = yaml.safe_load(cls.text)

    def test_manual_only_no_inputs(self):
        on = _on(self.w)
        self.assertEqual(set(on), {"workflow_dispatch"})
        self.assertFalse(on["workflow_dispatch"] and on["workflow_dispatch"].get("inputs"))

    def test_one_dev_job_from_main_without_aws(self):
        self.assertEqual(self.w["permissions"], {"contents": "read"})
        self.assertEqual(len(self.w["jobs"]), 1)
        (name, job), = self.w["jobs"].items()
        self.assertEqual(job["environment"], "dev")
        self.assertIn("github.ref == 'refs/heads/main'", str(job["if"]))
        self.assertIsInstance(job["timeout-minutes"], int)
        body = yaml.safe_dump(job)
        self.assertNotRegex(body, r"id-token|configure-aws-credentials")
        self.assertIn("mask-db-urls.mjs", body)
        self.assertIn(".github/scripts/rehearsal/db.mjs resume", body)

    def test_not_queued_behind_the_e2e_run(self):
        self.assertNotEqual(self.w["concurrency"]["group"], "rehearsal-e2e")

    def test_pinned_actions_and_no_expression_in_run(self):
        theirs = dict(_uses(DEPLOY.read_text(encoding="utf-8")))
        for action, ref in _uses(self.text):
            self.assertRegex(ref, r"^[0-9a-f]{40}$")
            self.assertEqual(ref, theirs.get(action), action)
        for _, run in _run_blocks(self.w):
            self.assertNotIn("${{", run)


if __name__ == "__main__":
    unittest.main()
