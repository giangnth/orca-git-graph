# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Right-click a changed file of a WIP row to discard its changes, after a confirm that names the file and what is lost; right-click a commit row to push up to that commit, with the reason shown when it cannot.
- Copy a commit's full SHA from its row's context menu, with a short confirmation and a persistent error pill when the clipboard refuses.
- Search in the diff view, with a match count and previous/next navigation, and a double-click on a word marks every occurrence while the clicked one stays brighter.

### Changed

- In split view, a search match on an unchanged context line is counted once and marked on both sides.
- The diff pane's scrollbars are wider and higher-contrast, so they stay visible.

### Removed

- The **New tab** entry in the tab bar + menu, which created untitled `.orca-graph` files. Open the graph from the command palette or the status bar.

## [0.1.2] - 2026-12-09

### Added

- A Worktree Graph entry in the tab bar + menu that opens the Graph tab in the active workspace.

## [0.1.1] - 2026-12-09

### Added

- A Worktree Graph status bar button that opens the Graph tab in the focused worktree.
- A plugin icon, used in the plugin list and on the Graph tab.

## [0.1.0] - 2026-12-09

### Added

- A Worktree Graph tab in Orca, opened with `Mod+Alt+G` or the command palette, with one tab per worktree.
- A commit graph that draws lanes and puts a label on the commit each worktree's HEAD points to.
- A WIP row for each worktree with uncommitted changes, with the changed files listed in the detail pane.
- Worktree labels with Orca workspace status, agent status, and parent and child worktree relations when Orca provides them.
- A Ref list for worktrees, local branches, remote branches, tags, and stashes, with a name filter, where clicking a ref shows its tip on the graph.
- A commit detail pane with the message, author, date, SHA, parents, and changed files.
- A diff pane with split and inline layouts, whole-file and changes-only scope, line numbers on both sides, changed-line and changed-word marks, previous and next change navigation, and an **Open in Orca** action.
- A 10-second refresh driven by a git-state fingerprint, paused while the tab is hidden, with a manual **Refresh** button.
- English and Vietnamese interface text.
- A `.orca-graph` sentinel file, excluded through one line in `.git/info/exclude`.
- An end-to-end check that runs the real worker against a temporary git repository.
