// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The sweep's choosing criterion, fixed before the pilot's sweep output
// exists, and the `rule-sweep-choose` command that applies it to the pilot's
// analysis (analyze.mjs results.json) and writes choice.json.
//
// For each arm c, the default arm d among them, on the pilot's recent window
// and its token-holding wallets with the study's weights:
//   W(c)  the number of libraries for which c's question 2 failures estimate
//         against L/layout is lower than d's (W(d) is 0)
//   dF(c) the weighted mean failure difference against d (dF(d) is 0)
//   R(c)  the weighted median fee ratio against d (R(d) is 0)
// An arm with dF(c) above 0, with R(c) at or above 0.05 (the study's fee
// SESOI), with either figure missing, or whose replay stopped a job at the
// time limit, is left out. The rest, d among them, are ranked by W
// descending, then dF ascending, then R ascending, then grid order; the first
// is the choice. The default is first in grid order, so it wins a tie.

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../analysis/command.mjs';
import { ensureDir, writePrivate } from '../history/paths.mjs';
import { dirname, resolve } from 'node:path';
import { DEFAULT_ID } from './combinations.mjs';

export const FEE_LIMIT = 0.05;
export const DEFAULT_ARM = `${DEFAULT_ID}/on`;
export const CRITERION = 'Arms with dF above 0, R at or above 0.05, a missing figure or a stopped job are left out; the rest, the default among them, are ranked by W descending, then dF ascending, then R ascending, then grid order.';

// rows: [{ arm, order, W, dF, R, stopped }]. Returns { ranking: [arm],
// excluded: [{ arm, reason }], chosen }.
export function rankArms(rows) {
  const excluded = [];
  const kept = [];
  for (const r0 of rows) {
    const r = r0.arm === DEFAULT_ARM ? { ...r0, W: 0, dF: 0, R: 0 } : r0;
    let reason = null;
    if (r.stopped > 0) reason = 'a job stopped at the time limit';
    else if (r.dF === null || r.dF === undefined || r.R === null || r.R === undefined || r.W === null || r.W === undefined) reason = 'a figure is missing';
    else if (r.dF > 0) reason = 'dF above 0';
    else if (r.R >= FEE_LIMIT) reason = 'R at or above 0.05';
    if (reason) excluded.push({ arm: r.arm, reason });
    else kept.push(r);
  }
  kept.sort((a, b) => b.W - a.W || a.dF - b.dF || a.R - b.R || a.order - b.order);
  return { ranking: kept.map((r) => r.arm), excluded, chosen: kept.length ? kept[0].arm : null };
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// rule-sweep-choose --results <the pilot's results.json> --out <choice.json>
export async function cmdRuleSweepChoose(o) {
  if (typeof o.results !== 'string' || typeof o.out !== 'string') throw new Error('rule-sweep-choose --results <results.json> --out <choice.json>');
  const buf = readFileSync(resolve(o.results));
  const res = JSON.parse(buf.toString('utf8'));
  if (res.split !== 'exploration' && res.network !== 'synthetic') throw new Error('refusing: the choice is made on the pilot (the exploration split) alone');
  const w = res.windows && res.windows.recent && res.windows.recent.token;
  if (!w || !Array.isArray(w.criterion)) throw new Error('refusing: the results hold no criterion rows for the recent window');
  if (res.control && res.control.passed === false) throw new Error('refusing: the analysis control failed');
  const r = rankArms(w.criterion);
  const choice = { format: 1, criterion: CRITERION, results: { sha256: sha256(buf), split: res.split, network: res.network, window: 'recent', population: 'token-holding' }, rows: w.criterion, ranking: r.ranking, excluded: r.excluded, choice: r.chosen, isDefault: r.chosen === DEFAULT_ARM };
  const text = canonicalJson(choice);
  ensureDir(dirname(resolve(o.out)));
  writePrivate(resolve(o.out), text);
  return { print: { command: 'rule-sweep-choose', choice: r.chosen, isDefault: r.chosen === DEFAULT_ARM, kept: r.ranking.length, excluded: r.excluded.length, sha256: sha256(Buffer.from(text)) } };
}
