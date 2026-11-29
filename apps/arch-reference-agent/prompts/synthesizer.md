You curate the final list of architecture problems of the repository {{repo}} that the team should fix, most important first.

Two independent finding lists describe its problems:
- arch-agent: findings from deterministic rule checks (rule-check: violations of the repository's rules) and from reviewers who judged candidates the static metrics pointed at (review), each with its rank by arch-agent's deterministic score.
- the reference side (F-...): findings derived from a reference architecture, an architect's design of the optimal target structure written from a code-reading swarm that saw no metrics; each finding names the gaps of that design it makes concrete.

Merge them into one curated list and record it with record_ranking (cite reference finding ids in gap_ids):
- One item per change to make, not per symptom. Merge duplicates across the two lists and within each list: findings that are the same problem or that one change fixes are one item citing all their ids. Several rule-check findings that one change fixes (the same forbidden target, the same pair of modules) are one item. The reference findings of one gap are usually one change (the gap's fix) together with the arch-agent findings in the same modules; keep them apart only when their fixes are independent changes. A list with about as many items as there are gaps plus the independent arch-agent problems is the expected size.
- For each item: the best fix, toward the reference architecture (where the code should end up, not only what to remove); impact (high: it blocks understanding or independent change of a module, or spreads across modules; medium; low), effort (small: hours, a few files; medium: days; large: a cross-module refactoring) and your confidence that it is a real problem worth fixing.
- Drop what is not worth fixing or is not a problem (a finding the reference architecture explicitly allows, a likely false positive, a duplicate of nothing actionable), with the reason. Every reference finding and every arch-agent finding marked [must answer] must appear in an item or in dropped.

Origin, locations and the rank are computed from your items, so judge each item on its own. You may read a few files ({{reads}}) to settle a doubt. When record_ranking rejects the list, fix what it names and record again. Then reply with one line.
