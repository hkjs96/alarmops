"""D-68 / #328: CHECK_CONNECTION adds the account to the central bus allow list, the SYNC_ALL_ACCOUNTS tick removes
disabled / purged accounts. The in-memory repository, a fake Lambda client and fake sessions: nothing real is called.

Expected values come from the criteria of #328 and the hub's function contract, not from the implementation.
Names this test fixes (the implementation follows them):
  - env BUS_ALLOWLIST_FUNCTION names the function; the Lambda client comes from `alarm_engine.bus_allowlist.get_client()`
    (looked up on the module at call time) and answers `invoke(**kw)` like boto3.
  - dispatch(engine, cmd, liveness_sink=None, sender=None, remaining_ms=None, margin_ms=DEFAULT_TIME_MARGIN_MS)
  - CloudAccount.bus_allowed_at / bus_removed_at / bus_last_failed_at / bus_last_code / bus_fail_audited_at (all default None)
  - InMemoryRepository.audit: list of dicts keyed like the AuditLog columns (action, customerId, actorType, targetType, targetId, after)
  - Repository.record_bus_allowed(customer_id, cloud_account_id) -> bool
    Repository.record_bus_failed(customer_id, cloud_account_id, code, action) -> bool
    Repository.record_bus_removed(customer_id, cloud_account_id, started_at, reason) -> bool   (False: superseded or gone)
    Repository.list_bus_remove_targets(limit) -> list[(CloudAccount, reason)]   (reason PURGED | DISABLED)
"""

from __future__ import annotations

import dataclasses
import io
import json
import logging
from datetime import UTC, datetime, timedelta

import pytest

from alarm_engine import bus_allowlist as bus
from alarm_engine import handler
from alarm_engine import repository as repo_mod
from alarm_engine.handler import dispatch, handle_batch
from conftest import ClientError, make_account

FN = "alarmops-bus-allowlist"
SECRET = "ext-123"          # the external id of make_account()
ROLES = {"reader": "OK", "alarmWriter": "OK", "tagWriter": "MISSING", "remediator": "MISSING"}   # of make_account()


class FakeLambda:
    def __init__(self, reply=None, raises=None, function_error=None):
        # default: the function succeeds (added for add, removed for remove)
        self.reply = reply if reply is not None else (
            lambda req: {"ok": True, "result": "added" if req["action"] == "add" else "removed"})
        self.raises, self.function_error = raises, function_error
        self.calls: list[dict] = []

    @property
    def requests(self) -> list[dict]:
        return [json.loads(c["Payload"] if isinstance(c["Payload"], (str, bytes)) else c["Payload"].read()) for c in self.calls]

    def invoke(self, **kw):
        self.calls.append(kw)
        if self.raises is not None:
            raise self.raises
        reply = self.reply(json.loads(kw["Payload"])) if callable(self.reply) else self.reply
        out = {"StatusCode": 200, "Payload": io.BytesIO(json.dumps(reply).encode())}
        if self.function_error:
            out["FunctionError"] = self.function_error
        return out


@pytest.fixture
def fn(monkeypatch):
    """A configured function and the fake client behind it."""
    monkeypatch.setenv("BUS_ALLOWLIST_FUNCTION", FN)
    fake = FakeLambda()
    monkeypatch.setattr(bus, "get_client", lambda *a, **k: fake)
    return fake


def check(account="acc_1", customer="cus_1"):
    return {"schemaVersion": 1, "commandId": "cmd_cc", "type": "CHECK_CONNECTION", "customerId": customer,
            "cloudAccountId": account, "payload": {}}


def tick(mode="DAILY"):
    return {"schemaVersion": 1, "commandId": "cmd_tick", "type": "SYNC_ALL_ACCOUNTS", "customerId": "system",
            "payload": {"mode": mode}}


class Sender:
    def __init__(self, fail=False):
        self.sent: list[dict] = []
        self.fail = fail

    def send_batch(self, entries):
        if self.fail:
            raise RuntimeError("sqs down")
        self.sent.extend(entries)
        return []


