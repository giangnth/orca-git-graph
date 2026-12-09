# Worktree Graph

> updated: 2026-12-09 · repo at `d1fef4c` · ⚠️ not re-checked against source

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/giangnth/orca-git-graph/actions/workflows/ci.yml/badge.svg)](https://github.com/giangnth/orca-git-graph/actions/workflows/ci.yml)
![Orca 1.4.248+](https://img.shields.io/badge/Orca-1.4.248%2B-6E4AFF)
![Node 22.18+](https://img.shields.io/badge/Node-22.18%2B-339933)

Worktree Graph shows a repository's git worktrees on a commit graph, in an Orca editor tab.

![The Graph tab in Orca: the Ref list on the left, the commit graph with a worktree label in the middle, and the commit detail on the right.](docs/screenshots/graph-tab.png)

![The diff pane open over the graph, showing a file's changes side by side in split view with line numbers, the diff toolbar, and the commit detail on the right.](docs/screenshots/diff-pane.png)

## Status

Version 0.1.2. The Graph tab, the 10-second refresh, the hidden-tab pause, and the diff pane were checked in Orca 1.4.298. The plugin installs as a development plugin. It is not in the Orca catalog; the [0.1.2 release](https://github.com/giangnth/orca-git-graph/releases/tag/v0.1.2) is on GitHub.

## Features

- **Commit graph.** Commits drawn as lanes, newest first, with a label on the commit each worktree's HEAD points to and a WIP row for each worktree with uncommitted changes. A load stops at 3,000 commits.
- **Worktree labels.** A label carries Orca's workspace status (todo, in-progress, completed) and agent status when Orca provides them, plus parent and child worktree relations.
- **Ref list.** Worktrees, local branches, remote branches, tags, and stashes, with a name filter. Click a ref to show its tip on the graph.
- **Commit detail.** Message, author, date, SHA, parents, and changed files for the selected commit.
- **Diff pane.** Split or inline rows, whole file or changes only, line numbers on both sides, changed-line and changed-word marks, previous and next change, text search with previous/next navigation, double-click a word to mark every occurrence, and **Open in Orca**. Each split side scrolls in its own pane with a visible scrollbar. Close the pane to return to the graph at the same scroll position.
- **Automatic refresh.** Every 10 seconds the tab compares a git-state fingerprint. It reloads the graph when the fingerprint moves and updates the WIP rows when only the uncommitted files changed. The timer pauses while the tab is hidden. **Refresh** checks immediately.
- **Status bar button.** A **Worktree Graph** item in the status bar opens the Graph tab in the focused worktree.
- **English and Vietnamese UI.**

## Install as a development plugin

Prerequisites:

- Orca 1.4.248 or later, with the `orca` CLI on your PATH. Check with `orca --version`.
- Node.js 22.18 or later.
- `git` on your PATH.

Run these commands from this folder.

1. Install the tooling, generate the Orca type definitions, and run the two checks:

   ```sh
   npm install
   orca plugin types .
   npm run typecheck
   npm run e2e
   ```

   `orca plugin types .` writes the definitions that `tsconfig.json` extends, so run it before `npm run typecheck`. Use `npm run typecheck`, not `npx tsc`. `.npmrc` sets `bin-links=false`, so `npm install` creates no `node_modules/.bin`, and `npx tsc` downloads an unrelated package named `tsc`.

2. Load the folder into Orca:

   ```sh
   orca plugin dev load .
   ```

   The first load exits with code 3 and `approval_required`. It prints the approval fingerprint and the access the plugin requests:

   - `trusted-worker`: run its own code in a separate Node.js process with your user account's access.
   - `workspace:read`: read your projects and workspaces (names, branches, paths and agent status) and the terminals in them, and get notified when they change.
   - `workspace:write`: open and rename your workspaces, hide projects from the sidebar or show them again, focus their terminals, open their files in Orca, and run its built-in commands.
   - `notifications:show`: show desktop notifications labeled with the plugin name.

   The plugin uses the read grant for the worktree list and the focused worktree, the write grant only to open the `.orca-graph` tab, and the notification grant for the folder, remote-workspace, and missing-workspace notices and for the results of Discard changes and Push up to here.

3. Inspect what you approve:

   ```sh
   orca plugin inspect . --json
   ```

4. Approve the fingerprint from step 2:

   ```sh
   orca plugin dev load . --approve FINGERPRINT
   ```

   Replace `FINGERPRINT` with the value from step 2.

Orca reloads a development folder when its files change. If a change was missed, run `orca plugin dev reload .`. A change to capabilities, the execution level, or contributions needs a new approval.

## Use

1. Focus a worktree in Orca.
2. Press `Mod+Alt+G`, click **Worktree Graph** in the status bar, choose **Worktree Graph** from the tab bar + menu, or run **Worktree Graph: Open** from the command palette. A Graph tab opens in that worktree.
3. Click a commit to read its detail, or click a file to open the diff pane. Press Escape or **Close the diff** to return to the graph.
4. Press **Refresh** or wait for the next 10-second tick.
5. Close the tab to stop it. Open it again with the same key or command.

Orca keeps one Graph tab per worktree. The tab always shows the repository of the worktree that opened it.

## Uninstall

`orca plugin dev unload .` removes the plugin. It leaves two things behind:

- An empty `.orca-graph` file in every worktree where you opened the graph.
- One `.orca-graph` line in the repository's `.git/info/exclude`.

To remove them, run these commands in any worktree of the repository. The first command deletes `.orca-graph` in every worktree. The second deletes the exclude line.

```sh
git worktree list --porcelain | sed -n 's/^worktree //p' | while IFS= read -r wt; do rm -f "$wt/.orca-graph"; done
sed -i.bak '/^\.orca-graph$/d' "$(git rev-parse --path-format=absolute --git-path info/exclude)"
```

The second command leaves an `info/exclude.bak` copy. Delete it when you are done. If your repository tracks its own `.orca-graph`, the first command deletes that file too. Restore it with `git checkout -- .orca-graph`.

## Checks

Run the six gates from the repository root, in this order. Each must exit 0.

```sh
orca plugin types .
npm run typecheck
orca plugin validate . --json
orca plugin test . --json
node scripts/check-manifest.mjs
npm run e2e
```

`orca plugin types .` writes `.orca/types/`. Never edit that folder. `npm run typecheck` checks `src`, `editor`, `test`, and `scripts`. `npm run e2e` runs the real worker on a temporary git repository, with no Orca process.

GitHub Actions runs only the `npm run e2e` gate. The Orca CLI and the generated `.orca/types` are not available on the runners, so the other five gates run on a development machine.

## Architecture and decisions

The plugin has a trusted worker (`src/worker.ts`) that reads git in `src/git.ts`, and a custom editor (`editor/main.ts`) that draws the Graph tab. The worker writes git only in `src/git-write.ts`, through the person's Discard changes and Push up to here actions. Its only other writes are the empty `.orca-graph` file and one `.orca-graph` line in `.git/info/exclude`.

- [ADR-0001: Open the Graph tab through a file](docs/adr/0001-ui-graph-tab-qua-file-moi.md)
- [ADR-0002: Read a unified patch for the diff pane](docs/adr/0002-ui-diff-pane.md)
- [ADR-0003: Refresh with a 10-second poll and a git-state fingerprint](docs/adr/0003-arch-refresh-polling-fingerprint.md)
- [ADR-0005: Git writes only through the person's explicit actions](docs/adr/0005-arch-ghi-git-qua-hanh-dong-tuong-minh.md)
- [GLOSSARY.md](GLOSSARY.md)

## Contributing

Development setup, the gate commands, test rules, and the commit format are in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. Copyright (c) 2026 giangnth. See [LICENSE](LICENSE).
