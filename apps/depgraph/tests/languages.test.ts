import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { bucketOf, pythonPackages } from '../src/groups/buckets.js';
import { declarationKind } from '../src/arch/metrics.js';
import { Collector } from '../src/imports/common.js';
import { dartPackages, extractDart, parseDartDirectives, stripDartComments } from '../src/imports/dart.js';
import { extractPython, logicalLines, parsePythonImports } from '../src/imports/python.js';
import { isGenerated, isTestPath } from '../src/scan.js';
import type { FileNode } from '../src/types.js';

const node = (id: string): FileNode => ({ id, lang: id.endsWith('.py') ? 'Python' : 'Dart', loc: { code: 1, comment: 0, blank: 0 }, test: isTestPath(id) });

function repo(files: Record<string, string>): string {
    const root = mkdtempSync(path.join(tmpdir(), 'depgraph-lang-'));
    for (const [p, text] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
        writeFileSync(path.join(root, p), text);
    }
    return root;
}

test('python: logical lines join brackets and continuations and blank strings', () => {
    const ll = logicalLines('from a import (\n  b,\n  c)\nx = """\nimport fake\n"""\nimport d, \\\n  e  # comment import f\n');
    assert.deepEqual(ll.map((l) => l.line), [1, 4, 7]);
    assert.ok(!ll.some((l) => l.text.includes('fake')));
});

test('python: import statements', () => {
    const imps = parsePythonImports([
        'import os, a.b as ab',
        'from . import x, y as z',
        'from ..pkg.mod import (One,',
        '    Two)',
        'from m import *',
        'def f():',
        '    from lazy.mod import thing',
        's = "import notreal"',
        "if TYPE_CHECKING: import typed.mod",
    ].join('\n'));
    assert.deepEqual(imps.map((i) => [i.line, i.level, i.module, i.names.join(','), i.plain]), [
        [1, 0, 'os', '', true], [1, 0, 'a.b', '', true],
        [2, 1, '', 'x,y', false],
        [3, 2, 'pkg.mod', 'One,Two', false],
        [5, 0, 'm', '*', false],
        [7, 0, 'lazy.mod', 'thing', false],
        [9, 0, 'typed.mod', '', true],
    ]);
});

