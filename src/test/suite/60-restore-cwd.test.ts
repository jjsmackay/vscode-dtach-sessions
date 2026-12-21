import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  CWD_DIR,
  HOME,
  acceptUntil,
  api,
  attachClient,
  captureQuickPicks,
  createSession,
  cwdRecord,
  detachToMaster,
  hashOfSocket,
  isBound,
  messages,
  pkillHash,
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
  waitFor,
  waitRow,
  useSessionHooks,
} from '../helpers';

async function clearStartupCommand(): Promise<void> {
  await vscode.workspace
    .getConfiguration('dtachSessions')
    .update('startupCommand', undefined, vscode.ConfigurationTarget.Global);
}

/** SIGKILL the session's master (as a reboot or OOM kill would), keeping the
 * socket file, and wait until VS Code has seen its client exit. */
async function killMaster(socket: string, hash: string): Promise<void> {
  pkillHash(hash);
  await waitFor(() => !isBound(socket), 'master to die');
  assert.ok(fs.existsSync(socket), 'socket file should outlive a SIGKILLed master');
  await waitFor(() => terminalFor(socket) === undefined, 'attached terminal to exit');
}

/** Click the dead row `name` and wait for the restarted master's shell. */
async function restartDead(name: string, socket: string, hash: string): Promise<string | undefined> {
  const dead = await waitRow(name);
  assert.strictEqual(dead.session.alive, false, 'row should read dead');
  await vscode.commands.executeCommand('dtachSessions.attach', dead.session);
  await waitFor(() => isBound(socket), 'same socket re-bound');
  return waitFor(() => shellCwd(hash), 'restarted shell');
}

/** A session whose shell is in `folder`, with that folder recorded by a fresh
 * attach, the startup command cleared, and the master killed. */
async function recordedThenDead(
  name: string,
  folder: string
): Promise<{ socket: string; hash: string }> {
  const made = await sessionIn(name, folder);
  await detachToMaster(name, made.hash);
  await attachClient(name, made.socket);
  assert.strictEqual(cwdRecord(made.hash), folder, 'attach did not record the folder');
  await clearStartupCommand();
  await sleep(2000); // past the fast-close window, so the kill reads as a crash
  await killMaster(made.socket, made.hash);
  return made;
}

describe('restore working directory on restart in place', () => {
  useSessionHooks();

  it('a dead session restarts in its recorded folder', async () => {
    const name = uniqueName('rest');
    const folder = tempFolder('rest');
    const { socket, hash } = await recordedThenDead(name, folder);

    assert.strictEqual(await restartDead(name, socket, hash), folder);
    assert.strictEqual(cwdRecord(hash), folder);
  });

  it('a session created from an Explorer folder restarts there', async () => {
    const base = uniqueName('exp');
    const folder = path.join(HOME, base);
    fs.mkdirSync(folder);
    const picks = captureQuickPicks();
    const done = vscode.commands.executeCommand('dtachSessions.openInFolder', vscode.Uri.file(folder));
    await waitFor(() => picks[0], 'QuickPick');
    await acceptUntil(done, 'folder create');
    const socket = await waitFor(() => socketsNamed(base)[0], `"${base}" socket`);
    const hash = hashOfSocket(socket);
    await waitFor(() => cwdRecord(hash) === folder, 'create to record the folder');

    await sleep(2000);
    await killMaster(socket, hash);
    assert.strictEqual(await restartDead(base, socket, hash), folder);
  });

  it('a deleted recorded folder restarts at the default without a warning', async () => {
    const name = uniqueName('gone');
    const folder = tempFolder('gone');
    const { socket, hash } = await recordedThenDead(name, folder);
    fs.rmdirSync(folder);
    prompts.warning.resetHistory();

    const cwd = await restartDead(name, socket, hash);
    assert.ok(cwd && !cwd.startsWith(folder), `restarted shell is in ${cwd}`);
    const term = await waitFor(() => terminalFor(socket), 'restart terminal');
    await sleep(2000);
    assert.strictEqual(term.exitStatus, undefined, 'restart terminal exited');
    assert.deepStrictEqual(messages(prompts.warning), [], 'a warning was shown');
  });

  it('a renamed session still restarts in its recorded folder', async () => {
    const name = uniqueName('ren');
    const folder = tempFolder('ren');
    const made = await sessionIn(name, folder);
    await detachToMaster(name, made.hash);
    await attachClient(name, made.socket);
    assert.strictEqual(cwdRecord(made.hash), folder);
    await clearStartupCommand();
    // Its args keep naming the old socket after the rename, so watch it directly.
    const term = await waitFor(() => terminalFor(made.socket), 'attach terminal');

    const renamed = uniqueName('renb');
    prompts.inputAnswers.push(renamed);
    await vscode.commands.executeCommand('dtachSessions.rename', (await waitRow(name)).session);
    const socket = await waitFor(() => socketsNamed(renamed)[0], 'renamed socket');
    assert.strictEqual(hashOfSocket(socket), made.hash);
    await sleep(2000);
    pkillHash(made.hash);
    await waitFor(() => !isBound(socket), 'master to die');
    await waitFor(() => term.exitStatus !== undefined, 'attached terminal to exit');

    assert.strictEqual(await restartDead(renamed, socket, made.hash), folder);
  });

  it('kill removes only that session\'s record', async () => {
    const aName = uniqueName('kra');
    const a = await createSession(aName);
    const b = await createSession(uniqueName('krb'));
    // The create-time lookup records each; wait so it cannot land after the kill.
    await waitFor(() => cwdRecord(a.hash), 'a recorded');
    await waitFor(() => cwdRecord(b.hash), 'b recorded');

    await vscode.commands.executeCommand('dtachSessions.kill', await session(aName));
    await vscode.commands.executeCommand('dtachSessions.confirmPending', await session(aName));
    await waitFor(() => !fs.existsSync(a.socket), 'a socket removed');
    assert.ok(!fs.existsSync(path.join(CWD_DIR, `${a.hash}.json`)), 'a record left behind');
    assert.ok(cwdRecord(b.hash), 'b record removed');
  });

  it('the activate sweep records a session with no record and leaves an existing one alone', async () => {
    const recorded = uniqueName('swa');
    const missing = uniqueName('swb');
    const folder = tempFolder('sweep');
    const a = await createSession(recorded);
    const b = await sessionIn(missing, folder);
    await waitFor(() => cwdRecord(a.hash), 'a create record');
    await waitFor(() => cwdRecord(b.hash), 'b create record');

    // a: a record naming somewhere its shell is not, which a lookup would fix.
    const decoy = tempFolder('decoy');
    fs.writeFileSync(path.join(CWD_DIR, `${a.hash}.json`), JSON.stringify({ cwd: decoy, ts: 1 }));
    // b: no record at all.
    fs.rmSync(path.join(CWD_DIR, `${b.hash}.json`));

    const shim = shimLsof(false);
    try {
      await (await api()).sweepCwdRecords();
    } finally {
      shim.restore();
    }
    assert.strictEqual(cwdRecord(b.hash), folder, 'sweep did not record the unrecorded session');
    assert.strictEqual(cwdRecord(a.hash), decoy, 'sweep changed an existing record');
    const calls = fs.existsSync(shim.log) ? fs.readFileSync(shim.log, 'utf8') : '';
    assert.ok(calls.includes(b.socket), 'no lookup for the unrecorded session');
    assert.ok(!calls.includes(a.socket), 'the recorded session was looked up');
  });
});
