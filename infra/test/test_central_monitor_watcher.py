"""#39: the Slack delivery watcher (D-44, D-66) in central.yaml. Offline; needs only PyYAML."""

from __future__ import annotations

import json
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
CENTRAL = ROOT / "aws" / "central.yaml"
WORKFLOW = ROOT.parent / ".github" / "workflows" / "deploy-central.yml"


def _load(path: Path) -> dict:
    class L(yaml.SafeLoader):
        pass

    def tag(loader, suffix, node):
        if isinstance(node, yaml.ScalarNode):
            val = loader.construct_scalar(node)
        elif isinstance(node, yaml.SequenceNode):
            val = loader.construct_sequence(node, deep=True)
        else:
            val = loader.construct_mapping(node, deep=True)
        return {("Ref" if suffix == "Ref" else f"Fn::{suffix}"): val}

    L.add_multi_constructor("!", tag)
    return yaml.load(path.read_text(encoding="utf-8"), Loader=L)


T = _load(CENTRAL)
R = T["Resources"]
FN = R["MonitorWatcherFunction"]["Properties"]
BOUNDARY = {"Fn::Sub": "arn:${AWS::Partition}:iam::${AWS::AccountId}:policy/${PermissionsBoundaryName}"}


def statements():
    out = []
    for pol in FN["Policies"]:
        out.extend(pol["Statement"])
    return out


def flat(st):
    """Unwrap a !If statement into (condition, statement)."""
    if "Fn::If" in st:
        cond, then, _else = st["Fn::If"]
        return cond, then
    return None, st


class Role(unittest.TestCase):
    """The watcher uses the SAM-generated function role (like the ingest functions): no explicit Role, no own IAM resource."""

    def test_no_explicit_role_and_no_own_role_resource(self):
        self.assertNotIn("Role", FN)
        self.assertNotIn("MonitorWatcherRole", R)
        self.assertNotIn("CentralRole", json.dumps(FN))
        self.assertNotIn("AlarmOpsCentral-Engine", json.dumps(FN))

    def test_boundary_comes_from_globals_and_is_not_overridden(self):
        self.assertEqual(T["Globals"]["Function"]["PermissionsBoundary"], BOUNDARY)
        self.assertNotIn("PermissionsBoundary", FN)

    def test_no_managed_policies(self):
        self.assertNotIn("ManagedPolicyArns", FN)
        for p in FN["Policies"]:
            self.assertIsInstance(p, dict)
            self.assertEqual(list(p), ["Statement"])

    def test_exact_actions_and_resources(self):
        got = {}
        for st in statements():
            cond, s = flat(st)
            self.assertEqual(s["Effect"], "Allow")
            acts = s["Action"] if isinstance(s["Action"], list) else [s["Action"]]
            got[tuple(sorted(acts))] = (cond, s["Resource"], s.get("Condition"))
        # logs come from SAM's AWSLambdaBasicExecutionRole (bounded by the boundary to /aws/lambda/alarmops-*)
        self.assertEqual(set(got), {("secretsmanager:GetSecretValue",), ("ses:SendEmail",)})
        _, res, _ = got[("secretsmanager:GetSecretValue",)]
        self.assertEqual(res, [{"Ref": "MonitorDbSecret"}, {"Ref": "SlackBotTokenSecret"}])
        cond, res, c = got[("ses:SendEmail",)]
        self.assertEqual(cond, "HasSes")
        self.assertEqual(res, {"Ref": "SesIdentityArn"})
        self.assertEqual(c, {"StringEquals": {"ses:FromAddress": {"Ref": "SesFromAddress"}}})

    def test_no_wildcards_or_extra_grants(self):
        text = json.dumps(FN["Policies"])
        for bad in ('"*"', "ses:*", "SendRawEmail", "secretsmanager:*", "sts:", "sqs:", "events:", "lambda:"):
            self.assertNotIn(bad, text)
        self.assertNotIn("EngineDbSecret", text)
        self.assertNotIn("IngestDbSecret", text)


class Function(unittest.TestCase):
    def test_runtime_handler_code(self):
        self.assertEqual(FN["Runtime"], "nodejs22.x")
        self.assertEqual(FN["Handler"], "index.handler")
        self.assertEqual(FN["CodeUri"], "../../services/monitor/dist/watcher/")
        self.assertLess(FN["Timeout"], 60)

    def test_reserved_concurrency_one(self):
        self.assertEqual(FN["ReservedConcurrentExecutions"], 1)

    def test_env_refs_only(self):
        env = FN["Environment"]["Variables"]
        self.assertEqual(env, {
            "DATABASE_URL_SECRET_ARN": {"Ref": "MonitorDbSecret"},
            "SLACK_BOT_TOKEN_SECRET_ARN": {"Ref": "SlackBotTokenSecret"},
            "SES_IDENTITY_ARN": {"Ref": "SesIdentityArn"},
            "SES_FROM_ADDRESS": {"Ref": "SesFromAddress"},
            "SSO_ALLOWED_DOMAINS": {"Ref": "SsoAllowedDomains"},
        })

    def test_no_event_source_and_own_log_group(self):
        self.assertNotIn("Events", FN)  # the rule is explicit so the permission is scoped to it
        self.assertEqual(FN["LoggingConfig"], {"LogGroup": {"Ref": "MonitorWatcherLogGroup"}})
        self.assertEqual(R["MonitorWatcherLogGroup"]["Properties"]["RetentionInDays"], {"Ref": "LogRetentionDays"})


