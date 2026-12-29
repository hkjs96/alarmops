"""#422: the five identifying central values are GitHub `central` environment SECRETS, not variables.

Written from the acceptance criteria, before the implementation: expectations come from the criteria (names, shapes, phrases), never
from the implementation's output. Offline. Run from the repo root:  python -m unittest discover -s infra/test -v

The five keys: VERCEL_TEAM_SLUG, VERCEL_OIDC_PROVIDER_ARN, SES_IDENTITY_ARN, SES_FROM_ADDRESS, SSO_ALLOWED_DOMAINS.
The seven that stay variables: CENTRAL_DEPLOY_ROLE_ARN, SAM_ARTIFACT_BUCKET, VERCEL_PROJECT_NAME, ALARM_TOPIC_ARN, CENTRAL_BUS_NAME,
DLQ_OPS_ROLE_ARN, REMEDIATION_EXECUTION.

Fixed here (the implementation must follow):
  workflows  deploy-central.yml / preflight.yml: only `${{ secrets.<KEY> }}` reads the five values; `vars.<KEY>` only as
             `${{ vars.<KEY> != '' }}` (env VARSET_<KEY>); the resolver step gets SECRET_<KEY> and VARSET_<KEY>.
  resolver   central-params.mjs: SECRET_<KEY>, VARSET_<KEY>; stdout `<Name> source=secret`; `::error::central-params <KEY> secret-missing`,
             `::warning::central-params <KEY> variable-still-set`, `::warning::central-params <KEY> config-overrides-secret`.
  script     infra/scripts/setup-github-environments.sh refuses `--var central:<five keys>=...` (exit 2) and does not set
             VERCEL_OIDC_PROVIDER_ARN with --from-stack.
  docs       the phrases below, found by marker text and not by line number.
Fake values: accounts 1234567896xx and example.test only.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"
SCRIPTS = ROOT / ".github" / "scripts"

FIVE = ["VERCEL_TEAM_SLUG", "VERCEL_OIDC_PROVIDER_ARN", "SES_IDENTITY_ARN", "SES_FROM_ADDRESS", "SSO_ALLOWED_DOMAINS"]
REST = ["CENTRAL_DEPLOY_ROLE_ARN", "SAM_ARTIFACT_BUCKET", "VERCEL_PROJECT_NAME", "ALARM_TOPIC_ARN", "CENTRAL_BUS_NAME",
        "DLQ_OPS_ROLE_ARN", "REMEDIATION_EXECUTION"]
PARAM = {
    "VERCEL_OIDC_PROVIDER_ARN": "VercelOidcProviderArn",
    "VERCEL_TEAM_SLUG": "VercelTeamSlug",
    "SES_IDENTITY_ARN": "SesIdentityArn",
    "SES_FROM_ADDRESS": "SesFromAddress",
    "SSO_ALLOWED_DOMAINS": "SsoAllowedDomains",
}
FIVE_ALT = "|".join(FIVE)
NOT_SET = "is not set in the central environment"

DEPLOY_TEXT = (WORKFLOWS / "deploy-central.yml").read_text(encoding="utf-8")
PREFLIGHT_TEXT = (WORKFLOWS / "preflight.yml").read_text(encoding="utf-8")
DEPLOY = yaml.safe_load(DEPLOY_TEXT)
PREFLIGHT = yaml.safe_load(PREFLIGHT_TEXT)
WORKFLOW_FILES = {"deploy-central.yml": (DEPLOY_TEXT, DEPLOY), "preflight.yml": (PREFLIGHT_TEXT, PREFLIGHT)}


def read(*parts: str) -> str:
    return ROOT.joinpath(*parts).read_text(encoding="utf-8")


# The docs this file reads. ci-changes.test.mjs ('docs/ paths read by tests turn on the right job') finds them on these lines.
DOC_GO_LIVE = ROOT / "docs" / "GO-LIVE.md"
DOC_CONFIG_VARIABLES = ROOT / "docs" / "CONFIG-VARIABLES.md"
DOC_SETUP_GOOGLE_SSO = ROOT / "docs" / "SETUP-GOOGLE-SSO.md"
DOC_SETUP_VERCEL = ROOT / "docs" / "SETUP-VERCEL.md"
DOC_API_CONTRACT = ROOT / "docs" / "API-CONTRACT.md"
DOC_REHEARSAL = ROOT / "docs" / "qa" / "rehearsal-e2e.md"


def steps_of(job: dict) -> list[dict]:
    return job["steps"]


def run_of(step: dict) -> str:
    return step.get("run", "")


def job_dump(job: dict) -> str:
    return json.dumps(job)


def secret_names(text: str) -> set[str]:
    return set(re.findall(r"secrets\.([A-Za-z_][A-Za-z0-9_]*)", text))


# ---------------------------------------------------------------------------------------------------------------------------------
# workflows
# ---------------------------------------------------------------------------------------------------------------------------------
class WorkflowSecrets(unittest.TestCase):
    def test_five_keys_are_read_only_as_secrets_and_vars_only_as_the_set_flag(self):
        for name, (text, _) in WORKFLOW_FILES.items():
            for k in FIVE:
                n_secret = len(re.findall(r"secrets\.%s\b" % k, text))
                n_secret_ok = text.count("${{ secrets.%s }}" % k)
                self.assertEqual(n_secret, n_secret_ok, f"{name}: every secrets.{k} must be exactly ${{{{ secrets.{k} }}}}")
                n_var = len(re.findall(r"vars\.%s\b" % k, text))
                n_var_ok = text.count("${{ vars.%s != '' }}" % k)
                self.assertEqual(n_var, n_var_ok, f"{name}: every vars.{k} must be exactly ${{{{ vars.{k} != '' }}}}")

    def test_deploy_central_reads_all_five_as_secrets_and_flags(self):
        for k in FIVE:
            self.assertIn("${{ secrets.%s }}" % k, DEPLOY_TEXT, k)
            self.assertIn("${{ vars.%s != '' }}" % k, DEPLOY_TEXT, k)

    def test_deploy_central_secret_names_are_a_subset_of_the_five(self):
        names = secret_names(DEPLOY_TEXT)
        self.assertTrue(names <= set(FIVE), sorted(names - set(FIVE)))

    def test_preflight_secret_names_per_job(self):
        jobs = PREFLIGHT["jobs"]
        self.assertEqual(secret_names(job_dump(jobs["db"])), {"DEV_DATABASE_URL", "DEV_DIRECT_URL"})
        self.assertEqual(secret_names(job_dump(jobs["vars"])), {"SSO_ALLOWED_DOMAINS", "SES_IDENTITY_ARN", "SES_FROM_ADDRESS"})
        # #426: the aws job compares the SES identity itself, from its own `preflight` environment secret (no hash crosses jobs)
        self.assertEqual(secret_names(job_dump(jobs["aws"])), {"SES_IDENTITY_ARN"})
        self.assertEqual(secret_names(json.dumps({k: v for k, v in PREFLIGHT.items() if k != "jobs"})), set())
        extra = set(jobs) - {"vars", "db", "aws"}
        self.assertEqual(extra, set(), "unexpected jobs need their own assertion")

    def test_preflight_vars_job_passes_secret_and_set_flag(self):
        step = next(s for s in steps_of(PREFLIGHT["jobs"]["vars"]) if "preflight-vars.mjs" in run_of(s))
        env = step["env"]
        for k in FIVE:  # #426: the two Vercel keys get a leftover-variable flag too
            self.assertEqual(env.get("VARSET_" + k), "${{ vars.%s != '' }}" % k, k)
        for k in ("SSO_ALLOWED_DOMAINS", "SES_IDENTITY_ARN", "SES_FROM_ADDRESS"):
            self.assertEqual(env.get(k), "${{ secrets.%s }}" % k, k)
        self.assertEqual(env.get("ALARM_TOPIC_ARN"), "${{ vars.ALARM_TOPIC_ARN }}")

    def test_no_secret_or_var_fallback_and_no_inherit(self):
        for name, (text, _) in WORKFLOW_FILES.items():
            self.assertIsNone(re.search(r"(?:secrets|vars)\.\w+\s*\|\||\|\|\s*(?:secrets|vars)\.", text), name)
            self.assertIsNone(re.search(r"secrets:\s*inherit", text), name)

    def test_check_config_vars_regex_is_unchanged_and_names_are_seven_plus_five(self):
        src = read(".github", "scripts", "check-config.test.mjs")
        self.assertIn(r"/vars\.([A-Z][A-Z0-9_]*)/g", src)
        names = set(re.findall(r"vars\.([A-Z][A-Z0-9_]*)", DEPLOY_TEXT))
        self.assertEqual(names, set(REST) | set(FIVE))
        self.assertEqual(len(names), 12)

    def test_central_params_variable_overrides_assertion_is_kept(self):
        src = read(".github", "scripts", "central-params.test.mjs")
        self.assertIn("::warning::central-params CENTRAL_BUS_NAME config-overrides-variable", src)

    def test_secret_jobs_use_the_central_environment(self):
        for name, (_, wf) in WORKFLOW_FILES.items():
            referencing = []
            for jname, job in wf["jobs"].items():
                names = secret_names(job_dump(job)) & set(FIVE)
                if names:
                    referencing.append(jname)
                    # #426: preflight's aws job holds SES_IDENTITY_ARN in the `preflight` environment (it needs it next to the AWS role)
                    want_env = "preflight" if (name, jname) == ("preflight.yml", "aws") else "central"
                    self.assertEqual(job.get("environment"), want_env, f"{name}:{jname}")
            if name == "deploy-central.yml":
                self.assertEqual(sorted(referencing), ["apply", "plan"])
            else:
                self.assertEqual(sorted(referencing), ["aws", "vars"])

    def test_permissions_are_those_of_fe722c6(self):
        self.assertEqual(DEPLOY["permissions"], {"contents": "read"})
        want = {
            "gate": {"contents": "read", "actions": "read"},
            "build": {"contents": "read"},
            "checks": {"contents": "read"},
            "plan": {"contents": "read", "id-token": "write"},
            "apply": {"contents": "read", "id-token": "write"},
        }
        self.assertEqual({k: v.get("permissions") for k, v in DEPLOY["jobs"].items()}, want)
        self.assertEqual(PREFLIGHT["permissions"], {})
        want_pf = {
            "vars": {"contents": "read"},
            "db": {"contents": "read"},
            "aws": {"contents": "read", "id-token": "write"},
        }
        self.assertEqual({k: v.get("permissions") for k, v in PREFLIGHT["jobs"].items()}, want_pf)

    def test_no_run_body_holds_a_secrets_expression(self):
        for name, (_, wf) in WORKFLOW_FILES.items():
            for jname, job in wf["jobs"].items():
                for st in steps_of(job):
                    self.assertNotIn("${{ secrets.", run_of(st), f"{name}:{jname}:{st.get('name')}")

    def test_secret_env_is_never_expanded_on_an_echo_or_printf_line(self):
        seen = 0
        for name, (_, wf) in WORKFLOW_FILES.items():
            for jname, job in wf["jobs"].items():
                for st in steps_of(job):
                    env = st.get("env") or {}
                    secret_env = [k for k, v in env.items() if "secrets." in str(v)]
                    if not secret_env:
                        continue
                    seen += 1
                    for line in run_of(st).split("\n"):
                        if not re.search(r"\b(echo|printf)\b", line):
                            continue
                        where = f"{name}:{jname}:{st.get('name')}: {line.strip()}"
                        self.assertNotIn("${!", line, where)
                        for k in secret_env:
                            self.assertIsNone(re.search(r"\$%s(?![A-Za-z0-9_])" % re.escape(k), line), where)
                            self.assertNotIn("${%s" % k, line, where)
        self.assertGreaterEqual(seen, 4, "plan required step, plan resolver, apply trust check and preflight vars receive secrets")


class PlanRequiredStep(unittest.TestCase):
    plan = DEPLOY["jobs"]["plan"]

    def required_step(self) -> dict:
        found = [s for s in steps_of(self.plan) if {"PROVIDER", "TEAM"} <= set((s.get("env") or {}))]
        self.assertEqual(len(found), 1, "one plan step checks the required values (env PROVIDER and TEAM)")
        return found[0]

    def run_step(self, **env_over) -> subprocess.CompletedProcess:
        step = self.required_step()
        env = {
            "PATH": os.environ["PATH"],
            "ROLE": "arn:aws:iam::123456789600:role/x-example.test",
            "PROVIDER": "arn:aws:iam::123456789601:oidc-provider/oidc.vercel.com",
            "TEAM": "team-example-test",
            "PROJECT": "alarmops-example-test",
            "SAM_ARTIFACT_BUCKET": "sam-bucket.example.test",
        }
        env.update(env_over)
        return subprocess.run(["bash", "-c", run_of(step)], cwd=ROOT, env=env, capture_output=True, text=True, stdin=subprocess.DEVNULL)

    def test_env_is_secret_for_provider_and_team_and_variable_for_the_rest(self):
        env = self.required_step()["env"]
        self.assertEqual(env["PROVIDER"], "${{ secrets.VERCEL_OIDC_PROVIDER_ARN }}")
        self.assertEqual(env["TEAM"], "${{ secrets.VERCEL_TEAM_SLUG }}")

    def test_empty_provider_stops_with_the_secret_message(self):
        r = self.run_step(PROVIDER="")
        out = r.stdout + r.stderr
        self.assertEqual(r.returncode, 1, out)
        self.assertIn("Environment secret VERCEL_OIDC_PROVIDER_ARN " + NOT_SET, out)
        self.assertNotIn("Environment variable", out)
        self.assertNotIn("123456789", out)
        self.assertNotIn("example.test", out)

    def test_empty_team_stops_with_the_secret_message(self):
        r = self.run_step(TEAM="")
        out = r.stdout + r.stderr
        self.assertEqual(r.returncode, 1, out)
        self.assertIn("Environment secret VERCEL_TEAM_SLUG " + NOT_SET, out)
        self.assertNotIn("VERCEL_OIDC_PROVIDER_ARN", out)
        self.assertNotIn("123456789", out)
        self.assertNotIn("example.test", out)

    def test_order_required_step_and_resolver_before_credentials(self):
        steps = steps_of(self.plan)
        cred = next(i for i, s in enumerate(steps) if str(s.get("uses", "")).startswith("aws-actions/configure-aws-credentials"))
        req = steps.index(self.required_step())
        res = next(i for i, s in enumerate(steps) if "central-params.mjs" in run_of(s))
        self.assertLess(req, cred)
        self.assertLess(res, cred)

    def test_apply_trust_check_reads_the_provider_from_the_secret(self):
        step = next(s for s in steps_of(DEPLOY["jobs"]["apply"]) if s.get("name") == "Check trust principals")
        self.assertEqual(step["env"]["PROVIDER"], "${{ secrets.VERCEL_OIDC_PROVIDER_ARN }}")


# ---------------------------------------------------------------------------------------------------------------------------------
# central-params.mjs
# ---------------------------------------------------------------------------------------------------------------------------------
C_KEYS = ["CONSOLE_ORIGIN", "TRUSTED_PROXY", "DATABASE_POOLER", "GOOGLE_CLIENT_ID", "SSO_ALLOWED_DOMAINS", "BUS_ALLOWLIST_GUARD",
          "AWS_PARTITION", "SES_IDENTITY_ARN", "SES_FROM_ADDRESS", "ALARM_TOPIC_ARN", "CENTRAL_BUS_NAME", "DLQ_OPS_ROLE_ARN",
          "REMEDIATION_EXECUTION"]
DEPLOY_ACCOUNT = "123456789600"
DEPLOY_ROLE = f"arn:aws:iam::{DEPLOY_ACCOUNT}:role/AlarmOpsCentral-Deploy"
SECRET_VALUES = {
    "VERCEL_OIDC_PROVIDER_ARN": "arn:aws:iam::123456789601:oidc-provider/oidc.vercel.com",
    "VERCEL_TEAM_SLUG": "team-example-test",
    "SES_IDENTITY_ARN": "arn:aws:ses:ap-northeast-2:123456789601:identity/alerts.example.test",
    "SES_FROM_ADDRESS": "alarms@alerts.example.test",
    "SSO_ALLOWED_DOMAINS": "corp.example.test,example.test",
}
# pieces that must never show up on stdout or stderr
FRAGMENTS = ["123456789601", "example.test", "alerts", "alarms@", "oidc.vercel.com", "team-example", "corp."]


def canon_config(values: dict | None = None) -> str:
    values = values or {}
    pending = [k for k in C_KEYS if k not in values]
    return json.dumps({"version": 1, "env": "dev", "values": values, "pending": pending, "off": []}, indent=2) + "\n"


class CentralParams(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        assert shutil.which("node"), "node is required (the infra job installs it)"

    def resolve(self, secrets=None, varset=None, variables=None, values=None, include_vercel=True):
        """secrets: key -> value (defaults to the five fake values); varset: key -> 'true'|'false'."""
        sec = dict(SECRET_VALUES) if secrets is None else dict(secrets)
        d = tempfile.mkdtemp(prefix="cp422-")
        self.addCleanup(shutil.rmtree, d, ignore_errors=True)
        cfg, out = Path(d) / "dev.json", Path(d) / "central-params.txt"
        cfg.write_text(canon_config(values), encoding="utf-8")
        env = {"PATH": os.environ["PATH"], "CENTRAL_DEPLOY_ROLE_ARN": DEPLOY_ROLE, "VAR_VERCEL_PROJECT_NAME": "alarmops-console"}
        for k in FIVE:
            env["SECRET_" + k] = sec.get(k, "")
            env["VARSET_" + k] = (varset or {}).get(k, "false")
        for k, v in (variables or {}).items():
            env["VAR_" + k] = v
        r = subprocess.run(["node", str(SCRIPTS / "central-params.mjs"), "--config", str(cfg), "--out", str(out)],
                           cwd=ROOT, env=env, capture_output=True, text=True, stdin=subprocess.DEVNULL)
        text = out.read_text(encoding="utf-8") if out.exists() else None
        written = None if text is None else dict(l.split("=", 1) for l in text.split("\n") if l)
        return r, r.stdout + r.stderr, written

    def assert_no_fragments(self, out: str, extra=()):
        for f in [*FRAGMENTS, *extra]:
            self.assertNotIn(f, out, f"fragment {f!r} printed:\n{out}")

    def test_secrets_are_used_unchanged_and_marked_source_secret(self):
        r, out, written = self.resolve()
        self.assertEqual(r.returncode, 0, out)
        for k in FIVE:
            self.assertIn(f"{PARAM[k]} source=secret", out.split("\n"), k)
            self.assertEqual(written[PARAM[k]], SECRET_VALUES[k], k)
        self.assertEqual(written["VercelProjectName"], "alarmops-console")
        self.assertEqual(len(written), 10)
        self.assert_no_fragments(out)
        self.assertNotIn("variable-still-set", out)

    def test_set_flag_with_empty_secret_is_an_error_for_each_key(self):
        for k in FIVE:
            sec = {**SECRET_VALUES, k: ""}
            r, out, written = self.resolve(secrets=sec, varset={k: "true"})
            self.assertEqual(r.returncode, 1, f"{k}\n{out}")
            self.assertIn(f"::error::central-params {k} secret-missing", out.split("\n"), k)
            self.assertIsNone(written, f"{k}: no output file after a failure")
            self.assert_no_fragments(out)

    def test_set_flag_with_secret_warns_and_uses_the_secret(self):
        for k in FIVE:
            r, out, written = self.resolve(varset={k: "true"})
            self.assertEqual(r.returncode, 0, f"{k}\n{out}")
            self.assertIn(f"::warning::central-params {k} variable-still-set", out.split("\n"), k)
            self.assertEqual(written[PARAM[k]], SECRET_VALUES[k], k)
            self.assertEqual(out.count("variable-still-set"), 1, "only the key whose variable is still set")
            self.assert_no_fragments(out)

    def test_no_warning_when_the_flag_is_false(self):
        r, out, _ = self.resolve(varset={k: "false" for k in FIVE})
        self.assertEqual(r.returncode, 0, out)
        self.assertNotIn("variable-still-set", out)

    def test_all_empty_ses_and_sso_default_to_empty_and_vercel_keys_fail(self):
        keep = {k: SECRET_VALUES[k] for k in ("VERCEL_OIDC_PROVIDER_ARN", "VERCEL_TEAM_SLUG")}
        r, out, written = self.resolve(secrets=keep)
        self.assertEqual(r.returncode, 0, out)
        for k in ("SES_IDENTITY_ARN", "SES_FROM_ADDRESS", "SSO_ALLOWED_DOMAINS"):
            self.assertEqual(written[PARAM[k]], '""', k)
            self.assertIn(f"{PARAM[k]} source=default", out.split("\n"), k)
        for k in ("VERCEL_OIDC_PROVIDER_ARN", "VERCEL_TEAM_SLUG"):
            only_other = {x: SECRET_VALUES[x] for x in FIVE if x != k}
            r, out, written = self.resolve(secrets=only_other)
            self.assertEqual(r.returncode, 1, out)
            self.assertIn(f"::error::central-params {k} bad-format", out.split("\n"), k)
            self.assertIsNone(written)

    def test_config_values_beat_the_secret_for_ses_with_a_warning_and_no_value_printed(self):
        values = {
            "SES_IDENTITY_ARN": "arn:aws:ses:ap-northeast-2:{CENTRAL_ACCOUNT_ID}:identity/example.test",
            "SES_FROM_ADDRESS": "noreply@example.test",
        }
        r, out, written = self.resolve(values=values)
        self.assertEqual(r.returncode, 0, out)
        lines = out.split("\n")
        for k in ("SES_IDENTITY_ARN", "SES_FROM_ADDRESS"):
            self.assertIn(f"::warning::central-params {k} config-overrides-secret", lines, k)
            self.assertIn(f"{PARAM[k]} source=config", lines, k)
        self.assertEqual(written["SesIdentityArn"], f"arn:aws:ses:ap-northeast-2:{DEPLOY_ACCOUNT}:identity/example.test")
        self.assertEqual(written["SesFromAddress"], "noreply@example.test")
        self.assert_no_fragments(out.replace("example.test", ""), extra=["noreply"])
        self.assertNotIn("config-overrides-variable", out)

    def test_old_variable_set_and_empty_secret_is_fine_when_config_supplies_the_value(self):
        # GO-LIVE 4-5: the SES values move to config `values`; the old variable may still exist and the secret is empty.
        values = {
            "SES_IDENTITY_ARN": "arn:aws:ses:ap-northeast-2:{CENTRAL_ACCOUNT_ID}:identity/example.test",
            "SES_FROM_ADDRESS": "noreply@example.test",
        }
        for k in values:
            sec = {**SECRET_VALUES, k: ""}
            r, out, written = self.resolve(secrets=sec, varset={k: "true"}, values=values)
            self.assertEqual(r.returncode, 0, f"{k}\n{out}")
            self.assertIn(f"{PARAM[k]} source=config", out.split("\n"), k)
            self.assertNotIn("secret-missing", out, k)
            self.assertIsNotNone(written, k)

    def test_old_variable_set_and_empty_secret_is_fine_when_the_key_is_off(self):
        d = tempfile.mkdtemp(prefix="cp422off-")
        self.addCleanup(shutil.rmtree, d, ignore_errors=True)
        cfg, out_f = Path(d) / "dev.json", Path(d) / "central-params.txt"
        cfg.write_text(json.dumps({"version": 1, "env": "dev", "values": {}, "pending": [k for k in C_KEYS if k != "SES_FROM_ADDRESS"],
                                   "off": ["SES_FROM_ADDRESS"]}, indent=2) + "\n", encoding="utf-8")
        env = {"PATH": os.environ["PATH"], "CENTRAL_DEPLOY_ROLE_ARN": DEPLOY_ROLE, "VAR_VERCEL_PROJECT_NAME": "alarmops-console",
               "VARSET_SES_FROM_ADDRESS": "true", "SECRET_SES_FROM_ADDRESS": ""}
        for k in FIVE:
            if k != "SES_FROM_ADDRESS":
                env["SECRET_" + k] = SECRET_VALUES[k]
        r = subprocess.run(["node", str(SCRIPTS / "central-params.mjs"), "--config", str(cfg), "--out", str(out_f)],
                           cwd=ROOT, env=env, capture_output=True, text=True, stdin=subprocess.DEVNULL)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertNotIn("secret-missing", r.stdout + r.stderr)

    def test_no_override_warning_when_the_secret_is_empty(self):
        values = {
            "SES_IDENTITY_ARN": "arn:aws:ses:ap-northeast-2:{CENTRAL_ACCOUNT_ID}:identity/example.test",
            "SES_FROM_ADDRESS": "noreply@example.test",
        }
        sec = {k: v for k, v in SECRET_VALUES.items() if not k.startswith("SES_")}
        r, out, _ = self.resolve(secrets=sec, values=values)
        self.assertEqual(r.returncode, 0, out)
        self.assertNotIn("config-overrides-secret", out)

    def test_sso_in_config_values_still_fails_even_with_a_secret(self):
        for sec in (SECRET_VALUES, {k: v for k, v in SECRET_VALUES.items() if k != "SSO_ALLOWED_DOMAINS"}):
            r, out, written = self.resolve(secrets=sec, values={"SSO_ALLOWED_DOMAINS": "example.test"})
            self.assertEqual(r.returncode, 1, out)
            self.assertIn("::error::central-params SSO_ALLOWED_DOMAINS config-var-only-key", out.split("\n"))
            self.assertIsNone(written)

    def test_the_variable_only_keys_constant_keeps_its_name(self):
        src = (SCRIPTS / "central-params.mjs").read_text(encoding="utf-8")
        m = re.search(r"VAR_ONLY_KEYS[^\n]*=[^;]*;", src, re.S)
        self.assertIsNotNone(m)
        self.assertIn("SSO_ALLOWED_DOMAINS", m.group(0))


# ---------------------------------------------------------------------------------------------------------------------------------
# setup-github-environments.sh
# ---------------------------------------------------------------------------------------------------------------------------------
SETUP = ROOT / "infra" / "scripts" / "setup-github-environments.sh"
FAKE_GH = """#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
case "$*" in *users/*) echo 4242 ;; esac
exit 0
"""
FAKE_AWS = """#!/usr/bin/env bash
echo "$*" >> "$FAKE_AWS_LOG"
case "$*" in
  *DeployCentralRoleArn*) echo "arn:aws:iam::123456789602:role/AlarmOpsDeployCentral" ;;
  *DeployBusRoleArn*) echo "arn:aws:iam::123456789602:role/AlarmOpsDeployBus" ;;
  *SamArtifactBucketName*) echo "sam-artifacts.example.test" ;;
  *VercelOidcProviderArn*) echo "arn:aws:iam::123456789602:oidc-provider/oidc.vercel.com" ;;
  *) echo "fake-output" ;;
esac
"""


class SetupScript(unittest.TestCase):
    def sandbox(self):
        d = tempfile.mkdtemp(prefix="setup422-")
        self.addCleanup(shutil.rmtree, d, ignore_errors=True)
        for name, body in (("gh", FAKE_GH), ("aws", FAKE_AWS)):
            p = Path(d) / name
            p.write_text(body, encoding="utf-8")
            p.chmod(0o755)
        return Path(d)

    def run_script(self, *args):
        d = self.sandbox()
        env = {"PATH": f"{d}{os.pathsep}{os.environ['PATH']}", "FAKE_LOG": str(d / "gh.log"), "FAKE_AWS_LOG": str(d / "aws.log"), "HOME": str(d)}
        r = subprocess.run(["bash", str(SETUP), "--repo", "owner-example/repo-example", "--reviewer", "reviewer-example", *args],
                           cwd=ROOT, env=env, capture_output=True, text=True, stdin=subprocess.DEVNULL)
        gh = (d / "gh.log").read_text(encoding="utf-8") if (d / "gh.log").exists() else ""
        return r, gh

    def test_var_for_each_of_the_five_keys_is_refused_before_any_call(self):
        for k in FIVE:
            value = "zz-sentinel-example.test"
            r, gh = self.run_script("--var", f"central:{k}={value}")
            self.assertEqual(r.returncode, 2, f"{k}\n{r.stdout}{r.stderr}")
            self.assertEqual(gh, "", f"{k}: gh must not be called")
            self.assertIn(k, r.stderr)
            self.assertIn(f"gh secret set {k}", r.stderr)
            self.assertIn("--env central", r.stderr)
            self.assertNotIn("zz-sentinel", r.stdout + r.stderr)

    def test_var_key_and_environment_are_matched_case_insensitively(self):
        for k in FIVE:
            for arg in (f"central:{k.lower()}", f"central:{k.title()}", f"Central:{k}", f"CENTRAL:{k.lower()}", f"Central:{k.swapcase()}"):
                value = "zz-sentinel-example.test"
                r, gh = self.run_script("--var", f"{arg}={value}")
                self.assertEqual(r.returncode, 2, f"{arg}\n{r.stdout}{r.stderr}")
                self.assertEqual(gh, "", f"{arg}: gh must not be called")
                self.assertNotIn("zz-sentinel", r.stdout + r.stderr)
                self.assertIn(f"gh secret set {k} ", r.stderr)

    def test_var_for_a_remaining_key_still_works(self):
        r, gh = self.run_script("--envs", "central", "--var", "central:VERCEL_PROJECT_NAME=proj-example-test")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("variables/VERCEL_PROJECT_NAME", gh)

    def test_from_stack_does_not_set_the_provider_variable_but_sets_the_others(self):
        r, gh = self.run_script("--from-stack")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertNotIn("VERCEL_OIDC_PROVIDER_ARN", gh)
        for k in ("CENTRAL_DEPLOY_ROLE_ARN", "SAM_ARTIFACT_BUCKET", "CENTRAL_BUS_DEPLOY_ROLE_ARN"):
            self.assertIn(f"variables/{k}", gh, k)

    def test_closing_guidance_lists_gh_secret_set_for_each_key(self):
        r, _ = self.run_script("--from-stack")
        out = r.stdout
        for k in FIVE:
            pat = r"gh secret set %s\s+--repo\s+owner-example/repo-example\s+--env central\b" % k
            self.assertRegex(out, pat, k)


# ---------------------------------------------------------------------------------------------------------------------------------
# docs
# ---------------------------------------------------------------------------------------------------------------------------------
def lines_of(text: str) -> list[str]:
    return text.split("\n")


def between(text: str, start: str, end: str) -> str:
    i = text.index(start)
    j = text.index(end, i + len(start))
    return text[i:j]


class RepoWideSecretSet(unittest.TestCase):
    SKIP_DIRS = {".git", "node_modules", ".claude", ".next", "__pycache__", "test", "tests"}

    def test_gh_secret_set_for_the_five_keys_always_names_env_central(self):
        cmd = "gh secret " + "set"
        pat = re.compile(re.escape(cmd) + r"\s+(%s)\b" % FIVE_ALT)
        hits = 0
        for dirpath, dirnames, filenames in os.walk(ROOT):
            dirnames[:] = [d for d in dirnames if d not in self.SKIP_DIRS]
            for fn in filenames:
                if not fn.endswith((".md", ".sh", ".yml", ".yaml", ".txt")):
                    continue
                p = Path(dirpath) / fn
                for n, line in enumerate(p.read_text(encoding="utf-8", errors="replace").split("\n"), 1):
                    if pat.search(line):
                        hits += 1
                        # #431: preflight's aws job also holds SES_IDENTITY_ARN, in the `preflight` environment (central or preflight, never other)
                        ok = "--env central" in line or ("SES_IDENTITY_ARN" in line and "--env preflight" in line)
                        self.assertTrue(ok, f"{p.relative_to(ROOT)}:{n}")
        self.assertGreater(hits, 0, "the docs must show gh secret set for the five keys")


class GoLive(unittest.TestCase):
    TEXT = DOC_GO_LIVE.read_text(encoding="utf-8")
    LINES = lines_of(TEXT)
    TAIL = "\n".join(LINES[596:])  # line 597 on; lines 1..596 are fixed (below)
    # sha256 of lines 1..596 of docs/GO-LIVE.md on main before #422 (head -596 | sha256sum); re-pinned to main 64b6ea1 after #414 changed lines 574-579; re-pinned in #135 PR-3b: line 596 (D-57) no longer cites the temporary trust policy; re-pinned again by #426 (lines 80, 119: SES values are secrets, no real company domains; user-approved 12/18); [기존 기대 변경] #135 PR-2c: 574행 옛 규칙 정정 (re-pinned, line 574 only); [기존 기대 변경] #470: 481·483행의 "dev-db를 다시 실행" 안내를 Run workflow로 새로 실행(Re-run은 거부)으로 정정 (re-pinned, lines 481 and 483 only; the #469 guard refuses a re-run of dev-db)
    HEAD_SHA = "2846e83e5a6c5b617dfcac11e6044e104aaa0e2a6628330103f52d10c83c0505"

    def sec(self, a: str, b: str) -> str:
        return between(self.TEXT, a, b)

    def case_422_span(self) -> str:
        """From the first tail line holding '#422 이전' to the next heading (the procedure for stacks that exist before #422)."""
        tail = lines_of(self.TAIL)
        i = next((n for n, l in enumerate(tail) if "#422 이전" in l), None)
        self.assertIsNotNone(i, "GO-LIVE needs a '#422 이전' section")
        j = len(tail)
        for n in range(i + 1, len(tail)):
            if re.match(r"#{1,6} ", tail[n]):
                j = n
                break
        return "\n".join(tail[i:j])

    def test_lines_1_to_596_and_checkbox_count_do_not_change(self):
        head = "\n".join(self.LINES[:596]) + "\n"
        self.assertEqual(hashlib.sha256(head.encode("utf-8")).hexdigest(), self.HEAD_SHA)
        self.assertEqual(len(re.findall(r"^\s*- \[ \]", self.TEXT, re.M)), 35)

    def test_no_var_flag_for_the_five_keys_after_line_596(self):
        for k in FIVE:
            self.assertNotIn(f"--var central:{k}", self.TAIL, k)

    def test_4_2_table_rows_for_the_five_keys_are_secrets(self):
        sec = self.sec("### 4-2.", "### 4-3.")
        rows = [l.strip() for l in lines_of(sec) if l.strip().startswith("|")]
        five_rows = [l for l in rows if any(f"`{k}`" in l for k in FIVE)]
        self.assertGreaterEqual(len(five_rows), 4)
        for row in five_rows:
            self.assertIn("비밀", row)
            for k in FIVE:
                if f"`{k}`" in row:
                    self.assertIn(f"gh secret set {k}", row, k)
            self.assertNotIn("(`--var`)", row)
            self.assertNotIn("스크립트가 넣음", row)
        covered = {k for k in FIVE if any(f"`{k}`" in r for r in five_rows)}
        self.assertEqual(covered, set(FIVE))
        for row in rows:
            if any(f"`{k}`" in row for k in REST):
                self.assertNotIn("비밀", row)

    def test_4_1_and_4_2_wording(self):
        s41 = self.sec("### 4-1.", "### 4-2.")
        self.assertNotIn("변수 `VERCEL_OIDC_PROVIDER_ARN`", s41)
        self.assertNotIn("변수 `VERCEL_TEAM_SLUG`", s41)
        s42 = self.sec("### 4-2.", "### 4-3.")
        var_lines = [l for l in lines_of(s42) if l.startswith("   - 변수")]
        self.assertGreaterEqual(len(var_lines), 1)
        for l in var_lines:
            self.assertNotIn("VERCEL_OIDC_PROVIDER_ARN", l)
        confirm = [l for l in lines_of(s42) if l.startswith("5. 확인")]
        self.assertEqual(len(confirm), 1)
        self.assertNotIn("필수 다섯 개", confirm[0])
        self.assertIn("Environment secret", confirm[0])

    def test_4_5_step_4_bullets(self):
        s45 = self.sec("### 4-5.", "### 4-6.")
        ls = lines_of(s45)
        start = next(i for i, l in enumerate(ls) if l.startswith("4. ") and "중앙 설정 값" in l)
        end = len(ls)
        for i in range(start + 1, len(ls)):
            if ls[i] and not ls[i].startswith(" "):
                end = i
                break
        bullets = [l for l in ls[start:end] if l.startswith("   - ")]
        self.assertGreaterEqual(len(bullets), 3)
        seen_five = seen_rest = seen_other_account = False
        for l in bullets:
            five = any(k in l for k in FIVE)
            rest = any(k in l for k in ("ALARM_TOPIC_ARN", "CENTRAL_BUS_NAME", "DLQ_OPS_ROLE_ARN", "REMEDIATION_EXECUTION",
                                        "CENTRAL_DEPLOY_ROLE_ARN", "SAM_ARTIFACT_BUCKET", "VERCEL_PROJECT_NAME"))
            self.assertFalse(five and rest, f"five keys and remaining keys on one line: {l}")
            if five or "이메일 신원" in l:
                self.assertIn("비밀", l, l)
                self.assertFalse(rest, l)
                seen_five = seen_five or five
            if rest:
                self.assertIn("변수", l, l)
                self.assertNotIn("비밀", l, l)
                seen_rest = True
            if any(w in l for w in ("이메일 신원", "SNS 주제", "다른 계정")):
                self.assertTrue(five or rest, f"names no key: {l}")
            if "다른 계정" in l or "SNS 주제" in l:
                self.assertIn("ALARM_TOPIC_ARN", l)
                self.assertIn("DLQ_OPS_ROLE_ARN", l)
                self.assertIn("변수", l)
                seen_other_account = True
        self.assertTrue(seen_five and seen_rest and seen_other_account)

    def test_4_5_names_both_override_warnings_and_the_pre_422_procedure(self):
        s45 = self.sec("### 4-5.", "### 4-6.")
        self.assertIn("config-overrides-secret", s45)
        self.assertIn("config-overrides-variable", s45)
        span = self.case_422_span()
        order = ["비밀 5개 입력", "병합", "첫 배포 확인", "변수 5개 삭제"]
        pos = -1
        for phrase in order:
            nxt = span.find(phrase, pos + 1)
            self.assertGreater(nxt, pos, f"'{phrase}' missing or out of order in the #422 section")
            pos = nxt
        self.assertIn("변수를 지우기 전까지 값을 바꾸려면 비밀을 바꾼다", span)
        self.assertIn("변수 삭제 전", span)
        self.assertIn("삭제 후", span)
        self.assertIn("변수를 다시 만든 뒤", span)
        self.assertGreaterEqual(span.count("revert"), 2)
        self.assertTrue(any("VercelOidcProviderArn" in l and "비밀" in l and "central" in l and "bootstrap" in l.lower()
                            for l in lines_of(span)), "bootstrap output VercelOidcProviderArn goes into a central environment secret")

    def test_review_fixes_in_go_live(self):
        """security R2/R6/N3 and docs 1/2 after the first review."""
        s42 = self.sec("### 4-2.", "### 4-3.")
        s45 = self.sec("### 4-5.", "### 4-6.")
        self.assertNotIn("저장소 비밀이 되어 `plan`이 읽지 못한다", self.TAIL)
        self.assertIn("저장소 비밀로 넣으면 `central` 환경 규칙(main만)의 보호 밖이다. 저장소 비밀은 지우고 `--env central`로 다시 넣는다", s42)
        confirm = next(l for l in lines_of(s42) if "5. 확인" in l and l.lstrip().startswith("5."))
        self.assertIn("6번 뒤에", confirm)
        row = next(l for l in lines_of(self.TAIL) if l.startswith("|") and "secret-missing" in l)
        self.assertIn("SES·SSO 세 키에서 난다. VERCEL 두 키는 필수 확인 단계가 먼저 `Environment secret … is not set`으로 멈춘다", row)
        step4 = next(l for l in lines_of(s45) if l.startswith("   4. 변수 5개 삭제"))
        self.assertIn("`source=default`", step4)
        self.assertIn("비밀 이름·환경이 틀린 것이다(빈 값으로 배포된다)", step4)
        step1 = next(l for l in lines_of(s45) if l.startswith("   1. 비밀 5개 입력"))
        self.assertIn("값은 `gh secret set`의 프롬프트에만 붙이고 채팅·이슈·PR에 붙이지 않는다", step1)

    def test_no_variable_wording_for_the_five_keys_outside_the_422_section(self):
        span = self.case_422_span()
        rest = self.TAIL.replace(span, "")
        pat = re.compile(r"(?<!Vercel )(?<!Vercel의 )변수 `(%s)`" % FIVE_ALT)
        self.assertEqual([m.group(0) for m in pat.finditer(rest)], [])

    def test_stuck_table_rows(self):
        rows = [l.strip() for l in lines_of(self.TAIL) if l.strip().startswith("|")]
        picks = {
            "config-var-only-key": [r for r in rows if "config-var-only-key" in r],
            "AssumeRoleWithWebIdentity": [r for r in rows if "AssumeRoleWithWebIdentity" in r and "VERCEL_OIDC_PROVIDER_ARN" in r],
            "monitor.not_configured": [r for r in rows if "monitor.not_configured" in r and "SES_IDENTITY_ARN" in r],
        }
        for name, rs in picks.items():
            self.assertGreaterEqual(len(rs), 1, name)
            for r in rs:
                self.assertNotIn("환경 변수", r, name)
                self.assertIn("비밀", r, name)
        for word in ("secret-missing", "variable-still-set"):
            self.assertTrue(any(word in r for r in rows), word)


class ConfigVariablesDoc(unittest.TestCase):
    TEXT = DOC_CONFIG_VARIABLES.read_text(encoding="utf-8")
    BAD = ("환경 변수에서만", "환경 변수 전용", "GitHub·Vercel 변수")

    def check_line(self, line: str):
        for bad in self.BAD:
            self.assertNotIn(bad, line, line)
        self.assertIn("비밀", line, line)

    def test_explanation_lines(self):
        ls = lines_of(self.TEXT)
        only_key = [l for l in ls if "config-var-only-key" in l and not l.startswith("|")]
        self.assertGreaterEqual(len(only_key), 1)
        for l in only_key:
            self.check_line(l)
        fmt = [l for l in ls if l.startswith("- `SSO_ALLOWED_DOMAINS`:")]
        self.assertEqual(len(fmt), 1)
        self.check_line(fmt[0])
        dev = [l for l in ls if l.startswith("> **dev 이메일:**")]
        self.assertEqual(len(dev), 1)
        self.check_line(dev[0])

    def test_table_rows_and_new_names(self):
        ls = lines_of(self.TEXT)
        for k in FIVE:
            rows = [l for l in ls if l.startswith(f"| `{k}` |")]
            self.assertEqual(len(rows), 1, k)
            self.assertIn("GitHub 비밀", rows[0], k)
        self.assertIn("config-overrides-secret", self.TEXT)
        self.assertIn("source=secret", self.TEXT)


class SetupDocs(unittest.TestCase):
    def test_sso_central_lines_say_secret(self):
        for doc in (DOC_SETUP_GOOGLE_SSO.read_text(encoding="utf-8"), DOC_SETUP_VERCEL.read_text(encoding="utf-8")):
            hits = [l for l in lines_of(doc) if "SSO_ALLOWED_DOMAINS" in l and "`central`" in l]
            self.assertGreaterEqual(len(hits), 1)
            for l in hits:
                self.assertNotIn("환경 변수", l, l)
                self.assertIn("비밀", l, l)


class ApiContractDoc(unittest.TestCase):
    def test_identity_parameter_lines_say_central_environment_secret(self):
        hits = [l for l in lines_of(DOC_API_CONTRACT.read_text(encoding="utf-8")) if "SesIdentityArn" in l or "SsoAllowedDomains" in l]
        self.assertGreaterEqual(len(hits), 2)
        for l in hits:
            self.assertIn("`central` 환경 비밀", l)
            self.assertNotIn("`central` 환경 변수", l)


class ReadmeDocs(unittest.TestCase):
    def test_monitor_readme(self):
        phrase = "GitHub `central` environment secret `SSO_ALLOWED_DOMAINS`"
        hits = [l for l in lines_of(read("services", "monitor", "README.md")) if "SSO_ALLOWED_DOMAINS" in l and "GitHub" in l]
        self.assertGreaterEqual(len(hits), 1)
        for l in hits:
            self.assertIn(phrase, l)
            seg = l[l.index("GitHub"):l.index(phrase) + len(phrase)]
            self.assertNotIn("variable", seg)

    def test_aws_readme(self):
        text = read("infra", "aws", "README.md")
        pend = [l for l in lines_of(text) if "`pending`이면 같은 이름의" in l]
        self.assertGreaterEqual(len(pend), 1)
        for l in pend:
            self.assertNotIn("환경 변수 전용", l)
            self.assertIn("비밀", l)
            for k in FIVE:
                self.assertIn(k, l, k)
        marker = "환경 변수(`central` 환경, 비밀 아님)"
        i = text.index(marker)
        sentence = text[i:text.index(".", i + len(marker))]
        for k in FIVE:
            self.assertNotIn(k, sentence, k)

    def test_migrate_central_rows(self):
        rows = [l.strip() for l in lines_of(read("infra", "aws", "MIGRATE-CENTRAL.md")) if l.strip().startswith("|")]
        ses = [r for r in rows if "SES_IDENTITY_ARN" in r]
        topic = [r for r in rows if "ALARM_TOPIC_ARN" in r]
        provider = [r for r in rows if "VERCEL_OIDC_PROVIDER_ARN" in r]
        self.assertTrue(ses and topic and provider)
        self.assertEqual(set(ses) & set(topic), set(), "SES_IDENTITY_ARN and ALARM_TOPIC_ARN need their own rows")
        for r in ses + provider:
            self.assertIn("비밀", r)
        for r in topic:
            self.assertNotIn("비밀", r)

    def test_deploy_role_policy_lines(self):
        ls = lines_of(read("infra", "aws", "deploy-role-policy.md"))
        arrow = [l for l in ls if "VercelOidcProviderArn →" in l]
        self.assertGreaterEqual(len(arrow), 1)
        for l in arrow:
            self.assertIn("비밀", l)
        stack = [l for l in ls if re.search(r"--from-stack`?이 넣는 변수", l)]
        self.assertGreaterEqual(len(stack), 1)
        for l in stack:
            self.assertNotIn("VERCEL_OIDC_PROVIDER_ARN", l)

    def test_rehearsal_p9_row(self):
        rows = [l for l in lines_of(DOC_REHEARSAL.read_text(encoding="utf-8")) if l.startswith("| P9 |")]
        self.assertEqual(len(rows), 1)
        self.assertNotIn("`central` 환경 변수", rows[0])
        self.assertIn("비밀", rows[0])
        self.assertIn("preflight", rows[0])


if __name__ == "__main__":
    unittest.main()
