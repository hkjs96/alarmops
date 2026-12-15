"""Shared helpers of the bus allow list tests (D-68, #327). Not a test module (no test_ prefix).

Contract of the dedicated function that these tests fix (issue #327 comment "#327 <-> #328 function contract" and the
acceptance criteria). Expected values come from that contract, never from what an implementation prints.

  Where it lives   Resources of infra/aws/central-bootstrap.yaml: an AWS::Lambda::Function with FunctionName
                   ${ResourcePrefix}-bus-allowlist, Handler index.handler, Python runtime, Code.ZipFile (a plain string).
  Environment      BUS_NAME, PARTITION, CENTRAL_ACCOUNT_ID (required, else error CONFIG); DENY_ACCOUNT_IDS (comma list, may be
                   empty). Read inside the handler: importing the code with none of them set must not raise.
  AWS clients      boto3.client('sts') and boto3.client('events') only.
  Request          {"schemaVersion":1,"action":"add"|"remove","accountId":"<12 digits>","cloudAccountId":"<id>",
                    "reason":"CHECK_CONNECTION"|"DISABLED"|"TERMINATED"|"PURGED","externalId":"<add only>"}
  Response         {"ok":bool,"result":"added"|"already"|"removed"|"absent"|"refused"|"error","code":"<short code>"}
  Policy shape     One statement per account, Sid acct-<12 digits>, written with events:PutPermission(EventBusName, Policy)
                   (the whole policy, other statements unchanged). The fixture infra/test/fixtures/bus_statement_acct.json is the
                   canonical statement (derived from the retired central-bus.yaml EventBusPolicy: only aws.* sources and the two
                   detail types, principal = the account root ARN of the partition).
  Log              one JSON line per invocation, event name one of bus.allow_added, bus.allow_removed, bus.allow_refused.
"""

from __future__ import annotations

import contextlib
import copy
import io
import json
import logging
import os
import sys
import types
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import test_central_bootstrap as tcb  # noqa: E402  (module only; its TestCase classes are not imported into this namespace)

FIXTURE = json.loads((HERE / "fixtures" / "bus_statement_acct.json").read_text(encoding="utf-8"))

CENTRAL_ACCOUNT = "999988887777"
CUSTOMER = "111122223333"
OTHER = "222233334444"
BUS_NAME = "alarmops-central"
EXTERNAL_ID = "ext-ABCDEFGH-1234567890"
LEGACY_SID = "AllowListedCustomerAccounts"
DENY_IDS = "555566667777,444455556666"
LOG_KEYS = {"bus.allow_added", "bus.allow_removed", "bus.allow_refused"}


def bus_arn(partition: str = "aws") -> str:
    # built with join so that this file also stays free of literal ARN prefixes
    return ":".join(["arn", partition, "events", "ap-northeast-2", CENTRAL_ACCOUNT, "event-bus/" + BUS_NAME])


def function_resource() -> dict:
    found = [r for r in tcb.RES.values()
             if r["Type"] == "AWS::Lambda::Function"
             and r["Properties"].get("FunctionName") == {"Fn::Sub": "${ResourcePrefix}-bus-allowlist"}]
    assert len(found) == 1, "central-bootstrap.yaml must hold exactly one AWS::Lambda::Function ${ResourcePrefix}-bus-allowlist"
    return found[0]


def zipfile_code() -> str:
    code = function_resource()["Properties"]["Code"]["ZipFile"]
    assert isinstance(code, str), "Code.ZipFile must be a plain string (no Fn::Sub: Python braces)"
    return code


def valid_add(**over) -> dict:
    ev = {"schemaVersion": 1, "action": "add", "accountId": CUSTOMER, "cloudAccountId": "ca-0001",
          "reason": "CHECK_CONNECTION", "externalId": EXTERNAL_ID}
    ev.update(over)
    return ev


def valid_remove(**over) -> dict:
    ev = {"schemaVersion": 1, "action": "remove", "accountId": CUSTOMER, "cloudAccountId": "ca-0001", "reason": "DISABLED"}
    ev.update(over)
    return ev


