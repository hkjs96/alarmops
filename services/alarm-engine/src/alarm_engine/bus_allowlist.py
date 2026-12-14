"""Call of the central bus allow-list function (D-68, #328; contract: the #327 <-> #328 function comment).

One synchronous `Invoke` of the dedicated function per add / remove. Nothing here writes to the DB. The result is always a
`BusResult`: no exception leaves `invoke`, and neither the external id nor an exception text is logged or returned
(only a short code that matches `^[A-Z][A-Z_]{0,39}$`).
"""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from typing import Any

from botocore.exceptions import ConnectTimeoutError, EndpointConnectionError, ReadTimeoutError

SCHEMA_VERSION = 1
CONNECT_TIMEOUT_S = 2
READ_TIMEOUT_S = 8
# What one call may take: connect + read timeout, one attempt (Config below).
BUS_CALL_BUDGET_MS = (CONNECT_TIMEOUT_S + READ_TIMEOUT_S) * 1000
MAX_RESPONSE_BYTES = 4096
ENV_NAME = "BUS_ALLOWLIST_FUNCTION"

CODE_RE = re.compile(r"^[A-Z][A-Z_]{0,39}\Z")
_FUNCTION_RE = re.compile(
    r"^(arn:aws[a-z-]*:lambda:[a-z0-9-]+:\d{12}:function:)?[A-Za-z0-9_-]{1,64}(:[A-Za-z0-9_$-]{1,128})?\Z")
ADD_OK = frozenset({"added", "already"})
REMOVE_OK = frozenset({"removed", "absent"})
_NOT_OK = frozenset({"refused", "error"})
REASONS = frozenset({"CHECK_CONNECTION", "DISABLED", "TERMINATED", "PURGED"})


@dataclass(frozen=True)
class BusResult:
    ok: bool
    result: str | None = None
    code: str | None = None


def failure(code: str) -> BusResult:
    return BusResult(False, None, code)


def valid_code(code: Any) -> bool:
    return isinstance(code, str) and CODE_RE.match(code) is not None


def build_request(*, action: str, account_id: str, cloud_account_id: str, reason: str,
                  external_id: str | None = None) -> dict[str, Any]:
    """The request of the contract. `externalId` is carried by an add only."""
    req: dict[str, Any] = {"schemaVersion": SCHEMA_VERSION, "action": action, "accountId": account_id,
                           "cloudAccountId": cloud_account_id, "reason": reason}
    if action == "add" and external_id:
        req["externalId"] = external_id
    return req


def function_from_env(env: Any = None) -> tuple[str | None, str | None]:
    """(function name, None) or (None, why it is not used): NO_FUNCTION when the variable is empty, BAD_CONFIG when it is
    not a function name / ARN. The value itself is never logged."""
    raw = (os.environ if env is None else env).get(ENV_NAME)
    value = (raw or "").strip()
    if not value:
        return None, "NO_FUNCTION"
    if not _FUNCTION_RE.match(value):
        return None, "BAD_CONFIG"
    return value, None


def get_client() -> Any:
    """boto3 Lambda client: connect 2 s, read 8 s, one attempt (the same pattern as aws.py)."""
    import boto3
    from botocore.config import Config

    return boto3.client("lambda", config=Config(connect_timeout=CONNECT_TIMEOUT_S, read_timeout=READ_TIMEOUT_S,
                                                retries={"total_max_attempts": 1}))


def _normalise(body: bytes) -> BusResult:
    if len(body) > MAX_RESPONSE_BYTES:
        return failure("BAD_RESPONSE")
    try:
        reply = json.loads(body)
    except (ValueError, RecursionError):
        return failure("BAD_RESPONSE")
    if not isinstance(reply, dict):
        return failure("BAD_RESPONSE")
    ok, result = reply.get("ok"), reply.get("result")
    if not isinstance(ok, bool) or not isinstance(result, str):
        return failure("BAD_RESPONSE")
    if ok:
        if result not in ADD_OK | REMOVE_OK:
            return failure("BAD_RESPONSE")
        return BusResult(True, result, None)
    code = reply.get("code")
    if result not in _NOT_OK or not valid_code(code):
        return failure("BAD_RESPONSE")
    return BusResult(False, result, code)


def invoke(*, function_name: str, request: dict[str, Any], client: Any = None) -> BusResult:
    """One synchronous call. Never raises; the payload of a function error is not read."""
    try:
        lam = client if client is not None else get_client()
        out = lam.invoke(FunctionName=function_name, InvocationType="RequestResponse",
                         Payload=json.dumps(request, separators=(",", ":")).encode("utf-8"))
        if out.get("FunctionError"):
            return failure("FUNCTION_ERROR")
        payload = out.get("Payload")
        body = payload.read(MAX_RESPONSE_BYTES + 1) if hasattr(payload, "read") else payload
        if isinstance(body, str):
            body = body.encode("utf-8")
        if not isinstance(body, (bytes, bytearray)):
            return failure("BAD_RESPONSE")
        return _normalise(bytes(body))
    except (ReadTimeoutError, ConnectTimeoutError, EndpointConnectionError, TimeoutError):
        return failure("INVOKE_TIMEOUT")
    except Exception:  # noqa: BLE001 - the message can carry secrets; only a fixed code goes on
        return failure("INVOKE_FAILED")


def call(*, function_name: str, action: str, account_id: str, cloud_account_id: str, reason: str,
         external_id: str | None = None) -> BusResult:
    """build_request + invoke, and a success must be one the action allows (add: added|already, remove: removed|absent)."""
    req = build_request(action=action, account_id=account_id, cloud_account_id=cloud_account_id, reason=reason,
                        external_id=external_id)
    r = invoke(function_name=function_name, request=req, client=None)
    if r.ok and r.result not in (ADD_OK if action == "add" else REMOVE_OK):
        return failure("BAD_RESPONSE")
    return r
