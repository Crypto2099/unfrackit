// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// Every shape an era before Conway allows and Conway's decoder forbids, or
// that the ledger normalizes when it decodes (test/lib/pre-conway-shapes.mjs
// builds one synthetic spend for each, with the db-sync rows of the decoded
// value). For each: the history stage writes the intent, every db-sync
// cross-check and the exact rebuild pass (spendEvent throws otherwise), and
// the intent holds the ledger's value; a replay through the kit is written in
// the form Conway's decoder accepts and passes the kit's check, or the
// intent is refused with its reason; and the kit's check rejects the shape as
// the observed transaction writes it exactly when Conway's decoder does.
// Beside them: the decoder at a nesting of 16,000 arrays; the Conway form of
// an intent from a file written before the history reader dropped empty
// fields; a pool registration's owners as a set; the fidelity check's kept
// comparison with what the ledger's view drops added back; the fixed bytes
// as the replay writes them; a malformed part failing the kit's decode check
// instead of throwing; and a pointer's integers read at any length.
//
// The history tests need cardano-serialization-lib through the treatment
// (RESEARCH_SIM_TREATMENT_DIR and RESEARCH_SIM_TREATMENT_PINS) and are
// skipped without it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '../../lib/pre-conway-shapes.mjs';
import { decode, encArray, encMap, encUint, encInt, encBytes, encText, encTag } from '../../../src/history/cbor.mjs';
import { decodeTx, assembleTx } from '../../../src/history/tx.mjs';
import { storedAddress, conwayAddress, conwayAddressProblem } from '../../../src/history/address.mjs';
import { inspectTx } from '../../../src/kit/inspect.mjs';
import { spendEvent } from '../../../src/history/intent.mjs';
import { loadTreatmentCsl } from '../../../src/history/csl.mjs';
import { settingsWith } from '../../../src/history/settings.mjs';
import { executionFee } from '../../../src/history/params.mjs';
import { encodeOutput, unspentOutput } from '../../../src/history/output.mjs';
import { assembleReplayOnce, conwayForm, replayedIntent, replayRefusal, withoutLeftovers } from '../../../src/kit/replay.mjs';
import { checkTx } from '../../../src/kit/check.mjs';
import { conwayProblems } from '../../../src/kit/conway.mjs';
import { SYNTHETIC_PARAMS as P } from '../../../src/kit/params.mjs';
import { rebuildParts, rebuildSpend } from '../../../src/fidelity/fidelity.mjs';
import { utxoFromCbor } from '../../../src/state/utxo.mjs';
import { intentFromHistory, ZERO_IMPLICIT } from '../../../src/state/intent.mjs';
import { fixedExtraWitnesses } from '../../../src/replay/engine.mjs';
import { treatment } from '../../lib/treatment.mjs';

const DIR = process.env.RESEARCH_SIM_TREATMENT_DIR;
const PINS = process.env.RESEARCH_SIM_TREATMENT_PINS;
const skip = !DIR || !PINS ? 'set RESEARCH_SIM_TREATMENT_DIR and RESEARCH_SIM_TREATMENT_PINS' : false;
const CSL = skip ? null : await loadTreatmentCsl(DIR, readFileSync(PINS, 'utf8'));
const T = skip ? null : await treatment();

