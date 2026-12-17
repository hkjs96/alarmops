"""#391 PR-A: deploy-central uses the config file through resolve-config.mjs (D-69). Offline structure tests of the workflow and of
the resolver's parameter table. Written before the implementation (plan391 v3).

What is NOT asserted here on purpose (open decision D5, where the four human-entered values are received): whether those
values come from `vars.*` or `secrets.*`. Only that the names are given to the resolver step through `env:`.
"""

from __future__ import annotations

import json
import re
import subprocess
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
CENTRAL_WF = ROOT / ".github" / "workflows" / "deploy-central.yml"
CONSOLE_WF = ROOT / ".github" / "workflows" / "deploy-console.yml"
CI_WF = ROOT / ".github" / "workflows" / "ci.yml"

HUMAN_KEYS = ["SSO_ALLOWED_DOMAINS", "SES_IDENTITY_ARN", "SES_FROM_ADDRESS", "DLQ_OPS_ROLE_ARN"]
SHA_REF = "${{ needs.gate.outputs.sha }}"


def load(path):
    text = path.read_text(encoding="utf-8")
    return text, yaml.safe_load(text)


def central():
    return load(CENTRAL_WF)


def step_index(steps, pred, what):
    for i, st in enumerate(steps):
        if pred(st):
            return i
    raise AssertionError(f"no step: {what}")


def runs(steps):
    return [st.get("run", "") for st in steps]


def is_creds(st):
    return str(st.get("uses", "")).startswith("aws-actions/configure-aws-credentials")


class CentralShaPinning(unittest.TestCase):
    """Required condition 1: every job after the gate checks out the sha the gate outputs, and checks it is 40 hex first."""

    def setUp(self):
        self.text, self.wf = central()
        self.jobs = self.wf["jobs"]

    def test_gate_outputs_sha(self):
        self.assertEqual(self.jobs["gate"]["outputs"]["sha"], "${{ steps.paths.outputs.sha }}")
        self.assertEqual(self.jobs["gate"]["outputs"]["deploy"], "${{ steps.paths.outputs.deploy }}")

    def test_every_job_after_the_gate_needs_it(self):
        for name in ("build", "checks", "plan", "apply"):
            needs = self.jobs[name]["needs"]
            needs = [needs] if isinstance(needs, str) else needs
            self.assertIn("gate", needs, name)

    def test_checkouts_use_the_gate_sha_and_the_gate_keeps_its_own_ref(self):
        n = 0
        for name, job in self.jobs.items():
            for st in job["steps"]:
                if str(st.get("uses", "")).startswith("actions/checkout"):
                    n += 1
                    want = "${{ github.event.workflow_run.head_sha || github.sha }}" if name == "gate" else SHA_REF
                    self.assertEqual(st["with"]["ref"], want, name)
        self.assertEqual(n, 5)

    def test_first_step_checks_the_sha_before_anything_uses_it(self):
        for name in ("build", "checks", "plan", "apply"):
            first = self.jobs[name]["steps"][0]
            self.assertEqual(first.get("env"), {"SHA": SHA_REF}, name)
            self.assertRegex(first["run"], r"\^\[0-9a-f\]\{40\}\$", name)
            self.assertIn("exit 1", first["run"], name)
            self.assertNotIn("uses", first, name)

    def test_run_name_keeps_its_shape(self):
        self.assertEqual(self.wf["run-name"], "deploy-central ${{ github.event.workflow_run.head_sha || github.sha }}")


