/**
 * The reviewer's dossier: what a reviewer session starts with in place of an empty context and twenty raw tools.
 *
 * depgraph combines its metrics into signals (signals.json: architectural hotspot, god class, fat controller per file,
 * boundary erosion per module pair). A dossier turns the signals of one review unit into candidates K1..Kn, each with
 * the numbers behind its score, the lines to open (rule-breaking imports, the god class declaration, the most complex
 * functions), the registry findings already recorded there and one question the numbers cannot answer. The reviewer
 * gives every candidate a verdict (record_verdict) and may read a fixed number of other files, where it looks for
 * problems no signal named (record_finding, origin agent-discovered).
 *
 * Everything here is deterministic: the same build gives the same candidates in the same order.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Analysis, FileRec } from './analysis.ts';
import { normalise } from './analysis.ts';
import type { RunState, Unit } from './run-state.ts';
import { Out } from './tools.ts';

export interface DossierOptions {
    /** Most file candidates of a unit. */
    files: number;
    /** Most module-pair candidates of a module. */
    pairs: number;
    /** Files a reviewer may read beyond its candidates' files: half as context for the verdicts, the rest in the
     *  exploration round that follows them. */
    freeReads: number;
}
export const DOSSIER_DEFAULTS: DossierOptions = { files: 6, pairs: 3, freeReads: 6 };
/** A file is a candidate of a signal only with at least this score (0..1, a product of percentiles). */
export const MIN_SCORE = 0.25;
/** Longest line range one location of a verdict or finding may cite: the lines that show the problem, not the file. */
export const MAX_RANGE = 120;

export type SignalName = 'hotspot' | 'godClass' | 'fatController' | 'boundary';
export const SIGNAL: Record<SignalName, { label: string; question: string }> = {
    hotspot: {
        label: 'architectural hotspot',
        question: 'It changes often, imports a lot and sits on rule-breaking imports. Which design problem makes everything pass through it, and on which lines?',
    },
    godClass: {
        label: 'god class',
        question: 'Does it hold more than one responsibility? Name them and cite the lines of the one that should move, or say why it is one cohesive thing.',
    },
    fatController: {
        label: 'fat controller',
        question: 'Does this entry-layer file decide business rules, orchestrate several services or use repositories itself where it should delegate? Cite the lines.',
    },
    boundary: {
        label: 'boundary erosion',
        question: 'Why do the two modules reach into each other? One missing api or dto, a class in the wrong module, or a real cycle? Cite the import lines and say what to expose or move.',
    },
};

export interface Candidate {
    /** Id within the unit ("K3") and across the run ("quiz/1:K3"). */
    id: string;
    key: string;
    type: 'file' | 'pair';
    path?: string;
    /** The reviewed module first. */
    pair?: [string, string];
    signals: { name: SignalName; score: number }[];
    verdict?: 'confirmed' | 'rejected';
    /** rejected: why it is not a problem. */
    reason?: string;
    /** Findings recorded for it. */
    findings: string[];
}

export interface Dossier {
    unit: string;
    module: string;
    candidates: Candidate[];
    byPath: Map<string, Candidate>;
    /** Files no signal named, suggested for the free reading (a stable sample across the unit's layers). */
    sample: string[];
    freeReads: number;
    /** Files that do not count against the free reading: the candidates' own files and the pairs' evidence files. */
    own: Set<string>;
    /** Other files read so far. */
    other: Set<string>;
    /** verdicts: the candidates are being judged, other files are context; explore: the round after the verdicts, over
     *  files no signal named. */
    phase: 'verdicts' | 'explore';
    /** read_file calls refused because the reading allowance was used up. */
    refused: number;
}

/** Other files the reviewer may have read by the end of the current phase. */
export const readLimit = (d: Dossier) => (d.phase === 'verdicts' ? Math.ceil(d.freeReads / 2) : d.freeReads);

