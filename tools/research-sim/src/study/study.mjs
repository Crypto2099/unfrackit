// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The study command: the study's run as one chain of stages under one run
// id, for a named plan, resumable.
//
//   study --plan synthetic | preprod | corpus --run-id <id> --treatment <dir>
//         [--treatment-pins <file>] [options]
//
// Plans and their stages, in order:
//   synthetic  replay-recent, replay-peak, over the synthetic shapes
//              (--shapes); no database; --collateral-rule ledger | practice
//              is required, since there is no collateral measurement.
//   preprod    history-recent, history-peak, census, near-cap, collateral,
//              fidelity, replay-recent, replay-peak, on a test network
//              (--expect-network): the wallets from --wallets or --wallet, or
//              --from-study random, pilot or all; the snapshot from --snapshot (a
//              block id or hash) or --extraction-run, never the moving tip;
//              the windows from --extraction-run or the test-network
//              defaults; --days for the collateral measurement.
//   corpus     the same stages in two passes, each its own study run (its
//              own run id) over the same extraction run: --from-study pilot
//              reads the pilots' wallets and the ADA-only pilot's (the
//              exploration split) and needs no --analysis-freeze-tx, so it
//              runs before the analysis freeze; --from-study random reads the
//              random samples' wallets and the ADA-only sample's (the
//              confirmation split) and needs --analysis-freeze-tx, so it
//              runs after (history/commands.mjs fromStudyWallets).
//              --from-study all is refused: the pilot pass comes
//              before the analysis freeze and the sample pass after it. The
//              snapshot and the windows are the extraction run's: on mainnet
//              the final freeze's study run, through the gate
//              (history/db.mjs), elsewhere --extraction-run.
// The two replay stages run the refocused arms (arms/plan.mjs): per library
// its own change and UnFrack.It's change on its inputs, and UnFrack.It's
// H-12 rule with absorption on and off.
// The database stages come first, so the database is needed only at the
// start. The fidelity check reads the recent and peak history files of the
// exploration split (and those that carry no split, as on a test network);
// the replays read their window's files. The pre-registration checks
// fidelity on the pilot (section 6.7): a --from-study random pass whose
// history holds no such file ends its fidelity stage with a record of that
// (fidelity.json, files 0) instead of running the check.
// Collateral: every replay job runs under one rule. With the collateral
// stage, the rule is section 7.2's pick from that stage's report
// (collateral.json: the share of the recent window's script-executing
// transactions whose collateral inputs all sit at key addresses and carry
// under 20 ADA in total; above one half the practice rule, otherwise the
// ledger rule), read when the first replay stage starts and recorded in the
// header (`collateralRule`: the rule, where it came from, the share); a run
// whose measurement found no such transaction is refused there. In the
// synthetic plan the rule is --collateral-rule, recorded the same way.
// Repetitions of a library that picks at random (--reps, 10 when absent),
// workers (--workers), their memory budget (--memory-budget), the machine
// label (--machine) and a machine's share of the wallets (--shard or
// --wallet-indexes) pass to the replay stages,
// with validity checks on every job; --analysis-freeze-tx to history and
// replay. An option the plan does not use is refused, and so is a worker
// count that is not a positive whole number, a memory budget that is not a
// positive number of GiB, a machine label that is not
// letters, digits, - and _, a shard that is not k/n with 0 <= k < n, both
// forms of share, and a --stop-before that names no stage of the plan,
// before any stage starts.
//
// Split across machines. --stop-before <stage> ends the invocation before
// that stage, so the machine that reaches the database runs the stages
// before the replays and stops (--stop-before replay-recent). Each of the
// other stages' end entries records its outputs: the count, bytes and a
// SHA-256 over every file of its directory (outputsDigest). The run's
// directory is copied to each machine, which runs the study with its share
// (--shard or --wallet-indexes) under its own --machine label. A sharded
// invocation runs only the replay stages: it is refused, before anything is
// written, unless every other stage of the plan has ended in the log and
// its directory holds the outputs its end recorded. A replay stage that a
// shard leaves unfinished is logged as `stage-part`, not ended. Once
// merge-stage has joined a replay stage's shards into this machine's
// directory, the stage has ended (its done.json is valid, out/stage.mjs),
// and the study run again, unsharded, logs its end without running a
// wallet.
//
// Layout, under the private root (history/paths.mjs):
//   <network>/<id>/study.json   the header: plan, network, stages, options
//                               but the worker count, the memory budget and
//                               the machine label (paths as the first start
//                               gave them, made absolute; not compared on
//                               resume), the input files' SHA-256 (treatment
//                               pins, wallets, extraction run), the code
//                               manifest (`hash`) and its SHA-256, Node, and
//                               the collateral rule with its source (filled
//                               in when the rule is known; not compared on
//                               resume)
//   <network>/<id>/log.jsonl    the study's log, appended: each invocation's
//                               start or resume with its worker count, machine
//                               label, share of the wallets, stop stage and
//                               machine (out/host.mjs, with the memory budget
//                               given, or null for each replay stage's
//                               default), each stage's start
//                               and its end (with the stage's printout, and
//                               for a stage that is not a replay its outputs'
//                               digest), part (a shard's share done) or
//                               error, skipped stages, a stop, the end (with
//                               the stages not ended)
//   <network>/<id>/<stage>/     the stage's own run directory, written by its
//                               command under run id <id>/<stage>
//   <network>/<id>/lock         the PID of the invocation running it
// The network is --expect-network, or `synthetic`.
//
// Resume: running the same plan and run id again resumes it. The header must
// equal the first start's in plan, network, stages, options, input files and
// code manifest, or the run is refused. The worker count (--workers), the
// memory budget (--memory-budget), the machine label (--machine), the share
// of the wallets and the stop stage are not compared: they change no record,
// so a resume may use others, on this machine or another. Nor are the paths the options name (PATHS): the files
// are compared by content instead, through the SHA-256 of the treatment pins
// (which pin the treatment's files, checked when a stage loads it), the
// wallets file and the extraction run's file (inputDigests), so on another
// machine they may sit elsewhere. The ImmutableDB directory is not hashed:
// the node keeps appending to it, and the history stages find each block they
// read by the hash and slot the database gives and check its bytes against
// the chunk index's CRC-32 (history/immutable.mjs). A stage whose end entry
// is in the log is skipped. A replay stage that has not ended resumes at the
// wallets it has not done (out/stage.mjs), its done wallets' segments kept.
// Any other stage is rerun from its start: its directory is removed first, so
// it is written as by an uninterrupted run (the stages' records are
// deterministic but for the unseeded selectors). A live lock refuses a second
// invocation; a lock whose process is gone (a kill) is replaced.
//
// A stage that throws stops the run, with its error in the log. A stage that
// finishes with a failed check (a validity failure) has its end entry, marked
// failed, and the run goes on; the command then exits non-zero.

