// Diagnostic: exit 0 if busy (including a silent owner), 1 if free, 2 on error.
// --prepare validates the profile and holds the guard throughout any install.
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { bridgeOptions, guardNumber } from './bridge-profile.mjs';
import { prepare, reserve } from './bridge-install.mjs';

try {
  if (process.argv.includes('--prepare')) {
    const root = fileURLToPath(new URL('.', import.meta.url));
    const { guardPort } = bridgeOptions();
    await prepare(root, guardPort, () => execSync('npm ci --no-fund', { cwd: root, stdio: 'inherit', windowsHide: true }));
  } else {
    const arg = process.argv.slice(2).find((a) => a.startsWith('--guard-port='));
    const guard = await reserve(arg ? guardNumber(arg.slice('--guard-port='.length)) : bridgeOptions().guardPort);
    if (guard) { guard.close(); process.exitCode = 1; }
  }
} catch (e) {
  console.error('Greenroom launcher: ' + e.message);
  process.exitCode = 2;
}