export function loadSignals(graphDir: string): any {
    const file = path.join(graphDir, 'signals.json');
    if (!existsSync(file)) throw new Error(`no signals.json in ${graphDir}: rebuild the graph with the current depgraph (it writes signals.json next to architecture.json), or run with --interface tools`);
    return JSON.parse(readFileSync(file, 'utf8'));
}

const short = (p: string) => path.basename(p).replace(/\.[^.]+$/, '');
const n2 = (x: number) => x.toFixed(2);
const top = (m: Map<string, number>, k: number) => [...m].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, k);
const count = (m: Map<string, number>, key: string, by = 1) => m.set(key, (m.get(key) ?? 0) + by);
const signalText = (c: Candidate) => c.signals.map((s) => `${SIGNAL[s.name].label} ${n2(s.score)}`).join(', ');
export const signalNames = (c: Candidate) => c.signals.map((s) => SIGNAL[s.name].label);

/** Candidates of one unit: its files by the three file signals in turn (best of each first), then the module's pairs. */
export function buildDossier(run: RunState, u: Unit, opts: DossierOptions): Dossier {
    const sig = run.signals;
    const inUnit = new Set(u.files.map((f) => f.path));
    const mine: any[] = (sig.files ?? []).filter((f: any) => inUnit.has(f.path));
    const ranked = (k: string) => mine.filter((f) => f.scores[k] >= MIN_SCORE).sort((x, y) => y.scores[k] - x.scores[k] || x.path.localeCompare(y.path));
    const lists = [ranked('hotspot'), ranked('godClass'), ranked('fatController')];
    const limit = Math.min(opts.files, Math.max(3, Math.ceil(u.files.length / 4)));
    const picked: any[] = [];
    for (let i = 0; picked.length < limit && lists.some((l) => i < l.length); i++) {
        for (const l of lists) if (i < l.length && picked.length < limit && !picked.includes(l[i])) picked.push(l[i]);
    }
    const candidates: Candidate[] = picked.map((f, k) => ({
        id: `K${k + 1}`, key: `${u.id}:K${k + 1}`, type: 'file', path: f.path, findings: [],
        signals: (['hotspot', 'godClass', 'fatController'] as SignalName[]).filter((s) => f.scores[s] >= MIN_SCORE).map((s) => ({ name: s, score: f.scores[s] })).sort((x, y) => y.score - x.score),
    }));
    // Pairs belong to the module, so a module split into several units judges them once, in its first unit.
    const first = !u.id.includes('/') || u.id.endsWith('/1');
    const pairs: any[] = first ? (sig.pairs ?? []).filter((p: any) => (p.a === u.module || p.b === u.module) && p.kinds >= 2 && p.violations + p.hidden + p.misplaced > 0).slice(0, opts.pairs) : [];
    for (const p of pairs) {
        const id = `K${candidates.length + 1}`;
        candidates.push({ id, key: `${u.id}:${id}`, type: 'pair', pair: p.a === u.module ? [p.a, p.b] : [p.b, p.a], signals: [{ name: 'boundary', score: p.score }], findings: [] });
    }
    const byPath = new Map<string, Candidate>(candidates.filter((c) => c.path).map((c) => [c.path!, c]));
    const own = new Set<string>(byPath.keys());
    for (const c of candidates) if (c.pair) for (const v of pairSignal(run, c)?.evidence.violations ?? []) own.add(v.from);
    const named = new Set<string>(mine.filter((f) => Math.max(f.scores.hotspot, f.scores.godClass, f.scores.fatController) >= MIN_SCORE).map((f) => f.path));
    return { unit: u.id, module: u.module, candidates, byPath, sample: sample(run.analysis, u, named, opts.freeReads * 2), freeReads: opts.freeReads, own, other: new Set(), phase: 'verdicts', refused: 0 };
}

/**
 * Files of the unit no signal names (every score below MIN_SCORE, so not a candidate at any cut): the layers in turn,
 * the layer with the most such code first, each layer in a stable pseudo-random order (hash of commit and path).
 */
