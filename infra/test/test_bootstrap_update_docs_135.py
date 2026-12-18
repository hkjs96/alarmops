"""#135 PR-2c: the template, the outputs and the human procedure of the first ordinary bootstrap update.

Offline; needs PyYAML (through test_central_bootstrap_import_roles). Run from the repo root:
    python3 -m unittest discover -s infra/test -v

What is pinned here comes from the #135 12/18 decisions: after IMPORT H2 the bootstrap stack holds the three trust-anchor
roles; its first ordinary update (GO-LIVE 4-1, step 10) sets VercelOidcProviderArn and VercelTeamSlug to the central values,
moves the three role outputs here, and is checked by bootstrap_update_check.py (tests in test_bootstrap_update_check.py).
"""

from __future__ import annotations

import json
import re
import shlex
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import test_central_bootstrap_import_roles as roles

REPO = Path(__file__).resolve().parents[2]
TOOL = REPO / ".github" / "scripts" / "bootstrap_update_check.py"
GOLIVE = REPO / "docs" / "GO-LIVE.md"
POLICY_DOC = REPO / "infra" / "aws" / "deploy-role-policy.md"
README = REPO / "infra" / "aws" / "README.md"
MIGRATE = REPO / "infra" / "aws" / "MIGRATE-CENTRAL.md"
CONFIG_VARS = REPO / "docs" / "CONFIG-VARIABLES.md"
BOOT_TEXT = (REPO / "infra" / "aws" / "central-bootstrap.yaml").read_text(encoding="utf-8")
PARAM_FIXTURE = json.loads((Path(__file__).resolve().parent / "fixtures" / "bootstrap_parameters_2a9bcfd.json").read_text(encoding="utf-8"))

BOOT, CENTRAL = roles.BOOT, roles.CENTRAL
OLD_OUTPUTS = {"GitHubOidcProviderArn", "VercelOidcProviderArn", "SamArtifactBucketName", "DeployCentralRoleArn", "DeployBusRoleArn",
               "PermissionsBoundaryArn", "BusAllowlistFunctionName", "BusAllowlistRoleArn"}
NEW_OUTPUTS = {"CentralRoleArn": "CentralRole", "RemediatorCallerRoleArn": "RemediatorCallerRole", "VercelConsoleRoleArn": "VercelConsoleRole"}
PARAMS16 = {"GitHubOidcProviderArn", "GitHubRepo", "VercelTeamSlug", "VercelOidcProviderArn", "SamArtifactBucketName", "CentralStackName",
            "BusStackName", "BusName", "ResourcePrefix", "PermissionsBoundaryName", "BusAllowlistDenyAccountIds", "EngineDbSecretName",
            "RemediationExecution", "VercelProjectName", "SesIdentityArn", "SesFromAddress"}
SEVEN_KEYS = ("EngineDbSecretName", "PermissionsBoundaryName", "ResourcePrefix", "VercelProjectName", "SesIdentityArn", "SesFromAddress",
              "RemediationExecution")
RANGE_OUT_SENTENCE = "PR-2c 범위 밖이다. changeset이 FAIL하면 멈추고, 그 변경 PR이 기대 정책·신뢰 파일 절차를 가져온다."


