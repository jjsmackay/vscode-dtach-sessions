# Proposal

## Why

Claude Code's `/branch` forks a conversation, but only inside the running
process: it copies the transcript and switches that process to the copy. The
fork and the original can't both run, and both would live in the same dtach
session. We want a branch that runs as its own live session next to the
original, with its own row, status and attach state.

Hooking `/branch` is not workable. It fires `SessionStart` with `source: fork`,
and so do `--fork-session` launches. A forwarder that spawned on that event
would trigger itself again, and it would start processes for every Claude on
the host. A skill named `branch` would replace the built-in command rather than
wrap it. Claude does offer `claude --resume <id> --fork-session`, which forks a
conversation into a new process. Every hook payload already carries the
`session_id` and `cwd` that command needs, so we can launch it ourselves.

## What Changes

- The status forwarder records the hook payload's `session_id` and `cwd` in
  each status file it writes, alongside the existing state, tool and timestamp.
- A new **Branch Session** row command creates a new dtach session named
  `<name>-branch`, deduped as `-branch-2`, `-branch-3` and so on. It runs
  `claude --resume <session_id> --fork-session` in the recorded `cwd`, in place
  of `startupCommand`. The original session is left untouched.
- When no `session_id` is recorded for the row, Branch Session creates nothing
  and says why. That covers Claude never running there, Claude having exited,
  and a forwarder installed before this change. The last case points the user
  to **Install Claude Status Hooks**.
- Not in scope: wrapping or shadowing `/branch`, and a companion `/dbranch`
  skill (possible later via `${CLAUDE_SESSION_ID}` substitution, but separate).

## Capabilities

### New Capabilities

- `session-branch`: forking a session's Claude conversation into a new dtach
  session via `--resume <id> --fork-session`, including naming, working
  directory, and the no-conversation refusal.

### Modified Capabilities

- `claude-status-hooks`: the per-hash status file also records the Claude
  conversation's `session_id` and `cwd` from the hook payload.

## Impact

- `scripts/claude-status-hook.py`: `resolve()` / `main()` add two payload
  fields to the record. Existing installs need Install Claude Status Hooks re-run.
- `src/provider.ts`: `SessionStatus` and `readStatuses` carry `sessionId` and
  `cwd`.
- `src/extension.ts`: new `branchSession` handler. `launchMaster` gains an
  optional command that overrides `startupCommand`.
- `package.json`: the `dtachSessions.branchSession` command and a row
  context-menu entry next to New Session Here.
- `README.md`: feature and acceptance-check entries. `AGENTS.md`: a gotcha
  explaining why this isn't a `/branch` hook.
