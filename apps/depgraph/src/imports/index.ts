import type { FileNode, ImportResult } from '../types.js';
import { Collector } from './common.js';
import { parseJavaFiles, resolveJava } from './java.js';
import { matchHttp } from './http.js';
import { extractTs } from './typescript.js';
import { extractPython } from './python.js';
import { extractDart } from './dart.js';

const TS_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|astro|vue|svelte)$/;
const TS_LANGS = new Set(['TypeScript', 'JavaScript', 'Astro', 'Vue', 'Svelte']);

/**
 * Extracts file-to-file dependencies with tree-sitter:
 * Java imports (plus same-package type references), TS/JS imports (also from the script blocks of Astro, Vue and
 * Svelte components), Angular templateUrl/styleUrl(s), and HttpClient calls matched to Spring controller endpoints;
 * Python imports and Dart directives with small tokenizers (python.ts, dart.ts). `tracked` (every tracked path) finds
 * Dart packages by their pubspec.yaml. Files that cannot be read or parsed are skipped.
 */
export function extractImports(repoRoot: string, files: FileNode[], tracked: readonly string[] = []): ImportResult {
    const fileIds = new Set(files.map((f) => f.id));
    const out = new Collector(fileIds);

    const javaFiles = files.filter((f) => f.id.endsWith('.java'));
    const tsFiles = files.filter((f) => TS_LANGS.has(f.lang) && TS_EXT.test(f.id));

    const java = parseJavaFiles(repoRoot, javaFiles, out);
    resolveJava(java, out);
    const calls = extractTs(repoRoot, tsFiles, fileIds, out);
    matchHttp(
        calls,
        java.filter((j) => j.endpoints.length).map((j) => ({ id: j.id, endpoints: j.endpoints })),
        out,
    );
    extractPython(repoRoot, files.filter((f) => f.lang === 'Python'), out);
    extractDart(repoRoot, files.filter((f) => f.lang === 'Dart'), tracked, out);

    if (out.failures.length) {
        console.error(`imports: skipped ${out.failures.length} file(s) that could not be read or parsed, e.g. ${out.failures[0].id} (${out.failures[0].reason})`);
    }
    if (out.withErrors.length) {
        console.error(`imports: ${out.withErrors.length} file(s) have syntax errors tree-sitter recovered from, e.g. ${out.withErrors[0]}`);
    }
    return out.result();
}
