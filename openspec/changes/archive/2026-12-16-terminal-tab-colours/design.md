# Design

## Context

See proposal.md for the motivation. Facts, and how each was checked:

- **Tabs take decorations.** VS Code asks every `FileDecorationProvider` about `vscode-terminal:/<workspaceId>/<instanceId>` (it may add a title fragment, so read the id from the path). A returned `color` tints the label in the terminal panel's tab list, and the label and icon of an editor-area terminal tab. Verified by spike and screenshot on 1.151; on 1.90.0 by spike (VS Code asks) and source (`terminalTabsList.ts` sets `fileDecorations.colors: true`).
- **Firing the change event recolours live.** Verified by spike on 1.151.
- **The URI carries only a number**, and `vscode.Terminal` exposes no matching id. Verified by spike.
- **An id resolves to its exact terminal.** VS Code converts `{ $mid: 15, instanceId }` into the `Terminal` when the main process calls an extension's command, and the built-in `runCommands` makes such a call on request. An unknown or closed id gives `undefined`. Verified by spike on 1.151 and 1.90.0, with hidden and closed terminals and concurrent lookups.
- **Every fired URI is asked about again at once, shown or not.** Verified in source (`decorationsService.ts`, 1.90.0 and main). Firing an unresolvable URI on every refresh would therefore repeat its lookup for the life of the window.
- **The extension host hears of a terminal before VS Code asks about its tab.** Suspected from source (`$acceptTerminalOpened` is sent on create, decoration requests are queued). The single retry below covers it if wrong.
- **`watchClaudeStatus` starts only at activate**, and only if `showClaudeStatus` is on. Verified in `extension.ts`.
- **`findTerminalForSocket` falls back to the terminal's name** when `reflectProcessTitle` is off. Verified in `provider.ts`.
- **The suite's `killAllSessions()` deletes and recreates the status directory**, so the watcher made at activate stops reporting after the first test. Verified in `helpers.ts`.

Not verified: Remote-SSH. The source shows no remote-specific path.

## Goals / Non-Goals

**Goals:**
- Identify terminals exactly, never by name or open order.
- Reuse the row's state join and refresh signal.
- With either setting off, make no undocumented call.

**Non-Goals:**
- Tab icons, badges or tooltips.
- A colour for working. Agent CLIs already animate their title.
- Configurable colours.
- Making `showClaudeStatus` or `socketDir` apply without a reload. Live updates already need one after those change.
- Tabs with no text to colour: a lone terminal (VS Code hides the tab list by default, `terminal.integrated.tabs.hideCondition`) and a tab list narrowed to icons.
- A selected tab while the tab list has keyboard focus. VS Code forces its selection colour there.
- Overriding `workbench.editor.decorations.colors`, which controls editor-area tabs.

## Decisions

**Ownership.** `TerminalTabDecorations` in `provider.ts` owns tab identity, lookups and colours. `DtachTreeProvider` owns deciding each terminal's colour. `extension.ts` only registers and wires.

**Resolve ids through `runCommands`.** `extension.ts` registers an internal command, `_dtachSessions.resolveTerminal`, not contributed in `package.json`. Its handler forwards to `TerminalTabDecorations.acceptTerminal(terminal, token)`, which records the reply and never throws, because `runCommands` shows an error when the inner command does. To resolve id N, the class runs `runCommands` with that command and `args: [{ $mid: 15, instanceId: N }, token]`; VS Code spreads the array. The token ties each reply to its request, since lookups overlap. A reply counts only if `vscode.window.terminals` includes it. A rejection counts as unresolved. Rejected: ranking ids against `window.terminals`, since a hidden or closed terminal could shift the count and colour the wrong tab.

**Lookup lifecycle.**
- An id never changes terminal, so a resolved URI is cached with its terminal and the colour last returned.
- An unresolved URI is retried once, on the next `onDidOpenTerminal`, then forgotten.
- When a terminal closes, its entry is dropped before colours are compared, and is not fired.
- A sync fires only cached URIs whose colour differs from the one last returned. Colours are read after the lookup finishes, so a sync during a lookup isn't lost.

**Off means off.** While `colorTerminalTabs` or `showClaudeStatus` is off, `provideFileDecoration` makes no lookup and returns nothing; it only remembers the URI. Turning colours off fires the coloured URIs, so they clear. Turning them on fires the remembered ones, so they are looked up then.

**One state pass per refresh.** `countWaiting()` becomes a method that makes one `sessionsWithStatus()` pass and returns both the waiting count and the terminal-to-colour map, through `effectiveState`. Rows, badge and tabs then can't disagree, and an unreadable socket directory doesn't raise an extra error.

**Never colour on a name match.** The socket-argument and registry steps of `findTerminalForSocket` move into a helper that it and the colour map share. The name fallback stays in `findTerminalForSocket` only. A rename while attached still matches through the registry.

**Sync on `onDidChangeTreeData`, beside `updateBadge`.** `getChildren` runs only while the view is visible, so syncing there would miss a hidden view. Status writes and terminal open/close already fire that event. A change to `colorTerminalTabs` or `showClaudeStatus` triggers a refresh, so turning either off clears the tabs at once.

**Theme colours `charts.yellow` and `charts.green`.** The done check already uses `charts.green`. The amber bell is a baked SVG (`#D29922`), so the two ambers differ slightly; a decoration accepts only a theme colour.

**VS Code's own tab colours lose.** VS Code colours a tab for states such as a disconnected terminal, and an extension's colour outranks it. Accepted: its status icon still shows.

**Setting name `colorTerminalTabs`, default on.** US spelling matches VS Code's own setting names.

## Proof

Automated, in `src/test/suite/50-tab-colours.test.ts`, run by `xvfb-run -a npm test` on stable and with `VSCODE_VERSION=1.90.0` (CI runs both):

- The URIs come from VS Code's own questions: spy on the live `provideFileDecoration`, and show the session's terminal and an ordinary one so the tab list is visible. This also proves VS Code still asks.
- Live update: write a status file, then wait for the change event to fire the session's URI. Spy on `getChildren` and assert it wasn't what drove the update. This needs a live watcher, hence the `helpers.ts` fix.
- Concurrent lookups use fresh URIs (same ids, a made-up workspace segment), because cached ones make no call.
- "No lookup" is asserted by spying on `vscode.commands.executeCommand` for `runCommands`.

By eye: a screenshot under xvfb (`ffmpeg -f x11grab`; no other capture tool is assumed) with one waiting and one done session, the Sessions view hidden and the terminal panel open.

Before merge, by a person on a Remote-SSH host: the README manual check. The builder can't run it, so the PR body lists it as not verified.

## Risks / Trade-offs

- [VS Code stops converting the argument, or renumbers the id] → no terminal, so no colour. The CI test fails.
- [VS Code stops asking about terminal URIs] → no colour. The CI test fails.
- [`runCommands` is removed] → treated as unresolved, and the setting stops the calls.

## Migration Plan

None. Rollback is the setting.
