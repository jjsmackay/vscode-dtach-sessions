# Design

## Why and goal

The amber bell (`waiting`) is the panel's "needs you" signal, and the activity-bar badge counts it. Today only a tool-permission `Notification` raises it, so it rarely lights. The common block is a turn that *ends on a question*, and the forwarder records that as `done`, the same as a turn that needs nothing. The root cause: `resolve()` in `scripts/claude-status-hook.py` maps `Stop` to `done` unconditionally and never looks at what Claude said.

Goal: when a turn's final message flags an ask with a configured marker at the start of a line, the row shows the bell and the badge counts it, until the next prompt. Claude Code's default output has no such marker, so the default marker list is empty and the feature is opt-in (e.g. `["🟨"]` for an output style that uses one).

## Non-goals

- Detecting asks without an explicit marker (question marks, heuristics, an LLM).
- Terminal tab icons. VS Code has no API to change them after creation; that was settled earlier.
- Any change to `Notification` handling: `permission_prompt` still raises `waiting`, and `idle_prompt` still never does.
- Decay of `waiting`, which still never decays (`session-status` spec).
- Subagent stops (`SubagentStop` is not registered by Install).
- A Stop that another Stop hook blocks: our forwarder has already written its state, so a marked ask can show the bell while Claude continues, until the next PreToolUse or Stop. `done` already has this flaw; accepted. `stop_hook_active` is not consulted.
- Re-rooting `watchClaudeStatus` on a `socketDir` change (pre-existing), or refreshing a marker file left in an old socket dir.
- Markdown-aware matching: a marker at the start of a line inside a code fence counts; `> 🟨` and `**🟨**` don't.
- Auto-reinstalling the forwarder on upgrade. The user still re-runs **Install Claude Status Hooks**, as for any forwarder change (AGENTS.md).

## Facts

- **Verified** (live probe, Claude Code 2.1.346, Stop hook dumping stdin): the Stop payload carries `last_assistant_message` as a string holding the final message's full text (`'hello\n🟨 test ask'`), alongside `transcript_path`, `hook_event_name` and `stop_hook_active`.
- **Verified** (same probe): the transcript's final `assistant` record is already on disk when Stop fires.
- **Verified** (`scripts/claude-status-hook.py`): `resolve(event, payload)` is pure, and `main()` parses stdin JSON for every event, so the payload is already in hand at Stop.
- **Verified** (`src/provider.ts` `readStatuses`): a `.json` in `status/` without `state`/`ts` is skipped, so a non-status file there is harmless to the reader.
- **Verified** (`src/extension.ts` `activate`): `watchClaudeStatus` watches the status directory. Writing the marker file there causes one extra refresh, which is harmless.
- **Verified** (`src/extension.ts`): there is no `onDidChangeConfiguration` listener today, so this change adds the first one.
- **Verified** (`.github/workflows/test.yml`, `30-hooks.test.ts`): CI runs the integration suite on ubuntu with dtach. Today no test executes the forwarder itself.
- **Assumed**: `python3` is present on CI's ubuntu runner (standard image).

## Constraints and invariants

- A hook never disrupts Claude: it always exits 0, and every failure falls back to today's behaviour (`claude-status-hooks` spec; forwarder docstring).
- The forwarder is stand-alone, with no VS Code config knowledge (AGENTS.md architecture).
- Status file format and state rules land on both sides in one PR (CONTRIBUTING § Shared contracts). The record shape is unchanged (`{"state":"waiting","ts":…}`), so `provider.ts` needs no reader change.
- `waiting` means genuinely blocked on the user (`session-status` spec). A marked ask is such a block; a plain finished turn is not.
- Owners: the forwarder owns the state decision; the extension owns the marker list and the mirror file; `provider.ts` owns reading status.
- Public repo: no private names or paths (CONTRIBUTING § Secrets).

## Decisions

**Message source: `last_assistant_message` only (decided).** If it isn't a non-empty string, the result is `done`. Rejected: a transcript-tail fallback. The transcript is an undocumented format, and the field is verified present on the installed Claude. Older Claude versions simply get today's behaviour.

**Match: line-anchored.** Lines come from `splitlines()`. A line counts when, after `lstrip()`, it begins with a marker. U+FE0F is removed from both markers and message before comparing (decided). Markers are stripped, and empty or blank ones are dropped, so `[""]` can't match every line. A marker inside prose, a list item (`- 🟨 …`) or after other text doesn't count. Every line is scanned, because the output style that motivated this puts the 🟨 section last.

**Marker transport: a mirrored file.** The setting is `"scope": "machine"` (decided), so a workspace can't override a file every window on the host shares. Its schema is `items: {type: string, minLength: 1}` and its default is `[]` (decided). The extension writes `<socketDir>/status/ask-markers.json` (`{"markers": [...]}`) atomically, via a temp file `ask-markers.json.tmp.<pid>` that never ends in `.json`. It always writes, best-effort, whether or not `showClaudeStatus` is on (decided). Uninstall leaves the file, which the extension owns. It does this on activation and on `onDidChangeConfiguration` affecting `dtachSessions.claudeAskMarkers` or `dtachSessions.socketDir`. The forwarder derives the same directory from the socket it found. A missing or malformed file, a non-list, or non-string entries all mean no markers, which is today's behaviour. Rejected: passing markers as hook argv in `~/.claude/settings.json`, because a setting change would then silently need a reinstall.

**`resolve` stays pure.** It becomes `resolve(event, payload, markers)`, reading the message from `payload`. `main()` loads the marker file for `Stop` only, so other events cost nothing extra.

## Proof

- **Integration (CI), in `30-hooks.test.ts`.** Each case runs the *bundled* forwarder for real: `dtach -n <SOCKET_DIR>/probe_abc123.dtach sh -c 'python3 <bundled> Stop < <payload>'`. The `/proc` walk then finds a genuine master; this was checked by a scratchpad probe. Each case:
  1. deletes `status/abc123.json` first;
  2. sets the marker list with `config.update(..., ConfigurationTarget.Global)`, since the test host opens no folder;
  3. polls until the marker file shows the new list;
  4. runs the forwarder;
  5. polls for `status/abc123.json` to reappear;
  6. waits for the probe socket to go before the next case.

  `afterEach` restores the setting. Cases (marker list → final message → expected):
  - default `[]` → `🟨 ask` → `done`
  - `["🟨"]` → `intro\n🟨 ask` → `waiting`
  - `["🟨"]` → `see 🟨 below` → `done`
  - `["🟨"]` → `- 🟨 x` → `done`
  - `["🟨"]` → payload without `last_assistant_message` → `done`
  - `["", " "]` → `anything` → `done`
  - `["⚠️"]` → `⚠ check` → `waiting`
  - `["❓"]` → `❓ ok?` → `waiting`
  - `showClaudeStatus` false, then set markers → the marker file is still rewritten
- **Manual (README § Verifying a build, new numbered check):** on a Remote-SSH host, with markers `["🟨"]` and hooks re-installed:
  - a turn ending in a 🟨 line shows the amber bell and bumps the badge;
  - a plain turn shows `done`;
  - the next prompt clears the bell.
