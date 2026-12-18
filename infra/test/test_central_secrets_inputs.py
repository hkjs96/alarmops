"""deploy-central reads the company-domain keys from environment secrets (#424, decision of 12/18 in #391).

Written before the implementation. Static checks of .github/workflows/deploy-central.yml and of the setup script. The resolver's
behaviour is in .github/scripts/central-params-secrets.test.mjs. Offline. Run from the repo root: python3 -m unittest discover -s infra/test

Fixed here:
  (d) no step `env:`/`with:` of any job contains `vars.<KEY>` for SSO_ALLOWED_DOMAINS, SES_IDENTITY_ARN, SES_FROM_ADDRESS (a public
      log prints the step header before ::add-mask::). The resolver step gets `SECRET_<KEY>: ${{ secrets.<KEY> }}`.
  a leftover variable is seen only through a step whose `if:` tests `vars.<KEY> != ''` and whose run sets LEGACY_VAR_<KEY>=1 in
      GITHUB_ENV; its run string interpolates nothing.
  the setup script refuses --var for these names and points to `gh secret set`.
"""

from __future__ import annotations

import re
import subprocess
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
TEXT = (ROOT / ".github" / "workflows" / "deploy-central.yml").read_text(encoding="utf-8")
WF = yaml.safe_load(TEXT)
KEYS = ["SSO_ALLOWED_DOMAINS", "SES_IDENTITY_ARN", "SES_FROM_ADDRESS"]
PLAN = WF["jobs"]["plan"]["steps"]


def blob(v) -> str:
    return yaml.safe_dump(v)


class Workflow(unittest.TestCase):
    def test_no_step_env_or_with_carries_these_variables(self):  # (d)
        for job, body in WF["jobs"].items():
            for st in body["steps"]:
                for field in ("env", "with"):
                    text = blob(st.get(field, {}))
                    for k in KEYS:
                        self.assertNotRegex(text, rf"vars\.{k}\b", f"{job}: {st.get('name')}: {field}")
        for k in KEYS:
            self.assertNotRegex(blob(WF.get("env", {})), rf"vars\.{k}\b")
            for job in WF["jobs"].values():
                self.assertNotRegex(blob(job.get("env", {})), rf"vars\.{k}\b")

    def test_resolver_step_gets_secrets(self):
        res = next(s for s in PLAN if "central-params.mjs" in s.get("run", ""))
        for k in KEYS:
            self.assertEqual(res["env"].get(f"SECRET_{k}"), "${{ secrets.%s }}" % k, k)
            self.assertNotIn(f"VAR_{k}", res["env"], k)
        self.assertEqual(len([k for k in res["env"] if k.startswith("VAR_")]), 7)

    def test_leftover_variable_is_flagged_by_if_only(self):
        for k in KEYS:
            steps = [s for s in PLAN if f"LEGACY_VAR_{k}" in s.get("run", "")]
            self.assertEqual(len(steps), 1, k)
            st = steps[0]
            self.assertRegex(str(st.get("if")), rf"vars\.{k}\s*!=\s*''")
            self.assertNotIn("${{", st["run"])
            self.assertIn("GITHUB_ENV", st["run"])
            self.assertNotIn(f"vars.{k}", blob(st.get("env", {})))
            order = [s.get("run", "") for s in PLAN]
            self.assertLess(PLAN.index(st), next(i for i, r in enumerate(order) if "central-params.mjs" in r))

    def test_no_run_string_interpolates_secrets_or_variables(self):
        for job, body in WF["jobs"].items():
            for st in body["steps"]:
                self.assertIsNone(re.search(r"\$\{\{\s*(vars|secrets)\b", st.get("run", "")), f"{job}: {st.get('name')}")


class SetupScript(unittest.TestCase):
    def test_refuses_var_for_secret_keys(self):
        script = ROOT / "infra" / "scripts" / "setup-github-environments.sh"
        for k in KEYS:
            r = subprocess.run(["bash", str(script), "--repo", "example/repo", "--reviewer", "someone", "--dry-run", "--var", f"central:{k}=zq-example.com"],
                               capture_output=True, text=True, cwd=ROOT)
            out = r.stdout + r.stderr
            self.assertNotEqual(r.returncode, 0, out)
            self.assertIn(f"gh secret set {k}", out)
            self.assertIn("--env central", out)
            self.assertNotIn("zq-example", out)


if __name__ == "__main__":
    unittest.main()
