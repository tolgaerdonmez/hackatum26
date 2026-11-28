import json
import unittest

from lintagg import ignore
from lintagg.detect import detect, generated_header, minified, render
from lintagg.files import discover, discover_with_ignored, is_excluded
from lintagg.model import ScanResult
from lintagg.runner import scan

from .helpers import FakeBackend, make_repo

CASES = json.loads((ignore.IGNORE_DIR / "glob-cases.json").read_text(encoding="utf-8"))

SPEC = """\
# comment
version: 1
repo: demo
ignore:
  - category: generated
    reason: "OpenAPI client: generated"
    globs:
      - src/openapi/**
  - category: docs
    reason: Documents  # trailing comment
    evidence: names
    globs: ["**/*.md", docs/]
keep:
  - reason: Hand-written despite the folder
    globs:
      - src/openapi/custom.ts
"""


def quiet(_):
    pass


class GlobTest(unittest.TestCase):
    def test_shared_cases(self):
        for case in CASES["matches"]:
            regex = ignore.compile_glob(case["glob"])
            for path in case["yes"]:
                self.assertTrue(regex.match(path), "%s should match %s" % (case["glob"], path))
            for path in case["no"]:
                self.assertFalse(regex.match(path), "%s should not match %s" % (case["glob"], path))

    def test_shared_invalid(self):
        for glob in CASES["invalid"]:
            with self.assertRaises(ignore.IgnoreError, msg=repr(glob)):
                ignore.compile_glob(glob)


class YamlSubsetTest(unittest.TestCase):
    def test_parses_the_format(self):
        raw = ignore.parse_yaml(SPEC)
        self.assertEqual(raw["repo"], "demo")
        self.assertEqual(raw["ignore"][0], {"category": "generated", "reason": "OpenAPI client: generated", "globs": ["src/openapi/**"]})
        self.assertEqual(raw["ignore"][1]["globs"], ["**/*.md", "docs/"])
        self.assertEqual(raw["ignore"][1]["reason"], "Documents")
        self.assertEqual(raw["keep"][0]["globs"], ["src/openapi/custom.ts"])

    def test_scalars(self):
        self.assertEqual(ignore.parse_yaml("a: 'it''s'\nb: \"q\\\"x\"\nc: 3\nd: true\ne: ~\nf: []\n"),
                         {"a": "it's", "b": 'q"x', "c": 3, "d": True, "e": None, "f": []})

    def test_rejects_what_yaml_reads_differently(self):
        for text in ("globs:\n  - *.md\n", "a: {x: 1}\n", "a: b: c\n", "a:\n\t- x\n", "a: 1\na: 2\n", "a:\n  b: 1\n    c: 2\n",
                     "a: 'open\n"):
            with self.assertRaises(ignore.IgnoreError, msg=repr(text)):
                ignore.parse_yaml(text)

    def test_every_checked_in_ignore_file_is_valid(self):
        files = sorted(ignore.IGNORE_DIR.glob("*.yml"))
        self.assertTrue(files)
        for path in files:
            spec = ignore.load(path)
            self.assertEqual(spec.repo, path.stem)
            self.assertTrue(spec.entries)


