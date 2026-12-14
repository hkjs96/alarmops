"""One scenario for the bus-allow-list state of a CloudAccount, run against InMemoryRepository (test_bus_repository.py)
and PgRepository (test_pg_repository.py). Both must give the same result (#328). Not collected as a test itself.

Expected values come from the #328 criteria:
  - a success writes busAllowedAt and sets the other four columns to NULL;
  - a failure writes busLastFailedAt and busLastCode every time, but the audit row `account.bus_allow_failed` only when
    busFailAuditedAt is NULL or older than 24 h (then busFailAuditedAt = now);
  - a remove is recorded only when busAllowedAt is NULL or older than the time the remove started (t1): 1 row, busRemovedAt,
    audit `account.bus_allow_removed`; otherwise 0 rows and no audit (a newer add has overtaken it).
Repository methods: record_bus_allowed(customer_id, account_id), record_bus_failed(customer_id, account_id, code, action),
record_bus_removed(customer_id, account_id, started_at, reason), all returning True when a row was updated.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import timedelta
from typing import Any

FAILED = "account.bus_allow_failed"
REMOVED = "account.bus_allow_removed"


def run_bus_state_scenario(repo: Any, customer_id: str, account_id: str, *, audit_actions: Callable[[], list[str]],
                           rewind_fail_audit: Callable[[int], None]) -> None:
    """`audit_actions()` = the actions of the AuditLog rows of this account, oldest first.
    `rewind_fail_audit(hours)` sets busFailAuditedAt to now() minus that many hours (the test's own backdoor)."""
    def acc():
        return repo.get_account(account_id)

    def five(a):
        return (a.bus_allowed_at, a.bus_removed_at, a.bus_last_failed_at, a.bus_last_code, a.bus_fail_audited_at)

    assert five(acc()) == (None,) * 5 and audit_actions() == []

    # (1) add succeeded: busAllowedAt only
    assert repo.record_bus_allowed(customer_id, account_id) is True
    a = acc()
    assert a.bus_allowed_at is not None
    assert (a.bus_removed_at, a.bus_last_failed_at, a.bus_last_code, a.bus_fail_audited_at) == (None,) * 4

    # (2) a failure: written, audited
    assert repo.record_bus_failed(customer_id, account_id, "ASSUME_ROLE_FAILED", "add") is True
    first = acc()
    assert first.bus_last_failed_at is not None and first.bus_last_code == "ASSUME_ROLE_FAILED"
    assert first.bus_fail_audited_at is not None
    assert audit_actions() == [FAILED]

    # (3) the same failure again, another code: recorded again, no second audit row (suppressed for 24 h)
    assert repo.record_bus_failed(customer_id, account_id, "DENIED_ACCOUNT", "add") is True
    second = acc()
    assert second.bus_last_code == "DENIED_ACCOUNT" and second.bus_last_failed_at >= first.bus_last_failed_at
    assert second.bus_fail_audited_at == first.bus_fail_audited_at
    assert audit_actions() == [FAILED]
    assert repo.record_bus_failed(customer_id, account_id, "DENIED_ACCOUNT", "add") is True
    assert audit_actions() == [FAILED]

    # (4) 25 hours after the audited failure: the next failure is audited again
    rewind_fail_audit(25)
    assert repo.record_bus_failed(customer_id, account_id, "DENIED_ACCOUNT", "add") is True
    assert audit_actions() == [FAILED, FAILED]
    assert acc().bus_fail_audited_at > first.bus_fail_audited_at - timedelta(hours=1)

    # (5) a success clears all four; the first failure after it is audited at once
    assert repo.record_bus_allowed(customer_id, account_id) is True
    a = acc()
    assert a.bus_allowed_at is not None
    assert (a.bus_removed_at, a.bus_last_failed_at, a.bus_last_code, a.bus_fail_audited_at) == (None,) * 4
    assert audit_actions() == [FAILED, FAILED]
    assert repo.record_bus_failed(customer_id, account_id, "INVOKE_TIMEOUT", "add") is True
    assert audit_actions() == [FAILED, FAILED, FAILED]
    assert repo.record_bus_allowed(customer_id, account_id) is True

    # (6) a remove that started no later than the last add: 0 rows, nothing changes, no audit
    allowed_at = acc().bus_allowed_at
    before = five(acc())
    assert repo.record_bus_removed(customer_id, account_id, allowed_at, "DISABLED") is False
    assert repo.record_bus_removed(customer_id, account_id, allowed_at - timedelta(seconds=5), "DISABLED") is False
    assert five(acc()) == before
    assert REMOVED not in audit_actions()

    # (7) a remove that started after the last add: 1 row, busRemovedAt, one audit row
    n = len(audit_actions())
    assert repo.record_bus_removed(customer_id, account_id, allowed_at + timedelta(seconds=1), "DISABLED") is True
    assert acc().bus_removed_at is not None
    assert len(audit_actions()) == n + 1 and audit_actions().count(REMOVED) == 1

    # (8) another customer's id never reaches the row
    assert repo.record_bus_allowed("cus_other_tenant", account_id) is False
    assert repo.record_bus_failed("cus_other_tenant", account_id, "X_CODE", "add") is False
    assert repo.record_bus_removed("cus_other_tenant", account_id, allowed_at + timedelta(days=1), "DISABLED") is False
    assert len(audit_actions()) == n + 1


def run_never_allowed_remove(repo: Any, customer_id: str, account_id: str, *, audit_actions: Callable[[], list[str]]) -> None:
    """busAllowedAt NULL (never added by the engine): a remove is recorded."""
    from datetime import UTC, datetime
    assert repo.get_account(account_id).bus_allowed_at is None
    assert repo.record_bus_removed(customer_id, account_id, datetime.now(UTC), "PURGED") is True
    assert repo.get_account(account_id).bus_removed_at is not None
    assert audit_actions() == [REMOVED]
