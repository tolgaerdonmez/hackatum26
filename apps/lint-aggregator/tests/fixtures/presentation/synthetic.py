"""Deterministic synthetic scan results for the aggregation, summary and report tests."""

import random
from typing import List, Optional, Sequence

from lintagg.files import is_test_path, language_of
from lintagg.model import FileMetric, Finding, RunInfo, ScanResult, Target, finding_sort_key

HOSTILE = '</script><script>alert(1)</script> "quotes" \'single\' <!-- comment -->  line para & amp'

RULES = {
    "eslint": [
        ("@typescript-eslint/no-unused-vars", "unused", "warning"),
        ("no-console", "style", "note"),
        ("eqeqeq", "bug-risk", "error"),
        ("@typescript-eslint/no-explicit-any", "design", "warning"),
        ("complexity", "complexity", "warning"),
    ],
    "pmd": [
        ("UnusedPrivateField", "unused", "warning"),
        ("GodClass", "design", "error"),
        ("AvoidCatchingGenericException", "bug-risk", "warning"),
        ("CommentRequired", "documentation", "note"),
    ],
    "checkstyle": [
        ("LineLength", "style", "note"),
        ("MagicNumber", "style", "note"),
        ("JavadocMethod", "documentation", "note"),
        ("IllegalCatch", "bug-risk", "warning"),
    ],
    "lizard": [("CyclomaticComplexity", "complexity", "warning"), ("FunctionLength", "complexity", "note")],
}
RULE_URLS = {
    "eslint": "https://eslint.org/docs/latest/rules/%s",
    "pmd": "https://pmd.github.io/pmd/pmd_rules_java.html#%s",
    "checkstyle": "https://checkstyle.org/checks/%s.html",
}

DEFAULT_PATHS = sorted(
    ["src/main/java/de/tum/app/%s/%s/C%d.java" % (m, layer, i)
     for m in ("exam", "exercise", "core", "quiz", "iris", "lecture")
     for layer in ("service", "web", "domain") for i in range(6)]
    + ["src/test/java/de/tum/app/%s/C%dTest.java" % (m, i) for m in ("exam", "exercise", "core") for i in range(5)]
    + ["src/main/webapp/app/%s/%s/c%d.component.ts" % (m, sub, i)
       for m in ("exam", "exercise", "shared", "admin", "course") for sub in ("manage", "overview") for i in range(5)]
    + ["src/main/webapp/app/%s/c%d.component.spec.ts" % (m, i) for m in ("exam", "shared") for i in range(4)]
    + ["supporting_scripts/tool.js", "build.gradle.kts", "Main.java"]
)


def make_result(
    n_findings: int = 400,
    seed: int = 7,
    paths: Optional[Sequence[str]] = None,
    with_repo: bool = True,
    remote: str = "https://github.com/example/app",
    commit: str = "0123456789abcdef0123456789abcdef01234567",
    hostile: bool = False,
) -> ScanResult:
    rnd = random.Random(seed)
    paths = sorted(paths or DEFAULT_PATHS)
    java = [p for p in paths if language_of(p) in ("java", "kotlin")]
    web = [p for p in paths if language_of(p) in ("typescript", "javascript")]
    metric_paths = [p for i, p in enumerate(paths) if language_of(p) and i % 5 != 4]  # 80 % have metrics

    metrics: List[FileMetric] = []
    for p in metric_paths:
        nloc = rnd.randint(5, 900)
        max_ccn = rnd.randint(1, 40)
        metrics.append(FileMetric(path=p, language=language_of(p) or "", nloc=nloc, functions=rnd.randint(1, 40),
                                  max_ccn=max_ccn, avg_ccn=round(rnd.uniform(1, max_ccn), 2), is_test=is_test_path(p)))

    plans = [("eslint", "baseline", web), ("pmd", "baseline", java), ("checkstyle", "baseline", java),
             ("lizard", "baseline", metric_paths)]
    if with_repo:
        plans.append(("eslint", "repo", web))
    findings: List[Finding] = []
    weights = [0.35, 0.3, 0.25, 0.1, 0.12][:len(plans)]
    for i in range(n_findings):
        backend, ruleset, pool = rnd.choices(plans, weights=weights)[0]
        if not pool:
            continue
        # A few files collect most findings, like real code.
        path = pool[min(int(rnd.paretovariate(1.2)) - 1, len(pool) - 1) * 7 % len(pool)]
        rule, category, severity = rnd.choice(RULES[backend])
        message = "%s at position %d" % (rule, rnd.randint(1, 20))
        if hostile and i % 50 == 0:
            message = HOSTILE
        url = RULE_URLS[backend] % rule if backend in RULE_URLS else ""
        findings.append(Finding(
            backend=backend, ruleset=ruleset, rule=rule, severity=severity, category=category, path=path,
            start_line=rnd.randint(0, 400), message=message, rule_url=url, is_test=is_test_path(path)))
    findings.sort(key=finding_sort_key)
    for i, f in enumerate(findings):
        f.fingerprint = "%016x" % i

    def count(b, r):
        return sum(1 for f in findings if f.backend == b and f.ruleset == r)

    runs = [
        RunInfo("checkstyle", "baseline", "ok", "checkstyle", "10.0", "", len(java), count("checkstyle", "baseline")),
        RunInfo("checkstyle", "repo", "failed", "checkstyle", "", "CalledProcessError: exit 254 <bad config>", len(java), 0),
        RunInfo("eslint", "baseline", "ok", "eslint", "9.0.0", "", len(web), count("eslint", "baseline")),
        RunInfo("lizard", "baseline", "ok", "lizard", "1.17", "", len(metric_paths), count("lizard", "baseline")),
        RunInfo("pmd", "baseline", "ok", "pmd", "7.0.0", "", len(java), count("pmd", "baseline")),
        RunInfo("pmd", "repo", "skipped", "pmd", "", "no PMD ruleset found in target"),
    ]
    if with_repo:
        runs.insert(3, RunInfo("eslint", "repo", "ok", "eslint", "9.0.0", "", len(web), count("eslint", "repo")))
    source_files = {}
    for p in paths:
        lang = language_of(p)
        if lang:
            source_files[lang] = source_files.get(lang, 0) + 1
    name = HOSTILE if hostile else "app"
    return ScanResult(target=Target(name=name, commit=commit, remote_url=remote), runs=runs, findings=findings,
                      file_metrics=sorted(metrics, key=lambda m: m.path), source_files=dict(sorted(source_files.items())))
