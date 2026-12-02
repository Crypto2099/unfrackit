// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The extraction tool's own draw on the synthetic frame of its ADA-only test
// (tools/research-corpus, test/unit/ada-only.test.mjs), run in PGlite, for the
// tests of the history stage that read study tables
// (test/unit/history/ada-only.test.mjs and frames.test.mjs), with what 0e9fd65
// gave on those tables. The extraction tool is found as
// test/unit/study/live-fire-corpus.test.mjs finds it: RESEARCH_SIM_CORPUS_TOOL,
// or tools/research-corpus beside this tool, with its dependencies installed;
// without it `skip` says why. Synthetic ids only.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadAll } from '../../src/history/sqlfile.mjs';
import { TOOL_DIR } from '../../src/hash.mjs';
import { sampleMembership, drawOf } from '../../src/history/commands.mjs';

export const CORPUS = process.env.RESEARCH_SIM_CORPUS_TOOL || join(TOOL_DIR, '..', 'research-corpus');
export const present = existsSync(join(CORPUS, 'test', 'lib', 'pglite.mjs')) && existsSync(join(CORPUS, 'node_modules', '@electric-sql', 'pglite'));
export const skip = present ? false : 'the extraction tool is not beside this one with its dependencies installed; set RESEARCH_SIM_CORPUS_TOOL to its directory';
const load = (p) => import(pathToFileURL(join(CORPUS, p)).href);
export const blocks = loadAll();

// The extraction's ADA-only test frame, as that test states it (draw order,
// wallet, UTxOs at the reference block, token-holding, at least 5 spends):
//   recent  1 w1 sample, 2 w21 ADA-only sample (B1), 3 w22 (4 spends), 4 w2
//           sample, 5 w23 ADA-only sample (B1, full: stop 5), 6 w24 ADA-only
//           pilot, 7 w3 sample (full: stop 7), 8 w28 (in the peak sample), 9
//           w4 pilot, 10 w25 ADA-only pilot (full: stop 10), 11 w5 pilot
//           (full: stop 11), 12 w26
//   peak    1 w23 sample, 2 w31, 3 w28 sample, 4 w33 sample (full), 5 w21 (in
//           the ADA-only sample), 6 w34 pilot, 7 w24 pilot (full), 8 w35
// with sample_n 3, pilot_n 2, ada_only_n 2, ada_only_pilot_n 2 and every
// sample quota 1. w23 is in the ADA-only sample and the peak sample, w24 in
// the ADA-only pilot and the peak pilot.
const T = true;
const F = false;
export const ORDER = {
  recent: [[1, 0, T, T], [21, 250, F, T], [22, 0, F, F], [2, 0, T, T], [23, 250, F, T], [24, 0, F, T], [3, 0, T, T], [28, 0, F, T], [4, 0, T, T], [25, 0, F, T], [5, 0, T, T], [26, 0, F, T]],
  peak: [[23, 0, T, T], [31, 0, F, T], [28, 0, T, T], [33, 0, T, T], [21, 0, T, T], [34, 0, T, T], [24, 0, T, T], [35, 0, T, T]]
};
const OVER = { sample_n: 3, pilot_n: 2, ada_only_n: 2, ada_only_pilot_n: 2, quota_b1: 1, quota_b2: 1, quota_b3: 1 };
const H = 'a5'.repeat(16) + '5a'.repeat(16);
const WINDOWS = { recent: { lo: 101, hi: 200, t_start: 100, first_epoch: 2, last_epoch: 3 }, peak: { lo: 11, hi: 60, t_start: 10, first_epoch: 1, last_epoch: 1 } };
export const TOKEN_HOLDING = [1, 2, 3, 4, 5, 28, 33, 34];

// The wallets of a recent-frame ADA-only kind that a peak sample or pilot also
// holds, with the membership key the fix adds to every file of theirs: w23
// (the ADA-only sample and the peak sample) and w24 (the ADA-only pilot and
// the peak pilot). Their peak files are of a token-holding kind.
export const ALSO_ADA_ONLY = Object.freeze({ 23: 'recentAdaOnly', 24: 'recentAdaOnlyPilot' });

