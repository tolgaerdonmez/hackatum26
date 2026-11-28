/**
 * pi extension: turns session events into OpenInference spans (Phoenix) and tracks cost and the budget.
 *
 * Loaded into the orchestrator and every subagent session. Span tree:
 *   run (CHAIN, created by the CLI)
 *     └ agent:<name> (AGENT, one per session run)
 *         ├ llm:<model> (LLM, one per model request: input messages, output, tokens, cost)
 *         └ tool:<name> (TOOL, one per tool call: arguments, result, evidence id)
 *             └ agent:rule-checker (AGENT, a subagent session started by the `subagent` tool)
 * Child sessions run inside the parent process, so a child's agent span is parented to the most
 * recently opened `subagent` tool span.
 */
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { context, trace, SpanStatusCode, type Span } from '@opentelemetry/api';
import { getRun, checkBudget, type RunState } from './run-state.ts';

const MAX = 6000;
const clip = (s: unknown) => { const t = typeof s === 'string' ? s : JSON.stringify(s); return t && t.length > MAX ? t.slice(0, MAX) + `... [${t.length} chars]` : t ?? ''; };

function textOf(content: any): string {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.map((c: any) => (c.type === 'text' ? c.text : c.type === 'toolCall' ? `[tool call ${c.name} ${JSON.stringify(c.arguments)}]` : c.type === 'thinking' ? '' : '')).filter(Boolean).join('\n');
}

interface SessionSpans { agent?: Span; llm?: Span; llmStart?: number; tools: Map<string, Span> }

