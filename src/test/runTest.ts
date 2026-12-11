import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTests } from '@vscode/test-electron';

/**
 * Launch a real VS Code against a throwaway HOME and run the mocha suite inside
 * its extension host. Everything the extension derives from the home directory
 * (the default socketDir, ~/.claude/settings.json, the hook copy) lands in the
 * temp tree, so a run cannot touch real sessions or Claude settings.
 */

function onPath(bin: string): boolean {
  return cp.spawnSync('sh', ['-c', `command -v ${bin}`], { stdio: 'ignore' }).status === 0;
}

function failFast(message: string): never {
  console.error(`npm test: ${message}`);
  process.exit(1);
}

/** SIGKILL every dtach process whose command line mentions `dir`, then remove it. */
function cleanup(dir: string): void {
  const found = cp.spawnSync('pgrep', ['-f', dir], { encoding: 'utf8' });
  for (const pid of (found.stdout || '').split(/\s+/).filter(Boolean)) {
    let comm = '';
    try {
      comm = fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
    } catch {
      continue; // already gone
    }
    if (comm === 'dtach') {
      try {
        process.kill(Number(pid), 'SIGKILL');
      } catch {
        // raced with its own exit
      }
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

async function main(): Promise<void> {
  if (!onPath('dtach')) {
    failFast('dtach is not on PATH. Install it (e.g. `sudo apt-get install dtach`) and rerun.');
  }
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    failFast(
      onPath('xvfb-run')
        ? 'no display. Run the suite under a virtual one: `xvfb-run -a npm test`.'
        : 'no display and xvfb-run is not installed. Install xvfb (e.g. `sudo apt-get install xvfb`), then run `xvfb-run -a npm test`.'
    );
  }

  const version = process.env.VSCODE_VERSION || 'stable';
  const root = path.resolve(__dirname, '../..');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dtach-it-'));
  const userData = path.join(home, '.vscode-test-user');
  fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
  fs.writeFileSync(
    path.join(userData, 'User', 'settings.json'),
    JSON.stringify(
      {
        'security.workspace.trust.enabled': false,
        'telemetry.telemetryLevel': 'off',
        'update.mode': 'none',
        'extensions.autoUpdate': false,
        'workbench.startupEditor': 'none',
        'chat.disableAIFeatures': true,
        'terminal.integrated.enablePersistentSessions': false,
        'terminal.integrated.shellIntegration.enabled': false,
      },
      null,
      2
    )
  );

  // A run started from a VS Code terminal inherits that window's IPC handles;
  // drop them so the test instance cannot talk to the developer's window.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('VSCODE_') || key === 'ELECTRON_RUN_AS_NODE') {
      delete process.env[key];
    }
  }

  let code = 0;
  try {
    await runTests({
      version,
      extensionDevelopmentPath: root,
      extensionTestsPath: path.join(__dirname, 'suite', 'index'),
      extensionTestsEnv: { HOME: home, DTACH_IT_HOME: home },
      launchArgs: [
        '--user-data-dir',
        userData,
        '--extensions-dir',
        path.join(home, '.vscode-test-extensions'),
        '--disable-extensions',
        '--disable-workspace-trust',
        '--skip-welcome',
        '--skip-release-notes',
      ],
    });
  } catch (err) {
    console.error(`npm test: ${(err as Error).message ?? err}`);
    code = 1;
  } finally {
    cleanup(home);
  }
  process.exit(code);
}

void main();
