// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// Every study arm on the wallet-witness cases that need a wallet key whatever
// their inputs (test/lib/wallet-witnesses.mjs: c, d, w, cert, vote,
// enterprise, refnative and dK), each replayed from a start that holds no
// UTxO at that key (startWithoutNeededKey), so that no arm covers the key by
// its own selection: the 23 libraries under their own change and the layout
// change, and the H-12 rule with absorption on and off. For every arm:
// - a built transaction passes the kit's checks and its witnesses control is
//   caught, and it carries one vkey witness per distinct key the kit's check
//   requires and per distinct key the ledger requires, read from the
//   transaction alone (its inputs' and collateral inputs' keys and the
//   needed key);
// - a failure of class fee-minimum names the observed vkey witnesses among
//   the parts the library did not price: the library either prices the
//   needed key or its adapter names it (kit/replay.mjs
//   neededKeysBeyondInputs);
// - an arm that built the case at 413014e, before the needed wallet keys
//   existed, builds it or fails with that note.
//
// At 413014e every case but dK kept the needed key's witness as a fixed
// part, which the adapters priced or named as an observed vkey witness; in dK
// no arm that did not select from K wrote K's witness, so each built a
// transaction one witness short of what the ledger requires (the ledger
// count above).
//
// The tests need cardano-serialization-lib and the H-12 rule through the
// treatment (RESEARCH_SIM_TREATMENT_DIR and RESEARCH_SIM_TREATMENT_PINS), and
// every baseline's build (as test/unit/core/registry.test.mjs does), and are
// skipped without the treatment.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as W from '../../lib/wallet-witnesses.mjs';
import { caseIntent, studyArms, startUtxos, replayCase } from '../../lib/wallet-witnesses-arms.mjs';
import { loadTreatmentCsl } from '../../../src/history/csl.mjs';
import { stopHelpers } from '../../../src/methods/helper.mjs';
import { treatment } from '../../lib/treatment.mjs';

const DIR = process.env.RESEARCH_SIM_TREATMENT_DIR;
const PINS = process.env.RESEARCH_SIM_TREATMENT_PINS;
const skip = !DIR || !PINS ? 'set RESEARCH_SIM_TREATMENT_DIR and RESEARCH_SIM_TREATMENT_PINS' : false;
const CSL = skip ? null : await loadTreatmentCsl(DIR, readFileSync(PINS, 'utf8'));
const T = skip ? null : await treatment();
after(() => stopHelpers());

// The arms that did not build each case at 413014e from the same start, as
// the same replays ran there; every other arm built it.
const NOT_BUILT_AT_413014E = {
  c: ['lucid-lf default', 'lucid-lf layout', 'adalite-lp default', 'yoroi-lf default', 'yoroi-lf layout'],
  d: ['blaze-wd default', 'lucid-lf default', 'lucid-lf layout', 'typhon-lp default', 'helios-sf default', 'cml-ri default', 'cml-ri layout', 'cometa-lf default', 'lace-rrri default', 'lace-rrri layout', 'adalite-lp default', 'adalite-lp layout', 'yoroi-lf default', 'yoroi-lf layout', 'apollo-macs default', 'scalus-pool default', 'tx3-vd default'],
  w: ['evo-lf default', 'evo-lf layout', 'lucid-lf default', 'lucid-lf layout', 'helios-sf default', 'yoroi-lf default', 'yoroi-lf layout', 'kuber-prune default', 'kuber-prune layout'],
  cert: ['lucid-lf default', 'lucid-lf layout', 'yoroi-lf default', 'yoroi-lf layout', 'tx3-vd default', 'tx3-vd layout'],
  vote: ['evo-lf default', 'blaze-wd default', 'lucid-lf default', 'lucid-lf layout', 'helios-sf default', 'helios-sf layout', 'lace-rrri default', 'adalite-lp default', 'yoroi-lf default', 'yoroi-lf layout', 'apollo-macs default', 'tx3-vd default', 'tx3-vd layout', 'cwallet-rrri default'],
  enterprise: ['csl-lf layout', 'csl-ri layout', 'lucid-lf default', 'lucid-lf layout', 'cml-lf layout', 'adalite-lp default', 'yoroi-lf default', 'yoroi-lf layout'],
  refnative: ['csl-lf default', 'csl-ri default', 'blaze-wd default', 'blaze-wd layout', 'lucid-lf default', 'lucid-lf layout', 'typhon-lp default', 'helios-sf default', 'helios-sf layout', 'cml-lf default', 'cml-lf layout', 'cml-ri default', 'cml-ri layout', 'cometa-lf default', 'lace-rrri default', 'lace-rrri layout', 'adalite-lp default', 'adalite-lp layout', 'yoroi-lf default', 'yoroi-lf layout', 'apollo-macs default', 'scalus-pool default', 'ccl-pw default', 'ccl-pw layout', 'pycardano-lf default', 'tx3-vd default', 'ctl-rrri default', 'ctl-rrri layout', 'cwallet-rrri default'],
  dK: ['lucid-lf default', 'lucid-lf layout', 'typhon-lp default', 'cml-ri default', 'cml-ri layout', 'cometa-lf default', 'lace-rrri default', 'lace-rrri layout', 'adalite-lp default', 'adalite-lp layout', 'yoroi-lf default', 'yoroi-lf layout', 'scalus-pool default', 'scalus-pool layout', 'tx3-vd default', 'tx3-vd layout']
};

// The note that names the vkey witnesses a library did not price (tx3-vd's
// helper names them all as 'vkey witnesses').
const NAMES_VKEYS = /; parts the library did not price: (.*, )?(observed )?vkey witnesses(, |$)/;

test('every arm, from a start with no UTxO at the needed key, writes one witness per required key and prices the key or names it', { skip, timeout: 280000 }, async () => {
  const arms = studyArms(T);
  assert.equal(arms.length, 48);
  const methods = new Map();
  const problems = [];
  const cases = W.CASES.filter((c) => c.needed);
  assert.deepEqual(cases.map((c) => c.id), Object.keys(NOT_BUILT_AT_413014E));
  for (const c of cases) {
    const it = caseIntent(CSL, c);
    assert.deepEqual(it.fixed.neededWalletKeys, [c.neededKey], c.id);
    const start = startUtxos(W.startWithoutNeededKey(c));
    assert.ok(start.every((u) => u.cred !== c.neededKey), c.id);
    for (const arm of arms) {
      if (!methods.has(arm.name)) methods.set(arm.name, arm.make());
      const o = await replayCase(T, arm, methods.get(arm.name), it, c, start);
      const at = `${c.id} ${arm.name}`;
      if (o.outcome === 'built') {
        if (o.failures.length) problems.push(`${at}: validity failures ${JSON.stringify(o.failures)}`);
        if (!o.controlsCaught) problems.push(`${at}: the witnesses control was not caught`);
        if (o.vkeys !== o.required || o.vkeys !== o.ledger) problems.push(`${at}: ${o.vkeys} vkey witnesses, ${o.required} keys the kit requires, ${o.ledger} the ledger requires`);
        continue;
      }
      if (o.class === 'fee-minimum' && !NAMES_VKEYS.test(o.detail)) problems.push(`${at}: fee-minimum without naming the vkey witnesses: ${o.detail}`);
      if (!NOT_BUILT_AT_413014E[c.id].includes(arm.name) && !NAMES_VKEYS.test(o.detail)) problems.push(`${at}: built at 413014e, now ${o.outcome} ${o.class} without naming the vkey witnesses: ${o.detail}`);
    }
  }
  assert.deepEqual(problems, []);
});
