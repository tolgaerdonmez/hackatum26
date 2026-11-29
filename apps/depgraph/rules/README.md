# Repo-declared rules

A rules file states the architecture rules a repository declares itself (in its architecture tests, lint config or contributor docs), so depgraph can check them over the whole scope the rule states, not only where the repository's own check looks.
depgraph reads `rules/<repo name>.yml` when it exists, or the file given with `--rules`.
Background: [repository-specific rules](../../../hackathon/research/2026-11-27-architecture-analysis/repository-specific-rules.md).

Each violation is one import line (`file:line`), counted per pair of modules, in `architecture.json` and in the viewer's Architecture lens.

## Format

```yaml
rules:
  - id: module-access            # unique, short
    kind: module-access          # or forbidden
    name: Other modules may use only a module's api, domain or dto packages
    source:                      # where the repository states the rule (optional, shown in the viewer)
      file: src/test/java/.../AbstractModuleAccessArchitectureTest.java
      line: 31
      quote: "..."
    note: Free text shown next to the rule (optional)
    edgeKinds: [import]          # optional; import (default), template, http
    # module-access only:
    scope: ["src/main/java/de/tum/cit/aet/artemis/**"]                       # picomatch globs, importer and target
    module: '^src/main/java/de/tum/cit/aet/artemis/(?<module>[^/]+)/(?:(?<layer>[^/]+)/)?'
    allow: [api, domain, dto]    # layers other modules may use
    shared: [core]               # modules anyone may use in full (optional)
    enforcedFor: [exam, quiz]    # modules the repository's own check covers (optional)
  - id: no-web-to-repository
    kind: forbidden
    name: Web code must not use repositories directly
    from: ["src/main/java/**/web/**"]
    to: ["src/main/java/**/repository/**"]
    except: ["**/*Test.java"]    # optional
```

| Kind | Violation |
| --- | --- |
| `module-access` | A file in module X depends on a file in another module Y whose layer is not in `allow` and Y is not `shared`. Module and layer come from the named groups `module` and `layer` of the `module` regex; a file in scope that matches no module (for example the root package) is the importer module `(root)`; a target without a layer (directly in the module folder) is never allowed |
| `forbidden` | A file matching `from` (and not `except`) depends on a file matching `to` |

With `enforcedFor`, every module pair says whether the repository's own check covers the target module, and the rule reports how many violations fall outside it (the gap between stated and enforced).

## Files

| File | Repository | Rules |
| --- | --- | --- |
| [artemis.yml](artemis.yml) | ls1intum/Artemis | Module access through `api`, `domain` and `dto` (`AbstractModuleAccessArchitectureTest`), `core` as shared kernel |
