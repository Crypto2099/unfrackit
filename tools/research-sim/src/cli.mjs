#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The research-sim command line. Each command lives in its own module; this
// file only dispatches.

import { formatHashList } from './hash.mjs';
import { parseArgs, cmdHistory } from './history/commands.mjs';
import { cmdCensus, cmdNearCap, cmdCollateral } from './history/reports.mjs';
import { cmdReplay, cmdPlanShards } from './replay/commands.mjs';
import { cmdMergeStage } from './out/merge.mjs';
import { cmdFidelity } from './fidelity/fidelity.mjs';
import { cmdStudy } from './study/study.mjs';
import { cmdCarryStages, carryArgs } from './study/carry.mjs';
import { cmdLiveFire } from './study/live-fire.mjs';
import { cmdAnalyze } from './analysis/command.mjs';
import { cmdRuleSweep } from './sweep/command.mjs';
import { cmdRuleSweepAnalyze } from './sweep/analyze.mjs';
import { cmdRuleSweepChoose } from './sweep/choice.mjs';

const COMMANDS = {
  hash: async () => process.stdout.write(formatHashList()),
  history: async (o) => report(await cmdHistory(o)),
  census: async (o) => report(await cmdCensus(o)),
  'near-cap': async (o) => report(await cmdNearCap(o)),
  collateral: async (o) => report(await cmdCollateral(o)),
  replay: async (o) => report(await cmdReplay(o)),
  'plan-shards': async (o) => report(await cmdPlanShards(o)),
  'merge-stage': async (o) => report(await cmdMergeStage(o)),
  fidelity: async (o) => report(await cmdFidelity(o)),
  study: async (o) => report(await cmdStudy(o)),
  'carry-stages': async (o) => report(await cmdCarryStages(o)),
  analyze: async (o) => report(await cmdAnalyze(o)),
  'rule-sweep': async (o) => report(await cmdRuleSweep(o)),
  'rule-sweep-analyze': async (o) => report(await cmdRuleSweepAnalyze(o)),
  'rule-sweep-choose': async (o) => report(await cmdRuleSweepChoose(o)),
  'live-fire': async (o, argv) => report(await cmdLiveFire(o, { argv })),
  help: async () => process.stdout.write(HELP)
};

const HELP = `research-sim <command> [options]

  hash             SHA-256 of every hashed file, the pinned dependencies and the Node version
  history          history files and snapshot states for given wallets and windows
  census           the H-8 census over a set of wallets at the snapshot
  near-cap         near-cap prevalence at every epoch boundary over a set of wallets
  collateral       the collateral measurement over the recent window
  replay           a run plan's arms replayed over history files or the shapes' synthetic streams
  plan-shards      a replay's wallets split between machines: one wallet index file per machine
  merge-stage      the shards of one replay stage, written on several machines, joined into one stage
  fidelity         observed spends that run no script rebuilt by the ledger kit, their minimum fees against the observed ones
  study            the study's run: a plan's stages in order under one run id, resumable
  carry-stages     a new study run taking over another run's ended stages before the replays, where their code is unchanged
  analyze          a study's replay stages analyzed on one split: the verdicts, the items beside them, H-7 to H-11, the sizing and the timings
  rule-sweep       exploratory: one combination of the rule's settings replayed on the rule's arms alone, as one replay stage
  rule-sweep-analyze  exploratory: every arm of the rule-settings sweep compared with the recorded default rule arm and every library's arms
  rule-sweep-choose   exploratory: the sweep's choosing criterion applied to the pilot's analysis, written to choice.json
  live-fire        before the final freeze, the simulator's steps on an extraction live-fire run's picked wallets, logged in the check log

See the README for the options of each.
`;

// What a command prints: its summary without wallet-level data.
function report(summary) {
  if (summary && summary.print) process.stdout.write(JSON.stringify(summary.print, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n');
  // A command that finished with a failed check exits non-zero.
  if (summary && summary.failed) process.exitCode = 1;
}

const [cmd, ...rest] = process.argv.slice(2);
const fn = COMMANDS[cmd || 'help'];
if (!fn) {
  process.stderr.write(`unknown command ${cmd}\n${HELP}`);
  process.exit(2);
}
try {
  // carry-stages reads --from and passes the rest to the study's parser
  // (study/carry.mjs), so it has no entry in options.mjs, which the database
  // stages import.
  const opts = cmd === 'carry-stages' ? carryArgs(rest) : parseArgs(rest, cmd || 'help');
  await fn(opts, rest);
} catch (e) {
  process.stderr.write(`${e.message}\n`);
  process.exit(1);
}
