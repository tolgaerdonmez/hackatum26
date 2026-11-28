"""Analyse a repository checkout with one command.

Detects the languages of the checkout, picks the linters for them and the repository's configuration files, then runs
the lint aggregator, depgraph and (when the repository has a rule registry) arch-agent's deterministic rule checks.
It uses no LLM. Everything that was not analysed is listed in ``coverage.md``. See README.md.
"""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Dict, List, Optional

APP = Path(__file__).resolve().parent
ROOT = APP.parents[1]
LINT = ROOT / "apps" / "lint-aggregator"
DEPGRAPH = ROOT / "apps" / "depgraph"
AGENT = ROOT / "apps" / "arch-agent"
REPLAY = ROOT / "apps" / "pipeline-replay"
REFERENCE = ROOT / "apps" / "arch-reference-agent"
sys.path.insert(0, str(LINT / "src"))

from lintagg import ignore as ignore_file  # noqa: E402
from lintagg import trace as pipeline_trace  # noqa: E402
from lintagg.backends import REGISTRY, get_backends  # noqa: E402
from lintagg.detect import detect, render  # noqa: E402
from lintagg.files import LANGUAGE_BY_EXT, discover_with_ignored, is_excluded  # noqa: E402
from lintagg.runner import describe_target  # noqa: E402

# Languages whose file dependencies depgraph resolves (apps/depgraph/src/imports/index.ts), by lintagg language id.
DEPENDENCY_LANGUAGES = frozenset({"java", "typescript", "javascript", "python", "dart", "c", "cpp"})
# Source files the pipeline does not fully analyse, reported so that nobody mistakes them for clean code: those depgraph
# reads for dependencies but no linter analyses, and those neither analyses.
UNLINTED_EXTENSIONS = {".mm": "Objective-C++", ".vue": "Vue", ".svelte": "Svelte", ".astro": "Astro"}
UNREAD_EXTENSIONS = {
    ".gd": "GDScript", ".glsl": "GLSL", ".hlsl": "HLSL", ".metal": "Metal", ".m": "Objective-C", ".lua": "Lua",
    ".zig": "Zig", ".ex": "Elixir", ".exs": "Elixir", ".clj": "Clojure", ".jl": "Julia", ".r": "R", ".hs": "Haskell",
    ".ml": "OCaml", ".fs": "F#", ".kts": "Kotlin script", ".groovy": "Groovy", ".pl": "Perl", ".asm": "Assembly",
    ".s": "Assembly",
}
# Ignore categories a generated profile does not apply: detect-ignores marks them for review, and they can hold product
# code (webpack's command line lives in bin/).
UNSAFE_CATEGORIES = frozenset({"tooling"})
# Marks an output directory as this tool's, so that a run never deletes folders somebody else made.
MARKER = ".pipeline-output"
# Program a backend needs on PATH when the repository has files of its language.
REQUIRED_PROGRAMS = {"eslint": ("npm",), "pmd": ("java",), "checkstyle": ("java",), "ruff": ("uvx",), "dart": ("dart",)}


class Trace:
    """The run's pipeline trace (apps/pipeline-replay/README.md, "Event log"), off unless --trace.

    The run is the root span (component pipeline), each stage a span below it; a stage's process gets
    PIPELINE_PARENT_SPAN_ID set to its span, so the lint aggregator's, depgraph's and arch-agent's own events hang below
    it in the same log, under one run id and one trace id.
    """

    def __init__(self, path: Optional[Path], project: str = "hackatum26-pipeline"):
        self.path = path
        self.run_id = "pipeline-" + time.strftime("%Y-%m-%dT%H-%M-%S", time.gmtime())
        self.trace_id = pipeline_trace.new_trace_id()
        self.project = project
        self.tracer = pipeline_trace.Tracer(str(path) if path else None, self.run_id, None, self.trace_id, component="pipeline")

    def stage(self, name: str, component: str, args: Optional[dict] = None):
        return self.tracer.span(name, "stage.run", target=component, target_kind="component", args=args)

    def child_env(self, span, base: Optional[dict] = None) -> dict:
        """The environment of a stage's process: the trace variables, or tracing switched off."""
        env = dict(base if base is not None else os.environ)
        if not self.tracer.enabled:
            env["PIPELINE_TRACE"] = "0"
            return env
        env.pop("PIPELINE_TRACE", None)
        env.update(PIPELINE_TRACE_FILE=str(self.path), PIPELINE_RUN_ID=self.run_id, PIPELINE_TRACE_ID=self.trace_id,
                   PIPELINE_PARENT_SPAN_ID=span.id, PHOENIX_PROJECT_NAME=self.project)
        return env