import { existsSync, readFileSync, rmSync, openSync, writeSync, closeSync, readSync, readdirSync, statSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { runDir, historyDir, ensureDir, writeJson, toJson } from '../history/paths.mjs';
import { formatHashList } from '../hash.mjs';
import { DEFAULT_PINS } from '../treatment/bridge.mjs';
import { scrubText } from '../out/records.mjs';
import { Refusal } from '../history/db.mjs';
import { pickCollateralRule } from '../history/reports.mjs';
import { STUDY_PLAN_OPTIONS, MACHINE_OPTIONS, machineLabel, shardOf, memoryBudgetOf, maxJobsOf } from '../options.mjs';
import { workerCount } from '../replay/pool.mjs';
import { machineRecord } from '../out/host.mjs';
import { takeLock } from '../out/lock.mjs';

const DB_STAGES = Object.freeze(['history-recent', 'history-peak', 'census', 'near-cap', 'collateral']);
const OFFLINE_STAGES = Object.freeze(['fidelity', 'replay-recent', 'replay-peak']);
export const PLANS = Object.freeze({
  synthetic: Object.freeze(['replay-recent', 'replay-peak']),
  preprod: Object.freeze([...DB_STAGES, ...OFFLINE_STAGES]),
  corpus: Object.freeze([...DB_STAGES, ...OFFLINE_STAGES])
});

// The command each stage runs: the study's stages and the live-fire
// command's.
export const STAGE_COMMAND = Object.freeze({
  'history-recent': 'history',
  'history-peak': 'history',
  census: 'census',
  'near-cap': 'near-cap',
  collateral: 'collateral',
  fidelity: 'fidelity',
  'replay-recent': 'replay',
  'replay-peak': 'replay'
});

// Options by use (the lists are in ../options.mjs). Paths are made absolute
// before they are recorded, and are not compared on resume: the files they
// name are, by content (inputDigests).
const ALLOWED = Object.freeze(Object.fromEntries(Object.entries(STUDY_PLAN_OPTIONS).map(([k, v]) => [k, new Set(v)])));
const PATHS = Object.freeze(['treatment', 'treatmentPins', 'wallets', 'extractionRun', 'immutableDir']);
const RUN_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const HEX64 = /^[0-9a-f]{64}$/;
const flag = (k) => `--${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const canonical = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

// The study's options, checked against its plan and normalized (paths
// absolute), before anything is written. Throws a Refusal.
export function studyOptions(opts) {
  const plan = opts.plan;
  if (!(plan in PLANS)) throw new Refusal('refusing: --plan synthetic | preprod | corpus');
  if (typeof opts.runId !== 'string' || !RUN_ID.test(opts.runId)) throw new Refusal('refusing: --run-id <id> names the study run (letters, digits, dot, dash, underscore)');
  const o = Object.fromEntries(Object.entries(opts).filter(([k]) => k !== '_'));
  if (opts._ && opts._.length) throw new Refusal(`refusing: unexpected argument ${opts._[0]}`);
  const unused = Object.keys(o).filter((k) => !ALLOWED[plan].has(k));
  if (unused.length) throw new Refusal(`refusing: the ${plan} plan does not use ${unused.map(flag).join(', ')}`);
  if (!o.treatment || o.treatment === true) throw new Refusal('refusing: --treatment <dir> names the treatment directory');
  try {
    workerCount(o.workers, '--workers');
    memoryBudgetOf(o.memoryBudget);
    maxJobsOf(o.maxJobs);
    machineLabel(o.machine);
    if (o.shard !== undefined) shardOf(o.shard);
  } catch (e) {
    throw new Refusal(`refusing: ${e.message}`);
  }
  if (o.shard !== undefined && o.walletIndexes !== undefined) throw new Refusal('refusing: give --shard or --wallet-indexes, not both');
  if (o.walletIndexes !== undefined) {
    if (typeof o.walletIndexes !== 'string' || !o.walletIndexes) throw new Refusal('refusing: --wallet-indexes <file> names the index file plan-shards wrote for this machine');
    o.walletIndexes = resolve(o.walletIndexes);
  }
  if (o.stopBefore !== undefined && !PLANS[plan].includes(o.stopBefore)) throw new Refusal(`refusing: --stop-before takes a stage of the ${plan} plan: ${PLANS[plan].join(', ')}`);
  for (const k of PATHS) {
    if (o[k] === undefined) continue;
    if (typeof o[k] !== 'string') throw new Refusal(`refusing: ${flag(k)} takes one path`);
    o[k] = resolve(o[k]);
  }
  if (o.analysisFreezeTx !== undefined && !HEX64.test(String(o.analysisFreezeTx))) throw new Refusal('refusing: --analysis-freeze-tx is a transaction hash, 64 lowercase hex digits');
  if (plan === 'synthetic') {
    if (!o.shapes || o.shapes === true) throw new Refusal('refusing: the synthetic plan needs --shapes <names|all>');
    if (!['ledger', 'practice'].includes(o.collateralRule)) throw new Refusal('refusing: the synthetic plan has no collateral measurement; give --collateral-rule ledger | practice');
    return o;
  }
  if (!o.expectNetwork || o.expectNetwork === true || !/^[a-z]+$/.test(o.expectNetwork)) throw new Refusal(`refusing: the ${plan} plan needs --expect-network <name>, the database's network`);
  if (o.snapshot !== undefined && o.extractionRun !== undefined) throw new Refusal('refusing: give --snapshot or --extraction-run, not both');
  if (plan === 'preprod') {
    if (o.expectNetwork === 'mainnet') throw new Refusal('refusing: the preprod plan runs on a test network; the study\'s mainnet run is the corpus plan');
    const sources = ['wallets', 'wallet', 'fromStudy'].filter((k) => o[k] !== undefined);
    if (sources.length !== 1) throw new Refusal('refusing: name the wallets once: --wallets <file>, --wallet <id or stake address>..., or --from-study random | pilot | all');
    if (o.fromStudy !== undefined && !['random', 'pilot', 'all'].includes(o.fromStudy)) throw new Refusal('refusing: --from-study random | pilot | all');
    if (o.extractionRun === undefined && (o.snapshot === undefined || o.snapshot === true || o.snapshot === 'tip')) throw new Refusal('refusing: the preprod plan reads every stage at one block: give --snapshot <block id or hash> or --extraction-run <params.json>, not the moving tip');
    return o;
  }
  // corpus
  if (o.wallets !== undefined || o.wallet !== undefined) throw new Refusal('refusing: the corpus plan reads the pilot or the sampled wallets (--from-study pilot | random); --wallets and --wallet are for the preprod plan');
  if (o.fromStudy === 'all') throw new Refusal('refusing: the corpus plan reads --from-study pilot or random, one pass each: the pilot pass runs before the analysis freeze and the sample pass after it, so --from-study all would read the confirmation split before the freeze');
  if (o.fromStudy !== 'pilot' && o.fromStudy !== 'random') throw new Refusal('refusing: the corpus plan needs --from-study pilot (before the analysis freeze) or --from-study random (after it, with --analysis-freeze-tx)');
  if (o.snapshot !== undefined) throw new Refusal('refusing: the corpus plan\'s snapshot is the extraction run\'s; give no --snapshot');
  if (o.fromStudy === 'random' && o.analysisFreezeTx === undefined) throw new Refusal('refusing: the corpus plan\'s random pass reads the confirmation split; give --analysis-freeze-tx <hash>, the transaction whose record freezes the analysis scripts');
  if (o.expectNetwork !== 'mainnet' && o.extractionRun === undefined) throw new Refusal('refusing: on a test network the corpus plan needs --extraction-run <params.json>; on mainnet the gate reads the final freeze\'s study run');
  return o;
}

