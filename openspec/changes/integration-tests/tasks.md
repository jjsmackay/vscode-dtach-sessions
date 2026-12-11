# Tasks

## 1. Host and harness

- [x] 1.1 Install `xvfb` and Electron's runtime libraries on the dev host (Jono runs the apt command, or approves sudo) and verify `xvfb-run -a true` exits 0
- [x] 1.2 Add dev dependencies `@vscode/test-electron`, `mocha`, `sinon`, `@types/mocha`, `@types/sinon`, plus a `test` script (`npm run compile && node out/test/runTest.js`); verify `npm ci` and `npm run compile` succeed
- [x] 1.3 Exclude `out/test/**` from `.vscodeignore` and verify `npx @vscode/vsce ls` lists no test files
- [x] 1.4 Write `src/test/runTest.ts`: temp `HOME` with `--user-data-dir`, `--extensions-dir` and `--disable-extensions` under it, `extensionTestsEnv` carrying `HOME`, VS Code version from `VSCODE_VERSION` (default `stable`), a fail-fast message when `dtach` is missing, and cleanup that kills dtach processes under the temp path and removes it; verify an empty mocha suite runs green under `xvfb-run -a npm test` and leaves no `/tmp` tree or dtach process behind
- [x] 1.5 Write `src/test/suite/index.ts` (mocha loader, `retries(1)`, 60 s timeout) and `src/test/helpers.ts` (`provider()` via the exports seam, `waitFor`, `rows()`, `pgrepHash`, `isBound`, `killAllSessions` for `afterEach`, sinon stub helpers); verify by the smoke test in 2.2

## 2. Test seam and smoke test

- [x] 2.1 Make `activate()` in `src/extension.ts` return `{ provider }` and verify `npm run compile` passes and the extension still activates in the test host
- [x] 2.2 Smoke test: stub `showInputBox` to answer `smoke`, run `dtachSessions.create`, assert the stub was called and a `smoke_<hash>.dtach` socket appears in the temp socket dir; verify it passes (this proves the shared-API stubbing works)

## 3. Lifecycle checks (README 1-5, 7)

- [x] 3.1 Create (check 1): socket path under the temp `~/.dtach-sessions`, one row with the name and a relative age in its description; verify the test passes
- [x] 3.2 Attach (check 2): after create, a terminal exists whose `processId` is a dtach `-a` client of the socket, and the row's `contextValue` is `dtachSession-attached`; run Detach and assert it becomes `dtachSession-detached` while the master stays bound; verify the test passes
- [x] 3.3 Startup command (check 3): with `startupCommand` set to `touch <tmp>/marker-<name>`, create writes the marker, and a later attach does not rewrite it (mtime unchanged); verify the test passes
- [x] 3.4 Rename then kill (checks 4-5): rename via stubbed input box, assert the socket keeps its hash under the new name, the row relabels and the master is still bound; then arm and confirm Kill, assert `pgrep -f _<hash>.dtach` is empty and the socket is gone; verify the test passes
- [x] 3.5 Multi-kill and Kill All (check 7): with three sessions, stub the modal to dismiss and assert nothing died, then to confirm and assert all are gone; repeat for Kill All; verify the test passes

## 4. Liveness, folder picker, inline confirm (README 9-11)

- [x] 4.1 Dead master (check 9): write a `waiting` status file for a session, `pkill -9` its master, assert the row still lists with no status in its description, attach, and assert the same `_<hash>.dtach` is bound again, the information notice fired, and no warning mentions `dtachSessions.dtachPath`; verify the test passes
- [x] 4.2 Open in folder (check 10): capture the QuickPick via a wrapped `createQuickPick`, assert items for a folder with and without a session, accept "New session" twice and assert `<folder>` then `<folder>-2`, and assert Attach items stay present after editing `value`; verify the test passes
- [x] 4.3 Inline confirm (check 11): Kill arms the row (`Kill?`, `dtachConfirm-kill`) with no modal call; cancel restores it; the 5 s timeout restores it; arming another row disarms the first; confirm kills; rename an armed row then confirm acts on the renamed session; Restart arms as `Restart?` and confirm yields a fresh hash; verify the test passes

## 5. Claude hooks and fork

- [x] 5.1 Hooks: Install Claude Hooks against the temp `~/.claude/settings.json` (pre-seeded with an unrelated hook) copies the forwarder to `~/.dtach-sessions/hook` and merges entries once even when run twice; Uninstall removes only ours; verify the test passes
- [x] 5.2 If `fork-session` is archived on `main`, rebase onto it and add fork tests (checks 12-15) with a stub `claude` on the test `PATH` that records argv, fabricated status files with `session_id`, `transcript_path` and `cwd`, and assertions on the recorded argv, the `⑂ <source>` lineage after source rename and kill, the no-conversation and no-prompt refusals, and a dead source not restarting; verify the tests pass. If it is not yet archived, record the fork checks as a follow-up in the PR comment instead

## 6. CI and docs

- [ ] 6.1 Add `.github/workflows/test.yml` (pull_request and push to `main`, `ubuntu-latest`, matrix `VSCODE_VERSION` 1.90.0 and stable, apt `dtach xvfb`, `npm ci`, `xvfb-run -a npm test`, cache `.vscode-test/`); verify both matrix legs pass on the PR
- [ ] 6.2 Update README "Verifying a build" to run `npm test` first and keep a manual list for checks 2 (icon), 4 (tab relabel), 6, 8 and visual dimming; update CONTRIBUTING "Build and verify" and AGENTS.md (drop "No test suite", add the `npm test` command and host packages); verify the documented commands run as written

## 7. Integration check

- [ ] 7.1 Run `xvfb-run -a npm test` three times in a row on the dev host with no failures and no leftover dtach processes or temp trees, and confirm the real `~/.dtach-sessions` and `~/.claude/settings.json` are byte-identical before and after

## Workflow follow-up

- Open the PR as `ci: add an integration test suite` (or `test:` if CONTRIBUTING gains that type), archive the change in the PR before merge.
- After a week of green runs, decide whether the test job becomes a required check on `main`.
- Fork checks 12-15 (task 5.2) are a follow-up: `fork-session` was not on `main` when this was applied (ruling 2). Once it lands, add them per 5.2 and note the follow-up in the PR comment.