class SpecTest(unittest.TestCase):
    def spec(self, text=SPEC):
        return ignore.validate(ignore.parse_yaml(text), "demo.yml")

    def test_first_entry_wins_and_keep_overrides(self):
        spec = self.spec()
        self.assertEqual(spec.match("src/openapi/api.ts").category, "generated")
        self.assertEqual(spec.match("src/openapi/README.md").category, "generated")
        self.assertEqual(spec.match("docs/x/y.ts").category, "docs")
        self.assertIsNone(spec.match("src/openapi/custom.ts"))
        self.assertIsNone(spec.match("src/app.ts"))
        kept, ignored = spec.partition(["src/app.ts", "docs/a.ts", "src/openapi/x.ts"])
        self.assertEqual(kept, ["src/app.ts"])
        self.assertEqual(ignored, {"docs/a.ts": "docs", "src/openapi/x.ts": "generated"})

    def test_validation_errors(self):
        bad = [
            SPEC.replace("version: 1", "version: 2"),
            SPEC.replace("category: docs", "category: documentation"),
            SPEC.replace('    reason: "OpenAPI client: generated"\n', ""),
            SPEC.replace("    evidence: names\n", "    note: names\n"),
            SPEC.replace("      - src/openapi/**", "      - src/openapi/[ab]"),
            SPEC.replace("repo: demo", "repo: demo\nextra: 1"),
        ]
        for text in bad:
            with self.assertRaises(ignore.IgnoreError):
                self.spec(text)

    def test_agent_section(self):
        text = SPEC + 'agent:\n  reason: Agents read production code only.\n  exclude:\n    - src/content/**\n  rule_sources: ["test/arch/**"]\n'
        agent = self.spec(text).agent
        self.assertEqual(agent, {"reason": "Agents read production code only.", "tests": "exclude", "exclude": ["src/content/**"], "rule_sources": ["test/arch/**"]})
        self.assertIsNone(self.spec().agent)
        for bad in ["  tests: maybe\n", "  extra: 1\n", "  tests: include\n  keep: [x]\n"]:
            with self.assertRaises(ignore.IgnoreError):
                self.spec(text + bad)
        with self.assertRaises(ignore.IgnoreError):
            self.spec(SPEC + "agent:\n  tests: exclude\n")
        with self.assertRaises(ignore.IgnoreError):
            self.spec(SPEC + 'agent:\n  reason: r\n  exclude: ["src/[ab]"]\n')

    def test_summary(self):
        spec = self.spec()
        summary = ignore.summarise(spec, {"docs/a.ts": "docs", "src/openapi/x.ts": "generated", "src/openapi/y.ts": "generated"})
        self.assertEqual(summary["files"], 3)
        self.assertEqual([(c["category"], c["files"]) for c in summary["categories"]], [("generated", 2), ("docs", 1)])
        self.assertEqual(summary["categories"][1]["reasons"], ["Documents"])


class DiscoveryTest(unittest.TestCase):
    def test_tracked_build_package_is_source(self):
        # Artemis has a Java package named `build`; tracked files are source, whatever their directory is called.
        root = make_repo({"src/domain/build/BuildPlan.java": "class BuildPlan {}\n", "node_modules/x/i.js": ""}, git=True)
        self.assertEqual([f.path for f in discover(root)], ["src/domain/build/BuildPlan.java"])
        self.assertFalse(is_excluded("src/domain/build/BuildPlan.java"))
        self.assertTrue(is_excluded("build/classes/A.java", tracked=False))

    def test_untracked_build_output_still_skipped(self):
        root = make_repo({"src/A.java": "", "build/out/Gen.java": "", "target/B.java": ""})
        self.assertEqual([f.path for f in discover(root)], ["src/A.java"])

    def test_ignore_file_leaves_files_out(self):
        root = make_repo({"src/app.ts": "", "src/openapi/api.ts": "", "src/openapi/custom.ts": "", "docs/site.ts": ""}, git=True)
        spec = ignore.validate(ignore.parse_yaml(SPEC), "demo.yml")
        files, ignored = discover_with_ignored(root, (), spec)
        self.assertEqual([f.path for f in files], ["src/app.ts", "src/openapi/custom.ts"])
        self.assertEqual(ignored, {"docs/site.ts": "docs", "src/openapi/api.ts": "generated"})

    def test_scan_drops_findings_on_ignored_files(self):
        root = make_repo({"src/app.ts": "// FIXME\n", "docs/site.ts": "// FIXME\n"}, git=True)
        spec = ignore.validate(ignore.parse_yaml(SPEC), "demo.yml")
        result, _ = scan(root, [FakeBackend("tslint", ("typescript",), "FIXME")], log=quiet, ignore=spec)
        self.assertEqual([f.path for f in result.findings], ["src/app.ts"])
        self.assertEqual(result.source_files, {"typescript": 1})
        self.assertEqual(result.ignored["files"], 1)
        again = ScanResult.loads(result.dumps())
        self.assertEqual(again.ignored, result.ignored)
        self.assertEqual(again.dumps(), result.dumps())
        plain, _ = scan(root, [FakeBackend("tslint", ("typescript",), "FIXME")], log=quiet)
        self.assertEqual(len(plain.findings), 2)
        self.assertNotIn('"ignored"', plain.dumps())


