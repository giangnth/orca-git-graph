# Security Policy

## Supported versions

Worktree Graph is at 0.1.x. Security fixes land on the latest 0.1.x commit. Older commits and forks receive no fixes.

| Version | Supported |
|---|---|
| 0.1.x | Yes |
| earlier | No |

The plugin installs from a git checkout, not from a package registry. To update, pull the latest `main`.

## Report a vulnerability

Do not open a public issue. A public report tells everyone about the problem before a fix exists.

Report privately through GitHub's security advisory form:

https://github.com/giangnth/orca-git-graph/security/advisories/new

If the form is unavailable, open an issue that asks the maintainer for a private channel, and do not describe the vulnerability in it.

## What to include

- The affected version or commit.
- The Orca version from `orca --version`.
- Your operating system.
- The steps that reproduce the problem.
- The impact: what an attacker gains, or which data is exposed.
- Logs or a proof of concept, with tokens, paths, and private data removed.

## What to expect

The project has one maintainer. The maintainer acknowledges the report as soon as possible, says whether it is accepted, and agrees with you on a disclosure date. Accepted reports are fixed on `main` and described in the GitHub security advisory, which credits you unless you ask otherwise.

## Scope

The plugin's trusted worker runs `git` with your user account's access. Reports about command execution, path handling, the `.orca-graph` file, or the `.git/info/exclude` write are in scope. Vulnerabilities in Orca itself go to the Orca project.
