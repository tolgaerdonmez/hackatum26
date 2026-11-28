/**
 * Scores a reference architecture against a documented architecture (ArDoCo, ArchEval ground truth): from a semantic
 * matching of ground-truth components to target modules (made by a judge model, with reasons), computes component
 * recall, precision and F1, naming, edge precision/recall/F1 and layer direction. Deterministic given the matching.
 */

export interface Truth {
    repo: string;
    nodes: { id: string; name: string; description: string; in_scope?: boolean; external?: boolean }[];
    edges: { from: string; to: string }[];
    /** Layer order, top first: an upper layer may depend on a lower one, never the reverse. An entry may be a group of
     *  components on the same layer (no order among them). */
    layers: (string | string[])[];
}

/** The judge's matching: per ground-truth component the target modules that implement it. A module matches at most one component. */
export interface Matching {
    nodes: { gt: string; matches: string[]; naming: 'exact' | 'synonym' | 'different' | 'none'; reason: string }[];
    unmatched_modules?: { module: string; reason: string }[];
}

export interface RefLike { modules: { name: string; kind?: string; may_depend_on: string[] }[]; externals?: { name: string; used_by: string[] }[] }

/** Modules plus external systems as entities: an external is matchable like a module, and each module using it has an edge to it. */
export function entities(ref: RefLike): RefLike['modules'] {
    const ext = ref.externals ?? [];
    return [
        ...ref.modules.map((m) => ({ ...m, may_depend_on: [...m.may_depend_on, ...ext.filter((x) => x.used_by.includes(m.name)).map((x) => x.name)] })),
        ...ext.map((x) => ({ name: x.name, kind: 'external', may_depend_on: [] })),
    ];
}

const f1 = (p: number, r: number) => (p + r ? +((2 * p * r) / (p + r)).toFixed(3) : 0);
const r3 = (x: number) => +x.toFixed(3);

export function score(truth: Truth, refIn: RefLike, m: Matching, inScopeOnly = true) {
    const ref = { modules: entities(refIn) };
    const nodes = truth.nodes.filter((n) => !inScopeOnly || n.in_scope !== false);
    const ids = new Set(nodes.map((n) => n.id));
    const toGt = new Map<string, string>();
    const errors: string[] = [];
    const names = new Set(ref.modules.map((x) => x.name));
    for (const x of m.nodes) {
        if (!truth.nodes.some((n) => n.id === x.gt)) errors.push('unknown ground-truth node ' + x.gt);
        for (const mod of x.matches) {
            if (!names.has(mod)) { errors.push('unknown module ' + mod); continue; }
            if (toGt.has(mod) && toGt.get(mod) !== x.gt) { errors.push(mod + ' matched to ' + toGt.get(mod) + ' and ' + x.gt + '; kept the first'); continue; }
            toGt.set(mod, x.gt);
        }
    }
    const matched = nodes.filter((n) => m.nodes.some((x) => x.gt === n.id && x.matches.some((mod) => toGt.get(mod) === n.id)));
    const recall = nodes.length ? matched.length / nodes.length : 0;
    const usedModules = [...toGt].filter(([, g]) => ids.has(g)).length;
    // Peripheral modules (documentation sites, examples, benchmarks, test support) are no part of a documented architecture.
    const core = ref.modules.filter((x) => x.kind !== 'peripheral');
    const usedCore = [...toGt].filter(([mod, g]) => ids.has(g) && core.some((x) => x.name === mod)).length;
    const precision = core.length ? usedCore / core.length : 0;
    const NAMING = { exact: 1, synonym: 0.5, different: 0, none: 0 } as const;
    const naming = matched.length ? matched.reduce((s, n) => s + NAMING[m.nodes.find((x) => x.gt === n.id)!.naming] , 0) / matched.length : 0;
    const gtEdges = new Set(truth.edges.filter((e) => ids.has(e.from) && ids.has(e.to)).map((e) => e.from + '>' + e.to));
    const refEdges = new Set<string>();
    for (const mod of ref.modules) for (const d of mod.may_depend_on) {
        const a = toGt.get(mod.name), b = toGt.get(d);
        if (a && b && a !== b && ids.has(a) && ids.has(b)) refEdges.add(a + '>' + b);
    }
    const hit = [...refEdges].filter((e) => gtEdges.has(e)).length;
    const ep = refEdges.size ? hit / refEdges.size : 0, er = gtEdges.size ? hit / gtEdges.size : 0;
    // Layer direction: each pair of layers (upper, lower) whose components are both matched counts when the target never
    // lets the lower one depend on the upper one.
    const isMatched = (l: string) => ids.has(l) && matched.some((n) => n.id === l);
    const layers = truth.layers.map((l) => (Array.isArray(l) ? l : [l]).filter(isMatched)).filter((g) => g.length);
    const pairs: { upper: string; lower: string; ok: boolean }[] = [];
    for (let i = 0; i < layers.length; i++) for (let j = i + 1; j < layers.length; j++) for (const u of layers[i]) for (const w of layers[j]) pairs.push({ upper: u, lower: w, ok: !refEdges.has(w + '>' + u) });
    return {
        components: nodes.length, matched: matched.length, componentRecall: r3(recall), componentPrecision: r3(precision), componentF1: f1(precision, recall), naming: r3(naming),
        targetModules: ref.modules.length, peripheralModules: ref.modules.length - core.length, // A ground truth without edges (a layer stack, or a static view of a runtime picture) scores no edges.
        edges: !gtEdges.size ? null : { truth: gtEdges.size, reference: refEdges.size, hit, precision: r3(ep), recall: r3(er), f1: f1(ep, er), missing: [...gtEdges].filter((e) => !refEdges.has(e)), extra: [...refEdges].filter((e) => !gtEdges.has(e)) },
        layerDirection: pairs.length ? { pairs: pairs.length, correct: pairs.filter((p) => p.ok).length, score: r3(pairs.filter((p) => p.ok).length / pairs.length), wrong: pairs.filter((p) => !p.ok).map((p) => p.lower + '>' + p.upper) } : null,
        errors,
    };
}
