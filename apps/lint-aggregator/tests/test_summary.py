import unittest

from lintagg.aggregate import aggregate
from lintagg.model import Finding, RunInfo, ScanResult, Target
from lintagg.summary import render_markdown

from .fixtures.presentation.synthetic import make_result


class SummaryTest(unittest.TestCase):
    def setUp(self):
        self.result = make_result(2000, seed=11)
        self.text = render_markdown(self.result, aggregate(self.result), top=5)

    def test_sections_present_in_order(self):
        headings = [line for line in self.text.splitlines() if line.startswith("#")]
        self.assertEqual(headings, [
            "# Lint summary: app", "## Runs", "## Totals", "## Top modules (production)", "## Top files (production)",
            "## Hotspots", "## Top rules", "## Test code", "### Top modules (test)", "### Top files (test)"])
        self.assertIn("score = 5 x errors + 2 x warnings + 0.5 x notes", self.text)
        self.assertNotIn("<", self.text.replace("\\<", ""))  # no raw HTML

    def test_failed_and_skipped_runs_are_obvious(self):
        self.assertIn("**Incomplete scan:** 1 run failed and 1 run skipped", self.text)
        self.assertIn("| checkstyle | repo | checkstyle | - | **FAILED** |", self.text)
        self.assertIn("| pmd | repo | pmd | - | **SKIPPED** | 0 | 0 | no PMD ruleset found in target |", self.text)
        self.assertIn("\\<bad config\\>", self.text)

    def test_links_and_top_limit(self):
        commit = self.result.target.commit
        self.assertIn("](https://github.com/example/app/blob/%s/src/" % commit, self.text)
        self.assertIn("[`GodClass`](https://pmd.github.io/pmd/pmd_rules_java.html#GodClass)", self.text)
        section = self.text.split("## Top files (production)")[1].split("##")[0]
        rows = [line for line in section.splitlines() if line.startswith("| ") and line[2].isdigit()]
        self.assertEqual(len(rows), 5)

    def test_no_links_without_remote(self):
        result = make_result(300, remote="", commit="")
        text = render_markdown(result, aggregate(result))
        self.assertNotIn("/blob/", text)
        self.assertIn("- Commit: unknown", text)

    def test_identical_output(self):
        again = make_result(2000, seed=11)
        self.assertEqual(self.text, render_markdown(again, aggregate(again), top=5))

    def test_hostile_names_cannot_break_tables(self):
        result = ScanResult(
            target=Target("x|y"),
            runs=[RunInfo("b", "baseline", "failed", reason="bad | pipe\nnewline")],
            findings=[Finding("b", "baseline", "r|`x`", "error", "style", "src/a|b.java", 1, "m")],
        )
        text = render_markdown(result, aggregate(result))
        self.assertIn("bad \\| pipe newline", text)
        self.assertIn("`src/a\\|b.java`", text)
        self.assertIn("`r\\|'x'`", text)
        for line in text.splitlines():
            if line.startswith("| "):
                self.assertTrue(line.endswith(" |"), line)

    def test_empty_result(self):
        result = ScanResult(target=Target("empty"))
        text = render_markdown(result, aggregate(result))
        self.assertIn("No runs recorded.", text)
        self.assertIn("No findings in production code.", text)


if __name__ == "__main__":
    unittest.main()
