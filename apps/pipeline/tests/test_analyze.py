import json
import tempfile
import unittest
from pathlib import Path

import analyze


class SelectionTest(unittest.TestCase):
    def test_linters_follow_the_languages(self):
        self.assertEqual(analyze.select_backends(["cpp", "c"]), ["lizard"])
        self.assertEqual(analyze.select_backends(["java"]), ["pmd", "checkstyle", "lizard"])
        self.assertEqual(analyze.select_backends(["typescript"]), ["eslint", "lizard"])
        self.assertIn("ruff", analyze.select_backends(["python"]))

    def test_missing_programs_are_named(self):
        self.assertEqual(analyze.missing_programs(["pmd", "ruff"], which=lambda p: "/bin/x" if p == "java" else None),
                         {"ruff": "uvx"})

    def test_configuration_is_found_by_name(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "analysis" / "ignore").mkdir(parents=True)
            (root / "analysis" / "ignore" / "shop.yml").write_text("version: 1\n")
            config = analyze.configuration("shop", root)
            self.assertEqual(config["ignore"], root / "analysis" / "ignore" / "shop.yml")
            self.assertIsNone(config["rules"])


class OutputTest(unittest.TestCase):
    def test_a_run_replaces_its_own_results_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "out"
            analyze.prepare_output(out)
            (out / "lint").mkdir()
            (out / "coverage.md").write_text("old")
            analyze.prepare_output(out)
            self.assertFalse((out / "lint").exists())
            self.assertFalse((out / "coverage.md").exists())

    def test_a_foreign_directory_is_left_alone(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "graph").mkdir()
            with self.assertRaises(analyze.PipelineError):
                analyze.prepare_output(Path(tmp))
            self.assertTrue((Path(tmp) / "graph").is_dir())


class CoverageTest(unittest.TestCase):
    def test_unread_and_unlinted_files_leave_third_party_code_out(self):
        paths = ["a.gd", "b.gd", "thirdparty/c.gd", "s.glsl", "x.mm", "y.cpp"]
        self.assertEqual(analyze.count_sources(paths, analyze.UNREAD_EXTENSIONS), {"GDScript": 2, "GLSL": 1})
        self.assertEqual(analyze.count_sources(paths, analyze.UNLINTED_EXTENSIONS), {"Objective-C++": 1})

    def test_gaps_name_what_was_not_analysed(self):
        findings = {"source_files": {"cpp": 2, "csharp": 1}, "runs": [
            {"backend": "lizard", "ruleset": "baseline", "status": "ok", "reason": ""},
            {"backend": "pmd", "ruleset": "repo", "status": "skipped", "reason": "no PMD ruleset found"},
            {"backend": "ruff", "ruleset": "baseline", "status": "skipped", "reason": "uvx is not on PATH"},
        ]}
        graph = {"files": [{"id": "a.cpp"}, {"id": "a.h"}, {"id": "b.cpp"}], "edges": [{"from": "a.cpp", "to": "a.h"}]}
        rows = analyze.coverage_rows(findings, graph, {"lizard": ("cpp",)})
        self.assertEqual([(r["language"], r["with_dependencies"], r["linters"]) for r in rows],
                         [("cpp", 1, ["lizard (baseline)"]), ("csharp", 0, [])])
        config = {"ignore": "generated", "modules": None, "rules": None}
        text = "\n".join(analyze.gaps(rows, findings["runs"], config, {}, {}, True, None))
        for expected in ("ruff (baseline) skipped", "csharp: 1 files, but dependencies", "csharp: no linter",
                         "nobody reviewed", "Shallow clone"):
            self.assertIn(expected, text)
        self.assertNotIn("no PMD ruleset", text)



class TraceTest(unittest.TestCase):
    def test_off_switches_the_stages_off_too(self):
        trace = analyze.Trace(None)
        with trace.stage("lint-aggregator", "lint-aggregator") as span:
            env = trace.child_env(span, {"PIPELINE_TRACE_FILE": "/elsewhere.jsonl"})
        self.assertEqual(env["PIPELINE_TRACE"], "0")

    def test_stages_hang_below_the_run_and_hand_their_span_to_the_process(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "trace.jsonl"
            trace = analyze.Trace(path)
            with trace.tracer.span("pipeline", "pipeline.run", target="shop", target_kind="repo", root=True) as root:
                with trace.stage("depgraph", "depgraph", {"findings": True}) as span:
                    env = trace.child_env(span, {"PIPELINE_TRACE": "0"})
                    span.result = {"exit_code": 0}
            trace.tracer.close()
            events = [json.loads(line) for line in path.read_text().splitlines()]
        self.assertEqual([(e["kind"], e["action"]) for e in events],
                         [("start", "pipeline.run"), ("start", "stage.run"), ("end", "stage.run"), ("end", "pipeline.run")])
        self.assertTrue(all(e["component"] == "pipeline" and e["run_id"] == trace.run_id for e in events))
        self.assertEqual(events[0]["trace_id"], trace.trace_id)
        self.assertEqual(events[1]["parent_id"], root.id)
        self.assertEqual(events[2]["result"], {"exit_code": 0})
        self.assertNotIn("PIPELINE_TRACE", env)
        self.assertEqual((env["PIPELINE_PARENT_SPAN_ID"], env["PIPELINE_TRACE_ID"], env["PIPELINE_RUN_ID"], env["PIPELINE_TRACE_FILE"]),
                         (span.id, trace.trace_id, trace.run_id, str(path)))


if __name__ == "__main__":
    unittest.main()
