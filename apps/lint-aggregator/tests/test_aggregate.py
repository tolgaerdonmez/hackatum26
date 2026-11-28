import subprocess
import time
import unittest
from pathlib import Path

from lintagg.aggregate import aggregate, depth_modules, detect_modules
from lintagg.model import FileMetric, Finding, RunInfo, ScanResult, Target

from .fixtures.presentation.synthetic import make_result


def reference_checkout(url):
    """Returns the local checkout of a reference repository listed in the main checkout's .references, or None.

    Worktrees share the main checkout's clones (see REFERENCE.md), so relative lines resolve against the main checkout.
    """
    def git(*args, cwd=None):
        result = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
        return result.stdout.strip() if result.returncode == 0 else None

    common = git("rev-parse", "--path-format=absolute", "--git-common-dir", cwd=Path(__file__).resolve().parent)
    if not common:
        return None
    main = Path(common).parent
    listing = main / ".references"
    if not listing.is_file():
        return None
    for line in listing.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        path = main / line  # an absolute line replaces main
        if path.is_dir() and git("remote", "get-url", "origin", cwd=path) == url:
            return path
    return None


ARTEMIS = reference_checkout("https://github.com/ls1intum/Artemis.git")


def finding(path, severity="warning", ruleset="baseline", backend="b", rule="r", is_test=False, line=1, category="style"):
    return Finding(backend=backend, ruleset=ruleset, rule=rule, severity=severity, category=category, path=path,
                   start_line=line, message="m", is_test=is_test)


class ModuleDetectionTest(unittest.TestCase):
    def test_synthetic_tree(self):
        paths = (["src/main/java/org/app/%s/F%d.java" % (m, i) for m in ("a", "b", "c", "d", "e") for i in range(20)]
                 + ["src/main/java/org/app/Main.java", "web/app/x/%d.ts" % 1, "README.py"])
        mods = detect_modules(paths, share=0.1)
        self.assertEqual(mods["src/main/java/org/app/a/F3.java"], ("src/main/java/org/app/a", "a", "src/…/app"))
        # Files directly inside a divided directory form a module named after it.
        self.assertEqual(mods["src/main/java/org/app/Main.java"][0], "src/main/java/org/app")
        # Small subtrees stay whole; the pass-through chain web/app/x is descended.
        self.assertEqual(mods["web/app/x/1.ts"][0], "web/app/x")
        self.assertEqual(mods["README.py"][0], ".")
        self.assertEqual(len(set(mods.values())), 8)

    def test_small_directories_are_not_split(self):
        paths = ["lib/a/%d.py" % i for i in range(3)] + ["lib/b/%d.py" % i for i in range(3)] + ["app/%d.py" % i for i in range(30)]
        mods = detect_modules(paths, share=0.3)
        self.assertEqual({m[0] for m in mods.values()}, {"lib", "app"})

    def test_module_depth_override(self):
        mods = depth_modules(["a/b/c/d.java", "a/x.java", "y.java"], 2)
        self.assertEqual(mods["a/b/c/d.java"][0], "a/b")
        self.assertEqual(mods["a/x.java"][0], "a")
        self.assertEqual(mods["y.java"][0], ".")
        agg = aggregate(make_result(200), module_depth=3)
        self.assertEqual(agg.module_mode, "depth 3")
        self.assertTrue(all(len(m.split("/")) <= 3 for m in agg.modules))

    @unittest.skipUnless(ARTEMIS and (ARTEMIS / "src").is_dir(), "no Artemis checkout in .references (see REFERENCE.md)")
    def test_artemis_modules(self):
        from lintagg.files import discover

        paths = [f.path for f in discover(ARTEMIS)]
        mods = {m[0] for m in detect_modules(paths).values()}
        self.assertTrue(30 <= len(mods) <= 130, len(mods))
        for expected in ("src/main/java/de/tum/cit/aet/artemis/exercise", "src/main/webapp/app/exam",
                         "src/test/java/de/tum/cit/aet/artemis/core"):
            self.assertIn(expected, mods)
        for too_coarse in ("src", "src/main", "src/main/java", "src/main/webapp/app"):
            if too_coarse in mods:  # only allowed for the few files directly inside it
                self.assertLess(sum(1 for p in paths if p.rsplit("/", 1)[0] == too_coarse), 50)


