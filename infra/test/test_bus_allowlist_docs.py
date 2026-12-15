"""Documents of the bus allow list automation (#327, D-68): GO-LIVE.md, deploy-role-policy.md and the other guides must
match the templates and must no longer tell a person to use AllowedAccountIds before installing. Offline; needs PyYAML.

Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

import test_bus_allowlist_stack as st
import test_central_alerts as tca
import test_central_bootstrap as tcb

REPO = tca.REPO
GOLIVE = tca.GOLIVE
H74 = "설치 직후: 연결 확인 → 허용 목록 확인 → 알람 상태 한 번 바꿔 수신 확인"
LEGACY_MARKERS = ("옛", "legacy", "마이그레이션", "migrate", "더 이상", "없앴", "없어졌", "사라", "제거", "삭제", "retired", "removed")


class GoLive(unittest.TestCase):
    def lines(self):
        return GOLIVE.read_text(encoding="utf-8").splitlines()

    def test_the_pinned_constants_of_the_alert_tests_are_unchanged(self):
        self.assertEqual(tca.GOLIVE_D57_LINE_NO, 596)
        self.assertEqual(tca.GOLIVE_CHECKBOX_COUNT, 40)

    def test_d57_line_and_checkbox_count(self):
        lines = self.lines()
        self.assertEqual(lines[596 - 1], tca.GOLIVE_D57_LINE)
        boxes = [l for l in lines if re.match(r"\s*- \[[ xX]\]", l)]
        self.assertEqual(len(boxes), 40)

    def test_section_7_4_heading_has_the_new_order(self):
        (head,) = [l for l in self.lines() if l.startswith("### 7-4.")]
        self.assertIn(H74, head)
        a, b, c = (head.index(x) for x in ("연결 확인", "허용 목록 확인", "알람 상태 한 번 바꿔 수신 확인"))
        self.assertLess(a, b)
        self.assertLess(b, c)

    def test_there_is_still_one_section_7_4(self):
        self.assertEqual(len([l for l in self.lines() if l.startswith("### 7-4.")]), 1)


class DeployRolePolicyDoc(unittest.TestCase):
    MAPPING = {"<PARTITION>": tcb.PARTITION, "<ACCOUNT_ID>": tcb.ACCOUNT, "<REGION>": tcb.REGION,
               "<SAM_ARTIFACT_BUCKET>": "my-artifacts-bucket", "<GITHUB_REPO_SUBJECT>": tcb.REPO_SUBJECT}

    def test_section_3_3_exists_after_3_2_with_two_json_blocks(self):
        heads = [l for l in tcb.DOC.read_text(encoding="utf-8").splitlines() if l.startswith("### 3-")]
        self.assertTrue(any(h.startswith("### 3-3.") for h in heads), heads)
        self.assertEqual(len([k for k in tcb.doc_blocks() if k.startswith("### 3-3.")]), 1)
        self.assertEqual(len(tcb.doc_blocks()[next(k for k in tcb.doc_blocks() if k.startswith("### 3-3."))]), 2)

    def test_section_2_equals_the_rendered_boundary(self):
        got = st.rendered_docs()["boundary"]
        self.assertEqual(tcb.fill(tcb.doc_policy("## 2."), self.MAPPING), got)
        self.assertIn("lambda:InvokeFunction", json.dumps(got))

    def test_section_3b_equals_the_rendered_iam_policy(self):
        got = st.rendered_docs()["policy_central_iam"]
        self.assertEqual(tcb.fill(tcb.doc_policy("### 3b."), self.MAPPING), got)
        self.assertIn("DenyBusAllowlistAnchor", [s.get("Sid") for s in got["Statement"]])

    def test_section_3_3_equals_the_rendered_role_trust_and_policy(self):
        _, role = st.role_resource()
        _, pol = st.policy_resource()
        trust = st.render_expr(role["Properties"]["AssumeRolePolicyDocument"])
        policy = st.render_expr(pol["Properties"]["PolicyDocument"])
        self.assertEqual(tcb.fill(tcb.doc_policy("### 3-3.", 0), self.MAPPING), trust)
        self.assertEqual(tcb.fill(tcb.doc_policy("### 3-3.", 1), self.MAPPING), policy)

    def test_statement_order_of_the_dedicated_policy_equals_the_document(self):
        _, pol = st.policy_resource()
        policy = st.render_expr(pol["Properties"]["PolicyDocument"])
        doc = tcb.doc_policy("### 3-3.", 1)
        self.assertEqual([s["Sid"] for s in policy["Statement"]], [s["Sid"] for s in doc["Statement"]])

    def test_doc_hashes_pin_the_new_blocks_and_every_hash_matches_the_document(self):
        for key in (("## 2.", 0), ("### 3b.", 0), ("### 3-3.", 0), ("### 3-3.", 1)):
            self.assertIn(key, tcb.DOC_HASHES, f"DOC_HASHES must pin {key}")
        import hashlib
        for (heading, idx), want in tcb.DOC_HASHES.items():
            with self.subTest(heading=heading, index=idx):
                canon = json.dumps(tcb.doc_policy(heading, idx), sort_keys=True, separators=(",", ":"))
                self.assertEqual(hashlib.sha256(canon.encode()).hexdigest(), want)


def stale_lines(text: str) -> list[str]:
    """Lines that mention AllowedAccountIds without saying it is the retired mechanism."""
    return [l for l in text.splitlines() if "AllowedAccountIds" in l and not any(m in l for m in LEGACY_MARKERS)]


class NoStaleAllowListAdvice(unittest.TestCase):
    def documents(self):
        for root in ("docs", "infra"):
            for p in sorted((REPO / root).rglob("*.md")):
                rel = p.relative_to(REPO).as_posix()
                if rel.startswith(("docs/decisions/", "docs/qa/", "docs/research/")):
                    continue
                yield p
        yield REPO / "README.md"

    def test_no_document_tells_a_person_to_use_allowed_account_ids(self):
        scanned = 0
        for p in self.documents():
            if not p.exists():
                continue
            scanned += 1
            with self.subTest(file=p.relative_to(REPO).as_posix()):
                self.assertEqual(stale_lines(p.read_text(encoding="utf-8")), [])
        self.assertGreater(scanned, 10)

    def test_the_scan_has_teeth(self):
        self.assertTrue(stale_lines("   - 파라미터: `AllowedAccountIds`는 비워 둔다. 비어 있으면 아무 고객도 넣지 못한다."))
        self.assertTrue(stale_lines("`AllowedAccountIds`에 계정을 쉼표로 넣고 스택을 갱신한다"))
        self.assertFalse(stale_lines("옛 `AllowedAccountIds` 파라미터는 없어졌다. 이전은 migrate로 한다."))

    def test_go_live_no_longer_has_the_parameter_step_for_the_bus_stack(self):
        text = GOLIVE.read_text(encoding="utf-8")
        self.assertNotIn("`AllowedAccountIds`는 비워 둔다", text)


if __name__ == "__main__":
    unittest.main()
