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
ALLOWED = {"docs/decisions/DECISIONS.md", "infra/test/test_trust_anchor_docs_135.py"}
OLD_NAME = re.compile(r"trust-change|TrustChange|trust_change", re.I)
# the one exact old policy name a human must look for once (deploy-role-policy.md section 4, GO-LIVE table): only LINES that
# hold it are exempt, not whole files. The .gitignore line for the old log folder is exempt the same way.
OLD_POLICY = "AlarmOpsDeployCentral-TrustChange"


def names_old_procedure(line: str) -> bool:
    rest = line.replace(OLD_POLICY, "")
    if rest.strip() == "trust-change-logs/":
        return False
    return bool(OLD_NAME.search(rest))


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

    def test_no_allow_in_the_other_templates_grants_it_either(self):
        # central.yaml (SAM function `Policies:` and every resource policy), central-alerts.yaml, central-bus.yaml.
        # SAM policy templates (`- SQSSendMessagePolicy: {QueueName: ...}`) are dicts without a `Statement` key: policy_documents
        # walks into them and finds nothing, so only statement-shaped content is checked and the template NAMES are ignored on
        # purpose: a SAM policy template is a fixed AWS-owned document and none of them grants iam:UpdateAssumeRolePolicy
        # (and a new IAM role in central.yaml is stopped by test_central_has_no_iam_role_...).
        found = []
        for path in (CENTRAL, CENTRAL.with_name("central-alerts.yaml"), CENTRAL.with_name("central-bus.yaml")):
            res = tcb._load(path)["Resources"]
            seen = 0
            for name, r in res.items():
                for doc in policy_documents(r.get("Properties", {})):
                    for st in as_list(doc["Statement"]):
                        seen += 1
                        if allows_update_assume_role_policy(st):
                            found.append((path.name, name, st.get("Sid")))
            if path.name == "central-bus.yaml":  # holds no policy statements at all: pin that instead of a count
                self.assertEqual((seen, "AWS::IAM::" in path.read_text(encoding="utf-8")), (0, False))
            else:
                self.assertGreater(seen, 0, f"{path.name}: the scan must find statements (else it checks nothing)")
        self.assertEqual(found, [])

    def test_the_scan_meets_sam_policy_shapes(self):
        res = {"Properties": {"Policies": [{"SQSSendMessagePolicy": {"QueueName": "q"}},
                                           {"Statement": [{"Effect": "Allow", "Action": ["iam:*"], "Resource": "*"}]}]}}
        docs = list(policy_documents(res["Properties"]))
        self.assertEqual(len(docs), 1)
        self.assertTrue(allows_update_assume_role_policy(docs[0]["Statement"][0]))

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
                if names_old_procedure(line):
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
        self.assertIn(f"--policy-name {OLD_POLICY}", self.s4)
        self.assertNotIn("위에서_본_정책_이름", self.s4)
        self.assertIn("그 밖의 이름", self.s4)
        self.assertIn("중앙 계정이 따로", self.s4)

    def test_the_command_details_are_complete(self):
        self.assertIn("--output json", self.s4)
        self.assertIn("describe-stack-drift-detection-status", self.s4)
        self.assertIn("값은 보지 않는다", self.s4)
        self.assertIn("CloudFormation 드리프트", self.s4)

    def test_no_text_still_calls_the_old_permission_temporary(self):
        text = DOC.read_text(encoding="utf-8")
        self.assertNotIn("임시로 받는", text)
        self.assertNotIn("4장의 임시 권한 절차", text)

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
        self.assertIn("`DeleteRole`", m.group(0))
        self.assertIn("권한 경계", m.group(0))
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
        self.assertFalse(names_old_procedure(l))
        self.assertIn("`DeleteRole`", l)
        self.assertIn("권한 경계", l)
        self.assertEqual(len(lines[595].splitlines()), 1)

    def test_h0_evidence_line_says_how_to_remove_a_leftover(self):
        l = GOLIVE.read_text(encoding="utf-8").splitlines()[609]
        self.assertIn("(a)", l)
        self.assertIn("deploy-role-policy.md` 4장", l)

    def test_troubleshooting_row_has_the_one_time_human_check(self):
        row = next(l for l in GOLIVE.read_text(encoding="utf-8").splitlines() if "iam-denied" in l and "UpdateAssumeRolePolicy" in l)
        self.assertIn("aws iam list-role-policies --role-name AlarmOpsDeployCentral --profile $P", row)
        self.assertIn("delete-role-policy", row)
        self.assertIn("continue-update-rollback", row)
        self.assertFalse(names_old_procedure(row))
        self.assertNotIn("임시 권한을 붙이고", row)
        self.assertIn(f"--policy-name {OLD_POLICY}", row)
        self.assertIn("그 밖의 이름", row)
        self.assertIn("중앙 계정이 따로", row)
        self.assertNotIn("남은_정책_이름", row)


if __name__ == "__main__":
    unittest.main()
