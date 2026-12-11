import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { HOME, SOCKET_DIR, useSessionHooks } from '../helpers';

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

    const ext = vscode.extensions.getExtension('CleverMonkey.dtach-sessions');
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
