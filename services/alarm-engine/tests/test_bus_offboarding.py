"""D-68 / #328b: the sweep recomputes step 5 (BUS_ALLOWLIST_REMOVED) of a terminated customer's CustomerOffboarding.
Every test runs against InMemoryRepository and PgRepository (the Pg half needs ALARM_ENGINE_TEST_PG_URL like test_pg_repository.py).
Nothing real is called: a fake Lambda client, fake sessions.

Expected values come from the #328b criteria, not from the implementation. The behaviour is reached only through
`dispatch(engine, SYNC_ALL_ACCOUNTS)` and read back through `repo.get_offboarding(...)`, so no new method name is fixed here:
  - step 5 = steps.BUS_ALLOWLIST_REMOVED. The sweep sets it to DONE when every account of the customer has busRemovedAt
    (detail `auto: N accounts removed`), else it stays MANUAL with detail `auto: K/N accounts removed`. It is never PENDING.
  - a customer without accounts, and a step 5 a person already marked DONE, are left as they are (row unchanged).
  - `BUS_REMOVE_FAILED: <id>, <id>` is appended only when step 4 (ACCOUNTS_DISABLED) is DONE and only for accounts with
    busRemovedAt NULL whose busLastFailedAt is later than step 4's `at` (an older failure is an add failure); ids in id order,
    detail at most 500 characters (` 외 M개` for the rest), never an AWS account number. It is rewritten at every recompute.
  - one customer failing does not stop the others; the sweep result and batchItemFailures stay as they were.
  - without BUS_ALLOWLIST_FUNCTION the offboarding rows are neither read nor written.
Step 5 is recomputed only while the customer is TERMINATED and the offboarding row has no completedAt (the row is "open").
"""

from __future__ import annotations

import dataclasses
import itertools
import json
import os
import re
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from psycopg.types.json import Jsonb

from alarm_engine import bus_allowlist as bus
from alarm_engine.handler import dispatch, handle_batch
from alarm_engine.repository import OffboardingRow
from conftest import FakeDiscovery, FakeSessions, make_account
from test_bus_engine import FakeLambda, Sender, tick

KEY = "BUS_ALLOWLIST_REMOVED"
PG_URL = os.environ.get("ALARM_ENGINE_TEST_PG_URL")
MIGRATIONS = Path(__file__).resolve().parents[3] / "db" / "prisma" / "migrations"
_numbers = itertools.count(710_000_000_000)          # fake 12-digit AWS account numbers, never in a detail


@pytest.fixture
def fn(monkeypatch):
    monkeypatch.setenv("BUS_ALLOWLIST_FUNCTION", "alarmops-bus-allowlist")
    fake = FakeLambda()
    monkeypatch.setattr(bus, "get_client", lambda *a, **k: fake)
    return fake


@pytest.fixture(scope="module")
def pg_repo():
    if not PG_URL:
        pytest.skip("ALARM_ENGINE_TEST_PG_URL not set (no local Postgres)")
    import psycopg

    from alarm_engine.pg_repository import PgRepository
    name = f"alarm_engine_{uuid.uuid4().hex[:8]}"
    admin = psycopg.connect(PG_URL, autocommit=True)
    admin.execute(f"CREATE DATABASE \"{name}\" ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0")
    url = PG_URL.rsplit("/", 1)[0] + f"/{name}"
    with psycopg.connect(url, autocommit=True) as c:
        for mig in sorted(p for p in MIGRATIONS.iterdir() if p.is_dir()):
            c.execute((mig / "migration.sql").read_text(encoding="utf-8"))
    repo = PgRepository(url)
    yield repo
    repo.conn.close()
    admin.execute(f'DROP DATABASE "{name}" WITH (FORCE)')
    admin.close()


class MemEnv:
    kind = "mem"

    def __init__(self, world):
        self.repo, self.sessions, self.disc, self.eng, _acc = world
        self.uid = uuid.uuid4().hex[:6]

    def customer(self, cid: str, status: str = "TERMINATED") -> None:
        self.repo.customer_status[cid] = status

    def account(self, aid, cid, *, disabled=False, removed=False, failed_at=None) -> None:
        self.repo.accounts[aid] = make_account(
            id=aid, customer_id=cid, aws_account_id=str(next(_numbers)), external_id=f"ext-{aid}",
            bus_removed_at=datetime.now(UTC) - timedelta(hours=1) if removed else None, bus_last_failed_at=failed_at)
        if disabled:
            self.repo.disabled_accounts.add(aid)

    def set_removed(self, aid: str) -> None:
        a = self.repo.accounts[aid]
        self.repo.accounts[aid] = dataclasses.replace(a, bus_removed_at=datetime.now(UTC), bus_last_failed_at=None,
                                                      bus_last_code=None, bus_fail_audited_at=None)

    def offboarding(self, cid: str, steps: dict, completed_at=None) -> str:
        oid = f"ob_{cid}"
        self.repo.offboardings[oid] = OffboardingRow(oid, cid, "TERMINATED", steps, completed_at)
        return oid

    def read(self, cid: str):
        o = self.repo.get_offboarding(cid, f"ob_{cid}")
        assert o is not None
        return o.steps, o.completed_at


