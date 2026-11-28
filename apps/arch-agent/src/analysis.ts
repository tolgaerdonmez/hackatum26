/**
 * Read-only view over one depgraph run (graph.json + architecture.json) and the analysed checkout.
 *
 * Every agent tool is a query on this class. Paths matched by the repository's ignore file
 * (analysis/ignore/<repo>.yml, loaded with depgraph's own loader) are invisible to every query, and so is
 * what the file's `agent` section hides from agents (by default test code, except the rule sources).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { globRegex, loadIgnore, matchIgnore, type IgnoreSpec } from '../../depgraph/src/ignore.ts';

const TEST_PATH = /(^|\/)(src\/test|tests?|__tests__|e2e)\/|\.(spec|test)\.[jt]sx?$|Test\.java$|(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$|_test\.dart$/;
/** Annotations or decorators on a file's main type: Java class annotations, Angular decorators. */
const JAVA_DECL = /^(public\s+|protected\s+|private\s+|abstract\s+|final\s+|sealed\s+|non-sealed\s+|static\s+)*(class|interface|enum|record|@interface)\s/;
/** First top-level class-like declaration of a Python or Dart file: the annotations above it are the main type's. */
const PY_DECL = /^class\s/;
const DART_DECL = /^((abstract|base|final|interface|sealed|mixin)\s+)*(class|mixin|enum|extension)\b/;

export type Part = string; // a declared module entry name ("server", "client"), "test" or "other"

export interface FileRec {
    i: number;
    path: string;
    lang: string;
    loc: number;
    test: boolean;
    part: Part;
    module: string | null;
    /** Package or folder directly below the module root ("api", "service", "web", ...), "(root)" for files in the module root. */
    layer: string | null;
    group: string | null;
    cluster: number;
}

export interface Edge { from: number; to: number; kind: string; line: number }

interface ModuleEntry { name: string; scope: RegExp[]; module: RegExp }

export interface AnalysisOptions {
    /** depgraph output directory (graph.json, architecture.json). */
    graphDir: string;
    /** Checkout depgraph analysed. Default: graph.json's repo.root. */
    repoDir?: string;
    /** Ignore file. Default: <repository root>/analysis/ignore/<repo>.yml when it exists. */
    ignoreFile?: string | null;
    /** depgraph's declared modules file. Default: the file depgraph used (graph.json modules.file) when it exists,
     *  else apps/depgraph/modules/<repo>.yml when it exists. */
    modulesFile?: string | null;
}

const APP_ROOT = path.resolve(import.meta.dirname, '..');
const REPO_ROOT = path.resolve(APP_ROOT, '..', '..');

export class Analysis {
    readonly repoName: string;
    readonly commit: string;
    readonly repoDir: string;
    readonly graphDir: string;
    readonly ignore: IgnoreSpec | null;
    readonly files: FileRec[] = [];
    readonly byPath = new Map<string, FileRec>();
    readonly edges: Edge[] = [];
    readonly out: Edge[][] = [];
    readonly inc: Edge[][] = [];
    readonly graph: any;
    readonly arch: any;
    private lineCounts = new Map<string, number>();
    private annotationCache = new Map<number, string[]>();

