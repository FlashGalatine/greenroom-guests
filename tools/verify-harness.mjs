// Small real child processes exercise the same output parser used by npm run mutation.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { confirmation, runSuite, workDirectory } from './mutation/suite.mjs';
import { findCompiler, results, rootInventory, screenshotDirectory } from './verification.mjs';

export async function verifyHarness(check, dir, env) {
  // Run the first child in a freshly created mutation directory too.
  const repo = join(workDirectory(dir), 'project');
  await mkdir(repo);
  const before = await rootInventory(repo);
  const screenshots = screenshotDirectory(repo, dir);
  await writeFile(join(screenshots, 'roster-check.png'), 'synthetic');
  const rendering = await rootInventory(repo);
  await writeFile(join(repo, 'unexpected-backup.json'), '{}');
  check('GRN-251: a concurrent screenshot is outside the inventory and a root backup changes it',
    before === rendering && before !== await rootInventory(repo));
  let refused = false;
  try { screenshotDirectory(repo, join(repo, 'artifacts')); } catch (e) { refused = /outside/.test(e.message); }
  check('GRN-251: the screenshot destination cannot be inside the tested tree', refused);

  const probe = async (body, timeout = 10_000) => {
    await writeFile(join(repo, 'probe.mjs'), body);
    return runSuite({ dir: repo, env }, 'probe.mjs', 'verify', timeout);
  };
  const exception = "console.log('  ERROR  Error: fixture');process.exitCode = 2";
  const error = await probe(exception);
  const again = await probe(exception);
  const reporter = JSON.stringify(new URL('./verification.mjs', import.meta.url).href);
  const assertion = (which, detail = 'diagnostic', name = 'example — phase 1') =>
    `import { results } from ${reporter};
     const r = results((s) => { process.stdout.write(s.slice(0, 5)); console.log(s.slice(5)); });
     for (const mode of ['dock', 'minimal']) r.check(${JSON.stringify(name)}, mode !== ${JSON.stringify(which)}, ${JSON.stringify(detail)}, mode);
     process.exitCode = r.finish();`;
  const fail = await probe(assertion('dock'));
  const repeated = confirmation(fail, await probe(assertion('dock', 'different detail')));
  const other = await probe(assertion('dock', 'diagnostic', 'example — phase 2'));
  const different = await probe(assertion('minimal'));
  const duplicate = await probe(`import { results } from ${reporter}; const r = results();
    r.check('same', true); r.check('same', true); process.exitCode = r.finish();`);
  const plain = await probe("console.log('  FAIL  example — phase 1');process.exitCode = 1");
  const broken = await probe("console.log('  ASSERTION  {}');process.exitCode = 1");
  check('C68: two caught exceptions are errors and can never confirm a kill',
    error.status === 'ERROR' && again.status === 'ERROR' && /fixture/.test(error.detail) &&
    !confirmation(error, again).confirmed && confirmation(fail, again).status === 'FLAKY');
  check('C68: only the same failing check in the same suite confirms a kill',
    fail.status === 'KILLED' && fail.fails[0] === 'example — phase 1' && repeated.confirmed &&
    confirmation(fail, other).status === 'FLAKY' && confirmation(fail, { ...fail, by: 'render' }).status === 'FLAKY');
  check('C68: two scenarios with one display name cannot confirm each other',
    different.status === 'KILLED' && fail.assertionId !== different.assertionId &&
    confirmation(fail, different).status === 'FLAKY' && confirmation(fail, { ...fail, assertionId: undefined }).status === 'FLAKY');
  check('C68: duplicate IDs, plain failure text and malformed assertion records are harness errors',
    duplicate.status === 'ERROR' && plain.status === 'ERROR' && broken.status === 'ERROR');
  const crash = await probe("throw new Error('startup')");
  const badCwd = await runSuite({ dir: join(repo, 'absent'), env }, 'no.mjs', 'verify');
  const missing = await probe('process.exitCode = 0');
  const skipped = await probe("console.log('  SKIP  missing compiler');process.exitCode = 3");
  const timed = await probe('setInterval(() => {}, 1000)', 400);
  const success = await probe("process.stdout.write('ALL GREEN: 1 passed, 0 failed')");
  check('C68: startup failures, empty output, skips, timeouts and complete runs are distinct',
    [crash, badCwd, missing, skipped, timed, success].map((r) => r.status).join() ===
      'ERROR,ERROR,ERROR,SKIPPED,TIMEOUT,PASSED', JSON.stringify({ crash, badCwd, missing, skipped, timed, success }));
  const codes = ['check', 'error', 'skip'].map((method) => {
    const report = results(() => {});
    report[method]('sample', false);
    return report.finish();
  });
  check('C7: errors and skipped tests have distinct exit codes, an invalid compiler override never falls back',
    codes.join() === '1,2,3' && !findCompiler({ GREENROOM_CSC: join(repo, 'missing.exe') }));
}
