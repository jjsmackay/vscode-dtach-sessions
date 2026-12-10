# Tasks

## 1. Forwarder records the conversation

- [x] 1.1 In `scripts/claude-status-hook.py` `main()`, merge payload `session_id` and `cwd` (when present and non-empty) into the record `resolve()` returns. Leave `resolve()` pure. Verify by piping `{"session_id":"abc","cwd":"/tmp"}` into the hook with `Stop` from inside a dtach session, and check that `status/<hash>.json` holds `state`, `ts`, `session_id` and `cwd`. Also check that a payload without them writes no such keys.
- [x] 1.2 Update the forwarder docstring and the AGENTS.md gotcha on the forwarder to mention the recorded fields. Verify by reading the diff.

## 2. Status read side

- [x] 2.1 Extend `SessionStatus` and `readStatuses` in `src/provider.ts` with optional `sessionId` and `cwd`, and add a helper that reads one hash's raw status without `statusFor`'s dead-session suppression. Verify with `npm run compile`.

## 3. Branch Session command

- [x] 3.1 Add an optional `command` parameter to `launchMaster`, sent in place of `startupCommand` when given, and thread it through `createSession`/`createDeduped`. Verify with `npm run compile`, and by checking that create and restart still run `startupCommand` (README acceptance checks).
- [x] 3.2 Implement `branchSession` in `src/extension.ts`. It reads the raw status, refuses with the message (naming Install Claude Status Hooks) when there's no id, and picks cwd in the order recorded `cwd`, then `sessionCwd`, then default. It then runs `createDeduped(${name}-branch, cwd, neutral notice, command = claude --resume <escaped id> --fork-session)`. Verify with `npm run compile`.
- [x] 3.3 Register `dtachSessions.branchSession` in `activate()` and `package.json` (command title "Branch Session", context menu `1_modify` next to New Session Here, `viewItem =~ /^dtachSession-/`). Verify that the entry appears on normal rows and not on armed confirm rows in a packaged `.vsix`.
- [x] 3.4 Add Branch Session to the README features, with the caveats about lost approvals and launch flags and the need to re-run Install Claude Status Hooks. Add acceptance checks for: branching a live Claude session (the new row `<name>-branch` resumes the same conversation and the original is untouched); a second branch named `-branch-2`; `startupCommand=claude` not launching a second Claude; refusal on a session with no Claude; and branching after `kill -9` of the source master. Add an AGENTS.md gotcha explaining why this isn't a `/branch` or `SessionStart source=fork` hook. Verify by running each acceptance check against the packaged build over Remote-SSH.

## Workflow follow-up

- Re-run Install Claude Status Hooks on the dev host before acceptance checks.
- Archive the change and squash to one commit on `main` per AGENTS.md.