const hex = S.hexOf;
const json = (it) => JSON.parse(JSON.stringify(it, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
const ADA = S.ADA;

function historyOf(c) {
  const { ctx, w } = S.contextOf(CSL, settingsWith(), c);
  const ev = spendEvent(ctx, w, S.bundleOf(decodeTx, c));
  return { c, ev, it: ev.kind === 'intent' ? intentFromHistory(json(ev.intent)) : null };
}
const history = (id) => historyOf(S.shape(id).build());

const COLLATERAL = () => utxoFromCbor(unspentOutput(S.TXC, 1, encodeOutput({ address: S.WALLET_ADDR, coin: 5n * ADA, assets: [] }, 'array')).toString('hex'), { origin: 'initial' });
const resolveFrom = (us) => {
  const m = new Map(us.map((u) => [u.ref, u]));
  return (ref) => {
    const u = m.get(ref);
    return u ? { coin: u.coin, assets: u.assets, addr: { paymentKind: 'key', payment: u.cred } } : undefined;
  };
};

// The intent replayed by the kit as the fidelity check rebuilds it: the
// observed wallet inputs and change, the arm's collateral when it runs a
// script, the observed fee. `as` is the intent handed to the kit.
function replayOf(it, as = replayedIntent(it)) {
  const parts = rebuildParts(it);
  const collateral = it.collateral.required ? { utxo: COLLATERAL(), returnAddress: COLLATERAL().address, total: 500000n } : null;
  const a = assembleReplayOnce(T, { intent: Object.freeze({ ...as, requested: as.requested.filter((r) => !r.inflow) }), inputs: parts.inputs, change: parts.change, collateral, fee: it.observed.fee });
  const fixedUs = it.fixed ? [...it.fixed.inputs, ...it.fixed.referenceInputs].map((x) => utxoFromCbor(x.cbor, { origin: 'initial' })) : [];
  const resolve = resolveFrom([...parts.inputs, ...fixedUs, ...(collateral ? [collateral.utxo] : [])]);
  const check = checkTx(a.bytes, { params: P, resolve, implicit: it.implicit, refScriptBytes: it.fixed ? it.fixed.refScriptBytes : 0, extraWitnesses: fixedExtraWitnesses(it), requested: new Set(it.requested.map((_, i) => i)) });
  return { bytes: a.bytes, tx: decodeTx(Buffer.from(a.bytes, 'hex')), check };
}

// The kit's check on the observed transaction as written: whether its decode
// check reports Conway's decoder rejecting it.
function conwayRejectsObserved(c) {
  const all = Object.values(S.RESOLVED).map((r) => r.ref);
  const resolve = (ref) => (all.includes(ref) ? { coin: 10n * ADA, assets: [], addr: { paymentKind: 'key', payment: S.K } } : undefined);
  const r = checkTx(c.tx, { params: P, resolve, implicit: ZERO_IMPLICIT, refScriptBytes: 0, extraWitnesses: new Set(), requested: new Set() });
  return r.failures.some((f) => f.check === 'decode' && /Conway's decoder rejects/.test(f.detail));
}

// What each shape's intent holds, as the ledger decoded it, and how its
// replay writes it.
const LEDGER = {
  1: ({ it }) => assert.equal(it.fixed, null, 'an empty certificate list is no fixed part'),
  2: ({ it }) => assert.deepEqual([it.fixed, it.implicit.withdrawals], [null, 0n]),
  '3a': ({ it }) => assert.deepEqual([it.fixed, it.implicit.mint, it.type === 'T8'], [null, [], false]),
  '3b': ({ it }) => assert.deepEqual([it.fixed, it.implicit.mint], [null, []]),
  '3c': ({ it }) => assert.deepEqual([it.fixed, it.implicit.mint], [null, []]),
  4: ({ it }) => assert.deepEqual([it.fixed, it.collateral.observed], [null, null]),
  '4b': ({ it }) => assert.deepEqual(it.collateral.observed, { inputs: [], return: null, total: 0n }),
  5: ({ it }) => assert.equal(it.fixed, null),
  6: ({ it }) => assert.equal(it.fixed, null),
  '6b': ({ it }) => assert.deepEqual([Object.keys(it.fixed.body), it.fixed.referenceInputs], [['3'], []]),
  7: ({ it }) => assert.equal(it.fixed, null),
  '8a': ({ it }) => assert.deepEqual(it.observed.walletInputs.map((x) => x.ref), [`${S.TXA}#0`]),
  '8b': ({ ev }) => {
    assert.equal(ev.intent.invalid.forfeit, 10n * ADA);
    assert.deepEqual(ev.intent.collateral.observed.inputs.map((x) => x.ref), [`${S.TXA}#0`]);
  },
  '8c': ({ it }) => {
    const r = conwayForm(it);
    assert.equal(decode(Buffer.from(r.fixed.body[14], 'hex')).items.length, 1);
    assert.equal(r.fixed.fixedBytes, it.fixed.fixedBytes - 30, 'one 30-byte key hash less');
  },
  '8d': ({ it }) => {
    assert.deepEqual(it.fixed.referenceInputs.map((x) => x.ref), [`${S.TXR}#0`]);
    // The repeat's 35 bytes are not the fixed parts'.
    const once = (() => {
      const c = S.shape('8d').build();
      const single = { ...c, tx: Buffer.from(hex(c.tx).replace(hex(Buffer.concat([Buffer.from([0x82]), S.input(S.TXR, 0), S.input(S.TXR, 0)])), hex(Buffer.concat([Buffer.from([0x81]), S.input(S.TXR, 0)]))), 'hex') };
      const { ctx, w } = S.contextOf(CSL, settingsWith(), single);
      return spendEvent(ctx, w, S.bundleOf(decodeTx, single)).intent.fixed.fixedBytes;
    })();
    assert.equal(it.fixed.fixedBytes, once);
  },
  '8e': ({ it }) => assert.equal(it.observed.walletWitnesses.length, 1),
  '8f': ({ it }) => {
    const r = conwayForm(it);
    assert.equal(decode(Buffer.from(r.fixed.witnesses[3], 'hex')).items.length, 1);
    assert.equal(r.fixed.fixedBytes, it.fixed.fixedBytes - 42);
  },
  '8g': ({ it }) => assert.equal(conwayForm(it), it, 'Conway collapses a repeated native script itself'),
  '8h': ({ it }) => assert.equal(conwayForm(it), it),
  '8i': ({ it }) => assert.equal(conwayForm(it), it),
  '9a': ({ it }) => {
    assert.deepEqual(it.requested[0].assets, []);
    assert.equal(conwayForm(it).requested[0].cbor, hex(S.arrayOut(S.OTHER_ADDR, encArray([encUint(2n * ADA), encMap([])]))));
  },
  '9b': ({ it }) => assert.equal(conwayForm(it).requested[0].cbor, hex(S.arrayOut(S.OTHER_ADDR, encArray([encUint(2n * ADA), encMap([])])))),
  '9c': ({ it }) => assert.equal(conwayForm(it), it, '[coin, {}] is a Conway value'),
  '9d': ({ it }) => assert.equal(it.collateral.observed.return, hex(S.arrayOut(S.WALLET_ADDR, encArray([encUint(4500000n), encMap([])])))),
  10: ({ it }) => {
    assert.equal(it.implicit.withdrawals, 0n);
    assert.equal(conwayForm(it), it, 'a zero withdrawal is kept');
  },
  'F1-0': ({ it }) => assert.equal(it.observed.walletWitnesses.length, 0),
  'F1-1': ({ it }) => assert.equal(it.fixed, null),
  'F1-2': ({ it }) => assert.equal(it.fixed, null),
  'F1-3': ({ it }) => assert.equal(it.fixed, null),
  'F1-5': ({ it }) => assert.deepEqual([it.fixed, it.collateral.required], [null, false]),
  'F1-6': ({ it }) => assert.equal(it.fixed, null),
  'F2-w': ({ it }) => {
    assert.equal(it.implicit.withdrawals, ADA);
    assert.equal(conwayForm(it).fixed.body[5], hex(encMap([[encBytes(S.REWARD), encUint(ADA)]])));
  },
  'F2-m': ({ it }) => assert.deepEqual([it.fixed, it.implicit.mint, it.implicit.burn], [null, [], []]),
  'F2-o': ({ it }) => {
    assert.deepEqual(it.requested[0].assets, [{ policy: S.POLICY, name: '02', qty: 2n }]);
    assert.equal(conwayForm(it).requested[0].cbor, hex(S.arrayOut(S.OTHER_ADDR, encArray([encUint(2n * ADA), S.multiAsset([[S.POLICY, [['02', 2n]]]])]))));
  },
  'F2-a': ({ it }) => {
    const r = conwayForm(it);
    assert.equal(r.fixed.auxiliaryData, hex(encMap([[encUint(674), encText('last')]])));
    assert.equal(r.fixed.fixedBytes, it.fixed.fixedBytes - 9, 'the label (3 bytes) and the text (6) of the overridden entry');
  },
  'F6-t': ({ it }) => {
    assert.equal(it.requested[0].scriptPayment, false);
    assert.equal(conwayForm(it).requested[0].cbor, hex(S.coinOut(S.OTHER_ADDR, 2n * ADA)));
  },
  'F6-p': ({ it }) => {
    const normalized = Buffer.concat([Buffer.from([0x40]), Buffer.from('77'.repeat(28), 'hex'), Buffer.from([0, 0, 0])]);
    assert.equal(conwayForm(it).requested[0].cbor, hex(S.coinOut(normalized, 2n * ADA)));
  },
  'F6-w': ({ it }) => assert.equal(conwayForm(it).requested[0].cbor, hex(S.coinOut(S.NORMALIZED_POINTER, 2n * ADA)), 'cropped after the pointer, the slot wrapped to 5 and written in one byte'),
  F8: ({ it }) => {
    const r = conwayForm(it);
    assert.equal(r.fixed.body[4], hex(encArray([S.poolRegistration([S.OWNER1])])), 'the owner written once');
    assert.equal(r.fixed.fixedBytes, it.fixed.fixedBytes - 30, 'one 30-byte owner less');
  },
  F7: ({ it }) => {
    assert.equal(it.fixed.redeemers.length, 1);
    assert.deepEqual(it.fixed.redeemers[0].exUnits, [3000n, 5000000n], 'the last redeemer on the wire');
    assert.equal(it.fixed.scriptFee, executionFee({ priceMem: ['577', '10000'], priceStep: ['721', '10000000'] }, 3000n, 5000000n));
  },
  deep: ({ it }) => assert.ok(it.fixed.witnesses[1].length > 30000),
  'deep-md': ({ it }) => {
    assert.ok(it.fixed.auxiliaryData.length > 30000);
    assert.equal(conwayForm(it), it, 'Conway accepts deep metadata');
  }
};

for (const s of S.SHAPES) {
  test(`shape ${s.id}, ${s.name}: the history stage writes the ledger's value and the replay is Conway's`, { skip }, () => {
    const h = history(s.id);
    assert.ok(h.ev, 'the history stage writes the spend');
    if (LEDGER[s.id]) LEDGER[s.id](h);
    if (s.refusal) {
      assert.match(replayRefusal(replayedIntent(h.it)), s.refusal);
      assert.throws(() => replayOf(h.it), s.refusal);
    } else if (h.it && !h.it.invalid) {
      const r = replayOf(h.it);
      assert.deepEqual(conwayProblems(r.tx), [], 'the replay is one Conway decodes');
      assert.ok(r.check.ok, JSON.stringify(r.check.failures));
    }
    assert.equal(conwayRejectsObserved(h.c), s.conway === 'rejects', 'the kit\'s check rejects the shape as written exactly when Conway does');
  });
}

test('the kit\'s check fails a replay that writes a pre-Conway shape, and passes the same replay in Conway\'s form', { skip }, () => {
  for (const id of ['1', '8c', '8f', '9a', 'F2-a', 'F6-p', 'F6-w', 'F8']) {
    // A file written before the history reader dropped empty fields carries
    // shape 1's field as a fixed part.
    const { it } = history(id);
    const old = id === '1' ? Object.freeze({ ...it, fixed: Object.freeze({ inputs: [], referenceInputs: [], body: { 4: '80' }, witnesses: {}, redeemers: [], auxiliaryData: null, scriptFee: 0n, fixedBytes: 2, refScriptBytes: 0 }) }) : it;
    const raw = replayOf(old, withoutLeftovers(old));
    assert.ok(raw.check.failures.some((f) => f.check === 'decode' && /Conway's decoder rejects/.test(f.detail)), id);
    const ok = replayOf(old);
    assert.ok(ok.check.ok, `${id}: ${JSON.stringify(ok.check.failures)}`);
    if (id === '1') assert.equal(conwayForm(old).fixed.fixedBytes, 0, 'the omitted field\'s key and value');
  }
});

test('the decoder reads 16,000 nested arrays at the default stack size, and the deep native script replays', { skip }, () => {
  let n = decode(Buffer.concat([Buffer.alloc(16000, 0x81), Buffer.from([0x00])]));
  let depth = 0;
  while (n.mt === 4) {
    n = n.items[0];
    depth++;
  }
  assert.equal(depth, 16000);
  const { c, it } = history('deep');
  assert.ok(c.tx.length < 16384 && c.tx.length > 16000, `${c.tx.length} bytes`);
  const r = replayOf(it);
  assert.ok(r.check.failures.every((f) => f.check === 'size'), JSON.stringify(r.check.failures));
});

// Review finding 1: a pool registration's owners are a set, in the Conway
// form and when looking for a certificate listed twice.
test('a pool registration that repeats an owner is flagged as written and replayed with the owner once; registrations differing only in owner order are one certificate', { skip }, () => {
  const flagged = (c) => conwayProblems(decodeTx(c.tx));
  assert.ok(flagged(S.shape('F8').build()).includes('body field 4 holds a pool registration that repeats an owner'));
  assert.ok(flagged(S.shape('F3-p').build()).includes('body field 4 repeats a certificate'));
  const { it } = history('F8');
  const raw = replayOf(it, withoutLeftovers(it));
  assert.ok(raw.check.failures.some((f) => f.check === 'decode' && /repeats an owner/.test(f.detail)), 'the observed bytes replayed as they are fail the kit\'s check');
  const ok = replayOf(it);
  assert.deepEqual(conwayProblems(ok.tx), []);
  assert.ok(ok.check.ok, JSON.stringify(ok.check.failures));
  // A registration whose owners repeat is the same certificate as one that
  // lists them once, in any order.
  const twice = S.plainSpend({ extra: { 4: encArray([S.poolRegistration([S.OWNER1, S.OWNER2]), S.poolRegistration([S.OWNER2, S.OWNER1, S.OWNER2])]) } });
  assert.match(replayRefusal(replayedIntent(historyOf(twice).it)), /certificate listed twice/);
  const distinctOwners = S.plainSpend({ extra: { 4: encArray([S.poolRegistration([S.OWNER1]), S.poolRegistration([S.OWNER2])]) } });
  assert.equal(replayRefusal(replayedIntent(historyOf(distinctOwners).it)), null, 'two registrations with different owners are two certificates');
  // The ledger decodes a margin as a reduced fraction with a positive
  // denominator, so margins differing only in how the fraction is written are
  // one certificate, and different fractions are two.
  const margin = (n, d) => encTag(30, encArray([encInt(n), encInt(d)]));
  for (const [what, m] of [['2/200', margin(2n, 200n)], ['-1/-100', margin(-1n, -100n)]]) {
    const same = S.plainSpend({ extra: { 4: encArray([S.poolRegistration([S.OWNER1]), S.poolRegistration([S.OWNER1], m)]) } });
    assert.ok(conwayProblems(decodeTx(same.tx)).includes('body field 4 repeats a certificate'), `1/100 against ${what} flagged`);
    assert.match(replayRefusal(replayedIntent(historyOf(same).it)), /certificate listed twice/, `1/100 against ${what} refused`);
  }
  const otherMargin = S.plainSpend({ extra: { 4: encArray([S.poolRegistration([S.OWNER1]), S.poolRegistration([S.OWNER1], margin(1n, 50n))]) } });
  assert.equal(replayRefusal(replayedIntent(historyOf(otherMargin).it)), null, 'margins 1/100 and 1/50 are two certificates');
});

// Review finding 2: the fidelity check's kept comparison adds back the bytes
// the history reader's ledger view drops, and the main comparison counts them.
test('fidelity: kept adds back what the ledger\'s view drops, the main comparison counts it, and a trait marks it', { skip }, () => {
  const rebuilt = (c) => {
    const { it } = historyOf(c);
    return { it, r: rebuildSpend(T, it) };
  };
  const plain = rebuilt(S.plainSpend());
  const plainRef = rebuilt(S.plainSpend({ extra: { 18: encArray([S.input(S.TXR, 0)]) } }));
  assert.equal(plain.r.traits.ledgerViewDropped, false);
  assert.equal(plain.it.observed.droppedBytes, 0);
  const cases = [
    ['8a', plain, 36, 'a repeated 36-byte body input'],
    ['8d', plainRef, 36, 'a repeated 36-byte reference input'],
    ['8e', plain, 101, 'a repeated 101-byte vkey witness'],
    ['1', plain, 2, 'an empty body field 4, its key and value'],
    ['7', plain, 2, 'an empty witness-set key 4, its key and value']
  ];
  for (const [id, base, dropped, what] of cases) {
    const { it, r } = rebuilt(S.shape(id).build());
    assert.equal(it.observed.droppedBytes, dropped, `${id}: ${what}`);
    assert.equal(r.traits.ledgerViewDropped, true, id);
    assert.equal(r.bytes, base.r.bytes - dropped, `${id}: the main comparison counts the removal`);
    assert.equal(r.kept.bytes, base.r.kept.bytes, `${id}: kept compares like with like`);
  }
  const vk = rebuilt(S.shape('8e').build());
  assert.deepEqual([vk.it.observed.walletWitnesses.length, vk.it.observed.wireWalletWitnesses, vk.r.traits.witnessDifference, plain.r.traits.witnessDifference], [1, 2, -1, 0], 'the kit\'s one witness against the two on the wire');
  // A file written before the history reader recorded them reads as
  // dropping nothing.
  const { ev } = historyOf(S.shape('8a').build());
  const old = json(ev.intent);
  delete old.observed.droppedBytes;
  delete old.observed.wireWalletWitnesses;
  const it = intentFromHistory(old);
  assert.deepEqual([it.observed.droppedBytes, it.observed.wireWalletWitnesses], [0, 1]);
  const r = rebuildSpend(T, it);
  assert.deepEqual([r.kept.bytes, r.traits.ledgerViewDropped], [r.bytes, false]);
  // Nothing dropped, nothing written: the history file carries neither field.
  assert.ok(!('droppedBytes' in json(historyOf(S.plainSpend()).ev.intent).observed));
});

// Review finding 4: the fixed bytes are the bytes the replay writes for the
// fixed parts, reference inputs as a tag-258 set among them.
test('the fixed bytes equal the bytes the replay writes for the fixed parts', { skip }, () => {
  const written = (it) => {
    const as = replayedIntent(it);
    const parts = rebuildParts(it);
    const collateral = it.collateral.required ? { utxo: COLLATERAL(), returnAddress: COLLATERAL().address, total: 500000n } : null;
    const size = (fixed) => inspectTx(assembleReplayOnce(T, { intent: Object.freeze({ ...as, fixed, requested: as.requested.filter((r) => !r.inflow) }), inputs: parts.inputs, change: parts.change, collateral, fee: it.observed.fee }).bytes).size;
    return { fixedBytes: as.fixed.fixedBytes, written: size(as.fixed) - size(null) };
  };
  const ref = S.input(S.TXR, 0);
  for (const [what, field] of [['an untagged set', encArray([ref])], ['a tag-258 set', encTag(258, encArray([ref]))], ['an indefinite list', Buffer.concat([Buffer.from([0x9f]), ref, Buffer.from([0xff])])], ['a list with a two-byte head', Buffer.concat([Buffer.from([0x98, 0x01]), ref])]]) {
    const w = written(historyOf(S.plainSpend({ extra: { 18: field } })).it);
    assert.equal(w.fixedBytes, w.written, `reference inputs as ${what}`);
  }
  for (const s of S.SHAPES) {
    const { it } = history(s.id);
    if (!it || it.invalid || !it.fixed || replayRefusal(replayedIntent(it))) continue;
    const w = written(it);
    assert.equal(w.fixedBytes, w.written, `shape ${s.id}`);
  }
});

// Theoretical item 1: conwayProblems runs inside checkTx's decode step.
test('checkTx fails a malformed certificate list or Plutus script list as a decode failure instead of throwing', () => {
  const all = Object.values(S.RESOLVED).map((r) => r.ref);
  const resolve = (ref) => (all.includes(ref) ? { coin: 10n * ADA, assets: [], addr: { paymentKind: 'key', payment: S.K } } : undefined);
  const base = [[encUint(0), encArray([S.input(S.TXA, 0)])], [encUint(1), encArray([S.coinOut(S.OTHER_ADDR, 2n * ADA), S.coinOut(S.WALLET_ADDR, 10n * ADA - 2n * ADA - S.FEE)])], [encUint(2), encUint(S.FEE)]];
  const vkeys = [encUint(0), encArray([S.vkeyWitness(S.VK)])];
  for (const [what, body, wits] of [
    ['body field 4 an unsigned integer', [...base, [encUint(4), encUint(5)]], [vkeys]],
    ['witness-set key 3 under tag 259', base, [vkeys, [encUint(3), encTag(259, encArray([encBytes(Buffer.alloc(40, 0x4d))]))]]]
  ]) {
    const tx = assembleTx({ body: encMap(body), wits: encMap(wits), aux: null, isValid: true, alonzo: true });
    const r = checkTx(tx, { params: P, resolve, implicit: ZERO_IMPLICIT, refScriptBytes: 0, extraWitnesses: new Set(), requested: new Set() });
    assert.deepEqual([r.ok, r.failures.map((f) => f.check)], [false, ['decode']], what);
  }
});

// Theoretical item 2: a pointer's integers read as the ledger's lenient
// decoder reads them, any length, wrapping at 2^64.
test('a pointer integer of any length wraps at 64 bits and ends where the ledger\'s ends, so the bytes after it are cropped', () => {
  const pay = Buffer.alloc(28, 0x77);
  const ptr = (slot, rest) => Buffer.concat([Buffer.from([0x40]), pay, slot, rest]);
  const overlong = ptr(S.varint((1n << 70n) + 5n), Buffer.from([0x02, 0x03, 0xde, 0xad]));
  assert.equal(overlong.length, 29 + 11 + 2 + 2);
  assert.equal(hex(storedAddress(overlong)), hex(overlong.subarray(0, 42)), 'cropped after the third integer');
  assert.equal(conwayAddressProblem(storedAddress(overlong)), 'a pointer address whose pointer is out of range');
  assert.equal(hex(conwayAddress(overlong)), hex(S.NORMALIZED_POINTER), 'slot 2^70 + 5 wraps to 5');
  // A slot that wraps to a value beyond 32 bits normalizes to 0, 0, 0.
  const beyond = ptr(S.varint((1n << 64n) + (1n << 40n)), Buffer.from([0x02, 0x03, 0xde]));
  assert.equal(hex(conwayAddress(beyond)), hex(ptr(Buffer.from([0x00]), Buffer.from([0x00, 0x00]))));
  // A zero slot written in 12 bytes is still slot 0.
  const padded = ptr(S.varint(0n, 12), Buffer.from([0x02, 0x03]));
  assert.equal(hex(conwayAddress(padded)), hex(ptr(Buffer.from([0x00]), Buffer.from([0x02, 0x03]))));
  // Bytes that end inside the third integer are no pointer.
  const cut = ptr(S.varint(7n), Buffer.from([0x02, 0x83]));
  assert.equal(hex(storedAddress(cut)), hex(cut));
  assert.equal(conwayAddressProblem(cut), 'a pointer address whose pointer does not decode');
});
