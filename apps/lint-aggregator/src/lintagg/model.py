"""Data model of the result file (``findings.json``, schema_version 1)."""

import json
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path
from typing import Dict, List, Optional

SCHEMA_VERSION = 1

SEVERITIES = ("error", "warning", "note")
CATEGORIES = (
    "bug-risk",
    "complexity",
    "design",
    "documentation",
    "performance",
    "security",
    "style",
    "unused",
    "other",
)
RULESETS = ("baseline", "repo")
STATUSES = ("ok", "skipped", "failed")


@dataclass
class Finding:
    """One problem reported by one backend at one place."""

    backend: str
    ruleset: str
    rule: str
    severity: str  # one of SEVERITIES
    category: str  # one of CATEGORIES
    path: str  # repository-relative, forward slashes
    start_line: int  # 1-based; 0 when the finding concerns the whole file
    message: str
    end_line: int = 0  # 0 means same as start_line
    start_col: int = 0  # 1-based; 0 when unknown
    rule_url: str = ""
    # Filled in by the runner, not by backends:
    is_test: bool = False
    fingerprint: str = ""


@dataclass
class FileMetric:
    """Size and complexity of one source file."""

    path: str
    language: str
    nloc: int  # lines of code without blanks and comments
    functions: int
    max_ccn: int  # highest cyclomatic complexity of a function in the file
    avg_ccn: float  # mean cyclomatic complexity, rounded to 2 decimals
    is_test: bool = False


@dataclass
class RunInfo:
    """Outcome of one backend with one ruleset."""

    backend: str
    ruleset: str
    status: str  # one of STATUSES
    tool: str = ""
    tool_version: str = ""
    reason: str = ""  # why skipped or failed
    files_analyzed: int = 0
    finding_count: int = 0


@dataclass
class Target:
    name: str
    commit: str = ""  # empty when the target is not a git checkout
    remote_url: str = ""  # https URL of the hosting page, empty when unknown


@dataclass
class ScanResult:
    target: Target
    runs: List[RunInfo] = field(default_factory=list)
    findings: List[Finding] = field(default_factory=list)
    file_metrics: List[FileMetric] = field(default_factory=list)
    # Number of discovered source files per language, e.g. {"java": 6504}.
    source_files: Dict[str, int] = field(default_factory=dict)
    # Source files the repository's ignore file left out (ignore.summarise); empty when no ignore file was used.
    ignored: Dict[str, object] = field(default_factory=dict)
    # What a .tnil config directory changed (config.echo); empty when none was used.
    config: Dict[str, object] = field(default_factory=dict)
    schema_version: int = SCHEMA_VERSION

    def dumps(self) -> str:
        """Serialise deterministically, one finding or metric per line."""

        def line(obj) -> str:
            return json.dumps(asdict(obj), sort_keys=True, ensure_ascii=False, separators=(",", ":"))

        def block(name: str, items) -> str:
            if not items:
                return '"%s":[]' % name
            return '"%s":[\n%s\n]' % (name, ",\n".join(line(i) for i in items))

        parts = [
            '"schema_version":%d' % self.schema_version,
            '"target":%s' % line(self.target),
            '"source_files":%s' % json.dumps(self.source_files, sort_keys=True, separators=(",", ":")),
        ]
        if self.ignored:
            parts.append('"ignored":%s' % json.dumps(self.ignored, sort_keys=True, ensure_ascii=False, separators=(",", ":")))
        if self.config:
            parts.append('"config":%s' % json.dumps(self.config, sort_keys=True, ensure_ascii=False, separators=(",", ":")))
        parts += [
            block("runs", self.runs),
            block("file_metrics", self.file_metrics),
            block("findings", self.findings),
        ]
        return "{\n" + ",\n".join(parts) + "\n}\n"

    def write(self, path: Path) -> None:
        path.write_text(self.dumps(), encoding="utf-8")

    @classmethod
    def loads(cls, text: str) -> "ScanResult":
        data = json.loads(text)
        if data.get("schema_version") != SCHEMA_VERSION:
            raise ValueError("unsupported schema_version: %r" % data.get("schema_version"))
        return cls(
            target=_build(Target, data["target"]),
            runs=[_build(RunInfo, r) for r in data.get("runs", [])],
            findings=[_build(Finding, f) for f in data.get("findings", [])],
            file_metrics=[_build(FileMetric, m) for m in data.get("file_metrics", [])],
            source_files=dict(data.get("source_files", {})),
            ignored=dict(data.get("ignored", {})),
            config=dict(data.get("config", {})),
        )

    @classmethod
    def read(cls, path: Path) -> "ScanResult":
        return cls.loads(Path(path).read_text(encoding="utf-8"))


def _build(cls, data: dict):
    names = {f.name for f in fields(cls)}
    return cls(**{k: v for k, v in data.items() if k in names})


def finding_sort_key(f: Finding):
    return (f.path, f.start_line, f.start_col, f.backend, f.ruleset, f.rule, f.message)


def source_url(target: Target, path: str, line: int = 0) -> Optional[str]:
    """Link to a file and line at the scanned commit, or None when unknown."""
    if not target.remote_url or not target.commit:
        return None
    url = "%s/blob/%s/%s" % (target.remote_url, target.commit, path)
    return url + ("#L%d" % line if line > 0 else "")
