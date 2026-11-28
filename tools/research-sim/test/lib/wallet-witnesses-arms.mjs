// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// Every study arm, and one replay of a wallet-witness case
// (test/lib/wallet-witnesses.mjs) by one arm with what its transaction
// carries, for test/unit/history/wallet-witnesses-arms.test.mjs. It imports
// only modules the fix leaves in place, so the same replays run against the
// code before it.

import { LIBRARY_TABLE } from '../../src/arms/plan.mjs';
import { makeMethod } from '../../src/methods/registry.mjs';
import { h12Method } from '../../src/methods/h12.mjs';
import { replay, fixedExtraWitnesses } from '../../src/replay/engine.mjs';
import { fixedResolver } from '../../src/kit/apply.mjs';
import { checkTx } from '../../src/kit/check.mjs';
import { inspectTx } from '../../src/kit/inspect.mjs';
import { SYNTHETIC_PARAMS } from '../../src/kit/params.mjs';
import { encodeOutput } from '../../src/history/output.mjs';
import { addressBytes, parseAddress } from '../../src/history/address.mjs';
import { decodeTx } from '../../src/history/tx.mjs';
import { spendEvent } from '../../src/history/intent.mjs';
import { settingsWith } from '../../src/history/settings.mjs';
import { intentFromHistory } from '../../src/state/intent.mjs';
import { utxoFromOutput, addressTextOf } from '../../src/state/utxo.mjs';
import * as S from './pre-conway-shapes.mjs';
import * as W from './wallet-witnesses.mjs';

// The synthetic parameters with a reference-script price, which the case
// that reads a native script by reference needs.
export const SP = Object.freeze({ ...SYNTHETIC_PARAMS, minFeeRefScriptCostPerByte: [15n, 1n] });

const json = (it) => JSON.parse(JSON.stringify(it, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));

// A case through the history stage, as the replay reads its intent.
export function caseIntent(CSL, c) {
  const built = c.build();
  const { ctx, w } = W.walletContextOf(CSL, settingsWith(), built);
  const ev = spendEvent(ctx, w, S.bundleOf(decodeTx, built));
  return intentFromHistory(json(ev.intent));
}

// The study's arms: every library of the plan's table under its own change
// and under the layout change, then the H-12 rule with absorption on and
// off; 48 in all.
export function studyArms(T) {
  const arms = [];
  for (const r of LIBRARY_TABLE) for (const change of ['default', 'layout']) arms.push({ name: `${r.method} ${change}`, make: () => makeMethod(T, r.method), opts: { changePolicy: change }, variant: 'default' });
  for (const absorb of [true, false]) arms.push({ name: `unfrackit-h12 absorb-${absorb ? 'on' : 'off'}`, make: () => h12Method(T), opts: { changePolicy: 'default', absorb }, variant: absorb ? 'absorb-on' : 'absorb-off' });
  return arms;
}

// A constructed source around one intent: the wallet's change address is
// WALLET_ADDR (K, the stake key STAKE).
function sourceOf(intent, start) {
  const change = addressTextOf(S.WALLET_ADDR);
  const stakeCred = parseAddress(addressBytes(change)).stake;
  return { wallet: 'constructed', window: 'synthetic', network: 'synthetic', stakeCred, changeAddress: change, changeAddressEnd: change, franken: new Set(), start, events: [{ kind: 'intent', txId: 1, intent }], windowStart: 0, windowEnd: 2000, params: SP };
}

// The wallet's UTxOs a replay starts from, from { label, address, coin }.
export const startUtxos = (list) => list.map(({ label, address, coin }) => utxoFromOutput(W.refOfLabel(label).slice(0, 64), 0, encodeOutput({ address, coin, assets: [] }, 'array'), { origin: 'deposit' }));

// One replay of case c's intent `it` by an arm (its method made once by the
// caller) from `start`, with validity checks. Built: { outcome: 'built',
// vkeys, required, ledger, failures, controlsCaught }: the transaction's vkey
// witnesses; the distinct keys the kit's check requires; the distinct keys
// the ledger requires read from the transaction alone, those of its inputs
// and collateral inputs at key addresses and the case's needed key; the
// validity failures; and whether the witnesses control was caught. Not
// built: { outcome, class, detail }.
export async function replayCase(T, arm, method, it, c, start) {
  const r = await replay(T, SP, sourceOf(it, start), { arm: 'observed', variant: arm.variant, repetition: 1, method, opts: { seed: 1, collateralRule: 'ledger', ...arm.opts }, settleEvery: 25, keepTx: true, validity: true });
  const s = r.spends[0];
  if (s.outcome !== 'built') return { outcome: s.outcome, class: s.class, detail: String(s.detail) };
  const v = r.summary.validity;
  const last = s.built.txs[s.built.txs.length - 1];
  const t = inspectTx(last.bytes);
  const fixed = fixedResolver(it.fixed);
  const byRef = new Map(start.map((u) => [u.ref, u]));
  const view = (u) => u && { coin: u.coin, assets: u.assets, addr: parseAddress(addressBytes(u.address)) };
  const resolve = (ref) => view(s.built.before.utxos.get(ref) || byRef.get(ref)) || fixed.get(ref);
  const k = checkTx(last.bytes, { params: SP, resolve, implicit: it.implicit, refScriptBytes: it.fixed ? it.fixed.refScriptBytes : 0, extraWitnesses: fixedExtraWitnesses(it) });
  const ledger = new Set(c.needed ? [c.neededKey] : []);
  for (const x of [...t.inputs, ...t.collateralInputs]) {
    const a = resolve(x.ref);
    if (a && a.addr.paymentKind === 'key') ledger.add(a.addr.payment);
  }
  return { outcome: 'built', vkeys: t.vkeys.length, required: k.facts.required, ledger: ledger.size, failures: v.failures || [], controlsCaught: v.controls.witnesses === v.txs };
}
