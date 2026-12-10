// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The rule-settings sweep's replay (sweep/command.mjs) against the study's
// replay stage of the same shapes, written by the replay command as the
// study runs it (every library, validity checks on): at the default
// combination the sweep's stage holds the rule's records of the study's
// stage byte for byte, and a combination that binds on S2b (the count cap
// 10) does not. Needs RESEARCH_SIM_TREATMENT_DIR.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { treatment, skip, TREATMENT_DIR } from '../lib/treatment.mjs';
import { cmdReplay } from '../../src/replay/commands.mjs';
import { cmdRuleSweep } from '../../src/sweep/command.mjs';
import { DEFAULT_ID } from '../../src/sweep/combinations.mjs';
import { compareStreams } from '../../scripts/compare-records.mjs';

await treatment();

const SHAPES = 'S1,S2b';
const pins = process.env.RESEARCH_SIM_TREATMENT_PINS ? { treatmentPins: process.env.RESEARCH_SIM_TREATMENT_PINS } : {};
const RULE = { wallets: null, maxRepetition: null, methods: ['unfrackit-h12'] };

test('the default combination reproduces the study stage\'s rule records byte for byte; the count cap 10 changes S2b\'s', { skip, timeout: 10 * 60 * 1000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'research-sim-rule-sweep-'));
  const prev = process.env.RESEARCH_SIM_HOME;
  process.env.RESEARCH_SIM_HOME = home;
  try {
    const study = await cmdReplay({ treatment: TREATMENT_DIR, shapes: SHAPES, plan: 'recent', collateralRule: 'ledger', reps: '1', workers: '4', validity: true, runId: 'study/replay-recent', ...pins });
    assert.equal(study.ended, true);
    const sweep = async (combination, runId) => {
      const r = await cmdRuleSweep({ treatment: TREATMENT_DIR, shapes: SHAPES, plan: 'recent', collateralRule: 'ledger', combination, runId, workers: '2', studyStage: study.print.dir, ...pins });
      assert.equal(r.ended, true);
      return r.print.dir;
    };

    const dflt = await sweep(DEFAULT_ID, 'sweep-default/replay-recent');
    const same = await compareStreams(study.print.dir, dflt, RULE);
    assert.equal(same.result, 'equal');
    assert.ok(same.kinds.reference.spend > 10 && same.kinds.reference['wallet-arm'] === 4, JSON.stringify(same.kinds));
    // The study's stage holds every library's records besides the rule's.
    assert.ok(same.linesRead.reference > same.linesKept.reference);

    const capped = await sweep('b10-foff-noff-d2-ron', 'sweep-b10/replay-recent');
    const s2b = await compareStreams(study.print.dir, capped, { ...RULE, wallets: ['S2b'] });
    assert.equal(s2b.result, 'DIFFERENT');
    assert.equal(s2b.seeded.first.key[1], 'S2b');
    assert.equal((await compareStreams(study.print.dir, capped, { ...RULE, wallets: ['S1'] })).result, 'equal');
  } finally {
    if (prev === undefined) delete process.env.RESEARCH_SIM_HOME;
    else process.env.RESEARCH_SIM_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});
