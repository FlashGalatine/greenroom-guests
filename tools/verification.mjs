// A partial run must be distinguishable from a failing assertion and from a broken harness.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export function results(print = console.log) {
  let passed = 0, failed = 0, errors = 0, skipped = 0;
  const ids = new Set();
  function check(name, ok, detail, scenario = '') {
    // A parameterized check must name its scenario. Diagnostics (times,
    // ports, stacks) may change between runs and are never part of the ID.
    if (typeof name !== 'string' || !name.trim() || typeof scenario !== 'string') return error('Invalid check identity');
    const id = JSON.stringify([name, scenario]);
    if (ids.has(id)) return error('Duplicate check identity ' + id);
    ids.add(id);
    if (!ok && process.env.GREENROOM_MUTATION === '1') print('  ASSERTION  ' + id);
    if (ok) passed++;
    else failed++;
    print(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ' — ' + detail : ''}`);
  }
  function error(err) { errors++; print('  ERROR  ' + (err?.stack || err)); }
  function skip(reason) { skipped++; print('  SKIP  ' + reason); }
  function finish() {
    const code = errors ? 2 : failed ? 1 : skipped ? 3 : 0;
    const status = ['ALL GREEN', 'FAILURES', 'ERRORS', 'INCOMPLETE'][code];
    print(`\n${errors} errors, ${skipped} skipped`);
    print(`${status}: ${passed} passed, ${failed} failed`);
    return code;
  }
  return { check, error, skip, finish };
}

// An explicit path must work as given. Silently falling back would test the wrong toolchain.
export function findCompiler(env = process.env) {
  const framework = join(env.SystemRoot || env.windir || 'C:\\Windows', 'Microsoft.NET');
  const candidates = env.GREENROOM_CSC ? [resolve(env.GREENROOM_CSC)] :
    ['Framework64', 'Framework'].map((dir) => join(framework, dir, 'v4.0.30319', 'csc.exe'));
  return candidates.find((p) => existsSync(p) && statSync(p).isFile());
}

export async function rootInventory(dir) {
  // Include every name. In particular, never ignore new backup or screenshot files.
  return JSON.stringify((await readdir(dir)).sort());
}

export function screenshotDirectory(repo, output = process.env.GREENROOM_TEST_OUTPUT || tmpdir()) {
  const root = realpathSync(repo);
  const outside = (p) => {
    const rel = relative(root, p);
    if (!(isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep))) {
      throw new Error('GREENROOM_TEST_OUTPUT must be outside the checkout');
    }
  };
  const parent = resolve(output);
  outside(parent);
  mkdirSync(parent, { recursive: true });
  outside(realpathSync(parent));
  return mkdtempSync(join(parent, 'greenroom-render-'));
}
