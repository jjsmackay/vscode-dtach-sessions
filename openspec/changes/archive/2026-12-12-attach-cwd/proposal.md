# Proposal

## Why

Every attach terminal opens in VS Code's default working directory, not the
session's. The three `dtach -a` launches (`attach`, `reattachOnStartup`, and
`rename` with `reflectProcessTitle` off) pass no `cwd` to
`showOrCreateTerminal`, so the client process starts wherever VS Code puts a new
terminal (`~/projects` on Jono's host). VS Code labels a terminal tab from its
process's cwd (naive cwd detection reads `/proc/<pid>/cwd` on Linux and macOS),
so every attached session's tab reads `<name>  projects`. It is most visible on
startup, when every reattached tab shows the same folder at once.

The session's real folder is its master shell's cwd, which `sessionCwd` already
resolves for `restart` and New Session Here.

## What Changes

- A fresh attach client starts in the session shell's current working
  directory, resolved with `sessionCwd`, on all three `-a` launch paths.
- The cwd is resolved only when a new terminal is about to be created, never
  when an open terminal is reused.
- An unresolvable cwd falls back to today's behaviour (VS Code's default), and
  never fails the attach.
- An integration test asserts the attach client's cwd.

## Non-goals

- Restart-in-place of a dead session keeps opening at the default directory:
  its shell is gone, so there is nothing to read. The existing scenario stands.
- No change to tab titles, `reflectProcessTitle`, or terminal naming.
- No rewrite of `sessionCwd` (its lsof/pgrep mechanics stay as they are).

## Impact

- `src/extension.ts`: attach, reattach and rename launch paths.
- `src/test/suite/`: one new test (plus a fallback case).
- `openspec/specs/session-attach/spec.md`: one added requirement.