// Header fields as headerFields gives them (JSON text) with the sample
// membership key of the wallet's ADA-only kind added, the one difference the
// fix makes to a token-holding file of such a wallet.
export function withAdaOnlyKey(fields, sa) {
  const key = ALSO_ADA_ONLY[sa];
  if (!key) return fields;
  const o = JSON.parse(fields);
  o.sample = { ...o.sample, [key]: true };
  return JSON.stringify(o);
}

// The extraction's draw on that frame, in PGlite, as its own test runs it;
// `drop` deletes the ADA-only kinds' rows afterwards, giving the tables of a
// draw without them.
export async function extractionDraw({ drop = false } = {}) {
  const [{ freshDb }, { defaultSettings, sqlParams, applyOverrides }] = await Promise.all([load('test/lib/pglite.mjs'), load('src/params.mjs')]);
  const h = await freshDb();
  await h.db.exec(`
    CREATE TABLE study.frame (frame text, sa_id bigint, eligible boolean, tok boolean, ge5 boolean, frag boolean, n_utxo bigint, draw_key bytea, split_key bytea);
    CREATE TABLE study.txo (tx_out_id bigint PRIMARY KEY, created_tx bigint, consumed_tx bigint, sa_id bigint, out_index int, value numeric,
                            payment_cred bytea, script_pay boolean, has_datum boolean, has_ref_script boolean, via_payment boolean);
    CREATE TABLE study.activity (win text, sa_id bigint, n_tx_any bigint);
  `);
  for (const [frame, list] of Object.entries(ORDER)) {
    for (const [i, [sa, nUtxo, tok, ge5]] of list.entries()) {
      const key = (i + 1).toString(16).padStart(2, '0');
      await h.db.query(`INSERT INTO study.frame VALUES ($1, $2, true, $3, $4, false, $5, decode($6, 'hex'), decode($6, 'hex'))`, [frame, sa, tok, ge5, nUtxo, key]);
      await h.db.query(`INSERT INTO study.activity VALUES ($1, $2, 1)`, [frame, sa]);
    }
  }
  const settings = applyOverrides(defaultSettings(), Object.entries(OVER).map(([k, v]) => `${k}=${v}`));
  const p = sqlParams({ network: 'preprod', settings, snapshot: { id: 1, t: 200 }, h: H, windows: WINDOWS });
  for (const step of ['draw', 'split', 'sample_wallets']) await h.runBlock(step, p);
  if (drop) for (const t of ['sample', 'draw_group', 'draw_summary']) await h.db.exec(`DELETE FROM study.${t} WHERE kind IN ('ada_only', 'ada_only_pilot')`);
  return h;
}

// This tool's queries on the PGlite tables: the history stage's context.
export const ctxOn = (h) => ({ client: { query: (sql) => h.db.query(sql) }, blocks });

// The header fields the history stage writes for a wallet, per frame: its
// split, its membership and its draw fields (history.mjs writes them as
// given). A wallet's history file and replay records follow from these and
// the chain alone.
export function headerFields(m, sa) {
  const out = {};
  for (const frame of ['recent', 'peak']) out[frame] = JSON.stringify({ split: m.get(sa).split, sample: sampleMembership(m, sa), draw: drawOf(m, sa, frame) });
  return out;
}

