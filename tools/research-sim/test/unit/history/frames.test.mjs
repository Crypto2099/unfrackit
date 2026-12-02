// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The history files of a --from-study run: a wallet is read only in the frames
// whose draw holds it (historyPlan in src/history/commands.mjs). Each frame's
// sample and pilot are drawn independently of the other frame's, and the
// ADA-only sample and pilot exist in the recent frame only (pre-registration
// section 5.4), so a sampled wallet often has a draw in one frame alone.
// 0e9fd65 read every wallet in every frame: a wallet drawn in one frame got a
// history file of the other frame with no draw, which the replay ran and the
// analysis refuses ("its history header has no draw"). Without --from-study
// every wallet is still read in every frame. Synthetic ids only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { historyPlan, historyFrames, samplesFromRows, studySamples, fromStudyWallets, drawOf } from '../../../src/history/commands.mjs';
import { readStudy, AnalysisRefusal } from '../../../src/analysis/read.mjs';
import { writeStudy, optionsFor, fullJobs, built } from '../../lib/analysis-fixtures.mjs';
import { skip, extractionDraw, ctxOn, headerFields, TOKEN_HOLDING, ALSO_ADA_ONLY, withAdaOnlyKey, AT_0E9FD65 } from '../../lib/extraction-draw.mjs';

const FRAMES = ['recent', 'peak'];

// study_samples and study_sample_draw rows for six wallets: 1 in the recent
// sample only, 2 in the peak sample only, 3 in both samples, 4 in the
// ADA-only sample, 5 in the ADA-only pilot and the peak pilot, 6 in the recent
// pilot only.
const row = (sa, split, m) => ({ sa_id: String(sa), split, excluded: false, random: !!(m.rr || m.rp), random_recent: !!m.rr, random_peak: !!m.rp, stratum_recent: false, pilot: !!(m.pr || m.pp), pilot_recent: !!m.pr, pilot_peak: !!m.pp, ada_only_recent: !!m.ao, ada_only_pilot_recent: !!m.aop });
const drawRow = (sa, frame, kind) => ({ sa_id: String(sa), frame, kind, size_group: 'B0', n_window_tx: '7', capped: false, history_hi: '100' });
const samples = () =>
  samplesFromRows(
    [row(1, 'confirmation', { rr: 1 }), row(2, 'confirmation', { rp: 1 }), row(3, 'confirmation', { rr: 1, rp: 1 }), row(4, 'confirmation', { ao: 1 }), row(5, 'exploration', { aop: 1, pp: 1 }), row(6, 'exploration', { pr: 1 })],
    [drawRow(1, 'recent', 'random'), drawRow(2, 'peak', 'random'), drawRow(3, 'recent', 'random'), drawRow(3, 'peak', 'random'), drawRow(4, 'recent', 'ada_only'), drawRow(5, 'recent', 'ada_only_pilot'), drawRow(5, 'peak', 'pilot'), drawRow(6, 'recent', 'pilot')]
  );
const pairs = (plan) => plan.flatMap((p) => p.frames.map((f) => `${p.wallet}.${f}`));

test('with --from-study a wallet drawn in one frame only is read in that frame alone', () => {
  const m = samples();
  assert.deepEqual(historyPlan(fromStudyWallets(m, 'random'), m, FRAMES, true), [
    { wallet: 1, frames: ['recent'] },
    { wallet: 2, frames: ['peak'] },
    { wallet: 3, frames: ['recent', 'peak'] },
    { wallet: 4, frames: ['recent'] }
  ]);
  assert.deepEqual(historyPlan(fromStudyWallets(m, 'pilot'), m, FRAMES, true), [
    { wallet: 5, frames: ['recent', 'peak'] },
    { wallet: 6, frames: ['recent'] }
  ]);
  // A stage of one window leaves out every wallet without a draw in it: the
  // corpus plan's history-peak stage reads no wallet of the ADA-only kinds
  // but one also in the peak pilot.
  assert.deepEqual(historyPlan(fromStudyWallets(m, 'random'), m, ['peak'], true), [{ wallet: 2, frames: ['peak'] }, { wallet: 3, frames: ['peak'] }]);
  assert.deepEqual(historyPlan(fromStudyWallets(m, 'pilot'), m, ['peak'], true), [{ wallet: 5, frames: ['peak'] }]);
  // Every file a --from-study run writes carries a draw.
  for (const mode of ['random', 'pilot', 'all']) {
    for (const p of historyPlan(fromStudyWallets(m, mode), m, FRAMES, true)) for (const f of p.frames) assert.ok(drawOf(m, p.wallet, f), `${mode}: wallet ${p.wallet} in ${f}`);
  }
});

test('without --from-study every wallet is read in every frame, as before', () => {
  const m = samples();
  assert.deepEqual(historyPlan([1, 2, 4], m, FRAMES, false), [
    { wallet: 1, frames: ['recent', 'peak'] },
    { wallet: 2, frames: ['recent', 'peak'] },
    { wallet: 4, frames: ['recent', 'peak'] }
  ]);
  assert.deepEqual(historyPlan([7, 8], null, ['recent'], false), [{ wallet: 7, frames: ['recent'] }, { wallet: 8, frames: ['recent'] }]);
});

