# Worktree graph

An Orca plugin that shows a repository's git worktrees on a commit graph, in the style of a desktop
git client, with Orca's own knowledge of each worktree layered on top.

## Git view

**Worktree**:
A git working tree attached to a repository, with its own checked-out HEAD. The central object of
this plugin.
_Avoid_: checkout, clone

**Commit graph**:
The view of a repository's commits drawn as lanes, one lane per line of history, newest at the top.
_Avoid_: log, history, tree

**Worktree label**:
The marker on the commit a worktree's HEAD points to, inside the commit graph. Several worktrees can
share one commit, so one commit can carry several worktree labels.
_Avoid_: tag, branch label

**WIP row**:
A row at the top of a worktree's lane that stands for that worktree's uncommitted changes. Only a
worktree with uncommitted changes has one.
_Avoid_: working copy node, pending changes

**Git-state fingerprint**:
A 64-character sha256 of the refs, the stash reflog and the fields `git worktree list --porcelain`
prints. It changes on a commit, checkout, fetch, stash or worktree change and stays the same when
only uncommitted files change, so the Graph tab reloads the graph only when it moves.
_Avoid_: refresh hash, digest (Orca's approval fingerprint is a different thing)

**Ref list**:
The pane beside the commit graph that lists worktrees, local branches, remote branches, tags and
stashes.
_Avoid_: left panel, sidebar (Orca's sidebar is a different thing)

**Commit detail**:
The pane that shows one commit: message, author, date, parents and changed files. It is what
`git show` prints for that commit, without the diff of a file.
_Avoid_: git show (as the name of the pane), commit panel

**Diff pane**:
The pane that takes the place of the Ref list and the commit graph when a file is clicked. It shows
that file's changes as split or inline rows with line numbers on both sides, and closes back to the
graph at the same scroll position.
_Avoid_: file detail, diff view, preview

**Graph tab**:
An editor tab in Orca that shows the commit graph, the ref list and the commit detail. It belongs to
one worktree and always shows that worktree's repository.
_Avoid_: graph panel, graph view

**Context menu**:
The menu the Graph tab draws in its own page when a file of a WIP row or a commit row is
right-clicked. It holds the git write actions of ADR-0005. Orca gives plugins no native menu, so it is
not Orca's menu.
_Avoid_: right-click menu, popup, popover (the hover card of a worktree label is a different thing)

**Discard changes**:
The context-menu action that returns one file of a WIP row to HEAD, losing both its staged and
unstaged changes. A file new since HEAD, staged or untracked, is deleted from disk. It runs only after
a confirm, and only if the file still has the status the WIP row showed.
_Avoid_: revert (that is `git revert`, a new commit), reset, undo, clean

**Push up to here**:
The context-menu action on a commit that pushes that commit and its ancestors to the upstream of the
branch checked out in the worktree the Graph tab belongs to. Commits after it stay local. It never
forces and never fetches first.
_Avoid_: push branch, push commit (git pushes refs, not single commits), sync

## Orca concepts

**Workspace**:
A unit Orca tracks and shows in its sidebar: either a worktree or a plain folder. Only worktree
workspaces appear in the commit graph.
_Avoid_: project (that is Orca's word for a repository or folder)

**Active workspace**:
The workspace focused in Orca's window. Its repository is the one the plugin shows by default.
_Avoid_: current workspace, open workspace

**Workspace status**:
The progress mark a person sets on a workspace in Orca: `todo`, `in-progress` or `completed`.
_Avoid_: status (alone), state

**Agent status**:
What the agents running in a workspace are doing: `working`, `permission`, `done`, `active` or
`inactive`.
_Avoid_: status (alone), workspace status

**Parent worktree**:
The worktree another worktree was created from, as Orca records it. The created one is its
**child worktree**.
_Avoid_: base worktree, source worktree
