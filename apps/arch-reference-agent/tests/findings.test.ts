import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asSources, finalizeFindings, validateFindings } from '../src/findings.ts';

const note = (id: string, path: string, line: number, end?: number): any => ({ id, group: 'g', category: 'dependency', module: 'a', title: 't', detail: 'd', evidence: [{ path, line, ...(end ? { end_line: end } : {}) }] });
const notes = new Map([note('g-N1', 'a/A.java', 40, 60), note('g-N2', 'b/B.java', 5), note('g-N3', 'c/C.java', 100)].map((n) => [n.id, n]));
const gaps: any[] = [{ id: 'G1', title: 'cycle', kind: 'cycle', modules: ['a', 'b'], current: '', target: '', fix: '', severity: 'high', notes: ['g-N2'], locations: [{ path: 'b/B.java', start_line: 5 }] }];
const ok = {
    title: 'Remove the a -> b import cycle', kind: 'cycle', severity: 'high', confidence: 0.8,
    explanation: 'Module a imports b while b imports a, so neither can change or be tested alone.',
    suggested_fix: 'Move the shared contract into a module both depend on and invert the b -> a import.',
    gap_ids: ['G1'], note_ids: ['g-N1'], locations: [{ path: 'a/A.java', start_line: 65 }, { path: 'b/B.java', start_line: 12 }],
};

test('validateFindings: locations must lie in the evidence of the cited notes (or of their gaps\' notes)', () => {
    assert.deepEqual(validateFindings([ok], notes, gaps), [], 'a/A.java:65 is within 10 lines of 40-60; b/B.java:12 comes through G1\'s note');
    const far = { ...ok, locations: [{ path: 'a/A.java', start_line: 90 }] };
    assert.match(validateFindings([far], notes, gaps).join(' '), /not in the evidence/);
    const other = { ...ok, gap_ids: [], locations: [{ path: 'c/C.java', start_line: 100 }] };
    assert.match(validateFindings([other], notes, gaps).join(' '), /c\/C\.java:100 is not in the evidence/, 'g-N3 is not cited');
    assert.match(validateFindings([{ ...ok, note_ids: ['nope'] }], notes, gaps).join(' '), /unknown note nope/);
    assert.match(validateFindings([{ ...ok, gap_ids: ['G9'] }], notes, gaps).join(' '), /unknown gap G9/);
    assert.match(validateFindings([{ ...ok, kind: 'weird' }], notes, gaps).join(' '), /kind must be one of/);
});

test('finalizeFindings gives stable ids and modules; asSources feeds the ranking', () => {
    const a: any = { file: (p: string) => ({ module: p.split('/')[0] }) };
    const second = { ...ok, title: 'Name the a contract', severity: 'medium', gap_ids: [], locations: [{ path: 'a/A.java', start_line: 50 }] };
    const fs = finalizeFindings(a, [second, ok]);
    assert.deepEqual(fs.map((f) => f.severity), ['high', 'medium'], 'high first');
    assert.match(fs[0].id, /^F-[0-9a-f]{8}$/);
    assert.deepEqual(finalizeFindings(a, [ok, second]).map((f) => f.id), fs.map((f) => f.id), 'ids do not depend on the order');
    assert.deepEqual(fs[0].modules, ['a', 'b']);
    assert.equal(fs[0].origin, 'reference');
    const src = asSources(fs);
    assert.deepEqual([src[0].id, src[0].fix, src[0].notes], [fs[0].id, ok.suggested_fix, ['g-N1']]);
});
