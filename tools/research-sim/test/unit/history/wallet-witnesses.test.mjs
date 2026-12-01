// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// A vkey witness by one of the wallet's payment keys is never a fixed part
// (history/intent.mjs). The cases (test/lib/wallet-witnesses.mjs) are spends
// whose observed transaction carries a witness by a wallet payment key K2
// that pays no input it spent: the wallet's collateral at K2 in a Plutus
// spend (a), K2 signing for no ledger reason (b), K2 as a required signer
// (c), K2 signing a native-script minting policy (d), and K2 as a
// withdrawal's account, a certificate's credential, a voter, a non-wallet
// input's key and a referenced native script's key; and dK, the spent
// input's own key K signing a native-script minting policy, replayed from a
// UTxO at K2 alone. For each: the history stage keeps no witness by a wallet
// key among the fixed witnesses, records the case's key among the needed
// wallet keys exactly when the transaction needed it whatever its inputs,
// and the rebuild check passes; a replay writes one vkey witness per
// distinct key the kit's check requires, and one per distinct key of its
// inputs, its collateral and the needed key, so the negative control that
// removes one witness is caught, by kit-built arms, a library's and the H-12
// rule. Then the same invariant over the pre-Conway shapes
// (test/lib/pre-conway-shapes.mjs), with the wallet's payment keys as
// history/history.mjs reads them; the payment keys of a wallet's life, a
// pointer output's among them and a franken-flagged one left out; and the
// history format.
//
// Before the fix, each case's witness by K2 was a fixed witness, every arm
// using K2 wrote a synthetic witness for it as well, and the witnesses
// control gave '' where 'witnesses' was expected: the failure of the
// mainnet live-fire run sim-mlf-2. In case dK no part was fixed: every arm
// that did not select from K wrote no witness for K, and its transaction,
// which the kit passed, was one witness short of what the ledger requires.
//
// test/unit/history/wallet-witnesses-arms.test.mjs replays the cases that
// need a key whatever the inputs by every arm, from a start that holds no
// UTxO at that key.
//
// The tests need cardano-serialization-lib and the H-12 rule through the
// treatment (RESEARCH_SIM_TREATMENT_DIR and RESEARCH_SIM_TREATMENT_PINS) and
// are skipped without it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as S from '../../lib/pre-conway-shapes.mjs';
import * as W from '../../lib/wallet-witnesses.mjs';
import { decodeTx } from '../../../src/history/tx.mjs';
import { spendEvent } from '../../../src/history/intent.mjs';
import { walletPaymentKeys, FORMAT } from '../../../src/history/history.mjs';
import { lifeRow, frankenFlags } from '../../../src/history/wallet.mjs';
import { encUint, encBytes, encArray } from '../../../src/history/cbor.mjs';
import { blake2b224 } from '../../../src/history/blake2b.mjs';
import { encode as bech32encode } from '../../../src/history/bech32.mjs';
import { HISTORY_FORMAT } from '../../../src/state/history.mjs';
import { loadTreatmentCsl } from '../../../src/history/csl.mjs';
import { settingsWith } from '../../../src/history/settings.mjs';
import { encodeOutput } from '../../../src/history/output.mjs';
import { addressBytes, parseAddress } from '../../../src/history/address.mjs';
import { intentFromHistory } from '../../../src/state/intent.mjs';
import { utxoFromOutput, utxoFromCbor, addressTextOf } from '../../../src/state/utxo.mjs';
import { replay, fixedExtraWitnesses } from '../../../src/replay/engine.mjs';
import { makeMethod } from '../../../src/methods/registry.mjs';
import { h12Method, h12Request } from '../../../src/methods/h12.mjs';
import { replayWitnessKeys, fixedWitnessKeys, replayedIntent, replayRefusal, assembleReplayOnce } from '../../../src/kit/replay.mjs';
import { fixedResolver } from '../../../src/kit/apply.mjs';
import { checkTx } from '../../../src/kit/check.mjs';
import { inspectTx } from '../../../src/kit/inspect.mjs';
import { SYNTHETIC_PARAMS } from '../../../src/kit/params.mjs';
import { rebuildParts, rebuildSpend } from '../../../src/fidelity/fidelity.mjs';
import { negativeControls, EXPECTED } from '../../lib/controls.mjs';
import { treatment } from '../../lib/treatment.mjs';