def new_grant(subject: str) -> str:
    """A cylinder grant with the CHECK24 key (profile hackatum26-llm) for arch-agent's reviewers. Only the grant id is
    read from cy's answer; the key reaches the reviewers' process only, through cy run."""
    if not shutil.which("cy"):
        raise PipelineError("--review needs cylinder (cy) with the hackatum26-llm profile; see apps/arch-agent/README.md")
    r = subprocess.run(["cy", "grant", subject, "--profile", "hackatum26-llm", "--max-ttl", "4h", "--json"],
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
    if r.returncode:
        raise PipelineError("cy grant failed: %s" % (r.stderr or r.stdout).strip()[:300])
    grant = json.loads(r.stdout)
    if grant.get("state") not in (None, "active"):
        raise PipelineError("grant %s is %s: approve it (cy approve), run cy grant resume %s and pass --grant %s"
                            % (grant.get("grant"), grant.get("state"), grant.get("grant"), grant.get("grant")))
    return grant["grant"]


def run_reference(args, out: Path, trace: Trace, phoenix: Optional[str]) -> Optional[str]:
    """Stage 5 (--reference): the reference architecture swarm (arch-reference-agent: map subagents, Jev filter, reduce,
    compare with arch-agent's findings) on the graph and the arch-agent run, under its own cylinder grant. Returns the
    coverage gap when it did not finish."""
    if not (REFERENCE / "node_modules").is_dir():
        return "arch-reference-agent is not installed (npm ci in apps/arch-reference-agent): the reference stage did not run."
    command = ["npm", "run", "arch-reference", "--", "run", "--graph", str(out / "graph"), "--arch-run", str(out / "agent"),
               "--out", str(out / "reference"), "--budget-usd", str(args.reference_budget_usd)] + (["--phoenix", phoenix] if phoenix else [])
    grant = args.grant or new_grant("pipeline-reference")
    command = ["cy", "run", "--grant", grant] + ([] if args.grant else ["--end-on-exit"]) + ["--"] + command
    log("[4/4] designing the reference architecture (LLM)")
    reference_log = out / "logs" / "arch-reference.log"
    with trace.stage("arch-reference", "arch-reference", {"budget_usd": args.reference_budget_usd}) as span:
        code = run(command, REFERENCE, reference_log, trace.child_env(span))
        span.result = {"exit_code": code}
    return None if code == 0 else "The reference stage (arch-reference-agent) did not finish: see %s." % reference_log


def finish_trace(trace: Trace, out: Path, phoenix: Optional[str]) -> None:
    """Checks the event log, exports its non-LLM spans to Phoenix and packs the replay page (apps/pipeline-replay)."""
    tsx = REPLAY / "node_modules" / ".bin" / "tsx"
    if not tsx.is_file():
        log("trace: %s written; for the replay page and the Phoenix export run npm ci in %s, then "
            "npm run pipeline -- finish --trace %s --graph %s" % (trace.path, REPLAY, trace.path, out / "graph"))
        return
    command = [str(tsx), "src/cli.ts", "finish", "--trace", str(trace.path), "--graph", str(out / "graph"),
               "--out", str(out / "replay"), "--project", trace.project] + (["--phoenix", phoenix] if phoenix else ["--no-phoenix"])
    result = subprocess.run(command, cwd=str(REPLAY), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True)
    for line in result.stdout.strip().splitlines():
        log(line)


class PipelineError(Exception):
    """A problem that stops the run; the message says what to do."""


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


def slug_of(root: Path, name: Optional[str] = None) -> str:
    """The repository's identity: lower-cased name of its origin remote, so the folder name of the checkout does not
    decide which configuration applies. Falls back to the directory name without a remote."""
    return describe_target(root, name).name.lower()


def select_backends(languages: List[str]) -> List[str]:
    """Backends that analyse at least one of the detected languages, in registry order."""
    return [b.name for b in get_backends(list(REGISTRY)) if set(b.languages) & set(languages)]


def missing_programs(backends: List[str], which=shutil.which) -> Dict[str, str]:
    """backend -> the program it needs that is not on PATH."""
    out = {}
    for backend in backends:
        for program in REQUIRED_PROGRAMS.get(backend, ()):
            if backend == "dart" and (os.getenv("LINTAGG_DART") or os.getenv("LINTAGG_FLUTTER") or which("flutter")):
                continue
            if not which(program):
                out[backend] = program
    return out


def configuration(slug: str, root: Path = ROOT) -> Dict[str, Optional[Path]]:
    """The curated configuration files of a repository; None where nobody wrote one yet."""
    candidates = {
        "ignore": root / "analysis" / "ignore" / ("%s.yml" % slug),
        "modules": root / "apps" / "depgraph" / "modules" / ("%s.yml" % slug),
        "rules": root / "apps" / "depgraph" / "rules" / ("%s.yml" % slug),
        "features": root / "apps" / "depgraph" / "features" / ("%s.yml" % slug),
        "registry": root / "analysis" / "rules" / ("%s.yml" % slug),
    }
    return {key: path if path.is_file() else None for key, path in candidates.items()}


def count_sources(paths: List[str], extensions: Dict[str, str]) -> Dict[str, int]:
    """language -> own (not third-party) tracked files with one of ``extensions``, largest first."""
    count: Counter = Counter()
    for path in paths:
        ext = os.path.splitext(path)[1].lower()
        if ext in extensions and not is_excluded(path):
            count[extensions[ext]] += 1
    return dict(sorted(count.items(), key=lambda kv: (-kv[1], kv[0])))


def coverage_rows(findings: dict, graph: dict, backend_languages: Dict[str, tuple]) -> List[dict]:
    """One row per source language: files, files with at least one dependency and the linters that analysed it."""
    connected = {e["from"] for e in graph["edges"]} | {e["to"] for e in graph["edges"]}
    with_edges: Counter = Counter()
    in_graph: Counter = Counter()
    for file in graph["files"]:
        language = LANGUAGE_BY_EXT.get(os.path.splitext(file["id"])[1].lower())
        if language:
            in_graph[language] += 1
            with_edges[language] += file["id"] in connected
    rows = []
    for language, files in sorted(findings["source_files"].items(), key=lambda kv: (-kv[1], kv[0])):
        linters = sorted({
            "%s (%s)" % (r["backend"], r["ruleset"]) for r in findings["runs"]
            if r["status"] == "ok" and language in backend_languages.get(r["backend"], ())
        })
        rows.append({
            "language": language, "files": files, "graph_files": in_graph[language],
            "with_dependencies": with_edges[language], "resolver": language in DEPENDENCY_LANGUAGES, "linters": linters,
        })
    return rows


def gaps(rows: List[dict], runs: List[dict], config: Dict[str, Optional[str]], unread: Dict[str, int],
         unlinted: Dict[str, int], shallow: bool, agent: Optional[str]) -> List[str]:
    """Plain sentences for everything the result does not cover."""
    out = []
    for r in runs:
        # A repository without a ruleset of its own for a tool ("no PMD ruleset found ...") leaves nothing uncovered.
        own_config_absent = r["ruleset"] == "repo" and r.get("reason", "").startswith("no ")
        if r["status"] != "ok" and not own_config_absent:
            out.append("Linter %s (%s) %s: %s" % (r["backend"], r["ruleset"], r["status"], " ".join(r.get("reason", "").split())[:300]))
    for row in rows:
        if not row["resolver"]:
            out.append("%s: %d files, but dependencies are not resolved for this language." % (row["language"], row["files"]))
        elif row["graph_files"] and not row["with_dependencies"]:
            out.append("%s: %d files and not one dependency found." % (row["language"], row["graph_files"]))
        if not row["linters"]:
            out.append("%s: no linter analysed it." % row["language"])
    for language, files in unlinted.items():
        out.append("%s: %d files read for dependencies only; no linter analyses them." % (language, files))
    for language, files in unread.items():
        out.append("%s: %d files that neither a linter nor the dependency resolver analyses." % (language, files))
    if config["ignore"] == "generated":
        out.append("The ignore file was generated and nobody reviewed it (profile/ignore.yml).")
    if not config["modules"]:
        out.append("No declared modules: groups are inferred from directories, and there is no entry-layer signal.")
    if not config["rules"]:
        out.append("No declared architecture rules: rule violations are not checked in the graph.")
    if agent:
        out.append(agent)
    if shallow:
        out.append("Shallow clone: change history may be incomplete, so churn, hotspots and coupling are unreliable.")
    return out


def render_coverage(slug: str, commit: str, rows: List[dict], missing: List[str], config: Dict[str, Optional[str]],
                    left_out: Optional[Dict[str, int]] = None) -> str:
    out = ["# Analysis coverage: %s @ %s" % (slug, commit[:10]), "", "## Not covered", ""]
    out += ["- %s" % m for m in missing] or ["- Nothing: every detected language has dependencies and linters."]
    out += ["", "## Languages", "", "| Language | Files | With dependencies | Linters |", "| --- | ---: | ---: | --- |"]
    for r in rows:
        deps = "%d" % r["with_dependencies"] if r["resolver"] else "not resolved"
        out.append("| %s | %d | %s | %s |" % (r["language"], r["files"], deps, ", ".join(r["linters"]) or "none"))
    if left_out:
        out += ["", "## Source files the ignore file leaves out", "", "| Category | Files |", "| --- | ---: |"]
        out += ["| %s | %d |" % kv for kv in sorted(left_out.items(), key=lambda kv: (-kv[1], kv[0]))]
    out += ["", "## Configuration", ""] + ["- %s: %s" % (k, v or "none") for k, v in config.items()]
    return "\n".join(out) + "\n"


def run(command: List[str], cwd: Path, logfile: Path, env: Optional[dict] = None) -> int:
    with open(str(logfile), "w", encoding="utf-8") as handle:
        return subprocess.run(command, cwd=str(cwd), stdout=handle, stderr=subprocess.STDOUT, env=env).returncode


def tail(path: Path, lines: int = 15) -> str:
    return "\n".join(path.read_text(encoding="utf-8", errors="replace").splitlines()[-lines:])


def preflight(root: Path) -> None:
    try:
        import ssl  # noqa: F401  (lintagg downloads its pinned tools over https)
    except ImportError:
        raise PipelineError("%s was built without SSL, so the linters cannot be downloaded; run this with another "
                            "Python, for example /usr/bin/python3" % sys.executable)
    if not shutil.which("npm"):
        raise PipelineError("npm is not on PATH; depgraph needs Node.js")
    if not (DEPGRAPH / "node_modules").is_dir():
        raise PipelineError("depgraph is not installed: run `npm ci` in %s" % DEPGRAPH)
    if subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], stdout=subprocess.DEVNULL,
                      stderr=subprocess.DEVNULL).returncode:
        raise PipelineError("%s is not a git checkout with a commit" % root)


