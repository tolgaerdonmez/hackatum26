# Architecture style rubric

The limited set of styles `arch-agent rules` chooses from, each with its standard checkable rules and their sources.
A repository's rule registry takes its styles from here (one per part, mixes are normal) and its rubric rules from the style's table, then adds every rule the repository states itself.
Selector fields and rule kinds are the registry's (src/registry.ts).

## Layered

Code is split into layers; a layer may depend only on layers below it (presentation → business → persistence → domain).
Sources: Fowler, *Patterns of Enterprise Application Architecture* (2002), "Layering"; ArchUnit `layeredArchitecture()` (archunit.org user guide, "Layer Checks").

| Rule | Kind | How |
| --- | --- | --- |
| A lower layer never depends on a higher one (persistence → presentation, persistence → business, domain → anything above it) | dependency | one rule per forbidden direction: `from: {layers: [repository]}`, `to: {layers: [service, web]}` |
| Optional, strict layering: presentation does not skip business to reach persistence | dependency | `from: {layers: [web]}`, `to: {layers: [repository]}`; only when the repository states it or follows it nearly everywhere |
| Layer markers match placement (a class annotated as a repository lives in the persistence layer) | content or dependency | annotation selectors (`annotations: [Repository]`) |

## Modular monolith

One deployable split into modules (usually the first package below the root); a module is used by others only through its public surface; module dependencies are acyclic.
Sources: Spring Modulith reference, "Application Modules" and `ApplicationModules.verify()`; Simon Brown, "Modular Monoliths" (2018).

| Rule | Kind | How |
| --- | --- | --- |
| Other modules access only a module's public packages (for example api, dto, domain) | dependency | `relation: cross_module`, `allow: [{layers: [api, dto, domain]}]`, shared kernel modules in `allow: [{modules: [core]}]` |
| Modules do not depend on each other in both directions | cycle | `level: module` |
| A module's internal layers follow the layered rules | dependency | as in Layered, with `relation: same_module` when the rule is about one module |

## Hexagonal (ports and adapters)

The application core (domain + application services) depends only on ports (interfaces it owns); adapters (web, persistence, messaging) implement or call ports and never depend on each other.
Sources: Alistair Cockburn, "Hexagonal Architecture" (2005); ArchUnit `onionArchitecture()` (domain models, domain services, application services, adapters).

| Rule | Kind | How |
| --- | --- | --- |
| Core does not depend on adapters | dependency | `from: {layers: [domain, application]}`, `to: {layers: [adapter, web, persistence]}` |
| Adapters do not depend on other adapters | dependency | one rule per adapter pair |

## Onion / Clean architecture

Dependencies point inwards: domain model ← domain services ← application services ← infrastructure and UI; the domain model depends on nothing, including frameworks.
Sources: Jeffrey Palermo, "The Onion Architecture" (2008); Robert C. Martin, *Clean Architecture* (2017), "The Dependency Rule".

| Rule | Kind | How |
| --- | --- | --- |
| Every dependency from an inner ring to an outer ring is a violation | dependency | one rule per ring: `from: {layers: [domain]}`, `to: {layers: [service, web, repository]}` |
| The domain model does not use framework services | content | `forbid` framework imports in domain files |

## Feature folders (front end)

The client is organised by feature folders; a feature does not import another feature's internal files; shared code lives in shared/core.
Sources: Angular style guide (angular.dev/style-guide, "Organize your project by feature areas"); Nx module boundaries and eslint-plugin-boundaries.

| Rule | Kind | How |
| --- | --- | --- |
| A feature imports another feature only through its public entry points | dependency | `relation: cross_module` over the client part, `allow` the shared modules and public files |
| Feature folders do not depend on each other in both directions | cycle | `level: module` |

## MVC (web layer)

Controllers handle HTTP and delegate; business rules live in services; views and DTOs carry no business logic.
Sources: Fowler, *PoEAA*, "Model View Controller" and "Service Layer"; Spring Framework reference, "Web MVC".

| Rule | Kind | How |
| --- | --- | --- |
| Controllers do not contain business logic or transactions | manual (or content for markers such as `@Transactional`) | reviewers read controllers; `content` with `forbid: '^\s*@Transactional'` when the repository states it |
| Controllers do not call other controllers | dependency | `from: {annotations: [RestController]}`, `to: {annotations: [RestController]}` |

## Every style

| Rule | Kind | How | Source |
| --- | --- | --- | --- |
| No mutual dependency between packages | cycle | `level: package` | ArchUnit `slices().matching(...).should().beFreeOfCycles()` |
| No mutual dependency between modules | cycle | `level: module` | Spring Modulith `verify()` |
| Responsibilities sit in the right place (no business logic in controllers, no persistence in the domain, no god classes) | manual | reviewers judge while reading the code | Fowler, Martin |

Not yet in the rubric: microservices, event-driven, CQRS, pipes and filters, microkernel (plugin). A repository that clearly follows one of them is described with the closest style and `inferred` rules.