const DIR = process.env.RESEARCH_SIM_TREATMENT_DIR;
const PINS = process.env.RESEARCH_SIM_TREATMENT_PINS;
const skip = !DIR || !PINS ? 'set RESEARCH_SIM_TREATMENT_DIR and RESEARCH_SIM_TREATMENT_PINS' : false;
const CSL = skip ? null : await loadTreatmentCsl(DIR, readFileSync(PINS, 'utf8'));
const T = skip ? null : await treatment();

const ADA = S.ADA;
// The synthetic parameters with a reference-script price, which the case
// that reads a native script by reference needs.
const SP = Object.freeze({ ...SYNTHETIC_PARAMS, minFeeRefScriptCostPerByte: [15n, 1n] });
const json = (it) => JSON.parse(JSON.stringify(it, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));

// A case through the history stage, and its intent as the replay reads it.
function historyOf(c, opts) {
  const built = c.build();
  const { ctx, w } = W.walletContextOf(CSL, settingsWith(), built, opts);
  const ev = spendEvent(ctx, w, S.bundleOf(decodeTx, built));
  return { built, ev, it: ev.kind === 'intent' ? intentFromHistory(json(ev.intent)) : null };
}

// A constructed source around one intent: the wallet's change address is
// WALLET_ADDR (K, the stake key STAKE).
function sourceOf(intent, start) {
  const change = addressTextOf(S.WALLET_ADDR);
  const stakeCred = parseAddress(addressBytes(change)).stake;
  return { wallet: 'constructed', window: 'synthetic', network: 'synthetic', stakeCred, changeAddress: change, changeAddressEnd: change, franken: new Set(), start, events: [{ kind: 'intent', txId: 1, intent }], windowStart: 0, windowEnd: 2000, params: SP };
}
const utxoAt = ({ label, address, coin }) => utxoFromOutput(W.refOfLabel(label).slice(0, 64), 0, encodeOutput({ address, coin, assets: [] }, 'array'), { origin: 'deposit' });

// The arms: two the kit assembles (the test method and cardano-js-sdk's
// selection), CSL's own build and its selection under the layout change,
// and the H-12 rule under both absorption settings. `builds`: the arm must
// build every case (CSL's layout arm may fail one for its change minimum,
// which the witnesses do not decide).
const ARMS = [
  { name: 'test-largest-first', method: () => makeMethod(T, 'test-largest-first'), opts: { changePolicy: 'default' }, variant: 'default', builds: true },
  { name: 'cjs-rrri', method: () => makeMethod(T, 'cjs-rrri'), opts: { changePolicy: 'default' }, variant: 'default', builds: true },
  { name: 'csl-lf', method: () => makeMethod(T, 'csl-lf'), opts: { changePolicy: 'default' }, variant: 'default', builds: true },
  { name: 'csl-lf layout', method: () => makeMethod(T, 'csl-lf'), opts: { changePolicy: 'layout' }, variant: 'default', builds: false },
  { name: 'unfrackit-h12 absorb-on', method: () => h12Method(T), opts: { changePolicy: 'default', absorb: true }, variant: 'absorb-on', builds: true },
  { name: 'unfrackit-h12 absorb-off', method: () => h12Method(T), opts: { changePolicy: 'default', absorb: false }, variant: 'absorb-off', builds: true }
];

async function replayBy(arm, source) {
  return replay(T, SP, source, { arm: 'observed', variant: arm.variant, repetition: 1, method: arm.method(), opts: { seed: 1, collateralRule: 'ledger', ...arm.opts }, settleEvery: 25, keepTx: true, validity: true });
}

