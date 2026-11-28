/**
 * Non-feature buckets: where files without a feature group go, from fixed path and language rules that work on any
 * repository. The first matching rule wins; rules are listed in the order they are tried:
 *
 * | #  | Bucket    | Rule                                                                                              |
 * | -- | --------- | ------------------------------------------------------------------------------------------------- |
 * | 1  | generated | the scan found a generated-code marker in the file's leading comment block (`FileNode.generated`)  |
 * | 2  | templates | template path: a `${...}` / `{{...}}` placeholder in a name, or a `template(s)/` dir below `resources/` |
 * | 3  | ci        | top-level directory in CI_DIRS (`.github/`, `deployment/`, `docker/`, `helm/`, ...), or a CI file   |
 * |    |           | name anywhere (`Dockerfile*`, `Jenkinsfile*`, `docker-compose*.yml`, `.gitlab-ci*.yml`, ...)        |
 * | 4  | scripts   | top-level directory in SCRIPT_DIRS (`scripts/`, `supporting_scripts/`, `tools/`, `gradle/`, ...)     |
 * | 5  | docs      | top-level directory in DOC_DIRS (`docs/`, `doc/`, `documentation/`)                                 |
 * | 6  | config    | top-level directory in CONFIG_DIRS (`config/`, `conf/`, `.idea/`, `.vscode/`, ...)                   |
 * | 7  | templates | a `template(s)/` directory anywhere                                                               |
 * | 8  | config    | a `resources/` or `liquibase/` directory anywhere                                                  |
 * | 9  | scripts   | shell, PowerShell or batch script, Gradle build script; Python, Ruby or Perl outside feature roots   |
 * | 10 | config    | configuration language (YAML, XML, TOML, properties), `*.config.*` / `*rc.*` file, top-level dotfile |
 * | 11 | other     | anything else (for example test helpers or app shell files no feature claims)                     |
 *
 * Rules 1 to 6 also keep files out of inferred feature groups (`nonFeature`): generated code, templates, and the
 * repository's top-level CI, scripts, docs and config directories are never a product feature, so the directory and
 * import-graph steps skip them. Rules 7 to 10 only label files no step claimed: a `templates/` or `resources/` folder,
 * a YAML file or a Python script inside the product can belong to a feature. Directory names compare case-insensitively.
 * `BUCKETS` (types.ts) is the display order.
 */
import { isTemplatePath } from '../scan.js';
import { BUCKETS, type Bucket, type FileNode, type GroupResult } from '../types.js';

export const CI_DIRS = new Set([
    '.github', '.gitlab', '.circleci', '.buildkite', '.azure-pipelines', '.ci', 'ci', '.devcontainer',
    'deployment', 'deployments', 'deploy', 'docker', 'helm', 'charts', 'k8s', 'kubernetes', 'terraform', 'ansible',
]);
export const SCRIPT_DIRS = new Set(['scripts', 'script', 'supporting_scripts', 'tools', 'tooling', 'bin', 'hack', 'gradle', 'buildsrc', '.husky']);
export const DOC_DIRS = new Set(['docs', 'doc', 'documentation']);
export const CONFIG_DIRS = new Set(['config', 'configs', 'conf', '.config', '.idea', '.vscode', '.settings']);

const CI_FILE = /(^|\/)(Dockerfile[^/]*|[^/]+\.dockerfile|Containerfile[^/]*|Jenkinsfile[^/]*|(docker-)?compose[^/]*\.ya?ml|\.gitlab-ci[^/]*\.ya?ml|\.travis\.ya?ml|azure-pipelines[^/]*\.ya?ml|bitbucket-pipelines\.ya?ml|\.drone\.ya?ml|appveyor\.ya?ml)$/i;
const TEMPLATE_DIR = /(^|\/)templates?\//i;
const RESOURCE_DIR = /(^|\/)(resources|liquibase)\//i;
const SCRIPT_FILE = /\.(sh|bash|zsh|ps1|bat|cmd|gradle|gradle\.kts)$/i;
const LOOSE_SCRIPT_FILE = /\.(py|rb|pl)$/i;
const CONFIG_LANGS = new Set(['YAML', 'XML', 'TOML', 'Properties']);
const CONFIG_FILE = /(^|\/)[^/]+\.config\.[cm]?[jt]s$|(^|\/)\.[^/]+rc\.[cm]?js$|^\.[^/]+$/;

/** Lower-cased top-level directory of a path, or '' for a file at the repository root. */
function topDir(id: string): string {
    const i = id.indexOf('/');
    return i < 0 ? '' : id.slice(0, i).toLowerCase();
}

/** Bucket of a file that rules 1 to 6 keep out of inferred feature groups, else undefined. */
export function nonFeature(f: FileNode): Bucket | undefined {
    if (f.generated) return 'generated';
    if (isTemplatePath(f.id)) return 'templates';
    const top = topDir(f.id);
    if (CI_DIRS.has(top) || CI_FILE.test(f.id)) return 'ci';
    if (SCRIPT_DIRS.has(top)) return 'scripts';
    if (DOC_DIRS.has(top)) return 'docs';
    if (CONFIG_DIRS.has(top)) return 'config';
    return undefined;
}

/** Bucket of a file without a feature group. `roots` are the feature roots (directory paths) of the directory step. */
export function bucketOf(f: FileNode, roots: string[]): Bucket {
    const fixed = nonFeature(f);
    if (fixed) return fixed;
    if (TEMPLATE_DIR.test(f.id)) return 'templates';
    if (RESOURCE_DIR.test(f.id)) return 'config';
    if (SCRIPT_FILE.test(f.id)) return 'scripts';
    if (LOOSE_SCRIPT_FILE.test(f.id) && !roots.some((r) => r === '' || f.id.startsWith(`${r}/`))) return 'scripts';
    if (CONFIG_LANGS.has(f.lang) || CONFIG_FILE.test(f.id)) return 'config';
    return 'other';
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
