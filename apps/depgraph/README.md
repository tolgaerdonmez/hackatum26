# Dependency graph (`depgraph`)

Builds the file-level dependency graph of a repository checkout, groups the files into feature groups and writes a static, offline viewer for it.
Promoted from the dependency-graph spike; planned in the OpenSpec change [add-quality-map](../../openspec/changes/add-quality-map/proposal.md), issue #6.

## Usage

Needs Node.js with npm.

```sh
cd apps/depgraph
npm ci
npm run depgraph -- ../../references/artemis --out out/artemis
npm run depgraph -- --help
```

The output directory (default `out/<repo name>/`, git-ignored) gets `graph.json`, `features.suggested.yml` and the viewer; open `index.html` directly from disk.

## Tests

```sh
npm run typecheck
npm test
```