// The built spend's last transaction: its vkey witnesses and the distinct
// keys the kit's check requires, by the check itself, every UTxO resolved
// from the replay's start state (which still holds the collateral set
// aside) or the intent's fixed parts.
function witnessCounts(it, s, start) {
  const last = s.built.txs[s.built.txs.length - 1];
  const fixed = fixedResolver(it.fixed);
  const byRef = new Map(start.map((u) => [u.ref, u]));
  const view = (u) => u && { coin: u.coin, assets: u.assets, addr: parseAddress(addressBytes(u.address)) };
  const resolve = (ref) => view(s.built.before.utxos.get(ref) || byRef.get(ref)) || fixed.get(ref);
  const r = checkTx(last.bytes, { params: SP, resolve, implicit: it.implicit, refScriptBytes: it.fixed ? it.fixed.refScriptBytes : 0, extraWitnesses: fixedExtraWitnesses(it) });
  return { vkeys: r.facts.vkeys, required: r.facts.required };
}

test('the history stage keeps no wallet key\'s witness as a fixed part and records the wallet keys every arm needs', { skip }, () => {
  for (const c of W.CASES) {
    const { ev, it } = historyOf(c);
    assert.equal(ev.kind, 'intent', c.id);
    const fixedKeys = fixedWitnessKeys(it.fixed);
    assert.ok(!fixedKeys.has(S.K) && !fixedKeys.has(W.K2), `${c.id}: a wallet key's witness is fixed`);
    assert.deepEqual(it.observed.walletWitnesses.map((x) => x.keyHash).sort(), [...W.witnessedKeys(c)].sort(), `${c.id}: every wallet witness is the wallet's`);
    assert.deepEqual((it.fixed && it.fixed.neededWalletKeys) || [], c.needed ? [c.neededKey] : [], `${c.id}: needed wallet keys`);
    // Every arm writes the key's witness exactly when it is needed whatever
    // the inputs: with its only input at the wallet's other key and no
    // collateral, the replay's keys hold it only then.
    const key = c.neededKey || W.K2;
    const other = key === S.K ? W.K2 : S.K;
    const keys = replayWitnessKeys(it.fixed, { inputs: [{ cred: other }] });
    assert.equal(keys.has(key), c.needed, `${c.id}: replay keys`);
    assert.equal(fixedExtraWitnesses(it).has(key), c.needed, `${c.id}: the check's required keys`);
    const req = h12Request(it, { collateral: it.collateral.required ? { cbor: 'unused' } : null });
    assert.equal(!!req.fixed && req.fixed.signers.includes(key), c.needed, `${c.id}: the H-12 rule's signers`);
  }
});

test('a key the history stage cannot tie to the wallet keeps its witness fixed', { skip }, () => {
  // The wallet's payment keys without K2: K2's witness stays fixed, and the
  // split is the one before the fix.
  for (const c of W.CASES.filter((x) => W.witnessedKeys(x).includes(W.K2))) {
    const { it } = historyOf(c, { paymentKeys: [S.K] });
    assert.ok(fixedWitnessKeys(it.fixed).has(W.K2), c.id);
    assert.equal((it.fixed.neededWalletKeys || []).length, 0, c.id);
    assert.deepEqual(it.observed.walletWitnesses.map((x) => x.keyHash), [S.K], c.id);
  }
});

test('the fixed bytes drop the wallet witnesses no arm writes and keep the ones every arm writes', { skip }, () => {
  for (const c of W.CASES) {
    const now = historyOf(c).it;
    const before = historyOf(c, { paymentKeys: [S.K] }).it;
    // A witness of 101 bytes: [vkey (34), signature (66)] under a one-byte
    // array head. A spend whose only fixed part was that witness has none.
    assert.equal(now.fixed ? now.fixed.fixedBytes : 0, before.fixed.fixedBytes - (c.needed ? 0 : 101), c.id);
  }
});

