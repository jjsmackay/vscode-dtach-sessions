import * as assert from 'assert';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  CWD_DIR,
  EXTENSION_ID,
  HOME,
  SOCKET_DIR,
  STATUS_DIR,
  cwdRecord,
  tempFolder,
  useSessionHooks,
  waitFor,
} from '../helpers';

const CLAUDE_DIR = path.join(HOME, '.claude');
const SETTINGS = path.join(CLAUDE_DIR, 'settings.json');
const HOOK = path.join(SOCKET_DIR, 'hook');
const EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Notification',
  'Stop',
  'SessionEnd',
];
const OTHER = { type: 'command', command: 'echo someone-elses-hook' };

type Group = { matcher?: string; hooks: { type: string; command: string }[] };

function settings(): { model?: string; hooks?: Record<string, Group[]> } {
  return JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
}

function ours(groups: Group[] | undefined): number {
  return (groups ?? []).flatMap((g) => g.hooks).filter((h) => h.command.includes(HOOK)).length;
}

describe('Claude status hooks', () => {
  useSessionHooks();

  beforeEach(() => {
    fs.mkdirSync(CLAUDE_DIR, { recursive: true });
    fs.writeFileSync(
      SETTINGS,
      JSON.stringify({ model: 'keep-me', hooks: { Stop: [{ hooks: [OTHER] }] } }, null, 2)
    );
  });

  afterEach(() => {
    fs.rmSync(CLAUDE_DIR, { recursive: true, force: true });
    fs.rmSync(HOOK, { force: true });
  });

  it('install copies the forwarder and merges once; uninstall removes only ours', async () => {
    await vscode.commands.executeCommand('dtachSessions.installClaudeHooks');
    await vscode.commands.executeCommand('dtachSessions.installClaudeHooks');

    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(ext);
    const bundled = fs.readFileSync(path.join(ext.extensionPath, 'scripts', 'claude-status-hook.py'));
    assert.ok(fs.readFileSync(HOOK).equals(bundled), 'installed forwarder differs from the bundled one');
    assert.ok(fs.statSync(HOOK).mode & 0o100, 'installed forwarder is not executable');

    let s = settings();
    assert.strictEqual(s.model, 'keep-me');
    for (const event of EVENTS) {
      assert.strictEqual(ours(s.hooks?.[event]), 1, `${event}: expected exactly one of our hooks`);
    }
    assert.ok(
      s.hooks?.Stop.some((g) => g.hooks.some((h) => h.command === OTHER.command)),
      'install dropped an unrelated Stop hook'
    );
    assert.strictEqual(s.hooks?.PreToolUse.find((g) => ours([g]))?.matcher, '*');

    await vscode.commands.executeCommand('dtachSessions.uninstallClaudeHooks');
    s = settings();
    assert.strictEqual(s.model, 'keep-me');
    assert.deepStrictEqual(s.hooks, { Stop: [{ hooks: [OTHER] }] });
    assert.ok(!fs.existsSync(HOOK), 'uninstall left the forwarder behind');
  });
});

