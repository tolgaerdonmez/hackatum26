/**
 * Shapes of the architecture layer: repo-declared rules, layer 1 graph, history and class-level metrics and the
 * "Fix first" ranking. Files are referenced by their index in `Graph.files` (the same order as the viewer data).
 * Every list is sorted deterministically, so the same checkout, findings and rules give byte-identical output.
 */
import type { DriftResult, DriftType } from '../drift/index.js';

/** `rules/<repo>.yml`: the repository's own architecture rules, as stated by the repository. */
export interface RulesFile {
    rules: RuleSpec[];
}

/** Where the repository states the rule. */
export interface RuleSource {
    /** Repo-relative path of the file that states or enforces the rule. */
    file: string;
    line?: number;
    quote?: string;
}

interface RuleBase {
    id: string;
    name: string;
    source?: RuleSource;
    note?: string;
    /** Edge kinds the rule applies to (default: import). */
    edgeKinds?: ('import' | 'template' | 'http')[];
}

/**
 * Module access: a file in module X may use a file in another module Y only when the target sits in one of Y's
 * allowed layers (sub-packages). Module and layer come from named groups of the `module` regex on the path.
 */
export interface ModuleAccessRule extends RuleBase {
    kind: 'module-access';
    /** Picomatch globs: files the rule covers, as importer and as target. */
    scope: string[];
    /** Regex with named groups `module` and optionally `layer` (absent = the module root, never allowed). */
    module: string;
    /** Layers other modules may use. */
    allow: string[];
    /** Modules everyone may use in full (shared kernel); never counted as targets. */
    shared?: string[];
    /** Modules for which the repository has an enforcing check; violations elsewhere are an enforcement gap. */
    enforcedFor?: string[];
}

/** Forbidden dependency: no file matching `from` may depend on a file matching `to` (dependency-cruiser style). */
export interface ForbiddenRule extends RuleBase {
    kind: 'forbidden';
    from: string[];
    to: string[];
    /** Files excluded from `from` (e.g. tests). */
    except?: string[];
}

export type RuleSpec = ModuleAccessRule | ForbiddenRule;

/** One violating dependency (one edge = one import line). */
export interface Violation {
    from: number;
    to: number;
    line: number;
}

/** A code location of a Fix-first item: a line, or the range `line`..`end`, with what it shows and its code. */
export interface Location extends Violation {
    /** Last line of the range (inclusive) when the location is a range. */
    end?: number;
    /** What the location shows, as a short phrase ("most complex function `run`, complexity 31"). */
    note?: string;
    /** The code at the location, from line `start` (added for the first locations of an item; see arch/evidence.ts). */
    snippet?: { start: number; lines: string[] };
}

/** Violations of one rule between two modules (or the single pair "from globs -> to globs" of a forbidden rule). */
export interface ViolationPair {
    from: string;
    to: string;
    /** Distinct (importing file, target file) pairs. */
    filePairs: number;
    /** Violating import lines. */
    imports: number;
    /** True when the target module has an enforcing check in the repository (module-access with enforcedFor). */
    enforced: boolean | null;
    /** Every violating import, sorted by importing file and line. */
    violations: Violation[];
}

export interface RuleResult {
    id: string;
    name: string;
    kind: RuleSpec['kind'];
    source: RuleSource | null;
    note: string | null;
    /** Human-readable statement of what is allowed, e.g. "api, domain, dto; shared: core". */
    allows: string;
    /** Files in the rule's scope. */
    files: number;
    modules: number;
    filePairs: number;
    imports: number;
    /** Violations whose target module has no enforcing check (null when the rule names no enforcedFor). */
    unenforcedImports: number | null;
    enforcedFor: string[] | null;
    pairs: ViolationPair[];
}

export interface GroupArch {
    /** Production code files in the group. */
    files: number;
    /** Afferent coupling: distinct production code files outside the group that depend on it. */
    ca: number;
    /** Efferent coupling: distinct production code files outside the group it depends on. */
    ce: number;
    /** Ce / (Ca + Ce); null without external edges. */
    instability: number | null;
    /** Abstract files (only interfaces / abstract classes) / code files with a type declaration. */
    abstractness: number | null;
    /** |A + I - 1|; null when either is null. */
    distance: number | null;
    /** min(Ca, Ce). */
    hub: number;
    /** Group ids this group depends on / is depended on by. */
    dependsOn: number;
    dependedOnBy: number;
}

