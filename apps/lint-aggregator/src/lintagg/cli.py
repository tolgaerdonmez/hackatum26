"""Command line: scan, summary, report, detect-ignores, backends."""

import argparse
import json
import sys
from pathlib import Path
from typing import List, Optional

from . import __version__
from .backends import REGISTRY, get_backends
from .model import RULESETS, ScanResult
from .runner import describe_target, has_failures, scan
from .trace import tracer


def _csv(value: str) -> List[str]:
    return [v.strip() for v in value.split(",") if v.strip()]


def _present(result: ScanResult, out: Path, module_depth: Optional[int], top: int, log=print) -> None:
    from . import aggregate, report, summary

    with tracer().span("report", "report.render", target=str(out), target_kind="dir") as span:
        agg = aggregate.aggregate(result, module_depth=module_depth)
        (out / "summary.md").write_text(summary.render_markdown(result, agg, top=top), encoding="utf-8")
        (out / "report.html").write_text(report.render_html(result, agg), encoding="utf-8")
        span.result = {"outputs": ["summary.md", "report.html"]}
    log("wrote %s and %s" % (out / "summary.md", out / "report.html"))


def cmd_scan(args) -> int:
    from . import config as tnil
    from . import ignore as ignore_file

    root = Path(args.repo)
    if not root.is_dir():
        print("not a directory: %s" % root, file=sys.stderr)
        return 2
    try:
        cfg = tnil.load_config(tnil.find_config_dir(root, args.config, args.no_config))
    except tnil.ConfigError as exc:
        print("config error: %s" % exc, file=sys.stderr)
        return 2
    lint = cfg.lint
    known = list(REGISTRY) + [n for n, t in lint.tools.items() if t.custom]
    if args.backends is not None:
        unknown = [b for b in args.backends if b not in known]
        if unknown:
            print("unknown backend(s): %s (known: %s)" % (", ".join(unknown), ", ".join(known)), file=sys.stderr)
            return 2
    rulesets = args.rulesets if args.rulesets is not None else (lint.rulesets or ["baseline"])
    bad = [r for r in rulesets if r not in RULESETS]
    if bad:
        print("unknown ruleset(s): %s (known: %s)" % (", ".join(bad), ", ".join(RULESETS)), file=sys.stderr)
        return 2
    exclude = args.exclude if args.exclude is not None else (lint.exclude or [])
    include_tests = args.tests if args.tests is not None else (lint.tests if lint.tests is not None else True)
    log = (lambda msg: None) if args.quiet else (lambda msg: print(msg, file=sys.stderr, flush=True))

    spec = None
    if not args.no_ignore:
        tnil_ignore = tnil.ignore_file(cfg.dir)
        path = Path(args.ignore) if args.ignore else (
            tnil_ignore or ignore_file.default_path(describe_target(root.resolve(), args.name).name))
        if args.ignore or path.is_file():
            try:
                spec = ignore_file.load(path)
            except ignore_file.IgnoreError as exc:
                print("ignore file: %s" % exc, file=sys.stderr)
                return 2
        else:
            log("ignore: no ignore file at %s; scanning every discovered source file" % path)
    with tracer().span("scan", "lintagg.scan", target=root.resolve().name, target_kind="repo", root=True,
                       args={"backends": args.backends, "rulesets": rulesets, "ignore": spec.source if spec else None}) as span:
        code = _scan_and_write(args, root, spec, log, cfg, rulesets, exclude, include_tests)
        span.result = {"exit_code": code}
        span.status = "ok" if code == 0 else "error"
    tracer().close()
    return code


