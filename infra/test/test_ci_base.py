"""Tests for .github/scripts/ci_base.py: which commit a push to main is diffed against (last SUCCESSFUL ci run)."""
import importlib.util
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / ".github" / "scripts" / "ci_base.py"
spec = importlib.util.spec_from_file_location("ci_base", SCRIPT)
cb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cb)

A, B, C = "a" * 40, "b" * 40, "c" * 40
ZERO = "0" * 40


def run(i, sha, conclusion="success", event="push", branch="main"):
    return {"id": i, "head_sha": sha, "conclusion": conclusion, "event": event, "head_branch": branch}


class PickBase(unittest.TestCase):
    def test_newest_successful_push_run_wins(self):
        self.assertEqual(cb.pick_base([run(3, C, "cancelled"), run(2, B), run(1, A)], current_run_id=4), B)

    def test_cancelled_and_failed_runs_are_never_a_base(self):
        # the bug: before..after skipped the work of a cancelled run
        self.assertEqual(cb.pick_base([run(3, C, "cancelled"), run(2, B, "failure"), run(1, A)], 4), A)

    def test_current_run_is_excluded(self):
        self.assertEqual(cb.pick_base([run(4, C), run(1, A)], current_run_id="4"), A)

    def test_only_push_runs_on_main(self):
        self.assertIsNone(cb.pick_base([run(2, B, event="pull_request"), run(1, A, branch="feature")], 9))

    def test_malformed_sha_and_empty_list(self):
        self.assertIsNone(cb.pick_base([run(1, "xyz")], 9))
        self.assertIsNone(cb.pick_base([], 9))


class Main(unittest.TestCase):
    ENV = {"EVENT_NAME": "push", "BASE_SHA": C, "GITHUB_REPOSITORY": "o/r", "GITHUB_RUN_ID": "9"}

    def go(self, env, runs=None, boom=False):
        out = tempfile.NamedTemporaryFile("r+", delete=False)

        def fake(path):
            if boom:
                raise RuntimeError("api down")
            self.assertIn("workflows/ci.yml/runs", path)
            self.assertIn("branch=main", path)
            self.assertIn("status=success", path)
            return {"workflow_runs": runs}

        cb.main({**env, "GITHUB_OUTPUT": out.name}, gh_json=fake)
        return Path(out.name).read_text().strip()

    def test_pull_request_keeps_its_base(self):
        self.assertEqual(self.go({"EVENT_NAME": "pull_request", "BASE_SHA": A}, boom=True), f"sha={A}")

    def test_push_uses_last_successful_run(self):
        self.assertEqual(self.go(self.ENV, [run(2, B), run(1, A)]), f"sha={B}")

    def test_push_without_a_successful_run_runs_everything(self):
        self.assertEqual(self.go(self.ENV, []), f"sha={ZERO}")

    def test_api_failure_runs_everything(self):
        self.assertEqual(self.go(self.ENV, boom=True), f"sha={ZERO}")


class Workflow(unittest.TestCase):
    text = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")

    def test_changes_job_uses_the_base_step_not_event_before(self):
        self.assertNotIn("github.event.before", self.text)
        self.assertIn("ci_base.py", self.text)
        self.assertIn("actions: read", self.text)

    def test_test_edit_warning_step_on_pull_request(self):
        self.assertIn("warn-test-edits.mjs", self.text)
        self.assertNotIn("test-change-approved", self.text)  # warning only, never a gate


class DeployCentralGate(unittest.TestCase):
    def test_gate_regex_covers_the_packages_the_lambdas_bundle(self):
        import re
        text = (ROOT / ".github" / "workflows" / "deploy-central.yml").read_text(encoding="utf-8")
        rx = re.compile(re.search(r"deploy_gate\.py deploy-central\.yml apply '([^']+)'", text).group(1))
        # services/ingest bundles @alarmops/store-sql, which pulls in @alarmops/api and @alarmops/core
        for f in ("packages/store-sql/src/x.ts", "packages/api/src/x.ts", "packages/core/src/x.ts"):
            self.assertTrue(rx.search(f), f)
        self.assertFalse(rx.search("packages/design-system/src/x.ts"))


class Dependabot(unittest.TestCase):
    def test_root_npm_workspace_weekly(self):
        text = (ROOT / ".github" / "dependabot.yml").read_text(encoding="utf-8")
        self.assertRegex(text, r"package-ecosystem: npm\n\s+directory: /\n\s+schedule:\n\s+interval: weekly")


if __name__ == "__main__":
    unittest.main()
