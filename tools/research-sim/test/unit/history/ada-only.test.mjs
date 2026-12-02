// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The ADA-only sample and the ADA-only pilot in the history stage, read from
// study tables the extraction tool's own draw writes: its draw, split and
// sample_wallets steps run in PGlite on the synthetic frame of its own
// ADA-only test (tools/research-corpus, test/unit/ada-only.test.mjs), and this
// tool's queries (sql/history.sql) read the result. The extraction writes the
// ADA-only kinds `ada_only` (confirmation) and `ada_only_pilot` (exploration)
// beside `random` and `pilot`, in the recent frame only. The history stage
// reads them: each kind's draw fields for the wallet and frame, its own
// run-level record, the header's membership, and the wallets of the pilot
// pass (`--from-study pilot`: both pilots) and of the sample pass
// (`--from-study random`: both samples). A token-holding wallet's header
// fields are those 0e9fd65 gave. Synthetic ids only.
//
// The extraction's draw and what 0e9fd65 gave on it are in
// test/lib/extraction-draw.mjs; without the extraction tool the tests that
// need it are skipped.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { studySamples, samplesFromRows, sampleMembership, drawOf, drawRunLevel, fromStudyWallets } from '../../../src/history/commands.mjs';
import { skip, blocks, extractionDraw, ctxOn, headerFields, TOKEN_HOLDING, ALSO_ADA_ONLY, withAdaOnlyKey, AT_0E9FD65, RUN_AT_0E9FD65 } from '../../lib/extraction-draw.mjs';

test('the sample pass reads both samples and the pilot pass both pilots, the ADA-only kinds among them', { skip }, async () => {
  const m = await studySamples(ctxOn(await extractionDraw()));
  assert.deepEqual(fromStudyWallets(m, 'random'), [1, 2, 3, 21, 23, 28, 33]);
  assert.deepEqual(fromStudyWallets(m, 'pilot'), [4, 5, 24, 25, 34]);
  assert.deepEqual(fromStudyWallets(m, 'all'), [1, 2, 3, 4, 5, 21, 23, 24, 25, 28, 33, 34]);
  // Every wallet of the sample pass is a confirmation wallet, of the pilot pass an exploration wallet.
  for (const sa of fromStudyWallets(m, 'random')) assert.equal(m.get(sa).split, 'confirmation', `wallet ${sa}`);
  for (const sa of fromStudyWallets(m, 'pilot')) assert.equal(m.get(sa).split, 'exploration', `wallet ${sa}`);
});

test('an ADA-only wallet\'s draw fields carry its kind in the recent frame, and the peak frame its peak kind', { skip }, async () => {
  const m = await studySamples(ctxOn(await extractionDraw()));
  const d21 = drawOf(m, 21, 'recent');
  assert.equal(d21.kind, 'ada_only');
  assert.equal(d21.sizeGroup, 'B1');
  assert.equal(d21.historyCap, 1000);
  assert.equal(drawOf(m, 21, 'peak'), null, 'w21 is in no peak kind');
  assert.equal(drawOf(m, 23, 'recent').kind, 'ada_only');
  assert.equal(drawOf(m, 23, 'peak').kind, 'random');
  assert.equal(drawOf(m, 24, 'recent').kind, 'ada_only_pilot');
  assert.equal(drawOf(m, 24, 'peak').kind, 'pilot');
  assert.equal(drawOf(m, 25, 'recent').kind, 'ada_only_pilot');
  assert.equal(drawOf(m, 22, 'recent'), null, 'w22 is in no kind');
});

test('the run-level record holds each kind under its own key, the ADA-only kinds with their stopping points', { skip }, async () => {
  const m = await studySamples(ctxOn(await extractionDraw()));
  const r = m.drawRunLevel.recent;
  const g = (taken, drawn, quota = null) => ({ quota, nDrawn: drawn, nTaken: taken });
  assert.equal(r.sampleN, 3);
  assert.deepEqual(r.groups, { B0: g(3, 3), B1: g(0, 0, 1), B2: g(0, 0, 1), B3: g(0, 0, 1) });
  assert.equal(r.pilot.sampleN, 2);
  assert.deepEqual(r.pilot.groups, { B0: g(2, 2), B1: g(0, 0, 1), B2: g(0, 0, 1), B3: g(0, 0, 1) });
  assert.deepEqual(r.adaOnly, { quotaScale: r.quotaScale, sampleN: 2, historyCap: 1000, stoppingPoint: 5, groups: { B0: g(0, 0), B1: g(2, 2), B2: g(0, 0), B3: g(0, 0) } });
  assert.deepEqual(r.adaOnlyPilot, { quotaScale: r.quotaScale, sampleN: 2, historyCap: 1000, stoppingPoint: 10, groups: { B0: g(2, 2), B1: g(0, 0), B2: g(0, 0), B3: g(0, 0) } });
  assert.equal(m.drawRunLevel.peak.adaOnly, undefined);
  assert.equal(m.drawRunLevel.peak.adaOnlyPilot, undefined);
  assert.equal('stoppingPoint' in r, false, 'the sample\'s own fields are unchanged');
  assert.equal('stoppingPoint' in r.pilot, false);
});

