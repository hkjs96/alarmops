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

    def test_remediator_caller_output_description_is_not_conditional(self):
        # the role is an unconditional resource; the output must not say "only when EnableRemediator"
        d = BOOT["Outputs"]["RemediatorCallerRoleArn"]["Description"]
        self.assertNotIn("only when EnableRemediator", d)
        self.assertNotIn("EnableRemediator", d)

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


def commands10() -> list[str]:
    return logical(bash_lines(step10()))


def first_index(cmds: list[str], needle: str, start: int = 0) -> int:
    for i in range(start, len(cmds)):
        if needle in cmds[i]:
            return i
    return -1


H1_CHECK = re.compile(r'check_trust_principals\.py".*AlarmOpsCentral-Engine=h1-AlarmOpsCentral-Engine-trust\.json '
                      r'AlarmOpsCentral-RemediatorCaller=h1-AlarmOpsCentral-RemediatorCaller-trust\.json '
                      r'AlarmOpsCentral-VercelConsole=h1-AlarmOpsCentral-VercelConsole-trust\.json')


class GoLiveStep10ReviewRound2(unittest.TestCase):
    def test_every_get_role_to_a_file_says_output_json(self):
        gets = [c for c in commands10() if "aws iam get-role" in c]
        self.assertGreaterEqual(len(gets), 2)  # step 1 (now-) and step 12 (after-)
        for c in gets:
            with self.subTest(command=c[:80]):
                self.assertIn("--output json", c)

    # [기존 기대 변경] 12/21 첫 실행에서 텍스트 diff(`diff --strip-trailing-cr`)가 IAM이 다시 쓴 VercelConsole 신뢰 JSON의 키 순서 차이로
    # 거짓 STOP을 냈다. H1 비교는 의미 비교 `trust-same`으로 바꾼다. "불일치면 STOP 줄을 보인다"는 단언은 그대로 두고 대상 명령만 바꾼다.
    def test_every_comparison_against_h1_shows_a_stop_line_on_mismatch(self):
        cmps = [c for c in commands10() if "bootstrap_update_check.py" in c and "trust-same" in c]
        self.assertGreaterEqual(len(cmps), 2)
        for c in cmps:
            with self.subTest(command=c[:80]):
                self.assertRegex(c, r'\|\| echo "STOP: \$n differs from H1"')
                self.assertRegex(c, r'&& echo "same \$n"')

    def test_no_text_diff_is_left_in_step_10_and_the_semantic_compare_is_used_for_h1(self):
        self.assertEqual([c for c in commands10() if "diff --strip-trailing-cr" in c], [])
        cmps = [c for c in commands10() if "trust-same" in c]
        self.assertEqual(len(cmps), 2)  # step 1 (now-) and step 12 (after-)
        self.assertIn('--expected "h1-$n-trust.json" --actual "now-$n-trust.json"', cmps[0])
        self.assertIn('--expected "h1-$n-trust.json" --actual "after-$n-trust.json"', cmps[1])

    def test_stuck_table_has_the_two_12_21_rows(self):
        rows = stuck_table_rows()
        drift = [r for r in rows if "difference outside /Policies/0/PolicyDocument" in r]
        self.assertEqual(len(drift), 1)
        self.assertIn("최신 main", drift[0])
        trust = [r for r in rows if "STOP: … differs from H1" in r]
        self.assertEqual(len(trust), 1)
        self.assertIn("trust-same", trust[0])
        self.assertIn("VercelConsole", trust[0])
        self.assertIn("최신 main", trust[0])

    def test_h1_is_checked_with_check_trust_principals_before_the_change_set_is_made(self):
        cmds = commands10()
        chk = [i for i, c in enumerate(cmds) if H1_CHECK.search(c)]
        self.assertGreaterEqual(len(chk), 2, "H1 check before the change set and before the rollback recovery")
        create = first_index(cmds, "create-change-set")
        self.assertGreater(create, 0)
        self.assertLess(chk[0], create)
        # it needs the account id and the provider arn first
        self.assertLess(first_index(cmds, "A=$(aws sts get-caller-identity"), chk[0])
        self.assertLess(first_index(cmds, "VP=$(aws cloudformation describe-stacks"), chk[0])

    def test_the_h1_check_prints_a_stop_line_on_failure(self):
        chk = [c for c in commands10() if H1_CHECK.search(c)]
        for c in chk:
            with self.subTest(command=c[:60]):
                self.assertRegex(c, r'\|\| echo "STOP: ')

    def test_rollback_recovery_is_preceded_by_the_h1_check_and_scoped_to_vercel_console(self):
        cmds = commands10()
        rec = first_index(cmds, "update-assume-role-policy")
        self.assertGreater(rec, 0)
        before = [i for i in range(rec) if H1_CHECK.search(cmds[i])]
        self.assertGreaterEqual(len(before), 1, "the first H1 check must come before the recovery command")
        # review round 3: the check and the write are one `&&` chain, so a failed check never runs the write
        self.assertRegex(cmds[rec], r'check_trust_principals\.py".*AlarmOpsCentral-VercelConsole=h1-AlarmOpsCentral-VercelConsole-trust\.json'
                                    r'\s*&&\s*aws iam update-assume-role-policy')
        self.assertRegex(cmds[rec], r'\|\| echo "STOP: ')
        text = "\n".join(step10())
        self.assertIn("앵커 3개 전체 복구는 범위 밖", text)
        self.assertIn("VercelConsole만", text)

    def test_stuck_table_row_d_also_runs_the_h1_check(self):
        rows = [r for r in stuck_table_rows() if r.startswith("| bootstrap 갱신 (d)")]
        self.assertEqual(len(rows), 1)
        self.assertIn("check_trust_principals.py", rows[0])

    def test_drift_takes_the_detection_status_file(self):
        cmds = commands10()
        st = [c for c in cmds if "describe-stack-drift-detection-status" in c and "> " in c]
        self.assertEqual(len(st), 1)
        self.assertIn("--output json", st[0])
        self.assertIn("--stack-drift-detection-id", st[0])
        drift = [c for c in cmds if 'bootstrap_update_check.py" drift' in c]
        self.assertEqual(len(drift), 1)
        self.assertRegex(drift[0], r"--status \S+")
        # the status file is made before the tool reads it, and after the drift list is not required
        self.assertLess(cmds.index(st[0]), cmds.index(drift[0]))
        self.assertIn("DETECTION_COMPLETE", "\n".join(step10()))

    def test_step_13_forbids_posting_diff_and_echo_output(self):
        l13 = [ln for ln in step10() if ln.lstrip().startswith("- 13단계")]
        self.assertEqual(len(l13), 1)
        self.assertIn("diff·echo 출력(계정 ID, 버킷 이름, 신뢰 JSON)은 댓글에 올리지 않는다", l13[0])


