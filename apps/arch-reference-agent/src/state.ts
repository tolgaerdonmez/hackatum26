/**
 * Run state of the reference swarm. It extends arch-agent's RunState (on globalThis, so arch-agent's tracing extension
 * records every model and tool call of these sessions, with cost and the budget) with what the phases share.
 */
import { getRun, type RunState } from '../../arch-agent/src/run-state.ts';
import type { ModuleGraph } from './graph.ts';
import type { NoteItem, Proposal } from './notes.ts';

export type Role = 'orchestrator' | 'mapper' | 'reducer' | 'comparer' | 'assigner' | 'finder' | 'synthesizer';

/** The tools each role may call; the extension blocks every other call (the orchestrator has no reading tool at all). */
export const ROLE_TOOLS: Record<Role, string[]> = {
    orchestrator: ['dispatch_mappers'],
    mapper: ['list_files', 'read_file', 'search_code', 'ast_search', 'record_notes', 'record_proposal'],
    reducer: ['list_files', 'read_file', 'search_code', 'record_reference'],
    comparer: ['read_file', 'search_code', 'record_ranking'],
    assigner: ['record_assignment'],
    finder: ['record_findings'],
    synthesizer: ['read_file', 'search_code', 'record_ranking'],
};

export interface Group { id: string; modules: string[]; files: number; loc: number; brief: string; reads: number }

export interface Ack { group: string; notes: string; status: string }

/** What one session has seen and recorded. */
export interface SessionState {
    role: Role;
    group?: Group;
    /** "path:line" locations shown to the session by its reading tools: the only lines its records may cite. */
    seen: Set<string>;
    paths: Set<string>;
    /** Distinct files read, and searches made, against the allowance. */
    reads: Set<string>;
    searches: number;
    readLimit: number;
    searchLimit: number;
    items: NoteItem[];
    proposals: Proposal[];
    refused: number;
}

export interface RefRun extends RunState {
    ref: {
        graph: ModuleGraph;
        dir: string;
        sessions: Map<string, SessionState>;
        /** Set by the map phase: runs the mapper subagents and returns only paths and acks. */
        dispatch?: (groups: { id?: string; modules: string[]; brief: string }[]) => Promise<Ack[]>;
        expectedGroups?: number;
        dispatched?: boolean;
        /** Reduce: the filtered note items by id, the current modules. Compare: the arch-agent findings and the reference gaps. */
        notes?: Map<string, NoteItem>;
        reference?: any;
        archFindings?: Map<string, any>;
        requiredArch?: string[];
        ranking?: any;
        /** Assign: the files still to assign (path -> file), the target modules per current module, and what the agent recorded (path or path#symbol -> target). */
        assignOpen?: Map<string, import('./assign.ts').UnitFile>;
        assignTargets?: Map<string, string[]>;
        assigned?: Map<string, string>;
        /** Findings: what the finder recorded so far, and the gaps it dropped with the reason. */
        refFindings?: import('./findings.ts').RefFindingInput[];
        droppedGaps?: { id: string; reason: string }[];
    };
}

export const getRef = () => getRun() as RefRun;

export function newSessionState(role: Role, opts: Partial<SessionState> = {}): SessionState {
    return { role, seen: new Set(), paths: new Set(), reads: new Set(), searches: 0, readLimit: 8, searchLimit: 12, items: [], proposals: [], refused: 0, ...opts };
}
