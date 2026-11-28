"""Shared test helpers."""

import subprocess
import tempfile
from pathlib import Path
from typing import Dict

from lintagg.backends.base import Backend, BackendOutput, SkipRun
from lintagg.model import Finding


def make_repo(files: Dict[str, str], git: bool = False) -> Path:
    """Create a temporary directory holding ``files`` (relative path -> content)."""
    root = Path(tempfile.mkdtemp(prefix="lintagg-test-"))
    for rel, content in files.items():
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    if git:
        for cmd in (["init", "-q"], ["add", "-A"],
                    ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init"]):
            subprocess.run(["git", "-C", str(root)] + cmd, check=True)
    return root


class FakeBackend(Backend):
    """Flags every line containing ``needle`` in files of its languages."""

    def __init__(self, name="fake", languages=("java",), needle="TODO", rulesets=("baseline", "repo"), fail=False, skip_repo=False):
        self.name, self.tool, self.languages, self.rulesets = name, name + "-tool", tuple(languages), tuple(rulesets)
        self.needle, self.fail, self.skip_repo = needle, fail, skip_repo

    def run(self, ctx, ruleset, files):
        if self.fail:
            raise RuntimeError("boom")
        if ruleset == "repo" and self.skip_repo:
            raise SkipRun("no configuration found")
        findings = []
        for source in files:
            for number, line in enumerate((ctx.root / source.path).read_text().splitlines(), 1):
                if self.needle in line:
                    findings.append(Finding(
                        backend=self.name, ruleset=ruleset, rule="no-" + self.needle.lower(), severity="warning",
                        category="style", path=source.path, start_line=number, message="found " + self.needle))
        return BackendOutput(tool_version="1.0", findings=findings)
