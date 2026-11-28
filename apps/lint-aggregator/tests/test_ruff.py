import json
import shutil
import tempfile
import unittest
from pathlib import Path

from lintagg.backends.ruff import BASELINE_CONFIG, RuffBackend, classify, convert
from lintagg.backends.base import ScanContext
from lintagg.files import SourceFile


def quiet(_):
    pass


class RuffConvertTest(unittest.TestCase):
    def test_convert_recorded_output(self):
        root = Path("/repo")
        items = [
            {"code": "F401", "message": "`os` imported but unused", "filename": "/repo/app/a.py",
             "location": {"row": 1, "column": 8}, "end_location": {"row": 1, "column": 10}, "url": "https://docs.astral.sh/ruff/rules/unused-import"},
            {"code": "B006", "message": "Do not use mutable data structures for argument defaults", "filename": "/repo/app/b.py",
             "location": {"row": 4, "column": 12}, "end_location": {"row": 4, "column": 14}, "url": "u"},
            {"code": None, "message": "SyntaxError: Expected an expression", "filename": "/repo/app/c.py",
             "location": {"row": 2, "column": 1}, "end_location": {"row": 2, "column": 2}, "url": None},
        ]
        found = convert(items, root)
        self.assertEqual([(f.path, f.rule, f.category, f.severity, f.start_line, f.start_col) for f in found], [
            ("app/a.py", "F401", "unused", "note", 1, 8),
            ("app/b.py", "B006", "bug-risk", "warning", 4, 12),
            ("app/c.py", "syntax-error", "bug-risk", "error", 2, 1),
        ])

    def test_classify_longest_prefix(self):
        self.assertEqual(classify("F821"), ("bug-risk", "error"))
        self.assertEqual(classify("F811"), ("unused", "warning"))
        self.assertEqual(classify("S608"), ("security", "warning"))
        self.assertEqual(classify("E722"), ("bug-risk", "warning"))
        self.assertEqual(classify("XYZ1"), ("other", "warning"))

    def test_baseline_config_exists(self):
        self.assertTrue(BASELINE_CONFIG.is_file())


@unittest.skipUnless(shutil.which("uvx"), "uvx not on PATH")
class RuffLiveTest(unittest.TestCase):
    def test_baseline_run(self):
        root = Path(tempfile.mkdtemp())
        work = Path(tempfile.mkdtemp())
        try:
            (root / "pkg").mkdir()
            (root / "pkg" / "m.py").write_text("import os\n\ndef f(x=[]):\n    return undefined_name\n", encoding="utf-8")
            (root / "tests").mkdir()
            (root / "tests" / "test_m.py").write_text("import subprocess\nsubprocess.call('ls', shell=True)\n", encoding="utf-8")
            files = [SourceFile("pkg/m.py", "python", False), SourceFile("tests/test_m.py", "python", True)]
            ctx = ScanContext(root=root, files=files, cache=work, work=work, jobs=1, timeout=600, log=quiet)
            try:
                out = RuffBackend().run(ctx, "baseline", files)
            except Exception as exc:  # no network on first use
                self.skipTest("ruff unavailable: %s" % exc)
            rules = sorted((f.path, f.rule) for f in out.findings)
            self.assertIn(("pkg/m.py", "F401"), rules)
            self.assertIn(("pkg/m.py", "F821"), rules)
            self.assertIn(("pkg/m.py", "B006"), rules)
            self.assertFalse([r for r in rules if r[0].startswith("tests/") and r[1].startswith("S")])
        finally:
            shutil.rmtree(str(root), ignore_errors=True)
            shutil.rmtree(str(work), ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
