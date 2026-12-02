// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The census of H-8 as two groups (pre-registration sections 3 and 7.3,
// "Census"): the recent frame's eligible wallets that hold a token UTxO at the
// snapshot, with every quantity, and those that hold none, the ADA-only
// wallets, with their UTxO count as a distribution; the two are never pooled.
// 0e9fd65 reported the token-holding group beside a pooled group of every
// eligible wallet (`allEligible`) and no ADA-only group; its token-holding
// group is unchanged. The secondary ("for each group: the same distributions
// and shares for its active wallets") is each group again over its wallets
// with at least 5 spend events in the recent window, which 0e9fd65 did not
// report: its census rows did not say which wallets are active.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runCensus, censusSummary } from '../../../src/analysis/descriptive.mjs';

const near = (a, b, eps) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`);

// Twenty rows i = 1..20 (the rows of descriptive.test.mjs): i UTxOs, the
// first 12 hold a token UTxO, so the ADA-only wallets are i = 13..20.
const censusRows = () =>
  Array.from({ length: 20 }, (_, k) => {
    const i = k + 1;
    return { wallet: `c${i}`, utxos: i, tokenUtxos: i <= 12 ? 1 : 0, largestValueBytes: 100 * i, nearCap50: i >= 10, nearCap80: i >= 19, nearCap90: i === 20, lockedAda: BigInt(i <= 12 ? i * 1000000 : 0), excessAda: BigInt(i <= 12 ? 500000 : 0), coin: BigInt(i) * 10000000n };
  });

test('the census reports the token-holding and the ADA-only wallets as two groups, never pooled', () => {
  const c = runCensus(censusRows(), { minWallets: 3 });
  assert.deepEqual(Object.keys(c.populations).sort(), ['adaOnly', 'tokenHolding']);
  const tok = c.populations.tokenHolding;
  const ada = c.populations.adaOnly;
  assert.equal(tok.n, 12);
  assert.equal(ada.n, 8);
  assert.equal(ada.suppressed, false);
  assert.ok(ada.label && tok.label && ada.label !== tok.label);
  // The ADA-only group carries the UTxO count alone: no value bytes, near-cap
  // status, locked or excess ADA, nor ADA-weighted shares.
  assert.deepEqual(Object.keys(ada).sort(), ['label', 'n', 'quantities', 'suppressed']);
  assert.deepEqual(Object.keys(ada.quantities), ['utxos']);
  // UTxO counts 13..20, type-7 quantiles, h = 7 p: p1 13.07, p5 13.35, p10
  // 13.7, p25 14.75, p50 16.5, p75 18.25, p90 19.3, p95 19.65, p99 19.93.
  const want = { p1: 13.07, p5: 13.35, p10: 13.7, p25: 14.75, p50: 16.5, p75: 18.25, p90: 19.3, p95: 19.65, p99: 19.93 };
  for (const [k, v] of Object.entries(want)) near(ada.quantities.utxos.quantiles[k], v, 1e-9);
  // Powers of two: [8,16) holds 13, 14 and 15, [16,32) holds 16..20.
  assert.deepEqual(ada.quantities.utxos.bins, [{ from: 8, to: 16, n: 3 }, { from: 16, to: 32, n: 5 }]);
  // At the minimum of 5 the low bin joins the other.
  assert.deepEqual(runCensus(censusRows(), { minWallets: 5 }).populations.adaOnly.quantities.utxos.bins, [{ from: 8, to: 32, n: 8 }]);
});

test('the census\'s token-holding group is the one 0e9fd65 gave', () => {
  // JSON of runCensus(censusRows()).populations.tokenHolding at 0e9fd65, at the
  // default minimum and at 5.
  const sha = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
  assert.equal(sha(runCensus(censusRows()).populations.tokenHolding), '56ebf4ea37e9978bec408b70fe4f8d263eaa258640cd27fdb1466029fcc644bc');
  assert.equal(sha(runCensus(censusRows(), { minWallets: 5 }).populations.tokenHolding), 'a7d676d2e14e1cc25b09b1e9e3dee29636eae414a37c20cb5f06024cc1084ec7');
});

test('under the minimum the ADA-only group carries its count alone, and a census with none has an empty group', () => {
  // Eight ADA-only wallets at the default minimum of ten.
  assert.deepEqual(runCensus(censusRows()).populations.adaOnly, { label: 'eligible wallets holding no token UTxO', n: 8, suppressed: true });
  assert.deepEqual(runCensus(censusRows().filter((r) => r.tokenUtxos > 0)).populations.adaOnly, { label: 'eligible wallets holding no token UTxO', n: 0, suppressed: true });
  // Every row is in exactly one group.
  const c = runCensus(censusRows());
  assert.equal(c.populations.tokenHolding.n + c.populations.adaOnly.n, 20);
});

test('each group is reported again over its active wallets, and the groups themselves do not change', () => {
  // Even i active: token-holding 2, 4, .., 12 (6 wallets), ADA-only 14, 16,
  // 18, 20 (4 wallets).
  const rows = censusRows().map((r, k) => ({ ...r, active: (k + 1) % 2 === 0 }));
  const c = runCensus(rows, { minWallets: 3 });
  assert.deepEqual(Object.keys(c).sort(), ['active', 'populations']);
  assert.deepEqual(c.populations, runCensus(censusRows(), { minWallets: 3 }).populations);
  assert.deepEqual(Object.keys(c.active).sort(), ['adaOnly', 'tokenHolding']);
  const tok = c.active.tokenHolding;
  const ada = c.active.adaOnly;
  assert.equal(tok.n, 6);
  assert.equal(ada.n, 4);
  // The same quantities as the group's own: the token-holding group's every
  // quantity and share, the ADA-only group's UTxO count.
  assert.deepEqual(tok, { label: 'active eligible wallets holding a token UTxO', ...censusSummary(rows.filter((r) => r.tokenUtxos > 0 && r.active), { minWallets: 3 }) });
  assert.deepEqual(Object.keys(ada).sort(), ['label', 'n', 'quantities', 'suppressed']);
  assert.equal(ada.label, 'active eligible wallets holding no token UTxO');
  // UTxO counts 14, 16, 18, 20: type-7 p50 = 16 + 0.5 * 2.
  near(ada.quantities.utxos.quantiles.p50, 17, 1e-9);
  // At the default minimum of ten both active subsets carry their count alone.
  const d = runCensus(rows);
  assert.deepEqual(d.active.tokenHolding, { label: 'active eligible wallets holding a token UTxO', n: 6, suppressed: true });
  assert.deepEqual(d.active.adaOnly, { label: 'active eligible wallets holding no token UTxO', n: 4, suppressed: true });
});

test('without activity on every row there is no active secondary', () => {
  assert.equal(runCensus(censusRows()).active, null);
  const some = censusRows().map((r, k) => (k < 5 ? { ...r, active: true } : r));
  assert.equal(runCensus(some).active, null);
  assert.equal(runCensus([]).active, null);
});