function sample(a: Analysis, u: Unit, named: Set<string>, n: number): string[] {
    const h = (p: string) => createHash('sha1').update(`${a.commit}\u0000${p}`).digest('hex');
    const byLayer = new Map<string, FileRec[]>();
    for (const f of u.files) if (!named.has(f.path) && f.loc >= 60) (byLayer.get(f.layer ?? '(root)') ?? byLayer.set(f.layer ?? '(root)', []).get(f.layer ?? '(root)')!).push(f);
    const loc = (l: string) => byLayer.get(l)!.reduce((s, f) => s + f.loc, 0);
    const layers = [...byLayer.keys()].sort((x, y) => loc(y) - loc(x) || x.localeCompare(y));
    for (const l of layers) byLayer.get(l)!.sort((x, y) => h(x.path).localeCompare(h(y.path)));
    const out: string[] = [];
    for (let i = 0; out.length < n && layers.some((l) => i < byLayer.get(l)!.length); i++) {
        for (const l of layers) { const f = byLayer.get(l)![i]; if (f && out.length < n) out.push(f.path); }
    }
    return out;
}

function fileSignal(run: RunState, p: string): any {
    return (run.signals?.files ?? []).find((f: any) => f.path === p);
}
function pairSignal(run: RunState, c: Candidate): any {
    const [x, y] = c.pair!;
    return (run.signals?.pairs ?? []).find((p: any) => (p.a === x && p.b === y) || (p.a === y && p.b === x));
}

/** What the static analysis knows about a file, kept with a finding no candidate covers. */
export function signalContext(run: RunState, p: string) {
    const f = fileSignal(run, p);
    const best = f ? Math.max(f.scores.hotspot, f.scores.godClass, f.scores.fatController) : 0;
    return { bestScore: best, named: best >= MIN_SCORE, ruleViolations: f ? f.profile.violationsOut + f.profile.violationsIn : 0, registryFindings: ruleIndex(run).get(p)?.ids.size ?? 0 };
}

interface RuleHits { ids: Set<string>; made: Map<string, number[]>; received: Map<string, number> }
const RULE_INDEX = new WeakMap<object, { n: number; m: Map<string, RuleHits> }>();
/** Registry rule-check findings per file: the lines where the file breaks a rule, and how often it is the forbidden target. */
function ruleIndex(run: RunState): Map<string, RuleHits> {
    const hit = RULE_INDEX.get(run);
    const checks = run.findings.filter((f) => f.origin === 'rule-check' && !f.comment_only);
    if (hit && hit.n === checks.length) return hit.m;
    const m = new Map<string, RuleHits>();
    const at = (p: string) => m.get(p) ?? m.set(p, { ids: new Set(), made: new Map(), received: new Map() }).get(p)!;
    for (const f of checks) for (const l of f.locations ?? []) {
        if (l.comment_only) continue;
        const a = at(l.path); a.ids.add(f.id);
        (a.made.get(f.rule_id) ?? a.made.set(f.rule_id, []).get(f.rule_id)!).push(l.start_line);
        if (l.target_path) { const t = at(l.target_path); t.ids.add(f.id); count(t.received, f.rule_id); }
    }
    RULE_INDEX.set(run, { n: checks.length, m });
    return m;
}

const lineList = (o: Out, p: string, lines: number[], max: number) => {
    const u = [...new Set(lines)].sort((x, y) => x - y);
    for (const l of u) o.locs.add(`${p}:${l}`);
    o.paths.add(p);
    return u.slice(0, max).map((l) => ':' + l).join(' ') + (u.length > max ? ` +${u.length - max} more` : '');
};

/** The functions lint calls complex, largest number first (lizard, PMD, Checkstyle complexity rules with a line). */
function complexSpots(run: RunState, p: string, max: number): { line: number; text: string }[] {
    const seen = new Set<number>();
    return (run.lint?.get(p) ?? []).filter((x) => /complex/i.test(x.rule) && x.line > 0)
        .map((x) => ({ line: x.line, text: x.message, n: Math.max(0, ...(x.message.match(/\d+/g) ?? []).map(Number).filter((v) => v < 100000)) }))
        .sort((x, y) => y.n - x.n || x.line - y.line)
        .filter((x) => (seen.has(x.line) ? false : (seen.add(x.line), true))).slice(0, max);
}

