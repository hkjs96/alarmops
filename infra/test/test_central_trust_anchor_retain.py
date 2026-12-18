"""#135 PR-1: the three trust-anchor roles of central.yaml are retained and referenced by literal ARN. Offline; needs only PyYAML.

Why: the roles are later moved to the bootstrap stack by an import (#135). Removing a role from a template without
DeletionPolicy Retain deletes it, so Retain must already be live. The !GetAtt references become literal ARNs built from
the role names, so no resource of this template points at the role resources any more (behaviour is identical).
PR-3 removed the roles from this template (see RolesAreGoneFromCentral). The trust policies must not change at all: the fixture is the parsed AssumeRolePolicyDocument of origin/main (e0b3de6),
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


class RolesAreGoneFromCentral(unittest.TestCase):
    # [기존 기대 변경] #135 PR-3: PR-1 asserted the three roles exist in central.yaml with Retain (so that removing them
    # later would not delete them). PR-3 is that removal: the roles are gone, the stack only names them by literal ARN.
    # Retain on the live roles is checked by the person (H1b, docs/GO-LIVE.md) and by the bootstrap import template.
    def test_the_three_roles_are_not_resources_of_central(self):
        for logical in ROLE_NAMES:
            with self.subTest(role=logical):
                self.assertNotIn(logical, T["Resources"])

    def test_central_has_no_iam_role_or_policy_resource_of_its_own(self):
        self.assertEqual([k for k, v in T["Resources"].items() if v["Type"].startswith("AWS::IAM::")], [])

    def test_the_bootstrap_import_template_keeps_the_same_logical_ids_and_names_with_retain(self):
        boot = _load(ROOT / "aws" / "central-bootstrap.yaml")["Resources"]
        for logical, name in ROLE_NAMES.items():
            with self.subTest(role=logical):
                self.assertEqual(boot[logical]["Properties"]["RoleName"], name)
                self.assertEqual(boot[logical].get("DeletionPolicy"), "Retain")
                self.assertEqual(boot[logical].get("UpdateReplacePolicy"), "Retain")


class CrossTemplateNames(unittest.TestCase):
    """central.yaml names the roles by literal ARN; the names must be the RoleNames in central-bootstrap.yaml."""

    def test_every_role_name_central_uses_is_a_bootstrap_role_name(self):
        boot_names = {r["Properties"]["RoleName"] for r in _load(ROOT / "aws" / "central-bootstrap.yaml")["Resources"].values()
                      if r["Type"] == "AWS::IAM::Role" and "RoleName" in r["Properties"]}
        used = set()
        for n in walk(T):
            if isinstance(n, dict) and set(n) == {"Fn::Sub"} and isinstance(n["Fn::Sub"], str) and ":role/AlarmOpsCentral-" in n["Fn::Sub"]:
                used.add(n["Fn::Sub"].rsplit(":role/", 1)[1])
        self.assertEqual(used, set(ROLE_NAMES.values()))
        self.assertLessEqual(used, boot_names)

    def test_engine_function_role_is_the_bootstrap_engine_role(self):
        boot = _load(ROOT / "aws" / "central-bootstrap.yaml")["Resources"]
        self.assertEqual(T["Resources"]["AlarmEngineFunction"]["Properties"]["Role"],
                         role_arn(boot["CentralRole"]["Properties"]["RoleName"]))

    def test_the_deploy_role_deny_names_the_same_three_roles_and_covers_delete_role(self):
        # Retain means CloudFormation never calls iam:DeleteRole when the roles leave this template; the deploy role is
        # denied it anyway (DenyTrustAnchorRoles, H0), so removing them needs no new permission.
        pol = _load(ROOT / "aws" / "central-bootstrap.yaml")["Resources"]["DeployCentralIamPolicy"]
        stmts = pol["Properties"]["PolicyDocument"]["Statement"]
        (deny,) = [x for x in stmts if x.get("Sid") == "DenyTrustAnchorRoles"]
        self.assertIn("iam:DeleteRole", deny["Action"])
        self.assertEqual(len(deny["Resource"]), 3)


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

    def test_no_depends_on_points_at_a_removed_role(self):
        # [기존 기대 변경] #135 PR-3: PR-1 required DependsOn on the role resources; they no longer exist, and a DependsOn on
        # a missing logical ID fails the template. The order now comes from the stack order (bootstrap first, D-58).
        for logical, r in T["Resources"].items():
            d = r.get("DependsOn", [])
            for x in ([d] if isinstance(d, str) else d):
                with self.subTest(resource=logical):
                    self.assertNotIn(x, ROLE_NAMES)


class TrustPoliciesAreUnchanged(unittest.TestCase):
    def test_bootstrap_trust_policies_equal_the_pr1_baseline_where_they_have_no_parameter(self):
        # The full, parameter-rendered comparison with the roles of central.yaml 64b6ea1 is in
        # test_central_bootstrap_import_roles.py (stored fixture). Here: the two parameter-free trust statements.
        boot = _load(ROOT / "aws" / "central-bootstrap.yaml")["Resources"]
        baseline = json.loads(BASELINE.read_text(encoding="utf-8"))
        for logical in ("CentralRole", "RemediatorCallerRole"):
            with self.subTest(role=logical):
                self.assertEqual(boot[logical]["Properties"]["AssumeRolePolicyDocument"], baseline[logical])


if __name__ == "__main__":
    unittest.main()
