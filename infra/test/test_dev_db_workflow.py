"""dev-db.yml applies db/sql/roles.sql after the migrations (#346). Static checks of the workflow files; the behaviour of the
script is in .github/scripts/dev-roles.test.mjs. Expected values come from the issue criteria, not from the workflow."""
import pathlib
import re
import unittest

import yaml

from test_rerun_guard import github, render

REPO = pathlib.Path(__file__).resolve().parents[2]
DEV = REPO / ".github" / "workflows" / "dev-db.yml"
PROD = REPO / ".github" / "workflows" / "prod-db.yml"
CI = REPO / ".github" / "workflows" / "ci.yml"

ROLES_RUN = "node .github/scripts/dev-roles.mjs"
TICK_RUN = "node .github/scripts/register-tick.mjs"
IF_EXPECTED = "!cancelled()&&steps.deploy.outcome=='success'"


def squash(value):
    """'${{ a }}' -> 'a' without spaces, double quotes as single quotes: compares expressions, not their layout."""
    s = re.sub(r"\s+", "", str(value)).replace('"', "'")
    m = re.fullmatch(r"\$\{\{(.*)\}\}", s)
    return m.group(1) if m else s


def triggers(workflow):
    # PyYAML reads the key `on` as the boolean True
    return workflow["on"] if "on" in workflow else workflow[True]


def label(step):
    """Which of the six secret-using steps this is, decided by what it runs."""
    run = step.get("run", "")
    if "mask-db-urls.mjs" in run:
        return "mask-db-urls"
    if "prisma migrate deploy" in run:
        return "Apply migrations"
    if "prisma migrate status" in run:
        return "status"
    if "dev-roles.mjs" in run:
        return "roles"
    if "register-tick.mjs" in run:
        return "tick"
    return step.get("name", "?")


