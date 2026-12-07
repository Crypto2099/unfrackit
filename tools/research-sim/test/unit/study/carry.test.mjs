// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The carry-stages command (src/study/carry.mjs) over the study's stand-in
// commands (test/lib/study-stubs.mjs): a run stopped before its replays,
// carried into a new run under a code manifest that differs only outside the
// database stages' code, ends with the records of a run that ran every stage,
// without running a carried stage again; a difference in a stage's code
// leaves that stage to the study; and the refusals (an option or the
// dependencies changed, a machine option, a started run, a source whose
// outputs changed, nothing to carry). Also the import scan that decides a
// stage's code, over a small tree and over the simulator's own.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { runStudy } from '../../../src/study/study.mjs';
import { cmdCarryStages, carryArgs, manifestParts, changedFiles, stageCode, STAGE_MODULE, PINNED_LOADERS } from '../../../src/study/carry.mjs';
import { runDir } from '../../../src/history/paths.mjs';
import { stubCommands } from '../../lib/study-stubs.mjs';

let root;
let walletsFile;
const savedHome = process.env.RESEARCH_SIM_HOME;

before(() => {
  root = mkdtempSync(join(tmpdir(), 'research-sim-carry-'));
  process.env.RESEARCH_SIM_HOME = join(root, 'home');
  walletsFile = join(root, 'wallets.txt');
  writeFileSync(walletsFile, '1\n2\n3\n4\n');
});
after(() => {
  if (savedHome === undefined) delete process.env.RESEARCH_SIM_HOME;
  else process.env.RESEARCH_SIM_HOME = savedHome;
  rmSync(root, { recursive: true, force: true });
});

// A code manifest in hash.mjs's format: the files given over a base set, the
// dependencies and the Node version.
const BASE = { 'package.json': 'a', 'src/history/commands.mjs': 'b', 'src/history/reports.mjs': 'c', 'src/state/state.mjs': 'd', 'src/study/study.mjs': 'e', 'sql/history.sql': 'f' };
const manifestOf = (over = {}, deps = 'pg 8.23.0') => () => {
  const files = { ...BASE, ...over };
  const lines = ['SHA-256'.padEnd(66) + 'file', ...Object.keys(files).sort().map((p) => `${files[p].repeat(64)}  ${p}`), '', 'dependencies, pinned by version and npm integrity:', `${deps}\n  sha512-x`, '', 'node: engines >=24; this run v24.21.0'];
  return lines.join('\n') + '\n';
};
const OLD = manifestOf();
const NEW = manifestOf({ 'src/state/state.mjs': '1' });

