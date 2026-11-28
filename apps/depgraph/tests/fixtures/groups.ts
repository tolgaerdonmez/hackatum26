/** Builders for the feature-group tests: bare file nodes, edges, and a small repository with mirrored feature trees. */
import type { Edge, FileNode, Group, GroupResult } from '../../src/types.js';

const LANG: Record<string, string> = { java: 'Java', ts: 'TypeScript', md: 'Markdown', yml: 'YAML' };
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Fresh, ungrouped file nodes (buildGroups writes `group` into them, so build new ones per run). */
export function nodes(ids: string[]): FileNode[] {
    return ids.map((id) => ({ id, lang: LANG[id.split('.').pop()!] ?? 'Other', loc: { code: 10, comment: 0, blank: 0 }, test: false }));
}

export type EdgeSpec = [from: string, to: string, kind?: Edge['kind']];

/** Edges with distinct lines, so a repeated pair counts as two dependencies. */
export function deps(specs: EdgeSpec[]): Edge[] {
    return specs.map(([from, to, kind], i) => ({ from, to, kind: kind ?? 'import', line: i + 1, spec: to }));
}

/** File id -> group id (null = unassigned), keys sorted. */
export function assignment(files: FileNode[]): Record<string, string | null> {
    return Object.fromEntries([...files].sort((a, b) => cmp(a.id, b.id)).map((f) => [f.id, f.group ?? null]));
}

/** Group id -> its files. */
export function members(r: GroupResult): Record<string, string[]> {
    return Object.fromEntries(r.groups.map((g) => [g.id, g.files]));
}

export function group(r: GroupResult, id: string): Group {
    const g = r.groups.find((x) => x.id === id);
    if (!g) throw new Error(`no group "${id}" in [${r.groups.map((x) => x.id).join(', ')}]`);
    return g;
}

/** What the group tests compare: everything but metrics and group-level edges (owned by the metrics stage). */
export function shape(r: GroupResult) {
    return {
        groups: r.groups.map((g) => ({ id: g.id, name: g.name, source: g.source, files: g.files, evidence: g.evidence })),
        unassigned: r.unassigned,
    };
}

