import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface DtachSession {
  name: string;
  socket: string;
  mtimeMs: number;
  ctimeMs: number;
  /** A dtach master is still listening on `socket` — see `readBoundSockets`. A
   * socket file outlives an abnormally-killed master, so this is the only
   * trustworthy "can this session be attached?" signal. */
  alive: boolean;
}

/** Expand a leading ~ to the home directory. */
export function expandHome(p: string): string {
  if (p === '~') {
    return os.homedir();
  }
  if (p.startsWith('~/')) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

/**
 * The unix-socket paths the kernel currently has a listener bound to, read from
 * `/proc/net/unix`. A dtach master binds and listens on its socket, so its path
 * is here for as long as the master lives — and gone the moment it dies, even
 * though the socket FILE survives an abnormal exit (host reboot, OOM kill,
 * `kill -9`; a clean dtach exit unlinks it). `st.isSocket()` cannot tell those
 * apart; this can.
 *
 * `undefined` means the table could not be read (a non-Linux remote host, or a
 * restricted container). Callers MUST then treat every session as alive, so
 * behaviour collapses to what it was before liveness detection existed.
 *
 * Read in-process rather than probed. A `connect()` test would touch a live
 * master — which tees one pty to every client under a shared winsize — on every
 * refresh, and `pgrep`-style matching would count any process whose cmdline
 * merely mentions the path, including the shell doing the matching. Only the
 * listening rows (`St 01`) count: a path is also recorded for each accepted
 * connection, so a client wedged on a socket whose master died would otherwise
 * read as alive.
 *
 * Paths are returned exactly as the kernel recorded them, which is not always
 * the path dtach was given — see `socketIsBound`.
 */
export function readBoundSockets(): Set<string> | undefined {
  let text: string;
  try {
    text = fs.readFileSync('/proc/net/unix', 'utf8');
  } catch {
    return undefined;
  }
  const out = new Set<string>();
  for (const line of text.split('\n')) {
    // Num RefCount Protocol Flags Type St Inode Path — 8 fields when the socket
    // is bound to a path, 7 when it is unnamed. Rejoining the tail keeps a path
    // containing spaces intact (a configurable socketDir may hold one).
    const parts = line.split(/\s+/);
    if (parts.length >= 8 && parts[5] === '01') {
      out.add(parts.slice(7).join(' '));
    }
  }
  return out;
}

/**
 * Whether `socket` has a listening master in a `readBoundSockets` set.
 *
 * Two forms have to be accepted, because a unix socket address is capped at 108
 * bytes (`sun_path`) and dtach works around that by `chdir`ing to the socket's
 * directory and binding the **bare basename**. So a short path is recorded
 * absolute, and a path over the cap — a long `socketDir`, or a long session name
 * — is recorded as its basename alone. Matching only the absolute form read
 * every session on a long path as dead.
 *
 * And the recorded path is the one at `bind()` time: renaming the socket file
 * doesn't update it. So a socket with a `_<hash>` is matched by any entry whose
 * file name ends in `_<hash>.dtach`, which covers both forms and any number of
 * renames. Only a hashless (pre-hash) socket falls back to its current path.
 *
 * The suffix match is safe to accept: the hash is minted per session and kept
 * across rename, so a collision with an unrelated directory's socket is
 * negligible — and it errs toward "alive", which merely restores the behaviour
 * that existed before liveness detection.
 */
export function socketIsBound(bound: Set<string>, socket: string): boolean {
  const hash = hashOf(path.basename(socket));
  if (!hash) {
    return bound.has(socket) || bound.has(path.basename(socket));
  }
  const suffix = `_${hash}.dtach`;
  for (const entry of bound) {
    if (path.basename(entry).endsWith(suffix)) {
      return true;
    }
  }
  return false;
}

export type SortBy = 'created' | 'lastAttached' | 'name' | 'status' | 'activity';

const SORT_BY_VALUES: SortBy[] = ['created', 'lastAttached', 'name', 'status', 'activity'];

export interface DtachConfig {
  socketDir: string;
  socketPrefix: string;
  redrawMethod: string;
  dtachPath: string;
  startupCommand: string;
  reflectProcessTitle: boolean;
  showClaudeStatus: boolean;
  colorTerminalTabs: boolean;
  claudeAskMarkers: string[];
  reapStaleClientsOnAttach: boolean;
  reattachOnStartup: boolean;
  sortBy: SortBy;
}

/** A setting's value as a string array: settings.json is hand-editable, so the
 * schema is advisory. Anything that isn't a string list collapses to []. */
function stringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

export function config(): DtachConfig {
  const c = vscode.workspace.getConfiguration('dtachSessions');
  const sortBy = c.get<string>('sortBy', 'created');
  return {
    socketDir: expandHome(c.get<string>('socketDir', '~/.dtach-sessions')),
    socketPrefix: c.get<string>('socketPrefix', ''),
    redrawMethod: c.get<string>('redrawMethod', 'winch'),
    dtachPath: c.get<string>('dtachPath', 'dtach'),
    startupCommand: c.get<string>('startupCommand', ''),
    reflectProcessTitle: c.get<boolean>('reflectProcessTitle', true),
    showClaudeStatus: c.get<boolean>('showClaudeStatus', true),
    colorTerminalTabs: c.get<boolean>('colorTerminalTabs', true),
    claudeAskMarkers: stringArray(c.get<unknown>('claudeAskMarkers', [])),
    reapStaleClientsOnAttach: c.get<boolean>('reapStaleClientsOnAttach', true),
    reattachOnStartup: c.get<boolean>('reattachOnStartup', true),
    sortBy: (SORT_BY_VALUES as string[]).includes(sortBy) ? (sortBy as SortBy) : 'created',
  };
}

/** Live run-state of a Claude inside a session, as written by the status hook.
 * `done` is the calm "finished — your move" resting state written on Stop;
 * unlike `working`/`tool` it does not decay, and unlike `waiting` it is not a
 * block — it persists until the session next leaves it. */
export type SessionState = 'working' | 'tool' | 'waiting' | 'idle' | 'done';

export interface SessionStatus {
  state: SessionState;
  tool?: string;
  ts: number; // epoch ms of the event that produced this state
}

/**
 * A transient state (working/tool) older than this is treated as decayed: a
 * Claude that exited without a clean Stop (crash, kill, lost connection) leaves
 * a stale "working" file behind, and we must never present it as current.
 * `waiting` and `done` do not decay — a block on the user, and a finished turn
 * awaiting the user, are both legitimately long-lived resting states.
 */
const STALE_MS = 120_000;

/** The directory holding per-hash status files, beside the sockets. The hook
 * forwarder derives the same path from the socket it finds via /proc. */
export function statusDir(socketDir: string): string {
  return path.join(socketDir, 'status');
}

/**
 * Mirror the ask-marker setting to `status/ask-markers.json`, where the hook
 * forwarder (which has no VS Code config) reads it on Stop. Written via a temp
 * name that doesn't end in `.json`, then renamed, so neither the forwarder nor
 * `readStatuses` sees a torn file. Best-effort: a failure leaves detection off
 * or stale, never breaks the extension.
 */
export function writeAskMarkers(socketDir: string, markers: string[]): void {
  const dir = statusDir(socketDir);
  const target = path.join(dir, 'ask-markers.json');
  const body = JSON.stringify({ markers });
  try {
    // Every window mirrors on activate; skip an unchanged file so the write
    // doesn't wake every window's status watcher into a refresh.
    if (fs.readFileSync(target, 'utf8') === body) {
      return;
    }
  } catch {
    // missing or unreadable: write it
  }
  // Best-effort: a socketDir that isn't a directory (ENOTDIR) must not escape
  // into activate() or the config listener.
  writeFileAtomic(target, body);
}

/** Publish `body` at `target` via a temp name that doesn't end in `.json`,
 * then rename, so a reader never sees a torn file. Creates the parent
 * directory. Best-effort: never throws. */
function writeFileAtomic(target: string, body: string): void {
  const tmp = `${target}.tmp.${process.pid}`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, target);
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // nothing to clean up
    }
  }
}

