"""#135 PR-1: the three trust-anchor roles of central.yaml are retained and referenced by literal ARN. Offline; needs only PyYAML.

Why: the roles are later moved to the bootstrap stack by an import (#135). Removing a role from a template without
DeletionPolicy Retain deletes it, so Retain must already be live. The !GetAtt references become literal ARNs built from
the role names, so no resource of this template points at the role resources any more (behaviour is identical).
The trust policies must not change at all: the fixture is the parsed AssumeRolePolicyDocument of origin/main (e0b3de6),
with the one reference to CentralRole written as the literal ARN it now is.

Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import json
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
CENTRAL = ROOT / "aws" / "central.yaml"
BASELINE = Path(__file__).resolve().parent / "fixtures" / "central_trust_policies_e0b3de6.json"

ROLE_NAMES = {
    "CentralRole": "AlarmOpsCentral-Engine",
    "RemediatorCallerRole": "AlarmOpsCentral-RemediatorCaller",
    "VercelConsoleRole": "AlarmOpsCentral-VercelConsole",
}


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


def walk(node):
    yield node
    if isinstance(node, dict):
        for v in node.values():
            yield from walk(v)
    elif isinstance(node, list):
        for v in node:
            yield from walk(v)


def role_arn(name: str) -> dict:
    return {"Fn::Sub": f"arn:${{AWS::Partition}}:iam::${{AWS::AccountId}}:role/{name}"}


def getatt_target(node):
    """Logical ID that a Fn::GetAtt node points at, or None. Handles 'Id.Arn' and ['Id', 'Arn']."""
    if not (isinstance(node, dict) and "Fn::GetAtt" in node):
        return None
    v = node["Fn::GetAtt"]
    return v[0] if isinstance(v, list) else str(v).split(".", 1)[0]


class RolesAreRetained(unittest.TestCase):
    def test_the_three_roles_exist_with_the_expected_names(self):
        for logical, name in ROLE_NAMES.items():
            with self.subTest(role=logical):
                self.assertEqual(T["Resources"][logical]["Type"], "AWS::IAM::Role")
                self.assertEqual(T["Resources"][logical]["Properties"]["RoleName"], name)

    def test_deletion_and_replace_policy_are_retain(self):
        for logical in ROLE_NAMES:
            with self.subTest(role=logical):
                self.assertEqual(T["Resources"][logical].get("DeletionPolicy"), "Retain")
                self.assertEqual(T["Resources"][logical].get("UpdateReplacePolicy"), "Retain")


class NoReferenceToTheRoleResources(unittest.TestCase):
    def test_no_getatt_to_the_roles_remains(self):
        found = [n for n in walk(T) if getatt_target(n) in ROLE_NAMES]
        self.assertEqual(found, [])

    def test_no_ref_to_the_roles_remains(self):
        found = [n for n in walk(T) if isinstance(n, dict) and n.get("Ref") in ROLE_NAMES]
        self.assertEqual(found, [])

    def test_no_sub_variable_points_at_the_roles(self):
        for n in walk(T):
            if isinstance(n, dict) and "Fn::Sub" in n:
                v = n["Fn::Sub"]
                text = v if isinstance(v, str) else v[0]
                for logical in ROLE_NAMES:
                    self.assertNotIn("${" + logical, text)

    def test_literal_arns_equal_the_role_names_arns(self):
        # Every literal role ARN used in the template is exactly arn:${AWS::Partition}:iam::${AWS::AccountId}:role/<RoleName>.
        used = set()
        for n in walk(T):
            if isinstance(n, dict) and set(n) == {"Fn::Sub"} and isinstance(n["Fn::Sub"], str):
                for name in ROLE_NAMES.values():
                    if n["Fn::Sub"].endswith(":role/" + name):
                        self.assertEqual(n, role_arn(name))
                        used.add(name)
        self.assertEqual(used, set(ROLE_NAMES.values()))

    def test_the_replaced_places_use_the_literal_arns(self):
        res, out = T["Resources"], T["Outputs"]
        engine, remed, vercel = (role_arn(ROLE_NAMES[k]) for k in ("CentralRole", "RemediatorCallerRole", "VercelConsoleRole"))
        self.assertEqual(res["AlarmEngineFunction"]["Properties"]["Role"], engine)
        self.assertEqual(
            res["AlarmEngineFunction"]["Properties"]["Environment"]["Variables"]["REMEDIATOR_CALLER_ROLE_ARN"],
            {"Fn::If": ["RemediationEnabled", remed, {"Ref": "AWS::NoValue"}]},
        )
        self.assertEqual(res["RemediatorCallerRole"]["Properties"]["AssumeRolePolicyDocument"]["Statement"][0]["Principal"], {"AWS": engine})
        self.assertEqual(out["CentralRoleArn"]["Value"], engine)
        self.assertEqual(out["RemediatorCallerRoleArn"]["Value"], remed)
        self.assertEqual(out["VercelConsoleRoleArn"]["Value"], vercel)
        stmts = res["CommandsQueuePolicy"]["Properties"]["PolicyDocument"]["Statement"]
        by_sid = {s["Sid"]: s for s in stmts}
        self.assertEqual(by_sid["ConsoleAndEngineSend"]["Principal"], {"AWS": [vercel, engine]})
        self.assertEqual(by_sid["EngineReceiveDelete"]["Principal"], {"AWS": engine})
        self.assertEqual(by_sid["DenySendFromOthers"]["Condition"]["ArnNotEquals"]["aws:PrincipalArn"], [vercel, engine])
        self.assertEqual(by_sid["DenyReceiveFromOthers"]["Condition"]["ArnNotEquals"], {"aws:PrincipalArn": engine})
        dlq = res["CommandsDlqPolicy"]["Properties"]["PolicyDocument"]["Statement"]
        cond = next(s for s in dlq if s.get("Effect") == "Deny" and "ArnNotEquals" in s.get("Condition", {}))
        self.assertEqual(
            cond["Condition"]["ArnNotEquals"]["aws:PrincipalArn"],
            {"Fn::If": ["HasDlqOpsRole", [engine, {"Ref": "DlqOpsRoleArn"}], [engine]]},
        )

    def test_creation_order_is_kept_with_depends_on(self):
        # A literal ARN creates no dependency. Without DependsOn a first deployment could create the function, the queue
        # policies or the trust statement before the role exists, and those reject an unknown principal / role.
        def deps(logical):
            d = T["Resources"][logical].get("DependsOn", [])
            return {d} if isinstance(d, str) else set(d)

        self.assertIn("CentralRole", deps("AlarmEngineFunction"))
        self.assertIn("CentralRole", deps("RemediatorCallerRole"))
        for logical in ("CommandsQueuePolicy", "CommandsDlqPolicy"):
            with self.subTest(resource=logical):
                self.assertIn("CentralRole", deps(logical))
        self.assertIn("VercelConsoleRole", deps("CommandsQueuePolicy"))


class TrustPoliciesAreUnchanged(unittest.TestCase):
    def test_parsed_assume_role_policies_equal_origin_main(self):
        baseline = json.loads(BASELINE.read_text(encoding="utf-8"))
        self.assertEqual(set(baseline), set(ROLE_NAMES))
        for logical in ROLE_NAMES:
            with self.subTest(role=logical):
                self.assertEqual(T["Resources"][logical]["Properties"]["AssumeRolePolicyDocument"], baseline[logical])


if __name__ == "__main__":
    unittest.main()
