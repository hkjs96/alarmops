"""Behaviour of the bus allow list function (#327, D-68): the Code.ZipFile of central-bootstrap.yaml run against fake AWS clients.

The request/response contract and the refused/error codes are fixed in the #327 <-> #328 contract comment and in
bus_allowlist_support.py. Expected values come from that contract and from the infra/test/fixtures/bus_statement_acct.json
statement, never from what the function returns. Offline; needs PyYAML.

Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import copy
import json
import re
import unittest

from bus_allowlist_support import (
    CENTRAL_ACCOUNT, CUSTOMER, EXTERNAL_ID, FIXTURE, LEGACY_SID, LOG_KEYS, OTHER, BUS_NAME,
    FakeAws, FakeClientError, Run, canonical, legacy_statement, log_event_names, policy_of,
    stmt_other, valid_add, valid_remove, bus_arn,
)

RESULTS = {"added", "already", "removed", "absent", "refused", "error"}


def run(fake=None, event=None, env=None, drop_env=(), context=None):
    fake = fake or FakeAws()
    resp, lines = Run(fake, env, drop_env).invoke(event, context)
    return fake, resp, lines


def reader_arn(account=CUSTOMER, partition="aws"):
    return ":".join(["arn", partition, "iam", "", account, "role/AlarmOps-Reader"])


class Shape:
    def check(self, resp):
        self.assertIsInstance(resp, dict)
        self.assertLessEqual(set(resp), {"ok", "result", "code"})
        self.assertIsInstance(resp["ok"], bool)
        self.assertIn(resp["result"], RESULTS)
        if resp["result"] in ("refused", "error"):
            self.assertIs(resp["ok"], False)
            self.assertTrue(resp.get("code"))
        else:
            self.assertIs(resp["ok"], True)


class RequestValidation(unittest.TestCase, Shape):
    """Every bad input is refused with the contract code and no AWS call happens."""

    def refused(self, event, code, accept=None, **kw):
        fake, resp, _ = run(event=event, **kw)
        self.check(resp)
        self.assertEqual(resp["result"], "refused", (event, resp))
        self.assertIn(resp["code"], accept or (code,), (event, resp))
        self.assertEqual(fake.calls, [], f"AWS was called for {event!r}")

    def test_schema(self):
        for ev in (None, [], "add", 7, {}, valid_add(schemaVersion=2), valid_add(schemaVersion="1"), valid_add(schemaVersion=0)):
            with self.subTest(event=ev):
                self.refused(ev, "INVALID_REQUEST")
        ev = valid_add()
        del ev["schemaVersion"]
        self.refused(ev, "INVALID_REQUEST")

    def test_action(self):
        for action in ("ADD", "update", "", None, 1, ["add"], "add "):
            with self.subTest(action=action):
                self.refused(valid_add(action=action), "INVALID_REQUEST")
        ev = valid_add()
        del ev["action"]
        self.refused(ev, "INVALID_REQUEST")

    def test_account_id(self):
        bad = ("123", "1111222233334", "abcdefghijkl", "11112222333", " 111122223333", "111122223333 ",
               "111122223333\n",                      # a $ anchor accepts the trailing newline
               "１１１１２２２２３３３３",  # full-width digits match \d
               111122223333, None, "", ["111122223333"])
        for acct in bad:
            for make in (valid_add, valid_remove):
                with self.subTest(account=acct, action=make.__name__):
                    self.refused(make(accountId=acct), "INVALID_ACCOUNT")

    def test_account_id_missing(self):
        for make in (valid_add, valid_remove):
            ev = make()
            del ev["accountId"]
            self.refused(ev, "INVALID_ACCOUNT", accept=("INVALID_ACCOUNT", "INVALID_REQUEST"))

    def test_cloud_account_id(self):
        for v in ("", None, 123, ["x"], {}):
            for make in (valid_add, valid_remove):
                with self.subTest(value=v, action=make.__name__):
                    self.refused(make(cloudAccountId=v), "INVALID_REQUEST")
        ev = valid_add()
        del ev["cloudAccountId"]
        self.refused(ev, "INVALID_REQUEST")

    def test_reason(self):
        for v in ("check_connection", "OTHER", "", 7, None, ["DISABLED"]):
            for make in (valid_add, valid_remove):
                with self.subTest(value=v, action=make.__name__):
                    self.refused(make(reason=v), "INVALID_REASON")
        ev = valid_remove()
        del ev["reason"]
        self.refused(ev, "INVALID_REASON", accept=("INVALID_REASON", "INVALID_REQUEST"))

    def test_external_id_is_checked_for_add(self):
        bad = ("", "a", "has space", "bad\nid", "semi;colon", "x" * 1217, 123, ["x"])
        for v in bad:
            with self.subTest(value=v if not isinstance(v, str) else v[:20]):
                self.refused(valid_add(externalId=v), "INVALID_EXTERNAL_ID")
        ev = valid_add()
        del ev["externalId"]
        self.refused(ev, "INVALID_EXTERNAL_ID", accept=("INVALID_EXTERNAL_ID", "INVALID_REQUEST"))

    def test_denied_accounts_are_the_central_account_and_the_deny_list(self):
        for acct in (CENTRAL_ACCOUNT, "555566667777", "444455556666"):
            for ev in (valid_add(accountId=acct), valid_remove(accountId=acct)):
                with self.subTest(account=acct, action=ev["action"]):
                    self.refused(ev, "DENIED_ACCOUNT")

    def test_deny_list_is_read_from_the_environment(self):
        self.refused(valid_add(accountId="777788889999"), "DENIED_ACCOUNT", env={"DENY_ACCOUNT_IDS": "777788889999"})
        # empty list: only the central account stays denied, and the function still works
        fake, resp, _ = run(FakeAws(), valid_add(accountId="555566667777"), env={"DENY_ACCOUNT_IDS": ""})
        self.assertEqual(resp["result"], "added", resp)

    def test_valid_requests_pass_validation(self):
        for ev in (valid_add(), valid_remove(), valid_remove(reason="TERMINATED"), valid_remove(reason="PURGED")):
            _, resp, _ = run(event=ev)
            self.check(resp)
            self.assertNotEqual(resp.get("code"), "INVALID_REQUEST", ev)
            self.assertNotEqual(resp["result"], "refused", (ev, resp))


class AddFlow(unittest.TestCase, Shape):
    def test_assume_role_failure_is_refused_and_nothing_is_written(self):
        fake = FakeAws(policy_of(stmt_other()))
        fake.fail["assume_role"] = FakeClientError("not authorized", "AccessDenied")
        fake, resp, _ = run(fake, valid_add())
        self.check(resp)
        self.assertEqual((resp["ok"], resp["result"], resp["code"]), (False, "refused", "ASSUME_ROLE_FAILED"))
        self.assertEqual(fake.writes(), [])
        self.assertEqual(fake.statements(), [stmt_other()])

    def test_account_mismatch_is_refused_and_nothing_is_written(self):
        fake = FakeAws(policy_of(stmt_other()))
        fake.assume_account = "777788889999"
        fake, resp, _ = run(fake, valid_add())
        self.check(resp)
        self.assertEqual((resp["ok"], resp["result"], resp["code"]), (False, "refused", "ACCOUNT_MISMATCH"))
        self.assertEqual(fake.writes(), [])

    def test_the_customer_reader_role_is_assumed_with_the_external_id_for_at_most_an_hour(self):
        fake, resp, _ = run(FakeAws(), valid_add())
        (call,) = [kw for s, op, kw in fake.calls if op == "assume_role"]
        self.assertEqual(call["RoleArn"], reader_arn())
        self.assertEqual(call["ExternalId"], EXTERNAL_ID)
        self.assertLessEqual(call.get("DurationSeconds", 3600), 3600)
        self.assertRegex(call["RoleSessionName"], r"^[\w+=,.@-]{2,64}$")
        self.assertNotIn(EXTERNAL_ID, call["RoleSessionName"])

    def test_the_check_comes_before_any_write(self):
        fake, resp, _ = run(FakeAws(), valid_add())
        ops = fake.ops()
        self.assertEqual(resp["result"], "added", resp)
        self.assertLess(ops.index("assume_role"), ops.index("put_permission"))

    def test_add_to_an_empty_policy_writes_exactly_the_canonical_statement(self):
        fake, resp, _ = run(FakeAws(None), valid_add())
        self.check(resp)
        self.assertEqual((resp["ok"], resp["result"]), (True, "added"))
        self.assertEqual(fake.policy["Version"], "2012-10-17")
        self.assertEqual(fake.statements(), [canonical()])
        (put,) = [kw for s, op, kw in fake.calls if op == "put_permission"]
        self.assertEqual(put["EventBusName"], BUS_NAME)

    def test_add_changes_only_the_target_sid_and_keeps_the_other_statements(self):
        legacy = legacy_statement(":".join(["arn", "aws", "iam", "", OTHER, "root"]))
        others = [legacy, stmt_other("333344445555"), stmt_other(OTHER)]
        fake, resp, _ = run(FakeAws(policy_of(*others)), valid_add())
        self.assertEqual(resp["result"], "added", resp)
        got = fake.statements()
        self.assertEqual([s for s in got if s["Sid"] != "acct-" + CUSTOMER], others)
        self.assertEqual([s for s in got if s["Sid"] == "acct-" + CUSTOMER], [canonical()])
        self.assertEqual(len(got), len(others) + 1)

    def test_already_when_the_statement_equals_the_canonical_one(self):
        fake, resp, _ = run(FakeAws(policy_of(legacy_statement("x"), canonical())), valid_add())
        self.check(resp)
        self.assertEqual((resp["ok"], resp["result"]), (True, "already"))
        self.assertEqual(fake.writes(), [])

    def test_eventbridge_singleton_source_after_put_and_on_repeat(self):
        def scalar(fake):
            fake.statements()[-1]["Condition"]["StringLike"]["events:source"] = "aws.*"

        fake = FakeAws()
        fake.after_put = scalar
        fake, resp, _ = run(fake, valid_add())
        self.assertEqual((resp["ok"], resp["result"]), (True, "added"))
        fresh = FakeAws(fake.policy)
        fresh, resp, _ = run(fresh, valid_add())
        self.assertEqual((resp["ok"], resp["result"]), (True, "already"))
        self.assertEqual(fresh.writes(), [])

    def test_a_different_statement_with_the_same_sid_is_rewritten_to_the_canonical_one(self):
        widened = copy.deepcopy(canonical())
        widened["Principal"] = {"AWS": "*"}
        del widened["Condition"]
        keep = stmt_other()
        fake, resp, _ = run(FakeAws(policy_of(widened, keep)), valid_add())
        self.check(resp)
        self.assertTrue(resp["ok"], resp)
        self.assertNotEqual(resp["result"], "already")
        self.assertEqual(sorted(fake.statements(), key=lambda s: s["Sid"]), sorted([canonical(), keep], key=lambda s: s["Sid"]))
        self.assertEqual(len(fake.statements()), 2)

    def test_scalar_source_with_a_wider_principal_is_not_already_and_is_rewritten(self):
        stored = copy.deepcopy(canonical())
        stored["Condition"]["StringLike"]["events:source"] = "aws.*"
        control, resp, _ = run(FakeAws(policy_of(stored)), valid_add())
        self.assertEqual((resp["ok"], resp["result"]), (True, "already"), "control: the scalar form alone is accepted")
        self.assertEqual(control.writes(), [])
        widened = copy.deepcopy(stored)
        widened["Principal"] = {"AWS": "*"}
        keep = stmt_other()
        fake, resp, _ = run(FakeAws(policy_of(widened, keep)), valid_add())
        self.check(resp)
        self.assertTrue(resp["ok"], resp)
        self.assertNotEqual(resp["result"], "already")
        self.assertNotEqual(fake.writes(), [])
        self.assertEqual([s for s in fake.statements() if s["Sid"] == "acct-" + CUSTOMER], [canonical()])
        self.assertIn(keep, fake.statements())

    def test_describe_failure(self):
        fake = FakeAws(policy_of(stmt_other()))
        fake.fail["describe_event_bus"] = FakeClientError("denied")
        fake, resp, _ = run(fake, valid_add())
        self.check(resp)
        self.assertEqual((resp["ok"], resp["result"], resp["code"]), (False, "error", "DESCRIBE_FAILED"))
        self.assertEqual(fake.writes(), [])

    def test_put_failure(self):
        fake = FakeAws(policy_of(stmt_other()))
        fake.fail["put_permission"] = FakeClientError("denied")
        fake, resp, _ = run(fake, valid_add())
        self.check(resp)
        self.assertEqual((resp["ok"], resp["result"], resp["code"]), (False, "error", "PUT_FAILED"))
        self.assertEqual(fake.statements(), [stmt_other()])

    def test_verify_describe_failure(self):
        fake = FakeAws(policy_of(stmt_other()))
        fake.fail_describe_on[2] = FakeClientError("throttled", "ThrottlingException")
        fake, resp, _ = run(fake, valid_add())
        self.check(resp)
        self.assertEqual((resp["ok"], resp["result"], resp["code"]), (False, "error", "VERIFY_FAILED"))

    def test_other_statements_changing_around_the_write_is_an_error(self):
        def rogue(f):
            f.policy["Statement"].append({"Sid": "Rogue", "Effect": "Allow", "Principal": "*", "Action": "events:PutEvents",
                                          "Resource": bus_arn()})
        fake = FakeAws(policy_of(stmt_other()))
        fake.after_put = rogue
        fake, resp, _ = run(fake, valid_add())
        self.check(resp)
        self.assertEqual((resp["ok"], resp["result"]), (False, "error"))

    def test_other_statement_edited_around_the_write_is_an_error(self):
        def edit(f):
            f.policy["Statement"][0]["Action"] = "events:*"
        fake = FakeAws(policy_of(stmt_other()))
        fake.after_put = edit
        fake, resp, _ = run(fake, valid_add())
        self.assertEqual((resp["ok"], resp["result"]), (False, "error"))

    def test_the_statement_missing_after_the_write_is_an_error(self):
        fake = FakeAws(policy_of(stmt_other()))
        fake.after_put = lambda f: f.policy.update(Statement=[s for s in f.policy["Statement"] if s["Sid"] != "acct-" + CUSTOMER])
        fake, resp, _ = run(fake, valid_add())
        self.assertEqual((resp["ok"], resp["result"]), (False, "error"))


class RemoveFlow(unittest.TestCase, Shape):
    def test_remove_needs_no_check_and_no_assume_role(self):
        fake, resp, _ = run(FakeAws(policy_of(canonical())), valid_remove())
        self.assertEqual(resp["result"], "removed", resp)
        self.assertEqual(fake.ops("sts"), [])

    def test_absent_when_there_is_no_such_statement(self):
        for pol in (None, policy_of(stmt_other()), policy_of(legacy_statement("x"), stmt_other())):
            with self.subTest(policy=pol):
                fake, resp, _ = run(FakeAws(pol), valid_remove())
                self.check(resp)
                self.assertEqual((resp["ok"], resp["result"]), (True, "absent"))
                self.assertEqual(fake.writes(), [])

    def test_removed_drops_only_the_target_statement(self):
        others = [legacy_statement(":".join(["arn", "aws", "iam", "", OTHER, "root"])), stmt_other(OTHER)]
        fake, resp, _ = run(FakeAws(policy_of(canonical(), *others)), valid_remove())
        self.check(resp)
        self.assertEqual((resp["ok"], resp["result"]), (True, "removed"))
        self.assertEqual(fake.statements(), others)

    def test_removing_the_last_statement_leaves_no_account_allowed(self):
        fake, resp, _ = run(FakeAws(policy_of(canonical())), valid_remove())
        self.assertEqual((resp["ok"], resp["result"]), (True, "removed"))
        self.assertEqual(fake.statements(), [])

    def test_still_allowed_when_the_old_cfn_statement_keeps_the_account(self):
        forms = (
            [":".join(["arn", "aws", "iam", "", CUSTOMER, "root"]), ":".join(["arn", "aws", "iam", "", OTHER, "root"])],
            [CUSTOMER, OTHER],
        )
        for principals in forms:
            with self.subTest(principals=principals):
                fake, resp, _ = run(FakeAws(policy_of(legacy_statement(*principals), canonical())), valid_remove())
                self.check(resp)
                self.assertEqual((resp["ok"], resp["result"], resp["code"]), (False, "error", "STILL_ALLOWED"))
        # a bare string principal is the third form EventBridge returns
        st = legacy_statement()
        st["Principal"] = {"AWS": CUSTOMER}
        _, resp, _ = run(FakeAws(policy_of(st, canonical())), valid_remove())
        self.assertEqual((resp["result"], resp.get("code")), ("error", "STILL_ALLOWED"))

    def test_still_allowed_even_when_only_the_old_statement_has_the_account(self):
        st = legacy_statement(":".join(["arn", "aws", "iam", "", CUSTOMER, "root"]))
        _, resp, _ = run(FakeAws(policy_of(st)), valid_remove())
        self.assertEqual((resp["ok"], resp["result"], resp["code"]), (False, "error", "STILL_ALLOWED"))

    def test_other_accounts_in_the_old_statement_are_not_a_problem(self):
        st = legacy_statement(":".join(["arn", "aws", "iam", "", OTHER, "root"]))
        fake, resp, _ = run(FakeAws(policy_of(st, canonical())), valid_remove())
        self.assertEqual((resp["ok"], resp["result"]), (True, "removed"))

    def test_remove_failure(self):
        fake = FakeAws(policy_of(canonical(), stmt_other()))
        fake.fail["write"] = FakeClientError("denied")  # fails whichever write call the function uses
        fake, resp, _ = run(fake, valid_remove())
        self.check(resp)
        self.assertEqual((resp["ok"], resp["result"], resp["code"]), (False, "error", "REMOVE_FAILED"))
        self.assertEqual([s["Sid"] for s in fake.statements()], ["acct-" + CUSTOMER, "acct-" + OTHER])

    def test_describe_failure_is_an_error_and_writes_nothing(self):
        fake = FakeAws(policy_of(canonical()))
        fake.fail["describe_event_bus"] = FakeClientError("denied")
        fake, resp, _ = run(fake, valid_remove())
        self.check(resp)
        self.assertEqual((resp["ok"], resp["result"]), (False, "error"))
        self.assertIn(resp["code"], ("DESCRIBE_FAILED", "REMOVE_FAILED"))
        self.assertEqual(fake.writes(), [])


class Partition(unittest.TestCase):
    def test_aws_statement_equals_the_fixture(self):
        fake, resp, _ = run(FakeAws(None, "aws"), valid_add())
        self.assertEqual(resp["result"], "added", resp)
        (st,) = fake.statements()
        self.assertEqual(st, FIXTURE)

    def test_the_reader_arn_and_the_principal_follow_the_partition(self):
        for partition in ("aws", "aws-cn"):
            with self.subTest(partition=partition):
                fake, resp, _ = run(FakeAws(None, partition), valid_add(), env={"PARTITION": partition})
                self.assertEqual(resp["result"], "added", resp)
                (call,) = [kw for s, op, kw in fake.calls if op == "assume_role"]
                self.assertEqual(call["RoleArn"], reader_arn(CUSTOMER, partition))
                (st,) = fake.statements()
                self.assertEqual(st["Principal"], {"AWS": ":".join(["arn", partition, "iam", "", CUSTOMER, "root"])})
                self.assertEqual(st, canonical(CUSTOMER, partition))
                self.assertEqual(st["Resource"], bus_arn(partition))

    def test_the_statement_is_narrow(self):
        fake, resp, _ = run(FakeAws(None), valid_add())
        (st,) = fake.statements()
        self.assertEqual(st["Effect"], "Allow")
        self.assertEqual(st["Action"], "events:PutEvents")
        self.assertEqual(st["Condition"]["StringLike"], {"events:source": ["aws.*"]})
        self.assertEqual(st["Condition"]["StringEquals"], {"events:detail-type": ["CloudWatch Alarm State Change", "AWS API Call via CloudTrail"]})
        self.assertNotIn("*", json.dumps(st["Principal"]))
        self.assertEqual(set(st), {"Sid", "Effect", "Principal", "Action", "Resource", "Condition"})


class NeverThrows(unittest.TestCase, Shape):
    def test_missing_environment_is_error_config(self):
        for name in ("BUS_NAME", "PARTITION", "CENTRAL_ACCOUNT_ID"):
            for ev in (valid_add(), valid_remove()):
                with self.subTest(missing=name, action=ev["action"]):
                    fake, resp, _ = run(FakeAws(policy_of(canonical())), ev, drop_env=(name,))
                    self.check(resp)
                    self.assertEqual((resp["ok"], resp["result"], resp["code"]), (False, "error", "CONFIG"))
                    self.assertEqual(fake.writes(), [])

    def test_empty_required_environment_is_error_config(self):
        _, resp, _ = run(FakeAws(), valid_add(), env={"BUS_NAME": ""})
        self.assertEqual((resp["result"], resp["code"]), ("error", "CONFIG"))

    def test_unhandled_exception_is_error_internal(self):
        class Boom(dict):
            def get(self, *a, **k):
                raise RuntimeError("SECRET-BOOM-MESSAGE")

            def __getitem__(self, k):
                raise RuntimeError("SECRET-BOOM-MESSAGE")

            def __contains__(self, k):
                raise RuntimeError("SECRET-BOOM-MESSAGE")

            def keys(self):
                raise RuntimeError("SECRET-BOOM-MESSAGE")

            def items(self):
                raise RuntimeError("SECRET-BOOM-MESSAGE")

            def __iter__(self):
                raise RuntimeError("SECRET-BOOM-MESSAGE")

        fake, resp, lines = run(FakeAws(), Boom(valid_add()))
        self.assertEqual(resp, {"ok": False, "result": "error", "code": "INTERNAL"})
        self.assertNotIn("SECRET-BOOM-MESSAGE", json.dumps(resp) + "\n".join(lines))
        self.assertEqual(fake.writes(), [])


class NoSecretsInOutput(unittest.TestCase):
    SECRET_MSG = "SECRET-EXC-MSG-7f3a91"

    def scenarios(self):
        def f(**kw):
            fake = FakeAws(policy_of(stmt_other()))
            for k, v in kw.items():
                fake.fail[k] = v
            return fake
        # the exception messages carry the external id and an extra marker on purpose
        msg = f"{self.SECRET_MSG} ExternalId={EXTERNAL_ID}"
        err = FakeClientError(msg)
        yield "added", f(), valid_add()
        yield "already", FakeAws(policy_of(canonical())), valid_add()
        yield "assume failed", f(assume_role=err), valid_add()
        yield "describe failed", f(describe_event_bus=err), valid_add()
        yield "put failed", f(put_permission=err), valid_add()
        mismatch = f()
        mismatch.assume_account = "777788889999"
        yield "mismatch", mismatch, valid_add()
        yield "invalid external id", f(), valid_add(externalId=EXTERNAL_ID + " bad")
        yield "invalid account", f(), valid_add(accountId="1234")
        yield "denied", f(), valid_add(accountId=CENTRAL_ACCOUNT)
        yield "removed", FakeAws(policy_of(canonical())), valid_remove(externalId=EXTERNAL_ID)
        yield "remove failed", FakeAws(policy_of(canonical())), valid_remove()

    def test_external_id_and_exception_text_never_appear(self):
        for name, fake, event in self.scenarios():
            if name == "remove failed":
                fake.fail["write"] = FakeClientError(f"{self.SECRET_MSG} ExternalId={EXTERNAL_ID}")
            with self.subTest(scenario=name):
                fake, resp, lines = run(fake, event)
                blob = json.dumps(resp) + "\n" + "\n".join(lines)
                for secret in (EXTERNAL_ID, self.SECRET_MSG):
                    self.assertNotIn(secret, blob)
                # nothing but the AssumeRole call itself may carry the external id
                for s, op, kw in fake.calls:
                    if op != "assume_role":
                        self.assertNotIn(EXTERNAL_ID, json.dumps(kw), op)
                for s, op, kw in fake.calls:
                    if op == "assume_role":
                        self.assertNotIn(EXTERNAL_ID, kw["RoleSessionName"])


class Logging(unittest.TestCase):
    def test_one_json_line_per_call_with_one_of_three_keys(self):
        cases = (
            ("added", FakeAws(policy_of(stmt_other())), valid_add(), "bus.allow_added"),
            ("removed", FakeAws(policy_of(canonical())), valid_remove(), "bus.allow_removed"),
        )
        for name, fake, event, key in cases:
            with self.subTest(case=name):
                _, resp, lines = run(fake, event)
                self.assertEqual(len(lines), 1, lines)
                obj = json.loads(lines[0])
                self.assertIsInstance(obj, dict)
                self.assertEqual(log_event_names(lines[0]), [key])

    def test_refusals_log_allow_refused(self):
        fake = FakeAws(policy_of(stmt_other()))
        fake.fail["assume_role"] = FakeClientError("nope")
        for name, f, event in (
            ("assume", fake, valid_add()),
            ("invalid", FakeAws(), valid_add(accountId="12")),
            ("denied", FakeAws(), valid_add(accountId=CENTRAL_ACCOUNT)),
        ):
            with self.subTest(case=name):
                _, resp, lines = run(f, event)
                self.assertEqual(resp["result"], "refused")
                self.assertEqual(len(lines), 1, lines)
                self.assertEqual(log_event_names(lines[0]), ["bus.allow_refused"])

    def test_every_decision_logs_exactly_one_line_with_a_known_key(self):
        events = [
            (FakeAws(None), valid_add()),
            (FakeAws(policy_of(canonical())), valid_add()),
            (FakeAws(policy_of(canonical())), valid_remove()),
            (FakeAws(None), valid_remove()),
            (FakeAws(None), valid_add(reason="x")),
        ]
        broken = FakeAws(None)
        broken.fail["describe_event_bus"] = FakeClientError("x")
        events.append((broken, valid_add()))
        for fake, event in events:
            _, resp, lines = run(fake, event)
            with self.subTest(result=resp["result"], code=resp.get("code")):
                self.assertEqual(len(lines), 1, lines)
                names = log_event_names(lines[0])
                self.assertEqual(len(names), 1)
                self.assertIn(names[0], LOG_KEYS)

    def test_only_the_three_keys_exist_in_the_code(self):
        from bus_allowlist_support import zipfile_code
        found = set(re.findall(r"bus\.[a-z_]+", zipfile_code()))
        self.assertEqual(found, LOG_KEYS)

    def test_log_lines_do_not_carry_credentials_or_the_policy(self):
        _, resp, lines = run(FakeAws(policy_of(stmt_other())), valid_add())
        blob = "\n".join(lines)
        for needle in ("AKIAFAKE", "SecretAccessKey", "SessionToken", "Statement"):
            self.assertNotIn(needle, blob)


if __name__ == "__main__":
    unittest.main()
