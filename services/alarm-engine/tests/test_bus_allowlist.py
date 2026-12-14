"""D-68 / #328: the call to the central bus allow-list function (`alarm_engine.bus_allowlist`). Nothing real is called.

The contract is the hub's #327 <-> #328 comment (12/14). Expected values come from it, not from the module:
  request  {"schemaVersion":1, "action":"add"|"remove", "accountId":"<12 digits>", "cloudAccountId":"<id>",
            "reason":"CHECK_CONNECTION"|"DISABLED"|"TERMINATED"|"PURGED", "externalId":"<add only>"}
  response {"ok":bool, "result":"added"|"already"|"removed"|"absent"|"refused"|"error", "code":"<short code>"}
The names this test fixes for the module (the implementation follows them):
  build_request(action=, account_id=, cloud_account_id=, reason=, external_id=None) -> dict
  get_client() -> boto3 Lambda client (Config: connect 2 s, read 8 s, total_max_attempts 1)
  invoke(function_name=, request=, client=None) -> BusResult(ok: bool, result: str | None, code: str | None)
  BUS_CALL_BUDGET_MS (int, the time one call may take)
"""

from __future__ import annotations

import io
import json
import logging
import re

import pytest
from botocore.exceptions import ClientError, ConnectTimeoutError, ReadTimeoutError

from alarm_engine import bus_allowlist as bus

FN = "alarmops-bus-allowlist"
SECRET = "ext-SECRET-9f3a"
CODE_RE = re.compile(r"^[A-Z][A-Z_]{0,39}$")


class FakeLambda:
    """boto3 Lambda client stand-in: `reply` is the Payload (dict -> JSON, bytes as is) or an exception to raise."""

    def __init__(self, reply=None, function_error=None, raises=None):
        self.reply, self.function_error, self.raises = reply, function_error, raises
        self.calls: list[dict] = []

    def invoke(self, **kw):
        self.calls.append(kw)
        if self.raises is not None:
            raise self.raises
        body = self.reply if isinstance(self.reply, bytes) else json.dumps(self.reply).encode()
        out = {"StatusCode": 200, "Payload": io.BytesIO(body)}
        if self.function_error:
            out["FunctionError"] = self.function_error
        return out


def add_request():
    return bus.build_request(action="add", account_id="111122223333", cloud_account_id="acc_1",
                             reason="CHECK_CONNECTION", external_id=SECRET)


def run(client, request=None):
    return bus.invoke(function_name=FN, request=request or add_request(), client=client)


# ------------------------------------------------------------------------------------------------ request
def test_add_request_is_schema_version_1_and_carries_the_external_id():
    assert add_request() == {"schemaVersion": 1, "action": "add", "accountId": "111122223333", "cloudAccountId": "acc_1",
                             "reason": "CHECK_CONNECTION", "externalId": SECRET}


@pytest.mark.parametrize("reason", ["DISABLED", "TERMINATED", "PURGED"])
def test_remove_request_never_carries_the_external_id_even_when_one_is_given(reason):
    req = bus.build_request(action="remove", account_id="111122223333", cloud_account_id="acc_1", reason=reason,
                            external_id=SECRET)
    assert req == {"schemaVersion": 1, "action": "remove", "accountId": "111122223333", "cloudAccountId": "acc_1",
                   "reason": reason}
    assert "externalId" not in req and SECRET not in json.dumps(req)


def test_invoke_is_a_synchronous_call_of_the_named_function_with_the_request_as_json():
    fake = FakeLambda({"ok": True, "result": "added"})
    run(fake)
    assert len(fake.calls) == 1
    call = fake.calls[0]
    assert call["FunctionName"] == FN and call["InvocationType"] == "RequestResponse"
    payload = call["Payload"]
    assert json.loads(payload if isinstance(payload, (str, bytes)) else payload.read()) == add_request()


# ------------------------------------------------------------------------------------------------ responses
@pytest.mark.parametrize("result", ["added", "already", "removed", "absent"])
def test_ok_true_with_a_known_result_is_a_success(result):
    r = run(FakeLambda({"ok": True, "result": result}))
    assert (r.ok, r.result) == (True, result)


