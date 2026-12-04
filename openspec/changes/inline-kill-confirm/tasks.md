# Tasks

## 1. Armed state and rendering (`src/provider.ts`)

- [x] 1.1 Add the armed slot to `DtachTreeProvider` (`arm(session, action)`, `disarm()`, `takeArmed()`), keyed by `sessionKey` (hash, basename fallback), with a 5 s auto-disarm timer that is cleared on replace or disarm. Verify: `npm run compile` is clean.
- [x] 1.2 In `getChildren`, pass the armed action to the matching `SessionItem`, and drop the slot when no listed session matches. Verify: compile clean; checked in 4.2.
- [x] 1.3 Render the armed `SessionItem`: `contextValue` `dtachConfirm-<action>`, description `Kill?` / `Restart?`, `trash` / `debug-restart` icon, no row `command`. Verify: checked in 4.2.

## 2. Commands (`src/extension.ts`, `package.json`)

- [x] 2.1 Route single-item `dtachSessions.kill` to `provider.arm(session, 'kill')`, keeping multi-item on `killSelected`'s modal. Verify: checked in 4.2 and 4.4.
- [x] 2.2 Split `restart` into the arm step and a `restartNow` body (cwd probe, kill, create), and drop the modal. Verify: checked in 4.3.
- [x] 2.3 Add `dtachSessions.confirmPending` and `dtachSessions.cancelPending`. Confirm takes the slot, re-resolving the session by key from `listSessions()`, then runs `killOne` + refresh or `restartNow`. Verify: checked in 4.2 and 4.3.
- [x] 2.4 Contribute both commands with `check` / `close` icons: inline with ✕ at `inline@2` and ✓ rightmost at `inline@3` and in the context menu on `viewItem =~ /^dtachConfirm-/`, hidden from the Command Palette. Verify: `npm run compile` clean, and the menus show only on armed rows.

## 3. Docs

- [x] 3.1 Update the README Kill and Restart rows to describe inline confirmation, and add an acceptance check for arm, confirm, cancel, timeout and displacement. Verify: README diff reviewed.
- [x] 3.2 Add an AGENTS.md gotcha covering the armed slot (provider-held, hash-keyed, re-resolved on confirm, `dtachConfirm-` prefix escaping the inline clauses). Verify: AGENTS.md diff reviewed.

## 4. Verification

- [x] 4.1 `npm run compile` and `openspec validate --all` pass.
- [x] 4.2 Packaged build on a Remote-SSH host: Kill on a row arms it with no dialog; Cancel restores it; a 5 s wait restores it; Confirm kills it. Arming row B while row A is armed disarms A.
- [x] 4.3 Restart on a row arms it; Confirm restarts with the startup command and the same cwd; Cancel does nothing.
- [x] 4.4 Multi-select Kill and Kill All still show the modal.
- [x] 4.5 Rename an armed row before confirming: Confirm kills the renamed session.

## Workflow follow-up

- Archive the change, then open the PR with `gh pr create` (title `feat(session-kill): confirm kill and restart inline on the row`).
