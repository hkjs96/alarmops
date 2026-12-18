"""deploy-central uses config/<env>.json and the central variables through one resolver (D-69, issue #391).

Written from the acceptance criteria, before the implementation: the expected shape comes from the criteria, not from the
workflow's current text. Static checks of the workflow YAML and ci.yml; the resolver's behaviour is in
.github/scripts/central-params.test.mjs. Offline. Run from the repo root:  python -m unittest discover -s infra/test -v

Fixed by these tests (the implementation must follow):
  gate    a step with env `<NAME>: ${{ github.event.workflow_run.head_sha || github.sha }}` and a run that checks the value with
          ^[0-9a-f]{40}$ and writes `sha=<value>` to GITHUB_OUTPUT; job output `sha` = that step's `sha`. Empty or malformed -> exit 1.
  build   outputs.sha = needs.gate.outputs.sha; a step with env `<NAME>: ${{ needs.gate.outputs.sha }}` whose run checks ^[0-9a-f]{40}$.
  plan    before configure-aws-credentials: `node .github/scripts/check-config.mjs` and `node .github/scripts/central-params.mjs`
          (one step, env VAR_<KEY>: ${{ vars.<KEY> }} for the five keys that stay variables, SECRET_<KEY>: ${{ secrets.<KEY> }} and
          VARSET_<KEY>: ${{ vars.<KEY> != '' }} for the five identifying keys (#422), and CENTRAL_DEPLOY_ROLE_ARN). After the credentials a step
          compares `aws sts get-caller-identity` with the account the resolver took from CENTRAL_DEPLOY_ROLE_ARN and exits 1 on a difference.
          The change-set step has no vars.* env except SAM_ARTIFACT_BUCKET, no `[ -n` lines, and passes central-params.txt to
          --parameter-overrides.
  no run: string of any job contains a ${{ vars. / steps. / needs. / secrets. / inputs. / github.event expression.
"""

from __future__ import annotations

import hashlib
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"
SCRIPTS = ROOT / ".github" / "scripts"
TEXT = (WORKFLOWS / "deploy-central.yml").read_text(encoding="utf-8")
WF = yaml.safe_load(TEXT)
JOBS = WF["jobs"]

HEAD_EXPR = "${{ github.event.workflow_run.head_sha || github.sha }}"
HEX40 = r"^[0-9a-f]{40}$"
VAR_KEYS = [
    "VERCEL_OIDC_PROVIDER_ARN", "VERCEL_TEAM_SLUG", "VERCEL_PROJECT_NAME", "SES_IDENTITY_ARN", "SES_FROM_ADDRESS",
    "SSO_ALLOWED_DOMAINS", "ALARM_TOPIC_ARN", "CENTRAL_BUS_NAME", "DLQ_OPS_ROLE_ARN", "REMEDIATION_EXECUTION",
]
SECRET_KEYS = ["VERCEL_OIDC_PROVIDER_ARN", "VERCEL_TEAM_SLUG", "SES_IDENTITY_ARN", "SES_FROM_ADDRESS", "SSO_ALLOWED_DOMAINS"]
INTERPOLATION = re.compile(r"\$\{\{\s*(vars|steps|needs|secrets|inputs|github\.event)\b")


def run_of(step):
    return step.get("run", "")


def step_index(steps, pred, what):
    for i, st in enumerate(steps):
        if pred(st):
            return i
    raise AssertionError(f"no step: {what}")


def cred_index(job):
    return step_index(JOBS[job]["steps"], lambda s: str(s.get("uses", "")).startswith("aws-actions/configure-aws-credentials"), "credentials")


