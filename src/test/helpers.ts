import * as assert from 'assert';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import type { DtachSessionsApi } from '../extension';
import { hashOf, readBoundSockets, socketIsBound } from '../provider';
import type { DtachSession, DtachTreeProvider, SessionItem } from '../provider';

/** The throwaway HOME the runner launched VS Code with. */
export const HOME = process.env.DTACH_IT_HOME ?? '';
export const SOCKET_DIR = path.join(HOME, '.dtach-sessions');
export const STATUS_DIR = path.join(SOCKET_DIR, 'status');
export const CWD_DIR = path.join(SOCKET_DIR, 'cwd');
export const EXTENSION_ID = 'CleverMonkey.dtach-sessions';

/** Refuse to run anywhere but the runner's temp HOME, so a test can never reach
 * the real socket directory or Claude settings. */
function assertIsolated(): void {
  assert.ok(HOME, 'DTACH_IT_HOME is unset: run the suite through `npm test`');
  assert.strictEqual(os.homedir(), HOME, 'extension host HOME is not the temp HOME');
}

/** What activate() returned: the live instances behind the view and tabs. */
export async function api(): Promise<DtachSessionsApi> {
  const ext = vscode.extensions.getExtension<DtachSessionsApi>(EXTENSION_ID);
  assert.ok(ext, 'extension not found');
  const exported = ext.isActive ? ext.exports : await ext.activate();
  assert.ok(exported?.provider, 'activate() did not return the provider');
  return exported;
}

/** The live tree provider the view renders. */
export async function provider(): Promise<DtachTreeProvider> {
  return (await api()).provider;
}

/** Poll `fn` until it returns a truthy value, then return it. */
export async function waitFor<T>(
  fn: () => T | PromiseLike<T>,
  what: string,
  timeoutMs = 10_000
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) {
      return v as NonNullable<T>;
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    }
    await sleep(100);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Current tree rows, built the way the view builds them. */
export async function rows(): Promise<SessionItem[]> {
  return (await provider()).getChildren();
}

/** The row labelled `name`, or undefined. */
export async function row(name: string): Promise<SessionItem | undefined> {
  return (await rows()).find((r) => r.session.name === name);
}

/** The row labelled `name`, waiting for it to appear. */
export function waitRow(name: string): Promise<SessionItem> {
  return waitFor(() => row(name), `row "${name}"`);
}

