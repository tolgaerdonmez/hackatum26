"""Discover the source files of a target and classify them."""

import os
import re
import subprocess
from dataclasses import dataclass
from fnmatch import fnmatch
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

from .ignore import IgnoreSpec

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
    ".cxx": "cpp",
    ".hh": "cpp",
    ".hxx": "cpp",
    ".inl": "cpp",
    ".cs": "csharp",
    ".rb": "ruby",
    ".php": "php",
    ".swift": "swift",
    ".scala": "scala",
    ".dart": "dart",
}

# Directory names that never hold first-party source, tracked or not. `.tnil` is the tnil config directory
# (its group-loader.js configures the analysis and is not part of it).
EXCLUDED_DIRS = frozenset({".git", "node_modules", "bower_components", "vendor", "generated", "gen", ".tnil"})
# Other names of a directory of vendored third-party code. Inside a JVM source root such a name is a package of the
# product (src/main/java/com/shop/thirdparty/), so it does not count there.
THIRD_PARTY_DIRS = frozenset({"third_party", "third-party", "thirdparty", "3rdparty"})
JVM_ROOTS = frozenset({"java", "kotlin", "scala", "groovy"})
# Build output and tool caches. Skipped only when walking a tree that is not a git checkout: a tracked file in such a
# directory is source (Artemis has a Java package named `build`), and tracked build output belongs in the
# repository's ignore file (analysis/ignore/<repo>.yml).
BUILD_OUTPUT_DIRS = frozenset(
    {"dist", "build", "out", "target", "coverage", ".gradle", ".venv", "venv", "__pycache__", ".next", ".angular"}
)
EXCLUDED_GLOBS = ("*.min.js", "*.min.mjs", "*.d.ts", "*.bundle.js", "*_pb2.py", "*.generated.*")

_TEST_DIR = re.compile(r"(^|/)(tests?|__tests__|specs?|e2e|playwright|cypress|testing|test-?fixtures|mocks?|__mocks__)(/|$)", re.I)
_TEST_FILE = re.compile(r"(\.(spec|test|e2e)\.[cm]?[jt]sx?$)|((Test|Tests|IT|IntegrationTest)\.(java|kt)$)|((^|/)(test_[^/]+|conftest)\.py$)|(_test\.(py|go|dart)$)")


@dataclass(frozen=True)
class SourceFile:
    path: str  # repository-relative, forward slashes
    language: str
    is_test: bool


def is_test_path(path: str) -> bool:
    return bool(_TEST_DIR.search(os.path.dirname(path)) or _TEST_FILE.search(path))


def language_of(path: str) -> Optional[str]:
    return LANGUAGE_BY_EXT.get(os.path.splitext(path)[1].lower())


def is_third_party(path: str) -> bool:
    for part in path.split("/")[:-1]:
        if part in JVM_ROOTS:
            return False
        if part in THIRD_PARTY_DIRS:
            return True
    return False


def is_excluded(path: str, extra_globs: Sequence[str] = (), tracked: bool = True) -> bool:
    parts = path.split("/")
    dirs = EXCLUDED_DIRS if tracked else EXCLUDED_DIRS | BUILD_OUTPUT_DIRS
    if any(p in dirs for p in parts[:-1]) or is_third_party(path):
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
        dirs[:] = sorted(d for d in dirs if d not in EXCLUDED_DIRS and d not in BUILD_OUTPUT_DIRS)
        for name in names:
            yield os.path.relpath(os.path.join(base, name), str(root)).replace(os.sep, "/")


def discover(root: Path, exclude: Sequence[str] = ()) -> List[SourceFile]:
    """Tracked files (or all files outside a git checkout) that are first-party source, sorted by path."""
    return discover_with_ignored(root, exclude)[0]


def discover_with_ignored(
    root: Path, exclude: Sequence[str] = (), ignore: "Optional[IgnoreSpec]" = None
) -> Tuple[List[SourceFile], Dict[str, str]]:
    """Like ``discover``, and leaves out the source files the ignore file matches: (files, ignored path -> category)."""
    paths = _tracked(root)
    tracked = paths is not None
    if paths is None:
        paths = list(_walk(root))
    found = []
    ignored: Dict[str, str] = {}
    for path in paths:
        language = language_of(path)
        if language is None or is_excluded(path, exclude, tracked):
            continue
        if not (root / path).is_file():  # deleted in the working tree, or a submodule entry
            continue
        entry = ignore.match(path) if ignore else None
        if entry is not None:
            ignored[path] = entry.category
            continue
        found.append(SourceFile(path=path, language=language, is_test=is_test_path(path)))
    return sorted(found, key=lambda f: f.path), dict(sorted(ignored.items()))
