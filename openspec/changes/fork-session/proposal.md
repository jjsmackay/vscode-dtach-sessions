# Proposal

## Why

Claude Code's `/branch` copies a conversation but only inside the running
process: it switches that process to the copy, so the copy and the original
can't both run, and both would live in the same dtach session. `/fork` keeps
both live but puts the copy in the background. We want a fork that runs as its
own live session next to the original, with its own row, status and attach
state. Named Fork, not Branch, to match Claude's terms.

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
- A new **Fork Session** row command prompts for a name (prefilled with the
  next free family sibling, `api` → `api-2`) and creates that session. It runs
  `claude --resume <session_id> --fork-session` in the recorded `cwd`, in place
  of `startupCommand`. The original session is left untouched.
- When no `session_id` is recorded for the row, Fork Session creates nothing
  and says why. That covers Claude never running there, Claude having exited,
  and a forwarder installed before this change. The last case points the user
  to **Install Claude Status Hooks**. It also refuses while Claude has no saved
  transcript (never prompted).
- A fork's row shows `⑂ <parent>` and a "forked from" tooltip line. Claude
  records no fork link, so the extension keeps one per fork.
- Not in scope: wrapping or shadowing `/branch`, and a companion `/dbranch`
  skill (possible later via `${CLAUDE_SESSION_ID}` substitution, but separate).

## Capabilities

### New Capabilities

- `session-fork`: forking a session's Claude conversation into a new dtach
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
- `src/extension.ts`: new `forkSession` handler. `launchMaster` gains an
  optional command that overrides `startupCommand`.
- `package.json`: the `dtachSessions.forkSession` command and a row
  context-menu entry next to New Session Here.
- `README.md`: feature and acceptance-check entries. `AGENTS.md`: a gotcha
  explaining why this isn't a `/branch` hook.
