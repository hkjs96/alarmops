"""Tests for .github/scripts/check_trust_principals.py (trust policy check after apply in deploy-central)."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / ".github" / "scripts" / "check_trust_principals.py"
ACCT = "123456789012"
PATH = "oidc.vercel.com/team"
PROVIDER = f"arn:aws:iam::{ACCT}:oidc-provider/{PATH}"
ENGINE_ARN = f"arn:aws:iam::{ACCT}:role/AlarmOpsCentral-Engine"
ENGINE, CALLER, CONSOLE = "AlarmOpsCentral-Engine", "AlarmOpsCentral-RemediatorCaller", "AlarmOpsCentral-VercelConsole"
COND = {"StringEquals": {f"{PATH}:aud": "https://vercel.com/team", f"{PATH}:sub": "owner:team:project:p:environment:production"}}


def stmt(principal, action="sts:AssumeRole", **extra):
    return {"Effect": "Allow", "Principal": principal, "Action": action, **extra}


def doc(*stmts):
    return {"Version": "2012-10-17", "Statement": list(stmts)}


def engine(**kw):
    return doc(stmt({"Service": "lambda.amazonaws.com"}, **kw))


def caller(**kw):
    return doc(stmt({"AWS": ENGINE_ARN}, **kw))


def console(**kw):
    kw.setdefault("Condition", COND)
    return doc(stmt({"Federated": PROVIDER}, "sts:AssumeRoleWithWebIdentity", **kw))


GOOD = {ENGINE: engine(), CALLER: caller(), CONSOLE: console()}


class Check(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())

    def run_check(self, docs=None, provider=PROVIDER, account=ACCT, **override):
        docs = {**(docs or GOOD), **override}
        args = []
        for role, d in docs.items():
            p = self.tmp / (role + ".json")
            p.write_text(d if isinstance(d, str) else json.dumps(d))
            args.append(f"{role}={p}")
        return subprocess.run([sys.executable, "-I", str(SCRIPT), account, provider, *args],
                              capture_output=True, text=True)

    def assert_fail(self, role=None, d=None, **kw):
        cp = self.run_check(**({role: d} if role else {}), **kw)
        self.assertEqual(cp.returncode, 1, cp.stdout)
        self.assertIn("::error::", cp.stdout)
        return cp

    def test_the_three_real_shapes_pass(self):
        cp = self.run_check()
        self.assertEqual(cp.returncode, 0, cp.stdout)
        self.assertNotIn("::error::", cp.stdout)
        self.assertNotIn("FAIL", cp.stdout)

    def test_other_same_account_role_in_engine_fails(self):
        self.assert_fail(ENGINE, doc(stmt({"AWS": f"arn:aws:iam::{ACCT}:role/Other"})))

    def test_other_same_account_role_or_root_in_caller_fails(self):
        for arn in (f"arn:aws:iam::{ACCT}:role/Other", f"arn:aws:iam::{ACCT}:root", f"arn:aws:iam::{ACCT}:user/u",
                    f"arn:aws:iam::999999999999:role/AlarmOpsCentral-Engine", ENGINE_ARN + "\n", ENGINE_ARN + "x"):
            with self.subTest(arn=arn):
                self.assert_fail(CALLER, doc(stmt({"AWS": arn})))

    def test_caller_extra_principal_fails(self):
        self.assert_fail(CALLER, doc(stmt({"AWS": [ENGINE_ARN, f"arn:aws:iam::{ACCT}:role/Other"]})))

    def test_lambda_in_console_fails(self):
        self.assert_fail(CONSOLE, doc(stmt({"Service": "lambda.amazonaws.com"}, "sts:AssumeRoleWithWebIdentity",
                                           Condition=COND)))
        self.assert_fail(CONSOLE, doc(stmt({"Federated": PROVIDER, "Service": "lambda.amazonaws.com"},
                                           "sts:AssumeRoleWithWebIdentity", Condition=COND)))

    def test_console_condition_required(self):
        self.assert_fail(CONSOLE, doc(stmt({"Federated": PROVIDER}, "sts:AssumeRoleWithWebIdentity")))
        for c in ({}, {"StringLike": COND["StringEquals"]},
                  {"StringEquals": {f"{PATH}:aud": "x"}}, {"StringEquals": {f"{PATH}:sub": "x"}},
                  {"StringEquals": {"other:aud": "x", "other:sub": "y"}}, {"StringEquals": {f"{PATH}:aud": "", f"{PATH}:sub": "y"}}):
            with self.subTest(cond=c):
                self.assert_fail(CONSOLE, console(Condition=c))

    def test_console_federated_must_equal_provider(self):
        for f in (f"arn:aws:iam::{ACCT}:oidc-provider/token.actions.githubusercontent.com", PROVIDER + "/x",
                  PROVIDER + "\n", "accounts.google.com"):
            with self.subTest(f=f):
                self.assert_fail(CONSOLE, doc(stmt({"Federated": f}, "sts:AssumeRoleWithWebIdentity", Condition=COND)))
        self.assert_fail(provider="")

    def test_empty_lists_and_values_fail(self):
        for role, ptype in ((ENGINE, "Service"), (CALLER, "AWS"), (CONSOLE, "Federated")):
            for v in ([], "", [""], {}):
                with self.subTest(role=role, v=v):
                    self.assert_fail(role, doc(stmt({ptype: v}, "sts:AssumeRoleWithWebIdentity" if role == CONSOLE else "sts:AssumeRole",
                                                    Condition=COND)))

    def test_newline_in_service_fails(self):
        self.assert_fail(ENGINE, doc(stmt({"Service": "lambda.amazonaws.com\n"})))
        self.assert_fail(ENGINE, doc(stmt({"Service": ["lambda.amazonaws.com", "events.amazonaws.com"]})))

    def test_actions(self):
        self.assert_fail(ENGINE, doc(stmt({"Service": "lambda.amazonaws.com"}, "sts:AssumeRoleWithWebIdentity")))
        self.assert_fail(CONSOLE, doc(stmt({"Federated": PROVIDER}, "sts:AssumeRole", Condition=COND)))
        self.assert_fail(ENGINE, doc(stmt({"Service": "lambda.amazonaws.com"}, "sts:*")))
        self.assert_fail(ENGINE, doc(stmt({"Service": "lambda.amazonaws.com"}, ["sts:AssumeRole", "iam:*"])))
        bad = stmt({"Service": "lambda.amazonaws.com"})
        del bad["Action"]
        self.assert_fail(ENGINE, doc({**bad, "NotAction": "sts:TagSession"}))
        self.assert_fail(ENGINE, doc(bad))
        self.assertEqual(self.run_check(**{ENGINE: doc(stmt({"Service": "lambda.amazonaws.com"}, ["sts:AssumeRole"]))}).returncode, 0)

    def test_effect_and_second_statement(self):
        self.assert_fail(ENGINE, doc({**stmt({"Service": "lambda.amazonaws.com"}), "Effect": "Deny"}))
        self.assert_fail(ENGINE, doc(stmt({"Service": "lambda.amazonaws.com"}), stmt({"AWS": "*"})))
        self.assert_fail(ENGINE, doc(stmt({"Service": "lambda.amazonaws.com"}), stmt("*")))

    def test_wildcards_and_empty_documents(self):
        for d in (doc(stmt("*")), doc(stmt({"AWS": "*"})), doc(stmt({})), {"Statement": []}, {"Version": "x"},
                  {"Statement": [{"Effect": "Allow", "NotPrincipal": {"AWS": ENGINE_ARN}, "Action": "sts:AssumeRole"}]},
                  {"Statement": [{"Effect": "Allow", "Action": "sts:AssumeRole"}]}):
            with self.subTest(doc=d):
                self.assert_fail(ENGINE, d)

    def test_unreadable_missing_and_unexpected(self):
        self.assert_fail(ENGINE, "not json")
        missing = {k: v for k, v in GOOD.items() if k != CALLER}
        cp = self.run_check(missing)
        self.assertEqual(cp.returncode, 1)
        self.assertIn(CALLER, cp.stdout)
        self.assert_fail(**{"AlarmOpsCentral-Other": GOOD[ENGINE]})

    def test_bad_account_and_usage(self):
        self.assertEqual(self.run_check(account="123").returncode, 1)
        self.assertEqual(self.run_check(account=ACCT + "\n").returncode, 1)
        cp = subprocess.run([sys.executable, "-I", str(SCRIPT), ACCT], capture_output=True, text=True)
        self.assertEqual(cp.returncode, 2)

    def test_every_failing_role_is_reported(self):
        cp = self.assert_fail(ENGINE, doc(stmt("*")), **{CALLER: doc(stmt({"AWS": f"arn:aws:iam::{ACCT}:root"}))})
        self.assertIn(f"role of {ENGINE}".replace("role of ", "Trust policy of "), cp.stdout)
        self.assertIn(f"Trust policy of {CALLER}", cp.stdout)


class ProviderIsNotPrinted(unittest.TestCase):
    """#422 B1: the provider ARN is a secret; the summary file is not reliably masked, so the script never prints it."""
    FAKE = "arn:aws:iam::123456789601:oidc-provider/oidc.example.test/team-example"
    LABEL = "<vercel-oidc-provider>"
    C = {"StringEquals": {"oidc.example.test/team-example:aud": "https://example.test/team",
                          "oidc.example.test/team-example:sub": "owner:team:project:p:environment:production"}}

    def run_with(self, console_doc):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(__import__("shutil").rmtree, tmp, ignore_errors=True)
        docs = {ENGINE: engine(), CALLER: caller(), CONSOLE: console_doc}
        args = []
        for role, d in docs.items():
            p = tmp / (role + ".json")
            p.write_text(json.dumps(d))
            args.append(f"{role}={p}")
        return subprocess.run([sys.executable, "-I", str(SCRIPT), ACCT, self.FAKE, *args], capture_output=True, text=True)

    def good_console(self, federated):
        return doc(stmt({"Federated": federated}, "sts:AssumeRoleWithWebIdentity", Condition=self.C))

    def test_accepted_run_prints_the_label_and_never_the_value(self):
        cp = self.run_with(self.good_console(self.FAKE))
        self.assertEqual(cp.returncode, 0, cp.stdout)
        self.assertNotIn(self.FAKE, cp.stdout + cp.stderr)
        self.assertNotIn("team-example", cp.stdout + cp.stderr)
        self.assertIn(f"`{self.LABEL}`", cp.stdout)

    def test_rejected_run_never_prints_the_value_in_table_or_error_line(self):
        # extra principal that contains the provider: set differs -> FAIL rows and ::error:: lines
        d = doc(stmt({"Federated": [self.FAKE, "accounts.google.com"]}, "sts:AssumeRoleWithWebIdentity", Condition=self.C))
        cp = self.run_with(d)
        self.assertEqual(cp.returncode, 1, cp.stdout)
        self.assertIn("::error::", cp.stdout)
        self.assertNotIn(self.FAKE, cp.stdout + cp.stderr)
        self.assertNotIn("team-example", cp.stdout + cp.stderr)
        self.assertIn(self.LABEL, cp.stdout)
        # a wrong value that merely contains the provider must not leak it either
        cp = self.run_with(self.good_console(self.FAKE + "/x"))
        self.assertEqual(cp.returncode, 1, cp.stdout)
        self.assertNotIn(self.FAKE, cp.stdout + cp.stderr)
        self.assertNotIn("team-example", cp.stdout + cp.stderr)

    def test_missing_condition_keys_do_not_leak_the_provider_path(self):
        bad = {"StringEquals": {"other.example.test:aud": "x"}}
        cp = self.run_with(doc(stmt({"Federated": self.FAKE}, "sts:AssumeRoleWithWebIdentity", Condition=bad)))
        self.assertEqual(cp.returncode, 1, cp.stdout)
        self.assertIn("lacks", cp.stdout)
        for frag in ("team-example", "oidc.example.test/", self.FAKE):
            self.assertNotIn(frag, cp.stdout + cp.stderr)

    def test_other_values_are_still_printed(self):
        cp = self.run_with(self.good_console("accounts.google.com"))
        self.assertEqual(cp.returncode, 1)
        self.assertIn("accounts.google.com", cp.stdout)

    # ---- #426 item 8: any Vercel OIDC provider principal is replaced, equal to the expected value or not ----
    def _federated_run(self, federated, provider=None):
        d = doc(stmt({"Federated": federated}, "sts:AssumeRoleWithWebIdentity", Condition=self.C))
        return self.run_with(d) if provider is None else self._run_provider(d, provider)

    def _run_provider(self, console_doc, provider):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(__import__("shutil").rmtree, tmp, ignore_errors=True)
        args = []
        for role, d in {ENGINE: engine(), CALLER: caller(), CONSOLE: console_doc}.items():
            p = tmp / (role + ".json")
            p.write_text(json.dumps(d))
            args.append(f"{role}={p}")
        return subprocess.run([sys.executable, "-I", str(SCRIPT), ACCT, provider, *args], capture_output=True, text=True)

    def test_case_variants_of_a_vercel_provider_are_labelled_not_printed(self):
        base = "arn:aws:iam::123456789602:oidc-provider/oidc.vercel.com/other-team-example"
        variants = [base, base.upper(), base.replace("oidc.vercel.com", "OIDC.Vercel.COM"),
                    base.replace("arn:aws:", "ARN:AWS:"), base.replace("oidc-provider", "OIDC-Provider"),
                    "arn:aws-cn:iam::123456789602:oidc-provider/oidc.vercel.com/other-team-example",
                    "arn:aws:iam::123456789602:oidc-provider/oidc.vercel.com"]
        for v in variants:
            with self.subTest(v=v):
                cp = self._federated_run(v)  # expected provider is the example.test one, so this principal is wrong
                out = cp.stdout + cp.stderr
                self.assertEqual(cp.returncode, 1, out)
                self.assertIn(self.LABEL, out)
                self.assertNotIn("other-team-example", out.lower())
                self.assertNotIn("other-team-example".upper(), out)
                self.assertNotIn("123456789602", out)
                self.assertNotIn("oidc.vercel.com", out.lower())

    def test_expected_provider_given_in_other_case_is_labelled_in_table_errors_and_why(self):
        prov = "arn:aws:iam::123456789603:oidc-provider/oidc.vercel.com/team-example"
        cond = {"StringEquals": {"oidc.vercel.com/team-example:aud": "a", "oidc.vercel.com/team-example:sub": "b"}}
        for fed in (prov, prov.upper(), prov.replace("oidc.vercel.com", "OIDC.VERCEL.COM")):
            with self.subTest(fed=fed):
                cp = self._run_provider(doc(stmt({"Federated": [fed, "accounts.google.com"]}, "sts:AssumeRoleWithWebIdentity", Condition=cond)), prov)
                out = cp.stdout + cp.stderr
                self.assertEqual(cp.returncode, 1, out)
                for frag in ("team-example", "TEAM-EXAMPLE", "123456789603", "vercel.com", "VERCEL.COM"):
                    self.assertNotIn(frag, out, frag)
                self.assertIn(self.LABEL, out)
        # condition keys written in another case: the "lacks <path>:aud" why text must not print the path either
        bad = {"StringEquals": {"OTHER.example.test:aud": "x"}}
        cp = self._run_provider(doc(stmt({"Federated": prov}, "sts:AssumeRoleWithWebIdentity", Condition=bad)), prov.upper())
        self.assertEqual(cp.returncode, 1, cp.stdout)
        self.assertNotIn("team-example", (cp.stdout + cp.stderr).lower())

    def test_non_vercel_providers_are_still_printed(self):
        cp = self._federated_run("arn:aws:iam::123456789602:oidc-provider/token.actions.githubusercontent.com")
        self.assertEqual(cp.returncode, 1)
        self.assertIn("token.actions.githubusercontent.com", cp.stdout)

    # ---- #431 S3: wildcard account, bare host/path outside an ARN, whitespace around the expected provider ----
    def test_wildcard_or_odd_account_vercel_arns_are_labelled(self):
        for fed in ("arn:aws:iam::*:oidc-provider/oidc.vercel.com/wild-team-example",
                    "arn:aws:iam::12345:oidc-provider/oidc.vercel.com/short-team-example",
                    "arn:*:iam::*:oidc-provider/OIDC.VERCEL.COM/wild-team-example"):
            with self.subTest(fed=fed):
                cp = self._federated_run(fed)
                out = cp.stdout + cp.stderr
                self.assertEqual(cp.returncode, 1, out)
                self.assertIn(self.LABEL, out)
                self.assertNotIn("team-example", out.lower())
                self.assertNotIn("vercel.com", out.lower())

    def test_bare_vercel_host_and_path_outside_an_arn_is_labelled(self):
        for fed in ("oidc.vercel.com/bare-team-example", "OIDC.VERCEL.COM/bare-team-example", "https://oidc.vercel.com/bare-team-example"):
            with self.subTest(fed=fed):
                cp = self._federated_run(fed)
                out = cp.stdout + cp.stderr
                self.assertEqual(cp.returncode, 1, out)
                self.assertNotIn("bare-team-example", out.lower())
                self.assertNotIn("vercel.com", out.lower())
                self.assertIn(self.LABEL, out)

    def test_expected_provider_with_surrounding_whitespace_still_matches_and_is_labelled(self):
        for suffix in ("\n", " ", "\r\n"):
            with self.subTest(suffix=repr(suffix)):
                cp = self._run_provider(self.good_console(self.FAKE), self.FAKE + suffix)
                self.assertEqual(cp.returncode, 0, cp.stdout)
                self.assertNotIn("team-example", cp.stdout + cp.stderr)
                self.assertIn(f"`{self.LABEL}`", cp.stdout)
        cp = self._run_provider(self.good_console(self.FAKE + "/x"), self.FAKE + "\n")
        self.assertEqual(cp.returncode, 1)
        self.assertNotIn("team-example", cp.stdout + cp.stderr)


if __name__ == "__main__":
    unittest.main()
