# Rulings

1. Same-named terminals: never colour a tab on a name match, even where the sidebar row matches by name.
2. Turning on `showClaudeStatus` mid-session: leave it needing a window reload, and document it. `colorTerminalTabs` applies straight away.
3. VS Code's own tab colours (such as a disconnected terminal): accept that ours wins.
4. Remote-SSH check: a person runs it before merge. It doesn't block the build; the PR body lists it as not verified.
5. Turning `showClaudeStatus` off: clear tab colours at once, not at the next refresh. Turning it on still needs a reload for live updates (ruling 2).
