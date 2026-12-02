// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// Which census wallets are active (censusActive in src/history/reports.mjs):
// with the study's wallets, those of the recent frame that are eligible and
// have at least 5 spend events in the recent window, the extraction's flag
// ge5 (tools/research-corpus, sql/frames.sql: n_spends >= spends_min), read
// here from the extraction's frame in PGlite (test/lib/extraction-draw.mjs);
// with wallets given or every wallet, none, and the census rows then say
// nothing about activity. Synthetic ids only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { q } from '../../../src/history/db.mjs';
import { censusActive } from '../../../src/history/reports.mjs';
import { skip, extractionDraw, ctxOn } from '../../lib/extraction-draw.mjs';

test('with the study\'s wallets, the active ones are the recent frame\'s eligible wallets with at least 5 spends', { skip }, async () => {
  const h = await extractionDraw();
  // A recent-frame wallet that is not eligible, with 5 spends.
  await h.db.query(`INSERT INTO study.frame VALUES ('recent', 40, false, false, true, false, 0, decode('ff', 'hex'), decode('ff', 'hex'))`);
  const ctx = ctxOn(h);
  const eligible = (await q(ctx.client, ctx.blocks, 'study_recent_eligible')).map((r) => Number(r.id));
  assert.deepEqual(eligible, [1, 2, 3, 4, 5, 21, 22, 23, 24, 25, 26, 28]);
  // w22 has 4 spends; the peak frame's wallets (31, 33, 35) and w40 are not
  // in the census.
  const active = await censusActive(ctx, { ids: eligible, source: 'study' });
  assert.deepEqual([...active].sort((a, b) => a - b), [1, 2, 3, 4, 5, 21, 23, 24, 25, 26, 28]);
  assert.deepEqual(eligible.filter((id) => !active.has(id)), [22]);
});

test('with wallets given or every wallet, the census does not say which are active', async () => {
  const ctx = { client: { query: () => { throw new Error('no query is expected'); } }, blocks: null };
  assert.equal(await censusActive(ctx, { ids: [1, 2], source: 'given' }), null);
  assert.equal(await censusActive(ctx, { ids: [1, 2], source: 'all' }), null);
});
