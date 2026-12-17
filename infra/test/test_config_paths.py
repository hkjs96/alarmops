"""config/production.json is a deploy path and a human-reviewed path (D-69, issue #333 PR A).
The regexes of the two deploy gates must match it and the new scripts (a missed regex means a merged change that never
deploys), the risk classifier must call it human, CODEOWNERS must name it. Offline. Run from the repo root:
python -m unittest discover -s infra/test -v
"""
from __future__ import annotations

import importlib.util
import re
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("pr_risk", REPO / ".github" / "scripts" / "pr_risk.py")
pr_risk = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pr_risk)


def gate_regex(workflow: str) -> re.Pattern:
    text = (REPO / ".github" / "workflows" / workflow).read_text(encoding="utf-8")
    m = re.search(r"deploy_gate\.py \S+ \S+ '([^']+)'", text)
    assert m, workflow
    return re.compile(m.group(1))


class DeployGates(unittest.TestCase):
    def test_central_gate_matches_config_and_its_checker(self):
        rx = gate_regex("deploy-central.yml")
        for p in ("config/production.json", "config/schema.json", ".github/scripts/config-check.mjs"):
            self.assertTrue(rx.search(p), p)
        for p in ("docs/GO-LIVE.md", "config-notes.md"):
            self.assertFalse(rx.search(p), p)

    def test_console_gate_matches_config_and_both_scripts(self):
        rx = gate_regex("deploy-console.yml")
        for p in ("config/production.json", "config/schema.json", ".github/scripts/config-check.mjs", ".github/scripts/console-config.mjs"):
            self.assertTrue(rx.search(p), p)
        for p in ("docs/GO-LIVE.md", "config-notes.md"):
            self.assertFalse(rx.search(p), p)

    def test_existing_paths_still_match(self):
        c = gate_regex("deploy-console.yml")
        for p in ("apps/console/src/a.ts", "packages/api/src/a.ts", "tools/vercel-cli/package.json", ".github/scripts/smoke-console.mjs", ".github/workflows/deploy-console.yml"):
            self.assertTrue(c.search(p), p)
        d = gate_regex("deploy-central.yml")
        for p in ("infra/aws/central.yaml", "services/ingest/x.ts", ".github/scripts/bundle_manifest.py"):
            self.assertTrue(d.search(p), p)


class Risk(unittest.TestCase):
    def test_config_is_always_human(self):
        for p in ("config/production.json", "config/schema.json", "config/notes.md", "config/x/y.txt"):
            for status in ("A", "M"):
                res = pr_risk.classify([(status, p)], {p: ("000000" if status == "A" else "100644", "100644")})
                self.assertEqual(res[0], "human", p)
                self.assertEqual(res[1][0]["rule"], "always-human", p)
                self.assertIn("config/**", res[1][0]["detail"])


class Owners(unittest.TestCase):
    def test_codeowners(self):
        lines = (REPO / ".github" / "CODEOWNERS").read_text(encoding="utf-8").splitlines()
        for p in ("/config/", "/config/schema.json", "/.github/scripts/config-check.mjs", "/.github/scripts/console-config.mjs"):
            self.assertTrue(any(l.startswith(p + " ") and "@hkjs96" in l for l in lines), p)


if __name__ == "__main__":
    unittest.main()
