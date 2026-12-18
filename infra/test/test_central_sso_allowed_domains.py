"""Summary-email recipients of the watcher are limited to company domains: SSO_ALLOWED_DOMAINS (same name and format as the
console) reaches the monitor Lambda from the `central` environment variable through the SsoAllowedDomains parameter.
Empty means no email copy (fail-closed, decided in the monitor code). The real domains are never written in the repository."""

from __future__ import annotations

import re
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]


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


T = _load(ROOT / "infra" / "aws" / "central.yaml")
WF = (ROOT / ".github" / "workflows" / "deploy-central.yml").read_text(encoding="utf-8")


class Template(unittest.TestCase):
    def test_parameter_default_empty_and_plain_domains_only(self):
        p = T["Parameters"]["SsoAllowedDomains"]
        self.assertEqual(p["Type"], "String")
        self.assertEqual(p["Default"], "")
        rx = re.compile(p["AllowedPattern"])
        for ok in ("", "example.com", "a.example.com,b-c.example.org"):
            self.assertTrue(rx.fullmatch(ok), ok)
        for bad in ("*", "a@example.com", "example.com, other.com", " example.com", "a.com,", ",a.com", "a.com;b.com"):
            self.assertFalse(rx.fullmatch(bad), bad)

    def test_monitor_function_gets_it(self):
        env = T["Resources"]["MonitorWatcherFunction"]["Properties"]["Environment"]["Variables"]
        self.assertEqual(env["SSO_ALLOWED_DOMAINS"], {"Ref": "SsoAllowedDomains"})

    def test_no_other_function_gets_it(self):
        for name, res in T["Resources"].items():
            if name == "MonitorWatcherFunction":
                continue
            env = (res.get("Properties") or {}).get("Environment", {})
            variables = env.get("Variables", {}) if isinstance(env, dict) else {}
            self.assertNotIn("SSO_ALLOWED_DOMAINS", variables, name)


def _plan_step(contains: str) -> dict:
    steps = yaml.safe_load(WF)["jobs"]["plan"]["steps"]
    found = [s for s in steps if contains in s.get("run", "")]
    assert len(found) == 1, (contains, len(found))
    return found[0]


class Workflow(unittest.TestCase):
    # 바뀜, 완화 아님 (#391): the variable no longer goes into a `[ -n ... ] && params+=` line of the change-set step. The resolver
    # step (central-params.mjs) reads it as VAR_SSO_ALLOWED_DOMAINS, the key is variable-only (never taken from config/), and the
    # change-set step has no SSO env at all (it reads the resolver's output file).
    def test_passed_to_the_resolver_not_to_the_change_set_step(self):
        # 바뀜, 완화 아님 (#424): a GitHub secret (SECRET_SSO_ALLOWED_DOMAINS), not a variable; a step env shows in a public log.
        self.assertIn("SECRET_SSO_ALLOWED_DOMAINS: ${{ secrets.SSO_ALLOWED_DOMAINS }}", WF)
        resolve = _plan_step("central-params.mjs")
        self.assertEqual(resolve["env"]["SECRET_SSO_ALLOWED_DOMAINS"], "${{ secrets.SSO_ALLOWED_DOMAINS }}")
        create = _plan_step("--parameter-overrides")
        self.assertNotIn("SSO_ALLOWED_DOMAINS", create.get("env", {}))
        self.assertNotIn("SSO_ALLOWED_DOMAINS", create["run"])
        self.assertNotIn('[ -n "$SSO_ALLOWED_DOMAINS" ]', WF)

    def test_resolver_keeps_the_key_variable_only(self):
        script = (ROOT / ".github" / "scripts" / "central-params.mjs").read_text(encoding="utf-8")
        m = re.search(r"VAR_ONLY_KEYS[^\n]*=[^;]*;", script, re.S)
        self.assertIsNotNone(m, "VAR_ONLY_KEYS missing")
        self.assertIn("SSO_ALLOWED_DOMAINS", m.group(0))


class Docs(unittest.TestCase):
    def test_human_docs_name_the_variable(self):
        golive = (ROOT / "docs" / "GO-LIVE.md").read_text(encoding="utf-8")
        readme = (ROOT / "infra" / "aws" / "README.md").read_text(encoding="utf-8")
        self.assertIn("`SSO_ALLOWED_DOMAINS`", golive)
        self.assertIn("SsoAllowedDomains", readme)


if __name__ == "__main__":
    unittest.main()
