import type { FileNode, ImportResult } from '../types.js';
import { Collector } from './common.js';
import { parseJavaFiles, resolveJava } from './java.js';
import { matchHttp } from './http.js';
import { extractTs } from './typescript.js';
import { extractPython } from './python.js';
import { extractDart } from './dart.js';
import { extractCpp } from './cpp.js';
import { tr } from '../trace.js';

const TS_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|astro|vue|svelte)$/;
const TS_LANGS = new Set(['TypeScript', 'JavaScript', 'Astro', 'Vue', 'Svelte']);
const C_LANGS = new Set(['C', 'C++', 'Objective-C']);

/**
 * Extracts file-to-file dependencies with tree-sitter:
 * Java imports (plus same-package type references), TS/JS imports (also from the script blocks of Astro, Vue and
 * Svelte components), Angular templateUrl/styleUrl(s), and HttpClient calls matched to Spring controller endpoints;
 * Python imports, Dart directives and C-family includes with small tokenizers (python.ts, dart.ts, cpp.ts). `tracked`
 * (every tracked path) finds Dart packages by their pubspec.yaml and includes of third-party code. Files that cannot be
 * read or parsed are skipped.
 */
export function extractImports(repoRoot: string, files: FileNode[], tracked: readonly string[] = []): ImportResult {
    const fileIds = new Set(files.map((f) => f.id));
    const out = new Collector(fileIds);

    const javaFiles = files.filter((f) => f.id.endsWith('.java'));
    const tsFiles = files.filter((f) => TS_LANGS.has(f.lang) && TS_EXT.test(f.id));

    // One trace span per resolver step, with the edges it added (pipeline trace, src/trace.ts).
    const step = <T>(action: string, language: string, count: number, fn: () => T): T => {
        if (!tr.enabled) return fn();
        const before = out.edgeCount;
        return tr.span('imports', action, { target: language, targetKind: 'language', args: { files: count } }, fn, () => ({ edges: out.edgeCount - before }));
    };
    const java = step('imports.java.parse', 'Java', javaFiles.length, () => parseJavaFiles(repoRoot, javaFiles, out));
    step('imports.java.resolve', 'Java', javaFiles.length, () => resolveJava(java, out));
    const calls = step('imports.typescript', 'TypeScript', tsFiles.length, () => extractTs(repoRoot, tsFiles, fileIds, out));
    step('imports.http', 'HTTP', calls.length, () => matchHttp(
        calls,
        java.filter((j) => j.endpoints.length).map((j) => ({ id: j.id, endpoints: j.endpoints })),
        out,
    ));
    const py = files.filter((f) => f.lang === 'Python'), dart = files.filter((f) => f.lang === 'Dart');
    step('imports.python', 'Python', py.length, () => extractPython(repoRoot, py, out));
    step('imports.dart', 'Dart', dart.length, () => extractDart(repoRoot, dart, tracked, out));
    const c = files.filter((f) => C_LANGS.has(f.lang));
    step('imports.cpp', 'C/C++', c.length, () => extractCpp(repoRoot, c, tracked, out));

    if (out.failures.length) {
        console.error(`imports: skipped ${out.failures.length} file(s) that could not be read or parsed, e.g. ${out.failures[0].id} (${out.failures[0].reason})`);
    }
    if (out.withErrors.length) {
        console.error(`imports: ${out.withErrors.length} file(s) have syntax errors tree-sitter recovered from, e.g. ${out.withErrors[0]}`);
    }
    return out.result();
}
