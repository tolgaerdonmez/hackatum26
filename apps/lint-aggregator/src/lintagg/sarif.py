"""Convert SARIF 2.1.0 documents to findings."""

import os
from pathlib import Path
from typing import Callable, Dict, List, Optional
from urllib.parse import unquote, urlparse

from .model import Finding

_LEVELS = {"error": "error", "warning": "warning", "note": "note", "none": "note"}

CategoryFn = Callable[[str, dict], str]  # (rule id, SARIF rule object or {}) -> category


def _relative(uri: str, root: Path, base: Optional[str]) -> Optional[str]:
    """Repository-relative path for an artifact URI, or None when it lies outside the root."""
    parsed = urlparse(uri)
    path = unquote(parsed.path if parsed.scheme == "file" else uri)
    if parsed.scheme == "file" and os.name == "nt":
        path = path.lstrip("/")
    if not os.path.isabs(path):
        path = os.path.join(base or str(root), path)
    rel = os.path.relpath(os.path.realpath(path), os.path.realpath(str(root)))
    if rel.startswith(".."):
        return None
    return rel.replace(os.sep, "/")


def parse_sarif(
    doc: dict,
    backend: str,
    ruleset: str,
    root: Path,
    category_of: CategoryFn,
    default_severity: str = "warning",
) -> List[Finding]:
    findings: List[Finding] = []
    for run in doc.get("runs", []):
        driver = run.get("tool", {}).get("driver", {})
        rules: Dict[str, dict] = {r.get("id", ""): r for r in driver.get("rules", [])}
        bases = {
            key: unquote(urlparse(val.get("uri", "")).path)
            for key, val in run.get("originalUriBaseIds", {}).items()
            if val.get("uri")
        }
        for result in run.get("results", []):
            rule_id = result.get("ruleId") or result.get("rule", {}).get("id") or "unknown"
            rule = rules.get(rule_id, {})
            level = result.get("level") or rule.get("defaultConfiguration", {}).get("level")
            severity = _LEVELS.get(level or "", default_severity)
            message = (result.get("message", {}).get("text") or "").strip()
            url = rule.get("helpUri", "")
            category = category_of(rule_id, rule)
            for location in result.get("locations", []) or [{}]:
                physical = location.get("physicalLocation", {})
                artifact = physical.get("artifactLocation", {})
                uri = artifact.get("uri")
                if not uri:
                    continue
                path = _relative(uri, root, bases.get(artifact.get("uriBaseId", "")))
                if path is None:
                    continue
                region = physical.get("region", {})
                start = int(region.get("startLine", 0) or 0)
                findings.append(
                    Finding(
                        backend=backend,
                        ruleset=ruleset,
                        rule=rule_id,
                        severity=severity,
                        category=category,
                        path=path,
                        start_line=start,
                        end_line=int(region.get("endLine", 0) or 0),
                        start_col=int(region.get("startColumn", 0) or 0),
                        message=message,
                        rule_url=url,
                    )
                )
    return findings