export interface MutualPair {
    a: number;
    b: number;
    /** File edges a -> b and b -> a. */
    ab: number;
    ba: number;
    /** The weaker direction: cutting it breaks the mutual dependency. */
    cutFrom: number;
    cutTo: number;
    /** Every import in the weaker direction (the cut), sorted by file and line. */
    cut: Violation[];
}

export interface CouplingPair {
    a: number;
    b: number;
    /** Commits in the window that changed both. */
    shared: number;
    /** shared / mean(revisions of a, revisions of b). */
    degree: number;
}

export interface HistoryMeta {
    months: number;
    /** Window, ISO dates, anchored at the HEAD commit (not the wall clock). */
    since: string;
    until: string;
    /** Start dates (UTC) of the window's monthly buckets, oldest first: bucket 0 starts at `since`, the last ends at `until`. */
    buckets: string[];
    commits: number;
    authors: number;
    /** True when the clone is shallow and its history starts after `since`. */
    truncated: boolean;
    /** Commits that touched more files than this are left out of change coupling. */
    maxCommitFiles: number;
    minShared: number;
    minDegree: number;
    /** Weight of a file's creation lines in `files.churnScore` (0..1). */
    newFileWeight: number;
}

export interface GodClass {
    file: number;
    line: number;
    wmc: number | null;
    atfd: number | null;
    tcc: number | null;
}

export type FixKind = 'hotspot' | 'boundary' | 'cycle' | 'coupling' | 'drift' | 'agent';

/** rule-check: a registry rule violation (no model); review: a reviewer's finding on code a signal or rule pointed at;
 *  agent-discovered: a reviewer's finding no signal candidate and no rule violation pointed at; reference: a gap between
 *  the code and the reference architecture of arch-reference-agent that no arch-agent finding covers. */
export type AgentFindingOrigin = 'rule-check' | 'review' | 'agent-discovered' | 'reference';

/** Which side of arch-reference-agent's compare phase a ranked finding comes from. */
export type AgentFindingSource = 'arch-agent' | 'reference' | 'both';

export interface AgentFinding {
    id: string;
    origin: AgentFindingOrigin;
    kind: string;
    ruleId?: string;
    ruleOrigin?: string;
    title: string;
    explanation: string;
    suggestedFix: string;
    confidence: number;
    score: number;
    rank: number;
    file?: number;
    group?: number;
    pair?: [number, number];
    at: Violation[];
    confirmedBy?: string[];
    confirms?: string[];
    moreLocations?: number;
    /** Dossier candidate the reviewer answered with this finding, its verdict and the signals that named the candidate. */
    candidate?: string;
    verdict?: string;
    signals?: string[];
    /** arch-reference-agent ranked findings: the side it comes from, impact and effort as the compare agent judged them. */
    source?: AgentFindingSource;
    impact?: string;
    effort?: string;
}

export interface AgentSummary {
    findings: AgentFinding[];
    counts: {
        total: number;
        ruleCheck: number;
        /** Reviewer findings, agent-discovered ones included. */
        review: number;
        /** Reviewer findings no signal candidate and no rule violation pointed at. */
        discovered: number;
        /** Reviewer findings that answer a dossier candidate. */
        verdicts: number;
        files: number;
        unmatched: number;
        commentOnly: number;
        ignored: number;
        /** Ranked findings of arch-reference-agent that only the reference architecture raised. */
        reference?: number;
    };
}