/** True when `p` exists and is a directory. */
export function isDirectory(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Remove a session's per-hash status file (best-effort; a missing file is the
 * common case). The status subsystem owns the `<hash>.json` naming, so callers
 * that end a session (e.g. an extension-driven kill, which never fires Claude's
 * SessionEnd hook) express intent — "forget this session's status" — rather
 * than reconstructing the path. */
export function removeStatus(socketDir: string, hash: string): void {
  fs.rmSync(path.join(statusDir(socketDir), `${hash}.json`), { force: true });
}

/** The directory holding per-hash working-directory records, beside the
 * sockets. Kept apart from `status/`: Claude's SessionEnd deletes the status
 * file, and the status watcher has no business waking on a cwd write. The hook
 * forwarder derives the same path from the socket it finds via /proc. */
export function cwdDir(socketDir: string): string {
  return path.join(socketDir, 'cwd');
}

function cwdRecordPath(socketDir: string, hash: string): string {
  return path.join(cwdDir(socketDir), `${hash}.json`);
}

/**
 * The session's last recorded shell working directory, or undefined when there
 * is no record or it is unreadable, malformed or not an absolute path. Says
 * nothing about whether the directory still exists; the caller checks that at
 * the moment it matters.
 */
export function readCwdRecord(socketDir: string, hash: string): string | undefined {
  try {
    const obj = JSON.parse(fs.readFileSync(cwdRecordPath(socketDir, hash), 'utf8'));
    const cwd = obj && typeof obj === 'object' ? obj.cwd : undefined;
    return typeof cwd === 'string' && path.isAbsolute(cwd) ? cwd : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Record `dir` as the session's last known shell working directory in
 * `cwd/<hash>.json` (`{"cwd", "ts"}`), so it survives the master dying. Only an
 * absolute path that is an existing directory is written, and an unchanged one
 * is skipped. Published via a temp name that doesn't end in `.json`, then
 * renamed, so a reader never sees a torn file. Best-effort: never throws.
 */
export function writeCwdRecord(socketDir: string, hash: string, dir: string): void {
  if (!path.isAbsolute(dir) || !isDirectory(dir) || readCwdRecord(socketDir, hash) === dir) {
    return;
  }
  writeFileAtomic(cwdRecordPath(socketDir, hash), JSON.stringify({ cwd: dir, ts: Date.now() }));
}

/** Remove a session's working-directory record (best-effort; a missing file is
 * fine). */
export function removeCwdRecord(socketDir: string, hash: string): void {
  try {
    fs.rmSync(cwdRecordPath(socketDir, hash), { force: true });
  } catch {
    // best-effort
  }
}

/**
 * Read per-hash status files written by the hook forwarder, keyed by the
 * session hash (the file basename). The directory sits beside the sockets; a
 * missing directory (status feature unused) yields no statuses, and a torn or
 * malformed file is skipped rather than fatal.
 */
export function readStatuses(socketDir: string): Map<string, SessionStatus> {
  const dir = statusDir(socketDir);
  const out = new Map<string, SessionStatus>();
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return out;
  }
  for (const f of entries) {
    if (!f.endsWith('.json')) {
      continue;
    }
    try {
      const obj = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (obj && typeof obj.state === 'string' && typeof obj.ts === 'number') {
        out.set(f.slice(0, -'.json'.length), { state: obj.state, tool: obj.tool, ts: obj.ts });
      }
    } catch {
      // partial read mid-rename, or hand-edited garbage — ignore this file
    }
  }
  return out;
}

/**
 * The state to present after staleness decay, or undefined when nothing should
 * be shown: no status, idle (age alone conveys quietness), or a transient state
 * (working/tool) that has gone stale. `waiting` and `done` are shown as-is and
 * never decay. The single source the badge AND the icon derive from, so they
 * can never disagree.
 */
export function effectiveState(status: SessionStatus | undefined): SessionState | undefined {
  if (!status) {
    return undefined;
  }
  const { state, ts } = status;
  if ((state === 'working' || state === 'tool') && Date.now() - ts > STALE_MS) {
    return undefined;
  }
  return state === 'idle' ? undefined : state;
}

/** The badge text for an already-decayed state, or undefined for none. Split
 *  from `statusLabel` so a caller that already has the effective state (e.g.
 *  `SessionItem`, which also needs it for the icon) need not recompute it. */
function labelForState(state: SessionState | undefined, tool?: string): string | undefined {
  switch (state) {
    case 'working':
      return 'working';
    case 'tool':
      return tool ? `tool: ${tool}` : 'tool';
    case 'waiting':
      return 'waiting';
    case 'done':
      return 'done';
    default:
      return undefined;
  }
}

/** The row badge for a status, or undefined when no badge should show. */
export function statusLabel(status: SessionStatus | undefined): string | undefined {
  return labelForState(effectiveState(status), status?.tool);
}

/** Attention-queue priority for the `status` sort order: waiting first, then
 * working/tool, then done, then everything else (idle or no status) — the same
 * grouping the amber-bell/activity-bar attention model already implies. */
function statusPriority(state: SessionState | undefined): number {
  switch (state) {
    case 'waiting':
      return 0;
    case 'working':
    case 'tool':
      return 1;
    case 'done':
      return 2;
    default:
      return 3;
  }
}

/**
 * Strip the configured prefix, the trailing '.dtach', and a trailing '_<hash>'
 * (6 hex chars assigned at create) from a socket basename. Legacy sockets with
 * no hash simply skip the last step.
 */
export function displayName(socketBasename: string, socketPrefix: string): string {
  let s = socketBasename.startsWith(socketPrefix)
    ? socketBasename.slice(socketPrefix.length)
    : socketBasename.replace(/^\./, '');
  s = s.replace(/\.dtach$/, '');
  return s.replace(/_[0-9a-f]{6}$/, '');
}

/** Extract the rename-invariant hash from a socket basename, if present. */
export function hashOf(socketBasename: string): string | undefined {
  const m = socketBasename.replace(/\.dtach$/, '').match(/_([0-9a-f]{6})$/);
  return m ? m[1] : undefined;
}

/** Join a session to its live status from an already-loaded status map (see
 * `readStatuses`), by socket hash. `statuses` undefined (status feature off)
 * always yields undefined, and so does a session whose master is gone: a
 * recorded state cannot be current when the process that recorded it is not
 * running. Suppressing here — the one join every consumer goes through — is
 * what keeps the row badge, the row icon, the activity-bar waiting count, and
 * the `status` sort order from disagreeing, and it leaves the status FILE alone
 * (removal is `removeStatus` on kill, where the user has expressed intent) so
 * the deliberate no-decay rule for `waiting`/`done` is untouched. */
export function statusFor(
  session: { socket: string; alive: boolean },
  statuses: Map<string, SessionStatus> | undefined
): SessionStatus | undefined {
  if (!statuses || !session.alive) {
    return undefined;
  }
  const hash = hashOf(path.basename(session.socket));
  return hash ? statuses.get(hash) : undefined;
}

/** Extract the dtach socket path from a terminal's launch args, if present. */
export function socketFromTerminal(t: vscode.Terminal): string | undefined {
  const args = (t.creationOptions as vscode.TerminalOptions).shellArgs;
  if (Array.isArray(args)) {
    return args.find((a): a is string => typeof a === 'string' && a.endsWith('.dtach'));
  }
  return undefined;
}

/**
 * Reattach registry: socket -> the terminal attached to it, populated as this
 * activation creates terminals. It is what `findTerminalForSocket` falls back to
 * when a terminal's launch args no longer name its socket — a session renamed
 * while attached keeps its live terminal, whose args still carry the old path.
 * Session terminals are transient, so none survive a reload for it to rebuild.
 */
const terminalRegistry = new Map<string, vscode.Terminal>();

/** Associate a socket with its terminal for reattach lookups. */
export function registerTerminal(socket: string, term: vscode.Terminal): void {
  terminalRegistry.set(socket, term);
}

/** Drop a terminal from the registry (by value). Returns the socket it held, if any. */
export function unregisterTerminal(term: vscode.Terminal): string | undefined {
  for (const [socket, t] of terminalRegistry) {
    if (t === term) {
      terminalRegistry.delete(socket);
      return socket;
    }
  }
  return undefined;
}

/** Move a terminal's registry entry to a new socket (used by rename). */
export function rekeyTerminal(oldSocket: string, newSocket: string): void {
  const term = terminalRegistry.get(oldSocket);
  if (term) {
    terminalRegistry.delete(oldSocket);
    terminalRegistry.set(newSocket, term);
  }
}

/**
 * The open terminal known for certain to be attached to the session: matched by
 * (1) the socket in its launch args, then (2) the reattach registry, keyed by
 * socket (covers rename-while-attached). Never by name, so it is safe where a
 * wrong match would mislead (tab colour).
 */
function terminalBySocket(session: { socket: string }): vscode.Terminal | undefined {
  for (const t of vscode.window.terminals) {
    if (isLiveTerminal(t) && socketFromTerminal(t) === session.socket) {
      return t;
    }
  }
  const registered = terminalRegistry.get(session.socket);
  if (registered && isLiveTerminal(registered) && vscode.window.terminals.includes(registered)) {
    return registered;
  }
  return undefined;
}

/**
 * Find an open terminal attached to the given session. Queried live from
 * vscode.window.terminals, so a terminal the user closed never matches.
 *
 * Matched by socket (`terminalBySocket`), then, only when `reflectProcessTitle`
 * is disabled, by the pinned terminal name.
 */
export function findTerminalForSocket(session: { name: string; socket: string }): vscode.Terminal | undefined {
  const bySocket = terminalBySocket(session);
  if (bySocket) {
    return bySocket;
  }
  // When the terminal is named after the session (reflectProcessTitle off), one
  // whose args don't name the socket can still be matched by name.
  if (!config().reflectProcessTitle) {
    for (const t of vscode.window.terminals) {
      if (isLiveTerminal(t) && socketFromTerminal(t) === undefined && t.name === session.name) {
        return t;
      }
    }
  }
  return undefined;
}

/**
 * Whether VS Code still has a running process behind this terminal. An exited
 * terminal lingers in `window.terminals` until its tab is closed, and is never a
 * valid attach target — its dtach client is gone. This matters most on the
 * restart-in-place path: a client cannot outlive its master, so a session whose
 * master died mid-session (OOM kill) is guaranteed to have an exited terminal
 * still matching its socket, and reusing that corpse would `show()` a dead tab
 * and skip the restart entirely. Every other caller wants the same thing —
 * an exited terminal is not "attached", holds no reapable client pid, and
 * cannot be renamed into.
 */
function isLiveTerminal(t: vscode.Terminal): boolean {
  return t.exitStatus === undefined;
}

/** A compact relative age such as "2h ago" derived from a mtime. */
function relativeAge(mtimeMs: number): string {
  const secs = Math.max(0, Math.floor((Date.now() - mtimeMs) / 1000));
  if (secs < 60) {
    return `${secs}s ago`;
  }
  const mins = Math.floor(secs / 60);
  if (mins < 60) {
    return `${mins}m ago`;
  }
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  return `${Math.floor(hours / 24)}d ago`;
}

/** Pre-coloured row icons resolved from the extension's media dir. */
export interface SessionIcons {
  attached?: vscode.Uri; // green terminal (attached, at rest)
  waiting?: vscode.Uri; // amber bell (Claude blocked on the user)
}

/**
 * Rename-invariant identity of a session: its `_<hash>`, or the socket basename
 * for a legacy hashless socket. Keys per-row state (decorations, the armed
 * slot) so a rename neither drops nor misdirects it.
 */
export function sessionKey(session: { socket: string }): string {
  const base = path.basename(session.socket);
  return hashOf(base) ?? base;
}

/**
 * A per-row synthetic URI used *only* as a `FileDecoration` key (VS Code keys
 * decorations off `TreeItem.resourceUri`). The scheme is deliberately fake: a
 * real socket path here would hijack label/icon derivation (VS Code would apply
 * the file-icon theme and filename). Keyed on the rename-invariant hash, or the
 * socket basename for legacy hashless sockets.
 */
export function sessionResourceUri(session: { socket: string }): vscode.Uri {
  return vscode.Uri.from({ scheme: 'dtach-session', path: '/' + sessionKey(session) });
}

/**
 * Dims detached session rows: a `FileDecorationProvider` returning a muted
 * `color` for rows whose session is not attached in this window. It tints the
 * label only (never `iconPath`); SessionItem mutes the waiting and done icons on
 * detached rows itself.
 * Attach detection reuses `findTerminalForSocket` (the pid-registry-backed path),
 * so dimming survives a window reload the same way the icon does.
 */
export class DetachedRowDecorations implements vscode.FileDecorationProvider {
  private readonly _onDidChange = new vscode.EventEmitter<vscode.Uri[]>();
  readonly onDidChangeFileDecorations = this._onDidChange.event;
  private sessions = new Map<string, { name: string; socket: string }>();
  /** URI strings of the rows currently dimmed (detached), from the last sync.
   *  Used to fire only the rows whose dim-state flipped. */
  private dimmed = new Set<string>();

  /** Re-key the uri→session map from the current rows and, *only if* the set of
   *  dimmed (detached) rows changed, notify VS Code to re-query those specific
   *  rows. Called on each tree refresh, riding the same signal as the row icons.
   *
   *  A status-only update (the common refresh) leaves attach-state — and thus
   *  every decoration — unchanged; firing `undefined` ("refresh all") there
   *  would invalidate the whole decoration cache and flash every detached row's
   *  label to full strength for a frame before the dim is re-applied. So we
   *  compute the new dimmed set, fire only the URIs whose state flipped, and
   *  stay silent when nothing changed. Brand-new rows need no fire — VS Code
   *  queries `provideFileDecoration` for them as they render. */
  sync(sessions: { name: string; socket: string }[]): void {
    this.sessions = new Map(sessions.map((s) => [sessionResourceUri(s).toString(), s]));
    const nextDimmed = new Set<string>();
    for (const s of sessions) {
      if (findTerminalForSocket(s) === undefined) {
        nextDimmed.add(sessionResourceUri(s).toString());
      }
    }
    const changed: vscode.Uri[] = [];
    for (const uri of this.dimmed) {
      if (!nextDimmed.has(uri)) {
        changed.push(vscode.Uri.parse(uri));
      }
    }
    for (const uri of nextDimmed) {
      if (!this.dimmed.has(uri)) {
        changed.push(vscode.Uri.parse(uri));
      }
    }
    this.dimmed = nextDimmed;
    if (changed.length > 0) {
      this._onDidChange.fire(changed);
    }
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== 'dtach-session') {
      return undefined; // cheap bail: VS Code queries this for every decorated uri
    }
    const session = this.sessions.get(uri.toString());
    if (!session || findTerminalForSocket(session) !== undefined) {
      return undefined; // unknown row, or attached in this window → full strength
    }
    return new vscode.FileDecoration(undefined, undefined, new vscode.ThemeColor('disabledForeground'));
  }
}

