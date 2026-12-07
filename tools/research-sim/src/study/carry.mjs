// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The carry-stages command: a new study run that takes over the ended stages
// before the replays of an earlier run, instead of running them again.
//
//   carry-stages --from <run id> <the study's options for the new run>
//
// A study run resumes only under the code manifest of its first start, so a
// fix to code that only the replays read needs a new run id, and the new run
// would run every stage again, the database stages included. A stage before
// the replays writes files that depend only on its command's code, the
// options the study gives it and the chain up to the snapshot. When none of
// those differs between the two runs, the stage would write the same files
// again, and this command copies them instead.
//
// The options are the study's, read by the study's parser, so the header
// written here is the one the study writes on a first start; the study then
// resumes the new run with the same options and skips the carried stages.
// Refused before anything is written unless:
//   - no machine option is given (--workers and the rest): nothing here runs
//     a stage;
//   - the plan has a stage before its replays, and --from names another run;
//   - the new run has never started (no header, no log);
//   - the --from run, in the same network, has a header equal to the new
//     run's in plan, stages, options (but the run id) and input files, and
//     no invocation holds its lock;
//   - both code manifests pin the same dependencies and name the same Node
//     version;
//   - at least one stage can be carried.
// A stage before the replays is carried when the --from run's log holds its
// end, unfailed, with an outputs digest; its directory there still holds
// those outputs; and no file that differs between the two code manifests
// (changed, added or removed) is part of the stage's code. The stage's code
// is its command's module and every module reachable from it by a relative
// import, static or dynamic (stageCode); src/study/study.mjs, which builds
// the options the stage is given; and every hashed file that is not a
// module (the SQL, the data, the package files). A module reached by a
// computed path is refused, but for the treatment's CSL kit (PINNED_LOADERS),
// whose files the treatment pins fix and the header compares as an input.
// Any difference in the reachable modules shows as a changed file among
// them, since a module's imports change only when it does. A stage that is
// not carried is left to the study, which runs it as on any start.
//
// Written: each carried stage's directory, copied (directories 0700, files
// 0600) and checked against the digest its end recorded; then the header;
// then the log, opening with a `carry` entry (the --from run, both
// manifests' SHA-256, the files that differ, the stages carried and why each
// other stage before the replays was not) and one `stage-end` per carried
// stage as the --from run's end recorded it (seconds, printout, outputs),
// with `carriedFrom`: that run's id and when it logged the end. A carry cut
// short leaves no header, and running it again starts over.

import { existsSync, readFileSync, readdirSync, statSync, copyFileSync, chmodSync, rmSync, openSync, writeSync, closeSync, constants } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { TOOL_DIR, formatHashList } from '../hash.mjs';
import { runDir, ensureDir, writeJson, toJson } from '../history/paths.mjs';
import { Refusal } from '../history/db.mjs';
import { MACHINE_OPTIONS, flagOf, parseArgs } from '../options.mjs';
import { takeLock, lockHolder } from '../out/lock.mjs';
import { studyOptions, studyHeader, headerDifferences, outputsDigest, STAGE_COMMAND } from './study.mjs';

const RUN_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

// The module of each command a stage before the replays runs (cmdStudy
// imports the same).
export const STAGE_MODULE = Object.freeze({
  history: 'src/history/commands.mjs',
  census: 'src/history/reports.mjs',
  'near-cap': 'src/history/reports.mjs',
  collateral: 'src/history/reports.mjs',
  fidelity: 'src/fidelity/fidelity.mjs'
});
const STUDY_MODULE = 'src/study/study.mjs';
export const PINNED_LOADERS = Object.freeze(['src/history/csl.mjs']);

// The command line: --from and its value, the rest read as the study's
// options. carry-stages has no entry of its own in options.mjs, which the
// database stages import.
export function carryArgs(argv) {
  const at = argv.indexOf('--from');
  if (at < 0 || argv.indexOf('--from', at + 1) >= 0) throw new Error('carry-stages takes --from <run id> once');
  const from = argv[at + 1];
  if (from === undefined || from.startsWith('--')) throw new Error('--from needs a value for carry-stages');
  return { ...parseArgs([...argv.slice(0, at), ...argv.slice(at + 2)], 'study'), from };
}