describe('Claude status forwarder: ask markers', () => {
  useSessionHooks();

  const MARKERS = path.join(STATUS_DIR, 'ask-markers.json');
  const PROBE = path.join(SOCKET_DIR, 'probe_abc123.dtach');
  const STATUS = path.join(STATUS_DIR, 'abc123.json');
  const PAYLOAD = path.join(HOME, 'stop-payload.json');

  function cfg(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration('dtachSessions');
  }

  function mirrored(): unknown {
    try {
      return JSON.parse(fs.readFileSync(MARKERS, 'utf8')).markers;
    } catch {
      return undefined;
    }
  }

  /** Set the marker list (undefined = back to the default) and wait for the
   * extension to mirror it. Starting from a different value guarantees a
   * change event, so the file is rewritten even when the list is unchanged. */
  async function setMarkers(markers: string[] | undefined): Promise<void> {
    await cfg().update('claudeAskMarkers', ['reset-sentinel'], vscode.ConfigurationTarget.Global);
    await waitFor(() => JSON.stringify(mirrored()) === '["reset-sentinel"]', 'reset marker list');
    await cfg().update('claudeAskMarkers', markers, vscode.ConfigurationTarget.Global);
    const want = JSON.stringify(markers ?? []);
    await waitFor(() => JSON.stringify(mirrored()) === want, `marker file to list ${want}`);
  }

  /** Run the bundled forwarder for `event` under a real dtach master, as Claude
   * would inside a session, and wait for it to finish. The session shell `cd`s
   * to `shellDir` first when given, so its cwd differs from the master's. */
  async function fire(event: string, payload: object, shellDir?: string): Promise<void> {
    const ext = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(ext);
    const forwarder = path.join(ext.extensionPath, 'scripts', 'claude-status-hook.py');
    fs.writeFileSync(PAYLOAD, JSON.stringify(payload));
    const r = cp.spawnSync(
      'dtach',
      [
        '-n',
        PROBE,
        'sh',
        '-c',
        'cd "${3:-.}" && python3 "$0" "$1" < "$2"; true',
        forwarder,
        event,
        PAYLOAD,
        shellDir ?? '',
      ],
      { encoding: 'utf8', cwd: HOME }
    );
    assert.strictEqual(r.status, 0, `dtach -n failed: ${r.stderr}`);
    await waitFor(() => !fs.existsSync(PROBE), 'probe master to exit');
  }

  /** Run the forwarder for Stop and return the state it recorded. */
  async function stop(payload: object): Promise<string> {
    fs.rmSync(STATUS, { force: true });
    await fire('Stop', payload);
    const rec = await waitFor(() => {
      try {
        return JSON.parse(fs.readFileSync(STATUS, 'utf8')) as { state: string };
      } catch {
        return undefined;
      }
    }, 'status file from the forwarder');
    return rec.state;
  }

  afterEach(async () => {
    for (const key of ['claudeAskMarkers', 'showClaudeStatus']) {
      if (cfg().inspect(key)?.globalValue !== undefined) {
        await cfg().update(key, undefined, vscode.ConfigurationTarget.Global);
      }
    }
    fs.rmSync(PROBE, { force: true });
    fs.rmSync(PAYLOAD, { force: true });
  });

  const cases: [string, string[] | undefined, object, string][] = [
    ['default list leaves detection off', undefined, { last_assistant_message: '🟨 ask' }, 'done'],
    ['a marked line raises waiting', ['🟨'], { last_assistant_message: 'intro\n🟨 ask' }, 'waiting'],
    ['a marker mid-line does not', ['🟨'], { last_assistant_message: 'see 🟨 below' }, 'done'],
    ['a marker in a list item does not', ['🟨'], { last_assistant_message: '- 🟨 x' }, 'done'],
    ['no final message falls back to done', ['🟨'], {}, 'done'],
    ['blank markers are ignored', ['', ' '], { last_assistant_message: 'anything' }, 'done'],
    ['U+FE0F does not affect matching', ['⚠️'], { last_assistant_message: '⚠ check' }, 'waiting'],
    ['a changed list applies without a reinstall', ['❓'], { last_assistant_message: '❓ ok?' }, 'waiting'],
  ];
  for (const [title, markers, payload, want] of cases) {
    it(`Stop: ${title}`, async () => {
      await setMarkers(markers);
      assert.strictEqual(await stop(payload), want);
    });
  }

  // The extension always rewrites the file, so corrupt it behind its back to
  // reach the forwarder's missing/malformed fallback.
  const broken: [string, string | undefined][] = [
    ['missing', undefined],
    ['not JSON', '{not json'],
    ['markers not a list', JSON.stringify({ markers: '🟨' })],
    ['a non-string marker', JSON.stringify({ markers: ['🟨', 1] })],
  ];
  for (const [title, body] of broken) {
    it(`Stop: a ${title} marker file falls back to done`, async () => {
      await setMarkers(['🟨']);
      if (body === undefined) {
        fs.rmSync(MARKERS);
      } else {
        fs.writeFileSync(MARKERS, body);
      }
      assert.strictEqual(await stop({ last_assistant_message: '🟨 ask' }), 'done');
    });
  }

  it('records the session shell\'s folder', async () => {
    const folder = tempFolder('fwd');
    await fire('UserPromptSubmit', {}, folder);
    assert.strictEqual(cwdRecord('abc123'), folder);
  });

  it('an ignored Notification still records the folder and leaves the status alone', async () => {
    const folder = tempFolder('fwdn');
    fs.rmSync(STATUS, { force: true });
    await fire('Notification', { notification_type: 'idle_prompt' }, folder);
    assert.ok(!fs.existsSync(STATUS), 'an ignored Notification wrote a status');
    assert.strictEqual(cwdRecord('abc123'), folder);
  });

  it('SessionEnd removes the status and keeps the folder record', async () => {
    const folder = tempFolder('fwde');
    await fire('UserPromptSubmit', {}, folder);
    assert.ok(fs.existsSync(STATUS), 'no status to remove');
    assert.strictEqual(cwdRecord('abc123'), folder);
    await fire('SessionEnd', {}, folder);
    assert.ok(!fs.existsSync(STATUS), 'SessionEnd left the status');
    assert.strictEqual(cwdRecord('abc123'), folder, 'SessionEnd touched the record');
    assert.ok(fs.existsSync(path.join(CWD_DIR, 'abc123.json')));
  });

  it('mirrors the marker list while status display is off', async () => {
    await cfg().update('showClaudeStatus', false, vscode.ConfigurationTarget.Global);
    await setMarkers(['🟨']);
  });
});
