/**
 * State shared by the orchestrator session and its in-process subagent sessions.
 *
 * pi loads the tool and tracing extensions once per session (the parent and every foreground child),
 * possibly as separate module instances, so the state lives on globalThis under one key.
 * The CLI creates it before the first session starts; the extensions only read and append.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Analysis, FileRec } from './analysis.ts';
import type { Coverage } from './coverage.ts';
import type { Registry, RuleResult } from './registry.ts';
import type { LintFinding } from './tools.ts';

/** A slice of the code one reviewer covers: a module, or part of a large module. */
export interface Unit { id: string; module: string; layers: string[] | null; files: FileRec[]; lines: number }

export interface Evidence {
    id: string;
    tool: string;
    args: unknown;
    sessionId: string;
    /** Repository-relative paths the result mentioned. */
    paths: Set<string>;
    /** "path:line" locations the result mentioned. */
    lines: Set<string>;
    chars: number;
}

export interface LlmCall {
    sessionId: string;
    agent: string;
    model: string;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    reasoning: number;
    totalTokens: number;
    cost: number;
    ms: number;
    at: string;
}

export interface Budget { usd: number; tokens: number }

export interface RunState {
    /** rules: derive the rule registry once; review: check the stored registry and review the code. */
    mode: 'rules' | 'review';
    runId: string;
    outDir: string;
    analysis: Analysis;
    scope: string;
    budget: Budget;
    startedAt: number;
    evidence: Map<string, Evidence>;
    styles: any[];
    rules: any[];
    findings: any[];
    registry?: Registry;
    ruleResults: RuleResult[];
    coverage?: Coverage;
    coverageTarget: number;
    lint?: Map<string, LintFinding[]>;
    /** Reviewer session id -> the unit it covers. */
    units: Map<string, Unit>;
    /** Context compactions (engine jev or built-in summary), in order. */
    compactions: any[];
    /** Session id -> the span its agent span is parented to (reviewer sessions sit under the review phase span). */
    parentSpans: Map<string, any>;
    rejected: { at: string; errors: string[]; input: unknown }[];
    llmCalls: LlmCall[];
    /** Session id -> agent label ("orchestrator", "rule-checker#1", ...). */
    sessions: Map<string, { agent: string; parentToolCallId?: string }>;
    rootSessionId?: string;
    budgetExceeded?: string;
    finalized?: { summary: string; notes?: string };
    /** Open OpenTelemetry spans for `subagent` tool calls (most recent last), used to parent child sessions. */
    openSubagentSpans: { toolCallId: string; span: any; agentName?: string; task?: string }[];
    rootSpan?: any;
}

const KEY = Symbol.for('hackatum26.arch-agent.run');

export function setRun(state: RunState): void {
    (globalThis as any)[KEY] = state;
}

export function getRun(): RunState {
    const s = (globalThis as any)[KEY] as RunState | undefined;
    if (!s) throw new Error('arch-agent run state is not initialised; start the agent through src/cli.ts');
    return s;
}

export function totals(run: RunState) {
    const t = { calls: run.llmCalls.length, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 0, cost: 0 };
    for (const c of run.llmCalls) {
        t.input += c.input; t.output += c.output; t.cacheRead += c.cacheRead; t.cacheWrite += c.cacheWrite; t.reasoning += c.reasoning;
        t.totalTokens += c.totalTokens; t.cost += c.cost;
    }
    return t;
}

/** Checks the budget after an LLM call; returns the reason once it is exceeded. */
export function checkBudget(run: RunState): string | undefined {
    if (run.budgetExceeded) return run.budgetExceeded;
    const t = totals(run);
    if (t.cost >= run.budget.usd) run.budgetExceeded = `cost $${t.cost.toFixed(4)} reached the cap of $${run.budget.usd}`;
    else if (t.totalTokens >= run.budget.tokens) run.budgetExceeded = `${t.totalTokens} tokens reached the cap of ${run.budget.tokens}`;
    return run.budgetExceeded;
}

export function writeJson(run: RunState, name: string, data: unknown): void {
    mkdirSync(run.outDir, { recursive: true });
    writeFileSync(path.join(run.outDir, name), JSON.stringify(data, null, 2) + '\n');
}