class CentralConfigSteps(unittest.TestCase):
    def setUp(self):
        self.text, self.wf = central()
        self.jobs = self.wf["jobs"]
        self.plan = self.jobs["plan"]["steps"]
        self.apply = self.jobs["apply"]["steps"]

    def test_run_blocks_never_interpolate_expressions(self):
        # security recommendation 1: values reach a shell through env: only
        for name, job in self.jobs.items():
            for st in job["steps"]:
                self.assertNotIn("${{", st.get("run", ""), f"{name}: {st.get('name')}")

    def test_checker_runs_again_before_any_credentials(self):
        # security recommendation 3: the file at the deployed sha is checked again, before AWS credentials exist
        for name in ("checks", "plan"):
            steps = self.jobs[name]["steps"]
            i = step_index(steps, lambda st: "check-config.mjs" in st.get("run", ""), f"{name} check-config")
            if name == "plan":
                self.assertLess(i, step_index(steps, is_creds, "credentials"))
        self.assertIn("node .github/scripts/check-config.mjs", " ".join(runs(self.jobs["checks"]["steps"])))

    def test_resolver_runs_in_plan_before_credentials_with_env_only(self):
        i = step_index(self.plan, lambda st: "resolve-config.mjs central" in st.get("run", ""), "resolve")
        self.assertLess(i, step_index(self.plan, is_creds, "credentials"))
        st = self.plan[i]
        self.assertIn("--config \"$CONFIG_FILE\"", st["run"])
        self.assertIn("--out", st["run"])
        env = st["env"]
        for k in HUMAN_KEYS + ["ALARM_TOPIC_ARN", "CENTRAL_BUS_NAME", "REMEDIATION_EXECUTION", "CENTRAL_DEPLOY_ROLE_ARN"]:
            self.assertIn(k, env, k)
        # D5 is open: the source of the values is not asserted, only that each name is an env entry of this step
        self.assertEqual(self.wf["env"]["CONFIG_FILE"], "config/dev.json")

    def test_change_set_is_created_from_the_params_file(self):
        i_res = step_index(self.plan, lambda st: "resolve-config.mjs central" in st.get("run", ""), "resolve")
        i_sam = step_index(self.plan, lambda st: "sam deploy" in st.get("run", ""), "sam deploy")
        self.assertLess(i_res, i_sam)
        run = self.plan[i_sam]["run"]
        self.assertIn("mapfile", run)
        # the old conditional pattern is gone: a cleared variable must not mean "parameter not passed"
        self.assertNotIn('[ -n "$', run)
        self.assertNotRegex(run, r'params\+=\("(SesIdentityArn|SsoAllowedDomains|AlarmTopicArn|CentralBusName|DlqOpsRoleArn|RemediationExecution)=')
        # S2 (sam parameter-overrides parser, offline check of aws-sam-cli 1.175): `Key=` is refused, `Key=""` is accepted
        self.assertRegex(run, r'""')
        for k in ("SES_IDENTITY_ARN", "SSO_ALLOWED_DOMAINS", "DLQ_OPS_ROLE_ARN", "ALARM_TOPIC_ARN", "REMEDIATION_EXECUTION"):
            self.assertNotIn(k, self.plan[i_sam].get("env", {}), k)  # the resolver step owns them now
        for fixed in ("VercelOidcProviderArn", "VercelTeamSlug", "VercelProjectName"):
            self.assertIn(fixed, run)

    def test_plan_compares_the_change_set_with_the_resolver_file(self):
        i_cs = step_index(self.plan, lambda st: st.get("id") == "cs", "change set summary")
        i_cmp = step_index(self.plan, lambda st: "resolve-config.mjs compare" in st.get("run", ""), "compare")
        self.assertGreater(i_cmp, i_cs)
        run = self.plan[i_cmp]["run"]
        self.assertIn("describe-change-set", run)
        self.assertIn("--query Parameters", run)

    def test_apply_verifies_the_change_set_before_executing_it_and_does_not_resolve_again(self):
        i_ver = step_index(self.apply, lambda st: "resolve-config.mjs verify" in st.get("run", ""), "verify")
        i_exec = step_index(self.apply, lambda st: "execute-change-set" in st.get("run", ""), "execute")
        i_code = step_index(self.apply, lambda st: "check-zip" in st.get("run", ""), "code check")
        self.assertLess(i_code, i_ver)
        self.assertLess(i_ver, i_exec)
        run = self.apply[i_ver]["run"]
        self.assertIn("describe-change-set", run)
        self.assertIn("--query Parameters", run)
        self.assertIn("processed.json", run)  # the template parameter list comes from the processed template of the change set
        all_apply = " ".join(runs(self.apply))
        self.assertNotIn("resolve-config.mjs central", all_apply)
        self.assertNotIn("digest", all_apply.lower())
        for st in self.apply:
            for k in HUMAN_KEYS:
                self.assertNotIn(k, st.get("env", {}), f"apply must not read the human variable {k} again")

    def test_no_hash_or_digest_anywhere_in_the_workflow(self):
        # B1: a hash of values that hold a domain or an account id can be guessed back
        self.assertNotRegex(self.text.lower(), r"config[_-]?digest|params[_-]?digest|params_sha|sha256sum[^\n]*params")


