import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  HOME,
  cmdline,
  createSession,
  detach,
  messages,
  pgrepHash,
  prompts,
  session,
  shellCwd,
  sleep,
  terminalFor,
  uniqueName,
  useSessionHooks,
  waitFor,
} from '../helpers';

/** cwd of a live process, or undefined once it has gone. */
function procCwd(pid: number): string | undefined {
  try {
    return fs.readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return undefined;
  }
}

/** A fresh folder under the test HOME. */
function tempFolder(base: string): string {
  return fs.mkdtempSync(path.join(HOME, `${base}-`));
}

/** Create a session whose shell has `cd`'d into `folder` (via startupCommand,
 * the extension's own sendText into the new terminal). */
async function sessionIn(name: string, folder: string): Promise<{ socket: string; hash: string }> {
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
async function detachToMaster(name: string, hash: string): Promise<void> {
  await detach(name);
  await waitFor(
    () => pgrepHash(hash).filter((p) => cmdline(p).includes('-A')).length === 1,
    'create client to exit'
  );
}

/** Attach to `name` and return the attach client's pid once it has exec'd. */
async function attachClient(name: string, socket: string): Promise<number> {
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
 * otherwise it logs the call and runs the real lsof. Returns the log path and a
 * restore function.
 */
function shimLsof(fail: boolean): { log: string; restore: () => void } {
  const dir = fs.mkdtempSync(path.join(HOME, 'lsof-shim-'));
  const log = path.join(dir, 'calls.log');
  const real = (process.env.PATH ?? '')
    .split(':')
    .map((d) => path.join(d, 'lsof'))
    .find((p) => fs.existsSync(p));
  const body = fail
    ? 'exit 1'
    : `echo "$*" >> '${log}'\nexec '${real}' "$@"`;
  fs.writeFileSync(path.join(dir, 'lsof'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${dir}:${saved}`;
  return { log, restore: () => (process.env.PATH = saved) };
}

describe('attach working directory', () => {
  useSessionHooks();

  it('a fresh attach client starts in the session shell\'s folder', async () => {
    const name = uniqueName('cwd');
    const folder = tempFolder('work');
    const { socket, hash } = await sessionIn(name, folder);
    await detachToMaster(name, hash);

    const pid = await attachClient(name, socket);
    assert.strictEqual(procCwd(pid), folder);
  });

  it('an unresolvable cwd falls back to the default and still attaches', async () => {
    const name = uniqueName('nocwd');
    const folder = tempFolder('gone');
    const { socket, hash } = await sessionIn(name, folder);
    await detachToMaster(name, hash);

    // The shell lookup fails (no lsof answers): sessionCwd resolves undefined
    // while the master stays alive.
    // A detach this soon after create trips the fast-close warning on the
    // create terminal; only the attach's own warnings matter here.
    prompts.warning.resetHistory();
    const shim = shimLsof(true);
    let pid: number;
    try {
      pid = await attachClient(name, socket);
    } finally {
      shim.restore();
    }
    assert.notStrictEqual(procCwd(pid), folder, 'cwd resolved despite the failed lookup');
    await sleep(2000); // past the fast-close window: a doomed terminal would have died
    assert.ok(terminalFor(socket), 'attach terminal exited');
    assert.ok(
      !messages(prompts.warning).some((m) => m.includes('dtachSessions.dtachPath')),
      'launch-failure warning fired'
    );
  });

  it('a deleted session folder falls back to the default and still attaches', async () => {
    const name = uniqueName('rmcwd');
    const folder = tempFolder('rm');
    const { socket, hash } = await sessionIn(name, folder);
    await detachToMaster(name, hash);
    fs.rmdirSync(folder);

    const pid = await attachClient(name, socket);
    const cwd = procCwd(pid);
    assert.ok(cwd && !cwd.startsWith(folder), `attach client started in ${cwd}`);
    await sleep(2000);
    assert.ok(terminalFor(socket), 'attach terminal exited');
  });

  it('attaching to an attached session reuses its terminal and looks nothing up', async () => {
    const name = uniqueName('reuse');
    const { socket } = await createSession(name);
    const term = await waitFor(() => terminalFor(socket), 'create terminal');
    const before = vscode.window.terminals.length;

    const shim = shimLsof(false);
    try {
      await vscode.commands.executeCommand('dtachSessions.attach', await session(name));
      await sleep(500);
      assert.strictEqual(vscode.window.terminals.length, before, 'a second terminal was created');
      assert.strictEqual(terminalFor(socket), term, 'attach did not reuse the open terminal');
      assert.ok(!fs.existsSync(shim.log), 'cwd lookup ran on reuse');

      // Control: a fresh attach does run the lookup through the shim.
      await detach(name);
      await attachClient(name, socket);
      assert.ok(fs.existsSync(shim.log), 'shim never saw the fresh-attach lookup');
    } finally {
      shim.restore();
    }
  });
});
