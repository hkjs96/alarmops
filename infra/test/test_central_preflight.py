"""Pre-flight check of the central setup: .github/workflows/preflight.yml and infra/preflight/preflight-role.yaml.

Expected values come from the issue criteria (workflow shape, trust policy, four read actions), never from the files' own
output. Offline; needs PyYAML. Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import fnmatch
import re
import shutil
import subprocess
import unittest
from pathlib import Path

import yaml

INFRA = Path(__file__).resolve().parents[1]
REPO = INFRA.parent
WORKFLOW = REPO / ".github" / "workflows" / "preflight.yml"
ROLE = INFRA / "preflight" / "preflight-role.yaml"
BOOTSTRAP = INFRA / "aws" / "central-bootstrap.yaml"
CI = REPO / ".github" / "workflows" / "ci.yml"
ACCOUNT, REGION = "123456789012", "ap-northeast-2"
ROLE_NAME = "AlarmOpsPreflight-Read"
EXPECTED_ACTIONS = {"cloudwatch:DescribeAlarms", "secretsmanager:DescribeSecret", "sns:ListSubscriptionsByTopic", "ses:ListEmailIdentities"}


def _load(path: Path) -> dict:
    class L(yaml.SafeLoader):
        pass

    def tag(loader, suffix, node):
        if isinstance(node, yaml.ScalarNode):
            val = loader.construct_scalar(node)
        elif isinstance(node, yaml.SequenceNode):
            val = loader.construct_sequence(node, deep=True)
        else:
            val = loader.construct_mapping(node, deep=True)
        return {("Ref" if suffix == "Ref" else f"Fn::{suffix}"): val}

    L.add_multi_constructor("!", tag)
    return yaml.load(path.read_text(encoding="utf-8"), Loader=L)


def _list(v):
    return v if isinstance(v, list) else [v]


class PreflightWorkflow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.w = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
        cls.jobs = cls.w["jobs"]

    def test_only_manual_trigger_without_inputs(self):
        on = self.w.get("on", self.w.get(True))  # PyYAML reads the key `on` as True
        self.assertEqual(set(on) if isinstance(on, dict) else set(_list(on)), {"workflow_dispatch"})
        wd = on["workflow_dispatch"] if isinstance(on, dict) else None
        self.assertFalse(wd and wd.get("inputs"), "workflow_dispatch has no inputs")

    def test_top_level_permissions_empty(self):
        self.assertEqual(self.w["permissions"], {})

    def test_three_jobs_environments_and_permissions(self):
        self.assertEqual(set(self.jobs), {"vars", "db", "aws"})
        expect = {
            "vars": ("central", {"contents": "read"}),
            "db": ("dev", {"contents": "read"}),
            "aws": ("preflight", {"contents": "read", "id-token": "write"}),
        }
        for name, (env, perms) in expect.items():
            job = self.jobs[name]
            e = job["environment"]
            self.assertEqual(e["name"] if isinstance(e, dict) else e, env, name)
            self.assertEqual(job["permissions"], perms, name)

    def test_id_token_only_in_aws_job(self):
        for name, job in self.jobs.items():
            has = "id-token" in (job.get("permissions") or {})
            self.assertEqual(has, name == "aws", name)
        self.assertNotIn("id-token", self.w["permissions"])

    def test_ci_runs_the_preflight_tests_and_lints_the_role(self):
        ci = CI.read_text(encoding="utf-8")
        infra_job = ci[ci.index("\n  infra:") : ci.index("\n  e2e:")]
        runs = [l.strip() for l in infra_job.splitlines() if l.strip().startswith(("run:", "- run:"))]
        runs = [re.sub(r"^(-\s*)?run:\s*", "", l) for l in runs]
        node = [l for l in runs if l.startswith("node --test")]
        self.assertTrue(any(".github/scripts/preflight-*.test.mjs" in l for l in node), node)
        lint = [l for l in runs if "cfn-lint" in l and "infra/" in l]
        self.assertTrue(any("infra/preflight/preflight-role.yaml" in l for l in lint), lint)


class PreflightRole(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.t = _load(ROLE)
        roles = [r for r in cls.t["Resources"].values() if r["Type"] == "AWS::IAM::Role"]
        assert len(roles) == 1, "exactly one role"
        cls.role = roles[0]["Properties"]

    def test_trust_policy(self):
        st = self.role["AssumeRolePolicyDocument"]["Statement"]
        self.assertEqual(len(st), 1)
        s = st[0]
        self.assertEqual(s["Effect"], "Allow")
        self.assertEqual(s["Principal"], {"Federated": {"Ref": "GitHubOidcProviderArn"}})
        self.assertEqual(_list(s["Action"]), ["sts:AssumeRoleWithWebIdentity"])
        cond = s["Condition"]
        self.assertEqual(set(cond), {"StringEquals"})
        host = "token.actions.githubusercontent.com"
        eq = cond["StringEquals"]
        self.assertEqual(set(eq), {f"{host}:aud", f"{host}:sub"})
        self.assertEqual(eq[f"{host}:aud"], "sts.amazonaws.com")
        sub = eq[f"{host}:sub"]
        self.assertEqual(sub, {"Fn::Sub": "repo:${GitHubRepo}:environment:preflight"})
        self.assertNotIn("*", str(cond))

    def test_parameters(self):
        p = self.t["Parameters"]
        for name in ("GitHubOidcProviderArn", "GitHubRepo", "AlarmTopicName"):
            self.assertIn(name, p)
        self.assertNotIn("Default", p["AlarmTopicName"])

    def test_no_managed_policies(self):
        self.assertNotIn("ManagedPolicyArns", self.role)

    def test_only_four_read_actions(self):
        stmts = [s for pol in self.role["Policies"] for s in _list(pol["PolicyDocument"]["Statement"])]
        self.assertTrue(all(s["Effect"] == "Allow" for s in stmts))
        actions = {a for s in stmts for a in _list(s["Action"])}
        self.assertEqual(actions, EXPECTED_ACTIONS)

    def test_resources_are_narrow_except_ses(self):
        stmts = [s for pol in self.role["Policies"] for s in _list(pol["PolicyDocument"]["Statement"])]
        for s in stmts:
            acts = _list(s["Action"])
            if all(a.startswith("ses:") for a in acts):
                continue
            for r in _list(s["Resource"]):
                self.assertNotEqual(r, "*", acts)
        sns = [s for s in stmts if any(a.startswith("sns:") for a in _list(s["Action"]))]
        self.assertEqual(len(sns), 1)
        res = _list(sns[0]["Resource"])
        self.assertEqual(len(res), 1)
        self.assertIn("${AlarmTopicName}", res[0]["Fn::Sub"] if isinstance(res[0], dict) else res[0])

    def test_bootstrap_iam_writes_do_not_reach_the_role(self):
        b = _load(BOOTSTRAP)
        params = {k: v.get("Default", "") for k, v in b["Parameters"].items()}

        def render(r):
            if isinstance(r, dict):
                r = r.get("Fn::Sub", r.get("Ref"))
            if not isinstance(r, str):
                return None
            r = r.replace("${AWS::Partition}", "aws").replace("${AWS::AccountId}", ACCOUNT).replace("${AWS::Region}", REGION)
            return re.sub(r"\$\{(\w+)\}", lambda m: str(params.get(m.group(1), "x")), r)

        target = f"arn:aws:iam::{ACCOUNT}:role/{ROLE_NAME}"
        checked = 0
        for res in b["Resources"].values():
            if res["Type"] != "AWS::IAM::ManagedPolicy":
                continue
            for s in _list(res["Properties"]["PolicyDocument"]["Statement"]):
                if s.get("Effect") != "Allow":
                    continue
                acts = [a for a in _list(s.get("Action", [])) if a.startswith("iam:") and not re.match(r"iam:(Get|List|Simulate)", a)]
                if not acts:
                    continue
                for r in _list(s.get("Resource", [])):
                    checked += 1
                    arn = render(r)
                    if arn is None:
                        continue
                    self.assertFalse(fnmatch.fnmatchcase(target, arn), f"{acts} on {arn} reaches {ROLE_NAME}")
        self.assertGreater(checked, 0, "found the IAM write statements")

    @unittest.skipUnless(shutil.which("cfn-lint"), "cfn-lint not installed (CI installs it)")
    def test_cfn_lint_clean(self):
        r = subprocess.run(["cfn-lint", str(ROLE)], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)


if __name__ == "__main__":
    unittest.main()
