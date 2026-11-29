/**
 * depgraph's Fix-first items as tnil recommendations: paths and module names instead of indices, a stable id, one
 * deterministic action sentence per kind, and the selection by score, scope and count. Nothing is re-scored or
 * re-sorted: rank n is item n of the viewer's Fix-first list.
 */
// depgraph's types reach its clustering code, whose ngraph.leiden typings are an ambient file depgraph's own program includes.
/// <reference path="../../../depgraph/src/clustering/ngraph.d.ts" />
import { createHash } from 'node:crypto';
import type { ArchResult, FixItem } from '../../../depgraph/src/arch/types.ts';
import type { Graph } from '../../../depgraph/src/types.ts';
import type { Location, Recommendation, Selection, Source } from '../contract.ts';

/** The parts of architecture.json and graph.json the mapping reads; hand-made fixtures only need these. */
export type ArchInput = Pick<ArchResult, 'sourceBase'> & { fixFirst: FixItem[] };
export interface GraphInput { files: { id: string }[]; groups: { id: string; name: string }[] }

/** `<sourceBase><encoded path>#L<line>`, the anchor only past line 1 (as the viewer builds its code links). */
export function codeUrl(sourceBase: string | null, path: string, line: number): string | null {
    if (!sourceBase) return null;
    return sourceBase + path.split('/').map(encodeURIComponent).join('/') + (line > 1 ? `#L${line}` : '');
}

/** `<kind>-<first 8 hex digits of sha1(key)>`; counts are not part of the key, so the id survives a changed count. */
export function baseId(item: FixItem, graph: GraphInput): string {
    const key = [
        item.kind,
        item.file !== undefined ? graph.files[item.file].id : '',
        item.group !== undefined ? graph.groups[item.group].id : '',
        item.pair ? `${graph.groups[item.pair[0]].id}>${graph.groups[item.pair[1]].id}` : '',
        item.drift?.type ?? '',
        item.agent?.id ?? '',
    ].join('\0');
    return `${item.kind}-${createHash('sha1').update(key).digest('hex').slice(0, 8)}`;
}

/** The title's count of a cycle item ("Cut 12 imports a → b"), which can exceed the five stored locations. */
function cutCount(item: FixItem): number {
    const m = /^Cut (\d+) import/.exec(item.title);
    return m ? Number(m[1]) : item.at.length;
}

/** One sentence that says what to do, deterministic per kind. */
export function actionFor(item: FixItem, graph: GraphInput): string {
    // depgraph writes the item's own action (naming its code); the sentences below are for data from older builds
    if (item.action?.trim()) return item.action.trim();
    const name = (g: number): string => graph.groups[g].name;
    switch (item.kind) {
        case 'hotspot': {
            const line = item.at[0]?.line ?? 1;
            return `Split ${item.title} or move responsibilities out of it${line > 1 ? `, starting at line ${line}` : ''}.`;
        }
        case 'boundary':
            return item.pair
                ? `Use the public API of ${name(item.pair[1])} for these imports, or move the code they need there.`
                : 'Stop these imports from breaking the rule.';
        case 'cycle': {
            if (!item.pair) return 'Remove the imports listed below, or invert them, to break the dependency cycle.';
            const n = cutCount(item), from = name(item.pair[0]), to = name(item.pair[1]);
            return `Remove the ${n === 1 ? 'import' : `${n} imports`} of ${to} from ${from} listed below, or invert ${n === 1 ? 'it' : 'them'}, so that ${from} no longer depends on ${to}.`;
        }
        case 'coupling':
            return 'These files change together without importing each other: move the shared logic into one place, or make the dependency explicit.';
        case 'drift':
            switch (item.drift?.type) {
                case 'misplaced': return 'Move the file to the module it depends on, or give that module an API for it.';
                case 'split': return 'Split the module along its parts, or tie them together through one API.';
                case 'fused': return 'Merge the two modules, or cut the dependencies between them.';
                default: return 'Bring the module structure in line with the dependencies.';
            }
        case 'agent':
            return item.agent?.suggestedFix.trim() || 'Fix what the finding describes, at the locations below.';
    }
}

function locationsOf(item: FixItem, graph: GraphInput, sourceBase: string | null): Location[] {
    const at = item.at.length ? item.at : item.file !== undefined ? [{ from: item.file, to: item.file, line: 1 }] : [];
    return at.map((v) => {
        const path = graph.files[v.from].id;
        return {
            path,
            line: v.line,
            ...(v.to !== v.from ? { targetPath: graph.files[v.to].id } : {}),
            codeUrl: codeUrl(sourceBase, path, v.line),
        };
    });
}

/** Every Fix-first item in rank order; ids made unique with -2, -3 in rank order. */
export function toRecommendations(arch: ArchInput, graph: GraphInput): Recommendation[] {
    const seen = new Map<string, number>();
    return arch.fixFirst.map((item, i) => {
        const base = baseId(item, graph);
        const n = (seen.get(base) ?? 0) + 1;
        seen.set(base, n);
        const target: Recommendation['target'] = {};
        if (item.file !== undefined) target.file = graph.files[item.file].id;
        if (item.group !== undefined) target.module = graph.groups[item.group].name;
        if (item.pair) target.modules = [graph.groups[item.pair[0]].name, graph.groups[item.pair[1]].name];
        const rank = i + 1;
        return {
            id: n === 1 ? base : `${base}-${n}`,
            rank,
            kind: item.kind,
            source: item.kind === 'agent' && item.agent ? item.agent.origin : 'static',
            score: item.score,
            activity: item.activity,
            badness: item.badness,
            impact: item.reach,
            title: item.title,
            why: item.why,
            action: actionFor(item, graph),
            locations: locationsOf(item, graph, arch.sourceBase),
            target,
            graphHash: `#lens=arch&fix=${rank}`,
        };
    });
}

/** True when the scope is the whole checkout, or a location, target path or target file lies inside it. */
export function inScope(r: Recommendation, scope: string): boolean {
    if (!scope) return true;
    const prefix = scope.endsWith('/') ? scope : `${scope}/`;
    const inside = (p: string | undefined): boolean => p !== undefined && (p === scope || p.startsWith(prefix));
    return inside(r.target.file) || r.locations.some((l) => inside(l.path) || inside(l.targetPath));
}

export function select(all: Recommendation[], o: { top: number | 'all'; minScore: number; scope: string }): Selection {
    const scoped = all.filter((r) => inScope(r, o.scope));
    const eligible = scoped.filter((r) => r.score >= o.minScore);
    return {
        shown: o.top === 'all' ? eligible : eligible.slice(0, o.top),
        eligible: eligible.length,
        ranked: scoped.length,
        best: scoped.length ? Math.max(...scoped.map((r) => r.score)) : null,
    };
}