// The SHA-256 of each input file the options name, so that a file changed
// between a start and a resume is seen wherever it sits. The treatment is
// compared through its pins: the bridge refuses a treatment whose files do
// not match them.
function inputDigests(o) {
  const d = { treatmentPins: sha256(readFileSync(o.treatmentPins || DEFAULT_PINS)) };
  if (o.wallets) d.wallets = sha256(readFileSync(o.wallets));
  if (o.extractionRun) d.extractionRun = sha256(readFileSync(o.extractionRun));
  return d;
}

const COLLATERAL_SOURCE = 'the collateral stage: above one half of the recent window\'s measured script transactions under 20 ADA of collateral picks practice, otherwise ledger';

// The rule the collateral stage's report picks (collateral.json in the
// stage's run directory), with the figures behind it. A Refusal when the
// report is missing or its measurement found no script-executing transaction
// with all collateral at key addresses, since no rule is picked then.
export function collateralPick(network, runId) {
  const path = join(runDir(network, `${runId}/collateral`), 'collateral.json');
  if (!existsSync(path)) throw new Refusal(`refusing: the collateral stage's report ${path} is missing, and every replay job needs its rule`);
  const r = JSON.parse(readFileSync(path, 'utf8'));
  const rule = pickCollateralRule(r.result.shareUnder20Ada);
  if (rule === null) throw new Refusal('refusing: the collateral measurement found no script-executing transaction in the recent window with all collateral inputs at key addresses, so it picks no rule; the replays need one');
  return { rule, source: COLLATERAL_SOURCE, shareUnder20Ada: r.result.shareUnder20Ada, measured: r.result.measured };
}

