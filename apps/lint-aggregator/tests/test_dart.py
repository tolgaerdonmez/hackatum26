import unittest
from pathlib import Path

from lintagg.backends.dart import BASELINE_OPTIONS, classify, conflicting, convert, direct_dependencies, packages_of
from lintagg.files import SourceFile, is_test_path, language_of

PUBSPEC = """name: app
environment:
  sdk: ">3.0.0"
dependencies:
  flutter:
    sdk: flutter
  flutter_localizations:
    sdk: flutter
  intl: ^0.19.0
  reactive_forms: ^17.0.1
dev_dependencies:
  flutter_lints: ^3.0.0
flutter:
  uses-material-design: true
"""

SOLVE = ("Because no versions of reactive_forms match >17.0.1 <18.0.0 and reactive_forms 17.0.1 depends on "
         "flutter_localizations from sdk, reactive_forms ^17.0.1 requires flutter_localizations from sdk. And because every "
         "version of flutter_localizations from sdk depends on intl ^0.20.3, reactive_forms ^17.0.1 requires intl ^0.20.3. "
         "So, because app depends on both intl ^0.19.0 and reactive_forms ^17.0.1, version solving failed.")


class DartBackendTest(unittest.TestCase):
    def test_language_and_tests(self):
        self.assertEqual(language_of("lib/a.dart"), "dart")
        self.assertTrue(is_test_path("lib/a_test.dart"))
        self.assertTrue(is_test_path("test/widget.dart"))
        self.assertTrue(is_test_path("tests/conftest.py"))

    def test_packages_of_nearest_pubspec(self):
        files = [SourceFile("lib/a.dart", "dart", False), SourceFile("packages/ui/lib/b.dart", "dart", False), SourceFile("tool/c.dart", "dart", False)]
        tracked = ["pubspec.yaml", "packages/ui/pubspec.yaml", "lib/a.dart", "packages/ui/lib/b.dart", "tool/c.dart"]
        self.assertEqual(packages_of(files, tracked), {"": ["lib/a.dart", "tool/c.dart"], "packages/ui": ["packages/ui/lib/b.dart"]})

    def test_overrides_from_solver_message(self):
        direct = direct_dependencies(PUBSPEC)
        self.assertEqual(direct, ["flutter", "flutter_localizations", "intl", "reactive_forms", "flutter_lints"])
        self.assertEqual(conflicting(SOLVE, direct, ["flutter", "flutter_localizations"]), ["intl", "reactive_forms"])

    def test_convert_recorded_output(self):
        root = Path("/copy")
        doc = {"version": 1, "diagnostics": [
            {"code": "unused_import", "severity": "WARNING", "type": "STATIC_WARNING",
             "location": {"file": "/copy/lib/a.dart", "range": {"start": {"line": 3, "column": 8}, "end": {"line": 3, "column": 30}}},
             "problemMessage": "Unused import: 'dart:io'.", "documentation": "https://dart.dev/diagnostics/unused_import"},
            {"code": "use_build_context_synchronously", "severity": "INFO", "type": "LINT",
             "location": {"file": "/copy/lib/b.dart", "range": {"start": {"line": 10, "column": 5}, "end": {"line": 10, "column": 20}}},
             "problemMessage": "Don't use 'BuildContext's across async gaps."},
            {"code": "invalid_assignment", "severity": "ERROR", "type": "COMPILE_TIME_ERROR",
             "location": {"file": "/copy/lib/a.g.dart", "range": {"start": {"line": 1, "column": 1}, "end": {"line": 1, "column": 2}}},
             "problemMessage": "generated"},
        ]}
        found = convert(doc, root, "baseline", {"lib/a.dart", "lib/b.dart"})
        self.assertEqual([(f.path, f.rule, f.category, f.severity, f.start_line) for f in found], [
            ("lib/a.dart", "unused_import", "unused", "warning", 3),
            ("lib/b.dart", "use_build_context_synchronously", "bug-risk", "note", 10),
        ])
        self.assertEqual(classify("avoid_slow_async_io", "LINT"), "performance")

    def test_baseline_options_exist(self):
        self.assertIn("use_build_context_synchronously", BASELINE_OPTIONS.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