class ShaFromGate(unittest.TestCase):
    def gate_sha_step(self):
        steps = JOBS["gate"]["steps"]
        found = [s for s in steps if HEX40 in run_of(s)]
        self.assertEqual(len(found), 1, "exactly one gate step validates the sha with ^[0-9a-f]{40}$")
        return found[0]

    def test_gate_outputs_the_validated_sha(self):
        st = self.gate_sha_step()
        self.assertIn("id", st)
        self.assertEqual(JOBS["gate"]["outputs"]["sha"], "${{ steps.%s.outputs.sha }}" % st["id"])
        self.assertIn(HEAD_EXPR, list(st["env"].values()), "both paths: workflow_run head_sha, workflow_dispatch github.sha")
        self.assertIn("GITHUB_OUTPUT", run_of(st))
        self.assertIn("exit 1", run_of(st))
        self.assertNotIn("${{", run_of(st))

    def _run(self, sha_value):
        st = self.gate_sha_step()
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "out"
            out.write_text("")
            env = {"PATH": os.environ["PATH"], "GITHUB_OUTPUT": str(out)}
            for k, v in st["env"].items():
                env[k] = sha_value if "head_sha" in v else ("workflow_run" if "event_name" in v else "")
            p = subprocess.run(["bash", "-e", "-c", run_of(st)], env=env, capture_output=True, text=True, cwd=d)
            return p.returncode, out.read_text()

    def test_valid_sha_is_written_and_bad_ones_fail_before_any_output(self):
        good = "0123456789abcdef0123456789abcdef01234567"
        rc, out = self._run(good)
        self.assertEqual(rc, 0)
        self.assertIn(f"sha={good}", out.splitlines())
        for bad in ("", "abc", good.upper(), good + "0", good[:-1], "g" * 40, good + "\nevil=1", " " + good, "-- " + good):
            rc, out = self._run(bad)
            self.assertNotEqual(rc, 0, repr(bad))
            self.assertNotIn("evil", out, repr(bad))
            self.assertNotIn("sha=", out, repr(bad))

    def test_build_takes_and_validates_the_gate_sha(self):
        build = JOBS["build"]
        self.assertEqual(build["outputs"]["sha"], "${{ needs.gate.outputs.sha }}")
        steps = [s for s in build["steps"] if "${{ needs.gate.outputs.sha }}" in (s.get("env") or {}).values()]
        self.assertEqual(len(steps), 1)
        self.assertIn(HEX40, run_of(steps[0]))
        self.assertIn("exit 1", run_of(steps[0]))
        first_checkout = step_index(build["steps"], lambda s: str(s.get("uses", "")).startswith("actions/checkout"), "checkout")
        self.assertEqual(build["steps"][first_checkout]["with"]["ref"], "${{ needs.gate.outputs.sha }}")

    def test_plan_and_apply_checkouts_follow_the_build_output(self):
        for job in ("plan", "apply"):
            for st in JOBS[job]["steps"]:
                if str(st.get("uses", "")).startswith("actions/checkout"):
                    self.assertEqual(st["with"]["ref"], "${{ needs.build.outputs.sha }}", job)
        self.assertNotIn("github.event.workflow_run.head_sha", " ".join(json_like(JOBS[j]) for j in ("build", "checks", "plan", "apply")))


def json_like(job):
    return yaml.safe_dump(job)