// Every file under dir, as the stage's end records it: the count, the bytes
// and the SHA-256 of one line per file, `<path>\t<bytes>\t<SHA-256>\n`, in
// the order of the paths (relative to dir, sorted per directory).
export function outputsDigest(dir) {
  const lines = [];
  let bytes = 0;
  const walk = (d, rel) => {
    if (!existsSync(d)) return;
    for (const f of readdirSync(d).sort()) {
      const p = join(d, f);
      const r = rel ? `${rel}/${f}` : f;
      if (statSync(p).isDirectory()) walk(p, r);
      else {
        const b = readFileSync(p);
        bytes += b.length;
        lines.push(`${r}\t${b.length}\t${sha256(b)}\n`);
      }
    }
  };
  walk(dir, '');
  return { files: lines.length, bytes, sha256: sha256(lines.join('')) };
}

// A sharded invocation runs only the replay stages: every other stage of the
// plan must have ended in the log (done: stage -> its end entry), and its
// directory must hold the outputs its end recorded. A Refusal otherwise.
function checkEarlierStages(stages, done, network, runId) {
  const earlier = stages.filter((s) => STAGE_COMMAND[s] !== 'replay');
  const missing = earlier.filter((s) => !done.has(s));
  if (missing.length) throw new Refusal(`refusing: a sharded study runs only its replay stages, and ${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} not ended in this run's log; run the stages before the replays where the database is reachable (--stop-before replay-recent) and copy the run's directory to this machine`);
  for (const s of earlier) {
    const rec = done.get(s).outputs;
    if (!rec) throw new Refusal(`refusing: the log records no digest of stage ${s}'s outputs, so a sharded study cannot check them; run the stages before the replays again`);
    const dir = runDir(network, `${runId}/${s}`);
    const now = outputsDigest(dir);
    if (now.sha256 !== rec.sha256) throw new Refusal(`refusing: stage ${s}'s outputs in ${dir} differ from those its end recorded (${rec.files} files of ${rec.bytes} bytes recorded, ${now.files} files of ${now.bytes} bytes there); copy the stage's directory again from the machine that ran it`);
  }
}

