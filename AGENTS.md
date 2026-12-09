# Agent instructions

## Stack

- An Orca plugin, manifest `orca-plugin.json` (format 2), for Orca 1.4.248 or later. The plugin has
  a trusted worker (`src/worker.ts`) and one custom editor (`editor/main.ts`, the Graph tab).
- TypeScript with no build step. Orca transpiles `.ts` files when it loads them, and does not check
  types. `tsc` only checks.
- The worker runs the machine's `git` through `node:child_process` (`execFile` with a timeout). It
  reads git in `src/git.ts` and writes only in `src/git-write.ts`, through the two actions the person
  picks: Discard changes and Push up to here (ADR-0005). It also appends one `.orca-graph` line to
  `.git/info/exclude`.
- The editor runs in an Orca frame. It never gets a file path. It reaches the worker with
  `orca.plugin.request` and finds its worktree with `orca.host.call('workspace.readContext')`.
- Plugin types are generated into `.orca/types/` by `orca plugin types .`. Never edit `.orca/`.
- Install with `npm install`. `.npmrc` sets `bin-links=false`: `orca plugin inspect` refuses
  symlinks in the plugin folder, and `node_modules/.bin` holds symlinks. Because `.bin` is missing,
  never run `npx tsc`: npm installs an unrelated package named `tsc`. Use `npm run typecheck`.
- `orca plugin test` runs on `node:test` through `orca/testing`. Add no test runner dependency: a
  vitest dependency changes the runner.

## Gate commands

Run in this order on a machine with Orca. Each must exit 0.

```sh
orca plugin types .
npm run typecheck
orca plugin validate . --json
orca plugin test . --json
node scripts/check-manifest.mjs
npm run e2e
```

GitHub Actions (`.github/workflows/ci.yml`) runs `npm ci` and `npm run e2e` only. The runners have
no Orca CLI and no `.orca/types`, so `orca plugin types`, `npm run typecheck`, `orca plugin
validate`, `orca plugin test` and `scripts/check-manifest.mjs` run by hand before a pull request.

`npm run typecheck` is `node node_modules/typescript/bin/tsc -p .`. It covers `src`, `editor`,
`test` and `scripts`, tests included, and reads the generated `.orca/types`. `npm run e2e` needs
Node 22.18 or later: it imports the `.ts` sources with Node's type stripping.

## Conventions

- Tests build their fixtures from temporary git repositories made by `test/helpers/temp-repo.ts`
  under `os.tmpdir()`. Never run tests or probes against a real repository or an Orca worktree.
- Never pass `--approve`, and never run `orca plugin dev load`, `dev watch` or `plugin open`,
  without the owner. Approving grants the plugin access to the machine.
- Write the failing test first, and keep its output. A test that cannot fail when the logic changes
  is wrong.
- Commit messages are `<type>: <description>`, with types feat, fix, refactor, docs, test, chore,
  perf, ci. One intent per commit.
- Filenames are `kebab-case`. GitHub-standard files (`README.md`, `LICENSE`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `.github/`) keep their conventional names.
- Decisions go into `docs/adr/`. Terms go into `GLOSSARY.md`.

## Documentation

| Name | Species | Lifecycle |
|---|---|---|
| `GLOSSARY.md` | knowledge tree | accumulates |
| `docs/adr/` | knowledge tree | append-only decision records, written in MADR format with the owner's `madr-template-engine` skill |
| `README.md` | knowledge tree | accumulates |
| `CONTRIBUTING.md` | knowledge tree | accumulates |
| `CHANGELOG.md` | knowledge tree | append-only ledger, one entry per release |
| `CODE_OF_CONDUCT.md` | knowledge tree | accumulates |
| `SECURITY.md` | knowledge tree | accumulates |
| `.github/` | knowledge tree | issue and pull request templates |

There is no work-tracking tree and no agent output tree in this repository.

## What nothing checks

- The commit format, the filename style and the rule against `--approve` hold by reading alone.
- GitHub Actions runs `npm ci` and `npm run e2e`. The other five gates run by hand on a machine
  with Orca.
