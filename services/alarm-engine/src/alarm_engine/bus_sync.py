"""Central bus allow list, engine side (D-68, #328): add after CHECK_CONNECTION, remove sweep after the periodic fan-out.

Rules (API-CONTRACT 6): nothing here may change the result of the command that triggered it. Every public function catches
everything and only logs: a log line carries `cloudAccountId`, `action`, `reason`, `result`, `code` and never the external id,
a token, a request body or an exception text. Without BUS_ALLOWLIST_FUNCTION nothing is read or written (`bus.allow_skipped`).
"""

from __future__ import annotations

import logging
from collections.abc import Callable

from alarm_engine import bus_allowlist
from alarm_engine.repository import BUS_SWEEP_LIMIT, Repository

logger = logging.getLogger(__name__)
DEFAULT_MARGIN_MS = 30_000


def _log(level: int, key: str, **fields: object) -> None:
    logger.log(level, "%s %s", key, " ".join(f"{k}={v}" for k, v in fields.items() if v is not None))


def _enough_time(remaining_ms: Callable[[], int] | None, margin_ms: int) -> bool:
    """One call may take BUS_CALL_BUDGET_MS. Without `remaining_ms` there is no time check (as handle_batch)."""
    return remaining_ms is None or remaining_ms() >= bus_allowlist.BUS_CALL_BUDGET_MS + margin_ms


def _record_failure(repo: Repository, customer_id: str, account_id: str, action: str, reason: str, code: str) -> None:
    _log(logging.WARNING, "bus.allow_failed", cloudAccountId=account_id, action=action, reason=reason, code=code)
    if not repo.record_bus_failed(customer_id, account_id, code, action):
        _log(logging.WARNING, "bus.record_failed", cloudAccountId=account_id, action=action, code="ACCOUNT_GONE")


def add_after_check(repo: Repository, customer_id: str, account_id: str, roles: dict[str, str],
                    remaining_ms: Callable[[], int] | None = None, margin_ms: int = DEFAULT_MARGIN_MS) -> None:
    """CHECK_CONNECTION: add the account when the Reader works and the account is still wanted."""
    try:
        function, why = bus_allowlist.function_from_env()
        if function is None:
            _log(logging.INFO, "bus.allow_skipped", cloudAccountId=account_id, action="add", reason=why)
            return
        if roles.get("reader") != "OK":
            return
        state = repo.bus_add_state(customer_id, account_id)       # read again: the DB decides, not the earlier read
        if state is None or not state.add_wanted():
            return
        if not _enough_time(remaining_ms, margin_ms):
            _log(logging.INFO, "bus.allow_deferred", cloudAccountId=account_id, action="add", reason="TIME")
            return
        account = repo.get_account(account_id)
        r = bus_allowlist.call(function_name=function, action="add", account_id=account.aws_account_id,
                               cloud_account_id=account.id, reason="CHECK_CONNECTION", external_id=account.external_id)
        if r.ok:
            if repo.record_bus_allowed(customer_id, account_id, r.result or "added", audit=True):
                _log(logging.INFO, "bus.allow_added", cloudAccountId=account_id, action="add", result=r.result)
            else:
                _log(logging.WARNING, "bus.record_failed", cloudAccountId=account_id, action="add", code="ACCOUNT_GONE")
            return
        _record_failure(repo, customer_id, account_id, "add", "CHECK_CONNECTION", r.code or "INVOKE_FAILED")
    except Exception:  # noqa: BLE001 - never changes the result of CHECK_CONNECTION
        _log(logging.ERROR, "bus.record_failed", cloudAccountId=account_id, action="add", code="RECORD_ERROR")


def sweep(repo: Repository, remaining_ms: Callable[[], int] | None = None, margin_ms: int = DEFAULT_MARGIN_MS,
          limit: int = BUS_SWEEP_LIMIT) -> None:
    """SYNC_ALL_ACCOUNTS, after the fan-out: remove the disabled / purged accounts (at most `limit` per run), then
    recompute step 5 of the open offboardings (also when there was no target, the time ran out or a target raised)."""
    function, why = None, None
    try:
        function, why = bus_allowlist.function_from_env()
        if function is None:
            _log(logging.INFO, "bus.allow_skipped", action="remove", reason=why)
            return
        _remove_targets(repo, function, remaining_ms, margin_ms, limit)
    except Exception:  # noqa: BLE001 - the sweep never changes the fan-out result
        _log(logging.ERROR, "bus.sweep_failed", action="remove")
    try:
        _recompute_step5(repo, remaining_ms, margin_ms)
    except Exception:  # noqa: BLE001
        _log(logging.ERROR, "bus.sweep_failed", action="offboard_refresh")


def _remove_targets(repo: Repository, function: str, remaining_ms: Callable[[], int] | None, margin_ms: int,
                    limit: int) -> None:
    targets = repo.list_bus_remove_targets(limit)
    for i, (account, reason) in enumerate(targets):
        if not _enough_time(remaining_ms, margin_ms):
            _log(logging.INFO, "bus.allow_deferred", action="remove", reason="TIME", result=f"{len(targets) - i}_left")
            return
        try:
            _remove_one(repo, function, account.customer_id, account, reason)
        except Exception:  # noqa: BLE001 - one account never stops the others
            _log(logging.ERROR, "bus.record_failed", cloudAccountId=account.id, action="remove", code="RECORD_ERROR")


def _recompute_step5(repo: Repository, remaining_ms: Callable[[], int] | None, margin_ms: int) -> None:
    """No limit on the customers (a cap would starve the ones behind it); each one needs `margin_ms` left (no call is made,
    so no BUS_CALL_BUDGET_MS), else the rest waits for the next sweep."""
    open_ones = repo.list_open_offboardings()
    for i, (customer_id, offboarding_id) in enumerate(open_ones):
        if remaining_ms is not None and remaining_ms() < margin_ms:
            _log(logging.INFO, "bus.allow_deferred", action="offboard_refresh", reason="TIME",
                 result=f"{len(open_ones) - i}_left")
            return
        try:
            repo.recompute_bus_removed(customer_id, offboarding_id)
        except Exception:  # noqa: BLE001 - one customer never stops the others
            _log(logging.ERROR, "bus.record_failed", action="offboard_refresh", code="OFFBOARD_REFRESH_ERROR")


def _remove_one(repo: Repository, function: str, customer_id: str, account, reason: str) -> None:
    t1 = repo.bus_clock()                     # before the call: an add that lands during it makes the record a no-op
    r = bus_allowlist.call(function_name=function, action="remove", account_id=account.aws_account_id,
                           cloud_account_id=account.id, reason=reason)
    if not r.ok:
        _record_failure(repo, customer_id, account.id, "remove", reason, r.code or "INVOKE_FAILED")
        return
    if repo.record_bus_removed(customer_id, account.id, t1, reason, r.result or "removed"):
        _log(logging.INFO, "bus.allow_removed", cloudAccountId=account.id, action="remove", reason=reason, result=r.result)
    else:
        _log(logging.INFO, "bus.allow_deferred", cloudAccountId=account.id, action="remove", reason="SUPERSEDED")
