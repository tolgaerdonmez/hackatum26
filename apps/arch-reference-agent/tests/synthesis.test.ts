import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bundleItems, oneList } from '../src/synthesis.ts';

const loc = (path: string, line: number, target?: string) => ({ path, start_line: line, ...(target ? { target_path: target } : {}) });
const arch = new Map<string, any>([
    ['C-1', { id: 'C-1', origin: 'rule-check', kind: 'forbidden_dependency', score: 4, locations: [loc('a/X.java', 3, 'b/Repo.java'), loc('a/Y.java', 5, 'b/Repo.java')] }],
    ['C-2', { id: 'C-2', origin: 'rule-check', kind: 'forbidden_dependency', score: 2, locations: [loc('c/Z.java', 7, 'b/Repo.java')] }],
    ['C-3', { id: 'C-3', origin: 'rule-check', kind: 'forbidden_dependency', score: 1, locations: [loc('a/W.java', 9, 'b/Other.java')] }],
    ['R-1', { id: 'R-1', origin: 'review', kind: 'misplaced_responsibility', score: 3, locations: [loc('d/Big.java', 100)] }],
    ['R-9', { id: 'R-9', origin: 'review', kind: 'god_class', score: 0.5, locations: [loc('e/Q.java', 1)] }],
]);
const moduleOf = (p: string) => p.split('/')[0];
const item = (title: string, a: string[], g: string[] = [], kind = 'forbidden_dependency'): any => ({ title, kind, arch_agent_ids: a, gap_ids: g, explanation: title + ' because.', fix: 'Route the imports through the owner module API instead.', impact: 'medium', effort: 'small', confidence: 0.7 });

test('bundleItems: one item per forbidden target and per module pair; unrelated items stay apart', () => {
    const { items, bundled } = bundleItems([item('first', ['C-1']), item('same target', ['C-2'], ['F-1']), item('same pair a->b', ['C-3']), item('review', ['R-1'], [], 'misplaced_responsibility')], arch, moduleOf);
    assert.equal(bundled, 2);
    assert.equal(items.length, 2);
    assert.deepEqual(items[0].arch_agent_ids, ['C-1', 'C-2', 'C-3'], 'C-2 shares the target b/Repo.java, C-3 the module pair a -> b');
    assert.deepEqual(items[0].gap_ids, ['F-1']);
    assert.equal(items[0].title, 'first', 'the first item (the agent lists the most important first) names the bundle');
    assert.match(items[0].explanation, /Also covers: same target; same pair a->b/);
    assert.deepEqual(items[1].arch_agent_ids, ['R-1']);
});

test('oneList: arch-agent scale scores, round-robin locations, every uncited arch-agent finding passes through', () => {
    const cur: any[] = [
        { id: 'S-1', source: 'both', score: 9, arch_agent_ids: ['C-1', 'C-2'], gap_ids: ['F-1'], locations: [] },
        { id: 'S-2', source: 'reference', score: 8, arch_agent_ids: [], gap_ids: ['F-2'], locations: [loc('d/Big.java', 50)] },
    ];
    const ranked = cur.map((c) => ({ id: c.id, origin: c.source === 'reference' ? 'reference' : 'rule-check', source: c.source, kind: 'x', title: c.id, locations: c.locations }));
    const refLocs: Record<string, any[]> = { 'F-1': [loc('a/X.java', 3), loc('f/New.java', 20)], 'F-2': [loc('d/Big.java', 50)] };
    const out = oneList(cur, ranked, [...arch.values()], () => 1.5, (id) => refLocs[id] ?? []);
    assert.deepEqual(out.map((x) => x.id), ['S-1', 'R-1', 'S-2', 'C-3', 'R-9']);
    assert.equal(out[0].score, 7.5, '(4 + 2) x 1.25: the sum of the findings one change fixes, both sides');
    assert.equal(out[0].synthesis_score, 9);
    assert.deepEqual(out[0].locations.map((l: any) => l.path + ':' + l.start_line), ['a/X.java:3', 'c/Z.java:7', 'a/Y.java:5', 'f/New.java:20'], 'first location of each source first');
    assert.equal(out[2].score, 1.5, 'a reference-only item gets arch-agent\'s review score at its location');
    assert.equal(out.find((x) => x.id === 'C-3').source, 'arch-agent');
    assert.deepEqual(out.map((x) => x.rank), [1, 2, 3, 4, 5]);
});