// The reproduction of sim-mlf-2's failure, and the invariant after the fix.
// Each replay uses K2, through its inputs, its collateral or the fixed input
// at K2's enterprise address; in dK the needed key is K, at which the replay
// holds nothing.
for (const c of W.CASES) {
  test(`case ${c.id}, ${c.name}: every arm writes one witness per key the kit and the ledger require, and the witnesses control is caught`, { skip, timeout: 120000 }, async () => {
    const { it } = historyOf(c);
    const start = W.replayStart(c).map(utxoAt);
    for (const arm of ARMS) {
      const r = await replayBy(arm, sourceOf(it, start));
      const s = r.spends[0];
      if (!arm.builds && s.outcome === 'failed' && s.class === 'change-minimum') continue;
      assert.equal(s.outcome, 'built', `${arm.name}: ${s.outcome} ${s.class} ${s.detail}`);
      const v = r.summary.validity;
      assert.deepEqual(v.failures || [], [], `${arm.name}: ${JSON.stringify(v.failures)}`);
      assert.equal(v.controls.witnesses, v.txs, arm.name);
      const last = s.built.txs[s.built.txs.length - 1];
      const t = inspectTx(last.bytes);
      // An input or the collateral of the transaction is at K2: the arm's
      // own, or the fixed input at K2's enterprise address.
      const byRef = new Map(start.map((u) => [u.ref, u.cred]));
      const fixedKeys = fixedResolver(it.fixed);
      const keyAt = (ref) => byRef.get(ref) || (fixedKeys.get(ref) && fixedKeys.get(ref).addr.paymentKind === 'key' ? fixedKeys.get(ref).addr.payment : undefined);
      const used = new Set([...t.inputs, ...t.collateralInputs].map((x) => keyAt(x.ref)));
      assert.ok(used.has(W.K2), `${arm.name}: the replay does not use K2`);
      const n = witnessCounts(it, s, start);
      assert.equal(n.vkeys, n.required, `${arm.name}: ${n.vkeys} vkey witnesses, ${n.required} keys required`);
      // The ledger's count, read without the kit's required set: one witness
      // per distinct key of the transaction's inputs and collateral, and the
      // case's key when the transaction needs it whatever its inputs.
      used.delete(undefined);
      if (c.needed) used.add(c.neededKey);
      assert.equal(t.vkeys.length, used.size, `${arm.name}: ${t.vkeys.length} vkey witnesses for ${used.size} keys the ledger requires`);
    }
  });
}

// The invariant over the pre-Conway shapes, replayed from the observed
// wallet inputs (with a 5-ADA UTxO at K to set aside for a script spend).
// The wallet's payment keys are history/history.mjs's over the rows at the
// wallet's stake credential, which in these shapes are K alone.
test('over the pre-Conway shapes, every arm writes one vkey witness per required key', { skip, timeout: 300000 }, async () => {
  let built = 0;
  for (const sh of S.SHAPES) {
    // CSL's decoder, which the validity checks run, traps on the deeply
    // nested script and metadata; a WebAssembly trap is not this test's.
    if (sh.id === 'deep' || sh.id === 'deep-md') continue;
    const c = sh.build();
    const base = S.contextOf(CSL, settingsWith(), c);
    const paymentKeys = walletPaymentKeys([...base.ctx.resolved.values()].filter((r) => r.stakeAddressId === base.w.saId), base.w.franken);
    assert.deepEqual([...paymentKeys], [S.K], sh.id);
    const { ctx, w } = W.walletContextOf(CSL, settingsWith(), c, { paymentKeys });
    let ev;
    try {
      ev = spendEvent(ctx, w, S.bundleOf(decodeTx, c));
    } catch {
      continue;
    }
    if (!ev || ev.kind !== 'intent' || ev.intent.invalid) continue;
    const it = intentFromHistory(json(ev.intent));
    if (replayRefusal(replayedIntent(it))) continue;
    const start = [...it.observed.walletInputs.map((x) => utxoFromCbor(x.cbor, { origin: 'deposit' })), ...(it.collateral.required ? [utxoAt({ label: 'collateral at K', address: S.WALLET_ADDR, coin: 5n * ADA })] : [])];
    for (const arm of ARMS) {
      const r = await replayBy(arm, sourceOf(it, start));
      const s = r.spends[0];
      if (s.outcome !== 'built') continue;
      built++;
      const v = r.summary.validity;
      assert.deepEqual(v.failures || [], [], `shape ${sh.id} ${arm.name}: ${JSON.stringify(v.failures)}`);
      const n = witnessCounts(it, s, start);
      assert.equal(n.vkeys, n.required, `shape ${sh.id} ${arm.name}`);
    }
  }
  assert.ok(built >= 100, `${built} built`);
});