// What 0e9fd65 gives each token-holding wallet of the frame above (its
// headerFields, computed at 0e9fd65 on these tables, with the ADA-only rows and
// without them alike), and w23 and w24 (ALSO_ADA_ONLY), whose recent files
// 0e9fd65 wrote with no draw.
export const AT_0E9FD65 = {
  1: { recent: '{"split":"confirmation","sample":{"recentRandom":true,"peakRandom":false,"recentStratum":false,"recentPilot":false,"peakPilot":false},"draw":{"kind":"random","sizeGroup":"B0","nWindowTx":1,"capped":false,"historyHi":200,"historyCap":1000,"fragmented":false,"franken_any":false,"franken_no_cospend":false,"unfrackit_user":false,"evolution_tidied":false,"prior_treated":false}}', peak: '{"split":"confirmation","sample":{"recentRandom":true,"peakRandom":false,"recentStratum":false,"recentPilot":false,"peakPilot":false},"draw":null}' },
  2: { recent: '{"split":"confirmation","sample":{"recentRandom":true,"peakRandom":false,"recentStratum":false,"recentPilot":false,"peakPilot":false},"draw":{"kind":"random","sizeGroup":"B0","nWindowTx":1,"capped":false,"historyHi":200,"historyCap":1000,"fragmented":false,"franken_any":false,"franken_no_cospend":false,"unfrackit_user":false,"evolution_tidied":false,"prior_treated":false}}', peak: '{"split":"confirmation","sample":{"recentRandom":true,"peakRandom":false,"recentStratum":false,"recentPilot":false,"peakPilot":false},"draw":null}' },
  3: { recent: '{"split":"confirmation","sample":{"recentRandom":true,"peakRandom":false,"recentStratum":false,"recentPilot":false,"peakPilot":false},"draw":{"kind":"random","sizeGroup":"B0","nWindowTx":1,"capped":false,"historyHi":200,"historyCap":1000,"fragmented":false,"franken_any":false,"franken_no_cospend":false,"unfrackit_user":false,"evolution_tidied":false,"prior_treated":false}}', peak: '{"split":"confirmation","sample":{"recentRandom":true,"peakRandom":false,"recentStratum":false,"recentPilot":false,"peakPilot":false},"draw":null}' },
  4: { recent: '{"split":"exploration","sample":{"recentRandom":false,"peakRandom":false,"recentStratum":false,"recentPilot":true,"peakPilot":false},"draw":{"kind":"pilot","sizeGroup":"B0","nWindowTx":1,"capped":false,"historyHi":200,"historyCap":1000,"fragmented":false,"franken_any":false,"franken_no_cospend":false,"unfrackit_user":false,"evolution_tidied":false,"prior_treated":false}}', peak: '{"split":"exploration","sample":{"recentRandom":false,"peakRandom":false,"recentStratum":false,"recentPilot":true,"peakPilot":false},"draw":null}' },
  5: { recent: '{"split":"exploration","sample":{"recentRandom":false,"peakRandom":false,"recentStratum":false,"recentPilot":true,"peakPilot":false},"draw":{"kind":"pilot","sizeGroup":"B0","nWindowTx":1,"capped":false,"historyHi":200,"historyCap":1000,"fragmented":false,"franken_any":false,"franken_no_cospend":false,"unfrackit_user":false,"evolution_tidied":false,"prior_treated":false}}', peak: '{"split":"exploration","sample":{"recentRandom":false,"peakRandom":false,"recentStratum":false,"recentPilot":true,"peakPilot":false},"draw":null}' },
  28: { recent: '{"split":"confirmation","sample":{"recentRandom":false,"peakRandom":true,"recentStratum":false,"recentPilot":false,"peakPilot":false},"draw":null}', peak: '{"split":"confirmation","sample":{"recentRandom":false,"peakRandom":true,"recentStratum":false,"recentPilot":false,"peakPilot":false},"draw":{"kind":"random","sizeGroup":"B0","nWindowTx":1,"capped":false,"historyHi":60,"historyCap":1000,"fragmented":false,"franken_any":false,"franken_no_cospend":false,"unfrackit_user":false,"evolution_tidied":false,"prior_treated":false}}' },
  33: { recent: '{"split":"confirmation","sample":{"recentRandom":false,"peakRandom":true,"recentStratum":false,"recentPilot":false,"peakPilot":false},"draw":null}', peak: '{"split":"confirmation","sample":{"recentRandom":false,"peakRandom":true,"recentStratum":false,"recentPilot":false,"peakPilot":false},"draw":{"kind":"random","sizeGroup":"B0","nWindowTx":1,"capped":false,"historyHi":60,"historyCap":1000,"fragmented":false,"franken_any":false,"franken_no_cospend":false,"unfrackit_user":false,"evolution_tidied":false,"prior_treated":false}}' },
  34: { recent: '{"split":"exploration","sample":{"recentRandom":false,"peakRandom":false,"recentStratum":false,"recentPilot":false,"peakPilot":true},"draw":null}', peak: '{"split":"exploration","sample":{"recentRandom":false,"peakRandom":false,"recentStratum":false,"recentPilot":false,"peakPilot":true},"draw":{"kind":"pilot","sizeGroup":"B0","nWindowTx":1,"capped":false,"historyHi":60,"historyCap":1000,"fragmented":false,"franken_any":false,"franken_no_cospend":false,"unfrackit_user":false,"evolution_tidied":false,"prior_treated":false}}' },
  23: { recent: '{"split":"confirmation","sample":{"recentRandom":false,"peakRandom":true,"recentStratum":false,"recentPilot":false,"peakPilot":false},"draw":null}', peak: '{"split":"confirmation","sample":{"recentRandom":false,"peakRandom":true,"recentStratum":false,"recentPilot":false,"peakPilot":false},"draw":{"kind":"random","sizeGroup":"B0","nWindowTx":1,"capped":false,"historyHi":60,"historyCap":1000,"fragmented":false,"franken_any":false,"franken_no_cospend":false,"unfrackit_user":false,"evolution_tidied":false,"prior_treated":false}}' },
  24: { recent: '{"split":"exploration","sample":{"recentRandom":false,"peakRandom":false,"recentStratum":false,"recentPilot":false,"peakPilot":true},"draw":null}', peak: '{"split":"exploration","sample":{"recentRandom":false,"peakRandom":false,"recentStratum":false,"recentPilot":false,"peakPilot":true},"draw":{"kind":"pilot","sizeGroup":"B0","nWindowTx":1,"capped":false,"historyHi":60,"historyCap":1000,"fragmented":false,"franken_any":false,"franken_no_cospend":false,"unfrackit_user":false,"evolution_tidied":false,"prior_treated":false}}' },
};
export const RUN_AT_0E9FD65 = '{"peak":{"quotaScale":"1","sampleN":3,"historyCap":1000,"groups":{"B0":{"quota":null,"nDrawn":3,"nTaken":3},"B1":{"quota":1,"nDrawn":0,"nTaken":0},"B2":{"quota":1,"nDrawn":0,"nTaken":0},"B3":{"quota":1,"nDrawn":0,"nTaken":0}},"pilot":{"quotaScale":"1","sampleN":2,"historyCap":1000,"groups":{"B0":{"quota":null,"nDrawn":2,"nTaken":2},"B1":{"quota":1,"nDrawn":0,"nTaken":0},"B2":{"quota":1,"nDrawn":0,"nTaken":0},"B3":{"quota":1,"nDrawn":0,"nTaken":0}}}},"recent":{"quotaScale":"1","sampleN":3,"historyCap":1000,"groups":{"B0":{"quota":null,"nDrawn":3,"nTaken":3},"B1":{"quota":1,"nDrawn":0,"nTaken":0},"B2":{"quota":1,"nDrawn":0,"nTaken":0},"B3":{"quota":1,"nDrawn":0,"nTaken":0}},"pilot":{"quotaScale":"1","sampleN":2,"historyCap":1000,"groups":{"B0":{"quota":null,"nDrawn":2,"nTaken":2},"B1":{"quota":1,"nDrawn":0,"nTaken":0},"B2":{"quota":1,"nDrawn":0,"nTaken":0},"B3":{"quota":1,"nDrawn":0,"nTaken":0}}}}}';