def prepare_output(out: Path) -> None:
    """Creates ``out``, or empties what an earlier run left in it so that its results are never read again."""
    if out.exists() and (not out.is_dir() or (any(out.iterdir()) and not (out / MARKER).is_file())):
        raise PipelineError("%s exists and was not written by this tool; choose an empty or new --out directory" % out)
    out.mkdir(parents=True, exist_ok=True)
    (out / MARKER).write_text("Written by apps/pipeline; the next run replaces these results.\n", encoding="utf-8")
    for stale in ("profile", "lint", "graph", "agent", "reference", "logs"):
        shutil.rmtree(str(out / stale), ignore_errors=True)
    shutil.rmtree(str(out / "replay"), ignore_errors=True)
    for name in ("coverage.md", "manifest.json", "trace.jsonl"):
        if (out / name).exists():
            (out / name).unlink()
    for name in ("profile", "logs"):
        (out / name).mkdir()


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def analyse(args) -> int:
    root = Path(args.repo).resolve()
    if not root.is_dir():
        raise PipelineError("not a directory: %s" % root)
    preflight(root)
    target = describe_target(root, args.name)
    slug = slug_of(root, args.name)
    out = Path(args.out or APP / "out" / slug).resolve()
    prepare_output(out)
    trace = Trace(out / "trace.jsonl" if args.trace else None, args.project)
    phoenix = None if args.no_phoenix else args.phoenix
    with trace.tracer.span("pipeline", "pipeline.run", target=slug, target_kind="repo", root=True,
                           args={"repo": str(root), "commit": target.commit, "review": bool(args.review), "modules": args.modules,
                                 "budget_usd": args.budget_usd if args.review else None}) as span:
        code = run_stages(args, root, target, slug, out, trace, phoenix)
        span.result = {"exit_code": code}
    trace.tracer.close()
    if args.trace:
        finish_trace(trace, out, phoenix)
    return code


