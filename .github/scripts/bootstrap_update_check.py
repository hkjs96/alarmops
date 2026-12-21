"""Offline checker for the ordinary update of alarmops-central-bootstrap (GO-LIVE 4-1 step 10, #135 PR-2c).
Standard library only; run as `python3 -I`. It reads files the AWS CLI printed and calls nothing: no AWS, no network.

  bootstrap_update_check.py params    --template T --bootstrap B --central C --write-args F [--all-previous]
  bootstrap_update_check.py changeset --change-set CS --trust [LogicalId=]H1 [--trust ...] [--expect-change LogicalId:Action ...]
  bootstrap_update_check.py drift     --drifts D --status S
  bootstrap_update_check.py trust-same --expected F --actual F

  T   central-bootstrap.yaml (only the names under Parameters are read).
  B,C `aws cloudformation describe-stacks` JSON of the bootstrap and the central stack (`--query 'Stacks[0]'` or the whole output).
  F   written only on PASS: the list for `create-change-set --parameters file://F`. Removed (also an old one) on FAIL.
  CS  `aws cloudformation describe-change-set --include-property-values --output json`.
  H1  the trust policy saved before IMPORT (`h1-AlarmOpsCentral-<role>-trust.json`). `LogicalId=file` names the anchor role
      (CentralRole, RemediatorCallerRole, VercelConsoleRole); a bare file means VercelConsoleRole.
  D   `aws cloudformation describe-stack-resource-drifts --stack-resource-drift-status-filters MODIFIED DELETED --output json`.
  S   `aws cloudformation describe-stack-drift-detection-status --output json` of the detection that made D. FAIL unless
      DetectionStatus is DETECTION_COMPLETE and StackId is a stack named alarmops-central-bootstrap (an empty list D alone
      would also PASS for an unfinished detection or an old file).

  trust-same  two trust policy JSON files are the same document (key order and white space ignored, list order kept): prints
      `same`, exit 0; otherwise `FAIL`, exit 1. Used by GO-LIVE 4-1 step 10 instead of a text diff (IAM rewrites the JSON).

The stacks are checked by name: B must be alarmops-central-bootstrap, C alarmops-central, CS a change set of alarmops-central-bootstrap.

Output: key names and PASS/FAIL only; no value of an input is printed. Exit 0 PASS, 1 FAIL, 2 wrong usage.
"""
import argparse
import json
import os
import re
import sys

OK_BOOTSTRAP = {"CREATE_COMPLETE", "UPDATE_COMPLETE", "IMPORT_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"}
OK_CENTRAL = {"CREATE_COMPLETE", "UPDATE_COMPLETE", "UPDATE_ROLLBACK_COMPLETE"}
VERCEL_KEYS = ("VercelOidcProviderArn", "VercelTeamSlug")
SYNC_OTHER = ("EngineDbSecretName", "RemediationExecution", "VercelProjectName", "SesIdentityArn", "SesFromAddress",
              "ResourcePrefix", "PermissionsBoundaryName")
ROLE_OUTPUTS = ("CentralRoleArn", "RemediatorCallerRoleArn", "VercelConsoleRoleArn")
ANCHORS = ("CentralRole", "RemediatorCallerRole", "VercelConsoleRole")
DRIFT_ROLES = ("CentralRole", "VercelConsoleRole")
BOOT_STACK = "alarmops-central-bootstrap"
CENTRAL_STACK = "alarmops-central"
BOOT_STACK_ID = re.compile(r"arn:aws[a-z-]*:cloudformation:[a-z0-9-]+:\d{12}:stack/" + BOOT_STACK + r"/[^/\s]+")
# the only place a secret ARN random suffix may differ: a Statement Resource (string) or an element of a Resource list
RESOURCE_LEAF = re.compile(r"/Statement/\d+/Resource(?:/\d+)?")
RESOURCE_SUBPATH = re.compile(r"/Policies/0/PolicyDocument/Statement/\d+/Resource(?:/\d+)?")
PROVIDER = re.compile(r"arn:aws[a-z-]*:iam::(\d{12}):oidc-provider/oidc\.vercel\.com(?:/(.+))?")


class Fail(Exception):
    pass


