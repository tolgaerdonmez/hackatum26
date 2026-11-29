# Declared modules

A modules file states how the developers of a repository split it into modules, so depgraph can compare that intended grouping with its feature groups and with the Louvain and Leiden clusters (the viewer's **Compare groupings** panel).
depgraph reads `modules/<repo name>.yml` when it exists, or the file given with `--modules`.

## Format

```yaml
source:                     # where the repository states its modules (optional, shown in the viewer)
  file: src/test/java/.../AbstractModuleAccessArchitectureTest.java
  line: 31
  quote: "..."
note: Free text (optional)
modules:                    # one entry per part of the repository; the first entry whose scope matches a file wins
  - name: server            # label of this entry (shown as the module's origin)
    scope: ["src/main/java/de/tum/cit/aet/artemis/**"]                 # picomatch globs
    module: '^src/main/java/de/tum/cit/aet/artemis/(?<module>[^/]+)/'  # regex with a named group `module`
aliases:                    # optional: module name as found -> module name to use
  tutorial-groups: tutorialgroup
shared: [core]              # optional: shared kernels everybody may use (grouping drift leaves dependencies on them out)
```

A file gets the module named by the `module` group of the first entry whose scope matches it and whose regex matches its path; equal names from different entries are one module (for example a server package and the client folder of the same feature).
Files that match no entry belong to no module and are left out of the comparisons that need one.
The entry that assigned a file is its part (here server or client): the grouping drift ([README](../README.md)) measures a module's spread over clusters within each part, so the expected split between server and client code is not counted as drift.
`shared` names the shared kernels: depending on them says nothing about where a file belongs, so the drift leaves those dependencies out and never names a kernel as the module a file belongs to.
The regex follows the `module` convention of the `module-access` rule kind in `rules/` (issue #15), so one regex can serve both files.

## Files

| File | Repository | Modules |
| --- | --- | --- |
| [artemis.yml](artemis.yml) | ls1intum/Artemis | Server packages below `de.tum.cit.aet.artemis` (the module architecture tests' modules) and the client folders below `src/main/webapp/app`, matched by name |
| [godot.yml](godot.yml) | godotengine/godot | The build's top-level directories (`core`, `servers`, `scene`, `editor`, `drivers`, `main`) and every directory below `modules/` and `platform/` |
| [webpack.yml](webpack.yml) | webpack/webpack | The directories below `lib/` of its repository map, the root of `lib/` as `core`, and `hot`, `bin`, `tooling`, `setup`, `assembly` |
