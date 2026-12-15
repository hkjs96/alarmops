"""Engine ↔ DB boundary (API-CONTRACT §7). The engine writes only the tables listed there.

`Repository` is the interface; `InMemoryRepository` backs the tests; `pg_repository.PgRepository` is the thin psycopg
implementation (enabled only when DATABASE_URL is set). Every query is scoped by customer / cloud account.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, replace
from dataclasses import field as dc_field
from datetime import UTC, datetime, timedelta
from typing import Any, Protocol

from alarm_engine.aws import CloudAccount
from alarm_engine.thresholds import LayerValues


def now() -> datetime:
    return datetime.now(UTC)


@dataclass
class ResourceRow:
    id: str
    customer_id: str
    cloud_account_id: str
    region: str
    resource_type: str
    resource_arn: str
    resource_key: str
    name: str | None = None
    tags: dict[str, str] = dc_field(default_factory=dict)
    monitoring_tag: str = "ABSENT"            # ON | OFF | ABSENT
    monitoring_state: str = "NOT_MONITORED"   # MONITORED | NEEDS_REVIEW | NOT_MONITORED | DELETED
    needs_review_since: datetime | None = None
    needs_review_reason: str | None = None
    monitoring_tag_set_by: str | None = None
    last_seen_at: datetime = dc_field(default_factory=now)
    discovery_run_id: str | None = None


@dataclass
class ManagedAlarmRow:
    id: str
    customer_id: str
    resource_id: str
    cloud_account_id: str
    region: str
    metric_key: str
    alarm_name: str
    alarm_arn: str
    severity: str                 # "SEV-3" (pg layer maps to enum SEV_3)
    severity_manual: bool
    threshold: float
    threshold_source: str
    console_threshold: float | None
    eval_m: int
    eval_n: int
    eval_source: str
    comparison: str
    statistic: str
    period: int
    treat_missing_data: str
    drift_status: str = "IN_SYNC"
    drift_detail: dict | None = None
    last_synced_at: datetime | None = None
    version: int = 0

    def expected(self) -> dict[str, Any]:
        return {"Threshold": self.threshold, "Statistic": self.statistic, "Period": self.period,
                "EvaluationPeriods": self.eval_n, "DatapointsToAlarm": self.eval_m,
                "ComparisonOperator": self.comparison, "TreatMissingData": self.treat_missing_data}


@dataclass
class ThresholdChangeRow:
    id: str
    customer_id: str
    target: str
    field: str                    # THRESHOLD | EVAL | OFF | SEVERITY | MONITORING
    resource_type: str
    metric_key: str
    new_value: Any
    managed_alarm_id: str | None = None
    resource_id: str | None = None
    apply_status: str = "PENDING"
    command_id: str | None = None
    error: str | None = None
    at: datetime = dc_field(default_factory=now)


@dataclass
class RemediationRequestRow:
    id: str
    customer_id: str
    cloud_account_id: str
    resource_id: str
    action: str                   # EC2_STOP | RDS_STOP | ELB_DELETE
    status: str
    trigger: dict
    requested_at: datetime = dc_field(default_factory=now)
    expires_at: datetime | None = None
    decided_by: str | None = None
    decided_at: datetime | None = None
    decision_via: str | None = None
    executed_at: datetime | None = None
    result: dict | None = None
    version: int = 0


@dataclass
class RemediationPolicyRow:
    customer_id: str
    enabled: bool = False             # D-15 default off
    mode: str = "NOTIFY_ONLY"         # NOTIFY_ONLY | APPROVAL_REQUIRED (no automatic mode exists)
    actions: tuple[str, ...] = ()


@dataclass
class SyncRunRow:
    id: str
    customer_id: str
    cloud_account_id: str
    mode: str
    status: str = "RUNNING"
    started_at: datetime = dc_field(default_factory=now)
    finished_at: datetime | None = None
    heartbeat_at: datetime | None = None
    counts: dict = dc_field(default_factory=dict)
    error: str | None = None


OFFBOARD_STEP_KEYS = ("PAGING_STOPPED", "ALARMS_DELETED", "CUSTOMER_STACK_REMOVED", "ACCOUNTS_DISABLED",
                      "BUS_ALLOWLIST_REMOVED")


@dataclass
class OffboardingRow:
    """CustomerOffboarding (D-43) with the status of its customer. `steps` is the stored jsonb."""
    id: str
    customer_id: str
    customer_status: str
    steps: dict[str, Any] = dc_field(default_factory=dict)
    completed_at: datetime | None = None


def merge_offboard_result(steps: dict[str, Any], account_ids: list[str], cloud_account_id: str, result: dict,
                          at: datetime) -> tuple[dict[str, Any], bool]:
    """Fold one account's OFFBOARD_ACCOUNT result into `steps.ALARMS_DELETED` (pure; the repositories call it).

    - a step a person already marked DONE is never touched;
    - state: MANUAL as soon as one account is not OK (CAPABILITY_DISABLED / FAILED: a person has to act or retry),
      PENDING while accounts are missing, DONE when every account of the customer is OK;
    - returns the new steps and whether every step is DONE now (CustomerOffboarding.completedAt).
    """
    out = {k: dict(v) if isinstance(v, dict) else v for k, v in steps.items()}
    step = dict(out.get("ALARMS_DELETED") or {"state": "PENDING"})
    if step.get("state") == "DONE":
        return out, all((out.get(k) or {}).get("state") == "DONE" for k in OFFBOARD_STEP_KEYS)
    accounts = dict(step.get("accounts") or {})
    accounts[cloud_account_id] = result
    bad = sorted(a for a, r in accounts.items() if r.get("status") != "OK")
    missing = [a for a in account_ids if a not in accounts]
    deleted = sum(int(r.get("deleted", 0)) for r in accounts.values())
    if bad:
        state = "MANUAL"
    elif missing:
        state = "PENDING"
    else:
        state = "DONE"
    parts = [f"{len(accounts) - len(bad)}/{len(account_ids)} accounts done, {deleted} alarms deleted"]
    parts += [f"{a}: {accounts[a].get('status')}" for a in bad]
    step.update({"state": state, "accounts": accounts, "detail": "; ".join(parts)})
    if state == "DONE":
        step["at"] = at.isoformat()
    else:
        step.pop("at", None)
    out["ALARMS_DELETED"] = step
    return out, all((out.get(k) or {}).get("state") == "DONE" for k in OFFBOARD_STEP_KEYS)


BUS_STEP_DETAIL_MAX = 500            # the API's offboarding `detail` limit (DETAIL_MAX)


def _step_at(steps: dict[str, Any], key: str) -> datetime | None:
    raw = (steps.get(key) or {}).get("at")
    try:
        at = datetime.fromisoformat(raw) if isinstance(raw, str) else None
    except ValueError:
        return None
    if at is not None and at.tzinfo is None:
        at = at.replace(tzinfo=UTC)
    return at


def merge_bus_removed(steps: dict[str, Any], accounts: list[tuple[str, datetime | None, datetime | None]],
                      at: datetime) -> tuple[dict[str, Any], bool] | None:
    """Recompute `steps.BUS_ALLOWLIST_REMOVED` from the customer's accounts [(id, busRemovedAt, busLastFailedAt)] (D-68; pure).

    - None = nothing to write: no accounts, a step a person (or an earlier recompute) already made DONE, or no change;
    - every account has busRemovedAt -> DONE (`at`, detail `auto: N accounts removed`, no byUserId), else MANUAL
      (`auto: K/N accounts removed`). PENDING is never used;
    - `BUS_REMOVE_FAILED: <ids>` only when step 4 (ACCOUNTS_DISABLED) is DONE with a readable `at` and the account has
      busRemovedAt NULL and busLastFailedAt >= that `at` (after step 4 no add happens, so such a failure is a remove one);
      ids in id order, cut to BUS_STEP_DETAIL_MAX characters with ` 외 M개`; rewritten each time, never accumulated;
    - returns the new steps and whether every step is DONE now (CustomerOffboarding.completedAt).
    """
    old = steps.get("BUS_ALLOWLIST_REMOVED") or {}
    if not accounts or old.get("state") == "DONE":
        return None
    total = len(accounts)
    removed = sum(1 for _i, r, _f in accounts if r is not None)
    out = {k: dict(v) if isinstance(v, dict) else v for k, v in steps.items()}
    step = {k: v for k, v in old.items() if k not in ("state", "at", "detail", "byUserId")}
    if removed == total:
        step.update({"state": "DONE", "at": at.isoformat(), "detail": f"auto: {total} accounts removed"})
    else:
        detail = f"auto: {removed}/{total} accounts removed"
        four = (steps.get("ACCOUNTS_DISABLED") or {})
        four_at = _step_at(steps, "ACCOUNTS_DISABLED") if four.get("state") == "DONE" else None
        failed = sorted({i for i, r, f in accounts if four_at is not None and r is None and f is not None and f >= four_at})
        if failed:
            head = detail + "; BUS_REMOVE_FAILED: "
            for k in range(len(failed), -1, -1):
                text = head + ", ".join(failed[:k]) + (f" 외 {len(failed) - k}개" if k < len(failed) else "")
                if len(text) <= BUS_STEP_DETAIL_MAX:
                    break
            detail = text
        step.update({"state": "MANUAL", "detail": detail})
    if step == old:
        return None
    out["BUS_ALLOWLIST_REMOVED"] = step
    return out, all((out.get(k) or {}).get("state") == "DONE" for k in OFFBOARD_STEP_KEYS)


@dataclass(frozen=True)
class BusAddState:
    """What the add decision reads again from the DB (D-68): the customer's status and the account's flags."""
    customer_status: str
    disabled: bool
    connection_purged: bool
    bus_allowed_at: datetime | None
    bus_removed_at: datetime | None

    def add_wanted(self) -> bool:
        """Customer ACTIVE or SUSPENDED (not TERMINATED), account not disabled, connection not purged, not allowed yet."""
        allowed = self.bus_allowed_at is not None and self.bus_removed_at is None
        return (self.customer_status in ("ACTIVE", "SUSPENDED") and not self.disabled and not self.connection_purged
                and not allowed)


BUS_AUDIT_ACTOR = "alarm-engine"
BUS_AUDIT_FAIL_WINDOW = timedelta(hours=24)
BUS_SWEEP_LIMIT = 10


class Repository(Protocol):
    def get_account(self, cloud_account_id: str) -> CloudAccount: ...
    def find_active_account_by_aws_id(self, aws_account_id: str) -> CloudAccount | None: ...
    def sync_run_started_since(self, cloud_account_id: str, within: timedelta) -> bool: ...
    def update_account_status(self, cloud_account_id: str, statuses: dict[str, str]) -> None: ...
    def record_account_event(self, customer_id: str, cloud_account_id: str, event_time: datetime | None) -> None: ...
    def list_resources(self, cloud_account_id: str) -> list[ResourceRow]: ...
    def get_resource(self, customer_id: str, resource_id: str) -> ResourceRow | None: ...
    def upsert_resource(self, row: ResourceRow) -> ResourceRow: ...
    def threshold_defaults(self, customer_id: str, resource_type: str, metric_key: str
                           ) -> tuple[LayerValues | None, LayerValues | None]: ...
    def console_values(self, customer_id: str, resource_id: str, metric_key: str) -> LayerValues | None: ...
    def list_managed_alarms(self, customer_id: str, resource_id: str) -> dict[str, ManagedAlarmRow]: ...
    def get_managed_alarm(self, customer_id: str, managed_alarm_id: str) -> ManagedAlarmRow | None: ...
    def upsert_managed_alarm(self, row: ManagedAlarmRow) -> ManagedAlarmRow: ...
    def delete_managed_alarm(self, customer_id: str, resource_id: str, metric_key: str) -> None: ...
    def claim_threshold_change(self, customer_id: str, change_id: str, command_id: str) -> ThresholdChangeRow | None: ...
    def finish_threshold_change(self, customer_id: str, change_id: str, status: str, error: str | None = None) -> None: ...
    def start_sync_run(self, customer_id: str, cloud_account_id: str, mode: str) -> str: ...
    def claim_sync_run(self, customer_id: str, cloud_account_id: str, mode: str, stale_after: timedelta,
                       command_id: str | None = None) -> str | None: ...
    def is_account_active(self, cloud_account_id: str) -> bool: ...
    def sync_command_done(self, customer_id: str, cloud_account_id: str, command_id: str) -> bool: ...
    def list_active_accounts(self) -> list[CloudAccount]: ...
    def heartbeat_sync_run(self, customer_id: str, run_id: str) -> None: ...
    def finish_sync_run(self, customer_id: str, run_id: str, status: str, counts: dict,
                        error: str | None = None) -> None: ...
    def fail_stale_sync_runs(self, older_than: timedelta) -> int: ...
    def get_remediation_policy(self, customer_id: str) -> RemediationPolicyRow: ...
    def create_remediation_request(self, row: RemediationRequestRow) -> RemediationRequestRow | None: ...
    def get_remediation_request(self, customer_id: str | None, request_id: str) -> RemediationRequestRow | None: ...
    def transition_remediation(self, customer_id: str, request_id: str, from_status: str, to_status: str,
                               result: dict | None = None) -> bool: ...
    def get_offboarding(self, customer_id: str, offboarding_id: str) -> OffboardingRow | None: ...
    def customer_account_ids(self, customer_id: str) -> list[str]: ...
    def record_offboard_result(self, customer_id: str, offboarding_id: str, cloud_account_id: str,
                              result: dict) -> str: ...
    def bus_add_state(self, customer_id: str, cloud_account_id: str) -> BusAddState | None: ...
    def bus_clock(self) -> datetime: ...
    def record_bus_allowed(self, customer_id: str, cloud_account_id: str, result: str = "added",
                           audit: bool = False) -> bool: ...
    def record_bus_failed(self, customer_id: str, cloud_account_id: str, code: str, action: str) -> bool: ...
    def record_bus_removed(self, customer_id: str, cloud_account_id: str, started_at: datetime, reason: str,
                           result: str = "removed") -> bool: ...
    def list_bus_remove_targets(self, limit: int = BUS_SWEEP_LIMIT) -> list[tuple[CloudAccount, str]]: ...
    def list_open_offboardings(self) -> list[tuple[str, str]]: ...
    def recompute_bus_removed(self, customer_id: str, offboarding_id: str) -> bool: ...


def new_id(prefix: str) -> str:
    # Process-independent: a per-process counter restarts at 1 on every Lambda cold start and collides with existing PKs.
    return f"{prefix}_{uuid.uuid4().hex}"


_ACTIVE_REMEDIATION = ("PENDING_APPROVAL", "APPROVED", "EXECUTING")


class InMemoryRepository:
    def __init__(self) -> None:
        self.accounts: dict[str, CloudAccount] = {}
        self.account_status: dict[str, dict[str, str]] = {}
        self.event_times: dict[str, tuple[datetime, datetime]] = {}   # CloudAccount.firstEventAt / lastEventAt
        self.resources: dict[str, ResourceRow] = {}
        self.defaults: dict[tuple[str, str | None, str, str], LayerValues] = {}   # (level, customer, type, key)
        self.alarms: dict[str, ManagedAlarmRow] = {}
        self.changes: dict[str, ThresholdChangeRow] = {}
        self.runs: dict[str, SyncRunRow] = {}
        self.policies: dict[str, RemediationPolicyRow] = {}
        self.remediations: dict[str, RemediationRequestRow] = {}
        self.offboardings: dict[str, OffboardingRow] = {}
        self.customer_status: dict[str, str] = {}      # absent = ACTIVE
        self.disabled_accounts: set[str] = set()       # CloudAccount.disabled
        self.purged_accounts: set[str] = set()         # CloudAccount.connectionPurgedAt is set
        self.audit: list[dict[str, Any]] = []          # AuditLog rows the engine inserted (keyed like the columns)

    # accounts
    def get_account(self, cloud_account_id: str) -> CloudAccount:
        return self.accounts[cloud_account_id]

    def find_active_account_by_aws_id(self, aws_account_id: str) -> CloudAccount | None:
        """CloudTrail events carry only the AWS account id. Customers that are not ACTIVE are not synced (D-43)."""
        for a in self.accounts.values():
            if a.aws_account_id == aws_account_id and self.customer_status.get(a.customer_id, "ACTIVE") == "ACTIVE" \
                    and a.id not in self.disabled_accounts and a.id not in self.purged_accounts:
                return a
        return None

    def list_active_accounts(self) -> list[CloudAccount]:
        return [a for a in self.accounts.values() if self.customer_status.get(a.customer_id, "ACTIVE") == "ACTIVE"
                and a.id not in self.disabled_accounts and a.id not in self.purged_accounts]

    def is_account_active(self, cloud_account_id: str) -> bool:
        """Customer ACTIVE, account not disabled, connection not purged (D-43). Unknown account = not active."""
        a = self.accounts.get(cloud_account_id)
        return a is not None and self.customer_status.get(a.customer_id, "ACTIVE") == "ACTIVE" \
            and a.id not in self.disabled_accounts and a.id not in self.purged_accounts

    def sync_run_started_since(self, cloud_account_id: str, within: timedelta) -> bool:
        return any(r.cloud_account_id == cloud_account_id and r.started_at > now() - within for r in self.runs.values())

    def sync_command_done(self, customer_id: str, cloud_account_id: str, command_id: str) -> bool:
        return any(r.cloud_account_id == cloud_account_id and r.customer_id == customer_id
                   and r.status in ("SUCCEEDED", "PARTIAL") and r.counts.get("commandId") == command_id
                   for r in self.runs.values())

    def update_account_status(self, cloud_account_id: str, statuses: dict[str, str]) -> None:
        self.account_status.setdefault(cloud_account_id, {}).update(statuses)

    def record_account_event(self, customer_id: str, cloud_account_id: str, event_time: datetime | None) -> None:
        """firstEventAt / lastEventAt, same rule as the ingest SQL: time capped at now, last moves only after 60 s."""
        a = self.accounts.get(cloud_account_id)
        if a is None or a.customer_id != customer_id:
            return
        n = now()
        at = min(event_time or n, n)
        first, last = self.event_times.get(cloud_account_id, (None, None))
        if first is None or last is None or last < at - timedelta(seconds=60):
            self.event_times[cloud_account_id] = (first or at, max(last or at, at))

    # resources
    def list_resources(self, cloud_account_id: str) -> list[ResourceRow]:
        return [replace(r) for r in self.resources.values() if r.cloud_account_id == cloud_account_id]

    def get_resource(self, customer_id: str, resource_id: str) -> ResourceRow | None:
        r = self.resources.get(resource_id)
        return replace(r) if r and r.customer_id == customer_id else None

    def upsert_resource(self, row: ResourceRow) -> ResourceRow:
        for r in self.resources.values():
            if (r.cloud_account_id, r.region, r.resource_type, r.resource_key) == (
                    row.cloud_account_id, row.region, row.resource_type, row.resource_key) and r.id != row.id:
                row = replace(row, id=r.id)
        self.resources[row.id] = replace(row)
        return replace(row)

    # thresholds
    def threshold_defaults(self, customer_id: str, resource_type: str, metric_key: str
                           ) -> tuple[LayerValues | None, LayerValues | None]:
        return (self.defaults.get(("CUSTOMER", customer_id, resource_type, metric_key)),
                self.defaults.get(("MSP", None, resource_type, metric_key)))

    def console_values(self, customer_id: str, resource_id: str, metric_key: str) -> LayerValues | None:
        """DB copy of console values: latest APPLIED ThresholdChange per field (recovery source, D-08)."""
        rows = sorted((c for c in self.changes.values()
                       if c.customer_id == customer_id and c.resource_id == resource_id
                       and c.metric_key == metric_key and c.apply_status == "APPLIED" and c.target == "ALARM"),
                      key=lambda c: c.at)
        if not rows:
            return None
        thr: float | None = None
        off = False
        m = n = None
        for c in rows:
            if c.field == "THRESHOLD":
                thr = None if c.new_value is None else float(c.new_value)
            elif c.field == "OFF":
                off = bool(c.new_value)
            elif c.field == "EVAL":
                m, n = (c.new_value or {}).get("m"), (c.new_value or {}).get("n")
        return LayerValues(threshold=thr, off=off, eval_m=m, eval_n=n)

    # managed alarms
    def list_managed_alarms(self, customer_id: str, resource_id: str) -> dict[str, ManagedAlarmRow]:
        return {a.metric_key: replace(a) for a in self.alarms.values()
                if a.customer_id == customer_id and a.resource_id == resource_id}

    def get_managed_alarm(self, customer_id: str, managed_alarm_id: str) -> ManagedAlarmRow | None:
        a = self.alarms.get(managed_alarm_id)
        return replace(a) if a and a.customer_id == customer_id else None

    def upsert_managed_alarm(self, row: ManagedAlarmRow) -> ManagedAlarmRow:
        for a in self.alarms.values():
            if (a.resource_id, a.metric_key) == (row.resource_id, row.metric_key) and a.id != row.id:
                row = replace(row, id=a.id, version=a.version)
        prev = self.alarms.get(row.id)
        row = replace(row, version=(prev.version + 1) if prev else 0)
        self.alarms[row.id] = row
        return replace(row)

    def delete_managed_alarm(self, customer_id: str, resource_id: str, metric_key: str) -> None:
        for k, a in list(self.alarms.items()):
            if (a.customer_id, a.resource_id, a.metric_key) == (customer_id, resource_id, metric_key):
                del self.alarms[k]

    # threshold changes — engine only updates applyStatus/error (contract §7)
    def claim_threshold_change(self, customer_id: str, change_id: str, command_id: str) -> ThresholdChangeRow | None:
        c = self.changes.get(change_id)
        if c is None or c.customer_id != customer_id or c.apply_status != "PENDING":
            return None
        return replace(c)

    def finish_threshold_change(self, customer_id: str, change_id: str, status: str, error: str | None = None) -> None:
        c = self.changes[change_id]
        if c.customer_id == customer_id and c.apply_status == "PENDING":
            c.apply_status, c.error = status, error

    # sync runs
    def start_sync_run(self, customer_id: str, cloud_account_id: str, mode: str, command_id: str | None = None) -> str:
        rid = new_id("run")
        self.runs[rid] = SyncRunRow(rid, customer_id, cloud_account_id, mode, heartbeat_at=now(),
                                    counts={"commandId": command_id} if command_id else {})
        return rid

    def claim_sync_run(self, customer_id: str, cloud_account_id: str, mode: str, stale_after: timedelta,
                       command_id: str | None = None) -> str | None:
        for r in self.runs.values():
            if r.cloud_account_id == cloud_account_id and r.customer_id == customer_id and r.status == "RUNNING" \
                    and (r.heartbeat_at or r.started_at) > now() - stale_after:
                return None
        return self.start_sync_run(customer_id, cloud_account_id, mode, command_id)

    def heartbeat_sync_run(self, customer_id: str, run_id: str) -> None:
        r = self.runs.get(run_id)
        if r is not None and r.customer_id == customer_id:
            r.heartbeat_at = now()

    def finish_sync_run(self, customer_id: str, run_id: str, status: str, counts: dict,
                        error: str | None = None) -> None:
        r = self.runs.get(run_id)
        if r is None or r.customer_id != customer_id:
            return
        r.status, r.counts, r.error, r.finished_at = status, counts, error, now()

    def fail_stale_sync_runs(self, older_than: timedelta) -> int:
        n = 0
        for r in self.runs.values():
            if r.status == "RUNNING" and (r.heartbeat_at or r.started_at) < now() - older_than:
                r.status, r.error, r.finished_at = "FAILED", "stale: no heartbeat (timeout)", now()
                n += 1
        return n

    # remediation
    def get_remediation_policy(self, customer_id: str) -> RemediationPolicyRow:
        return self.policies.get(customer_id, RemediationPolicyRow(customer_id))

    def create_remediation_request(self, row: RemediationRequestRow) -> RemediationRequestRow | None:
        for r in self.remediations.values():
            if (r.customer_id, r.resource_id, r.action) == (row.customer_id, row.resource_id, row.action) \
                    and r.status in _ACTIVE_REMEDIATION:
                return None
        self.remediations[row.id] = replace(row)
        return replace(row)

    def get_remediation_request(self, customer_id: str | None, request_id: str) -> RemediationRequestRow | None:
        r = self.remediations.get(request_id)
        if r is None or (customer_id is not None and r.customer_id != customer_id):
            return None
        return replace(r)

    def transition_remediation(self, customer_id: str, request_id: str, from_status: str, to_status: str,
                               result: dict | None = None) -> bool:
        r = self.remediations.get(request_id)
        if r is None or r.customer_id != customer_id or r.status != from_status:
            return False
        r.status, r.version = to_status, r.version + 1
        if result is not None:
            r.result = result
        if to_status in ("SUCCEEDED", "FAILED"):
            r.executed_at = now()
        return True

    # offboarding (D-43): the engine only writes steps.ALARMS_DELETED of a CustomerOffboarding
    def get_offboarding(self, customer_id: str, offboarding_id: str) -> OffboardingRow | None:
        o = self.offboardings.get(offboarding_id)
        if o is None or o.customer_id != customer_id:
            return None
        return replace(o, customer_status=self.customer_status.get(customer_id, "ACTIVE"), steps=dict(o.steps))

    def customer_account_ids(self, customer_id: str) -> list[str]:
        return sorted(a.id for a in self.accounts.values() if a.customer_id == customer_id)

    def record_offboard_result(self, customer_id: str, offboarding_id: str, cloud_account_id: str,
                               result: dict) -> str:
        o = self.offboardings.get(offboarding_id)
        if o is None or o.customer_id != customer_id:
            raise LookupError(offboarding_id)
        steps, done = merge_offboard_result(o.steps, self.customer_account_ids(customer_id), cloud_account_id, result,
                                            now())
        o.steps = steps
        if done and o.completed_at is None:
            o.completed_at = now()
        return str(steps["ALARMS_DELETED"]["state"])

    # central bus allow list (D-68): the same rules as PgRepository
    def bus_add_state(self, customer_id: str, cloud_account_id: str) -> BusAddState | None:
        a = self.accounts.get(cloud_account_id)
        if a is None or a.customer_id != customer_id:
            return None
        return BusAddState(self.customer_status.get(customer_id, "ACTIVE"), a.id in self.disabled_accounts,
                           a.id in self.purged_accounts, a.bus_allowed_at, a.bus_removed_at)

    def bus_clock(self) -> datetime:
        return now()

    def _bus_audit(self, a: CloudAccount, action: str, after: dict[str, Any]) -> None:
        self.audit.append({"id": new_id("aud"), "at": now(), "customerId": a.customer_id, "actorType": "SYSTEM",
                           "actorId": BUS_AUDIT_ACTOR, "action": action, "targetType": "CloudAccount",
                           "targetId": a.id, "after": after})

    def _bus_account(self, customer_id: str, cloud_account_id: str) -> CloudAccount | None:
        a = self.accounts.get(cloud_account_id)
        return a if a is not None and a.customer_id == customer_id else None

    def record_bus_allowed(self, customer_id: str, cloud_account_id: str, result: str = "added",
                           audit: bool = False) -> bool:
        """`audit=True` (what bus_sync passes) also writes `account.bus_allow_added`; the bare call records the columns only."""
        a = self._bus_account(customer_id, cloud_account_id)
        if a is None:
            return False
        a = replace(a, bus_allowed_at=now(), bus_removed_at=None, bus_last_code=None, bus_last_failed_at=None,
                    bus_fail_audited_at=None)
        self.accounts[a.id] = a
        if audit:
            self._bus_audit(a, "account.bus_allow_added",
                            {"result": result, "reason": "CHECK_CONNECTION", "cloudAccountId": a.id})
        return True

    def record_bus_failed(self, customer_id: str, cloud_account_id: str, code: str, action: str) -> bool:
        a = self._bus_account(customer_id, cloud_account_id)
        if a is None:
            return False
        t = now()
        audit = a.bus_fail_audited_at is None or a.bus_fail_audited_at <= t - BUS_AUDIT_FAIL_WINDOW
        a = replace(a, bus_last_failed_at=t, bus_last_code=code,
                    bus_fail_audited_at=t if audit else a.bus_fail_audited_at)
        self.accounts[a.id] = a
        if audit:
            self._bus_audit(a, "account.bus_allow_failed", {"action": action, "code": code, "cloudAccountId": a.id})
        return True

    def record_bus_removed(self, customer_id: str, cloud_account_id: str, started_at: datetime, reason: str,
                           result: str = "removed") -> bool:
        a = self._bus_account(customer_id, cloud_account_id)
        if a is None or (a.bus_allowed_at is not None and not a.bus_allowed_at < started_at):
            return False
        a = replace(a, bus_removed_at=now(), bus_last_code=None, bus_last_failed_at=None, bus_fail_audited_at=None)
        self.accounts[a.id] = a
        self._bus_audit(a, "account.bus_allow_removed", {"result": result, "reason": reason, "cloudAccountId": a.id})
        return True

    def list_bus_remove_targets(self, limit: int = BUS_SWEEP_LIMIT) -> list[tuple[CloudAccount, str]]:
        """(disabled OR purged) AND not removed yet; a TERMINATED customer's account that is not disabled is left out (D-68)."""
        out: list[CloudAccount] = []
        for a in self.accounts.values():
            disabled, purged = a.id in self.disabled_accounts, a.id in self.purged_accounts
            if not (disabled or purged) or a.bus_removed_at is not None:
                continue
            if self.customer_status.get(a.customer_id, "ACTIVE") == "TERMINATED" and not disabled:
                continue
            out.append(a)
        out.sort(key=lambda a: (a.bus_last_failed_at is not None, a.bus_last_failed_at or datetime.min.replace(tzinfo=UTC), a.id))
        return [(a, "PURGED" if a.id in self.purged_accounts else "DISABLED") for a in out[:limit]]

    # step 5 (D-68): the sweep recomputes BUS_ALLOWLIST_REMOVED of the open offboardings of terminated customers
    def list_open_offboardings(self) -> list[tuple[str, str]]:
        """[(customerId, offboardingId)] of TERMINATED customers whose offboarding has no completedAt, no limit."""
        rows = [(o.customer_id, o.id) for o in self.offboardings.values()
                if o.completed_at is None and self.customer_status.get(o.customer_id, "ACTIVE") == "TERMINATED"]
        return sorted(rows)

    def recompute_bus_removed(self, customer_id: str, offboarding_id: str) -> bool:
        o = self.offboardings.get(offboarding_id)
        if o is None or o.customer_id != customer_id:
            return False
        accounts = [(a.id, a.bus_removed_at, a.bus_last_failed_at)
                    for a in sorted(self.accounts.values(), key=lambda a: a.id) if a.customer_id == customer_id]
        res = merge_bus_removed(o.steps, accounts, now())
        if res is None:
            return False
        o.steps, done = res
        if done and o.completed_at is None:
            o.completed_at = now()
        return True