/** Internal command VS Code calls back with the `Terminal` for an instance id
 * (see `TerminalTabDecorations`). Not contributed in package.json. */
export const RESOLVE_TERMINAL_COMMAND = '_dtachSessions.resolveTerminal';

/** VS Code's internal marshalling id for a terminal argument: an object carrying
 * it and an `instanceId` reaches an extension's command as a `Terminal`. */
const TERMINAL_MARSHALLED_ID = 15;

/** The theme colour a session's terminal tab takes for an effective state, or
 * undefined for the default colour. */
function tabColor(state: SessionState | undefined): string | undefined {
  switch (state) {
    case 'waiting':
      return 'charts.yellow';
    case 'done':
      return 'charts.green';
    default:
      return undefined;
  }
}

/** The instance id in a `vscode-terminal:/<workspaceId>/<instanceId>` URI. */
function terminalInstanceId(uri: vscode.Uri): number | undefined {
  const m = uri.scheme === 'vscode-terminal' ? uri.path.match(/\/(\d+)$/) : null;
  return m ? Number(m[1]) : undefined;
}

/** A terminal tab VS Code has asked about. */
interface TerminalTab {
  uri: vscode.Uri;
  /** The tab's terminal, once identified. An id never changes terminal. */
  terminal?: vscode.Terminal;
  /** Theme colour last returned to VS Code. */
  color?: string;
  /** The lookup in flight, if any. */
  lookup?: Promise<void>;
  /** Where an unidentified tab is up to: `new` (no lookup finished; stays here
   * while colours are off), `missed` (waiting for a terminal to open), or
   * `retry`, the last lookup before it is forgotten. */
  phase: 'new' | 'missed' | 'retry';
}