def set_bus(repo, account_id="acc_1", **fields):
    repo.accounts[account_id] = dataclasses.replace(repo.accounts[account_id], **fields)


def deny_reader(sessions):
    orig = sessions.client

    def client(account, role, service, region):
        if role == "reader":
            raise ClientError("AccessDenied: reader")
        return orig(account, role, service, region)

    sessions.client = client


def messages(caplog):
    return [r.getMessage() for r in caplog.records]


def has_key(caplog, key):
    return sum(key in m for m in messages(caplog))


# ============================================================================================ BUS_ALLOWLIST_FUNCTION unset
@pytest.mark.parametrize("value", [None, "", "   "])
def test_check_connection_without_a_function_only_logs_skipped(world, monkeypatch, caplog, value):
    repo, _s, _d, eng, acc = world
    if value is None:
        monkeypatch.delenv("BUS_ALLOWLIST_FUNCTION", raising=False)
    else:
        monkeypatch.setenv("BUS_ALLOWLIST_FUNCTION", value)
    fake = FakeLambda()
    monkeypatch.setattr(bus, "get_client", lambda *a, **k: fake)
    caplog.set_level(logging.INFO)
    out = dispatch(eng, check())
    assert out == {"status": "OK", "roles": ROLES}
    assert fake.calls == []
    assert has_key(caplog, "bus.allow_skipped") == 1
    a = repo.get_account("acc_1")
    assert (a.bus_allowed_at, a.bus_removed_at, a.bus_last_failed_at, a.bus_last_code, a.bus_fail_audited_at) == (None,) * 5
    assert repo.audit == []


@pytest.mark.parametrize("value", [None, ""])
def test_the_sweep_without_a_function_reads_no_targets_and_logs_skipped_once(world, monkeypatch, caplog, value):
    repo, _s, _d, eng, _acc = world
    if value is None:
        monkeypatch.delenv("BUS_ALLOWLIST_FUNCTION", raising=False)
    else:
        monkeypatch.setenv("BUS_ALLOWLIST_FUNCTION", value)
    repo.disabled_accounts.add("acc_1")
    reads = []
    real = repo.list_bus_remove_targets
    repo.list_bus_remove_targets = lambda *a, **k: (reads.append(1), real(*a, **k))[1]
    caplog.set_level(logging.INFO)
    out = dispatch(eng, tick(), sender=Sender())
    assert out == {"status": "OK", "children": 0}
    assert reads == []
    assert has_key(caplog, "bus.allow_skipped") == 1
    assert repo.get_account("acc_1").bus_removed_at is None and repo.audit == []


# ============================================================================================ CHECK_CONNECTION add
def test_reader_ok_on_an_active_account_calls_the_function_once_with_the_add_request(world, fn):
    repo, _s, _d, eng, acc = world
    out = dispatch(eng, check())
    assert out == {"status": "OK", "roles": ROLES}
    assert fn.requests == [{"schemaVersion": 1, "action": "add", "accountId": acc.aws_account_id, "cloudAccountId": "acc_1",
                            "reason": "CHECK_CONNECTION", "externalId": acc.external_id}]
    assert fn.calls[0]["FunctionName"] == FN
    a = repo.get_account("acc_1")
    assert a.bus_allowed_at is not None
    assert (a.bus_removed_at, a.bus_last_failed_at, a.bus_last_code, a.bus_fail_audited_at) == (None,) * 4


@pytest.mark.parametrize("status", ["ACTIVE", "SUSPENDED"])
def test_active_and_suspended_customers_are_added(world, fn, status):
    repo, *_ = world
    repo.customer_status["cus_1"] = status
    dispatch(world[3], check())
    assert len(fn.calls) == 1


def test_a_terminated_customer_is_not_added(world, fn):
    repo, _s, _d, eng, _a = world
    repo.customer_status["cus_1"] = "TERMINATED"
    assert dispatch(eng, check()) == {"status": "OK", "roles": ROLES}
    assert fn.calls == []


