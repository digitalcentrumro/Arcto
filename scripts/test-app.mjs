#!/usr/bin/env node
/**
 * Arcto's test runner (owner, 8 Dec 2026: "0 manual testing"). Feature map: e2e/catalog.mjs.
 *
 *   npm run test:app                          everything safe: types, every unit test, the browser suite (public + app)
 *   npm run test:app -- --feature trade-now   one feature: its unit tests and its browser tests (@trade-now)
 *   npm run test:app -- --feature gifts --linked   that feature and every feature linked to it
 *   npm run test:app -- --live                adds the live testnet flows (real testnet orders; the test account)
 *   npm run test:app -- --live --slow         also the slow live flows (the ~30-minute testnet Test moment)
 *   npm run test:app -- --no-browser          skip the browser suite (no dev server, no sign-in)
 *   npm run test:app -- --list | --gaps       the features, or the cases nothing covers yet
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { FEATURES, featureById, gaps, withLinked } from '../e2e/catalog.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const values = (name) => args.flatMap((arg, i) => (arg === `--${name}` && args[i + 1] ? [args[i + 1]] : []));

if (flag('list')) {
  for (const f of FEATURES) console.log(`${f.id.padEnd(20)} ${f.name}  (${f.cases.length} cases; links: ${f.links.join(', ') || '–'})`);
  process.exit(0);
}
if (flag('gaps')) {
  const open = gaps();
  for (const g of open) console.log(`${g.feature.padEnd(20)} ${g.id.padEnd(22)} ${g.does} → ${g.expect}`);
  const total = FEATURES.reduce((n, f) => n + f.cases.length, 0);
  console.log(`\n${total - open.length}/${total} cases covered by an automated test; ${open.length} open.`);
  process.exit(0);
}

const asked = values('feature');
for (const id of asked) if (!featureById(id)) { console.error(`Unknown feature "${id}". See --list.`); process.exit(2); }
const features = asked.length ? [...new Set(asked.flatMap((id) => (flag('linked') ? withLinked(id) : [id])))] : null;

const run = (label, cmd, cmdArgs) => {
  console.log(`\n▶ ${label}`);
  const started = Date.now();
  // Windows runs npx through cmd (shell): quote anything cmd would read as an operator (the --grep "a|b" pipe).
  const windows = process.platform === 'win32';
  const safeArgs = windows ? cmdArgs.map((arg) => (/[|&<>^ ]/.test(arg) ? `"${arg}"` : arg)) : cmdArgs;
  const result = spawnSync(cmd, safeArgs, { stdio: 'inherit', shell: windows });
  const ok = result.status === 0;
  console.log(`${ok ? '✔' : '✘'} ${label} (${Math.round((Date.now() - started) / 1000)} s)`);
  return ok;
};

if (flag('slow')) process.env.E2E_SLOW = '1'; // read by the slow live specs (e2e/live/auto.spec.ts)
const results = [];
results.push(['types', run('Types (tsc)', 'npx', ['tsc', '--noEmit', '-p', '.'])]);

const unitFiles = features
  ? [...new Set(features.flatMap((id) => featureById(id).unit))].map((name) => `tests/${name}.test.ts`).filter((file) => existsSync(file))
  : [];
results.push(['unit', run(features ? `Unit tests (${unitFiles.length} files: ${features.join(', ')})` : 'Unit tests (all)', 'npx', ['vitest', 'run', ...unitFiles])]);

if (!flag('no-browser')) {
  const projects = ['public', 'app', ...(flag('live') ? ['live'] : [])];
  const grep = features ? ['--grep', features.map((id) => `@${id}\\b`).join('|')] : [];
  results.push(['browser', run(`Browser suite (${projects.join(', ')}${features ? `; ${features.join(', ')}` : ''})`, 'npx', ['playwright', 'test', ...projects.flatMap((p) => ['--project', p]), ...grep, '--pass-with-no-tests'])]);
}

console.log('\nSummary');
for (const [name, ok] of results) console.log(`  ${ok ? '✔' : '✘'} ${name}`);
process.exit(results.every(([, ok]) => ok) ? 0 : 1);