function describeFile(run: RunState, c: Candidate, o: Out, full: boolean): void {
    const a = run.analysis, p = c.path!, f = a.file(p), s = fileSignal(run, p);
    // lines of the candidate's own file are written ":123" (the path is in the first line); they count as cited
    const at = (line: number) => { o.locs.add(`${p}:${line}`); return ':' + line; };
    o.push(`${c.id}  ${o.ref(p)}  [${f?.layer ?? '-'} layer, ${f?.loc ?? 0} LOC]${c.verdict ? '  verdict: ' + c.verdict : ''}`);
    o.push(`    signals: ${signalText(c)}`);
    if (s) {
        const q = s.profile;
        o.push(`    numbers: complexity ${q.complexity}; imports ${q.fanOut} files from ${q.modulesImported} other modules, ${q.dataImports} of them data access; ${q.revisions} changes in the history window; impact: ${s.impact.fanIn} files in ${s.impact.modulesImporting} other modules depend on it`);
        const g = s.evidence.godClass;
        if (g) o.push(`    lint: god class at ${at(g.line)} (WMC ${g.wmc ?? '-'}, ATFD ${g.atfd ?? '-'}, TCC ${g.tcc ?? '-'})`);
    }
    const spots = complexSpots(run, p, full ? 12 : 4);
    if (spots.length) o.push(`    most complex: ${spots.map((x) => at(x.line) + ' ' + x.text.replace(/\s+/g, ' ').slice(0, full ? 140 : 70)).join('; ')}`);
    const hits = ruleIndex(run).get(p);
    if (hits && (hits.made.size || hits.received.size)) {
        const made = [...hits.made].map(([r, ls]) => `${r} at ${lineList(o, p, ls, full ? 60 : 8)}`);
        const got = [...hits.received].map(([r, k]) => `${r} x${k}`);
        o.push(`    registry violations already recorded: ${[made.length ? 'it breaks ' + made.join('; ') : '', got.length ? 'others break a rule by importing it: ' + got.join(', ') : ''].filter(Boolean).join('; ')}`);
    }
    if (f) {
        const mods = new Map<string, number>(), data: string[] = [];
        const dataLayers: string[] = run.signals?.dataLayers ?? [];
        for (const e of a.out[f.i]) {
            const t = a.files[e.to];
            if (t.module && t.module !== f.module) count(mods, t.module);
            if (t.layer && dataLayers.includes(t.layer)) data.push(`${at(e.line)} ${short(t.path)}`);
        }
        const dmax = full ? 40 : 8;
        if (mods.size) o.push(`    imports from other modules: ${top(mods, full ? 20 : 6).map(([k, v]) => k + ' ' + v).join(', ')}`);
        if (data.length && (full || s?.role === 'entry')) o.push(`    data access it imports: ${data.slice(0, dmax).join(', ')}${data.length > dmax ? ` +${data.length - dmax} more` : ''}`);
    }
    o.push(`    question: ${c.signals.map((x) => SIGNAL[x.name].question).join(' ')}`);
}