/**
 * Colours the tab text of session terminals by run-state. VS Code asks every
 * `FileDecorationProvider` about each terminal tab, by a URI that carries only
 * an internal instance id. That id is resolved to its exact `Terminal` by having
 * the built-in `runCommands` call `RESOLVE_TERMINAL_COMMAND`, which makes VS Code
 * convert the id. All of this is undocumented: anything unexpected leaves the
 * tab its default colour, and while colours are off no lookup is made.
 */
export class TerminalTabDecorations implements vscode.FileDecorationProvider {
  private readonly _onDidChange = new vscode.EventEmitter<vscode.Uri[]>();
  readonly onDidChangeFileDecorations = this._onDidChange.event;
  private readonly tabs = new Map<string, TerminalTab>();
  private colors: ReadonlyMap<vscode.Terminal, string> = new Map();
  /** Lookups in flight, by token, with the terminal each was answered with. */
  private readonly replies = new Map<number, vscode.Terminal | undefined>();
  private lastToken = 0;

  private enabled(): boolean {
    const { colorTerminalTabs, showClaudeStatus } = config();
    return colorTerminalTabs && showClaudeStatus;
  }

  /** Take each terminal's current colour and have VS Code re-ask about the tabs
   * whose colour changed. Called on every tree refresh. */
  sync(colors: ReadonlyMap<vscode.Terminal, string>): void {
    this.colors = colors;
    const enabled = this.enabled();
    const changed: vscode.Uri[] = [];
    for (const [key, tab] of this.tabs) {
      if (tab.terminal) {
        if (!vscode.window.terminals.includes(tab.terminal)) {
          this.tabs.delete(key); // closed: its tab is gone, nothing to recolour
        } else if (tab.color !== (enabled ? colors.get(tab.terminal) : undefined)) {
          changed.push(tab.uri);
        }
      } else if (enabled && tab.phase === 'new' && !tab.lookup) {
        this.tabs.delete(key); // VS Code asks afresh, which looks it up
        changed.push(tab.uri);
      }
    }
    this.fire(changed);
  }

