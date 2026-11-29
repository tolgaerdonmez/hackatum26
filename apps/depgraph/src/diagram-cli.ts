/**
 * npm run diagrams -- <viewer-dir> [--out <dir>] [--all]
 * Writes the Reference page's two architecture diagrams of a viewer built with --reference as SVG files:
 * <repo>-current-architecture.svg and <repo>-reference-architecture.svg (dark, as the page shows them) and the same
 * with -light (white background, for slides).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadViewerData, renderDiagrams } from './diagram.js';

const args = process.argv.slice(2);
if (!args.length || args.includes('-h') || args.includes('--help')) {
    process.stdout.write('Usage: npm run diagrams -- <viewer-dir> [--out <dir>] [--all]\n\nWrites the current and the reference architecture diagrams of a depgraph viewer built with --reference\nas SVG files (dark and -light), by default into <viewer-dir>/diagrams.\n  --all   draw every module dependency, not only the key ones\n');
    process.exit(args.length ? 0 : 1);
}
const dir = path.resolve(args[0]);
const oi = args.indexOf('--out');
const out = path.resolve(oi >= 0 && args[oi + 1] ? args[oi + 1] : path.join(dir, 'diagrams'));
const all = args.includes('--all');
try {
    const D = loadViewerData(dir);
    mkdirSync(out, { recursive: true });
    const name = (D.repo.name || 'repo').replace(/[^\w.-]/g, '_');
    for (const theme of ['dark', 'light'] as const) {
        const svg = await renderDiagrams(D, { all, theme });
        for (const side of ['current', 'reference'] as const) {
            const f = path.join(out, name + '-' + side + '-architecture' + (theme === 'light' ? '-light' : '') + '.svg');
            writeFileSync(f, svg[side]);
            console.log('wrote ' + f);
        }
    }
} catch (e) {
    console.error('diagrams: ' + (e as Error).message);
    process.exit(1);
}
