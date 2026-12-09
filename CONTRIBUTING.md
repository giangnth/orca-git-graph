# Contributing to Worktree Graph

Worktree Graph is a small TypeScript plugin. Contributions are welcome, and the checks on this page keep changes safe to load into Orca.

## Set up the development environment

Prerequisites:

- Orca 1.4.248 or later, with the `orca` CLI on your PATH. Check with `orca --version`.
- Node.js 22.18 or later.
- `git` on your PATH.

To set up the repository, follow these steps:

1. Clone the repository and open its folder:

   ```sh
   git clone https://github.com/giangnth/orca-git-graph.git
   cd orca-git-graph
   ```

2. Install the development dependencies:

   ```sh
   npm install
   ```

3. Generate the Orca type definitions:

   ```sh
   orca plugin types .
   ```

   The command writes `.orca/types/`. Do not edit that folder. Run the command again after an Orca upgrade.

There is no build step. Orca strips the TypeScript types when it loads a `.ts` file, and `tsc` only checks. Use `npm run typecheck`, not `npx tsc`: `.npmrc` sets `bin-links=false`, so `npm install` creates no `node_modules/.bin`, and `npx tsc` downloads an unrelated package named `tsc`.

To load the plugin into your own Orca installation, follow [Install as a development plugin](README.md#install-as-a-development-plugin). Do not run `orca plugin dev load`, `orca plugin dev watch`, `orca plugin open`, or `--approve` on a machine you do not own or without the owner's permission. Approval grants the plugin your user account's access.

## Run the gates

Run the six gates from the repository root, in this order. Each must exit 0.

```sh
orca plugin types .
npm run typecheck
orca plugin validate . --json
orca plugin test . --json
node scripts/check-manifest.mjs
npm run e2e
```

- `orca plugin types .` regenerates the Orca type definitions.
- `npm run typecheck` checks `src`, `editor`, `test`, and `scripts`, tests included.
- `orca plugin validate . --json` validates `orca-plugin.json`.
- `orca plugin test . --json` runs the unit tests with `node:test`.
- `node scripts/check-manifest.mjs` checks what Orca shows for the plugin: its commands, keybinding, status bar item, new file entry, capabilities, and sentinel file.
- `npm run e2e` runs the real worker on a temporary git repository, with no Orca process.

GitHub Actions runs only the `npm run e2e` gate. The Orca CLI and the generated `.orca/types` are not available on the runners, so run the other five gates on your machine before you open a pull request.

## Write tests

- Use `node:test` through `orca/testing`. Do not add a test runner or a test framework dependency. A different runner changes how `orca plugin test` executes the suite.
- Build every fixture from `test/helpers/temp-repo.ts`. It creates a real git repository under `os.tmpdir()`, with real commits and worktrees.
- Never point a test or a probe at a real repository or an Orca worktree.
- Write the failing test first, and keep its failure output.
- A test must fail when the behavior it covers changes. A test that cannot fail is not a test.

## Commit format

Write every commit subject as `<type>: <description>`, with one of these types:

| Type | Use for |
|---|---|
| `feat` | A user-visible feature |
| `fix` | A bug fix |
| `refactor` | A code change with no behavior change |
| `docs` | Documentation |
| `test` | Tests only |
| `chore` | Tooling, dependencies, or repository maintenance |
| `perf` | A performance change |
| `ci` | Continuous integration |

Examples:

```text
feat: open the diff pane from a commit file
fix: keep split columns aligned on a long line
docs: record the refresh decision in ADR-0003
```

Keep one intent per commit. A bug fix does not carry a refactor, and a documentation change does not rewrite a section.

## Decisions and terms

- Record a decision in `docs/adr/` before the change that makes it. Use the MADR format of the existing records, keep the files append-only, and state the alternatives and their consequences.
- Record a term in `GLOSSARY.md` with one definition and an "Avoid" list for words that mean something else in Orca.
- Name new files in `kebab-case`. GitHub-standard files (`README.md`, `LICENSE`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `.github/`) keep their conventional names.
- Link an ADR or a glossary term from the code and documentation it governs.

## Pull request flow

1. Open an issue before you change behavior, so the approach can be agreed first.
2. Create a branch from `main`.
3. Make one-intent commits in the format above.
4. Run all six gates locally and keep the output.
5. Open a pull request that states what changed, why, which issue or ADR it follows, and which checks passed.
6. Keep the diff focused. Report unrelated fixes as a separate pull request instead of including them.
7. Address review comments with new commits. Do not force-push over a review that is in progress.

## What nothing checks

The commit format, the `kebab-case` file names, the rule against `--approve`, and the ADR and glossary conventions hold by reading alone. GitHub Actions runs only the `npm run e2e` gate. The other five gates run on a development machine.