class GoLiveStep10ReviewRound3(unittest.TestCase):
    def test_every_update_assume_role_policy_follows_an_h1_check_with_and_and(self):
        for c in commands10():
            if "update-assume-role-policy" in c:
                with self.subTest(command=c[:60]):
                    self.assertRegex(c, r'check_trust_principals\.py".*?\.json\s*&&\s*aws iam update-assume-role-policy')

    def test_every_list_stack_resources_line_has_a_stop_check(self):
        lines = [ln.strip() for ln in bash_lines(lines_of(GOLIVE)) if "list-stack-resources" in ln]
        self.assertGreaterEqual(len(lines), 5)
        for ln in lines:
            with self.subTest(line=ln[:70]):
                self.assertIn("$(", ln)
                self.assertIn("tr -d '\\r')", ln)
                self.assertIn('echo "STOP: ', ln)

    def test_the_precheck_block_is_announced_with_the_bold_stop_rule(self):
        lines = lines_of(GOLIVE)
        idx = [i for i, ln in enumerate(lines) if ln.lstrip().startswith("- 1단계 사전 확인(조회만)")]
        self.assertEqual(len(idx), 1)
        self.assertTrue(lines[idx[0] + 1].strip().startswith("```bash"))
        self.assertIn("**STOP: 줄이 하나라도 나오면 아래로 가지 않는다**", lines[idx[0]])

    def test_step_13_also_forbids_the_tool_table_output(self):
        l13 = [ln for ln in step10() if ln.lstrip().startswith("- 13단계")]
        self.assertEqual(len(l13), 1)
        self.assertIn("검사 도구의 표 출력도", l13[0])
        self.assertIn("댓글에 올리지 않는다", l13[0])

    def test_migrate_central_points_to_step_10_after_import(self):
        line = [ln for ln in lines_of(MIGRATE) if "IMPORT H2" in ln and "DenyTrustAnchorRoles" in ln]
        self.assertEqual(len(line), 1)
        self.assertIn("IMPORT 뒤 bootstrap 갱신은 GO-LIVE 4-1 10번", line[0])

    def test_the_test_file_of_the_tool_ends_with_a_newline(self):
        self.assertTrue((Path(__file__).resolve().parent / "test_bootstrap_update_check.py").read_bytes().endswith(b"\n"))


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
        # [기존 기대 변경] 12/21: 1·12단계의 텍스트 diff를 `trust-same` 하위 명령으로 바꿨으므로 호출 집합에 `trust-same`이 늘었다.
        self.assertEqual({c[0] for c in calls}, {"params", "changeset", "drift", "trust-same"})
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
        # whole file: line 574 (4-1 step 1) used to carry the PR-2b-time rule; no GO-LIVE line may keep it. Lines that state the H0
        # situation of the time (602, 652) do not match these patterns, so no line needs an allowance.
        self.scan("GO-LIVE.md (all lines)", "\n".join(lines_of(GOLIVE)))

    def test_line_574_points_to_step_9_then_10_and_the_line_count_is_kept(self):
        line = lines_of(GOLIVE)[573]
        self.assertTrue(line.startswith("   1. 스택 생성 → 템플릿 파일 업로드"), line[:40])
        self.assertIn("IMPORT H2(4-1 H0 9번)를 아직 안 한 계정은 9번을 먼저 하고", line)
        self.assertIn("bootstrap 갱신은 4-1 10번", line)
        self.assertNotIn("위 1번 줄의 PR-2b 시점", "\n".join(lines_of(GOLIVE)))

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