const withoutMachine = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !MACHINE_OPTIONS.includes(k)));
// The options a resume compares: neither the machine's nor the paths.
const compared = (o) => Object.fromEntries(Object.entries(withoutMachine(o)).filter(([k]) => !PATHS.includes(k)));

export function studyHeader(o, { manifest = formatHashList } = {}) {
  const network = o.plan === 'synthetic' ? 'synthetic' : o.expectNetwork;
  const m = manifest();
  const collateralRule = o.plan === 'synthetic' ? { rule: o.collateralRule, source: '--collateral-rule' } : { rule: null, source: COLLATERAL_SOURCE };
  return { command: 'study', plan: o.plan, network, runId: o.runId, stages: [...PLANS[o.plan]], options: withoutMachine(o), inputs: inputDigests(o), manifestSha256: sha256(m), node: process.version, collateralRule, manifest: m };
}

// What differs between a recorded header and this invocation's, by name; the
// machine's options and the paths are not compared, the input files' digests
// are.
export function headerDifferences(was, now) {
  const out = [];
  for (const k of ['plan', 'network', 'stages']) if (canonical(was[k]) !== canonical(now[k])) out.push(k);
  const wasOptions = compared(was.options);
  const nowOptions = compared(now.options);
  const keys = [...new Set([...Object.keys(wasOptions), ...Object.keys(nowOptions)])].sort();
  for (const k of keys) if (canonical(wasOptions[k]) !== canonical(nowOptions[k])) out.push(flag(k));
  for (const k of [...new Set([...Object.keys(was.inputs || {}), ...Object.keys(now.inputs)])].sort()) if ((was.inputs || {})[k] !== now.inputs[k]) out.push(`the ${k} file`);
  if (was.manifestSha256 !== now.manifestSha256) out.push('the code manifest');
  return out;
}

