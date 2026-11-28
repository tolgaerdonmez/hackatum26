"""Checkstyle backend: Java files checked in parallel batches, converted from SARIF."""

import json
import math
import re
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Set, Tuple

from .. import toolcache
from ..files import SourceFile
from ..model import Finding
from ..sarif import parse_sarif
from .base import Backend, BackendOutput, ScanContext, SkipRun
from .pmd import (codacy_excludes, disabled_source_sets, glob_to_regex, gradle_blocks, gradle_build_text,
                  require_java, source_set_of)

CHECKSTYLE_VERSION = "14.4.0"
CHECKSTYLE_URL = "https://github.com/checkstyle/checkstyle/releases/download/checkstyle-%s/checkstyle-%s-all.jar" % (
    CHECKSTYLE_VERSION, CHECKSTYLE_VERSION)
CHECKSTYLE_SHA256 = "c0a521e54eabd1ece4ff7bd84cf231b012615745ed3aa4fb27ab0ca73097250c"
CHECKSTYLE_HEAP = "-Xmx512m"
MAX_PARALLEL = 4  # concurrent Checkstyle JVMs per run
MIN_BATCH = 200  # files per JVM before another batch is worth its start-up time

BASELINE = Path(__file__).resolve().parent.parent / "rulesets" / "checkstyle" / "baseline.xml"
DOCTYPE = ('<!DOCTYPE module PUBLIC "-//Checkstyle//DTD Checkstyle Configuration 1.3//EN" '
           '"https://checkstyle.org/dtds/configuration_1_3.dtd">')

PARSE_ERROR = "parse-error"

# Check name (without the "Check" suffix) -> lintagg category; anything else is "style".
CATEGORY_BY_CHECK = {}
for _name in ("AnonInnerLength", "BooleanExpressionComplexity", "ClassDataAbstractionCoupling", "ClassFanOutComplexity",
              "CyclomaticComplexity", "ExecutableStatementCount", "FileLength", "JavaNCSS", "LambdaBodyLength",
              "MethodCount", "MethodLength", "NPathComplexity", "NestedForDepth", "NestedIfDepth", "NestedTryDepth",
              "OuterTypeNumber", "ParameterNumber", "RecordComponentNumber", "ReturnCount", "ThrowsCount"):
    CATEGORY_BY_CHECK[_name] = "complexity"
for _name in ("UnusedImports", "RedundantImport", "UnusedLocalVariable", "UnusedCatchParameterShouldBeUnnamed",
              "UnusedLambdaParameterShouldBeUnnamed"):
    CATEGORY_BY_CHECK[_name] = "unused"
for _name in ("AtclauseOrder", "InvalidJavadocPosition", "JavadocBlockTagLocation", "JavadocContentLocation",
              "JavadocLeadingAsteriskAlign", "JavadocMethod", "JavadocMissingLeadingAsterisk",
              "JavadocMissingWhitespaceAfterAsterisk", "JavadocPackage", "JavadocParagraph", "JavadocStyle",
              "JavadocTagContinuationIndentation", "JavadocType", "JavadocVariable", "MissingJavadocMethod",
              "MissingJavadocPackage", "MissingJavadocType", "NonEmptyAtclauseDescription", "RequireEmptyLineBeforeBlockTagGroup",
              "SingleLineJavadoc", "SummaryJavadoc", "WriteTag", "TodoComment"):
    CATEGORY_BY_CHECK[_name] = "documentation"
for _name in ("AvoidDoubleBraceInitialization", "CovariantEquals", "DefaultComesLast", "EmptyBlock", "EmptyCatchBlock",
              "EmptyStatement", "EqualsAvoidNull", "EqualsHashCode", "FallThrough", "HiddenField", "IllegalInstantiation",
              "InnerAssignment", "MissingSwitchDefault", "ModifiedControlVariable", "NoClone", "NoFinalizer",
              "StringLiteralEquality", "SuperClone", "SuperFinalize", "UnnecessarySemicolonAfterTypeMemberDeclaration",
              "ConstructorsDeclarationGrouping", "PatternVariableAssignment", "UnnecessaryNullCheckWithInstanceOf"):
    CATEGORY_BY_CHECK[_name] = "bug-risk"
for _name in ("DesignForExtension", "FinalClass", "HideUtilityClassConstructor", "IllegalCatch", "IllegalImport",
              "IllegalThrows", "IllegalType", "InterfaceIsType", "MagicNumber", "MutableException", "OneTopLevelClass",
              "SealedShouldHavePermitsList", "VisibilityModifier", "AbstractClassName", "InnerTypeLast"):
    CATEGORY_BY_CHECK[_name] = "design"
