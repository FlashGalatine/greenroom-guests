// Run a single isolated test process. Only a structured failing check counts as a kill.
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const TIMEOUT = { verify: 25 * 60_000, render: 60 * 60_000, cs: 5 * 60_000 };

// mkdirSync({ recursive: true }) returns the first directory created.
// On Windows that can be an extended path unsuitable for a child's cwd.
export function workDirectory(parent) {
  const work = join(parent, 'greenroom-mutation');
  mkdirSync(work, { recursive: true });
  return work;
}

export async function portFree(port) {
  for (const host of ['127.0.0.1', '0.0.0.0', '::', '::1']) {
    const free = await new Promise((res) => {
      const server = createServer();
      server.once('error', (e) => res(e.code === 'EAFNOSUPPORT' || e.code === 'EADDRNOTAVAIL'));
      server.listen(port, host, () => server.close(() => res(true)));
    });
    if (!free) return false;
  }
  return true;
}

function killTree(child) {
  if (!child.pid || child.exitCode != null || child.signalCode != null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

export function runSuite(slot, script, kind, timeoutMs = TIMEOUT[kind]) {
  return new Promise((resolve) => {
    const start = Date.now();
    let assertionId, failure = '', error = '', diagnostic = '', skipped = '', last = '', passed = false, timedOut = false;
    const child = spawn(process.execPath, [script], {
      cwd: slot.dir, env: { ...slot.env, GREENROOM_MUTATION: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32', windowsHide: true,
    });
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    child.once('error', (e) => { error = e.message; });
    // Do not join fragments from stdout and stderr. Drain both through close,
    // including a final line without a newline or a split UTF-8 character.
    for (const pipe of [child.stdout, child.stderr]) {
      createInterface({ input: pipe, crlfDelay: Infinity }).on('line', (line) => {
        if (pipe === child.stderr && /^\w*Error(?: \[.*?\])?: /.test(line)) diagnostic ||= line.slice(0, 200);
        if (line.trim()) last = line.trim().slice(0, 200);
        if (/^\s*ERROR\s/.test(line)) error ||= last;
        if (/^\s*SKIP\s|^verify:cs skipped/i.test(line)) skipped ||= last;
        if (pipe !== child.stdout) return;
        if (/^ALL GREEN: [1-9]\d* passed, 0 failed$/.test(line)) passed = true;
        if (failure || error) return;
        if (/^  FAIL  /.test(line)) error = 'Failure without assertion ID';
        if (!line.startsWith('  ASSERTION  ')) return;
        try {
          const id = JSON.parse(line.slice('  ASSERTION  '.length));
          if (!Array.isArray(id) || id.length !== 2 || !id.every((s) => typeof s === 'string') || !id[0].trim()) {
            throw new Error('Invalid assertion ID');
          }
          assertionId = JSON.stringify(id);
          failure = id[0];
        } catch { error = 'Malformed assertion ID'; }
        killTree(child);
      });
    }
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      const record = { by: kind, fails: [], ms: Date.now() - start };
      if (timedOut) return resolve({ ...record, status: 'TIMEOUT' });
      if (error) return resolve({ ...record, status: 'ERROR', detail: error });
      if (failure) return resolve({ ...record, status: 'KILLED', assertionId, fails: [failure], text: /^TRIPWIRE\b/.test(failure) });
      if (code === 3 && skipped) return resolve({ ...record, status: 'SKIPPED', detail: skipped });
      if (code !== 0 || !passed || skipped) {
        return resolve({ ...record, status: 'ERROR', detail: diagnostic || last || signal || ('missing test summary, exit ' + code) });
      }
      resolve({ ...record, status: 'PASSED' });
    });
  });
}

export function confirmation(first, next) {
  if (first.status !== 'KILLED') return first;
  return next.status === 'KILLED' && first.by === next.by && first.assertionId && first.assertionId === next.assertionId
    ? { ...first, confirmed: true }
    : { ...first, status: 'FLAKY', again: next.status, detail: next.detail || next.assertionId || next.fails[0] };
}