def load(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        raise Fail("cannot read %s as JSON" % os.path.basename(str(path)))


def one_stack(doc, label):
    if isinstance(doc, dict) and isinstance(doc.get("Stacks"), list) and doc["Stacks"]:
        doc = doc["Stacks"][0]
    if not isinstance(doc, dict) or "StackStatus" not in doc:
        raise Fail("%s: no stack in the JSON" % label)
    return doc


def kv(items, k, v):
    out = {}
    for it in items or []:
        if isinstance(it, dict) and isinstance(it.get(k), str):
            out[it[k]] = it.get(v)
    return out


def template_params(path):
    try:
        text = open(path, encoding="utf-8").read()
    except OSError:
        raise Fail("cannot read the template")
    m = re.search(r"^Parameters:[ \t]*\n(.*?)(?=^\S)", text, re.M | re.S)
    if not m:
        raise Fail("template has no Parameters block")
    return re.findall(r"^  ([A-Za-z][A-Za-z0-9]*):[ \t]*(?:#.*)?$", m.group(1), re.M)


def params(a):
    if os.path.lexists(a.write_args):
        os.remove(a.write_args)
    names = template_params(a.template)
    boot = one_stack(load(a.bootstrap), "bootstrap")
    cen = one_stack(load(a.central), "central")
    if boot.get("StackName") != BOOT_STACK:
        raise Fail("--bootstrap is not the %s stack" % BOOT_STACK)
    if cen.get("StackName") != CENTRAL_STACK:
        raise Fail("--central is not the %s stack" % CENTRAL_STACK)
    if boot["StackStatus"] not in OK_BOOTSTRAP:
        raise Fail("bootstrap stack state is not one of %s" % ", ".join(sorted(OK_BOOTSTRAP)))
    if cen["StackStatus"] not in OK_CENTRAL:
        raise Fail("central stack state is not one of %s" % ", ".join(sorted(OK_CENTRAL)))
    for label, s in (("bootstrap", boot), ("central", cen)):
        if s["StackStatus"] == "UPDATE_ROLLBACK_COMPLETE":
            print("WARN: %s stack is UPDATE_ROLLBACK_COMPLETE; compare the live trust with H1 first" % label)
    bp = kv(boot.get("Parameters"), "ParameterKey", "ParameterValue")
    cp = kv(cen.get("Parameters"), "ParameterKey", "ParameterValue")
    if len(set(names)) != len(names) or set(names) != set(bp):
        extra = sorted(set(names) ^ set(bp))
        raise Fail("template parameter names differ from the bootstrap stack keys: %s (adding a parameter is out of scope)"
                   % ", ".join(extra))
    sync = list(SYNC_OTHER) + list(VERCEL_KEYS)
    for k in sync:
        if k not in cp:
            raise Fail("central stack has no parameter %s" % k)
    bad = [k for k in SYNC_OTHER if bp.get(k) != cp.get(k)]
    if bad:
        raise Fail("parameters differ between the stacks (out of scope for this update): %s" % ", ".join(bad))
    carn, cslug = cp["VercelOidcProviderArn"], cp["VercelTeamSlug"]
    if not carn or not cslug:
        raise Fail("central VercelOidcProviderArn / VercelTeamSlug is empty")
    m = PROVIDER.fullmatch(carn)
    if not m or m.group(2) != cslug:
        raise Fail("central VercelOidcProviderArn is not the Team provider of central VercelTeamSlug")
    if not bp.get("VercelOidcProviderArn"):
        raise Fail("bootstrap VercelOidcProviderArn is empty (a stack that creates the provider is out of scope)")
    bm = PROVIDER.fullmatch(bp["VercelOidcProviderArn"])
    if not bm or bm.group(1) != m.group(1):
        raise Fail("bootstrap and central VercelOidcProviderArn are not from the same account")
    if a.all_previous:
        bad = [k for k in VERCEL_KEYS if bp.get(k) != cp.get(k)]
        if bad:
            raise Fail("--all-previous: the stacks still differ in: %s" % ", ".join(bad))
        bo = kv(boot.get("Outputs"), "OutputKey", "OutputValue")
        co = kv(cen.get("Outputs"), "OutputKey", "OutputValue")
        for o in ROLE_OUTPUTS:
            if o in bo:
                if bo[o] != co.get(o):
                    raise Fail("output %s differs from central" % o)
            else:
                print("NOTE: bootstrap has no output %s" % o)
    args = []
    for n in names:
        if not a.all_previous and n in VERCEL_KEYS:
            args.append({"ParameterKey": n, "ParameterValue": cp[n]})
        else:
            args.append({"ParameterKey": n, "UsePreviousValue": True})
    tmp = a.write_args + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(args, f, indent=2)
    os.replace(tmp, a.write_args)
    print("parameters file written (%d keys, mode %s)" % (len(args), "all-previous" if a.all_previous else "vercel-correction"))


def trust_doc(v):
    if isinstance(v, str):
        try:
            v = json.loads(v)
        except ValueError:
            return None
    return v if isinstance(v, dict) else None


def context(rc, key):
    raw = rc.get(key)
    if not isinstance(raw, str):
        return None
    try:
        doc = json.loads(raw)
    except ValueError:
        return None
    props = doc.get("Properties") if isinstance(doc, dict) else None
    return props if isinstance(props, dict) else None


def changeset(a):
    cs = load(a.change_set)
    if not isinstance(cs, dict):
        raise Fail("change set JSON is not an object")
    if cs.get("StackName") != BOOT_STACK:
        raise Fail("change set is not a change set of the %s stack" % BOOT_STACK)
    if cs.get("Status") != "CREATE_COMPLETE":
        raise Fail("change set Status is not CREATE_COMPLETE")
    if cs.get("ExecutionStatus") != "AVAILABLE":
        raise Fail("change set ExecutionStatus is not AVAILABLE")
    if str(cs.get("ChangeSetName", "")).startswith("samcli-deploy"):
        raise Fail("change set name starts with samcli-deploy (made by the SAM CLI, not by step 10)")
    trust = {}
    for t in a.trust:
        role, sep, path = t.partition("=")
        if not sep:
            role, path = "VercelConsoleRole", t
        trust[role] = path
    changes = cs.get("Changes")
    if not isinstance(changes, list):
        raise Fail("change set has no Changes list")
    found = []
    for c in changes:
        rc = c.get("ResourceChange") if isinstance(c, dict) else None
        if not isinstance(rc, dict):
            raise Fail("a change entry has no ResourceChange")
        found.append((rc.get("LogicalResourceId"), rc.get("Action"), rc))
    want = sorted(a.expect_change)
    got = sorted("%s:%s" % (i, act) for i, act, _ in found)
    if got != want:
        extra = sorted(set(got) - set(want))
        missing = sorted(set(want) - set(got))
        raise Fail("changes differ from the expected list; not expected: %s; missing: %s"
                   % (", ".join(extra) or "-", ", ".join(missing) or "-"))
    for logical, action, rc in found:
        if action == "Modify" and rc.get("Replacement") != "False":
            raise Fail("%s: Replacement is not False" % logical)
        if logical in ANCHORS:
            anchor(logical, action, rc, trust)
    print("changes: %s" % (", ".join(got) or "none"))


def same_json(x, y):
    return json.dumps(x, sort_keys=True) == json.dumps(y, sort_keys=True)


def anchor(logical, action, rc, trust):
    if action != "Modify":
        raise Fail("%s: anchor role action %s (only Modify of the trust policy is allowed)" % (logical, action))
    details = rc.get("Details")
    if not isinstance(details, list):
        raise Fail("%s: no Details" % logical)
    for d in details:
        t = d.get("Target") if isinstance(d, dict) else None
        if not isinstance(t, dict) or t.get("Attribute") != "Properties" or t.get("Name") != "AssumeRolePolicyDocument":
            raise Fail("%s: a change target is not AssumeRolePolicyDocument" % logical)
    path = trust.get(logical)
    if not path:
        raise Fail("%s: no --trust file for this anchor role" % logical)
    h1 = load(path)
    if isinstance(h1, dict) and isinstance(h1.get("Role"), dict):
        h1 = h1["Role"].get("AssumeRolePolicyDocument")
    h1 = trust_doc(h1)
    if h1 is None:
        raise Fail("%s: the --trust file is not a trust policy JSON object" % logical)
    before, after = context(rc, "BeforeContext"), context(rc, "AfterContext")
    if before is None or after is None:
        raise Fail("%s: BeforeContext/AfterContext missing; update the AWS CLI (describe-change-set --include-property-values "
                   "needs a current AWS CLI) and make the change set again" % logical)
    bd = {k: v for k, v in before.items() if k != "AssumeRolePolicyDocument"}
    ad = {k: v for k, v in after.items() if k != "AssumeRolePolicyDocument"}
    if not same_json(bd, ad):
        diff = sorted(k for k in set(bd) | set(ad) if not same_json(bd.get(k), ad.get(k)))
        raise Fail("%s: properties other than the trust policy change: %s" % (logical, ", ".join(diff)))
    actx = trust_doc(after.get("AssumeRolePolicyDocument"))
    if actx is None or not same_json(actx, h1):
        raise Fail("%s: AfterContext trust policy is missing or differs from H1" % logical)
    if not details:
        raise Fail("%s: no change detail with AfterValue" % logical)
    for d in details:
        av = trust_doc(d["Target"].get("AfterValue"))
        if av is None:
            raise Fail("%s: AfterValue missing or not decided; update the AWS CLI and make the change set again" % logical)
        if not same_json(av, h1):
            raise Fail("%s: AfterValue trust policy differs from H1" % logical)


def secret_suffix_equal(expected, actual):
    if not isinstance(expected, str) or not isinstance(actual, str) or not expected.endswith("-??????"):
        return False
    exp = expected[:-7]
    if ":secret:" not in exp:
        return False
    return re.fullmatch(re.escape(exp) + r"-[A-Za-z0-9]{6}", actual) is not None


def leaf_pairs(e, a, out, path=()):
    """Collect the (expected, actual) leaves that differ; any difference in shape (key set, list length, type) is a Fail."""
    if isinstance(e, dict) and isinstance(a, dict):
        if set(e) != set(a):
            raise Fail("policy document: a key was added or removed")
        for k in e:
            leaf_pairs(e[k], a[k], out, path + (k,))
    elif isinstance(e, list) and isinstance(a, list):
        if len(e) != len(a):
            raise Fail("policy document: a list has another length")
        for i, (x, y) in enumerate(zip(e, a)):
            leaf_pairs(x, y, out, path + (i,))
    elif isinstance(e, (dict, list)) or isinstance(a, (dict, list)):
        raise Fail("policy document: a value has another type")
    elif type(e) is not type(a):
        raise Fail("policy document: a value has another type")
    elif e != a:
        out.append((e, a, path))


def whole_document_secret_suffix(p):
    """PropertyPath is exactly /Policies/0/PolicyDocument: ExpectedValue/ActualValue are the whole documents as JSON strings.
    Allowed: exactly one leaf differs and it is the secret ARN random suffix."""
    docs = []
    for k in ("ExpectedValue", "ActualValue"):
        v = p.get(k)
        if not isinstance(v, str):
            raise Fail("policy document value is not a JSON string")
        try:
            docs.append(json.loads(v))
        except ValueError:
            raise Fail("policy document value is not JSON")
    out = []
    leaf_pairs(docs[0], docs[1], out)
    if len(out) != 1:
        raise Fail("policy document: exactly one value may differ")
    if not secret_suffix_equal(out[0][0], out[0][1]):
        raise Fail("policy document: the difference is more than the secret ARN random suffix")
    if not RESOURCE_LEAF.fullmatch("/" + "/".join(str(k) for k in out[0][2])) or \
            any(isinstance(k, str) and k.isdigit() for k in out[0][2]):
        raise Fail("policy document: the differing value is not a Statement Resource")


def trust_same(a):
    x, y = load(a.expected), load(a.actual)
    if isinstance(x, dict) and isinstance(x.get("Role"), dict):
        x = x["Role"].get("AssumeRolePolicyDocument")
    if isinstance(y, dict) and isinstance(y.get("Role"), dict):
        y = y["Role"].get("AssumeRolePolicyDocument")
    # dicts compare without key order; lists keep their order (a different order is a FAIL on purpose)
    for v in (x, y):
        if not isinstance(v, dict) or "Version" not in v or not isinstance(v.get("Statement"), list) or not v["Statement"]:
            raise Fail("an input is not a trust policy (needs Version and a non-empty Statement list)")
    if x != y or not same_json(x, y):
        raise Fail("the two trust policies differ")
    print("same")


def drift(a):
    st = load(a.status)
    if not isinstance(st, dict):
        raise Fail("detection status JSON is not an object")
    sid = st.get("StackId")
    if not isinstance(sid, str) or BOOT_STACK_ID.fullmatch(sid) is None:
        raise Fail("detection status is not of the %s stack" % BOOT_STACK)
    if st.get("DetectionStatus") != "DETECTION_COMPLETE":
        raise Fail("DetectionStatus is not DETECTION_COMPLETE (detection not finished or failed)")
    doc = load(a.drifts)
    items = doc.get("StackResourceDrifts") if isinstance(doc, dict) else None
    if not isinstance(items, list):
        raise Fail("no StackResourceDrifts list")
    # The list and the status file must describe the same stack, and the status must agree with whether the list is empty.
    # DriftedStackResourceCount is not compared with len(items): the list is filtered to MODIFIED/DELETED and the AWS docs do
    # not say whether the count includes other drift states, so a count check could give a false FAIL (or a false PASS).
    for d in items:
        if not isinstance(d, dict) or d.get("StackId") != sid:
            raise Fail("a drift item is not of the stack in the detection status file")
    drift_status = st.get("StackDriftStatus")
    if not items and drift_status != "IN_SYNC":
        raise Fail("the drift list is empty but the stack is not IN_SYNC in the detection status file")
    if items and drift_status != "DRIFTED":
        raise Fail("the drift list has items but the stack is not DRIFTED in the detection status file")
    for d in items:
        logical, status = d.get("LogicalResourceId"), d.get("StackResourceDriftStatus")
        if status not in ("MODIFIED", "DELETED"):
            raise Fail("%s: drift status is not MODIFIED or DELETED (file made with another filter?)" % logical)
        if status == "DELETED":
            raise Fail("%s: DELETED" % logical)
        if logical not in DRIFT_ROLES:
            raise Fail("%s: MODIFIED, only CentralRole and VercelConsoleRole may differ" % logical)
        diffs = d.get("PropertyDifferences")
        if not isinstance(diffs, list) or len(diffs) != 1:
            raise Fail("%s: exactly one property difference is allowed" % logical)
        p = diffs[0]
        path = str(p.get("PropertyPath", ""))
        if path == "/Policies/0/PolicyDocument":
            try:
                whole_document_secret_suffix(p)
            except Fail as e:
                raise Fail("%s: %s" % (logical, e))
        elif not path.startswith("/Policies/0/PolicyDocument/") or ".." in path.split("/"):
            raise Fail("%s: difference outside /Policies/0/PolicyDocument" % logical)
        elif RESOURCE_SUBPATH.fullmatch(path) is None:
            raise Fail("%s: the difference is not in a Statement Resource" % logical)
        elif not secret_suffix_equal(p.get("ExpectedValue"), p.get("ActualValue")):
            raise Fail("%s: difference is more than the secret ARN random suffix" % logical)
    seen = [d.get("LogicalResourceId") for d in items]
    if len(seen) != len(set(seen)):
        raise Fail("a resource appears twice")
    print("drift: %s" % (", ".join(sorted(seen)) or "none"))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("params")
    p.add_argument("--template", required=True)
    p.add_argument("--bootstrap", required=True)
    p.add_argument("--central", required=True)
    p.add_argument("--write-args", required=True)
    p.add_argument("--all-previous", action="store_true")
    c = sub.add_parser("changeset")
    c.add_argument("--change-set", required=True)
    c.add_argument("--trust", action="append", required=True)
    c.add_argument("--expect-change", action="append", default=[])
    d = sub.add_parser("drift")
    d.add_argument("--drifts", required=True)
    d.add_argument("--status", required=True)
    t = sub.add_parser("trust-same")
    t.add_argument("--expected", required=True)
    t.add_argument("--actual", required=True)
    a = ap.parse_args(argv)
    try:
        {"params": params, "changeset": changeset, "drift": drift, "trust-same": trust_same}[a.cmd](a)
        if a.cmd == "trust-same":
            return 0
    except Fail as e:
        print("FAIL: %s" % e)
        return 1
    except (AttributeError, TypeError, KeyError, IndexError, ValueError):
        print("FAIL: an input has an unexpected shape")
        return 1
    print("PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
