# Design

## Context

- `attach()` (`src/extension.ts`) branches on `session.alive`; the dead branch
  calls `launchMaster(session)` with no cwd, so the shell opens at VS Code's
  default (`terminal.integrated.cwd`, else the workspace folder).
- `sessionCwd(session)` runs `resolvePidsCommand`, then for each pid takes the
  first with a child and reads that child's cwd with `lsof`. While a `-A`
  client is alive it is the master's parent, so the "first pid with a child"
  can be that client and the result is the master's cwd. `shellCwd` in
  `src/test/helpers.ts` already skips dtach children for this reason.
- The forwarder's `find_socket()` walks ancestors to the nearest process whose
  cmdline has a `*.dtach` arg: the master (the `exec -a` relabelling keeps the
  socket arg; the `-A` client sits above the master, so it is never reached
  first). The process visited just before the master is the master's only
  child: the session shell.
- Claude's `SessionEnd` deletes `status/<hash>.json`, and the status watcher
  is non-recursive on `status/`. A separate `cwd/` directory is outside both.

## Decisions

1. **Store.** `<socketDir>/cwd/<hash>.json` containing
   `{"cwd": "/abs/path", "ts": <epoch ms>}`. Written atomically: a temp name
   that does not end in `.json`, then rename (as `writeAskMarkers` does).
   `ts` is informational; nothing reads it. Writers `mkdir -p` the directory;
   nothing removes it. Every write and read is best-effort and never surfaces
   an error to the user.
2. **Fold in the `sessionCwd` fix** (Jono, 2026-12-22). It skips child pids
   that are themselves dtach processes for the session, so it returns the
   shell's cwd even while a `-A` client is alive. This also fixes restart,
   New Session Here and attach, which use the same lookup.
3. **Forwarder writes the folder** (Jono, 2026-12-22). On every event except
   `SessionEnd`, before the `resolve()` result is checked (so Notification
   subtypes it otherwise ignores still record), the forwarder reads
   `/proc/<shell>/cwd` and writes the record when the value differs from the
   one on disk. Hashless sockets are skipped. How `find_socket` hands back the
   shell pid is the builder's call; keep the decision testable without a full
   hook run where practical.
4. **Activate sweep: missing records only, no prune** (Jono, 2026-12-22). On
   activate, for each live hashed session with no record, run one cwd lookup
   and record the result. Sessions that already have a record are not looked
   up. Nothing deletes records on activate: per-window `socketPrefix` and
   `socketDir`, a failed `readdir` reading as empty, and a socket not yet
   bound after create all make a prune able to wipe good records, and an
   orphan record is ~60 bytes. The sweep is exposed on `activate()`'s returned
   object so tests can drive it. It runs in the background and must not delay
   activation or reattach.
5. **Extension writers.** Record only absolute paths that are existing
   directories:
   - `createSession` with a cwd: write after the socket is bound (so the
     record never precedes its socket).
   - `createSession` without a cwd: one `sessionCwd` lookup once the socket is
     bound, recorded if it resolves.
   - Every `sessionCwd` call that resolves a directory records it, except in
     `restartNow`, which is about to kill that hash (its `createSession`
     writes the new hash's record).
6. **Reader.** Attach's restart-in-place branch reads the record and passes
   its folder to `launchMaster` when it is an existing directory; otherwise
   `undefined` (VS Code's default), silently. The "was restarted" message is
   unchanged.
7. **Kill** removes `cwd/<hash>.json` beside the status file (hashed sockets
   only). Kill All and multi-kill go through the same path. Rename keeps the
   hash, so it needs no change.

## Accepted gaps

- After a `socketDir` change, a rename moves the socket to the new directory,
  but the master's cmdline still names the old path, so the forwarder keeps
  writing to the old directory's `cwd/`. The extension-side writers still
  record in the new one. Records left in an old directory are never pruned.
- A shell nested inside the session shell (`bash`, then `claude`) records the
  outer shell's folder.
- A `cd` at the shell prompt with Claude not running, and no later attach or
  activate sweep before a reboot, is not captured.
- A session with no record (made before the upgrade and never seen by an
  activate or attach afterwards) restarts at the default, as today.

## Risks

- The sweep spawns sh, pgrep and lsof once per live session lacking a record,
  per window activate. After the first activate, records exist and the sweep
  does nothing.
- Several windows and the forwarder may write the same record; last writer
  wins. With decision 2 every writer reads the same shell, so they agree.
