// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The sweep's settings check refuses a key the planner's defaults lack: the
// treatment's mergeSettings would ignore it and run the defaults unseen.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSettings, checkCombination, GRID_A } from '../../../src/sweep/combinations.mjs';

test('a key the planner\'s defaults lack is refused, at the top level and in the reserve', () => {
  assert.throws(() => checkSettings({ bundelSize: 10 }), /unknown key bundelSize/);
  assert.throws(() => checkSettings({ reserve: { collateral: 10 } }), /unknown key reserve\.collateral/);
  assert.throws(() => checkCombination({ id: 'typo', settings: { dustADA: 5 }, absorb: [true] }), /unknown key dustADA/);
  // Every combination of the grid passes the same check.
  for (const c of GRID_A) assert.equal(checkCombination(c), c);
});