test('the fidelity check\'s kept comparison writes back the wallet witnesses the replay leaves out', { skip }, () => {
  for (const c of W.CASES) {
    if (c.script) continue;
    const { it } = historyOf(c);
    const r = rebuildSpend(T, it);
    const before = rebuildSpend(T, historyOf(c, { paymentKeys: [S.K] }).it);
    // The kept comparison is the one before the split: the witness the
    // replay leaves out is added back. The main one is a witness smaller
    // when no arm needs it.
    assert.equal(r.kept.bytes, before.kept.bytes, c.id);
    assert.equal(r.bytes, before.bytes - (c.needed ? 0 : 101), c.id);
    assert.equal(r.traits.witnessDifference, c.needed ? 0 : -1, c.id);
  }
});

test('the negative controls on a kit replay of each case', { skip }, () => {
  // The fidelity rebuild of the observed wallet inputs (at K) with the
  // case's needed key: one witness per required key.
  for (const c of W.CASES) {
    if (c.script) continue;
    const { it } = historyOf(c);
    const parts = rebuildParts(it);
    const a = assembleReplayOnce(T, { intent: Object.freeze({ ...replayedIntent(it), requested: replayedIntent(it).requested.filter((x) => !x.inflow) }), inputs: parts.inputs, change: parts.change, collateral: null, fee: it.observed.fee });
    const fixedUs = it.fixed ? [...it.fixed.inputs, ...it.fixed.referenceInputs].map((x) => utxoFromCbor(x.cbor, { origin: 'initial' })) : [];
    const state = { utxos: new Map([...parts.inputs, ...fixedUs].map((u) => [u.ref, u])) };
    const ctrl = negativeControls(state, SP, a.bytes, { implicit: it.implicit, refScriptBytes: it.fixed ? it.fixed.refScriptBytes : 0, extraWitnesses: fixedExtraWitnesses(it) });
    assert.equal(ctrl.witnesses, EXPECTED.witnesses, c.id);
    assert.equal(inspectTx(a.bytes).vkeys.length, new Set([S.K, ...(c.needed ? [c.neededKey] : [])]).size, c.id);
  }
});

