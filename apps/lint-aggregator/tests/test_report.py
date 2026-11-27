import json
import re
import unittest

from lintagg.aggregate import aggregate
from lintagg.model import Finding, ScanResult, Target
from lintagg.report import MAX_FINDINGS, build_data, render_html

from .fixtures.presentation.synthetic import HOSTILE, make_result

DATA_RE = re.compile(r'<script type="application/json" id="lintagg-data">(.*?)</script>', re.S)


def embedded(html: str) -> dict:
    match = DATA_RE.search(html)
    assert match, "no embedded data"
    return json.loads(match.group(1))


class ReportTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.result = make_result(3000, seed=5, hostile=True)
        cls.agg = aggregate(cls.result)
        cls.html = render_html(cls.result, cls.agg)

    def test_no_external_resources(self):
        html = self.html
        self.assertIsNone(re.search(r"""(src|href|action|srcset|poster)\s*=\s*["']?\s*(https?:)?//""", html, re.I))
        self.assertNotIn("@import", html)
        self.assertIsNone(re.search(r"url\(\s*['\"]?\s*(https?:)?//", html, re.I))
        self.assertNotIn("<link", html)
        self.assertNotIn("<img", html)
        self.assertNotIn("<iframe", html)
        self.assertEqual(len(re.findall(r"<script\b", html)), 2)
        self.assertNotIn("<script src", html)
        # URLs appear only inside the embedded data (remote, rule docs), never in the page itself.
        page = DATA_RE.sub("", html)
        self.assertEqual(re.findall(r"https?://", page), [])

    def test_hostile_strings_are_embedded_safely(self):
        html = self.html
        self.assertEqual(html.count("</script>"), 2)
        self.assertEqual(html.count("<!--"), 0)
        self.assertNotIn(" ", html)
        self.assertNotIn(" ", html)
        self.assertNotIn("<script>alert", html)
        self.assertIn("<title>Lint report: &lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;", html)
        data = embedded(html)
        self.assertEqual(data["target"]["name"], HOSTILE)
        self.assertIn(HOSTILE, data["messages"])
        self.assertEqual(data, json.loads(json.dumps(build_data(self.result, self.agg))))

    def test_embedded_data_round_trips(self):
        data = embedded(self.html)
        self.assertEqual(data["cap"], {"shown": 3000, "total": 3000, "limit": MAX_FINDINGS})
        self.assertEqual(len(data["findings"]), 3000)
        # Every embedded finding points back to an original one.
        originals = {(f.path, f.start_line, f.rule, f.severity, f.message) for f in self.result.findings}
        for row in data["findings"]:
            path = data["files"][row[0]][0]
            rule = data["rules"][row[2]][2]
            self.assertIn((path, row[1], rule, data["severities"][row[3]], data["messages"][row[5]]), originals)
        # Errors come first.
        severities = [row[3] for row in data["findings"]]
        self.assertEqual(severities, sorted(severities))
        self.assertEqual(data["totals"]["findings"], 3000)
        self.assertEqual([r[4] for r in data["runs"]].count("failed"), 1)

    def test_cap_notice_and_choice(self):
        html = render_html(self.result, self.agg, max_findings=500)
        data = embedded(html)
        self.assertEqual(data["cap"], {"shown": 500, "total": 3000, "limit": 500})
        self.assertEqual(len(data["findings"]), 500)
        self.assertIn("most important of", html)  # the notice text lives in the page script
        errors = sum(1 for f in self.result.findings if f.severity == "error")
        shown_errors = sum(1 for row in data["findings"] if row[3] == 0)
        self.assertEqual(shown_errors, min(errors, 500))
        # Aggregates still cover every finding.
        self.assertEqual(data["totals"]["findings"], 3000)
        self.assertEqual(sum(r[6] for r in data["rules"]), 3000)

    def test_identical_output(self):
        again = make_result(3000, seed=5, hostile=True)
        self.assertEqual(self.html, render_html(again, aggregate(again)))

    def test_trace_links_use_remote_and_commit(self):
        data = embedded(self.html)
        self.assertEqual(data["target"]["remote"], "https://github.com/example/app")
        self.assertEqual(data["target"]["commit"], self.result.target.commit)
        self.assertIn('"/blob/"', self.html)  # same scheme as model.source_url
        self.assertTrue(any(r[5].startswith("https://") for r in data["rules"]))

    def test_minimal_result(self):
        result = ScanResult(target=Target("t"), findings=[Finding("b", "baseline", "r", "note", "other", "a.py", 0, "m")])
        data = embedded(render_html(result, aggregate(result)))
        self.assertEqual(data["files"][0][0], "a.py")
        self.assertEqual(data["hotspots"], [])


if __name__ == "__main__":
    unittest.main()