  /** Give each unidentified tab its one retry. Called when a terminal opens, in
   * case VS Code asked about its tab before the extension host knew of it. */
  retryUnresolved(): void {
    if (!this.enabled()) {
      return;
    }
    const retry = [...this.tabs.values()].filter((tab) => tab.phase === 'missed');
    for (const tab of retry) {
      tab.phase = 'retry';
    }
    this.fire(retry.map((tab) => tab.uri));
  }

  private fire(uris: vscode.Uri[]): void {
    if (uris.length > 0) {
      this._onDidChange.fire(uris);
    }
  }

  provideFileDecoration(uri: vscode.Uri): vscode.ProviderResult<vscode.FileDecoration> {
    const id = terminalInstanceId(uri);
    return id === undefined ? undefined : this.decorate(uri, id);
  }

  private async decorate(uri: vscode.Uri, id: number): Promise<vscode.FileDecoration | undefined> {
    const key = uri.toString();
    let tab = this.tabs.get(key);
    if (!tab) {
      tab = { uri, phase: 'new' };
      this.tabs.set(key, tab);
    }
    if (!this.enabled()) {
      tab.color = undefined;
      if (!tab.terminal && !tab.lookup) {
        tab.phase = 'new';
      }
      return undefined;
    }
    if (!tab.terminal && tab.phase !== 'missed') {
      tab.lookup ??= this.identify(key, tab, id);
      await tab.lookup;
    }
    // Read after the lookup, so a sync or a setting change during it counts.
    tab.color = tab.terminal && this.enabled() ? this.colors.get(tab.terminal) : undefined;
    return tab.color
      ? new vscode.FileDecoration(undefined, undefined, new vscode.ThemeColor(tab.color))
      : undefined;
  }