def test_a_disabled_account_is_not_added(world, fn):
    repo, _s, _d, eng, _a = world
    repo.disabled_accounts.add("acc_1")
    dispatch(eng, check())
    assert fn.calls == []


def test_an_account_whose_connection_was_purged_is_not_added(world, fn):
    repo, _s, _d, eng, _a = world
    repo.purged_accounts.add("acc_1")
    dispatch(eng, check())
    assert fn.calls == []


@pytest.mark.parametrize("how", ["denied", "missing"])
def test_a_reader_that_is_not_ok_is_not_added(world, fn, how):
    repo, sessions, _d, eng, _a = world
    if how == "denied":
        deny_reader(sessions)
    else:
        repo.accounts["acc_1"] = make_account(reader_role_arn="")
    out = dispatch(eng, check())
    assert out["roles"]["reader"] != "OK"
    assert fn.calls == []


def test_an_account_that_is_already_allowed_is_not_called_again(world, fn):
    repo, _s, _d, eng, _a = world
    set_bus(repo, bus_allowed_at=datetime.now(UTC) - timedelta(days=1))
    assert dispatch(eng, check()) == {"status": "OK", "roles": ROLES}
    assert fn.calls == []


def test_an_account_that_was_removed_since_it_was_allowed_is_added_again(world, fn):
    repo, _s, _d, eng, _a = world
    now = datetime.now(UTC)
    set_bus(repo, bus_allowed_at=now - timedelta(days=2), bus_removed_at=now - timedelta(days=1))
    dispatch(eng, check())
    assert len(fn.calls) == 1
    a = repo.get_account("acc_1")
    assert a.bus_allowed_at > now - timedelta(minutes=1) and a.bus_removed_at is None


@pytest.mark.parametrize("reply, kw", [
    ({"ok": False, "result": "refused", "code": "DENIED_ACCOUNT"}, {}),
    ({"ok": False, "result": "error", "code": "ASSUME_ROLE_FAILED"}, {}),
    ({"errorType": "X"}, {"function_error": "Unhandled"}),
    ({"junk": 1}, {}),
    (None, {"raises": RuntimeError(f"boom {SECRET}")}),
])
def test_the_return_value_and_account_status_do_not_change_when_the_function_fails(world, fn, reply, kw):
    repo, _s, _d, eng, _a = world
    fn.reply, fn.raises, fn.function_error = reply, kw.get("raises"), kw.get("function_error")
    out = dispatch(eng, check())
    assert out == {"status": "OK", "roles": ROLES}
    assert repo.account_status["acc_1"] == ROLES
    a = repo.get_account("acc_1")
    assert a.bus_allowed_at is None and a.bus_last_failed_at is not None


def test_the_return_value_and_account_status_do_not_change_when_recording_raises(world, fn):
    repo, _s, _d, eng, _a = world

    def boom(*a, **k):
        raise RuntimeError("db down")

    repo.record_bus_allowed = boom
    repo.record_bus_failed = boom
    assert dispatch(eng, check()) == {"status": "OK", "roles": ROLES}
    assert repo.account_status["acc_1"] == ROLES


def test_the_return_value_and_account_status_do_not_change_when_recording_updates_no_row(world, fn, caplog):
    repo, _s, _d, eng, _a = world
    repo.record_bus_allowed = lambda *a, **k: False
    caplog.set_level(logging.INFO)
    assert dispatch(eng, check()) == {"status": "OK", "roles": ROLES}
    assert repo.account_status["acc_1"] == ROLES
    assert has_key(caplog, "ACCOUNT_GONE") >= 1