class Schedule(unittest.TestCase):
    def test_rule_every_minute_targets_function(self):
        rule = R["MonitorWatcherRule"]["Properties"]
        self.assertEqual(rule["ScheduleExpression"], "rate(1 minute)")
        self.assertEqual(rule["State"], "ENABLED")
        # default-bus rule: the deploy role may PutRule only on rule/<prefix>-sync-* there (central-bootstrap.yaml, no widening)
        self.assertEqual(rule["Name"], {"Fn::Sub": "${ResourcePrefix}-sync-monitor-watcher"})
        (tgt,) = rule["Targets"]
        self.assertEqual(tgt["Arn"], {"Fn::GetAtt": "MonitorWatcherFunction.Arn"})

    def test_permission_scoped_to_the_rule(self):
        p = R["MonitorWatcherInvokePermission"]["Properties"]
        self.assertEqual(p["FunctionName"], {"Ref": "MonitorWatcherFunction"})
        self.assertEqual(p["Action"], "lambda:InvokeFunction")
        self.assertEqual(p["Principal"], "events.amazonaws.com")
        self.assertEqual(p["SourceArn"], {"Fn::GetAtt": "MonitorWatcherRule.Arn"})


class WatcherRuleIsNotASyncRule(unittest.TestCase):
    """The watcher rule is named alarmops-sync-* only because of the deploy role's PutRule range. It must not join the sync plumbing."""

    def test_target_is_the_function_only(self):
        (tgt,) = R["MonitorWatcherRule"]["Properties"]["Targets"]
        self.assertIn("MonitorWatcherFunction", json.dumps(tgt))
        self.assertNotIn("CommandsQueue", json.dumps(tgt))
        self.assertNotIn("DeadLetterConfig", tgt)

    def test_not_in_queue_or_dlq_policies(self):
        for name in ("CommandsQueuePolicy", "SyncScheduleRuleDlqPolicy", "TagEventsRuleDlqPolicy", "IngestEventsRuleDlqPolicy"):
            self.assertNotIn("MonitorWatcherRule", json.dumps(R[name]), name)


class ErrorsAlarm(unittest.TestCase):
    def test_settings(self):
        a = R["MonitorWatcherErrorsAlarm"]["Properties"]
        self.assertEqual((a["Namespace"], a["MetricName"], a["Statistic"]), ("AWS/Lambda", "Errors", "Sum"))
        self.assertEqual(a["Dimensions"], [{"Name": "FunctionName", "Value": {"Ref": "MonitorWatcherFunction"}}])
        self.assertEqual((a["Period"], a["EvaluationPeriods"], a["DatapointsToAlarm"]), (60, 5, 1))
        self.assertEqual((a["Threshold"], a["ComparisonOperator"]), (0, "GreaterThanThreshold"))
        self.assertEqual(a["TreatMissingData"], "notBreaching")
        self.assertEqual(a["AlarmActions"], {"Fn::If": ["HasAlarmTopic", [{"Ref": "AlarmTopicArn"}], {"Ref": "AWS::NoValue"}]})
        self.assertTrue(json.dumps(a["AlarmName"]).count("ResourcePrefix"))  # deploy role covers alarm:alarmops-*
        self.assertIn("email", a["AlarmDescription"].lower())  # the topic must be an email subscription


class Packaging(unittest.TestCase):
    def setUp(self):
        self.text = WORKFLOW.read_text(encoding="utf-8")
        self.wf = yaml.safe_load(self.text)

    def test_monitor_bundle_built_staged_verified_and_placed(self):
        self.assertIn("build:lambda -w @alarmops/monitor", self.text)
        self.assertIn("services/monitor/dist/watcher", self.text)
        self.assertIn("monitor.sha256", self.text)
        self.assertIn("watcher", self.text)
        self.assertIn("-eq 5 ]", self.text)  # five distinct Lambda code objects
        self.assertNotIn("-eq 4 ]", self.text)

    def test_apply_requires_the_monitor_bundle_in_the_change_set(self):
        apply_runs = " ".join(st.get("run", "") for st in self.wf["jobs"]["apply"]["steps"])
        self.assertIn("for b in webhook eventbridge consumer engine monitor;", apply_runs)

    def test_monitor_dir_lists_in_plan_and_build(self):
        for job in ("build", "plan"):
            runs = " ".join(st.get("run", "") for st in self.wf["jobs"][job]["steps"])
            self.assertIn("monitor", runs, job)


if __name__ == "__main__":
    unittest.main()