export interface FixItem {
    kind: FixKind;
    /** activity x badness, each in 0..1: where the problem sits. */
    score: number;
    activity: number;
    badness: number;
    /** Impact, 0..1: how widely the code is used (fan-in, module Ca or size). Shown next to the score, not part of it. */
    reach: number;
    title: string;
    /** Why it is ranked here, in one line. */
    why: string;
    /** Graph target: a file, a group, or a group pair. */
    file?: number;
    group?: number;
    pair?: [number, number];
    /** What to do about it, in one sentence that names the code to change. */
    action: string;
    /** Code locations behind the item (first few), file index and line; ranges, notes and code once evidence is added. */
    at: Location[];
    /** Drift items: the kind of drift and its index into the primary grouping's drift findings. */
    drift?: { type: DriftType; index: number };
    /** Other items on the same line of the same file, merged into this one (other analyses that found the problem). */
    also?: { kind: FixKind; title: string; score: number; agentId?: string; origin?: AgentFindingOrigin }[];
    /** Agent items: details from arch-agent's findings.json. */
    agent?: {
        id: string;
        origin: AgentFindingOrigin;
        kind: string;
        ruleId?: string;
        rank: number;
        confidence?: number;
        explanation: string;
        suggestedFix: string;
        confirmedBy?: string[];
        confirms?: string[];
        candidate?: string;
        verdict?: string;
        signals?: string[];
        source?: AgentFindingSource;
        impact?: string;
        effort?: string;
    };
}

/** Everything the architecture layer computed; written to architecture.json and (column-oriented) to the viewer. */
export interface ArchResult {
    /** Hosted source URL base (`https://github.com/o/r/blob/<commit>/`), or null. */
    sourceBase: string | null;
    /** Population of the per-file metrics: production code files (not tests, code languages). */
    codeFiles: number;
    files: {
        prod: boolean[];
        fanIn: number[];
        fanOut: number[];
        hub: number[];
        abstract: boolean[];
        /** Size of the file's import cycle (1 = none). */
        cycle: number[];
        revisions: number[];
        /** Changed lines in the window: added + deleted. */
        churn: number[];
        /** Lines the file was created with in the window (0 when older), and churn with those lines down-weighted. */
        created: number[];
        churnScore: number[];
        added: number[];
        deleted: number[];
        /** Changed lines per bucket of `history.buckets` (sums to churn), null for files without changed lines in the window. */
        churnSeries: (number[] | null)[];
        authors: number[];
        /** Revisions by the main author / revisions; 0 without revisions. */
        mainShare: number[];
        /** Complexity used for hotspots: lizard sum of CCN when present, otherwise lines of code. */
        complexity: number[];
        maxCcn: number[];
        functions: number[];
        /** hotspot = percentile(revisions) x percentile(complexity), 0..1. */
        hotspot: number[];
        violationsOut: number[];
        violationsIn: number[];
        /** Index into `fixFirst` of the file's own hotspot item, -1 when none. */
        fixRank: number[];
    };
    complexitySource: 'lizard' | 'loc';
    groups: GroupArch[];
    repo: {
        /** Share of production code files an average file can reach (transitive closure incl. itself). */
        propagationCost: number;
        byLanguage: Record<string, { files: number; propagationCost: number }>;
        largestCycle: number;
        filesInCycles: number;
        mutualPairs: number;
        /** Sum of the weaker directions over all mutual group pairs. */
        cutImports: number;
    };
    mutual: MutualPair[];
    rules: RuleResult[];
    history: HistoryMeta | null;
    coupling: CouplingPair[];
    godClasses: GodClass[];
    /** Findings that look like duplication (CPD and similar), per file; empty when no backend reports them. */
    duplication: { file: number; count: number }[];
    fixFirst: FixItem[];
    /** Layer 1 group metrics over the developers' declared modules (names as in Graph.modules); null without a modules file. */
    modules: { names: string[]; groups: GroupArch[]; mutual: MutualPair[]; cutImports: number } | null;
    /** Grouping drift (src/drift/); null without clustering. */
    drift: DriftResult | null;
    /** Findings imported from arch-agent's findings.json (--agent-findings); null when omitted. */
    agent: AgentSummary | null;
    /** Fix first items removed by `.tnil/config.yml` suppressions, by reason (most first, then reason); only present when any. */
    suppressed?: { count: number; byReason: { reason: string; count: number }[] };
}