def _scan_and_write(args, root: Path, spec, log, cfg, rulesets, exclude, include_tests) -> int:
    from . import config as tnil

    lint = cfg.lint
    backends, tools_echo = tnil.plan_tools(lint, args.backends, args.trust_config, args.rulesets is not None)
    overrides = tnil.make_postprocess(lint.rules)
    result, run_log = scan(
        root, backends, rulesets=rulesets, jobs=args.jobs, timeout=args.timeout,
        exclude=exclude, include_tests=include_tests, name=args.name, log=log, ignore=spec, postprocess=overrides,
    )
    tracer().point("scan", "findings.write", target="findings.json", target_kind="file",
                   result={"findings": len(result.findings), "runs": len(result.runs), "commit": result.target.commit})
    if cfg.dir is not None:
        result.config = _config_echo(args, cfg, root, spec, tools_echo, overrides)
        run_log["config"] = result.config
        for entry in tools_echo:
            if entry.get("reason") == tnil.UNTRUSTED:
                print("%s: skipped, %s" % (entry["tool"], tnil.UNTRUSTED), file=sys.stderr)
    out = Path(args.out or Path("lintagg-out") / result.target.name)
    out.mkdir(parents=True, exist_ok=True)
    result.write(out / "findings.json")
    (out / "run-log.json").write_text(json.dumps(run_log, indent=1) + "\n", encoding="utf-8")
    log("wrote %s (%d findings, %d file metrics)" % (out / "findings.json", len(result.findings), len(result.file_metrics)))
    if not args.no_report:
        _present(result, out, args.module_depth, args.top, log)
    for run in result.runs:
        if run.status != "ok":
            print("%s/%s %s: %s" % (run.backend, run.ruleset, run.status, run.reason), file=sys.stderr)
    return 1 if has_failures(result) else 0


def _config_echo(args, cfg, root: Path, spec, tools_echo, overrides) -> dict:
    """What the .tnil directory changed, deterministically ordered (dict keys are sorted on output)."""
    from . import config as tnil

    flags = {"lint.backends": args.backends, "lint.rulesets": args.rulesets, "lint.exclude": args.exclude,
             "lint.tests": args.tests}
    tools = cfg.lint.tools

    def beaten(key: str) -> bool:
        if flags.get(key) is not None:
            return True
        parts = key.split(".")
        if args.backends is not None and (parts[1] == "toolsByLanguage" or (
                parts[1] == "tools" and parts[-1] == "enabled" and tools[parts[2]].enabled is True)):
            return True
        return args.rulesets is not None and parts[1] == "tools" and parts[-1] == "rulesets"

    superseded = [k for k in cfg.lint.keys if beaten(k)]
    ignore_path = None
    if spec is not None and not args.ignore and tnil.ignore_file(cfg.dir) is not None:
        ignore_path = tnil.display_path(tnil.ignore_file(cfg.dir), root)
    return {
        "dir": tnil.display_path(cfg.dir, root),
        "file": tnil.display_path(cfg.file, root),
        "ignore": ignore_path,
        "overrides": [k for k in cfg.lint.keys if k not in superseded],
        "superseded_by_flags": superseded,
        "trusted": bool(args.trust_config),
        "tools": tools_echo,
        "rules": overrides.echo() if overrides is not None else [],
    }


def cmd_summary(args) -> int:
    from . import aggregate, summary

    result = ScanResult.read(Path(args.result))
    text = summary.render_markdown(result, aggregate.aggregate(result, module_depth=args.module_depth), top=args.top)
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    return 0


def cmd_report(args) -> int:
    from . import aggregate, report

    result = ScanResult.read(Path(args.result))
    html = report.render_html(result, aggregate.aggregate(result, module_depth=args.module_depth))
    output = Path(args.output or Path(args.result).with_name("report.html"))
    output.write_text(html, encoding="utf-8")
    print(output)
    return 0


def cmd_detect_ignores(args) -> int:
    from . import detect

    root = Path(args.repo)
    if not root.is_dir():
        print("not a directory: %s" % root, file=sys.stderr)
        return 2
    name = args.name or describe_target(root.resolve()).name
    text = detect.render(detect.detect(root.resolve()), name, _git_head(root))
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
        print(args.output)
    else:
        sys.stdout.write(text)
    return 0


