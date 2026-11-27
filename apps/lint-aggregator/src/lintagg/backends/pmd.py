"""PMD backend: source-only analysis of Java files with PMD 7, converted from SARIF."""

import json
import os
import re
import shutil
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Set, Tuple

from .. import toolcache
from ..files import SourceFile
from ..model import Finding
from ..sarif import parse_sarif
from .base import Backend, BackendOutput, ScanContext, SkipRun

PMD_VERSION = "7.30.0"
PMD_URL = "https://github.com/pmd/pmd/releases/download/pmd_releases/%s/pmd-dist-%s-bin.zip" % (PMD_VERSION, PMD_VERSION)
PMD_SHA256 = "14fbf34dbcb51e895e27c33898cd6d7e9d028b1cc22ae23a5e8b100f7538446e"
PMD_HEAP = "-Xmx1g"
DOCS_BASE = "https://docs.pmd-code.org/pmd-doc-%s/" % PMD_VERSION

BASELINE = Path(__file__).resolve().parent.parent / "rulesets" / "pmd" / "baseline.xml"
RULESET_NS = "http://pmd.sourceforge.net/ruleset/2.0.0"
_RULE_CHILDREN = frozenset({"description", "priority", "properties", "example", "exclude"})  # allowed in a <rule> ref
_PIPE_LIST = re.compile(r"^[\w.$]+(?:\|[\w.$]+)+$")

# PMD category (the file name under category/java/) -> lintagg category.
CATEGORY_BY_PMD = {
    "bestpractices": "bug-risk",
    "codestyle": "style",
    "design": "design",
    "documentation": "documentation",
    "errorprone": "bug-risk",
    "multithreading": "bug-risk",
    "performance": "performance",
    "security": "security",
}
# Display names PMD writes into SARIF (rule.properties.ruleset) -> PMD category.
PMD_BY_DISPLAY = {
    "best practices": "bestpractices",
    "code style": "codestyle",
    "design": "design",
    "documentation": "documentation",
    "error prone": "errorprone",
    "multithreading": "multithreading",
    "performance": "performance",
    "security": "security",
}
COMPLEXITY_RULES = frozenset({
    "AvoidDeeplyNestedIfStmts", "CognitiveComplexity", "CouplingBetweenObjects", "CyclomaticComplexity",
    "ExcessiveClassLength", "ExcessiveImports", "ExcessiveMethodLength", "ExcessiveParameterList",
    "ExcessivePublicCount", "GodClass", "NcssCount", "NPathComplexity", "StdCyclomaticComplexity",
    "ModifiedCyclomaticComplexity", "SwitchDensity", "TooManyFields", "TooManyMethods",
})
UNUSED_RULES = frozenset({
    "UnnecessaryImport", "UnnecessaryWarningSuppression", "UnusedAssignment", "UnusedFormalParameter",
    "UnusedImports", "UnusedLabel", "UnusedLocalVariable", "UnusedPrivateField", "UnusedPrivateMethod",
    "DuplicateImports", "DontImportJavaLang", "ImportFromSamePackage",
})
# Best-practice rules about structure and API choice rather than likely defects.
DESIGN_BESTPRACTICES = frozenset({
    "AbstractClassWithoutAbstractMethod", "ConstantsInInterface", "ForLoopCanBeForeach", "ForLoopVariableCount",
    "ImplicitFunctionalInterface", "LooseCoupling", "MissingOverride", "OneDeclarationPerLine",
    "ReplaceEnumerationWithIterator", "ReplaceHashtableWithMap", "ReplaceJavaUtilVector", "ReplaceVectorWithList",
    "SystemPrintln", "AvoidPrintStackTrace", "UseCollectionIsEmpty", "UseStandardCharsets", "UseTryWithResources",
    "UseVarargs", "UseEnumCollections", "LabeledStatement", "AvoidReassigningParameters",
    "AvoidReassigningLoopVariables", "AvoidReassigningCatchVariables", "DoubleBraceInitialization",
    "SimplifiableTestAssertion", "UnnecessaryVarargsArrayCreation", "JUnitJupiterTestShouldBePackagePrivate",
    "JUnit4SuitesShouldUseSuiteAnnotation", "UnitTestShouldUseAfterAnnotation", "UnitTestShouldUseBeforeAnnotation",
    "UnitTestShouldUseTestAnnotation", "UnitTestAssertionsShouldIncludeMessage", "UnitTestContainsTooManyAsserts",
    "ControlFlowInTest", "ExhaustiveSwitchHasDefault",
})
PERFORMANCE_RULES = frozenset({"AccessorClassGeneration", "AccessorMethodGeneration", "AvoidStringBufferField"})
SECURITY_RULES = frozenset({"AvoidUsingHardCodedIP", "HardCodedCryptoKey", "InsecureCryptoIv", "AvoidUsingNativeCode"})

