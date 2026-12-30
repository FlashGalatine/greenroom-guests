// Offline checks also run when verify.mjs lives in an extracted archive with no Git metadata.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  actionSet, assertReaders, checkActions, checkFiles, checkPackages, checkServed,
  fileHashes, readVersion, releaseFiles, stampedFiles,
} from './distribution.mjs';

export async function verifyRelease({ check, root, scratch, httpPort, wsPort }) {
  const refused = async (fn, needle) => {
    try { await fn(); return false; } catch (e) { return needle.test(e.message); }
  };
  const work = join(scratch, 'release');
  const app = join(work, 'app'), paste = join(work, 'paste');
  mkdirSync(app, { recursive: true });
  const current = readVersion(root);
  const next = Number(current.split('.')[2]) + 10;
  // A published archive has no Unreleased notes. Rehearse the next release
  // in a private copy and verify that empty notes still prevent a real cut.
  for (const file of releaseFiles) {
    mkdirSync(join(app, file, '..'), { recursive: true });
    copyFileSync(join(root, file), join(app, file));
  }
  const notes = join(app, 'CHANGELOG.md');
  const marker = '## [Unreleased]\n';
  const empty = readFileSync(notes, 'utf8').replace(/\r\n/g, '\n')
    .replace(/## \[Unreleased\]\n[\s\S]*?(?=\n## |$)/, marker);
  writeFileSync(notes, empty);
  check('GRN-252: a release needs notes', await refused(() => stampedFiles(app, next, '2026-12-30'), /Unreleased/));
  writeFileSync(notes, empty.replace(marker, marker + '\n- Test release.\n'));
  const edits = stampedFiles(app, next, '2026-12-30');
  for (const [file, text] of Object.entries(edits)) {
    writeFileSync(join(app, file), text);
  }
  check('GRN-252: stamping changes the dock, both packages, both locks and changelog together',
    Object.keys(edits).length === 6 && readVersion(app) === '1.0.' + next &&
    edits['CHANGELOG.md'].includes('## [1.0.' + next + ']') &&
    await refused(() => stampedFiles(app, 1, '2026-12-30'), /increase/));
  const altered = JSON.parse(edits['sidecar/package-lock.json']);
  altered.packages[''].version = current;
  writeFileSync(join(app, 'sidecar/package-lock.json'), JSON.stringify(altered));
  check('GRN-252: one stale lock entry prevents a release', await refused(() => readVersion(app), /version/i));

  await assertReaders(root);
  const pages = ['vdoninja-guest.html', 'nameplate.html'];
  const dependencies = new Set(pages);
  for (const page of pages) {
    const html = readFileSync(join(root, 'overlay', page), 'utf8');
    for (const m of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) dependencies.add(m[1]);
  }
  const { pins, fingerprint } = globalThis.GRRoleReaders;
  check('GRN-252: role copy pins both reader pages and every script they load',
    [...dependencies].every((file) => Object.hasOwn(pins, file)) && dependencies.size === Object.keys(pins).length);
  const plate = readFileSync(join(root, 'overlay/nameplate.html'), 'utf8');
  check('GRN-252: a local nameplate theme can change without altering the reader pin',
    await fingerprint('nameplate.html', plate.replace('<style>', '<style>/* theme */')) === pins['nameplate.html']);
  const overlays = Array.from(dependencies, (file) => 'overlay/' + file);
  const files = fileHashes(root, [...overlays,
    'control/control.html', 'control/role-readers.js']);
  await checkServed(files, httpPort, wsPort);
  check('GRN-253: a mixed served map fails the same check that accepts matching reader files',
    await refused(() => checkServed({ ...files, 'overlay/nameplate.html': 'wrong' }, httpPort, wsPort), /nameplate.html/));
  checkPackages(root);
  check('GRN-253: both installs match their own dependency locks', true);
  const actions = actionSet(root, paste);
  checkActions(paste, actions);
  const launcher = join(paste, 'discord-bridge-start.cs');
  const original = readFileSync(launcher, 'utf8');
  writeFileSync(launcher, original.replace(/\r?\n/g, '\r\n'));
  checkActions(paste, actions);
  copyFileSync(join(paste, 'vdo-sync.cs'), join(paste, 'discord-voice-push.cs'));
  check('GRN-253: a distinct voice action is required even with a valid Sync action',
    Object.keys(actions).length === 5 && original.includes(join(root, 'sidecar')) &&
    await refused(() => checkActions(paste, actions), /discord-voice-push/));
  const map = join(work, 'map');
  for (const folder of ['overlay', 'control']) {
    mkdirSync(join(map, folder), { recursive: true });
    writeFileSync(join(map, folder, 'sample.js'), 'mapped');
  }
  const expected = fileHashes(map, ['overlay/sample.js', 'control/sample.js']);
  checkFiles(map, expected);
  writeFileSync(join(map, 'control', 'unmapped.json'), '{}');
  check('GRN-253: a local file in either served directory stops the check',
    await refused(() => checkFiles(map, expected), /unmapped.json/));
}