def run_stages(args, root: Path, target, slug: str, out: Path, trace: Trace, phoenix: Optional[str]) -> int:
    config = configuration(slug)
    log("repository %s @ %s" % (slug, target.commit[:10]))

    # 1. Profile: the ignore file, the languages that remain and the linters for them.
    ignore = config["ignore"]
    generated = ignore is None
    if generated:
        ignore = out / "profile" / "ignore.yml"
        proposal = detect(root)
        proposal.proposals = [p for p in proposal.proposals if p.category not in UNSAFE_CATEGORIES]
        ignore.write_text(render(proposal, slug, target.commit), encoding="utf-8")
        log("ignore: no curated file, generated %s (review it)" % ignore)
    files, ignored = discover_with_ignored(root, (), ignore_file.load(ignore))
    left_out = dict(Counter(ignored.values()))
    languages = Counter(f.language for f in files)
    if not languages:
        raise PipelineError("no source files of a known language")
    backends = select_backends(list(languages))
    absent = missing_programs(backends)
    log("languages: %s" % ", ".join("%s %d" % kv for kv in sorted(languages.items(), key=lambda kv: (-kv[1], kv[0]))))
    log("linters: %s" % ", ".join(backends))
    for backend, program in absent.items():
        log("WARNING: %s cannot run, `%s` is not on PATH" % (backend, program))
    if absent and args.strict:
        raise PipelineError("--strict: install %s" % ", ".join(sorted(set(absent.values()))))
    trace.tracer.point("profile", "profile.languages", target=slug, target_kind="repo",
                       result={"languages": dict(sorted(languages.items())), "backends": backends, "ignore": "generated" if generated else str(ignore),
                               "ignored_files": len(ignored), "missing_programs": absent or None})
    (out / "profile" / "profile.json").write_text(json.dumps({
        "repo": slug, "commit": target.commit, "languages": dict(sorted(languages.items())), "backends": backends,
        "ignored_files": len(ignored),
    }, indent=2) + "\n", encoding="utf-8")

    # 2. Linters.
    log("[1/3] linting")
    lint_log = out / "logs" / "lint.log"
    with trace.stage("lint-aggregator", "lint-aggregator", {"backends": backends, "rulesets": "baseline,repo"}) as span:
        env = trace.child_env(span, dict(os.environ, PYTHONPATH=str(LINT / "src")))
        code = run([sys.executable, "-m", "lintagg", "scan", str(root), "--name", slug, "--backends", ",".join(backends),
                    "--rulesets", "baseline,repo", "--ignore", str(ignore), "--out", str(out / "lint")], LINT, lint_log, env)
        span.result = {"exit_code": code}
    findings_file = out / "lint" / "findings.json"
    if not findings_file.is_file() or code not in (0, 1):
        raise PipelineError("the lint aggregator failed (%s):\n%s" % (lint_log, tail(lint_log)))
    findings = json.loads(findings_file.read_text(encoding="utf-8"))
    failed = [r for r in findings["runs"] if r["status"] == "failed"]
    if failed and not args.allow_partial:
        raise PipelineError("linters failed, so the result would be incomplete (--allow-partial continues anyway):\n%s"
                            % "\n".join("  %s (%s): %s" % (r["backend"], r["ruleset"], " ".join(r["reason"].split())[:200])
                                        for r in failed))

    # 3. Dependency graph and viewer.
    log("[2/3] building the dependency graph")
    command = ["npm", "run", "depgraph", "--", str(root), "--name", slug, "--findings", str(findings_file),
               "--ignore", str(ignore), "--out", str(out / "graph")]
    for key in ("modules", "rules", "features"):
        if config[key]:
            # Relative to depgraph, as in a manual run, so that graph.json holds no path of this machine.
            command += ["--" + key, config[key].relative_to(DEPGRAPH).as_posix()]
    graph_log = out / "logs" / "depgraph.log"
    with trace.stage("depgraph", "depgraph", {"findings": True}) as span:
        failed = run(command, DEPGRAPH, graph_log, trace.child_env(span))
        span.result = {"exit_code": failed}
    if failed:
        raise PipelineError("depgraph failed (%s):\n%s" % (graph_log, tail(graph_log)))

    # 4. Deterministic rule checks, then the viewer again with their findings.
    agent_gap = None
    if not config["registry"]:
        agent_gap = ("No rule registry: arch-agent rule checks and dossiers did not run (derive one once with "
                     "`npm run arch-agent -- rules`, which calls an LLM).")
    elif not (AGENT / "node_modules").is_dir():
        agent_gap = "arch-agent is not installed (`npm ci` in apps/arch-agent): rule checks did not run."
    else:
        log("[3/3] checking the architecture rules" + (" and reviewing them (LLM)" if args.review else ""))
        agent_log = out / "logs" / "arch-agent.log"
        agent = ["npm", "run", "arch-agent", "--", "analyze", "--graph", str(out / "graph"), "--lint", str(findings_file),
                 "--ignore", str(ignore), "--registry", str(config["registry"]), "--run-id", "pipeline", "--out", str(out / "agent")]
        if args.review:
            # The reviewers (LLM) run under a cylinder grant, which hands the CHECK24 key to that process only.
            agent += ["--budget-usd", str(args.budget_usd)] + (["--modules", args.modules] if args.modules else [])                 + (["--concurrency", str(args.concurrency)] if args.concurrency else []) + (["--model", args.model] if args.model else [])                 + (["--phoenix", phoenix] if phoenix else [])
            grant = args.grant or new_grant("pipeline-%s" % slug)
            agent = ["cy", "run", "--grant", grant] + ([] if args.grant else ["--end-on-exit"]) + ["--"] + agent
        else:
            agent.append("--no-review")
        shown = {"review": bool(args.review), "modules": args.modules, "budget_usd": args.budget_usd if args.review else None}
        with trace.stage("arch-agent", "arch-agent", shown) as span:
            code = run(agent, AGENT, agent_log, trace.child_env(span))
            span.result = {"exit_code": code}
        # A review that stopped early or left a unit unreviewed still wrote its findings: the gap is reported.
        if code and not (args.review and (out / "agent" / "findings.json").is_file()):
            raise PipelineError("arch-agent failed (%s):\n%s" % (agent_log, tail(agent_log)))
        if code:
            agent_gap = "The arch-agent review is incomplete (budget reached or a unit not reviewed): see %s." % agent_log
        with trace.stage("depgraph-join", "depgraph", {"agent_findings": True}) as span:
            failed = run(command + ["--agent-findings", str(out / "agent" / "findings.json")], DEPGRAPH, graph_log, trace.child_env(span))
            span.result = {"exit_code": failed}
        if failed:
            raise PipelineError("depgraph failed (%s):\n%s" % (graph_log, tail(graph_log)))
        if args.reference:
            reference_gap = run_reference(args, out, trace, phoenix)
            if reference_gap:
                agent_gap = " ".join(x for x in (agent_gap, reference_gap) if x)
    if args.reference and not config["registry"]:
        agent_gap += " The reference stage needs the arch-agent run, so it did not run either."

    # 5. Coverage and manifest.
    graph = json.loads((out / "graph" / "graph.json").read_text(encoding="utf-8"))
    tracked = subprocess.run(["git", "-C", str(root), "ls-files", "-z"], stdout=subprocess.PIPE, check=True).stdout
    spec = ignore_file.load(ignore)
    paths = [p for p in tracked.decode("utf-8", "surrogateescape").split("\0") if p]
    kept = [p for p in paths if spec.match(p) is None]
    by_rule = sum(1 for p in kept if os.path.splitext(p)[1].lower() in LANGUAGE_BY_EXT and is_excluded(p))
    if by_rule:
        left_out["third-party, generated or minified by path"] = by_rule
    shallow = subprocess.run(["git", "-C", str(root), "rev-parse", "--is-shallow-repository"], stdout=subprocess.PIPE,
                             universal_newlines=True).stdout.strip() == "true"
    used = {k: (v.relative_to(ROOT).as_posix() if v else None) for k, v in config.items()}
    if generated:
        used["ignore"] = "generated"
    rows = coverage_rows(findings, graph, {b.name: b.languages for b in get_backends(list(REGISTRY))})
    missing = gaps(rows, findings["runs"], used, count_sources(kept, UNREAD_EXTENSIONS),
                   count_sources(kept, UNLINTED_EXTENSIONS), shallow, agent_gap)
    (out / "coverage.md").write_text(render_coverage(slug, target.commit, rows, missing, used, left_out), encoding="utf-8")
    hashes = {k: sha256(v) for k, v in config.items() if v}
    if generated:
        hashes["ignore"] = sha256(ignore)
    (out / "manifest.json").write_text(json.dumps({
        "repo": slug, "commit": target.commit, "shallow": shallow, "configuration": used, "configuration_sha256": hashes,
        "runs": [{k: r.get(k) for k in ("backend", "ruleset", "status", "tool", "tool_version", "finding_count")} for r in findings["runs"]],
    }, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    log("")
    log("done. %d lint findings, %d files, %d dependencies" % (len(findings["findings"]), len(graph["files"]), len(graph["edges"])))
    log("viewer:   %s" % (out / "graph" / "index.html"))
    log("coverage: %s (%d gaps)" % (out / "coverage.md", len(missing)))
    trace.tracer.point("coverage", "coverage.write", target="coverage.md", target_kind="output", result={"gaps": len(missing)})
    for line in missing:
        log("  - %s" % line)
    return 0


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="analyze", description="Analyse a repository checkout: detect its languages, run "
                                     "the matching linters, build the dependency graph and check its rules. Uses no LLM.")
    parser.add_argument("repo", help="path of a git checkout")
    parser.add_argument("--out", help="output directory (default apps/pipeline/out/<name>)")
    parser.add_argument("--name", help="repository name that picks the configuration (default: from the origin remote)")
    parser.add_argument("--strict", action="store_true", help="stop when a linter of a detected language cannot run")
    parser.add_argument("--allow-partial", action="store_true", help="continue when a linter fails")
    parser.add_argument("--review", action="store_true",
                        help="also run arch-agent's reviewers (LLM, CHECK24 key through a cylinder grant, profile hackatum26-llm)")
    parser.add_argument("--modules", help="--review: review only these modules (a,b; default every module of the server part)")
    parser.add_argument("--budget-usd", type=float, default=1.0, help="--review: LLM budget in dollars (default 1)")
    parser.add_argument("--concurrency", type=int, help="--review: reviewers at a time")
    parser.add_argument("--model", help="--review: model (default arch-agent's)")
    parser.add_argument("--grant", help="--review: an existing cylinder grant (default: a new one, ended when the review ends)")
    parser.add_argument("--reference", action="store_true",
                        help="after arch-agent, run the reference architecture swarm (arch-reference-agent, LLM and Jev) under a cylinder grant")
    parser.add_argument("--reference-budget-usd", type=float, default=0.5, help="--reference: LLM budget in dollars (default 0.5)")
    parser.add_argument("--trace", action="store_true",
                        help="write the pipeline trace (trace.jsonl), export it to Phoenix and pack the replay page (apps/pipeline-replay)")
    parser.add_argument("--phoenix", default="http://localhost:6006", help="--trace: Phoenix collector (default http://localhost:6006)")
    parser.add_argument("--no-phoenix", action="store_true", help="--trace: no Phoenix export")
    parser.add_argument("--project", default="hackatum26-pipeline", help="--trace: Phoenix project (default hackatum26-pipeline)")
    try:
        return analyse(parser.parse_args(argv))
    except (PipelineError, ignore_file.IgnoreError) as exc:
        log("error: %s" % exc)
        return 1


if __name__ == "__main__":
    sys.exit(main())
