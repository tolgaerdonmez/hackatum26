import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { addEvidence, busiest, gitEvidence, parseBlame, snippetOf, SNIPPET_MAX, type EvidenceSource } from '../src/arch/evidence.js';
import type { FixItem } from '../src/arch/types.js';
import { makeGraph } from './fixtures/build.js';

const A = 'a'.repeat(40), B = 'b'.repeat(40), OLD = 'c'.repeat(40);

test('blame: a commit per line, null for lines last changed before the window', () => {
    const text = [
        `${OLD} 1 1 2`, 'author x', 'boundary', 'filename f.ts', 'line one', 'line two',
        `${A} 3 3 1`, 'author y', 'filename f.ts', 'line three',
        `${OLD} 4 4 1`, 'filename f.ts',
        `${B} 5 5 2`, 'author z', 'filename f.ts',
    ].join('\n');
    assert.deepEqual(parseBlame(text), [null, null, A, null, B, B]);
});

test('busiest block: most distinct commits within the span, then most lines, then the earliest; trimmed', () => {
    const m = (s: string): (string | null)[] => [...s].map((c) => (c === '.' ? null : c));
    // three lines of one commit lose to two lines of two commits
    assert.deepEqual(busiest(m('..ab....aaa..'), 5), { start: 3, end: 4, count: 2, commits: 2 });
    assert.deepEqual(busiest(m('aa..ab..a'), 3), { start: 5, end: 6, count: 2, commits: 2 });
    assert.deepEqual(busiest(m('a...a'), 3), { start: 1, end: 1, count: 1, commits: 1 });
    assert.equal(busiest(m('....'), 3), null);
});

test('snippet: a range from its first line, capped; a single line with one line around it', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `l${i + 1}  `);
    assert.deepEqual(snippetOf(lines, { line: 10 }), { start: 9, lines: ['l9', 'l10', 'l11'] });
    const r = snippetOf(lines, { line: 5, end: 30 })!;
    assert.equal(r.start, 5);
    assert.equal(r.lines.length, SNIPPET_MAX);
    assert.equal(snippetOf(lines, { line: 1 }), null);
});

const fake = (blames: Record<string, (string | null)[]>, commits: Record<string, string[]>): EvidenceSource => ({
    blame: (f) => blames[f] ?? null,
    commits: (f) => new Set(commits[f] ?? []),
    lines: (f) => (blames[f] ?? []).map((_, i) => `${f}:${i + 1}`),
});

test('evidence: hotspots open where they changed most, couplings where they changed together, rules get their code', () => {
    const g = makeGraph([{ id: 'x/H.ts' }, { id: 'x/P.ts' }, { id: 'y/Q.ts' }], []);
    const [H, P, Q] = [0, 1, 2];
    const n = null;
    const src = fake({
        'x/H.ts': [n, n, A, A, B, n, n, n],
        'x/P.ts': [A, n, B, B, B, n],
        'y/Q.ts': [n, B, B, n],
    }, { 'x/P.ts': [A, B], 'y/Q.ts': [B] });
    const violation = { from: P, to: Q, line: 2 };
    const item = (x: Partial<FixItem> & Pick<FixItem, 'kind' | 'at'>): FixItem => ({ score: 1, activity: 1, badness: 1, reach: 0, title: 't', why: 'w', action: 'a', ...x });
    const arch = { fixFirst: [
        item({ kind: 'hotspot', file: H, at: [{ from: H, to: H, line: 1 }] }),
        item({ kind: 'coupling', file: P, at: [{ from: P, to: Q, line: 1 }, { from: Q, to: P, line: 1 }] }),
        item({ kind: 'boundary', at: [violation] }),
    ] };
    addEvidence(g, arch, src);
    const [hot, cpl, rule] = arch.fixFirst;
    // no function line: the hotspot opens at its changed block instead of line 1
    assert.deepEqual(hot.at[0], { from: H, to: H, line: 3, end: 5, note: '3 lines here last changed in the window, in 2 commits', snippet: { start: 3, lines: ['x/H.ts:3', 'x/H.ts:4', 'x/H.ts:5'] } });
    // P shares commit B with Q: its lines last changed by B, not by A
    assert.equal(cpl.at[0].line, 3);
    assert.equal(cpl.at[0].end, 5);
    assert.equal(cpl.at[0].note, '3 lines last changed by 1 commit it shares with the others');
    assert.deepEqual([cpl.at[1].line, cpl.at[1].end], [2, 3]);
    // the rule's own violation object is not touched
    assert.deepEqual(rule.at[0].snippet, { start: 1, lines: ['x/P.ts:1', 'x/P.ts:2', 'x/P.ts:3'] });
    assert.equal((violation as { snippet?: unknown }).snippet, undefined);
});

test('evidence from git: blame inside the window on a real repository', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'depgraph-evidence-'));
    try {
        const git = (args: string[], date: string): void => {
            execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }, stdio: 'ignore' });
        };
        git(['init', '-q'], '2024-01-01T00:00:00Z');
        writeFileSync(path.join(dir, 'f.ts'), ['a', 'b', 'c', 'd', 'e'].join('\n') + '\n');
        git(['add', '.'], '2024-01-01T00:00:00Z');
        git(['commit', '-q', '-m', 'old'], '2024-01-01T00:00:00Z');
        writeFileSync(path.join(dir, 'f.ts'), ['a', 'b', 'C', 'D', 'e'].join('\n') + '\n');
        git(['commit', '-q', '-am', 'new'], '2025-06-01T00:00:00Z');
        const src = gitEvidence(dir, '2025-01-01');
        const b = src.blame('f.ts')!;
        assert.equal(b.length, 5);
        assert.deepEqual(b.map((s) => s !== null), [false, false, true, true, false]);
        assert.equal(src.commits('f.ts').size, 1);
        assert.equal(gitEvidence(dir, null).blame('f.ts'), null);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
