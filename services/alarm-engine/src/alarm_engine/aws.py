"""AWS ports: cross-account sessions (D-07) and the CloudWatch read/write adapter.

Rules:
- Every customer-account call goes through a session from `SessionFactory.client(...)` — there is **no** default
  `boto3.client` in this package (known-bugs 4-2). Tests use botocore Stubber / moto; nothing calls real AWS.
- AssumeRole always passes the account's ExternalId (D-07). A role that is missing or disabled raises
  `CapabilityDisabled` before any call.
- Alarm clients are created per *alarm* region (global types → us-east-1, others → resource region; 4-3, 4-4).
- Create is one PutMetricAlarm with Tags (ManagedBy=AlarmOps); ManagedBy is never sent to tag/untag (D-43).
- After PutMetricAlarm the ARN is read back with the same client and must contain the customer account id; tagging
  failures raise (4-5, 1a1080b).
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, Protocol

from alarm_engine import naming
from alarm_engine.desired import DesiredAlarm
from alarm_engine.retry import AwsStateUnknown, guarded_call, safe_error
from alarm_engine.sync import ActualAlarm, Command

logger = logging.getLogger(__name__)

Role = Literal["reader", "alarmWriter", "tagWriter", "remediator"]
CONSOLE_TAG_PREFIX = "AlarmOps:Console:"


class CapabilityDisabled(Exception):
    def __init__(self, role: str):
        super().__init__(f"CAPABILITY_DISABLED: {role}")
        self.role = role


class TaggingFailed(Exception):
    pass


class NotOwned(Exception):
    """An alarm with this name exists but does not carry ManagedBy=AlarmOps (customer's own alarm, a legacy
    `AlarmManager` alarm, ...). The AlarmWriter IAM policy cannot tell it apart on create, so the engine checks first
    and never touches it (D-43). The sync records it as a name collision."""

    def __init__(self, name: str, managed_by: str | None):
        super().__init__(f"NAME_COLLISION: alarm {name!r} exists and is not managed by AlarmOps (ManagedBy={managed_by!r})")
        self.alarm_name = name
        self.managed_by = managed_by


class AlarmLimitExceeded(Exception):
    """Creating this alarm would exceed the per-region alarm quota (AWS default 5,000 metric alarms). Nothing is
    created; the sync records the error."""

    def __init__(self, region: str, count: int, limit: int):
        super().__init__(f"ALARM_LIMIT_EXCEEDED: {region} has {count} alarms, limit {limit}")
        self.region, self.count, self.limit = region, count, limit


DEFAULT_ALARM_LIMIT = 5000
MAX_LIST_PAGES = 1000


class ForbiddenTagKey(Exception):
    """Programming error: TagResource/UntagResource must never name ManagedBy (IAM Deny, D-43)."""


class ForbiddenAlarmName(Exception):
    """Programming error: the customer AlarmWriter may only CREATE alarms named `[...` (D-63, IAM `alarm:[*`)."""


CREATE_NAME_PREFIX = "["

PROTECTED_TAG_KEYS = frozenset({"ManagedBy"})


def assert_no_protected_tag_keys(keys: list[str]) -> None:
    bad = sorted(set(keys) & PROTECTED_TAG_KEYS)
    if bad:
        raise ForbiddenTagKey(f"tag_resource/untag_resource must not name {bad}")


@dataclass(frozen=True)
class CloudAccount:
    id: str
    customer_id: str
    aws_account_id: str
    external_id: str
    reader_role_arn: str
    regions: tuple[str, ...] = ("ap-northeast-2",)
    alarm_writer_role_arn: str | None = None
    alarm_writer_enabled: bool = False
    tag_writer_role_arn: str | None = None
    tag_writer_enabled: bool = False
    remediator_role_arn: str | None = None
    remediator_enabled: bool = False
    # D-68: central bus allow-list state (written only by the engine, bus_sync). Allowed = allowed_at set and removed_at None.
    bus_allowed_at: datetime | None = None
    bus_removed_at: datetime | None = None
    bus_last_failed_at: datetime | None = None
    bus_last_code: str | None = None
    bus_fail_audited_at: datetime | None = None

    def role_arn(self, role: Role) -> str:
        arn, enabled = {
            "reader": (self.reader_role_arn, True),
            "alarmWriter": (self.alarm_writer_role_arn, self.alarm_writer_enabled),
            "tagWriter": (self.tag_writer_role_arn, self.tag_writer_enabled),
            "remediator": (self.remediator_role_arn, self.remediator_enabled),
        }[role]
        if not arn or not enabled:
            raise CapabilityDisabled(role)
        return arn


def assert_arn_in_account(arn: str | None, account: CloudAccount, region: str | None) -> None:
    """Before any write on a resource ARN: ARN account must be the customer account and region must match
    (empty ARN region is accepted only for global resources handled in us-east-1)."""
    parts = (arn or "").split(":")
    if len(parts) < 6 or parts[0] != "arn":
        raise PermissionError(f"malformed ARN {arn!r}")
    if parts[4] != account.aws_account_id:
        raise PermissionError(f"ARN {arn!r} is not in customer account {account.aws_account_id}")
    if region is not None and parts[3] != region and not (parts[3] == "" and region == "us-east-1"):
        raise PermissionError(f"ARN {arn!r} region does not match {region}")


class SessionFactory(Protocol):
    def client(self, account: CloudAccount, role: Role, service: str, region: str) -> Any: ...


class StsSessionFactory:
    """Central role → customer role via STS AssumeRole with ExternalId. `sts_client` is injected (Stubber in tests)."""

    def __init__(self, sts_client: Any, client_ctor: Callable[..., Any] | None = None, session_name: str = "alarmops-engine"):
        self._sts = sts_client
        self._ctor = client_ctor
        self._name = session_name

    def credentials(self, account: CloudAccount, role: Role) -> dict[str, str]:
        arn = account.role_arn(role)
        if not account.external_id:          # D-07: never AssumeRole without ExternalId
            raise CapabilityDisabled(role)
        resp = self._sts.assume_role(RoleArn=arn, RoleSessionName=self._name,
                                     ExternalId=account.external_id, DurationSeconds=900)
        c = resp["Credentials"]
        return {"aws_access_key_id": c["AccessKeyId"], "aws_secret_access_key": c["SecretAccessKey"],
                "aws_session_token": c["SessionToken"]}

    def client(self, account: CloudAccount, role: Role, service: str, region: str) -> Any:
        creds = self.credentials(account, role)
        if self._ctor is None:  # pragma: no cover - production wiring only
            import boto3
            from botocore.config import Config

            # One retry layer only (ours, retry.call): botocore's own retries would multiply the attempt count.
            return boto3.client(service, region_name=region, config=Config(retries={"total_max_attempts": 1}),
                                **creds)  # type: ignore[call-overload]
        return self._ctor(service, region_name=region, **creds)


def _paginate(cw: Any, method: str, key: str, **kw: Any) -> list[dict]:
    """Every item across all NextToken pages. Each page call is retried on throttling; throttling that persists or
    AccessDenied raises `AwsStateUnknown` — a partial or failed list is never returned as if complete (4-7, 4-9, 9-1)."""
    out: list[dict] = []
    token = None
    seen: set[str] = set()
    for _ in range(MAX_LIST_PAGES):
        resp = guarded_call(getattr(cw, method), **kw, **({"NextToken": token} if token else {}))
        out.extend(resp.get(key, []))
        token = resp.get("NextToken")
        if not token:
            return out
        if token in seen:
            raise AwsStateUnknown("PaginationLoop", method)
        seen.add(token)
    raise AwsStateUnknown("PaginationLimit", method)


def count_metric_alarms(cw: Any) -> int:
    return len(_paginate(cw, "describe_alarms", "MetricAlarms", AlarmTypes=["MetricAlarm"]))


def list_owned_alarms(cw: Any) -> dict[str, list[ActualAlarm]]:
    """All metric alarms in this client's account/region that we own, grouped by metadata resourceId.

    Only alarms whose description parses are tag-checked (one ListTagsForResource each); the ManagedBy tag decides.
    Raises `AwsStateUnknown` if any call is throttled past the retry budget or denied: callers must not delete then.
    """
    out: dict[str, list[ActualAlarm]] = {}
    for raw in _paginate(cw, "describe_alarms", "MetricAlarms", AlarmTypes=["MetricAlarm"]):
        md = naming.parse_metadata(raw.get("AlarmDescription"))
        if md is None:
            continue
        resp = guarded_call(cw.list_tags_for_resource, ResourceARN=raw["AlarmArn"])
        tags = {t["Key"]: t["Value"] for t in resp.get("Tags", [])}
        if tags.get("ManagedBy") != naming.MANAGED_BY:
            continue
        out.setdefault(md.resource_id, []).append(ActualAlarm(raw=raw, tags=tags))
    return out


def console_tags(values: Mapping[str, str | None]) -> list[dict[str, str]]:
    """Console per-resource values stored on our alarm (D-08). Format decision is Q-DM-12; tags chosen here."""
    return [{"Key": CONSOLE_TAG_PREFIX + k, "Value": str(v)} for k, v in values.items() if v is not None]


def read_console_tags(tags: dict[str, str]) -> dict[str, str]:
    return {k[len(CONSOLE_TAG_PREFIX):]: v for k, v in tags.items() if k.startswith(CONSOLE_TAG_PREFIX)}


class AlarmWriter:
    """Applies sync commands with an AlarmWriter-role client for one account+region."""

    def __init__(self, cw: Any, account_id: str, actions: list[str] | None = None, *, region: str = "",
                 alarm_limit: int = DEFAULT_ALARM_LIMIT, alarm_count: dict[str, int] | None = None):
        self.cw = cw
        self.account_id = account_id
        self.actions = actions or []
        self.region = region
        self.alarm_limit = alarm_limit
        # Shared mutable cell {"n": count}; the engine passes one per (account, region) for a whole sync pass.
        self._count = alarm_count if alarm_count is not None else {}

    def _check_limit(self) -> None:
        """Before a CREATE: current alarm count + 1 must not exceed the region limit. Unknown count → AwsStateUnknown
        (the create is skipped, nothing is guessed)."""
        if "n" not in self._count:
            self._count["n"] = count_metric_alarms(self.cw)
        if self._count["n"] + 1 > self.alarm_limit:
            logger.error("alarm limit: region %s has %d, limit %d; not creating", self.region, self._count["n"], self.alarm_limit)
            raise AlarmLimitExceeded(self.region, self._count["n"], self.alarm_limit)

    def _arn(self, name: str) -> str:
        rows = guarded_call(self.cw.describe_alarms, AlarmNames=[name]).get("MetricAlarms", [])
        arn = rows[0]["AlarmArn"] if rows else ""
        if f":{self.account_id}:alarm:" not in arn:
            raise TaggingFailed("alarm ARN is not in the customer account")
        return str(arn)

    def _existing(self, name: str) -> tuple[str, dict[str, str]] | None:
        """(ARN, tags) of an alarm with exactly this name, or None. ARN must be in the customer account."""
        resp = guarded_call(self.cw.describe_alarms, AlarmNames=[name], AlarmTypes=["MetricAlarm", "CompositeAlarm"])
        rows = [r for r in list(resp.get("MetricAlarms", [])) + list(resp.get("CompositeAlarms", []))
                if r.get("AlarmName") == name]
        if not rows:
            return None
        arn = str(rows[0].get("AlarmArn", ""))
        if f":{self.account_id}:alarm:" not in arn:
            raise TaggingFailed("alarm ARN is not in the customer account")
        tags = {t["Key"]: t["Value"] for t in guarded_call(self.cw.list_tags_for_resource, ResourceARN=arn).get("Tags", [])}
        return arn, tags

    def _tag(self, arn: str, tags: list[dict[str, str]]) -> None:
        assert_no_protected_tag_keys([t["Key"] for t in tags])
        try:
            guarded_call(self.cw.tag_resource, ResourceARN=arn, Tags=tags)
        except AwsStateUnknown:
            raise
        except Exception as e:  # noqa: BLE001 — surfaced, never swallowed (4-5); type and code only
            raise TaggingFailed(f"TagResource failed: {safe_error(e)}") from None

    def untag(self, arn: str, keys: list[str]) -> None:
        assert_no_protected_tag_keys(keys)
        guarded_call(self.cw.untag_resource, ResourceARN=arn, TagKeys=keys)

    def put(self, d: DesiredAlarm, *, name: str, severity: str, extra_tags: list[dict[str, str]] | None = None) -> str:
        """Create or update (D-43). Create = one PutMetricAlarm with Tags (ManagedBy=AlarmOps is only allowed there).
        Update = PutMetricAlarm without Tags + TagResource without ManagedBy. A same-name alarm that is not ours
        raises `NotOwned` before any write."""
        params = d.put_params(self.actions)
        params["AlarmName"] = name
        md = naming.parse_metadata(d.description)
        assert md is not None
        params["AlarmDescription"] = naming.build_description(md.resource_type, md.resource_id, md.metric_key,
                                                              severity, md.resource_name or "")
        extra = list(extra_tags or [])
        existing = self._existing(name)
        if existing is None:
            # D-63: creation is allowed by IAM only for `alarm:[*`. Fail here, not with AccessDenied in a real account.
            # Create path only: updates are authorised by ResourceTag/ManagedBy (ChangeOwnAlarms), not by name, so a
            # managed alarm with a legacy name must stay updatable.
            if not name.startswith(CREATE_NAME_PREFIX):
                raise ForbiddenAlarmName(f"refusing to create alarm {name!r}: D-63 allows creation only for names "
                                         f"starting with {CREATE_NAME_PREFIX!r}")
            tags = [{"Key": "ManagedBy", "Value": naming.MANAGED_BY}, {"Key": "Severity", "Value": severity}] + extra
            self._check_limit()
            guarded_call(self.cw.put_metric_alarm, **params, Tags=tags)
            self._count["n"] = self._count.get("n", 0) + 1
            return self._arn(name)
        arn, current = existing
        if current.get("ManagedBy") != naming.MANAGED_BY:
            raise NotOwned(name, current.get("ManagedBy"))
        guarded_call(self.cw.put_metric_alarm, **params)
        self._tag(arn, [{"Key": "Severity", "Value": severity}] + extra)
        return arn

    def apply(self, cmd: Command, extra_tags: list[dict[str, str]] | None = None) -> str | None:
        if cmd.op == "DELETE":
            assert cmd.actual is not None
            if not naming.is_ours(cmd.actual.raw, cmd.actual.tags):   # last guard (4-6)
                raise PermissionError(f"refusing to delete non-owned alarm {cmd.name}")
            guarded_call(self.cw.delete_alarms, AlarmNames=[cmd.name])
            if "n" in self._count:
                self._count["n"] = max(0, self._count["n"] - 1)
            return None
        assert cmd.desired is not None and cmd.severity is not None
        return self.put(cmd.desired, name=cmd.name, severity=cmd.severity, extra_tags=extra_tags)

    def set_severity(self, actual: ActualAlarm, severity: str) -> None:
        """SET_SEVERITY: tag and description together (alarm-sync §3-2), in place."""
        raw = dict(actual.raw)
        md = naming.parse_metadata(raw.get("AlarmDescription"))
        if md is None or not naming.is_ours(raw, actual.tags):
            raise PermissionError("not our alarm")
        keep: dict[str, Any] = {k: raw[k] for k in ("AlarmName", "Namespace", "MetricName", "Dimensions", "Statistic", "Period",
                                     "EvaluationPeriods", "Threshold", "ComparisonOperator", "TreatMissingData",
                                     "DatapointsToAlarm", "AlarmActions", "OKActions", "ActionsEnabled") if k in raw}
        keep["AlarmDescription"] = naming.build_description(md.resource_type, md.resource_id, md.metric_key, severity,
                                                            md.resource_name or "")
        guarded_call(self.cw.put_metric_alarm, **keep)
        self._tag(actual.arn, [{"Key": "Severity", "Value": severity}])
