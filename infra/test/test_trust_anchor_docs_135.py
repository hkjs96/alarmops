"""#135 PR-3b: the temporary TrustChange procedure is gone; trust changes of the anchor roles go through bootstrap only.

Offline. Needs PyYAML (through test_central_bootstrap). Run from the repo root:  python -m unittest discover -s infra/test -v

`test_central_trust_anchor_deny.uncovered_allows` asks "which Allow can reach the 3 anchor ARNs and is not denied". This file asks
a different question: "does ANY Allow, on ANY resource, in ANY policy of central-bootstrap.yaml grant iam:UpdateAssumeRolePolicy"
(wildcards included: iam:*, iam:Update*, *, NotAction). Only the Deny statement may name it.
"""

from __future__ import annotations

import fnmatch
import re
import subprocess
import unittest
from pathlib import Path

import test_central_bootstrap as tcb

REPO = Path(__file__).resolve().parents[2]
TARGET = "iam:UpdateAssumeRolePolicy"
DOC = REPO / "infra" / "aws" / "deploy-role-policy.md"
GOLIVE = REPO / "docs" / "GO-LIVE.md"
CENTRAL = REPO / "infra" / "aws" / "central.yaml"
THIS = Path(__file__).resolve()
# files that may still name the old procedure: the decision log (PR-5 rewrites it), this test, and the ignore file
# (a human PC can still hold the old log folder, so the ignore line stays with a comment)
ALLOWED = {"docs/decisions/DECISIONS.md", ".gitignore", "infra/test/test_trust_anchor_docs_135.py"}
OLD_NAME = re.compile(r"trust-change|TrustChange|trust_change", re.I)


def as_list(x) -> list:
    return x if isinstance(x, list) else [x]


def policy_documents(node):
    """Every dict that looks like a policy statement list, found anywhere in a bootstrap resource."""
    if isinstance(node, dict):
        if "Statement" in node and isinstance(node["Statement"], (list, dict)):
            yield node
        for v in node.values():
            yield from policy_documents(v)
    elif isinstance(node, list):
        for v in node:
            yield from policy_documents(v)


def allows_update_assume_role_policy(st: dict) -> bool:
    if st.get("Effect") != "Allow":
        return False
    t = TARGET.lower()
    if "NotAction" in st:
        return not any(fnmatch.fnmatchcase(t, p.lower()) for p in as_list(st["NotAction"]))
    return any(fnmatch.fnmatchcase(t, p.lower()) for p in as_list(st.get("Action", [])))


def tracked_files() -> list[str]:
    out = subprocess.run(["git", "ls-files"], cwd=REPO, capture_output=True, text=True, check=True).stdout
    return [f for f in out.splitlines() if (REPO / f).is_file()]


def section4() -> str:
    text = DOC.read_text(encoding="utf-8")
    m = re.search(r"^## 4\. .*?(?=^## 4-1\.)", text, re.M | re.S)
    assert m, "deploy-role-policy.md needs section 4"
    return m.group(0)


class NoStandingOrTemporaryUpdateAssumeRolePolicy(unittest.TestCase):
    def test_no_allow_in_bootstrap_grants_it_with_any_resource_or_wildcard(self):
        found = []
        for name, res in tcb.RES.items():
            for doc in policy_documents(res.get("Properties", {})):
                for st in as_list(doc["Statement"]):
                    if allows_update_assume_role_policy(st):
                        found.append((name, st.get("Sid")))
        self.assertEqual(found, [])

    def test_the_matcher_catches_wildcards(self):
        for action in ("iam:UpdateAssumeRolePolicy", "iam:*", "iam:Update*", "*", "IAM:updateassumerolepolicy"):
            self.assertTrue(allows_update_assume_role_policy({"Effect": "Allow", "Action": [action], "Resource": "*"}), action)
        self.assertTrue(allows_update_assume_role_policy({"Effect": "Allow", "NotAction": ["s3:*"], "Resource": "*"}))
        self.assertFalse(allows_update_assume_role_policy({"Effect": "Allow", "NotAction": ["iam:*"], "Resource": "*"}))
        self.assertFalse(allows_update_assume_role_policy({"Effect": "Deny", "Action": ["iam:*"], "Resource": "*"}))
        self.assertFalse(allows_update_assume_role_policy({"Effect": "Allow", "Action": ["iam:UpdateRole"], "Resource": "*"}))

    def test_the_deny_still_names_it(self):
        sids = []
        for name, res in tcb.RES.items():
            for doc in policy_documents(res.get("Properties", {})):
                for st in as_list(doc["Statement"]):
                    if st.get("Effect") == "Deny" and TARGET in as_list(st.get("Action", [])):
                        sids.append(st["Sid"])
        self.assertEqual(sids, ["DenyTrustAnchorRoles"])

    def test_deploy_roles_have_no_inline_policies(self):
        # The template only. The live account is checked by a human once (deploy-role-policy.md section 4, GO-LIVE table).
        for n in ("DeployCentralRole", "DeployBusRole"):
            self.assertNotIn("Policies", tcb.RES[n]["Properties"], n)

    def test_central_has_no_iam_role_so_no_trust_policy_can_change_there(self):
        text = CENTRAL.read_text(encoding="utf-8")
        self.assertNotIn("AWS::IAM::Role", text, "a role in central.yaml needs a trust-change procedure again: bring one back in that PR")
        self.assertNotIn("AssumeRolePolicyDocument", text)