class PgEnv:
    kind = "pg"

    def __init__(self, repo):
        from alarm_engine.engine import Engine
        self.repo = repo
        self.sessions, self.disc = FakeSessions(), FakeDiscovery()
        self.eng = Engine(repo, self.sessions, self.disc)
        self.uid = uuid.uuid4().hex[:6]

    def customer(self, cid: str, status: str = "TERMINATED") -> None:
        self.repo._exec('''INSERT INTO "Customer" (id, name, slug, status, "updatedAt")
                           VALUES (%s,%s,%s,%s::"CustomerStatus",now())''', cid, cid, cid.replace("_", "-"), status)

    def account(self, aid, cid, *, disabled=False, removed=False, failed_at=None) -> None:
        self.repo._exec('''INSERT INTO "CloudAccount" (id, "customerId", "awsAccountId", "externalId", "readerRoleArn",
                           "eventForwarderRoleArn", "alarmWriterRoleArn", "alarmWriterEnabled", "updatedAt", disabled,
                           "busRemovedAt", "busLastFailedAt")
                           VALUES (%s,%s,%s,%s,'arn:r','arn:fw','arn:w',true,now(),%s,%s,%s)''',
                        aid, cid, str(next(_numbers)), f"ext-{aid}", disabled,
                        datetime.now(UTC) - timedelta(hours=1) if removed else None, failed_at)

    def set_removed(self, aid: str) -> None:
        self.repo._exec('''UPDATE "CloudAccount" SET "busRemovedAt" = now(), "busLastFailedAt" = NULL, "busLastCode" = NULL,
                           "busFailAuditedAt" = NULL WHERE id = %s''', aid)

    def offboarding(self, cid: str, steps: dict, completed_at=None) -> str:
        oid = f"ob_{cid}"
        self.repo._exec('''INSERT INTO "CustomerOffboarding" (id, "customerId", "startedByUserId", reason, steps, "completedAt")
                           VALUES (%s,%s,'usr_1','contract ended',%s,%s)''', oid, cid, Jsonb(steps), completed_at)
        return oid

    def read(self, cid: str):
        r = self.repo._one('SELECT steps, "completedAt" FROM "CustomerOffboarding" WHERE "customerId" = %s', cid)
        return r["steps"], r["completedAt"]


@pytest.fixture(params=["mem", pytest.param("pg", marks=pytest.mark.pg)])
def env(request, world):
    if request.param == "mem":
        return MemEnv(world)
    return PgEnv(request.getfixturevalue("pg_repo"))


def cid(env, tag: str) -> str:
    return f"cus_{env.uid}_{tag}"


def aid(env, tag: str, n: int = 0) -> str:
    return f"acc_{env.uid}_{tag}{n:02d}"


T4 = datetime.now(UTC) - timedelta(days=3)            # when step 4 was marked done


def steps(four="DONE", five="MANUAL", *, all_done=False, five_extra=None) -> dict:
    four_step = {"state": four, **({"at": T4.isoformat(), "byUserId": "usr_1"} if four == "DONE" else {})}
    other = "DONE" if all_done else None
    return {
        "PAGING_STOPPED": {"state": "DONE"},
        "ALARMS_DELETED": {"state": other or "PENDING"},
        "CUSTOMER_STACK_REMOVED": {"state": other or "MANUAL"},
        "ACCOUNTS_DISABLED": four_step,
        KEY: {"state": five, **(five_extra or {})},
    }


def sweep(env):
    return dispatch(env.eng, tick(), sender=Sender())


def failed_ids(detail: str, env) -> list[str]:
    """The account ids named after BUS_REMOVE_FAILED, in the order they appear (separator style is not fixed)."""
    assert "BUS_REMOVE_FAILED" in detail, detail
    tail = detail.split("BUS_REMOVE_FAILED", 1)[1]
    return re.findall(rf"acc_{env.uid}_\w+", tail)