    constructor(opts: AnalysisOptions) {
        this.graphDir = path.resolve(opts.graphDir);
        this.graph = JSON.parse(readFileSync(path.join(this.graphDir, 'graph.json'), 'utf8'));
        this.arch = JSON.parse(readFileSync(path.join(this.graphDir, 'architecture.json'), 'utf8'));
        this.repoName = this.graph.repo.name;
        this.commit = this.graph.repo.commit;
        this.repoDir = path.resolve(opts.repoDir ?? this.graph.repo.root);

        const ignoreFile = opts.ignoreFile === undefined ? path.join(REPO_ROOT, 'analysis', 'ignore', `${this.repoName}.yml`) : opts.ignoreFile;
        this.ignore = ignoreFile && existsSync(ignoreFile) ? loadIgnore(ignoreFile) : null;

        const usedByDepgraph = this.graph.modules?.file ? path.resolve(REPO_ROOT, 'apps', 'depgraph', this.graph.modules.file) : null;
        const modulesFile = opts.modulesFile !== undefined ? opts.modulesFile
            : usedByDepgraph && existsSync(usedByDepgraph) ? usedByDepgraph : path.join(REPO_ROOT, 'apps', 'depgraph', 'modules', `${this.repoName}.yml`);
        const entries: ModuleEntry[] = [];
        if (modulesFile && existsSync(modulesFile)) {
            const raw = parseYaml(readFileSync(modulesFile, 'utf8'));
            for (const m of raw.modules ?? []) {
                entries.push({ name: m.name, scope: (m.scope ?? []).map((g: string) => globRegex(g)), module: new RegExp(m.module) });
            }
        }

        const assignment: (string | null)[] = this.graph.modules?.assignment ?? [];
        const groupOf = new Map<string, string>();
        for (const g of this.graph.groups ?? []) for (const f of g.files) groupOf.set(f, g.id);
        const louvain = (this.graph.clustering?.algorithms ?? []).find((a: any) => a.algorithm === 'louvain');

        this.graph.files.forEach((f: any, i: number) => {
            let part: Part = f.test ? 'test' : 'other';
            let layer: string | null = null;
            for (const e of entries) {
                if (!e.scope.some((r) => r.test(f.id))) continue;
                if (!f.test) part = e.name;
                const m = e.module.exec(f.id);
                if (m) {
                    const rest = f.id.slice(m[0].length).split('/');
                    layer = rest.length > 1 ? rest[0] : '(root)';
                }
                break;
            }
            const rec: FileRec = {
                i, path: f.id, lang: f.lang, loc: f.loc?.code ?? 0, test: !!f.test, part,
                module: assignment[i] ?? null, layer, group: groupOf.get(f.id) ?? null,
                cluster: louvain?.membership?.[i] ?? 0,
            };
            this.files.push(rec);
            this.byPath.set(f.id, rec);
            this.out.push([]);
            this.inc.push([]);
        });

        for (const e of this.graph.edges) {
            const a = this.byPath.get(e.from), b = this.byPath.get(e.to);
            if (!a || !b || this.isHidden(a.path) || this.isHidden(b.path)) continue;
            const edge: Edge = { from: a.i, to: b.i, kind: e.kind, line: e.line };
            this.edges.push(edge);
            this.out[a.i].push(edge);
            this.inc[b.i].push(edge);
        }
    }

    /** True when the ignore file leaves the path out (depgraph already dropped these from the graph). */
    isIgnored(p: string): boolean {
        return this.ignore ? matchIgnore(this.ignore, p) !== undefined : false;
    }

    /** Whether agents see test code (the ignore file's agent.tests; exclude when there is no agent section). */
    get testsVisible(): boolean {
        return this.ignore?.agent?.tests === 'include';
    }

    isTest(p: string): boolean {
        const f = this.byPath.get(p);
        return f ? f.test : TEST_PATH.test(p);
    }

    /** A file the ignore file's agent section lets agents read only as a source of the repository's own rules. */
    isRuleSource(p: string): boolean {
        const re = this.ignore?.agent?.ruleSourcesRegex;
        return !!re && re.test(p) && !this.isIgnored(p);
    }

    /** True when agents must not see the path: ignored, excluded by the agent section, or test code (unless tests are visible). */
    isHidden(p: string): boolean {
        if (this.isIgnored(p)) return true;
        if (this.ignore?.agent?.excludeRegex?.test(p)) return true;
        return !this.testsVisible && this.isTest(p);
    }

    /** Readable by agents: visible code, or a rule source. */
    isReadable(p: string): boolean {
        return !this.isHidden(p) || this.isRuleSource(p);
    }