/** Seeded Fisher-Yates shuffle (mulberry32), returns a new array. */
export function shuffled<T>(xs: T[], seed: number): T[] {
    let a = seed >>> 0;
    const rnd = () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const out = [...xs];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

const J = 'src/main/java/app';
const W = 'web/app';

/**
 * A server tree (`src/main/java/app/`) and a client tree (`web/app/`) with the same features (`exam`, `quiz`, and
 * `tutorialGroup` / `tutorial-group`) plus a generic `core` in both; a client-only `admin/` folder too small to be a
 * group, whose files are placed by imports or stay unassigned; an 8-file import clique under `plugins/gen/` that no
 * group claims; and a loose `docs/README.md`.
 */
export const MIRRORED = {
    files: [
        `${J}/exam/Exam.java`, `${J}/exam/ExamResource.java`, `${J}/exam/ExamService.java`,
        `${J}/quiz/Quiz.java`, `${J}/quiz/QuizResource.java`, `${J}/quiz/QuizService.java`,
        `${J}/tutorialGroup/TutorialGroup.java`, `${J}/tutorialGroup/TutorialGroupResource.java`, `${J}/tutorialGroup/TutorialGroupService.java`,
        `${J}/core/BaseEntity.java`, `${J}/core/Constants.java`, `${J}/core/Util.java`,
        `${W}/exam/exam.component.ts`, `${W}/exam/exam.model.ts`, `${W}/exam/exam.service.ts`,
        `${W}/quiz/quiz.component.ts`, `${W}/quiz/quiz.model.ts`, `${W}/quiz/quiz.service.ts`,
        `${W}/tutorial-group/tg.component.ts`, `${W}/tutorial-group/tg.model.ts`, `${W}/tutorial-group/tg.routes.ts`, `${W}/tutorial-group/tg.service.ts`,
        `${W}/core/auth.ts`, `${W}/core/http.ts`, `${W}/core/logger.ts`, `${W}/core/store.ts`,
        `${W}/admin/admin.component.ts`, `${W}/admin/admin.helper.ts`, `${W}/admin/banner.ts`, `${W}/admin/lonely.ts`, `${W}/admin/mixed.ts`, `${W}/admin/stats.ts`,
        ...Array.from({ length: 8 }, (_, i) => `plugins/gen/step${i}.ts`),
        'docs/README.md',
    ],
    edges: [
        // within features, and client services calling server resources
        [`${J}/exam/ExamResource.java`, `${J}/exam/ExamService.java`],
        [`${J}/exam/ExamService.java`, `${J}/exam/Exam.java`],
        [`${J}/quiz/QuizResource.java`, `${J}/quiz/QuizService.java`],
        [`${J}/quiz/QuizService.java`, `${J}/quiz/Quiz.java`],
        [`${J}/quiz/QuizService.java`, `${J}/core/BaseEntity.java`],
        [`${J}/tutorialGroup/TutorialGroupService.java`, `${J}/tutorialGroup/TutorialGroup.java`],
        [`${W}/exam/exam.component.ts`, `${W}/exam/exam.service.ts`],
        [`${W}/exam/exam.service.ts`, `${J}/exam/ExamResource.java`, 'http'],
        [`${W}/quiz/quiz.service.ts`, `${J}/quiz/QuizResource.java`, 'http'],
        [`${W}/quiz/quiz.service.ts`, `${W}/core/http.ts`],
        [`${W}/tutorial-group/tg.component.ts`, `${W}/tutorial-group/tg.service.ts`],
        // admin/: admin.component imports exam twice and is the only user of admin.helper (a leftover cluster of two)
        [`${W}/admin/admin.component.ts`, `${W}/exam/exam.service.ts`],
        [`${W}/admin/admin.component.ts`, `${W}/exam/exam.model.ts`],
        [`${W}/admin/admin.component.ts`, `${W}/admin/admin.helper.ts`],
        // stats imports quiz twice and core four times: core is generic, so quiz wins (2 vs 4 x 0.25)
        [`${W}/admin/stats.ts`, `${W}/quiz/quiz.service.ts`],
        [`${W}/admin/stats.ts`, `${W}/quiz/quiz.model.ts`],
        [`${W}/admin/stats.ts`, `${W}/core/auth.ts`],
        [`${W}/admin/stats.ts`, `${W}/core/http.ts`],
        [`${W}/admin/stats.ts`, `${W}/core/logger.ts`],
        [`${W}/admin/stats.ts`, `${W}/core/store.ts`],
        // banner is only imported, by quiz: its single connection decides
        [`${W}/quiz/quiz.component.ts`, `${W}/admin/banner.ts`],
        // mixed is pulled both ways equally: no clear winner
        [`${W}/admin/mixed.ts`, `${W}/exam/exam.service.ts`],
        [`${W}/admin/mixed.ts`, `${W}/quiz/quiz.service.ts`],
        // plugins/gen/: a clique of 8 leftover files with no edge to any group
        ...Array.from({ length: 8 }, (_, i) => Array.from({ length: i }, (_, j): EdgeSpec => [`plugins/gen/step${i}.ts`, `plugins/gen/step${j}.ts`])).flat(),
    ] as EdgeSpec[],
};

/** The assignment the mirrored repository gets without a features file. */
export const MIRRORED_EXPECTED: Record<string, string | null> = (() => {
    const out: Record<string, string | null> = {};
    for (const f of MIRRORED.files) {
        const dir = f.split('/').slice(0, -1).join('/');
        out[f] = ({
            [`${J}/exam`]: 'exam', [`${W}/exam`]: 'exam',
            [`${J}/quiz`]: 'quiz', [`${W}/quiz`]: 'quiz',
            [`${J}/tutorialGroup`]: 'tutorial-group', [`${W}/tutorial-group`]: 'tutorial-group',
            [`${J}/core`]: 'core', [`${W}/core`]: 'core',
            'plugins/gen': 'gen',
        } as Record<string, string>)[dir] ?? null;
    }
    out[`${W}/admin/admin.component.ts`] = 'exam';
    out[`${W}/admin/admin.helper.ts`] = 'exam';
    out[`${W}/admin/stats.ts`] = 'quiz';
    out[`${W}/admin/banner.ts`] = 'quiz';
    return Object.fromEntries(Object.entries(out).sort((a, b) => cmp(a[0], b[0])));
})();