# ======================================================================================================== DONE
@pytest.mark.parametrize("four", ["DONE", "MANUAL"])
def test_a_terminated_customer_whose_accounts_are_all_removed_gets_step_5_done(env, fn, four):
    c = cid(env, "a")
    env.customer(c)
    for n in (1, 2):
        env.account(aid(env, "r", n), c, disabled=True, removed=True)      # no sweep target at all
    env.offboarding(c, steps(four))
    before = sweep(env)
    s, completed = env.read(c)
    assert s[KEY]["state"] == "DONE"
    assert s[KEY]["detail"] == "auto: 2 accounts removed"
    assert s[KEY].get("at")
    assert fn.calls == []                                                    # nothing was removed by this sweep
    assert completed is None                                                 # steps 2 and 3 are not DONE
    assert before["status"] == "OK"


def test_step_4_that_changed_no_account_and_leaves_only_removed_accounts_is_picked_up_by_the_next_sweep(env, fn):
    """Mark done of step 4 disabled 0 accounts (they were disabled already) and every account was removed before."""
    c = cid(env, "z")
    env.customer(c)
    env.account(aid(env, "z", 1), c, disabled=True, removed=True)
    env.offboarding(c, steps("DONE", "MANUAL", five_extra={}))
    assert env.read(c)[0][KEY]["state"] == "MANUAL"
    sweep(env)
    assert env.read(c)[0][KEY]["state"] == "DONE"
    assert env.read(c)[0][KEY]["detail"] == "auto: 1 accounts removed"


def test_when_every_other_step_is_done_step_5_done_fills_completedAt_otherwise_it_stays_empty(env, fn):
    done, open_ = cid(env, "d"), cid(env, "o")
    for c, sts in ((done, steps("DONE", "MANUAL", all_done=True)), (open_, steps("DONE", "MANUAL"))):
        env.customer(c)
        env.account(aid(env, "k" + c[-1], 1), c, disabled=True, removed=True)
        env.offboarding(c, sts)
    sweep(env)
    s_done, completed_done = env.read(done)
    s_open, completed_open = env.read(open_)
    assert s_done[KEY]["state"] == "DONE" and completed_done is not None
    assert s_open[KEY]["state"] == "DONE" and completed_open is None


# ======================================================================================================== MANUAL
def test_some_removed_accounts_leave_step_5_manual_with_a_k_of_n_detail(env, fn):
    c = cid(env, "p")
    env.customer(c)
    env.account(aid(env, "p", 1), c, disabled=True, removed=True)
    env.account(aid(env, "p", 2), c)                      # terminated customer, not disabled: not a sweep target
    env.account(aid(env, "p", 3), c)
    env.offboarding(c, steps("MANUAL", "MANUAL"))
    sweep(env)
    s, completed = env.read(c)
    assert s[KEY]["state"] == "MANUAL"
    assert s[KEY]["detail"] == "auto: 1/3 accounts removed"
    assert "at" not in s[KEY]
    assert completed is None


def test_a_customer_without_accounts_stays_manual_and_the_row_does_not_change(env, fn):
    c = cid(env, "n")
    env.customer(c)
    env.offboarding(c, steps("DONE", "MANUAL", all_done=True))
    before = env.read(c)
    sweep(env)
    assert env.read(c) == before
    assert env.read(c)[0][KEY] == {"state": "MANUAL"}


def test_a_step_5_a_person_marked_done_is_not_changed_by_the_recompute(env, fn):
    c = cid(env, "h")
    env.customer(c)
    env.account(aid(env, "h", 1), c)                      # not removed: the recompute would say MANUAL
    human = {"state": "DONE", "at": "2026-12-10T01:02:03+00:00", "byUserId": "usr_9", "detail": "removed by hand"}
    env.offboarding(c, {**steps("DONE", "DONE"), KEY: dict(human)})
    sweep(env)
    sweep(env)
    assert env.read(c)[0][KEY] == human


def test_step_5_is_never_pending_whatever_the_accounts_look_like(env, fn):
    cases = {
        "none": [],
        "all": [dict(disabled=True, removed=True)],
        "some": [dict(disabled=True, removed=True), dict()],
        "failed": [dict(failed_at=T4 + timedelta(hours=1))],
    }
    expected = {"none": "MANUAL", "all": "DONE", "some": "MANUAL", "failed": "MANUAL"}
    for tag, accounts in cases.items():
        c = cid(env, tag)
        env.customer(c)
        for n, kw in enumerate(accounts, 1):
            env.account(aid(env, tag, n), c, **kw)
        env.offboarding(c, steps("DONE", "MANUAL"))
    sweep(env)
    for tag in cases:
        state = env.read(cid(env, tag))[0][KEY]["state"]
        assert state == expected[tag], tag
        assert state != "PENDING"