class NoDiffLeftForH1(unittest.TestCase):
    """PR #441 review: after the text diff was replaced, no step may still tell the reader to compare with `diff`."""
    DIFF = re.compile(r"`diff`|diff하|diff로|와 diff|과 diff|diff\s+--strip|\bdiff\b(?!·)")

    def test_step_10_and_its_stuck_rows_do_not_tell_to_use_diff(self):
        texts = step10() + [r for r in stuck_table_rows() if "bootstrap 갱신" in r]
        bad = [t[:60] for t in texts if self.DIFF.search(t) and "diff·echo" not in t]
        self.assertEqual(bad, [])

    def test_deploy_role_policy_5_does_not_tell_to_use_diff_and_names_trust_same(self):
        m = re.search(r"^### 앵커 역할 3개의 신뢰 정책을 바꿀 때.*?(?=^### )", POLICY_DOC.read_text(encoding="utf-8"), re.M | re.S)
        sec = m.group(0) if m else ""
        after = [ln for ln in sec.splitlines() if "`after-`로 저장" in ln]
        self.assertEqual(len(after), 1, "the after- line of the update section")
        self.assertNotRegex(after[0], r"diff")
        self.assertIn("trust-same", after[0])
        sub = [ln for ln in sec.splitlines() if ln.startswith("3. 갱신은") and "`drift`" in ln]
        self.assertTrue(sub and all("trust-same" in ln for ln in sub), "the list of sub-commands")

    def test_the_places_name_trust_same(self):
        lines = lines_of(GOLIVE)
        for needle in ("H1 저장본과 `get-role`의 신뢰 정책", "12단계 H4(실행 뒤 확인, 조회만)", "롤백이 VercelConsole 신뢰를 이전 템플릿 값",
                       "bootstrap 갱신 (d) 실행 뒤 롤백이 있었거나"):
            hit = [ln for ln in lines if needle in ln]
            self.assertEqual(len(hit), 1, needle)
            self.assertIn("trust-same", hit[0], needle)

    def test_rollback_recovery_has_a_trust_same_command_with_output_blocked(self):
        cmds = [c for c in commands10() if "trust-same" in c and "after-$n-trust.json" not in c and "now-$n" not in c]
        self.assertTrue(any("get-role" in c or "AlarmOpsCentral-VercelConsole" in c for c in cmds + step10()))
        txt = "\n".join(step10())
        self.assertRegex(txt, r'trust-same --expected "h1-AlarmOpsCentral-VercelConsole-trust\.json" --actual "[^"]+"[^\n]*>/dev/null[^\n]*\|\| echo "STOP: ')

    def test_drift_row_text_and_how_to_get_latest_main(self):
        rows = stuck_table_rows()
        r = [x for x in rows if "difference outside /Policies/0/PolicyDocument" in x][0]
        self.assertIn("이전 main의 도구", r)
        self.assertNotIn("이 PR 이전", r)
        self.assertIn("git pull", r)
        t = [x for x in rows if "STOP: … differs from H1" in x][0]
        self.assertIn("git pull", t)

    def test_step_10_drift_line_says_the_tool_decides_the_whole_document_form(self):
        hit = [ln for ln in lines_of(GOLIVE) if "비밀 ARN 두 줄(`-??????` 대 실제 접미사)" in ln]
        self.assertEqual(len(hit), 1)
        self.assertIn("정책 문서 전체", hit[0])
        self.assertIn("`drift`", hit[0])
        self.assertNotIn("`ExpectedValue`가 `-??????`로 끝나고", hit[0])

if __name__ == "__main__":
    unittest.main()
