"""#135 PR-2b/PR-3: the three trust-anchor roles in central-bootstrap.yaml are the import template of the live roles.

An IMPORT change set adopts a role as it is; the template must describe it as it is live. The live roles were created
by central.yaml. PR-3 removed them from central.yaml, so the comparison basis is the stored fixture
fixtures/central_trust_anchor_roles_64b6ea1.json: the three roles of central.yaml of origin/main 64b6ea1 (the commit
just before PR-3), rendered by the evaluator below with the variants below. The bootstrap template is rendered with
the SAME parameter values and every property of the three roles is compared (name, description, session, boundary,
trust policy, inline policies, DeletionPolicy). Offline; needs only PyYAML.

Known, pinned differences (cannot be removed offline, same effect):
  * ReadEngineDbSecret and ReadSlackBotToken: live Resource is `Ref <secret>` = the ARN with Secrets Manager's random
    6-character suffix; bootstrap cannot Ref a central secret, so it writes `<name>-??????` (matches that one secret).
Everything else (queue ARN, the log group ARN with its `:*:*`) must be identical.

Run from the repo root:  python3 -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
ACCOUNT, PARTITION, REGION = "123456789012", "aws", "ap-northeast-2"
ROLES = ("CentralRole", "RemediatorCallerRole", "VercelConsoleRole")
NOVALUE = object()
SUFFIX = "-AbCdEf"  # what Secrets Manager appends live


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


CENTRAL = _load(ROOT / "aws" / "central.yaml")
BOOT = _load(ROOT / "aws" / "central-bootstrap.yaml")
FIXTURE = json.loads((Path(__file__).resolve().parent / "fixtures" / "central_trust_anchor_roles_64b6ea1.json").read_text(encoding="utf-8"))


class Ev:
    """Evaluator for the intrinsics both templates use. `refs`/`getatts` give the resource values."""

    def __init__(self, tmpl: dict, params: dict, refs: dict, getatts: dict):
        self.t, self.p, self.refs, self.ga = tmpl, params, refs, getatts
        self.pseudo = {"AWS::Partition": PARTITION, "AWS::AccountId": ACCOUNT, "AWS::Region": REGION}
        self.cond: dict = {}
        for name, c in tmpl.get("Conditions", {}).items():
            self.cond[name] = self.e(c)

    def ref(self, n):
        if n == "AWS::NoValue":
            return NOVALUE
        if n in self.pseudo:
            return self.pseudo[n]
        if n in self.p:
            return self.p[n]
        return self.refs[n]

    def e(self, n):
        if isinstance(n, dict) and len(n) == 1:
            (k, v), = n.items()
            if k == "Ref":
                return self.ref(v)
            if k.startswith("Fn::"):
                return getattr(self, "f_" + k[4:].replace("::", "_"))(v)
        if isinstance(n, dict):
            return {a: b for a, b in ((a, self.e(b)) for a, b in n.items()) if b is not NOVALUE}
        if isinstance(n, list):
            return [x for x in (self.e(i) for i in n) if x is not NOVALUE]
        return n

    def f_Condition(self, v): return self.cond[v]
    def f_Equals(self, v): return self.e(v[0]) == self.e(v[1])
    def f_Not(self, v): return not self.e(v[0])
    def f_And(self, v): return all(self.e(i) for i in v)
    def f_Or(self, v): return any(self.e(i) for i in v)
    def f_If(self, v):
        c = self.cond[v[0]]
        return self.e(v[1] if c else v[2])
    def f_Select(self, v): return self.e(v[1])[int(self.e(v[0]))]
    def f_Split(self, v): return self.e(v[1]).split(v[0])
    def f_Join(self, v): return v[0].join(self.e(v[1]))
    def f_GetAtt(self, v):
        key = v if isinstance(v, str) else ".".join(v)
        return self.ga[key]
    def f_Sub(self, v):
        tmpl, local = (v, {}) if isinstance(v, str) else (v[0], {a: self.e(b) for a, b in v[1].items()})
        def sub(m):
            name = m.group(1)
            if name in local:
                return local[name]
            if "." in name:
                return self.ga[name]
            return self.ref(name)
        return re.sub(r"\$\{([^}]+)\}", sub, tmpl)


def boot_ev(p: dict) -> Ev:
    refs = {"RoleBoundaryPolicy": f"arn:{PARTITION}:iam::{ACCOUNT}:policy/{p['PermissionsBoundaryName']}",
            "VercelOidcProvider": f"arn:{PARTITION}:iam::{ACCOUNT}:oidc-provider/oidc.vercel.com",
            "GitHubOidcProvider": f"arn:{PARTITION}:iam::{ACCOUNT}:oidc-provider/token.actions.githubusercontent.com"}
    return Ev(BOOT, p, refs, {})


def role(ev: Ev, name: str) -> dict:
    r = ev.t["Resources"][name]
    props = ev.e(r["Properties"])
    return {"props": props, "DeletionPolicy": r.get("DeletionPolicy"), "UpdateReplacePolicy": r.get("UpdateReplacePolicy")}


def defaults(tmpl: dict) -> dict:
    return {k: str(v["Default"]) for k, v in tmpl["Parameters"].items() if "Default" in v}


VARIANTS = {
    "defaults": {},
    "remediation_on": {"RemediationExecution": "true"},
    "ses": {"SesIdentityArn": f"arn:{PARTITION}:ses:{REGION}:{ACCOUNT}:identity/example.com", "SesFromAddress": "noreply@example.com"},
    "foreign_ses_account": {"SesIdentityArn": f"arn:{PARTITION}:ses:{REGION}:999999999999:identity/example.com", "SesFromAddress": "a@b.co"},
    "team_issuer": {"VercelOidcProviderArn": f"arn:{PARTITION}:iam::{ACCOUNT}:oidc-provider/oidc.vercel.com/my-team"},
    "remediation_and_ses": {"RemediationExecution": "true", "SesIdentityArn": f"arn:{PARTITION}:ses:{REGION}:{ACCOUNT}:identity/example.com", "SesFromAddress": "n@example.com"},
    "other_names": {"ResourcePrefix": "zzprefix", "PermissionsBoundaryName": "ZzBoundary", "EngineDbSecretName": "other/engine-secret", "VercelProjectName": "other.proj"},
}


def both(variant: dict):
    """Same values for both templates. The central template's VercelOidcProviderArn is always given; bootstrap's is
    given too (an existing provider) or empty (created -> the template resolves to the provider's ARN). The central
    side only supplies the parameter defaults here (central.yaml keeps these parameters); its roles come from FIXTURE."""
    base = {"VercelTeamSlug": "my-team", "VercelProjectName": "my-proj",
            "VercelOidcProviderArn": f"arn:{PARTITION}:iam::{ACCOUNT}:oidc-provider/oidc.vercel.com"}
    base.update(variant)
    pc = {**defaults(CENTRAL), **base}
    pb = {**defaults(BOOT), **{k: v for k, v in base.items() if k in BOOT["Parameters"]}}
    return pc, pb


def normalize_secret(o):
    if isinstance(o, dict):
        return {k: normalize_secret(v) for k, v in o.items()}
    if isinstance(o, list):
        return [normalize_secret(v) for v in o]
    if isinstance(o, str):
        return re.sub(re.escape(SUFFIX) + r"$", "-??????", o)
    return o


def diff(a, b, path=""):
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a or k not in b:
                yield f"{path}/{k}"
            else:
                yield from diff(a[k], b[k], f"{path}/{k}")
    elif isinstance(a, list) and isinstance(b, list) and len(a) == len(b):
        for i, (x, y) in enumerate(zip(a, b)):
            yield from diff(x, y, f"{path}[{i}]")
    elif a != b:
        yield path


def stored(vname: str) -> dict:
    return FIXTURE["cases"][vname]


class RolesAreEquivalent(unittest.TestCase):
    def test_fixture_has_every_variant_and_role(self):
        self.assertEqual(set(FIXTURE["cases"]), set(VARIANTS))
        for vname in VARIANTS:
            self.assertEqual(set(stored(vname)), set(ROLES))
        self.assertIn("64b6ea1", FIXTURE["_meta"]["source"])

    def test_fixture_parameters_are_the_ones_central_still_has(self):
        # the fixture was rendered with these defaults; if central.yaml changes one, the stored values would be stale
        pc, _ = both({})
        self.assertEqual(pc["ResourcePrefix"], "alarmops")
        self.assertEqual(pc["PermissionsBoundaryName"], "AlarmOpsCentral-RoleBoundary")
        self.assertEqual(pc["EngineDbSecretName"], "alarmops/central/engine-database-url")

    def test_every_property_equals_the_stored_central_roles_after_the_secret_suffix(self):
        for vname, variant in VARIANTS.items():
            for created in (False, True):
                pc, pb = both(variant)
                if created:
                    if "VercelOidcProviderArn" in variant:
                        continue  # team issuer provider is never created by bootstrap
                    pb["VercelOidcProviderArn"] = ""
                bev = boot_ev(pb)
                for r in ROLES:
                    with self.subTest(variant=vname, created=created, role=r):
                        self.assertEqual(normalize_secret(stored(vname)[r]), role(bev, r))

    def test_the_only_raw_differences_are_the_two_secret_arns(self):
        _, pb = both(VARIANTS["remediation_and_ses"])
        bev = boot_ev(pb)
        found = []
        for r in ROLES:
            found += [f"{r}{p}" for p in diff(stored("remediation_and_ses")[r], role(bev, r))]
        self.assertEqual(sorted(found), [
            "CentralRole/props/Policies[0]/PolicyDocument/Statement[5]/Resource",
            "VercelConsoleRole/props/Policies[0]/PolicyDocument/Statement[1]/Resource",
        ])

    def test_retain_and_boundary_dependency(self):
        for r in ROLES:
            res = BOOT["Resources"][r]
            self.assertEqual((res["Type"], res["DeletionPolicy"], res["UpdateReplacePolicy"]), ("AWS::IAM::Role", "Retain", "Retain"))
            self.assertIn("RoleBoundaryPolicy", res.get("DependsOn", []))
        self.assertIn("CentralRole", BOOT["Resources"]["RemediatorCallerRole"]["DependsOn"])

    def test_pinned_statements_survive(self):
        pc, pb = both({"RemediationExecution": "true", "SesIdentityArn": f"arn:{PARTITION}:ses:{REGION}:{ACCOUNT}:identity/e.com", "SesFromAddress": "n@e.com"})
        bev = boot_ev(pb)
        eng = {s["Sid"]: s for s in role(bev, "CentralRole")["props"]["Policies"][0]["PolicyDocument"]["Statement"]}
        self.assertEqual(list(eng), ["AssumeCustomerRoles", "NeverAssumeCustomerRemediator", "AssumeRemediatorCaller", "ConsumeAlarmCommands",
                                     "SendSyncCommands", "ReadEngineDbSecret", "Logs", "InvokeBusAllowlist"])
        self.assertEqual(eng["InvokeBusAllowlist"]["Resource"], f"arn:{PARTITION}:lambda:{REGION}:{ACCOUNT}:function:alarmops-bus-allowlist")
        self.assertTrue(eng["Logs"]["Resource"].endswith(":log-group:/aws/lambda/alarmops-alarm-engine:*:*"))
        vc = {s["Sid"]: s for s in role(bev, "VercelConsoleRole")["props"]["Policies"][0]["PolicyDocument"]["Statement"]}
        self.assertEqual(list(vc), ["SendAlarmCommands", "ReadSlackBotToken", "SendEmailFromVerifiedIdentity"])
        self.assertEqual(vc["ReadSlackBotToken"]["Resource"],
                         f"arn:{PARTITION}:secretsmanager:{REGION}:{ACCOUNT}:secret:alarmops/central/slack-bot-token-??????")

    def test_secret_name_literal_equals_central(self):
        self.assertEqual(CENTRAL["Resources"]["SlackBotTokenSecret"]["Properties"]["Name"], "alarmops/central/slack-bot-token")
        self.assertIn("secret:alarmops/central/slack-bot-token-??????", yaml.dump(BOOT["Resources"]["VercelConsoleRole"]))

    def test_no_reference_to_central_resources(self):
        def refs(n):
            if isinstance(n, dict):
                for k, v in n.items():
                    if k == "Ref":
                        yield v
                    elif k in ("Fn::GetAtt", "Fn::ImportValue"):
                        yield str(v)
                    else:
                        yield from refs(v)
            elif isinstance(n, list):
                for v in n:
                    yield from refs(v)
        allowed = set(BOOT["Parameters"]) | set(BOOT["Resources"]) | {"AWS::Partition", "AWS::Region", "AWS::AccountId", "AWS::NoValue"}
        central_only = set(CENTRAL["Resources"]) - set(BOOT["Resources"])
        for r in ROLES:
            used = set(refs(BOOT["Resources"][r]))
            with self.subTest(role=r):
                self.assertEqual(used - allowed, set())
                self.assertEqual(used & central_only, set())
        # also Sub variables: ${Name.Attr} or a central logical id inside strings
        text = yaml.dump({r: BOOT["Resources"][r] for r in ROLES})
        for n in ("CommandsQueue.", "EngineDbSecret}", "EngineDbSecret.", "SlackBotTokenSecret}", "SlackBotTokenSecret.", "EngineLogGroup", "ImportValue"):
            self.assertNotIn(n, text)


class SharedParametersMatchCentral(unittest.TestCase):
    NAMES = ("EngineDbSecretName", "RemediationExecution", "VercelProjectName", "SesIdentityArn", "SesFromAddress",
             "VercelTeamSlug", "ResourcePrefix", "PermissionsBoundaryName")

    def test_default_and_allowed_values_equal_central(self):
        for n in ("EngineDbSecretName", "RemediationExecution", "VercelProjectName", "SesIdentityArn", "SesFromAddress", "PermissionsBoundaryName"):
            with self.subTest(param=n):
                c, b = CENTRAL["Parameters"][n], BOOT["Parameters"][n]
                self.assertEqual(c.get("Default"), b.get("Default"))
                self.assertEqual(c.get("AllowedPattern"), b.get("AllowedPattern"))
                self.assertEqual(c.get("AllowedValues"), b.get("AllowedValues"))

    def test_resource_prefix_default_equal(self):
        self.assertEqual(CENTRAL["Parameters"]["ResourcePrefix"]["Default"], BOOT["Parameters"]["ResourcePrefix"]["Default"])

    def test_vercel_project_name_has_no_default_in_either(self):
        self.assertNotIn("Default", CENTRAL["Parameters"]["VercelProjectName"])
        self.assertNotIn("Default", BOOT["Parameters"]["VercelProjectName"])

    def test_names_are_in_an_interface_group(self):
        grouped = {p for g in BOOT["Metadata"]["AWS::CloudFormation::Interface"]["ParameterGroups"] for p in g["Parameters"]}
        self.assertEqual(set(BOOT["Parameters"]) - grouped, set())


class ImportOnlyScope(unittest.TestCase):
    def test_central_template_no_longer_has_the_roles(self):
        # [기존 기대 변경] #135 PR-3: the roles left central.yaml (they stay live, Retain); only the outputs remain there.
        # [기존 기대 변경] #135 PR-2c: the three outputs now exist in the bootstrap template too (they moved in PR-2c; the value
        # and name checks are in test_bootstrap_update_docs_135.py). Reason: the old line asserted "not yet", which PR-2c ends.
        for r in ROLES:
            self.assertNotIn(r, CENTRAL["Resources"])
        for o in ("CentralRoleArn", "RemediatorCallerRoleArn", "VercelConsoleRoleArn"):
            self.assertIn(o, CENTRAL["Outputs"])
            self.assertIn(o, BOOT["Outputs"])

    def test_bootstrap_trust_has_no_wildcards(self):
        pc, pb = both({})
        doc = role(boot_ev(pb), "VercelConsoleRole")["props"]["AssumeRolePolicyDocument"]
        self.assertNotIn("*", doc)
        self.assertIn("owner:my-team:project:my-proj:environment:production", doc)


if __name__ == "__main__":
    unittest.main()
