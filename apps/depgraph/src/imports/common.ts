import { readFileSync } from 'node:fs';
import path from 'node:path';
import Parser from 'tree-sitter';
import type { Edge, UnresolvedImport } from '../types.js';

/** Parses `text`; node tree-sitter rejects strings over 32 KB unless the buffer is sized explicitly. */
export function parseText(parser: Parser, text: string): Parser.Tree {
    return parser.parse(text, undefined, { bufferSize: text.length * 2 + 1024 });
}

export function readRepoFile(repoRoot: string, id: string): string | undefined {
    try {
        return readFileSync(path.join(repoRoot, id), 'utf8');
    } catch {
        return undefined;
    }
}

/** Text of a JS/TS `string` or substitution-free `template_string` node without its quotes; undefined otherwise. */
export function stringValue(node: Parser.SyntaxNode): string | undefined {
    if (node.type === 'string') return node.text.slice(1, -1);
    if (node.type === 'template_string' && !node.namedChildren.some((c) => c.type === 'template_substitution')) return node.text.slice(1, -1);
    return undefined;
}

/** Collects edges and unresolved imports, deduplicating and dropping self-edges and edges to unknown files. */
export class Collector {
    private readonly edges = new Map<string, Edge>();
    private readonly unresolved = new Map<string, UnresolvedImport>();
    /** Files that failed to read or parse, by stage. */
    readonly failures: { id: string; reason: string }[] = [];
    /** Files tree-sitter parsed with syntax errors (it recovers, so their dependencies are still extracted). */
    readonly withErrors: string[] = [];

    constructor(private readonly fileIds: Set<string>) {}

    edge(e: Edge): void {
        if (e.from === e.to || !this.fileIds.has(e.to)) return;
        const key = `${e.from}\0${e.to}\0${e.line}\0${e.kind}`;
        if (!this.edges.has(key)) this.edges.set(key, e);
    }

    miss(u: UnresolvedImport): void {
        const key = `${u.from}\0${u.spec}\0${u.line}`;
        if (!this.unresolved.has(key)) this.unresolved.set(key, u);
    }

    /** Edges collected so far (pipeline trace: edges per resolver step). */
    get edgeCount(): number {
        return this.edges.size;
    }

    fail(id: string, reason: string): void {
        this.failures.push({ id, reason });
    }

    result(): { edges: Edge[]; unresolved: UnresolvedImport[] } {
        const edges = [...this.edges.values()].sort(
            (a, b) => cmp(a.from, b.from) || a.line - b.line || cmp(a.to, b.to) || cmp(a.kind, b.kind) || cmp(a.spec, b.spec),
        );
        const unresolved = [...this.unresolved.values()].sort((a, b) => cmp(a.from, b.from) || a.line - b.line || cmp(a.spec, b.spec));
        return { edges, unresolved };
    }
}

export function cmp(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** Length of the common directory prefix of two repo paths, used to break ties between equally good targets. */
export function sharedPrefix(a: string, b: string): number {
    const x = a.split('/');
    const y = b.split('/');
    let i = 0;
    while (i < x.length && i < y.length && x[i] === y[i]) i++;
    return i;
}

/** Picks the candidate closest to `from` in the directory tree; ties go to the lexicographically first path. */
export function closest(from: string, candidates: string[]): string {
    let best = candidates[0];
    let bestScore = -1;
    for (const c of [...candidates].sort(cmp)) {
        const s = sharedPrefix(from, c);
        if (s > bestScore) {
            best = c;
            bestScore = s;
        }
    }
    return best;
}
