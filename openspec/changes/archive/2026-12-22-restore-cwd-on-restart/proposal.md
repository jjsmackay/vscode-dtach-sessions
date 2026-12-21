# Restore the working directory when a dead session restarts

## Why

After a host reboot every dtach master is dead, but the sockets survive. A
click on such a row restarts the session in place (`dtach -A` on the same
socket) and replays `startupCommand`, but the new shell opens in VS Code's
default folder, so a session that ran `claude` in a project folder comes back
running `claude` in the workspace root.

The root cause is that a session's working directory is only ever read off a
live process (the master's shell child, via `lsof`). Nothing persists it, so
once the master dies the folder is gone. The session-attach spec codifies this
("The previous working directory is not recovered"), and the attach-cwd
change listed it as a non-goal. This change reverses that non-goal.

A second, latent bug becomes live once the folder is persisted: the cwd lookup
picks the first process on the socket that has a child. While the `-A` client
that launched a session is still alive, that client is the master's parent,
so the lookup returns the master's cwd (the creation folder), not the shell's
current folder. Persisting that value would overwrite a correct record.

## What Changes

- Persist each session's last known shell working directory in
  `<socketDir>/cwd/<hash>.json`, keyed by the rename-invariant hash.
- Write it from: session create (when a folder is known, or one lookup once
  the socket is bound), every successful cwd lookup, an activate-time sweep of
  live sessions that have no record yet, and the Claude status forwarder on
  every hook event.
- Read it in attach's restart-in-place branch: the restarted shell opens in
  the recorded folder when it still exists, otherwise at VS Code's default.
- Kill removes the record.
- Fix the cwd lookup to skip children that are themselves dtach processes for
  the session, so it always reads the shell's folder.
- The forwarder change needs **Install Claude Status Hooks** re-run after the
  upgrade; the changelog says so.

## Non-goals

- Restarting dead sessions automatically on startup. `reattachOnStartup`
  prunes dead entries on purpose: a restart replays `startupCommand` unasked.
- Recovering scrollback or the running program's state.
- Pruning orphan records on activate (see design).
- Non-Linux hosts (the lookup and forwarder rely on `/proc` and `lsof`).

## Capabilities

### Modified Capabilities

- `session-attach`: restart in place reopens in the recorded working
  directory; the working-directory lookup reads the shell, not the master.
- `session-create`: the session's working directory is now persisted; name
  families still match by basename only.
- `session-kill`: kill removes the session's working-directory record.
- `claude-status-hooks`: the forwarder records the session shell's working
  directory.

## Impact

- `src/extension.ts` (attach, createSession, sessionCwd, killOne, activate),
  `src/provider.ts` (record read/write helpers),
  `scripts/claude-status-hook.py`.
- New shared contract between the forwarder and the extension:
  `cwd/<hash>.json` (CONTRIBUTING.md § Shared contracts).
- Tests under `src/test/`, including `killAllSessions` cleanup.
- Docs: AGENTS.md, CONTRIBUTING.md, CHANGELOG.md, README.md.
