"""deploy-console applies config/<env>.json to Vercel before it pulls (D-69, issue #412).

Written from the acceptance criteria, before the implementation: the expected shape comes from the criteria, not from the
workflow's current text. Static checks of deploy-console.yml and ci.yml; the script's behaviour is in
.github/scripts/console-config.test.mjs. Offline. Run from the repo root:  python -m unittest discover -s infra/test -v

Fixed by these tests (the implementation must follow), in the deploy job:
  order   check-config < console-config < Pull < check-console-deploy-env < strip-deploy-env < build < deploy
  step    name `Apply console config to Vercel`; env exactly VERCEL_TOKEN / VERCEL_ORG_ID / VERCEL_PROJECT_ID, each ${{ secrets.<same name> }};
          run exactly `node .github/scripts/console-config.mjs --config config/dev.json`; no `if`, no `continue-on-error`.
  check   a step named `Check the config files` runs `node .github/scripts/check-config.mjs` and has no VERCEL_TOKEN.
  gate    the deploy_gate.py path regex also matches config/dev.json, config/prod.json and the three scripts, not docs/CONFIG-VARIABLES.md.
"""

from __future__ import annotations

import re
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"
TEXT = (WORKFLOWS / "deploy-console.yml").read_text(encoding="utf-8")
WF = yaml.safe_load(TEXT)
STEPS = WF["jobs"]["deploy"]["steps"]

APPLY = "Apply console config to Vercel"
CHECK = "Check the config files"


def by_name(name):
    found = [s for s in STEPS if s.get("name") == name]
    assert len(found) == 1, f"expected exactly one step named {name!r}, found {len(found)}"
    return found[0]


def index_of(pred, what):
    for i, s in enumerate(STEPS):
        if pred(s):
            return i
    raise AssertionError(f"no step: {what}")


class ConsoleGateRegex(unittest.TestCase):
    def regex(self):
        return re.compile(re.search(r"deploy_gate\.py deploy-console\.yml deploy '([^']+)'", TEXT).group(1))

    def test_config_and_its_scripts_deploy_but_the_document_does_not(self):
        rx = self.regex()
        for f in (
            "config/dev.json", "config/prod.json",
            ".github/scripts/console-config.mjs", ".github/scripts/config-schema.mjs", ".github/scripts/check-config.mjs",
            ".github/scripts/entry-guard.mjs",
            # still matched as before
            "apps/console/x.ts", "packages/design-system/x.ts", "tools/vercel-cli/package.json", "package.json", ".github/workflows/deploy-console.yml",
            ".github/scripts/check-console-deploy-env.mjs", ".github/scripts/strip-deploy-env.mjs", ".github/scripts/smoke-console.mjs", ".github/scripts/rollback-console.mjs",
        ):
            self.assertTrue(rx.search(f), f)
        for f in ("docs/CONFIG-VARIABLES.md", "docs/SETUP-VERCEL.md", "services/ingest/x.ts", "infra/aws/central.yaml"):
            self.assertFalse(rx.search(f), f)


class ConsoleConfigStep(unittest.TestCase):
    def test_step_order(self):
        i_check = index_of(lambda s: s.get("name") == CHECK, CHECK)
        i_apply = index_of(lambda s: s.get("name") == APPLY, APPLY)
        i_pull = index_of(lambda s: re.search(r"\bpull\b", s.get("run", "")) and "VERCEL_BIN" in s.get("run", ""), "pull")
        i_env = index_of(lambda s: "check-console-deploy-env.mjs" in s.get("run", ""), "check-console-deploy-env")
        i_strip = index_of(lambda s: "strip-deploy-env.mjs" in s.get("run", ""), "strip-deploy-env")
        i_build = index_of(lambda s: re.search(r"\bbuild --prod\b", s.get("run", "")), "build")
        i_deploy = index_of(lambda s: s.get("id") == "deploy", "deploy")
        self.assertLess(i_check, i_apply)
        self.assertLess(i_apply, i_pull)
        self.assertLess(i_pull, i_env)
        self.assertLess(i_env, i_strip)
        self.assertLess(i_strip, i_build)
        self.assertLess(i_build, i_deploy)

    def test_apply_step_env_run_and_flags(self):
        st = by_name(APPLY)
        self.assertEqual(
            st["env"],
            {
                "VERCEL_TOKEN": "${{ secrets.VERCEL_TOKEN }}",
                "VERCEL_ORG_ID": "${{ secrets.VERCEL_ORG_ID }}",
                "VERCEL_PROJECT_ID": "${{ secrets.VERCEL_PROJECT_ID }}",
            },
        )
        self.assertEqual(st["run"].strip(), "node .github/scripts/console-config.mjs --config config/dev.json")
        self.assertNotIn("${{", st["run"])
        self.assertNotIn("if", st)
        self.assertNotIn("continue-on-error", st)

    def test_check_step_has_no_token(self):
        st = by_name(CHECK)
        self.assertNotIn("VERCEL_TOKEN", st.get("env") or {})
        self.assertNotIn("secrets.", str(st))
        self.assertRegex(st["run"], r"(^|\s)node \.github/scripts/check-config\.mjs(\s|$)")

    def test_failure_steps_are_unchanged_and_do_not_mention_console_config(self):
        expected = {
            "Look at production after a failed deploy": "failure() && steps.deploy.outcome == 'failure' && steps.previous.outputs.prev_id != ''",
            "Put the previous deployment back (smoke check or deploy failed)":
                "failure() && (steps.smoke.outcome == 'failure' || (steps.deploy.outcome == 'failure' && steps.previous.outputs.prev_id != ''))",
            "Smoke check again on the restored deployment": "failure() && steps.rollback.outcome == 'success'",
            "Fail the run after a rollback": "failure() && steps.rollback.outcome == 'success'",
        }
        for name, cond in expected.items():
            st = by_name(name)
            self.assertEqual(st["if"], cond, name)
            self.assertNotIn("console-config", st["if"], name)
        self.assertEqual(STEPS[-1].get("if"), "always()")

    def test_token_steps_in_order_and_only_cli_runs_with_the_token(self):
        with_token = [s.get("name") for s in STEPS if "VERCEL_TOKEN" in (s.get("env") or {})]
        self.assertEqual(
            with_token,
            [
                "Check the Vercel settings are present",
                APPLY,
                "Pull the production environment from Vercel",
                "Record the current production deployment",
                "Deploy the prebuilt output",
                "Look at production after a failed deploy",
                "Put the previous deployment back (smoke check or deploy failed)",
            ],
        )
        for st in STEPS:
            if st.get("name") not in with_token or st["name"] in ("Check the Vercel settings are present", APPLY):
                continue
            self.assertNotRegex(st["run"], r"\bnode\b|\bnpm\b|\bnpx\b", st["name"])

    def test_strip_runs_before_build(self):
        i_strip = index_of(lambda s: "strip-deploy-env.mjs" in s.get("run", ""), "strip")
        i_build = index_of(lambda s: re.search(r"\bbuild --prod\b", s.get("run", "")), "build")
        self.assertLess(i_strip, i_build)


class CiRunsConsoleConfigTests(unittest.TestCase):
    def test_infra_job_node_test_list_has_the_console_config_tests(self):
        ci = yaml.safe_load((WORKFLOWS / "ci.yml").read_text(encoding="utf-8"))
        runs = [s.get("run", "") for s in ci["jobs"]["infra"]["steps"] if s.get("run", "").startswith("node --test .github/scripts/")]
        self.assertEqual(len(runs), 1)
        self.assertIn(".github/scripts/console-config.test.mjs", runs[0].split())


if __name__ == "__main__":
    unittest.main()