for _name in ("RegexpMultiline", "RegexpOnFilename", "RegexpSingleline", "RegexpSinglelineJava", "Regexp",
              "IllegalTokenText", "IllegalToken", "Header", "RegexpHeader", PARSE_ERROR):
    CATEGORY_BY_CHECK[_name] = "other"

_CONFIG_ERRORS = ("cannot initialize module", "unable to parse configuration stream", "has not been set",
                  "Unable to instantiate", "Property '", "Unable to find:", "Unable to create Root Module")


def check_name(rule_id: str) -> Tuple[str, str, str]:
    """(short check name, config id, documentation group) of a Checkstyle SARIF rule id.

    Rule ids look like ``com.puppycrawl.tools.checkstyle.checks.sizes.FileLengthCheck`` or, for a module with an
    ``id`` property, ``...AvoidStarImportCheck#noStars``.
    """
    rule_id, _, module_id = rule_id.partition("#")
    parts = rule_id.split(".")
    name = parts[-1]
    if name.endswith("Check") and len(name) > len("Check"):
        name = name[: -len("Check")]
    group = ""
    if rule_id.startswith("com.puppycrawl.tools.checkstyle.checks."):
        group = parts[-2] if len(parts) > 6 else "misc"
    return name, module_id, group


def category_of(name: str) -> str:
    return CATEGORY_BY_CHECK.get(name, "style")


def convert_sarif(doc: dict, ruleset: str, root: Path) -> List[Finding]:
    """Findings from a Checkstyle SARIF report; skipped unparsable files become ``parse-error`` findings."""
    findings = parse_sarif(doc, "checkstyle", ruleset, root, lambda rid, _rule: category_of(check_name(rid)[0]))
    for f in findings:
        name, module_id, group = check_name(f.rule)
        if name == "TreeWalker" and "parsing" in f.message:
            f.rule, f.category, f.severity = PARSE_ERROR, "other", "warning"
            f.message = "Checkstyle could not parse the file: " + re.sub(r"\s+while parsing file\s.*$", ".", f.message)
            continue
        f.rule = name + ("#" + module_id if module_id else "")
        f.rule_url = "https://checkstyle.org/checks/%s/%s.html" % (group, name.lower()) if group else ""
    return findings


def _sort_key(f: Finding):
    return (f.path, f.start_line, f.start_col, f.rule, f.message, f.end_line, f.severity, f.category, f.rule_url)


# --- tool installation and invocation -------------------------------------------------------------


def install(cache: Path) -> Path:
    """Path of the pinned Checkstyle jar, downloading it into the cache on first use."""
    jar_name = "checkstyle-%s-all.jar" % CHECKSTYLE_VERSION

    def _install(tmp: Path) -> None:
        toolcache.download(CHECKSTYLE_URL, CHECKSTYLE_SHA256, tmp / jar_name)

    jar = toolcache.install_once(cache, "checkstyle-%s" % CHECKSTYLE_VERSION, _install) / jar_name
    if not jar.is_file():
        raise toolcache.ToolError("Checkstyle installation incomplete: %s" % jar)
    return jar


@dataclass
class Group:
    """One configuration and the files it applies to."""

    config: Path
    files: List[SourceFile]
    properties: Dict[str, str] = field(default_factory=dict)


def batches(files: Sequence[SourceFile], workers: int) -> List[List[SourceFile]]:
    """Split files (kept in order) into at most ``workers`` contiguous batches of at least MIN_BATCH files."""
    count = max(1, min(workers, math.ceil(len(files) / MIN_BATCH)))
    size = math.ceil(len(files) / count) if files else 0
    return [list(files[i:i + size]) for i in range(0, len(files), size)] if files else []


def _argfile_line(path: str) -> str:
    return '"%s"\n' % path.replace("\\", "\\\\").replace('"', '\\"')


def _config_error(text: str) -> Optional[str]:
    """The most specific Checkstyle configuration error in ``text``, or None."""
    reasons = []
    for line in text.splitlines():
        if "CheckstyleException" in line and any(marker in line for marker in _CONFIG_ERRORS):
            reason = line.split("CheckstyleException:", 1)[-1].strip()
            if reason:
                reasons.append(reason)
    modules = [r for r in reasons if r.startswith("cannot initialize module")]
    if modules:
        return modules[-1]  # the innermost module, e.g. the custom check rather than TreeWalker
    return reasons[0] if reasons else None