def test_accounts_of_another_customer_do_not_count(env, fn):
    mine, other = cid(env, "m"), cid(env, "x")
    for c in (mine, other):
        env.customer(c)
    env.account(aid(env, "m", 1), mine)
    for n in (1, 2, 3):
        env.account(aid(env, "x", n), other, disabled=True, removed=True)
    env.offboarding(mine, steps("MANUAL", "MANUAL"))
    env.offboarding(other, steps("DONE", "MANUAL"))
    sweep(env)
    assert env.read(mine)[0][KEY]["detail"] == "auto: 0/1 accounts removed"
    assert env.read(other)[0][KEY]["detail"] == "auto: 3 accounts removed"


# ======================================================================================================== BUS_REMOVE_FAILED
def test_only_failures_after_step_4_are_named_in_id_order_once_and_an_older_failure_is_not(env, fn):
    c = cid(env, "f")
    env.customer(c)
    later = T4 + timedelta(hours=2)
    for n in (3, 1, 2):
        env.account(aid(env, "f", n), c, failed_at=later + timedelta(minutes=n))     # remove failed after step 4
    env.account(aid(env, "old", 1), c, failed_at=T4 - timedelta(days=2))             # an add failure from before step 4
    env.account(aid(env, "ok", 1), c)                                                # never failed
    env.offboarding(c, steps("DONE", "MANUAL"))
    sweep(env)
    detail = env.read(c)[0][KEY]["detail"]
    assert env.read(c)[0][KEY]["state"] == "MANUAL"
    assert detail.startswith("auto: 0/5 accounts removed")
    assert failed_ids(detail, env) == [aid(env, "f", 1), aid(env, "f", 2), aid(env, "f", 3)]
    assert detail.count("BUS_REMOVE_FAILED") == 1
    assert aid(env, "old", 1) not in detail and aid(env, "ok", 1) not in detail
    # a second recompute writes the same text (it is rewritten, not appended to)
    sweep(env)
    assert env.read(c)[0][KEY]["detail"] == detail


def test_the_recompute_forgets_an_account_that_has_been_removed_since(env, fn):
    c = cid(env, "g")
    env.customer(c)
    for n in (1, 2, 3):
        env.account(aid(env, "g", n), c, failed_at=T4 + timedelta(hours=n))
    env.offboarding(c, steps("DONE", "MANUAL"))
    sweep(env)
    assert failed_ids(env.read(c)[0][KEY]["detail"], env) == [aid(env, "g", 1), aid(env, "g", 2), aid(env, "g", 3)]
    env.set_removed(aid(env, "g", 3))
    sweep(env)
    detail = env.read(c)[0][KEY]["detail"]
    assert failed_ids(detail, env) == [aid(env, "g", 1), aid(env, "g", 2)]
    assert detail.startswith("auto: 1/3 accounts removed") and detail.count("BUS_REMOVE_FAILED") == 1


def test_an_account_that_only_failed_before_step_4_never_shows_as_a_remove_failure(env, fn):
    c = cid(env, "e")
    env.customer(c)
    env.account(aid(env, "e", 1), c, failed_at=T4 - timedelta(days=1))
    env.offboarding(c, steps("DONE", "MANUAL"))
    sweep(env)
    assert env.read(c)[0][KEY]["detail"] == "auto: 0/1 accounts removed"


def test_without_step_4_done_no_failure_is_named(env, fn):
    c = cid(env, "w")
    env.customer(c)
    env.account(aid(env, "w", 1), c, failed_at=datetime.now(UTC) - timedelta(hours=1))
    env.offboarding(c, steps("MANUAL", "MANUAL"))
    sweep(env)
    detail = env.read(c)[0][KEY]["detail"]
    assert "BUS_REMOVE_FAILED" not in detail
    assert detail == "auto: 0/1 accounts removed"


def test_a_long_failure_list_is_cut_at_500_characters_with_a_count_of_the_rest_and_holds_no_aws_account_number(env, fn):
    c = cid(env, "l")
    env.customer(c)
    ids = [f"acc_{env.uid}_" + "x" * 24 + f"{n:02d}" for n in range(60)]
    for a in ids:
        env.account(a, c, failed_at=T4 + timedelta(hours=1))
    env.offboarding(c, steps("DONE", "MANUAL"))
    sweep(env)
    detail = env.read(c)[0][KEY]["detail"]
    assert len(detail) <= 500
    shown = re.findall(rf"acc_{env.uid}_x{{24}}\d\d", detail)
    m = re.search(r" 외 (\d+)개", detail)
    assert m is not None
    assert 0 < len(shown) < 60 and len(shown) + int(m.group(1)) == 60
    assert shown == ids[:len(shown)]                                     # id order, the first ones
    assert not re.search(r"\d{12}", detail)
    # still rewritten, not accumulated
    sweep(env)
    assert env.read(c)[0][KEY]["detail"] == detail


