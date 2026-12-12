# Tasks

## 1. Forwarder

- [x] 1.1 `resolve(event, payload, markers)`: Stop returns `{"state": "waiting"}` when any `splitlines()` line of `payload["last_assistant_message"]` (a string), after `lstrip()` and with U+FE0F removed, starts with a marker (stripped, U+FE0F removed, blanks dropped); otherwise `{"state": "done"}`. Other events unchanged; verify by 3.1
- [x] 1.2 `main()`: for Stop only, load `<status_dir>/ask-markers.json` (`{"markers": [...]}`); missing file, bad JSON, non-list or non-string entries → `[]`; pass to `resolve`; still never raise; verify by 3.1

## 2. Extension

- [x] 2.1 `package.json`: `dtachSessions.claudeAskMarkers`, `"scope": "machine"`, `type: array`, `items: {type: string, minLength: 1}`, default `[]`; description says empty is off, gives `["🟨"]` as an example, and that the status hooks must be installed (re-run Install after upgrading). Also revise the `showClaudeStatus` description where it describes `waiting`
- [x] 2.2 `provider.ts`: `writeAskMarkers(socketDir, markers)` — mkdir `status/`, write `ask-markers.json.tmp.<pid>` then rename to `ask-markers.json`, best-effort (swallow errors); read the setting in `config()`
- [x] 2.3 `extension.ts`: call it in `activate()` (independent of `showClaudeStatus`) and from an `onDidChangeConfiguration` listener that fires when `dtachSessions.claudeAskMarkers` or `dtachSessions.socketDir` changes; do not re-root `watchClaudeStatus`; verify `npm run compile`

## 3. Tests

- [ ] 3.1 `30-hooks.test.ts`: add the forwarder cases listed in design.md § Proof, using the per-case procedure there (delete status file, Global config update, poll marker file, run bundled forwarder under `dtach -n …/probe_abc123.dtach`, poll status file, wait for the probe socket to go; restore setting in `afterEach`); verify `xvfb-run -a npm test` passes, and that the `waiting` cases fail against the unmodified forwarder

## 4. Docs

- [ ] 4.1 README: the bell now means a permission block **or** a marked ask (fix the "permission block and nothing else" wording); document `claudeAskMarkers`; add the manual check from design.md § Proof to § Verifying a build; add `python3` to the § Verifying a build apt line
- [ ] 4.2 CONTRIBUTING § Shared contracts: `status/ask-markers.json` (`{"markers": [...]}`, written by the extension, read by the forwarder) lands on both sides in one PR
- [ ] 4.3 AGENTS.md: update the forwarder event→state gotcha for the Stop marker rule and the mirrored file
- [ ] 4.4 CHANGELOG `Unreleased`: the feature, plus "re-run Install Claude Status Hooks to pick up the new forwarder"