def canonical(account: str = CUSTOMER, partition: str = "aws") -> dict:
    """The expected statement, derived from the fixture by changing only the account and the partition."""
    st = copy.deepcopy(FIXTURE)
    st["Sid"] = "acct-" + account
    st["Principal"] = {"AWS": ":".join(["arn", partition, "iam", "", account, "root"])}
    st["Resource"] = bus_arn(partition)
    return st


def stmt_other(account: str = OTHER) -> dict:
    return canonical(account)


def legacy_statement(*principals: str) -> dict:
    return {"Sid": LEGACY_SID, "Effect": "Allow", "Principal": {"AWS": list(principals)}, "Action": "events:PutEvents",
            "Resource": bus_arn(),
            "Condition": copy.deepcopy(FIXTURE["Condition"])}


def policy_of(*statements: dict) -> dict:
    return {"Version": "2012-10-17", "Statement": list(statements)}


class FakeClientError(Exception):
    def __init__(self, message: str = "boom", code: str = "AccessDenied"):
        super().__init__(message)
        self.response = {"Error": {"Code": code, "Message": message}}


class FakeAws:
    """In-memory sts and events clients with the real argument names. Records every call in order."""

    def __init__(self, policy: dict | None = None, partition: str = "aws"):
        self.partition = partition
        self.policy: dict | None = copy.deepcopy(policy)
        self.calls: list[tuple[str, str, dict]] = []
        self.fail: dict[str, Exception] = {}          # operation -> exception raised on every call
        self.fail_describe_on: dict[int, Exception] = {}  # 1-based describe call number -> exception
        self.assume_account: str | None = None        # account returned in AssumedRoleUser (None = the one in RoleArn)
        self.after_put = None                         # callable(fake) run after a successful PutPermission
        self.describes = 0
        self.sts = _Sts(self)
        self.events = _Events(self)

    def client(self, name, *a, **kw):
        if name == "sts":
            return self.sts
        if name == "events":
            return self.events
        raise AssertionError(f"the function may only use sts and events, asked for {name!r}")

    def ops(self, service: str | None = None) -> list[str]:
        return [op for s, op, _ in self.calls if service in (None, s)]

    def writes(self) -> list[str]:
        return [op for s, op, _ in self.calls if s == "events" and op in ("put_permission", "remove_permission")]

    def statements(self) -> list[dict]:
        return list((self.policy or {}).get("Statement", []))


class _Sts:
    ALLOWED = {"RoleArn", "RoleSessionName", "ExternalId", "DurationSeconds"}

    def __init__(self, fake):
        self.f = fake

    def assume_role(self, **kw):
        self.f.calls.append(("sts", "assume_role", copy.deepcopy(kw)))
        extra = set(kw) - self.ALLOWED
        assert not extra, f"unexpected AssumeRole arguments {extra}"
        for need in ("RoleArn", "RoleSessionName", "ExternalId"):
            assert need in kw, f"AssumeRole needs {need}"
        if "assume_role" in self.f.fail:
            raise self.f.fail["assume_role"]
        parts = kw["RoleArn"].split(":")
        account = self.f.assume_account or parts[4]
        name = kw["RoleArn"].split("/")[-1]
        sess = kw["RoleSessionName"]
        return {
            "Credentials": {"AccessKeyId": "AKIAFAKE", "SecretAccessKey": "fake", "SessionToken": "fake"},
            "AssumedRoleUser": {
                "AssumedRoleId": f"AROAFAKE:{sess}",
                "Arn": ":".join(["arn", parts[1], "sts", "", account, f"assumed-role/{name}/{sess}"]),
            },
        }


