import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from lintagg import toolcache
from lintagg.backends import eslint as eslint_mod
from lintagg.backends.base import ScanContext, SkipRun
from lintagg.backends.eslint import EslintBackend, batches, category_of, parse_output
from lintagg.files import discover
from lintagg.model import CATEGORIES
from lintagg.runner import scan

from .helpers import make_repo

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "eslint"
PROJECT = FIXTURES / "project"


def quiet(_):
    pass


def load_recorded(root: Path) -> dict:
    text = (FIXTURES / "output-baseline.json").read_text(encoding="utf-8")
    return json.loads(text.replace("<ROOT>", str(root)))


def context(root: Path, cache: Path, jobs: int = 2) -> ScanContext:
    work = Path(tempfile.mkdtemp(prefix="lintagg-eslint-work-"))
    return ScanContext(root=root, files=discover(root), cache=cache, work=work, jobs=jobs, timeout=600, log=quiet)


def copy_project() -> Path:
    root = Path(tempfile.mkdtemp(prefix="lintagg-eslint-target-")) / "project"
    shutil.copytree(str(PROJECT), str(root))
    return root


class ParseOutputTest(unittest.TestCase):
    def setUp(self):
        self.root = Path("/repo/root")
        self.findings = parse_output(load_recorded(self.root), self.root, "baseline")

    def test_mapping(self):
        got = sorted((f.path, f.start_line, f.rule, f.severity, f.category) for f in self.findings)
        self.assertEqual(got, [
            ("src/app.ts", 1, "@typescript-eslint/no-unused-vars", "error", "unused"),
            ("src/app.ts", 3, "@typescript-eslint/no-explicit-any", "warning", "design"),
            ("src/app.ts", 3, "max-params", "warning", "complexity"),
            ("src/app.ts", 4, "eqeqeq", "error", "bug-risk"),
            ("src/app.ts", 5, "no-console", "warning", "design"),
            ("src/broken.ts", 1, "parse-error", "error", "other"),
            ("src/legacy.js", 2, "no-unassigned-vars", "error", "unused"),
            ("src/legacy.js", 3, "eqeqeq", "error", "bug-risk"),
            ("src/legacy.js", 3, "no-empty", "error", "unused"),
        ])

    def test_fields(self):
        by_rule = {f.rule: f for f in self.findings if f.path != "src/legacy.js"}
        eq = by_rule["eqeqeq"]
        self.assertEqual((eq.backend, eq.ruleset, eq.start_col, eq.end_line), ("eslint", "baseline", 9, 4))
        self.assertEqual(eq.rule_url, "https://eslint.org/docs/latest/rules/eqeqeq")
        self.assertEqual(by_rule["@typescript-eslint/no-unused-vars"].rule_url,
                         "https://typescript-eslint.io/rules/no-unused-vars")
        self.assertEqual(by_rule["parse-error"].rule_url, "")
        self.assertIn("Parsing error", by_rule["parse-error"].message)

    def test_dropped_messages(self):
        rules = {f.rule for f in self.findings}
        self.assertNotIn("@angular-eslint/no-input-rename", rules)  # unknown rule in an inline comment
        paths = {f.path for f in self.findings}
        self.assertNotIn("dist/bundle.js", paths)  # "File ignored" notice
        self.assertFalse(any(p.startswith("..") or p.startswith("/") for p in paths))  # outside the root

    def test_unknown_rule_from_loaded_plugin_is_kept(self):
        doc = {"results": [{"filePath": "/r/a.ts", "messages": [
            {"ruleId": "local/custom", "severity": 1, "message": "custom finding", "line": 2, "column": 1}]}],
            "metadata": {"rulesMeta": {}}}
        (finding,) = parse_output(doc, Path("/r"), "repo")
        self.assertEqual((finding.rule, finding.severity, finding.category, finding.ruleset),
                         ("local/custom", "warning", "other", "repo"))

    def test_plain_json_formatter_and_relative_paths(self):
        doc = [{"filePath": "src/x.js", "messages": [{"ruleId": "no-undef", "severity": 2, "message": "m", "line": 1}]}]
        (finding,) = parse_output(doc, Path("/r"), "baseline")
        self.assertEqual((finding.path, finding.rule_url, finding.category), ("src/x.js", "", "bug-risk"))

    def test_categories_are_valid(self):
        for rule in list(eslint_mod.CATEGORY_BY_RULE) + ["unknown/rule"]:
            self.assertIn(category_of(rule), CATEGORIES)
        self.assertEqual(category_of("unknown/rule"), "other")