class CentralGatePaths(unittest.TestCase):
    def rx(self, path):
        text = path.read_text(encoding="utf-8")
        m = re.search(r"deploy_gate\.py [a-z.-]+ [a-z]+ '([^']+)'", text)
        return re.compile(m.group(1))

    def test_central_regex(self):
        rx = self.rx(CENTRAL_WF)
        for f in ("config/dev.json", "config/prod.json", ".github/scripts/resolve-config.mjs", ".github/scripts/check-config.mjs",
                  ".github/scripts/config-schema.mjs"):
            self.assertTrue(rx.search(f), f)
        self.assertFalse(rx.search("docs/CONFIG-VARIABLES.md"))

    def test_console_regex_also_deploys_on_config(self):
        rx = self.rx(CONSOLE_WF)
        for f in ("config/dev.json", ".github/scripts/resolve-config.mjs", ".github/scripts/check-config.mjs", ".github/scripts/config-schema.mjs"):
            self.assertTrue(rx.search(f), f)
        self.assertFalse(rx.search("docs/CONFIG-VARIABLES.md"))


class ResolverTable(unittest.TestCase):
    """Required condition 4: the explicit defaults are the template defaults."""

    @classmethod
    def setUpClass(cls):
        out = subprocess.run(
            ["node", "--input-type=module", "-e",
             "import {CENTRAL_PARAMS} from './.github/scripts/resolve-config.mjs'; console.log(JSON.stringify(CENTRAL_PARAMS));"],
            cwd=ROOT, capture_output=True, text=True)
        assert out.returncode == 0, out.stderr
        cls.table = json.loads(out.stdout)
        class L(yaml.SafeLoader):
            pass
        L.add_multi_constructor("!", lambda loader, suffix, node: None)
        cls.template = yaml.load((ROOT / "infra" / "aws" / "central.yaml").read_text(encoding="utf-8"), Loader=L)

    def test_seven_entries_with_template_defaults(self):
        self.assertEqual([e["param"] for e in self.table],
                         ["SesIdentityArn", "SesFromAddress", "SsoAllowedDomains", "AlarmTopicArn", "CentralBusName", "DlqOpsRoleArn", "RemediationExecution"])
        for e in self.table:
            self.assertEqual(self.template["Parameters"][e["param"]]["Default"], e["def"], e["param"])

    def test_empty_default_only_where_the_template_pattern_allows_it(self):
        for e in self.table:
            pattern = self.template["Parameters"][e["param"]].get("AllowedPattern")
            if e["def"] == "" and pattern:
                self.assertRegex("", pattern, e["param"])

    def test_keys_are_the_config_keys(self):
        self.assertEqual({e["key"] for e in self.table},
                         {"SES_IDENTITY_ARN", "SES_FROM_ADDRESS", "SSO_ALLOWED_DOMAINS", "ALARM_TOPIC_ARN", "CENTRAL_BUS_NAME", "DLQ_OPS_ROLE_ARN", "REMEDIATION_EXECUTION"})


class CiRunsTheNewTests(unittest.TestCase):
    def test_node_test_list_has_the_new_files(self):
        _, wf = load(CI_WF)
        runs_ = " ".join(st.get("run", "") for st in wf["jobs"]["infra"]["steps"])
        for f in ("resolve-config.test.mjs", "config-schema-human-digits.test.mjs"):
            self.assertIn(f".github/scripts/{f}", runs_)


if __name__ == "__main__":
    unittest.main()
