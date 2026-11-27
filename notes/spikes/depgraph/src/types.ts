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
}

/** `features.yml`: declared feature groups. Globs are picomatch patterns on repo-relative paths. */
export interface FeaturesFile {
    groups: Record<string, { name?: string; include: string[]; exclude?: string[] }>;
}