const preprod = (runId, extra = {}) => ({ _: [], plan: 'preprod', runId, treatment: join(root, 'treatment'), expectNetwork: 'preprod', snapshot: '100', wallets: walletsFile, reps: '1', ...extra });
const run = (opts, manifest, stub = {}) => runStudy(opts, { commands: stubCommands({ network: 'preprod', ...stub }), manifest, say: () => {} });
const carry = (from, opts, manifest) => cmdCarryStages({ ...opts, from }, { manifest });
const logOf = (id) => readFileSync(join(runDir('preprod', id), 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const recordsOf = (id, stage) => (stage.startsWith('replay-') ? gunzipSync(readFileSync(join(runDir('preprod', `${id}/${stage}`), 'records.jsonl.gz'))).toString('utf8') : readFileSync(join(runDir('preprod', `${id}/${stage}`), 'records.jsonl'), 'utf8'));
const DB = ['history-recent', 'history-peak', 'census', 'near-cap', 'collateral'];

test('a run stopped before its replays carries its database stages into a new run under changed code outside them, which ends with the records of a full run', async () => {
  await run(preprod('src-a', { stopBefore: 'replay-recent' }), OLD);
  const r = await carry('src-a', preprod('new-a'), NEW);
  assert.deepEqual(r.print.carried.map((c) => c.stage), DB);
  assert.deepEqual(r.print.changed, ['src/state/state.mjs']);
  assert.deepEqual(Object.keys(r.print.notCarried), ['fidelity']);
  const log = logOf('new-a');
  assert.equal(log[0].event, 'carry');
  assert.equal(log[0].from, 'src-a');
  assert.deepEqual(log.slice(1).map((e) => [e.event, e.stage, e.carriedFrom.runId]), DB.map((s) => ['stage-end', s, 'src-a']));
  const src = new Map(logOf('src-a').filter((e) => e.event === 'stage-end').map((e) => [e.stage, e]));
  for (const e of log.slice(1)) {
    assert.deepEqual(e.outputs, src.get(e.stage).outputs);
    assert.equal(e.carriedFrom.at, src.get(e.stage).at);
  }
  // Private like the rest of the root.
  const census = join(runDir('preprod', 'new-a/census'), 'records.jsonl');
  assert.equal(statSync(census).mode & 0o777, 0o600);
  assert.equal(statSync(runDir('preprod', 'new-a/census')).mode & 0o777, 0o700);
  // The study resumes the new run with the same options and runs only the
  // stages not carried.
  const calls = [];
  const done = await run(preprod('new-a'), NEW, { calls });
  assert.deepEqual(calls.map(([s]) => s), ['fidelity', 'replay-recent', 'replay-peak']);
  assert.deepEqual(done.unfinished, []);
  assert.equal(done.failed, false);
  // A run that ran every stage under the new code writes the same records.
  await run(preprod('full-a'), NEW);
  for (const s of [...DB, 'fidelity', 'replay-recent', 'replay-peak']) assert.equal(recordsOf('new-a', s), recordsOf('full-a', s), s);
});

test('a stage whose code differs is left to the study, the others are carried', async () => {
  // The history command's modules are all among the reports' (census,
  // near-cap, collateral), so a change to the reports' own module leaves
  // those three to the study and carries the two history stages.
  await run(preprod('src-b', { stopBefore: 'replay-recent' }), OLD);
  const changed = manifestOf({ 'src/history/reports.mjs': '2' });
  const r = await carry('src-b', preprod('new-b'), changed);
  assert.deepEqual(r.print.carried.map((c) => c.stage), ['history-recent', 'history-peak']);
  for (const s of ['census', 'near-cap', 'collateral']) assert.equal(r.print.notCarried[s], 'its code differs: src/history/reports.mjs');
  const calls = [];
  await run(preprod('new-b'), changed, { calls });
  assert.deepEqual(calls.map(([s]) => s), ['census', 'near-cap', 'collateral', 'fidelity', 'replay-recent', 'replay-peak']);
});

test('a change to the study module, the SQL or a package file carries nothing; a stage whose outputs changed is not carried', async () => {
  await run(preprod('src-c', { stopBefore: 'replay-recent' }), OLD);
  for (const over of [{ 'src/study/study.mjs': '3' }, { 'sql/history.sql': '3' }, { 'package.json': '3' }, { 'data/treatment-pins.txt': '3' }]) {
    await assert.rejects(carry('src-c', preprod('new-c'), manifestOf(over)), /no stage of study run src-c can be carried/);
  }
  assert.equal(existsSync(join(runDir('preprod', 'new-c'), 'study.json')), false);
  writeFileSync(join(runDir('preprod', 'src-c/near-cap'), 'records.jsonl'), 'changed\n');
  const r = await carry('src-c', preprod('new-c'), NEW);
  assert.equal(r.print.notCarried['near-cap'], 'its directory no longer holds the outputs its end recorded');
  assert.ok(r.print.carried.some((c) => c.stage === 'census'));
});

test('carry-stages refuses another option, other dependencies, a machine option, a started run, itself and a missing run', async () => {
  await run(preprod('src-d', { stopBefore: 'replay-recent' }), OLD);
  await assert.rejects(carry('src-d', preprod('new-d', { reps: '2' }), NEW), /differs from the new run in --reps/);
  await assert.rejects(carry('src-d', preprod('new-d'), manifestOf({ 'src/state/state.mjs': '1' }, 'pg 8.24.0')), /pinned dependencies or the Node version/);
  await assert.rejects(carry('src-d', preprod('new-d', { workers: '2' }), NEW), /without --workers/);
  await assert.rejects(carry('src-d', preprod('src-d'), NEW), /names the new run itself/);
  await assert.rejects(carry('nowhere', preprod('new-d'), NEW), /has no header/);
  await assert.rejects(carry('src-d', preprod('src-a'), NEW), /has started/);
  await assert.rejects(carry('src-d', preprod('new-d', { plan: 'synthetic', shapes: 'S1', collateralRule: 'ledger', expectNetwork: undefined, snapshot: undefined, wallets: undefined }), NEW), /no stage before its replays|does not use/);
  // A source whose header differs in its input files.
  writeFileSync(join(root, 'wallets2.txt'), '1\n2\n');
  await assert.rejects(carry('src-d', preprod('new-d', { wallets: join(root, 'wallets2.txt') }), NEW), /the wallets file/);
});

test('the command line takes --from once and the study\'s options', () => {
  assert.deepEqual(carryArgs(['--plan', 'corpus', '--from', 'old', '--run-id', 'new']), { _: [], plan: 'corpus', runId: 'new', from: 'old' });
  assert.throws(() => carryArgs(['--plan', 'corpus']), /--from <run id> once/);
  assert.throws(() => carryArgs(['--from', 'a', '--from', 'b']), /once/);
  assert.throws(() => carryArgs(['--from', '--plan', 'corpus']), /needs a value/);
  assert.throws(() => carryArgs(['--from', 'a', '--nonsense', 'x']), /unknown option --nonsense for study/);
});

test('manifests compare file by file', () => {
  const a = manifestParts(OLD());
  const b = manifestParts(manifestOf({ 'src/state/state.mjs': '1', 'src/new.mjs': '9' })());
  assert.equal(a.files.size, Object.keys(BASE).length);
  assert.equal(a.rest, b.rest);
  assert.deepEqual(changedFiles(a.files, b.files), ['src/new.mjs', 'src/state/state.mjs']);
  assert.deepEqual(changedFiles(b.files, a.files), ['src/new.mjs', 'src/state/state.mjs']);
  assert.throws(() => manifestParts('stand-in manifest\n'), /not a code manifest/);
});

test('a stage\'s code: every module reachable by a relative import, static, multi-line, bare or dynamic, and those importing by a computed path', () => {
  const t = join(root, 'tree');
  mkdirSync(join(t, 'src', 'a'), { recursive: true });
  writeFileSync(join(t, 'src', 'main.mjs'), "import { x } from './a/x.mjs';\nimport {\n  y,\n  z\n} from './y.mjs';\nimport './side.mjs';\nimport pg from 'pg';\nexport { w } from './w.mjs';\nconst lazy = () => import('./lazy.mjs');\n");
  writeFileSync(join(t, 'src', 'a', 'x.mjs'), "import { y } from '../y.mjs';\nexport const x = 1;\n");
  writeFileSync(join(t, 'src', 'y.mjs'), 'export const y = 1, z = 2;\n');
  writeFileSync(join(t, 'src', 'side.mjs'), "const k = await import(process.env.K);\n");
  writeFileSync(join(t, 'src', 'w.mjs'), 'export const w = 1;\n');
  writeFileSync(join(t, 'src', 'lazy.mjs'), 'export const l = 1;\n');
  writeFileSync(join(t, 'src', 'unused.mjs'), 'export const u = 1;\n');
  const c = stageCode('src/main.mjs', t);
  assert.deepEqual([...c.modules].sort(), ['src/a/x.mjs', 'src/lazy.mjs', 'src/main.mjs', 'src/side.mjs', 'src/w.mjs', 'src/y.mjs']);
  assert.deepEqual(c.computed, ['src/side.mjs']);
});

test('the simulator\'s database stages: their modules export the commands the study runs, and none loads a module by a computed path but the pinned treatment loader', async () => {
  const want = { history: 'cmdHistory', census: 'cmdCensus', 'near-cap': 'cmdNearCap', collateral: 'cmdCollateral', fidelity: 'cmdFidelity' };
  for (const [command, fn] of Object.entries(want)) {
    const m = await import(new URL(`../../../${STAGE_MODULE[command]}`, import.meta.url).href);
    assert.equal(typeof m[fn], 'function', `${STAGE_MODULE[command]} ${fn}`);
  }
  for (const command of ['history', 'census', 'near-cap', 'collateral']) {
    const c = stageCode(STAGE_MODULE[command]);
    assert.deepEqual(c.computed.filter((m) => !PINNED_LOADERS.includes(m)), [], command);
    assert.equal(c.modules.has('src/study/carry.mjs'), false);
    assert.equal(c.modules.has('src/cli.mjs'), false);
  }
});
