"""The bus-allow-list state of a CloudAccount in InMemoryRepository: the same scenario as PgRepository
(test_pg_repository.py, bus_scenarios.py). `repo.audit` is the AuditLog (dicts keyed like the columns)."""

from __future__ import annotations

import dataclasses
from datetime import UTC, datetime, timedelta

from bus_scenarios import run_bus_state_scenario, run_never_allowed_remove
from conftest import make_account


def audit_actions(repo, account_id):
    return lambda: [r["action"] for r in repo.audit if r["targetId"] == account_id]


def test_the_state_scenario_in_memory(world):
    repo, *_ = world

    def rewind(hours):
        a = repo.get_account("acc_1")
        repo.accounts["acc_1"] = dataclasses.replace(a, bus_fail_audited_at=datetime.now(UTC) - timedelta(hours=hours))

    run_bus_state_scenario(repo, "cus_1", "acc_1", audit_actions=audit_actions(repo, "acc_1"), rewind_fail_audit=rewind)


def test_a_remove_of_an_account_that_was_never_added_is_recorded_in_memory(world):
    repo, *_ = world
    run_never_allowed_remove(repo, "cus_1", "acc_1", audit_actions=audit_actions(repo, "acc_1"))


def test_audit_rows_are_system_rows_of_the_account_and_hold_no_external_id(world):
    repo, *_ = world
    repo.record_bus_failed("cus_1", "acc_1", "ASSUME_ROLE_FAILED", "add")
    repo.record_bus_allowed("cus_1", "acc_1")
    repo.record_bus_removed("cus_1", "acc_1", datetime.now(UTC) + timedelta(seconds=1), "DISABLED")
    assert repo.audit
    for r in repo.audit:
        assert (r["customerId"], r["actorType"], r["targetType"], r["targetId"]) == ("cus_1", "SYSTEM", "CloudAccount", "acc_1")
        assert make_account().external_id not in str(r)
