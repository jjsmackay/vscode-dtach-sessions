# Proposal

## Why

Every PR is verified by hand: someone clicks through the README's "Verifying a
build" checks on a Remote-SSH host. That is slow, gets skipped under time
pressure, and an agent working on the repo cannot do it at all. Most checks are
command-in, host-state-out (a socket appears, a process dies, a row's
description changes), so a machine can run them.

## What Changes

- Add an integration suite that launches real VS Code under a virtual display
  (`@vscode/test-electron` + mocha, `xvfb-run` on Linux), loads the extension
  from `out/`, drives its commands with `vscode.commands.executeCommand`, and
  asserts on two layers: the tree rows from `DtachTreeProvider.getChildren()`
  and real host state (dtach processes, sockets, `/proc/net/unix`, status
  files).
- Stub user prompts (`showInputBox`, `showWarningMessage`, the folder
  QuickPick) so tests answer them without a human.
- Run every test against a throwaway `HOME`, so the default socket directory,
  `~/.claude/settings.json` and the hook copy are never the real ones.
- `activate()` returns a small exports object (the tree provider) so tests can
  read rows from the same instance the view uses. No user-visible change.
- `npm test` runs the suite locally; a new GitHub Actions workflow runs it on
  pull requests and pushes to `main`, against the engine floor (1.90.0) and
  current stable.
- The README checks split into "automated" (covered by `npm test`) and a short
  manual list for what a test cannot see: icon colours, row dimming, native
  terminal selection, reload/restart reattach.
- If `fork-session` lands first, this change also covers its checks 12-15 with
  a fake `claude` on `PATH` and fabricated status files.

## Capabilities

### New Capabilities
None. The suite is tooling; no extension behaviour changes, so the change sets
`skip_specs: true`.

### Modified Capabilities
None.

## Impact

- New: `src/test/**` (runner, suite, helpers), `.github/workflows/test.yml`.
- `src/extension.ts`: `activate()` returns `{ provider }`.
- `package.json`: `test` script; dev dependencies `@vscode/test-electron`,
  `mocha`, `sinon` and their types.
- `.vscodeignore`: exclude `out/test/**` from the `.vsix`.
- `README.md`, `CONTRIBUTING.md`, `AGENTS.md`: "no test suite" becomes
  "run `npm test`, then the manual checks".
- Host requirement for local runs: `xvfb` and Electron's runtime libraries
  (the dev host has neither today), plus `dtach`, `python3` and `lsof`, which
  it already has.
