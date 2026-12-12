# Design

## Context

`showOrCreateTerminal(session, args, dtachPath, cwd?, reapOnCreate, show)`
already accepts a `cwd`. The `-a` callers pass `undefined`:

- `reattachOnStartup` (`src/extension.ts`, the loop over `attachedSockets()`)
- `attach` (live branch)
- `rename` with `reflectProcessTitle` off (dispose and relaunch `-a`)

`sessionCwd(session)` (used by `restart` and New Session Here) resolves the
pids on the socket via `resolvePidsCommand`, takes the first one with a child
(the master's shell) and reads that child's cwd with `lsof`. It returns
`undefined` when nothing resolves.

VS Code (verified in the 1.150 workbench bundle) adds the naive cwd-detection
capability for Linux/macOS processes and shows `${cwdFolder}` in the tab
description when the cwd differs from the workspace folder or the workspace is
multi-root. Jono confirmed a restored tab reads `speakr-mcp  projects`: the
session name is the title and `projects` is the description, so fixing the
client's cwd is sufficient.

## Decisions

1. **One shared fresh-attach helper.** The three `-a` launch paths go through
   a single function that builds the `-a` args and resolves the cwd, so the
   integration test on `attach` covers the reattach and rename paths too
   (reattach needs a window reload, which the suite cannot drive).
2. **Resolve lazily, on the create-fresh branch only.** The cwd lookup execs a
   shell (pgrep + lsof). It must run only after `findTerminalForSocket` misses,
   so a click on an already-attached session costs nothing extra. How the
   lookup is deferred (a thunk parameter, splitting `showOrCreateTerminal`,
   etc.) is the builder's call.
3. **Order relative to the reap.** Either order is correct: the reap kills
   `-a` clients only, never the master or its shell, and `sessionCwd` reads the
   master's child. The builder may resolve before or after the reap.
4. **Fallback is silent.** An unresolved cwd passes `undefined` and logs
   nothing user-visible; today's behaviour is the fallback.
5. **`launchMaster` is untouched.** Create already has its cwd; the
   restart-in-place branch deliberately opens at the default (spec scenario
   "The previous working directory is not recovered").

## Risks

- Startup reattach is sequential, so each session adds one `sessionCwd` exec
  (tens of ms). Acceptable for a handful of sessions; not parallelised.
- `sessionCwd` reads the shell's *current* cwd, so a user who `cd`'d inside the
  session gets the folder they're in now. That is the intended behaviour.
