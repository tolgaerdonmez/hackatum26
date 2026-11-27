import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path

from lintagg import toolcache
from lintagg.backends import pmd
from lintagg.backends.base import SkipRun
from lintagg.files import SourceFile
from lintagg.runner import scan

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "java"
RECORDED = FIXTURES / "recorded" / "pmd-sample.sarif"


def quiet(_):
    pass


def copy_fixture(name: str) -> Path:
    """Copy a fixture to a fresh directory outside any git checkout (discovery then walks the files)."""
    dest = Path(tempfile.mkdtemp(prefix="lintagg-java-")) / name
    shutil.copytree(str(FIXTURES / name), str(dest))
    return dest


class ConvertSarifTest(unittest.TestCase):
    """Parsing of a SARIF report PMD 7.30.0 wrote for the ``sample`` fixture (always runs)."""

    def setUp(self):
        self.doc = json.loads(RECORDED.read_text(encoding="utf-8"))
        self.findings = pmd.convert_sarif(self.doc, "baseline", Path("/work/sample"))
        self.by_rule = {}
        for f in self.findings:
            self.by_rule.setdefault(f.rule, []).append(f)

    def test_every_result_and_parse_error_is_converted(self):
        self.assertEqual(len(self.findings), len(self.doc["runs"][0]["results"]) + 1)
        self.assertEqual(sorted(self.by_rule), [
            "CollapsibleIfStatements", "SystemPrintln", "UnnecessaryImport", "UnusedPrivateField",
            "UseEqualsToCompareStrings", "parse-error"])
        for f in self.findings:
            self.assertEqual((f.backend, f.ruleset), ("pmd", "baseline"))
            self.assertTrue(f.path.startswith("src/main/java/com/example/"), f.path)

    def test_severity_follows_priority(self):
        self.assertEqual(self.by_rule["SystemPrintln"][0].severity, "error")  # priority 2
        self.assertEqual(self.by_rule["UnusedPrivateField"][0].severity, "warning")  # priority 3
        self.assertEqual(self.by_rule["UnnecessaryImport"][0].severity, "note")  # priority 4

    def test_priority_overrides_sarif_level(self):
        for rule in self.doc["runs"][0]["tool"]["driver"]["rules"]:
            if rule["id"] == "UnusedPrivateField":
                rule["properties"]["priority"] = 5
            if rule["id"] == "UseEqualsToCompareStrings":
                rule["properties"]["priority"] = 1
        findings = {f.rule: f for f in pmd.convert_sarif(self.doc, "repo", Path("/work/sample"))}
        self.assertEqual(findings["UnusedPrivateField"].severity, "note")
        self.assertEqual(findings["UseEqualsToCompareStrings"].severity, "error")

    def test_categories(self):
        self.assertEqual(self.by_rule["UnusedPrivateField"][0].category, "unused")
        self.assertEqual(self.by_rule["UnnecessaryImport"][0].category, "unused")
        self.assertEqual(self.by_rule["CollapsibleIfStatements"][0].category, "design")
        self.assertEqual(self.by_rule["UseEqualsToCompareStrings"][0].category, "bug-risk")
        self.assertEqual(self.by_rule["SystemPrintln"][0].category, "design")

    def test_location_and_message(self):
        f = self.by_rule["UnusedPrivateField"][0]
        self.assertEqual((f.path, f.start_line, f.start_col, f.end_line), ("src/main/java/com/example/Sample.java", 8, 17, 8))
        self.assertIn("unusedField", f.message)
        self.assertEqual(f.rule_url, "https://docs.pmd-code.org/pmd-doc-7.30.0/pmd_rules_java_bestpractices.html#unusedprivatefield")

    def test_parse_error(self):
        (f,) = self.by_rule["parse-error"]
        self.assertEqual((f.path, f.start_line, f.start_col), ("src/main/java/com/example/Broken.java", 4, 23))
        self.assertEqual((f.severity, f.category), ("warning", "other"))
        self.assertNotIn("/work/sample", f.message)  # no absolute paths: results must not depend on the checkout location
        self.assertIn("line 4, column 23", f.message)

    def test_rule_index_takes_precedence_over_report(self):
        findings = pmd.convert_sarif(self.doc, "baseline", Path("/work/sample"), {"CollapsibleIfStatements": "errorprone"})
        self.assertEqual({f.category for f in findings if f.rule == "CollapsibleIfStatements"}, {"bug-risk"})


class MappingTest(unittest.TestCase):
    def test_severity_of(self):
        self.assertEqual([pmd.severity_of(p) for p in (1, 2, 3, 4, 5)], ["error", "error", "warning", "note", "note"])

    def test_category_of(self):
        cases = {
            ("CyclomaticComplexity", "design"): "complexity",
            ("CognitiveComplexity", "design"): "complexity",
            ("GodClass", "design"): "complexity",
            ("TooManyMethods", "design"): "complexity",
            ("ExcessiveParameterList", "design"): "complexity",
            ("UnusedLocalVariable", "bestpractices"): "unused",
            ("PreserveStackTrace", "bestpractices"): "bug-risk",
            ("LooseCoupling", "bestpractices"): "design",
            ("CloseResource", "errorprone"): "bug-risk",
            ("DoubleCheckedLocking", "multithreading"): "bug-risk",
            ("StringInstantiation", "performance"): "performance",
            ("HardCodedCryptoKey", "security"): "security",
            ("CommentRequired", "documentation"): "documentation",
            ("ShortVariable", "codestyle"): "style",
            ("SomeCustomXPathRule", ""): "other",
        }
        for (rule, category), expected in cases.items():
            self.assertEqual(pmd.category_of(rule, category), expected, rule)


