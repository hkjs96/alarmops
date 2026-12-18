"""#39 PR B: Slack bot token secret + monitor DB secret in central.yaml, and the Vercel role's one new read.

Offline; needs only PyYAML. Run from the repo root:  python -m pytest infra/test -q
Contract: docs/API-CONTRACT.md 5.1/5.2, D-66, D-49. The values are put by a person (docs/GO-LIVE.md 5-2); no value is in the template.
"""

from __future__ import annotations

import unittest
from pathlib import Path

import yaml

CENTRAL = Path(__file__).resolve().parents[1] / "aws" / "central.yaml"
BOOTSTRAP = Path(__file__).resolve().parents[1] / "aws" / "central-bootstrap.yaml"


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


T = _load(CENTRAL)
RES = T["Resources"]
# [기존 기대 변경] #135 PR-3: VercelConsoleRole left central.yaml; the role is read from central-bootstrap.yaml now.
BRES = _load(BOOTSTRAP)["Resources"]


def vercel_statements() -> list[dict]:
    out = []
    for p in BRES["VercelConsoleRole"]["Properties"]["Policies"]:
        for s in p["PolicyDocument"]["Statement"]:
            if isinstance(s, dict) and "Fn::If" in s:
                s = s["Fn::If"][1]
            if isinstance(s, dict) and "Effect" in s:
                out.append(s)
    return out


def as_list(x):
    return x if isinstance(x, list) else [x]


class Secrets(unittest.TestCase):
    def test_slack_secret(self):
        r = RES["SlackBotTokenSecret"]
        self.assertEqual(r["Type"], "AWS::SecretsManager::Secret")
        self.assertEqual(r["Properties"]["Name"], "alarmops/central/slack-bot-token")

    def test_monitor_secret(self):
        r = RES["MonitorDbSecret"]
        self.assertEqual(r["Type"], "AWS::SecretsManager::Secret")
        self.assertEqual(r["Properties"]["Name"], {"Ref": "MonitorDbSecretName"})
        p = T["Parameters"]["MonitorDbSecretName"]
        self.assertEqual(p["Default"], "alarmops/central/monitor-database-url")
        self.assertIn("AllowedPattern", p)

    def test_names_under_central_prefix(self):
        import re

        self.assertTrue(RES["SlackBotTokenSecret"]["Properties"]["Name"].startswith("alarmops/central/"))
        p = T["Parameters"]["MonitorDbSecretName"]
        self.assertTrue(p["Default"].startswith("alarmops/central/"))
        pat = p["AllowedPattern"]
        self.assertIsNotNone(re.fullmatch(pat, p["Default"]))
        for bad in ("other/monitor-database-url", "alarmops/central/", "alarmops/centralx/a", "/alarmops/central/a"):
            self.assertIsNone(re.fullmatch(pat, bad), bad)

    def test_vercel_role_description_names_the_read(self):
        d = BRES["VercelConsoleRole"]["Properties"]["Description"]
        self.assertIn("Slack bot token secret", d)
        self.assertIn("D-66", d)

    def test_no_value_and_no_cmk(self):
        for k in ("SlackBotTokenSecret", "MonitorDbSecret"):
            props = RES[k]["Properties"]
            for bad in ("SecretString", "GenerateSecretString", "SecretBinary", "KmsKeyId", "ReplicaRegions"):
                self.assertNotIn(bad, props, f"{k}.{bad}")

    def test_outputs(self):
        o = T["Outputs"]
        self.assertEqual(o["SlackBotTokenSecretArn"]["Value"], {"Ref": "SlackBotTokenSecret"})
        self.assertEqual(o["MonitorDbSecretArn"]["Value"], {"Ref": "MonitorDbSecret"})


class VercelRole(unittest.TestCase):
    def test_reads_only_slack_secret(self):
        reads = [s for s in vercel_statements() if any(a.startswith("secretsmanager:") for a in as_list(s["Action"]))]
        self.assertEqual(len(reads), 1)
        s = reads[0]
        self.assertEqual(s["Effect"], "Allow")
        self.assertEqual(as_list(s["Action"]), ["secretsmanager:GetSecretValue"])
        # bootstrap cannot Ref a central secret: ARN assembled from the secret's fixed name (suffix is 6 random chars)
        self.assertEqual(s["Resource"], {"Fn::Sub": "arn:${AWS::Partition}:secretsmanager:${AWS::Region}:${AWS::AccountId}:secret:" + RES["SlackBotTokenSecret"]["Properties"]["Name"] + "-??????"})
        self.assertNotIn("Condition", s)

    def test_no_wildcards(self):
        for s in vercel_statements():
            for a in as_list(s["Action"]):
                self.assertNotIn("*", a)
            for r in as_list(s["Resource"]):
                self.assertNotEqual(r, "*")
                if isinstance(r, str):
                    self.assertNotIn("*", r)

    def test_monitor_secret_not_readable(self):
        text = yaml.safe_dump(vercel_statements())
        self.assertNotIn("MonitorDbSecret", text)
        self.assertNotIn("EngineDbSecret", text)
        self.assertNotIn("IngestDbSecret", text)

    def test_existing_statements_kept(self):
        acts = [as_list(s["Action"]) for s in vercel_statements()]
        self.assertIn(["sqs:SendMessage"], acts)
        self.assertIn(["ses:SendEmail"], acts)


if __name__ == "__main__":
    unittest.main()