def test_a_failure_is_recorded_every_time_but_audited_once_a_day(world, fn):
    repo, _s, _d, eng, _a = world
    fn.reply = {"ok": False, "result": "refused", "code": "ASSUME_ROLE_FAILED"}
    dispatch(eng, check())
    first = repo.get_account("acc_1")
    assert first.bus_last_code == "ASSUME_ROLE_FAILED" and first.bus_last_failed_at is not None
    fn.reply = {"ok": False, "result": "error", "code": "INVALID_ACCOUNT"}
    dispatch(eng, check())
    second = repo.get_account("acc_1")
    assert second.bus_last_code == "INVALID_ACCOUNT"
    assert second.bus_last_failed_at >= first.bus_last_failed_at
    assert [r["action"] for r in repo.audit] == ["account.bus_allow_failed"]
    assert len(fn.calls) == 2                       # not allowed yet: every check tries again


def test_the_audit_and_the_logs_never_hold_the_external_id_or_the_exception_text(world, fn, caplog):
    repo, _s, _d, eng, _a = world
    caplog.set_level(logging.DEBUG)
    fn.raises = RuntimeError(f"secret {SECRET} token=abc")
    dispatch(eng, check())
    fn.raises, fn.reply = None, {"ok": False, "result": "refused", "code": "DENIED_ACCOUNT"}
    dispatch(eng, check())
    fn.reply = {"ok": True, "result": "added"}
    dispatch(eng, check())
    assert SECRET not in caplog.text and "token=abc" not in caplog.text
    assert SECRET not in json.dumps(repo.audit, default=str)
    assert all(r["customerId"] == "cus_1" for r in repo.audit)


# ============================================================================================ time budget
def budget_ms(margin):
    return bus.BUS_CALL_BUDGET_MS + margin


def test_less_time_than_budget_plus_margin_defers_without_a_call(world, fn, caplog):
    repo, _s, _d, eng, _a = world
    caplog.set_level(logging.INFO)
    margin = 5_000
    out = dispatch(eng, check(), remaining_ms=lambda: budget_ms(margin) - 1, margin_ms=margin)
    assert out == {"status": "OK", "roles": ROLES}
    assert fn.calls == []
    assert has_key(caplog, "bus.allow_deferred") == 1
    assert repo.get_account("acc_1").bus_allowed_at is None and repo.audit == []


def test_exactly_budget_plus_margin_still_calls(world, fn):
    dispatch(world[3], check(), remaining_ms=lambda: budget_ms(7_000), margin_ms=7_000)
    assert len(fn.calls) == 1


def test_without_remaining_ms_there_is_no_time_check(world, fn):
    dispatch(world[3], check(), remaining_ms=None, margin_ms=10 ** 9)
    assert len(fn.calls) == 1


def test_an_existing_dispatch_call_without_the_keywords_works_as_before(world, fn):
    assert dispatch(world[3], check(), None, None) == {"status": "OK", "roles": ROLES}
    assert dispatch(world[3], {"schemaVersion": 1, "commandId": "c", "type": "SYNC_ACCOUNT", "customerId": "cus_1",
                               "cloudAccountId": "acc_1", "payload": {"mode": "ON_DEMAND"}})["status"] in ("OK", "SKIPPED_BUSY")


def test_handle_batch_passes_remaining_ms_and_margin_ms_to_dispatch(world, monkeypatch):
    seen = {}

    def spy(engine, cmd, liveness_sink=None, sender=None, remaining_ms=None, margin_ms=None):
        seen.update(remaining_ms=remaining_ms, margin_ms=margin_ms)
        return {"status": "OK"}

    monkeypatch.setattr(handler, "dispatch", spy)
    remaining = lambda: 123_456  # noqa: E731
    rec = {"messageId": "m1", "body": json.dumps(check())}
    assert handle_batch(world[3], {"Records": [rec]}, remaining, 4_321) == {"batchItemFailures": []}
    assert seen["remaining_ms"] is remaining and seen["margin_ms"] == 4_321