// The log: one JSON object per line, appended with one write each.
class StudyLog {
  constructor(path) {
    this.path = path;
    if (existsSync(path)) {
      const t = readFileSync(path, 'utf8');
      if (t.length && !t.endsWith('\n')) this.append('\n');
    }
  }
  append(text) {
    const fd = openSync(this.path, 'a', 0o600);
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    chmodSync(this.path, 0o600);
  }
  note(entry) {
    this.append(toJson({ at: new Date().toISOString(), ...entry }) + '\n');
  }
  // Entries that parse; a line cut by a kill is passed over.
  static entries(path) {
    if (!existsSync(path)) return [];
    const out = [];
    for (const l of readFileSync(path, 'utf8').split('\n')) {
      if (!l) continue;
      try {
        out.push(JSON.parse(l));
      } catch {
        // a torn line: not an entry
      }
    }
    return out;
  }
}

// The first line of a history file, its header.
function headerOf(path) {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(1 << 16);
    let text = '';
    let pos = 0;
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (!n) break;
      pos += n;
      const chunk = buf.subarray(0, n).toString('latin1');
      const i = chunk.indexOf('\n');
      if (i >= 0) {
        text += chunk.slice(0, i);
        break;
      }
      text += chunk;
    }
    return JSON.parse(Buffer.from(text, 'latin1').toString('utf8'));
  } finally {
    closeSync(fd);
  }
}

// The history files of the given directories that the fidelity check reads:
// the exploration split's, and those carrying no split.
export function fidelityFiles(dirs) {
  const out = [];
  for (const d of dirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d).sort()) {
      if (!f.endsWith('.jsonl')) continue;
      const p = join(d, f);
      if (!statSync(p).isFile()) continue;
      const split = headerOf(p).split ?? null;
      if (split === null || split === 'exploration') out.push(p);
    }
  }
  return out;
}

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

// The options a stage's command runs with. collateralRule: the rule the
// study's replays run under (the pick, or --collateral-rule).
export function stageOptions(stage, o, network, { collateralRule = o.collateralRule } = {}) {
  const id = (s) => `${o.runId}/${s}`;
  const pins = o.treatmentPins || DEFAULT_PINS;
  const db = pick(o, ['expectNetwork', 'snapshot', 'extractionRun', 'bytes', 'immutableDir', 'immutableHost']);
  const wallets = o.fromStudy !== undefined ? null : pick(o, ['wallets', 'wallet']);
  const runId = id(stage);
  const replayOpts = { ...pick(o, ['reps', 'workers', 'memoryBudget', 'maxJobs', 'machine', 'shard', 'walletIndexes']), validity: true };
  const freeze = pick(o, ['analysisFreezeTx']);
  switch (stage) {
    case 'history-recent':
    case 'history-peak':
      return { runId, treatment: o.treatment, treatmentPins: pins, ...db, ...pick(o, ['set']), ...(wallets || { fromStudy: o.fromStudy }), ...freeze, window: stage.slice('history-'.length) };
    case 'census':
      return { runId, treatment: o.treatment, treatmentPins: pins, ...db, ...pick(o, ['set']), ...(wallets || { fromStudy: true }) };
    case 'near-cap':
      return { runId, ...db, ...(wallets || { fromStudy: true }) };
    case 'collateral':
      return { runId, ...db, ...pick(o, ['days']) };
    case 'fidelity':
      return { runId, treatment: o.treatment, treatmentPins: pins, history: fidelityFiles(['recent', 'peak'].map((w) => historyDir(network, id(`history-${w}`)))) };
    case 'replay-recent':
    case 'replay-peak': {
      const w = stage.slice('replay-'.length);
      const src = o.plan === 'synthetic' ? { shapes: o.shapes } : { history: [historyDir(network, id(`history-${w}`))] };
      return { runId, treatment: o.treatment, treatmentPins: pins, ...src, plan: w, collateralRule, ...replayOpts, ...freeze };
    }
    default:
      throw new Error(`unknown stage ${stage}`);
  }
}

