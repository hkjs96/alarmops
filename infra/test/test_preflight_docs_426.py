"""#426/#431: docs and script text that must follow the `preflight` environment secret SES_IDENTITY_ARN. Text checks only."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
GO_LIVE = (ROOT / "docs" / "GO-LIVE.md").read_text(encoding="utf-8").split("\n")
TAIL = "\n".join(GO_LIVE[596:])
MIGRATE = (ROOT / "infra" / "aws" / "MIGRATE-CENTRAL.md").read_text(encoding="utf-8")
CONFIG = (ROOT / "docs" / "CONFIG-VARIABLES.md").read_text(encoding="utf-8")
SETUP = (ROOT / "infra" / "scripts" / "setup-github-environments.sh").read_text(encoding="utf-8")


def sec(a, b):
    i = TAIL.index(a)
    return TAIL[i:TAIL.index(b, i)]


class PreflightSecretDocs(unittest.TestCase):
    def test_go_live_47_requires_main_only_branches_because_of_the_secret(self):
        step = sec("### 4-7. [사람] preflight 점검", "### 참고: 필요할 때만 하는 것")
        line = next(l for l in step.split("\n") if l.startswith("3. GitHub"))
        self.assertIn("필수", line)
        self.assertIn("`main`만", line)
        self.assertIn("SES_IDENTITY_ARN", line)
        self.assertRegex(line, r"비밀.*(분기|브랜치)|(분기|브랜치).*비밀")

    def test_go_live_47_table_has_a_ses_only_row(self):
        step = sec("**표 읽는 법**", "### 참고: 필요할 때만 하는 것")
        row = next((l for l in step.split("\n") if l.startswith("| `ses`만 NG")), None)
        self.assertIsNotNone(row, step)
        self.assertIn("`preflight` 환경 비밀 `SES_IDENTITY_ARN`", row)
        self.assertIn("central", row)
        self.assertIn("다른 계정", row)

    def test_go_live_52_and_stuck_rows_say_to_change_the_preflight_secret_too(self):
        hits = [l for l in TAIL.split("\n") if "SES_IDENTITY_ARN" in l and "preflight" in l]
        where = [n for n, l in enumerate(GO_LIVE, 1) if "SES_IDENTITY_ARN" in l and "preflight" in l]
        # anchored on headings, not line numbers: the 4-1 procedure grows and moves the 5th stage down
        stage5 = next(n for n, l in enumerate(GO_LIVE, 1) if l.startswith("## 5단계"))
        stuck5 = next(n for n, l in enumerate(GO_LIVE, 1) if l.startswith("### 막혔을 때 (5단계)"))
        self.assertTrue(any(stage5 < n < stuck5 for n in where), where)   # 5-2 item 8 / table
        self.assertTrue(any(n > stuck5 for n in where), where)              # stuck table
        self.assertGreaterEqual(len(hits), 4, hits)

    def test_migrate_central_env_table_has_the_preflight_row(self):
        row = next((l for l in MIGRATE.split("\n") if l.lstrip().startswith("| `preflight`(비밀)")), None)
        self.assertIsNotNone(row)
        self.assertIn("SES_IDENTITY_ARN", row)
        self.assertIn("--env preflight", row)

    def test_setup_script_points_at_the_preflight_secret(self):
        self.assertEqual(len(re.findall(r"preflight.*SES_IDENTITY_ARN|SES_IDENTITY_ARN.*preflight", SETUP)), 2, "header and end-of-run list")
        self.assertIn("docs/GO-LIVE.md 4-7", SETUP)

    def test_config_variables_notes_the_preflight_copy(self):
        lines = [l for l in CONFIG.split("\n") if "preflight" in l and "SES_IDENTITY_ARN" in l]
        self.assertGreaterEqual(len(lines), 2, lines)
        self.assertTrue(any(l.startswith("| `SES_IDENTITY_ARN`") for l in lines))


if __name__ == "__main__":
    unittest.main()
