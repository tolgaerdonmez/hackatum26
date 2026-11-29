/**
 * The reference architecture of an arch-reference-agent run (reference.json, and ranked.json next to it when present),
 * read for the viewer's Reference page (assets/reference.js). The page compares it with the current module graph,
 * which the viewer computes from the graph data itself; this module only checks the shape and trims the ranked list.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export interface RefModule {
    name: string; kind: string; responsibility: string; owns: string[]; public_interface: string[]; may_depend_on: string[]; current: string[];
    /** The current files that become this module, and the top-level symbols of current files that are themselves split (arch-reference-agent's assign phase). */
    current_files: string[]; current_symbols: { path: string; symbol: string }[];
}
export interface RefLayer { name: string; responsibility: string; may_depend_on: string[] }
export interface RefMapping { current: string; target: string[]; action: string; detail: string }
export interface RefLocation { path: string; start_line?: number; end_line?: number; target_path?: string }
export interface RefGap { id: string; title: string; kind: string; severity: string; modules: string[]; current: string; target: string; fix: string; locations: RefLocation[] }
export interface RefForbidden { from: string; to: string; imports: number; targetFrom: string; targetTo: string }
export interface RefRanked {
    id: string; rank: number; title: string; kind: string; source: string; impact: string | null; effort: string | null;
    explanation: string; suggested_fix: string; gap_ids: string[]; modules: string[]; locations: RefLocation[];
}

/** The reference block of the viewer data. */
export interface ViewerReference {
    /** The file or run directory as given, and the run's directory name. */
    source: string;
    run: string;
    repo: string | null;
    commit: string | null;
    model: string | null;
    paradigm: string;
    summary: string;
    rationale: string;
    principles: string[];
    layers: RefLayer[];
    modules: RefModule[];
    externals: { name: string; kind: string; purpose: string; used_by: string[] }[];
    rules: { id: string; statement: string; kind: string; rationale: string }[];
    mapping: RefMapping[];
    gaps: RefGap[];
    forbidden: RefForbidden[];
    /** The merged ranked list of the compare phase (ranked.json); null when the run has none. */
    ranked: RefRanked[] | null;
}

const MAX_LOCATIONS = 12;
const strs = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);
const str = (x: unknown): string => (typeof x === 'string' ? x : '');
const loc = (x: unknown): RefLocation | null => {
    const o = x as Record<string, unknown> | null;
    if (!o || typeof o.path !== 'string' || !o.path) return null;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined);
    const l: RefLocation = { path: o.path };
    if (n(o.start_line)) l.start_line = n(o.start_line);
    if (n(o.end_line)) l.end_line = n(o.end_line);
    if (typeof o.target_path === 'string' && o.target_path) l.target_path = o.target_path;
    return l;
};
const locs = (x: unknown): RefLocation[] => (Array.isArray(x) ? x.map(loc).filter((l): l is RefLocation => !!l).slice(0, MAX_LOCATIONS) : []);

/** Reads reference.json (a file, or a run directory holding it) and the ranked.json beside it. Throws on a wrong shape. */
export function readReference(arg: string): ViewerReference {
    const isDir = existsSync(arg) && statSync(arg).isDirectory();
    const file = isDir ? path.join(arg, 'reference.json') : arg;
    let raw: Record<string, unknown>;
    try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error('--reference: cannot read ' + file + ': ' + (e as Error).message); }
    if (!raw || !Array.isArray(raw.modules) || !Array.isArray(raw.mapping) || !Array.isArray(raw.gaps)) {
        throw new Error('--reference: ' + file + ' is not a reference.json of arch-reference-agent (needs modules, mapping and gaps)');
    }
    const modules: RefModule[] = (raw.modules as Record<string, unknown>[]).filter((m) => m && typeof m.name === 'string' && m.name).map((m) => ({
        name: m.name as string, kind: str(m.kind) || 'feature', responsibility: str(m.responsibility), owns: strs(m.owns),
        public_interface: strs(m.public_interface), may_depend_on: strs(m.may_depend_on), current: strs(m.current),
        current_files: strs(m.current_files),
        current_symbols: (Array.isArray(m.current_symbols) ? m.current_symbols : []).filter((x: any) => x && typeof x.path === 'string' && typeof x.symbol === 'string').map((x: any) => ({ path: x.path, symbol: x.symbol })),
    }));
    const gaps: RefGap[] = (raw.gaps as Record<string, unknown>[]).filter((x) => x && typeof x.title === 'string').map((x, i) => ({
        id: str(x.id) || 'G' + (i + 1), title: x.title as string, kind: str(x.kind) || 'other', severity: str(x.severity) || 'medium',
        modules: strs(x.modules), current: str(x.current), target: str(x.target), fix: str(x.fix), locations: locs(x.locations),
    }));
    const rankedFile = path.join(path.dirname(file), 'ranked.json');
    let ranked: RefRanked[] | null = null;
    if (existsSync(rankedFile)) {
        let r: unknown;
        try { r = JSON.parse(readFileSync(rankedFile, 'utf8')); } catch (e) { throw new Error('--reference: cannot read ' + rankedFile + ': ' + (e as Error).message); }
        if (!Array.isArray(r)) throw new Error('--reference: ' + rankedFile + ' is not a ranked list');
        ranked = (r as Record<string, unknown>[]).filter((x) => x && typeof x.title === 'string').map((x, i) => ({
            id: str(x.id) || 'R' + (i + 1), rank: typeof x.rank === 'number' ? x.rank : i + 1, title: x.title as string, kind: str(x.kind),
            source: str(x.source), impact: str(x.impact) || null, effort: str(x.effort) || null, explanation: str(x.explanation),
            suggested_fix: str(x.suggested_fix), gap_ids: strs(x.gap_ids), modules: strs(x.modules), locations: locs(x.locations),
        }));
    }
    const objs = (x: unknown) => (Array.isArray(x) ? (x as Record<string, unknown>[]).filter((o) => o && typeof o === 'object') : []);
    return {
        source: arg,
        run: path.basename(isDir ? path.resolve(arg) : path.dirname(path.resolve(file))),
        repo: str(raw.repo) || null, commit: str(raw.commit) || null, model: str(raw.model) || null,
        paradigm: str(raw.paradigm), summary: str(raw.summary), rationale: str(raw.rationale), principles: strs(raw.principles),
        layers: objs(raw.layers).filter((l) => typeof l.name === 'string').map((l) => ({ name: l.name as string, responsibility: str(l.responsibility), may_depend_on: strs(l.may_depend_on) })),
        modules,
        externals: objs(raw.externals).filter((e) => typeof e.name === 'string').map((e) => ({ name: e.name as string, kind: str(e.kind), purpose: str(e.purpose), used_by: strs(e.used_by) })),
        rules: objs(raw.rules).filter((r) => typeof r.statement === 'string').map((r, i) => ({ id: str(r.id) || 'rule-' + (i + 1), statement: r.statement as string, kind: str(r.kind), rationale: str(r.rationale) })),
        mapping: (raw.mapping as Record<string, unknown>[]).filter((m) => m && typeof m.current === 'string').map((m) => ({ current: m.current as string, target: strs(m.target), action: str(m.action) || 'keep', detail: str(m.detail) })),
        gaps,
        forbidden: objs(raw.forbiddenCurrentDependencies).filter((f) => typeof f.from === 'string' && typeof f.to === 'string').map((f) => ({
            from: f.from as string, to: f.to as string, imports: typeof f.imports === 'number' ? f.imports : 0, targetFrom: str(f.targetFrom), targetTo: str(f.targetTo),
        })),
        ranked,
    };
}
