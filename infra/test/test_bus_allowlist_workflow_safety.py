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


def script_test_lists(ci):
    """job name -> tokens of the `node --test` line that runs the .github/scripts tests (one line per job at most)."""
    out = {}
    for name, job in ci["jobs"].items():
        for s in job.get("steps", []):
            run = str(s.get("run", ""))
            if "node --test" in run and ".github/scripts/" in run:
                assert name not in out, f"two script test lines in {name}"
                out[name] = run.split()
    return out


class CiLists(unittest.TestCase):
    # [기존 기대 변경 #450] the script tests run in one job only: bus-policy-cli.test.mjs belongs to the infra job, not to db.
    def test_new_node_test_is_in_the_infra_list_only(self):
        ci = yaml.safe_load(CI.read_text(encoding="utf-8"))
        lists = script_test_lists(ci)
        self.assertEqual(sorted(lists), ["db", "infra"])
        self.assertIn(".github/scripts/bus-policy-cli.test.mjs", lists["infra"])
        self.assertNotIn(".github/scripts/bus-policy-cli.test.mjs", lists["db"])


if __name__ == "__main__":
    unittest.main()
