import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  HOME,
  SOCKET_DIR,
  cmdline,
  createSession,
  detach,
  isBound,
  pgrepHash,
  prompts,
  row,
  rows,
  session,
  socketsNamed,
  terminalFor,
  uniqueName,
  useSessionHooks,
  waitFor,
  sleep,
  waitRow,
} from '../helpers';

describe('lifecycle (README checks 1-5, 7)', () => {
  useSessionHooks();

  it('1: create makes a socket under ~/.dtach-sessions and a row with a relative age', async () => {
    const name = uniqueName('web');
    const { socket } = await createSession(name);
    assert.strictEqual(path.dirname(socket), path.join(HOME, '.dtach-sessions'));
    const matching = (await rows()).filter((r) => r.session.name === name);
    assert.strictEqual(matching.length, 1);
    assert.strictEqual(matching[0].label, name);
    assert.match(String(matching[0].description), /\d+[smhd] ago$/);
  });

  it('2: attach opens a dtach -a client and the row reads attached, detach keeps the master', async () => {
    const name = uniqueName('att');
    const { socket } = await createSession(name);
    await detach(name);

    await vscode.commands.executeCommand('dtachSessions.attach', await session(name));
    const term = await waitFor(() => terminalFor(socket), 'attach terminal');
    const pid = await waitFor(() => term.processId, 'terminal pid');
    // bash `exec -a` replaces itself with dtach, so the terminal pid is the client.
    // Wait on argv[0]: before the exec, the launcher bash's own argv already
    // carries `-a` and the socket, so matching on those alone races the exec.
    const argv = await waitFor(() => {
      const a = cmdline(pid);
      return a[0] === name ? a : undefined;
    }, 'terminal pid to exec into the relabelled dtach client');
    assert.ok(argv.includes('-a') && argv.includes(socket), 'terminal pid is not a dtach -a client');
    assert.ok(!argv.includes('-A'), 'terminal pid is the master, not a client');
    assert.strictEqual(argv[0], name, 'argv[0] should be relabelled to the session name');
    await waitFor(
      async () => (await row(name))?.contextValue === 'dtachSession-attached',
      'row attached'
    );

    await detach(name);
    assert.ok(isBound(socket), 'master died on detach');
  });

  it('3: startupCommand runs on create only, not on a later attach', async () => {
    const name = uniqueName('start');
    const marker = path.join(HOME, `marker-${name}`);
    await vscode.workspace
      .getConfiguration('dtachSessions')
      .update('startupCommand', `touch ${marker}`, vscode.ConfigurationTarget.Global);

    const { socket } = await createSession(name);
    await waitFor(() => fs.existsSync(marker), 'startup marker');
    const before = fs.statSync(marker).mtimeMs;

    await detach(name);
    await vscode.commands.executeCommand('dtachSessions.attach', await session(name));
    const term = await waitFor(() => terminalFor(socket), 'attach terminal');
    const pid = await waitFor(() => term.processId, 'terminal pid');
    await waitFor(() => cmdline(pid)[0] === name, 'attach client exec');
    // Give a (wrongly) replayed command time to land before checking it didn't.
    await sleep(1500);
    assert.strictEqual(fs.statSync(marker).mtimeMs, before, 'attach re-ran startupCommand');
  });

  it('4-5: rename keeps the hash and the master; kill after rename leaves nothing', async () => {
    const name = uniqueName('web');
    const renamed = uniqueName('api');
    const { socket, hash } = await createSession(name);

    prompts.inputAnswers.push(renamed);
    await vscode.commands.executeCommand('dtachSessions.rename', await session(name));
    const newSocket = path.join(SOCKET_DIR, `${renamed}_${hash}.dtach`);
    assert.ok(fs.existsSync(newSocket), 'renamed socket missing');
    assert.ok(!fs.existsSync(socket), 'old socket still present');
    await waitRow(renamed);
    assert.strictEqual(await row(name), undefined, 'old row still listed');
    assert.ok(isBound(newSocket), 'master lost on rename');
    assert.ok(pgrepHash(hash).length > 0, 'no process for the hash after rename');

    await vscode.commands.executeCommand('dtachSessions.kill', await session(renamed));
    assert.strictEqual((await row(renamed))?.contextValue, 'dtachConfirm-kill');
    await vscode.commands.executeCommand('dtachSessions.confirmPending', await session(renamed));
    await waitFor(() => pgrepHash(hash).length === 0, `no process for _${hash}.dtach`);
    assert.ok(!fs.existsSync(newSocket), 'socket not removed');
    assert.strictEqual(await row(renamed), undefined);
  });

  it('7: multi-select Kill and Kill All confirm modally', async () => {
    const names = [uniqueName('m'), uniqueName('m'), uniqueName('m')];
    const made = [];
    for (const n of names) {
      made.push(await createSession(n));
    }
    const selection = async () => Promise.all(names.map((n) => session(n)));

    // Multi-select Kill, modal dismissed: nothing dies.
    prompts.modalAnswers.push(undefined);
    let sel = await selection();
    await vscode.commands.executeCommand('dtachSessions.kill', sel[0], sel);
    assert.strictEqual(prompts.warning.callCount, 1, 'no modal for a multi-kill');
    for (const m of made) {
      assert.ok(isBound(m.socket), 'a dismissed multi-kill killed a session');
    }

    // Kill All, modal dismissed: nothing dies.
    prompts.modalAnswers.push(undefined);
    await vscode.commands.executeCommand('dtachSessions.killAll');
    assert.strictEqual(prompts.warning.callCount, 2, 'no modal for Kill All');
    for (const m of made) {
      assert.ok(isBound(m.socket), 'a dismissed Kill All killed a session');
    }

    // Multi-select Kill on two of them, confirmed: both gone, third untouched.
    prompts.modalAnswers.push('Kill');
    sel = await selection();
    await vscode.commands.executeCommand('dtachSessions.kill', sel[0], sel.slice(0, 2));
    for (const m of made.slice(0, 2)) {
      await waitFor(() => pgrepHash(m.hash).length === 0, `_${m.hash} gone`);
      assert.ok(!fs.existsSync(m.socket));
    }
    assert.ok(isBound(made[2].socket), 'multi-kill hit an unselected session');

    // Kill All, confirmed: everything left is gone.
    const extra = await createSession(uniqueName('m'));
    prompts.modalAnswers.push('Kill All');
    await vscode.commands.executeCommand('dtachSessions.killAll');
    for (const m of [made[2], extra]) {
      await waitFor(() => pgrepHash(m.hash).length === 0, `_${m.hash} gone`);
      assert.ok(!fs.existsSync(m.socket));
    }
    assert.strictEqual((await rows()).length, 0);
    assert.strictEqual(socketsNamed(names[2]).length, 0);
  });

  it('Detach All closes every attached terminal and keeps the masters', async () => {
    const a = await createSession(uniqueName('da'));
    const b = await createSession(uniqueName('db'));
    await waitFor(() => terminalFor(a.socket) && terminalFor(b.socket), 'both attached');

    await vscode.commands.executeCommand('dtachSessions.detachAll');
    await waitFor(
      async () => (await rows()).every((r) => r.contextValue === 'dtachSession-detached'),
      'all rows detached'
    );
    assert.ok(isBound(a.socket) && isBound(b.socket), 'a master died on Detach All');
  });

  it('Show Claude Status flips the setting and back', async () => {
    const c = () => vscode.workspace.getConfiguration('dtachSessions');
    try {
      await vscode.commands.executeCommand('dtachSessions.toggleClaudeStatus');
      assert.strictEqual(c().get('showClaudeStatus'), false);
      await vscode.commands.executeCommand('dtachSessions.toggleClaudeStatus');
      assert.strictEqual(c().get('showClaudeStatus'), true);
    } finally {
      await c().update('showClaudeStatus', undefined, vscode.ConfigurationTarget.Global);
    }
  });
});
