/**
 * Group loader (`.tnil/group-loader.js`) and group tuning (`groups:` in `.tnil/config.yml`).
 *
 * A group loader is a synchronous, pure ESM function `groupOf(file, ctx)` that runs as the first step of
 * `buildGroups`, before the features file. It returns a group name (string or `{ group, reason }`) to assign the file,
 * `false` to keep it out of every feature group (it lands in a non-feature bucket), or `null`/`undefined` to leave it to
 * the features file and inference. Files are passed in `cmp` order as frozen plain objects; the loader is called twice
 * over all files and the results compared, so a loader that is not deterministic is rejected.
 */
import { pathToFileURL } from 'node:url';
import type { FileNode } from '../types.js';
import { MIN_AFFINITY, MIN_SHARE } from './attach.js';
import { cmp, GENERIC_NAMES, nameKey, packageOf, slug, STRUCTURAL_NAMES, type State, type Tuned } from './util.js';

export interface LoaderFile { path: string; lang: string; test: boolean; loc: number; package: string | null }
export interface LoaderCtx { repo: string; packages: string[] }
export type LoaderResult = string | { group: string; reason?: string } | false | null | undefined;
export type GroupLoader = (file: LoaderFile, ctx: LoaderCtx) => LoaderResult;

/** Any failure of a group loader: bad module, bad return value, thrown exception, non-determinism, id collision. */
export class LoaderError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'LoaderError';
    }
}

/** Longest group name a loader may return. */
export const MAX_GROUP_NAME = 80;

/** Imports a group loader module (absolute path) through its file URL; its default export must be a function. */
export async function importGroupLoader(file: string): Promise<GroupLoader> {
    let mod: { default?: unknown };
    try {
        mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
    } catch (e) {
        throw new LoaderError(`${file}: cannot load group loader: ${(e as Error)?.message ?? String(e)}`);
    }
    if (typeof mod.default !== 'function') throw new LoaderError(`${file}: default export must be a function (got ${describe(mod.default)})`);
    return mod.default as GroupLoader;
}

/** Name lists that the directory inference treats specially, adjusted over the built-ins; thresholds of attach.ts. */
export interface GroupTuning {
    genericNames: { add: string[]; remove: string[] };
    structuralNames: { add: string[]; remove: string[] };
    minShare: number;
    minAffinity: number;
}

/** Today's built-in group tuning (deeply frozen: copy before changing). */
export const GROUP_DEFAULTS: GroupTuning = Object.freeze({
    genericNames: Object.freeze({ add: Object.freeze([]) as unknown as string[], remove: Object.freeze([]) as unknown as string[] }),
    structuralNames: Object.freeze({ add: Object.freeze([]) as unknown as string[], remove: Object.freeze([]) as unknown as string[] }),
    minShare: MIN_SHARE,
    minAffinity: MIN_AFFINITY,
}) as GroupTuning;

/** `tuning` resolved into the sets and thresholds the inference steps read (`State.tuned`); built-ins when undefined. */
export function resolveTuning(tuning: GroupTuning = GROUP_DEFAULTS): Tuned {
    const adjust = (base: ReadonlySet<string>, { add, remove }: { add: string[]; remove: string[] }): ReadonlySet<string> => {
        if (!add.length && !remove.length) return base;
        const out = new Set(base);
        for (const n of add) out.add(nameKey(n));
        for (const n of remove) out.delete(nameKey(n));
        return out;
    };
    return {
        generic: adjust(GENERIC_NAMES, tuning.genericNames),
        structural: adjust(STRUCTURAL_NAMES, tuning.structuralNames),
        minShare: tuning.minShare,
        minAffinity: tuning.minAffinity,
    };
}

/** One normalized loader answer: a group (with optional reason), excluded, or undecided. */
type Answer = { kind: 'group'; group: string; reason?: string } | { kind: 'exclude' } | { kind: 'none' };

function answerKey(a: Answer): string {
    return a.kind === 'group' ? `g\0${a.group}\0${a.reason ?? ''}\0${a.reason === undefined ? 0 : 1}` : a.kind;
}

