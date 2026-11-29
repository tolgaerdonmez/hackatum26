/**
 * Non-feature buckets: where files without a feature group go, from fixed path and language rules that work on any
 * repository. The first matching rule wins; rules are listed in the order they are tried:
 *
 * | #  | Bucket    | Rule                                                                                              |
 * | -- | --------- | ------------------------------------------------------------------------------------------------- |
 * | 1  | generated | the scan found a generated-code marker in the file's leading comment block (`FileNode.generated`)  |
 * | 2  | templates | template path: a `${...}` / `{{...}}` placeholder in a name, or a `template(s)/` dir below `resources/` |
 * | 3  | ci        | home directory in CI_DIRS (`.github/`, `deployment/`, `docker/`, `helm/`, ...), or a CI file name   |
 * |    |           | anywhere (`Dockerfile*`, `Jenkinsfile*`, `docker-compose*.yml`, `.gitlab-ci*.yml`, ...)             |
 * | 4  | scripts   | home directory in SCRIPT_DIRS (`scripts/`, `supporting_scripts/`, `tools/`, `gradle/`, ...), and     |
 * |    |           | coding-agent folders (`.agents/`, `.claude/`, `.cursor/`, ...: skills and their example code)       |
 * | 5  | docs      | home directory in DOC_DIRS (`docs/`, `doc/`, `documentation/`)                                      |
 * | 6  | config    | home directory in CONFIG_DIRS (`config/`, `conf/`, `.idea/`, `.vscode/`, ...), or any other hidden   |
 * |    |           | top-level directory (`.storybook/`, `.changeset/`): tool settings, never a product feature           |
 * | 7  | tests     | a test file (`FileNode.test`: a test directory or test file name)                                 |
 * | 8  | templates | a `template(s)/` directory anywhere                                                               |
 * | 9  | config    | a `resources/` or `liquibase/` directory anywhere                                                  |
 * | 10 | scripts   | shell, PowerShell or batch script, Gradle build script; Python, Ruby or Perl outside feature roots   |
 * |    |           | (a Python file inside a package, a directory with `__init__.py`, is code, never a loose script)     |
 * | 11 | config    | configuration language (YAML, XML, TOML, properties), `*.config.*` / `*rc.*` file, top-level dotfile |
 * | 12 | other     | anything else (for example app shell files no feature claims)                                     |
 *
 * A home directory (rules 3 to 6) is the top-level directory, or the directory directly below a package root. Rules 3
 * to 6 test the top-level directory first, then the directories directly below package roots on the file's path.
 * A package root (`packageRoots`) is a directory other than the repository root that holds a `package.json`,
 * `pom.xml` or `build.gradle(.kts)` among the tracked files, unless it lies in a test, template or third-party
 * directory (test fixtures and exercise templates carry their own manifests but are no packages). So
 * `packages/ui/scripts/` of a monorepo is `scripts`, while a directory deeper down never counts: a Java `config`
 * package (`src/main/java/app/config/`) or a webapp `charts/` folder stays in its feature.
 * Limits: these manifests belong to ecosystems that keep source code below `src/` (npm packages often, Maven and
 * Gradle always), so a folder directly below the package root is rarely product code. Ecosystems whose code sits in
 * folders directly below the manifest are left out on purpose: Python (`pyproject.toml`, flat layout), Go (`go.mod`)
 * and C# (`*.csproj`); Godot's `modules/*` have no manifest. A JavaScript package that keeps code directly in a
 * `config/` or `tools/` folder next to its `package.json` still loses it to the bucket.
 *
 * Rules 1 to 6 also keep files out of inferred feature groups (`nonFeature`): generated code, templates, and the CI,
 * scripts, docs and config home directories are never a product feature, so the directory and import-graph steps
 * skip them. Rules 7 to 11 only label files no step claimed: a test file, a `templates/` or `resources/` folder, a
 * YAML file or a Python script inside the product can belong to a feature. Test files stay eligible for feature groups
 * as before; rule 7 collects the test files (helpers, fixtures, test-case configurations) that none claimed, so they
 * land in `tests` rather than `config` or `other`. Directory names compare case-insensitively.
 * `BUCKETS` (types.ts) is the display order.
 */
import { isSkippedPath, isTemplatePath, isTestPath } from '../scan.js';
import { BUCKETS, type Bucket, type FileNode, type GroupResult } from '../types.js';

export const CI_DIRS = new Set([
    '.github', '.gitlab', '.circleci', '.buildkite', '.azure-pipelines', '.ci', 'ci', '.devcontainer',
    'deployment', 'deployments', 'deploy', 'docker', 'helm', 'charts', 'k8s', 'kubernetes', 'terraform', 'ansible',
]);
/** Developer scripts and tooling, including the folders of AI coding agents (skills, commands and their examples). */
export const SCRIPT_DIRS = new Set([
    'scripts', 'script', 'supporting_scripts', 'tools', 'tooling', 'bin', 'hack', 'gradle', 'buildsrc', '.husky',
    '.agents', '.claude', '.cursor', '.opencode', '.codex', '.gemini', '.windsurf',
]);
export const DOC_DIRS = new Set(['docs', 'doc', 'documentation']);
export const CONFIG_DIRS = new Set(['config', 'configs', 'conf', '.config', '.idea', '.vscode', '.settings']);

