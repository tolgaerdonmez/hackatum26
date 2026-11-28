"""Per-repository ignore files (``analysis/ignore/<repo>.yml``), shared with depgraph.

The format and the glob syntax are documented in ``analysis/ignore/README.md``; depgraph reads the same files with
``apps/depgraph/src/ignore.ts``. Both implement the same glob rules and are tested against the shared cases in
``analysis/ignore/glob-cases.json``. The lint aggregator uses only the standard library, so this module parses the
small YAML subset the format needs and rejects everything else with the line number.
"""

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

# Stable category ids and their labels, in display order. depgraph's ignore.ts has the same table.
CATEGORIES: Dict[str, str] = {
    "generated": "Generated code",
    "vendored": "Vendored third-party code",
    "minified": "Minified or bundled code",
    "docs": "Documentation",
    "templates": "Exercise and content templates",
    "examples": "Examples, demos and stories",
    "migrations": "Database migrations",
    "i18n": "Translations",
    "fixtures": "Test data and fixtures",
    "assets": "Static assets",
    "data": "Large data files",
    "config": "Runtime configuration",
    "build-config": "Build and tool configuration",
    "ci-ops": "CI, deployment and operations",
    "tooling": "Developer scripts and tooling",
    "other": "Other",
}

FORMAT_VERSION = 1
REPO_ROOT = Path(__file__).resolve().parents[4]  # apps/lint-aggregator/src/lintagg/ignore.py -> repository root
IGNORE_DIR = REPO_ROOT / "analysis" / "ignore"


class IgnoreError(ValueError):
    pass


# ---------------------------------------------------------------- globs


def expand_braces(pattern: str) -> List[str]:
    """``a/{b,c}/*.{ts,js}`` -> four brace-free patterns. Braces do not nest."""
    start = pattern.find("{")
    if start < 0:
        if "}" in pattern:
            raise IgnoreError("unbalanced '}' in glob %r" % pattern)
        return [pattern]
    end = pattern.find("}", start)
    if end < 0:
        raise IgnoreError("unbalanced '{' in glob %r" % pattern)
    inner = pattern[start + 1:end]
    if "{" in inner:
        raise IgnoreError("nested braces are not supported in glob %r" % pattern)
    out: List[str] = []
    for alt in inner.split(","):
        out.extend(expand_braces(pattern[:start] + alt + pattern[end + 1:]))
    return out


def _glob_regex(pattern: str) -> str:
    """Regex source for one brace-free glob (see analysis/ignore/README.md)."""
    if not pattern or pattern.startswith("/"):
        raise IgnoreError("glob %r must be a non-empty repository-relative path" % pattern)
    bad = re.search(r"[\[\]!\\]", pattern)
    if bad:
        raise IgnoreError("unsupported character %r in glob %r" % (bad.group(0), pattern))
    if pattern.endswith("/"):
        pattern += "**"
    segments = pattern.split("/")
    out = []
    last = len(segments) - 1
    for i, seg in enumerate(segments):
        if seg == "**":
            if i == last:
                out.append(".+" if i == 0 else "/.+")
            else:
                out.append("(?:[^/]+/)*" if i == 0 else "/(?:[^/]+/)*")
            continue
        if "**" in seg:
            raise IgnoreError("'**' must be a whole path segment in glob %r" % pattern)
        if seg == "":
            raise IgnoreError("empty path segment in glob %r" % pattern)
        part = "".join("[^/]*" if c == "*" else "[^/]" if c == "?" else re.escape(c) for c in seg)
        prev_globstar = i > 0 and segments[i - 1] == "**"
        out.append(part if i == 0 or prev_globstar else "/" + part)
    return "".join(out)


def compile_glob(pattern: str) -> "re.Pattern":
    return re.compile("^(?:%s)$" % "|".join(_glob_regex(p) for p in expand_braces(pattern)))


# ---------------------------------------------------------------- YAML subset

_PLAIN_FORBIDDEN_START = set("*&!{|>@`%")


def _strip_comment(line: str) -> str:
    quote = None
    for i, c in enumerate(line):
        if quote:
            if c == quote:
                quote = None
        elif c in "'\"" and (i == 0 or line[i - 1] in " -:[{,"):
            quote = c
        elif c == "#" and (i == 0 or line[i - 1] in " \t"):
            return line[:i]
    return line


