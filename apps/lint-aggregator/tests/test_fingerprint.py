import unittest

from lintagg import fingerprint
from lintagg.model import Finding


def finding(line, rule="r", path="A.java", ruleset="baseline"):
    return Finding(backend="b", ruleset=ruleset, rule=rule, severity="warning", category="style",
                   path=path, start_line=line, message="m")


def prints(lines, findings):
    fingerprint.assign(findings, lambda path: lines)
    return [f.fingerprint for f in findings]


class FingerprintTest(unittest.TestCase):
    def test_survives_lines_inserted_above(self):
        before = prints(["int a;", "  foo( x );"], [finding(2)])
        after = prints(["// new", "", "int a;", "foo( x );  "], [finding(4)])
        self.assertEqual(before, after)

    def test_identical_lines_get_distinct_fingerprints(self):
        result = prints(["foo();", "foo();", "foo();"], [finding(1), finding(2), finding(3)])
        self.assertEqual(len(set(result)), 3)

    def test_differs_by_rule_path_ruleset_and_text(self):
        lines = ["foo();", "bar();"]
        base = prints(lines, [finding(1)])[0]
        self.assertNotEqual(base, prints(lines, [finding(1, rule="other")])[0])
        self.assertNotEqual(base, prints(lines, [finding(1, path="B.java")])[0])
        self.assertNotEqual(base, prints(lines, [finding(1, ruleset="repo")])[0])
        self.assertNotEqual(base, prints(lines, [finding(2)])[0])

    def test_file_level_and_out_of_range_lines(self):
        result = prints(["x"], [finding(0), finding(99, rule="q")])
        self.assertTrue(all(len(p) == 16 for p in result))


if __name__ == "__main__":
    unittest.main()