test('the run-level record follows each row\'s kind, not the order the rows come in', { skip }, async () => {
  const h = await extractionDraw();
  const groups = (await h.db.query(blocks.get('study_draw_groups').statements[0])).rows;
  const summary = (await h.db.query(blocks.get('study_draw_summary').statements[0])).rows;
  const want = drawRunLevel(groups, summary);
  assert.deepEqual(drawRunLevel([...groups].reverse(), [...summary].reverse()), want);
  const kindLast = (rows) => [...rows].sort((a, b) => (a.kind === 'random') - (b.kind === 'random')).reverse();
  assert.deepEqual(drawRunLevel(kindLast(groups), kindLast(summary)), want);
  assert.throws(() => drawRunLevel(groups, [...summary, { frame: 'recent', kind: 'stratum', quota_scale: '1', sample_n: '1', history_cap: '1000' }]), /kind "stratum"/);
});

test('the header\'s membership names the ADA-only kinds of an ADA-only wallet only', { skip }, async () => {
  const m = await studySamples(ctxOn(await extractionDraw()));
  assert.deepEqual(sampleMembership(m, 21), { recentRandom: false, peakRandom: false, recentStratum: false, recentPilot: false, peakPilot: false, recentAdaOnly: true });
  assert.deepEqual(sampleMembership(m, 23), { recentRandom: false, peakRandom: true, recentStratum: false, recentPilot: false, peakPilot: false, recentAdaOnly: true });
  assert.deepEqual(sampleMembership(m, 24), { recentRandom: false, peakRandom: false, recentStratum: false, recentPilot: false, peakPilot: true, recentAdaOnlyPilot: true });
  assert.deepEqual(sampleMembership(m, 25), { recentRandom: false, peakRandom: false, recentStratum: false, recentPilot: false, peakPilot: false, recentAdaOnlyPilot: true });
});

test('a token-holding wallet\'s header fields are those 0e9fd65 gave, with the ADA-only rows and without them, but for the ADA-only membership of a wallet also in an ADA-only kind', { skip }, async () => {
  const withAda = await studySamples(ctxOn(await extractionDraw()));
  const without = await studySamples(ctxOn(await extractionDraw({ drop: true })));
  for (const sa of TOKEN_HOLDING) {
    assert.deepEqual(headerFields(withAda, sa), AT_0E9FD65[sa], `wallet ${sa} against 0e9fd65`);
    assert.deepEqual(headerFields(without, sa), AT_0E9FD65[sa], `wallet ${sa} against 0e9fd65, the ADA-only rows dropped`);
  }
  // w23 and w24: their peak files, of a token-holding kind, differ from
  // 0e9fd65's in exactly one thing, the membership key of their ADA-only kind
  // in the header's sample. Without the ADA-only rows they are 0e9fd65's.
  for (const sa of Object.keys(ALSO_ADA_ONLY).map(Number)) {
    const peak = headerFields(withAda, sa).peak;
    assert.notEqual(peak, AT_0E9FD65[sa].peak, `wallet ${sa}`);
    assert.equal(peak, withAdaOnlyKey(AT_0E9FD65[sa].peak, sa), `wallet ${sa}: 0e9fd65's peak fields with ${ALSO_ADA_ONLY[sa]} added`);
    const { sample: s0, ...rest0 } = JSON.parse(AT_0E9FD65[sa].peak);
    const { sample: s1, ...rest1 } = JSON.parse(peak);
    assert.deepEqual(rest1, rest0, `wallet ${sa}: split and draw unchanged`);
    assert.deepEqual(Object.keys(s1).filter((k) => !(k in s0)), [ALSO_ADA_ONLY[sa]], `wallet ${sa}: one key added to the sample`);
    assert.deepEqual(headerFields(without, sa), AT_0E9FD65[sa], `wallet ${sa} against 0e9fd65, the ADA-only rows dropped`);
  }
  // The run-level record's sample and pilot fields too, byte for byte as
  // history-run.json writes them.
  assert.equal(JSON.stringify(without.drawRunLevel), RUN_AT_0E9FD65);
  const strip = (r) => Object.fromEntries(Object.entries(r).map(([frame, { adaOnly, adaOnlyPilot, ...rest }]) => [frame, rest]));
  assert.equal(JSON.stringify(strip(withAda.drawRunLevel)), RUN_AT_0E9FD65);
});

test('rows of an unknown kind are refused rather than read as the sample', () => {
  assert.throws(() => samplesFromRows([{ sa_id: '1', random: false, split: 'confirmation', excluded: false }], [{ sa_id: '1', frame: 'recent', kind: 'stratum', size_group: 'B0', n_window_tx: '1', capped: false, history_hi: '1' }]), /kind "stratum"/);
});