def test_a_function_error_is_FUNCTION_ERROR_and_its_payload_is_not_read():
    r = run(FakeLambda({"errorMessage": f"boom {SECRET}", "errorType": "RuntimeError"}, function_error="Unhandled"))
    assert r.ok is False and r.code == "FUNCTION_ERROR"
    assert SECRET not in repr(r)


@pytest.mark.parametrize("result", ["refused", "error"])
def test_a_refusal_keeps_the_function_code_when_it_matches_the_pattern(result):
    r = run(FakeLambda({"ok": False, "result": result, "code": "ASSUME_ROLE_FAILED"}))
    assert (r.ok, r.code) == (False, "ASSUME_ROLE_FAILED")


@pytest.mark.parametrize("code", ["denied", "1ABC", "A" * 41, "WITH SPACE", "", None, 7, "ABC\n", f"X_{SECRET}"])
def test_a_function_code_outside_the_pattern_is_BAD_RESPONSE(code):
    r = run(FakeLambda({"ok": False, "result": "refused", "code": code}))
    assert r.ok is False and r.code == "BAD_RESPONSE"


def test_the_longest_allowed_code_is_kept():
    code = "A" + "_" * 39
    assert CODE_RE.match(code)
    assert run(FakeLambda({"ok": False, "result": "error", "code": code})).code == code


@pytest.mark.parametrize("reply", [
    b"not json", b"", b"[]", b"null", b'"added"', {"result": "added"}, {"ok": "yes", "result": "added"},
    {"ok": True}, {"ok": True, "result": "unknown"}, {"ok": True, "result": "refused", "code": "X"},
    {"ok": False, "result": "added", "code": "X"},
])
def test_anything_else_is_BAD_RESPONSE(reply):
    r = run(FakeLambda(reply))
    assert r.ok is False and r.code == "BAD_RESPONSE"


def test_timeouts_are_INVOKE_TIMEOUT():
    assert run(FakeLambda(raises=ReadTimeoutError(endpoint_url="https://lambda.example"))).code == "INVOKE_TIMEOUT"
    assert run(FakeLambda(raises=ConnectTimeoutError(endpoint_url="https://lambda.example"))).code == "INVOKE_TIMEOUT"


@pytest.mark.parametrize("exc", [
    ClientError({"Error": {"Code": "AccessDeniedException", "Message": f"no {SECRET}"}}, "Invoke"),
    RuntimeError(f"connection string with {SECRET}"), OSError("reset"),
])
def test_any_other_exception_is_INVOKE_FAILED_and_never_escapes(exc):
    r = run(FakeLambda(raises=exc))
    assert r.ok is False and r.code == "INVOKE_FAILED"
    assert SECRET not in repr(r)


def test_every_failure_code_the_module_makes_matches_the_pattern():
    replies = [FakeLambda(function_error="Unhandled", reply={}), FakeLambda(b"x"), FakeLambda(raises=RuntimeError("x")),
               FakeLambda(raises=ReadTimeoutError(endpoint_url="https://lambda.example")),
               FakeLambda({"ok": False, "result": "refused", "code": "DENIED_ACCOUNT"})]
    for fake in replies:
        assert CODE_RE.match(run(fake).code or ""), fake


def test_the_module_logs_neither_the_external_id_nor_the_exception_text(caplog):
    caplog.set_level(logging.DEBUG)
    for fake in (FakeLambda(raises=RuntimeError(f"secret {SECRET}")), FakeLambda(b"garbage " + SECRET.encode()),
                 FakeLambda({"errorMessage": SECRET}, function_error="Unhandled"),
                 FakeLambda({"ok": True, "result": "added"})):
        run(fake)
    assert SECRET not in caplog.text
    assert "secret ext" not in caplog.text


# ------------------------------------------------------------------------------------------------ client
def test_the_boto3_client_has_short_timeouts_and_a_single_attempt(monkeypatch):
    import boto3
    seen: dict = {}

    def fake_client(service, *a, **kw):
        seen["service"], seen["kw"] = service, kw
        return object()

    monkeypatch.setattr(boto3, "client", fake_client)
    bus.get_client()
    assert seen["service"] == "lambda"
    cfg = seen["kw"]["config"]
    assert cfg.connect_timeout == 2
    assert cfg.read_timeout == 8
    assert cfg.retries["total_max_attempts"] == 1


def test_the_call_budget_covers_the_two_timeouts():
    assert bus.BUS_CALL_BUDGET_MS >= (2 + 8) * 1000
