# Contributing

Issues and pull requests are welcome. This file records how changes already land here.

## Change workflow

Changes are spec-driven via [OpenSpec](https://github.com/Fission-AI/OpenSpec). Proposals, designs, tasks and spec deltas live under `openspec/changes/<slug>/`; synced specs under `openspec/specs/`.

- One branch per change, named after the change slug (e.g. `feat/<slug>`).
- Propose, implement, then `openspec archive`: specs synced into `openspec/specs/` and the change moved to `openspec/changes/archive/`. If the archive directory is stamped with the wrong date, rename it to the real one.
- The `openspec/` tree belongs in the PR.
- A user-visible change adds its entry under `## [Unreleased]` in `CHANGELOG.md` in the same PR, while the detail is fresh. The release only moves entries under a version heading.
- Changes with no behaviour or spec impact (pure docs, CI) may skip the proposal.

## Merging

Squash-merge only. `main` gets one commit per change, built from the PR title and body. Branch commits are discarded on merge, so commit as often as you like on your branch and don't tidy its history.

`chore(release): <version>` bumps stay standalone commits, so version boundaries remain legible in `git log`.

## Pull request titles

The title becomes the commit subject on `main`. Use [Conventional Commits](https://www.conventionalcommits.org/):

- `type(scope): summary`: lowercase, imperative, no full stop, 72 characters or fewer.
- The scope is the spec capability the change touches (`session-liveness`, `session-kill`, `reattach-on-restart`), or omitted when none fits.
- `!` after the type or scope marks a breaking change.
- Types: `feat`, `fix`, `docs`, `ci`, `chore`, `refactor`, `perf`.

## Pull request bodies

The body becomes the commit message on `main`, so write it for a future reader of `git log`.

- Lead with the problem and what changed. No "This PR" opener, no Summary heading.
- Short prose paragraphs, wrapped at about 78 columns. Explain why, and name trade-offs and rejected alternatives where they aren't obvious.
- Say what you verified (which acceptance checks, on which VS Code version) and what you didn't.
- End with an `openspec: <slug>` footer when the change has a proposal.
- AI-assisted PRs keep their `Co-Authored-By:` trailer in the body, because the squash drops branch commit messages. No session URLs (`Claude-Session:` or similar).
- Questions for the reviewer and extra context (detailed verification, design working, review back-and-forth) go in a follow-up PR comment, not the body. Opening the PR is the ask.

## Build and verify

```sh
npm run compile              # tsc -> out/
xvfb-run -a npm test         # integration suite (Linux; needs dtach and xvfb)
npm run test:container       # the same suite in Docker, no host packages
npx @vscode/vsce package     # -> dtach-sessions-<version>.vsix
openspec validate --all
```

`npm test` runs the automated acceptance checks in real VS Code against a throwaway `HOME`; CI runs it on every pull request against VS Code 1.90.0 and stable. Then run the manual checks in [README.md § Verifying a build](README.md#verifying-a-build) against a packaged build on a Remote-SSH host. When a change adds behaviour, add a test under `src/test/suite/`, or a manual check if a test can't see it.

## Shared contracts

The Claude hook forwarder (`scripts/claude-status-hook.py`) shares no code with the extension: it writes `status/<hash>.json` and `src/provider.ts` reads it. A change to the status file format or state rules must land on both sides in the same PR.

The same goes for `status/ask-markers.json` (`{"markers": [...]}`): the extension writes it from `dtachSessions.claudeAskMarkers`, and the forwarder reads it on Stop. A change to its name, shape or matching rules lands on both sides in one PR.

`cwd/<hash>.json` (`{"cwd": "/abs/path", "ts": <epoch ms>}`) is written by both: the forwarder records the session shell's folder on each hook event, and the extension records it on create, on each cwd lookup and in its activate sweep. The extension reads it to restart a dead session in that folder. A change to its location or shape lands on both sides in one PR.

## Releases

1. Move the `Unreleased` entries in `CHANGELOG.md` into a section for the version ([Keep a Changelog](https://keepachangelog.com/en/1.1.0/)).
2. Bump `package.json` and commit as `chore(release): <version>`.
3. Push the commit and wait for the `Test` run on `main` to pass. The release workflow runs no tests, and a published version number can't be reused.
4. Push a `v<version>` tag. `.github/workflows/release.yml` packages the extension, publishes it to the Marketplace and creates the GitHub Release from the CHANGELOG section. The Marketplace can keep listing the old version for several minutes after the publish job passes.

## Secrets and private detail

Never commit secrets. The repo is public: keep private paths, hostnames, internal tracker IDs and organisation or client names out of code, specs, commits and PRs.
