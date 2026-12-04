# Design

## Context

Kill (`killSelected`) and Restart (`restart`) in `src/extension.ts` each open a
`showWarningMessage(..., { modal: true })` before doing anything. Rows are
rebuilt from scratch on every `provider.refresh()`, and that fires often: status
file changes (150 ms debounce), terminal open/close, and every command. So any
per-row UI state has to live outside `SessionItem` and be re-applied on build.

VS Code tree rows can't host arbitrary widgets. The levers are `description`,
`iconPath`, `command` (row click), and `contextValue`, which gates which
`view/item/context` inline icons show.

## Goals / Non-Goals

**Goals:**
- Confirm a single-row Kill or Restart without leaving the row.
- Survive the refresh churn without flicker or losing the armed state.

**Non-Goals:**
- Changing multi-selection Kill or Kill All (they keep the modal).
- A setting to turn confirmation off or keep the modal.

## Decisions

**Armed state lives in `DtachTreeProvider`.** It holds one `{ key, action,
timer }` slot, where `key` is the session's hash (`hashOf(basename)`, falling
back to the socket basename for legacy hashless sockets, the same identity
the detached-row decorations key on). The hash is
rename-invariant, so a rename while armed doesn't drop or misdirect the arm.
`arm(session, action)` replaces the slot (clearing the old timer) and refreshes.
`disarm()` clears it and refreshes. The timer calls `disarm()` after 5 s.
`getChildren` passes the armed action into `SessionItem` for the matching row,
and drops the slot if no listed session matches (the session went away by
another route).

**Armed rendering in `SessionItem`.** `contextValue` becomes
`dtachConfirm-kill` / `dtachConfirm-restart`. That prefix falls outside the
existing `^dtachSession-` and `== dtachSession-…` inline clauses, so
attach/detach/restart/kill icons drop off with no menu changes. `description`
becomes `Kill?` / `Restart?`. The icon becomes a themed `trash` /
`debug-restart` codicon, so the row's shape changes even when selection washes
the colour out. `command` is left unset, so a row click does nothing.

**Confirm and Cancel are commands.** `dtachSessions.confirmPending` (`check`)
and `dtachSessions.cancelPending` (`close`) are shown inline on
`viewItem =~ /^dtachConfirm-/`, plus in the context menu for keyboard users,
and hidden from the Command Palette. Confirm resolves the session **fresh**
from `listSessions()` by key at confirm time, not from the argument the row was
built with, because a rename while armed moves the socket path. It then
clears the slot without a redraw (the action refreshes) and runs the existing
kill or restart body. Restart's body is split out
of its prompt (`restartNow`) so the composition is unchanged.

**Kill routing.** `dtachSessions.kill` with one item arms. With several items it
goes to `killSelected`'s modal as now. Kill All is untouched.

Alternatives rejected:
- Non-modal notification: it lands in the bottom-right corner, far from the
  click, and still a popup.
- QuickPick yes/no: still a popup, at the top of the window.
- Click-twice-within-N-seconds with no visible state: invisible and easy to
  trigger by accident.
- Webview tree: far too heavy for a confirm.

## Risks / Trade-offs

- [A double-click on Kill confirms] → Intended: the armed row is always
  `[✕ ✓]` (✕ `inline@2`, ✓ `inline@3`), so ✓ sits where Kill was and two
  clicks in one place kill. One click still never does. Double-clicking
  Restart (middle slot) lands on ✕.
- [A stale ✓/✕ acts on another row] → both commands take the clicked row and
  act only if it is still the armed one.
- [Inline icons only show on hover/selection] → The `Kill?` description and the
  changed row icon make the armed state visible without hover.
- [5 s may be too short on the phone over Remote Control] → One constant; tune
  after use.