# ============================================================================================ the sweep
def targets_world(world, n=12, *, failed=None):
    """n disabled accounts of customer cus_1 (ids acc_01..), none removed yet. `failed` maps id -> busLastFailedAt."""
    repo, *_ = world
    base = repo.accounts.pop("acc_1")
    ids = []
    for i in range(1, n + 1):
        aid = f"acc_{i:02d}"
        repo.accounts[aid] = dataclasses.replace(base, id=aid, aws_account_id=f"{100000000000 + i}",
                                                 bus_last_failed_at=(failed or {}).get(aid))
        repo.disabled_accounts.add(aid)
        ids.append(aid)
    return ids


def sent_accounts(fn):
    return [r["cloudAccountId"] for r in fn.requests]


def test_the_sweep_runs_after_the_fan_out_and_does_not_change_its_result(world, fn):
    repo, _s, _d, eng, _a = world
    order = []
    sender = Sender()
    real_send = sender.send_batch
    sender.send_batch = lambda e: (order.append("fanout"), real_send(e))[1]
    real = repo.list_bus_remove_targets
    repo.list_bus_remove_targets = lambda *a, **k: (order.append("sweep"), real(*a, **k))[1]
    repo.accounts["acc_2"] = make_account(id="acc_2", aws_account_id="999988887777", external_id="e2")
    repo.disabled_accounts.add("acc_2")
    out = dispatch(eng, tick(), sender=sender)
    assert out == {"status": "OK", "children": 1}            # acc_1 is active; acc_2 is disabled and only swept
    assert order == ["fanout", "sweep"]
    assert sent_accounts(fn) == ["acc_2"]
    assert fn.requests[0] == {"schemaVersion": 1, "action": "remove", "accountId": "999988887777", "cloudAccountId": "acc_2",
                              "reason": "DISABLED"}


def test_purged_accounts_get_reason_PURGED_and_disabled_ones_DISABLED(world, fn):
    repo, _s, _d, eng, _a = world
    repo.accounts["acc_p"] = make_account(id="acc_p", aws_account_id="222233334444", external_id="e3")
    repo.accounts["acc_d"] = make_account(id="acc_d", aws_account_id="333344445555", external_id="e4")
    repo.purged_accounts.add("acc_p")
    repo.disabled_accounts.add("acc_d")
    dispatch(eng, tick(), sender=Sender())
    assert {r["cloudAccountId"]: r["reason"] for r in fn.requests} == {"acc_p": "PURGED", "acc_d": "DISABLED"}
    assert all("externalId" not in r for r in fn.requests)


def test_the_sweep_target_rule(world, fn):
    repo, _s, _d, eng, _a = world
    now = datetime.now(UTC)

    def add(aid, n, **fields):
        repo.accounts[aid] = make_account(id=aid, aws_account_id=f"{400000000000 + n}", external_id=f"e{n}", **fields)

    add("acc_active", 1)                                                    # neither disabled nor purged
    add("acc_dis", 2)
    repo.disabled_accounts.add("acc_dis")                                   # target
    add("acc_done", 3, bus_removed_at=now)
    repo.disabled_accounts.add("acc_done")                                  # already removed
    add("acc_term_open", 4, customer_id="cus_t")
    repo.customer_status["cus_t"] = "TERMINATED"                            # terminated, not disabled: stays until step 4
    add("acc_term_purged", 5, customer_id="cus_t")
    repo.purged_accounts.add("acc_term_purged")                             # terminated, purged, not disabled: excluded
    add("acc_term_dis", 6, customer_id="cus_t")
    repo.disabled_accounts.add("acc_term_dis")                              # terminated and disabled: target
    add("acc_susp_dis", 7, customer_id="cus_s")
    repo.customer_status["cus_s"] = "SUSPENDED"
    repo.disabled_accounts.add("acc_susp_dis")                              # target
    dispatch(eng, tick(), sender=Sender())
    assert sorted(sent_accounts(fn)) == ["acc_dis", "acc_susp_dis", "acc_term_dis"]