class ScoreTest(unittest.TestCase):
    def result(self):
        findings = [
            finding("src/a.java", "error"), finding("src/a.java", "note"),  # 5.5
            finding("src/b.java", "warning"), finding("src/b.java", "warning"), finding("src/b.java", "note", line=2),
            finding("src/b.java", "note", line=3), finding("src/b.java", "note", line=4),  # 5.5, tie with a
            finding("src/c.java", "error", ruleset="repo"), finding("src/c.java", "error", ruleset="repo"),  # repo: not scored
            finding("src/c.java", "note"),
            finding("test/aTest.java", "error", is_test=True), finding("test/aTest.java", "error", is_test=True),
        ]
        metrics = [FileMetric("src/a.java", "java", 2000, 10, 30, 3.0), FileMetric("src/b.java", "java", 100, 3, 2, 1.0),
                   FileMetric("src/d.java", "java", 50, 1, 1, 1.0)]
        runs = [RunInfo("b", "baseline", "ok"), RunInfo("b", "repo", "ok")]
        return ScanResult(target=Target("t"), runs=runs, findings=findings, file_metrics=metrics)

    def test_scores_density_and_ties(self):
        agg = aggregate(self.result())
        self.assertEqual(agg.score_ruleset, "baseline")
        a, b, c = agg.files["src/a.java"], agg.files["src/b.java"], agg.files["src/c.java"]
        self.assertEqual((a.score, b.score, c.score), (5.5, 5.5, 0.5))
        self.assertEqual(a.density, 2.75)
        self.assertIsNone(c.density)
        self.assertEqual(c.by_ruleset, {"baseline": 1, "repo": 2})
        self.assertEqual(c.severity, {"error": 0, "warning": 0, "note": 1})
        # Ties broken by path; the file with metrics only has score 0 and ranks last.
        self.assertEqual([f.path for f in agg.files_production], ["src/a.java", "src/b.java", "src/c.java", "src/d.java"])

    def test_test_and_production_ranked_separately(self):
        agg = aggregate(self.result())
        self.assertEqual([f.path for f in agg.files_test], ["test/aTest.java"])
        self.assertNotIn("test/aTest.java", [f.path for f in agg.files_production])
        self.assertEqual(agg.totals.production, {"error": 1, "warning": 2, "note": 5})
        self.assertEqual(agg.totals.test, {"error": 2, "warning": 0, "note": 0})
        self.assertEqual([m.path for m in agg.modules_test], ["test"])
        self.assertEqual(agg.modules["src"].production.score, 11.5)
        self.assertEqual(agg.modules["src"].production.by_ruleset, {"baseline": 8, "repo": 2})

    def test_ruleset_separation(self):
        agg = aggregate(self.result())
        self.assertEqual(agg.totals.by_ruleset, {"baseline": 10, "repo": 2})
        self.assertEqual(agg.totals.scored, 10)
        self.assertEqual(agg.totals.by_run[("b", "repo")], {"error": 2, "warning": 0, "note": 0})
        self.assertEqual([(r.ruleset, r.count) for r in agg.rules], [("baseline", 10), ("repo", 2)])
        # Without a baseline run the only ruleset present is scored.
        only_repo = self.result()
        only_repo.findings = [f for f in only_repo.findings if f.ruleset == "repo"]
        only_repo.runs = [r for r in only_repo.runs if r.ruleset == "repo"]
        agg = aggregate(only_repo)
        self.assertEqual(agg.score_ruleset, "repo")
        self.assertEqual(agg.files["src/c.java"].score, 10.0)

    def test_hotspots_need_findings_and_metrics(self):
        agg = aggregate(self.result())
        self.assertEqual([h.path for h in agg.hotspots], ["src/a.java", "src/b.java"])
        self.assertEqual(agg.hotspots[0].hotspot, 100.0)

    def test_rules(self):
        result = self.result()
        result.findings.append(finding("src/a.java", "error", rule="x"))
        result.findings[-1].rule_url = "https://example.org/x"
        agg = aggregate(result)
        x = [r for r in agg.rules if r.rule == "x"][0]
        self.assertEqual((x.count, x.files, x.severity, x.rule_url, x.score), (1, 1, "error", "https://example.org/x", 5.0))


class StabilityTest(unittest.TestCase):
    def test_identical_output_and_input_order_independent(self):
        r1, r2 = make_result(3000, seed=3), make_result(3000, seed=3)
        r2.findings.reverse()
        r2.file_metrics.reverse()
        a1, a2 = aggregate(r1), aggregate(r2)
        self.assertEqual(repr(a1), repr(aggregate(r1)))
        self.assertEqual(list(a1.files), list(a2.files))
        self.assertEqual([m.path for m in a1.modules_production], [m.path for m in a2.modules_production])
        self.assertEqual(repr(a1.hotspots), repr(a2.hotspots))
        self.assertEqual(repr(a1.rules), repr(a2.rules))
        self.assertEqual(repr(a1.totals), repr(a2.totals))

    def test_empty_result(self):
        agg = aggregate(ScanResult(target=Target("empty")))
        self.assertEqual((agg.files, agg.modules, agg.hotspots, agg.rules), ({}, {}, [], []))

    def test_large_result_is_fast(self):
        result = make_result(300000, seed=1)
        started = time.monotonic()
        agg = aggregate(result)
        self.assertLess(time.monotonic() - started, 10)
        self.assertEqual(agg.totals.findings, 300000)


if __name__ == "__main__":
    unittest.main()