// A manifest's text (hash.mjs formatHashList) as its files (path -> SHA-256)
// and the rest (the pinned dependencies and the Node version), verbatim.
export function manifestParts(text) {
  const lines = String(text).split('\n');
  const blank = lines.indexOf('');
  if (!/^SHA-256\s+file$/.test(lines[0] || '') || blank < 1) throw new Error('not a code manifest: no file table');
  const files = new Map();
  for (const l of lines.slice(1, blank)) {
    const m = /^([0-9a-f]{64}) {2}(\S.*)$/.exec(l);
    if (!m) throw new Error(`not a code manifest: ${JSON.stringify(l.slice(0, 80))}`);
    files.set(m[2], m[1]);
  }
  return { files, rest: lines.slice(blank).join('\n') };
}

// The paths whose SHA-256 differs between two manifests' files, or that one
// of them lacks, sorted.
export function changedFiles(was, now) {
  const out = new Set();
  for (const [p, h] of was) if (now.get(p) !== h) out.add(p);
  for (const p of now.keys()) if (!was.has(p)) out.add(p);
  return [...out].sort();
}

const STATIC = /\b(?:import|export)\s+[\w*{}\s,$]*?\s*from\s*['"]([^'"]+)['"]/g;
const BARE = /\bimport\s*['"]([^'"]+)['"]/g;
const DYNAMIC = /\bimport\s*\(([^)]*)\)/g;
const LITERAL = /^\s*['"]([^'"]+)['"]\s*$/;

// The modules reachable from `entry` (a path relative to toolDir) by
// relative imports, and the modules among them that import by a computed
// path: { modules: Set, computed: [] }. Package imports are not followed:
// the manifest pins the packages.
export function stageCode(entry, toolDir = TOOL_DIR) {
  const modules = new Set();
  const computed = [];
  const todo = [entry];
  while (todo.length) {
    const rel = todo.pop();
    if (modules.has(rel)) continue;
    modules.add(rel);
    const path = join(toolDir, rel);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, 'utf8');
    const add = (spec) => {
      if (spec.startsWith('.')) todo.push(relative(toolDir, join(dirname(path), spec)));
    };
    for (const m of text.matchAll(STATIC)) add(m[1]);
    for (const m of text.matchAll(BARE)) add(m[1]);
    for (const m of text.matchAll(DYNAMIC)) {
      const lit = LITERAL.exec(m[1]);
      if (lit) add(lit[1]);
      else if (!computed.includes(rel)) computed.push(rel);
    }
  }
  return { modules, computed: computed.sort() };
}

function entries(path) {
  if (!existsSync(path)) return [];
  const out = [];
  for (const l of readFileSync(path, 'utf8').split('\n')) {
    if (!l) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      // a line cut by a kill: not an entry
    }
  }
  return out;
}

function copyTree(from, to) {
  ensureDir(to);
  for (const f of readdirSync(from).sort()) {
    const s = join(from, f);
    const d = join(to, f);
    const st = statSync(s);
    if (st.isDirectory()) copyTree(s, d);
    else {
      copyFileSync(s, d, constants.COPYFILE_EXCL);
      chmodSync(d, 0o600);
    }
  }
}

// Why `stage` of the --from run cannot be carried, or null when it can.
function whyNot(stage, { ends, changed, network, from, toolDir }) {
  const e = ends.get(stage);
  if (!e) return 'it has not ended in the run\'s log';
  if (e.failed) return 'its end is marked failed';
  if (!e.outputs) return 'its end records no digest of its outputs';
  const code = stageCode(STAGE_MODULE[STAGE_COMMAND[stage]], toolDir);
  const touched = changed.filter((p) => code.modules.has(p) || p === STUDY_MODULE || !p.endsWith('.mjs'));
  if (touched.length) return `its code differs: ${touched.join(', ')}`;
  const computed = code.computed.filter((m) => !PINNED_LOADERS.includes(m));
  if (computed.length) return `its code loads a module by a computed path (${computed.join(', ')})`;
  const now = outputsDigest(runDir(network, `${from}/${stage}`));
  if (now.sha256 !== e.outputs.sha256 || now.files !== e.outputs.files || now.bytes !== e.outputs.bytes) return 'its directory no longer holds the outputs its end recorded';
  return null;
}

