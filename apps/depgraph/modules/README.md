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
```

A file gets the module named by the `module` group of the first entry whose scope matches it and whose regex matches its path; equal names from different entries are one module (for example a server package and the client folder of the same feature).
Files that match no entry belong to no module and are left out of the comparisons that need one.
The regex follows the `module` convention of the `module-access` rule kind in `rules/` (issue #15), so one regex can serve both files.

## Files

| File | Repository | Modules |
| --- | --- | --- |
| [artemis.yml](artemis.yml) | ls1intum/Artemis | Server packages below `de.tum.cit.aet.artemis` (the module architecture tests' modules) and the client folders below `src/main/webapp/app`, matched by name |
