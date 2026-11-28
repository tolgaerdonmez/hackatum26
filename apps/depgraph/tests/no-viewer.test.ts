import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('depgraph CLI with --no-viewer writes architecture.json and no viewer files', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'depgraph-no-viewer-'));
    const repo = path.join(tmp, 'sample');
    const out = path.join(tmp, 'out');
    mkdirSync(path.join(repo, 'src', 'a'), { recursive: true });
    mkdirSync(path.join(repo, 'src', 'b'), { recursive: true });
    writeFileSync(path.join(repo, 'src', 'a', 'A.ts'), "import { b } from '../b/B';\nexport const a = b + 1;\n");
    writeFileSync(path.join(repo, 'src', 'b', 'B.ts'), 'export const b = 42;\n');
    execFileSync('git', ['-C', repo, 'init', '-q']);
    execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
    execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'init']);

    const depgraphRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const tsxBin = path.join(depgraphRoot, 'node_modules', '.bin', 'tsx');
    const stdout = execFileSync(tsxBin, ['src/cli.ts', repo, '--no-viewer', '--no-clustering', '--history-months', '0', '--out', out],
        { cwd: depgraphRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

    assert.ok(existsSync(path.join(out, 'architecture.json')));
    assert.ok(existsSync(path.join(out, 'graph.json')));
    assert.deepEqual(readdirSync(out).filter((f) => /\.(html|js|css)$/.test(f)), []);
    assert.doesNotMatch(stdout, /^viewer:/m);
});
