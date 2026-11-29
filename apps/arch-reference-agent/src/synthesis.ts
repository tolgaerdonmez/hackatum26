/**
 * Synthesis output: the curated items of the synthesis agent, bundled where one change fixes several of them, scored on
 * arch-agent's deterministic scale, plus every arch-agent finding no item cites. depgraph's Fix first ranks this one list
 * (--agent-findings) with its own items; ranked.json does not carry a competing headline order.
 */
import type { Curated, RankInput } from './compare.ts';
import { EFFORT, IMPACT } from './compare.ts';

/** Kinds where findings about the same pair of modules are fixed by one change (a dependency between two modules). */
const PAIR_KINDS = new Set(['forbidden_dependency', 'cycle', 'leaky_boundary', 'layering', 'dependency']);

/**
 * Bundles the curated items one change fixes: items whose arch-agent findings share a forbidden target file, and items
 * about a dependency between the same two modules (the module pair most of their import locations cross). The first item
 * of a bundle (the agent lists the most important first) gives the title, explanation and fix; the others' ids join it.
 * Deterministic: depends only on the items, their order and the locations of the findings they cite.
 */
export function bundleItems(items: RankInput[], arch: Map<string, any>, moduleOf: (p: string) => string | null): { items: RankInput[]; bundled: number } {
    const keys = items.map((it) => {
        const fs = (it.arch_agent_ids ?? []).map((id) => arch.get(id)).filter(Boolean);
        const targets = new Set<string>();
        const pairs = new Map<string, number>();
        for (const f of fs) for (const l of f.locations ?? []) {
            if (!l.target_path) continue;
            if (f.origin === 'rule-check' && f.kind === 'forbidden_dependency') targets.add('t:' + l.target_path);
            const a = moduleOf(l.path), b = moduleOf(l.target_path);
            if (a && b && a !== b) pairs.set(a + '>' + b, (pairs.get(a + '>' + b) ?? 0) + 1);
        }
        const kinds = new Set([it.kind, ...fs.map((f) => f.kind)]);
        const top = [...pairs].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0];
        const pair = top && [...kinds].some((k) => PAIR_KINDS.has(k)) ? ['p:' + top[0]] : [];
        return [...targets, ...pair];
    });
    const parent = items.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const owner = new Map<string, number>();
    keys.forEach((ks, i) => { for (const k of ks) { const o = owner.get(k); if (o === undefined) owner.set(k, i); else { const a = find(o), b = find(i); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b); } } });
    const groups = new Map<number, number[]>();
    items.forEach((_, i) => (groups.get(find(i)) ?? groups.set(find(i), []).get(find(i))!).push(i));
    const imp = (x: keyof typeof IMPACT) => IMPACT[x], eff = (x: keyof typeof EFFORT) => EFFORT[x];
    const out: RankInput[] = [];
    let bundled = 0;
    for (const idx of [...groups.values()].sort((a, b) => a[0] - b[0])) {
        const its = idx.map((i) => items[i]);
        const head = its[0];
        if (its.length > 1) bundled += its.length - 1;
        out.push({
            ...head,
            arch_agent_ids: [...new Set(its.flatMap((x) => x.arch_agent_ids ?? []))],
            gap_ids: [...new Set(its.flatMap((x) => x.gap_ids ?? []))],
            impact: its.map((x) => x.impact).sort((a, b) => imp(b) - imp(a))[0],
            effort: its.map((x) => x.effort).sort((a, b) => eff(b) - eff(a))[0],
            confidence: Math.max(...its.map((x) => x.confidence)),
            ...(its.length > 1 ? { explanation: head.explanation + ' Also covers: ' + its.slice(1).map((x) => x.title).join('; ') + '.' } : {}),
        });
    }
    return { items: out, bundled };
}

/**
 * Scores on arch-agent's scale, so depgraph's percentile of the score compares like with like: the sum of the scores
 * of the arch-agent findings an item fixes (one change worth all of them), else the deterministic score arch-agent gives
 * a review finding at the item's first location; x 1.25 when both sides found it.
 */
export function oneList(cur: Curated[], ranked: any[], archAll: any[], refScore: (locations: any[]) => number, refLocations: (id: string) => any[] = () => []): any[] {
    const byId = new Map(ranked.map((x) => [x.id, x]));
    const archBy = new Map(archAll.map((f) => [f.id, f]));
    const cited = new Set(cur.flatMap((c) => c.arch_agent_ids));
    const items = cur.map((c) => {
        const sum = c.arch_agent_ids.reduce((s, id) => s + (archBy.get(id)?.score ?? 0), 0);
        const base = sum > 0 ? sum : refScore(c.locations);
        // depgraph shows the first locations of an item: take each source's first location, then each one's second, ...,
        // the sources in order of their score, so a bundle opens at every problem it fixes, not only its best one
        const lists = [...c.arch_agent_ids.map((id) => archBy.get(id)).filter(Boolean).sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).map((f) => f.locations ?? []), ...c.gap_ids.map(refLocations)];
        const seen = new Set<string>(), locations: any[] = [];
        for (let k = 0; lists.some((l) => l.length > k); k++) for (const l of lists) { const x = l[k]; if (!x) continue; const key = x.path + ':' + x.start_line; if (seen.has(key)) continue; seen.add(key); locations.push(x); }
        return { ...byId.get(c.id), synthesis_score: c.score, score: +(base * (c.source === 'both' ? 1.25 : 1)).toFixed(3), ...(locations.length ? { locations } : {}) };
    });
    const rest = archAll.filter((f) => !cited.has(f.id)).map((f) => ({ ...f, source: 'arch-agent' }));
    const all = [...items, ...rest].sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || String(a.id).localeCompare(String(b.id)));
    all.forEach((x, k) => (x.rank = k + 1));
    return all;
}

