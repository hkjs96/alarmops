"""#405: docs and GO-LIVE steps for the ingest failure queue. Offline.

Expected values come from the #405 criteria. The GO-LIVE checks work on extracted units (the retransmit section, the H1 block,
the "막혔을 때 (4단계)" table), not on the whole file, because the strings DLQ_OPS_ROLE_ARN, Replace existing template and
others already occur elsewhere in GO-LIVE and would make a whole-file search pass without the new text.

Run from the repo root:  python -m unittest discover -s infra/test -v
"""

from __future__ import annotations

import hashlib
import re
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
GOLIVE = REPO / "docs" / "GO-LIVE.md"
BASELINE = HERE / "fixtures" / "GO-LIVE_53983a6.md"  # GO-LIVE.md of origin/main 53983a6 (before #405): no retransmit section, no H1 block

# Lines 1..596 of GO-LIVE.md are not touched by #405 (the new text goes after them).
HEAD_LINES = 596
HEAD_SHA256 = "3cc8146d81fe61f4843e6c4172d79387c964271308f00fd1d90265ab0d04064c"

QUEUE = "alarmops-ingest-eventbridge-failures"
SECTION_TITLE = "**수집 실패 큐 확인·재전송(#405)**"
SECTION_NEEDLES = ["DLQ_OPS_ROLE_ARN", "deploy-central", "승인 두 번", "변수를 지우고 다시 반영", "lambda:InvokeFunction", QUEUE,
                   "requestPayload", "errorMessage", "trace", "delete-message", "errorMessage·stackTrace를 복사·공유하지 않는다"]
H1_MARK = "H1(#405)"
BLOCK_NEEDLES = ["git show", "Replace existing template", "AlarmOpsDeployCentral-Services", "simulate-principal-policy", "병합 전",
                 "H1 재실행"]


def read_lines(p: Path) -> list[str]:
    return p.read_text(encoding="utf-8").splitlines(keepends=True)


def indent(line: str) -> int:
    return len(line) - len(line.lstrip(" "))


def extract_section(text: str) -> str | None:
    """From the line holding SECTION_TITLE up to (not including) the next col-0 '- [ ]' or '###' line."""
    lines = text.splitlines()
    start = next((i for i, l in enumerate(lines) if SECTION_TITLE in l), None)
    if start is None:
        return None
    end = len(lines)
    for j in range(start + 1, len(lines)):
        if lines[j].startswith("- [ ]") or lines[j].startswith("###"):
            end = j
            break
    return "\n".join(lines[start:end])


def extract_h1_block(text: str) -> str | None:
    """From the list line '- **H1(#405)...' up to (not including) the next non-empty line indented at most as much."""
    lines = text.splitlines()
    start = next((i for i, l in enumerate(lines) if l.lstrip().startswith("- **" + H1_MARK)), None)
    if start is None:
        return None
    base = indent(lines[start])
    end = len(lines)
    for j in range(start + 1, len(lines)):
        if lines[j].strip() and indent(lines[j]) <= base:
            end = j
            break
    return "\n".join(lines[start:end])


def missing_in_section(text: str) -> list[str]:
    sec = extract_section(text)
    if sec is None:
        return ["<section title line>"]
    return [n for n in SECTION_NEEDLES if n not in sec]


def missing_in_block(text: str) -> list[str]:
    blk = extract_h1_block(text)
    if blk is None:
        return ["<H1 block line>"]
    out = [n for n in BLOCK_NEEDLES if n not in blk]
    a, b = blk.find("H1을 마친 뒤"), blk.find("PR을 병합")
    if a < 0:
        out.append("H1을 마친 뒤")
    if b < 0:
        out.append("PR을 병합")
    if a >= 0 and b >= 0 and a > b:
        out.append("'H1을 마친 뒤' must come before 'PR을 병합'")
    return out


def table_rows(text: str) -> list[str]:
    lines = text.splitlines()
    start = next(i for i, l in enumerate(lines) if l.startswith("### 막혔을 때 (4단계)"))
    end = next((j for j in range(start + 1, len(lines)) if lines[j].startswith("###")), len(lines))
    return [l for l in lines[start:end] if l.startswith("|")]


class GoLiveHead(unittest.TestCase):
    def test_lines_before_the_new_text_are_unchanged(self):
        head = "".join(read_lines(GOLIVE)[:HEAD_LINES])
        self.assertEqual(hashlib.sha256(head.encode("utf-8")).hexdigest(), HEAD_SHA256)


class GoLiveSections(unittest.TestCase):
    def test_retransmit_section_has_every_step(self):
        self.assertEqual(missing_in_section(GOLIVE.read_text(encoding="utf-8")), [])

    def test_h1_block_has_every_step_and_order(self):
        self.assertEqual(missing_in_block(GOLIVE.read_text(encoding="utf-8")), [])

    def test_stuck_table_rows(self):
        rows = table_rows(GOLIVE.read_text(encoding="utf-8"))
        self.assertTrue([r for r in rows if QUEUE in r], "a row about the failure queue")
        self.assertTrue([r for r in rows if "FunctionEventInvokeConfig" in r and "AccessDenied" in r],
                        "a row about AccessDenied on *FunctionEventInvokeConfig")

    def test_state_before_405_fails_the_unit_checks(self):
        """The old file has DLQ_OPS_ROLE_ARN (DLQ section) and Replace existing template (H0); unit checks must not pass on them."""
        text = BASELINE.read_text(encoding="utf-8")
        self.assertIn("DLQ_OPS_ROLE_ARN", text)
        self.assertIn("Replace existing template", text)
        self.assertTrue(missing_in_section(text))
        self.assertTrue(missing_in_block(text))
        self.assertIsNone(extract_section(text))
        self.assertIsNone(extract_h1_block(text))


