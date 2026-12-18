"""#135 PR-2a: the deploy role's -Iam managed policy gains the explicit Deny DenyTrustAnchorRoles (D-67). Offline; needs PyYAML.

The Deny names the three trust-anchor roles by exact ARN. Expected values come from the #135 plan section 3 PR-2a and D-67,
never from what the template renders. Nothing else may change: every other statement of the -Iam policy, the other deploy
policies, the boundary, the bus allow list policy and the two InvokeBusAllowlist statements are pinned by SHA-256 of the
rendered JSON taken at origin/main (aa67929) before this change.

Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import fnmatch
import hashlib
import json
import unittest

import test_bus_allowlist_stack as bus
import test_central_bootstrap as tcb

A, P = tcb.ACCOUNT, tcb.PARTITION
ROLE_ARNS = [f"arn:{P}:iam::{A}:role/AlarmOpsCentral-Engine",
             f"arn:{P}:iam::{A}:role/AlarmOpsCentral-RemediatorCaller",
             f"arn:{P}:iam::{A}:role/AlarmOpsCentral-VercelConsole"]
DENY_ACTIONS = ["iam:UpdateRole", "iam:UpdateRoleDescription", "iam:DeleteRole", "iam:PutRolePolicy", "iam:DeleteRolePolicy",
                "iam:AttachRolePolicy", "iam:DetachRolePolicy", "iam:UpdateAssumeRolePolicy", "iam:PutRolePermissionsBoundary",
                "iam:DeleteRolePermissionsBoundary", "iam:TagRole", "iam:UntagRole"]
SID = "DenyTrustAnchorRoles"

# SHA-256 of json.dumps(statement, sort_keys=True, separators=(",", ":")) at origin/main aa67929, default parameters.
IAM_BEFORE = {
    "IamCreateRoleWithBoundary": "7246edd424fd269e28603e92af9960cf953e728078e300979cea8e630ed62116",
    "IamRolePoliciesWithBoundary": "ceee0c73e98a780e22135e0378c3819e3443736660a06e46f00afa9540bcd33d",
    "IamPutBoundaryOnlyOurs": "43e0ab8dfa92f27b5f9fdb2a178e4f1da0cf18703f9b5aa804e562ad90c27825",
    "IamChangeRoles": "b039eda8e98e0bbf7cef15af1b2f30ec094d0935aa9ea7b1693f5785432cf9cc",
    "IamAttachLambdaManagedPolicies": "fbc8350329609e4ddddc34977df81d4da722f165f5a63226b97eea9e48d5cb26",
    "IamReadRoles": "860ead6a6e06a68b8416519b7d2f437e26559729e8ca7ab13015efdf046c836d",
    "IamPassRoleToLambdaOnly": "0ac4e96b260330cbcc22231c3244078fd880c0919017beb12ccb7920e7d5f1a7",
    "DenyBoundaryRemoval": "5941b9866954854e5331b23cdaca08e67f1cd9f33a868ef29452ab608798228c",
    "DenyOtherBoundary": "aebf14315f174a4bd8021a6fd3ecd71d7d34a22740c5fc86f4ffb431bf67d423",
    "DenyBoundaryPolicyChange": "fcef31f2726364af85ca65257ebda50d3d31f4e00beb6a4b98fd0d2df8760c14",
    "DenyDeployPolicyAttachment": "97c323bebdc62423c753dbed9dd926b893eb71a77219a61944f2468bfbafb104",
    "DenyForceDeleteSecret": "02ecbef5616360d17f07b22aee53d2b624f5fd0fe53e3d723a37a13c9a8b9291",
    "DenySecretValues": "6d7f5004a2afa6d6b5aee91385b7c7156e435132876f3d5dc32d3d186d44f9e4",
    "DenyPivotAndQueueData": "f59fafe4c69f95b79a1b6751d9de9e62443cb7bebccd28c0d44becb960c08ca5",
    "DenyBusAllowlistAnchor": "178d32e1e63a7c9df9d26f0985d07c60606d034b6b047dfb23b5102a8dbf68fb",
}
OTHER_POLICIES_BEFORE = {
    "policy_central_cfn": "1576930a137dd75bcc397b84d74a772bc5e75a16ac640b077d144275e8c05148",
    "policy_central_services": "f7f77161a829c3c76de93371be0572b8537e2c94e3cadafc8de0db79bb0b231f",
    "policy_bus": "57056823b71ef290d8a5e1f7354bf9e73d8851a065f779955ded23b1c0b6e69e",
    "boundary": "7a3003c6917e28e7cf39f2c2247f30a386b3703eeff43dd2bcd06a183facdc3e",
    "policy_bus_allowlist": "de186c4102ced26aa3bbe9d9827aa905fd17a966b30d449c5f6b1563b47f4333",
}
INVOKE_BOUNDARY_BEFORE = "07e5af440c2d32d7e98c48c3683ee5fd5d7472e206e624250754ab8770d27e6e"
INVOKE_ENGINE_BEFORE = "c26ca0d1410fb07bef70a1ed4399fa59fb837a0defb736440c811228fef35eb3"


def h(x) -> str:
    return hashlib.sha256(json.dumps(x, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def as_list(x):
    return [x] if isinstance(x, str) else list(x or [])


READ_OR_NOOP = {"iam:GetRole", "iam:GetRolePolicy", "iam:ListRolePolicies", "iam:ListAttachedRolePolicies", "iam:ListRoleTags",
                "iam:ListInstanceProfilesForRole", "iam:PassRole", "iam:CreateRole"}


def uncovered_allows(statements) -> dict:
    """Sid -> actions of Allow statements that can reach one of the 3 role ARNs but are neither denied nor read-only."""
    denied = set()
    for s in statements:
        if s.get("Sid") == SID:
            denied = set(as_list(s["Action"]))
    out = {}
    for s in statements:
        if s["Effect"] != "Allow":
            continue
        if not any(fnmatch.fnmatchcase(arn, pat) for pat in as_list(s["Resource"]) for arn in ROLE_ARNS):
            continue
        bad = [a for a in as_list(s["Action"]) if a not in denied and a not in READ_OR_NOOP]
        if bad:
            out[s["Sid"]] = bad
    return out


class DenyTrustAnchorRoles(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = tcb.rendered(tcb.Renderer({**tcb.defaults(), "SamArtifactBucketName": "b"}))
        cls.statements = cls.got["policy_central_iam"]["Statement"]
        cls.matches = [s for s in cls.statements if s.get("Sid") == SID]

    def test_the_deny_exists_once_in_the_iam_policy(self):
        self.assertEqual(len(self.matches), 1)
        self.assertEqual(self.matches[0]["Effect"], "Deny")

    def test_it_is_not_in_the_other_two_deploy_policies(self):
        for key in ("policy_central_cfn", "policy_central_services"):
            self.assertNotIn(SID, [s.get("Sid") for s in self.got[key]["Statement"]])

    def test_resources_are_exactly_the_three_role_arns_without_wildcards(self):
        res = as_list(self.matches[0]["Resource"])
        self.assertEqual(sorted(res), sorted(ROLE_ARNS))
        self.assertEqual(len(res), len(set(res)))
        for r in res:
            self.assertNotIn("*", r)
            self.assertNotIn("?", r)

    def test_actions_are_exactly_the_twelve_listed(self):
        acts = as_list(self.matches[0]["Action"])
        self.assertEqual(sorted(acts), sorted(DENY_ACTIONS))
        self.assertEqual(len(acts), len(set(acts)))
        for a in acts:
            self.assertNotIn("*", a)

    def test_read_and_passrole_are_not_denied(self):
        acts = as_list(self.matches[0]["Action"])
        for a in ("iam:GetRole", "iam:GetRolePolicy", "iam:ListRolePolicies", "iam:PassRole", "iam:CreateRole"):
            self.assertNotIn(a, acts)

    def test_it_is_unconditional(self):
        for key in ("Condition", "NotAction", "NotResource", "Principal"):
            self.assertNotIn(key, self.matches[0])

    def test_it_comes_last_after_the_bus_allowlist_deny(self):
        self.assertEqual([s["Sid"] for s in self.statements][-2:], ["DenyBusAllowlistAnchor", SID])

    def test_the_template_uses_exact_sub_arns_not_patterns(self):
        raw = tcb.RES["DeployCentralIamPolicy"]["Properties"]["PolicyDocument"]["Statement"][-1]
        self.assertEqual(raw["Sid"], SID)
        self.assertEqual(raw["Resource"], [{"Fn::Sub": f"arn:${{AWS::Partition}}:iam::${{AWS::AccountId}}:role/AlarmOpsCentral-{n}"}
                                           for n in ("Engine", "RemediatorCaller", "VercelConsole")])

    def test_the_document_json_has_the_same_statement(self):
        m = {"<PARTITION>": P, "<ACCOUNT_ID>": A}
        doc = tcb.fill(tcb.doc_policy("### 3b."), m)
        (st,) = [s for s in doc["Statement"] if s.get("Sid") == SID]
        self.assertEqual(st, self.matches[0])

    def test_every_allow_that_can_reach_the_three_roles_is_covered_by_the_deny(self):
        # Permissions are not reduced (user decision 12/3): the broad Allow stays and only the Deny protects the three roles.
        # Every Allow whose Resource can match one of the 3 ARNs may only grant actions the Deny lists (or reads / PassRole /
        # CreateRole, which cannot change an existing role). Wildcard actions on such an Allow would escape the check, so fail.
        self.assertEqual(uncovered_allows(self.statements), {})

    def test_the_coverage_check_sees_a_gap(self):
        # The check itself must fail when the Deny loses an action or an Allow gains a wildcard.
        weaker = [dict(s, Action=[a for a in as_list(s["Action"]) if a != "iam:TagRole"]) if s.get("Sid") == SID else s
                  for s in self.statements]
        self.assertEqual(uncovered_allows(weaker), {"IamChangeRoles": ["iam:TagRole"]})
        wild = self.statements + [{"Sid": "X", "Effect": "Allow", "Action": "iam:*", "Resource": "*"}]
        self.assertEqual(uncovered_allows(wild), {"X": ["iam:*"]})


class NothingElseChanged(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.got = tcb.rendered(tcb.Renderer({**tcb.defaults(), "SamArtifactBucketName": "b"}))

    def test_every_existing_iam_statement_is_byte_identical(self):
        now = {s["Sid"]: h(s) for s in self.got["policy_central_iam"]["Statement"] if s["Sid"] != SID}
        self.assertEqual(now, IAM_BEFORE)

    def test_existing_statement_order_is_kept(self):
        order = [s["Sid"] for s in self.got["policy_central_iam"]["Statement"] if s["Sid"] != SID]
        self.assertEqual(order, list(IAM_BEFORE))

    def test_the_other_policies_are_identical(self):
        # 바뀜, 완화 아님 (#405): 3c(policy_central_services)는 옛 문서 + IngestEventInvokeConfig 한 문장이다.
        # 그 한 문장을 빼면 옛 해시와 같아야 한다.
        now = {k: self.got[k] for k in OTHER_POLICIES_BEFORE}
        sv = now["policy_central_services"]
        added = [s for s in sv["Statement"] if s.get("Sid") == "LambdaIngestEventInvokeConfig"]
        self.assertEqual(len(added), 1)
        now["policy_central_services"] = {**sv, "Statement": [s for s in sv["Statement"] if s is not added[0]]}
        self.assertEqual({k: h(v) for k, v in now.items()}, OTHER_POLICIES_BEFORE)

    def test_bus_allowlist_anchor_deny_is_untouched(self):
        (st,) = [s for s in self.got["policy_central_iam"]["Statement"] if s["Sid"] == "DenyBusAllowlistAnchor"]
        self.assertEqual(h(st), IAM_BEFORE["DenyBusAllowlistAnchor"])
        self.assertEqual(sorted(as_list(st["Action"])), ["iam:*", "lambda:*", "logs:*"])
        self.assertEqual(len(as_list(st["Resource"])), 6)

    def test_invoke_bus_allowlist_in_boundary_and_engine_role_is_untouched(self):
        (b,) = [s for s in self.got["boundary"]["Statement"] if s["Sid"] == "InvokeBusAllowlist"]
        self.assertEqual(h(b), INVOKE_BOUNDARY_BEFORE)
        (e,) = [s for s in bus.engine_statements() if s["Sid"] == "InvokeBusAllowlist"]
        self.assertEqual(h(e), INVOKE_ENGINE_BEFORE)

    def test_no_resource_is_added_to_the_template(self):
        # PR-2a does not add the roles to bootstrap (that is PR-2b).
        names = [n for n, r in tcb.RES.items() if r["Type"] == "AWS::IAM::Role"]
        self.assertEqual(sorted(names), ["BusAllowlistRole", "DeployBusRole", "DeployCentralRole"])


if __name__ == "__main__":
    unittest.main()
