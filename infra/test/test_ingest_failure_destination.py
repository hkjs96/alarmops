"""#405: the ingest-eventbridge function gets an async failure destination (new SQS queue) instead of dropping failed events.

Offline; needs PyYAML. Expected values come from the #405 criteria, never from what the templates render:
  - queue `${ResourcePrefix}-ingest-eventbridge-failures`: SSE, 14 days retention, queue policy with the same read/send/TLS
    Denies as the commands DLQ pattern, send allowed only for the function's execution role;
  - AWS::Lambda::EventInvokeConfig (not the SAM EventInvokeConfig property, which would add its own SQSSendMessagePolicy):
    2 retries, 6 hours max age, OnFailure only;
  - function policy: sqs:SendMessage on the new queue only (no sqs:*, no SendMessageBatch);
  - alarm on the queue; deploy role gains the four *FunctionEventInvokeConfig actions on that one function only (D-67 untouched).

Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import fnmatch
import hashlib
import json
import unittest
from pathlib import Path

import test_central_bootstrap as tcb

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CENTRAL = tcb._load(ROOT / "aws" / "central.yaml")
RES = CENTRAL["Resources"]
Q, FN, FN_ROLE = "IngestEventBridgeFailuresQueue", "IngestEventBridgeFunction", "IngestEventBridgeFunctionRole"
QUEUE_NAME = "alarmops-ingest-eventbridge-failures"
ENGINE = "arn:${AWS::Partition}:iam::${AWS::AccountId}:role/AlarmOpsCentral-Engine"
FN_ARN_PATH = "function:alarmops-ingest-eventbridge"
FOUR = {"lambda:PutFunctionEventInvokeConfig", "lambda:GetFunctionEventInvokeConfig",
        "lambda:UpdateFunctionEventInvokeConfig", "lambda:DeleteFunctionEventInvokeConfig"}


def as_list(x):
    return [x] if isinstance(x, str) else list(x or [])


def getatt(res: str, attr: str) -> dict:
    return {"Fn::GetAtt": f"{res}.{attr}"}


def is_getatt(node, res: str, attr: str) -> bool:
    return node in (getatt(res, attr), {"Fn::GetAtt": [res, attr]})


def of_type(t: str) -> dict:
    return {k: v for k, v in RES.items() if v["Type"] == t}


def queue_policy_statements() -> list[dict]:
    found = [v for v in of_type("AWS::SQS::QueuePolicy").values() if {"Ref": Q} in as_list(v["Properties"]["Queues"])]
    assert len(found) == 1, f"exactly one QueuePolicy must attach to {Q}"
    return found[0]["Properties"]["PolicyDocument"]["Statement"]


def stmt(statements: list[dict], sid: str) -> dict:
    m = [s for s in statements if s.get("Sid") == sid]
    assert len(m) == 1, f"statement {sid} missing or duplicated"
    return m[0]


def principal_values(node, has_ops: bool) -> list:
    """Resolve the aws:PrincipalArn operand for HasDlqOpsRole true/false (Fn::If only on that condition)."""
    if isinstance(node, dict) and set(node) == {"Fn::If"}:
        cond, yes, no = node["Fn::If"]
        assert cond == "HasDlqOpsRole", cond
        return as_list(yes if has_ops else no)
    return as_list(node)


class Queue(unittest.TestCase):
    def test_queue_properties(self):
        self.assertEqual(RES[Q]["Type"], "AWS::SQS::Queue")
        p = RES[Q]["Properties"]
        self.assertEqual(p["QueueName"], {"Fn::Sub": "${ResourcePrefix}-ingest-eventbridge-failures"})
        self.assertIs(p["SqsManagedSseEnabled"], True)
        self.assertEqual(p["MessageRetentionPeriod"], 1209600)

    def test_policy_read_deny_names_only_engine_and_optional_ops_role(self):
        s = stmt(queue_policy_statements(), "DenyReadFromOthers")
        self.assertEqual((s["Effect"], s["Principal"]), ("Deny", "*"))
        self.assertEqual(set(as_list(s["Action"])), {"sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:ChangeMessageVisibility"})
        self.assertTrue(is_getatt(s["Resource"], Q, "Arn"))
        (op, operands), = s["Condition"].items()
        self.assertEqual(op, "ArnNotEquals")
        node = operands["aws:PrincipalArn"]
        self.assertEqual(principal_values(node, False), [{"Fn::Sub": ENGINE}])
        self.assertEqual(principal_values(node, True), [{"Fn::Sub": ENGINE}, {"Ref": "DlqOpsRoleArn"}])

    def test_policy_send_deny_exempts_only_the_function_role(self):
        s = stmt(queue_policy_statements(), "DenySendFromOthers")
        self.assertEqual((s["Effect"], s["Principal"], s["Action"]), ("Deny", "*", "sqs:SendMessage"))
        self.assertTrue(is_getatt(s["Resource"], Q, "Arn"))
        (op, operands), = s["Condition"].items()
        self.assertEqual(op, "ArnNotEquals")
        vals = as_list(operands["aws:PrincipalArn"])
        self.assertEqual(len(vals), 1)
        self.assertTrue(is_getatt(vals[0], FN_ROLE, "Arn"))

    def test_policy_denies_insecure_transport(self):
        s = stmt(queue_policy_statements(), "DenyInsecureTransport")
        self.assertEqual((s["Effect"], s["Principal"], s["Action"]), ("Deny", "*", "sqs:*"))
        self.assertTrue(is_getatt(s["Resource"], Q, "Arn"))
        self.assertEqual(s["Condition"], {"Bool": {"aws:SecureTransport": "false"}})

    def test_no_allow_statement_has_a_wildcard_principal(self):
        for s in queue_policy_statements():
            if s["Effect"] == "Allow":
                with self.subTest(sid=s.get("Sid")):
                    self.assertNotIn("*", json.dumps(s["Principal"]))
                    self.assertNotEqual(s["Principal"], "*")


class EventInvokeConfig(unittest.TestCase):
    def test_exactly_one_config_for_the_function(self):
        cfgs = of_type("AWS::Lambda::EventInvokeConfig")
        self.assertEqual(list(cfgs), ["IngestEventInvokeConfig"])
        p = cfgs["IngestEventInvokeConfig"]["Properties"]
        self.assertEqual(p["FunctionName"], {"Ref": FN})
        self.assertEqual(p["Qualifier"], "$LATEST")
        self.assertEqual(p["MaximumRetryAttempts"], 2)
        self.assertEqual(p["MaximumEventAgeInSeconds"], 21600)
        dest = p["DestinationConfig"]
        self.assertEqual(set(dest), {"OnFailure"}, "OnSuccess must not be set")
        self.assertTrue(is_getatt(dest["OnFailure"]["Destination"], Q, "Arn"))

    def test_function_has_no_sam_event_invoke_config_property(self):
        self.assertNotIn("EventInvokeConfig", RES[FN]["Properties"])

    def test_no_other_function_gets_a_config(self):
        for name, r in RES.items():
            if name != FN and r["Type"] == "AWS::Serverless::Function":
                self.assertNotIn("EventInvokeConfig", r["Properties"], name)

    def test_function_policy_sends_to_the_new_queue_with_exactly_sendmessage(self):
        hits = []
        for pol in RES[FN]["Properties"]["Policies"]:
            for s in pol.get("Statement", []):
                if any(is_getatt(r, Q, "Arn") for r in as_list(s["Resource"])):
                    hits.append(s)
        self.assertEqual(len(hits), 1, "one statement targets the failure queue")
        self.assertEqual(hits[0]["Effect"], "Allow")
        self.assertEqual(as_list(hits[0]["Action"]), ["sqs:SendMessage"])
        self.assertEqual(len(as_list(hits[0]["Resource"])), 1)

    def test_existing_action_set_assertion_is_unchanged(self):
        src = (HERE / "test_templates.py").read_text(encoding="utf-8")
        self.assertIn('self.assertEqual(acts, {"sqs:SendMessage", "secretsmanager:GetSecretValue"}, fn)', src)


class Alarm(unittest.TestCase):
    def test_not_empty_alarm(self):
        m = [v["Properties"] for v in of_type("AWS::CloudWatch::Alarm").values()
             if v["Properties"].get("AlarmName") == {"Fn::Sub": "${ResourcePrefix}-ingest-eventbridge-failures-not-empty"}]
        self.assertEqual(len(m), 1)
        p = m[0]
        self.assertEqual((p["Namespace"], p["MetricName"], p["Statistic"]), ("AWS/SQS", "ApproximateNumberOfMessagesVisible", "Maximum"))
        (dim,) = p["Dimensions"]
        self.assertEqual(dim["Name"], "QueueName")
        self.assertTrue(is_getatt(dim["Value"], Q, "QueueName"))
        self.assertEqual((p["Period"], p["EvaluationPeriods"], p["Threshold"]), (300, 1, 0))
        self.assertEqual((p["ComparisonOperator"], p["TreatMissingData"]), ("GreaterThanThreshold", "notBreaching"))
        self.assertEqual(p["AlarmActions"], {"Fn::If": ["HasAlarmTopic", [{"Ref": "AlarmTopicArn"}], {"Ref": "AWS::NoValue"}]})


def _fn_arns(r: tcb.Renderer) -> list[str]:
    base = f"arn:{tcb.PARTITION}:lambda:{tcb.REGION}:{tcb.ACCOUNT}:function:{r.p['ResourcePrefix']}-ingest-eventbridge"
    return [base, base + ":*"]


class DeployRole(unittest.TestCase):
    def services(self, **over) -> tuple[dict, tcb.Renderer]:
        r = tcb.Renderer({**tcb.defaults(), "SamArtifactBucketName": "alarmops-central-artifacts-123456789012", **over})
        return r.resource("DeployCentralServicesPolicy", "PolicyDocument"), r

    def check(self, **over):
        doc, r = self.services(**over)
        sts = doc["Statement"]
        hits = [s for s in sts if any(a.endswith("FunctionEventInvokeConfig") for a in as_list(s["Action"]))]
        self.assertTrue(hits)
        actions = [a for s in hits for a in as_list(s["Action"])]
        self.assertEqual(set(actions), FOUR)
        self.assertEqual(len(actions), 4)
        for s in hits:
            self.assertEqual(s["Effect"], "Allow")
            self.assertEqual(sorted(as_list(s["Resource"])), sorted(_fn_arns(r)))
        for s in sts:
            if s["Effect"] == "Allow":
                for a in as_list(s["Action"]):
                    self.assertFalse(a.startswith("lambda:") and "*" in a, f"wildcard lambda action {a}")
                    self.assertNotEqual(a, "*")
            if s not in hits:
                self.assertFalse([a for a in as_list(s["Action"]) if "FunctionEventInvokeConfig" in a], s.get("Sid"))

    def test_default_prefix(self):
        self.check()

    def test_other_prefix(self):
        self.check(ResourcePrefix="px")

    def test_new_queue_name_fits_the_existing_create_queue_scope(self):
        doc, _ = self.services()
        creates = [s for s in doc["Statement"] if "sqs:CreateQueue" in as_list(s["Action"])]
        self.assertEqual(len(creates), 1, "no new CreateQueue statement")
        arn = f"arn:{tcb.PARTITION}:sqs:{tcb.REGION}:{tcb.ACCOUNT}:{QUEUE_NAME}"
        self.assertTrue(any(fnmatch.fnmatchcase(arn, r) for r in as_list(creates[0]["Resource"])))


class DocumentAndPins(unittest.TestCase):
    def test_doc_3c_equals_bootstrap_and_hash_is_derived_from_old_doc_plus_one_statement(self):
        doc = tcb.doc_policy("### 3c.", 0)
        new = [s for s in doc["Statement"] if any("FunctionEventInvokeConfig" in a for a in as_list(s["Action"]))]
        self.assertEqual(len(new), 1)
        self.assertEqual(new[0]["Effect"], "Allow")
        self.assertEqual(set(as_list(new[0]["Action"])), FOUR)
        rest = {**doc, "Statement": [s for s in doc["Statement"] if s is not new[0]]}
        h = lambda x: hashlib.sha256(json.dumps(x, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        self.assertEqual(h(rest), "9677fb8bea7c5767ca3e848503e24665ebf51958930bf8a2f9f4beda07b83a34",
                         "everything but the new statement must equal the old 3c")
        self.assertEqual(tcb.DOC_HASHES[("### 3c.", 0)], "2b57ac2e51aa9f562ae1961f070e08720ae446a689bdc0e4d5ed20ca2c26aefb")
        self.assertEqual(h(doc), tcb.DOC_HASHES[("### 3c.", 0)])

    def test_3c_rendered_by_template_equals_doc_and_fits_the_size_limit(self):
        r = tcb.Renderer({**tcb.defaults(), "SamArtifactBucketName": "alarmops-central-artifacts-123456789012"})
        want = tcb.expected_docs(r.bucket_name())["policy_central_services"]
        self.assertEqual(r.resource("DeployCentralServicesPolicy", "PolicyDocument"), want)
        self.assertLessEqual(tcb.compact_len(want), tcb.MANAGED_LIMIT)

    def test_3b_trust_anchor_denies_are_unchanged(self):
        self.assertEqual(tcb.DOC_HASHES[("### 3b.", 0)], "239bfc31c4d462f09d389afb1fe5877dd64a454ba9b5e37c15ea69c2b01119f8")
        sids = {s["Sid"] for s in tcb.doc_policy("### 3b.", 0)["Statement"]}
        self.assertTrue({"DenyTrustAnchorRoles", "DenyBusAllowlistAnchor", "DenyPivotAndQueueData"} <= sids)
        # test_central_trust_anchor_deny.py는 #405에서 3c 한 문장 유도식으로만 바뀌었다(829676a). 그 뒤 내용이 바뀌면 실패한다.
        pinned = (HERE / "test_central_trust_anchor_deny.py").read_bytes()
        self.assertEqual(hashlib.sha256(pinned).hexdigest(), "576be5771c5491c35dfff71a2091b51a553e357d6a7a6cf6c667fb443307c7d2",
                         "test_central_trust_anchor_deny.py must not change beyond the #405 derivation")
        import test_central_trust_anchor_deny as ta
        self.assertEqual(ta.OTHER_POLICIES_BEFORE["policy_central_services"],
                         "f7f77161a829c3c76de93371be0572b8537e2c94e3cadafc8de0db79bb0b231f")
        self.assertIn("DenyTrustAnchorRoles", {s["Sid"] for s in tcb.doc_policy("### 3b.", 0)["Statement"]})


if __name__ == "__main__":
    unittest.main()
