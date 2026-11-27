import unittest
from pathlib import Path

from lintagg.sarif import parse_sarif

from .helpers import make_repo


class SarifTest(unittest.TestCase):
    def setUp(self):
        self.root = make_repo({"src/A.java": "class A {}\n"})

    def doc(self, uri, **result):
        base = {"ruleId": "R1", "message": {"text": " msg "}, "locations": [
            {"physicalLocation": {"artifactLocation": {"uri": uri}, "region": {"startLine": 3, "endLine": 4, "startColumn": 5}}}]}
        base.update(result)
        return {"runs": [{"tool": {"driver": {"rules": [
            {"id": "R1", "helpUri": "https://example.com/R1", "defaultConfiguration": {"level": "error"}}]}},
            "results": [base]}]}

    def parse(self, doc):
        return parse_sarif(doc, "pmd", "baseline", self.root, lambda rule, meta: "design")

    def test_absolute_file_uri(self):
        (f,) = self.parse(self.doc(Path(self.root, "src/A.java").as_uri()))
        self.assertEqual((f.path, f.start_line, f.end_line, f.start_col), ("src/A.java", 3, 4, 5))
        self.assertEqual((f.rule, f.severity, f.category, f.message, f.rule_url),
                         ("R1", "error", "design", "msg", "https://example.com/R1"))

    def test_relative_uri_and_explicit_level(self):
        (f,) = self.parse(self.doc("src/A.java", level="note"))
        self.assertEqual((f.path, f.severity), ("src/A.java", "note"))

    def test_path_outside_root_is_dropped(self):
        self.assertEqual(self.parse(self.doc("file:///etc/passwd")), [])

    def test_unknown_rule_defaults_to_warning(self):
        (f,) = self.parse(self.doc("src/A.java", ruleId="R2"))
        self.assertEqual((f.rule, f.severity), ("R2", "warning"))


if __name__ == "__main__":
    unittest.main()
