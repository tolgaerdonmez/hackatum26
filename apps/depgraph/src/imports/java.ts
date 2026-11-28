import Parser from 'tree-sitter';
import Java from 'tree-sitter-java';
import { isTemplatePath } from '../scan.js';
import type { FileNode } from '../types.js';
import { closest, Collector, parseText, readRepoFile } from './common.js';
import { javaEndpoints, type Endpoint } from './http.js';

const TYPE_DECLS = new Set(['class_declaration', 'interface_declaration', 'enum_declaration', 'record_declaration', 'annotation_type_declaration']);

/**
 * Identifiers that may name a type: type uses, plus `Foo.bar()`, `Foo.X`, `Foo::m` and annotation names.
 * Used to find same-package references, which Java allows without an import.
 */
const REFS = `
(type_identifier) @ref
(method_invocation object: (identifier) @ref)
(field_access object: (identifier) @ref)
(method_reference . (identifier) @ref)
(marker_annotation name: (identifier) @ref)
(annotation name: (identifier) @ref)
(class_declaration name: (identifier) @decl)
(interface_declaration name: (identifier) @decl)
(enum_declaration name: (identifier) @decl)
(record_declaration name: (identifier) @decl)
(annotation_type_declaration name: (identifier) @decl)
(type_parameter (type_identifier) @decl)
`;

interface JavaImport {
    name: string;
    line: number;
    isStatic: boolean;
    wildcard: boolean;
}

export interface JavaFile {
    id: string;
    pkg: string;
    imports: JavaImport[];
    topTypes: string[];
    /** Simple names that may refer to a type, with the first line they appear on. */
    refs: Map<string, number>;
    /** Type names declared in the file (including nested types and type parameters); these shadow same-package types. */
    declared: Set<string>;
    endpoints: Endpoint[];
}

const dotted = (n: Parser.SyntaxNode) => n.text.replace(/\s+/g, '');

/**
 * Parses the Java files, except code templates (`isTemplatePath`: placeholder packages such as `${packageName}` or
 * files under `resources/.../templates/`). Templates are copied into generated projects, not compiled with the
 * repository; resolving them would make them import targets of (and importers of) real classes that share their
 * package or simple names. Skipped templates have no edges and no unresolved imports.
 */
export function parseJavaFiles(repoRoot: string, files: FileNode[], out: Collector): JavaFile[] {
    const parser = new Parser();
    parser.setLanguage(Java);
    const refsQuery = new Parser.Query(Java, REFS);
    const result: JavaFile[] = [];
    for (const f of files) {
        if (isTemplatePath(f.id)) continue;
        const text = readRepoFile(repoRoot, f.id);
        if (text === undefined) {
            out.fail(f.id, 'unreadable');
            continue;
        }
        let tree: Parser.Tree;
        try {
            tree = parseText(parser, text);
        } catch (e) {
            out.fail(f.id, `parse error: ${(e as Error).message}`);
            continue;
        }
        if (tree.rootNode.hasError) out.withErrors.push(f.id);
        const jf: JavaFile = { id: f.id, pkg: '', imports: [], topTypes: [], refs: new Map(), declared: new Set(), endpoints: [] };
        for (const child of tree.rootNode.namedChildren) {
            if (child.type === 'package_declaration') {
                const name = child.namedChildren.find((c) => c.type === 'scoped_identifier' || c.type === 'identifier');
                if (name) jf.pkg = dotted(name);
            } else if (child.type === 'import_declaration') {
                const name = child.namedChildren.find((c) => c.type === 'scoped_identifier' || c.type === 'identifier');
                if (!name) continue;
                jf.imports.push({
                    name: dotted(name),
                    line: child.startPosition.row + 1,
                    isStatic: child.children.some((c) => c.type === 'static'),
                    wildcard: child.namedChildren.some((c) => c.type === 'asterisk'),
                });
            } else if (TYPE_DECLS.has(child.type)) {
                const name = child.childForFieldName('name');
                if (name) jf.topTypes.push(name.text);
                jf.endpoints.push(...javaEndpoints(child));
            }
        }
        for (const { name, node } of refsQuery.captures(tree.rootNode)) {
            const text = node.text;
            if (name === 'decl') {
                jf.declared.add(text);
                continue;
            }
            // Only uppercase-initial names can be types by convention; skip `Inner` in `Outer.Inner`.
            const c = text.charCodeAt(0);
            if (c < 65 || c > 90) continue;
            const parent = node.parent;
            if (parent?.type === 'scoped_type_identifier' && parent.firstNamedChild?.id !== node.id) continue;
            if (!jf.refs.has(text)) jf.refs.set(text, node.startPosition.row + 1);
        }
        result.push(jf);
    }
    return result;
}

