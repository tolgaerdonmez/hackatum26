#!/usr/bin/env node
/**
 * Builds the installable tnil package: `node .github/release/pack.mjs <version> <out-dir>`.
 *
 * The tarball keeps the repository's layout (apps/..., analysis/...), because tnil finds the pipeline, depgraph and
 * the per-repository configuration relative to its own sources. It holds the tracked files of the tools tnil runs,
 * without tests, plus a root package.json whose `bin` is tnil and whose postinstall installs the tools'
 * dependencies (postinstall.mjs). Written with tar rather than `npm pack`, so nested lockfiles are kept.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const PATHS = ['apps/tnil', 'apps/depgraph', 'apps/pipeline', 'apps/lint-aggregator', 'apps/arch-agent', 'apps/arch-reference-agent', 'analysis'];

const [version, outArg] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? '') || !outArg) {
    console.error('usage: pack.mjs <version> <out-dir>');
    process.exit(2);
}
const out = path.resolve(outArg);

const files = execFileSync('git', ['ls-files', '-z', '--', ...PATHS], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 })
    .split('\0')
    .filter((f) => f && !f.split('/').includes('tests') && path.basename(f) !== '.gitignore');

const stage = mkdtempSync(path.join(tmpdir(), 'tnil-pack-'));
const pkgDir = path.join(stage, 'package');
try {
    for (const f of files) {
        mkdirSync(path.dirname(path.join(pkgDir, f)), { recursive: true });
        cpSync(path.join(ROOT, f), path.join(pkgDir, f));
    }
    cpSync(path.join(import.meta.dirname, 'postinstall.mjs'), path.join(pkgDir, 'postinstall.mjs'));
    cpSync(path.join(ROOT, 'apps', 'tnil', 'README.md'), path.join(pkgDir, 'README.md'));

    // `tnil --version` reads apps/tnil/package.json.
    const tnilPkgFile = path.join(pkgDir, 'apps', 'tnil', 'package.json');
    const tnilPkg = JSON.parse(readFileSync(tnilPkgFile, 'utf8'));
    tnilPkg.version = version;
    writeFileSync(tnilPkgFile, JSON.stringify(tnilPkg, null, 2) + '\n');

    writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({
        name: 'tnil',
        version,
        description: tnilPkg.description,
        type: 'module',
        bin: { tnil: 'apps/tnil/bin/tnil.mjs' },
        scripts: { postinstall: 'node postinstall.mjs' },
        // apps/tnil/bin/tnil.mjs resolves tsx from this package's node_modules.
        dependencies: tnilPkg.dependencies,
        engines: { node: '>=20.11' },
    }, null, 2) + '\n');

    mkdirSync(out, { recursive: true });
    const tarball = path.join(out, `tnil-${version}.tgz`);
    // Sorted names, fixed owner and mtime: the same commit and version give the same bytes.
    const mtime = execFileSync('git', ['log', '-1', '--format=%cI'], { cwd: ROOT, encoding: 'utf8' }).trim();
    execFileSync('tar', ['--sort=name', '--owner=0', '--group=0', '--numeric-owner', `--mtime=${mtime}`, '-cf', path.join(stage, 'tnil.tar'), '-C', stage, 'package']);
    execFileSync('gzip', ['-n', '-9', path.join(stage, 'tnil.tar')]);
    cpSync(path.join(stage, 'tnil.tar.gz'), tarball);
    cpSync(tarball, path.join(out, 'tnil.tgz'));
    console.log(tarball);
} finally {
    rmSync(stage, { recursive: true, force: true });
}