def _run_batch(ctx: ScanContext, jar: Path, group: Group, files: List[SourceFile], tag: str, deadline: float,
               repo: bool) -> dict:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise toolcache.ToolError("timed out after %ss: checkstyle" % ctx.timeout)
    argfile = ctx.work / ("files-%s.txt" % tag)
    argfile.write_text("".join(_argfile_line(f.path) for f in files), encoding="utf-8")
    report = ctx.work / ("checkstyle-%s.sarif" % tag)
    cmd = [require_java(), CHECKSTYLE_HEAP, "-jar", str(jar), "-c", str(group.config), "-f", "sarif", "-o", str(report)]
    if group.properties:
        props = ctx.work / ("checkstyle-%s.properties" % tag)
        props.write_text("".join("%s=%s\n" % (k, v.replace("\\", "\\\\")) for k, v in sorted(group.properties.items())),
                         encoding="utf-8")
        cmd += ["-p", str(props)]
    cmd.append("@" + str(argfile))
    # The exit code is the number of errors found, so it says nothing about success.
    proc = toolcache.run(cmd, cwd=ctx.root, timeout=remaining, ok_codes=range(0, 256))
    output = (proc.stderr or "") + "\n" + (proc.stdout or "")
    if "CheckstyleException" in output or not report.is_file():
        reason = _config_error(output)
        if reason and repo:
            raise SkipRun("repository Checkstyle configuration cannot be used with Checkstyle %s: %s"
                          % (CHECKSTYLE_VERSION, reason))
        raise toolcache.ToolError("checkstyle failed: %s" % output.strip()[-2000:])
    try:
        return json.loads(report.read_text(encoding="utf-8"))
    except ValueError as exc:
        raise toolcache.ToolError("Checkstyle report is not valid JSON: %s" % exc)


def run_groups(ctx: ScanContext, jar: Path, groups: Sequence[Group], ruleset: str) -> List[Finding]:
    workers = max(1, min(ctx.jobs, MAX_PARALLEL))
    tasks = []
    for g_index, group in enumerate(groups):
        for b_index, batch in enumerate(batches(group.files, workers)):
            tasks.append((group, batch, "%d-%d" % (g_index, b_index)))
    deadline = time.monotonic() + ctx.timeout
    repo = ruleset == "repo"
    with ThreadPoolExecutor(max_workers=workers) as pool:
        docs = list(pool.map(lambda t: _run_batch(ctx, jar, t[0], t[1], t[2], deadline, repo), tasks))
    findings: List[Finding] = []
    for doc in docs:
        findings.extend(convert_sarif(doc, ruleset, ctx.root))
    findings.sort(key=_sort_key)
    return findings


# --- repository configuration --------------------------------------------------------------------


def _is_checkstyle_config(path: Path) -> bool:
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False
    return bool(re.search(r"<module\s+name\s*=\s*[\"']Checker[\"']", text))


def _suppressions_next_to(config: Path) -> Optional[Path]:
    for name in ("suppressions.xml", "checkstyle-suppressions.xml", "checkstyle_suppressions.xml"):
        if (config.parent / name).is_file():
            return config.parent / name
    return None


def _properties(root: Path, config: Path, config_dir: Optional[Path] = None) -> Dict[str, str]:
    props = {
        "config_loc": str(config_dir or config.parent),
        "basedir": str(root),
        "project.basedir": str(root),
    }
    suppressions = _suppressions_next_to(config)
    if suppressions:
        props["checkstyle.suppressions.file"] = str(suppressions)
    return props


def _gradle_file(body: str, key: str) -> Optional[str]:
    match = re.search(r"\b%s\s*=\s*(?:rootProject\.|project\.)?file\(\s*[\"']([^\"'$]+)[\"']\s*\)" % key, body)
    if not match:
        match = re.search(r"\b%s\s*=\s*resources\.text\.fromFile\(\s*[\"']([^\"'$]+)[\"']" % key, body)
    return match.group(1) if match else None


