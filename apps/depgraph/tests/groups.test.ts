import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGroups } from '../src/groups/index.js';
import type { Edge, FileNode } from '../src/types.js';

const FEATURES = ['alpha', 'beta', 'gamma', 'delta'];
const UI = ['button', 'list', 'card', 'menu'];

/** Two mirrored feature roots (server, client), a separate UI library and the client's root router. */
function fixture(): { files: FileNode[]; edges: Edge[] } {
    const ids: string[] = [];
    for (const f of FEATURES) for (let i = 0; i < 3; i++) ids.push(`server/app/${f}/S${i}.java`, `client/${f}/c${i}.ts`);
    for (const c of UI) for (let i = 0; i < 3; i++) ids.push(`lib/ui/${c}/${c}${i}.ts`);
    ids.push('lib/ui/index.ts', 'client/app.routes.ts');
    const files = ids.sort().map((id) => ({ id, lang: id.endsWith('.java') ? 'Java' : 'TypeScript', loc: { code: 10, comment: 0, blank: 0 }, test: false }));
    const edges: Edge[] = [];
    const dep = (from: string, to: string) => edges.push({ from, to, kind: 'import', line: edges.length + 1, spec: to });
    for (const f of FEATURES) for (let i = 0; i < 3; i++) { dep(`client/${f}/c${i}.ts`, `server/app/${f}/S${i}.java`); dep(`client/${f}/c${i}.ts`, `client/${f}/c${(i + 1) % 3}.ts`); }
    for (const c of UI) { for (let i = 0; i < 3; i++) dep(`lib/ui/${c}/${c}${i}.ts`, `lib/ui/${c}/${c}${(i + 1) % 3}.ts`); dep('lib/ui/index.ts', `lib/ui/${c}/${c}0.ts`); }
    // The library's list is used only by the alpha feature, heavily; the root router uses every feature and the library.
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) dep(`client/alpha/c${i}.ts`, `lib/ui/list/list${j}.ts`);
    for (const f of FEATURES) dep('client/app.routes.ts', `client/${f}/c0.ts`);
    dep('client/app.routes.ts', 'lib/ui/index.ts');
    dep('client/app.routes.ts', 'lib/ui/menu/menu0.ts');
    return { files, edges };
}

test('leftovers of a separate library stay together and never join an app feature or mix feature roots', () => {
    const { files, edges } = fixture();
    const r = buildGroups(files, edges);
    const groupOf = new Map(r.groups.flatMap((g) => g.files.map((f) => [f, g.id] as const)));
    for (const f of FEATURES) assert.equal(groupOf.get(`client/${f}/c0.ts`), f);
    const lib = files.filter((f) => f.id.startsWith('lib/ui/')).map((f) => groupOf.get(f.id));
    assert.equal(new Set(lib).size, 1, `library files spread over ${[...new Set(lib)].join(', ')}`);
    assert.notEqual(lib[0], 'alpha');
    assert.notEqual(groupOf.get('client/app.routes.ts'), lib[0]);
    assert.deepEqual(buildGroups(fixture().files, fixture().edges).groups.map((g) => [g.id, g.files]), r.groups.map((g) => [g.id, g.files]));
});
