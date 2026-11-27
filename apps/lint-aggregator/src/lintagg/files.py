"""Discover the source files of a target and classify them."""

import os
import re
import subprocess
from dataclasses import dataclass
from fnmatch import fnmatch
from pathlib import Path
from typing import Iterable, List, Optional, Sequence

LANGUAGE_BY_EXT = {
    ".java": "java",
    ".kt": "kotlin",
    ".ts": "typescript",
    ".tsx": "typescript",
    ".mts": "typescript",
    ".cts": "typescript",
    ".js": "javascript",
    ".jsx": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".py": "python",
    ".go": "go",
    ".rs": "rust",
    ".c": "c",
    ".h": "c",
    ".cc": "cpp",
    ".cpp": "cpp",
    ".hpp": "cpp",
    ".cs": "csharp",
    ".rb": "ruby",
    ".php": "php",
    ".swift": "swift",
    ".scala": "scala",
}

# Directory names that never hold first-party source.
EXCLUDED_DIRS = frozenset(
    {
        ".git", "node_modules", "bower_components", "vendor", "third_party", "third-party",
        "dist", "build", "out", "target", "coverage", ".gradle", ".venv", "venv", "__pycache__",
        "generated", "gen", ".next", ".angular",
    }
)
EXCLUDED_GLOBS = ("*.min.js", "*.min.mjs", "*.d.ts", "*.bundle.js", "*_pb2.py", "*.generated.*")

_TEST_DIR = re.compile(r"(^|/)(tests?|__tests__|specs?|e2e|playwright|cypress|testing|test-?fixtures|mocks?|__mocks__)(/|$)", re.I)
_TEST_FILE = re.compile(r"(\.(spec|test|e2e)\.[cm]?[jt]sx?$)|((Test|Tests|IT|IntegrationTest)\.(java|kt)$)|((^|/)test_[^/]+\.py$)|(_test\.(py|go)$)")


@dataclass(frozen=True)
class SourceFile:
    path: str  # repository-relative, forward slashes
    language: str
    is_test: bool


def is_test_path(path: str) -> bool:
    return bool(_TEST_DIR.search(os.path.dirname(path)) or _TEST_FILE.search(path))


def language_of(path: str) -> Optional[str]:
    return LANGUAGE_BY_EXT.get(os.path.splitext(path)[1].lower())


def is_excluded(path: str, extra_globs: Sequence[str] = ()) -> bool:
    parts = path.split("/")
    if any(p in EXCLUDED_DIRS for p in parts[:-1]):
        return True
    name = parts[-1]
    if any(fnmatch(name, g) for g in EXCLUDED_GLOBS):
        return True
    return any(fnmatch(path, g) for g in extra_globs)


def _tracked(root: Path) -> Optional[List[str]]:
    try:
        out = subprocess.run(
            ["git", "-C", str(root), "ls-files", "-z"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError):
        return None
    return [p for p in out.decode("utf-8", "surrogateescape").split("\0") if p]


def _walk(root: Path) -> Iterable[str]:
    for base, dirs, names in os.walk(str(root)):
        dirs[:] = sorted(d for d in dirs if d not in EXCLUDED_DIRS)
        for name in names:
            yield os.path.relpath(os.path.join(base, name), str(root)).replace(os.sep, "/")


def discover(root: Path, exclude: Sequence[str] = ()) -> List[SourceFile]:
    """Tracked files (or all files outside a git checkout) that are first-party source, sorted by path."""
    paths = _tracked(root)
    if paths is None:
        paths = list(_walk(root))
    found = []
    for path in paths:
        language = language_of(path)
        if language is None or is_excluded(path, exclude):
            continue
        if not (root / path).is_file():  # deleted in the working tree, or a submodule entry
            continue
        found.append(SourceFile(path=path, language=language, is_test=is_test_path(path)))
    return sorted(found, key=lambda f: f.path)