  private async identify(key: string, tab: TerminalTab, id: number): Promise<void> {
    tab.terminal = await this.lookUpTerminal(id);
    tab.lookup = undefined;
    if (tab.terminal) {
      return;
    }
    if (tab.phase === 'retry') {
      this.tabs.delete(key);
    } else {
      tab.phase = 'missed';
    }
  }

  /** The open terminal with this instance id. Lookups overlap, so a token ties
   * each reply to its request. Never rejects. */
  private async lookUpTerminal(id: number): Promise<vscode.Terminal | undefined> {
    const token = ++this.lastToken;
    this.replies.set(token, undefined);
    try {
      await vscode.commands.executeCommand('runCommands', {
        commands: [
          {
            command: RESOLVE_TERMINAL_COMMAND,
            args: [{ $mid: TERMINAL_MARSHALLED_ID, instanceId: id }, token],
          },
        ],
      });
    } catch {
      // runCommands gone or changed: unidentified
    }
    const terminal = this.replies.get(token);
    this.replies.delete(token);
    return terminal && vscode.window.terminals.includes(terminal) ? terminal : undefined;
  }

  /** Record VS Code's reply to a lookup. Must not throw: `runCommands` shows the
   * user an error when the command it runs fails. */
  acceptTerminal(terminal: vscode.Terminal | undefined, token: number): void {
    if (this.replies.has(token)) {
      this.replies.set(token, terminal);
    }
  }
}

/** A destructive row action awaiting inline confirmation. */
export type ArmedAction = 'kill' | 'restart';

/** How long a row stays armed before it disarms by itself. */
export const ARM_TIMEOUT_MS = 5000;