PARSE_ERROR = "parse-error"
_PARSE_MARKERS = ("ParseException", "LexException", "TokenMgrError", "Parse exception", "Lexical error")
_LINE_COL = re.compile(r"at line (\d+), column (\d+)")
_FINISHED = re.compile(r"Found (?:no|\d+) violations?")


def category_of(rule: str, pmd_category: str = "") -> str:
    """lintagg category of a PMD rule, given the PMD category it belongs to (empty when unknown)."""
    if rule in COMPLEXITY_RULES:
        return "complexity"
    if rule in UNUSED_RULES:
        return "unused"
    if rule in SECURITY_RULES:
        return "security"
    if rule in PERFORMANCE_RULES:
        return "performance"
    if pmd_category == "bestpractices" and rule in DESIGN_BESTPRACTICES:
        return "design"
    return CATEGORY_BY_PMD.get(pmd_category, "other")


def severity_of(priority: int) -> str:
    """PMD priority 1-2 -> error, 3 -> warning, 4-5 -> note.

    PMD 7.30's SARIF renderer uses the same mapping for ``level``; it is recomputed from the rule priority here so the
    severity does not depend on the renderer.
    """
    if priority <= 2:
        return "error"
    if priority == 3:
        return "warning"
    return "note"


def _rule_url(url: str) -> str:
    return url.replace("https://docs.pmd-code.org/snapshot/", DOCS_BASE).replace(
        "https://docs.pmd-code.org/latest/", DOCS_BASE)


def _clean_parse_message(text: str) -> str:
    first = (text or "").strip().splitlines()[0] if (text or "").strip() else "parse error"
    return re.sub(r"\s+in file '[^']*'", "", first)