/** Resolves Java imports and same-package references to the files declaring the referenced top-level types. */
export function resolveJava(parsed: JavaFile[], out: Collector): void {
    const byFqn = new Map<string, string[]>();
    const byPkg = new Map<string, Map<string, string[]>>();
    for (const jf of parsed) {
        const names = jf.topTypes.length ? jf.topTypes : [jf.id.slice(jf.id.lastIndexOf('/') + 1).replace(/\.java$/, '')];
        for (const n of names) {
            const fqn = jf.pkg ? `${jf.pkg}.${n}` : n;
            (byFqn.get(fqn) ?? byFqn.set(fqn, []).get(fqn)!).push(jf.id);
            const pkgTypes = byPkg.get(jf.pkg) ?? byPkg.set(jf.pkg, new Map()).get(jf.pkg)!;
            (pkgTypes.get(n) ?? pkgTypes.set(n, []).get(n)!).push(jf.id);
        }
    }
    // An unresolved import counts as internal when its package is a repo package (the type is generated or excluded),
    // or starts with the common prefix of the repo packages sharing its first two segments, if that prefix has at
    // least three segments. So `org.apache.commons.io` stays external although the repo vendors a class under
    // `org.apache.commons.lang`, and shims under `org.junit.rules` do not make `org.junit.jupiter.api` internal.
    const clusterPrefix = new Map<string, string[]>();
    for (const pkg of byPkg.keys()) {
        if (!pkg) continue;
        const segs = pkg.split('.');
        const key = segs.slice(0, 2).join('.');
        const prev = clusterPrefix.get(key);
        if (!prev) clusterPrefix.set(key, segs);
        else {
            let n = 0;
            while (n < prev.length && n < segs.length && prev[n] === segs[n]) n++;
            clusterPrefix.set(key, prev.slice(0, n));
        }
    }
    const isExternal = (name: string, isPackage: boolean) => {
        const segs = name.split('.');
        const firstType = segs.findIndex((s) => /^[A-Z]/.test(s));
        const pkg = isPackage || firstType < 0 ? segs : segs.slice(0, firstType);
        if (byPkg.has(pkg.join('.'))) return false;
        const prefix = clusterPrefix.get(pkg.slice(0, 2).join('.'));
        return !prefix || prefix.length < 3 || prefix.length > pkg.length || prefix.some((p, i) => pkg[i] !== p);
    };

    /** Longest dotted prefix of `name` that is a known top-level type. */
    const typeFile = (from: string, name: string): string | undefined => {
        const segs = name.split('.');
        for (let n = segs.length; n >= 1; n--) {
            const hit = byFqn.get(segs.slice(0, n).join('.'));
            if (hit) return closest(from, hit);
        }
        return undefined;
    };

    for (const jf of parsed) {
        const imported = new Set<string>();
        for (const imp of jf.imports) {
            const base = { from: jf.id, line: imp.line, kind: 'import' as const };
            if (imp.wildcard && !imp.isStatic && byPkg.has(imp.name)) {
                const spec = `${imp.name}.*`;
                for (const targets of byPkg.get(imp.name)!.values()) out.edge({ ...base, to: closest(jf.id, targets), spec });
                continue;
            }
            const spec = imp.wildcard ? `${imp.name}.*` : imp.name;
            const to = typeFile(jf.id, imp.name);
            if (to) {
                out.edge({ ...base, to, spec });
                if (!imp.wildcard && !imp.isStatic) imported.add(imp.name.slice(imp.name.lastIndexOf('.') + 1));
            } else {
                out.miss({ from: jf.id, spec, line: imp.line, external: isExternal(imp.name, imp.wildcard && !imp.isStatic) });
                if (!imp.wildcard && !imp.isStatic) imported.add(imp.name.slice(imp.name.lastIndexOf('.') + 1));
            }
        }
        // Same-package references: a simple name that matches a top-level type of this package and is
        // neither imported explicitly nor declared in this file (nested types, type parameters shadow it).
        const pkgTypes = byPkg.get(jf.pkg);
        if (!pkgTypes) continue;
        for (const [name, line] of jf.refs) {
            if (imported.has(name) || jf.declared.has(name)) continue;
            const targets = pkgTypes.get(name);
            if (!targets) continue;
            out.edge({ from: jf.id, to: closest(jf.id, targets), kind: 'import', line, spec: jf.pkg ? `${jf.pkg}.${name}` : name });
        }
    }
}
