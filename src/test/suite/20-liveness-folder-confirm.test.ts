import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { ARM_TIMEOUT_MS } from '../../provider';
import {
  HOME,
  STATUS_DIR,
  acceptUntil,
  captureQuickPicks,
  cmdline,
  createSession,
  hashOfSocket,
  isBound,
  messages,
  pgrepHash,
  pkillHash,
  prompts,
  row,
  session,
  shellCwd,
  sleep,
  socketsNamed,
  terminalFor,
  uniqueName,
  useSessionHooks,
  waitFor,
  waitRow,
} from '../helpers';

async function description(name: string): Promise<string> {
  return String((await row(name))?.description ?? '');
}

async function contextValue(name: string): Promise<string | undefined> {
  return (await row(name))?.contextValue;
}

describe('liveness, folder picker, inline confirm (README checks 9-11)', () => {
  useSessionHooks();

  it('a waiting bell is amber while attached and grey once detached', async () => {
    const name = uniqueName('bell');
    const { socket, hash } = await createSession(name);
    fs.mkdirSync(STATUS_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(STATUS_DIR, `${hash}.json`),
      JSON.stringify({ state: 'waiting', ts: Date.now() })
    );
    await waitFor(async () => (await description(name)).startsWith('waiting'), 'waiting badge');

    const attached = (await waitRow(name)).iconPath;
    assert.ok(attached instanceof vscode.Uri, 'attached bell should be the baked SVG');
    assert.ok(attached.path.endsWith('/state-waiting.svg'));

    await vscode.commands.executeCommand('dtachSessions.detach', (await waitRow(name)).session);
    await waitFor(() => terminalFor(socket) === undefined, 'terminal to close');
    const detached = await waitRow(name);
    assert.ok(String(detached.description).startsWith('waiting'), 'badge lost on detach');
    const icon = detached.iconPath as vscode.ThemeIcon;
    assert.strictEqual(icon.id, 'bell');
    assert.strictEqual(icon.color?.id, 'disabledForeground');
  });

  it('9: a dead master keeps its row, drops its status, and restarts in place on attach', async () => {
    const name = uniqueName('dead');
    const createdAt = Date.now();
    const { socket, hash } = await createSession(name);

    fs.mkdirSync(STATUS_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(STATUS_DIR, `${hash}.json`),
      JSON.stringify({ state: 'waiting', ts: Date.now() })
    );
    await waitFor(async () => (await description(name)).startsWith('waiting'), 'waiting badge');

    // Let the attached terminal age past the extension's 1.5 s fast-close window,
    // so its death from the kill below is a crash, not a failed launch.
    await sleep(Math.max(0, 2000 - (Date.now() - createdAt)));
    pkillHash(hash);
    await waitFor(() => !isBound(socket), 'master to die');
    assert.ok(fs.existsSync(socket), 'socket file should outlive a SIGKILLed master');
    // The client died with its master; wait for VS Code to report the exit, as a
    // user's click would come well after it.
    await waitFor(() => terminalFor(socket) === undefined, 'attached terminal to exit');

    const dead = await waitRow(name);
    assert.strictEqual(dead.session.alive, false);
    assert.ok(!String(dead.description).includes('waiting'), 'stale status still shown');

    await vscode.commands.executeCommand('dtachSessions.attach', dead.session);
    await waitFor(() => isBound(socket), 'same socket re-bound');
    assert.deepStrictEqual(socketsNamed(name), [socket], 'restart minted a new socket');
    assert.strictEqual(hashOfSocket(socket), hash);
    assert.ok(
      messages(prompts.info).some((m) => m.includes(`"${name}" was restarted`)),
      'restart notice missing'
    );
    const term = await waitFor(() => terminalFor(socket), 'restart terminal');
    await sleep(2000); // past the fast-close window: a doomed terminal would have died
    assert.strictEqual(term.exitStatus, undefined, 'restart terminal exited');
    assert.ok(
      !messages(prompts.warning).some((m) => m.includes('dtachSessions.dtachPath')),
      'dtachPath warning fired'
    );
  });

  it('10: open in folder offers New session, then Attach rows that survive editing', async () => {
    const base = uniqueName('proj');
    const folder = path.join(HOME, base);
    fs.mkdirSync(folder);
    const uri = vscode.Uri.file(folder);
    const picks = captureQuickPicks();
    const open = async (round: number) => {
      const done = vscode.commands.executeCommand('dtachSessions.openInFolder', uri);
      const qp = await waitFor(() => picks[round], `QuickPick ${round + 1}`);
      return { done, qp };
    };

    // No session yet: only "New session", prefilled with the folder name.
    let { done, qp } = await open(0);
    assert.strictEqual(qp.value, base);
    assert.deepStrictEqual(
      qp.items.map((i) => i.role),
      ['new']
    );
    assert.strictEqual(qp.items[0].label, `$(add) New session "${base}"`);
    await acceptUntil(done, 'first create');
    const first = await waitFor(() => socketsNamed(base)[0], `"${base}" socket`);
    await waitFor(() => isBound(first), 'first master');
    await waitFor(() => shellCwd(hashOfSocket(first)) === folder, 'shell rooted in the folder');

    // Again: an Attach row now sits above New session; New session gives <base>-2.
    ({ done, qp } = await open(1));
    assert.deepStrictEqual(
      qp.items.map((i) => [i.role, i.label]),
      [
        ['attach', `$(plug) Attach: ${base}`],
        ['new', `$(add) New session "${base}"`],
      ]
    );
    assert.strictEqual(qp.activeItems[0]?.role, 'new', 'New session is not the default');
    await acceptUntil(done, 'second create');
    const second = await waitFor(() => socketsNamed(`${base}-2`)[0], `"${base}-2" socket`);
    await waitFor(() => isBound(second), 'second master');

    // Edit the input to a custom name: both Attach rows stay, and accepting
    // creates the custom name.
    const custom = uniqueName('custom');
    ({ done, qp } = await open(2));
    qp.value = custom;
    await waitFor(
      () => qp.items.some((i) => i.label === `$(add) New session "${custom}"`),
      'New session row to follow the edited value'
    );
    const attachLabels = qp.items.filter((i) => i.role === 'attach').map((i) => i.label).sort();
    assert.deepStrictEqual(attachLabels, [`$(plug) Attach: ${base}`, `$(plug) Attach: ${base}-2`].sort());
    assert.ok(
      qp.items.filter((i) => i.role === 'attach').every((i) => i.alwaysShow),
      'Attach rows can be filtered out by the edited value'
    );
    await acceptUntil(done, 'custom create');
    const third = await waitFor(() => socketsNamed(custom)[0], `"${custom}" socket`);
    await waitFor(() => isBound(third), 'custom master');
  });

  it('11: Kill and Restart confirm inline on the row', async () => {
    const a = uniqueName('ka');
    const b = uniqueName('kb');
    const sa = await createSession(a);
    const sb = await createSession(b);

    // Arm: no modal, row reads Kill?.
    await vscode.commands.executeCommand('dtachSessions.kill', await session(a));
    assert.strictEqual(await contextValue(a), 'dtachConfirm-kill');
    assert.strictEqual(await description(a), 'Kill?');
    assert.strictEqual(prompts.warning.callCount, 0, 'single Kill opened a modal');

    // Cancel restores it.
    await vscode.commands.executeCommand('dtachSessions.cancelPending', await session(a));
    assert.match(String(await contextValue(a)), /^dtachSession-/);
    assert.notStrictEqual(await description(a), 'Kill?');

    // The 5 s timeout restores it.
    await vscode.commands.executeCommand('dtachSessions.kill', await session(a));
    const armedAt = Date.now();
    await waitFor(
      async () => /^dtachSession-/.test(String(await contextValue(a))),
      'auto-disarm',
      ARM_TIMEOUT_MS + 3000
    );
    assert.ok(Date.now() - armedAt >= ARM_TIMEOUT_MS - 500, 'disarmed before the arm timeout');

    // Arming another row disarms the first.
    await vscode.commands.executeCommand('dtachSessions.kill', await session(a));
    await vscode.commands.executeCommand('dtachSessions.kill', await session(b));
    assert.match(String(await contextValue(a)), /^dtachSession-/);
    assert.strictEqual(await contextValue(b), 'dtachConfirm-kill');

    // Confirm kills it.
    await vscode.commands.executeCommand('dtachSessions.confirmPending', await session(b));
    await waitFor(() => pgrepHash(sb.hash).length === 0, `_${sb.hash} gone`);
    assert.ok(!fs.existsSync(sb.socket));
    assert.strictEqual(await row(b), undefined);
    assert.ok(isBound(sa.socket), 'confirming b touched a');

    // Rename an armed row, then confirm: it acts on the renamed session.
    const renamed = uniqueName('kr');
    await vscode.commands.executeCommand('dtachSessions.kill', await session(a));
    prompts.inputAnswers.push(renamed);
    await vscode.commands.executeCommand('dtachSessions.rename', await session(a));
    await waitRow(renamed);
    assert.strictEqual(await contextValue(renamed), 'dtachConfirm-kill', 'rename dropped the arm');
    await vscode.commands.executeCommand('dtachSessions.confirmPending', await session(renamed));
    await waitFor(() => pgrepHash(sa.hash).length === 0, `_${sa.hash} gone after rename`);
    assert.deepStrictEqual(socketsNamed(renamed), []);
    assert.strictEqual(await row(renamed), undefined);

    // Restart arms as Restart?, and confirm yields a fresh hash under the same name.
    const c = uniqueName('kc');
    const sc = await createSession(c);
    await vscode.commands.executeCommand('dtachSessions.restart', await session(c));
    assert.strictEqual(await contextValue(c), 'dtachConfirm-restart');
    assert.strictEqual(await description(c), 'Restart?');
    await vscode.commands.executeCommand('dtachSessions.confirmPending', await session(c));
    const fresh = await waitFor(
      () => socketsNamed(c).find((s) => s !== sc.socket),
      'restarted socket'
    );
    assert.notStrictEqual(hashOfSocket(fresh), sc.hash);
    await waitFor(() => isBound(fresh), 'restarted master');
    await waitFor(() => pgrepHash(sc.hash).length === 0, 'old master gone');
    assert.ok(!fs.existsSync(sc.socket), 'old socket left behind');
  });
});
