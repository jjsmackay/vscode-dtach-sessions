import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as crypto from 'crypto';
import { exec } from 'child_process';
import {
  DtachTreeProvider,
  DetachedRowDecorations,
  DtachSession,
  readBoundSockets,
  socketIsBound,
  SessionItem,
  SortBy,
  config,
  findTerminalForSocket,
  registerTerminal,
  unregisterTerminal,
  rekeyTerminal,
  hashOf,
  statusDir,
  removeStatus,
  removeLineage,
  writeLineage,
  readStatus,
  readStatuses,
  statusFor,
  statusLabel,
} from './provider';

const SHELL = process.env.SHELL || '/bin/bash';

// Used to relabel the dtach process via `exec -a` (a bash builtin) so the tab's
// fallback name reads the session, not "dtach". Absent on some minimal hosts;
// we fall back to launching dtach directly there.
const HAS_BASH = fs.existsSync('/bin/bash');

// Persisted, ordered list of the sockets attached in this window. Attach
// terminals are transient (VS Code neither revives them after a restart nor
// reconnects them after a reload — a revived one is a plain shell posing as the
// session), so this list is how activation knows what to reattach. Lives in
// workspaceState: per-window, like the terminals it stands for. An entry leaves
// only on an explicit end of attachment (tab closed, detach, kill, client exit),
// never when the window itself goes away — see onDidCloseTerminal.
const ATTACHED_KEY = 'dtachSessions.attachedSockets';
// Pre-transient key (socket -> pid). Read once on activate to seed the list.
const LEGACY_PID_MAP_KEY = 'dtachSessions.socketPids';
let mementoState: vscode.Memento | undefined;

function attachedSockets(): string[] {
  return mementoState?.get<string[]>(ATTACHED_KEY, []) ?? [];
}

function setAttachedSockets(sockets: string[]): void {
  void mementoState?.update(ATTACHED_KEY, sockets);
}

function markAttached(socket: string): void {
  const list = attachedSockets();
  if (!list.includes(socket)) {
    setAttachedSockets([...list, socket]);
  }
}

function markDetached(socket: string): void {
  const list = attachedSockets();
  if (list.includes(socket)) {
    setAttachedSockets(list.filter((s) => s !== socket));
  }
}

/** Re-point an entry at a renamed socket, keeping its place in the order. */
function rekeyAttached(oldSocket: string, newSocket: string): void {
  setAttachedSockets(attachedSockets().map((s) => (s === oldSocket ? newSocket : s)));
}

// Creation time of each terminal WE created (keyed by the terminal itself), for
// the launch-failure heuristic. A terminal that dies within this window of its
// creation looks like dtach failing to launch. VS Code fires onDidCloseTerminal
// for both launch paths (bash `exec` exiting 127, and a bad direct shellPath),
// so the fast close is the only trustworthy signal — an extension-host PATH
// probe would false-negative because the host does not source .bashrc (see the
// change design, decision D1). Only terminals created in this activation carry a
// stamp, so one carried over from before activation never warns.
const LAUNCH_FAIL_WINDOW_MS = 1500;
const terminalCreatedAt = new Map<vscode.Terminal, number>();

/** Record a freshly created terminal: in-memory registry + persisted attached list. */
function trackTerminal(socket: string, term: vscode.Terminal): void {
  registerTerminal(socket, term);
  markAttached(socket);
  terminalCreatedAt.set(term, Date.now());
}

/**
 * If a closing terminal is one we created that died within the fast-close
 * window, warn that dtach likely failed to launch and offer to open the
 * dtachSessions.dtachPath setting. Always clears the terminal's creation stamp.
 * Keys on ownership + timing only (not exit code): the direct launch path may
 * report no code, and a genuine session lives far longer than the window, so a
 * normal exit, Kill, detach, or pre-activation terminal never trips it.
 */
function maybeWarnLaunchFailure(term: vscode.Terminal): void {
  const created = terminalCreatedAt.get(term);
  terminalCreatedAt.delete(term);
  if (created === undefined || Date.now() - created >= LAUNCH_FAIL_WINDOW_MS) {
    return;
  }
  const { dtachPath } = config();
  void vscode.window
    .showWarningMessage(
      `dtach Sessions: the session terminal closed immediately — dtach could not launch. Check the dtachSessions.dtachPath setting (currently "${dtachPath}").`,
      'Open Settings'
    )
    .then((choice) => {
      if (choice === 'Open Settings') {
        void vscode.commands.executeCommand('workbench.action.openSettings', 'dtachSessions.dtachPath');
      }
    });
}

/**
 * One-off migration from the pre-transient socket->pid map: its keys are exactly
 * the sockets that were attached in this window, so they seed the attached list.
 * The terminals restored under the old scheme can't be matched (no pid map any
 * more); the reattach's stale-client reap kills their clients, since their pids
 * aren't among this window's live terminals.
 */
async function migrateLegacyPidMap(): Promise<void> {
  const legacy = mementoState?.get<Record<string, number>>(LEGACY_PID_MAP_KEY);
  if (!mementoState || !legacy) {
    return;
  }
  const list = attachedSockets();
  await mementoState.update(ATTACHED_KEY, [
    ...list,
    ...Object.keys(legacy).filter((s) => !list.includes(s)),
  ]);
  await mementoState.update(LEGACY_PID_MAP_KEY, undefined);
}

/**
 * Reattach the sessions this window had attached when it last closed or
 * reloaded. Only sessions that still exist and have a live master: reattach must
 * never start a process (a restart would replay startupCommand on every host
 * reboot), so a dead or vanished entry is pruned and left for the user to click.
 * Goes through the ordinary fresh-attach path — reap included, since a client
 * can outlive its window on an SSH drop — but without taking focus. Sequential,
 * so one socket's reap and processId resolution finish before the next starts.
 */
async function reattachOnStartup(provider: DtachTreeProvider): Promise<void> {
  await migrateLegacyPidMap();
  const { reattachOnStartup: enabled, redrawMethod, dtachPath } = config();
  if (!enabled) {
    return;
  }
  const bySocket = new Map(provider.listSessions().map((s) => [s.socket, s]));
  for (const socket of attachedSockets()) {
    const session = bySocket.get(socket);
    if (!session || !session.alive) {
      markDetached(socket);
      continue;
    }
    const args = ['-a', session.socket, ...redrawArgs(redrawMethod)];
    await showOrCreateTerminal(session, args, dtachPath, undefined, true, false);
  }
  provider.refresh();
}

function redrawArgs(redraw: string): string[] {
  return redraw && redraw !== 'none' ? ['-r', redraw] : [];
}

