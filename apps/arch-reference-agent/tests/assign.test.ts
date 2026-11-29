import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignDeterministic, symbolsOf, targetsOf, toReferenceFields, validateAssignments, type UnitFile } from '../src/assign.ts';

test('symbolsOf finds top-level declarations, and module-level assignments in Python', () => {
    const py = 'import os\nmodel = VertexAI()\napp = FastAPI()\n\nclass Message(BaseModel):\n    text: str\n\nasync def stream_chat(m):\n    x = 1\nmodel = model.bind()\n__all__ = []\n';
    assert.deepEqual(symbolsOf(py, 'Python').map((s) => s.name), ['model', 'app', 'Message', 'stream_chat']);
    assert.deepEqual(symbolsOf('package a;\npublic final class JenkinsService {\n  class Inner {}\n}\n', 'Java').map((s) => s.name), ['JenkinsService']);
    assert.deepEqual(symbolsOf('export class A {}\nexport const b = 1;\nfunction c() {}\n', 'TypeScript').map((s) => s.name), ['A', 'b', 'c']);
});

const ref: any = {
    modules: [
        { name: 'chat runtime', kind: 'feature', responsibility: 'ChainFactory builds chains', owns: ['chain assembly'], public_interface: [], may_depend_on: [], current: ['app'] },
        { name: 'HTTP API', kind: 'feature', responsibility: 'routes', owns: ['FastAPI app'], public_interface: ['StreamChatRequest'], may_depend_on: [], current: ['app'] },
        { name: 'settings', kind: 'platform', responsibility: 'typed settings', owns: [], public_interface: [], may_depend_on: [], current: ['config'] },
    ],
    mapping: [{ current: 'app', target: ['chat runtime', 'HTTP API'], action: 'split', detail: '' }, { current: 'config', target: ['settings'], action: 'keep', detail: '' }],
};
const files: UnitFile[] = [
    { path: 'config/env.py', module: 'config', symbols: [{ name: 'Settings', line: 1 }] },
    { path: 'app/chain_factory.py', module: 'app', symbols: [{ name: 'ChainFactory', line: 1 }] },
    { path: 'app/api.py', module: 'app', symbols: [{ name: 'StreamChatRequest', line: 1 }, { name: 'helper', line: 9 }] },
    { path: 'app/misc.py', module: 'app', symbols: [{ name: 'run', line: 1 }] },
];

test('assignDeterministic: one-target modules, exact identifiers, the rest left for the agent', () => {
    const { done, open } = assignDeterministic(ref, files);
    assert.deepEqual(done.map((d) => [d.path, d.target, d.how]), [['config/env.py', 'settings', 'single'], ['app/chain_factory.py', 'chat runtime', 'name']]);
    assert.deepEqual(open.map((f) => f.path), ['app/api.py', 'app/misc.py'], 'a file with a symbol no target names goes to the agent');
    const withReduce = { ...ref, modules: ref.modules.map((m: any) => (m.name === 'HTTP API' ? { ...m, current_symbols: [{ path: 'app/api.py', symbol: 'helper' }] } : m)) };
    const r2 = assignDeterministic(withReduce, files);
    assert.ok(r2.done.some((d) => d.path === 'app/api.py' && d.symbol === 'helper' && d.how === 'reduce'));
});

test('validateAssignments and toReferenceFields', () => {
    const open = new Map(files.map((f) => [f.path, f]));
    const mapped = targetsOf(ref);
    assert.deepEqual(validateAssignments([{ path: 'app/api.py', target: 'HTTP API' }], open, mapped), []);
    assert.equal(validateAssignments([{ path: 'app/api.py', target: 'settings' }], open, mapped).length, 1, 'settings is not a target of app');
    assert.equal(validateAssignments([{ path: 'app/api.py', symbol: 'nope', target: 'HTTP API' }], open, mapped).length, 1);
    assert.equal(validateAssignments([{ path: 'x.py', target: 'HTTP API' }], open, mapped).length, 1);
    const f = toReferenceFields(ref, [
        { path: 'app/api.py', symbol: 'StreamChatRequest', target: 'HTTP API', how: 'agent' }, { path: 'app/api.py', symbol: 'helper', target: 'chat runtime', how: 'agent' },
        { path: 'app/misc.py', target: 'chat runtime', how: 'imports' }, { path: 'config/env.py', target: 'settings', how: 'single' },
    ]);
    assert.deepEqual(f.get('chat runtime'), { current_files: ['app/misc.py'], current_symbols: [{ path: 'app/api.py', symbol: 'helper' }] });
    assert.deepEqual(f.get('HTTP API'), { current_files: [], current_symbols: [{ path: 'app/api.py', symbol: 'StreamChatRequest' }] });
});
