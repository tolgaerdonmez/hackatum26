# Tasks

## 1. Promote the spike

- [x] 1.1 Move `notes/spikes/depgraph/` to `apps/depgraph/`, add README and `.gitignore` entry, update `AGENTS.md` layout row; verify `npm run typecheck` passes and the Artemis viewer builds as before

## 2. Findings join

- [x] 2.1 Add `src/findings.ts` and the `--findings` option with `tests/findings.test.ts`; verify attached and unmatched counts are printed and the commit mismatch warning is covered
- [x] 2.2 Extend viewer data to v2 with the optional findings block and per-file coverage; verify the viewer without `--findings` is unchanged

## 3. Analytics

- [x] 3.1 Add `viewer/assets/quality.js` with scores, densities, filters and quantile steps, with tests
- [x] 3.2 Add transitive dependents and the risk ranking, with tests including a cycle; verify under one second on Artemis
- [x] 3.3 Add rule spread labels, flagged dependencies and cycle ranking, with tests at each threshold

## 4. Viewer lenses

- [x] 4.1 Add the lens switch, findings filters and legends; findings section in file, directory and group panels
- [x] 4.2 Heat lens with the "not analysed" state
- [x] 4.3 Blast radius lens with ranking and dependents highlight
- [x] 4.4 Rule spread lens with rule list and recolouring
- [x] 4.5 Boundaries lens with flagged dependencies, cycles and evidence list

## 5. Review and docs

- [x] 5.1 One UI/UX review round on screenshots and fixes
- [ ] 5.2 Complete the README (formulas, thresholds, limits) and verify every command in implementation-plan.md - Verification
