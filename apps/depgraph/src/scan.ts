import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { FileNode, Loc } from './types.js';

type Style = 'c' | 'hash' | 'xml' | 'none';
const LANGS: Record<string, [string, Style]> = {
    java: ['Java', 'c'], kt: ['Kotlin', 'c'], kts: ['Kotlin', 'c'], groovy: ['Groovy', 'c'], gradle: ['Groovy', 'c'], scala: ['Scala', 'c'],
    ts: ['TypeScript', 'c'], tsx: ['TypeScript', 'c'], mts: ['TypeScript', 'c'], cts: ['TypeScript', 'c'],
    js: ['JavaScript', 'c'], jsx: ['JavaScript', 'c'], mjs: ['JavaScript', 'c'], cjs: ['JavaScript', 'c'],
    c: ['C', 'c'], h: ['C', 'c'], cpp: ['C++', 'c'], hpp: ['C++', 'c'], cc: ['C++', 'c'], cs: ['C#', 'c'], go: ['Go', 'c'], rs: ['Rust', 'c'],
    swift: ['Swift', 'c'], php: ['PHP', 'c'], dart: ['Dart', 'c'],
    css: ['CSS', 'c'], scss: ['SCSS', 'c'], less: ['Less', 'c'],
    py: ['Python', 'hash'], rb: ['Ruby', 'hash'], sh: ['Shell', 'hash'], bash: ['Shell', 'hash'],
    yml: ['YAML', 'hash'], yaml: ['YAML', 'hash'], toml: ['TOML', 'hash'], properties: ['Properties', 'hash'],
    html: ['HTML', 'xml'], htm: ['HTML', 'xml'], xml: ['XML', 'xml'], vue: ['Vue', 'xml'], svelte: ['Svelte', 'xml'],
    sql: ['SQL', 'none'],
};
/** Not code: third-party and lock files. Only tracked files are listed, so build output folders need no rule (and `build` is a real package name in Artemis). */
const SKIP = /(^|\/)(node_modules|vendor)\/|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$|\.min\.(js|css)$|\.d\.ts$/;
const TEST = /(^|\/)(test|tests|__tests__|e2e|spec|testFixtures)\/|\.(spec|test)\.[cm]?[jt]sx?$|Test\.java$/;

/**
 * Code templates: files a product copies or renders rather than runs (exercise templates, project scaffolds). A path is
 * a template when a directory or file name holds a placeholder (`${packageNameFolder}`, `{{cookiecutter.slug}}`) or
 * when it lies in a `template(s)/` directory below a `resources/` directory (the Maven / Gradle resources convention).
 * A bare `templates/` directory elsewhere is not enough: in C++ (`core/templates/` in Godot) it holds real code.
 * Templates are kept out of Java package resolution and out of inferred feature groups.
 */
const TEMPLATE_PATH = /\$\{[^}/]*\}|\{\{[^}/]*\}\}|(^|\/)resources\/(.+\/)?templates?\//;
export function isTemplatePath(id: string): boolean {
    return TEMPLATE_PATH.test(id);
}

export function countLoc(text: string, style: Style): Loc {
    const loc: Loc = { code: 0, comment: 0, blank: 0 };
    const [open, close] = style === 'c' ? ['/*', '*/'] : style === 'xml' ? ['<!--', '-->'] : ['', ''];
    const lineMark = style === 'c' ? '//' : style === 'hash' ? '#' : '';
    let inBlock = false;
    for (const raw of text.split('\n')) {
        let line = raw.trim();
        if (!line) { loc.blank++; continue; }
        let hasCode = false;
        // Strip comments from the line; whatever remains is code. String literals containing comment markers are rare enough to ignore.
        while (line) {
            if (inBlock) {
                const end = line.indexOf(close);
                if (end < 0) { line = ''; break; }
                line = line.slice(end + close.length).trim();
                inBlock = false;
                continue;
            }
            const b = open ? line.indexOf(open) : -1;
            const l = lineMark ? line.indexOf(lineMark) : -1;
            if (l >= 0 && (b < 0 || l < b)) { if (l > 0) hasCode = true; line = ''; break; }
            if (b >= 0) { if (b > 0) hasCode = true; line = line.slice(b + open.length); inBlock = true; continue; }
            hasCode = true;
            break;
        }
        if (hasCode) loc.code++; else loc.comment++;
    }
    return loc;
}

/** The repo's tracked paths, as `git ls-files` lists them. */
export function trackedFiles(repoRoot: string): string[] {
    return execFileSync('git', ['-C', repoRoot, 'ls-files', '-z'], { maxBuffer: 1 << 28 }).toString().split('\0').filter(Boolean);
}

/** Lists the repo's tracked source files with cloc-style line counts, sorted by path. */
export function scan(repoRoot: string, listed: string[] = trackedFiles(repoRoot)): FileNode[] {
    const files: FileNode[] = [];
    for (const id of listed) {
        const def = LANGS[path.extname(id).slice(1).toLowerCase()];
        if (!def || SKIP.test(id)) continue;
        let text: string;
        try { text = readFileSync(path.join(repoRoot, id), 'utf8'); } catch { continue; }
        files.push({ id, lang: def[0], loc: countLoc(text, def[1]), test: TEST.test(id) });
    }
    return files.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
