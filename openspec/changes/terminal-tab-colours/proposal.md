# Proposal

## Why

With several sessions attached, the terminal tabs all look alike: run-state shows only in the sidebar, which may be collapsed or behind another view. A terminal's icon can't be changed after creation, but its tab text can be coloured live, so the tab itself can say which session needs the user.

## What Changes

- The tab text of a session's terminal is coloured by its Claude run-state: amber for **waiting**, green for **done**, the default colour otherwise.
- The colour follows the same effective state as the sidebar row, and updates live with the Sessions view hidden.
- New setting `dtachSessions.colorTerminalTabs` (boolean, default `true`) turns it off, along with the undocumented VS Code calls behind it. It also needs `showClaudeStatus`.
- A tab that can't be tied to its session with certainty keeps the default colour.

## Capabilities

### New Capabilities

### Modified Capabilities
- `session-status`: adds terminal tab colour as another presentation of the effective run-state.

## Impact

- `src/provider.ts`: a second file decoration provider, for terminal tabs, and the setting in `config()`.
- `src/extension.ts`: registration, refresh wiring, an internal command, and a config listener.
- `package.json`: the new setting.
- `src/test/suite/`: a new test file. `src/test/helpers.ts`: cleanup empties the status directory instead of replacing it, which kills the extension's watcher.
- Docs: README, AGENTS.md, CHANGELOG.
- Relies on undocumented VS Code behaviour (see design.md), and fails to the default colour if that changes.
- No forwarder change, so no hook reinstall.