def convert_sarif(doc: dict, ruleset: str, root: Path, rule_index: Optional[Dict[str, str]] = None,
                  log=None) -> List[Finding]:
    """Findings from a PMD SARIF report; processing errors on unparsable files become ``parse-error`` findings.

    ``rule_index`` maps rule names to their PMD category (from the PMD jar); without it the category is taken from
    the ruleset name PMD writes into the report.
    """
    rule_index = rule_index or {}
    priorities: Dict[str, int] = {}
    pmd_categories: Dict[str, str] = {}
    for run in doc.get("runs", []):
        for rule in run.get("tool", {}).get("driver", {}).get("rules", []):
            rid = rule.get("id", "")
            props = rule.get("properties", {}) or {}
            try:
                priorities[rid] = int(props.get("priority", 3))
            except (TypeError, ValueError):
                priorities[rid] = 3
            display = PMD_BY_DISPLAY.get(str(props.get("ruleset", "")).strip().lower(), "")
            pmd_categories[rid] = rule_index.get(rid) or display

    findings = parse_sarif(doc, "pmd", ruleset, root, lambda rid, _rule: category_of(rid, pmd_categories.get(rid, "")))
    for f in findings:
        f.severity = severity_of(priorities.get(f.rule, 3))
        f.rule_url = _rule_url(f.rule_url)

    # Processing errors are reported as tool execution notifications, not results.
    parse_results = []
    other_errors: Dict[str, int] = {}
    for run in doc.get("runs", []):
        for invocation in run.get("invocations", []) or []:
            for note in invocation.get("toolExecutionNotifications", []) or []:
                text = (note.get("message", {}) or {}).get("text", "")
                if not any(marker in text for marker in _PARSE_MARKERS):
                    kind = re.sub(r"\s+in file '[^']*'.*", "", (text.strip().splitlines() or ["unknown"])[0])[:120]
                    other_errors[kind] = other_errors.get(kind, 0) + 1
                    continue
                match = _LINE_COL.search(text)
                for location in note.get("locations", []) or []:
                    loc = json.loads(json.dumps(location))
                    region = loc.setdefault("physicalLocation", {}).setdefault("region", {})
                    if match:
                        region["startLine"], region["startColumn"] = int(match.group(1)), int(match.group(2))
                    parse_results.append({
                        "ruleId": PARSE_ERROR, "level": "warning",
                        "message": {"text": "PMD could not parse the file: " + _clean_parse_message(text)},
                        "locations": [loc],
                    })
    if parse_results:
        findings.extend(parse_sarif({"runs": [{"results": parse_results}]}, "pmd", ruleset, root,
                                    lambda _rid, _rule: "other"))
    if other_errors and log:
        kinds = ", ".join("%s (%d)" % (k, n) for k, n in sorted(other_errors.items(), key=lambda kv: (-kv[1], kv[0]))[:5])
        log("[pmd/%s] ignored %d processing error(s) other than parse errors: %s"
            % (ruleset, sum(other_errors.values()), kinds))
    return findings


def _sort_key(f: Finding):
    return (f.path, f.start_line, f.start_col, f.rule, f.message, f.end_line, f.severity, f.category, f.rule_url)


# --- tool installation and invocation -------------------------------------------------------------


def require_java() -> str:
    java = shutil.which("java")
    if not java:
        raise toolcache.ToolError("Java runtime not found on PATH; %s needs a 'java' executable (Java 11 or newer)"
                                  % "PMD and Checkstyle")
    return java


def install(cache: Path) -> Path:
    """Home directory of the pinned PMD distribution, downloading it into the cache on first use."""

    def _install(tmp: Path) -> None:
        archive = tmp / ("pmd-dist-%s-bin.zip" % PMD_VERSION)
        toolcache.download(PMD_URL, PMD_SHA256, archive)
        toolcache.unzip(archive, tmp)
        archive.unlink()

    home = toolcache.install_once(cache, "pmd-%s" % PMD_VERSION, _install) / ("pmd-bin-%s" % PMD_VERSION)
    if not (home / "lib").is_dir():
        raise toolcache.ToolError("PMD installation incomplete: %s" % home)
    return home


def java_rules(home: Path) -> Tuple[Dict[str, str], Set[Tuple[str, str]]]:
    """Java rules shipped with PMD: rule name -> PMD category, and every (category, name) a ruleset may reference.

    A deprecated name that only refers to a rule in another category maps to the category of the actual rule.
    """
    categories: Dict[str, str] = {}
    aliases: Dict[str, str] = {}
    available: Set[Tuple[str, str]] = set()
    jars = sorted((home / "lib").glob("pmd-java-*.jar"))
    if not jars:
        return categories, available
    with zipfile.ZipFile(str(jars[0])) as zf:
        for name in sorted(zf.namelist()):
            match = re.match(r"^category/java/(\w+)\.xml$", name)
            if not match:
                continue
            for rule in ET.fromstring(zf.read(name)).findall("{%s}rule" % RULESET_NS):
                rule_name = rule.get("name")
                if not rule_name:
                    continue
                available.add((match.group(1), rule_name))
                ref = rule.get("ref") or ""
                target = re.match(r"^category/java/(\w+)\.xml/\w+$", ref)
                if target:
                    aliases.setdefault(rule_name, target.group(1))
                elif ref:
                    aliases.setdefault(rule_name, match.group(1))
                else:
                    categories.setdefault(rule_name, match.group(1))
    for rule_name, category in sorted(aliases.items()):
        categories.setdefault(rule_name, category)
    return categories, available


