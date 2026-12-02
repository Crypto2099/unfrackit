// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The ADA-only sample (pre-registration sections 5.4, 7.1 and 7.3, "ADA-only
// sample"): the recent frame's ADA-only wallets of one split (the ADA-only
// sample in the confirmation split, the ADA-only pilot in the exploration
// split), replayed in the recent window under every library's two arms and
// the rule's two, and reported apart from the token-holding sample. Every
// quantity has a 95% interval and no decision, outside the family: nothing
// here enters a verdict, the absorption default, the sensitivity re-runs or
// the sizing.
//
// Each wallet weighs 1 (read.mjs), since the draw key orders the frame at
// random and the sample is a simple random sample of the frame's ADA-only
// candidates, and the bootstrap resamples the wallets as one group: the
// tables are given one bootstrap group (BOOTSTRAP_GROUP) and keep their size
// group as `sizeGroup`, which the breakdown by size group reads. Shares take
// Wilson intervals at the wallet count.
//
// Reported per library, as section 7.3 lists them: questions 1 and 2 on both
// outcomes under the minimum of 5 spends (questions.mjs); the items of
// items.mjs, among them the rule against L/own, the absorption contrast, the
// rule's chains and both outcomes without substituted change and without the
// failures on parts a library cannot price, with each arm's end-state UTxO
// count and plan fee over all its wallets as the only end states (no
// difference between arms, no capped or uncapped population); H-11's change
// and selection effects; H-7's second bad state and UTxO-count slope; and the
// items of groups B1 to B3 under the ten-wallet rule. The items are not broken
// down by spend type: the sample's spend types are counted instead (section
// 7.3, "its spend types"). Not reported, since each describes token layout: the largest UTxO's value
// bytes and its slope, locked ADA per token and its slope, the conforming
// share (H-9), H-7's first and third bad states and the share made worse in
// any run, which combines them, and the breakdown by the fragmentation flag.
// Beside them: the wallet count, the draw's sample size, stopping point and
// groups, the spend types, the wallets that held a token in some replayed
// state (read.mjs heldToken), and every quantity again over the wallets that
// held none.
//
// Cell names are the token-holding sample's with the segment `ada-only`, or
// `ada-only/no-token` over the wallets that held no token, appended, so no cell
// shares a random stream with a token-holding cell.

import { runQuestions, studyLibraries } from './questions.mjs';
import { runItems } from './items.mjs';
import { runDrift, runChangeSelection } from './descriptive.mjs';
import { LEVEL_REPORT } from './stats.mjs';
import { DRAW_KINDS, SIZE_GROUPS } from './read.mjs';

export const BOOTSTRAP_GROUP = 'all';
export const SUFFIX = 'ada-only';
export const SUFFIX_NO_TOKEN = 'ada-only/no-token';
export const END_METRICS = Object.freeze(['utxos', 'planFee']);
export const END_POPULATIONS = Object.freeze(['all']);
export const DRIFT_SHARES = Object.freeze(['e2']);
export const DRIFT_SLOPES = Object.freeze(['utxos']);

// A wallet table as the ADA-only computations read it: one bootstrap group,
// the size group kept apart.
export const adaOnlyView = (t) => ({ ...t, group: BOOTSTRAP_GROUP, sizeGroup: t.group });

// Every quantity of one population of the sample.
async function population(views, { workers, resamples, libraries, suffix }) {
  const opts = { workers, ...(resamples === undefined ? {} : { resamples }) };
  const q = await runQuestions(views, { ...opts, libraries, suffix, levels: [LEVEL_REPORT] });
  const items = await runItems(views, { ...opts, libraries, suffix, flag: null, types: false, endMetrics: END_METRICS, endPopulations: END_POPULATIONS, endDifferences: false, sizeOf: (t) => t.sizeGroup });
  const h7 = await runDrift(views, { ...opts, window: 'recent', suffix, shareKeys: DRIFT_SHARES, anyRun: false, slopeMetrics: DRIFT_SLOPES });
  const h11 = await runChangeSelection(views, { ...opts, window: 'recent', suffix, libraries });
  return { wallets: views.length, questions: { libraries: q.libraries, cells: q.cells, absorption: q.absorption }, items, h7, h11 };
}

// The spend types of the wallets' history files: per type, the spends and the
// wallets with one.
function spendTypes(tables) {
  const out = {};
  for (const t of tables) {
    const seen = new Set();
    for (const it of t.intents || []) {
      if (!out[it.type]) out[it.type] = { spends: 0, wallets: 0 };
      out[it.type].spends++;
      if (!seen.has(it.type)) {
        seen.add(it.type);
        out[it.type].wallets++;
      }
    }
  }
  return Object.fromEntries(Object.keys(out).sort().map((k) => [k, out[k]]));
}

// The sample of `kind` (ada_only or ada_only_pilot) on its wallet tables (one
// split's, recent window), with `level`, the frame draw's run-level record of
// the kind (history-run.json draw.recent.adaOnly or .adaOnlyPilot).
export async function runAdaOnly(tables, { kind, level, workers = 1, resamples } = {}) {
  if (!Object.hasOwn(DRAW_KINDS, kind) || !DRAW_KINDS[kind].adaOnly) throw new Error(`runAdaOnly: ${JSON.stringify(kind)} is not an ADA-only kind`);
  const views = tables.map(adaOnlyView);
  const libraries = studyLibraries(views);
  const bySizeGroup = {};
  for (const t of tables) bySizeGroup[t.group] = (bySizeGroup[t.group] || 0) + 1;
  const groups = level.groups || {};
  const noToken = views.filter((t) => !t.heldToken);
  return {
    kind,
    window: 'recent',
    draw: { sampleN: level.sampleN, stoppingPoint: level.stoppingPoint === undefined ? null : level.stoppingPoint, taken: SIZE_GROUPS.reduce((s, g) => s + (groups[g] ? groups[g].nTaken : 0), 0), groups },
    wallets: tables.length,
    heldToken: tables.filter((t) => t.heldToken).length,
    bySizeGroup: Object.fromEntries(Object.keys(bySizeGroup).sort().map((g) => [g, bySizeGroup[g]])),
    spendTypes: spendTypes(tables),
    all: await population(views, { workers, resamples, libraries, suffix: SUFFIX }),
    noToken: await population(noToken, { workers, resamples, libraries, suffix: SUFFIX_NO_TOKEN })
  };
}
