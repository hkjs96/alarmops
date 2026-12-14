"""12/14 rehearsal: an account id in REHEARSAL_EXTERNAL_ID, and preflight asking for 7-4 before install.

Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import unittest

from rehearsal_support import ACCT, Sandbox

RUN = "run-0001"


class Base(unittest.TestCase):
    def setUp(self):
        self.sb = Sandbox()
        self.addCleanup(self.sb.close)

    def args(self, script, **kw):
        return self.sb.good_args(script, run_id=kw.pop("run_id", RUN), **kw)


class AccountIdAsExternalId(Base):
    def test_every_script_stops_before_any_aws_call(self):
        for script in ("preflight.sh", "install.sh", "verify.sh", "cleanup.sh"):
            with self.subTest(script=script):
                self.sb.calls_file.unlink(missing_ok=True)
                extra = ["--stack"] if script == "cleanup.sh" else []
                res = self.sb.run(script, self.args(script, extra=extra) if extra else self.args(script), external_id=ACCT)
                self.assertNotEqual(res.code, 0, res.text)
                self.assertIn("계정 ID", res.text)
                self.assertIn("ExternalId", res.text)
                self.assertEqual(self.sb.calls(), [], "no aws call may run with an account id as ExternalId")

    def test_install_message_is_not_the_masked_identity_error(self):
        res = self.sb.run("install.sh", self.args("install.sh"), external_id=ACCT)
        self.assertNotIn("계정 식별 결과가 이상하다", res.text)

    def test_a_real_external_id_still_installs(self):
        res = self.sb.run("install.sh", self.args("install.sh"))
        self.assertEqual(res.code, 0, res.text)


class PreflightChecklistOrder(Base):
    def test_preflight_does_not_ask_for_the_connection_check(self):
        res = self.sb.run("preflight.sh", self.args("preflight.sh"))
        self.assertEqual(res.code, 0, res.text)
        self.assertNotIn("7-4 연결 확인이 OK", res.text)
        self.assertIn("7-1", res.text)
        self.assertIn("ExternalId", res.text)
        self.assertIn("7-4 연결 확인은 install 뒤에 한다", res.text)


if __name__ == "__main__":
    unittest.main()
