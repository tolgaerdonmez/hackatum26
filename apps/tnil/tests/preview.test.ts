import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, request, Agent, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DEFAULT_PORT, HIDE_REPORT_RULE, startPreview } from '../src/preview.ts';
import { TnilError } from '../src/contract.ts';

interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: string }

/** A raw request: unlike fetch, the path is sent exactly as given (no dot-segment normalisation). */
function get(port: number, rawPath: string, method = 'GET', agent?: Agent): Promise<Res> {
    return new Promise((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path: rawPath, method, agent }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
        });
        req.on('error', reject);
        req.end();
    });
}

async function viewerDir(): Promise<string> {
    const base = await mkdtemp(path.join(tmpdir(), 'tnil-preview-'));
    const dir = path.join(base, 'viewer');
    await mkdir(dir);
    await writeFile(path.join(dir, 'index.html'), '<!doctype html><title>viewer</title>');
    await writeFile(path.join(dir, 'app.js'), 'console.log("app");');
    await writeFile(path.join(dir, 'styles.css'), 'body{margin:0}');
    await writeFile(path.join(dir, 'metrics.js'), 'window.DepgraphMetrics = {};');
    await writeFile(path.join(dir, 'graph.json'), '{"secret":true}');
    await writeFile(path.join(dir, 'architecture.json'), '{}');
    await writeFile(path.join(dir, '.hidden.js'), 'hidden');
    await mkdir(path.join(dir, 'sub'));
    await writeFile(path.join(dir, 'sub', 'app.js'), 'sub');
    const outside = path.join(base, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'leak.js'), 'leak');
    await symlink(path.join(outside, 'leak.js'), path.join(dir, 'leak.js'));
    return dir;
}

/** Removes the temporary directory viewerDir() made, the viewer and the file outside it. */
const cleanup = (dir: string) => rm(path.dirname(dir), { recursive: true, force: true });

function listenOn(server: Server, port: number): Promise<boolean> {
    return new Promise((resolve) => {
        server.once('error', () => resolve(false));
        server.listen(port, '127.0.0.1', () => resolve(true));
    });
}

