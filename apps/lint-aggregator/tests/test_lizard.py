import json
import shutil
import tempfile
import unittest
from pathlib import Path

from lintagg import toolcache
from lintagg.backends import lizard
from lintagg.backends.lizard import LizardBackend, convert
from lintagg.files import LANGUAGE_BY_EXT
from lintagg.runner import scan

FIXTURES = Path(__file__).parent / "fixtures" / "lizard"
SOURCES = FIXTURES / "src"


def quiet(_):
    pass


def function(name="f", start=10, end=20, nloc=11, ccn=1, parameters=0):
    return {"name": name, "long_name": name, "start_line": start, "end_line": end, "nloc": nloc,
            "ccn": ccn, "parameters": parameters, "tokens": 10}


def one_file(*functions, nloc=50, path="src/A.java"):
    return {"version": "test", "files": [{"path": path, "nloc": nloc, "token_count": 1, "functions": list(functions)}]}


def rules(findings):
    return sorted((f.rule, f.severity) for f in findings)


class ConvertRecordedOutputTest(unittest.TestCase):
    """Conversion of driver output recorded from lizard 1.26.1 on tests/fixtures/lizard/src."""

    @classmethod
    def setUpClass(cls):
        cls.data = json.loads((FIXTURES / "driver-output.json").read_text(encoding="utf-8"))
        cls.findings, cls.metrics = convert(cls.data)

    def test_one_metric_per_analysed_file(self):
        by_path = {m.path: m for m in self.metrics}
        self.assertEqual([m.path for m in self.metrics], ["Grader.java", "course.service.ts", "empty.py", "table.py"])
        grader = by_path["Grader.java"]
        self.assertEqual((grader.language, grader.nloc, grader.functions, grader.max_ccn, grader.avg_ccn),
                         ("java", 44, 3, 17, 6.33))
        ts = by_path["course.service.ts"]
        self.assertEqual((ts.language, ts.functions, ts.max_ccn, ts.avg_ccn), ("typescript", 4, 4, 1.75))

    def test_file_without_functions(self):
        empty = {m.path: m for m in self.metrics}["empty.py"]
        self.assertEqual((empty.language, empty.nloc, empty.functions, empty.max_ccn, empty.avg_ccn),
                         ("python", 0, 0, 0, 0.0))

    def test_findings(self):
        found = sorted((f.path, f.rule, f.severity, f.start_line, f.end_line) for f in self.findings)
        self.assertEqual(found, [
            ("Grader.java", "high-complexity", "warning", 14, 45),
            ("course.service.ts", "too-many-parameters", "warning", 7, 15),
            ("missing.py", "parse-error", "note", 0, 0),
            ("table.py", "long-function", "warning", 4, 96),
        ])
        messages = {f.rule: f.message for f in self.findings}
        self.assertEqual(messages["high-complexity"], "Function `Grader::grade` has cyclomatic complexity 17 (threshold 15)")
        self.assertEqual(messages["too-many-parameters"], "Function `constructor` has 7 parameters (threshold 6)")
        self.assertEqual(messages["long-function"], "Function `build_table` has 93 lines of code (threshold 80)")
        self.assertIn("No such file", messages["parse-error"])
        for f in self.findings:
            self.assertEqual((f.backend, f.ruleset), ("lizard", "baseline"))
            self.assertEqual(f.category, "other" if f.rule == "parse-error" else "complexity")

    def test_unreadable_file_has_no_metric(self):
        self.assertNotIn("missing.py", {m.path for m in self.metrics})


