import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import type { TerminalTabDecorations } from '../../provider';
import {
  STATUS_DIR,
  api,
  createSession,
  detach,
  prompts,
  provider,
  row,
  session,
  sleep,
  terminalFor,
  uniqueName,
  useSessionHooks,
  waitFor,
} from '../helpers';

const AMBER = 'charts.yellow';
const GREEN = 'charts.green';
const PROBE = '_dtachSessionsTest.terminalForId';

/** Record a run-state the way the forwarder does: temp name, then rename. */
function writeStatus(hash: string, state: string): void {
  const target = path.join(STATUS_DIR, `${hash}.json`);
  fs.writeFileSync(`${target}.tmp`, JSON.stringify({ state, ts: Date.now() }));
  fs.renameSync(`${target}.tmp`, target);
}

function idOf(uri: vscode.Uri): number {
  return Number(uri.path.split('/').pop());
}

/** A URI VS Code never asks about itself, so nothing is cached for it. */
function freshUri(id: number): vscode.Uri {
  return vscode.Uri.from({ scheme: 'vscode-terminal', path: `/${uniqueName('made-up')}/${id}` });
}

async function setConfig(key: string, value: unknown): Promise<void> {
  await vscode.workspace
    .getConfiguration('dtachSessions')
    .update(key, value, vscode.ConfigurationTarget.Global);
}