class DetectTest(unittest.TestCase):
    def test_generated_header(self):
        self.assertTrue(generated_header(["/**", " * NOTE: This file is auto-generated. Do not edit manually.", " */"]))
        self.assertTrue(generated_header(["// Generated by tools/gen.mjs."]))
        self.assertFalse(generated_header(["@GeneratedValue(strategy = IDENTITY)"]))
        self.assertFalse(generated_header([" * Test case has been generated by the structure oracle"]))
        self.assertFalse(generated_header(["type: 'autogenerated',"]))

    def test_one_long_table_does_not_make_a_file_minified(self):
        self.assertTrue(minified(60000, 3, 59000))  # a banner and one huge line
        self.assertTrue(minified(30000, 100, 400))  # long lines throughout
        self.assertFalse(minified(223838, 5287, 40000))  # hand-written code with one long table
        self.assertFalse(minified(100, 1, 100))

    def test_code_in_a_translations_directory_is_kept(self):
        files = {"editor/translations/parser.cpp": "int x;\n"}
        files.update({"editor/translations/%s.po" % language: "msgid \"\"\n" for language in ("de", "es", "fr")})
        root = make_repo(files, git=True)
        spec = ignore.validate(ignore.parse_yaml(render(detect(root), "demo", "0" * 40)), "demo.yml")
        self.assertIsNone(spec.match("editor/translations/parser.cpp"))
        self.assertEqual(spec.match("editor/translations/de.po").category, "i18n")

    def test_proposals(self):
        root = make_repo({
            "src/main/java/app/demo/DemoService.java": "class DemoService {}\n",
            "src/main/java/app/core/App.java": "class App {}\n",
            "src/main/webapp/app/openapi/.openapi-generator-ignore": "",
            "src/main/webapp/app/openapi/api/a.ts": "export const a = 1;\n",
            "src/main/webapp/i18n/de/a.json": "{}", "src/main/webapp/i18n/en/a.json": "{}",
            "lib/i18n/translate.ts": "export {};\n", "lib/i18n/index.ts": "export {};\n",
            "src/main/resources/templates/java/Main.java": "", "src/main/resources/templates/python/main.py": "",
            "src/main/resources/templates/c/main.c": "", "src/main/resources/templates/go/main.go": "",
            "web/gen/out.js": "// Code generated by protoc. DO NOT EDIT.\nexport {};\n",
            "docs/index.md": "# x\n", "README.md": "# x\n",
            "static/lib.min.js": "x",
            ".github/workflows/ci.yml": "on: push\n",
            "src/main/resources/config/liquibase/changelog/1.xml": "<x/>",
            "apps/api/drizzle/0000_init.sql": "create table a();\n", "apps/api/drizzle/meta/_journal.json": "{}",
            "apps/api/src/db/drizzle/client.ts": "export {};\n",
        }, git=True)
        det = detect(root)
        globs = {}
        for pr in det.proposals:
            globs.setdefault(pr.category, []).extend(pr.globs)
        flat = {g for gs in globs.values() for g in gs}
        self.assertIn("src/main/webapp/app/openapi/**", globs["generated"])
        self.assertIn("web/gen/out.js", globs["generated"])  # by its header
        self.assertIn("src/main/resources/templates/**", globs["templates"])
        self.assertIn("src/main/webapp/i18n/**", globs["i18n"])
        self.assertNotIn("lib/i18n/**", flat)  # code, not translations
        self.assertNotIn("src/main/java/app/demo/**", flat)  # a Java package named demo is product code
        self.assertIn("src/main/resources/config/liquibase/**", globs["migrations"])
        self.assertIn("apps/api/drizzle/**", globs["migrations"])  # drizzle-kit's migration folder
        self.assertNotIn("apps/api/src/db/drizzle/**", flat)  # a code folder named drizzle stays
        self.assertIn("**/*.min.js", globs["minified"])
        self.assertIn(".github/**", globs["ci-ops"])
        text = render(det, "demo", "0" * 40)
        spec = ignore.validate(ignore.parse_yaml(text), "demo.yml")
        self.assertEqual(spec.match("src/main/webapp/app/openapi/api/a.ts").category, "generated")
        self.assertIsNone(spec.match("src/main/java/app/demo/DemoService.java"))
        self.assertEqual(render(detect(root), "demo", "0" * 40), text)  # deterministic


if __name__ == "__main__":
    unittest.main()
