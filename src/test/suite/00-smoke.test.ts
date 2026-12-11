import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';
import { SOCKET_DIR, isBound, prompts, socketsNamed, useSessionHooks, waitFor } from '../helpers';

// Proves the harness: the stubbed prompt is the one the extension calls, and the
// session lands in the temp HOME's socket directory.
describe('smoke', () => {
  useSessionHooks();

  it('create answers a stubbed input box and binds smoke_<hash>.dtach', async () => {
    prompts.inputAnswers.push('smoke');
    await vscode.commands.executeCommand('dtachSessions.create');
    assert.strictEqual(prompts.input.callCount, 1, 'showInputBox stub was not hit');
    const socket = await waitFor(() => socketsNamed('smoke')[0], 'smoke socket');
    assert.strictEqual(path.dirname(socket), SOCKET_DIR);
    assert.match(path.basename(socket), /^smoke_[0-9a-f]{6}\.dtach$/);
    await waitFor(() => isBound(socket), 'smoke master bound');
  });
});
