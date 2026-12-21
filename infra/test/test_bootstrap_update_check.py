"""#135 PR-2c: .github/scripts/bootstrap_update_check.py, the offline checker for the first ordinary bootstrap update.

The update changes VercelOidcProviderArn and VercelTeamSlug of `alarmops-central-bootstrap` to the values of
`alarmops-central` and must change nothing else. A person runs the AWS CLI; this tool only reads the JSON the CLI printed
(no AWS call, no network) and answers PASS (exit 0) or FAIL (exit 1). Wrong usage is exit 2 (argparse).

Interface the tests pin (the doc section GO-LIVE 4-1 step 10 uses exactly these flags):

  bootstrap_update_check.py params    --template T --bootstrap B --central C --write-args F [--all-previous]
  bootstrap_update_check.py changeset --change-set CS --trust H1 [--expect-change LogicalId:Action ...]
  bootstrap_update_check.py drift     --drifts D

  T  CloudFormation template (YAML); only the key names under Parameters are read.
  B, C  `aws cloudformation describe-stacks` JSON of alarmops-central-bootstrap / alarmops-central
        ({"Stacks": [{StackStatus, Parameters: [{ParameterKey, ParameterValue}], Outputs: [{OutputKey, OutputValue}]}]}).
  F  written only on PASS: a JSON list for `--parameters file://F`. Removed (also a stale one) on FAIL.
  CS `aws cloudformation describe-change-set --include-property-values` JSON.
  H1 the saved trust policy of VercelConsoleRole (h1-AlarmOpsCentral-VercelConsole-trust.json).
  D  `aws cloudformation describe-stack-resource-drifts` JSON (no --query).

Output rule: stdout and stderr carry key names and PASS/FAIL only, never a 12-digit account ID, team slug, project name or
secret name from the inputs. Every call below is checked for that.

The expected values come from the #135 12/18 decision comments and the task criteria, not from the tool's output.
Offline; needs PyYAML only to read the real template. Run from the repo root:  python3 -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import ast
import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / ".github" / "scripts" / "bootstrap_update_check.py"
REAL_TEMPLATE = REPO / "infra" / "aws" / "central-bootstrap.yaml"

ACCT = "123456789012"
SLUG = "acme-leak-team"
PROJECT = "proj-leak-xyz"
SECRET = "leak/engine-secret"
BUCKET = "leak-sam-bucket-77"
LEAKS = (ACCT, SLUG, PROJECT, SECRET, BUCKET, "leak.example")

PARAMS16 = ["GitHubOidcProviderArn", "GitHubRepo", "VercelTeamSlug", "VercelOidcProviderArn", "SamArtifactBucketName",
            "CentralStackName", "BusStackName", "BusName", "ResourcePrefix", "PermissionsBoundaryName",
            "BusAllowlistDenyAccountIds", "EngineDbSecretName", "RemediationExecution", "VercelProjectName",
            "SesIdentityArn", "SesFromAddress"]
VERCEL2 = ["VercelOidcProviderArn", "VercelTeamSlug"]
NON_VERCEL_SYNC = ["EngineDbSecretName", "RemediationExecution", "VercelProjectName", "SesIdentityArn", "SesFromAddress",
                   "ResourcePrefix", "PermissionsBoundaryName"]
SYNC9 = NON_VERCEL_SYNC + ["VercelTeamSlug", "VercelOidcProviderArn"]
ROLE_OUTPUTS = {"CentralRoleArn": "AlarmOpsCentral-Engine", "RemediatorCallerRoleArn": "AlarmOpsCentral-RemediatorCaller",
                "VercelConsoleRoleArn": "AlarmOpsCentral-VercelConsole"}

GLOBAL_ARN = f"arn:aws:iam::{ACCT}:oidc-provider/oidc.vercel.com"
TEAM_ARN = f"{GLOBAL_ARN}/{SLUG}"

SHARED = {
    "EngineDbSecretName": SECRET,
    "RemediationExecution": "false",
    "VercelProjectName": PROJECT,
    "SesIdentityArn": f"arn:aws:ses:ap-northeast-2:{ACCT}:identity/leak.example",
    "SesFromAddress": "noreply@leak.example",
    "ResourcePrefix": "alarmops",
    "PermissionsBoundaryName": "AlarmOpsCentral-RoleBoundary",
}


def template_text(names=PARAMS16) -> str:
    return "AWSTemplateFormatVersion: '2010-09-09'\nParameters:\n" + "".join(f"  {n}:\n    Type: String\n" for n in names) + \
        "Resources:\n  Dummy:\n    Type: AWS::SNS::Topic\n"


BOOT_STACK, CENTRAL_STACK = "alarmops-central-bootstrap", "alarmops-central"


def stack(status, params: dict, outputs: dict | None = None, name: str = "x") -> dict:
    s = {"StackName": name, "StackStatus": status,
         "Parameters": [{"ParameterKey": k, "ParameterValue": v} for k, v in params.items()]}
    if outputs is not None:
        s["Outputs"] = [{"OutputKey": k, "OutputValue": v} for k, v in outputs.items()]
    return {"Stacks": [s]}


def role_arns() -> dict:
    return {k: f"arn:aws:iam::{ACCT}:role/{v}" for k, v in ROLE_OUTPUTS.items()}


def central_params() -> dict:
    return {**SHARED, "VercelTeamSlug": SLUG, "VercelOidcProviderArn": TEAM_ARN, "CentralStackName": "alarmops-central"}


def bootstrap_params() -> dict:
    """The state after IMPORT H2 (12/18): bootstrap holds the Global provider ARN, the other SYNC keys equal central."""
    p = {k: f"v-{k}" for k in PARAMS16}
    p.update(SHARED)
    p.update({"VercelOidcProviderArn": GLOBAL_ARN, "VercelTeamSlug": "", "SamArtifactBucketName": BUCKET,
              "CentralStackName": "alarmops-central", "GitHubOidcProviderArn": ""})
    return p


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())

    def write(self, name: str, content) -> Path:
        p = self.tmp / name
        p.write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")
        return p

    def run_tool(self, *args) -> subprocess.CompletedProcess:
        cp = subprocess.run([sys.executable, "-I", str(TOOL), *map(str, args)], capture_output=True, text=True)
        out = cp.stdout + cp.stderr
        for leak in LEAKS:
            self.assertNotIn(leak, out, f"tool output leaks an input value: {leak!r}")
        return cp


class ToolShape(Base):
    def test_the_tool_exists_where_go_live_runs_it(self):
        self.assertTrue(TOOL.is_file(), str(TOOL))

    def test_source_imports_no_process_network_or_aws_module(self):
        tree = ast.parse(TOOL.read_text(encoding="utf-8"))
        names = set()
        for n in ast.walk(tree):
            if isinstance(n, ast.Import):
                names |= {a.name.split(".")[0] for a in n.names}
            elif isinstance(n, ast.ImportFrom) and n.module:
                names.add(n.module.split(".")[0])
        self.assertEqual(names & {"subprocess", "socket", "urllib", "boto3"}, set())

    def test_missing_arguments_are_exit_2(self):
        self.assertEqual(self.run_tool().returncode, 2)
        for cmd in ("params", "changeset", "drift"):
            with self.subTest(cmd=cmd):
                self.assertEqual(self.run_tool(cmd).returncode, 2)
        t = self.write("t.yaml", template_text())
        b = self.write("b.json", stack("IMPORT_COMPLETE", bootstrap_params()))
        c = self.write("c.json", stack("UPDATE_COMPLETE", central_params(), role_arns()))
        # each required option missing in turn
        full = {"--template": t, "--bootstrap": b, "--central": c, "--write-args": self.tmp / "F.json"}
        for drop in full:
            with self.subTest(missing=drop):
                args = ["params"] + [x for k, v in full.items() if k != drop for x in (k, v)]
                self.assertEqual(self.run_tool(*args).returncode, 2)
        self.assertEqual(self.run_tool("changeset", "--change-set", self.write("cs.json", {})).returncode, 2)  # no --trust
        self.assertEqual(self.run_tool("changeset", "--trust", self.write("h.json", {})).returncode, 2)  # no --change-set


class ParamsBase(Base):
    def go(self, *, bootstrap=None, central=None, template=None, status_b="IMPORT_COMPLETE", status_c="UPDATE_COMPLETE",
           all_previous=False, bootstrap_text=None, central_text=None, prior=True, boot_outputs=None, central_outputs=None):
        b = bootstrap if bootstrap is not None else bootstrap_params()
        c = central if central is not None else central_params()
        self.F = self.tmp / "F.json"
        if prior:
            self.F.write_text("stale", encoding="utf-8")
        elif self.F.exists():
            self.F.unlink()
        bf = self.write("b.json", bootstrap_text if bootstrap_text is not None else stack(status_b, b, boot_outputs, BOOT_STACK))
        cf = self.write("c.json", central_text if central_text is not None else
                        stack(status_c, c, role_arns() if central_outputs is None else central_outputs, CENTRAL_STACK))
        tf = self.write("t.yaml", template if template is not None else template_text())
        args = ["params", "--template", tf, "--bootstrap", bf, "--central", cf, "--write-args", self.F]
        if all_previous:
            args.append("--all-previous")
        return self.run_tool(*args)

    def written(self):
        return json.loads(self.F.read_text(encoding="utf-8"))

    def assert_fail(self, cp):
        self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)
        self.assertFalse(self.F.exists(), "a failed run must leave no args file (also deletes a stale one)")


class ParamsDefaultMode(ParamsBase):
    def test_global_bootstrap_and_same_account_team_central_passes_and_writes_the_file(self):
        cp = self.go()
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)
        entries = self.written()
        self.assertEqual(len(entries), 16)
        self.assertEqual(sorted(e["ParameterKey"] for e in entries), sorted(PARAMS16))
        by = {e["ParameterKey"]: e for e in entries}
        self.assertEqual(by["VercelOidcProviderArn"], {"ParameterKey": "VercelOidcProviderArn", "ParameterValue": TEAM_ARN})
        self.assertEqual(by["VercelTeamSlug"], {"ParameterKey": "VercelTeamSlug", "ParameterValue": SLUG})
        for k in set(PARAMS16) - set(VERCEL2):
            with self.subTest(key=k):
                self.assertEqual(by[k], {"ParameterKey": k, "UsePreviousValue": True})

    def test_stale_file_is_replaced_on_pass(self):
        self.assertEqual(self.go(prior=True).returncode, 0)
        self.assertIsInstance(self.written(), list)

    def test_works_without_a_prior_file(self):
        self.assertEqual(self.go(prior=False).returncode, 0)
        self.assertTrue(self.F.exists())

    def test_real_template_parameter_names_pass(self):
        # ties the fake 16 names to the real template: the tool must read the real file (with !Sub etc.) and find the same set
        self.assertEqual(self.go(template=REAL_TEMPLATE.read_text(encoding="utf-8")).returncode, 0)

    def test_allowed_states(self):
        for sb in ("CREATE_COMPLETE", "UPDATE_COMPLETE", "IMPORT_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"):
            with self.subTest(bootstrap=sb):
                self.assertEqual(self.go(status_b=sb).returncode, 0)
        for sc in ("CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"):
            with self.subTest(central=sc):
                self.assertEqual(self.go(status_c=sc).returncode, 0)

    def test_bootstrap_state_outside_the_set_fails(self):
        for sb in ("UPDATE_IN_PROGRESS", "ROLLBACK_COMPLETE", "UPDATE_ROLLBACK_FAILED", "UPDATE_FAILED", "IMPORT_ROLLBACK_COMPLETE",
                   "CREATE_FAILED", "UPDATE_COMPLETE_CLEANUP_IN_PROGRESS", "DELETE_COMPLETE"):
            with self.subTest(bootstrap=sb):
                self.assert_fail(self.go(status_b=sb))

    def test_central_state_outside_the_set_fails(self):
        for sc in ("IMPORT_COMPLETE", "UPDATE_IN_PROGRESS", "UPDATE_ROLLBACK_FAILED", "ROLLBACK_COMPLETE", "UPDATE_FAILED"):
            with self.subTest(central=sc):
                self.assert_fail(self.go(status_c=sc))

    def test_each_non_vercel_sync_key_that_differs_fails(self):
        for k in NON_VERCEL_SYNC:
            with self.subTest(key=k):
                b = bootstrap_params()
                b[k] = b[k] + "-other"
                self.assert_fail(self.go(bootstrap=b))

    def test_empty_central_vercel_values_fail(self):
        for k in VERCEL2:
            with self.subTest(key=k):
                c = central_params()
                c[k] = ""
                self.assert_fail(self.go(central=c))

    def test_central_team_path_that_differs_from_the_central_slug_fails(self):
        c = central_params()
        c["VercelTeamSlug"] = SLUG + "x"
        self.assert_fail(self.go(central=c))
        c = central_params()
        c["VercelOidcProviderArn"] = f"{GLOBAL_ARN}/other-team"
        self.assert_fail(self.go(central=c))

    def test_empty_bootstrap_provider_arn_fails(self):
        b = bootstrap_params()
        b["VercelOidcProviderArn"] = ""
        self.assert_fail(self.go(bootstrap=b))

    def test_template_and_bootstrap_key_sets_must_be_equal(self):
        self.assert_fail(self.go(template=template_text(PARAMS16 + ["NewKey"])))  # template has one more
        self.assert_fail(self.go(template=template_text(PARAMS16[:-1])))  # template has one fewer
        b = bootstrap_params()
        del b["BusName"]
        self.assert_fail(self.go(bootstrap=b))  # bootstrap stack lacks one
        b = bootstrap_params()
        b["Extra"] = "x"
        self.assert_fail(self.go(bootstrap=b))  # bootstrap stack has one more

    def test_broken_json_fails(self):
        self.assert_fail(self.go(bootstrap_text="{not json"))
        self.assert_fail(self.go(central_text="{\"Stacks\": ["))
        self.assert_fail(self.go(bootstrap_text=""))

    def test_missing_stack_in_the_json_fails(self):
        self.assert_fail(self.go(bootstrap_text={"Stacks": []}))
        self.assert_fail(self.go(central_text={}))

    def test_fail_without_prior_file_leaves_none(self):
        b = bootstrap_params()
        b["ResourcePrefix"] = "zz"
        cp = self.go(bootstrap=b, prior=False)
        self.assertEqual(cp.returncode, 1)
        self.assertFalse(self.F.exists())


class ParamsAllPrevious(ParamsBase):
    def after(self):
        """State after the update: bootstrap Vercel values equal central, the three role outputs exist and equal central."""
        b = bootstrap_params()
        b["VercelOidcProviderArn"] = TEAM_ARN
        b["VercelTeamSlug"] = SLUG
        return b

    def go_after(self, **kw):
        kw.setdefault("boot_outputs", role_arns())
        kw.setdefault("status_b", "UPDATE_COMPLETE")
        return self.go(all_previous=True, bootstrap=kw.pop("bootstrap", self.after()), **kw)

    def test_all_sixteen_keys_are_use_previous_value(self):
        cp = self.go_after()
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)
        entries = self.written()
        self.assertEqual(len(entries), 16)
        self.assertEqual(sorted(e["ParameterKey"] for e in entries), sorted(PARAMS16))
        for e in entries:
            self.assertEqual(e, {"ParameterKey": e["ParameterKey"], "UsePreviousValue": True})

    def test_each_sync_key_that_differs_fails(self):
        self.assertEqual(len(SYNC9), 9)
        for k in SYNC9:
            with self.subTest(key=k):
                b = self.after()
                b[k] = b[k] + "-other" if b[k] else "other"
                self.assert_fail(self.go_after(bootstrap=b))

    def test_the_old_global_provider_in_bootstrap_fails_here(self):
        # right after IMPORT the bootstrap value is Global: --all-previous would keep it, so it must not pass
        self.assert_fail(self.go_after(bootstrap=bootstrap_params()))

    def test_role_output_that_differs_from_central_fails(self):
        for k in ROLE_OUTPUTS:
            with self.subTest(output=k):
                out = role_arns()
                out[k] = out[k] + "x"
                self.assert_fail(self.go_after(boot_outputs=out))

    def test_failure_cases_of_default_mode_also_fail_here(self):
        for sb in ("UPDATE_IN_PROGRESS", "ROLLBACK_COMPLETE"):
            with self.subTest(bootstrap=sb):
                self.assert_fail(self.go_after(status_b=sb))
        self.assert_fail(self.go_after(central_text="{broken"))
        self.assert_fail(self.go_after(template=template_text(PARAMS16 + ["NewKey"])))


# ------------------------------------------------------------------------------------------------ changeset

H1_TRUST = {
    "Version": "2012-10-17",
    "Statement": [{
        "Effect": "Allow",
        "Principal": {"Federated": TEAM_ARN},
        "Action": "sts:AssumeRoleWithWebIdentity",
        "Condition": {"StringEquals": {
            f"oidc.vercel.com/{SLUG}:aud": f"https://vercel.com/{SLUG}",
            f"oidc.vercel.com/{SLUG}:sub": f"owner:{SLUG}:project:{PROJECT}:environment:production"}},
    }],
}
BEFORE_TRUST = json.loads(json.dumps(H1_TRUST).replace(f"/{SLUG}:", ":").replace(TEAM_ARN, GLOBAL_ARN))
ROLE_PROPS = {"RoleName": "AlarmOpsCentral-VercelConsole", "MaxSessionDuration": 3600, "Description": "console role",
              "PermissionsBoundary": f"arn:aws:iam::{ACCT}:policy/AlarmOpsCentral-RoleBoundary",
              "Policies": [{"PolicyName": "console", "PolicyDocument": {"Version": "2012-10-17", "Statement": []}}]}


def reordered(o):
    """Same JSON meaning, reversed key order."""
    if isinstance(o, dict):
        return {k: reordered(o[k]) for k in reversed(list(o))}
    if isinstance(o, list):
        return [reordered(x) for x in o]
    return o


def change(logical="VercelConsoleRole", action="Modify", replacement="False", targets=("AssumeRolePolicyDocument",),
           before_trust=None, after_trust=None, after_value=None, with_context=True, extra_after=None, trust_as_string=False):
    bt = BEFORE_TRUST if before_trust is None else before_trust
    at = H1_TRUST if after_trust is None else after_trust
    av = json.dumps(reordered(at), indent=4) if after_value is None else after_value  # whitespace and key order differ from H1
    ctx_before = {"Properties": {**ROLE_PROPS, "AssumeRolePolicyDocument": json.dumps(bt) if trust_as_string else bt}}
    ctx_after = {"Properties": {**ROLE_PROPS, "AssumeRolePolicyDocument": json.dumps(at) if trust_as_string else reordered(at),
                                **(extra_after or {})}}
    rc = {"Action": action, "LogicalResourceId": logical, "ResourceType": "AWS::IAM::Role", "Replacement": replacement,
          "Scope": ["Properties"],
          "Details": [{"Target": {"Attribute": "Properties", "Name": t, "RequiresRecreation": "Never",
                                  "BeforeValue": json.dumps(bt), "AfterValue": av, "AttributeChangeType": "Modify"},
                       "Evaluation": "Static", "ChangeSource": "DirectModification"} for t in targets]}
    rc["BeforeContext"] = json.dumps(ctx_before, indent=2)
    if with_context:  # False: only AfterContext is missing (a CLI too old for --include-property-values)
        rc["AfterContext"] = json.dumps(ctx_after, separators=(",", ":"))
    return {"Type": "Resource", "ResourceChange": rc}


def change_set(*changes, name="update-bootstrap-pr2c", status="CREATE_COMPLETE", execution="AVAILABLE") -> dict:
    return {"ChangeSetName": name, "StackName": "alarmops-central-bootstrap", "Status": status, "ExecutionStatus": execution,
            "Changes": list(changes)}


class Changeset(Base):
    def go(self, cs, *expect, trust=H1_TRUST, trust_file=True):
        cf = self.write("cs.json", cs)
        if trust_file:
            tf = self.write("h1-AlarmOpsCentral-VercelConsole-trust.json", trust)
        else:
            tf = self.tmp / "no-such-h1.json"
        args = ["changeset", "--change-set", cf, "--trust", tf]
        for e in expect:
            args += ["--expect-change", e]
        return self.run_tool(*args)

    def ok(self, cs, *expect, **kw):
        cp = self.go(cs, *expect, **kw)
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)

    def bad(self, cs, *expect, **kw):
        cp = self.go(cs, *expect, **kw)
        self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)
        return cp

    def test_the_expected_single_modify_passes(self):
        self.ok(change_set(change()), "VercelConsoleRole:Modify")

    def test_trust_inside_the_context_as_a_json_string_passes_too(self):
        self.ok(change_set(change(trust_as_string=True)), "VercelConsoleRole:Modify")

    def test_zero_changes_pass_with_or_without_the_expectation_list(self):
        self.ok(change_set())
        # an empty list of changes cannot satisfy an expectation: see test_an_expected_change_that_is_missing_fails

    def test_a_change_outside_the_list_fails(self):
        self.bad(change_set(change(), change(logical="DeployCentralRole")), "VercelConsoleRole:Modify")
        self.bad(change_set(change()))  # nothing expected, one change present

    def test_an_expected_change_that_is_missing_fails(self):
        self.bad(change_set(), "VercelConsoleRole:Modify")
        self.bad(change_set(change()), "VercelConsoleRole:Modify", "CentralRole:Modify")

    def test_replacement_true_or_conditional_fails(self):
        for rep in ("True", "Conditional"):
            with self.subTest(replacement=rep):
                self.bad(change_set(change(replacement=rep)), "VercelConsoleRole:Modify")

    def test_anchor_role_add_remove_import_fail_even_when_listed(self):
        for act in ("Add", "Remove", "Import"):
            for role in ("CentralRole", "RemediatorCallerRole", "VercelConsoleRole"):
                with self.subTest(action=act, role=role):
                    self.bad(change_set(change(logical=role, action=act)), f"{role}:{act}")

    def test_anchor_target_other_than_the_trust_policy_fails(self):
        for t in ("Policies", "PermissionsBoundary", "MaxSessionDuration", "Description"):
            with self.subTest(target=t):
                self.bad(change_set(change(targets=("AssumeRolePolicyDocument", t))), "VercelConsoleRole:Modify")
                self.bad(change_set(change(targets=(t,))), "VercelConsoleRole:Modify")

    def test_other_property_that_differs_between_before_and_after_context_fails(self):
        for extra in ({"MaxSessionDuration": 7200}, {"Description": "changed"}, {"Tags": [{"Key": "a", "Value": "b"}]},
                      {"PermissionsBoundary": f"arn:aws:iam::{ACCT}:policy/Other"}):
            with self.subTest(extra=sorted(extra)):
                self.bad(change_set(change(extra_after=extra)), "VercelConsoleRole:Modify")

    def test_missing_after_context_fails_and_points_to_the_cli_update(self):
        cp = self.bad(change_set(change(with_context=False)), "VercelConsoleRole:Modify")
        self.assertIn("CLI", cp.stdout + cp.stderr)

    def test_after_value_trust_that_differs_from_h1_fails(self):
        wrong_path = json.loads(json.dumps(H1_TRUST).replace(f"/{SLUG}\"", "\""))  # Federated: Global provider
        sub = json.loads(json.dumps(H1_TRUST).replace("environment:production", "environment:productio"))
        for name, doc in (("federated", wrong_path), ("sub", sub)):
            with self.subTest(what=name):
                self.assertNotEqual(doc, H1_TRUST)
                self.bad(change_set(change(after_value=json.dumps(doc), after_trust=H1_TRUST)), "VercelConsoleRole:Modify")

    def test_after_context_trust_that_differs_from_h1_fails(self):
        sub = json.loads(json.dumps(H1_TRUST).replace("environment:production", "environment:productio"))
        self.bad(change_set(change(after_trust=sub, after_value=json.dumps(H1_TRUST))), "VercelConsoleRole:Modify")

    def test_missing_h1_file_fails(self):
        self.bad(change_set(change()), "VercelConsoleRole:Modify", trust_file=False)

    def test_status_must_be_create_complete(self):
        for st in ("CREATE_IN_PROGRESS", "CREATE_PENDING", "FAILED", "DELETE_COMPLETE"):
            with self.subTest(status=st):
                self.bad(change_set(change(), status=st), "VercelConsoleRole:Modify")

    def test_execution_status_must_be_available(self):
        for st in ("UNAVAILABLE", "EXECUTE_IN_PROGRESS", "EXECUTE_COMPLETE", "EXECUTE_FAILED", "OBSOLETE"):
            with self.subTest(execution=st):
                self.bad(change_set(change(), execution=st), "VercelConsoleRole:Modify")

    def test_sam_cli_change_set_name_fails(self):
        self.bad(change_set(change(), name="samcli-deploy1700000000"), "VercelConsoleRole:Modify")
        self.bad(change_set(name="samcli-deploy"))


# ------------------------------------------------------------------------------------------------ drift

SECRET_ARN = f"arn:aws:secretsmanager:ap-northeast-2:{ACCT}:secret:{SECRET}"


def pdiff(path="/Policies/0/PolicyDocument/Statement/5/Resource", expected=None, actual=None, kind="NOT_EQUAL"):
    return {"PropertyPath": path, "ExpectedValue": expected or SECRET_ARN + "-??????",
            "ActualValue": actual or SECRET_ARN + "-AbC123", "DifferenceType": kind}


def res(logical, status="MODIFIED", *diffs):
    d = {"StackId": f"arn:aws:cloudformation:ap-northeast-2:{ACCT}:stack/alarmops-central-bootstrap/abc-123", "LogicalResourceId": logical,
         "PhysicalResourceId": logical, "ResourceType": "AWS::IAM::Role", "StackResourceDriftStatus": status}
    if diffs:
        d["PropertyDifferences"] = list(diffs)
    return d


def good_status(**over) -> dict:
    """`describe-stack-drift-detection-status --output json` of a finished detection on the bootstrap stack."""
    d = {"StackId": f"arn:aws:cloudformation:ap-northeast-2:{ACCT}:stack/alarmops-central-bootstrap/abc-123",
         "StackDriftDetectionId": "det-1", "StackDriftStatus": "DRIFTED", "DetectionStatus": "DETECTION_COMPLETE",
         "DriftedStackResourceCount": 2}
    d.update(over)
    return d


def good_drifts() -> dict:
    return {"StackResourceDrifts": [res("CentralRole", "MODIFIED", pdiff()),
                                    res("VercelConsoleRole", "MODIFIED", pdiff("/Policies/0/PolicyDocument/Statement/1/Resource"))]}


class Drift(Base):
    def go(self, doc):
        return self.run_tool("drift", "--drifts", self.write("d.json", doc), "--status", self.write("s.json", good_status()))

    def ok(self, doc):
        cp = self.go(doc)
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)

    def bad(self, doc):
        cp = self.go(doc)
        self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)

    def test_the_two_expected_secret_arn_differences_pass(self):
        self.ok(good_drifts())

    def test_order_of_the_two_resources_does_not_matter(self):
        d = good_drifts()
        d["StackResourceDrifts"].reverse()
        self.ok(d)

    def test_deleted_fails(self):
        d = good_drifts()
        d["StackResourceDrifts"].append(res("RemediatorCallerRole", "DELETED"))
        self.bad(d)
        d = good_drifts()
        d["StackResourceDrifts"][0]["StackResourceDriftStatus"] = "DELETED"
        self.bad(d)

    def test_status_outside_modified_and_deleted_fails(self):
        for st in ("IN_SYNC", "NOT_CHECKED"):
            with self.subTest(status=st):
                d = good_drifts()
                d["StackResourceDrifts"].append(res("RemediatorCallerRole", st))
                self.bad(d)

    def test_a_third_modified_resource_fails(self):
        d = good_drifts()
        d["StackResourceDrifts"].append(res("RemediatorCallerRole", "MODIFIED", pdiff("/Policies/0/PolicyDocument/Statement/0/Resource")))
        self.bad(d)
        d = good_drifts()
        d["StackResourceDrifts"].append(res("DeployCentralRole", "MODIFIED", pdiff()))
        self.bad(d)

    def test_two_differences_on_one_role_fail(self):
        d = good_drifts()
        d["StackResourceDrifts"][0]["PropertyDifferences"].append(pdiff("/Policies/0/PolicyDocument/Statement/6/Resource"))
        self.bad(d)

    def test_a_difference_in_the_trust_policy_fails(self):
        for role in (0, 1):
            with self.subTest(index=role):
                d = good_drifts()
                d["StackResourceDrifts"][role]["PropertyDifferences"] = [
                    pdiff("/AssumeRolePolicyDocument/Statement/0/Principal/Federated", GLOBAL_ARN, TEAM_ARN)]
                self.bad(d)
                d["StackResourceDrifts"][role]["PropertyDifferences"].append(pdiff())  # even next to the allowed one
                self.bad(d)

    def test_a_path_outside_the_policy_document_fails(self):
        for path in ("/MaxSessionDuration", "/PermissionsBoundary", "/Description", "/Policies/1/PolicyDocument/Statement/0/Resource"):
            with self.subTest(path=path):
                d = good_drifts()
                d["StackResourceDrifts"][0]["PropertyDifferences"] = [pdiff(path, "3600", "7200")]
                self.bad(d)

    def test_values_that_still_differ_after_the_suffix_fail(self):
        d = good_drifts()
        d["StackResourceDrifts"][0]["PropertyDifferences"] = [pdiff(actual=SECRET_ARN + "x-AbC123")]  # another secret name
        self.bad(d)
        d = good_drifts()
        d["StackResourceDrifts"][1]["PropertyDifferences"] = [pdiff(actual=SECRET_ARN.replace("ap-northeast-2", "us-east-1") + "-AbC123")]
        self.bad(d)

    def test_expected_without_the_wildcard_suffix_or_a_wrong_suffix_shape_fails(self):
        for actual in (SECRET_ARN + "-AbC12", SECRET_ARN + "-AbC1234", SECRET_ARN + "-AbC12!", SECRET_ARN):
            with self.subTest(actual=actual[-12:]):
                d = good_drifts()
                d["StackResourceDrifts"][0]["PropertyDifferences"] = [pdiff(actual=actual)]
                self.bad(d)
        d = good_drifts()
        d["StackResourceDrifts"][0]["PropertyDifferences"] = [pdiff(expected=SECRET_ARN + "-AbC123", actual=SECRET_ARN + "-XyZ789")]
        self.bad(d)

    def test_broken_or_empty_input_fails(self):
        st = self.write("s.json", good_status())
        cp = self.run_tool("drift", "--drifts", self.write("broken.json", "{oops"), "--status", st)
        self.assertEqual(cp.returncode, 1)
        cp = self.run_tool("drift", "--drifts", self.tmp / "missing.json", "--status", st)
        self.assertEqual(cp.returncode, 1)


# ------------------------------------------------------------------ review round: tests that pin the trust-policy gate


class ParamsProviderAccount(ParamsBase):
    def test_bootstrap_provider_arn_of_another_account_fails(self):
        b = bootstrap_params()
        b["VercelOidcProviderArn"] = GLOBAL_ARN.replace(ACCT, "999999999999")
        self.assert_fail(self.go(bootstrap=b))
        b["VercelOidcProviderArn"] = "not-an-arn"
        self.assert_fail(self.go(bootstrap=b))


CENTRAL_TRUST = {"Version": "2012-10-17",
                 "Statement": [{"Effect": "Allow", "Principal": {"AWS": f"arn:aws:iam::{ACCT}:role/caller"},
                                "Action": "sts:AssumeRole"}]}
CENTRAL_BEFORE = {"Version": "2012-10-17",
                  "Statement": [{"Effect": "Allow", "Principal": {"AWS": f"arn:aws:iam::{ACCT}:role/old"},
                                 "Action": "sts:AssumeRole"}]}


class ChangesetAnchorPairing(Base):
    def go(self, cs, *expect, trusts):
        args = ["changeset", "--change-set", self.write("cs.json", cs)]
        for role, doc in trusts.items():
            args += ["--trust", f"{role}={self.write('h1-' + role + '.json', doc)}"]
        for e in expect:
            args += ["--expect-change", e]
        return self.run_tool(*args)

    def two(self):
        return change_set(change(), change(logical="CentralRole", before_trust=CENTRAL_BEFORE, after_trust=CENTRAL_TRUST))

    def test_each_role_is_compared_with_its_own_trust_file(self):
        cp = self.go(self.two(), "VercelConsoleRole:Modify", "CentralRole:Modify",
                     trusts={"VercelConsoleRole": H1_TRUST, "CentralRole": CENTRAL_TRUST})
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)

    def test_swapped_trust_files_fail(self):
        cp = self.go(self.two(), "VercelConsoleRole:Modify", "CentralRole:Modify",
                     trusts={"VercelConsoleRole": CENTRAL_TRUST, "CentralRole": H1_TRUST})
        self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)

    def test_an_anchor_role_without_its_own_trust_file_fails(self):
        cp = self.go(self.two(), "VercelConsoleRole:Modify", "CentralRole:Modify", trusts={"VercelConsoleRole": H1_TRUST})
        self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)

    def test_modify_with_an_empty_details_list_fails_even_if_the_context_matches(self):
        c = change()
        c["ResourceChange"]["Details"] = []
        cp = self.go(change_set(c), "VercelConsoleRole:Modify", trusts={"VercelConsoleRole": H1_TRUST})
        self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)


class DriftNarrow(Base):
    def bad(self, doc):
        cp = self.run_tool("drift", "--drifts", self.write("d.json", doc), "--status", self.write("s.json", good_status()))
        self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)

    def test_only_inline_policy_zero_is_allowed_even_with_a_secret_suffix_difference(self):
        for path in ("/Policies/1/PolicyDocument/Statement/0/Resource", "/Policies/PolicyDocument/Statement/0/Resource",
                     "/Policies/0/PolicyName"):
            with self.subTest(path=path):
                d = good_drifts()
                d["StackResourceDrifts"][0]["PropertyDifferences"] = [pdiff(path)]
                self.bad(d)

    def test_the_same_resource_twice_fails(self):
        d = good_drifts()
        d["StackResourceDrifts"].append(res("CentralRole", "MODIFIED", pdiff()))
        self.bad(d)



# ------------------------------------------------------------------ review round 2: no false PASS (drift status, stack names)

class DriftStatusFile(Base):
    def go(self, drifts, status, *, use_status=True):
        args = ["drift", "--drifts", self.write("d.json", drifts)]
        if use_status:
            args += ["--status", self.write("s.json", status)]
        return self.run_tool(*args)

    def test_status_is_a_required_option(self):
        cp = self.go(good_drifts(), None, use_status=False)
        self.assertEqual(cp.returncode, 2, cp.stdout + cp.stderr)

    def test_complete_and_expected_drifts_pass(self):
        cp = self.go(good_drifts(), good_status())
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)

    def test_unfinished_detection_fails(self):
        for st in ("DETECTION_IN_PROGRESS", "DETECTION_FAILED", None):
            with self.subTest(status=st):
                s = good_status(DetectionStatus=st)
                if st is None:
                    del s["DetectionStatus"]
                cp = self.go(good_drifts(), s)
                self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)

    def test_empty_list_with_complete_passes(self):
        cp = self.go({"StackResourceDrifts": []}, good_status(StackDriftStatus="IN_SYNC"))
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)

    def test_empty_list_with_unfinished_detection_fails(self):
        cp = self.go({"StackResourceDrifts": []}, good_status(DetectionStatus="DETECTION_IN_PROGRESS"))
        self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)

    def test_another_stack_in_the_status_file_fails(self):
        for sid in (f"arn:aws:cloudformation:ap-northeast-2:{ACCT}:stack/alarmops-central/abc-123",
                    f"arn:aws:cloudformation:ap-northeast-2:{ACCT}:stack/alarmops-central-bootstrap-x/abc-123",
                    f"arn:aws:cloudformation:ap-northeast-2:{ACCT}:stack/other/alarmops-central-bootstrap", "", None):
            with self.subTest(stack_id=sid):
                s = good_status(StackId=sid)
                if sid is None:
                    del s["StackId"]
                cp = self.go({"StackResourceDrifts": []}, s)
                self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)

    def test_broken_status_file_fails(self):
        d = self.write("d.json", good_drifts())
        cp = self.run_tool("drift", "--drifts", d, "--status", self.write("s.json", "{oops"))
        self.assertEqual(cp.returncode, 1)
        cp = self.run_tool("drift", "--drifts", d, "--status", self.write("s2.json", []))
        self.assertEqual(cp.returncode, 1)


# ------------------------------------------------------------------ review round 3: the drift list and the status file must belong together

class DriftPairing(Base):
    def go(self, drifts, status):
        return self.run_tool("drift", "--drifts", self.write("d.json", drifts), "--status", self.write("s.json", status))

    def test_an_item_of_another_stack_fails(self):
        other = f"arn:aws:cloudformation:ap-northeast-2:{ACCT}:stack/alarmops-central-bootstrap/zzz-999"
        d = good_drifts()
        d["StackResourceDrifts"][1]["StackId"] = other
        cp = self.go(d, good_status())
        self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)
        self.assertNotIn("zzz-999", cp.stdout + cp.stderr)

    def test_an_item_with_a_missing_or_non_string_stack_id_fails(self):
        for bad in (None, 5, ["x"], {"a": 1}, ""):
            with self.subTest(stack_id=bad):
                d = good_drifts()
                if bad is None:
                    del d["StackResourceDrifts"][0]["StackId"]
                else:
                    d["StackResourceDrifts"][0]["StackId"] = bad
                cp = self.go(d, good_status())
                self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)

    def test_empty_list_with_drifted_status_fails(self):
        cp = self.go({"StackResourceDrifts": []}, good_status(StackDriftStatus="DRIFTED", DriftedStackResourceCount=1))
        self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)

    def test_empty_list_with_in_sync_passes(self):
        cp = self.go({"StackResourceDrifts": []}, good_status(StackDriftStatus="IN_SYNC", DriftedStackResourceCount=0))
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)

    def test_two_expected_items_with_drifted_status_pass(self):
        cp = self.go(good_drifts(), good_status(StackDriftStatus="DRIFTED"))
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)

    def test_items_with_a_status_other_than_drifted_fail(self):
        for st in ("IN_SYNC", "NOT_CHECKED", None):
            with self.subTest(status=st):
                s = good_status(StackDriftStatus=st)
                if st is None:
                    del s["StackDriftStatus"]
                cp = self.go(good_drifts(), s)
                self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)


class ChangesetStackName(Base):
    def go(self, cs):
        return self.run_tool("changeset", "--change-set", self.write("cs.json", cs), "--trust", self.write("h1.json", H1_TRUST),
                             "--expect-change", "VercelConsoleRole:Modify")

    def test_the_bootstrap_change_set_passes(self):
        cp = self.go(change_set(change()))
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)

    def test_another_stack_fails(self):
        for name in ("alarmops-central", "alarmops-central-bootstrap-x", "", None):
            with self.subTest(stack=name):
                cs = change_set(change())
                if name is None:
                    del cs["StackName"]
                else:
                    cs["StackName"] = name
                cp = self.go(cs)
                self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)


class ParamsStackNames(ParamsBase):
    def files(self, bname, cname):
        b = self.write("b.json", stack("IMPORT_COMPLETE", bootstrap_params(), None, bname))
        c = self.write("c.json", stack("UPDATE_COMPLETE", central_params(), role_arns(), cname))
        return b, c

    def run_params(self, b, c):
        self.F = self.tmp / "F.json"
        t = self.write("t.yaml", template_text())
        return self.run_tool("params", "--template", t, "--bootstrap", b, "--central", c, "--write-args", self.F)

    def test_the_right_stacks_pass(self):
        cp = self.run_params(*self.files(BOOT_STACK, CENTRAL_STACK))
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)

    def test_the_same_file_twice_fails(self):
        for name in (BOOT_STACK, CENTRAL_STACK):
            with self.subTest(name=name):
                b, _ = self.files(name, name)
                self.F = self.tmp / "F.json"
                self.assert_fail(self.run_params(b, b))

    def test_swapped_files_fail(self):
        b, c = self.files(BOOT_STACK, CENTRAL_STACK)
        self.assert_fail(self.run_params(c, b))

    def test_wrong_names_fail(self):
        for bn, cn in (("other", CENTRAL_STACK), (BOOT_STACK, "other"), (CENTRAL_STACK, CENTRAL_STACK), (BOOT_STACK, BOOT_STACK)):
            with self.subTest(bootstrap=bn, central=cn):
                self.assert_fail(self.run_params(*self.files(bn, cn)))

    def test_a_missing_name_fails(self):
        b, c = self.files(BOOT_STACK, CENTRAL_STACK)
        doc = json.loads(c.read_text(encoding="utf-8"))
        del doc["Stacks"][0]["StackName"]
        c.write_text(json.dumps(doc), encoding="utf-8")
        self.assert_fail(self.run_params(b, c))



# ---------------------------------------- 12/21 first real run: PropertyPath is the whole document, values are JSON strings

def policy_doc(secret_resource=None, extra=None):
    """A policy document shaped like the real one (the secret ARN is the only place with a random suffix)."""
    doc = {"Version": "2012-10-17", "Statement": [
        {"Sid": "ReadSecret", "Effect": "Allow", "Action": ["secretsmanager:GetSecretValue"],
         "Resource": [secret_resource or SECRET_ARN + "-??????"]},
        {"Sid": "Logs", "Effect": "Allow", "Action": ["logs:PutLogEvents", "logs:CreateLogStream"],
         "Resource": f"arn:aws:logs:ap-northeast-2:{ACCT}:log-group:/alarmops/*"}]}
    if extra:
        extra(doc)
    return doc


def whole(expected=None, actual=None, path="/Policies/0/PolicyDocument"):
    """One PropertyDifferences entry as describe-stack-resource-drifts prints it: whole-document path, JSON strings."""
    e = expected if expected is not None else json.dumps(policy_doc())
    a = actual if actual is not None else json.dumps(policy_doc(SECRET_ARN + "-AbC123"))
    return {"PropertyPath": path, "ExpectedValue": e, "ActualValue": a, "DifferenceType": "NOT_EQUAL"}


def whole_drifts(diff0=None, diff1=None) -> dict:
    return {"StackResourceDrifts": [res("CentralRole", "MODIFIED", diff0 or whole()),
                                    res("VercelConsoleRole", "MODIFIED", diff1 or whole())]}


class DriftWholeDocument(Base):
    def go(self, doc):
        return self.run_tool("drift", "--drifts", self.write("d.json", doc), "--status", self.write("s.json", good_status()))

    def bad(self, diff, msg_has=None):
        cp = self.go(whole_drifts(diff))
        self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)
        self.assertIn("FAIL", cp.stdout)
        return cp

    def test_whole_document_path_with_only_the_secret_suffix_passes(self):
        cp = self.go(whole_drifts())
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)

    def test_the_old_subpath_form_still_passes(self):
        self.assertEqual(self.go(good_drifts()).returncode, 0)

    def test_a_second_differing_leaf_fails(self):
        a = policy_doc(SECRET_ARN + "-AbC123", lambda d: d["Statement"][1].update(Sid="Other"))
        self.bad(whole(actual=json.dumps(a)))

    def test_one_action_differs_fails(self):
        a = policy_doc(SECRET_ARN + "-AbC123", lambda d: d["Statement"][1].update(Action=["logs:PutLogEvents", "logs:DeleteLogGroup"]))
        self.bad(whole(actual=json.dumps(a)))

    def test_an_added_or_removed_key_fails(self):
        a = policy_doc(SECRET_ARN + "-AbC123", lambda d: d["Statement"][1].update(Condition={"Bool": {"x": "true"}}))
        self.bad(whole(actual=json.dumps(a)))
        e = policy_doc(None, lambda d: d["Statement"][1].update(Condition={"Bool": {"x": "true"}}))
        self.bad(whole(expected=json.dumps(e)))

    def test_a_list_of_another_length_fails(self):
        a = policy_doc(SECRET_ARN + "-AbC123", lambda d: d["Statement"][1].update(Action=["logs:PutLogEvents"]))
        self.bad(whole(actual=json.dumps(a)))

    def test_a_five_character_suffix_fails(self):
        self.bad(whole(actual=json.dumps(policy_doc(SECRET_ARN + "-AbC12"))))

    def test_another_secret_name_fails(self):
        self.bad(whole(actual=json.dumps(policy_doc(SECRET_ARN + "x-AbC123"))))

    def test_actual_that_is_not_json_fails(self):
        self.bad(whole(actual="{not json"))
        self.bad(whole(expected="{not json"))

    def test_identical_documents_fail(self):
        self.bad(whole(actual=json.dumps(policy_doc())))

    def test_a_non_string_leaf_difference_fails(self):
        e = policy_doc(None, lambda d: d["Statement"][1].update(N=1))
        a = policy_doc(SECRET_ARN + "-AbC123", lambda d: d["Statement"][1].update(N=2))
        self.bad(whole(expected=json.dumps(e), actual=json.dumps(a)))

    def test_the_whole_path_of_another_property_still_fails(self):
        self.bad(whole(path="/AssumeRolePolicyDocument"))
        self.bad(whole(path="/Policies/1/PolicyDocument"))

    def test_the_other_rules_still_apply_to_the_whole_path(self):
        d = whole_drifts()
        d["StackResourceDrifts"][0]["StackResourceDriftStatus"] = "DELETED"
        self.assertEqual(self.go(d).returncode, 1)
        d = whole_drifts()
        d["StackResourceDrifts"].append(res("RemediatorCallerRole", "MODIFIED", whole()))
        self.assertEqual(self.go(d).returncode, 1)
        d = whole_drifts()
        d["StackResourceDrifts"][1]["PropertyDifferences"].append(whole())
        self.assertEqual(self.go(d).returncode, 1)


class TrustSame(Base):
    A = {"Version": "2012-10-17", "Statement": [{"Effect": "Allow", "Principal": {"Federated": "x"}, "Action": "sts:AssumeRoleWithWebIdentity",
                                                  "Condition": {"StringEquals": {"k": ["a", "b"]}}}]}

    def run_ts(self, exp, act):
        return self.run_tool("trust-same", "--expected", self.write("e.json", exp), "--actual", self.write("a.json", act))

    def test_key_order_and_whitespace_only_passes(self):
        reordered = '{\n "Statement": [ {"Condition": {"StringEquals": {"k": ["a", "b"]}}, "Action": "sts:AssumeRoleWithWebIdentity",' \
                    '"Principal": {"Federated": "x"}, "Effect": "Allow"} ],\r\n "Version": "2012-10-17"}'
        cp = self.run_ts(json.dumps(self.A), reordered)
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)
        self.assertIn("same", cp.stdout)

    def test_one_value_differs_fails(self):
        b = copy.deepcopy(self.A)
        b["Statement"][0]["Principal"]["Federated"] = "y"
        cp = self.run_ts(json.dumps(self.A), json.dumps(b))
        self.assertEqual(cp.returncode, 1)
        self.assertIn("FAIL", cp.stdout)

    def test_list_order_differs_fails(self):
        b = copy.deepcopy(self.A)
        b["Statement"][0]["Condition"]["StringEquals"]["k"] = ["b", "a"]
        self.assertEqual(self.run_ts(json.dumps(self.A), json.dumps(b)).returncode, 1)

    def test_unreadable_input_fails_without_printing_it(self):
        cp = self.run_ts(json.dumps(self.A), "{leak.example")
        self.assertEqual(cp.returncode, 1)
        self.assertNotIn("leak.example", cp.stdout + cp.stderr)
        cp = self.run_tool("trust-same", "--expected", self.tmp / "none.json", "--actual", self.tmp / "none2.json")
        self.assertEqual(cp.returncode, 1)

    def test_missing_arguments_are_exit_2(self):
        self.assertEqual(self.run_tool("trust-same", "--expected", "x").returncode, 2)



# ---------------------------------------- PR #441 review: the one allowed leaf must be a Statement Resource; trust-same needs a real policy

class DriftLeafPlace(Base):
    def go(self, doc):
        return self.run_tool("drift", "--drifts", self.write("d.json", doc), "--status", self.write("s.json", good_status()))

    def test_the_suffix_shape_in_principal_condition_or_action_fails_in_the_whole_document_form(self):
        wild, real = SECRET_ARN + "-??????", SECRET_ARN + "-AbC123"
        for place in ("Principal", "Condition", "Action"):
            with self.subTest(place=place):
                def put(v):
                    def f(d):
                        d["Statement"][1].pop("Action")
                        d["Statement"][1][place] = {"AWS": v} if place != "Action" else [v]
                    return f
                e = policy_doc(real, put(wild))
                a = policy_doc(real, put(real))
                cp = self.go(whole_drifts(whole(expected=json.dumps(e), actual=json.dumps(a))))
                self.assertEqual(cp.returncode, 1, cp.stdout + cp.stderr)

    def test_a_resource_string_and_a_resource_list_element_both_pass(self):
        e = policy_doc(None, lambda d: d["Statement"][0].update(Resource=SECRET_ARN + "-??????"))
        a = policy_doc(None, lambda d: d["Statement"][0].update(Resource=SECRET_ARN + "-AbC123"))
        cp = self.go(whole_drifts(whole(expected=json.dumps(e), actual=json.dumps(a))))
        self.assertEqual(cp.returncode, 0, cp.stdout + cp.stderr)

    def test_the_suffix_shape_outside_a_resource_fails_in_the_subpath_form(self):
        for path in ("/Policies/0/PolicyDocument/Statement/0/Principal/AWS", "/Policies/0/PolicyDocument/Statement/0/Condition/StringEquals/k",
                     "/Policies/0/PolicyDocument/Statement/0/Action/0", "/Policies/0/PolicyDocument/Statement/0/NotResource",
                     "/Policies/0/PolicyDocument/Statement/x/Resource", "/Policies/0/PolicyDocument/Statement/0/Resource/0/x",
                     "/Policies/0/PolicyDocument/Version"):
            with self.subTest(path=path):
                d = good_drifts()
                d["StackResourceDrifts"][0]["PropertyDifferences"] = [pdiff(path)]
                self.assertEqual(self.go(d).returncode, 1)

    def test_resource_list_element_path_passes_in_the_subpath_form(self):
        d = good_drifts()
        d["StackResourceDrifts"][0]["PropertyDifferences"] = [pdiff("/Policies/0/PolicyDocument/Statement/2/Resource/0")]
        self.assertEqual(self.go(d).returncode, 0)

    def test_a_dot_dot_segment_fails(self):
        for path in ("/Policies/0/PolicyDocument/../PolicyName", "/Policies/0/PolicyDocument/Statement/0/../1/Resource",
                     "/Policies/0/PolicyDocument/Statement/0/Resource/.."):
            with self.subTest(path=path):
                d = good_drifts()
                d["StackResourceDrifts"][0]["PropertyDifferences"] = [pdiff(path)]
                self.assertEqual(self.go(d).returncode, 1)


class TrustSameNeedsAPolicy(Base):
    def run_ts(self, exp, act):
        return self.run_tool("trust-same", "--expected", self.write("e.json", exp), "--actual", self.write("a.json", act))

    def test_two_empty_objects_fail(self):
        self.assertEqual(self.run_ts({}, {}).returncode, 1)

    def test_two_objects_without_statement_fail(self):
        self.assertEqual(self.run_ts({"Version": "2012-10-17"}, {"Version": "2012-10-17"}).returncode, 1)

    def test_an_empty_statement_list_fails(self):
        d = {"Version": "2012-10-17", "Statement": []}
        self.assertEqual(self.run_ts(d, d).returncode, 1)

    def test_a_statement_that_is_not_a_list_fails(self):
        d = {"Version": "2012-10-17", "Statement": {"Effect": "Allow"}}
        self.assertEqual(self.run_ts(d, d).returncode, 1)

    def test_no_version_fails(self):
        d = {"Statement": [{"Effect": "Allow"}]}
        self.assertEqual(self.run_ts(d, d).returncode, 1)

    def test_a_real_policy_equal_to_itself_still_passes(self):
        d = {"Version": "2012-10-17", "Statement": [{"Effect": "Allow"}]}
        self.assertEqual(self.run_ts(d, d).returncode, 0)


if __name__ == "__main__":
    unittest.main()
