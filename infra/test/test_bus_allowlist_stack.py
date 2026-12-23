"""Templates and workflow of the bus allow list automation (#327, D-68, D-07 amendment). Offline; needs PyYAML.

Covers: the dedicated function, role, managed policy and log group in central-bootstrap.yaml, the deploy-role Deny that
protects them, the boundary and engine role right to invoke the function, the Reader trust of the customer stack, the
slimmed central-bus.yaml and the bus-allowlist workflow. Expected values come from the issue, D-68 and the acceptance
criteria, never from what a template renders. The function's behaviour is tested in test_bus_allowlist_function.py.

Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import hashlib
import inspect
import json
import re
import unittest
from pathlib import Path

import yaml

import bus_allowlist_support as sup
import test_central_bootstrap as tcb
from test_rerun_guard import github, render

INFRA = Path(__file__).resolve().parents[1]
REPO = INFRA.parent
CENTRAL = INFRA / "aws" / "central.yaml"
BUS = INFRA / "aws" / "central-bus.yaml"
CUSTOMER = INFRA / "customer-stack" / "template.yaml"
WORKFLOW = REPO / ".github" / "workflows" / "bus-allowlist.yml"
CI = REPO / ".github" / "workflows" / "ci.yml"

ACCOUNT, PARTITION, REGION = tcb.ACCOUNT, tcb.PARTITION, tcb.REGION
ROLE_ARN = f"arn:{PARTITION}:iam::{ACCOUNT}:role/AlarmOpsBusAllowlist"
POLICY_ARN = f"arn:{PARTITION}:iam::{ACCOUNT}:policy/AlarmOpsBusAllowlist"
FUNCTION_ARN = f"arn:{PARTITION}:lambda:{REGION}:{ACCOUNT}:function:alarmops-bus-allowlist"
LOG_GROUP_ARN = f"arn:{PARTITION}:logs:{REGION}:{ACCOUNT}:log-group:/aws/lambda/alarmops-bus-allowlist"
BUS_ARN = f"arn:{PARTITION}:events:{REGION}:{ACCOUNT}:event-bus/alarmops-central"
FUNCTION_SUB = "arn:${AWS::Partition}:lambda:${AWS::Region}:${AWS::AccountId}:function:${ResourcePrefix}-bus-allowlist"

# The three regular expressions of central-bootstrap Portability.test_no_account_region_or_literal_partition.
RX_ACCOUNT = re.compile(r"(?<![0-9])[0-9]{12}(?![0-9])")
RX_REGION = re.compile(r"\b[a-z]{2}-[a-z]+-[0-9]\b")
RX_PARTITION = re.compile(r"arn:(\$\{AWS::Partition\}|[^:\s$]*):")
PORTABILITY_TEST_SHA256 = "57b11cdafd753c0da7a5f5ac723b367b72c8ca9ce4308165bf52d014fa4dfbd5"  # the method source at origin/main


def portability_hits(text: str) -> dict[str, bool]:
    return {
        "account": RX_ACCOUNT.search(text) is not None,
        "region": RX_REGION.search(text) is not None,
        "partition": any(m.group(1) != "${AWS::Partition}" for m in RX_PARTITION.finditer(text)),
    }


def glob(pattern: str, text: str) -> bool:
    rx = "".join(".*" if c == "*" else "." if c == "?" else re.escape(c) for c in pattern)
    return re.fullmatch(rx, text) is not None


def as_list(v) -> list:
    return [] if v is None else v if isinstance(v, list) else [v]


def by_type(tpl: dict, rtype: str) -> dict:
    return {k: v for k, v in tpl["Resources"].items() if v["Type"] == rtype}


def one(d: dict, what: str):
    assert len(d) == 1, f"expected exactly one {what}, found {sorted(d)}"
    return next(iter(d.items()))


def role_resource() -> tuple[str, dict]:
    return one({k: v for k, v in by_type(tcb.T, "AWS::IAM::Role").items() if v["Properties"].get("RoleName") == "AlarmOpsBusAllowlist"},
               "role AlarmOpsBusAllowlist")


def policy_resource() -> tuple[str, dict]:
    return one({k: v for k, v in by_type(tcb.T, "AWS::IAM::ManagedPolicy").items()
                if v["Properties"].get("ManagedPolicyName") == "AlarmOpsBusAllowlist"}, "managed policy AlarmOpsBusAllowlist")


def rendered_docs(params: dict | None = None) -> dict:
    p = {**tcb.defaults(), "SamArtifactBucketName": "my-artifacts-bucket", **(params or {})}
    return tcb.rendered(tcb.Renderer(p))


def render_expr(node, params: dict | None = None):
    return tcb.Renderer({**tcb.defaults(), **(params or {})}).expr(node)


# ---------------------------------------------------------------- the inline code

class InlineCode(unittest.TestCase):
    def test_function_resource_shape(self):
        _, fn = one(by_type(tcb.T, "AWS::Lambda::Function"), "Lambda function in the bootstrap stack")
        self.assertIs(fn, sup.function_resource())
        p = fn["Properties"]
        self.assertEqual(p["FunctionName"], {"Fn::Sub": "${ResourcePrefix}-bus-allowlist"})
        self.assertEqual(p["Handler"], "index.handler")
        self.assertRegex(p["Runtime"], r"^python3\.\d+$")
        getatt = p["Role"]["Fn::GetAtt"]
        self.assertEqual(getatt if isinstance(getatt, list) else getatt.split("."), [role_resource()[0], "Arn"])
        self.assertEqual(list(p["Role"]), ["Fn::GetAtt"])
        self.assertEqual(set(p["Environment"]["Variables"]), {"BUS_NAME", "PARTITION", "CENTRAL_ACCOUNT_ID", "DENY_ACCOUNT_IDS"})
        env = p["Environment"]["Variables"]
        self.assertEqual(env["BUS_NAME"], {"Ref": "BusName"})
        self.assertEqual(env["PARTITION"], {"Ref": "AWS::Partition"})
        self.assertEqual(env["CENTRAL_ACCOUNT_ID"], {"Ref": "AWS::AccountId"})

    def test_zipfile_length_is_within_the_inline_limit(self):
        self.assertLessEqual(len(sup.zipfile_code()), 4096)

    def test_the_inline_code_has_no_literal_arn_prefix_and_builds_arns_with_join(self):
        code = sup.zipfile_code()
        self.assertNotIn("arn:", code)
        self.assertIsNotNone(re.search(r"""(['"]):\1\.join\b""", code), "ARNs must be built by a ':'.join function")

    def test_the_portability_test_is_unchanged_and_checks_the_zipfile(self):
        src = inspect.getsource(tcb.Portability.test_no_account_region_or_literal_partition)
        self.assertEqual(hashlib.sha256(src.encode()).hexdigest(), PORTABILITY_TEST_SHA256,
                         "Portability.test_no_account_region_or_literal_partition must not be edited to make room for the code")
        self.assertIn("self.strings(RES)", src)
        strings = list(tcb.Portability("test_no_account_region_or_literal_partition").strings(tcb.RES))
        self.assertIn(sup.zipfile_code(), strings, "the walk over Resources must reach Code.ZipFile")

    def test_the_portability_test_passes_on_the_template(self):
        import unittest as u
        suite = u.TestSuite([tcb.Portability("test_no_account_region_or_literal_partition")])
        result = u.TestResult()
        suite.run(result)
        self.assertEqual((result.errors, result.failures), ([], []))

    def test_the_regexes_are_the_ones_of_the_portability_test(self):
        src = inspect.getsource(tcb.Portability.test_no_account_region_or_literal_partition)
        for rx in (RX_ACCOUNT, RX_REGION, RX_PARTITION):
            self.assertIn(rx.pattern, src)

    def test_original_zipfile_trips_none_of_the_three_regexes(self):
        self.assertEqual(portability_hits(sup.zipfile_code()), {"account": False, "region": False, "partition": False})

    def test_negative_control_each_forbidden_literal_trips_its_own_regex(self):
        code = sup.zipfile_code()
        for needle, key in (("arn:aws:iam::x", "partition"), ("123456789012", "account"), ("ap-northeast-2", "region")):
            with self.subTest(inserted=needle):
                hits = portability_hits(code + f"\n# {needle}\n")
                self.assertTrue(hits[key], hits)
        for needle in ("arn:aws-cn:", "arn::"):
            self.assertTrue(portability_hits(code + f"\n# {needle}\n")["partition"], needle)
        self.assertFalse(portability_hits(code + "\n# arn:${AWS::Partition}:\n")["partition"])

    def test_central_yaml_has_no_bus_allowlist_function(self):
        central = tcb._load(CENTRAL)
        for lid, r in central["Resources"].items():
            with self.subTest(resource=lid):
                if r["Type"] in ("AWS::Lambda::Function", "AWS::Serverless::Function"):
                    self.assertNotIn("bus-allowlist", json.dumps(r["Properties"].get("FunctionName", "")))
                    self.assertNotIn("BusAllowlist", lid)
                    self.assertNotIn("InlineCode", r["Properties"])
                    self.assertNotIn("ZipFile", json.dumps(r["Properties"].get("Code", "")))
                if r["Type"] == "AWS::IAM::Role":
                    self.assertNotEqual(r["Properties"].get("RoleName"), "AlarmOpsBusAllowlist")
        self.assertEqual([k for k, v in central["Resources"].items() if v["Type"] == "AWS::Lambda::Function"
                          and "bus-allowlist" in json.dumps(v)], [])


# ---------------------------------------------------------------- the dedicated role, policy and log group

class DedicatedRole(unittest.TestCase):
    def test_role_shape(self):
        lid, role = role_resource()
        p = role["Properties"]
        self.assertEqual(p["Path"], "/")
        self.assertNotIn("Policies", p, "no inline policy: ISMS-P audit wants managed policy versions")
        self.assertNotIn("PermissionsBoundary", p)
        self.assertEqual(p["ManagedPolicyArns"], [{"Ref": policy_resource()[0]}])
        self.assertLessEqual(p.get("MaxSessionDuration", 3600), 3600)

    def test_trust_is_lambda_only_with_source_account(self):
        _, role = role_resource()
        doc = role["Properties"]["AssumeRolePolicyDocument"]
        (st,) = doc["Statement"]
        self.assertEqual(st["Effect"], "Allow")
        self.assertEqual(st["Action"], "sts:AssumeRole")
        self.assertEqual(st["Principal"], {"Service": "lambda.amazonaws.com"})
        cond = render_expr(st["Condition"])
        self.assertEqual(list(cond), ["StringEquals"])
        self.assertEqual(cond["StringEquals"], {"aws:SourceAccount": ACCOUNT})

    def test_role_is_retained(self):
        _, role = role_resource()
        self.assertEqual(role["DeletionPolicy"], "Retain")
        self.assertEqual(role["UpdateReplacePolicy"], "Retain")

    def test_log_group_is_retained_for_a_year(self):
        (lid, lg), = [(k, v) for k, v in by_type(tcb.T, "AWS::Logs::LogGroup").items()]
        self.assertEqual(lg["Properties"]["LogGroupName"], {"Fn::Sub": "/aws/lambda/${ResourcePrefix}-bus-allowlist"})
        self.assertEqual(lg["Properties"]["RetentionInDays"], 365)
        self.assertEqual(lg["DeletionPolicy"], "Retain")
        self.assertEqual(lg["UpdateReplacePolicy"], "Retain")


class DedicatedPolicy(unittest.TestCase):
    def doc(self, params=None) -> dict:
        _, pol = policy_resource()
        return render_expr(pol["Properties"]["PolicyDocument"], params)

    def test_exactly_three_statements(self):
        doc = self.doc()
        self.assertEqual(doc["Version"], "2012-10-17")
        self.assertEqual([s["Sid"] for s in doc["Statement"]], ["EventsThisBus", "AssumeCustomerReader", "OwnLogs"])
        self.assertEqual({s["Effect"] for s in doc["Statement"]}, {"Allow"})

    def test_events_this_bus_only(self):
        st = {s["Sid"]: s for s in self.doc()["Statement"]}["EventsThisBus"]
        self.assertEqual(sorted(as_list(st["Action"])), ["events:DescribeEventBus", "events:PutPermission", "events:RemovePermission"])
        self.assertEqual(as_list(st["Resource"]), [BUS_ARN])
        self.assertNotIn("Condition", st)

    def test_assume_only_the_customer_reader_with_an_external_id(self):
        st = {s["Sid"]: s for s in self.doc()["Statement"]}["AssumeCustomerReader"]
        self.assertEqual(as_list(st["Action"]), ["sts:AssumeRole"])
        self.assertEqual(as_list(st["Resource"]), [f"arn:{PARTITION}:iam::*:role/AlarmOps-Reader"])
        self.assertEqual(st["Condition"], {"Null": {"sts:ExternalId": "false"}})

    def test_only_its_own_log_group(self):
        st = {s["Sid"]: s for s in self.doc()["Statement"]}["OwnLogs"]
        self.assertTrue(set(as_list(st["Action"])) <= {"logs:CreateLogStream", "logs:PutLogEvents"})
        self.assertIn("logs:PutLogEvents", as_list(st["Action"]))
        for r in as_list(st["Resource"]):
            self.assertIn(r, (LOG_GROUP_ARN, LOG_GROUP_ARN + ":*"))

    def test_no_other_action_or_resource(self):
        actions, resources = set(), set()
        for s in self.doc()["Statement"]:
            actions |= set(as_list(s["Action"]))
            resources |= set(as_list(s["Resource"]))
            self.assertNotIn("NotAction", s)
            self.assertNotIn("NotResource", s)
        self.assertEqual(actions, {"events:DescribeEventBus", "events:PutPermission", "events:RemovePermission", "sts:AssumeRole",
                                   "logs:CreateLogStream", "logs:PutLogEvents"})
        self.assertTrue(resources <= {BUS_ARN, f"arn:{PARTITION}:iam::*:role/AlarmOps-Reader", LOG_GROUP_ARN, LOG_GROUP_ARN + ":*"}, resources)
        self.assertFalse(any(r == "*" for r in resources))

    def test_names_follow_the_parameters(self):
        doc = self.doc({"ResourcePrefix": "zzz", "BusName": "bname"})
        blob = json.dumps(doc)
        self.assertNotIn("alarmops", blob)
        self.assertIn("zzz-bus-allowlist", blob)
        self.assertIn("event-bus/bname", blob)


# ---------------------------------------------------------------- the deploy role cannot touch the anchor

ANCHOR_CORE = (ROLE_ARN, POLICY_ARN, FUNCTION_ARN, LOG_GROUP_ARN)

# (action, resource) pairs an attacker holding the deploy role would try; every one must hit the unconditional Deny.
ATTEMPTS = (
    [(a, ROLE_ARN) for a in ("iam:UpdateAssumeRolePolicy", "iam:PutRolePolicy", "iam:AttachRolePolicy", "iam:DeleteRole",
                             "iam:DeleteRolePolicy", "iam:PutRolePermissionsBoundary", "iam:TagRole", "iam:UpdateRole",
                             "iam:DetachRolePolicy")]
    + [(a, POLICY_ARN) for a in ("iam:CreatePolicyVersion", "iam:SetDefaultPolicyVersion", "iam:DeletePolicy", "iam:DeletePolicyVersion")]
    + [(a, arn) for a in ("lambda:UpdateFunctionCode", "lambda:UpdateFunctionConfiguration", "lambda:DeleteFunction", "lambda:AddPermission",
                          "lambda:RemovePermission", "lambda:PutFunctionConcurrency", "lambda:TagResource", "lambda:PublishVersion",
                          "lambda:CreateAlias", "lambda:UpdateAlias")
       for arn in (FUNCTION_ARN, FUNCTION_ARN + ":live", FUNCTION_ARN + ":$LATEST")]
    + [(a, arn) for a in ("logs:DeleteLogGroup", "logs:PutRetentionPolicy", "logs:DeleteRetentionPolicy", "logs:AssociateKmsKey",
                          "logs:DeleteLogStream", "logs:PutLogEvents", "logs:PutResourcePolicy")
       for arn in (LOG_GROUP_ARN, LOG_GROUP_ARN + ":*", LOG_GROUP_ARN + ":log-stream:2026/12/14/[$LATEST]abc")]
)
UNRELATED = (
    ("iam:PutRolePolicy", f"arn:{PARTITION}:iam::{ACCOUNT}:role/AlarmOpsCentral-Engine"),
    ("iam:PutRolePolicy", ROLE_ARN + "X"),
    ("iam:PutRolePolicy", ROLE_ARN + "/sub"),
    ("iam:PutRolePolicy", f"arn:{PARTITION}:iam::111111111111:role/AlarmOpsBusAllowlist"),
    ("iam:PutRolePolicy", f"arn:{PARTITION}:iam::{ACCOUNT}:role/alarmops-central-AlarmEngineFunctionRole-ABC"),
    ("iam:CreatePolicyVersion", f"arn:{PARTITION}:iam::{ACCOUNT}:policy/AlarmOpsDeployBus"),
    ("iam:CreatePolicyVersion", POLICY_ARN + "2"),
    ("lambda:UpdateFunctionCode", f"arn:{PARTITION}:lambda:{REGION}:{ACCOUNT}:function:alarmops-alarm-engine"),
    ("lambda:UpdateFunctionCode", FUNCTION_ARN + "-copy"),
    ("lambda:UpdateFunctionCode", FUNCTION_ARN.replace("alarmops-bus", "alarmops-xbus")),
    ("lambda:UpdateFunctionCode", f"arn:{PARTITION}:lambda:{REGION}:111111111111:function:alarmops-bus-allowlist"),
    ("logs:DeleteLogGroup", f"arn:{PARTITION}:logs:{REGION}:{ACCOUNT}:log-group:/aws/lambda/alarmops-alarm-engine"),
    ("logs:DeleteLogGroup", LOG_GROUP_ARN + "-copy"),
    ("logs:PutRetentionPolicy", f"arn:{PARTITION}:logs:{REGION}:{ACCOUNT}:log-group:/aws/lambda/alarmops-central-AlarmEngineFunction-x:*"),
    ("sqs:SendMessage", FUNCTION_ARN),                  # not an iam/lambda/logs action
    ("s3:PutObject", LOG_GROUP_ARN),
    ("events:PutRule", ROLE_ARN),
)


def denied(statement: dict, action: str, arn: str) -> bool:
    return (statement["Effect"] == "Deny"
            and any(glob(a, action) for a in as_list(statement["Action"]))
            and any(glob(r, arn) for r in as_list(statement["Resource"])))


class DenyAnchor(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.docs = rendered_docs()
        (cls.deny,) = [s for s in cls.docs["policy_central_iam"]["Statement"] if s.get("Sid") == "DenyBusAllowlistAnchor"]

    def test_statement_shape(self):
        d = self.deny
        self.assertEqual(d["Effect"], "Deny")
        self.assertEqual(sorted(as_list(d["Action"])), ["iam:*", "lambda:*", "logs:*"])
        for key in ("Condition", "NotAction", "NotResource", "Principal"):
            self.assertNotIn(key, d, "the Deny must be unconditional")

    def test_six_exact_arns(self):
        res = as_list(self.deny["Resource"])
        self.assertEqual(len(res), 6)
        self.assertEqual(len(set(res)), 6)
        for core in ANCHOR_CORE:
            self.assertIn(core, res)
        for extra in set(res) - set(ANCHOR_CORE):
            self.assertTrue(extra.startswith((FUNCTION_ARN + ":", LOG_GROUP_ARN + ":")), extra)
        for r in res:
            self.assertNotEqual(r, "*")
            self.assertFalse(r.endswith(("function:*", "log-group:*", "role/*", "policy/*")), r)

    def test_every_change_attempt_is_denied(self):
        for action, arn in ATTEMPTS:
            with self.subTest(action=action, arn=arn):
                self.assertTrue(denied(self.deny, action, arn))

    def test_unrelated_calls_are_not_denied_by_it(self):
        for action, arn in UNRELATED:
            with self.subTest(action=action, arn=arn):
                self.assertFalse(denied(self.deny, action, arn))

    def test_negative_control_a_missing_arn_lets_an_attempt_through(self):
        crippled = {**self.deny, "Resource": [r for r in as_list(self.deny["Resource"]) if r != LOG_GROUP_ARN + ":*"]}
        missed = [(a, r) for a, r in ATTEMPTS if not denied(crippled, a, r)]
        self.assertTrue(missed, "the attempt list must notice a Deny that lacks the log group :* entry")
        crippled = {**self.deny, "Action": ["iam:*", "lambda:*"]}
        self.assertTrue([1 for a, r in ATTEMPTS if not denied(crippled, a, r)])

    def test_no_allow_of_any_deploy_policy_matches_the_dedicated_role_or_policy(self):
        mutating = {
            ROLE_ARN: ("iam:UpdateAssumeRolePolicy", "iam:PutRolePolicy", "iam:AttachRolePolicy", "iam:DetachRolePolicy", "iam:DeleteRole",
                       "iam:DeleteRolePolicy", "iam:PutRolePermissionsBoundary", "iam:TagRole", "iam:UntagRole", "iam:UpdateRole",
                       "iam:CreateRole", "iam:PassRole"),
            POLICY_ARN: ("iam:CreatePolicyVersion", "iam:SetDefaultPolicyVersion", "iam:DeletePolicy", "iam:DeletePolicyVersion"),
        }
        for key in ("policy_central_cfn", "policy_central_iam", "policy_central_services", "policy_bus"):
            for st in self.docs[key]["Statement"]:
                if st["Effect"] != "Allow":
                    continue
                for arn, actions in mutating.items():
                    for action in actions:
                        if any(glob(a, action) for a in as_list(st["Action"])):
                            with self.subTest(policy=key, sid=st["Sid"], action=action):
                                self.assertFalse(any(glob(r, arn) for r in as_list(st["Resource"])), (st["Sid"], action, arn))

    def test_pass_role_statement_is_unchanged(self):
        (st,) = [s for s in self.docs["policy_central_iam"]["Statement"] if s.get("Sid") == "IamPassRoleToLambdaOnly"]
        self.assertEqual(st, {
            "Sid": "IamPassRoleToLambdaOnly",
            "Effect": "Allow",
            "Action": "iam:PassRole",
            "Resource": [f"arn:{PARTITION}:iam::{ACCOUNT}:role/AlarmOpsCentral-Engine",
                         f"arn:{PARTITION}:iam::{ACCOUNT}:role/alarmops-central-*FunctionRole-*"],
            "Condition": {"StringEquals": {"iam:PassedToService": "lambda.amazonaws.com"}},
        })
        for r in as_list(st["Resource"]):
            self.assertFalse(glob(r, ROLE_ARN))

    def test_the_engine_boundary_cannot_assume_the_dedicated_role(self):
        boundary = self.docs["boundary"]["Statement"]
        assume = [s for s in boundary if s["Effect"] == "Allow" and "sts:AssumeRole" in as_list(s["Action"])]
        self.assertTrue(assume)
        for st in assume:
            for r in as_list(st["Resource"]):
                self.assertFalse(glob(r, ROLE_ARN), (st["Sid"], r))
        # sanity: the same check does see the customer Reader role
        (cust,) = [s for s in boundary if s["Sid"] == "AssumeCustomerRoles"]
        self.assertTrue(any(glob(r, f"arn:{PARTITION}:iam::{ACCOUNT}:role/AlarmOps-Reader") for r in as_list(cust["Resource"])))

    def test_the_engine_role_of_central_yaml_cannot_assume_the_dedicated_role(self):
        for st in engine_statements():
            if st["Effect"] == "Allow" and "sts:AssumeRole" in as_list(st["Action"]):
                res = render_sub(st["Resource"])
                for r in as_list(res):
                    self.assertFalse(glob(r, ROLE_ARN), (st["Sid"], r))


def render_sub(node, params: dict | None = None):
    p = {"AWS::Partition": PARTITION, "AWS::Region": REGION, "AWS::AccountId": ACCOUNT, "ResourcePrefix": "alarmops", **(params or {})}
    if isinstance(node, dict) and set(node) == {"Fn::Sub"}:
        return re.sub(r"\$\{([^}]+)\}", lambda m: p[m.group(1)], node["Fn::Sub"])
    if isinstance(node, list):
        return [render_sub(n, params) for n in node]
    return node


def engine_statements() -> list[dict]:
    # [기존 기대 변경] #135 PR-3: the engine role is no longer in central.yaml; it lives in central-bootstrap.yaml.
    role = tcb.RES["CentralRole"]
    assert role["Properties"]["RoleName"] == "AlarmOpsCentral-Engine"
    out = []
    for pol in role["Properties"]["Policies"]:
        for st in pol["PolicyDocument"]["Statement"]:
            if isinstance(st, dict) and "Fn::If" in st:
                st = st["Fn::If"][1]
            if isinstance(st, dict) and "Effect" in st:
                out.append(st)
    return out


# ---------------------------------------------------------------- invoke right

class InvokeRight(unittest.TestCase):
    def test_boundary_adds_one_invoke_on_the_exact_function(self):
        boundary = rendered_docs()["boundary"]["Statement"]
        lam = [s for s in boundary if any(a.startswith("lambda:") for a in as_list(s.get("Action")))]
        self.assertEqual(len(lam), 1, lam)
        (st,) = lam
        self.assertEqual(st["Effect"], "Allow")
        self.assertEqual(as_list(st["Action"]), ["lambda:InvokeFunction"])
        self.assertEqual(as_list(st["Resource"]), [FUNCTION_ARN])
        self.assertNotIn("Condition", st)

    def test_boundary_has_no_events_action(self):
        for st in rendered_docs()["boundary"]["Statement"]:
            for a in as_list(st.get("Action")) + as_list(st.get("NotAction")):
                self.assertFalse(a.lower().startswith("events:"), (st["Sid"], a))

    def test_boundary_template_resource_is_the_exact_sub(self):
        lam = [s for s in tcb.RES["RoleBoundaryPolicy"]["Properties"]["PolicyDocument"]["Statement"]
               if "lambda:InvokeFunction" in as_list(s["Action"])]
        self.assertEqual([s["Resource"] for s in lam], [{"Fn::Sub": FUNCTION_SUB}])

    def test_engine_role_gets_the_same_single_invoke_and_no_bus_policy_rights(self):
        sts = engine_statements()
        lam = [s for s in sts if any(a.startswith("lambda:") for a in as_list(s["Action"]))]
        self.assertEqual(len(lam), 1, lam)
        (st,) = lam
        self.assertEqual(st["Effect"], "Allow")
        self.assertEqual(as_list(st["Action"]), ["lambda:InvokeFunction"])
        self.assertEqual(st["Resource"], {"Fn::Sub": FUNCTION_SUB})
        for s in sts:
            for a in as_list(s["Action"]):
                self.assertNotIn(a.lower(), ("events:putpermission", "events:removepermission", "events:describeeventbus", "events:*", "*"))

    def test_the_engine_function_is_told_the_function_name(self):
        env = tcb._load(CENTRAL)["Resources"]["AlarmEngineFunction"]["Properties"]["Environment"]["Variables"]
        self.assertEqual(env["BUS_ALLOWLIST_FUNCTION"], {"Fn::Sub": "${ResourcePrefix}-bus-allowlist"})


# ---------------------------------------------------------------- customer stack

C = tcb._load(CUSTOMER)
CENTRAL_ENGINE = "arn:aws:iam::999988887777:role/AlarmOpsCentral-Engine"


def ev(node, params, partition="aws"):
    """Tiny CloudFormation evaluator: Ref, Fn::Sub (string or [string, map]), Fn::Select, Fn::Split, Fn::Join."""
    pseudo = {"AWS::Partition": partition}
    if isinstance(node, str):
        return node
    if isinstance(node, list):
        return [ev(n, params, partition) for n in node]
    (k, v), = node.items()
    if k == "Ref":
        return pseudo[v] if v in pseudo else params[v]
    if k == "Fn::Sub":
        tmpl, local = (v, {}) if isinstance(v, str) else (v[0], {a: ev(b, params, partition) for a, b in v[1].items()})
        return re.sub(r"\$\{([^}]+)\}", lambda m: local[m.group(1)] if m.group(1) in local else ev({"Ref": m.group(1)}, params, partition), tmpl)
    if k == "Fn::Select":
        return ev(v[1], params, partition)[int(v[0])]
    if k == "Fn::Split":
        return ev(v[1], params, partition).split(v[0])
    if k == "Fn::Join":
        return v[0].join(ev(v[1], params, partition))
    raise ValueError(f"unsupported {k}")


class CustomerReaderTrust(unittest.TestCase):
    def trust(self, role):
        return C["Resources"][role]["Properties"]["AssumeRolePolicyDocument"]["Statement"]

    def test_reader_trusts_the_engine_and_the_dedicated_role_in_one_statement(self):
        (st,) = self.trust("ReaderRole")
        self.assertEqual(st["Effect"], "Allow")
        self.assertEqual(st["Action"], "sts:AssumeRole")
        self.assertEqual(list(st["Principal"]), ["AWS"])
        for partition, engine in (("aws", CENTRAL_ENGINE), ("aws-cn", CENTRAL_ENGINE.replace("arn:aws:", "arn:aws-cn:"))):
            with self.subTest(partition=partition):
                principals = ev(st["Principal"]["AWS"], {"CentralRoleArn": engine}, partition)
                self.assertIsInstance(principals, list)
                self.assertEqual(len(principals), 2)
                self.assertEqual(set(principals), {engine, engine.split(":role/")[0] + ":role/AlarmOpsBusAllowlist"})

    def test_the_dedicated_role_arn_comes_from_the_central_role_account(self):
        (st,) = self.trust("ReaderRole")
        other = "arn:aws:iam::123456789012:role/Whatever-Name"
        principals = ev(st["Principal"]["AWS"], {"CentralRoleArn": other})
        self.assertEqual(set(principals), {other, "arn:aws:iam::123456789012:role/AlarmOpsBusAllowlist"})

    def test_reader_external_id_condition_is_unchanged(self):
        (st,) = self.trust("ReaderRole")
        self.assertEqual(st["Condition"], {"StringEquals": {"sts:ExternalId": {"Ref": "ExternalId"}}})

    def test_other_roles_still_trust_one_role_only(self):
        for role, param in (("AlarmWriterRole", "CentralRoleArn"), ("TagWriterRole", "CentralRoleArn"), ("RemediatorRole", "RemediatorCallerRoleArn")):
            with self.subTest(role=role):
                (st,) = self.trust(role)
                self.assertEqual(st["Principal"], {"AWS": {"Ref": param}})
                self.assertEqual(st["Condition"], {"StringEquals": {"sts:ExternalId": {"Ref": "ExternalId"}}})
                self.assertEqual(st["Action"], "sts:AssumeRole")

    def test_parameter_list_is_unchanged(self):
        self.assertEqual(list(C["Parameters"]), ["CentralRoleArn", "ExternalId", "CentralEventBusArn", "RemediatorCallerRoleArn",
                                                 "PermissionsBoundaryArn", "EnableAlarmWriter", "EnableTagWriter", "EnableRemediator",
                                                 "AlarmScope"])

    def test_no_account_root_principal(self):
        for role in ("ReaderRole", "AlarmWriterRole", "TagWriterRole", "RemediatorRole"):
            self.assertNotIn(":root", json.dumps(C["Resources"][role]["Properties"]["AssumeRolePolicyDocument"]))


# ---------------------------------------------------------------- central-bus.yaml

class CentralBusStack(unittest.TestCase):
    def test_no_allow_list_parameter_condition_or_policy_resource(self):
        b = tcb._load(BUS)
        self.assertNotIn("AllowedAccountIds", b.get("Parameters", {}))
        self.assertNotIn("HasAllowedAccounts", b.get("Conditions", {}) or {})
        self.assertEqual([k for k, v in b["Resources"].items() if v["Type"] == "AWS::Events::EventBusPolicy"], [])
        text = BUS.read_text(encoding="utf-8")
        self.assertNotIn("HasAllowedAccounts", text)
        self.assertNotIn("AWS::Events::EventBusPolicy", text)

    def test_bus_and_outputs_stay(self):
        b = tcb._load(BUS)
        self.assertEqual([v["Type"] for v in b["Resources"].values()], ["AWS::Events::EventBus"])
        self.assertIn("CentralBusArn", b["Outputs"])
        self.assertIn("BusName", b["Outputs"])
        self.assertIn("BusName", b["Parameters"])


# ---------------------------------------------------------------- workflow and CI

class Workflow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = WORKFLOW.read_text(encoding="utf-8")
        cls.wf = yaml.safe_load(cls.text)
        cls.on = cls.wf.get("on", cls.wf.get(True))

    def test_actions(self):
        opts = self.on["workflow_dispatch"]["inputs"]["action"]["options"]
        self.assertEqual(sorted(opts), ["add", "migrate", "remove"])
        self.assertEqual(len(opts), 3)

    def test_migrate_needs_no_account_so_those_inputs_are_not_required(self):
        inputs = self.on["workflow_dispatch"]["inputs"]
        for name in ("account_id", "confirm"):
            self.assertFalse(inputs[name].get("required", False), name)

    def test_it_never_updates_the_stack(self):
        code = "\n".join(l for l in self.text.splitlines() if not l.strip().startswith("#")).lower()
        for needle in ("update-stack", "updatestack", "stack-update-complete"):
            self.assertNotIn(needle, code)

    def test_it_writes_the_policy_with_the_shared_script(self):
        self.assertIn("bus-policy.mjs", self.text)
        self.assertIn("put-permission", self.text)

    def test_environment_main_only_and_concurrency_are_unchanged(self):
        for name, job in self.wf["jobs"].items():
            with self.subTest(job=name):
                self.assertEqual(job["environment"], "central-bus")
                self.assertEqual(job["if"], "github.ref == 'refs/heads/main'")
        # [기존 기대 변경 #467] was: concurrency equals {"group": "bus-allowlist", ...}. A re-run now gets its own group so it
        # cannot push out the waiting run, so only a first attempt must evaluate to the fixed name.
        self.assertEqual(set(self.wf["concurrency"]), {"group", "cancel-in-progress"})
        context = github("workflow_dispatch", attempt=1)
        context["github"]["workflow"], context["inputs"] = "bus-allowlist", {}
        self.assertEqual(render(self.wf["concurrency"]["group"], context), "bus-allowlist")
        self.assertIs(self.wf["concurrency"]["cancel-in-progress"], False)
        self.assertIn("CENTRAL_BUS_DEPLOY_ROLE_ARN", self.text)
        self.assertEqual(self.wf["permissions"], {"contents": "read"})

    def test_only_the_manual_trigger(self):
        self.assertEqual(list(self.on), ["workflow_dispatch"])


def script_test_lists(ci):
    """job name -> tokens of the `node --test` line that runs the .github/scripts tests (one line per job at most)."""
    out = {}
    for name, job in ci["jobs"].items():
        for s in job.get("steps", []):
            run = str(s.get("run", ""))
            if "node --test" in run and ".github/scripts/" in run:
                assert name not in out, f"two script test lines in {name}"
                out[name] = run.split()
    return out


class CiLists(unittest.TestCase):
    # [기존 기대 변경 #450] the script tests run in one job only: the bus tests belong to the infra job, not to db.
    def test_bus_policy_test_is_in_the_infra_node_test_list_only(self):
        ci = yaml.safe_load(CI.read_text(encoding="utf-8"))
        lists = script_test_lists(ci)
        self.assertEqual(sorted(lists), ["db", "infra"], "the two node --test lists of ci.yml")
        self.assertIn(".github/scripts/bus-policy.test.mjs", lists["infra"])
        self.assertNotIn(".github/scripts/bus-policy.test.mjs", lists["db"])


if __name__ == "__main__":
    unittest.main()
