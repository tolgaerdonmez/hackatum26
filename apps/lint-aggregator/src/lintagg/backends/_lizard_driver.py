"""Run lizard on a list of files and write one JSON document with per-file and per-function metrics.

Executed by the python of lintagg's lizard venv, never imported by lintagg itself::

    python -I _lizard_driver.py REQUEST_JSON OUTPUT_JSON

The request is ``{"root": "<dir>", "jobs": N, "files": ["rel/path.java", ...]}``. The output is
``{"version": "<lizard version>", "files": [...]}`` with one entry per requested file, in request order:
either ``{"path", "nloc", "token_count", "functions": [...]}`` or ``{"path", "error"}``.
"""

import io
import json
import multiprocessing
import os
import sys

import lizard  # noqa: E402  (installed in the venv)
from lizard_ext import version as LIZARD_VERSION

# lizard's facade puts the directory of sys.argv[0] (lintagg's backends package) on sys.path; drop it so
# nothing in that directory can shadow a module imported later.
_HERE = os.path.dirname(os.path.abspath(sys.argv[0])) if sys.argv and sys.argv[0] else ""
sys.path[:] = [p for p in sys.path if os.path.abspath(p or ".") != _HERE]

# Extensions lizard does not map to a reader itself, analysed with the reader of an equivalent one.
READER_ALIAS = {".mts": ".ts", ".cts": ".ts", ".hh": ".hpp", ".hxx": ".hpp", ".inl": ".cpp"}

_ROOT = ""
_ANALYZER = None


def _init(root):
    global _ROOT, _ANALYZER
    _ROOT = root
    _ANALYZER = lizard.FileAnalyzer(lizard.get_extensions([]))


def _analyse(rel):
    path = os.path.join(_ROOT, rel)
    base, ext = os.path.splitext(rel)
    reader_name = base + READER_ALIAS.get(ext.lower(), ext)
    try:
        code = lizard.auto_read(path)
    except (OSError, IOError) as exc:
        return {"path": rel, "error": "cannot read file: %s" % (exc.strerror or exc)}
    captured = io.StringIO()
    stderr, sys.stderr = sys.stderr, captured
    try:
        info = _ANALYZER.analyze_source_code(reader_name, code)
    except Exception as exc:  # a reader crash must not stop the other files
        return {"path": rel, "error": "%s: %s" % (type(exc).__name__, exc)}
    finally:
        sys.stderr = stderr
    complaint = captured.getvalue().strip()
    if complaint:  # lizard reports reader failures (e.g. RecursionError) on stderr and returns partial data
        return {"path": rel, "error": " ".join(complaint.replace(reader_name, rel).split())}
    return {
        "path": rel,
        "nloc": info.nloc,
        "token_count": info.token_count,
        "functions": [
            {
                "name": fn.name,
                "long_name": fn.long_name,
                "start_line": fn.start_line,
                "end_line": fn.end_line,
                "nloc": fn.nloc,
                "ccn": fn.cyclomatic_complexity,
                "parameters": fn.parameter_count,
                "tokens": fn.token_count,
            }
            for fn in info.function_list
        ],
    }


def main(argv):
    if len(argv) != 3:
        sys.stderr.write("usage: _lizard_driver.py REQUEST_JSON OUTPUT_JSON\n")
        return 2
    with open(argv[1], encoding="utf-8") as handle:
        request = json.load(handle)
    files = list(request["files"])
    jobs = max(1, min(int(request.get("jobs") or 1), len(files) or 1))
    if jobs == 1:
        _init(request["root"])
        results = [_analyse(rel) for rel in files]
    else:
        pool = multiprocessing.Pool(jobs, initializer=_init, initargs=(request["root"],))
        try:
            # imap keeps request order, so the output does not depend on worker scheduling.
            results = list(pool.imap(_analyse, files, chunksize=8))
        finally:
            pool.close()
            pool.join()
    with open(argv[2], "w", encoding="utf-8") as handle:
        json.dump({"version": LIZARD_VERSION, "files": results}, handle, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
