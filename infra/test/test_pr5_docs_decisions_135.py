"""#135 PR-5: the decision log no longer cites the removed temporary trust-change control as a live one."""
import re
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TEXT = (REPO / "docs" / "decisions" / "DECISIONS.md").read_text(encoding="utf-8")
LINES = TEXT.splitlines()


def d67() -> str:
    m = re.search(r"\n### D-67 .*?(?=\n<a id=\"d-68\">)", TEXT, re.S)
    assert m, "D-67 section not found"
    return m.group(0)


class DecisionsAfterTrustChangeRemoval(unittest.TestCase):
    def test_d57_has_a_dated_correction_line(self):
        i = next(n for n, l in enumerate(LINES) if "임시 신뢰 변경 정책 1시간 자동 만료" in l)
        nxt = LINES[i + 1]
        self.assertIn("**보정", nxt)
        self.assertIn("12/", nxt)
        self.assertIn("UpdateAssumeRolePolicy", nxt)
        self.assertIn("GO-LIVE 4-1 10번", nxt)
        self.assertIn("CreateRole", nxt)

    def test_needs_human_step_row_has_no_temporary_permission(self):
        row = next(l for l in LINES if l.lstrip().startswith("| `gate:needs-human-step`"))
        self.assertNotIn("임시 권한", row)
        self.assertNotIn("임시 권한을 붙인 뒤", row)
        self.assertIn("GO-LIVE 4-1 10번", row)

    def test_d67_records_the_migration_status(self):
        s = d67()
        self.assertIn("#437", s)
        self.assertIn("12/21", s)
        self.assertIn("#428", s)
        self.assertIn("#432", s)
        self.assertIn("VercelOidcProviderArn", s)
        self.assertIn("실효 신뢰", s)


if __name__ == "__main__":
    unittest.main()