class ThresholdTest(unittest.TestCase):
    def test_complexity_boundaries(self):
        self.assertEqual(rules(convert(one_file(function(ccn=15)))[0]), [])
        self.assertEqual(rules(convert(one_file(function(ccn=16)))[0]), [("high-complexity", "warning")])
        self.assertEqual(rules(convert(one_file(function(ccn=30)))[0]), [("high-complexity", "warning")])
        findings = convert(one_file(function(name="processResult", ccn=31)))[0]
        self.assertEqual(rules(findings), [("high-complexity", "error")])
        self.assertEqual(findings[0].message, "Function `processResult` has cyclomatic complexity 31 (threshold 30)")

    def test_length_boundaries(self):
        self.assertEqual(rules(convert(one_file(function(end=100, nloc=80)))[0]), [])
        self.assertEqual(rules(convert(one_file(function(end=100, nloc=81)))[0]), [("long-function", "warning")])
        self.assertEqual(rules(convert(one_file(function(end=300, nloc=201)))[0]), [("long-function", "error")])

    def test_parameter_boundaries(self):
        self.assertEqual(rules(convert(one_file(function(parameters=6)))[0]), [])
        self.assertEqual(rules(convert(one_file(function(parameters=7)))[0]), [("too-many-parameters", "warning")])

    def test_large_file(self):
        self.assertEqual(rules(convert(one_file(nloc=1000))[0]), [])
        findings = convert(one_file(nloc=1001))[0]
        self.assertEqual(rules(findings), [("large-file", "warning")])
        self.assertEqual((findings[0].start_line, findings[0].message), (0, "File has 1001 lines of code (threshold 1000)"))
        self.assertEqual(rules(convert(one_file(nloc=2501))[0]), [("large-file", "error")])

    def test_several_rules_on_one_function(self):
        findings = convert(one_file(function(end=400, nloc=300, ccn=40, parameters=9)))[0]
        self.assertEqual(rules(findings), [("high-complexity", "error"), ("long-function", "error"),
                                           ("too-many-parameters", "warning")])

    def test_anonymous_function_name(self):
        findings = convert(one_file(function(name="(anonymous)", ccn=20)))[0]
        self.assertEqual(findings[0].message, "Anonymous function has cyclomatic complexity 20 (threshold 15)")

    def test_start_line_moved_above_multiline_parameter_list(self):
        # lizard starts a TypeScript arrow function at its `=>` line but counts the parameter lines.
        findings = convert(one_file(function(start=37, end=51, nloc=22, parameters=7), path="a.ts"))[0]
        self.assertEqual((findings[0].start_line, findings[0].end_line), (30, 51))


class BackendDeclarationTest(unittest.TestCase):
    def test_languages_and_rulesets(self):
        backend = LizardBackend()
        self.assertEqual((backend.name, backend.tool, backend.rulesets), ("lizard", "lizard", ("baseline",)))
        self.assertEqual(set(backend.languages), set(LANGUAGE_BY_EXT.values()))


def _install_lizard():
    """Python of the cached lizard venv, or None when it cannot be installed (no venv, pip or network)."""
    try:
        return lizard.ensure_lizard(toolcache.cache_root())
    except Exception:  # noqa: BLE001 - any install problem means the real-tool tests cannot run
        return None


LIZARD_PYTHON = _install_lizard()


@unittest.skipUnless(LIZARD_PYTHON, "lizard could not be installed into the tool cache")
class RealLizardTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="lintagg-lizard-"))
        shutil.copytree(str(SOURCES), str(self.root / "src"))
        self.work = Path(tempfile.mkdtemp(prefix="lintagg-lizard-work-"))

    def tearDown(self):
        shutil.rmtree(str(self.root), ignore_errors=True)
        shutil.rmtree(str(self.work), ignore_errors=True)

    def test_scan_matches_recorded_output(self):
        before = sorted(p.relative_to(self.root) for p in self.root.rglob("*"))
        result, _ = scan(self.root, [LizardBackend()], jobs=2, log=quiet)
        self.assertEqual([(r.backend, r.ruleset, r.status, r.tool_version, r.files_analyzed) for r in result.runs],
                         [("lizard", "baseline", "ok", lizard.LIZARD_VERSION, 4)])
        self.assertEqual(sorted(p.relative_to(self.root) for p in self.root.rglob("*")), before)
        recorded_findings, recorded_metrics = convert(json.loads((FIXTURES / "driver-output.json").read_text(encoding="utf-8")))
        self.assertEqual([(m.path, m.language, m.nloc, m.functions, m.max_ccn, m.avg_ccn) for m in result.file_metrics],
                         [("src/" + m.path, m.language, m.nloc, m.functions, m.max_ccn, m.avg_ccn) for m in recorded_metrics])
        self.assertEqual(sorted((f.path, f.rule, f.severity, f.start_line, f.message) for f in result.findings),
                         sorted(("src/" + f.path, f.rule, f.severity, f.start_line, f.message)
                                for f in recorded_findings if f.rule != "parse-error"))

    def test_unreadable_file_does_not_fail_the_run(self):
        paths = ["src/Grader.java", "src/does-not-exist.ts", "src/table.py"]
        data = lizard.run_driver(LIZARD_PYTHON, self.root, paths, self.work, 2, 120)
        self.assertEqual([f["path"] for f in data["files"]], paths)
        findings, metrics = convert(data)
        self.assertEqual([m.path for m in metrics], ["src/Grader.java", "src/table.py"])
        self.assertEqual([(f.path, f.rule, f.severity) for f in findings if f.rule == "parse-error"],
                         [("src/does-not-exist.ts", "parse-error", "note")])

    def test_output_is_deterministic_across_job_counts(self):
        paths = sorted(str(p.relative_to(self.root)) for p in self.root.rglob("*.*"))
        single = lizard.run_driver(LIZARD_PYTHON, self.root, paths, self.work, 1, 120)
        parallel = lizard.run_driver(LIZARD_PYTHON, self.root, paths, self.work, 4, 120)
        self.assertEqual(single, parallel)


if __name__ == "__main__":
    unittest.main()
