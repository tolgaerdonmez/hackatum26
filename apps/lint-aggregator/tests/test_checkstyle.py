import json
import os
import shutil
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

from lintagg import toolcache
from lintagg.backends import checkstyle
from lintagg.files import SourceFile
from lintagg.runner import scan

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "java"
RECORDED = FIXTURES / "recorded" / "checkstyle-sample.sarif"


def quiet(_):
    pass


def copy_fixture(name: str) -> Path:
    """Copy a fixture to a fresh directory outside any git checkout (discovery then walks the files)."""
    dest = Path(tempfile.mkdtemp(prefix="lintagg-java-")) / name
    shutil.copytree(str(FIXTURES / name), str(dest))
    return dest


def java_files(root: Path):
    return sorted(
        (SourceFile(p.relative_to(root).as_posix(), "java", False) for p in root.rglob("*.java")), key=lambda f: f.path)


class ConvertSarifTest(unittest.TestCase):
    """Parsing of a SARIF report Checkstyle 14.4.0 wrote for the ``sample`` fixture (always runs)."""

    def setUp(self):
        self.doc = json.loads(RECORDED.read_text(encoding="utf-8"))
        self.findings = checkstyle.convert_sarif(self.doc, "baseline", Path("/work/sample"))
        self.by_rule = {}
        for f in self.findings:
            self.by_rule.setdefault(f.rule, []).append(f)

    def test_every_result_is_converted(self):
        self.assertEqual(len(self.findings), len(self.doc["runs"][0]["results"]))
        self.assertEqual(sorted(self.by_rule), [
            "AvoidStarImport#noStars", "EmptyCatchBlock", "EqualsHashCode", "FileLength", "MissingSwitchDefault",
            "NestedIfDepth", "UnusedImports", "parse-error"])
        for f in self.findings:
            self.assertEqual((f.backend, f.ruleset), ("checkstyle", "baseline"))
            self.assertTrue(f.path.startswith("src/main/java/com/example/"), f.path)

    def test_severities(self):
        self.assertEqual(self.by_rule["EmptyCatchBlock"][0].severity, "error")
        self.assertEqual(self.by_rule["UnusedImports"][0].severity, "warning")
        self.assertEqual(self.by_rule["FileLength"][0].severity, "note")  # severity "info" in the config

    def test_categories(self):
        expected = {
            "FileLength": "complexity", "NestedIfDepth": "complexity", "UnusedImports": "unused",
            "AvoidStarImport#noStars": "style", "EmptyCatchBlock": "bug-risk", "EqualsHashCode": "bug-risk",
            "MissingSwitchDefault": "bug-risk", "parse-error": "other",
        }
        self.assertEqual({rule: fs[0].category for rule, fs in self.by_rule.items()}, expected)

    def test_location_and_url(self):
        f = self.by_rule["UnusedImports"][0]
        self.assertEqual((f.path, f.start_line, f.start_col), ("src/main/java/com/example/Sample.java", 4, 8))
        self.assertEqual(f.message, "Unused import - java.io.File.")
        self.assertEqual(f.rule_url, "https://checkstyle.org/checks/imports/unusedimports.html")

    def test_parse_error(self):
        (f,) = self.by_rule["parse-error"]
        self.assertEqual((f.path, f.severity, f.category, f.rule_url), ("src/main/java/com/example/Broken.java", "warning", "other", ""))
        self.assertNotIn("/work/sample", f.message)


class MappingTest(unittest.TestCase):
    def test_check_name(self):
        self.assertEqual(checkstyle.check_name("com.puppycrawl.tools.checkstyle.checks.sizes.MethodLengthCheck"),
                         ("MethodLength", "", "sizes"))
        self.assertEqual(checkstyle.check_name("com.puppycrawl.tools.checkstyle.checks.UpperEllCheck"),
                         ("UpperEll", "", "misc"))
        self.assertEqual(checkstyle.check_name("com.puppycrawl.tools.checkstyle.checks.regexp.RegexpSinglelineJavaCheck#x"),
                         ("RegexpSinglelineJava", "x", "regexp"))
        self.assertEqual(checkstyle.check_name("com.example.CompanyCheck"), ("Company", "", ""))

    def test_category_of(self):
        cases = {
            "CyclomaticComplexity": "complexity", "NPathComplexity": "complexity", "ClassFanOutComplexity": "complexity",
            "ParameterNumber": "complexity", "UnusedImports": "unused", "JavadocMethod": "documentation",
            "MissingJavadocMethod": "documentation", "EqualsHashCode": "bug-risk", "MagicNumber": "design",
            "NeedBraces": "style", "WhitespaceAround": "style", "RegexpSinglelineJava": "other",
        }
        for name, expected in cases.items():
            self.assertEqual(checkstyle.category_of(name), expected, name)

    def test_batches_are_contiguous_and_bounded(self):
        files = [SourceFile("F%04d.java" % i, "java", False) for i in range(1001)]
        parts = checkstyle.batches(files, 4)
        self.assertEqual(len(parts), 4)
        self.assertEqual([f for part in parts for f in part], files)
        self.assertEqual(len(checkstyle.batches(files[:150], 4)), 1)
        self.assertEqual(checkstyle.batches([], 4), [])

    def test_baseline_has_no_formatting_checks(self):
        names = {m.get("name") for m in ET.parse(str(checkstyle.BASELINE)).getroot().iter("module")}
        for unwanted in ("Indentation", "WhitespaceAround", "LineLength", "JavadocMethod", "MemberName", "MagicNumber"):
            self.assertNotIn(unwanted, names)
        for wanted in ("CyclomaticComplexity", "NPathComplexity", "MethodLength", "ParameterNumber", "UnusedImports"):
            self.assertIn(wanted, names)


