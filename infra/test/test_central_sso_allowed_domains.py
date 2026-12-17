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


class Workflow(unittest.TestCase):
    def test_passed_like_the_other_optional_variables(self):
        # [기존 기대 변경 #391 필수 조건 4]: the old `[ -n ... ] && params+=(...)` line is gone. The variable is an env entry of the
        # resolver step and the resolver maps it to SsoAllowedDomains (resolve-config.test.mjs "human-input keys come from the
        # human variables only"; test_deploy_config_wiring.py ResolverTable). Where the value comes from is open (D5), not asserted.
        self.assertRegex(WF, r"(?m)^\s+SSO_ALLOWED_DOMAINS: \$\{\{ (vars|secrets)\.SSO_ALLOWED_DOMAINS \}\}$")
        self.assertNotIn('[ -n "$SSO_ALLOWED_DOMAINS" ] && params+=', WF)
        self.assertIn("resolve-config.mjs central", WF)


class Docs(unittest.TestCase):
    def test_human_docs_name_the_variable(self):
        golive = (ROOT / "docs" / "GO-LIVE.md").read_text(encoding="utf-8")
        readme = (ROOT / "infra" / "aws" / "README.md").read_text(encoding="utf-8")
        self.assertIn("`SSO_ALLOWED_DOMAINS`", golive)
        self.assertIn("SsoAllowedDomains", readme)


if __name__ == "__main__":
    unittest.main()