export class SessionItem extends vscode.TreeItem {
  constructor(
    public readonly session: DtachSession,
    icons?: SessionIcons,
    status?: SessionStatus,
    armed?: ArmedAction
  ) {
    super(session.name, vscode.TreeItemCollapsibleState.None);
    const attached = findTerminalForSocket(session) !== undefined;
    // Attach-state in the contextValue gates the per-row inline icons: detached
    // rows show play (attach), attached rows show pause (detach). Restart and
    // Kill match both via a `viewItem =~ /^dtachSession-/` clause.
    this.contextValue = attached ? 'dtachSession-attached' : 'dtachSession-detached';
    // Synthetic key for the detached-row dimming decoration (see
    // DetachedRowDecorations). A fake scheme, so it never drives label/icon.
    this.resourceUri = sessionResourceUri(session);

    const state = effectiveState(status); // one decay pass, shared by badge + icon
    const badge = labelForState(state, status?.tool);
    const mtimeAge = relativeAge(session.mtimeMs);
    // The trailing time is activity-relative when a status exists — measured from
    // the last hook event, so it tracks what Claude is doing — and falls back to
    // the socket mtime otherwise (nothing is ever written to a dtach socket, so
    // mtime is pinned at creation and never moves on attach/detach). This keys on
    // the status *existing*, not on `state`: a decayed status (idle, or stale
    // working) still has a meaningful ts (time since Claude last acted), so we
    // keep using it. The tooltip keeps the honest creation-time mtime.
    const shownAge = status ? relativeAge(status.ts) : mtimeAge;
    // Run-state badge in the description (status-state), separate from
    // contextValue (attach-state); the two compose without either suppressing
    // the other. The badge leads so it reads at a glance.
    const base = attached ? `attached · ${shownAge}` : shownAge;
    this.description = badge ? `${badge} · ${base}` : base;
    this.tooltip =
      `${session.socket}\ncreated ${mtimeAge}` +
      `${attached ? '\nattached in this window' : ''}` +
      `${badge ? `\nclaude: ${badge}` : ''}`;

    // Icon by effective run-state: a spinner for busy (motion is the cue, so the
    // codicon-colour wash on selection is moot here), a baked amber bell for
    // attached waiting (where colour IS the signal and must survive selection — same
    // reason the attached green is a baked SVG, not a recoloured codicon), a
    // green check for done (a check's meaning rides on its shape, so the
    // colour-wash on selection is acceptable and a themed codicon suffices), and
    // the attached/detached terminal icon at rest.
    switch (state) {
      case 'working':
      case 'tool':
        this.iconPath = new vscode.ThemeIcon('loading~spin');
        break;
      case 'waiting':
        // Amber when attached; muted when detached, so the row recedes whole
        // with its dimmed label. Grey carries no signal of its own, so a themed
        // codicon will do there.
        this.iconPath = attached
          ? icons?.waiting ?? new vscode.ThemeIcon('bell', new vscode.ThemeColor('charts.yellow'))
          : new vscode.ThemeIcon('bell', new vscode.ThemeColor('disabledForeground'));
        break;
      case 'done':
        // Green when attached; muted when detached so a finished-and-dormant
        // session recedes with its dimmed label, like the waiting bell above.
        this.iconPath = new vscode.ThemeIcon(
          'check',
          new vscode.ThemeColor(attached ? 'charts.green' : 'disabledForeground')
        );
        break;
      default:
        this.iconPath = attached
          ? icons?.attached ?? new vscode.ThemeIcon('terminal', new vscode.ThemeColor('charts.green'))
          : new vscode.ThemeIcon('terminal');
    }
    this.command = {
      command: 'dtachSessions.attach',
      title: 'Attach',
      arguments: [session],
    };

    // Armed for inline confirmation: the `dtachConfirm-` prefix falls outside
    // every `dtachSession-` inline clause, so the row's normal actions give way
    // to Confirm/Cancel. The icon changes shape (not just colour, which the
    // selection wash would hide), and a row click does nothing.
    if (armed) {
      this.contextValue = `dtachConfirm-${armed}`;
      this.description = armed === 'kill' ? 'Kill?' : 'Restart?';
      this.iconPath = new vscode.ThemeIcon(
        armed === 'kill' ? 'trash' : 'debug-restart',
        new vscode.ThemeColor('charts.red')
      );
      this.command = undefined;
    }
  }
}