test('python: resolution over source roots, packages, submodules and relative imports', () => {
    const files: Record<string, string> = {
        'functions/main.py': 'from infrastructure import utils\nfrom domain.entities.user import User\nimport pandas\nfrom domain.missing import X\n',
        'functions/domain/__init__.py': '',
        'functions/domain/entities/__init__.py': '',
        'functions/domain/entities/user.py': 'from .base import Base\nfrom .. import usecases\n',
        'functions/domain/entities/base.py': '',
        'functions/domain/usecases/__init__.py': '',
        'functions/infrastructure/__init__.py': '',
        'functions/infrastructure/utils.py': 'import domain.entities.user\n',
        'tests/test_user.py': 'from domain.entities.user import User\n',
        'src/pkg/__init__.py': 'from pkg.core import run\n',
        'src/pkg/core.py': '',
    };
    const root = repo(files);
    try {
        const out = new Collector(new Set(Object.keys(files)));
        extractPython(root, Object.keys(files).map(node), out);
        const r = out.result();
        const edges = r.edges.map((e) => `${e.from} -> ${e.to}`);
        assert.deepEqual(edges, [
            'functions/domain/entities/user.py -> functions/domain/entities/base.py',
            'functions/domain/entities/user.py -> functions/domain/usecases/__init__.py',
            'functions/infrastructure/utils.py -> functions/domain/entities/user.py',
            'functions/main.py -> functions/infrastructure/utils.py',
            'functions/main.py -> functions/domain/entities/user.py',
            'src/pkg/__init__.py -> src/pkg/core.py',
            'tests/test_user.py -> functions/domain/entities/user.py',
        ]);
        assert.deepEqual(r.unresolved.map((u) => [u.spec, u.external]), [['pandas', true], ['domain.missing import X', false]]);
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test('python: a repository module named like a third-party package does not capture its imports', () => {
    const files: Record<string, string> = {
        'config/langfuse.py': 'from langfuse import Langfuse\nfrom langfuse.callback import CallbackHandler\nimport langfuse\n',
        'domain/index.py': 'from langfuse.client import Client\nfrom config import langfuse\n',
        'domain/missing.py': 'from domain.nope import X\n',
    };
    const root = repo(files);
    try {
        const out = new Collector(new Set(Object.keys(files)));
        extractPython(root, Object.keys(files).map(node), out);
        const r = out.result();
        assert.deepEqual(r.edges.map((e) => `${e.from} -> ${e.to}`), ['domain/index.py -> config/langfuse.py']);
        assert.deepEqual(r.unresolved.map((u) => [u.from, u.spec, u.external]), [
            ['config/langfuse.py', 'langfuse import Langfuse', true],
            ['config/langfuse.py', 'langfuse.callback import CallbackHandler', true],
            ['config/langfuse.py', 'langfuse', true],
            ['domain/index.py', 'langfuse.client import Client', true],
            ['domain/missing.py', 'domain.nope import X', false],
        ]);
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test('dart: directives, configurations, parts, comments', () => {
    const src = [
        '// header with import \'nope.dart\';',
        'library my.lib;',
        '/* block /* nested */ still */',
        "@JS()",
        "import 'package:app/a.dart' show A;",
        "import 'b.dart' if (dart.library.html) 'b_web.dart' if (dart.library.io) 'b_io.dart';",
        "export \"src/c.dart\";",
        "part 'p.g.dart';",
        "class X { final s = \"import 'fake.dart';\"; }",
        "import 'after_decl.dart';",
    ].join('\n');
    const ds = parseDartDirectives(src);
    assert.deepEqual(ds.map((d) => [d.kind, d.uris, d.line]), [
        ['import', ['package:app/a.dart'], 5],
        ['import', ['b.dart', 'b_web.dart', 'b_io.dart'], 6],
        ['export', ['src/c.dart'], 7],
        ['part', ['p.g.dart'], 8],
    ]);
    assert.equal(stripDartComments('a /* x\ny */ b').split('\n').length, 2);
    assert.deepEqual(parseDartDirectives("part of 'lib.dart';").map((d) => [d.kind, d.uris[0], !!d.byName]), [['part-of', 'lib.dart', false]]);
    assert.deepEqual(parseDartDirectives('part of my.lib;').map((d) => [d.kind, d.uris[0], d.byName]), [['part-of', 'my.lib', true]]);
});

test('dart: package and relative resolution, one edge per part', () => {
    const files: Record<string, string> = {
        'pubspec.yaml': 'name: app\n',
        'lib/main.dart': "import 'package:app/x/a.dart';\nimport 'package:flutter/material.dart';\nimport 'dart:io';\npart 'main.part.dart';\n",
        'lib/main.part.dart': "part of 'main.dart';\n",
        'lib/x/a.dart': "import '../y/b.dart';\nimport 'missing.dart';\n",
        'lib/y/b.dart': 'library y.b;\n',
        'lib/y/b_part.dart': 'part of y.b;\n',
        'test/a_test.dart': "import 'package:app/x/a.dart';\n",
    };
    const root = repo(files);
    try {
        const ids = Object.keys(files).filter((f) => f.endsWith('.dart'));
        assert.deepEqual(dartPackages(root, Object.keys(files)), [{ name: 'app', dir: '' }]);
        const out = new Collector(new Set(ids));
        extractDart(root, ids.map(node), Object.keys(files), out);
        const r = out.result();
        assert.deepEqual(r.edges.map((e) => `${e.from} -> ${e.to}`), [
            'lib/main.dart -> lib/x/a.dart',
            'lib/main.dart -> lib/main.part.dart',
            'lib/x/a.dart -> lib/y/b.dart',
            'lib/y/b.dart -> lib/y/b_part.dart',
            'test/a_test.dart -> lib/x/a.dart',
        ]);
        assert.deepEqual(r.unresolved.map((u) => [u.spec, u.external]), [
            ['package:flutter/material.dart', true], ['dart:io', true], ['missing.dart', false],
        ]);
    } finally { rmSync(root, { recursive: true, force: true }); }
});

test('python and dart test paths, generated markers and abstractness', () => {
    for (const p of ['tests/x.py', 'app/test_x.py', 'app/x_test.py', 'conftest.py', 'lib/a_test.dart', 'test/b.dart']) assert.ok(isTestPath(p), p);
    for (const p of ['app/testing_utils.py', 'lib/contest.dart']) assert.ok(!isTestPath(p), p);
    assert.ok(isGenerated('// GENERATED CODE - DO NOT MODIFY BY HAND\n\npart of x;', 'c'));
    assert.ok(!isGenerated('// generated code helper\nclass A {}', 'c'));
    assert.deepEqual(declarationKind('Python', 'from abc import ABC\nclass IRepo(ABC):\n    pass\n'), { typed: true, abstract: true });
    assert.deepEqual(declarationKind('Python', 'class Repo(IRepo):\n    pass\ndef f():\n    pass\n'), { typed: true, abstract: false });
    assert.deepEqual(declarationKind('Dart', 'abstract class IRepo {}\nabstract interface class Port {}\nmixin M {}\n'), { typed: true, abstract: true });
    assert.deepEqual(declarationKind('Dart', 'abstract class IRepo {}\nclass Repo implements IRepo {}\n'), { typed: true, abstract: false });
});

test('python files inside a package are code, not loose scripts', () => {
    const files = [node('app/__init__.py'), node('app/core.py'), node('loose.py')];
    const pkgs = pythonPackages(files);
    assert.equal(bucketOf(files[1], [], new Set(), pkgs), 'other');
    assert.equal(bucketOf(files[2], [], new Set(), pkgs), 'scripts');
});
