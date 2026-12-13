# Proposal

## Why

The amber bell (`waiting`) only lights for a tool-permission prompt, which is rare. The commoner block is a finished turn that ends on a question. Today that shows as **done**, the same as a turn that needs nothing. Claude Code's default output has no question marker, but a custom output style can flag a question with a fixed marker at the start of a line, such as a 🟨. The forwarder can read that marker and raise the bell.

## What Changes

- When a turn ends (Stop), the forwarder checks the final assistant message, taken from the Stop payload's `last_assistant_message`. If any line starts with a configured ask marker, it records **waiting** instead of **done**.
- New machine-scoped setting `dtachSessions.claudeAskMarkers` (string array, default `[]`, which leaves the feature off). Example: `["🟨"]`.
- The extension copies the marker list into the status directory, so the forwarder, which has no access to VS Code config, picks up changes without a reinstall.
- Anything missing or malformed (no message, no marker file, a bad marker list) falls back to **done**, as today.
- **waiting** keeps its meaning ("needs you"), and the next prompt clears it as now. Notification handling is unchanged.

## Capabilities

### New Capabilities

### Modified Capabilities
- `claude-status-hooks`: Stop maps to waiting when the final message carries an ask marker. New requirement: the marker setting is mirrored to a file the forwarder reads.
- `session-status`: **waiting** also covers a finished turn whose final message is marked as an ask.

## Impact

- `scripts/claude-status-hook.py`: Stop reads `last_assistant_message` and the marker file.
- `src/provider.ts`, `src/extension.ts`: write the marker file on activate and on config change. This is the extension's first `onDidChangeConfiguration` listener.
- `package.json`: the new setting.
- `src/test/suite/30-hooks.test.ts`: run the bundled forwarder under a real dtach master.
- Docs: README, CONTRIBUTING (§ Shared contracts), AGENTS.md, CHANGELOG.
- Existing users must re-run **Install Claude Status Hooks** to get the new forwarder.