def lines_of(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8").splitlines()


def bash_lines(text_lines: list[str]) -> list[str]:
    """Physical lines inside ```bash fences."""
    out, inside = [], False
    for ln in text_lines:
        s = ln.strip()
        if s.startswith("```"):
            inside = s == "```bash" if not inside else False
            continue
        if inside:
            out.append(ln)
    return out


def logical(lines: list[str]) -> list[str]:
    """Join backslash continuations so one command is one string."""
    out, cur = [], ""
    for ln in lines:
        s = ln.strip()
        if s.endswith("\\"):
            cur += s[:-1].rstrip() + " "
        else:
            out.append(cur + s)
            cur = ""
    if cur:
        out.append(cur)
    return out


def step10() -> list[str]:
    """From the line that starts with `10. **` up to (not including) the `- [ ] **Vercel 쪽 설정` line."""
    lines = lines_of(GOLIVE)
    starts = [i for i, ln in enumerate(lines) if re.match(r"^\s*10\. \*\*", ln)]
    assert len(starts) == 1, f"GO-LIVE needs exactly one step 10 line, found {len(starts)}"
    # step 9 of 4-1 is the closest `9. **` line before step 10 (later sections have their own 9.)
    nine = [i for i, ln in enumerate(lines[: starts[0]]) if re.match(r"^\s*9\. \*\*", ln)]
    assert nine and starts[0] - nine[-1] < 120, "step 10 comes right after step 9 of 4-1"
    ends = [i for i, ln in enumerate(lines) if i > starts[0] and ln.startswith("- [ ] **Vercel 쪽 설정")]
    assert ends, "the Vercel section line must follow step 10"
    return lines[starts[0]:ends[0]]


def chapter4() -> list[str]:
    text = POLICY_DOC.read_text(encoding="utf-8")
    m = re.search(r"^## 4\. .*?(?=^## 4-1\.)", text, re.M | re.S)
    assert m, "deploy-role-policy.md needs chapter 4"
    return m.group(0).splitlines()


def stuck_table_rows() -> list[str]:
    text = GOLIVE.read_text(encoding="utf-8")
    m = re.search(r"^### 막혔을 때 \(4단계\)\n(.*?)(?=^### )", text, re.M | re.S)
    assert m, "GO-LIVE needs the 막혔을 때 (4단계) table"
    return [ln for ln in m.group(1).splitlines() if ln.startswith("|")]


# --------------------------------------------------------------------------------------------- template

class BootstrapParameters(unittest.TestCase):
    def test_the_parameter_names_are_the_sixteen(self):
        self.assertEqual(set(BOOT["Parameters"]), PARAMS16)
        self.assertEqual(set(PARAM_FIXTURE["parameters"]), PARAMS16)

    def test_default_pattern_and_allowed_values_equal_main(self):
        for name, want in PARAM_FIXTURE["parameters"].items():
            with self.subTest(param=name):
                p = BOOT["Parameters"][name]
                for key in ("Default", "AllowedPattern", "AllowedValues"):
                    self.assertEqual(p.get(key), want[key], key)

    def test_vercel_team_slug_description_no_longer_says_it_is_for_the_create_case_only(self):
        self.assertNotIn("Needed only when VercelOidcProviderArn is empty", BOOT["Parameters"]["VercelTeamSlug"]["Description"])


class BootstrapOutputs(unittest.TestCase):
    def test_the_output_names_are_the_eleven(self):
        self.assertEqual(set(BOOT["Outputs"]), OLD_OUTPUTS | set(NEW_OUTPUTS))
        self.assertEqual(len(BOOT["Outputs"]), 11)

    def test_new_outputs_are_getatt_arn_of_the_role_without_export(self):
        for out, res in NEW_OUTPUTS.items():
            with self.subTest(output=out):
                self.assertIn(out, BOOT["Outputs"])
                o = BOOT["Outputs"][out]
                self.assertNotIn("Export", o)
                v = o["Value"]
                self.assertEqual(list(v), ["Fn::GetAtt"])
                att = v["Fn::GetAtt"]
                att = att.split(".") if isinstance(att, str) else att
                self.assertEqual(att, [res, "Arn"])

    def test_the_role_name_equals_the_name_at_the_end_of_the_central_output(self):
        for out, res in NEW_OUTPUTS.items():
            with self.subTest(output=out):
                central_value = CENTRAL["Outputs"][out]["Value"]["Fn::Sub"]
                name = central_value.rsplit("/", 1)[1]
                self.assertEqual(BOOT["Resources"][res]["Properties"]["RoleName"], name)
        self.assertEqual({BOOT["Resources"][r]["Properties"]["RoleName"] for r in NEW_OUTPUTS.values()},
                         {"AlarmOpsCentral-Engine", "AlarmOpsCentral-RemediatorCaller", "AlarmOpsCentral-VercelConsole"})

    def test_central_still_has_the_three_outputs(self):
        for out in NEW_OUTPUTS:
            self.assertIn(out, CENTRAL["Outputs"])

    def test_roles_are_still_equivalent_to_the_stored_central_roles(self):
        # the whole RolesAreEquivalent class of test_central_bootstrap_import_roles must pass: run it here by name
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(roles.RolesAreEquivalent)
        res = unittest.TestResult()
        suite.run(res)
        self.assertEqual((res.failures, res.errors), ([], []))
        self.assertGreater(res.testsRun, 0)


class TemplateComments(unittest.TestCase):
    def role_section_comment(self) -> str:
        m = re.search(r"# =+ trust-anchor roles.*?\n(.*?)^  CentralRole:\n", BOOT_TEXT, re.M | re.S)
        self.assertIsNotNone(m, "the roles section needs its comment block above CentralRole")
        return m.group(0)

    def test_the_stale_import_sentence_is_gone(self):
        self.assertNotIn("The next apply of this stack after this template is merged is the IMPORT change set", BOOT_TEXT)

    def test_the_role_section_comment_points_to_step_10(self):
        self.assertIn("GO-LIVE 4-1 10", self.role_section_comment())


# --------------------------------------------------------------------------------------------- GO-LIVE step 10

class GoLiveStep10(unittest.TestCase):
    def test_step_10_is_one_and_after_step_9(self):
        self.assertGreater(len(step10()), 5)

    def test_the_commands_of_the_procedure_are_there(self):
        text = "\n".join(bash_lines(step10()))
        for needle in ("PY=$(command -v python3 || command -v python)", 'bootstrap_update_check.py" params', "--all-previous", "--write-args",
                       "--change-set-type UPDATE", "--parameters file://", "--expect-change VercelConsoleRole:Modify", "delete-change-set",
                       "execute-change-set", "--stack-resource-drift-status-filters MODIFIED DELETED", "check_trust_principals.py",
                       "list-stack-resources", "update-assume-role-policy"):
            with self.subTest(needle=needle):
                self.assertIn(needle, text)

    def test_the_other_two_subcommands_are_used_too(self):
        text = "\n".join(bash_lines(step10()))
        self.assertRegex(text, r'bootstrap_update_check\.py" changeset ')
        self.assertRegex(text, r'bootstrap_update_check\.py" drift ')


FORBIDDEN_CMD = re.compile(r"^\s*(aws\s+cloudformation\s+(update-stack|deploy|rollback-stack)\b|sam\s+deploy\b)")
CS_NAME = re.compile(r'--change-set-name\s+"?([^\s"]+)')
PLACEHOLDER = re.compile(r"<[^<>\s]+>")


class BashBlockRules(unittest.TestCase):
    """The same rules for GO-LIVE step 10 and for chapter 4 of deploy-role-policy.md."""

    def check(self, where: str, lines: list[str]):
        phys = bash_lines(lines)
        self.assertGreater(len(phys), 0, where)
        for ln in phys:
            with self.subTest(where=where, line=ln.strip()[:90]):
                self.assertIsNone(FORBIDDEN_CMD.search(ln), "update-stack / deploy / rollback-stack / sam deploy")
                for m in CS_NAME.finditer(ln):
                    self.assertFalse(m.group(1).startswith("samcli-deploy"), "change set name must not start with samcli-deploy")
                self.assertIsNone(PLACEHOLDER.search(ln), "no <angle bracket> placeholder (Git Bash reads it as a redirect)")
        for cmd in logical(phys):
            with self.subTest(where=where, command=cmd[:90]):
                if "$(aws" in cmd:
                    self.assertIn("tr -d '\\r'", cmd)
                if re.match(r"^aws\s", cmd) or "$(aws" in cmd:
                    self.assertIn("--profile $P", cmd)
                if "--include-property-values" in cmd:
                    self.assertIn("describe-change-set", cmd)

    def test_go_live_step_10(self):
        self.check("GO-LIVE 10", step10())

    def test_deploy_role_policy_chapter_4(self):
        self.check("deploy-role-policy 4", chapter4())


FAKE_NAME = re.compile(r"\$")


def tool_invocations(lines: list[str], fake_dir: Path) -> list[list[str]]:
    """Every bootstrap_update_check.py call of the given bash lines, shell variables replaced by fake file paths."""
    calls = []
    for cmd in logical(lines):
        for m in re.finditer(r'bootstrap_update_check\.py"\s+(.*)$', cmd):
            rest = re.sub(r'"?\$\([^)]*\)"?', "FAKE$X", m.group(1))
            lex = shlex.shlex(rest, posix=True, punctuation_chars=True)
            lex.whitespace_split = True
            toks = []
            for t in lex:
                if re.fullmatch(r"[;&|<>()]+", t):
                    break
                toks.append(t)
            args = []
            for i, t in enumerate(toks):
                args.append(str(fake_dir / f"fake{i}.json") if "$" in t else t)
            calls.append(args)
    return calls


class GoLiveToolArguments(unittest.TestCase):
    def test_extractor_replaces_variables_and_stops_at_operators(self):
        d = Path("/x")
        got = tool_invocations(['"$PY" -I "$REPO/.github/scripts/bootstrap_update_check.py" params --bootstrap "$D/b.json" --all-previous && echo ok'], d)
        self.assertEqual(got, [["params", "--bootstrap", "/x/fake2.json", "--all-previous"]])

    def test_no_invocation_in_step_10_is_a_usage_error(self):
        d = Path(tempfile.mkdtemp())
        calls = tool_invocations(bash_lines(step10()), d)
        self.assertEqual({c[0] for c in calls}, {"params", "changeset", "drift"})
        self.assertTrue(any("--all-previous" in c for c in calls) and any(c[0] == "params" and "--all-previous" not in c for c in calls))
        for args in calls:
            with self.subTest(args=args[:1] + [a for a in args if a.startswith("--")]):
                cp = subprocess.run([sys.executable, "-I", str(TOOL), *args], capture_output=True, text=True)
                self.assertNotEqual(cp.returncode, 2, cp.stderr)


# --------------------------------------------------------------------------------------------- old wording gone / new wording there

OLD_PHRASES = [re.compile(p) for p in (r"IMPORT H2뿐", r"IMPORT H2\([^)\n]*\)뿐", r"일반 업데이트 금지", r"일반 업데이트로 하지 않는다",
                                      r'"일반 업데이트"하지 않는다')]


class OldWordingIsGone(unittest.TestCase):
    def scan(self, name: str, text: str):
        for pat in OLD_PHRASES:
            with self.subTest(file=name, pattern=pat.pattern):
                self.assertIsNone(pat.search(text), pat.search(text).group(0) if pat.search(text) else "")

    def test_files(self):
        self.scan("deploy-role-policy.md", POLICY_DOC.read_text(encoding="utf-8"))
        self.scan("README.md", README.read_text(encoding="utf-8"))
        self.scan("MIGRATE-CENTRAL.md", MIGRATE.read_text(encoding="utf-8"))
        self.scan("GO-LIVE.md (line 597 on)", "\n".join(lines_of(GOLIVE)[596:]))

    def test_the_four_places_point_to_step_10(self):
        ref = "GO-LIVE 4-1 10번"
        doc = POLICY_DOC.read_text(encoding="utf-8")
        m52 = re.search(r"^### 5-2\. .*?(?=^### 5-3\.)", doc, re.M | re.S).group(0)
        l52 = [ln for ln in m52.splitlines() if ln.startswith("2. 템플릿 지정")]
        self.assertEqual(len(l52), 1)
        self.assertIn(ref, l52[0])
        m55 = re.search(r"^### 5-5\. .*?(?=^### 5-6\.)", doc, re.M | re.S).group(0)
        l55 = [ln for ln in m55.splitlines() if ln.startswith("- 이 스택은 사람이 같은 콘솔 절차로 갱신한다")]
        self.assertEqual(len(l55), 1)
        self.assertIn(ref, l55[0])
        readme = [ln for ln in lines_of(README) if ln.startswith("- 함수와 그 역할·로그 그룹은 배포 역할이 바꿀 수 없다")]
        self.assertEqual(len(readme), 1)
        self.assertIn(ref, readme[0])
        self.assertEqual(lines_of(README).index(readme[0]) + 1, 15)
        mig = [ln for ln in lines_of(MIGRATE) if ln.startswith("| H2 (D-68")]
        self.assertEqual(len(mig), 1)
        self.assertIn(ref, mig[0])


class StuckTableAndChapter4(unittest.TestCase):
    def row(self, letter: str) -> str:
        rows = [r for r in stuck_table_rows() if r.startswith(f"| bootstrap 갱신 ({letter})")]
        self.assertEqual(len(rows), 1, f"row bootstrap 갱신 ({letter})")
        return rows[0]

    def test_four_rows_a_to_d(self):
        for letter in "abcd":
            self.row(letter)
        self.assertIn("VercelTeamSlug", self.row("a"))

    def test_row_b_and_chapter_4_name_the_seven_keys_and_the_scope_sentence(self):
        ch4 = "\n".join(chapter4())
        for key in SEVEN_KEYS:
            with self.subTest(key=key):
                self.assertIn(key, self.row("b"))
                self.assertIn(key, ch4)
        self.assertIn(RANGE_OUT_SENTENCE, self.row("b"))
        self.assertIn(RANGE_OUT_SENTENCE, ch4)

    def test_row_d_is_the_trust_recovery(self):
        d = self.row("d")
        self.assertIn("update-assume-role-policy", d)
        self.assertIn("h1-AlarmOpsCentral-VercelConsole-trust.json", d)

    def test_chapter_4_drift_command_and_references(self):
        ch4 = chapter4()
        drift = [ln for ln in logical(bash_lines(ch4)) if "describe-stack-resource-drifts" in ln]
        self.assertGreater(len(drift), 0)
        for ln in drift:
            self.assertIn("--stack-resource-drift-status-filters MODIFIED DELETED", ln)
        text = "\n".join(ch4)
        for needle in ("GO-LIVE 4-1 10번", "VercelOidcProviderArn", "VercelTeamSlug"):
            with self.subTest(needle=needle):
                self.assertIn(needle, text)


class ConfigVariablesRow(unittest.TestCase):
    def test_vercel_team_slug_row(self):
        rows = [ln for ln in lines_of(CONFIG_VARS) if ln.startswith("| `VERCEL_TEAM_SLUG` |")]
        self.assertEqual(len(rows), 1)
        self.assertIn("GitHub 비밀", rows[0])
        self.assertIn("central-bootstrap.yaml", rows[0])
        self.assertNotIn("`central.yaml`의 Vercel OIDC 신뢰 정책", rows[0])


if __name__ == "__main__":
    unittest.main()
