"""CI wiring of the config check (D-69, issue #333): ci.yml runs it, its header table lists the paths, and the risk
classifier keeps config and the two config documents with a person. Expected answers come from the acceptance criteria,
not from the scripts' output. Offline. Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import importlib.util
import re
import unittest
from pathlib import Path

import yaml

REPO = Path(__file__).resolve().parents[2]
CI = REPO / ".github" / "workflows" / "ci.yml"
SCRIPT = REPO / ".github" / "scripts" / "pr_risk.py"

_spec = importlib.util.spec_from_file_location("pr_risk_wiring", SCRIPT)
pr_risk = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pr_risk)


def classify(files):
    raw = {p: ("000000" if s == "A" else "100644", "100644") for s, p in files}
    return pr_risk.classify(files, raw)


class CiWorkflow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = CI.read_text(encoding="utf-8")
        cls.infra_steps = yaml.safe_load(cls.text)["jobs"]["infra"]["steps"]

    def test_infra_job_node_test_list_has_the_checker_tests(self):
        runs = [s.get("run", "") for s in self.infra_steps if "node --test" in s.get("run", "")]
        self.assertTrue(runs, "infra job has no node --test step")
        self.assertTrue(any(".github/scripts/check-config.test.mjs" in r for r in runs), runs)

    def test_infra_job_runs_the_checker_on_the_repository(self):
        runs = [s.get("run", "") for s in self.infra_steps]
        self.assertTrue(any(re.search(r"(^|\s)node \.github/scripts/check-config\.mjs(\s|$)", r) for r in runs), runs)

    def test_header_table_lists_config_and_the_two_docs(self):
        header = self.text.split("\non:", 1)[0]
        for name in ("config/**", "docs/SETUP-VERCEL.md", "docs/CONFIG-VARIABLES.md"):
            self.assertRegex(header, re.escape(name) + r"[^\n]*->\s*infra", name)


class RiskClassifier(unittest.TestCase):
    def test_config_documents_modified_are_human(self):
        for p in ("docs/SETUP-VERCEL.md", "docs/CONFIG-VARIABLES.md"):
            self.assertEqual(classify([("M", p)])[0], "human", p)

    def test_config_file_is_human(self):
        for st in ("M", "A"):
            self.assertEqual(classify([(st, "config/dev.json")])[0], "human", st)

    def test_config_file_rule_is_always_human(self):
        for st in ("M", "A", "D"):
            risk, reasons = classify([(st, "config/dev.json")])
            self.assertEqual(risk, "human", st)
            self.assertEqual([r["rule"] for r in reasons], ["always-human"], (st, reasons))

    def test_a_config_document_makes_a_mixed_change_human(self):
        self.assertEqual(classify([("M", "docs/research/a.md"), ("M", "docs/SETUP-VERCEL.md")])[0], "human")


if __name__ == "__main__":
    unittest.main()


class CodeOwners(unittest.TestCase):
    def test_config_paths_have_the_same_owner_as_the_infra_entries(self):
        lines = (REPO / ".github" / "CODEOWNERS").read_text(encoding="utf-8").splitlines()
        owners = {}
        for ln in lines:
            parts = ln.split()
            if parts and not ln.startswith("#"):
                owners[parts[0]] = parts[1:]
        for path in ("/config/", "/docs/CONFIG-VARIABLES.md", "/docs/SETUP-VERCEL.md"):
            self.assertIn(path, owners)
            self.assertEqual(owners[path], owners["/infra/"], path)