class BatchTest(unittest.TestCase):
    def test_batches_keep_order_and_limit(self):
        paths = ["dir/file%04d.ts" % i for i in range(5000)]
        parts = batches(paths, max_chars=1000)
        self.assertEqual([p for part in parts for p in part], paths)
        self.assertTrue(all(sum(len(p) + 1 for p in part) <= 1000 for part in parts))
        self.assertEqual(batches([], 1000), [])

    def test_leading_dash_is_not_an_option(self):
        self.assertEqual(eslint_mod._arg("-odd.ts"), "./-odd.ts")
        self.assertEqual(eslint_mod._arg("src/a.ts"), "src/a.ts")


class ToolchainNameTest(unittest.TestCase):
    def test_name_follows_lockfile(self):
        tmp = Path(tempfile.mkdtemp(prefix="lintagg-eslint-ruleset-"))
        for name in ("package.json", "package-lock.json"):
            shutil.copyfile(str(eslint_mod.RULESET_DIR / name), str(tmp / name))
        with mock.patch.object(eslint_mod, "RULESET_DIR", tmp):
            before = eslint_mod.toolchain_name()
            self.assertTrue(before.startswith("eslint-%s-" % eslint_mod.pinned_version()))
            with open(str(tmp / "package-lock.json"), "a") as fh:
                fh.write("\n")
            self.assertNotEqual(eslint_mod.toolchain_name(), before)


class RepoSkipTest(unittest.TestCase):
    """The repo ruleset never installs anything, so these run without npm."""

    def test_no_config(self):
        root = make_repo({"src/a.ts": "export const a = 1;\n"})
        with self.assertRaises(SkipRun) as cm:
            EslintBackend().run(context(root, root / "unused-cache"), "repo", discover(root))
        self.assertIn("no ESLint flat config", str(cm.exception))

    def test_config_without_dependencies(self):
        root = make_repo({"eslint.config.mjs": "export default [];\n", "src/a.ts": "export const a = 1;\n"})
        with self.assertRaises(SkipRun) as cm:
            EslintBackend().run(context(root, root / "unused-cache"), "repo", discover(root))
        self.assertIn("not installed", str(cm.exception))
        self.assertEqual(sorted(os.listdir(str(root))), ["eslint.config.mjs", "src"])

    def test_scan_records_skip(self):
        root = make_repo({"eslint.config.mjs": "export default [];\n", "src/a.ts": "export const a = 1;\n"})
        result, _ = scan(root, [EslintBackend()], rulesets=("repo",), log=quiet)
        self.assertEqual((result.runs[0].status, result.runs[0].ruleset), ("skipped", "repo"))


def _toolchain():
    """Installed toolchain directory, or None when npm is missing or the install fails."""
    if not shutil.which("npm") or not shutil.which("node"):
        return None
    try:
        return eslint_mod.install_toolchain(toolcache.cache_root())
    except Exception:
        return None


TOOLCHAIN = _toolchain()


