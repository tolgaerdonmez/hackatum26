# Method

- Ran 3 parallel desk-research passes, each claim with a cited URL; their key facts are merged into the sections below. Items the research could not confirm are marked *unverified*.
- Ran hands-on checks on Artemis in a scratch directory outside the worktree, on a MacBook (Apple Silicon). Commands and timings follow.

| Step | Command (abridged) | Wall time | Result |
|---|---|---|---|
| Shallow clone | `git clone --depth 1 --single-branch https://github.com/ls1intum/Artemis.git` | 40 s | 356 MB, 16,239 files |
| Full history, no blobs | `git clone --bare --filter=blob:none …` | 32 s | 99 MB, 12,808 commits since 2016-06-09 |
| History with blobs since 2024-09 | `git clone --bare --shallow-since=2024-09-01 …` | 131 s | 376 MB, 4,022 commits |
| LOC | `nix run nixpkgs#scc -- --no-cocomo --exclude-dir node_modules,.git .` | about 3 s | Java 697k code lines (6,504 files), TS 630k (4,889 files), HTML 84k |
| Java import graph | `python3 -I javadeps.py src/main/java de.tum.cit.aet.artemis` (own script) | 0.3 s | 4,306 classes, 20,560 class edges, 426 module edges |
| TS import graph | `python3 -I tsdeps.py src/main/webapp/app app/` (own script) | 0.4 s | 2,666 files, 13,413 file edges, 1 unresolved local import |
| tree-sitter parse + query | `uv run --with tree-sitter --with tree-sitter-java --with tree-sitter-typescript python -I tsparse.py …` | 1.0 s Java + 0.7 s TS (4.4 s including startup) | 25.5 MB Java, 14.4 MB TS; 4 Java files with error nodes, 0 TS |
| dependency-cruiser | `npx -p typescript@5 -p dependency-cruiser@16 depcruise --no-config --ts-config tsconfig.json --output-type json src/main/webapp/app` | 11.6 s | 2,815 modules, 18,774 dependencies, 30 flagged circular |
| git log for code-maat | `git log --all --numstat --date=short --pretty=format:'--%h--%ad--%aN' --no-renames --since=2025-03-01 -- src/main` | 3.0 s | 80k lines |
| code-maat | `java -jar code-maat-1.0.4-standalone.jar -l post.log -c git2 -a coupling` | 1.8 s | 2,408 commits, 18,447 entities, 122 authors |

The browser tool first failed because no Chrome is installed on this machine.
With a Playwright Chromium (stored in scratch) passed in as its executable, the HTML page was checked at 1440px: the module map, the DSM and the clustering view render, and edge and node clicks fill the info panel.
The 390px check did not take effect in the headless shell, which stayed at 1,200px. The kit's responsive wrappers (`.table-wrap`, `.fig-scroll`) are used throughout.

The scripts are small, about 100 lines each. They are summarized in the sections below, and the important formulas are given so the team can rebuild them.
