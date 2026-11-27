/**
 * Turns groups into an editable features file. For each group, a small dynamic program over the directory tree of all
 * grouped files picks, per directory, the cheaper of "include `dir/**` and exclude the other groups' parts inside it"
 * and "describe each subdirectory separately, list loose files". Cost = number of patterns. Among grouped files the
 * patterns are exact (no overlaps between groups, so group order does not matter). Pass `unassigned` (from
 * GroupResult) to keep unassigned files out too; without it they may be swept into a `dir/**` glob, because the group
 * list alone does not say which files exist outside groups.
 */
import type { FeaturesFile, Group } from '../types.js';
import { cmp } from './util.js';

interface Node {
    path: string;
    children: Map<string, Node>;
    /** Direct files: id -> group. */
    files: Map<string, string>;
    /** Subtree file counts per group. */
    counts: Map<string, number>;
    total: number;
}

const GLOB_SPECIAL = /[*?[\](){}!+@\\]/g;
const esc = (p: string) => p.replace(GLOB_SPECIAL, (c) => `\\${c}`);
const dirGlob = (p: string) => (p ? `${esc(p)}/**` : '**');

/** Owner of unassigned files in the trie; never a group id (slugs are non-empty). */
const NONE = '';

function buildTrie(groups: Group[], unassigned: string[]): Node {
    const root: Node = { path: '', children: new Map(), files: new Map(), counts: new Map(), total: 0 };
    for (const g of [...groups, { id: NONE, files: unassigned }]) {
        for (const id of g.files) {
            const parts = id.split('/');
            let n = root;
            const bump = (x: Node) => { x.counts.set(g.id, (x.counts.get(g.id) ?? 0) + 1); x.total++; };
            bump(n);
            for (let i = 0; i < parts.length - 1; i++) {
                let c = n.children.get(parts[i]);
                if (!c) {
                    c = { path: n.path ? `${n.path}/${parts[i]}` : parts[i], children: new Map(), files: new Map(), counts: new Map(), total: 0 };
                    n.children.set(parts[i], c);
                }
                n = c;
                bump(n);
            }
            n.files.set(id, g.id);
        }
    }
    return root;
}

interface Patterns { include: string[]; exclude: string[] }

const size = (p: Patterns) => p.include.length + p.exclude.length;

/** Patterns excluding every other group's files below `n`, assuming `n/**` is included for group `g`. */
function exclusions(n: Node, g: string): string[] {
    const out: string[] = [];
    for (const c of [...n.children.values()].sort((a, b) => cmp(a.path, b.path))) {
        const mine = c.counts.get(g) ?? 0;
        if (mine === c.total) continue;
        if (mine === 0) out.push(dirGlob(c.path));
        else out.push(...exclusions(c, g));
    }
    for (const [id, owner] of [...n.files].sort((a, b) => cmp(a[0], b[0]))) if (owner !== g) out.push(esc(id));
    return out;
}

function describe(n: Node, g: string): Patterns {
    if (!(n.counts.get(g) ?? 0)) return { include: [], exclude: [] };
    const asGlob: Patterns = { include: [dirGlob(n.path)], exclude: exclusions(n, g) };
    if (asGlob.exclude.length === 0) return asGlob;
    const split: Patterns = { include: [], exclude: [] };
    for (const c of [...n.children.values()].sort((a, b) => cmp(a.path, b.path))) {
        const p = describe(c, g);
        split.include.push(...p.include);
        split.exclude.push(...p.exclude);
    }
    for (const [id, owner] of [...n.files].sort((a, b) => cmp(a[0], b[0]))) if (owner === g) split.include.push(esc(id));
    return size(asGlob) <= size(split) ? asGlob : split;
}

export function suggestFeatures(groups: Group[], unassigned: string[] = []): FeaturesFile {
    const trie = buildTrie(groups, unassigned);
    const out: FeaturesFile = { groups: {} };
    for (const g of [...groups].sort((a, b) => cmp(a.id, b.id))) {
        if (!g.files.length) continue;
        const p = describe(trie, g.id);
        out.groups[g.id] = {
            name: g.name,
            include: [...p.include].sort(cmp),
            ...(p.exclude.length ? { exclude: [...new Set(p.exclude)].sort(cmp) } : {}),
        };
    }
    return out;
}
