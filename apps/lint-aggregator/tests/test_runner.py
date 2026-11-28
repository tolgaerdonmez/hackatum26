import unittest

from lintagg.model import ScanResult
from lintagg.runner import has_failures, normalise_remote, scan

from .helpers import FakeBackend, make_repo

REPO = {
    "src/main/java/A.java": "class A {\n  // TODO one\n  // TODO one\n}\n",
    "src/test/java/ATest.java": "class ATest { /* TODO */ }\n",
    "web/app.ts": "// FIXME later\nexport const x = 1;\n",
    "node_modules/dep/index.ts": "// FIXME vendored\n",
    "README.md": "TODO\n",
}


def quiet(_):
    pass


class RunnerTest(unittest.TestCase):
    def setUp(self):
        self.root = make_repo(REPO)
        self.java = FakeBackend("javalint", ("java",), "TODO")
        self.ts = FakeBackend("tslint", ("typescript",), "FIXME")

    def test_mixed_language_repository(self):
        result, _ = scan(self.root, [self.java, self.ts], log=quiet)
        self.assertEqual([(r.backend, r.ruleset, r.status) for r in result.runs],
                         [("javalint", "baseline", "ok"), ("tslint", "baseline", "ok")])
        self.assertEqual({f.backend for f in result.findings}, {"javalint", "tslint"})
        self.assertEqual(result.source_files, {"java": 2, "typescript": 1})
        self.assertFalse(any("node_modules" in f.path for f in result.findings))

    def test_complete_collection_and_schema(self):
        result, _ = scan(self.root, [self.java], log=quiet)
        self.assertEqual(len(result.findings), 3)
        self.assertEqual(result.runs[0].finding_count, 3)
        self.assertEqual(result.runs[0].files_analyzed, 2)
        for f in result.findings:
            self.assertTrue(f.fingerprint and f.rule and f.path and f.message)
            self.assertFalse(f.path.startswith("/"))
        self.assertEqual({f.path: f.is_test for f in result.findings},
                         {"src/main/java/A.java": False, "src/test/java/ATest.java": True})

    def test_backend_selection_limits_runs(self):
        result, _ = scan(self.root, [self.ts], log=quiet)
        self.assertEqual([r.backend for r in result.runs], ["tslint"])
        self.assertEqual({f.backend for f in result.findings}, {"tslint"})

    def test_language_not_present_is_skipped(self):
        result, _ = scan(self.root, [FakeBackend("pylint", ("python",))], log=quiet)
        self.assertEqual(result.runs[0].status, "skipped")
        self.assertIn("python", result.runs[0].reason)
        self.assertFalse(has_failures(result))

    def test_failure_is_isolated(self):
        result, _ = scan(self.root, [FakeBackend("broken", ("java",), fail=True), self.ts], log=quiet)
        broken, ok = result.runs
        self.assertEqual(broken.status, "failed")
        self.assertIn("boom", broken.reason)
        self.assertEqual(ok.status, "ok")
        self.assertEqual(len(result.findings), 1)
        self.assertTrue(has_failures(result))

    def test_rulesets_are_labelled_and_repo_can_skip(self):
        result, _ = scan(self.root, [self.java, FakeBackend("tslint", ("typescript",), "FIXME", skip_repo=True)],
                         rulesets=("baseline", "repo"), log=quiet)
        status = {(r.backend, r.ruleset): r.status for r in result.runs}
        self.assertEqual(status[("javalint", "repo")], "ok")
        self.assertEqual(status[("tslint", "repo")], "skipped")
        self.assertEqual(status[("tslint", "baseline")], "ok")
        self.assertEqual({f.ruleset for f in result.findings if f.backend == "javalint"}, {"baseline", "repo"})
        self.assertEqual(len({f.fingerprint for f in result.findings}), len(result.findings))

    def test_unsupported_ruleset_is_not_planned(self):
        result, _ = scan(self.root, [FakeBackend("metrics", ("java",), rulesets=("baseline",))],
                         rulesets=("baseline", "repo"), log=quiet)
        self.assertEqual([(r.backend, r.ruleset) for r in result.runs], [("metrics", "baseline")])

    def test_repeated_scan_is_byte_identical(self):
        first, _ = scan(self.root, [self.java, self.ts], rulesets=("baseline", "repo"), log=quiet)
        second, _ = scan(self.root, [self.java, self.ts], rulesets=("baseline", "repo"), log=quiet)
        self.assertEqual(first.dumps(), second.dumps())
        self.assertNotIn("seconds", first.dumps())

    def test_round_trip(self):
        result, _ = scan(self.root, [self.java, self.ts], log=quiet)
        self.assertEqual(ScanResult.loads(result.dumps()).dumps(), result.dumps())

    def test_no_tests_option(self):
        result, _ = scan(self.root, [self.java], include_tests=False, log=quiet)
        self.assertEqual({f.path for f in result.findings}, {"src/main/java/A.java"})

    def test_git_target_metadata(self):
        root = make_repo(REPO, git=True)
        result, _ = scan(root, [self.java], log=quiet)
        self.assertEqual(len(result.target.commit), 40)
        self.assertFalse(any("node_modules" in f.path for f in result.findings))

    def test_normalise_remote(self):
        self.assertEqual(normalise_remote("git@github.com:ls1intum/Artemis.git"), "https://github.com/ls1intum/Artemis")
        self.assertEqual(normalise_remote("https://user:tok@github.com/a/b.git"), "https://github.com/a/b")
        self.assertEqual(normalise_remote("/local/path"), "")


if __name__ == "__main__":
    unittest.main()
