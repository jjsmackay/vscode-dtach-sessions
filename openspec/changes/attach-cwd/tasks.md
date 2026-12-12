# Tasks

## 1. Implementation

- [x] 1.1 Route the three `dtach -a` launches (`attach` live branch, `reattachOnStartup`, `rename` relaunch with `reflectProcessTitle` off) through one fresh-attach helper that resolves the cwd with `sessionCwd` only on the create-fresh branch of `showOrCreateTerminal` and passes `undefined` when it does not resolve; verify `npm run compile` passes
- [x] 1.2 Confirm reuse of an open terminal runs no cwd lookup (no `sessionCwd` call on the reuse branch); verify by reading the final code path and by test 2.3

## 2. Tests

- [x] 2.1 Integration test: create a session, `sendText` a `cd` into a fresh temp folder under the test `HOME`, wait until the master's shell child reports that cwd in `/proc/<pid>/cwd`, detach, attach, and assert `/proc/<terminal pid>/cwd` of the attach client equals the temp folder; verify it passes under `xvfb-run -a npm test`
- [x] 2.2 Fallback test: create a session, detach, SIGKILL the master's shell child but leave the master bound (or otherwise make `sessionCwd` return undefined while the session stays alive), attach, and assert a `dtach -a` client terminal opens without error; if no reliable way exists to keep the master alive without a shell, cover the fallback by a unit-level assertion instead and say so in the implementation notes; verify the test passes
- [x] 2.3 Reuse test: with the session attached, attach again and assert no second terminal is created (existing behaviour; extend an existing test if one covers it); verify it passes

## 3. Docs

- [ ] 3.1 Update `AGENTS.md` Gotchas with one line: attach terminals take the session shell's cwd via `sessionCwd` on the fresh-attach path, which is what VS Code's tab folder label reads; verify the full suite passes on the `1.90.0` leg too (`VSCODE_VERSION=1.90.0 xvfb-run -a npm test`)
