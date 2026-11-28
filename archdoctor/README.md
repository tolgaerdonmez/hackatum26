# archdoctor

    python3 -m archdoctor analyze <path-to-repo> --out report
    python3 show.py            # readable summary of report/report.json

Pure Python 3.10+, no dependencies. Needs git history for stage-1 metrics: use a FULL clone (or `git fetch --shallow-since=...` covering your window), option --since "12 months ago", --no-history to skip.

One file per stage:
  ingest.py     1 Repository  load production source files (tests skipped)
  parse_java.py 2 Parse       file -> repo files it imports
  parse_ts.py   2 Parse       same for TypeScript
  model.py      3 Model       auto-detect modules, weighted module->module edges
  analyze.py    5 Analyze     coupling metrics, cycles, layer inference + violations
  schema.py     contract      Node / Edge / Finding / Report

Known limits: layers are INFERRED from import weights (heuristic, upper bound);
hubs may be misplaced; reflection/DI/config dependencies are invisible.
Not built yet: dashboard (4), LLM judge and ranking (6-7).
