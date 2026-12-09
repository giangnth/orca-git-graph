## Summary

<!-- What changes, and why. -->

## Related issue or ADR

<!-- Link the issue or the ADR this change follows. Write "none" when there is none. -->

## Type of change

- [ ] Bug fix
- [ ] Feature
- [ ] Refactor
- [ ] Documentation
- [ ] Tests
- [ ] Tooling or CI

## Checks

Run the six gates from the repository root, in order, on a machine with Orca. Keep the output. GitHub Actions runs only `npm ci` and `npm run e2e`: the runners have no Orca CLI and no `.orca/types`, so the other five gates are yours to run.

- [ ] `orca plugin types .`
- [ ] `npm run typecheck`
- [ ] `orca plugin validate . --json`
- [ ] `orca plugin test . --json`
- [ ] `node scripts/check-manifest.mjs`
- [ ] `npm run e2e`

## Test rules

- [ ] Every new test builds its fixture from `test/helpers/temp-repo.ts`, under `os.tmpdir()`.
- [ ] No test or probe runs against a real repository or an Orca worktree.
- [ ] The failing test came first, and its failure output is kept.

## Safety and style

- [ ] The change does not run `orca plugin dev load`, `orca plugin dev watch`, `orca plugin open`, or `--approve` without the owner's permission.
- [ ] Commits use `<type>: <description>` with one intent each.
- [ ] Unrelated fixes are in a separate pull request.