// Runs a study. commands: the command functions by name (cmdHistory and the
// rest; the tests give stand-ins); manifest: the code manifest's text;
// say: progress lines.
export async function runStudy(opts, { commands, manifest = formatHashList, say = (s) => process.stderr.write(`${s}\n`) } = {}) {
  const o = studyOptions(opts);
  const header = studyHeader(o, { manifest });
  const dir = runDir(header.network, o.runId);
  const headerPath = join(dir, 'study.json');
  const resuming = existsSync(headerPath);
  // The header as the first start wrote it: a resume fills in only the
  // collateral rule, so the paths and the rest stay the first start's.
  const recorded = resuming ? JSON.parse(readFileSync(headerPath, 'utf8')) : header;
  if (resuming) {
    const diff = headerDifferences(recorded, header);
    if (diff.length) throw new Refusal(`refusing: study run ${o.runId} differs from its first start in ${diff.join(', ')}; resume it with the same options, input files and code, or start a new run id`);
  }
  const logPath = join(dir, 'log.jsonl');
  const ended = (entries) => new Map(entries.filter((e) => e.event === 'stage-end').map((e) => [e.stage, e]));
  const sharded = o.shard !== undefined || o.walletIndexes !== undefined;
  if (sharded) checkEarlierStages(header.stages, ended(StudyLog.entries(logPath)), header.network, o.runId);
  ensureDir(dir);
  const unlock = takeLock(dir, { what: 'study run', refuse: (m) => new Refusal(m) });
  const t0 = performance.now();
  try {
    if (!resuming) writeJson(headerPath, header);
    const done = ended(StudyLog.entries(logPath));
    const log = new StudyLog(logPath);
    log.note({ event: resuming ? 'resume' : 'start', plan: o.plan, stages: header.stages, finished: [...done.keys()], manifestSha256: header.manifestSha256, machineLabel: machineLabel(o.machine), shard: o.shard ?? null, walletIndexes: o.walletIndexes ?? null, stopBefore: o.stopBefore ?? null, machine: machineRecord({ workers: workerCount(o.workers, '--workers'), memoryBudgetBytes: memoryBudgetOf(o.memoryBudget), maxJobs: maxJobsOf(o.maxJobs) ?? undefined }) });
    const result = { runId: o.runId, plan: o.plan, network: header.network, dir, stages: [] };
    let failed = false;
    for (const stage of header.stages) {
      if (stage === o.stopBefore) {
        log.note({ event: 'stop', before: stage });
        say(`study ${o.runId}: stopped before ${stage}`);
        break;
      }
      if (done.has(stage)) {
        const e = done.get(stage);
        log.note({ event: 'stage-skipped', stage });
        say(`study ${o.runId}: ${stage} finished earlier, skipped`);
        result.stages.push({ stage, ran: false, seconds: e.seconds, failed: !!e.failed, print: e.print ?? null });
        failed = failed || !!e.failed;
        continue;
      }
      const name = STAGE_COMMAND[stage];
      const fn = commands[name];
      if (!fn) throw new Error(`no command ${name} for stage ${stage}`);
      // A replay stage resumes at the wallets it has not done; any other
      // stage reruns from its start, what an interrupted invocation left in
      // its directory going first.
      if (STAGE_COMMAND[stage] !== 'replay') rmSync(runDir(header.network, `${o.runId}/${stage}`), { recursive: true, force: true });
      // The rule the replays run under: the synthetic plan's option, or the
      // collateral stage's pick, read once and recorded in the header.
      if (stage.startsWith('replay-') && header.collateralRule.rule === null) {
        let picked;
        try {
          picked = collateralPick(header.network, o.runId);
        } catch (e) {
          log.note({ event: 'stage-error', stage, error: scrubText(e.message) });
          throw e;
        }
        header.collateralRule = picked;
        recorded.collateralRule = picked;
        writeJson(headerPath, recorded);
        log.note({ event: 'collateral-rule', ...picked });
        say(`study ${o.runId}: every replay runs under the ${picked.rule} collateral rule (${(100 * picked.shareUnder20Ada).toFixed(1)}% of ${picked.measured} measured script transactions under 20 ADA of collateral)`);
      }
      const stageOpts = stageOptions(stage, o, header.network, { collateralRule: header.collateralRule.rule });
      log.note({ event: 'stage-start', stage, command: name });
      say(`study ${o.runId}: ${stage} started`);
      const s0 = performance.now();
      let r;
      try {
        r = stage === 'fidelity' && o.fromStudy === 'random' && stageOpts.history.length === 0 ? fidelityNotRun(header.network, stageOpts.runId) : await fn(stageOpts);
      } catch (e) {
        const seconds = (performance.now() - s0) / 1000;
        log.note({ event: 'stage-error', stage, seconds, error: scrubText(e && e.message ? e.message : String(e)) });
        e.message = `stage ${stage}: ${e.message}`;
        throw e;
      }
      const seconds = (performance.now() - s0) / 1000;
      const print = r && r.print !== undefined ? r.print : null;
      const stageFailed = !!(r && r.failed);
      failed = failed || stageFailed;
      // A shard's replay stage ends without the join while other machines'
      // wallets remain: its share is logged, and the stage is not ended.
      if (r && r.ended === false) {
        log.note({ event: 'stage-part', stage, seconds, failed: stageFailed, print });
        say(`study ${o.runId}: ${stage}: this machine's wallets done in ${seconds.toFixed(1)} s${stageFailed ? ', with a failed check' : ''}; the stage ends once its shards are merged (merge-stage)`);
        result.stages.push({ stage, ran: true, ended: false, seconds, failed: stageFailed, print });
        continue;
      }
      const outputs = STAGE_COMMAND[stage] === 'replay' ? null : outputsDigest(runDir(header.network, `${o.runId}/${stage}`));
      log.note({ event: 'stage-end', stage, seconds, failed: stageFailed, print, ...(outputs ? { outputs } : {}) });
      done.set(stage, true);
      say(`study ${o.runId}: ${stage} finished in ${seconds.toFixed(1)} s${stageFailed ? ', with a failed check' : ''}`);
      result.stages.push({ stage, ran: true, seconds, failed: stageFailed, print });
    }
    const seconds = (performance.now() - t0) / 1000;
    const unfinished = header.stages.filter((s) => !done.has(s));
    log.note({ event: 'end', seconds, failed, ...(unfinished.length ? { unfinished } : {}) });
    return { ...result, seconds, failed, unfinished, print: { command: 'study', ...result, seconds, failed, unfinished } };
  } finally {
    unlock();
  }
}

// The fidelity stage of a --from-study random pass with no exploration-split
// or unsplit history file: nothing to rebuild, since the fidelity check is on
// the pilot (pre-registration section 6.7). Writes fidelity.json saying so.
export function fidelityNotRun(network, runId) {
  const dir = ensureDir(runDir(network, runId));
  const reason = 'a --from-study random pass holds no exploration-split or unsplit history file; the fidelity check is on the pilot (pre-registration section 6.7)';
  writeJson(join(dir, 'fidelity.json'), { network, runId, files: 0, windows: {}, reason });
  return { print: { runId, dir, files: 0, windows: {}, reason } };
}

// The command line's study: the real commands, imported when it runs.
export async function cmdStudy(opts) {
  const [h, r, rc, f] = await Promise.all([import('../history/commands.mjs'), import('../history/reports.mjs'), import('../replay/commands.mjs'), import('../fidelity/fidelity.mjs')]);
  const commands = { history: h.cmdHistory, census: r.cmdCensus, 'near-cap': r.cmdNearCap, collateral: r.cmdCollateral, fidelity: f.cmdFidelity, replay: rc.cmdReplay };
  return runStudy(opts, { commands });
}