/** Calls the loader on one file and validates its answer; every failure is a LoaderError naming the file. */
function ask(loader: GroupLoader, file: LoaderFile, ctx: LoaderCtx, label: string): Answer {
    const fail = (msg: string): never => { throw new LoaderError(`${label}: ${file.path}: ${msg}`); };
    let r: unknown;
    try {
        r = loader(file, ctx);
    } catch (e) {
        fail(`group loader threw: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (r !== null && (typeof r === 'object' || typeof r === 'function') && typeof (r as { then?: unknown }).then === 'function') {
        // never leave a rejected promise unhandled: the error below is the one reported
        Promise.resolve(r).catch(() => undefined);
        fail('returned a Promise; a group loader must be synchronous');
    }
    if (r === null || r === undefined) return { kind: 'none' };
    if (r === false) return { kind: 'exclude' };
    let group: unknown = r;
    let reason: unknown;
    if (typeof r === 'object' && !Array.isArray(r)) {
        group = (r as { group?: unknown }).group;
        reason = (r as { reason?: unknown }).reason;
        if (reason !== undefined && reason !== null && typeof reason !== 'string') fail(`reason must be a string (got ${describe(reason)})`);
    }
    if (typeof group !== 'string') fail(`group name must be a string (got ${describe(group)}); return a string, { group, reason }, false or null`);
    const name = group as string;
    if (!name.trim()) fail('group name is empty');
    if (name.length > MAX_GROUP_NAME) fail(`group name is longer than ${MAX_GROUP_NAME} characters: "${name.slice(0, MAX_GROUP_NAME)}..."`);
    return typeof reason === 'string' && reason ? { kind: 'group', group: name, reason } : { kind: 'group', group: name };
}

/**
 * Runs the group loader over `files` (callers pass no generated files) as the first group step, writing loader groups
 * into `state`. Files are passed in `cmp` order as frozen plain objects; the loader runs twice and both runs must agree.
 * `reserved` maps the ids of the features file's groups (slug of their key) to the key: a loader group with such an id
 * is an error. Group ids are `slug(name)`; two names with one id are an error too. Returns the number of files
 * assigned and the files the loader excluded (`false`), which no later step may place.
 */
export function applyLoader(
    files: FileNode[],
    loader: GroupLoader,
    ctx: LoaderCtx,
    label: string,
    state: State,
    reserved: ReadonlyMap<string, string> = new Map(),
): { assigned: number; excluded: Set<string> } {
    const frozenCtx: LoaderCtx = Object.freeze({ repo: ctx.repo, packages: Object.freeze([...ctx.packages].sort(cmp)) as string[] });
    const pkgRoots = new Set(frozenCtx.packages);
    const inputs: LoaderFile[] = [...files]
        .sort((a, b) => cmp(a.id, b.id))
        .map((f) => Object.freeze({ path: f.id, lang: f.lang, test: f.test, loc: f.loc.code, package: packageOf(f.id, pkgRoots) ?? null }));
    const first = inputs.map((f) => ask(loader, f, frozenCtx, label));
    const second = inputs.map((f) => ask(loader, f, frozenCtx, label));
    for (let i = 0; i < inputs.length; i++) {
        if (answerKey(first[i]) !== answerKey(second[i])) {
            throw new LoaderError(`${label}: group-loader is not deterministic: two calls for ${inputs[i].path} returned different results`);
        }
    }

    // id -> loader group: its name, files in cmp order, reason counts
    const byId = new Map<string, { name: string; files: string[]; reasons: Map<string, number> }>();
    const excluded = new Set<string>();
    for (let i = 0; i < inputs.length; i++) {
        const a = first[i];
        const path = inputs[i].path;
        if (a.kind === 'exclude') { excluded.add(path); continue; }
        if (a.kind !== 'group') continue;
        const id = slug(a.group);
        const g = byId.get(id);
        if (g && g.name !== a.group) {
            throw new LoaderError(`${label}: ${path}: group "${a.group}" has the same id "${id}" as group "${g.name}" (first returned for ${g.files[0]}); use one spelling`);
        }
        if (!g && reserved.has(id)) {
            throw new LoaderError(`${label}: ${path}: group "${a.group}" has the id "${id}" of features file group "${reserved.get(id)}"; rename one of them`);
        }
        const entry = g ?? byId.set(id, { name: a.group, files: [], reasons: new Map() }).get(id)!;
        entry.files.push(path);
        if (a.reason !== undefined) entry.reasons.set(a.reason, (entry.reasons.get(a.reason) ?? 0) + 1);
    }

    let assigned = 0;
    for (const id of [...byId.keys()].sort(cmp)) {
        const g = byId.get(id)!;
        const reasons = [...g.reasons].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]));
        state.drafts.set(id, {
            id,
            name: g.name,
            source: 'loader',
            evidence: [
                `assigned by ${label}: ${g.files.length} files`,
                ...reasons.slice(0, 3).map(([r, n]) => `reason: ${r} (${n} files)`),
                ...(reasons.length > 3 ? [`+${reasons.length - 3} more reasons`] : []),
            ],
            generic: state.tuned.generic.has(nameKey(g.name)),
        });
        for (const f of g.files) state.assign.set(f, id);
        assigned += g.files.length;
    }
    return { assigned, excluded };
}

function describe(v: unknown): string {
    if (v === null) return 'null';
    if (Array.isArray(v)) return 'array';
    return typeof v;
}