class DevDbWorkflow(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.wf = yaml.safe_load(DEV.read_text(encoding="utf-8"))
        cls.job = cls.wf["jobs"]["migrate"]
        cls.steps = cls.job["steps"]

    def index_of(self, pred, what):
        found = [i for i, s in enumerate(self.steps) if pred(s)]
        self.assertEqual(len(found), 1, f"{what}: expected exactly one step, found {len(found)}")
        return found[0]

    def deploy_index(self):
        return self.index_of(lambda s: s.get("id") == "deploy", "id: deploy")

    def roles_index(self):
        return self.index_of(lambda s: "dev-roles" in s.get("run", ""), "roles step")

    def tick_index(self):
        return self.index_of(lambda s: "register-tick.mjs" in s.get("run", ""), "tick step")

    def test_deploy_step_is_prisma_migrate_deploy(self):
        self.assertIn("prisma migrate deploy", self.steps[self.deploy_index()]["run"])

    def test_roles_step_sits_between_deploy_and_tick(self):
        d, r, t = self.deploy_index(), self.roles_index(), self.tick_index()
        self.assertLess(d, r)
        self.assertLess(r, t)

    def test_roles_step_runs_the_script_without_arguments(self):
        step = self.steps[self.roles_index()]
        self.assertEqual(step["run"].strip(), ROLES_RUN)

    def test_roles_step_env_is_only_direct_url_from_the_dev_secret(self):
        step = self.steps[self.roles_index()]
        self.assertEqual(sorted(step["env"].keys()), ["DIRECT_URL"])
        self.assertEqual(squash(step["env"]["DIRECT_URL"]), "secrets.DEV_DIRECT_URL")

    def test_roles_and_tick_run_only_after_a_successful_deploy(self):
        for idx in (self.roles_index(), self.tick_index()):
            self.assertEqual(squash(self.steps[idx].get("if", "")), IF_EXPECTED, self.steps[idx].get("name"))

    def test_last_step_is_the_tick_step(self):
        last = self.steps[-1]
        self.assertEqual(last["run"].strip(), TICK_RUN)
        self.assertEqual(self.tick_index(), len(self.steps) - 1)

    def test_secret_using_steps_are_exactly_the_six(self):
        users = [s for s in self.steps if "secrets.DEV_DIRECT_URL" in str(s.get("env", {})) + str(s.get("with", {})) + str(s.get("run", ""))]
        labels = [label(s) for s in users]
        self.assertEqual(len(labels), 6, labels)
        self.assertEqual(set(labels), {"mask-db-urls", "status", "Apply migrations", "roles", "tick"})
        self.assertEqual(labels.count("status"), 2, "Status before and Status after")
        d = self.deploy_index()
        statuses = [i for i, s in enumerate(self.steps) if label(s) == "status"]
        self.assertEqual(len(statuses), 2)
        self.assertLess(statuses[0], d)
        self.assertGreater(statuses[1], d)

    def test_no_secret_at_workflow_or_job_level(self):
        for env in (self.wf.get("env"), self.job.get("env")):
            for v in (env or {}).values():
                self.assertNotIn("secrets.", str(v))
        self.assertNotIn("secrets.", str({k: v for k, v in self.wf.items() if k != "jobs"}))
        self.assertNotIn("secrets.", str({k: v for k, v in self.job.items() if k != "steps"}))

    def test_mask_step_comes_before_npm_ci_prisma_and_roles(self):
        m = self.index_of(lambda s: "mask-db-urls.mjs" in s.get("run", ""), "mask step")
        later = [i for i, s in enumerate(self.steps)
                 if "npm ci" in s.get("run", "") or "prisma" in s.get("run", "") or "dev-roles" in s.get("run", "")]
        self.assertGreaterEqual(len(later), 4)
        for i in later:
            self.assertLess(m, i, self.steps[i].get("name") or self.steps[i].get("run"))

    def test_environment_permissions_concurrency(self):
        self.assertEqual(self.job["environment"], "dev")
        self.assertEqual(self.wf["permissions"], {"contents": "read"})
        # [기존 기대 변경 #467] was: the group is the literal "dev-db". A re-run now gets its own group so it cannot push
        # out the waiting run, so only a first attempt must evaluate to the fixed name (re-runs: test_rerun_guard_db_bus.py).
        for event in ("push", "workflow_dispatch"):
            context = github(event, attempt=1)
            context["github"]["workflow"], context["inputs"] = "dev-db", {}
            self.assertEqual(render(self.wf["concurrency"]["group"], context), "dev-db", event)
        self.assertIs(self.wf["concurrency"]["cancel-in-progress"], False)

    def test_triggers(self):
        on = triggers(self.wf)
        self.assertEqual(on["push"]["branches"], ["main"])
        self.assertEqual(list(on["workflow_dispatch"]["inputs"].keys()), ["confirm"])
        self.assertEqual(on["workflow_dispatch"]["inputs"]["confirm"], {
            "description": 'Type "migrate" to apply pending migrations to the dev database',
            "required": True,
            "type": "string",
        })


class ProdDbWorkflow(unittest.TestCase):
    def test_prod_db_does_not_run_the_roles_script_or_psql(self):
        text = PROD.read_text(encoding="utf-8")
        self.assertNotIn("dev-roles", text)
        wf = yaml.safe_load(text)
        for name, job in wf["jobs"].items():
            for step in job["steps"]:
                # Lines that only print a hint (`echo "... run db/sql/roles.sql again"`, prod-db.yml summary) do not run anything.
                run = "\n".join(l for l in step.get("run", "").splitlines() if not l.strip().startswith("echo"))
                for word in ("roles.sql", "psql", "dev-roles"):
                    self.assertNotIn(word, run, f"{name}: {step.get('name')}")


class CiLists(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ci = yaml.safe_load(CI.read_text(encoding="utf-8"))

    # [기존 기대 변경 #450] the script tests run in one job only: dev-roles.test.mjs belongs to the db job, not to infra.
    def test_dev_roles_test_is_in_the_script_list_of_the_db_job_only(self):
        def script_list(job):
            runs = [s["run"] for s in self.ci["jobs"][job]["steps"]
                    if "node --test" in str(s.get("run", "")) and ".github/scripts/" in str(s.get("run", ""))]
            self.assertEqual(len(runs), 1, job)
            return runs[0].split()
        self.assertIn(".github/scripts/dev-roles.test.mjs", script_list("db"))
        self.assertNotIn(".github/scripts/dev-roles.test.mjs", script_list("infra"))

    def _realdb_step(self):
        steps = self.ci["jobs"]["db"]["steps"]
        found = [(i, s) for i, s in enumerate(steps) if "dev-roles.mjs against the real database" in str(s.get("name", ""))]
        self.assertEqual(len(found), 1)
        return steps, found[0][0], str(found[0][1]["run"])

    def test_realdb_step_restores_the_database_on_every_exit(self):
        """#349: the step revokes a column and grants a membership. A failure in between must not leave them behind."""
        steps, i, run = self._realdb_step()
        m = re.search(r"trap\s+(\S+)\s+EXIT", run)
        self.assertIsNotNone(m, "no `trap <function> EXIT` in the step")
        fn = m.group(1)
        body = re.search(re.escape(fn) + r"\(\)\s*\{(.*?)\n\s*\}", run, re.S)
        self.assertIsNotNone(body, f"function {fn} is not defined")
        self.assertIn("REVOKE postgres FROM alarmops_monitor", body.group(1))
        self.assertIn('GRANT SELECT ("steps") ON "CustomerOffboarding" TO alarmops_monitor', body.group(1))
        first_change = min(run.index(x) for x in ('REVOKE SELECT ("steps")', "GRANT postgres TO alarmops_monitor"))
        self.assertLess(m.start(), first_change, "the trap is set after the first change to the database")

    def test_realdb_step_is_the_last_step_of_the_db_job(self):
        steps, i, _ = self._realdb_step()
        self.assertEqual(i, len(steps) - 1, "a step after the one that revokes grants would run on a changed database if the trap fails")
        self.assertIn("must stay the last step of this job", CI.read_text(encoding="utf-8"))

    def test_infra_job_runs_unittest_discover_over_infra_test(self):
        runs = [str(s.get("run", "")) for s in self.ci["jobs"]["infra"]["steps"]]
        discover = [r for r in runs if "unittest discover" in r]
        self.assertEqual(len(discover), 1)
        self.assertRegex(discover[0], r"-s\s+infra/test\b")
        self.assertNotRegex(discover[0], r"\s-p\b", "a -p pattern could skip this file")
        self.assertTrue(pathlib.Path(__file__).name.startswith("test"))


if __name__ == "__main__":
    unittest.main()
