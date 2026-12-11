import * as fs from 'fs';
import * as path from 'path';
import Mocha from 'mocha';

/** Mocha entry point the extension host calls (`extensionTestsPath`). */
export function run(): Promise<void> {
  const mocha = new Mocha({
    ui: 'bdd',
    color: true,
    timeout: 60_000,
    // CI only: a local run must show a flaky test, not hide it behind a retry.
    retries: process.env.CI ? 1 : 0,
  });
  const files = fs
    .readdirSync(__dirname)
    .filter((f) => f.endsWith('.test.js'))
    .sort();
  for (const f of files) {
    mocha.addFile(path.join(__dirname, f));
  }
  return new Promise((resolve, reject) => {
    mocha.run((failures) =>
      failures > 0 ? reject(new Error(`${failures} test(s) failed`)) : resolve()
    );
  });
}