export class DtachTreeProvider implements vscode.TreeDataProvider<SessionItem> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private readonly icons: SessionIcons;

  constructor(extensionUri?: vscode.Uri, private readonly decorations?: DetachedRowDecorations) {
    this.icons = extensionUri
      ? {
          attached: vscode.Uri.joinPath(extensionUri, 'media', 'terminal-green.svg'),
          waiting: vscode.Uri.joinPath(extensionUri, 'media', 'state-waiting.svg'),
        }
      : {};
  }

  /**
   * The one row armed for inline Kill/Restart confirmation, if any. Held here,
   * not on SessionItem, because rows are rebuilt on every refresh.
   */
  private armedSlot?: { key: string; action: ArmedAction; timer: ReturnType<typeof setTimeout> };

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  /** Arm `session` for `action`, displacing any other armed row. */
  arm(session: DtachSession, action: ArmedAction): void {
    this.clearArmed();
    this.armedSlot = {
      key: sessionKey(session),
      action,
      timer: setTimeout(() => this.disarm(), ARM_TIMEOUT_MS),
    };
    this.refresh();
  }

  /**
   * Drop the armed row (cancel or timeout) and redraw. Given a session, only
   * when that session is the armed one, so a stale ✕ can't cancel another row.
   */
  disarm(session?: DtachSession): void {
    if (session && !this.isArmed(session)) {
      return;
    }
    if (this.clearArmed()) {
      this.refresh();
    }
  }

  /** Cancel any pending auto-disarm (extension deactivation). */
  dispose(): void {
    this.clearArmed();
  }

  private isArmed(session: DtachSession): boolean {
    return this.armedSlot?.key === sessionKey(session);
  }

  /**
   * Take the armed action and its session, clearing the slot without a redraw
   * (the action that follows refreshes). The session is resolved fresh from the
   * socket directory so a rename while armed confirms against the current path.
   * Only for `clicked`'s own row: a stale ✓ on a row no longer armed (another
   * row armed since, before the redraw landed) takes nothing.
   */
  takeArmed(clicked: DtachSession): { session: DtachSession; action: ArmedAction } | undefined {
    const slot = this.armedSlot;
    if (!slot || !this.isArmed(clicked)) {
      return undefined;
    }
    this.clearArmed();
    const session = this.listSessions().find((s) => sessionKey(s) === slot.key);
    return session ? { session, action: slot.action } : undefined;
  }

  private clearArmed(): boolean {
    if (!this.armedSlot) {
      return false;
    }
    clearTimeout(this.armedSlot.timer);
    this.armedSlot = undefined;
    return true;
  }

  getTreeItem(element: SessionItem): vscode.TreeItem {
    return element;
  }

  /**
   * List sessions joined to their live status by hash, honouring
   * `showClaudeStatus` (off ⇒ every status undefined). The single status-join
   * pass shared by `getChildren` (row rendering) and `attention` (the
   * activity-bar badge and tab colours), so none can disagree about a session's
   * state.
   */
  private sessionsWithStatus(): { session: DtachSession; status?: SessionStatus }[] {
    const cfg = config();
    const statuses = cfg.showClaudeStatus ? readStatuses(cfg.socketDir) : undefined;
    return this.listSessions().map((session) => ({ session, status: statusFor(session, statuses) }));
  }

  getChildren(): SessionItem[] {
    const rows = this.sessionsWithStatus();
    // Re-evaluate detached-row dimming on the same signal as the rows, so
    // attach/detach/reload updates the dim without a manual refresh.
    this.decorations?.sync(rows.map(({ session }) => session));
    const armedKey = this.armedSlot?.key;
    let armedListed = false;
    const items = rows.map(({ session, status }) => {
      const armed = armedKey !== undefined && sessionKey(session) === armedKey;
      armedListed ||= armed;
      return new SessionItem(session, this.icons, status, armed ? this.armedSlot?.action : undefined);
    });
    if (armedKey !== undefined && !armedListed) {
      this.clearArmed(); // armed session went away by another route
    }
    return items;
  }

  /**
   * What the sessions' effective (post-decay) run-states ask for outside the
   * rows: how many are `waiting` (the activity-bar badge), and the theme colour
   * of each attached session's terminal tab, where it has one. Both are empty
   * when the status feature is off (every joined status is then undefined).
   * Shares the join and `effectiveState` source with the per-row badge and icon,
   * so neither can disagree with the rows.
   */
  attention(): { waiting: number; tabColors: Map<vscode.Terminal, string> } {
    let waiting = 0;
    const tabColors = new Map<vscode.Terminal, string>();
    for (const { session, status } of this.sessionsWithStatus()) {
      const state = effectiveState(status);
      if (state === 'waiting') {
        waiting += 1;
      }
      const color = tabColor(state);
      if (color) {
        const terminal = terminalBySocket(session);
        if (terminal) {
          tabColors.set(terminal, color);
        }
      }
    }
    return { waiting, tabColors };
  }

  /**
   * List sockets in the configured directory: entries matching the prefix that
   * end in `.dtach` and are actually sockets, ordered per `sortBy` (default
   * `created`, i.e. newest by `mtime` first — the historical behaviour).
   */
  listSessions(): DtachSession[] {
    const { socketDir, socketPrefix, sortBy, showClaudeStatus } = config();
    let entries: string[];
    try {
      entries = fs.readdirSync(socketDir);
    } catch (err) {
      // A not-yet-created socket directory is normal (e.g. first run before any
      // session exists) — show nothing rather than an error. Surface real
      // failures such as permission errors.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      vscode.window.showErrorMessage(
        `dtach Sessions: cannot read socket directory ${socketDir}: ${(err as Error).message}`
      );
      return [];
    }
    // One liveness read per listing, joined per row below: correct on the first
    // getChildren at activation AND on every later refresh, where an
    // activation-time snapshot would go stale the moment a master died.
    const bound = readBoundSockets();
    const sessions: DtachSession[] = [];
    for (const f of entries) {
      if (!f.startsWith(socketPrefix) || !f.endsWith('.dtach')) {
        continue;
      }
      const socket = path.join(socketDir, f);
      let st: fs.Stats;
      try {
        st = fs.statSync(socket);
      } catch {
        continue;
      }
      if (!st.isSocket()) {
        continue;
      }
      sessions.push({
        name: displayName(f, socketPrefix),
        socket,
        mtimeMs: st.mtimeMs,
        ctimeMs: st.ctimeMs,
        alive: !bound || socketIsBound(bound, socket),
      });
    }
    switch (sortBy) {
      case 'lastAttached':
        return sessions.sort((a, b) => b.ctimeMs - a.ctimeMs);
      case 'name':
        return sessions.sort((a, b) => a.name.localeCompare(b.name));
      case 'status': {
        // Joins statuses itself (rather than taking a pre-joined list) so
        // listSessions() stays a single self-contained entry point; reuses the
        // same effectiveState the row icon and attention() derive from, so
        // this order can never disagree with what a row shows.
        const statuses = showClaudeStatus ? readStatuses(socketDir) : undefined;
        return sessions.sort((a, b) => {
          const statusA = statusFor(a, statuses);
          const statusB = statusFor(b, statuses);
          const priorityDiff = statusPriority(effectiveState(statusA)) - statusPriority(effectiveState(statusB));
          if (priorityDiff !== 0) {
            return priorityDiff;
          }
          return (statusB?.ts ?? b.mtimeMs) - (statusA?.ts ?? a.mtimeMs);
        });
      }
      case 'activity': {
        // The row's shown age, newest first: same statusFor join as the row
        // description, so a dead session's stale ts never lifts it.
        const statuses = showClaudeStatus ? readStatuses(socketDir) : undefined;
        const shownTs = (s: DtachSession) => statusFor(s, statuses)?.ts ?? s.mtimeMs;
        return sessions.sort((a, b) => shownTs(b) - shownTs(a));
      }
      case 'created':
      default:
        return sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
    }
  }
}
