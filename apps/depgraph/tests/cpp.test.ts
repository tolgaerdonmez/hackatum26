import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { lintExcluded } from '../src/findings.js';
import { Collector } from '../src/imports/common.js';
import { extractCpp, parseCppIncludes } from '../src/imports/cpp.js';
import { isSkippedPath } from '../src/scan.js';
import type { FileNode } from '../src/types.js';

const node = (id: string): FileNode => ({ id, lang: 'C++', loc: { code: 1, comment: 0, blank: 0 }, test: false });

test('cpp: includes are read outside comments and raw strings', () => {
    const src = [
        '#include "a.h"',
        '  #  include <b/c.h> // trailing',
        '// #include "line.h"',
        '/* #include "block.h"',
        '#include "still_block.h" */',
        'const char *s = R"(',
        '#include "raw.h"',
        ')";',
        "int n = 1'000'000; /* c */",
        '#import "objc.h"',
        '#include HEADER_MACRO',
        'const char *u = "// not a comment"; ',
        '#include "after.h"',
    ].join('\n');
    assert.deepEqual(parseCppIncludes(src).map((i) => [i.line, i.spec, i.angled]), [
        [1, 'a.h', false], [2, 'b/c.h', true], [10, 'objc.h', false], [13, 'after.h', false],
    ]);
});

test('cpp: includes resolve from the includer, the root, an include directory and unique suffixes', () => {
    const files: Record<string, string> = {
        'core/object/object.cpp': [
            '#include "object.h"',
            '#include "core/os/os.h"',
            '#include <lib/api.h>',
            '#include <string.h>',
            '#include <os/log.h>',
            '#include "core/version.gen.h"',
            '#include "zlib.h"',
            '#include "thirdparty/zlib/zlib.h"',
            '#include <core/os/os.h>',
            '#include "util.h"',
        ].join('\n'),
        'core/object/object.h': '#include "../os/os.h"\n',
        'core/os/os.h': '',
        'core/string.h': '',
        'drivers/os/log.h': '',
        'sdk/include/lib/api.h': '',
        'a/util.h': '',
        'b/util.h': '',
    };
    const root = mkdtempSync(path.join(tmpdir(), 'depgraph-cpp-'));
    for (const [p, text] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
        writeFileSync(path.join(root, p), text);
    }
    const nodes = Object.keys(files).map(node);
    const out = new Collector(new Set(nodes.map((f) => f.id)));
    extractCpp(root, nodes, [...Object.keys(files), 'thirdparty/zlib/zlib.h'], out);
    const { edges, unresolved } = out.result();
    assert.deepEqual(edges.map((e) => `${e.from}:${e.line} ${e.to}`), [
        'core/object/object.cpp:1 core/object/object.h',
        'core/object/object.cpp:2 core/os/os.h',
        'core/object/object.cpp:3 sdk/include/lib/api.h',
        'core/object/object.cpp:9 core/os/os.h',
        'core/object/object.h:1 core/os/os.h',
    ]);
    // <string.h> and <os/log.h> are system headers although the repository has files of those names; a bare name with
    // two equally close candidates stays unresolved.
    assert.deepEqual(unresolved.map((u) => `${u.line} ${u.spec} ${u.external ? 'external' : 'internal'}`), [
        '4 string.h external',
        '5 os/log.h external',
        '6 core/version.gen.h internal',
        '7 zlib.h external',
        '8 thirdparty/zlib/zlib.h external',
        '10 util.h internal',
    ]);
    rmSync(root, { recursive: true, force: true });
});

test('third-party directories are left out, but not Java packages of that name', () => {
    for (const p of ['thirdparty/zlib/z.c', 'a/3rdparty/x.cpp', 'third_party/x.py', 'vendor/x.js']) {
        assert.equal(isSkippedPath(p), true, p);
        assert.equal(lintExcluded(p), true, p);
    }
    for (const p of ['src/main/java/com/shop/thirdparty/Client.java', 'core/third.cpp']) {
        assert.equal(isSkippedPath(p), false, p);
        assert.equal(lintExcluded(p), false, p);
    }
});