test('serves the viewer files and nothing else', async (t) => {
    const dir = await viewerDir();
    const p = await startPreview({ dir, host: '127.0.0.1', port: 0 });
    t.after(async () => { await p.close(); await cleanup(dir); });

    assert.ok(p.port > 0);
    assert.equal(p.host, '127.0.0.1');
    assert.equal(p.url, `http://127.0.0.1:${p.port}/`);

    const root = await get(p.port, '/');
    assert.equal(root.status, 200);
    assert.equal(root.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(root.headers['cache-control'], 'no-store');
    assert.match(root.body, /<title>viewer<\/title>/);

    const index = await get(p.port, '/index.html');
    assert.equal(index.status, 200);
    assert.equal(index.body, root.body);

    const app = await get(p.port, '/app.js');
    assert.equal(app.status, 200);
    assert.equal(app.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.equal(app.body, 'console.log("app");');

    const withQuery = await get(p.port, '/app.js?v=2');
    assert.equal(withQuery.status, 200);

    for (const bad of ['/graph.json', '/architecture.json', '/nope.js', '/%2e%2e/graph.json', '/../graph.json',
        '/sub/app.js', '/sub/', '//app.js', '/app%2ejs', '/.hidden.js', '/leak.js', '/index.html/', '/sub']) {
        const r = await get(p.port, bad);
        assert.equal(r.status, 404, `${bad} should be 404`);
        assert.equal(r.headers['cache-control'], 'no-store');
        assert.doesNotMatch(r.body, /secret|leak|hidden/);
    }
});

test('metrics.js is an empty script and styles.css hides the full-report link', async (t) => {
    const dir = await viewerDir();
    const p = await startPreview({ dir, host: '127.0.0.1', port: 0 });
    t.after(async () => { await p.close(); await cleanup(dir); });

    const metrics = await get(p.port, '/metrics.js');
    assert.equal(metrics.status, 200);
    assert.equal(metrics.headers['content-type'], 'text/javascript; charset=utf-8');
    assert.equal(metrics.body, '');

    const css = await get(p.port, '/styles.css');
    assert.equal(css.status, 200);
    assert.equal(css.headers['content-type'], 'text/css; charset=utf-8');
    assert.ok(css.body.startsWith('body{margin:0}'));
    assert.equal(HIDE_REPORT_RULE, '[data-act="areport"]{display:none}');
    assert.ok(css.body.trimEnd().endsWith(HIDE_REPORT_RULE));
    assert.equal(Number(css.headers['content-length']), Buffer.byteLength(css.body));
});

test('HEAD gives the headers without a body; other methods give 405', async (t) => {
    const dir = await viewerDir();
    const p = await startPreview({ dir, host: '127.0.0.1', port: 0 });
    t.after(async () => { await p.close(); await cleanup(dir); });

    const head = await get(p.port, '/app.js', 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.equal(Number(head.headers['content-length']), Buffer.byteLength('console.log("app");'));

    assert.equal((await get(p.port, '/graph.json', 'HEAD')).status, 404);

    for (const method of ['POST', 'PUT', 'DELETE']) {
        const r = await get(p.port, '/', method);
        assert.equal(r.status, 405, method);
        assert.equal(r.headers.allow, 'GET, HEAD');
    }
});

test('a taken explicit port rejects with exit code 1', async (t) => {
    const dir = await viewerDir();
    const first = await startPreview({ dir, host: '127.0.0.1', port: 0 });
    t.after(async () => { await first.close(); await cleanup(dir); });

    await assert.rejects(startPreview({ dir, host: '127.0.0.1', port: first.port }), (e: unknown) => {
        assert.ok(e instanceof TnilError);
        assert.equal(e.exitCode, 1);
        assert.match(e.message, new RegExp(`port ${first.port}`));
        return true;
    });
});

test('the default port falls back to a free port when 7317 is taken', async (t) => {
    const dir = await viewerDir();
    const blocker = createServer();
    // Either this test takes 7317, or something else already holds it; both leave it taken.
    const mine = await listenOn(blocker, DEFAULT_PORT);
    t.after(async () => {
        if (mine) await new Promise((r) => blocker.close(r));
        await cleanup(dir);
    });

    const p = await startPreview({ dir, host: '127.0.0.1', port: null });
    try {
        assert.notEqual(p.port, DEFAULT_PORT);
        assert.equal((await get(p.port, '/')).status, 200);
    } finally {
        await p.close();
    }
});

test('the default port is 7317 when it is free', async (t) => {
    const dir = await viewerDir();
    t.after(() => cleanup(dir));
    const probe = createServer();
    if (!(await listenOn(probe, DEFAULT_PORT))) {
        t.skip(`port ${DEFAULT_PORT} is in use on this machine`);
        return;
    }
    await new Promise((r) => probe.close(r));
    const p = await startPreview({ dir, host: '127.0.0.1', port: null });
    try {
        assert.equal(p.port, DEFAULT_PORT);
        assert.equal(p.url, `http://127.0.0.1:${DEFAULT_PORT}/`);
    } finally {
        await p.close();
    }
});

test('close() resolves promptly with a keep-alive connection open, and frees the port', async (t) => {
    const dir = await viewerDir();
    t.after(() => cleanup(dir));
    const p = await startPreview({ dir, host: '127.0.0.1', port: 0 });
    const agent = new Agent({ keepAlive: true });
    try {
        const r = await get(p.port, '/', 'GET', agent);
        assert.equal(r.status, 200);
        assert.ok(Object.keys(agent.freeSockets).length > 0, 'the keep-alive socket stays open');

        const started = Date.now();
        await Promise.race([
            p.close(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('close() did not resolve within 1 s')), 1000)),
        ]);
        assert.ok(Date.now() - started < 1000);
        await p.close(); // a second close is harmless

        const again = createServer();
        assert.ok(await listenOn(again, p.port), 'the port is free again');
        await new Promise((r) => again.close(r));
    } finally {
        agent.destroy();
    }
});

test('a directory without index.html rejects with exit code 1', async (t) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tnil-empty-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await assert.rejects(startPreview({ dir, host: '127.0.0.1', port: 0 }), (e: unknown) => e instanceof TnilError && e.exitCode === 1);
});