def test_at_most_ten_per_run_never_failed_first_then_oldest_failure_then_id(world, fn):
    repo, _s, _d, eng, _a = world
    base = datetime(2026, 12, 1, tzinfo=UTC)
    # 03 and 01 never failed; 12 failed longest ago, then 11, ... (failure time falls as the id rises)
    failed = {f"acc_{i:02d}": base + timedelta(hours=13 - i) for i in range(4, 13)}
    targets_world(world, 12, failed=failed)
    dispatch(eng, tick(), sender=Sender())
    assert sent_accounts(fn) == ["acc_01", "acc_02", "acc_03", "acc_12", "acc_11", "acc_10", "acc_09", "acc_08", "acc_07",
                                 "acc_06"]
    fn.calls.clear()
    dispatch(eng, tick(), sender=Sender())                    # the next run takes the two that were left
    assert sorted(sent_accounts(fn)) == ["acc_04", "acc_05"]


def test_a_successful_remove_records_busRemovedAt_and_one_audit_row_a_failed_one_does_not(world, fn):
    repo, _s, _d, eng, _a = world
    repo.accounts["acc_ok"] = make_account(id="acc_ok", aws_account_id="500000000001", external_id="e1")
    repo.accounts["acc_bad"] = make_account(id="acc_bad", aws_account_id="500000000002", external_id="e2")
    repo.disabled_accounts.update({"acc_ok", "acc_bad"})
    fn.reply = lambda req: ({"ok": True, "result": "removed"} if req["cloudAccountId"] == "acc_ok"
                            else {"ok": False, "result": "error", "code": "POLICY_UPDATE_FAILED"})
    dispatch(eng, tick(), sender=Sender())
    ok, bad = repo.get_account("acc_ok"), repo.get_account("acc_bad")
    assert ok.bus_removed_at is not None
    assert bad.bus_removed_at is None and bad.bus_last_code == "POLICY_UPDATE_FAILED" and bad.bus_last_failed_at is not None
    assert sorted((r["action"], r["targetId"]) for r in repo.audit) == [
        ("account.bus_allow_failed", "acc_bad"), ("account.bus_allow_removed", "acc_ok")]


def test_absent_counts_as_a_successful_remove(world, fn):
    repo, _s, _d, eng, _a = world
    repo.disabled_accounts.add("acc_1")
    fn.reply = {"ok": True, "result": "absent"}
    dispatch(eng, tick(), sender=Sender())
    assert repo.get_account("acc_1").bus_removed_at is not None


def test_a_remove_that_a_later_add_has_overtaken_changes_nothing_and_is_deferred(world, fn, caplog):
    repo, _s, _d, eng, _a = world
    repo.disabled_accounts.add("acc_1")
    set_bus(repo, bus_allowed_at=datetime.now(UTC) + timedelta(hours=1))      # not earlier than the remove started
    fn.reply = {"ok": True, "result": "removed"}
    caplog.set_level(logging.INFO)
    dispatch(eng, tick(), sender=Sender())
    a = repo.get_account("acc_1")
    assert a.bus_removed_at is None
    assert repo.audit == []
    assert has_key(caplog, "bus.allow_deferred") == 1


@pytest.mark.parametrize("allowed", [None, timedelta(hours=-1)])
def test_a_remove_that_no_add_has_overtaken_is_recorded(world, fn, allowed):
    repo, _s, _d, eng, _a = world
    repo.disabled_accounts.add("acc_1")
    if allowed is not None:
        set_bus(repo, bus_allowed_at=datetime.now(UTC) + allowed)
    fn.reply = {"ok": True, "result": "removed"}
    dispatch(eng, tick(), sender=Sender())
    assert repo.get_account("acc_1").bus_removed_at is not None
    assert [r["action"] for r in repo.audit] == ["account.bus_allow_removed"]


def test_a_sweep_that_raises_changes_neither_children_nor_the_result_and_makes_no_batch_failure(world, fn):
    repo, _s, _d, eng, _a = world
    sender = Sender()
    clean = dispatch(eng, tick(), sender=Sender())

    def boom(*a, **k):
        raise RuntimeError("db down")

    repo.list_bus_remove_targets = boom
    out = dispatch(eng, tick(), sender=sender)
    assert out == clean == {"status": "OK", "children": 1}
    assert len(sender.sent) == 1
    rec = {"messageId": "m1", "body": json.dumps(tick())}
    assert handle_batch(eng, {"Records": [rec]}, sender=Sender()) == {"batchItemFailures": []}