def _run_pmd(ctx: ScanContext, home: Path, rulesets: Sequence[str], files: Sequence[SourceFile], ruleset: str) -> dict:
    file_list = ctx.work / "pmd-files.txt"
    file_list.write_text("".join(str(ctx.root / f.path) + "\n" for f in files), encoding="utf-8")
    report = ctx.work / "pmd.sarif"
    classpath = os.pathsep.join([str(home / "conf"), str(home / "lib" / "*")])
    cmd = [
        require_java(), PMD_HEAP, "-cp", classpath, "net.sourceforge.pmd.cli.PmdCli", "check",
        "--no-cache", "--no-progress", "--no-fail-on-violation", "--no-fail-on-error",
        "--encoding", "UTF-8", "--threads", str(max(1, ctx.jobs)),
        "--rulesets", ",".join(rulesets), "--format", "sarif", "--report-file", str(report),
        "--file-list", str(file_list), "--relativize-paths-with", str(ctx.root),
    ]
    # PMD exits with 1 both when it crashes and when it merely logged errors, such as the semantic errors it reports
    # for types it cannot resolve without an auxclasspath. Accept 1 only when PMD finished and wrote a valid report.
    proc = toolcache.run(cmd, cwd=ctx.work, timeout=ctx.timeout, ok_codes=(0, 1))
    output = (proc.stderr or "") + "\n" + (proc.stdout or "")
    if proc.returncode != 0:
        match = re.search(r"Cannot load ruleset \S+: ([^\n]*)", output)
        if match:
            detail = re.search(r"\^+ ([^\n]+)", output[match.end():])
            reason = "%s%s" % (match.group(1).strip(), " (%s)" % detail.group(1).strip() if detail else "")
            if ruleset == "repo":
                raise SkipRun("PMD %s cannot load the repository ruleset: %s" % (PMD_VERSION, reason))
            raise toolcache.ToolError("PMD cannot load the ruleset: %s" % reason)
        if not _FINISHED.search(output):
            raise toolcache.ToolError("PMD exited with %d: %s" % (proc.returncode, output.strip()[-2000:]))
    if not report.is_file():
        raise toolcache.ToolError("PMD wrote no report: %s" % output.strip()[-2000:])
    try:
        doc = json.loads(report.read_text(encoding="utf-8"))
    except ValueError as exc:
        raise toolcache.ToolError("PMD report is not valid JSON: %s" % exc)
    semantic = len(re.findall(r"^\[ERROR\] at ", output, flags=re.M))
    if semantic:
        ctx.log("[pmd/%s] PMD logged %d semantic error(s) about types it cannot resolve without the project's "
                "classpath; analysis continued" % (ruleset, semantic))
    return doc


# --- repository configuration --------------------------------------------------------------------


@dataclass
class RepoConfig:
    rulesets: List[Path]  # absolute paths of the repository's ruleset files
    source: str  # where the configuration was found, for the log
    exclude: List[str] = field(default_factory=list)  # globs of repository paths to leave out
    source_sets: Optional[Set[str]] = None  # Gradle/Maven source sets to analyse (None: every file)


def glob_to_regex(pattern: str) -> "re.Pattern":
    """Regex for a ``**``-style path glob (``**/`` matches any number of directories)."""
    out, i = [], 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif pattern.startswith("**", i):
            out.append(".*")
            i += 2
        elif pattern[i] == "*":
            out.append("[^/]*")
            i += 1
        elif pattern[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(pattern[i]))
            i += 1
    return re.compile("^" + "".join(out) + "$")


