import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { STATUS_DIR, createSession, provider, sleep, uniqueName, useSessionHooks, waitFor } from '../helpers';

function writeStatus(hash: string, ts: number): void {
  fs.mkdirSync(STATUS_DIR, { recursive: true });
  fs.writeFileSync(path.join(STATUS_DIR, `${hash}.json`), JSON.stringify({ state: 'done', ts }));
}

async function order(): Promise<string[]> {
  return (await provider()).listSessions().map((s) => s.name);
}

describe('sort order', () => {
  useSessionHooks();

  it('activity sorts by the shown age: status ts, else creation', async () => {
    const a = uniqueName('older');
    const b = uniqueName('newer');
    const sa = await createSession(a);
    await sleep(50); // distinct socket mtimes
    const sb = await createSession(b);
    await vscode.workspace
      .getConfiguration('dtachSessions')
      .update('sortBy', 'activity', vscode.ConfigurationTarget.Global);

    assert.deepStrictEqual(await order(), [b, a], 'no statuses: newest created first');

    writeStatus(sa.hash, Date.now());
    await waitFor(async () => (await order())[0] === a, 'status ts to lift the older session');

    writeStatus(sb.hash, Date.now() + 1000);
    await waitFor(async () => (await order())[0] === b, 'newer status to take the top');
  });
});