class _Events:
    def __init__(self, fake):
        self.f = fake

    def describe_event_bus(self, **kw):
        self.f.calls.append(("events", "describe_event_bus", copy.deepcopy(kw)))
        assert set(kw) <= {"Name"}, f"unexpected DescribeEventBus arguments {set(kw)}"
        self.f.describes += 1
        if self.f.describes in self.f.fail_describe_on:
            raise self.f.fail_describe_on[self.f.describes]
        if "describe_event_bus" in self.f.fail:
            raise self.f.fail["describe_event_bus"]
        out = {"Name": BUS_NAME, "Arn": bus_arn(self.f.partition)}
        if self.f.policy is not None and self.f.policy.get("Statement"):
            out["Policy"] = json.dumps(self.f.policy)
        return out

    def put_permission(self, **kw):
        self.f.calls.append(("events", "put_permission", copy.deepcopy(kw)))
        assert set(kw) == {"EventBusName", "Policy"}, "write the whole policy: PutPermission(EventBusName, Policy) only"
        assert isinstance(kw["Policy"], str), "Policy must be a JSON string"
        if "put_permission" in self.f.fail or "write" in self.f.fail:
            raise self.f.fail.get("put_permission") or self.f.fail["write"]
        self.f.policy = json.loads(kw["Policy"])
        if self.f.after_put:
            self.f.after_put(self.f)
        return {}

    def remove_permission(self, **kw):
        self.f.calls.append(("events", "remove_permission", copy.deepcopy(kw)))
        assert set(kw) <= {"EventBusName", "StatementId", "RemoveAllPermissions"}, f"unexpected arguments {set(kw)}"
        if "remove_permission" in self.f.fail or "write" in self.f.fail:
            raise self.f.fail.get("remove_permission") or self.f.fail["write"]
        if kw.get("RemoveAllPermissions"):
            self.f.policy = None
        else:
            sts = [s for s in self.f.statements() if s.get("Sid") != kw["StatementId"]]
            self.f.policy = {**(self.f.policy or {}), "Statement": sts} if sts else None
        return {}


def default_env(**over) -> dict:
    env = {"BUS_NAME": BUS_NAME, "PARTITION": "aws", "CENTRAL_ACCOUNT_ID": CENTRAL_ACCOUNT, "DENY_ACCOUNT_IDS": DENY_IDS}
    env.update(over)
    return env


class Run:
    """Loads the ZipFile code into a fresh module with fake boto3/botocore, calls the handler, captures every log line."""

    def __init__(self, fake: FakeAws, env: dict | None = None, drop_env: tuple = ()):
        self.fake = fake
        env = default_env(**(env or {}))
        for k in drop_env:
            env.pop(k, None)
        self.env = env
        self.drop = drop_env

    def _modules(self):
        boto3 = types.ModuleType("boto3")
        boto3.client = self.fake.client
        boto3.resource = lambda *a, **k: (_ for _ in ()).throw(AssertionError("boto3.resource is not allowed"))
        botocore = types.ModuleType("botocore")
        exc = types.ModuleType("botocore.exceptions")
        exc.ClientError = FakeClientError
        exc.BotoCoreError = type("BotoCoreError", (Exception,), {})
        botocore.exceptions = exc
        return {"boto3": boto3, "botocore": botocore, "botocore.exceptions": exc}

    def invoke(self, event, context=None):
        """Returns (response, log_lines). The handler must not raise."""
        context = context or SimpleNamespace(aws_request_id="11111111-2222-3333-4444-555555555555",
                                             function_name="alarmops-bus-allowlist",
                                             invoked_function_arn="", memory_limit_in_mb=128,
                                             get_remaining_time_in_millis=lambda: 30000)
        base = {k: v for k, v in os.environ.items() if k not in default_env() and k != "AWS_REGION"}
        base["AWS_REGION"] = "ap-northeast-2"
        records: list[str] = []

        class H(logging.Handler):
            def emit(self, record):
                records.append(record.getMessage())

        handler = H(level=logging.DEBUG)
        root = logging.getLogger()
        old_level = root.level
        root.addHandler(handler)
        root.setLevel(logging.DEBUG)
        out, err = io.StringIO(), io.StringIO()
        try:
            with mock.patch.dict(os.environ, {**base, **self.env}, clear=True), \
                    mock.patch.dict(sys.modules, self._modules()), \
                    contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                mod = types.ModuleType("bus_allowlist_fn")
                exec(compile(zipfile_code(), "<ZipFile>", "exec"), mod.__dict__)
                resp = mod.handler(event, context)
        finally:
            root.removeHandler(handler)
            root.setLevel(old_level)
        lines = [l for l in (out.getvalue() + err.getvalue()).splitlines() if l.strip()] + records
        return resp, lines


def log_event_names(line: str) -> list[str]:
    """Every bus.* name in one JSON log line, as a key or as a value of the top-level object."""
    obj = json.loads(line)
    names = [k for k in obj if isinstance(k, str) and k.startswith("bus.")]
    names += [v for v in obj.values() if isinstance(v, str) and v.startswith("bus.")]
    return names
