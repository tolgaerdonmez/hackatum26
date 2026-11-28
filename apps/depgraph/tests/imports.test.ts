import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { extractImports } from '../src/imports/index.js';
import { exportTargets, scriptRegions } from '../src/imports/typescript.js';
import type { FileNode } from '../src/types.js';

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

/** Writes a small repository and extracts its imports; non-source files are written but not scanned. */
function extract(tree: Record<string, string>): ReturnType<typeof extractImports> {
    const root = mkdtempSync(path.join(tmpdir(), 'depgraph-imports-'));
    dirs.push(root);
    const files: FileNode[] = [];
    const LANG: Record<string, string> = { ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', astro: 'Astro', vue: 'Vue', css: 'CSS' };
    for (const [id, text] of Object.entries(tree)) {
        mkdirSync(path.join(root, path.dirname(id)), { recursive: true });
        writeFileSync(path.join(root, id), text);
        const lang = LANG[id.split('.').pop()!];
        if (lang) files.push({ id, lang, loc: { code: 1, comment: 0, blank: 0 }, test: false });
    }
    return extractImports(root, files.sort((a, b) => (a.id < b.id ? -1 : 1)));
}

const edge = (r: ReturnType<typeof extractImports>, from: string, spec: string) => r.edges.find((e) => e.from === from && e.spec === spec)?.to;

test('exportTargets follows exact keys, the longest wildcard prefix, folder keys and conditions in order', () => {
    const exp = {
        '.': { types: './src/index.d.ts', default: './src/index.ts' },
        './components/*': './src/components/*.tsx',
        './*': './src/other/*.ts',
        './utils/': './src/utils/',
        './internal/*': null,
    };
    assert.deepEqual(exportTargets(exp, '.'), ['./src/index.d.ts', './src/index.ts']);
    assert.deepEqual(exportTargets(exp, './components/button'), ['./src/components/button.tsx']);
    assert.deepEqual(exportTargets(exp, './button'), ['./src/other/button.ts']);
    assert.deepEqual(exportTargets(exp, './utils/x.js'), ['./src/utils/x.js']);
    assert.deepEqual(exportTargets(exp, './internal/secret'), []);
    assert.deepEqual(exportTargets('./main.js', '.'), ['./main.js']);
    assert.deepEqual(exportTargets({ import: './esm.js', require: './cjs.js' }, '.'), ['./esm.js', './cjs.js']);
});

test('workspace package imports resolve through the exports map to source files', () => {
    const r = extract({
        'package.json': JSON.stringify({ name: 'root', workspaces: ['apps/*', 'libs/*'] }),
        'libs/ui/package.json': JSON.stringify({ name: '@acme/ui', exports: { '.': './src/index.ts', './*': './src/components/*.tsx', './styles.css': './src/styles.css' } }),
        'libs/ui/src/index.ts': 'export {};',
        'libs/ui/src/components/button.tsx': 'export const Button = 1;',
        'libs/ui/src/styles.css': 'a {}',
        'libs/editor/package.json': JSON.stringify({ name: '@acme/editor', exports: { '.': { types: './src/index.d.ts', default: './src/index.ts' }, './docs/*.md': './docs/*.md' } }),
        'libs/editor/src/index.ts': 'export {};',
        'libs/editor/docs/intro.md': '# intro',
        'apps/web/package.json': JSON.stringify({ name: '@acme/web' }),
        'apps/web/src/main.ts': [
            "import { Button } from '@acme/ui/button';",
            "import '@acme/ui';",
            "import '@acme/ui/styles.css';",
            "import '@acme/editor';",
            "import intro from '@acme/editor/docs/intro.md';",
        ].join('\n'),
    });
    const from = 'apps/web/src/main.ts';
    assert.equal(edge(r, from, '@acme/ui/button'), 'libs/ui/src/components/button.tsx');
    assert.equal(edge(r, from, '@acme/ui'), 'libs/ui/src/index.ts');
    assert.equal(edge(r, from, '@acme/ui/styles.css'), 'libs/ui/src/styles.css');
    assert.equal(edge(r, from, '@acme/editor'), 'libs/editor/src/index.ts', 'a .d.ts types target maps to the .ts source');
    assert.deepEqual(r.unresolved, [], 'a Markdown export is an asset, not a broken import');
});

test('query suffixes, directory specifiers, asset files and package-root-relative paths resolve or are recognised', () => {
    const r = extract({
        'apps/site/package.json': JSON.stringify({ name: 'site' }),
        'apps/site/src/model/index.ts': 'export {};',
        'apps/site/src/model/editor.ts': "import { x } from './';\nimport doc from './guide.md?raw';\nimport data from './data.json';\nimport gone from './missing.json';",
        'apps/site/src/model/guide.md': '# guide',
        'apps/site/src/model/data.json': '{}',
        'apps/site/test/fixture.tsx': 'export {};',
        'apps/site/test/run.js': "import '/test/fixture.tsx';",
    });
    assert.equal(edge(r, 'apps/site/src/model/editor.ts', './'), 'apps/site/src/model/index.ts');
    assert.equal(edge(r, 'apps/site/test/run.js', '/test/fixture.tsx'), 'apps/site/test/fixture.tsx');
    assert.deepEqual(r.unresolved.map((u) => u.spec), ['./missing.json'], 'existing JSON and Markdown files are assets; a missing file stays unresolved');
});

test('Astro frontmatter and component script blocks are parsed with original line numbers', () => {
    const astro = ['---', "import Layout from '../layouts/Layout.astro';", "import { cn } from '../lib/cn';", '---', '<Layout><p>{cn("a")}</p></Layout>', '<script>', "import '../lib/client';", '</script>'].join('\n');
    const masked = scriptRegions(astro);
    assert.equal(masked.split('\n').length, astro.split('\n').length);
    assert.ok(!masked.includes('<Layout>'));
    const r = extract({
        'src/pages/index.astro': astro,
        'src/layouts/Layout.astro': '---\n---\n<slot />',
        'src/lib/cn.ts': 'export const cn = (s: string) => s;',
        'src/lib/client.ts': 'export {};',
        'src/components/Card.vue': '<template><div/></template>\n<script setup lang="ts">\nimport { cn } from "../lib/cn";\n</script>',
    });
    const from = 'src/pages/index.astro';
    assert.deepEqual(r.edges.filter((e) => e.from === from).map((e) => [e.to, e.line]), [
        ['src/layouts/Layout.astro', 2],
        ['src/lib/cn.ts', 3],
        ['src/lib/client.ts', 7],
    ]);
    assert.equal(edge(r, 'src/components/Card.vue', '../lib/cn'), 'src/lib/cn.ts');
});