class TheOldProcedureIsGone(unittest.TestCase):
    def test_script_and_its_test_are_deleted(self):
        self.assertFalse((REPO / "infra" / "scripts" / "trust-change.sh").exists())
        self.assertFalse((REPO / "infra" / "test" / "test_trust_change.py").exists())

    def test_no_tracked_file_names_the_old_procedure(self):
        hits = []
        for f in tracked_files():
            if f in ALLOWED:
                continue
            try:
                text = (REPO / f).read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue
            for n, line in enumerate(text.splitlines(), 1):
                if OLD_NAME.search(line):
                    hits.append(f"{f}:{n}")
        self.assertEqual(hits, [])

    def test_gitignore_keeps_the_log_folder_line_with_a_comment(self):
        lines = (REPO / ".gitignore").read_text(encoding="utf-8").splitlines()
        i = lines.index("trust-change-logs/")
        self.assertTrue(lines[i - 1].startswith("#"), "the line needs a comment above it")
        self.assertIn("폐지", lines[i - 1])


class Section4IsBootstrapOnly(unittest.TestCase):
    def setUp(self):
        self.s4 = section4()

    def test_no_json_block_and_no_grant_or_revoke_steps(self):
        self.assertNotIn("```json", self.s4)
        self.assertNotIn("TrustChangeOneRole", self.s4)
        self.assertNotIn("grant", self.s4.lower())
        self.assertNotIn("revoke", self.s4.lower())

    def test_states_the_rule(self):
        for needle in ("iam:UpdateAssumeRolePolicy", "bootstrap", "central-bootstrap.yaml", "describe-stack-resource-drifts",
                       "Check trust principals", "드리프트", "VercelOidcProviderArn", "VercelTeamSlug", "CreateRole"):
            self.assertIn(needle, self.s4, needle)

    def test_human_check_for_a_left_over_inline_policy(self):
        self.assertIn("aws iam list-role-policies --role-name AlarmOpsDeployCentral --profile $P", self.s4)
        self.assertIn("delete-role-policy", self.s4)
        self.assertIn("tr -d '\\r'", self.s4)
        self.assertNotRegex(self.s4, r"--profile <")

    def test_the_section_numbers_other_documents_cite_still_exist(self):
        text = DOC.read_text(encoding="utf-8")
        for h in ("## 4. ", "## 4-1. ", "## 4-2. "):
            self.assertIn("\n" + h, text, h)

    def test_3_2_remedy_three_is_narrowed(self):
        text = DOC.read_text(encoding="utf-8")
        m = re.search(r"보완책 세 가지: .*", text)
        self.assertTrue(m)
        self.assertIn("임시 권한 폐지", m.group(0))
        self.assertIn("UpdateAssumeRolePolicy", m.group(0))
        self.assertNotIn("TrustChange", m.group(0))


class GoLiveD57Line(unittest.TestCase):
    def test_line_596_states_the_narrow_fact(self):
        lines = GOLIVE.read_text(encoding="utf-8").splitlines()
        l = lines[595]
        self.assertIn("(D-57)", l)
        self.assertIn("기존 역할의 신뢰 정책을 바꾸는 권한(`iam:UpdateAssumeRolePolicy`)이 없고", l)
        self.assertIn("`CreateRole`", l)
        self.assertIn("D-57 수용 위험", l)
        self.assertIn("CloudTrail 알림", l)
        self.assertIn("plan 승인 전", l)
        self.assertIn("bootstrap", l)
        self.assertNotRegex(l, OLD_NAME)

    def test_troubleshooting_row_has_the_one_time_human_check(self):
        row = next(l for l in GOLIVE.read_text(encoding="utf-8").splitlines() if "iam-denied" in l and "UpdateAssumeRolePolicy" in l)
        self.assertIn("aws iam list-role-policies --role-name AlarmOpsDeployCentral --profile $P", row)
        self.assertIn("delete-role-policy", row)
        self.assertIn("continue-update-rollback", row)
        self.assertNotRegex(row, OLD_NAME)
        self.assertNotIn("임시 권한을 붙이고", row)


if __name__ == "__main__":
    unittest.main()
