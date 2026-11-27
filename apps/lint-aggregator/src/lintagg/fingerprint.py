"""Stable finding fingerprints, independent of line numbers."""

import hashlib
from collections import defaultdict
from pathlib import Path
from typing import Callable, Dict, Iterable, List

from .model import Finding


def normalise(text: str) -> str:
    return " ".join(text.split())


def _digest(*parts: str) -> str:
    return hashlib.sha1("\x1f".join(parts).encode("utf-8", "replace")).hexdigest()[:16]


def read_lines(root: Path) -> Callable[[str], List[str]]:
    def reader(path: str) -> List[str]:
        try:
            return (root / path).read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            return []

    return reader


def assign(findings: Iterable[Finding], lines_of: Callable[[str], List[str]]) -> None:
    """Set ``fingerprint`` on every finding.

    The fingerprint hashes backend, ruleset, rule, path and the whitespace-normalised text of the
    flagged line, plus the position of the finding among findings sharing all of those (in file
    order), so that it survives line shifts and stays unique.
    """
    by_path: Dict[str, List[Finding]] = defaultdict(list)
    for f in findings:
        by_path[f.path].append(f)
    for path, group in by_path.items():
        lines = lines_of(path)
        seen: Dict[str, int] = defaultdict(int)
        for f in sorted(group, key=lambda f: (f.start_line, f.start_col, f.backend, f.ruleset, f.rule, f.message)):
            text = normalise(lines[f.start_line - 1]) if 0 < f.start_line <= len(lines) else ""
            base = _digest(f.backend, f.ruleset, f.rule, path, text)
            occurrence = seen[base]
            seen[base] += 1
            f.fingerprint = base if occurrence == 0 else _digest(base, str(occurrence))