export async function cmdCarryStages(opts, { manifest = formatHashList, toolDir = TOOL_DIR } = {}) {
  const { from, ...rest } = opts;
  if (typeof from !== 'string' || !RUN_ID.test(from)) throw new Refusal('refusing: --from <run id> names the study run whose stages are carried');
  const machine = Object.keys(rest).filter((k) => MACHINE_OPTIONS.includes(k));
  if (machine.length) throw new Refusal(`refusing: carry-stages runs no stage; give the study's options without ${machine.map(flagOf).join(', ')}`);
  const o = studyOptions(rest);
  if (from === o.runId) throw new Refusal('refusing: --from names the new run itself');
  const header = studyHeader(o, { manifest });
  const before = header.stages.filter((s) => STAGE_COMMAND[s] !== 'replay');
  if (!before.length) throw new Refusal(`refusing: the ${o.plan} plan has no stage before its replays`);
  const network = header.network;
  const dir = runDir(network, o.runId);
  if (existsSync(join(dir, 'study.json')) || existsSync(join(dir, 'log.jsonl'))) throw new Refusal(`refusing: study run ${o.runId} has started; carry-stages writes only a run that has not`);
  const srcDir = runDir(network, from);
  const srcHeaderPath = join(srcDir, 'study.json');
  if (!existsSync(srcHeaderPath)) throw new Refusal(`refusing: study run ${from} has no header at ${srcHeaderPath}`);
  const holder = lockHolder(srcDir);
  if (holder !== null) throw new Refusal(`refusing: process ${holder} holds study run ${from}'s lock`);
  const src = JSON.parse(readFileSync(srcHeaderPath, 'utf8'));
  const diff = headerDifferences(src, header).filter((d) => d !== '--run-id' && d !== 'the code manifest');
  if (diff.length) throw new Refusal(`refusing: study run ${from} differs from the new run in ${diff.join(', ')}`);
  let was, now;
  try {
    was = manifestParts(src.manifest);
    now = manifestParts(header.manifest);
  } catch (e) {
    throw new Refusal(`refusing: ${e.message}`);
  }
  if (was.rest !== now.rest) throw new Refusal('refusing: the two code manifests differ in the pinned dependencies or the Node version, which every stage runs on');
  const changed = changedFiles(was.files, now.files);
  const ends = new Map(entries(join(srcDir, 'log.jsonl')).filter((e) => e.event === 'stage-end').map((e) => [e.stage, e]));
  const carried = [];
  const notCarried = {};
  for (const stage of before) {
    const why = whyNot(stage, { ends, changed, network, from, toolDir });
    if (why === null) carried.push(stage);
    else notCarried[stage] = why;
  }
  if (!carried.length) throw new Refusal(`refusing: no stage of study run ${from} can be carried: ${before.map((s) => `${s}: ${notCarried[s]}`).join('; ')}`);
  ensureDir(dir);
  const unlock = takeLock(dir, { what: 'study run', refuse: (m) => new Refusal(m) });
  try {
    const out = [];
    for (const stage of carried) {
      const to = runDir(network, `${o.runId}/${stage}`);
      rmSync(to, { recursive: true, force: true });
      copyTree(runDir(network, `${from}/${stage}`), to);
      const d = outputsDigest(to);
      const rec = ends.get(stage).outputs;
      if (d.sha256 !== rec.sha256) throw new Error(`stage ${stage}: the copy's outputs differ from those its end recorded (${rec.files} files, ${d.files} copied)`);
      out.push({ stage, files: d.files, bytes: d.bytes });
    }
    writeJson(join(dir, 'study.json'), header);
    const lines = [{ event: 'carry', from, fromManifestSha256: src.manifestSha256, manifestSha256: header.manifestSha256, changed, carried, notCarried }];
    for (const stage of carried) {
      const e = ends.get(stage);
      lines.push({ event: 'stage-end', stage, seconds: e.seconds, failed: false, print: e.print ?? null, outputs: e.outputs, carriedFrom: { runId: from, at: e.at } });
    }
    const at = new Date().toISOString();
    const fd = openSync(join(dir, 'log.jsonl'), 'a', 0o600);
    try {
      writeSync(fd, lines.map((l) => toJson({ at, ...l }) + '\n').join(''));
    } finally {
      closeSync(fd);
    }
    chmodSync(join(dir, 'log.jsonl'), 0o600);
    const print = { command: 'carry-stages', runId: o.runId, from, dir, changed, carried: out, notCarried };
    return { print };
  } finally {
    unlock();
  }
}