@unittest.skipUnless(TOOLCHAIN, "npm unavailable or ESLint toolchain could not be installed")
class RealEslintTest(unittest.TestCase):
    def test_baseline_on_fixture(self):
        root = copy_project()
        before = sorted(str(p.relative_to(root)) for p in root.rglob("*"))
        result, _ = scan(root, [EslintBackend()], log=quiet)
        run = result.runs[0]
        self.assertEqual((run.status, run.tool_version, run.files_analyzed), ("ok", eslint_mod.pinned_version(), 5))
        got = sorted((f.path, f.start_line, f.rule) for f in result.findings)
        self.assertEqual(got, [
            ("src/app.ts", 1, "@typescript-eslint/no-unused-vars"),
            ("src/app.ts", 3, "@typescript-eslint/no-explicit-any"),
            ("src/app.ts", 3, "max-params"),
            ("src/app.ts", 4, "eqeqeq"),
            ("src/app.ts", 5, "no-console"),
            ("src/broken.ts", 1, "parse-error"),
            ("src/legacy.js", 2, "no-unassigned-vars"),
            ("src/legacy.js", 3, "eqeqeq"),
            ("src/legacy.js", 3, "no-empty"),
        ])
        self.assertEqual(run.finding_count, 9)
        # The target is untouched (no cache files, no config copies).
        self.assertEqual(sorted(str(p.relative_to(root)) for p in root.rglob("*")), before)
        again, _ = scan(root, [EslintBackend()], log=quiet)
        self.assertEqual(again.dumps(), result.dumps())

    def test_many_batches_with_threads(self):
        files = {"src/f%03d.ts" % i: "export const v%d = 1 == 1;\n" % i for i in range(120)}
        root = make_repo(files)
        with mock.patch.object(eslint_mod, "BATCH_CHARS", 200):
            ctx = context(root, toolcache.cache_root(), jobs=4)
            out = EslintBackend().run(ctx, "baseline", discover(root))
        self.assertEqual(sorted(f.path for f in out.findings), sorted(files))
        self.assertEqual({f.rule for f in out.findings}, {"eqeqeq"})

    def test_every_baseline_rule_has_a_category(self):
        root = copy_project()
        ctx = context(root, toolcache.cache_root())
        shutil.copyfile(str(eslint_mod.RULESET_DIR / eslint_mod.BASELINE_CONFIG), str(ctx.work / "c.mjs"))
        os.symlink(str(TOOLCHAIN / "node_modules"), str(ctx.work / "node_modules"))
        enabled = set()
        for sample in ("src/app.ts", "src/legacy.js", "src/view.tsx"):
            proc = toolcache.run([TOOLCHAIN / "node_modules" / ".bin" / "eslint", "--no-config-lookup",
                                  "-c", ctx.work / "c.mjs", "--print-config", sample], cwd=root, timeout=120)
            for rule, value in json.loads(proc.stdout)["rules"].items():
                level = value[0] if isinstance(value, list) else value
                if level not in (0, "off"):
                    enabled.add(rule)
        self.assertIn("complexity", enabled)
        self.assertEqual(sorted(r for r in enabled if r not in eslint_mod.CATEGORY_BY_RULE), [])

    def test_repo_ruleset_with_installed_eslint(self):
        # A target whose dependencies are "installed": node_modules points at the pinned toolchain.
        root = make_repo({
            "eslint.config.mjs": (
                'import tseslint from "typescript-eslint";\n'
                "export default [\n"
                '  { ignores: ["generated/**"] },\n'
                '  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser },\n'
                '    rules: { "no-debugger": "error", "prefer-const": "warn" } },\n'
                "];\n"
            ),
            "src/a.ts": "let x = 1;\ndebugger;\nexport { x };\n",
            "src/b.js": "debugger;\n",  # no config matches .js files: not analysed
            "generated/c.ts": "debugger;\n",  # ignored by the target config
        })
        os.symlink(str(TOOLCHAIN / "node_modules"), str(root / "node_modules"))
        result, _ = scan(root, [EslintBackend()], rulesets=("repo",), log=quiet)
        run = result.runs[0]
        self.assertEqual((run.status, run.ruleset, run.tool_version), ("ok", "repo", eslint_mod.pinned_version()))
        got = sorted((f.path, f.start_line, f.rule, f.severity, f.ruleset) for f in result.findings)
        self.assertEqual(got, [
            ("src/a.ts", 1, "prefer-const", "warning", "repo"),
            ("src/a.ts", 2, "no-debugger", "error", "repo"),
        ])


if __name__ == "__main__":
    unittest.main()
