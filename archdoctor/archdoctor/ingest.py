"""Stage 1 - Repository: walk the working tree and load production source files."""
import os
from dataclasses import dataclass

SKIP_DIRS = {".git", "node_modules", "build", "dist", ".gradle", ".angular", "target",
             "out", ".idea", "coverage", "__pycache__", ".next"}
TEST_DIRS = {"test", "tests", "spec", "e2e", "__tests__", "playwright"}
TEST_SUFFIXES = ("Test.java", "Tests.java", "IT.java", ".spec.ts", ".test.ts",
                 ".stories.ts", ".d.ts")
LANGS = {".java": "java", ".ts": "ts", ".tsx": "ts"}

@dataclass
class SourceFile:
    path: str      # repo-relative, posix separators
    lang: str
    loc: int
    text: str

def is_test(rel: str) -> bool:
    parts = rel.split("/")
    return any(p in TEST_DIRS for p in parts[:-1]) or parts[-1].endswith(TEST_SUFFIXES)

def load_files(repo: str, include_tests: bool = False) -> list[SourceFile]:
    out = []
    for root, dirs, names in os.walk(repo):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for n in names:
            lang = LANGS.get(os.path.splitext(n)[1])
            if not lang:
                continue
            full = os.path.join(root, n)
            rel = os.path.relpath(full, repo).replace(os.sep, "/")
            if not include_tests and is_test(rel):
                continue
            try:
                text = open(full, encoding="utf-8", errors="ignore").read()
            except OSError:
                continue
            out.append(SourceFile(rel, lang, text.count("\n") + 1, text))
    return out