def _scalar(text: str, lineno: int, extended: bool = False):
    text = text.strip()
    if text.startswith("'"):
        if len(text) < 2 or not text.endswith("'"):
            raise IgnoreError("line %d: unterminated quoted value" % lineno)
        return text[1:-1].replace("''", "'")
    if text.startswith('"'):
        if len(text) < 2 or not text.endswith('"'):
            raise IgnoreError("line %d: unterminated quoted value" % lineno)
        body = text[1:-1]
        return re.sub(r'\\(["\\nt])', lambda m: {"n": "\n", "t": "\t"}.get(m.group(1), m.group(1)), body)
    if text.startswith("["):
        if not text.endswith("]"):
            raise IgnoreError("line %d: unterminated flow list" % lineno)
        inner = text[1:-1].strip()
        return [_scalar(p, lineno, extended) for p in _split_flow(inner, lineno, extended)] if inner else []
    if extended and text.startswith("{"):
        if not text.endswith("}"):
            raise IgnoreError("line %d: unterminated flow mapping" % lineno)
        return _flow_mapping(text[1:-1].strip(), lineno)
    if text and text[0] in _PLAIN_FORBIDDEN_START:
        raise IgnoreError("line %d: quote the value %r (YAML reads a leading %r specially)" % (lineno, text, text[0]))
    if re.search(r":(\s|$)", text):
        raise IgnoreError("line %d: quote the value %r (it contains ': ')" % (lineno, text))
    if text in ("", "~", "null"):
        return None
    if text in ("true", "false"):
        return text == "true"
    if re.fullmatch(r"-?[0-9]+", text):
        return int(text)
    if extended and re.fullmatch(r"-?[0-9]+\.[0-9]+", text):
        return float(text)
    return text


def _split_flow(inner: str, lineno: int, extended: bool = False) -> List[str]:
    """Split a flow collection's body at its top-level commas. Nesting only in extended mode."""
    parts, buf, quote, depth = [], "", None, 0
    for c in inner:
        if quote:
            buf += c
            if c == quote:
                quote = None
        elif c in "'\"":
            quote = c
            buf += c
        elif c == "," and depth == 0:
            parts.append(buf)
            buf = ""
        elif c in "[]{}":
            if not extended:
                raise IgnoreError("line %d: nested flow collections are not supported" % lineno)
            depth += 1 if c in "[{" else -1
            if depth < 0:
                raise IgnoreError("line %d: unbalanced %r in flow collection" % (lineno, c))
            buf += c
        else:
            buf += c
    if quote or depth:
        raise IgnoreError("line %d: unterminated flow collection" % lineno)
    parts.append(buf)
    return parts


def _flow_mapping(inner: str, lineno: int) -> Dict[str, object]:
    """``{a: 1, "b/c": [x, y], d: {e: f}}`` (extended mode only)."""
    out: Dict[str, object] = {}
    if not inner:
        return out
    for part in _split_flow(inner, lineno, True):
        part = part.strip()
        m = _QUOTED_KEY.match(part) or _KEY.match(part)
        if not m:
            raise IgnoreError("line %d: expected 'key: value' in flow mapping, got %r" % (lineno, part))
        key = _key_text(m.group(1), lineno)
        if key in out:
            raise IgnoreError("line %d: duplicate key %r" % (lineno, key))
        rest = m.group(2)
        out[key] = _scalar(rest, lineno, True) if rest is not None and rest.strip() else None
    return out


_KEY = re.compile(r"^([A-Za-z_][\w.-]*)\s*:(?:\s+(.*))?$")
_QUOTED_KEY = re.compile(r"""^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s*:(?:\s+(.*))?$""")


def _key_text(raw: str, lineno: int) -> str:
    return _scalar(raw, lineno) if raw[:1] in "'\"" else raw


def parse_yaml(text: str, extended: bool = False):
    """Block mappings, block sequences, flow lists of scalars and scalars; the subset analysis/ignore files use.

    ``extended=True`` (used for ``.tnil/config.yml``) also accepts flow mappings ``{a: 1}``, nested flow
    collections, quoted keys (``"pmd/GodClass": ...``) and decimal numbers. Ignore files keep the strict subset.
    """
    lines: List[Tuple[int, int, str]] = []
    for n, raw in enumerate(text.splitlines(), 1):
        lead = raw[: len(raw) - len(raw.lstrip())]
        if "\t" in lead:
            raise IgnoreError("line %d: indent with spaces, not tabs" % n)
        content = _strip_comment(raw).rstrip()
        if not content.strip() or (not lines and content.strip() == "---"):
            continue
        lines.append((n, len(content) - len(content.lstrip()), content.strip()))
    if not lines:
        return None
    value, i = _block(lines, 0, lines[0][1], extended)
    if i != len(lines):
        raise IgnoreError("line %d: unexpected indentation" % lines[i][0])
    return value


