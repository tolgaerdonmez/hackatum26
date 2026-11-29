# Reference repositories

These are the repositories we analyze for the [CHECK24 challenge](hackathon/project/check24-challenge.md).
They are not part of this repository: each developer keeps local clones, and the git-ignored `.references` file says where they are.

| Name | Repository | Branch | Main languages |
| --- | --- | --- | --- |
| `artemis` | <https://github.com/ls1intum/Artemis.git> | `develop` | Java, TypeScript |
| `webpack` | <https://github.com/webpack/webpack.git> | `main` | JavaScript |
| `godot` | <https://github.com/godotengine/godot.git> | `master` | C++ |

Artemis is required by the challenge; webpack and Godot are our two repositories of choice (2026-11-28).

## One shared set of clones for all worktrees

Every checkout of this repository on a machine, the main one and all its `git worktree`s, uses the same reference clones.
Keep the clones **outside** this repository, for example in `../hackatum26-references/` next to the main checkout.
Tools that mirror nested Git repositories into each new worktree (T3 Code does) would otherwise give every worktree its own multi-gigabyte copy.

The *main checkout* is the one that holds the shared `.git` directory. From any worktree, its path is:

```sh
dirname "$(git rev-parse --path-format=absolute --git-common-dir)"
```

## The `.references` file

`.references` sits in the root of the main checkout and is git-ignored, because the paths are different on every machine.
Worktrees have no `.references` of their own: always read the main checkout's file.
It lists one local checkout directory per line, either absolute or relative to the main checkout's root (never relative to a worktree).
Blank lines and lines starting with `#` are ignored.

```text
# local checkouts of the reference repositories
../hackatum26-references/artemis
../hackatum26-references/webpack
/data/src/godot
```

A line belongs to the project whose `origin` remote (`git -C <path> remote get-url origin`) matches the repository URL in the table above.
To print the path of one project (here Artemis) from any checkout:

```sh
main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
grep -v '^#' "$main/.references" | while read -r p; do
  [ -n "$p" ] || continue; case $p in /*) ;; *) p=$main/$p ;; esac
  if [ "$(git -C "$p" remote get-url origin 2>/dev/null)" = https://github.com/ls1intum/Artemis.git ]; then echo "$p"; fi
done
```

## Setting up the references (for agents)

Before work that reads or analyzes a reference repository:

1. Find the main checkout (see above) and read its `.references`. If it does not exist, create it there, never in a worktree.
2. For each project in the table, find its line and check that the directory exists and its `origin` matches the URL.
3. If a project is missing, or its path does not exist, set it up: clone it into `../hackatum26-references/<name>` next to the main checkout and add that path to `.references`.
   Use a shallow clone unless the work needs history:

   ```sh
   cd "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
   git clone --depth 1 --branch <branch> <repository> ../hackatum26-references/<name>
   ```

   Commit history analysis (for example the history window in [`apps/depgraph`](apps/depgraph/README.md)) needs `--shallow-since=<date>` or a full clone instead.
   Ask the user first if they keep the checkout somewhere else; then record that path instead.
4. Never clone a reference repository inside this repository or a worktree, and never commit a reference checkout or `.references`.

Tools in `apps/` take the checkout path as an argument; pass the path from `.references`.
Tests that need a reference checkout find it through the main checkout's `.references` and skip when it is missing.
When you add or remove a reference project, update the table above.
