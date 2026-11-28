import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Tracer } from '../src/trace.js';

const APP = path.resolve(import.meta.dirname, '..');

/** A small git checkout: a Java service layer and a TypeScript client. */
function makeRepo(): string {
    const root = path.join(mkdtempSync(path.join(tmpdir(), 'depgraph-trace-')), 'tracerepo');
    const files: Record<string, string> = {
        'src/main/java/app/quiz/service/QuizService.java': 'package app.quiz.service;\nimport app.exam.service.ExamService;\npublic class QuizService { ExamService e; }\n',
        'src/main/java/app/quiz/web/QuizResource.java': 'package app.quiz.web;\nimport app.quiz.service.QuizService;\npublic class QuizResource { QuizService s; }\n',
        'src/main/java/app/exam/service/ExamService.java': 'package app.exam.service;\nimport app.quiz.service.QuizService;\npublic class ExamService { QuizService q; }\n',
        'src/main/webapp/app/quiz/quiz.service.ts': "import { exam } from '../exam/exam.service';\nexport const quiz = () => exam();\n",
        'src/main/webapp/app/exam/exam.service.ts': 'export const exam = () => 1;\n',
    };
    for (const [p, text] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
        writeFileSync(path.join(root, p), text);
    }
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' } });
    git('init', '-q');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init');
    return root;
}

function build(repo: string, out: string, trace: string | null): void {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.PIPELINE_TRACE_FILE;
    if (trace) Object.assign(env, { PIPELINE_TRACE_FILE: trace, PIPELINE_RUN_ID: 'r1', PIPELINE_PARENT_SPAN_ID: 'aaaaaaaaaaaaaaaa', PIPELINE_TRACE_ID: '0'.repeat(31) + '1' });
    const r = spawnSync(path.join(APP, 'node_modules', '.bin', 'tsx'), ['src/cli.ts', repo, '--out', out, '--seeds', '2'], { cwd: APP, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
}

test('tracing writes the event log and leaves every output byte-identical', () => {
    const repo = makeRepo();
    const base = mkdtempSync(path.join(tmpdir(), 'depgraph-trace-out-'));
    const log = path.join(base, 'trace.jsonl');
    build(repo, path.join(base, 'plain'), null);
    build(repo, path.join(base, 'traced'), log);
    const names = readdirSync(path.join(base, 'plain')).sort();
    assert.deepEqual(readdirSync(path.join(base, 'traced')).sort(), names);
    for (const n of names) assert.ok(readFileSync(path.join(base, 'plain', n)).equals(readFileSync(path.join(base, 'traced', n))), `${n} differs with tracing on`);

    const events = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(events.every((e) => e.v === 1 && e.run_id === 'r1' && e.component === 'depgraph' && typeof e.ts === 'string'));
    const root = events[0];
    assert.equal(root.action, 'depgraph.build');
    assert.equal(root.parent_id, 'aaaaaaaaaaaaaaaa');
    assert.equal(root.trace_id, '0'.repeat(31) + '1');
    const starts = new Map(events.filter((e) => e.kind === 'start').map((e) => [e.span_id, e]));
    const ends = events.filter((e) => e.kind === 'end');
    assert.deepEqual(new Set(ends.map((e) => e.span_id)), new Set(starts.keys()));
    for (const e of events) if (e.parent_id !== 'aaaaaaaaaaaaaaaa') assert.ok(starts.has(e.parent_id), `${e.action} has an unknown parent`);
    const actions = new Set(events.map((e) => e.action));
    for (const a of ['files.scan', 'scan.file', 'imports.resolve', 'imports.java.resolve', 'groups.build', 'clustering.run', 'cluster.seed', 'cluster.run', 'arch.build', 'arch.metrics', 'fixfirst.rank', 'signals.compute', 'viewer.emit', 'output.write']) assert.ok(actions.has(a), `no ${a} event`);
    assert.equal(events.filter((e) => e.action === 'scan.file').length, 5);
    assert.equal(events.filter((e) => e.action === 'group.formed').length, ends.find((e) => e.action === 'groups.build').result.groups);
    assert.equal(events.filter((e) => e.action === 'cluster.seed' && e.kind === 'end').length, 4);
    const java = ends.find((e) => e.action === 'imports.java.resolve');
    assert.ok(java.result.edges >= 3, 'the Java resolver step reports the edges it added');
    assert.equal(ends.at(-1).action, 'depgraph.build');
});

test('a tracer without a file is a no-op', () => {
    const t = new Tracer(null);
    assert.equal(t.enabled, false);
    assert.equal(t.span('p', 'a', {}, () => 42), 42);
    t.point('p', 'a');
    t.end(t.start('p', 'a'));
});

test('an exception ends the span with status error and the spans inside it', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'depgraph-trace-'));
    const file = path.join(dir, 't.jsonl');
    const t = new Tracer(file, { runId: 'x' });
    const outer = t.start('p', 'outer');
    assert.throws(() => t.span('p', 'inner', {}, () => { t.start('p', 'left-open'); throw new Error('boom'); }));
    t.end(outer);
    t.close_all();
    const ev = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const end = (a: string) => ev.find((e) => e.kind === 'end' && e.action === a);
    assert.equal(end('inner').status, 'error');
    assert.equal(end('inner').result.error, 'boom');
    assert.equal(end('left-open').status, 'error');
    assert.equal(end('outer').status, 'ok');
});