test('on the extraction\'s own draw, a --from-study run reads exactly the wallet and frame pairs its draw holds, with the header fields 0e9fd65 gave', { skip }, async () => {
  const h = await extractionDraw();
  const m = await studySamples(ctxOn(h));
  const kinds = { random: ['random', 'ada_only'], pilot: ['pilot', 'ada_only_pilot'], all: ['random', 'pilot', 'ada_only', 'ada_only_pilot'] };
  for (const [mode, ks] of Object.entries(kinds)) {
    const want = (await h.db.query(`SELECT sa_id, frame FROM study.sample WHERE kind IN (${ks.map((k) => `'${k}'`).join(', ')})`)).rows.map((r) => `${r.sa_id}.${r.frame}`);
    const plan = historyPlan(fromStudyWallets(m, mode), m, FRAMES, true);
    assert.deepEqual(pairs(plan).sort(), [...new Set(want)].sort(), mode);
  }
  const plan = historyPlan(fromStudyWallets(m, 'random'), m, FRAMES, true);
  const framesOf = (sa) => plan.find((p) => p.wallet === sa).frames;
  assert.deepEqual(framesOf(1), ['recent'], 'w1, the recent sample only');
  assert.deepEqual(framesOf(33), ['peak'], 'w33, the peak sample only');
  assert.deepEqual(framesOf(21), ['recent'], 'w21, the ADA-only sample only');
  assert.deepEqual(framesOf(23), ['recent', 'peak'], 'w23, the ADA-only sample and the peak sample');
  assert.deepEqual(historyPlan(fromStudyWallets(m, 'pilot'), m, FRAMES, true).find((p) => p.wallet === 24).frames, ['recent', 'peak'], 'w24, the ADA-only pilot and the peak pilot');
  // A file of a token-holding kind that remains carries the header fields
  // 0e9fd65 gave it, but for the ADA-only membership key of a wallet also in
  // an ADA-only kind (w23's and w24's peak files); the ones left out are
  // exactly those 0e9fd65 wrote with no draw, and an ADA-only wallet's recent
  // file is new (0e9fd65 wrote w23's and w24's with no draw).
  const all = historyPlan(fromStudyWallets(m, 'all'), m, FRAMES, true);
  for (const sa of [...TOKEN_HOLDING, ...Object.keys(ALSO_ADA_ONLY).map(Number)]) {
    const fs = all.find((p) => p.wallet === sa).frames;
    const fields = headerFields(m, sa);
    for (const f of FRAMES) {
      const kind = fs.includes(f) ? JSON.parse(fields[f]).draw.kind : null;
      if (kind === 'ada_only' || kind === 'ada_only_pilot') assert.equal(JSON.parse(AT_0E9FD65[sa][f]).draw, null, `wallet ${sa} in ${f}: an ADA-only file, and 0e9fd65's had no draw`);
      else if (fs.includes(f)) assert.equal(fields[f], withAdaOnlyKey(AT_0E9FD65[sa][f], sa), `wallet ${sa} in ${f}`);
      else assert.equal(JSON.parse(AT_0E9FD65[sa][f]).draw, null, `wallet ${sa} in ${f}: left out, and 0e9fd65's file had no draw`);
    }
  }
});

test('the analysis refuses a window whose stage holds a history file without a draw, the file 0e9fd65 wrote for a wallet drawn in the other frame only', async () => {
  const root = mkdtempSync(join(tmpdir(), 'frames-'));
  try {
    const wallet = (id, draw) => ({ id, ...(draw === null ? { draw: null } : {}), intents: [{}, {}], jobs: fullJobs(() => [built(0, { fee: 170000 }), built(1, { fee: 171000 })]) });
    const w = writeStudy(root, { window: 'peak', wallets: [wallet(7000100), wallet(7000101, null)] });
    await assert.rejects(readStudy(optionsFor(root, w)), (e) => e instanceof AnalysisRefusal && /wallet 1: its history header has no draw/.test(e.message));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--from-study takes only the frames as windows: another window is refused, not left with no file', () => {
  assert.deepEqual(historyFrames({ fromStudy: 'pilot' }), ['recent']);
  assert.deepEqual(historyFrames({ fromStudy: 'random', window: ['recent', 'peak'] }), ['recent', 'peak']);
  assert.throws(() => historyFrames({ fromStudy: 'pilot', window: ['snapshot'] }), /--from-study reads each wallet in the frames whose draw holds it, and snapshot is not a frame/);
  assert.throws(() => historyFrames({ fromStudy: 'all', window: ['recent', 'blocks:1-2'] }), /blocks:1-2 is not a frame/);
  // Wallets given are read in any window.
  assert.deepEqual(historyFrames({ window: ['snapshot', 'blocks:1-2'] }), ['snapshot', 'blocks:1-2']);
});