def yaml_list(text: str, keys: Sequence[str]) -> List[str]:
    """Items of the block list at ``keys`` in a simple YAML document (enough for ``.codacy.yaml``)."""
    stack: List[Tuple[int, str]] = []
    items: List[str] = []
    collecting = None
    for raw in text.splitlines():
        line = re.sub(r"\s+#.*$", "", raw.rstrip()) if not raw.lstrip().startswith("#") else ""
        if not line.strip():
            continue
        indent = len(line) - len(line.lstrip())
        stripped = line.strip()
        if collecting is not None:
            if stripped.startswith("- ") and indent >= collecting:
                items.append(stripped[2:].strip().strip("\"'"))
                continue
            collecting = None
        match = re.match(r"^([\w.-]+)\s*:\s*(.*)$", stripped)
        if not match:
            continue
        while stack and stack[-1][0] >= indent:
            stack.pop()
        stack.append((indent, match.group(1)))
        if [k for _, k in stack] == list(keys) and not match.group(2):
            collecting = indent
    return items


def codacy_excludes(root: Path, engine: str) -> List[str]:
    for name in (".codacy.yaml", ".codacy.yml"):
        path = root / name
        if path.is_file():
            text = path.read_text(encoding="utf-8", errors="replace")
            return yaml_list(text, ["exclude_paths"]) + yaml_list(text, ["engines", engine, "exclude_paths"])
    return []


def strip_gradle_comments(text: str) -> str:
    text = re.sub(r"/\*.*?\*/", " ", text, flags=re.S)
    return re.sub(r"(^|\s)//[^\n]*", r"\1", text)


def gradle_build_text(root: Path) -> str:
    """Comment-free text of the root Gradle build files, in a fixed order."""
    paths = [root / n for n in ("build.gradle", "build.gradle.kts")]
    gradle_dir = root / "gradle"
    if gradle_dir.is_dir():
        paths += sorted(p for p in gradle_dir.iterdir() if p.name.endswith((".gradle", ".gradle.kts")))
    return "\n".join(strip_gradle_comments(p.read_text(encoding="utf-8", errors="replace")) for p in paths if p.is_file())


def gradle_blocks(text: str, name_re: str) -> List[Tuple[str, str]]:
    """(captured suffix, body) of every ``<name> { ... }`` block whose name matches ``name_re`` (one group)."""
    blocks = []
    for match in re.finditer(r"(?<![\w.])%s\s*\{" % name_re, text):
        depth, i = 1, match.end()
        while i < len(text) and depth:
            depth += {"{": 1, "}": -1}.get(text[i], 0)
            i += 1
        blocks.append((match.group(1) or "", text[match.end():i - 1]))
    return blocks


def disabled_source_sets(text: str, tool: str) -> Set[str]:
    disabled = {m.group(1).lower() for m in re.finditer(r"\b%s(\w+)\.enabled\s*=\s*false" % tool, text)}
    for suffix, body in gradle_blocks(text, "%s(\\w+)" % tool):
        if re.search(r"\benabled\s*=\s*false", body):
            disabled.add(suffix.lower())
    return disabled


_SOURCE_SET = re.compile(r"^((?:(?!src/)[^/]+/)*)src/([^/]+)/java/")


def source_set_of(path: str) -> Optional[str]:
    match = _SOURCE_SET.match(path)
    return match.group(2).lower() if match else None


def _is_ruleset(path: Path) -> bool:
    try:
        return ET.parse(str(path)).getroot().tag in ("{%s}ruleset" % RULESET_NS, "ruleset")
    except (ET.ParseError, OSError):
        return False


def _quoted(text: str) -> List[str]:
    return [m.group(2) for m in re.finditer(r"([\"'])([^\"'$]+)\1", text)]


