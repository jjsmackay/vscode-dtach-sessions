import * as assert from 'assert';
import * as fs from 'fs';
import * as vscode from 'vscode';
import {
  attachClient,
  createSession,
  cwdRecord,
  detach,
  detachToMaster,
  hashOfSocket,
  isBound,
  messages,
  procCwd,
  prompts,
  session,
  sessionIn,
  shellCwd,
  shimLsof,
  sleep,
  socketsNamed,
  tempFolder,
  terminalFor,
  uniqueName,
  useSessionHooks,
  waitFor,
} from '../helpers';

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

  it('a live create client does not make the lookup read the master\'s folder', async () => {
    const name = uniqueName('live');
    const folder = tempFolder('moved');
    // Created at the default folder; the startup command moves the shell on.
    // The create terminal stays open, so its `-A` client (the master's parent)
    // is still on the socket.
    const { socket, hash } = await sessionIn(name, folder);
    assert.ok(terminalFor(socket), 'create terminal closed');
    await vscode.workspace
      .getConfiguration('dtachSessions')
      .update('startupCommand', undefined, vscode.ConfigurationTarget.Global);

    // Where `lsof -t` names the socket's master it is the only pid and the bug
    // cannot show, so force the pgrep fallback, which also returns the client.
    const shim = shimLsof(false, true);
    try {
      await vscode.commands.executeCommand('dtachSessions.newSessionHere', await session(name));
    } finally {
      shim.restore();
    }
    const sibling = await waitFor(() => socketsNamed(`${name}-2`)[0], 'sibling socket');
    await waitFor(() => isBound(sibling), 'sibling master');
    let last: string | undefined;
    await waitFor(() => (last = shellCwd(hashOfSocket(sibling))) === folder, 'sibling shell').catch(
      (e: Error) => {
        throw new Error(`${e.message} (sibling shell is in ${last}, want ${folder})`);
      }
    );
    assert.strictEqual(cwdRecord(hash), folder, 'lookup did not record the shell folder');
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
    const { socket, hash } = await createSession(name);
    const term = await waitFor(() => terminalFor(socket), 'create terminal');
    // Create's own one-off lookup must finish before the shim goes in.
    await waitFor(() => cwdRecord(hash), 'create-time cwd record');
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