const CI_FILE = /(^|\/)(Dockerfile[^/]*|[^/]+\.dockerfile|Containerfile[^/]*|Jenkinsfile[^/]*|(docker-)?compose[^/]*\.ya?ml|\.gitlab-ci[^/]*\.ya?ml|\.travis\.ya?ml|azure-pipelines[^/]*\.ya?ml|bitbucket-pipelines\.ya?ml|\.drone\.ya?ml|appveyor\.ya?ml)$/i;
const TEMPLATE_DIR = /(^|\/)templates?\//i;
const RESOURCE_DIR = /(^|\/)(resources|liquibase)\//i;
const SCRIPT_FILE = /\.(sh|bash|zsh|ps1|bat|cmd|gradle|gradle\.kts)$/i;
const LOOSE_SCRIPT_FILE = /\.(py|rb|pl)$/i;
const CONFIG_LANGS = new Set(['YAML', 'XML', 'TOML', 'Properties']);
const CONFIG_FILE = /(^|\/)[^/]+\.config\.[cm]?[jt]s$|(^|\/)\.[^/]+rc\.[cm]?js$|^\.[^/]+$/;

/** Build manifests that make their directory a package root. */
const PACKAGE_MANIFEST = /(^|\/)(package\.json|pom\.xml|build\.gradle(\.kts)?)$/;

/**
 * Package roots of a repository, sorted: every directory other than the repository root that holds a build manifest
 * (`package.json`, `pom.xml`, `build.gradle(.kts)`) in `tracked` (all tracked paths, not only scanned source files),
 * except in test, template and third-party directories.
 */
export function packageRoots(tracked: Iterable<string>): string[] {
    const out = new Set<string>();
    for (const p of tracked) {
        if (!PACKAGE_MANIFEST.test(p)) continue;
        const i = p.lastIndexOf('/');
        if (i < 0) continue; // the repository root: the top-level rules cover it
        const dir = p.slice(0, i);
        if (isSkippedPath(`${dir}/`) || isTestPath(`${dir}/`) || isTemplatePath(`${dir}/`)) continue;
        out.add(dir);
    }
    return [...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Lower-cased names of the directories directly below a package root on a file's path. */
function packageChildDirs(id: string, roots: ReadonlySet<string>): string[] {
    if (!roots.size) return [];
    const parts = id.split('/');
    const out: string[] = [];
    // parts[i] must be a directory, so it is never the last part (the file name)
    for (let i = 1; i < parts.length - 1; i++) if (roots.has(parts.slice(0, i).join('/'))) out.push(parts[i].toLowerCase());
    return out;
}

/** Lower-cased top-level directory of a path, or '' for a file at the repository root. */
function topDir(id: string): string {
    const i = id.indexOf('/');
    return i < 0 ? '' : id.slice(0, i).toLowerCase();
}

const NO_ROOTS: ReadonlySet<string> = new Set();

/**
 * Bucket of a file that rules 1 to 6 keep out of inferred feature groups, else undefined. `pkgRoots` are the package
 * roots (`packageRoots`); the directory directly below one is tested after the top-level directory.
 */
export function nonFeature(f: FileNode, pkgRoots: ReadonlySet<string> = NO_ROOTS): Bucket | undefined {
    if (f.generated) return 'generated';
    if (isTemplatePath(f.id)) return 'templates';
    const top = topDir(f.id);
    if (CI_DIRS.has(top) || CI_FILE.test(f.id)) return 'ci';
    if (SCRIPT_DIRS.has(top)) return 'scripts';
    if (DOC_DIRS.has(top)) return 'docs';
    if (CONFIG_DIRS.has(top) || top.startsWith('.')) return 'config';
    const below = packageChildDirs(f.id, pkgRoots);
    if (below.some((d) => CI_DIRS.has(d))) return 'ci';
    if (below.some((d) => SCRIPT_DIRS.has(d))) return 'scripts';
    if (below.some((d) => DOC_DIRS.has(d))) return 'docs';
    if (below.some((d) => CONFIG_DIRS.has(d))) return 'config';
    return undefined;
}

/**
 * Bucket of a file without a feature group. `roots` are the feature roots (directory paths) of the directory step,
 * `pkgRoots` the package roots (`packageRoots`).
 */
export function bucketOf(f: FileNode, roots: string[], pkgRoots: ReadonlySet<string> = NO_ROOTS, pyPackages: ReadonlySet<string> = NO_ROOTS): Bucket {
    const fixed = nonFeature(f, pkgRoots);
    if (fixed) return fixed;
    if (f.test) return 'tests';
    if (TEMPLATE_DIR.test(f.id)) return 'templates';
    if (RESOURCE_DIR.test(f.id)) return 'config';
    if (SCRIPT_FILE.test(f.id)) return 'scripts';
    if (LOOSE_SCRIPT_FILE.test(f.id) && !roots.some((r) => r === '' || f.id.startsWith(`${r}/`)) && !pyPackages.has(dirOf(f.id))) return 'scripts';
    if (CONFIG_LANGS.has(f.lang) || CONFIG_FILE.test(f.id)) return 'config';
    return 'other';
}

function dirOf(id: string): string {
    const i = id.lastIndexOf('/');
    return i < 0 ? '' : id.slice(0, i);
}

/** Python packages: directories that hold an `__init__.py` among `files`. */
export function pythonPackages(files: readonly FileNode[]): Set<string> {
    return new Set(files.filter((f) => f.id === '__init__.py' || f.id.endsWith('/__init__.py')).map((f) => dirOf(f.id)));
}

/** Files and LOC per non-empty bucket, in BUCKETS order. */
export function bucketTotals(files: FileNode[]): GroupResult['buckets'] {
    const totals = new Map<Bucket, { files: number; loc: number }>();
    for (const f of files) {
        if (!f.bucket) continue;
        const t = totals.get(f.bucket) ?? totals.set(f.bucket, { files: 0, loc: 0 }).get(f.bucket)!;
        t.files++;
        t.loc += f.loc.code;
    }
    return BUCKETS.filter((b) => totals.has(b)).map((id) => ({ id, ...totals.get(id)! }));
}