function describePair(run: RunState, c: Candidate, o: Out, full: boolean): void {
    const a = run.analysis, [me, other] = c.pair!, p = pairSignal(run, c);
    o.push(`${c.id}  modules ${me} and ${other}${c.verdict ? '  verdict: ' + c.verdict : ''}`);
    o.push(`    signals: ${signalText(c)}`);
    if (!p) return;
    const mine = p.a === me ? p.ab : p.ba, theirs = p.a === me ? p.ba : p.ab;
    o.push(`    numbers: ${mine} imports ${me} -> ${other}, ${theirs} imports ${other} -> ${me}; ${p.violations} rule-breaking imports between them; ${p.hidden} file pairs that change together without an import; ${p.misplaced} files the clustering places in the other module${p.kernel ? '; one of the two is a shared kernel module' : ''}`);
    // every rule-breaking import between the two, from depgraph's declared rules; the reviewed module's own first
    const all: { from: string; line: number; to: string }[] = [];
    for (const r of a.arch.rules ?? []) for (const rp of r.pairs ?? []) for (const v of rp.violations ?? []) {
        const s = a.files[v.from], t = a.files[v.to];
        if (s && t && ((s.module === me && t.module === other) || (s.module === other && t.module === me)) && !a.isHidden(s.path) && !a.isHidden(t.path)) all.push({ from: s.path, line: v.line, to: t.path });
    }
    all.sort((x, y) => Number(a.file(y.from)?.module === me) - Number(a.file(x.from)?.module === me) || x.from.localeCompare(y.from) || x.line - y.line);
    const targets = new Map<string, number>();
    for (const v of all) count(targets, `${short(v.to)} (${a.file(v.to)?.module}/${a.file(v.to)?.layer ?? '-'})`);
    if (targets.size) o.push(`    most imported internals: ${top(targets, full ? 20 : 6).map(([k, v]) => k + ' x' + v).join(', ')}`);
    const max = full ? 80 : 8;
    if (all.length) o.push(`    rule-breaking imports: ${all.slice(0, max).map((v) => o.ref(v.from, v.line) + ' -> ' + short(v.to)).join('; ')}${all.length > max ? `; +${all.length - max} more (candidate ${c.id} lists them)` : ''}`);
    if (p.evidence.hidden.length) o.push(`    change together without an import: ${p.evidence.hidden.map((h: any) => `${o.ref(h.a)} and ${o.ref(h.b)} (${h.shared} commits)`).join('; ')}`);
    if (p.evidence.misplaced.length) o.push(`    files the clustering places in the other module: ${p.evidence.misplaced.map((x: string) => o.ref(x)).join(', ')}`);
    const cyc = run.findings.find((f) => f.origin === 'rule-check' && f.kind === 'cycle' && f.pair && f.level !== 'package' && f.pair.units.includes(me) && f.pair.units.includes(other));
    if (cyc) o.push(`    registry: module cycle already recorded (${cyc.id}): ${cyc.title}`);
    o.push(`    question: ${SIGNAL.boundary.question}`);
}

export const openCandidates = (d: Dossier) => d.candidates.filter((c) => !c.verdict);

/** One line the write tools return: what is still open, how much free reading is left. */
export function statusLine(d: Dossier): string {
    const open = openCandidates(d);
    return `${open.length ? 'Candidates without a verdict: ' + open.map((c) => c.id).join(', ') + '.' : 'Every candidate has a verdict.'} Other files read: ${d.other.size} of ${readLimit(d)}${d.phase === 'verdicts' ? ' for context' : ''}.`;
}

