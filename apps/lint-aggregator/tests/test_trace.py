import json
import os
import tempfile
import unittest
from pathlib import Path

from lintagg import trace
from lintagg.runner import scan

from .helpers import FakeBackend, make_repo

REPO = {
    "src/main/java/A.java": "class A {\n  // TODO one\n  // TODO two\n}\n",
    "src/main/java/B.java": "class B {}\n",
    "web/app.ts": "// FIXME later\nexport const x = 1;\n",
}


def quiet(_):
    pass


class TraceTest(unittest.TestCase):
    def setUp(self):
        self.root = make_repo(REPO)
        self.backends = [FakeBackend("javalint", ("java",), "TODO"), FakeBackend("tslint", ("typescript",), "FIXME")]
        self.log = Path(tempfile.mkdtemp()) / "trace.jsonl"

    def tearDown(self):
        trace.set_tracer(None)

    def events(self):
        return [json.loads(line) for line in self.log.read_text(encoding="utf-8").splitlines()]

    def test_off_by_default_writes_nothing(self):
        trace.set_tracer(trace.Tracer(None))
        scan(self.root, self.backends, log=quiet)
        self.assertFalse(self.log.exists())

    def test_events_of_a_scan(self):
        t = trace.Tracer(str(self.log), run_id="r1", parent="00000000000000aa", trace_id="0" * 31 + "1")
        trace.set_tracer(t)
        with t.span("scan", "lintagg.scan", target="repo", target_kind="repo", root=True):
            scan(self.root, self.backends, log=quiet)
        t.close()
        ev = self.events()
        self.assertTrue(all(e["v"] == 1 and e["run_id"] == "r1" and e["component"] == "lint-aggregator" for e in ev))
        root = ev[0]
        self.assertEqual((root["kind"], root["action"], root["parent_id"], root["trace_id"]), ("start", "lintagg.scan", "00000000000000aa", "0" * 31 + "1"))
        runs = [e for e in ev if e["action"] == "backend.run" and e["kind"] == "end"]
        self.assertEqual(sorted(e["target"] for e in runs), ["javalint/baseline", "tslint/baseline"])
        for e in runs:
            self.assertEqual(e["parent_id"], root["span_id"])  # pool threads fall back to the scan span
            self.assertEqual(e["status"], "ok")
            self.assertIn("duration_ms", e)
        java = next(e for e in runs if e["target"] == "javalint/baseline")
        self.assertEqual(java["result"]["findings"], 2)
        files = {(e["args"]["backend"], e["target"]): e["result"]["findings"] for e in ev if e["action"] == "file.findings"}
        self.assertEqual(files, {("javalint", "src/main/java/A.java"): 2, ("tslint", "web/app.ts"): 1})
        starts = {e["span_id"] for e in ev if e["kind"] == "start"}
        ends = {e["span_id"] for e in ev if e["kind"] == "end"}
        self.assertEqual(starts, ends)
        self.assertIn("files.discover", {e["action"] for e in ev})
        self.assertIn("findings.merge", {e["action"] for e in ev})

    def test_tracing_does_not_change_the_result(self):
        out = Path(tempfile.mkdtemp())
        trace.set_tracer(trace.Tracer(None))
        plain, _ = scan(self.root, self.backends, log=quiet)
        plain.write(out / "a.json")
        trace.set_tracer(trace.Tracer(str(self.log)))
        traced, _ = scan(self.root, self.backends, log=quiet)
        traced.write(out / "b.json")
        trace.tracer().close()
        self.assertTrue(self.log.exists())
        self.assertEqual((out / "a.json").read_bytes(), (out / "b.json").read_bytes())

    def test_environment_switch(self):
        env = os.environ
        saved = {k: env.get(k) for k in ("PIPELINE_TRACE_FILE", "PIPELINE_TRACE")}
        try:
            env["PIPELINE_TRACE_FILE"] = str(self.log)
            env["PIPELINE_TRACE"] = "0"
            trace.set_tracer(None)
            self.assertFalse(trace.tracer().enabled)
            env["PIPELINE_TRACE"] = "1"
            trace.set_tracer(None)
            self.assertTrue(trace.tracer().enabled)
            trace.tracer().close()
        finally:
            for k, v in saved.items():
                if v is None:
                    env.pop(k, None)
                else:
                    env[k] = v


if __name__ == "__main__":
    unittest.main()
