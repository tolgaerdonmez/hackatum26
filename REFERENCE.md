# Reference repositories

These are the repositories we analyze for the [CHECK24 challenge](docs/project/check24-challenge.md).
They are not part of this repository: each developer keeps local clones, and the git-ignored `.references` file says where they are.

| Name | Repository | Branch | Main languages |
| --- | --- | --- | --- |
| `artemis` | <https://github.com/ls1intum/Artemis.git> | `develop` | Java, TypeScript |
| `webpack` | <https://github.com/webpack/webpack.git> | `main` | JavaScript |
| `godot` | <https://github.com/godotengine/godot.git> | `master` | C++ |

Artemis is required by the challenge; webpack and Godot are our two repositories of choice (2026-11-28).

## The `.references` file

`.references` sits in the repository root and is git-ignored, because the paths are different on every machine.
It lists one local checkout directory per line, either absolute or relative to the repository root.
Blank lines and lines starting with `#` are ignored.

```text
# local checkouts of the reference repositories
references/artemis
references/webpack
/data/src/godot
```

A line belongs to the project whose `origin` remote (`git -C <path> remote get-url origin`) matches the repository URL in the table above.

## Setting up the references (for agents)

Before work that reads or analyzes a reference repository:

1. Read `.references`. If it does not exist, create it.
2. For each project in the table, find its line and check that the directory exists and its `origin` matches the URL.
3. If a project is missing, or its path does not exist, set it up: clone it into `references/<name>` (git-ignored) and add that path to `.references`.
   Use a shallow clone unless the work needs history:

   ```sh
   git clone --depth 1 --branch <branch> <repository> references/<name>
   ```

   Commit history analysis (for example the history window in [`apps/depgraph`](apps/depgraph/README.md)) needs `--shallow-since=<date>` or a full clone instead.
   Ask the user first if they keep the checkout somewhere else; then record that path instead.
4. Never commit a reference checkout or `.references`.

Tools and tests in `apps/` default to `references/<name>` paths, so the default location works without extra flags.
When you add or remove a reference project, update the table above.
