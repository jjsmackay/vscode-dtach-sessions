# Proposal

## Why

Killing or restarting a single session pops a modal dialog that steals focus and
sits in the middle of the editor. It's the most common destructive action in the
pane, and a modal is too heavy for a one-row decision the user has just made with
the mouse. The confirmation should stay where the click happened: on the row.

## What Changes

- Single-row **Kill** and **Restart** (inline icon or context menu) no longer
  show a modal. The first activation **arms** the row instead: its description
  reads `Kill?` / `Restart?`, its normal inline actions are replaced by
  **Confirm** (check) and **Cancel** (close) icons, and clicking the row body
  does nothing.
- Confirm runs the kill or restart exactly as before. Cancel, a 5-second
  timeout, or arming a different row disarms it with no side effects.
- At most one row is armed at a time.
- Multi-selection Kill and **Kill All** keep the modal: there is no single row
  to arm, and a bulk kill warrants the heavier prompt.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `session-kill`: single-session confirmation moves from a modal dialog to an
  inline armed row; multi-selection and Kill All keep the modal.
- `session-restart`: confirmation moves from a modal dialog to an inline armed
  row.

## Impact

- `src/provider.ts`: `SessionItem` gains an armed rendering;
  `DtachTreeProvider` holds the armed row (socket, action, timer).
- `src/extension.ts`: `killSelected` (single-item path) and `restart` arm
  instead of prompting; new `confirmPending` / `cancelPending` commands.
- `package.json`: two new commands and their inline menu entries gated on
  `viewItem =~ /^dtachConfirm-/`, hidden from the Command Palette.
- `README.md`: Kill/Restart descriptions and acceptance checks.