class RepoConfigTest(unittest.TestCase):
    """Detection of a repository's Checkstyle configuration (no tool needed)."""

    def test_gradle_source_sets(self):
        root = FIXTURES / "repo-gradle"
        groups, source = checkstyle.find_repo_config(root, java_files(root))
        self.assertIn("Gradle", source)
        mapping = {g.config.name: [f.path for f in g.files] for g in groups}
        self.assertEqual(mapping, {
            "checkstyle.xml": ["src/main/java/com/example/App.java"],
            "checkstyle-test.xml": ["src/test/java/com/example/AppTest.java"],
        })  # src/main/resources is not a source set, so the template is not checked
        props = groups[0].properties
        self.assertEqual(props["config_loc"], str(root / "config" / "checkstyle"))
        self.assertEqual(props["checkstyle.suppressions.file"], str(root / "config" / "checkstyle" / "suppressions.xml"))

    def test_generic_location_with_codacy_excludes(self):
        root = FIXTURES / "repo-generic"
        groups, source = checkstyle.find_repo_config(root, java_files(root))
        self.assertEqual(source, "checkstyle.xml")
        self.assertEqual([f.path for f in groups[0].files],
                         ["src/main/java/com/example/Main.java", "src/main/java/com/example/generated_Main.java"])

    def test_no_configuration(self):
        root = FIXTURES / "sample"
        self.assertIsNone(checkstyle.find_repo_config(root, java_files(root)))

    def test_prepare_config(self):
        dest = Path(tempfile.mkdtemp()) / "c.xml"
        checkstyle.prepare_config(FIXTURES / "repo-gradle" / "config" / "checkstyle" / "checkstyle.xml", dest)
        text = dest.read_text(encoding="utf-8")
        self.assertIn("<!DOCTYPE module", text)
        self.assertNotIn("cacheFile", text)  # Checkstyle must never write into the target
        self.assertIn('name="skipFileOnJavaParseException" value="true"', text)
        self.assertIn("${config_loc}/suppressions.xml", text)


def _tools_wanted() -> bool:
    return bool(shutil.which("java")) and not os.environ.get("LINTAGG_SKIP_TOOL_TESTS")


@unittest.skipUnless(_tools_wanted(), "java not on PATH (or LINTAGG_SKIP_TOOL_TESTS set)")
class RealCheckstyleTest(unittest.TestCase):
    """Runs the pinned Checkstyle; skipped when it cannot be downloaded."""

    @classmethod
    def setUpClass(cls):
        try:
            checkstyle.install(toolcache.cache_root())
        except (toolcache.ToolError, OSError) as exc:
            raise unittest.SkipTest("Checkstyle %s not available: %s" % (checkstyle.CHECKSTYLE_VERSION, exc))

    def test_baseline_on_fixture(self):
        result, _ = scan(copy_fixture("sample"), [checkstyle.CheckstyleBackend()], log=quiet)
        (run,) = result.runs
        self.assertEqual((run.status, run.tool_version, run.files_analyzed), ("ok", checkstyle.CHECKSTYLE_VERSION, 2))
        rules = {f.rule for f in result.findings}
        self.assertTrue({"UnusedImports", "AvoidStarImport", "NestedIfDepth", "MissingSwitchDefault", "EmptyCatchBlock",
                         "EqualsHashCode", "parse-error"} <= rules, rules)

    def test_batches_give_the_same_result(self):
        root = copy_fixture("sample")
        for i in range(3):
            shutil.copy(str(root / "src/main/java/com/example/Sample.java"),
                        str(root / ("src/main/java/com/example/Copy%d.java" % i)))
        one, _ = scan(root, [checkstyle.CheckstyleBackend()], jobs=1, log=quiet)
        old = checkstyle.MIN_BATCH
        checkstyle.MIN_BATCH = 1
        try:
            many, _ = scan(root, [checkstyle.CheckstyleBackend()], jobs=8, log=quiet)
        finally:
            checkstyle.MIN_BATCH = old
        self.assertEqual(one.dumps(), many.dumps())

    def test_repo_configuration(self):
        result, _ = scan(copy_fixture("repo-gradle"), [checkstyle.CheckstyleBackend()], rulesets=("repo",), log=quiet)
        (run,) = result.runs
        self.assertEqual(run.status, "ok", run.reason)
        found = {(f.rule, f.path, f.severity) for f in result.findings}
        self.assertEqual(found, {
            ("RegexpSinglelineJava#noRequireNonNull", "src/main/java/com/example/App.java", "error"),
            ("NeedBraces", "src/main/java/com/example/App.java", "error"),
            ("RegexpSinglelineJava", "src/test/java/com/example/AppTest.java", "warning"),
        })  # MagicNumber is suppressed through ${config_loc}/suppressions.xml

    def test_repo_configuration_missing(self):
        result, _ = scan(copy_fixture("sample"), [checkstyle.CheckstyleBackend()], rulesets=("repo",), log=quiet)
        self.assertEqual(result.runs[0].status, "skipped")
        self.assertIn("no Checkstyle configuration", result.runs[0].reason)

    def test_repo_configuration_not_usable(self):
        result, _ = scan(copy_fixture("repo-custom"), [checkstyle.CheckstyleBackend()], rulesets=("repo",), log=quiet)
        self.assertEqual(result.runs[0].status, "skipped")
        self.assertIn("com.example.checks.CompanyHeaderCheck", result.runs[0].reason)


if __name__ == "__main__":
    unittest.main()