/** The dossier of a unit as the reviewer's first message. */
export function dossierText(run: RunState, u: Unit, d: Dossier): Out {
    const a = run.analysis, o = new Out();
    const layers = new Map<string, number>(), outM = new Map<string, number>(), inM = new Map<string, number>(), rules = new Map<string, number>();
    for (const f of u.files) count(layers, f.layer ?? '(root)');
    for (const f of a.visibleFiles()) {
        if (f.module !== u.module || f.test) continue;
        for (const e of a.out[f.i]) { const t = a.files[e.to]; if (t.module && t.module !== u.module && !t.test) count(outM, t.module); }
        for (const e of a.inc[f.i]) { const s = a.files[e.from]; if (s.module && s.module !== u.module && !s.test) count(inM, s.module); }
    }
    for (const f of run.findings) if (f.origin === 'rule-check' && !f.comment_only && (f.modules ?? []).includes(u.module)) count(rules, f.rule_id);
    const roots = [...new Set(u.files.map((f) => f.path.split('/').slice(0, 8).join('/')))];
    const kv = (m: Map<string, number>, k: number) => top(m, k).map(([x, v]) => x + ' ' + v).join(', ');
    o.push(`Dossier of review unit ${u.id}: module ${u.module}${u.layers ? ', layers ' + u.layers.join(', ') + ' only' : ''}. ${u.files.length} production files, ${u.lines} lines. Root: ${roots.map((r) => o.ref(r)).join(', ')}.`);
    o.push(`Layers (files): ${kv(layers, 20)}.`);
    o.push(`Module ${u.module} imports: ${kv(outM, 8) || '-'}. Imported by: ${kv(inM, 8) || '-'}.`);
    o.push(`Registry rule checks, already recorded as findings for this module (do not record them again): ${kv(rules, 12) || 'none'}.`);
    o.push(`\nCandidates (${d.candidates.length}), strongest signal first. Scores are 0..1, percentiles within the ${run.part} part. A line written ":123" is in the candidate's own file. Every candidate needs a verdict.\n`);
    for (const c of d.candidates) { if (c.type === 'file') describeFile(run, c, o, false); else describePair(run, c, o, false); o.push(''); }
    if (!d.candidates.length) o.push('No file or module pair of this unit reaches a signal. Use the free reading.\n');
    o.push(`Reading: the candidates' files are free. Beyond them you may read up to ${readLimit(d)} other files as context for your verdicts. After the verdicts an exploration round follows, over files no signal named.`);
    o.push('\nGive every candidate a verdict with record_verdict, then reply with a short summary.');
    return o;
}

/** The exploration round: after the verdicts, the files no signal named. */
export function explorePrompt(run: RunState, d: Dossier): Out {
    const a = run.analysis, o = new Out();
    const left = d.freeReads - d.other.size;
    o.push(`Exploration round. Every candidate has its verdict; now look where no signal pointed. You may read ${left} more ${left === 1 ? 'file' : 'files'} that are not candidates. These files of the unit are below the threshold of every signal (a stable sample across its layers); choose from them, or follow what you saw in the candidates' code with neighbors and search:`);
    for (const p of d.sample.filter((x) => !d.other.has(x))) { const f = a.file(p); o.push(`  ${o.ref(p)} [${f?.layer ?? '-'}, ${f?.loc ?? 0} LOC]`); }
    o.push('Record each architecture problem you confirm with record_finding (with static_gap). Clean code is a result too: record nothing for it. Then reply with one line per file you read.');
    return o;
}

/** candidate tool: everything the analysis has on one candidate. */
export function candidateDetail(run: RunState, d: Dossier, id: string): Out {
    const o = new Out();
    const c = d.candidates.find((x) => x.id.toLowerCase() === String(id).trim().toLowerCase());
    if (!c) { o.push(`unknown candidate ${id}; this unit has ${d.candidates.map((x) => x.id).join(', ') || 'none'}`); return o; }
    const a = run.analysis;
    if (c.type === 'pair') { describePair(run, c, o, true); return o; }
    describeFile(run, c, o, true);
    const p = c.path!, f = a.file(p)!;
    const lint = (run.lint?.get(p) ?? []).filter((x) => x.category === 'design' || x.category === 'complexity' || x.category === 'bug-risk');
    const byRule = new Map<string, number>();
    for (const x of lint) count(byRule, `${x.backend}/${x.rule}`);
    if (lint.length) o.push(`    lint (design, complexity, bug-risk): ${top(byRule, 12).map(([k, v]) => k + ' ' + v).join(', ')}`);
    const viol = new Set<string>((fileSignal(run, p)?.evidence.violations ?? []).map((v: any) => `${v.line}\u0000${v.to}`));
    o.push(`    imports (${a.out[f.i].length}), ! = breaks a declared rule:`);
    for (const e of a.out[f.i].slice(0, 80)) { const t = a.files[e.to]; o.push(`      ${o.ref(p, e.line)} -> ${o.ref(t.path)} [${t.module ?? '-'}/${t.layer ?? '-'}]${viol.has(`${e.line}\u0000${t.path}`) ? ' !' : ''}`); }
    if (a.out[f.i].length > 80) o.push(`      ... ${a.out[f.i].length - 80} more`);
    const partners = (a.arch.coupling ?? []).filter((x: any) => x.a === f.i || x.b === f.i).slice(0, 8);
    if (partners.length) o.push(`    changes together with, without an import: ${partners.map((x: any) => `${o.ref(a.files[x.a === f.i ? x.b : x.a].path)} (${x.shared} commits)`).join('; ')}`);
    return o;
}

