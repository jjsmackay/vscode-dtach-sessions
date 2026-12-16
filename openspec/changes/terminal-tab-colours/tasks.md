# Tasks

## 1. Identify and colour tabs

- [ ] 1.1 `package.json` and `config()`: `dtachSessions.colorTerminalTabs`, boolean, default `true`; the description names the two colours and the `showClaudeStatus` dependency; verify `npm run compile`
- [ ] 1.2 `provider.ts`: split the name fallback out of `findTerminalForSocket` per design.md § Never colour on a name match; existing callers behave as before; verify the existing suite passes
- [ ] 1.3 `provider.ts`: `TerminalTabDecorations` per design.md § Decisions (`acceptTerminal`, lookup lifecycle, off means off); verify by 1.7
- [ ] 1.4 `provider.ts`: replace `countWaiting()` with one pass returning the waiting count and the terminal-to-colour map; verify by 1.7
- [ ] 1.5 `extension.ts`: register the provider and `_dtachSessions.resolveTerminal`; sync beside `updateBadge` on activate and on `onDidChangeTreeData`; retry unresolved URIs on terminal open; refresh when `colorTerminalTabs` changes; return the decorations from `activate()` for tests; verify by 1.7
- [ ] 1.6 `src/test/helpers.ts`: `killAllSessions()` empties the status directory without removing it; verify the existing suite passes
- [ ] 1.7 `src/test/suite/50-tab-colours.test.ts`, using the methods in design.md § Proof and restoring every setting it changes. Cases:
  - waiting is `charts.yellow`, done is `charts.green`, working has no colour
  - a status write alone recolours the tab, without `getChildren`
  - an ordinary, a hidden and a same-named terminal (`reflectProcessTitle` off) have no colour
  - concurrent lookups each return their own terminal
  - a rename while attached keeps the colour
  - closing a coloured terminal fires nothing for its URI, and later refreshes make no lookup for it
  - an unknown id gives no colour and is looked up at most twice
  - the setting off clears the colour and makes no lookup; back on restores it

  Verify `xvfb-run -a npm test` passes on stable and with `VSCODE_VERSION=1.90.0`
- [ ] 1.8 README: the setting in § Configuration; a short passage in § Coding agents and live Claude status with the limits from design.md § Non-Goals and the reload `showClaudeStatus` needs; a manual tab-colour check for Remote-SSH in § Verifying a build; verify the names match `package.json`
- [ ] 1.9 AGENTS.md: a gotcha covering the decoration URIs, the `runCommands` lookup, the retry rule and the sync point, plus `activate()`'s new return value and any `countWaiting` mentions; CHANGELOG `Unreleased` entry; verify `grep -rn countWaiting src AGENTS.md` finds nothing

## 2. Integration check

- [ ] 2.1 Take the screenshot described in design.md § Proof; verify one tab is amber and one green