/** Socket files in the temp socket dir whose display name is `name`. */
export function socketsNamed(name: string): string[] {
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(SOCKET_DIR);
  } catch {
    return [];
  }
  const re = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_[0-9a-f]{6}\\.dtach$`);
  return entries.filter((f) => re.test(f)).map((f) => path.join(SOCKET_DIR, f));
}

export function hashOfSocket(socket: string): string {
  const h = hashOf(path.basename(socket));
  assert.ok(h, `no hash in ${socket}`);
  return h;
}

/** Pids whose command line names the session's `_<hash>.dtach` (master and clients). */
export function pgrepHash(hash: string): number[] {
  const r = cp.spawnSync('pgrep', ['-f', `_${hash}\\.dtach`], { encoding: 'utf8' });
  return (r.stdout || '')
    .split(/\s+/)
    .map((s) => parseInt(s, 10))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/** SIGKILL everything holding the session's socket, leaving the socket file. */
export function pkillHash(hash: string): void {
  cp.spawnSync('pkill', ['-9', '-f', `_${hash}\\.dtach`]);
}

/** A dtach master is listening on `socket` (by hash, as the extension checks). */
export function isBound(socket: string): boolean {
  const bound = readBoundSockets();
  assert.ok(bound, '/proc/net/unix unreadable');
  return socketIsBound(bound, socket);
}

/** argv of a live process, or [] once it has gone. */
export function cmdline(pid: number): string[] {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
  } catch {
    return [];
  }
}

/** The live terminal whose launch args name `socket`, if any. */
export function terminalFor(socket: string): vscode.Terminal | undefined {
  return vscode.window.terminals.find((t) => {
    const args = (t.creationOptions as vscode.TerminalOptions).shellArgs;
    return t.exitStatus === undefined && Array.isArray(args) && args.includes(socket);
  });
}

// --- Prompts -------------------------------------------------------------------
//
// Tests compile into out/test/, inside the extension folder, so the extension
// host hands them the extension's own `vscode` API object: stubbing a method on
// it intercepts the extension's calls.

export interface Prompts {
  /** Answers handed out in order by `showInputBox`; undefined dismisses. */
  inputAnswers: (string | undefined)[];
  /** Answers handed out in order by modal `showWarningMessage` calls. */
  modalAnswers: (string | undefined)[];
  input: sinon.SinonStub;
  warning: sinon.SinonStub;
  info: sinon.SinonStub;
}

let sandbox: sinon.SinonSandbox | undefined;
export let prompts: Prompts;

function stubPrompts(): void {
  sandbox = sinon.createSandbox();
  const p = { inputAnswers: [], modalAnswers: [] } as unknown as Prompts;
  p.input = sandbox
    .stub(vscode.window, 'showInputBox')
    .callsFake(async () => p.inputAnswers.shift());
  p.warning = sandbox
    .stub(vscode.window, 'showWarningMessage')
    .callsFake((async (_msg: string, opts?: unknown) => {
      const modal = typeof opts === 'object' && opts !== null && (opts as vscode.MessageOptions).modal;
      return modal ? p.modalAnswers.shift() : undefined;
    }) as any);
  p.info = sandbox.stub(vscode.window, 'showInformationMessage').resolves(undefined as any);
  prompts = p;
}

/** Record every QuickPick the extension creates (the folder picker uses
 * createQuickPick, not showQuickPick), handing back the real instances. */
export function captureQuickPicks(): vscode.QuickPick<any>[] {
  assert.ok(sandbox, 'captureQuickPicks outside a test');
  const picks: vscode.QuickPick<any>[] = [];
  const real = vscode.window.createQuickPick.bind(vscode.window);
  sandbox.stub(vscode.window, 'createQuickPick').callsFake(() => {
    const qp = real();
    picks.push(qp);
    return qp;
  });
  return picks;
}

/** Accept the active item of the open QuickPick, retrying until `done`
 * settles: the picker may not be showing yet when the first accept runs. */
export async function acceptUntil(done: Thenable<unknown>, what: string): Promise<void> {
  let settled = false;
  void Promise.resolve(done).finally(() => (settled = true));
  await waitFor(async () => {
    if (!settled) {
      await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
      await sleep(200);
    }
    return settled;
  }, what);
  await done;
}

/** Every message text passed to a stub. */
export function messages(stub: sinon.SinonStub): string[] {
  return stub.getCalls().map((c) => String(c.args[0]));
}

let counter = 0;
/** A session name unique to this run, so tests never share a row. */
export function uniqueName(base: string): string {
  counter += 1;
  return `${base}${counter}x`;
}

/** Create a session through the + command and wait until its master is bound. */
export async function createSession(name: string): Promise<{ socket: string; hash: string }> {
  prompts.inputAnswers.push(name);
  await vscode.commands.executeCommand('dtachSessions.create');
  const socket = await waitFor(() => socketsNamed(name)[0], `socket for "${name}"`);
  await waitFor(() => isBound(socket), `master bound on ${socket}`);
  await waitRow(name);
  return { socket, hash: hashOfSocket(socket) };
}

/** The session object for a row, refreshed from the socket dir. */
export async function session(name: string): Promise<DtachSession> {
  return (await waitRow(name)).session;
}

/** Close every terminal, kill every session in the temp socket dir, clear
 * statuses and settings, so tests do not depend on order. */
export async function killAllSessions(): Promise<void> {
  for (const t of vscode.window.terminals) {
    t.dispose();
  }
  await waitFor(() => vscode.window.terminals.length === 0, 'terminals to close');
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(SOCKET_DIR);
  } catch {
    // no sessions were made
  }
  for (const f of entries.filter((e) => e.endsWith('.dtach'))) {
    const h = hashOf(f);
    if (h) {
      pkillHash(h);
    }
    fs.rmSync(path.join(SOCKET_DIR, f), { force: true });
  }
  // Emptied, not replaced: the extension watches this directory from activate,
  // and removing it would end the watch for every later test.
  fs.mkdirSync(STATUS_DIR, { recursive: true });
  for (const f of fs.readdirSync(STATUS_DIR)) {
    fs.rmSync(path.join(STATUS_DIR, f), { recursive: true, force: true });
  }
  fs.rmSync(CWD_DIR, { recursive: true, force: true });
  const cfg = vscode.workspace.getConfiguration('dtachSessions');
  for (const key of ['startupCommand', 'sortBy']) {
    if (cfg.inspect(key)?.globalValue !== undefined) {
      await cfg.update(key, undefined, vscode.ConfigurationTarget.Global);
    }
  }
  const p = await provider();
  p.disarm();
  p.refresh();
}

/** The folder `cwd/<hash>.json` names, or undefined when there is no
 * readable record. */
export function cwdRecord(hash: string): string | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(CWD_DIR, `${hash}.json`), 'utf8')).cwd;
  } catch {
    return undefined;
  }
}

/** cwd of a live process, or undefined once it has gone. */
export function procCwd(pid: number): string | undefined {
  try {
    return fs.readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return undefined;
  }
}

/** cwd of the shell the session's dtach master runs (the master's child). The
 * `-A` client that launched the master is also an `-A` process, and the master
 * is ITS child, so skip children that are themselves dtach processes for the
 * session. */
export function shellCwd(hash: string): string | undefined {
  const dtachPids = pgrepHash(hash);
  for (const pid of dtachPids) {
    if (!cmdline(pid).includes('-A')) {
      continue;
    }
    const kids = cp.spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).stdout.trim();
    for (const kid of kids.split(/\s+/).filter(Boolean)) {
      if (dtachPids.includes(Number(kid))) {
        continue;
      }
      const cwd = procCwd(Number(kid));
      if (cwd !== undefined) {
        return cwd;
      }
    }
  }
  return undefined;
}

/** Detach `name` and wait for its row to read detached. */
export async function detach(name: string): Promise<void> {
  await vscode.commands.executeCommand('dtachSessions.detach', await session(name));
  await waitFor(
    async () => (await row(name))?.contextValue === 'dtachSession-detached',
    `"${name}" detached`
  );
}

/** Register the per-test isolation hooks inside a `describe`. */
export function useSessionHooks(): void {
  before(assertIsolated);
  beforeEach(() => stubPrompts());
  afterEach(async () => {
    try {
      await killAllSessions();
    } finally {
      sandbox?.restore();
      sandbox = undefined;
    }
  });
}

// --- Working-directory helpers ---------------------------------------------------

/** A fresh folder under the test HOME. */
export function tempFolder(base: string): string {
  return fs.mkdtempSync(path.join(HOME, `${base}-`));
}

/** Create a session whose shell has `cd`'d into `folder` (via startupCommand,
 * the extension's own sendText into the new terminal). */
export async function sessionIn(name: string, folder: string): Promise<{ socket: string; hash: string }> {
  await vscode.workspace
    .getConfiguration('dtachSessions')
    .update('startupCommand', `cd '${folder}'`, vscode.ConfigurationTarget.Global);
  const made = await createSession(name);
  let last: string | undefined;
  await waitFor(() => (last = shellCwd(made.hash)) === folder, 'session shell to enter the folder').catch(
    (e: Error) => {
      throw new Error(`${e.message} (shell is in ${last}, want ${folder})`);
    }
  );
  return made;
}

/** Detach `name`, then wait until the create terminal's `-A` client has exited
 * and only the master is left: the master is that client's child, so a client
 * still exiting is a second process with a child on the socket. */
export async function detachToMaster(name: string, hash: string): Promise<void> {
  await detach(name);
  await waitFor(
    () => pgrepHash(hash).filter((p) => cmdline(p).includes('-A')).length === 1,
    'create client to exit'
  );
}

/** Attach to `name` and return the attach client's pid once it has exec'd. */
export async function attachClient(name: string, socket: string): Promise<number> {
  await vscode.commands.executeCommand('dtachSessions.attach', await session(name));
  const term = await waitFor(() => terminalFor(socket), 'attach terminal');
  const pid = await waitFor(() => term.processId, 'terminal pid');
  await waitFor(() => cmdline(pid)[0] === name, 'attach client exec');
  const argv = cmdline(pid);
  assert.ok(argv.includes('-a') && !argv.includes('-A'), 'terminal pid is not a dtach -a client');
  return pid;
}

/**
 * Put a wrapper named `lsof` first on the extension host's PATH (tests share its
 * process, so its exec calls see the change). `fail` makes every call fail;
 * otherwise it logs the call and runs the real lsof. `failPidLookup` fails only
 * the `lsof -t <socket>` pid lookup, forcing the pgrep fallback (which also
 * sees attached clients) on hosts where lsof answers it. Returns the log path
 * and a restore function.
 */
export function shimLsof(
  fail: boolean,
  failPidLookup = false
): { log: string; restore: () => void } {
  const dir = fs.mkdtempSync(path.join(HOME, 'lsof-shim-'));
  const log = path.join(dir, 'calls.log');
  const real = (process.env.PATH ?? '')
    .split(':')
    .map((d) => path.join(d, 'lsof'))
    .find((p) => fs.existsSync(p));
  const pidLookup = failPidLookup ? `[ "$1" = -t ] && exit 1\n` : '';
  const body = fail
    ? 'exit 1'
    : `${pidLookup}echo "$*" >> '${log}'\nexec '${real}' "$@"`;
  fs.writeFileSync(path.join(dir, 'lsof'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${dir}:${saved}`;
  return { log, restore: () => (process.env.PATH = saved) };
}