    /** Rule-source files (the ignore file's agent.rule_sources) tracked in the checkout. */
    ruleSources(): string[] {
        if (this.ruleSourceCache) return this.ruleSourceCache;
        const re = this.ignore?.agent?.ruleSourcesRegex;
        let all: string[] = [];
        if (re) { try { all = execFileSync('git', ['-C', this.repoDir, 'ls-files'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n'); } catch { all = []; } }
        return (this.ruleSourceCache = all.filter((p) => p && this.isRuleSource(p)).sort());
    }
    private ruleSourceCache?: string[];

    /** Class name of a file (its base name without extension). */
    className(f: FileRec): string {
        return path.basename(f.path).replace(/\.[^.]+$/, '');
    }

    /** Annotations on the file's main type (Java), Angular decorators (TypeScript), decorators above the first top-level
     *  class (Python, e.g. dataclass) or annotations above the first class, mixin or enum (Dart, e.g. injectable,
     *  LazySingleton, freezed), without the @ and arguments. */
    annotations(f: FileRec): string[] {
        const hit = this.annotationCache.get(f.i);
        if (hit) return hit;
        const out: string[] = [];
        const abs = path.resolve(this.repoDir, f.path);
        if (existsSync(abs)) {
            const text = readFileSync(abs, 'utf8');
            if (f.lang === 'Java') {
                for (const line of text.split('\n')) {
                    const t = line.trim();
                    if (JAVA_DECL.test(t)) break;
                    const m = /^@([A-Za-z_][\w.]*)/.exec(t);
                    if (m && !/^(package|import)\b/.test(t)) out.push(m[1].split('.').pop()!);
                }
            } else if (f.lang === 'Python' || f.lang === 'Dart') {
                const decl = f.lang === 'Python' ? PY_DECL : DART_DECL;
                let pending: string[] = [];
                for (const line of text.split('\n')) {
                    if (decl.test(line)) { out.push(...pending); break; }
                    const m = /^@([A-Za-z_][\w.]*)/.exec(line);
                    if (m) pending.push(m[1].split('.').pop()!);
                    else if (line.trim() && !/^\s*(#|\/\/|\)|\]|\}|,)/.test(line) && !/^\s/.test(line)) pending = [];
                }
            } else if (f.lang === 'TypeScript') {
                for (const m of text.matchAll(/^\s*@(Component|Injectable|Directive|Pipe|NgModule)\s*\(/gm)) out.push(m[1]);
            }
        }
        this.annotationCache.set(f.i, out);
        return out;
    }

    /** A graph file by repository-relative path, or undefined when unknown or ignored. */
    file(p: string): FileRec | undefined {
        const f = this.byPath.get(normalise(p));
        return f && !this.isHidden(f.path) ? f : undefined;
    }

    /** Line count of a checkout file, or undefined when the file does not exist, is ignored or is outside the checkout. */
    lineCount(p: string): number | undefined {
        const rel = normalise(p);
        if (!this.isReadable(rel)) return undefined;
        if (this.lineCounts.has(rel)) return this.lineCounts.get(rel);
        const abs = path.resolve(this.repoDir, rel);
        if (!abs.startsWith(this.repoDir + path.sep) || !existsSync(abs) || !statSync(abs).isFile()) return undefined;
        const n = readFileSync(abs, 'utf8').split('\n').length;
        this.lineCounts.set(rel, n);
        return n;
    }

    readLines(p: string, start: number, end: number): string[] | undefined {
        const rel = normalise(p);
        if (this.lineCount(rel) === undefined) return undefined;
        const lines = readFileSync(path.resolve(this.repoDir, rel), 'utf8').split('\n');
        return lines.slice(Math.max(0, start - 1), end);
    }

    /** Architecture-layer metric of a file (fanIn, fanOut, hotspot, revisions, complexity, cycle, ...). */
    metric(name: string, i: number): any {
        return this.arch.files?.[name]?.[i];
    }

    /** Feature-group metrics (architecture.json groups are aligned with graph.json groups). */
    groupMetrics(id: string): any {
        const idx = (this.graph.groups ?? []).findIndex((g: any) => g.id === id);
        if (idx < 0) return undefined;
        return { ...this.graph.groups[idx].metrics, ...this.arch.groups?.[idx] };
    }

    /** Files agents see: not ignored, not excluded by the agent section, and not tests unless tests are visible. */
    visibleFiles(): FileRec[] {
        return (this.visibleCache ??= this.files.filter((f) => !this.isHidden(f.path)));
    }
    private visibleCache?: FileRec[];
}

export function normalise(p: string): string {
    return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}
