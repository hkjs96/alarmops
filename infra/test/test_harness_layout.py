"""Offline checks for the two supported rehearsal entry paths."""

import unittest
from pathlib import Path


class HarnessLayout(unittest.TestCase):
    def test_legacy_entries_source_the_matching_implementation(self):
        infra = Path(__file__).resolve().parents[1]
        source = infra / "harness" / "rehearsal"
        legacy = infra / "scripts" / "rehearsal"
        names = {"common.sh", "preflight.sh", "install.sh", "verify.sh", "cleanup.sh", "replica-check.sh"}
        for name in names:
            with self.subTest(name=name):
                target = source / name
                self.assertTrue(target.is_file())
                lines = (legacy / name).read_text(encoding="utf-8").splitlines()
                commands = [line for line in lines if line.strip() and not line.startswith("#")]
                self.assertEqual(commands, ['source "$(dirname "${BASH_SOURCE[0]}")/../../harness/rehearsal/' + name + '"'])

    def test_local_account_table_stays_in_the_ignored_directory(self):
        root = Path(__file__).resolve().parents[2]
        local = "infra/scripts/rehearsal/accounts.local.json"
        self.assertIn(local, (root / ".gitignore").read_text(encoding="utf-8").splitlines())
        common = root / "infra/harness/rehearsal/common.sh"
        self.assertIn("REHEARSAL_ACCOUNTS_FILE:-$RH_REPO/" + local, common.read_text(encoding="utf-8"))
