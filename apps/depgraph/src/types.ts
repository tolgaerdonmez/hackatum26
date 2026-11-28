/**
 * Shared contract of the depgraph spike. Every stage reads and writes these shapes.
 * All paths are repo-relative with forward slashes; a file's path is its id.
 * Every array in the output must be sorted deterministically (same repo => byte-identical graph.json).
 */

export interface Loc {
    code: number;
    comment: number;
    blank: number;
}

export interface FileNode {
    /** Repo-relative posix path, unique. */
    id: string;
    /** Language name, e.g. "Java", "TypeScript", "HTML". */
    lang: string;
    loc: Loc;
    /** True for test code (by path convention). */
    test: boolean;
    /** Id of the feature group the file belongs to; set by the group stage. Absent = unassigned. */
    group?: string;
}

/** A resolved file-to-file dependency. One edge per (from, to, line). */
export interface Edge {
    from: string;
    to: string;
    /** "import" = language import; "template" = Angular templateUrl/styleUrl(s); "http" = client call matched to a server endpoint. */
    kind: 'import' | 'template' | 'http';
    /** 1-based line in `from` where the dependency is declared. */
    line: number;
    /** The raw specifier as written, e.g. "app/exam/exam.service" or "de.tum.cit.aet.artemis.exam.domain.Exam". */
    spec: string;
}

/** An import that did not resolve to a file in the repo. */
export interface UnresolvedImport {
    from: string;
    spec: string;
    line: number;
    /** True when it clearly points outside the repo (npm package, JDK, third-party library). */
    external: boolean;
}

export interface ImportResult {
    edges: Edge[];
    unresolved: UnresolvedImport[];
}

export interface GroupMetrics {
    files: number;
    loc: number;
    /** LOC per language. */
    languages: Record<string, number>;
    /** File-level edges with both ends inside the group. */
    internalEdges: number;
    /** File-level edges leaving the group (to another group or unassigned files). */
    outgoingEdges: number;
    /** File-level edges entering the group. */
    incomingEdges: number;
    /** internalEdges / (internalEdges + outgoingEdges + incomingEdges); 0 when there are no edges. */
    cohesion: number;
    /** Number of distinct other groups this group depends on / is depended on by. */
    dependsOn: number;
    dependedOnBy: number;
}

export interface Group {
    /** Stable slug, e.g. "exam". */
    id: string;
    name: string;
    source: 'declared' | 'inferred';
    /** Sorted file ids. A file is in at most one group. */
    files: string[];
    /** Why this group exists: the declared globs, or the inference signals (matched directories, cluster info). */
    evidence: string[];
    metrics: GroupMetrics;
}

/** Aggregated dependency between two groups (from !== to). */
export interface GroupEdge {
    from: string;
    to: string;
    /** Number of file-level edges behind it. */
    weight: number;
    /** True when the reverse edge also exists or the edge is part of a longer cycle between groups. */
    inCycle: boolean;
}

export interface GroupResult {
    groups: Group[];
    groupEdges: GroupEdge[];
    /** Group-level cycles, each a list of group ids (strongly connected components with more than one group). */
    cycles: string[][];
    /** Sorted ids of files that belong to no group. */
    unassigned: string[];
}

export interface Graph extends GroupResult {
    repo: { name: string; root: string; commit: string | null };
    files: FileNode[];
    edges: Edge[];
    unresolved: UnresolvedImport[];
    totals: { files: number; loc: Loc; languages: Record<string, { files: number } & Loc> };
    /** Feature groups compared with Louvain/Leiden groupings of the file graph; absent with --no-clustering. */
    clustering?: ClusteringResult;
}

/** Mean, minimum and maximum of a measure over seeds or seed pairs, rounded to 4 decimals. */
export interface Spread { mean: number; min: number; max: number }

export interface ClusterRun {
    seed: number;
    clusters: number;
    modularity: number;
    /** Agreement with the feature groups, over files that have a group. */
    nmi: number;
    ari: number;
}

export interface ClusteringAlgorithm {
    algorithm: 'louvain' | 'leiden';
    /** npm package and version that ran it. */
    library: string;
    status: 'ok' | 'skipped' | 'failed';
    reason: string;
    runs: ClusterRun[];
    /** Seed of the run with the highest modularity (lowest seed on ties); the rest of this entry describes that run. */
    referenceSeed: number;
    clusters: number;
    modularity: number;
    vsGroups: { nmi: Spread | null; ari: Spread | null };
    /** Pairwise agreement between the runs of different seeds; null with one seed. */
    stability: { pairs: number; ari: Spread; nmi: Spread } | null;
    /** Clusters numbered 1.. by size: [group id or "(unassigned)", files, share of the cluster], largest first. */
    composition: { cluster: number; size: number; purity: number; groups: [string, number, number][] }[];
    /** Groups by size: [cluster, files, share of the group], largest first. */
    groups: { group: string; size: number; clusters: [number, number, number][] }[];
    /** Reference cluster per file, aligned with Graph.files; 0 = file not in the clustered graph. */
    membership: number[];
}

export interface ClusteringResult {
    /** Which files and edges form the clustered graph, and the seeds used. */
    scope: { tests: boolean; kinds: Edge['kind'][]; seeds: number[] };
    graph: {
        /** Files with at least one dependency in scope. */
        nodes: number;
        /** Undirected file pairs; weight = 1, or 2 when both files depend on each other. */
        edges: number;
        totalWeight: number;
        /** Files in scope without any dependency, left out. */
        unconnected: number;
        /** Nodes that belong to a feature group: the files NMI, ARI and the group tables are computed on. */
        grouped: number;
    };
    /** The feature groups as a grouping of the same nodes (unassigned files count as one group each for modularity). */
    groups: { count: number; modularity: number };
    algorithms: ClusteringAlgorithm[];
}

/** `features.yml`: declared feature groups. Globs are picomatch patterns on repo-relative paths. */
export interface FeaturesFile {
    groups: Record<string, { name?: string; include: string[]; exclude?: string[] }>;
}

/*
 * Lint aggregator result file (`findings.json`, schema_version 1), as written by apps/lint-aggregator.
 * Only the fields depgraph reads are typed; see apps/lint-aggregator/README.md for the full schema.
 */

export type LintSeverity = 'error' | 'warning' | 'note';

export interface LintRun {
    backend: string;
    ruleset: string;
    status: 'ok' | 'skipped' | 'failed';
    tool: string;
    tool_version: string;
    reason: string;
    files_analyzed: number;
    finding_count: number;
}

export interface LintFinding {
    backend: string;
    ruleset: string;
    rule: string;
    severity: LintSeverity;
    category: string;
    /** Repo-relative posix path, same convention as FileNode.id. */
    path: string;
    start_line: number | null;
    end_line: number | null;
    message: string;
    rule_url: string;
    is_test: boolean;
}

export interface LintFileMetric {
    path: string;
    language: string;
    nloc: number | null;
}

export interface FindingsFile {
    schema_version: 1;
    target: { name: string; commit: string | null; remote_url: string | null };
    /** Discovered source files per lint aggregator language. */
    source_files: Record<string, number>;
    runs: LintRun[];
    file_metrics: LintFileMetric[];
    findings: LintFinding[];
}
