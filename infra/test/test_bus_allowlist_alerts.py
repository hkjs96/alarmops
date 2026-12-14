"""CloudTrail alert rules for the bus policy and the bus allow list function (#327, D-68), and the event matcher helper of
test_central_alerts.py. Offline; needs PyYAML.

Expected values come from the issue ("policy change CloudTrail alert: PutPermission/RemovePermission in the 4-2 rules") and
from EventBridge matching semantics (an independent reference matcher below), never from the template's own output.

Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import itertools
import unittest

import test_central_alerts as tca

GUARD = tca.GUARD_PREFIX
POLICY_RULE, FUNCTION_RULE = f"{GUARD}-bus-policy", f"{GUARD}-bus-function"
DOC_BUS_POLICY, DOC_BUS_FUNCTION = 6, 7  # json blocks 6 and 7 (0-based) of deploy-role-policy.md section 4-2

MISSING = object()


def ref_matches(pattern, event) -> bool:
    """Reference EventBridge matcher written from the documented content-filter semantics (independent of tca.matches):
    exact value, {prefix}, {suffix}, {exists}, {anything-but}; nested objects recurse; an array-valued event field matches
    when any element matches; every key of the pattern must match."""
    def leaf(rule, val):
        if isinstance(rule, dict):
            (kind, arg), = rule.items()
            if kind == "prefix":
                return isinstance(val, str) and val.startswith(arg)
            if kind == "suffix":
                return isinstance(val, str) and val.endswith(arg)
            if kind == "exists":
                return (val is not MISSING) == arg
            if kind == "anything-but":
                bad = arg if isinstance(arg, list) else [arg]
                return val is not MISSING and val not in bad
            raise ValueError(kind)
        return val is not MISSING and val == rule

    def walk(pat, ev):
        for key, sub in pat.items():
            val = ev.get(key, MISSING) if isinstance(ev, dict) else MISSING
            if isinstance(sub, dict):
                if isinstance(val, list):
                    if not any(walk(sub, v) for v in val):
                        return False
                elif not isinstance(val, dict) or not walk(sub, val):
                    return False
            else:
                vals = val if isinstance(val, list) else [val]
                if not any(leaf(r, v) for r in sub for v in vals):
                    return False
        return True
    return walk(pattern, event)


def event(source, name, role="AlarmOpsDeployCentral", error=None, ip=None, function=None):
    d = {"eventName": name, "userIdentity": {"sessionContext": {"sessionIssuer": {"userName": role}}}}
    if error:
        d["errorCode"] = error
    if ip:
        d["sourceIPAddress"] = ip
    if function:
        d["requestParameters"] = {"functionName": function}
    return {"source": source, "detail-type": "AWS API Call via CloudTrail", "detail": d}


class MatcherHelper(unittest.TestCase):
    """test_central_alerts.matches must understand suffix and must not change any earlier verdict."""

    def test_suffix_rule(self):
        pat = {"detail": {"requestParameters": {"functionName": [{"suffix": "-bus-allowlist"}]}}}
        for name, want in (("alarmops-bus-allowlist", True), ("zzz-bus-allowlist", True), ("alarmops-bus-allowlist-copy", False),
                           ("bus-allowlist", False), ("", False)):
            with self.subTest(name=name):
                self.assertEqual(tca.matches(pat, event("aws.lambda", "X", function=name)), want)
                self.assertEqual(ref_matches(pat, event("aws.lambda", "X", function=name)), want)
        self.assertFalse(tca.matches(pat, event("aws.lambda", "X")))  # field missing
        self.assertFalse(tca.matches({"detail": {"errorCode": [{"suffix": "x"}]}}, {"detail": {"errorCode": 5}}))  # not a string

    def test_suffix_arn_form_of_the_function_name(self):
        pat = {"detail": {"requestParameters": {"functionName": [{"suffix": "bus-allowlist"}]}}}
        arn = ":".join(["arn", "aws", "lambda", "ap-northeast-2", tca.ACCOUNT, "function", "alarmops-bus-allowlist"])
        self.assertTrue(tca.matches(pat, event("aws.lambda", "X", function=arn)))

    def sample_events(self):
        names = {"X"}
        for pat in (tca.doc_pattern_4_2(i) for i in range(6)):
            for n in pat["detail"]["eventName"]:
                n = n["prefix"] + "20150331" if isinstance(n, dict) else n
                names.add(n)
        sources = ("aws.iam", "aws.lambda", "aws.events", "aws.sqs", "aws.cloudformation", "aws.apigateway", "aws.secretsmanager", "aws.s3")
        roles = ("AlarmOpsDeployCentral", "AlarmOpsDeployBus", "Other")
        errors = (None, "AccessDenied")
        ips = (None, tca.CFN_IP, tca.EXTERNAL_IP)
        for src, name, role, err, ip in itertools.product(sources, sorted(names), roles, errors, ips):
            yield event(src, name, role, err, ip)

    def test_every_existing_pattern_gives_the_reference_verdict_on_the_sample_grid(self):
        events = list(self.sample_events())
        self.assertGreater(len(events), 5000)
        positives = 0
        for idx in range(6):
            pat = tca.doc_pattern_4_2(idx)
            for e in events:
                want = ref_matches(pat, e)
                positives += want
                if tca.matches(pat, e) != want:
                    self.fail(f"block {idx}: matches() disagrees with the reference on {e}")
        self.assertGreater(positives, 100, "the grid must contain matching events or the check proves nothing")

    def test_existing_verdicts_spelled_out(self):
        direct = tca.doc_pattern_4_2(tca.DOC_SVC_DIRECT)
        denied = tca.doc_pattern_4_2(tca.DOC_SVC_DENIED)
        self.assertTrue(tca.matches(direct, event("aws.lambda", "UpdateFunctionCode20150331v2", ip=tca.EXTERNAL_IP)))
        self.assertFalse(tca.matches(direct, event("aws.lambda", "UpdateFunctionCode20150331v2", ip=tca.CFN_IP)))
        self.assertTrue(tca.matches(denied, event("aws.cloudformation", "UpdateStack", "AlarmOpsDeployBus", "AccessDenied", tca.CFN_IP)))
        self.assertFalse(tca.matches(denied, event("aws.cloudformation", "UpdateStack", "AlarmOpsDeployBus", None, tca.CFN_IP)))
        self.assertFalse(tca.matches(direct, event("aws.lambda", "UpdateFunctionCode20150331v2", "Other", ip=tca.EXTERNAL_IP)))


class BusRules(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tpl = tca._load(tca.ALERTS)

    def render(self, region):
        return tca.Render(self.tpl, region)

    def named(self, region, name):
        r = self.render(region)
        found = {i: v for i, v in r.t["Resources"].items()
                 if v["Type"] == "AWS::Events::Rule" and r.x(v["Properties"]["Name"]) == name}
        self.assertEqual(len(found), 1, f"{name} in the template")
        (lid, res), = found.items()
        return lid, res, r

    def pattern(self, name, region="ap-northeast-2"):
        _, res, r = self.named(region, name)
        return r.x(res["Properties"]["EventPattern"])

    def test_both_rules_exist_only_when_the_region_is_not_us_east_1(self):
        for name in (POLICY_RULE, FUNCTION_RULE):
            lid, res, _ = self.named("ap-northeast-2", name)
            self.assertEqual(res["Condition"], "IsNotUsEast1", name)
            for region in ("ap-northeast-2", "eu-west-1"):
                self.assertIn(lid, self.render(region).resources("AWS::Events::Rule"))
            self.assertNotIn(lid, self.render("us-east-1").resources("AWS::Events::Rule"))
            names = {self.render("us-east-1").x(v["Properties"]["Name"]) for v in self.render("us-east-1").resources("AWS::Events::Rule").values()}
            self.assertNotIn(name, names)

    def test_patterns_equal_blocks_6_and_7_of_section_4_2(self):
        self.assertEqual(self.pattern(POLICY_RULE), tca.doc_pattern_4_2(DOC_BUS_POLICY))
        self.assertEqual(self.pattern(FUNCTION_RULE), tca.doc_pattern_4_2(DOC_BUS_FUNCTION))

    def test_the_six_existing_blocks_stay_in_front(self):
        blocks = [v for k, v in tca.doc_blocks().items() if k.startswith("## 4-2.")][0]
        self.assertGreaterEqual(len(blocks), 8)
        self.assertEqual(blocks[tca.DOC_IAM_TRUST]["source"], ["aws.iam"])

    def test_targets_are_the_alert_topic_with_the_summary_transformer(self):
        for name in (POLICY_RULE, FUNCTION_RULE):
            _, res, r = self.named("ap-northeast-2", name)
            (t,) = res["Properties"]["Targets"]
            self.assertEqual(t["Arn"], {"Ref": "AlertTopic"})
            paths = t["InputTransformer"]["InputPathsMap"]
            for key, path in (("eventId", "$.detail.eventID"), ("eventName", "$.detail.eventName"), ("errorCode", "$.detail.errorCode")):
                self.assertEqual(paths[key], path)
            self.assertIn("<aws.events.rule-name>", t["InputTransformer"]["InputTemplate"])

    # -- what the bus policy rule catches: every PutPermission/RemovePermission on EventBridge, whoever calls

    def test_bus_policy_rule_catches_every_policy_change(self):
        pat = self.pattern(POLICY_RULE)
        for name, role, err, ip in itertools.product(("PutPermission", "RemovePermission"),
                                                     ("AlarmOpsBusAllowlist", "AlarmOpsDeployBus", "AlarmOpsDeployCentral", "someone"),
                                                     (None, "AccessDenied"), (None, tca.CFN_IP, tca.EXTERNAL_IP)):
            e = event("aws.events", name, role, err, ip)
            with self.subTest(name=name, role=role, error=err, ip=ip):
                self.assertTrue(ref_matches(pat, e))
                self.assertTrue(tca.matches(pat, e))

    def test_bus_policy_rule_ignores_everything_else(self):
        pat = self.pattern(POLICY_RULE)
        for src, name in (("aws.events", "PutRule"), ("aws.events", "DescribeEventBus"), ("aws.events", "PutEvents"),
                          ("aws.events", "PutTargets"), ("aws.events", "DeleteRule"), ("aws.sqs", "PutPermission"),
                          ("aws.lambda", "RemovePermission20150331v2"), ("aws.iam", "PutRolePolicy")):
            with self.subTest(source=src, name=name):
                self.assertFalse(ref_matches(pat, event(src, name, "AlarmOpsBusAllowlist")))
        other_type = event("aws.events", "PutPermission")
        other_type["detail-type"] = "AWS Console Sign In via CloudTrail"
        self.assertFalse(ref_matches(pat, other_type))

    # -- what the function rule catches: changes to the function itself, any caller, any function-name form

    FN = ("alarmops-bus-allowlist", "zzz-bus-allowlist",
          ":".join(["arn", "aws", "lambda", "ap-northeast-2", tca.ACCOUNT, "function", "alarmops-bus-allowlist"]))
    CHANGES = ("UpdateFunctionCode20150331v2", "UpdateFunctionConfiguration20150331v2", "DeleteFunction20150331",
               "AddPermission20150331v2", "RemovePermission20150331v2")

    def test_function_rule_catches_changes_to_the_function(self):
        pat = self.pattern(FUNCTION_RULE)
        for name, fn, role, err in itertools.product(self.CHANGES, self.FN, ("AlarmOpsDeployCentral", "AlarmOpsDeployBus", "someone"),
                                                      (None, "AccessDenied")):
            e = event("aws.lambda", name, role, err, function=fn)
            with self.subTest(name=name, function=fn, role=role, error=err):
                self.assertTrue(ref_matches(pat, e))
                self.assertTrue(tca.matches(pat, e))

    def test_function_rule_ignores_other_functions_and_reads(self):
        pat = self.pattern(FUNCTION_RULE)
        for name in self.CHANGES:
            for fn in ("alarmops-alarm-engine", "alarmops-bus-allowlist-copy", "alarmops-sync-monitor-watcher", "bus"):
                with self.subTest(name=name, function=fn):
                    self.assertFalse(ref_matches(pat, event("aws.lambda", name, function=fn)))
        for name in ("GetFunction20150331v2", "ListFunctions20150331", "GetPolicy20150331v2", "Invoke"):
            with self.subTest(read=name):
                self.assertFalse(ref_matches(pat, event("aws.lambda", name, function="alarmops-bus-allowlist")))
        self.assertFalse(ref_matches(pat, event("aws.events", "UpdateFunctionCode20150331v2", function="alarmops-bus-allowlist")))
        self.assertFalse(ref_matches(pat, event("aws.lambda", self.CHANGES[0])))  # no function name at all

    def test_negative_control_the_reference_matcher_rejects_a_wrong_pattern(self):
        wrong = {"source": ["aws.events"], "detail": {"eventName": ["PutRule"]}}
        self.assertFalse(ref_matches(wrong, event("aws.events", "PutPermission")))
        self.assertTrue(ref_matches(wrong, event("aws.events", "PutRule")))


if __name__ == "__main__":
    unittest.main()