def find_repo_config(root: Path, files: Sequence[SourceFile]) -> Optional[Tuple[List[Group], str]]:
    """The target's own Checkstyle configuration as groups of (config, files), and where it was found; or None."""
    gradle = gradle_build_text(root)
    if re.search(r"""id\s*\(?\s*["']checkstyle["']|apply\s+plugin\s*:\s*["']checkstyle["']""", gradle) \
            or gradle_blocks(gradle, r"checkstyle()"):
        default_dir = root / "config" / "checkstyle"
        default_config, config_dir = default_dir / "checkstyle.xml", default_dir
        per_set: Dict[str, Path] = {}
        for suffix, body in gradle_blocks(gradle, r"checkstyle(\w*)"):
            path = _gradle_file(body, "configFile") or _gradle_file(body, "config")
            directory = _gradle_file(body, "configDirectory") or _gradle_file(body, "configDir")
            if suffix:
                if path:
                    per_set[suffix.lower()] = root / path
            else:
                if directory:
                    config_dir = root / directory
                    default_config = config_dir / "checkstyle.xml"
                if path:
                    default_config = root / path
        disabled = disabled_source_sets(gradle, "checkstyle")
        by_config: Dict[Path, List[SourceFile]] = {}
        for source in files:
            source_set = source_set_of(source.path)
            if source_set is None or source_set in disabled:
                continue
            config = per_set.get(source_set, default_config)
            if config.is_file():
                by_config.setdefault(config, []).append(source)
        if by_config:
            groups = [Group(c, by_config[c], _properties(root, c, config_dir)) for c in sorted(by_config)]
            return groups, "Gradle checkstyle plugin (%s)" % ", ".join(str(c.relative_to(root)) for c in sorted(by_config))

    pom = root / "pom.xml"
    if pom.is_file():
        text = pom.read_text(encoding="utf-8", errors="replace")
        match = re.search(r"<configLocation>\s*([^<\s]+)\s*</configLocation>", text)
        if "maven-checkstyle-plugin" in text and match and (root / match.group(1)).is_file():
            config = root / match.group(1)
            sets = {"main", "test"} if re.search(r"<includeTestSourceDirectory>\s*true", text) else {"main"}
            selected = [f for f in files if source_set_of(f.path) in sets]
            props = _properties(root, config)
            supp = re.search(r"<suppressionsLocation>\s*([^<\s]+)\s*</suppressionsLocation>", text)
            if supp and (root / supp.group(1)).is_file():
                props["checkstyle.suppressions.file"] = str(root / supp.group(1))
            if selected:
                return [Group(config, selected, props)], "maven-checkstyle-plugin (%s)" % match.group(1)

    for name in ("config/checkstyle/checkstyle.xml", "checkstyle.xml", ".checkstyle.xml", "config/checkstyle.xml",
                 "checkstyle/checkstyle.xml"):
        config = root / name
        if config.is_file() and _is_checkstyle_config(config):
            patterns = [glob_to_regex(g) for g in codacy_excludes(root, "checkstyle")]
            selected = [f for f in files if not any(p.match(f.path) for p in patterns)]
            if selected:
                return [Group(config, selected, _properties(root, config))], name
    return None


def prepare_config(src: Path, dest: Path) -> Path:
    """Copy a repository configuration so that unparsable files are reported instead of aborting the run.

    Also drops the Checker's ``cacheFile`` so Checkstyle never writes into the target. Returns the path to use.
    """
    try:
        tree = ET.parse(str(src))
    except ET.ParseError as exc:
        raise SkipRun("repository Checkstyle configuration %s is not valid XML: %s" % (src.name, exc))
    root = tree.getroot()
    for prop in list(root.findall("property")):
        if prop.get("name") == "cacheFile":
            root.remove(prop)
    for walker in root.iter("module"):
        if walker.get("name") != "TreeWalker":
            continue
        names = {p.get("name") for p in walker.findall("property")}
        for key, value in (("skipFileOnJavaParseException", "true"), ("javaParseExceptionSeverity", "warning")):
            if key not in names:
                prop = ET.Element("property", {"name": key, "value": value})
                walker.insert(0, prop)
    body = ET.tostring(root, encoding="unicode")
    dest.write_text('<?xml version="1.0" encoding="UTF-8"?>\n%s\n%s\n' % (DOCTYPE, body), encoding="utf-8")
    return dest


class CheckstyleBackend(Backend):
    name = "checkstyle"
    tool = "Checkstyle"
    languages = ("java",)

    def run(self, ctx: ScanContext, ruleset: str, files: Sequence[SourceFile]) -> BackendOutput:
        if ruleset == "baseline":
            jar = install(ctx.cache)
            groups = [Group(BASELINE, list(files))]
        elif ruleset == "repo":
            found = find_repo_config(ctx.root, files)
            if found is None:
                raise SkipRun("no Checkstyle configuration found (looked at the Gradle checkstyle plugin, "
                              "maven-checkstyle-plugin, config/checkstyle/checkstyle.xml and checkstyle.xml)")
            groups, source = found
            jar = install(ctx.cache)
            for number, group in enumerate(groups):
                group.config = prepare_config(group.config, ctx.work / ("repo-config-%d.xml" % number))
            ctx.log("[checkstyle/repo] using %s on %d files" % (source, sum(len(g.files) for g in groups)))
        else:
            raise SkipRun("unsupported ruleset %r" % ruleset)
        findings = run_groups(ctx, jar, groups, ruleset)
        return BackendOutput(tool_version=CHECKSTYLE_VERSION, findings=findings,
                             files_analyzed=sum(len(g.files) for g in groups))


__all__ = ["CheckstyleBackend", "convert_sarif", "category_of", "check_name", "find_repo_config", "prepare_config"]
