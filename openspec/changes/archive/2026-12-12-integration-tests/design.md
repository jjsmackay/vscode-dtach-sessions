# Design

## Context

See proposal.md for why. Constraints that shape the approach:

- The extension talks to the host through `/proc`, `lsof`, `pgrep` and the
  `dtach` binary, so the suite has to run on Linux with those present. Mocking
  them would test the mocks; the bugs this repo has shipped (liveness after
  rename, wedged clients, restart-in-place) all lived in the host interaction.
- `CLAUDE_DIR` and `HOOK_PATH` in `src/extension.ts` are computed from
  `os.homedir()` at module load, and the default `socketDir` is
  `~/.dtach-sessions`. Isolation therefore has to happen before the extension
  host starts, not by setting config mid-test.
- `activate()` keeps the `DtachTreeProvider` in a local. The armed-row slot
  and the terminal registry live in that instance, so a test cannot build its
  own provider and see the same state.
- Every row command accepts `SessionItem | DtachSession`, so tests can pass
  either a row from `getChildren()` or a session object.
- The folder picker (`openInFolder`) uses `createQuickPick`, not
  `showQuickPick`.

## Goals / Non-Goals

**Goals:**
- One command (`npm test`) that runs the automatable README checks on a Linux
  box with a virtual display, in minutes, with no human input.
- Tests that cannot touch the developer's real sessions, Claude settings or
  hook install.
- The same suite in CI on every PR.

**Non-Goals:**
- Visual checks: icon colours, label dimming, selection wash, tab titles.
- Window reload and full restart (check 6): a reload tears down the extension
  host the test runs in. Stays manual.
- Native terminal behaviour (check 8, drag-select and copy).
- Remote-SSH: the suite runs a local desktop VS Code on Linux. The extension
  is `extensionKind: workspace`, which behaves the same on a local Linux host.
- Unit tests for pure helpers or the Python forwarder's `resolve()`. Worth
  doing later; not this change.

## Decisions

### Real VS Code via `@vscode/test-electron`, mocha runner
The standard harness for extension tests: downloads a VS Code build, starts it
with `--extensionDevelopmentPath` and `--extensionTestsPath`, and runs mocha
inside the extension host. Alternatives: driving VS Code in a browser
(`code serve-web` plus Claude in Chrome) or desktop computer use. Both are
slower, flaky on timing, and need a human-grade agent in the loop for every
run. `@vscode/test-cli` was considered too; it wraps the same thing with a
config file, and the plain runner gives direct control over env and launch
args, which isolation needs.

### Isolation by a throwaway `HOME` for the whole VS Code instance
`runTest.ts` creates a temp directory and launches VS Code with
`extensionTestsEnv: { HOME: <tmp> }` (applied to the whole VS Code process, so the pty host and the shells it spawns see it too), plus `--user-data-dir` and
`--extensions-dir` under it and `--disable-extensions` (other extensions
off). Everything derived from the home directory lands in the temp tree:
default `socketDir`, `~/.claude/settings.json`, `~/.dtach-sessions/hook`.
The runner deletes the tree at the end and kills any dtach process whose
command line contains it, so a failed test cannot leave masters running.

Rejected: setting `dtachSessions.socketDir` per test. It isolates sockets but
not `CLAUDE_DIR`/`HOOK_PATH`, and a missed setting would hit real sessions.

Each test gets a unique session name prefix, and an `afterEach` kills every
session in the socket directory, so tests do not depend on order.

### Test seam: `activate()` returns `{ provider }`
Tests read rows via
`vscode.extensions.getExtension('CleverMonkey.dtach-sessions').exports.provider`.
This is the smallest change that exposes the live instance. Nothing reads the
exports outside tests. Rejected: a hidden `dtachSessions._testProvider`
command (pollutes the command registry, and still needs a return value).

### Prompts stubbed with sinon on the shared `vscode` API object
Tests compile into `out/test/`, inside the extension folder, so the extension
host hands them the same `vscode` API instance as the extension. `sinon.stub`
on `vscode.window.showInputBox`, `showWarningMessage` and
`showInformationMessage` then intercepts the extension's calls. For the folder
picker, wrap `createQuickPick` to capture the real instance, assert on its
`items`, then set `value` or `activeItems` and run
`workbench.action.acceptSelectedQuickOpenItem`.

