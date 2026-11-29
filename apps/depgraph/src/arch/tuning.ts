/**
 * Architecture tuning: the knobs of the architecture layer that `.tnil/config.yml` can set (history coupling
 * thresholds, grouping drift options, the combined signals' layers and the "Fix first" list). `ARCH_DEFAULTS` holds
 * exactly the built-in constants, so a build without tuning (or with the defaults) is byte-identical to one without.
 */
import { DRIFT_DEFAULTS, type DriftOptions } from '../drift/index.js';
import { DATA_LAYERS, ENTRY_LAYERS } from './signals.js';
import type { FixKind } from './types.js';

export type { FixKind } from './types.js';

/** Every Fix first kind, in a fixed order. */
export const FIX_KINDS: readonly FixKind[] = ['hotspot', 'boundary', 'cycle', 'coupling', 'drift', 'agent'];

/** Removes the Fix first items it matches: `kind` and `rule` (when given) must equal the item's, and any of the item's
 *  file paths must match any of the `paths` globs (picomatch). */
export interface Suppression { kind?: FixKind; rule?: string; paths: string[]; reason: string }

export interface FixKindTuning {
    enabled: boolean;
    /** Most items of this kind in the list; null = no cap. */
    max: number | null;
    /** Items of this kind scoring below this leave the list. */
    minScore: number;
}

export interface ArchTuning {
    fixFirst: { limit: number; kinds: Record<FixKind, FixKindTuning>; suppress: Suppression[] };
    history: { maxCommitFiles: number; minShared: number; minDegree: number };
    drift: Required<DriftOptions>;
    signals: { entryLayers: string[]; dataLayers: string[] };
}

const kind = (): FixKindTuning => ({ enabled: true, max: null, minScore: 0 });

export const ARCH_DEFAULTS: ArchTuning = {
    fixFirst: {
        limit: 100,
        kinds: { hotspot: kind(), boundary: kind(), cycle: kind(), coupling: kind(), drift: kind(), agent: kind() },
        suppress: [],
    },
    history: { maxCommitFiles: 50, minShared: 5, minDegree: 0.3 },
    drift: { ...DRIFT_DEFAULTS },
    signals: { entryLayers: [...ENTRY_LAYERS], dataLayers: [...DATA_LAYERS] },
};