class Teeth(unittest.TestCase):
    """The extraction and check functions must report a miss when the strings sit in the wrong place."""

    ALL_SECTION = " ".join(SECTION_NEEDLES)
    ALL_BLOCK = " ".join(BLOCK_NEEDLES) + " H1을 마친 뒤 PR을 병합"

    def good_section(self, skip: str | None = None) -> str:
        body = "\n".join(f"  {n}" for n in SECTION_NEEDLES if n != skip)
        return f"- [ ] {SECTION_TITLE}\n{body}\n"

    def good_block(self, skip: str | None = None) -> str:
        items = [n for n in BLOCK_NEEDLES if n != skip] + ["H1을 마친 뒤", "PR을 병합"]
        return "   - **H1(#405)** x\n" + "\n".join(f"     {n}" for n in items) + "\n"

    def test_sanity_good_fakes_pass(self):
        self.assertEqual(missing_in_section(self.good_section()), [])
        self.assertEqual(missing_in_block(self.good_block()), [])

    def test_1_strings_only_in_dlq_section_h0_block_and_table(self):
        fake = (f"- [ ] **DLQ 재처리(break-glass)**\n  {self.ALL_SECTION}\n\n"
                f"- [ ] {SECTION_TITLE}\n  nothing here\n\n"
                f"   - **H0: 부트스트랩 갱신**\n     {self.ALL_BLOCK}\n"
                f"   - **{H1_MARK}** nothing\n     nothing\n\n"
                f"### 막혔을 때 (4단계)\n| a | {self.ALL_SECTION} {self.ALL_BLOCK} |\n")
        self.assertTrue(missing_in_section(fake))
        self.assertTrue(missing_in_block(fake))

    def test_2_delete_message_only_in_the_next_checkbox_item(self):
        fake = self.good_section(skip="delete-message") + "- [ ] 다음 항목 delete-message\n"
        self.assertEqual(missing_in_section(fake), ["delete-message"])

    def test_3_git_show_only_on_a_shallower_line(self):
        fake = self.good_block(skip="git show") + "  git show\n- **다른 항목** git show\n"
        self.assertEqual(missing_in_block(fake), ["git show"])

    def test_4_no_section_title_line(self):
        fake = f"- [ ] 수집 실패 큐\n  {self.ALL_SECTION}\n"
        self.assertEqual(missing_in_section(fake), ["<section title line>"])
        self.assertEqual(missing_in_block(f"   - H1\n     {self.ALL_BLOCK}\n"), ["<H1 block line>"])

    def test_5_order_is_checked(self):
        fake = "   - **H1(#405)** x\n" + "\n".join(f"     {n}" for n in BLOCK_NEEDLES) + "\n     PR을 병합\n     H1을 마친 뒤\n"
        self.assertEqual(len(missing_in_block(fake)), 1)


DROP = re.compile(r"버려(진다|지므로|져|지고|지는)|then dropped|the event is dropped")


def d71_section(text: str) -> str:
    lines = text.splitlines()
    start = next(i for i, l in enumerate(lines) if l.startswith("### D-71"))
    end = next((j for j in range(start + 1, len(lines)) if lines[j].startswith("### ") or lines[j].startswith("## ")), len(lines))
    return "\n".join(lines[start:end])


class NoDroppedWording(unittest.TestCase):
    FILES = {
        "docs/API-CONTRACT.md": None,
        "docs/decisions/DECISIONS.md": d71_section,
        "docs/specs/known-bugs.md": None,
        "services/ingest/README.md": None,
        "infra/aws/README.md": None,
        "infra/aws/central.yaml": None,
        "services/ingest/src/lambda/eventbridgeEntry.ts": None,
        "services/ingest/src/accountCache.ts": None,
    }
    DOCS = ["docs/API-CONTRACT.md", "docs/decisions/DECISIONS.md", "docs/specs/known-bugs.md", "services/ingest/README.md",
            "infra/aws/README.md"]

    def scoped(self, rel: str) -> str:
        text = (REPO / rel).read_text(encoding="utf-8")
        f = self.FILES[rel]
        return f(text) if f else text

    def test_no_function_error_is_dropped_wording(self):
        for rel in self.FILES:
            with self.subTest(file=rel):
                self.assertEqual([m.group(0) for m in DROP.finditer(self.scoped(rel))], [])

    def test_each_doc_names_the_failure_queue(self):
        for rel in self.DOCS:
            with self.subTest(file=rel):
                self.assertIn(QUEUE, self.scoped(rel))

    def test_infra_readme_queue_list_and_function_permissions(self):
        lines = (REPO / "infra/aws/README.md").read_text(encoding="utf-8").splitlines()
        queues = [l for l in lines if l.startswith("| 큐 |")]
        funcs = [l for l in lines if l.startswith("| 수집 Lambda 3개 |")]
        self.assertTrue(queues and QUEUE in queues[0])
        self.assertTrue(funcs and "실패 큐" in funcs[0] and "SendMessage" in funcs[0])

    def test_deploy_role_policy_explains_the_new_statement(self):
        lines = (REPO / "infra/aws/deploy-role-policy.md").read_text(encoding="utf-8").splitlines()
        start = next(i for i, l in enumerate(lines) if l.startswith("### 문장별 요약"))
        end = next((j for j in range(start + 1, len(lines)) if lines[j].startswith("#")), len(lines))
        self.assertIn("IngestEventInvokeConfig", "\n".join(lines[start:end]))


if __name__ == "__main__":
    unittest.main()