def find_repo_config(root: Path) -> Optional[RepoConfig]:
    """The target's own PMD configuration, or None."""
    gradle = gradle_build_text(root)
    if re.search(r"""id\s*\(?\s*["']pmd["']|apply\s+plugin\s*:\s*["']pmd["']""", gradle) or gradle_blocks(gradle, "pmd()"):
        paths: List[str] = []
        for _, body in gradle_blocks(gradle, "pmd()"):
            for match in re.finditer(r"ruleSetFiles\s*=\s*(?:rootProject\.|project\.)?files\(([^)]*)\)", body):
                paths += _quoted(match.group(1))
            for match in re.finditer(r"ruleSetConfig\s*=\s*resources\.text\.fromFile\(([^)]*)\)", body):
                paths += _quoted(match.group(1))
            for match in re.finditer(r"ruleSets\s*=\s*(?:\[|listOf\()([^\])]*)", body):
                paths += [p for p in _quoted(match.group(1)) if not p.startswith("category/")]
        rulesets = [root / p for p in paths if (root / p).is_file()]
        if rulesets:
            sets = {"main", "test"} - disabled_source_sets(gradle, "pmd")
            return RepoConfig(rulesets=rulesets, source="Gradle pmd plugin", source_sets=sets)

    pom = root / "pom.xml"
    if pom.is_file():
        text = pom.read_text(encoding="utf-8", errors="replace")
        if "maven-pmd-plugin" in text:
            paths = [p.strip() for p in re.findall(r"<ruleset>([^<]+)</ruleset>", text)]
            rulesets = [root / p for p in paths if (root / p).is_file()]
            if rulesets:
                sets = {"main", "test"} if re.search(r"<includeTests>\s*true", text) else {"main"}
                return RepoConfig(rulesets=rulesets, source="maven-pmd-plugin", source_sets=sets)

    candidates: List[Path] = []
    config_dir = root / "config" / "pmd"
    if config_dir.is_dir():
        candidates += sorted(p for p in config_dir.iterdir() if p.suffix == ".xml" and _is_ruleset(p))
    if not candidates:
        for name in ("pmd.xml", "pmd-ruleset.xml", "ruleset.xml", ".pmdruleset.xml", "pmd/ruleset.xml",
                     "pmd/pmd.xml", "config/pmd.xml", ".pmd/ruleset.xml"):
            path = root / name
            if path.is_file() and _is_ruleset(path):
                candidates.append(path)
                break
    if not candidates and (root / ".pmd").is_file():  # Eclipse PMD plugin settings
        try:
            ref = ET.parse(str(root / ".pmd")).getroot().findtext("ruleSetFile")
        except ET.ParseError:
            ref = None
        if ref and (root / ref.strip()).is_file():
            candidates.append(root / ref.strip())
    if candidates:
        return RepoConfig(rulesets=candidates, source=", ".join(str(p.relative_to(root)) for p in candidates),
                          exclude=codacy_excludes(root, "pmd"))
    return None


