"""The manual bus-allowlist workflow must not turn a failed read into an empty bus policy and must re-check around its write
(D-68, #327). Static checks on the workflow; the behaviour is in .github/scripts/bus-policy-cli.test.mjs."""
import pathlib
import unittest

import yaml

REPO = pathlib.Path(__file__).resolve().parents[2]
WORKFLOW = REPO / ".github" / "workflows" / "bus-allowlist.yml"
CI = REPO / ".github" / "workflows" / "ci.yml"


def code_lines(text):
    return [l for l in text.splitlines() if not l.strip().startswith("#")]


class WorkflowReads(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = WORKFLOW.read_text(encoding="utf-8")
        cls.steps = {s["name"]: s.get("run", "") for s in yaml.safe_load(cls.text)["jobs"]["update"]["steps"] if "name" in s}

    def test_no_aws_call_swallows_its_failure(self):
        for line in code_lines(self.text):
            if "aws " in line or "aws\t" in line:
                self.assertNotIn("|| true", line, line)
        self.assertNotIn("|| true", "\n".join(code_lines(self.text)))

    def test_policy_is_reread_before_the_write_and_compared(self):
        run = self.steps["Write the bus policy"]
        self.assertIn("check-unchanged", run)
        self.assertLess(run.index("describe-event-bus"), run.index("check-unchanged"))
        self.assertLess(run.index("check-unchanged"), run.index("put-permission"))
        self.assertLess(run.index("check-unchanged"), run.index("remove-permission"))

    def test_verify_compares_with_what_was_written(self):
        run = self.steps["Verify the bus policy"]
        self.assertIn("WRITTEN_FILE", run)
        self.assertIn("policy-after.json", run)


class CiLists(unittest.TestCase):
    def test_new_node_test_is_in_both_lists(self):
        ci = yaml.safe_load(CI.read_text(encoding="utf-8"))
        runs = [s["run"] for job in ci["jobs"].values() for s in job.get("steps", [])
                if "node --test" in str(s.get("run", "")) and "register-tick.test.mjs" in str(s.get("run", ""))]
        self.assertEqual(len(runs), 2)
        for r in runs:
            self.assertIn(".github/scripts/bus-policy-cli.test.mjs", r.split())


if __name__ == "__main__":
    unittest.main()