/** Single-quote a string for safe use inside a shell command. */
function shellEscape(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Escape regex metacharacters so a path matches literally in pgrep -f. */
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A fresh 6-hex-char rename-invariant session id. */
function sessionHash(): string {
  return crypto.randomBytes(3).toString('hex');
}

/**
 * dtach creates the socket file asynchronously after its process starts, so an
 * immediate refresh misses it. Poll briefly until the socket appears, then
 * refresh; give up (and refresh anyway) after ~3s.
 */
function refreshWhenReady(provider: DtachTreeProvider, socket: string): void {
  let tries = 0;
  const tick = (): void => {
    // Poll liveness, not existence. On the restart-in-place path the socket FILE
    // is precisely what survived the dead master, so an existence probe passes
    // instantly and would refresh before dtach has re-bound — leaving the row
    // reading dead, with its Claude status suppressed, until the next refresh.
    // Boundness is the condition both callers actually wait for. An unreadable
    // table makes liveness unknowable, so refresh and move on.
    const bound = readBoundSockets();
    if (!bound || socketIsBound(bound, socket) || ++tries >= 15) {
      provider.refresh();
      return;
    }
    setTimeout(tick, 200);
  };
  tick();
}

/**
 * Show the terminal already attached to this session if one is open; otherwise
 * launch a fresh dtach terminal with the given args. Returns the new terminal,
 * or undefined when an existing one was reused.
 *
 * When `reapOnCreate` is set (the attach path), any stale clients on the socket
 * are reaped — and the reap awaited — before the fresh client is created, so the
 * new client is the sole one on the master and redraws cleanly. Reuse of an
 * existing terminal skips the reap entirely.
 */
async function showOrCreateTerminal(
  session: { name: string; socket: string },
  args: string[],
  dtachPath: string,
  cwd?: string,
  reapOnCreate = false,
  show = true
): Promise<vscode.Terminal | undefined> {
  const existing = findTerminalForSocket(session);
  if (existing) {
    if (show) {
      existing.show();
    }
    return undefined;
  }
  if (reapOnCreate && config().reapStaleClientsOnAttach) {
    await reapStaleClients(session);
  }
  // With reflectProcessTitle off, pin the session name as the tab title.
  //
  // With it on, omit the API name so the attached program's title drives the tab
  // (VS Code honours an escape-set title only from a process it detects as an
  // agent CLI, so we cannot seed one ourselves — the shell/dtach would be
  // ignored). Until the program emits its title, VS Code falls back to the
  // process name, which is "dtach". So launch dtach with argv[0] set to the
  // session name via bash `exec -a` (VS Code reads argv[0] for that fallback):
  // the tab reads the session name instead of "dtach", and the program's own
  // title takes over once it sets one. The socket stays a standalone, dtach
  // arg so socketFromTerminal still matches it. Where bash is unavailable we
  // launch dtach directly and accept the "dtach" fallback.
  const reflect = config().reflectProcessTitle;
  let options: vscode.TerminalOptions;
  if (!reflect) {
    options = { name: session.name, shellPath: dtachPath, shellArgs: args, cwd };
  } else if (HAS_BASH) {
    options = {
      shellPath: '/bin/bash',
      shellArgs: ['-c', 'exec -a "$0" "$@"', session.name, dtachPath, ...args],
      cwd,
    };
  } else {
    options = { shellPath: dtachPath, shellArgs: args, cwd };
  }
  // Transient: VS Code must neither revive this terminal after a restart (it
  // would replay the scrollback into a plain shell that merely looks like the
  // session) nor reconnect it after a reload. reattachOnStartup brings the
  // session back instead, with its launch args intact.
  options.isTransient = true;
  const term = vscode.window.createTerminal(options);
  trackTerminal(session.socket, term);
  if (show) {
    term.show();
  }
  return term;
}

/**
 * Launch a dtach master on `session.socket` with `-A` and replay the configured
 * startup command into its terminal. The one place that knows the master arg
 * vector (`-A`, the redraw args, the trailing SHELL) and that a fresh master
 * needs `startupCommand` — shared by the create path and by attach's
 * restart-in-place branch, which are otherwise line-for-line identical.
 *
 * Neither caller reaps: a brand-new socket has no pre-existing clients, and a
 * socket whose master is gone cannot have any either. Returns undefined when an
 * existing terminal for the socket was reused instead, so no master was launched
 * and no startup command ran.
 *
 * `command`, when given, is sent INSTEAD of `startupCommand` (Fork Session's
 * fork command must not be preceded by a second `claude`). It goes through the
 * shell as text, like `startupCommand`, so the interactive PATH resolves it and
 * the session falls back to a shell when it exits.
 */
async function launchMaster(
  session: { name: string; socket: string },
  cwd?: string,
  command?: string
): Promise<vscode.Terminal | undefined> {
  const { redrawMethod, dtachPath, startupCommand } = config();
  const args = ['-A', session.socket, ...redrawArgs(redrawMethod), SHELL];
  const term = await showOrCreateTerminal(session, args, dtachPath, cwd);
  const text = command ?? startupCommand;
  if (term && text) {
    term.sendText(text, true);
  }
  return term;
}

/**
 * Attach to a session, or restart it in place when its socket outlived its
 * master (host reboot, OOM kill, `kill -9`). `dtach -a` on such a socket exits
 * within milliseconds with `Connection refused` AND a success status, so it
 * lands inside the fast-close window and would be misreported as a
 * `dtachSessions.dtachPath` problem; branching before any terminal is created
 * both avoids the doomed terminal and leaves that warning meaning what it says.
 *
 * The restart re-binds the SAME socket path with `-A`, so the session keeps its
 * display name and its `_<hash>` rename-invariant id — and with them its status
 * file and its socket-to-pid registry key. It is deliberately not routed through
 * `restart`, which mints a fresh hash and socket and would orphan both. The
 * scrollback died with the master and cannot be recovered either way, so the
 * restart reports itself rather than asking: there is no choice to offer. The
 * old shell's cwd went with the process too, so the terminal opens at the
 * default — unlike `restart`, which can read cwd off a still-live process.
 */
async function attach(provider: DtachTreeProvider, session: DtachSession): Promise<void> {
  if (!session.alive) {
    const term = await launchMaster(session);
    if (term) {
      refreshWhenReady(provider, session.socket);
      void vscode.window.showInformationMessage(
        `dtach Sessions: "${session.name}" was restarted — its dtach process was gone ` +
          `(the host restarted, or it was killed), so the previous output is lost.`
      );
    }
    return;
  }
  const { redrawMethod, dtachPath } = config();
  const args = ['-a', session.socket, ...redrawArgs(redrawMethod)];
  await showOrCreateTerminal(session, args, dtachPath, undefined, true);
}

/** Turn an arbitrary string (e.g. a folder name) into a valid session name. */
function sanitizeName(raw: string): string {
  return raw.trim().replace(/[/\s]+/g, '-');
}

/** A family sibling's name is the base plus this suffix pattern — shared by
 * `sessionFamily` (matching) and `familyBase` (stripping) so the numeric-suffix
 * convention lives in one place. */
const FAMILY_SUFFIX = '-\\d+';

/** Sessions in `base`'s name family: `base` itself and any `base-N` numeric
 * siblings, in `sessions`' given order (callers pass listSessions()'s
 * newest-first order through unchanged). Deliberately broader than
 * `uniqueName`'s own generation range (which only ever mints `-2`, `-3`, ...):
 * a sibling can also arise from a manual create or rename, so family
 * membership matches any numeric suffix, not just the ones `uniqueName` would
 * pick next. */
function sessionFamily(sessions: DtachSession[], base: string): DtachSession[] {
  const suffixed = new RegExp(`^${escapeRegex(base)}${FAMILY_SUFFIX}$`);
  return sessions.filter((s) => s.name === base || suffixed.test(s.name));
}

/** The family base of a display name: the name with a trailing `-N` numeric
 * suffix removed, matching `sessionFamily`'s notion of membership. So the base
 * of both `api` and `api-2` is `api` — cloning a sibling rejoins the family
 * (`api-2` → `api-3`) rather than nesting (`api-2-2`). */
function familyBase(name: string): string {
  return name.replace(new RegExp(`${FAMILY_SUFFIX}$`), '');
}

/** Return `base`, or `base-2`, `base-3`, ... — the first display name that is free. */
function uniqueName(existing: Set<string>, base: string): string {
  if (!existing.has(base)) {
    return base;
  }
  let n = 2;
  while (existing.has(`${base}-${n}`)) {
    n++;
  }
  return `${base}-${n}`;
}

/** Shared input validation for create and rename. */
function validateName(value: string, taken?: Set<string>): string | undefined {
  if (value.trim().length === 0) {
    return 'Name cannot be empty';
  }
  if (/[/\s]/.test(value)) {
    return 'Name cannot contain slashes or whitespace';
  }
  if (taken?.has(value)) {
    return `A session named "${value}" already exists`;
  }
  return undefined;
}

/**
 * Create a new session named `name` with a fresh hash id and launch it with
 * `dtach -A`. `cwd` sets the shell's working directory. Runs the configured
 * startup command in the new terminal, or `command` in its place when given.
 * Returns the new socket path, or undefined if the socket dir can't be made.
 */
async function createSession(
  provider: DtachTreeProvider,
  name: string,
  cwd?: string,
  command?: string
): Promise<string | undefined> {
  const { socketDir, socketPrefix } = config();
  try {
    fs.mkdirSync(socketDir, { recursive: true });
  } catch (err) {
    vscode.window.showErrorMessage(
      `dtach Sessions: cannot create socket directory ${socketDir}: ${(err as Error).message}`
    );
    return undefined;
  }
  // Embed a rename-invariant hash; regenerate on the rare same-name collision.
  let socket: string;
  do {
    socket = path.join(socketDir, `${socketPrefix}${name}_${sessionHash()}.dtach`);
  } while (fs.existsSync(socket));
  const term = await launchMaster({ name, socket }, cwd, command);
  if (term) {
    refreshWhenReady(provider, socket);
  }
  return socket;
}

/**
 * Create a NEW session named `name`, deduping the display name against current
 * sessions: if it's taken, bump a digit (`name-2`, `name-3`, …) so the tree
 * never shows two identical labels. `cwd` sets the shell's working directory.
 *
 * When the name is bumped, `bumpNotice` builds the toast. It defaults to a
 * collision warning — right for a user-chosen name, where a bump means "the name
 * you asked for was taken". Callers whose bump is expected (a family create,
 * where the base always collides with its own source) pass a neutral message so
 * the routine feedback isn't framed as a surprise. `command` replaces
 * `startupCommand` (see `launchMaster`).
 */
async function createDeduped(
  provider: DtachTreeProvider,
  name: string,
  cwd?: string,
  bumpNotice: (finalName: string) => string = (finalName) =>
    `dtach Sessions: "${name}" already exists; created "${finalName}".`,
  command?: string
): Promise<void> {
  const taken = new Set(provider.listSessions().map((s) => s.name));
  const finalName = uniqueName(taken, name);
  if ((await createSession(provider, finalName, cwd, command)) && finalName !== name) {
    vscode.window.showInformationMessage(bumpNotice(finalName));
  }
}

/** The "+" command: prompt for a name and create a new session (display-name deduped). */
async function create(provider: DtachTreeProvider): Promise<void> {
  const name = await vscode.window.showInputBox({
    prompt: 'New dtach session name',
    validateInput: (value) => validateName(value),
  });
  if (!name) {
    return;
  }
  await createDeduped(provider, name);
}

// `role` (not `kind`) is the discriminant: vscode.QuickPickItem already has a
// `kind` field (QuickPickItemKind, for separators), which would collide.
type FolderPickItem =
  | (vscode.QuickPickItem & { role: 'attach'; session: DtachSession })
  | (vscode.QuickPickItem & { role: 'new' });

/** The "New session" row; its label previews the sanitised name that will be
 * created (not the raw input) so the row can't promise a name `sanitizeName`
 * would rewrite. `alwaysShow` keeps it visible under VS Code's value-filter. */
function newSessionItem(value: string): FolderPickItem {
  const name = sanitizeName(value);
  const label = name ? `$(add) New session "${name}"` : '$(add) New session';
  return { role: 'new', label, alwaysShow: true };
}

/**
 * Explorer right-click "Open in Detach Session": show a QuickPick offering
 * every session in the folder's name family (attach) plus a "New session"
 * entry seeded from the folder basename. The "New session" row is the active
 * default, so the prefilled name + Enter creates; attaching to a family member
 * is an explicit choice. The input stays editable; attach rows are marked
 * `alwaysShow` so VS Code's own value-filtering can't hide them as the user
 * types a custom new-session name (design D2).
 */
async function openInFolder(provider: DtachTreeProvider, uri?: vscode.Uri): Promise<void> {
  if (!uri) {
    await create(provider);
    return;
  }
  const base = sanitizeName(path.basename(uri.fsPath));
  const family = sessionFamily(provider.listSessions(), base);

  const { socketDir, showClaudeStatus } = config();
  const statuses = family.length && showClaudeStatus ? readStatuses(socketDir) : undefined;
  const attachItems: FolderPickItem[] = family.map((session) => ({
    role: 'attach',
    session,
    label: `$(plug) Attach: ${session.name}`,
    description: statusLabel(statusFor(session, statuses)),
    alwaysShow: true,
  }));

  const qp = vscode.window.createQuickPick<FolderPickItem>();
  qp.title = uri.fsPath;
  qp.placeholder = 'Session name';

  // Attach rows are offered above, but "New session" is the *active* row, so the
  // prefilled name + Enter creates by default (attaching is an explicit up-arrow
  // choice). Reassigning `items` resets the active row, so re-pin it on every
  // edit — otherwise Enter after typing would land on a leading attach row.
  const render = (value: string) => {
    const newItem = newSessionItem(value);
    qp.items = [...attachItems, newItem];
    qp.activeItems = [newItem];
  };
  qp.value = base;
  render(base);
  qp.onDidChangeValue(render);

  let attachTo: DtachSession | undefined;
  let newName: string | undefined;
  qp.onDidAccept(() => {
    const picked = qp.selectedItems[0];
    if (picked?.role === 'attach') {
      attachTo = picked.session;
      qp.hide();
      return;
    }
    if (picked?.role !== 'new') {
      return;
    }
    const name = sanitizeName(qp.value);
    if (!name) {
      // QuickPick has no InputBox-style validationMessage; keep the picker open,
      // surface create()'s own empty-name message as the item text, and keep it
      // active so a repeat Enter re-shows the error rather than attaching.
      const errorItem: FolderPickItem = {
        role: 'new',
        label: `$(error) ${validateName('')}`,
        alwaysShow: true,
      };
      qp.items = [...attachItems, errorItem];
      qp.activeItems = [errorItem];
      return;
    }
    newName = name;
    qp.hide();
  });
  await new Promise<void>((resolve) => {
    qp.onDidHide(resolve);
    qp.show();
  });
  qp.dispose();

  if (attachTo) {
    await attach(provider, attachTo); // listSessions is newest-first; family preserves that order
    return;
  }
  if (newName) {
    await createDeduped(provider, newName, uri.fsPath);
  }
}

/** Rename a session: move the socket (hash preserved) and relabel any open terminal. */
async function rename(provider: DtachTreeProvider, session: DtachSession): Promise<void> {
  const hash = hashOf(path.basename(session.socket));
  if (!hash) {
    vscode.window.showInformationMessage(
      'dtach Sessions: this session has no id in its socket name and cannot be safely renamed. Kill and recreate it instead.'
    );
    return;
  }
  const { socketDir, socketPrefix, redrawMethod, dtachPath, reflectProcessTitle } = config();
  const others = new Set(
    provider.listSessions().filter((s) => s.socket !== session.socket).map((s) => s.name)
  );
  const newName = await vscode.window.showInputBox({
    prompt: 'Rename dtach session',
    value: session.name,
    validateInput: (value) => validateName(value, others),
  });
  if (!newName || newName === session.name) {
    return;
  }
  const newSocket = path.join(socketDir, `${socketPrefix}${newName}_${hash}.dtach`);
  if (fs.existsSync(newSocket)) {
    vscode.window.showErrorMessage(`dtach Sessions: ${newSocket} already exists.`);
    return;
  }
  const term = findTerminalForSocket(session);
  try {
    fs.renameSync(session.socket, newSocket);
  } catch (err) {
    vscode.window.showErrorMessage(
      `dtach Sessions: rename failed: ${(err as Error).message}`
    );
    return;
  }
  if (term) {
    if (reflectProcessTitle) {
      // The live attach survives the socket move — the unix-socket connection is
      // held by inode, not path — and there is no pinned tab name to rebuild, so
      // just re-point our tracking at the new socket. No dispose/reattach flash.
      rekeyTerminal(session.socket, newSocket);
      rekeyAttached(session.socket, newSocket);
    } else {
      // VS Code has no terminal-rename API; dispose and reattach under the new
      // name (the close handler untracks the old terminal).
      term.dispose();
      if (session.alive) {
        await showOrCreateTerminal(
          { name: newName, socket: newSocket },
          ['-a', newSocket, ...redrawArgs(redrawMethod)],
          dtachPath
        );
      }
      // A session whose master is gone has nothing to reattach to, so the
      // disposed terminal is not replaced: relaunching `-a` at a socket that
      // cannot serve it would die inside maybeWarnLaunchFailure's window and be
      // misreported as a dtachSessions.dtachPath problem — the same
      // misdiagnosis the attach path now avoids. Clicking the row restarts it
      // in place under the new name. Deliberately not resurrected with `-A`
      // here: a rename should not start a process.
    }
  }
  provider.refresh();
}

/** Close this window's terminal for a session without killing the dtach server. */
function detach(session: DtachSession): void {
  findTerminalForSocket(session)?.dispose();
}

/** Command-palette quick-switch: pick a session and attach it. */
async function quickSwitch(provider: DtachTreeProvider): Promise<void> {
  const sessions = provider.listSessions();
  if (!sessions.length) {
    vscode.window.showInformationMessage('dtach Sessions: no sessions.');
    return;
  }
  const pick = await vscode.window.showQuickPick(
    sessions.map((s) => ({ label: s.name, session: s })),
    { placeHolder: 'Attach dtach session' }
  );
  if (pick) {
    await attach(provider, pick.session);
  }
}

const SORT_ORDERS: { value: SortBy; label: string; description: string }[] = [
  { value: 'created', label: 'Created', description: 'Newest first (default)' },
  { value: 'lastAttached', label: 'Last Attached', description: 'Most recently attached first' },
  { value: 'name', label: 'Name', description: 'Alphabetical' },
  { value: 'status', label: 'Status', description: 'Waiting, then working, then done' },
];

/** View-title command: QuickPick the four session orders, marking the active
 * one, and persist the choice to `dtachSessions.sortBy` (global). */
async function setSortOrder(provider: DtachTreeProvider): Promise<void> {
  const current = config().sortBy;
  const pick = await vscode.window.showQuickPick(
    SORT_ORDERS.map((o) => ({
      value: o.value,
      description: o.description,
      label: o.value === current ? `$(check) ${o.label}` : o.label,
    })),
    { placeHolder: 'Sort sessions by...' }
  );
  if (!pick || pick.value === current) {
    return;
  }
  await vscode.workspace
    .getConfiguration('dtachSessions')
    .update('sortBy', pick.value, vscode.ConfigurationTarget.Global);
  provider.refresh();
}

function copySocketPath(session: DtachSession): void {
  vscode.env.clipboard.writeText(session.socket);
  vscode.window.showInformationMessage(`dtach Sessions: copied socket path for "${session.name}".`);
}

function copyAttachCommand(session: DtachSession): void {
  const { redrawMethod, dtachPath } = config();
  const cmd = [dtachPath, '-a', session.socket, ...redrawArgs(redrawMethod)].join(' ');
  vscode.env.clipboard.writeText(cmd);
  vscode.window.showInformationMessage(`dtach Sessions: copied attach command for "${session.name}".`);
}

/**
 * Shell snippet that prints the pids holding a session's socket — the dtach
 * master plus any attached clients. Resolved by lsof on the current path,
 * falling back to a pgrep on the hash anchor (rename-safe), or the escaped full
 * path for legacy hashless sockets. Shared by killOne (which kills them) and
 * sessionCwd (which walks the master to its shell).
 */
/** Shell expression listing pids whose argv references the socket (master AND
 *  connected clients), by rename-invariant hash anchor when present, else the
 *  regex-escaped path. Unlike `lsof -t`, this sees connected clients, not just
 *  the process bound to the socket path. */
function pgrepSocketCommand(session: { socket: string }): string {
  const hash = hashOf(path.basename(session.socket));
  return hash
    ? `pgrep -f ${shellEscape(`_${hash}\\.dtach`)}`
    : `pgrep -f ${shellEscape(escapeRegex(session.socket))}`;
}

/** The invoking `sh -c` embeds the socket path in its own cmdline, so the pgrep
 *  fallback matches it; `grep -vx "$$"` drops it. Unfiltered, killOne on a dead
 *  session (no master, so the shell is the only match) SIGKILLed itself before
 *  `rm -f` ran. The `$(…)` subshell also matches but has exited by use. */
function resolvePidsCommand(session: { socket: string }): string {
  const sock = shellEscape(session.socket);
  return `{ lsof -t ${sock} 2>/dev/null || ${pgrepSocketCommand(session)} 2>/dev/null; } | grep -vx "$$"`;
}

// --- Stale client reaping -----------------------------------------------------
//
// A dtach master tees its pty to every attached client under one shared winsize
// with no retained buffer, and a client wedged after its tty died (window close,
// SSH drop) blocks SIGTERM and lingers. A second client then joins the same
// master and gets a live cursor on a blank screen. We reap orphaned clients by
// pid identity: a client is stale when its pid is not this window's live
// terminal for the socket. See openspec/changes/reap-stale-clients.

/** Run a shell command and resolve to its stdout ('' on error). */
function execCapture(cmd: string): Promise<string> {
  return new Promise((resolve) => {
    exec(cmd, (err, stdout) => resolve(err ? '' : stdout || ''));
  });
}

/**
 * The attach-client (`dtach -a`) pids currently on a socket — never the `-A`
 * master. Candidates are the processes whose argv references the socket
 * (`pgrepSocketCommand`, which — unlike `lsof -t` — sees connected clients, not
 * just the process bound to the socket path); each is kept only if its
 * `/proc/<pid>/cmdline` carries a bare `-a` and no `-A`, so the master is
 * excluded even if a session name happens to look like a flag. Linux `/proc`
 * only.
 */
async function clientPidsOnSocket(session: { socket: string }): Promise<number[]> {
  const cmd =
    `${pgrepSocketCommand(session)} 2>/dev/null | ` +
    `while read p; do ` +
    `tr '\\0' '\\n' < /proc/$p/cmdline 2>/dev/null | ` +
    `awk '$0=="-A"{m=1} $0=="-a"{c=1} END{exit !(c && !m)}' && echo $p; ` +
    `done`;
  const out = await execCapture(cmd);
  return out
    .split(/\s+/)
    .map((s) => parseInt(s, 10))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/**
 * The stale client pids for a session: the socket's `-a` clients minus this
 * window's live terminal for it. Returns `undefined` — meaning "do not reap" —
 * when a matched terminal's processId has not resolved yet, so a client that
 * might be our own is never killed mid-spawn. With no live terminal (the
 * create-fresh branch), every client is stale.
 */
async function staleClientPids(
  session: { name: string; socket: string }
): Promise<number[] | undefined> {
  const clients = await clientPidsOnSocket(session);
  if (clients.length === 0) {
    return [];
  }
  const term = findTerminalForSocket(session);
  if (!term) {
    return clients;
  }
  const myPid = await term.processId;
  if (!myPid) {
    return undefined; // conservative: cannot identify our own client
  }
  return clients.filter((p) => p !== myPid);
}

/**
 * Terminate the session's stale clients with SIGKILL (wedged clients block
 * SIGTERM). Never touches the master or the socket file, so the session and its
 * program survive. Returns the number of clients reaped.
 */
async function reapStaleClients(session: { name: string; socket: string }): Promise<number> {
  const stale = await staleClientPids(session);
  if (!stale || stale.length === 0) {
    return 0;
  }
  await execCapture(`kill -9 ${stale.join(' ')} 2>/dev/null`);
  return stale.length;
}

/**
 * Terminate one session's dtach server and remove its socket. The owning process
 * is resolved by resolvePidsCommand (lsof, falling back to a rename-safe pgrep).
 */
async function killOne(session: DtachSession): Promise<void> {
  const sock = shellEscape(session.socket);
  // SIGKILL, not SIGTERM: a wedged attach client blocks SIGTERM and would
  // otherwise outlive the kill, orphaned on the socket.
  const cmd =
    `pids=$(${resolvePidsCommand(session)}); ` +
    `[ -n "$pids" ] && kill -9 $pids 2>/dev/null; ` +
    `rm -f ${sock}`;

  await new Promise<void>((resolve) => {
    exec(cmd, (err) => {
      if (err) {
        vscode.window.showErrorMessage(
          `dtach Sessions: kill failed for ${session.name}: ${err.message}`
        );
      }
      resolve();
    });
  });

  // Remove the session's per-hash status file. An extension-driven kill never
  // fires Claude's SessionEnd hook, so without this the status/<hash>.json
  // orphans. Best-effort: a missing file (no Claude ran here) is the common
  // case; a legacy hashless socket has no status file to remove.
  const hash = hashOf(path.basename(session.socket));
  if (hash) {
    removeStatus(config().socketDir, hash);
    removeLineage(config().socketDir, hash);
  }

  // Close the now-dead terminal so a stale tab does not linger.
  findTerminalForSocket(session)?.dispose();
}

/**
 * Kill a multi-selection behind a single modal confirmation. Only reached with
 * two or more sessions: the kill command arms a lone row for inline
 * confirmation instead (see `confirmPending`).
 */
async function killSelected(provider: DtachTreeProvider, sessions: DtachSession[]): Promise<void> {
  const choice = await vscode.window.showWarningMessage(
    `Kill ${sessions.length} dtach sessions? This terminates them and removes their sockets.`,
    { modal: true },
    'Kill'
  );
  if (choice === 'Kill') {
    await killAndRefresh(provider, sessions);
  }
}

/** Kill each session, then redraw once. The unprompted tail every kill path shares. */
async function killAndRefresh(provider: DtachTreeProvider, sessions: DtachSession[]): Promise<void> {
  for (const s of sessions) {
    await killOne(s);
  }
  provider.refresh();
}

/** Kill every listed session. */
async function killAll(provider: DtachTreeProvider): Promise<void> {
  const sessions = provider.listSessions();
  if (!sessions.length) {
    vscode.window.showInformationMessage('dtach Sessions: no sessions to kill.');
    return;
  }
  const choice = await vscode.window.showWarningMessage(
    `Kill all ${sessions.length} dtach sessions? This terminates them and removes their sockets.`,
    { modal: true },
    'Kill All'
  );
  if (choice === 'Kill All') {
    await killAndRefresh(provider, sessions);
  }
}

/** "reaped N stale client(s)" — shared by the manual reap commands. */
function reapedCount(n: number): string {
  return `reaped ${n} stale client${n === 1 ? '' : 's'}`;
}

/** Manually reap one session's stale clients and report the count. */
async function reapSession(session: DtachSession): Promise<void> {
  const n = await reapStaleClients(session);
  vscode.window.showInformationMessage(
    n === 0
      ? `dtach Sessions: no stale clients on "${session.name}".`
      : `dtach Sessions: ${reapedCount(n)} on "${session.name}".`
  );
}

/** Manually reap stale clients across every listed session and report the total. */
async function reapAll(provider: DtachTreeProvider): Promise<void> {
  const sessions = provider.listSessions();
  let total = 0;
  for (const s of sessions) {
    total += await reapStaleClients(s);
  }
  vscode.window.showInformationMessage(
    total === 0
      ? 'dtach Sessions: no stale clients found.'
      : `dtach Sessions: ${reapedCount(total)}.`
  );
}

/**
 * Best-effort working directory of a session's shell, so a restart or a "New
 * Session Here" clone can reopen there rather than at $HOME. The processes
 * holding the socket are the dtach master plus any attached clients (same set
 * killOne resolves); only the master has a child (the shell), so find that
 * child and read its cwd via lsof. Returns undefined when it can't be
 * determined (no proc found, lsof missing, etc.).
 */
function sessionCwd(session: DtachSession): Promise<string | undefined> {
  const cmd =
    `pids=$(${resolvePidsCommand(session)}); ` +
    `for p in $pids; do ` +
    `c=$(pgrep -P "$p" 2>/dev/null | head -1); ` +
    `if [ -n "$c" ]; then ` +
    `lsof -a -p "$c" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -1; break; ` +
    `fi; done`;
  return new Promise((resolve) => {
    exec(cmd, (_err, stdout) => {
      const dir = stdout.trim();
      resolve(dir.length ? dir : undefined);
    });
  });
}

/**
 * Restart a session in place: terminate the dtach server (and dispose its dead
 * terminal), then create a fresh session under the same name, reopening in the
 * old shell's working directory when it can be resolved. Goes through
 * createSession, so it mints a new hash, opens a new terminal, and runs the
 * configured startupCommand — exactly as a create would. Only reached through
 * the row's inline Confirm, since it destroys whatever the session was running.
 */
async function restartNow(provider: DtachTreeProvider, session: DtachSession): Promise<void> {
  const cwd = await sessionCwd(session); // capture before kill; the proc is gone after
  await killOne(session); // remove the old socket first so the name is free to reuse
  await createSession(provider, session.name, cwd);
  provider.refresh();
}

/** Run the armed row's action, re-resolved now in case it was renamed while armed. */
async function confirmPending(provider: DtachTreeProvider, clicked: DtachSession): Promise<void> {
  const pending = provider.takeArmed(clicked);
  if (!pending) {
    provider.refresh(); // timed out or vanished between render and click
    return;
  }
  if (pending.action === 'kill') {
    await killAndRefresh(provider, [pending.session]);
  } else {
    await restartNow(provider, pending.session);
  }
}

/**
 * "New Session Here": create a fresh family sibling rooted in `session`'s
 * working directory — the pane-side counterpart to the Explorer's folder create.
 * Composes the existing pieces: probe the live cwd (as restart does; resolves
 * for detached sessions too, since detach kills only the client), take the
 * family base so a sibling rejoins the family rather than nesting, then
 * `createDeduped` to mint the next free numbered name. An unresolved cwd is left
 * undefined, so `createSession` roots the shell at $HOME — the same silent
 * fallback as restart.
 */
async function newSessionHere(provider: DtachTreeProvider, session: DtachSession): Promise<void> {
  const cwd = await sessionCwd(session);
  await createDeduped(
    provider,
    familyBase(session.name),
    cwd,
    (finalName) => `dtach Sessions: created "${finalName}".`
  );
}

/**
 * "Fork Session": fork the Claude conversation recorded for `session` into a
 * new session (name prompted, prefilled with the next family sibling) running
 * `claude --resume <id> --fork-session` in place of `startupCommand`, and record
 * its parent for the row's ⑂ hint (Claude stores no fork link). The source
 * session is not touched. Reads the status file raw, bypassing `statusFor`'s
 * dead-session suppression: after a reboot or OOM kill the transcript is still
 * on disk, and recovering it without restarting the dead row is the point.
 * cwd: the recorded Claude cwd (where `--resume` finds the transcript), then the
 * live shell's cwd, then the default.
 */
async function forkSession(provider: DtachTreeProvider, session: DtachSession): Promise<void> {
  const hash = hashOf(path.basename(session.socket));
  const status = hash ? readStatus(config().socketDir, hash) : undefined;
  if (!status?.sessionId) {
    void vscode.window.showWarningMessage(
      `dtach Sessions: no Claude conversation is recorded for "${session.name}", so there is ` +
        `nothing to fork. If Claude is running there, re-run "Install Claude Status Hooks": ` +
        `forwarders installed before Fork Session don't record the conversation.`
    );
    return;
  }
  // Claude writes the transcript on the first prompt: a freshly started Claude
  // has an id but no conversation, and `--resume` fails with "No conversation
  // found". Only checkable when the forwarder recorded the path.
  if (status.transcriptPath && !fs.existsSync(status.transcriptPath)) {
    void vscode.window.showWarningMessage(
      `dtach Sessions: Claude in "${session.name}" has no saved conversation yet. ` +
        `Send it a prompt first, then fork.`
    );
    return;
  }
  // Prompt like create, prefilled with the next free family sibling (`api` →
  // `api-2`): the ⑂ lineage hint, not the name, says it's a fork.
  const taken = new Set(provider.listSessions().map((s) => s.name));
  const input = await vscode.window.showInputBox({
    prompt: `Fork "${session.name}" into a new session named`,
    value: uniqueName(taken, familyBase(session.name)),
    validateInput: (value) => validateName(value),
  });
  if (!input) {
    return;
  }
  const finalName = uniqueName(new Set(provider.listSessions().map((s) => s.name)), input);
  // The recorded cwd can be gone (e.g. a dead row recovered after the directory
  // was removed); fall through to the live probe, then the default.
  const recorded = status.cwd && fs.existsSync(status.cwd) ? status.cwd : undefined;
  const cwd = recorded ?? (await sessionCwd(session));
  const socket = await createSession(
    provider,
    finalName,
    cwd,
    `claude --resume ${shellEscape(status.sessionId)} --fork-session`
  );
  if (!socket) {
    return;
  }
  const childHash = hashOf(path.basename(socket));
  if (hash && childHash) {
    writeLineage(config().socketDir, childHash, { parent: hash, parentName: session.name });
    provider.refresh();
  }
  if (finalName !== input) {
    vscode.window.showInformationMessage(
      `dtach Sessions: "${input}" already exists; created "${finalName}".`
    );
  }
}

// --- Claude status hooks ------------------------------------------------------
//
// The status feature shows each session's live Claude run-state on its row. A
// bundled python3 forwarder, registered as a Claude hook, walks /proc to the
// dtach master and writes per-hash status files the provider reads. See
// scripts/claude-status-hook.py and the provider's readStatuses/statusLabel.

const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const CLAUDE_SETTINGS = path.join(CLAUDE_DIR, 'settings.json');
// Stable install location for the forwarder, independent of the versioned
// extension dir so an update can't break the wiring in ~/.claude/settings.json.
const HOOK_PATH = path.join(os.homedir(), '.dtach-sessions', 'hook');
const HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Notification',
  'Stop',
  'SessionEnd',
];
const NUDGE_DISMISSED_KEY = 'dtachSessions.claudeNudgeDismissed';

/** The forwarder's installed extension path; set on activate. */
let extensionPath = '';

/** The command string registered for a Claude event. The HOOK_PATH substring is
 * how we recognise our own entries for idempotent install and surgical uninstall. */
function hookCommand(event: string): string {
  return `python3 ${shellEscape(HOOK_PATH)} ${event}`;
}

function isOurHook(h: unknown): boolean {
  return (
    typeof (h as { command?: unknown })?.command === 'string' &&
    (h as { command: string }).command.includes(HOOK_PATH)
  );
}

/** Read ~/.claude/settings.json as an object; {} if absent. Throws on invalid JSON. */
function readClaudeSettings(): Record<string, any> {
  if (!fs.existsSync(CLAUDE_SETTINGS)) {
    return {};
  }
  const obj = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf8'));
  return obj && typeof obj === 'object' ? obj : {};
}

/** True if our forwarder is registered under any event in Claude's settings. */
function hooksInstalled(): boolean {
  try {
    const hooks = readClaudeSettings().hooks;
    if (!hooks || typeof hooks !== 'object') {
      return false;
    }
    return Object.values(hooks).some(
      (groups) =>
        Array.isArray(groups) &&
        groups.some((g) => Array.isArray(g?.hooks) && g.hooks.some(isOurHook))
    );
  } catch {
    return false;
  }
}

/** True if python3 is resolvable on the extension host. Best-effort and
 * advisory only: the ext-host PATH may differ from the host that runs Claude
 * (see the change design, decision D3), so this never blocks install — it only
 * decides whether to append a note. Never throws. */
async function python3Available(): Promise<boolean> {
  return (await execCapture('command -v python3')).trim().length > 0;
}

/** Install command: copy the forwarder to a stable path and merge it into each
 * Claude lifecycle event without disturbing the user's other hooks. Idempotent. */
async function installClaudeHooks(): Promise<void> {
  const src = path.join(extensionPath, 'scripts', 'claude-status-hook.py');
  try {
    fs.mkdirSync(path.dirname(HOOK_PATH), { recursive: true });
    fs.copyFileSync(src, HOOK_PATH);
    fs.chmodSync(HOOK_PATH, 0o755);
  } catch (err) {
    vscode.window.showErrorMessage(
      `dtach Sessions: could not install the status forwarder: ${(err as Error).message}`
    );
    return;
  }

  let settings: Record<string, any>;
  try {
    settings = readClaudeSettings();
  } catch {
    vscode.window.showErrorMessage(
      `dtach Sessions: ${CLAUDE_SETTINGS} is not valid JSON; aborting so your settings are not clobbered.`
    );
    return;
  }
  if (!settings.hooks || typeof settings.hooks !== 'object') {
    settings.hooks = {};
  }
  for (const event of HOOK_EVENTS) {
    const groups: any[] = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [];
    const already = groups.some((g) => Array.isArray(g?.hooks) && g.hooks.some(isOurHook));
    if (!already) {
      // Tool-scoped events take a matcher ('*' = all tools); the rest match implicitly.
      const entry = { type: 'command', command: hookCommand(event) };
      groups.push(
        event === 'PreToolUse' || event === 'PostToolUse'
          ? { matcher: '*', hooks: [entry] }
          : { hooks: [entry] }
      );
    }
    settings.hooks[event] = groups;
  }

  try {
    fs.mkdirSync(CLAUDE_DIR, { recursive: true });
    fs.writeFileSync(CLAUDE_SETTINGS, JSON.stringify(settings, null, 2) + '\n');
  } catch (err) {
    vscode.window.showErrorMessage(
      `dtach Sessions: could not write ${CLAUDE_SETTINGS}: ${(err as Error).message}`
    );
    return;
  }
  const note = (await python3Available())
    ? ''
    : ' Note: python3 was not found on the extension host, so status will not appear until it is available (this check runs on the extension host, whose PATH may differ from the host running Claude).';
  vscode.window.showInformationMessage(
    'dtach Sessions: Claude status hooks installed. Sessions already running Claude will report status only after they are restarted (hooks are read at session start).' +
      note
  );
}

/** Uninstall command: remove only our forwarder entries, leaving other hooks intact. */
async function uninstallClaudeHooks(): Promise<void> {
  let settings: Record<string, any>;
  try {
    settings = readClaudeSettings();
  } catch {
    vscode.window.showErrorMessage(`dtach Sessions: ${CLAUDE_SETTINGS} is not valid JSON.`);
    return;
  }
  const hooks = settings.hooks;
  if (hooks && typeof hooks === 'object') {
    for (const event of Object.keys(hooks)) {
      if (!Array.isArray(hooks[event])) {
        continue;
      }
      const kept = hooks[event]
        .map((g: any) =>
          Array.isArray(g?.hooks) ? { ...g, hooks: g.hooks.filter((h: unknown) => !isOurHook(h)) } : g
        )
        .filter((g: any) => !Array.isArray(g?.hooks) || g.hooks.length > 0);
      if (kept.length) {
        hooks[event] = kept;
      } else {
        delete hooks[event];
      }
    }
    if (Object.keys(hooks).length === 0) {
      delete settings.hooks;
    }
    try {
      fs.writeFileSync(CLAUDE_SETTINGS, JSON.stringify(settings, null, 2) + '\n');
    } catch (err) {
      vscode.window.showErrorMessage(
        `dtach Sessions: could not write ${CLAUDE_SETTINGS}: ${(err as Error).message}`
      );
      return;
    }
  }
  fs.rmSync(HOOK_PATH, { force: true });
  vscode.window.showInformationMessage('dtach Sessions: Claude status hooks removed.');
}

/** One-time offer to install, gated on Claude being present, hooks not already
 * installed, and no prior dismissal (persisted per-host in globalState). */
async function maybeNudgeInstall(context: vscode.ExtensionContext): Promise<void> {
  if (
    !config().showClaudeStatus ||
    context.globalState.get<boolean>(NUDGE_DISMISSED_KEY) ||
    !fs.existsSync(CLAUDE_DIR) || // the "this host runs Claude" signal (not PATH)
    hooksInstalled()
  ) {
    return;
  }
  const choice = await vscode.window.showInformationMessage(
    'dtach Sessions: show live Claude status (working / waiting / idle) on session rows?',
    'Install',
    'Not now',
    "Don't ask again"
  );
  if (choice === 'Install') {
    await installClaudeHooks();
  } else if (choice === "Don't ask again") {
    await context.globalState.update(NUDGE_DISMISSED_KEY, true);
  }
}

/** Watch the status directory and refresh the tree as status files change. */
function watchClaudeStatus(provider: DtachTreeProvider): vscode.Disposable | undefined {
  if (!config().showClaudeStatus) {
    return undefined;
  }
  const dir = statusDir(config().socketDir);
  let watcher: fs.FSWatcher;
  try {
    fs.mkdirSync(dir, { recursive: true });
    watcher = fs.watch(dir, () => {
      // fs.watch can fire several events per write (tmp create, rename); debounce.
      if (statusDebounce) {
        clearTimeout(statusDebounce);
      }
      statusDebounce = setTimeout(() => provider.refresh(), 150);
    });
  } catch {
    return undefined;
  }
  return {
    dispose: () => {
      if (statusDebounce) {
        clearTimeout(statusDebounce);
      }
      watcher.close();
    },
  };
}
let statusDebounce: ReturnType<typeof setTimeout> | undefined;

/** Resolve a command argument (a tree node or session) to a DtachSession. */
function toSession(item: SessionItem | DtachSession): DtachSession {
  return item instanceof SessionItem ? item.session : item;
}

/**
 * Set the activity-bar attention badge to the count of waiting sessions, so a
 * Claude blocked on the user is visible even with the view collapsed. A zero
 * count clears the badge. countWaiting() already returns 0 when the status
 * feature is off, so this naturally shows nothing then.
 */
function updateBadge(view: vscode.TreeView<SessionItem>, provider: DtachTreeProvider): void {
  const value = provider.countWaiting();
  view.badge = value
    ? { value, tooltip: `${value} session${value === 1 ? '' : 's'} waiting` }
    : undefined;
}

export function activate(context: vscode.ExtensionContext): void {
  mementoState = context.workspaceState;
  extensionPath = context.extensionPath;
  const decorations = new DetachedRowDecorations();
  const provider = new DtachTreeProvider(context.extensionUri, decorations);
  context.subscriptions.push(provider); // clears a pending auto-disarm timer
  const view = vscode.window.createTreeView('dtachSessionsView', {
    treeDataProvider: provider,
    canSelectMany: true,
  });

  // Session terminals are transient, so nothing was restored for them: bring
  // back the ones this window had attached.
  void reattachOnStartup(provider);

  // Keep the activity-bar waiting badge in sync. Every state transition that
  // matters already fires onDidChangeTreeData (status-file watch, terminal
  // open/close, visibility), so riding that one event keeps the badge correct
  // without threading updates through each command.
  updateBadge(view, provider);

  context.subscriptions.push(
    view,
    vscode.window.registerFileDecorationProvider(decorations),
    provider.onDidChangeTreeData(() => updateBadge(view, provider)),
    view.onDidChangeVisibility((e) => {
      if (e.visible) {
        provider.refresh();
      }
    }),
    // Keep the attached-state icon honest: re-render when a terminal opens
    // (attach), closes, or is disposed (detach, kill, rename).
    vscode.window.onDidOpenTerminal(() => provider.refresh()),
    vscode.window.onDidCloseTerminal((t) => {
      const socket = unregisterTerminal(t);
      // The window going away closes every terminal too; that must not count as
      // the user ending the attachment, or nothing would be left to reattach.
      if (socket && t.exitStatus?.reason !== vscode.TerminalExitReason.Shutdown) {
        markDetached(socket);
      }
      maybeWarnLaunchFailure(t);
      provider.refresh();
    }),
    vscode.commands.registerCommand('dtachSessions.refresh', () => provider.refresh()),
    vscode.commands.registerCommand('dtachSessions.create', () => create(provider)),
    vscode.commands.registerCommand('dtachSessions.openInFolder', (uri?: vscode.Uri) =>
      openInFolder(provider, uri)
    ),
    vscode.commands.registerCommand('dtachSessions.attach', (item: SessionItem | DtachSession) =>
      attach(provider, toSession(item))
    ),
    vscode.commands.registerCommand('dtachSessions.rename', (item: SessionItem | DtachSession) =>
      rename(provider, toSession(item))
    ),
    vscode.commands.registerCommand('dtachSessions.detach', (item: SessionItem | DtachSession) =>
      detach(toSession(item))
    ),
    vscode.commands.registerCommand('dtachSessions.restart', (item: SessionItem | DtachSession) =>
      provider.arm(toSession(item), 'restart')
    ),
    vscode.commands.registerCommand('dtachSessions.confirmPending', (item: SessionItem | DtachSession) =>
      confirmPending(provider, toSession(item))
    ),
    vscode.commands.registerCommand('dtachSessions.cancelPending', (item: SessionItem | DtachSession) =>
      provider.disarm(toSession(item))
    ),
    vscode.commands.registerCommand('dtachSessions.newSessionHere', (item: SessionItem | DtachSession) =>
      newSessionHere(provider, toSession(item))
    ),
    vscode.commands.registerCommand('dtachSessions.forkSession', (item: SessionItem | DtachSession) =>
      forkSession(provider, toSession(item))
    ),
    vscode.commands.registerCommand('dtachSessions.quickSwitch', () => quickSwitch(provider)),
    vscode.commands.registerCommand('dtachSessions.setSortOrder', () => setSortOrder(provider)),
    vscode.commands.registerCommand('dtachSessions.copySocketPath', (item: SessionItem | DtachSession) =>
      copySocketPath(toSession(item))
    ),
    vscode.commands.registerCommand('dtachSessions.copyAttachCommand', (item: SessionItem | DtachSession) =>
      copyAttachCommand(toSession(item))
    ),
    vscode.commands.registerCommand(
      'dtachSessions.kill',
      (item: SessionItem | DtachSession, items?: SessionItem[]) => {
        const selection = items && items.length ? items : [item];
        if (selection.length === 1) {
          provider.arm(toSession(selection[0]), 'kill');
          return;
        }
        return killSelected(provider, selection.map(toSession));
      }
    ),
    vscode.commands.registerCommand('dtachSessions.killAll', () => killAll(provider)),
    vscode.commands.registerCommand('dtachSessions.reapStaleClients', (item: SessionItem | DtachSession) =>
      reapSession(toSession(item))
    ),
    vscode.commands.registerCommand('dtachSessions.reapAllStaleClients', () => reapAll(provider)),
    vscode.commands.registerCommand('dtachSessions.installClaudeHooks', () => installClaudeHooks()),
    vscode.commands.registerCommand('dtachSessions.uninstallClaudeHooks', () => uninstallClaudeHooks())
  );

  const statusWatcher = watchClaudeStatus(provider);
  if (statusWatcher) {
    context.subscriptions.push(statusWatcher);
  }
  void maybeNudgeInstall(context);
}

export function deactivate(): void {
  // no-op
}