/** neighbors tool: what a file imports and what imports it, with the lines. */
export function neighbors(run: RunState, d: Dossier | undefined, p: string): Out {
    const a = run.analysis, o = new Out();
    const f = a.file(p);
    if (!f) { o.push(`${normalise(p)}: not an analysed file (unknown, test code or ignored)`); return o; }
    const tag = (q: string) => { const c = d?.byPath.get(q); return c ? ` (candidate ${c.id})` : ''; };
    const where = (x: FileRec) => `${x.module ?? '-'}/${x.layer ?? '-'}`;
    const outs = a.out[f.i], ins = a.inc[f.i];
    const byOut = new Map<string, number>(), byIn = new Map<string, number>();
    for (const e of outs) count(byOut, where(a.files[e.to]));
    for (const e of ins) count(byIn, where(a.files[e.from]));
    const kv = (m: Map<string, number>) => top(m, 12).map(([k, v]) => k + ' ' + v).join(', ') || '-';
    o.push(`${o.ref(f.path)}: module ${f.module ?? '-'}, layer ${f.layer ?? '-'}, ${f.loc} LOC`);
    o.push(`imports ${outs.length} files; by module/layer: ${kv(byOut)}`);
    for (const e of outs.slice(0, 50)) { const t = a.files[e.to]; o.push(`  ${o.ref(f.path, e.line)} -> ${o.ref(t.path)} [${where(t)}]${tag(t.path)}`); }
    if (outs.length > 50) o.push(`  ... ${outs.length - 50} more`);
    o.push(`imported by ${ins.length} files; by module/layer: ${kv(byIn)}`);
    for (const e of ins.slice(0, 30)) { const s = a.files[e.from]; o.push(`  ${o.ref(s.path, e.line)} [${where(s)}]${tag(s.path)} -> this`); }
    if (ins.length > 30) o.push(`  ... ${ins.length - 30} more`);
    return o;
}

/** verdicts.json: every candidate with its verdict, and how often each signal was confirmed or rejected. */
export function verdictSummary(run: RunState) {
    const units = [...(run.dossiers ?? new Map<string, Dossier>()).values()];
    const perSignal: Record<string, { candidates: number; confirmed: number; rejected: number; open: number }> = {};
    const rows = units.flatMap((d) => d.candidates.map((c) => {
        for (const s of c.signals) {
            const e = (perSignal[SIGNAL[s.name].label] ??= { candidates: 0, confirmed: 0, rejected: 0, open: 0 });
            e.candidates++; e[c.verdict ?? 'open']++;
        }
        return { candidate: c.key, unit: d.unit, module: d.module, type: c.type, ...(c.path ? { path: c.path } : {}), ...(c.pair ? { pair: c.pair } : {}), signals: c.signals.map((s) => ({ signal: SIGNAL[s.name].label, score: s.score })), verdict: c.verdict ?? 'open', ...(c.reason ? { reason: c.reason } : {}), findings: c.findings };
    }));
    const k = (v: string) => rows.filter((r) => r.verdict === v).length;
    return {
        counts: { candidates: rows.length, confirmed: k('confirmed'), rejected: k('rejected'), open: k('open') }, perSignal,
        reading: units.map((d) => ({ unit: d.unit, candidateFiles: d.byPath.size, otherFilesRead: d.other.size, freeReads: d.freeReads, refusedReads: d.refused })),
        candidates: rows,
    };
}