def _is_item(content: str) -> bool:
    return content == "-" or content.startswith("- ")


def _block(lines, i: int, indent: int, extended: bool = False):
    if _is_item(lines[i][2]):
        return _sequence(lines, i, indent, extended)
    return _mapping(lines, i, indent, extended)


def _key_match(content: str, extended: bool):
    if extended:
        m = _QUOTED_KEY.match(content)
        if m:
            return m
    return _KEY.match(content)


def _sequence(lines, i: int, indent: int, extended: bool = False):
    out = []
    while i < len(lines) and lines[i][1] == indent and _is_item(lines[i][2]):
        n, _, content = lines[i]
        rest = content[1:].lstrip()
        if not rest:
            if i + 1 < len(lines) and lines[i + 1][1] > indent:
                value, i = _block(lines, i + 1, lines[i + 1][1], extended)
            else:
                value, i = None, i + 1
        elif (_KEY.match(rest) and not rest.startswith(("'", '"'))) or (extended and _QUOTED_KEY.match(rest)):
            col = indent + (len(content) - len(rest))
            lines = lines[:i] + [(n, col, rest)] + lines[i + 1:]
            value, i = _mapping(lines, i, col, extended)
        else:
            value, i = _scalar(rest, n, extended), i + 1
        out.append(value)
    if i < len(lines) and lines[i][1] > indent:
        raise IgnoreError("line %d: unexpected indentation" % lines[i][0])
    return out, i


def _mapping(lines, i: int, indent: int, extended: bool = False):
    out: Dict[str, object] = {}
    while i < len(lines) and lines[i][1] == indent and not _is_item(lines[i][2]):
        n, _, content = lines[i]
        m = _key_match(content, extended)
        if not m:
            raise IgnoreError("line %d: expected 'key: value', got %r" % (n, content))
        key, rest = _key_text(m.group(1), n), m.group(2)
        if key in out:
            raise IgnoreError("line %d: duplicate key %r" % (n, key))
        i += 1
        if rest is not None and rest.strip():
            out[key] = _scalar(rest, n, extended)
        elif i < len(lines) and (lines[i][1] > indent or (lines[i][1] == indent and _is_item(lines[i][2]))):
            out[key], i = _block(lines, i, lines[i][1], extended)
        else:
            out[key] = None
    if i < len(lines) and lines[i][1] > indent:
        raise IgnoreError("line %d: unexpected indentation" % lines[i][0])
    return out, i


# ---------------------------------------------------------------- the ignore file


@dataclass
class Entry:
    category: str
    reason: str
    globs: List[str]
    evidence: str = ""
    keep: bool = False
    regex: "re.Pattern" = field(default=None, repr=False, compare=False)

    def matches(self, path: str) -> bool:
        return bool(self.regex.match(path))


@dataclass
class IgnoreSpec:
    source: str  # file name, for messages and the result file
    repo: str
    entries: List[Entry]
    keep: List[Entry]
    # What LLM agents (apps/arch-agent) read, on top of the ignore list; validated here, not used by the aggregator.
    agent: Optional[dict] = None

    def match(self, path: str) -> Optional[Entry]:
        """The first entry that ignores ``path``, or None when it is kept (no entry matches, or a keep glob does)."""
        for k in self.keep:
            if k.matches(path):
                return None
        for e in self.entries:
            if e.matches(path):
                return e
        return None

    def partition(self, paths: Sequence[str]) -> Tuple[List[str], Dict[str, str]]:
        """(kept paths, ignored path -> category), keeping the input order."""
        kept, ignored = [], {}
        for p in paths:
            e = self.match(p)
            if e is None:
                kept.append(p)
            else:
                ignored[p] = e.category
        return kept, ignored


def _entry(raw, where: str, keep: bool) -> Entry:
    if not isinstance(raw, dict):
        raise IgnoreError("%s must be a mapping" % where)
    allowed = {"reason", "globs", "evidence"} | (set() if keep else {"category"})
    unknown = sorted(set(raw) - allowed)
    if unknown:
        raise IgnoreError("%s: unknown key(s) %s" % (where, ", ".join(unknown)))
    category = "keep" if keep else raw.get("category")
    if not keep and category not in CATEGORIES:
        raise IgnoreError("%s: category must be one of %s, got %r" % (where, ", ".join(CATEGORIES), category))
    reason = raw.get("reason")
    if not isinstance(reason, str) or not reason.strip():
        raise IgnoreError("%s: reason is required" % where)
    globs = raw.get("globs")
    if not isinstance(globs, list) or not globs or not all(isinstance(g, str) and g for g in globs):
        raise IgnoreError("%s: globs must be a non-empty list of strings" % where)
    evidence = raw.get("evidence", "")
    if evidence is not None and not isinstance(evidence, str):
        raise IgnoreError("%s: evidence must be a string" % where)
    try:
        regex = re.compile("|".join(compile_glob(g).pattern for g in globs))
    except IgnoreError as exc:
        raise IgnoreError("%s: %s" % (where, exc))
    return Entry(category=category, reason=reason.strip(), globs=list(globs), evidence=evidence or "", keep=keep, regex=regex)


