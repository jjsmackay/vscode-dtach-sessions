# Design

## Context

See proposal.md for why. The relevant current state:

- The forwarder (`scripts/claude-status-hook.py`) writes `{state, tool?, ts}`
  per hash and ignores the rest of the stdin payload. Every Claude hook payload
  carries `session_id`, `transcript_path` and `cwd`.
- `launchMaster` launches `dtach -A <socket> <redraw> $SHELL`, then
  `sendText(startupCommand)`. `createSession` and `createDeduped` wrap it with
  socket minting and name dedup. `newSessionHere` is the closest existing
  command: it is a row action that composes `sessionCwd` with `createDeduped`.
- `statusFor` suppresses status for dead sessions. That suits rendering, but
  here we want the raw record.

## Goals / Non-Goals

**Goals:**
- Branch Session is built from existing pieces: one new handler, one optional
  parameter on `launchMaster`, and two extra fields in the status record.
- The forwarder stays a passive sensor and never starts a process.

**Non-Goals:**
- Reacting to `/branch` or `SessionStart source=fork` in any way.
- Showing the conversation id on the row or in its tooltip.
- Keeping the id after `SessionEnd`. Once Claude exits cleanly, `claude
  --continue` in that shell is the user's tool.

## Decisions

**Record `session_id` and `cwd` on every write, not only on SessionStart.**
The id changes in place on `/clear`, `/branch` and `/resume`. Writing it with
every record keeps it current with no event-specific logic, and the payload
already carries it. `resolve()` stays pure: `main()` merges the two fields into
whatever record `resolve()` returns. Fields absent from the payload are omitted
rather than written as empty. We do not record `transcript_path`, because
`--resume <id>` run in the recorded cwd is enough. It could be added later if
id lookup proves unreliable.

**Send the fork command through the shell, replacing `startupCommand`.**
`launchMaster` gets an optional `command` that overrides `startupCommand`.
Sending it as text, as `startupCommand` is sent today, means the interactive
shell's PATH resolves `claude`. The extension host doesn't source `.bashrc`. It
also means that when the fork exits, the user is left at a shell in the session
rather than seeing the session die. We considered making the master command
`claude …` directly instead of `$SHELL`. That needs an absolute `claude` path,
and a quit would end the session.

**Command form:** `claude --resume <id> --fork-session`, with the id passed
through `shellEscape`. The id is a UUID, but it comes from a file on disk.

**cwd: prefer the recorded `cwd`, then `sessionCwd`, then the default.**
`--resume <id>` finds the transcript under the project directory derived from
cwd, so the recorded Claude cwd is the most reliable choice. The lsof probe
only covers old-forwarder files and stays best-effort.

**Read the status file directly, bypassing `statusFor`'s dead-session
suppression.** After a host reboot, the status file of a killed session still
holds the id, and the transcript is on disk. That is the case where branching
is most useful: the user recovers the conversation without restarting the dead
row.

**Name: `${session.name}-branch` via `createDeduped`**, with a neutral bump
notice as `newSessionHere` uses, since repeat branches are expected. We don't
use `familyBase`: `api-2-branch` describes where a branch came from better than
`api-branch` does.

**Menu:** a context-menu entry in group `1_modify` next to New Session Here,
gated on `viewItem =~ /^dtachSession-/` so armed confirm rows don't show it.
It is always shown rather than hidden when no id is recorded: `contextValue`
already encodes attach state, and a third axis isn't worth it when a refusal
message explains the case.

## Risks / Trade-offs

- [Old forwarder installed] Status files have no id, so Branch refuses
  everywhere until the user re-installs. → The refusal message names Install
  Claude Hooks. This is the same upgrade step the README already documents for
  forwarder changes.
- [Fork loses session-scoped approvals and launch flags (`--add-dir`,
  `--settings`, `--mcp-config` and so on), per Claude docs] → Documented in the
  README. Not something we can carry across.
- [The id is stale while Claude is mid-way through `/branch`] The next hook
  event rewrites it, so the window is one event. → Accepted.
- [`--fork-session` semantics change upstream] → One command string, isolated
  in the handler.

## Migration Plan

No data migration. Old status files lack the fields, and readers treat them as
absent. Users re-run Install Claude Status Hooks after upgrading. Rollback means
reverting. Extra fields in status files are ignored by older readers.
