/**
 * Jev relatedness check for co-change pairs: the state given to TypeSafe's Jev model for one file pair and the
 * questions asked about it. Pure; the cochange CLI runs `npx jev-axi ask` with them.
 * The static dependency between the two files is not in the state, so Jev's verdict can be compared with it.
 */

export interface JevCommit { hash: string; subject: string; author: string; date: string }

export interface JevEvidence {
    /** Windows (single commits, sessions, ...) in which both files changed: the commits that touched each file. */
    windows: { a: JevCommit[]; b: JevCommit[] }[];
    /** Diff excerpts of each file from the first window. */
    diffA: string;
    diffB: string;
}

export function jevState(pathA: string, pathB: string, windowing: string, ev: JevEvidence): Record<string, unknown> {
    const sameCommit = (w: JevEvidence['windows'][number]): boolean => w.a.some((c) => w.b.some((d) => d.hash === c.hash));
    return {
        fileA: pathA,
        fileB: pathB,
        grouping: windowing,
        examples: ev.windows.map((w) => ({
            sameCommit: sameCommit(w),
            commitsChangingA: w.a.map((c) => `${c.hash.slice(0, 9)} ${c.date} ${c.author.split("@")[0]}: ${c.subject}`),
            commitsChangingB: sameCommit(w) ? 'same commits as A' : w.b.map((c) => `${c.hash.slice(0, 9)} ${c.date} ${c.author.split("@")[0]}: ${c.subject}`),
        })),
        diffExcerptA: ev.diffA,
        diffExcerptB: ev.diffB,
    };
}

export const JEV_KINDS = ['same-work', 'contract', 'sweep', 'independent'] as const;
export type JevKind = (typeof JEV_KINDS)[number];

export const JEV_QUESTIONS = {
    related: {
        type: 'noul',
        instructions: 'The state shows two source files, `fileA` and `fileB`, of one repository, and examples of commits in which both changed close together (in one commit, or in the window named by `grouping`), with diff excerpts. Are the changes to the two files really related: part of the same piece of work, where changing one needed or prompted the change to the other?',
        criteria: {
            yes: 'The same feature, bug fix or refactoring needed both changes, or one file follows a contract (API, DTO, interface, test of the other) that the other changed.',
            no: 'The two files were changed independently: different topics that only happened to land in the same commit or window, or a repository-wide sweep (formatting, dependency or lint update) that touched both by accident.',
        },
    },
    kind: {
        type: 'choice',
        instructions: 'Which description fits the relation between the changes to `fileA` and `fileB` in these examples best?',
        criteria: {
            'same-work': 'The same feature or bug fix changed both files.',
            contract: 'One file uses, implements or tests an interface, API, DTO or component that the other file defines and changed.',
            sweep: 'A broad mechanical change (rename, refactoring sweep, dependency, lint or formatting update) touched both among many files.',
            independent: 'Independent changes on different topics that only share a commit or a window.',
        },
    },
} as const;

export interface JevVerdict { related: number; kind: string; kindConfidence: number; cost: number; cached: boolean }

/** Reads `jev-axi ask --json` output. */
export function parseJev(out: string): JevVerdict {
    const j = JSON.parse(out) as { answers: { id: string; answer: unknown; confidence: number }[]; usage?: string; raw?: { cached?: boolean }[] };
    const by = new Map(j.answers.map((a) => [a.id, a]));
    const rel = by.get('related'), kind = by.get('kind');
    if (!rel || typeof rel.answer !== 'number') throw new Error('jev: no related answer');
    const cost = /\$([0-9.]+)/.exec(j.usage ?? '');
    return {
        related: rel.answer, kind: typeof kind?.answer === 'string' ? kind.answer : 'unknown', kindConfidence: kind?.confidence ?? 0,
        cost: cost ? +cost[1] : 0, cached: !!j.raw?.every((r) => r.cached),
    };
}