// walletHistory's payment keys (history/history.mjs walletPaymentKeys) over
// a wallet's life as wallet.mjs lifeRow reads db-sync's rows: an output at
// the base address of K; one at a pointer address of a key KP, which db-sync
// ties to the stake credential and which K's output is co-spent with; one at
// a key KF under the wallet's stake credential and never co-spent with
// another, which frankenFlags flags; a script output; and a Byron output
// with no payment credential. Then a spend at K whose transaction carries the
// witnesses of K, KP (signing a native-script minting policy) and KF (a
// required signer): KP's witness is the wallet's and KP a needed key, KF's a
// fixed witness of another party.
test('the payment keys of a wallet\'s life: a pointer output\'s among them, a franken-flagged one left out, and the split they make', { skip }, () => {
  const hexOf = (b) => Buffer.from(b).toString('hex');
  const VKP = Buffer.alloc(32, 0x43);
  const KP = hexOf(blake2b224(VKP));
  const VKF = Buffer.alloc(32, 0x44);
  const KF = hexOf(blake2b224(VKF));
  const text = (a) => bech32encode('addr_test', a);
  // A pointer address (header type 4, key payment): KP, then the pointer's
  // slot 128, transaction index 2 and certificate index 3.
  const POINTER = Buffer.concat([Buffer.from([0x40]), Buffer.from(KP, 'hex'), Buffer.from([0x81, 0x00, 0x02, 0x03])]);
  const dbRow = (o) => ({ data_hash: null, inline_datum_id: null, reference_script_id: null, consumed_tx: null, stake_address_id: 1, script_pay: false, ...o });
  const life = [
    dbRow({ tx_out_id: 1, created_tx: 5, tx_hash: 'a1'.repeat(32), index: 0, value: '10000000', address: text(S.WALLET_ADDR), payment_cred: S.K, consumed_tx: 10 }),
    dbRow({ tx_out_id: 2, created_tx: 6, tx_hash: 'a2'.repeat(32), index: 0, value: '3000000', address: text(POINTER), payment_cred: KP, consumed_tx: 10 }),
    dbRow({ tx_out_id: 3, created_tx: 7, tx_hash: 'a3'.repeat(32), index: 0, value: '4000000', address: text(S.base(KF, W.STAKE)), payment_cred: KF }),
    dbRow({ tx_out_id: 4, created_tx: 8, tx_hash: 'a4'.repeat(32), index: 0, value: '2000000', address: text(Buffer.concat([Buffer.from([0x10]), Buffer.alloc(28, 0x99), W.STAKE])), payment_cred: '99'.repeat(28), script_pay: true }),
    dbRow({ tx_out_id: 5, created_tx: 9, tx_hash: 'a5'.repeat(32), index: 0, value: '1000000', address: 'Ae2tdPwUPEZ', payment_cred: null })
  ].map((r) => lifeRow(r, []));
  const { flagged } = frankenFlags(life, 100);
  assert.deepEqual([...flagged], [KF]);
  const paymentKeys = walletPaymentKeys(life, flagged);
  assert.deepEqual([...paymentKeys].sort(), [S.K, KP].sort());

  const native = encArray([encUint(0), encBytes(Buffer.from(KP, 'hex'))]);
  const policy = hexOf(blake2b224(Buffer.concat([Buffer.from([0x00]), native])));
  const minted = S.multiAsset([[policy, [['01', 1n]]]]);
  const mintRow = [{ policy, name: '01', qty: 1n }];
  const built = {
    ...S.plainSpend({ extra: { 9: minted, 14: encArray([encBytes(Buffer.from(KF, 'hex'))]) }, wits: [[1, encArray([native])]], vkeys: [S.vkeyWitness(S.VK), S.vkeyWitness(VKP, 9), S.vkeyWitness(VKF, 10)], changeValue: encArray([encUint(10n * ADA - 2n * ADA - S.FEE), minted]), changeAssets: mintRow }),
    mints: mintRow
  };
  const split = (keys) => {
    const { ctx, w } = S.contextOf(CSL, settingsWith(), built);
    const ev = spendEvent(ctx, { ...w, franken: flagged, ...(keys ? { paymentKeys: keys } : {}) }, S.bundleOf(decodeTx, built));
    assert.equal(ev.kind, 'intent');
    return intentFromHistory(json(ev.intent));
  };
  const it = split(paymentKeys);
  assert.deepEqual([...fixedWitnessKeys(it.fixed)], [KF], 'only the franken-flagged key\'s witness is fixed');
  assert.deepEqual(it.fixed.neededWalletKeys, [KP]);
  assert.deepEqual(it.observed.walletWitnesses.map((x) => x.keyHash).sort(), [S.K, KP].sort());
  assert.deepEqual([...replayWitnessKeys(it.fixed, { inputs: [{ cred: S.K }] })].sort(), [S.K, KP].sort());
  // With the spent input's key alone, the pointer output's key is another
  // party's, its witness fixed and no key needed.
  const old = split(null);
  assert.deepEqual([...fixedWitnessKeys(old.fixed)].sort(), [KP, KF].sort());
  assert.equal(old.fixed.neededWalletKeys, undefined);
});

test('the history stage writes the format the replay reads: history 5', () => {
  assert.equal(FORMAT, HISTORY_FORMAT);
  assert.equal(FORMAT, 'unfrackit-research-sim history 5');
});