export default function tracingExtension(pi: ExtensionAPI) {
    const tracer = trace.getTracer('arch-agent');
    const spans = new Map<string, SessionSpans>();
    const S = (id: string) => spans.get(id) ?? spans.set(id, { tools: new Map() }).get(id)!;
    const sid = (ctx: any): string => ctx.sessionManager.getSessionId();

    /** The open `subagent` tool call that started a child session: the one whose task text the child's prompt contains. */
    const parentCall = (run: RunState, prompt: string) =>
        [...run.openSubagentSpans].reverse().find((x) => x.task && prompt.includes(x.task.slice(0, 200))) ?? run.openSubagentSpans.at(-1);

    const label = (run: RunState, id: string, prompt = ''): string => {
        const known = run.sessions.get(id);
        if (known) return known.agent;
        const parent = parentCall(run, prompt);
        const n = [...run.sessions.values()].filter((s) => s.agent !== 'orchestrator').length + 1;
        const agent = id === run.rootSessionId ? 'orchestrator' : `${parent?.agentName ?? 'subagent'}#${n}`;
        run.sessions.set(id, { agent, parentToolCallId: parent?.toolCallId });
        return agent;
    };

    pi.on('agent_start', async (_e: any, ctx: any) => {
        const run = getRun();
        const id = sid(ctx);
        const s = S(id);
        if (s.agent) return; // a continuation of a run already being traced
        const msgs: any[] = ctx.sessionManager.getBranch?.()?.filter((e: any) => e.type === 'message').map((e: any) => e.message) ?? [];
        const lastUser = [...msgs].reverse().find((m) => m.role === 'user');
        const prompt = textOf(lastUser?.content);
        const agent = label(run, id, prompt);
        const parentSpan = run.parentSpans.get(id) ?? (id === run.rootSessionId ? run.rootSpan : parentCall(run, prompt)?.span ?? run.rootSpan);
        const parentCtx = parentSpan ? trace.setSpan(context.active(), parentSpan) : context.active();
        s.agent = tracer.startSpan(`agent:${agent}`, {
            attributes: {
                'openinference.span.kind': 'AGENT', 'agent.name': agent, 'session.id': run.runId,
                'arch.session_id': id, 'input.value': clip(prompt),
            },
        }, parentCtx);
    });

    pi.on('context', async (e: any, ctx: any) => {
        const id = sid(ctx);
        const s = S(id);
        const parentCtx = s.agent ? trace.setSpan(context.active(), s.agent) : context.active();
        const model = ctx.model;
        const attrs: Record<string, any> = {
            'openinference.span.kind': 'LLM', 'llm.provider': model?.provider ?? '', 'llm.system': model?.provider ?? '',
            'llm.model_name': model?.id ?? '', 'llm.invocation_parameters': JSON.stringify({ thinking: ctx.thinkingLevel }),
            'session.id': getRun().runId,
        };
        const tail = e.messages.slice(-8);
        tail.forEach((m: any, k: number) => {
            attrs[`llm.input_messages.${k}.message.role`] = m.role === 'toolResult' ? 'tool' : m.role;
            attrs[`llm.input_messages.${k}.message.content`] = clip(textOf(m.content));
        });
        attrs['input.value'] = clip(tail.map((m: any) => `${m.role}: ${textOf(m.content)}`).join('\n\n'));
        s.llm?.end();
        s.llm = tracer.startSpan(`llm:${model?.id ?? 'model'}`, { attributes: attrs }, parentCtx);
        s.llmStart = Date.now();
    });

    pi.on('message_end', async (e: any, ctx: any) => {
        const m = e.message;
        if (m?.role !== 'assistant') return;
        const run = getRun();
        const id = sid(ctx);
        const s = S(id);
        const u = m.usage ?? {};
        const cost = u.cost?.total ?? 0;
        const ms = s.llmStart ? Date.now() - s.llmStart : 0;
        run.llmCalls.push({
            sessionId: id, agent: label(run, id), model: `${m.provider ?? ''}/${m.model ?? ''}`,
            input: u.input ?? 0, output: u.output ?? 0, cacheRead: u.cacheRead ?? 0, cacheWrite: u.cacheWrite ?? 0, reasoning: u.reasoning ?? 0,
            totalTokens: u.totalTokens ?? 0, cost, ms, at: new Date().toISOString(),
        });
        const span = s.llm;
        if (span) {
            const toolCalls = (m.content ?? []).filter((c: any) => c.type === 'toolCall');
            span.setAttributes({
                'llm.output_messages.0.message.role': 'assistant',
                'llm.output_messages.0.message.content': clip(textOf((m.content ?? []).filter((c: any) => c.type === 'text'))),
                'output.value': clip(textOf(m.content)),
                // Phoenix prices tokens itself from its model table: prompt must include cache reads and writes (with their
                // details), or it derives completion = total - prompt and prices cache writes as output.
                'llm.token_count.prompt': (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0), 'llm.token_count.completion': u.output ?? 0,
                'llm.token_count.total': u.totalTokens ?? 0, 'llm.token_count.prompt_details.cache_read': u.cacheRead ?? 0,
                'llm.token_count.prompt_details.cache_write': u.cacheWrite ?? 0, 'llm.token_count.completion_details.reasoning': u.reasoning ?? 0,
                'llm.cost.prompt': (u.cost?.input ?? 0) + (u.cost?.cacheRead ?? 0) + (u.cost?.cacheWrite ?? 0), 'llm.cost.completion': u.cost?.output ?? 0, 'llm.cost.total': cost,
                'llm.stop_reason': m.stopReason ?? '',
            });
            toolCalls.forEach((c: any, k: number) => {
                span.setAttribute(`llm.output_messages.0.message.tool_calls.${k}.tool_call.function.name`, c.name);
                span.setAttribute(`llm.output_messages.0.message.tool_calls.${k}.tool_call.function.arguments`, clip(c.arguments));
            });
            if (m.stopReason === 'error') span.setStatus({ code: SpanStatusCode.ERROR, message: clip(m.errorMessage ?? 'error') });
            span.end();
            s.llm = undefined;
        }
        const exceeded = checkBudget(run);
        if (exceeded) {
            run.rootSpan?.setAttribute('arch.budget_exceeded', exceeded);
            ctx.abort?.();
        }
    });

    pi.on('tool_call', async (e: any) => {
        const run = getRun();
        if (run.budgetExceeded && e.toolName !== 'record_registry') return { block: true, reason: `budget exhausted: ${run.budgetExceeded}` };
        return undefined;
    });

    pi.on('tool_execution_start', async (e: any, ctx: any) => {
        const run = getRun();
        const s = S(sid(ctx));
        const parentCtx = s.agent ? trace.setSpan(context.active(), s.agent) : context.active();
        const span = tracer.startSpan(`tool:${e.toolName}`, {
            attributes: {
                'openinference.span.kind': 'TOOL', 'tool.name': e.toolName, 'tool.parameters': clip(e.args),
                'input.value': clip(e.args), 'session.id': run.runId,
            },
        }, parentCtx);
        s.tools.set(e.toolCallId, span);
        if (e.toolName === 'subagent') {
            const args = e.args ?? {};
            // A single launch ({agent, task}) or the named parallel workflow ({workflow: "parallel", args: {tasks: [...]}}).
            const tasks: any[] = args.task ? [{ agent: args.agent, task: args.task }] : args.args?.tasks ?? args.tasks ?? [];
            for (const t of tasks.length ? tasks : [{}]) {
                run.openSubagentSpans.push({ toolCallId: e.toolCallId, span, agentName: t.agent ?? args.agent ?? 'subagent', task: typeof t.task === 'string' ? t.task : undefined });
            }
        }
    });

    pi.on('tool_execution_end', async (e: any, ctx: any) => {
        const run = getRun();
        const s = S(sid(ctx));
        const span = s.tools.get(e.toolCallId);
        if (!span) return;
        const out = textOf(e.result?.content);
        span.setAttribute('output.value', clip(out));
        const ev = e.result?.details?.evidenceId;
        if (ev) span.setAttribute('arch.evidence_id', ev);
        if (e.result?.details?.rejected) span.setAttribute('arch.rejected', true);
        if (e.isError) span.setStatus({ code: SpanStatusCode.ERROR, message: clip(out).slice(0, 500) });
        span.end();
        s.tools.delete(e.toolCallId);
        run.openSubagentSpans = run.openSubagentSpans.filter((x) => x.toolCallId !== e.toolCallId);
    });

    pi.on('agent_settled', async (_e: any, ctx: any) => {
        const run = getRun();
        const id = sid(ctx);
        const s = S(id);
        const calls = run.llmCalls.filter((c) => c.sessionId === id);
        s.llm?.end(); s.llm = undefined;
        if (!s.agent) return;
        const msgs: any[] = ctx.sessionManager.getBranch?.()?.filter((x: any) => x.type === 'message').map((x: any) => x.message) ?? [];
        const lastAssistant = [...msgs].reverse().find((m) => m.role === 'assistant');
        s.agent.setAttributes({
            'output.value': clip(textOf(lastAssistant?.content)),
            // Roll-ups use arch.* names: Phoenix sums llm.* cost and tokens over a trace, so llm.* on parent spans would double-count.
            'arch.tokens_total': calls.reduce((t, c) => t + c.totalTokens, 0),
            'arch.cost_total': calls.reduce((t, c) => t + c.cost, 0),
            'arch.llm_calls': calls.length,
        });
        s.agent.end();
        s.agent = undefined;
    });
}
