/**
 * Short file names for finding titles: the file name, or the shortest path suffix that is unique in the repository
 * when the name repeats (`announcements/repository.ts` instead of one of thirteen `repository.ts`).
 */
const MAX_SEGMENTS = 4;

export function shortNames(ids: readonly string[]): (i: number) => string {
    const counts = new Map<string, number>();
    const suffixes = ids.map((id) => {
        const segs = id.split('/');
        const out: string[] = [];
        for (let n = 1; n <= Math.min(MAX_SEGMENTS, segs.length); n++) out.push(segs.slice(-n).join('/'));
        for (const s of out) counts.set(s, (counts.get(s) ?? 0) + 1);
        return out;
    });
    return (i) => suffixes[i].find((s) => counts.get(s) === 1) ?? ids[i];
}
