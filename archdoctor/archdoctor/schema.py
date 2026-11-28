"""The data contract between pipeline stages and the dashboard.
Everything the pipeline produces is serialised from these types."""
from dataclasses import dataclass, field, asdict
from typing import Literal, Optional

NodeKind = Literal["module", "file", "class"]
EdgeType = Literal["imports", "calls", "co-changes", "rest"]
FindingType = Literal["cycle", "god-module", "layer-violation", "hotspot",
                      "change-coupling", "duplication", "optional-leak"]

@dataclass
class Node:
    id: str                      # e.g. "java:de.tum.cit.aet.artemis.exercise"
    kind: NodeKind
    lang: str                    # "java" | "ts" | "other"
    path: str
    parent: Optional[str] = None # id of containing node -> enables zoom levels
    loc: int = 0
    complexity: int = 0
    churn: int = 0               # lines added+deleted in the history window
    authors: int = 0
    metrics: dict = field(default_factory=dict)  # fan_in, fan_out, instability...

@dataclass
class Edge:
    src: str
    dst: str
    type: EdgeType
    weight: int = 1              # e.g. number of import statements / co-commits
    confidence: float = 1.0      # <1.0 for heuristic edges (REST matching)
    examples: list = field(default_factory=list)  # a few [src_file, dst_file] pairs as evidence

@dataclass
class Finding:
    id: str
    type: FindingType
    severity: float              # 0..1, deterministic
    nodes: list[str]
    evidence: dict = field(default_factory=dict)
    llm_verdict: Optional[str] = None      # "real" | "false-positive" | "intentional"
    explanation: Optional[str] = None
    suggested_action: Optional[str] = None
    score: float = 0.0           # final rank score (stage 7)

@dataclass
class Report:
    repo: str
    commit: str
    nodes: list[Node]
    edges: list[Edge]
    findings: list[Finding]
    health: dict = field(default_factory=dict)   # global + per-module 0..100

    def to_dict(self):
        return asdict(self)
