# Reference repository candidates

The [CHECK24 challenge](../project/check24-challenge.md) asks us to analyze Artemis plus two repositories of our choice.
Each must be 2+ years old and have 300k+ lines of code, not counting assets.
This note proposes two free and open-source (FOSS) candidates.
It is a recommendation, not a decision: once the team agrees on the choice, record it as an ADR.

## Recommendation

| Repository | License | Created | Code LOC | Main languages (LOC) | Commits since 2025-03-01 |
| --- | --- | --- | --- | --- | --- |
| [keycloak/keycloak](https://github.com/keycloak/keycloak) | Apache-2.0 | 2013-07-02 | ~1.03M | Java 884k, TypeScript 116k | ~5,400 |
| [zulip/zulip](https://github.com/zulip/zulip) | Apache-2.0 | 2015-09-25 | ~615k | Python 335k, TypeScript 122k, JavaScript 76k | ~9,000 |
| [ls1intum/Artemis](https://github.com/ls1intum/Artemis) (shared, for comparison) | MIT | | ~1.50M | Java 697k, TypeScript 629k | |

Why these two:

- **Keycloak** (identity and access management) has a Java backend like Artemis, plus a TypeScript admin UI. Most of a Java parser and dependency model built for Artemis can be reused on it.
- **Zulip** (team chat) has a Python (Django) backend and a TypeScript frontend. It checks that our pipeline works on a second language family, and at about 615k LOC it is the quickest of the three to iterate on.
- Both are clearly FOSS (Apache-2.0), much older than 2 years, far above 300k LOC, and very active before and after March 2025, which the bonus before/after comparison needs.

## Alternatives considered

| Repository | Code LOC | Why not chosen |
| --- | --- | --- |
| [thingsboard/thingsboard](https://github.com/thingsboard/thingsboard) | ~1.18M (Java, TypeScript) | Same stack as Artemis, but its `LICENSE` is now the Business Source License, so it is not FOSS |
| [opf/openproject](https://github.com/opf/openproject) | ~1.16M (Ruby 865k, TypeScript 200k) | Good fallback (GPL-3.0); Ruby's dynamic typing makes the dependency graph harder to extract |
| [discourse/discourse](https://github.com/discourse/discourse) | ~2.33M (Ruby, JavaScript) | GPL-2.0, but very large and also Ruby |
| [go-gitea/gitea](https://github.com/go-gitea/gitea) | ~435k (Go 395k) | MIT; a valid option, but a third backend language would add another parser |
| [mattermost/mattermost](https://github.com/mattermost/mattermost), [n8n-io/n8n](https://github.com/n8n-io/n8n) | Not measured | Not clearly FOSS: Mattermost mixes AGPL with source-available enterprise code; n8n uses the Sustainable Use License |

## Method

- Measured on 2026-11-27 with `cloc` on shallow clones of each default branch.
- Excluded directories: `node_modules`, `vendor`, `third_party`, `dist`, `build`, `.git`.
- Excluded data, markup and asset languages: JSON, XML, YAML, SVG, Markdown, Text, CSV, reStructuredText, AsciiDoc, Properties, INI, TOML, diff, PO File, XSD, XSLT, SQL Data, Jupyter Notebook, Mustache.
- "Code LOC" is cloc's code-line total (blank lines and comments excluded) and still includes test code, HTML and CSS. Production code alone is smaller, but every candidate stays well above 300k.
- License, creation date and commit counts come from the GitHub API and each repository's license file.

Keycloak and Zulip were first added as shallow submodules. On 2026-11-28 the team chose [webpack/webpack](https://github.com/webpack/webpack) and [godotengine/godot](https://github.com/godotengine/godot) instead, and the submodules were replaced by local clones listed in [REFERENCE.md](../../REFERENCE.md); this note does not measure webpack or Godot.
