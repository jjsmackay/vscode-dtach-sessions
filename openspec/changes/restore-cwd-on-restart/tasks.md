## 1. Lookup fix

- [ ] 1.1 Make `sessionCwd` skip child pids that are themselves dtach processes for the session, so a live `-A` create client can't make it return the master's cwd
- [ ] 1.2 Integration test: create a session in folder A whose shell `cd`s to B, keep the create terminal open (its `-A` client alive), and assert the lookup (via an attach or New Session Here) resolves B

## 2. Record store

- [ ] 2.1 Add read/write/remove helpers for `<socketDir>/cwd/<hash>.json` in `src/provider.ts` (atomic write via a temp name not ending `.json`; only absolute existing directories; best-effort, never throws)
- [ ] 2.2 Record on create once the socket is bound: the given folder, or one `sessionCwd` lookup when none was given
- [ ] 2.3 Record on every resolved `sessionCwd` (fresh attach, reattach on startup, rename relaunch, New Session Here), not in `restartNow`
- [ ] 2.4 Activate sweep: live hashed sessions with no record get one lookup and a record; no prune; runs in the background; exposed on `activate()`'s returned object
- [ ] 2.5 `killOne` removes the record beside the status file (hashed sockets only)

## 3. Restore on restart in place

- [ ] 3.1 Attach's dead branch reads the record and passes the folder to `launchMaster` when it is an existing directory; otherwise the default, silently
- [ ] 3.2 Update the `attach` docstring that says the cwd is not recovered

## 4. Forwarder

- [ ] 4.1 `scripts/claude-status-hook.py`: identify the session shell (the master's child on the ancestor walk), read `/proc/<shell>/cwd`, write `cwd/<hash>.json` atomically on every event except `SessionEnd`, before the `resolve()` early return; skip hashless sockets; never raise
- [ ] 4.2 Test: run the forwarder inside a dtach session whose shell is in folder B (extend the 30-hooks helper with a cwd) and assert the record names B; assert an ignored Notification subtype still records, and `SessionEnd` keeps the record

## 5. Tests

- [ ] 5.1 `killAllSessions` empties `cwd/` between tests
- [ ] 5.2 Restore test: shell in folder A, attach (records A), clear `startupCommand`, SIGKILL the master, attach the dead row; restarted shell's cwd is A and the record names A
- [ ] 5.3 Create from a folder via the Explorer QuickPick, SIGKILL, attach; restarted shell is in that folder
- [ ] 5.4 Recorded folder deleted before restart (spec: "The previous working directory is not recovered"): restarts at the default, no error or warning
- [ ] 5.5 Rename, SIGKILL, attach: folder still restored
- [ ] 5.6 Kill removes the record; others untouched
- [ ] 5.7 Sweep (driven through `activate()`'s return value) records a session with no record and leaves an existing record unchanged with no lookup

## 6. Docs

- [ ] 6.1 AGENTS.md: rewrite the restart-in-place gotcha (cwd now restored from the record), document the store, writers and the sessionCwd fix
- [ ] 6.2 CONTRIBUTING.md § Shared contracts: add `cwd/<hash>.json`
- [ ] 6.3 CHANGELOG.md `[Unreleased]`: the fix, and that Install Claude Status Hooks must be re-run
- [ ] 6.4 README.md § Verifying a build: manual check — reboot a Remote-SSH host with a Claude session in a project folder, click its row, Claude starts in that folder
