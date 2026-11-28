"""Backend interface. One subclass per static-analysis tool."""

from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, List, Optional, Sequence, Tuple

from ..files import SourceFile
from ..model import FileMetric, Finding


class SkipRun(Exception):
    """Raise from ``Backend.run`` when the run does not apply; the message becomes the reason."""


@dataclass
class ScanContext:
    root: Path  # absolute path of the target checkout; never write into it
    files: List[SourceFile]  # all discovered source files of the target
    cache: Path  # tool cache directory (see toolcache.install_once)
    work: Path  # empty scratch directory for this run, deleted afterwards
    jobs: int  # number of CPU cores the run may use
    timeout: float  # seconds allowed for the tool invocation
    log: Callable[[str], None] = print


@dataclass
class BackendOutput:
    tool_version: str
    findings: List[Finding] = field(default_factory=list)
    file_metrics: List[FileMetric] = field(default_factory=list)
    # Set when the backend analysed fewer files than it was given (for example a repo config's scope).
    files_analyzed: Optional[int] = None


class Backend:
    name: str = ""  # backend id used on the command line and in findings
    tool: str = ""  # human-readable tool name
    languages: Tuple[str, ...] = ()  # languages from files.LANGUAGE_BY_EXT this backend analyses
    rulesets: Tuple[str, ...] = ("baseline", "repo")  # rulesets this backend supports
    # Rulesets this backend runs with instead of the scan's (a .tnil per-tool override); None: the scan's.
    run_rulesets: Optional[Tuple[str, ...]] = None

    def select_files(self, ctx: ScanContext) -> List[SourceFile]:
        """Files this backend analyses. Override to narrow further."""
        return [f for f in ctx.files if f.language in self.languages]

    def run(self, ctx: ScanContext, ruleset: str, files: Sequence[SourceFile]) -> BackendOutput:
        """Analyse ``files`` with ``ruleset`` and return every finding the tool reports.

        Findings carry repository-relative paths and leave ``fingerprint`` and ``is_test`` unset.
        Raise ``SkipRun(reason)`` when the run does not apply (for example no repo configuration),
        and ``toolcache.ToolError`` (or any exception) when the tool cannot be installed or fails.
        """
        raise NotImplementedError