def _git_head(root: Path) -> str:
    from .runner import _git

    return _git(root.resolve(), "rev-parse", "HEAD")


def cmd_backends(args) -> int:
    for backend in get_backends(list(REGISTRY)):
        print("%-11s %-11s languages: %-28s rulesets: %s" % (
            backend.name, backend.tool, ", ".join(backend.languages), ", ".join(backend.rulesets)))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="lintagg", description="Run static-analysis tools on a repository and merge their findings.")
    parser.add_argument("--version", action="version", version=__version__)
    sub = parser.add_subparsers(dest="command")

    def presentation(p):
        p.add_argument("--module-depth", type=int, default=None, help="use directories at this depth as modules instead of detecting them")
        p.add_argument("--top", type=int, default=20, help="entries per ranking in the summary (default 20)")

    p = sub.add_parser("scan", help="scan a repository checkout")
    p.add_argument("repo", help="path of the checkout to scan")
    p.add_argument("--out", help="output directory (default lintagg-out/<name>)")
    p.add_argument("--backends", type=_csv, default=None,
                   help="comma-separated backends (default: lint.toolsByLanguage, lint.tools and lint.backends of .tnil/config.yml, else all)")
    p.add_argument("--rulesets", type=_csv, default=None,
                   help="comma-separated rulesets: baseline, repo (default: lint.rulesets, else baseline)")
    p.add_argument("--jobs", type=int, default=None, help="CPU cores to use (default: all)")
    p.add_argument("--timeout", type=float, default=3600, help="seconds allowed per backend run (default 3600)")
    p.add_argument("--exclude", action="append", default=None, metavar="GLOB",
                   help="exclude paths matching this glob (repeatable; replaces lint.exclude)")
    p.add_argument("--no-tests", dest="tests", action="store_const", const=False, default=None,
                   help="leave test code out of the scan")
    p.add_argument("--tests", dest="tests", action="store_const", const=True,
                   help="scan test code even when lint.tests is false (the default)")
    p.add_argument("--name", help="target name (default: from the origin remote or the directory)")
    p.add_argument("--ignore", metavar="FILE",
                   help="ignore file (default: ignore.yml of the config directory, else analysis/ignore/<name>.yml"
                        " of this repository when it exists)")
    p.add_argument("--config", metavar="DIR", help="config directory (default: <repo>/.tnil when it exists)")
    p.add_argument("--no-config", action="store_true", help="read no config directory")
    p.add_argument("--trust-config", action="store_true",
                   help="run the custom tools (lint.tools.<name>.command) of the config; they run unsandboxed")
    p.add_argument("--no-ignore", action="store_true", help="use no ignore file")
    p.add_argument("--no-report", action="store_true", help="write only findings.json and run-log.json")
    p.add_argument("--quiet", action="store_true")
    presentation(p)
    p.set_defaults(func=cmd_scan)

    p = sub.add_parser("summary", help="print the ranked Markdown summary of a result file")
    p.add_argument("result", help="path of findings.json")
    p.add_argument("-o", "--output")
    presentation(p)
    p.set_defaults(func=cmd_summary)

    p = sub.add_parser("report", help="render the HTML report of a result file")
    p.add_argument("result", help="path of findings.json")
    p.add_argument("-o", "--output")
    presentation(p)
    p.set_defaults(func=cmd_report)

    p = sub.add_parser("detect-ignores", help="propose an ignore file (analysis/ignore/<repo>.yml) for a checkout")
    p.add_argument("repo", help="path of the checkout")
    p.add_argument("--name", help="repository name (default: from the origin remote or the directory)")
    p.add_argument("-o", "--output", help="write the proposal here instead of printing it")
    p.set_defaults(func=cmd_detect_ignores)

    p = sub.add_parser("backends", help="list available backends")
    p.set_defaults(func=cmd_backends)
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "func", None):
        parser.print_help()
        return 2
    return args.func(args)
