"""Rehearsal CI stack (#334, D-70): infra/rehearsal-ci/rehearsal-ci.yaml.

A person deploys this once into the test account (stack alarmops-rehearsal-ci). It holds the test queue and the GitHub OIDC role
AlarmOpsRehearsal-CI that the rehearsal-e2e workflow assumes. Expected values come from the issue plan (acceptance criterion 3),
never from the template's own output. Offline; needs PyYAML. Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import re
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

import yaml

INFRA = Path(__file__).resolve().parents[1]
REPO = INFRA.parent
TEMPLATE = INFRA / "rehearsal-ci" / "rehearsal-ci.yaml"
CI = REPO / ".github" / "workflows" / "ci.yml"
sys.path.insert(0, str(REPO / "services" / "alarm-engine" / "src"))

ACCOUNT, REGION = "111122223333", "ap-northeast-2"
QUEUE = "alarmops-rehearsal-ci"
HOST = "token.actions.githubusercontent.com"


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


def _iam_regex(pattern: str) -> re.Pattern:
    """IAM resource wildcards are * and ? only; '[' is a literal character there."""
    out = ""
    for ch in pattern:
        out += ".*" if ch == "*" else "." if ch == "?" else re.escape(ch)
    return re.compile("^" + out + "$")


class RehearsalCiStack(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.t = _load(TEMPLATE)
        res = cls.t["Resources"]
        roles = {k: v for k, v in res.items() if v["Type"] == "AWS::IAM::Role"}
        queues = {k: v for k, v in res.items() if v["Type"] == "AWS::SQS::Queue"}
        assert len(roles) == 1 and len(queues) == 1, "exactly one role and one queue"
        assert set(res) == set(roles) | set(queues), "nothing else in the stack"
        (cls.role_id, cls.role_res), = roles.items()
        (cls.queue_id, cls.queue_res), = queues.items()
        cls.role = cls.role_res["Properties"]
        cls.stmts = [s for pol in cls.role["Policies"] for s in _list(pol["PolicyDocument"]["Statement"])]
        cls.allows = [s for s in cls.stmts if s["Effect"] == "Allow"]
        cls.denies = [s for s in cls.stmts if s["Effect"] == "Deny"]

    # ---- trust
    def test_trust_policy_is_one_exact_statement(self):
        st = self.role["AssumeRolePolicyDocument"]["Statement"]
        self.assertEqual(len(st), 1)
        s = st[0]
        self.assertEqual(s["Effect"], "Allow")
        self.assertEqual(s["Principal"], {"Federated": {"Ref": "GitHubOidcProviderArn"}})
        self.assertEqual(_list(s["Action"]), ["sts:AssumeRoleWithWebIdentity"])
        cond = s["Condition"]
        self.assertEqual(set(cond), {"StringEquals"}, "StringEquals only: no StringLike, no wildcard")
        eq = cond["StringEquals"]
        self.assertEqual(set(eq), {f"{HOST}:aud", f"{HOST}:sub"})
        self.assertEqual(eq[f"{HOST}:aud"], "sts.amazonaws.com")
        self.assertEqual(eq[f"{HOST}:sub"], {"Fn::Sub": "repo:${GitHubRepo}:environment:rehearsal"})
        self.assertNotIn("*", str(cond))

    def test_role_basics(self):
        self.assertEqual(self.role["RoleName"], "AlarmOpsRehearsal-CI")
        self.assertEqual(self.role["MaxSessionDuration"], 3600)
        self.assertNotIn("ManagedPolicyArns", self.role)
        self.assertNotIn("PermissionsBoundary", self.role)

    def test_parameters(self):
        p = self.t["Parameters"]
        self.assertEqual(set(p), {"GitHubOidcProviderArn", "GitHubRepo"})
        self.assertIn("AllowedPattern", p["GitHubOidcProviderArn"])
        repo = p["GitHubRepo"]
        self.assertTrue(re.fullmatch(repo["AllowedPattern"], "owner@1/repo@2"))
        self.assertFalse(re.fullmatch(repo["AllowedPattern"], "owner/repo:*"))

    # ---- queue
    def test_queue_is_encrypted_and_has_no_policy(self):
        q = self.queue_res
        self.assertEqual(q["Properties"]["QueueName"], QUEUE)
        self.assertTrue(q["Properties"].get("SqsManagedSseEnabled") is True or q["Properties"].get("KmsMasterKeyId"))
        self.assertIn("DeletionPolicy", q)
        self.assertIn("UpdateReplacePolicy", q)
        self.assertFalse([r for r in self.t["Resources"].values() if r["Type"] == "AWS::SQS::QueuePolicy"])

    def test_outputs(self):
        self.assertEqual(set(self.t["Outputs"]), {"RehearsalRoleArn", "QueueUrl"})

    # ---- allowed actions and resources: exact
    def _render(self, r) -> str:
        if isinstance(r, dict) and "Fn::GetAtt" in r:
            v = r["Fn::GetAtt"]
            v = v.split(".") if isinstance(v, str) else v
            return f"QUEUE_ARN:{v[0]}.{v[1]}"
        if isinstance(r, dict) and "Fn::Sub" in r:
            s = r["Fn::Sub"]
        else:
            s = r
        self.assertIsInstance(s, str, r)
        return (s.replace("${AWS::Partition}", "aws").replace("${AWS::Region}", REGION)
                .replace("${AWS::AccountId}", ACCOUNT))

    def _find(self, action):
        hits = [s for s in self.allows if action in _list(s["Action"])]
        self.assertEqual(len(hits), 1, f"{action} is allowed by exactly one statement")
        return hits[0]

    def test_allowed_actions_are_exactly_the_plan(self):
        got = {a for s in self.allows for a in _list(s["Action"])}
        self.assertEqual(got, {
            "sqs:GetQueueAttributes", "sqs:ListQueueTags", "sqs:SendMessage", "sqs:PurgeQueue",
            "sqs:TagQueue", "sqs:UntagQueue",
            "cloudwatch:SetAlarmState", "cloudwatch:ListTagsForResource", "cloudwatch:DescribeAlarms",
        })

    def test_queue_actions_name_the_one_queue_arn(self):
        qarn = f"QUEUE_ARN:{self.queue_id}.Arn"
        for a in ("sqs:GetQueueAttributes", "sqs:ListQueueTags", "sqs:SendMessage", "sqs:PurgeQueue", "sqs:TagQueue", "sqs:UntagQueue"):
            res = [self._render(r) for r in _list(self._find(a)["Resource"])]
            self.assertEqual(res, [qarn], a)

    def test_tag_conditions_allow_only_the_monitoring_key(self):
        tag = self._find("sqs:TagQueue")["Condition"]
        self.assertEqual(tag, {
            "Null": {"aws:TagKeys": "false"},
            "ForAllValues:StringEquals": {"aws:TagKeys": ["Monitoring"]},
            "StringEquals": {"aws:RequestTag/Monitoring": "on"},
        })
        untag = self._find("sqs:UntagQueue")["Condition"]
        self.assertEqual(untag, {
            "Null": {"aws:TagKeys": "false"},
            "ForAllValues:StringEquals": {"aws:TagKeys": ["Monitoring"]},
        })

    def test_alarm_actions_use_the_engine_name_pattern(self):
        s = self._find("cloudwatch:SetAlarmState")
        self.assertEqual(set(_list(s["Action"])), {"cloudwatch:SetAlarmState", "cloudwatch:ListTagsForResource"})
        res = [self._render(r) for r in _list(s["Resource"])]
        self.assertEqual(len(res), 1)
        self.assertEqual(res[0], f"arn:aws:cloudwatch:{REGION}:{ACCOUNT}:alarm:[SQS] {QUEUE} *")
        self.assertNotIn("Condition", s)

    def test_alarm_pattern_matches_engine_names_for_the_test_queue_only(self):
        from alarm_engine.naming import alarm_name

        pat = _iam_regex(f"arn:aws:cloudwatch:{REGION}:{ACCOUNT}:alarm:[SQS] {QUEUE} *")
        arn = lambda n: f"arn:aws:cloudwatch:{REGION}:{ACCOUNT}:alarm:{n}"
        for metric in ("ApproximateNumberOfMessagesVisible", "NumberOfMessagesSent"):
            self.assertTrue(pat.match(arn(alarm_name("SQS", QUEUE, QUEUE, metric))), metric)
            # a queue whose name only starts with the test queue's name must not match (the space after the name)
            other = QUEUE + "2"
            self.assertFalse(pat.match(arn(alarm_name("SQS", other, other, metric))), metric)
        self.assertFalse(pat.match(arn(alarm_name("EC2", QUEUE, QUEUE, "CPUUtilization"))))
        self.assertFalse(pat.match(f"arn:aws:cloudwatch:{REGION}:999999999999:alarm:[SQS] {QUEUE} X"))

    def test_describe_alarms_is_the_only_star_resource(self):
        stars = [s for s in self.allows if "*" in [self._render(r) for r in _list(s["Resource"])]]
        self.assertEqual(len(stars), 1)
        self.assertEqual(_list(stars[0]["Action"]), ["cloudwatch:DescribeAlarms"])
        self.assertNotIn("Condition", stars[0])
        for s in self.allows:
            if s is not stars[0]:
                for r in _list(s["Resource"]):
                    self.assertNotEqual(self._render(r), "*")
                    self.assertNotIn("NotResource", s)

    # ---- explicit denies
    def test_explicit_denies(self):
        deny_actions = {a for s in self.denies if "Resource" in s for a in _list(s["Action"])}
        for a in ("iam:*", "sts:AssumeRole", "cloudwatch:PutMetricAlarm", "cloudwatch:DeleteAlarms",
                  "cloudwatch:DisableAlarmActions", "sqs:SetQueueAttributes", "sqs:DeleteQueue", "sqs:AddPermission",
                  "sqs:CreateQueue"):
            self.assertIn(a, deny_actions, a)
        for s in self.denies:
            if "Resource" in s:
                self.assertEqual([self._render(r) for r in _list(s["Resource"])], ["*"])
                self.assertNotIn("Condition", s)

    def test_set_alarm_state_outside_the_pattern_is_denied(self):
        nr = [s for s in self.denies if "NotResource" in s]
        self.assertEqual(len(nr), 1)
        self.assertEqual(_list(nr[0]["Action"]), ["cloudwatch:SetAlarmState"])
        res = [self._render(r) for r in _list(nr[0]["NotResource"])]
        self.assertEqual(res, [f"arn:aws:cloudwatch:{REGION}:{ACCOUNT}:alarm:[SQS] {QUEUE} *"])

    def test_no_secret_value_or_object_read_in_the_allow_list(self):
        for s in self.allows:
            for a in _list(s["Action"]):
                self.assertFalse(re.match(r"(secretsmanager|ssm|s3|kms|iam|sts|lambda|ec2):", a), a)

    @unittest.skipUnless(shutil.which("cfn-lint"), "cfn-lint not installed (CI installs it)")
    def test_cfn_lint_clean(self):
        r = subprocess.run(["cfn-lint", str(TEMPLATE)], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)

    def test_ci_lints_the_template(self):
        ci = CI.read_text(encoding="utf-8")
        infra_job = ci[ci.index("\n  infra:"): ci.index("\n  e2e:")]
        lint = [l for l in infra_job.splitlines() if "cfn-lint" in l and "infra/" in l]
        self.assertTrue(any("infra/rehearsal-ci/rehearsal-ci.yaml" in l for l in lint), lint)

    def test_ci_runs_the_rehearsal_script_tests(self):
        ci = CI.read_text(encoding="utf-8")
        infra_job = ci[ci.index("\n  infra:"): ci.index("\n  e2e:")]
        node = [l for l in infra_job.splitlines() if "node --test" in l and ".github/scripts" in l]
        self.assertTrue(any(".github/scripts/rehearsal/*.test.mjs" in l for l in node), node)


if __name__ == "__main__":
    unittest.main()