class _Ctx:
    def __init__(self, files):
        self.files = files


class SelectFilesTest(unittest.TestCase):
    def test_only_java(self):
        files = [SourceFile("a/A.java", "java", False), SourceFile("b.ts", "typescript", False)]
        self.assertEqual([f.path for f in pmd.PmdBackend().select_files(_Ctx(files))], ["a/A.java"])


class RepoConfigTest(unittest.TestCase):
    """Detection of a repository's PMD configuration (no tool needed)."""

    def test_gradle_plugin(self):
        config = pmd.find_repo_config(FIXTURES / "repo-gradle")
        self.assertEqual([p.name for p in config.rulesets], ["ruleset.xml"])
        self.assertEqual(config.source_sets, {"main"})  # pmdTest.enabled = false

    def test_generic_location_with_codacy_excludes(self):
        config = pmd.find_repo_config(FIXTURES / "repo-generic")
        self.assertEqual([p.name for p in config.rulesets], ["pmd-rules.xml"])
        self.assertEqual(config.exclude, ["src/test/**", "**/generated_*.java"])
        self.assertIsNone(config.source_sets)

    def test_no_configuration(self):
        self.assertIsNone(pmd.find_repo_config(FIXTURES / "sample"))

    def test_prepare_ruleset_adapts_pmd6_rulesets(self):
        available = {("bestpractices", "UnusedPrivateField"), ("bestpractices", "SystemPrintln"),
                     ("codestyle", "ShortVariable"), ("codestyle", "LinguisticNaming")}
        dest = Path(tempfile.mkdtemp()) / "ruleset.xml"
        kept, changes = pmd.prepare_ruleset(FIXTURES / "repo-gradle" / "config" / "pmd" / "ruleset.xml", dest, available)
        self.assertEqual(kept, 4)
        self.assertIn("EmptyIfStmt", changes)
        self.assertIn("<exclude-pattern> in ShortVariable", changes)
        text = dest.read_text(encoding="utf-8")
        self.assertNotIn("EmptyIfStmt", text)
        self.assertNotIn("category/jsp", text)
        self.assertNotIn("category/plsql", text)
        self.assertIn("java.lang.Override,org.junit.jupiter.api.Test", text)

    def test_custom_rule_class_skips(self):
        with self.assertRaises(SkipRun) as ctx:
            pmd.prepare_ruleset(FIXTURES / "repo-custom" / "config" / "pmd" / "ruleset.xml",
                                Path(tempfile.mkdtemp()) / "r.xml", set())
        self.assertIn("com.example.pmd.CompanyRule", str(ctx.exception))

    def test_helpers(self):
        self.assertTrue(pmd.glob_to_regex("src/test/**").match("src/test/java/A.java"))
        self.assertTrue(pmd.glob_to_regex("**/generated_*.java").match("generated_A.java"))
        self.assertTrue(pmd.glob_to_regex("**/generated_*.java").match("a/b/generated_A.java"))
        self.assertFalse(pmd.glob_to_regex("src/*.java").match("src/a/B.java"))
        self.assertEqual(pmd.source_set_of("src/main/java/A.java"), "main")
        self.assertEqual(pmd.source_set_of("module/src/integrationTest/java/A.java"), "integrationtest")
        self.assertIsNone(pmd.source_set_of("src/main/resources/templates/java/A.java"))


def _tools_wanted() -> bool:
    return bool(shutil.which("java")) and not os.environ.get("LINTAGG_SKIP_TOOL_TESTS")


@unittest.skipUnless(_tools_wanted(), "java not on PATH (or LINTAGG_SKIP_TOOL_TESTS set)")
class RealPmdTest(unittest.TestCase):
    """Runs the pinned PMD; skipped when it cannot be downloaded."""

    @classmethod
    def setUpClass(cls):
        try:
            pmd.install(toolcache.cache_root())
        except (toolcache.ToolError, OSError) as exc:
            raise unittest.SkipTest("PMD %s not available: %s" % (pmd.PMD_VERSION, exc))

    def test_baseline_on_fixture(self):
        result, _ = scan(copy_fixture("sample"), [pmd.PmdBackend()], log=quiet)
        (run,) = result.runs
        self.assertEqual((run.status, run.tool_version, run.files_analyzed), ("ok", pmd.PMD_VERSION, 2))
        rules = {f.rule for f in result.findings}
        self.assertTrue({"UnusedPrivateField", "UseEqualsToCompareStrings", "SystemPrintln", "CollapsibleIfStatements",
                         "parse-error"} <= rules, rules)
        self.assertEqual(run.finding_count, len(result.findings))

    def test_repo_configuration(self):
        result, _ = scan(copy_fixture("repo-gradle"), [pmd.PmdBackend()], rulesets=("repo",), log=quiet)
        (run,) = result.runs
        self.assertEqual(run.status, "ok", run.reason)
        self.assertEqual({(f.rule, f.path, f.ruleset) for f in result.findings},
                         {("UnusedPrivateField", "src/main/java/com/example/App.java", "repo")})

    def test_repo_configuration_missing(self):
        result, _ = scan(copy_fixture("sample"), [pmd.PmdBackend()], rulesets=("repo",), log=quiet)
        self.assertEqual(result.runs[0].status, "skipped")
        self.assertIn("no PMD ruleset", result.runs[0].reason)

    def test_repo_configuration_not_usable(self):
        result, _ = scan(copy_fixture("repo-custom"), [pmd.PmdBackend()], rulesets=("repo",), log=quiet)
        self.assertEqual(result.runs[0].status, "skipped")
        self.assertIn("custom rule class", result.runs[0].reason)


if __name__ == "__main__":
    unittest.main()
