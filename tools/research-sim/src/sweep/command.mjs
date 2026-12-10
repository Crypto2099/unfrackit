// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The `rule-sweep` command: one combination of the rule's settings
// (sweep/combinations.mjs) replayed on the rule's arms alone, over a window's
// history files or the synthetic shapes, as one replay stage.
//
//   rule-sweep --treatment <dir> [--treatment-pins <file>] --combination <id>
//              (--history <dir or file>... | --shapes <names|all>)
//              --plan recent | peak --collateral-rule ledger | practice
//              --run-id <id> [--study-stage <dir>] [--analysis-freeze-tx <hash>]
//              [--workers <n>] [--memory-budget <GiB>] [--max-jobs <n>]
//              [--machine <label>]
//
// It runs the replay command's steps (replay/commands.mjs cmdReplay) with two
// changes: the window's plan (arms/plan.mjs windowPlan) keeps only the rule's
// entries for the combination's absorption settings, and the rule's method
// options carry the combination's settings ({ settings }, which
// methods/h12.mjs passes to the treatment's select). Every job runs with
// validity checks on, as the study's replay stages did. The records keep the
// study's keys (method unfrackit-h12, variants absorb-on and absorb-off), so
// at the default combination (settings {}) a stage's records are the rule's
// records of the study's stage over the same files, byte for byte
// (scripts/compare-records.mjs --methods unfrackit-h12). A combination is
// told apart by its stage directory and its run.json, which records the
// combination and its SHA-256 beside what a replay stage's run.json records.
//
// --study-stage names the study's replay stage of the same window: the
// command refuses, before anything runs, when the wallets.json it would write
// differs from that stage's byte for byte, so the files replayed are the
// study's. The stage is read, never written. The stage directory is
// <RESEARCH_SIM_HOME>/<network>/<run id>; a stage resumes, as a replay stage
// does, at the wallets not done.

import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadTreatment, DEFAULT_PINS } from '../treatment/bridge.mjs';
import { Pool, workerCount } from '../replay/pool.mjs';
import { runReplays } from '../replay/run.mjs';
import { windowPlan, STUDY_ROLES } from '../arms/plan.mjs';
import { openStage, walletList, jsonText, sha256 } from '../out/stage.mjs';
import { runDir } from '../history/paths.mjs';
import { loadSource } from '../replay/source.mjs';
import { walletsOf, stageHeader } from '../replay/commands.mjs';
import { machineLabel, memoryBudgetOf, maxJobsOf } from '../options.mjs';
import { combinationOf, combinationSha256, checkCombination, checkDefaults } from './combinations.mjs';

export const RULE_ROLE = 'h12';
export const RULE_METHOD = 'unfrackit-h12';

// The window's plan entries the combination runs: the rule's, for its
// absorption settings.
export function sweepEntries(window, combination) {
  return windowPlan(window).filter((e) => e.role === RULE_ROLE && combination.absorb.includes(e.absorb));
}

// The method options that carry the combination's settings to the rule.
export const sweepMethodOptions = (combination) => ({ [RULE_METHOD]: { settings: JSON.parse(JSON.stringify(combination.settings)) } });

// The command's options checked, before anything is loaded.
export function sweepOptions(opts) {
  if (!['recent', 'peak'].includes(opts.plan)) throw new Error('--plan recent | peak');
  if (!['ledger', 'practice'].includes(opts.collateralRule)) throw new Error('--collateral-rule ledger | practice names the one rule every job runs under, the study\'s');
  if (!opts.treatment) throw new Error('--treatment <dir> names the treatment directory');
  if (typeof opts.runId !== 'string' || !opts.runId) throw new Error('--run-id <id> names the stage');
  if (typeof opts.combination !== 'string') throw new Error('--combination <id> names a combination of the grid');
  const combination = checkCombination(combinationOf(opts.combination));
  return { combination, workers: workerCount(opts.workers, '--workers'), memoryBudget: memoryBudgetOf(opts.memoryBudget), maxJobs: maxJobsOf(opts.maxJobs), machine: machineLabel(opts.machine) };
}

export async function cmdRuleSweep(opts) {
  const { combination, workers, memoryBudget, maxJobs, machine } = sweepOptions(opts);
  const plan = opts.plan;
  const entries = sweepEntries(plan, combination);
  const wallets = walletsOf(opts, { stream: 'synthetic' });
  const list = walletList(wallets);
  if (opts.studyStage) {
    const p = join(resolve(opts.studyStage), 'wallets.json');
    if (!existsSync(p)) throw new Error(`refusing: the study stage holds no wallets.json (${p})`);
    if (sha256(readFileSync(p)) !== sha256(jsonText(list))) throw new Error('refusing: the files given differ from the study stage\'s wallets.json (names or SHA-256)');
  }
  const pinsPath = opts.treatmentPins ? resolve(opts.treatmentPins) : DEFAULT_PINS;
  const T = await loadTreatment(opts.treatment, readFileSync(pinsPath, 'utf8'));
  checkDefaults(T.planner.DEFAULT_SETTINGS2);
  const pool = new Pool({ treatmentDir: resolve(opts.treatment), pinsPath, size: workers, memoryBudget, ...(maxJobs !== null ? { maxJobs } : {}) });
  let out = null;
  try {
    const first = loadSource(T, wallets[0].spec);
    // run.json: the replay stage's header, the command named, the study
    // stage's path left out (it decides nothing), the combination added.
    const recorded = Object.fromEntries(Object.entries(opts).filter(([k]) => k !== 'studyStage'));
    const header = { ...stageHeader(recorded, T, { plan, entries }), command: 'rule-sweep', combination: { id: combination.id, settings: combination.settings, absorb: combination.absorb }, combinationSha256: combinationSha256(combination) };
    out = await openStage(runDir(first.network, opts.runId), { header, wallets: list, machine, workers });
    out.machine({ memoryBudgetBytes: pool.budget, maxJobs: pool.maxJobs, pool: pool.stats });
    out.note({ event: 'start', wallets: wallets.length, combination: combination.id, analysisFreezeTx: opts.analysisFreezeTx || null });
    const totals = await runReplays(T, pool, { wallets, plan: entries, roles: STUDY_ROLES, out, validity: true, collateralRules: [opts.collateralRule], methodOptions: sweepMethodOptions(combination) });
    out.note({ event: 'end', ended: out.ended, totals, records: out.counts, workers: pool.stats });
    const print = { runId: opts.runId, combination: combination.id, dir: out.dir, ended: out.ended, ...(out.earlier ? { endedEarlier: true } : {}), totals, records: out.counts };
    return { print, ended: out.ended, failed: !!(totals.validity && totals.validity.failed) };
  } finally {
    if (out) out.close();
    await pool.close();
  }
}
