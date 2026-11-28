import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joinAgentFindings, validateAgentFindings, type RawAgentFinding } from '../src/arch/agent.js';
import { makeGraph, type FileSpec } from './fixtures/build.js';

const files: FileSpec[] = [
    { id: 'src/quiz/service/QuizService.java', group: 'quiz' },
    { id: 'src/exercise/service/ExerciseService.java', group: 'exercise' },
];

// arch-reference-agent's ranked.json: a reference-only finding and one both sides found.
const ranked: RawAgentFinding[] = [
    { id: 'C-1', origin: 'reference', source: 'reference', kind: 'misplaced_responsibility', title: 'Quiz owns exercise scheduling', impact: 'high', effort: 'medium', score: 2.7, rank: 1, locations: [{ path: 'src/quiz/service/QuizService.java', start_line: 3 }] },
    { id: 'C-2', origin: 'review', source: 'both', kind: 'leaky_boundary', title: 'Exercise internals used by quiz', impact: 'medium', effort: 'small', score: 2.2, rank: 2, locations: [{ path: 'src/quiz/service/QuizService.java', start_line: 1, target_path: 'src/exercise/service/ExerciseService.java', import_line: 1 }] },
];

test('ranked.json of arch-reference-agent is accepted and keeps source, impact and effort', () => {
    const g = makeGraph(files, [['src/quiz/service/QuizService.java', 'src/exercise/service/ExerciseService.java']]);
    const valid = validateAgentFindings(JSON.parse(JSON.stringify(ranked)));
    const groupOf = g.files.map((f) => g.groups.findIndex((x) => x.files.includes(f.id)));
    const { summary } = joinAgentFindings(g, valid, groupOf);
    assert.equal(summary.counts.total, 2);
    assert.equal(summary.counts.reference, 1);
    const [a, b] = summary.findings;
    assert.equal(a.origin, 'reference');
    assert.equal(a.source, 'reference');
    assert.equal(a.impact, 'high');
    assert.equal(b.source, 'both');
    assert.deepEqual(b.pair?.length, 2);
});