def _glob_list(value, where: str) -> List[str]:
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(g, str) and g for g in value):
        raise IgnoreError("%s must be a list of globs" % where)
    for g in value:
        try:
            compile_glob(g)
        except IgnoreError as exc:
            raise IgnoreError("%s: %s" % (where, exc))
    return list(value)


def _agent(raw) -> dict:
    """The optional ``agent`` section (ignore.ts ``agentScope``)."""
    if not isinstance(raw, dict):
        raise IgnoreError("agent must be a mapping")
    unknown = sorted(set(raw) - {"reason", "tests", "exclude", "rule_sources"})
    if unknown:
        raise IgnoreError("agent: unknown key(s) %s" % ", ".join(unknown))
    reason = raw.get("reason")
    if not isinstance(reason, str) or not reason.strip():
        raise IgnoreError("agent: reason is required")
    tests = raw.get("tests") or "exclude"
    if tests not in ("exclude", "include"):
        raise IgnoreError("agent: tests must be exclude or include, got %r" % tests)
    return {"reason": reason.strip(), "tests": tests, "exclude": _glob_list(raw.get("exclude"), "agent.exclude"),
            "rule_sources": _glob_list(raw.get("rule_sources"), "agent.rule_sources")}


def validate(raw, source: str) -> IgnoreSpec:
    if not isinstance(raw, dict):
        raise IgnoreError("%s: not a mapping" % source)
    unknown = sorted(set(raw) - {"version", "repo", "ignore", "keep", "agent"})
    if unknown:
        raise IgnoreError("%s: unknown key(s) %s" % (source, ", ".join(unknown)))
    if raw.get("version") != FORMAT_VERSION:
        raise IgnoreError("%s: version must be %d" % (source, FORMAT_VERSION))
    repo = raw.get("repo")
    if not isinstance(repo, str) or not repo:
        raise IgnoreError("%s: repo is required" % source)
    ignore = raw.get("ignore") or []
    keep = raw.get("keep") or []
    if not isinstance(ignore, list) or not isinstance(keep, list):
        raise IgnoreError("%s: ignore and keep must be lists" % source)
    try:
        entries = [_entry(e, "ignore[%d]" % i, False) for i, e in enumerate(ignore)]
        keeps = [_entry(e, "keep[%d]" % i, True) for i, e in enumerate(keep)]
        agent = _agent(raw["agent"]) if "agent" in raw else None
    except IgnoreError as exc:
        raise IgnoreError("%s: %s" % (source, exc))
    return IgnoreSpec(source=source, repo=repo, entries=entries, keep=keeps, agent=agent)


def load(path: Path) -> IgnoreSpec:
    path = Path(path)
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise IgnoreError("cannot read %s: %s" % (path, exc))
    try:
        raw = parse_yaml(text)
    except IgnoreError as exc:
        raise IgnoreError("%s: %s" % (path.name, exc))
    return validate(raw, path.name)


def default_path(repo_name: str) -> Path:
    """``analysis/ignore/<name>.yml``, lower case (the remote says ``Artemis``, the checkout directory ``artemis``)."""
    return IGNORE_DIR / ("%s.yml" % repo_name.lower())


def summarise(spec: IgnoreSpec, ignored: Dict[str, str]) -> dict:
    """Deterministic summary for result files: per category the file count, label and reasons of the entries used."""
    by_cat: Dict[str, int] = {}
    for cat in ignored.values():
        by_cat[cat] = by_cat.get(cat, 0) + 1
    categories = []
    for cat in CATEGORIES:
        if cat not in by_cat:
            continue
        reasons = [e.reason for e in spec.entries if e.category == cat]
        categories.append({"category": cat, "label": CATEGORIES[cat], "files": by_cat[cat], "reasons": reasons})
    return {"source": spec.source, "files": len(ignored), "categories": categories}
