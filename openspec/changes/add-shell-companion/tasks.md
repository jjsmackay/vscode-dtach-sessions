## 1. Settle the stale-terminal signal (on the host, before any code)

- [x] 1.1 Attach a client from a throwaway terminal, then kill that terminal (not the client) so the client is orphaned; record `readlink /proc/<pid>/fd/0`, the `tty_nr` field of `/proc/<pid>/stat`, and `/proc/<pid>/fdinfo/0`
- [x] 1.2 Open new terminals until one is allocated the orphan's old `/dev/pts/N`; record the same fields and check whether the orphan is still distinguishable
- [ ] 1.3 Record the same fields for a live VS Code client and a live SSH client
- [x] 1.4 Choose the signal (design D5) and record the table in `design.md`; if no signal survives pts reuse, adopt the D5 fallback and update the `stale-client-reaping` delta to match

## 2. Shared stale-client rule in the extension

- [x] 2.1 Add a `/proc` helper in `src/provider.ts` returning live / gone / unknown for a client pid's terminal, per 1.4
- [x] 2.2 Rewrite `staleClientPids` in `src/extension.ts` to classify by that helper; unknown ⇒ live; drop the pid comparison with `findTerminalForSocket` (or keep it as a second condition under the D5 fallback)
- [x] 2.3 Confirm reap-on-attach, Reap Stale Clients and Reap All Stale Clients all go through the new rule, and `killOne` is unchanged

## 3. `dts` companion

- [x] 3.1 `scripts/dts.py`: config loading (file → `DTS_*` → defaults, `~` expansion)
- [x] 3.2 Session listing: prefix/suffix filter, display name, hash, `/proc/net/unix` liveness matched on `_<hash>.dtach` suffix (hashless: absolute path or basename), attached = any live `-a` client
- [x] 3.3 Status read with `effectiveState` semantics (120 s decay for `working`/`tool`, dead ⇒ none)
- [x] 3.4 `new`: `-C`/`--cwd <dir>` (`~` expansion, error and no socket if missing), fresh hash with collision retry, `dtach -n` in that dir, wait for bind, `dtach -p` the startup command; fallback to `bash -c` if `-p` is unsupported; `-a` flag
- [x] 3.5 `a`: name resolution (ask on duplicates), reap by the rule from 1.4, restart in place when dead with the one-line notice, `exec` into `dtach -a`
- [x] 3.6 `kill`: confirm (`-y` skips), `SIGKILL` master and clients excluding `dts`'s own pid and children, remove socket and status file
- [x] 3.7 No-argument picker: numbered menu, "+ new" entry, stdlib only
- [x] 3.8 `dts --help`, and clear errors for dtach not found / no sessions / unknown name

## 4. Install and config in the extension

- [x] 4.1 Install Shell Companion / Uninstall Shell Companion commands in `package.json` and `src/extension.ts`
- [x] 4.2 Config writer for the five keys; call it from Install and from `onDidChangeConfiguration` while our `~/.local/bin/dts` is installed
- [x] 4.3 Install message with the `PATH` line to add; no shell rc edits
- [x] 4.4 Confirm `scripts/dts.py` is packaged in the `.vsix`

## 5. Docs

- [x] 5.1 `README.md`: companion usage, a Termux:Widget one-tap example (`ssh <host> '~/.local/bin/dts new <name> -C <dir>'` — full path, since a non-interactive SSH command may not load `.bashrc`), the shared-winsize caveat, acceptance checks from section 6
- [x] 5.2 `AGENTS.md` Gotchas: the on-disk contract both front ends honour, the stale-terminal rule and why the pid comparison went, why `dtach -p` over `bash -c`

## 5a. Review fixes

- [x] 5a.1 Count `-A`/`-c` processes on a pts as clients (both front ends): `dts ls` showed a VS Code-attached session as unattached and reaping skipped its client
- [x] 5a.2 Stuck needs every one of 5 samples over 2 s; the extension spares its own window's live terminals
- [x] 5a.3 `dts a` restart: unlink only if the socket's inode is unchanged since listing; if `dtach -n` finds a live master, attach to it
- [x] 5a.4 Session hash unique across `socketDir` (sockets and status files), in both front ends
- [x] 5a.5 Config writer joins multi-line values with `; `
- [x] 5a.6 `dts`: `OSError` prints a `dts:` message; empty `socketDir`/`dtachPath` fall back to defaults

## 6. Verification

- [x] 6.1 `npm run compile` clean
- [x] 6.2 `dts new x -C <dir>` over non-interactive SSH → shell cwd is `<dir>`, SSH returns, session is live and running the startup command, appears in the sidebar, the Claude status badge updates, and it's reachable from the Claude app
- [ ] 6.3 Sidebar-created session → listed by `dts ls` with matching run-state
- [ ] 6.4 Attach from VS Code while a Termux client is live → the Termux client survives; attach from `dts` while a VS Code client is live → VS Code survives
- [x] 6.5 Orphan a client (kill its terminal) → next attach from either front end reaps it and doesn't land on a blank screen, including after pts reuse
- [x] 6.6 `kill -9` a master → `dts ls` shows it dead with no run-state; `dts a` restarts it in place under the same hash
- [ ] 6.7 Rename a live session from the sidebar → `dts ls` shows it live; `dts a` attaches without restarting
- [x] 6.8 `dts kill -y` on a dead session → socket and status removed, `dts` exits normally
- [ ] 6.9 Change `startupCommand` in settings → config file updates; Uninstall leaves sockets, status and hook untouched
