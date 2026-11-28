import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setRun } from '../../arch-agent/src/run-state.ts';
import arcRefExtension from '../src/extension.ts';
import { newSessionState } from '../src/state.ts';

/** Loads the extension into a fake pi and returns its tools and tool_call hook. */
function load() {
    const tools = new Map<string, any>();
    const hooks = new Map<string, any>();
    arcRefExtension({ registerTool: (t: any) => tools.set(t.name, t), on: (e: string, h: any) => hooks.set(e, h) });
    return { tools, hook: hooks.get('tool_call') };
}
const ctx = (id: string) => ({ sessionManager: { getSessionId: () => id } });

test('the orchestrator gets only paths and acks back, and every other tool call of it is blocked', async () => {
    const SECRET = 'QuizService secretly schedules exercises';
    const run: any = {
        rejected: [], budget: { usd: 1, tokens: 1e9 }, llmCalls: [],
        ref: {
            graph: { modules: [{ name: 'quiz' }, { name: 'exercise' }], edges: [] }, sessions: new Map([['orch', newSessionState('orchestrator')]]), expectedGroups: 2,
            // A mapper "wrote" notes with content; dispatch hands back only the path and status.
            dispatch: async (gs: any[]) => gs.map((g) => ({ group: g.modules.join('+'), notes: 'notes/' + g.modules.join('+') + '.json', status: 'done', content: SECRET })),
        },
    };
    setRun(run);
    const { tools, hook } = load();
    for (const t of ['read_file', 'search_code', 'list_files', 'ast_search', 'record_notes']) {
        const r = await hook({ toolName: t }, ctx('orch'));
        assert.equal(r?.block, true, t + ' must be blocked for the orchestrator');
    }
    assert.equal(await hook({ toolName: 'dispatch_mappers' }, ctx('orch')), undefined);
    assert.equal((await hook({ toolName: 'read_file' }, ctx('unknown'))).block, true);
    const brief = 'Look at how quiz uses exercise services and whether that should go through an api.';
    const bad = await tools.get('dispatch_mappers').execute('1', { groups: [{ modules: ['quiz', 'exercise'], brief }] }, null, null, ctx('orch'));
    assert.match(bad.content[0].text, /exactly 2 groups/);
    const res = await tools.get('dispatch_mappers').execute('2', { groups: [{ modules: ['quiz'], brief }, { modules: ['exercise'], brief }] }, null, null, ctx('orch'));
    const text = res.content[0].text;
    assert.match(text, /notes\/quiz\.json/);
    assert.ok(!text.includes(SECRET), 'note content must not reach the orchestrator');
    const again = await tools.get('dispatch_mappers').execute('3', { groups: [{ modules: ['quiz'], brief }, { modules: ['exercise'], brief }] }, null, null, ctx('orch'));
    assert.match(again.content[0].text, /already/);
});
