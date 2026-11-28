/**
 * Shared contract of the depgraph spike. Every stage reads and writes these shapes.
 * All paths are repo-relative with forward slashes; a file's path is its id.
 * Every array in the output must be sorted deterministically (same repo => byte-identical graph.json).
 */
import type { IgnoreSummary } from './ignore.js';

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
    /** True when the file's leading comment block carries a generated-code marker ("auto-generated", "@generated",
     *  "DO NOT EDIT", ...); set by the scan. Generated files never get a feature group (bucket "generated"), and are
     *  left out of clustering, group colours and Heat rankings. Absent = hand-written. */
    generated?: true;
    /** Non-feature bucket of a file without a feature group, from fixed path and language rules; set by the group
     *  stage for every unassigned file (and only for those). */
    bucket?: Bucket;
}

/**
 * Non-feature buckets for files without a feature group, in display order; the rules that assign them, and the order
 * they are tried in, are in src/groups/buckets.ts.
 * generated = carries a generated-code marker; templates = exercise / code templates; ci = CI and deployment;
 * config = configuration and resources (Liquibase, YAML, XML, properties); scripts = build and helper scripts;
 * docs = documentation; tests = test files (FileNode.test) that no feature group claimed, for example test fixtures
 * and shared test helpers; other = anything else.
 */
export const BUCKETS = ['generated', 'templates', 'ci', 'config', 'scripts', 'docs', 'tests', 'other'] as const;
export type Bucket = (typeof BUCKETS)[number];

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

/**
 * Group metrics count production files only (tests excluded), so they agree with architecture.json; the group's test
 * files are counted separately in `tests`. Edges, cohesion and dependsOn / dependedOnBy use production-to-production
 * edges only.
 */
export interface GroupMetrics {
    /** Production files. */
    files: number;
    /** Production lines of code. */
    loc: number;
    /** Test files of the group and their lines of code. */
    tests: { files: number; loc: number };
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
    /** `loader`: assigned by the repository's `.tnil/group-loader.js` (or `--group-loader`). */
    source: 'declared' | 'inferred' | 'loader';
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
    /** Group-level cycles over production edges, each a list of group ids (strongly connected components with more
     *  than one group), sorted by first member. */
    cycles: string[][];
    /** Size of the largest group cycle: `groups` of `of` feature groups (0 when there is no cycle). */
    largestCycle: { groups: number; of: number };
    /** Sorted ids of files that belong to no group. */
    unassigned: string[];
    /** Unassigned files per bucket, in BUCKETS order; buckets without files are left out. */
    buckets: { id: Bucket; files: number; loc: number }[];
}

export interface Graph extends GroupResult {
    repo: { name: string; root: string; commit: string | null };
    files: FileNode[];
    edges: Edge[];
    unresolved: UnresolvedImport[];
    totals: { files: number; loc: Loc; languages: Record<string, { files: number } & Loc> };
    /** The modules the repository's developers declare (`modules/<repo>.yml`); absent without a modules file. */
    modules?: DeclaredModules;
    /** Feature groups compared with Louvain/Leiden groupings of the file graph; absent with --no-clustering. */
    clustering?: ClusteringResult;
    /** What the repository's ignore file (analysis/ignore/<repo>.yml) left out; absent without one. `files` holds only the kept files. */
    ignored?: IgnoreSummary;
    /** Which `.tnil/` configuration shaped the build; only present when a config dir, a group loader or a config override is in play. */
    config?: ConfigEcho;
}

/** The `.tnil/` configuration a build used: files with their origin and hash, the group loader's status, the
 *  config.yml keys that differ from the built-ins and the number of Fix-first items the config suppressed. */
export interface ConfigEcho {
    /** Repository-relative when inside the repository, else as given. */
    dir: string | null;
    files: Record<string, { path: string; origin: string; sha256: string }>;
    loader: { status: 'none' | 'ran' | 'skipped-untrusted'; sha256?: string; assigned?: number; excluded?: number };
    /** Sorted dotted config.yml keys whose value differs from the built-in. */
    overrides: string[];
    suppressed: number;
}

/** `modules.yml`: how the developers split the repository. See modules/README.md. */
export interface ModulesFile {
    source?: { file: string; line?: number; quote?: string };
    note?: string;
    modules: { name: string; scope: string[]; module: string }[];
    aliases?: Record<string, string>;
    /** Shared kernel modules everybody may use (e.g. core); depending on them says nothing about where a file belongs (drift). */
    shared?: string[];
}

export interface DeclaredModules {
    /** Path of the modules file as given. */
    file: string;
    source: ModulesFile['source'] | null;
    note: string | null;
    /** Sorted module names. */
    modules: string[];
    /** Files that belong to a module. */
    assigned: number;
    /** Files assigned by each entry of the file, in file order. */
    entries: { name: string; files: number }[];
    /** Module per file, aligned with Graph.files; null = no module. */
    assignment: (string | null)[];
    /** Name of the entry that assigned the file (its part, e.g. server or client), aligned with Graph.files; null = no module. */
    part: (string | null)[];
    /** Layer of the file: the folder directly below its module root ("web", "service", ...), "(root)" for a file in the
     *  module root itself, aligned with Graph.files; null = no module. */
    layer: (string | null)[];
    /** Shared kernel modules (the file's `shared` list), sorted. */
    shared: string[];
}

/** One way of grouping the clustered files, compared with the others in ClusteringResult.pairs. */
export interface GroupingSummary {
    id: 'louvain' | 'leiden' | 'modules' | 'features';
    /** calculated = community detection; declared = the developers' modules; features = depgraph's feature groups. */
    kind: 'calculated' | 'declared' | 'features';
    name: string;
    /** Distinct groups among the clustered files. */
    groups: number;
    /** Clustered files that have a group in this grouping. */
    labelled: number;
    /** Modularity on the clustered graph; files without a group count as one group each. */
    modularity: number;
}

/** Agreement between two groupings over the clustered files that have a group in both. */
export interface GroupingPair {
    a: GroupingSummary['id'];
    b: GroupingSummary['id'];
    files: number;
    nmi: number;
    ari: number;
    /** Present when the two groupings agree by construction rather than by evidence (for example both cut at the same
     *  folder level): a short plain-language reason. The viewer and README show "same by construction" instead of
     *  presenting the numbers as agreement. */
    byConstruction?: string;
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
    /** Every grouping of the clustered files (reference runs for the algorithms that ran), in a fixed order. */
    groupings: GroupingSummary[];
    /** Pairwise agreement between the groupings, in the order of `groupings`. */
    pairs: GroupingPair[];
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