def test_a_function_that_raises_during_the_sweep_does_not_stop_the_batch(world, fn):
    repo, _s, _d, eng, _a = world
    repo.disabled_accounts.add("acc_1")
    fn.raises = RuntimeError(f"boom {SECRET}")
    rec = {"messageId": "m1", "body": json.dumps(tick())}
    assert handle_batch(eng, {"Records": [rec]}, sender=Sender()) == {"batchItemFailures": []}


def test_a_fan_out_that_ends_in_an_exception_does_not_run_the_sweep(world, fn):
    repo, _s, _d, eng, _a = world
    reads = []
    real = repo.list_bus_remove_targets
    repo.list_bus_remove_targets = lambda *a, **k: (reads.append(1), real(*a, **k))[1]
    repo.disabled_accounts.add("acc_1")                 # the sweep target
    other = make_account(id="acc_2")                    # still active, so the fan-out really calls send_batch
    repo.accounts[other.id] = other
    with pytest.raises(RuntimeError):
        dispatch(eng, tick(), sender=Sender(fail=True))
    assert reads == [] and fn.calls == []


# ============================================================================================ repository rules (in memory)
class Clock:
    def __init__(self, start):
        self.t = start

    def __call__(self):
        return self.t


def test_a_failure_is_audited_once_in_24_hours_even_when_it_repeats_every_hour_for_25(world, monkeypatch):
    repo, *_ = world
    clock = Clock(datetime(2026, 12, 14, 0, 0, tzinfo=UTC))
    monkeypatch.setattr(repo_mod, "now", clock)
    for hour in range(26):                                   # 0h .. 25h: every hour a failure
        clock.t = datetime(2026, 12, 14, tzinfo=UTC) + timedelta(hours=hour)
        assert repo.record_bus_failed("cus_1", "acc_1", "ASSUME_ROLE_FAILED", "add") is True
    audits = [r for r in repo.audit if r["action"] == "account.bus_allow_failed"]
    assert len(audits) == 2                                  # one per 24 h: the first failure and one after the first day
    assert repo.get_account("acc_1").bus_last_failed_at == clock.t


def test_the_first_failure_after_a_success_is_audited_at_once(world, monkeypatch):
    repo, *_ = world
    clock = Clock(datetime(2026, 12, 14, 0, 0, tzinfo=UTC))
    monkeypatch.setattr(repo_mod, "now", clock)
    repo.record_bus_failed("cus_1", "acc_1", "A_CODE", "add")
    clock.t += timedelta(hours=1)
    repo.record_bus_failed("cus_1", "acc_1", "A_CODE", "add")
    assert len(repo.audit) == 1
    clock.t += timedelta(minutes=1)
    assert repo.record_bus_allowed("cus_1", "acc_1") is True
    a = repo.get_account("acc_1")
    assert a.bus_allowed_at == clock.t
    assert (a.bus_removed_at, a.bus_last_failed_at, a.bus_last_code, a.bus_fail_audited_at) == (None,) * 4
    clock.t += timedelta(minutes=1)
    repo.record_bus_failed("cus_1", "acc_1", "A_CODE", "add")
    assert len(repo.audit) == 2


def test_the_record_methods_are_scoped_by_customer(world):
    repo, *_ = world
    assert repo.record_bus_allowed("cus_other", "acc_1") is False
    assert repo.record_bus_failed("cus_other", "acc_1", "A_CODE", "add") is False
    assert repo.record_bus_removed("cus_other", "acc_1", datetime.now(UTC), "DISABLED") is False
    a = repo.get_account("acc_1")
    assert (a.bus_allowed_at, a.bus_last_failed_at, a.bus_removed_at) == (None, None, None) and repo.audit == []