def prepare_ruleset(src: Path, dest: Path, available: Set[Tuple[str, str]]) -> Tuple[int, List[str]]:
    """Copy a repository ruleset to ``dest`` with what PMD cannot use here removed.

    Drops references to rules of other languages (only Java is analysed), references to Java rules this PMD version no
    longer has (rulesets written for PMD 6) and elements PMD 7 rejects inside a rule reference, and converts PMD 6
    ``|``-separated list properties to PMD 7's ``,``. Returns the number of remaining rule entries and a description
    of every change. Raises SkipRun when the ruleset needs custom rule classes.
    """
    ET.register_namespace("", RULESET_NS)
    try:
        tree = ET.parse(str(src))
    except ET.ParseError as exc:
        raise SkipRun("repository PMD ruleset %s is not valid XML: %s" % (src.name, exc))
    root = tree.getroot()
    ns = "{%s}" % RULESET_NS if root.tag.startswith("{") else ""
    changes: List[str] = []
    kept = 0
    for rule in list(root.findall(ns + "rule")):
        ref, cls = rule.get("ref"), rule.get("class")
        if cls:
            if not cls.startswith("net.sourceforge.pmd."):
                raise SkipRun("repository PMD ruleset %s needs custom rule class %s, which lintagg cannot supply"
                              % (src.name, cls))
            if rule.get("language", "java") != "java":
                root.remove(rule)
                continue
            kept += 1
            continue
        if not ref:
            continue
        single = re.match(r"^category/(\w+)/(\w+)\.xml/(\w+)$", ref)
        whole = re.match(r"^category/(\w+)/(\w+)\.xml$", ref)
        if single and single.group(1) != "java" or whole and whole.group(1) != "java":
            root.remove(rule)
            continue
        for child in list(rule):
            local = child.tag.split("}")[-1]
            if local not in _RULE_CHILDREN:
                rule.remove(child)
                changes.append("<%s> in %s" % (local, ref.rsplit("/", 1)[-1]))
        for prop in rule.iter(ns + "property"):
            name, value = prop.get("name") or "", prop.get("value")
            if value and _PIPE_LIST.match(value) and not name.lower().endswith(("pattern", "regex")):
                # PMD 6 separated list values with "|"; PMD 7 uses ",".
                prop.set("value", value.replace("|", ","))
                changes.append("'|' list separator in %s.%s (now ',')" % (ref.rsplit("/", 1)[-1], name))
        if single and (single.group(2), single.group(3)) not in available:
            root.remove(rule)
            changes.append(single.group(3))
            continue
        if not single and not whole and not ref.startswith(("rulesets/", "category/")):
            target = (src.parent / ref) if not os.path.isabs(ref) else Path(ref)
            if target.is_file():
                rule.set("ref", str(target.resolve()))
        kept += 1
    tree.write(str(dest), encoding="UTF-8", xml_declaration=True)
    return kept, sorted(set(changes))


class PmdBackend(Backend):
    name = "pmd"
    tool = "PMD"
    languages = ("java",)

    def run(self, ctx: ScanContext, ruleset: str, files: Sequence[SourceFile]) -> BackendOutput:
        if ruleset == "baseline":
            home = install(ctx.cache)
            rulesets, selected = [str(BASELINE)], list(files)
        elif ruleset == "repo":
            config = find_repo_config(ctx.root)
            if config is None:
                raise SkipRun("no PMD ruleset found (looked at Gradle/Maven PMD plugin settings, config/pmd/*.xml, "
                              "pmd.xml, ruleset.xml and .pmd)")
            home = install(ctx.cache)
            rulesets = []
            for number, src in enumerate(config.rulesets):
                dest = ctx.work / ("repo-ruleset-%d.xml" % number)
                kept, changes = prepare_ruleset(src, dest, java_rules(home)[1])
                if changes:
                    ctx.log("[pmd/repo] %s: adjusted %d entries for PMD %s: %s"
                            % (src.name, len(changes), PMD_VERSION, ", ".join(changes)))
                if kept:
                    rulesets.append(str(dest))
            if not rulesets:
                raise SkipRun("repository PMD ruleset (%s) has no Java rules PMD %s can run" % (config.source, PMD_VERSION))
            patterns = [glob_to_regex(g) for g in config.exclude]
            selected = [
                f for f in files
                if not any(p.match(f.path) for p in patterns)
                and (config.source_sets is None or source_set_of(f.path) in config.source_sets)
            ]
            if not selected:
                raise SkipRun("repository PMD configuration (%s) excludes every Java file" % config.source)
            ctx.log("[pmd/repo] using %s on %d files" % (config.source, len(selected)))
        else:
            raise SkipRun("unsupported ruleset %r" % ruleset)

        doc = _run_pmd(ctx, home, rulesets, selected, ruleset)
        findings = convert_sarif(doc, ruleset, ctx.root, java_rules(home)[0], ctx.log)
        findings.sort(key=_sort_key)
        return BackendOutput(tool_version=PMD_VERSION, findings=findings, files_analyzed=len(selected))


__all__ = ["PmdBackend", "convert_sarif", "category_of", "severity_of", "find_repo_config", "prepare_ruleset"]