### Assertions on two layers
- Tree: `provider.getChildren()` rows, reading `label`, `description`,
  `tooltip`, `contextValue` (attach state, `dtachConfirm-*` arming).
- Host: socket files in the temp `socketDir`, `pgrep -f _<hash>.dtach`,
  `readBoundSockets()` for liveness, files under `status/` (and `lineage/` once
  `fork-session` lands), marker files written by `startupCommand`.

Waits use a `waitFor(predicate, timeoutMs)` poll rather than fixed sleeps.
The arm timeout check takes the real 5 s; `ARM_TIMEOUT_MS` stays a constant.

### Coverage map (README "Verifying a build")
- 1 create: covered (socket path, row, relative age in description).
- 2 attach: partly. Terminal exists, its pid is a dtach `-a` client of the
  socket, row `contextValue` is `dtachSession-attached`. Green icon is manual.
- 3 `startupCommand`: covered, with `startupCommand` set to
  `touch <tmp>/marker-<name>`.
- 4 rename: covered (socket renamed with the same hash, row relabelled,
  master still bound). Tab relabel is manual.
- 5 kill after rename: covered (no process for the hash, socket gone).
- 6 reload and restart reattach: manual.
- 7 multi-kill and Kill All: covered (modal stubbed to confirm, all gone; a
  second run with the modal dismissed leaves everything).
- 8 terminal selection and copy: manual.
- 9 dead master: covered (`pkill -9`, row still listed, a fabricated `waiting`
  status no longer shows, attach rebinds the same `_<hash>.dtach`, the notice
  fires, and no warning mentions `dtachSessions.dtachPath`).
- 10 open in folder: covered through the captured QuickPick.
- 11 inline confirm: covered (arm, cancel, 5 s timeout, re-arm moves to
  another row, confirm kills, rename while armed then confirm acts on the
  renamed session).
- 12-15 fork: covered if `fork-session` is on `main` when this is applied. A
  stub `claude` script on the test `PATH` records its argv to a file, status
  files are fabricated with `session_id`, `transcript_path` and `cwd`, and
  tests assert on the recorded argv, the new row's `⑂` lineage, and the
  refusal messages.
- Extra, not in the README: Install and Uninstall Claude Hooks against the
  temp `~/.claude/settings.json` (merge is idempotent, uninstall leaves other
  hooks alone).

### CI: a separate `test.yml`
Runs on `pull_request` and on push to `main`, `ubuntu-latest`, matrix over
VS Code `1.90.0` (the engine floor) and `stable`. Steps: `apt-get install
dtach xvfb`, `npm ci`, `xvfb-run -a npm test`. Caches `.vscode-test/`.
Release stays as is; it does not gate on tests, since the PR that bumped the
version already ran them.

## Risks / Trade-offs

- [Terminal timing under xvfb is slow or flaky] → every wait is a
  `waitFor` with a generous timeout (10 s); CI (only) retries a failed spec once via
  mocha `retries(1)`, and a flaky test is fixed or demoted to the manual list,
  not left retrying.
- [`sinon` stubs miss if the API object is not shared] → the first test
  asserts a stubbed `showInputBox` is hit by `dtachSessions.create`. If that
  ever fails, fall back to passing the answers through the exports seam.
- [Download of VS Code builds in CI] → cached; the 1.90.0 build is fixed.
- [Local runs need packages the dev host lacks] → documented in README; the
  test runner fails fast with a clear message when `xvfb-run` or `dtach` is
  missing.
- [A crashed run leaves dtach masters] → the runner's cleanup kills by the
  temp path, and sockets live under a temp `HOME`, so leftovers never show in
  the real sidebar.

## Migration Plan

Additive. Rollback is deleting `src/test/`, the workflow and the `test`
script; the one-line `activate()` return is harmless to leave.

## Open Questions

- Whether to make the CI job a required status check on `main`. Decide after a
  week of runs shows it is not flaky.