describe('terminal tab colours', () => {
  useSessionHooks();

  let sandbox: sinon.SinonSandbox;
  let tabs: TerminalTabDecorations;
  let asked: sinon.SinonSpy<[vscode.Uri], vscode.ProviderResult<vscode.FileDecoration>>;
  let commands: sinon.SinonSpy;
  let fired: string[];
  let disposables: vscode.Disposable[];
  let probed: vscode.Terminal | undefined;

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    tabs = (await api()).tabDecorations;
    // VS Code calls the method on this live instance, so the spy sees its own
    // questions and the answers it got.
    asked = sandbox.spy(tabs, 'provideFileDecoration') as unknown as typeof asked;
    commands = sandbox.spy(vscode.commands, 'executeCommand');
    fired = [];
    disposables = [
      tabs.onDidChangeFileDecorations((uris) => fired.push(...uris.map((u) => u.toString()))),
      vscode.commands.registerCommand(PROBE, (t: vscode.Terminal | undefined) => {
        probed = t;
      }),
    ];
    // Keep the Sessions view hidden, so nothing but the extension's own sync
    // can drive a colour.
    await vscode.commands.executeCommand('workbench.view.explorer');
  });

  afterEach(async () => {
    sandbox.restore();
    disposables.forEach((d) => d.dispose());
    for (const key of ['colorTerminalTabs', 'showClaudeStatus', 'reflectProcessTitle']) {
      await setConfig(key, undefined);
    }
  });

  /** The terminal with instance id `id`, asked of VS Code by the test itself. */
  async function terminalForId(id: number): Promise<vscode.Terminal | undefined> {
    probed = undefined;
    await vscode.commands.executeCommand('runCommands', {
      commands: [{ command: PROBE, args: [{ $mid: 15, instanceId: id }] }],
    });
    return probed;
  }

  /** The URI VS Code asked about for `terminal`'s tab. */
  async function tabUri(terminal: vscode.Terminal): Promise<vscode.Uri> {
    return waitFor(async () => {
      const uris = new Map(
        asked
          .getCalls()
          .map((c) => c.args[0])
          .filter((u) => u.scheme === 'vscode-terminal')
          .map((u) => [u.toString(), u])
      );
      for (const uri of uris.values()) {
        if ((await terminalForId(idOf(uri))) === terminal) {
          return uri;
        }
      }
      return undefined;
    }, `VS Code to ask about the tab of "${terminal.name}"`);
  }

  /** Lookups the extension made for instance id `id`. */
  function lookups(id: number): number {
    return commands.getCalls().filter((c) => {
      const inner = c.args[0] === 'runCommands' ? c.args[1].commands[0] : undefined;
      return inner && inner.command !== PROBE && inner.args[0].instanceId === id;
    }).length;
  }

  function colorId(d: vscode.FileDecoration | null | undefined): string | undefined {
    return (d?.color as { id?: string } | undefined)?.id;
  }

  /** The colour VS Code last got for `uri` in answer to its own question. */
  async function shown(uri: vscode.Uri): Promise<string | undefined> {
    const calls = asked.getCalls().filter((c) => c.args[0].toString() === uri.toString());
    assert.ok(calls.length > 0, `VS Code never asked about ${uri}`);
    return colorId(await calls[calls.length - 1].returnValue);
  }

  async function waitShown(uri: vscode.Uri, color: string | undefined): Promise<void> {
    await waitFor(async () => (await shown(uri)) === color, `tab colour ${color ?? 'default'}`);
  }

  async function ask(uri: vscode.Uri): Promise<string | undefined> {
    return colorId(await tabs.provideFileDecoration(uri));
  }

  async function waitWaiting(count: number): Promise<void> {
    const p = await provider();
    await waitFor(() => p.attention().waiting === count, `${count} waiting`);
  }

  function ordinary(options: vscode.TerminalOptions = {}): vscode.Terminal {
    const t = vscode.window.createTerminal({ name: uniqueName('plain'), ...options });
    if (!options.hideFromUser) {
      t.show(true);
    }
    return t;
  }

  /** An attached session plus an ordinary terminal, so the tab list shows. */
  async function sessionAndPlain() {
    const name = uniqueName('tab');
    const { socket, hash } = await createSession(name);
    const terminal = await waitFor(() => terminalFor(socket), 'session terminal');
    const plain = ordinary();
    return { name, socket, hash, terminal, plain, uri: await tabUri(terminal), plainUri: await tabUri(plain) };
  }

  it('waiting is amber, done is green, other states have no colour', async () => {
    const { hash, uri, plainUri } = await sessionAndPlain();
    assert.ok(idOf(uri) < idOf(plainUri), 'the session terminal opened first');
    assert.strictEqual(await shown(uri), undefined);

    writeStatus(hash, 'waiting');
    await waitShown(uri, AMBER);
    writeStatus(hash, 'working');
    await waitShown(uri, undefined);
    writeStatus(hash, 'done');
    await waitShown(uri, GREEN);
    for (const state of ['tool', 'idle']) {
      writeStatus(hash, state);
      await waitShown(uri, undefined);
      writeStatus(hash, 'waiting');
      await waitShown(uri, AMBER);
    }
    assert.strictEqual(await shown(plainUri), undefined);
  });

  it('a status write alone recolours the tab, with the Sessions view hidden', async () => {
    const { hash, uri } = await sessionAndPlain();
    const getChildren = sandbox.spy(await provider(), 'getChildren');
    fired.length = 0;

    writeStatus(hash, 'waiting');
    await waitFor(() => fired.includes(uri.toString()), 'change event for the tab');
    await waitShown(uri, AMBER);
    assert.ok(getChildren.notCalled, 'the tree was rendered, so it may have driven the update');
  });

  it('ordinary, hidden and same-named terminals have no colour', async () => {
    await setConfig('reflectProcessTitle', false);
    const hidden = ordinary({ hideFromUser: true });
    const { name, hash, uri, plainUri } = await sessionAndPlain();
    const twin = ordinary({ name });
    const twinUri = await tabUri(twin);
    writeStatus(hash, 'waiting');
    await waitShown(uri, AMBER);

    const hiddenId = await waitFor(async () => {
      for (let id = 1; id <= idOf(twinUri); id++) {
        if ((await terminalForId(id)) === hidden) {
          return id;
        }
      }
      return undefined;
    }, 'hidden terminal id');
    assert.strictEqual(await shown(plainUri), undefined);
    assert.strictEqual(await shown(twinUri), undefined);
    assert.strictEqual(await ask(freshUri(hiddenId)), undefined);

    // Detached, the row falls back to matching the twin by name. The tab must not.
    await vscode.commands.executeCommand('dtachSessions.detach', await session(name));
    await waitFor(() => vscode.window.terminals.length === 3, 'session terminal to close');
    assert.strictEqual((await row(name))?.contextValue, 'dtachSession-attached');
    await waitWaiting(1);
    assert.strictEqual(await shown(twinUri), undefined);
    assert.strictEqual(await ask(freshUri(idOf(twinUri))), undefined);
  });

  it('concurrent lookups each return their own terminal', async () => {
    const a = await sessionAndPlain();
    const b = await sessionAndPlain();
    writeStatus(a.hash, 'waiting');
    writeStatus(b.hash, 'done');
    await waitShown(a.uri, AMBER);
    await waitShown(b.uri, GREEN);

    const ids = [b.uri, a.plainUri, a.uri, b.plainUri].map(idOf);
    const before = ids.map(lookups);
    const colors = await Promise.all(ids.map((id) => ask(freshUri(id))));
    assert.deepStrictEqual(colors, [GREEN, undefined, AMBER, undefined]);
    assert.deepStrictEqual(ids.map(lookups), before.map((n) => n + 1));
  });

  it('a rename while attached keeps the colour', async () => {
    const { name, hash, terminal, uri } = await sessionAndPlain();
    writeStatus(hash, 'waiting');
    await waitShown(uri, AMBER);

    const renamed = uniqueName('renamed');
    prompts.inputAnswers.push(renamed);
    await vscode.commands.executeCommand('dtachSessions.rename', await session(name));
    assert.ok(await row(renamed), 'not renamed');
    assert.ok(vscode.window.terminals.includes(terminal), 'terminal replaced');
    await sleep(500);
    assert.strictEqual(await shown(uri), AMBER);
    assert.strictEqual(await ask(freshUri(idOf(uri))), AMBER);

    writeStatus(hash, 'done');
    await waitShown(uri, GREEN);
  });

  it('closing a coloured terminal fires nothing for it and never looks it up again', async () => {
    const { name, hash, uri } = await sessionAndPlain();
    writeStatus(hash, 'waiting');
    await waitShown(uri, AMBER);

    fired.length = 0;
    const before = lookups(idOf(uri));
    await detach(name);
    ordinary();
    const p = await provider();
    for (let i = 0; i < 3; i++) {
      p.refresh();
      await sleep(200);
    }
    assert.ok(!fired.includes(uri.toString()), 'fired for a closed tab');
    assert.strictEqual(lookups(idOf(uri)), before);
  });

  it('an unknown id gives no colour and is looked up at most twice', async () => {
    const { hash, uri } = await sessionAndPlain();
    writeStatus(hash, 'waiting');
    await waitShown(uri, AMBER);

    const unknown = freshUri(999_999);
    assert.strictEqual(await ask(unknown), undefined);
    assert.strictEqual(lookups(999_999), 1);
    const p = await provider();
    p.refresh();
    await sleep(300);
    assert.strictEqual(lookups(999_999), 1, 'a refresh looked it up again');

    ordinary();
    await waitFor(() => lookups(999_999) === 2, 'the retry when a terminal opens');
    assert.strictEqual(await shown(unknown), undefined);
    ordinary();
    p.refresh();
    await sleep(500);
    assert.strictEqual(lookups(999_999), 2);
  });

  it('a failing runCommands leaves the tab uncoloured', async () => {
    const { hash, uri } = await sessionAndPlain();
    writeStatus(hash, 'waiting');
    await waitShown(uri, AMBER);

    commands.restore();
    const failing = sandbox.stub(vscode.commands, 'executeCommand').rejects(new Error('gone'));
    assert.strictEqual(await ask(freshUri(idOf(uri))), undefined);
    assert.ok(failing.calledOnce);
  });

  it('the setting off clears the colour and makes no lookup; back on restores it', async () => {
    const { name, hash, uri } = await sessionAndPlain();
    writeStatus(hash, 'waiting');
    await waitShown(uri, AMBER);

    await setConfig('colorTerminalTabs', false);
    await waitShown(uri, undefined);
    assert.match(String((await row(name))?.description), /^waiting/);
    const before = lookups(idOf(uri));
    const unseen = freshUri(idOf(uri));
    assert.strictEqual(await ask(unseen), undefined);
    (await provider()).refresh();
    await sleep(300);
    assert.strictEqual(lookups(idOf(uri)), before, 'looked up while off');

    await setConfig('colorTerminalTabs', true);
    await waitShown(uri, AMBER);
    await waitShown(unseen, AMBER); // first asked about while off: looked up now
    assert.strictEqual(lookups(idOf(uri)), before + 1);
  });

  it('no tab is coloured or looked up while live status is off', async () => {
    const { hash, uri } = await sessionAndPlain();
    writeStatus(hash, 'waiting');
    await waitShown(uri, AMBER);

    await setConfig('showClaudeStatus', false);
    (await provider()).refresh();
    await waitShown(uri, undefined);
    const before = lookups(idOf(uri));
    assert.strictEqual(await ask(freshUri(idOf(uri))), undefined);
    assert.strictEqual(lookups(idOf(uri)), before);
  });
});
