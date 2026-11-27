import unittest

from lintagg.files import discover, is_excluded, is_test_path

from .helpers import make_repo


class FilesTest(unittest.TestCase):
    def test_test_paths(self):
        for path in ("src/test/java/FooTest.java", "app/foo.spec.ts", "tests/test_x.py", "pkg/x_test.go", "src/main/FooIT.java"):
            self.assertTrue(is_test_path(path), path)
        for path in ("src/main/java/Contest.java", "app/latest/foo.ts", "src/main/java/Attestation.java"):
            self.assertFalse(is_test_path(path), path)

    def test_exclusions(self):
        self.assertTrue(is_excluded("node_modules/a/b.js"))
        self.assertTrue(is_excluded("src/types.d.ts"))
        self.assertTrue(is_excluded("src/a.ts", ["src/*"]))
        self.assertFalse(is_excluded("src/build.ts"))

    def test_discover_sorted_source_only(self):
        root = make_repo({"b.ts": "", "a/A.java": "", "x.png": "", "dist/o.js": ""})
        self.assertEqual([(f.path, f.language) for f in discover(root)], [("a/A.java", "java"), ("b.ts", "typescript")])


if __name__ == "__main__":
    unittest.main()
