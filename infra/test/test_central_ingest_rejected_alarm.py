"""#408 (D-71): CloudWatch alarm on the ingest metric IngestAccountRejected{source,reason=account_unmapped}. Offline."""

from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

from test_central_monitor_watcher import R, T  # same template loader (CFN tags kept as dicts)

REPO = Path(__file__).resolve().parents[2]
ALARM = "IngestAccountUnmappedAlarm"


class IngestAccountUnmappedAlarm(unittest.TestCase):
    def setUp(self):
        self.assertIn(ALARM, R)
        self.a = R[ALARM]["Properties"]

    def test_metric_identity_matches_the_emitter(self):
        # services/ingest/src/lambda/runtime.ts emfMetric: Namespace 'AlarmOps/Ingest', dims = Object.keys(dims) of
        # eventbridge.ts reject(): { source: 'CLOUDWATCH', reason }. An alarm must name every dimension exactly.
        self.assertEqual(R[ALARM]["Type"], "AWS::CloudWatch::Alarm")
        self.assertEqual((self.a["Namespace"], self.a["MetricName"]), ("AlarmOps/Ingest", "IngestAccountRejected"))
        self.assertEqual(sorted(self.a["Dimensions"], key=lambda d: d["Name"]),
                         [{"Name": "reason", "Value": "account_unmapped"}, {"Name": "source", "Value": "CLOUDWATCH"}])
        self.assertNotIn("Metrics", self.a)  # per-dimension alarm, no metric math

    def test_threshold_and_window_absorb_the_five_minute_unknown_account_cache(self):
        self.assertEqual((self.a["Statistic"], self.a["Period"]), ("Sum", 300))
        self.assertEqual((self.a["Threshold"], self.a["ComparisonOperator"]), (1, "GreaterThanOrEqualToThreshold"))
        # A new account is rejected for at most 5 minutes (two adjacent 5-minute periods at worst): 3 datapoints cannot
        # come from the cache alone.
        self.assertEqual((self.a["DatapointsToAlarm"], self.a["EvaluationPeriods"]), (3, 4))
        self.assertGreaterEqual(self.a["DatapointsToAlarm"], 3)
        self.assertEqual(self.a["TreatMissingData"], "notBreaching")

    def test_notifies_the_existing_alarm_topic(self):
        self.assertEqual(self.a["AlarmActions"],
                         {"Fn::If": ["HasAlarmTopic", [{"Ref": "AlarmTopicArn"}], {"Ref": "AWS::NoValue"}]})
        self.assertEqual(T["Conditions"]["HasAlarmTopic"], {"Fn::Not": [{"Fn::Equals": [{"Ref": "AlarmTopicArn"}, ""]}]})

    def test_name_is_inside_the_deploy_role_alarm_scope(self):
        # deploy role: cloudwatch:PutMetricAlarm on alarm:alarmops-* (deploy-role-policy.md). No new IAM is needed.
        self.assertEqual(self.a["AlarmName"], {"Fn::Sub": "${ResourcePrefix}-ingest-account-unmapped"})

    def test_other_reasons_have_no_alarm(self):
        # account_disabled / account_purged are expected after offboarding (D-43); only unmapped pages.
        self.assertNotIn("account_disabled", json.dumps(R))
        self.assertNotIn("account_purged", json.dumps(R))

    def test_emitter_still_uses_these_names(self):
        ts = (REPO / "services/ingest/src/lambda/runtime.ts").read_text(encoding="utf-8")
        eb = (REPO / "services/ingest/src/eventbridge.ts").read_text(encoding="utf-8")
        self.assertIn("Namespace: 'AlarmOps/Ingest'", ts)
        self.assertRegex(eb, r"metric\?\.\('IngestAccountRejected', \{ source: 'CLOUDWATCH', reason \}\)")
        self.assertIsNotNone(re.search(r"'account_unmapped'", eb))


class Docs(unittest.TestCase):
    def test_go_live_blocked_table_has_the_row_after_the_pinned_line(self):
        lines = (REPO / "docs/GO-LIVE.md").read_text(encoding="utf-8").splitlines()
        rows = [i + 1 for i, l in enumerate(lines) if l.startswith("|") and "alarmops-ingest-account-unmapped" in l]
        self.assertEqual(len(rows), 1)
        self.assertGreater(rows[0], 596)
        row = lines[rows[0] - 1]
        for need in ("IngestRejection", "account_unmapped", "5분"):
            self.assertIn(need, row)

    def test_rehearsal_r2_9_checks_the_alarm(self):
        text = (REPO / "docs/qa/rehearsal-e2e.md").read_text(encoding="utf-8")
        r29 = [l for l in text.splitlines() if l.startswith("| R2-9 ")][0]
        self.assertIn("alarmops-ingest-account-unmapped", r29)