class _Poisoned(OffboardingRow):
    """A row whose steps cannot be read: any recompute that touches it raises."""

    @property  # type: ignore[override]
    def steps(self):
        raise RuntimeError("poisoned row")

    @steps.setter
    def steps(self, _v):
        pass


# ======================================================================================================== isolation
def test_a_customer_that_fails_does_not_stop_the_others_nor_change_the_sweep_result(env, fn, monkeypatch):
    baseline = sweep(env)
    good = cid(env, "ok")
    poisoned = [cid(env, "a_bad"), cid(env, "z_bad")]
    for tag, c in zip(("pa", "pz", "gd"), (*poisoned, good), strict=True):
        env.customer(c)
        env.account(aid(env, tag, 1), c, disabled=True, removed=True)
    if env.kind == "mem":
        for c in (poisoned[0], good, poisoned[1]):                       # the poisoned ones come before and after
            env.offboarding(c, steps("DONE", "MANUAL"))
        for c in poisoned:
            row = env.repo.offboardings[f"ob_{c}"]
            env.repo.offboardings[f"ob_{c}"] = _Poisoned(row.id, row.customer_id, row.customer_status, {}, None)
    else:
        for c in (poisoned[0], good, poisoned[1]):
            env.offboarding(c, steps("DONE", "MANUAL"))
        env.repo._exec('''CREATE OR REPLACE FUNCTION rt_poison() RETURNS trigger LANGUAGE plpgsql AS $$
                           BEGIN IF NEW."customerId" LIKE '%%\\_bad' THEN RAISE EXCEPTION 'poisoned'; END IF; RETURN NEW; END $$''')
        env.repo._exec('DROP TRIGGER IF EXISTS rt_poison ON "CustomerOffboarding"')
        env.repo._exec('CREATE TRIGGER rt_poison BEFORE UPDATE ON "CustomerOffboarding" FOR EACH ROW EXECUTE FUNCTION rt_poison()')
    try:
        out = sweep(env)
        rec = {"messageId": "m1", "body": json.dumps(tick())}
        batch = handle_batch(env.eng, {"Records": [rec]}, sender=Sender())
    finally:
        if env.kind == "pg":
            env.repo._exec('DROP TRIGGER IF EXISTS rt_poison ON "CustomerOffboarding"')
    assert env.read(good)[0][KEY]["state"] == "DONE"
    assert out == baseline and out["status"] == "OK"
    assert batch == {"batchItemFailures": []}


# ======================================================================================================== no function
@pytest.mark.parametrize("value", [None, ""])
def test_without_the_function_the_offboarding_rows_are_neither_read_nor_written(env, monkeypatch, value):
    if value is None:
        monkeypatch.delenv("BUS_ALLOWLIST_FUNCTION", raising=False)
    else:
        monkeypatch.setenv("BUS_ALLOWLIST_FUNCTION", value)
    fake = FakeLambda()
    monkeypatch.setattr(bus, "get_client", lambda *a, **k: fake)
    c = cid(env, "q")
    env.customer(c)
    env.account(aid(env, "q", 1), c, disabled=True, removed=True)
    env.offboarding(c, steps("DONE", "MANUAL"))
    before = env.read(c)
    touched: list[str] = []
    if env.kind == "mem":
        env.repo.offboardings = _Spy(env.repo.offboardings, touched)
    out = sweep(env)
    assert out["status"] == "OK"
    if env.kind == "mem":
        assert touched == []
        env.repo.offboardings = dict(env.repo.offboardings)
    assert env.read(c) == before
    assert env.read(c)[0][KEY] == {"state": "MANUAL"}
    assert fake.calls == []


class _Spy(dict):
    """Records every read of the offboarding mapping."""

    def __init__(self, src, log):
        super().__init__(src)
        self.log = log

    def _t(self, what):
        self.log.append(what)

    def __getitem__(self, k):
        self._t("getitem")
        return super().__getitem__(k)

    def get(self, *a, **k):
        self._t("get")
        return super().get(*a, **k)

    def values(self):
        self._t("values")
        return super().values()

    def items(self):
        self._t("items")
        return super().items()

    def keys(self):
        self._t("keys")
        return super().keys()

    def __iter__(self):
        self._t("iter")
        return super().__iter__()

    def __contains__(self, k):
        self._t("contains")
        return super().__contains__(k)