class PlanJob(unittest.TestCase):
    steps = JOBS["plan"]["steps"]

    def test_config_check_and_resolver_run_before_aws_credentials(self):
        cred = cred_index("plan")
        i_check = step_index(self.steps, lambda s: "node .github/scripts/check-config.mjs" in run_of(s), "check-config")
        i_res = step_index(self.steps, lambda s: "central-params.mjs" in run_of(s), "central-params")
        self.assertLess(i_check, cred)
        self.assertLess(i_res, cred)
        self.assertEqual(sum("central-params.mjs" in run_of(s) for s in self.steps), 1)

    def test_account_of_the_credentials_must_equal_the_extracted_account(self):
        cred = cred_index("plan")
        create = step_index(self.steps, lambda s: "--parameter-overrides" in run_of(s), "change set")
        between = [s for s in self.steps[cred + 1:create] if "sts get-caller-identity" in run_of(s)]
        self.assertTrue(between, "no sts account comparison between the credentials and the change set")
        self.assertIn("exit 1", run_of(between[0]))

    def test_account_check_runs_and_fails_on_a_different_account(self):
        # Run the step's own script with a stand-in `aws` that prints a fixed account (#391 mutation M4 survived the static check).
        cred = cred_index("plan")
        create = step_index(self.steps, lambda s: "--parameter-overrides" in run_of(s), "change set")
        step = [s for s in self.steps[cred + 1:create] if "sts get-caller-identity" in run_of(s)][0]
        self.assertEqual(step["env"]["EXPECTED_ACCOUNT"], "${{ steps.params.outputs.account }}")
        mine, other = "1234567896" + "01", "1234567896" + "02"

        def run(expected, actual):
            with tempfile.TemporaryDirectory() as d:
                fake = Path(d) / "aws"
                fake.write_text("#!/usr/bin/env bash\necho " + actual + "\n", encoding="utf-8")
                fake.chmod(0o755)
                env = {**os.environ, "PATH": d + os.pathsep + os.environ["PATH"], "EXPECTED_ACCOUNT": expected}
                return subprocess.run(["bash", "-c", run_of(step)], env=env, capture_output=True, text=True)

        self.assertEqual(run(mine, mine).returncode, 0)
        bad = run(mine, other)
        self.assertNotEqual(bad.returncode, 0)
        self.assertIn("account-mismatch", bad.stdout)
        self.assertNotIn(other, bad.stdout + bad.stderr)
        self.assertNotEqual(run("", mine).returncode, 0)
        self.assertNotEqual(run("12345", "12345").returncode, 0)

    def test_resolver_step_gets_the_ten_variables_and_the_deploy_role(self):
        res = next(s for s in self.steps if "central-params.mjs" in run_of(s))
        env = res["env"]
        for k in VAR_KEYS:
            if k in SECRET_KEYS:
                self.assertEqual(env.get(f"SECRET_{k}"), "${{ secrets.%s }}" % k, k)
                self.assertEqual(env.get(f"VARSET_{k}"), "${{ vars.%s != '' }}" % k, k)
                self.assertNotIn(f"VAR_{k}", env, k)
            else:
                self.assertEqual(env.get(f"VAR_{k}"), "${{ vars.%s }}" % k, k)
        self.assertEqual(env.get("CENTRAL_DEPLOY_ROLE_ARN"), "${{ vars.CENTRAL_DEPLOY_ROLE_ARN }}")
        self.assertEqual(len([k for k in env if k.startswith("VAR_")]), 5)
        self.assertEqual(len([k for k in env if k.startswith("SECRET_")]), 5)
        self.assertEqual(len([k for k in env if k.startswith("VARSET_")]), 5)

    def test_no_run_string_interpolates_config_values(self):
        for job, body in JOBS.items():
            for st in body["steps"]:
                m = INTERPOLATION.search(run_of(st))
                self.assertIsNone(m, f"{job}: {st.get('name')}: {m and m.group(0)}")
        for st in self.steps:
            self.assertNotIn("${{ vars.", run_of(st))
            self.assertNotIn("${{ steps.", run_of(st))

    def test_change_set_step_reads_the_resolver_output(self):
        st = next(s for s in self.steps if "--parameter-overrides" in run_of(s))
        self.assertTrue(st["name"].startswith("Create the change set"))
        env = st.get("env") or {}
        self.assertEqual([k for k, v in env.items() if "vars." in str(v)], ["SAM_ARTIFACT_BUCKET"])
        self.assertNotIn("[ -n", run_of(st))
        self.assertNotIn("params+=", run_of(st))
        self.assertIn("central-params.txt", run_of(st))
        self.assertIn("--no-execute-changeset", run_of(st))
        # Fail closed when the resolver wrote nothing or not the ten lines (pr-auditor #418 advisory 1).
        self.assertIn('[ -f "$RUNNER_TEMP/central-params.txt" ] || {', run_of(st))
        self.assertIn('[ "${#params[@]}" -eq 10 ] || {', run_of(st))
        self.assertIn('mapfile -t params < "$RUNNER_TEMP/central-params.txt"', run_of(st))
        self.assertIn('--parameter-overrides "${params[@]}"', run_of(st))

    def test_vercel_oidc_check_still_runs_once_before_the_credentials(self):
        self.assertEqual(TEXT.count("check_vercel_oidc_params.py"), 1)
        i = step_index(self.steps, lambda s: "check_vercel_oidc_params.py" in run_of(s), "oidc check")
        self.assertLess(i, cred_index("plan"))


class GateRegex(unittest.TestCase):
    def regex(self):
        return re.compile(re.search(r"deploy_gate\.py deploy-central\.yml apply '([^']+)'", TEXT).group(1))

    def test_config_and_resolver_changes_deploy_but_console_code_does_not(self):
        rx = self.regex()
        for f in ("config/dev.json", "config/prod.json", ".github/scripts/central-params.mjs", "infra/aws/central.yaml", "services/ingest/x.ts"):
            self.assertTrue(rx.search(f), f)
        for f in ("apps/console/x.ts", "docs/CONFIG-VARIABLES.md"):
            self.assertFalse(rx.search(f), f)


class ConsoleWorkflowUnchanged(unittest.TestCase):
    # Fixes "deploy-console.yml is not changed by #391": sha256 of the file as on main when #391 was started. A later PR that
    # changes the console workflow on purpose updates this value in the same PR.
    EXPECTED = "6b256de11fee5eb8b5160fd55e46f20c947998359cc4230ac16ebcc9d7f4860d"

    def test_deploy_console_workflow_is_untouched(self):
        digest = hashlib.sha256((WORKFLOWS / "deploy-console.yml").read_bytes()).hexdigest()
        self.assertEqual(digest, self.EXPECTED)


class CiNodeTestList(unittest.TestCase):
    def test_new_script_tests_are_in_the_infra_job_list_and_entries_match_files(self):
        ci = yaml.safe_load((WORKFLOWS / "ci.yml").read_text(encoding="utf-8"))
        runs = [s.get("run", "") for s in ci["jobs"]["infra"]["steps"] if s.get("run", "").startswith("node --test .github/scripts/")]
        self.assertEqual(len(runs), 1)
        listed = runs[0].split()[2:]
        for name in ("central-params.test.mjs", "config-schema-digits.test.mjs", "check-config.test.mjs"):
            self.assertIn(f".github/scripts/{name}", listed)
        for entry in listed:
            self.assertTrue(list(ROOT.glob(entry)), f"{entry} matches no file")


if __name__ == "__main__":
    unittest.main()
