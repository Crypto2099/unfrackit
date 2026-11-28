// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The replay engine: one wallet's intent stream over one window, in one arm,
// by one method under one change policy, collateral rule and repetition.
//
// The arm's state starts from the window's start state, the wallet as it was
// (arms/arms.mjs; the planner's plan fees are recorded as 0). Its change
// address, for every method and plan, is the one the source names at each
// event (replay/source.mjs): the change-address rule over the outputs the
// wallet has received on the chain up to that point, the same in every arm.
// A wallet for which the rule names no address where the replay needs one is
// refused (state/state.mjs changeAddressGap); before its first such address a
// state holds no spendable UTxO, so a plan there proposes nothing and is not
// run. The events then apply in chain order:
//   deposit              the UTxOs are added, in every arm, when they occurred
//   held-consumed        the held UTxOs leave the state; one the state does
//                        not hold (its creating intent was not built in the
//                        arm) is counted as missing
//   intent               built by the method, checked by the ledger kit and
//                        applied (below); a held output its transactions
//                        create enters the state under its observed
//                        reference (state/state.mjs heldOutputRefs), which
//                        later events and intents name, and one that matches
//                        no requested output is counted as unmatched
//   self-reorganization  counted, its reshuffle of the wallet's inputs not
//                        replayed; held UTxOs it consumed leave the state,
//                        and its reward withdrawals, when it carries any, are
//                        deposited in every arm as one UTxO of the withdrawn
//                        ADA at the change address in effect at it; its fee
//                        is charged to no arm
//   mark                 every 30 days of block time: counted
// Every arm replays the same intents in the same order, each with its builder
// leftovers left out and in the form Conway's decoder accepts (kit/replay.mjs
// replayedIntent): no method, feasibility test or check sees the observed
// transaction's network id, an auxiliary data holding no metadata and no
// script, or a shape an era before Conway allowed and Conway's decoder
// rejects (an empty field, a repeated set element or map key, a zero
// quantity, an address with bytes after its parts). An intent:
//   - phase-2-invalid: its only effect is the forfeit. The arm provides
//     collateral under its rule (the smallest eligible UTxO that can carry the
//     forfeit, ties by txid#index), loses the observed total collateral, and
//     its return output, at the change address, comes back to the wallet. No
//     eligible UTxO makes it infeasible for collateral (below).
//   - infeasible by balance (replay/feasible.mjs): recorded apart, not a
//     selector failure; the state is left as it was.
//   - a script spend sets its collateral aside before any method selects
//     (setAside): the UTxO the arm's rule chooses leaves the pool the method
//     selects from and is the collateral of every transaction the method
//     assembles. A script spend with no UTxO to set aside, or whose payment
//     the balance cannot make without it, is infeasible for collateral
//     (outcome 'infeasible-collateral', reason 'none-eligible' or 'payment'):
//     recorded apart from build failures and from infeasibility by balance,
//     never a selector failure; the state is left as it was. A method whose
//     library chooses its own collateral (the Evolution SDK's,
//     methods/contract.mjs choosesOwnCollateral) has nothing set aside: it
//     selects from the whole pool, and its transaction's collateral is the
//     library's, recorded as library-chosen. Its spend is infeasible for
//     collateral ('none-eligible') when the rule would set no UTxO aside, as
//     for every method, since no method could build it; the 'payment' reason
//     does not apply to it.
//   - otherwise the method builds it from the pool. A method's exception or a
//     failed kit check is a build failure with its class (class collateral: a
//     transaction whose collateral fails the kit's check, charged to the
//     method, whether the engine or its library chose the collateral);
//     'not-replayable' (an intent the method cannot express) is counted
//     apart. A failed kit check on a transaction carrying parts its adapter
//     wrote after the library priced it names those parts in its detail.
//     Every method's built transaction has its redeemers compared with the
//     intent's (kit/replay.mjs missingRedeemers): one that lacks a redeemer
//     the intent carries fails, since the ledger rejects it, and its detail
//     names "redeemers" with those parts, whatever the failure's class; when
//     the kit's checks otherwise pass, the failure is class 'other' (check
//     'redeemers'). A failure leaves the state as it was, and the replay
//     continues. An error the machine can cause (kit/machine.mjs), in a
//     method or in the planner, is never a failure or a refusal on its first
//     appearance: it fails the job, which runs again in a fresh worker
//     (replay/pool.mjs), and is recorded only if it happens there too.
//     A method's run error (methods/contract.mjs RunError: the bridge's
//     helper process exiting or answering out of turn, methods/helper.mjs) is
//     never an outcome: it fails the job.
// At the first spend of each parallel burst, a separate pass builds the
// burst's intents in order from the state at its start without spending any
// output created earlier in the burst (burst feasibility), while the
// ordinary sequential replay continues for fees. At every script
// interaction the collateral available under every rule is recorded: at a
// spend, whether the rule would set a UTxO aside and the payment can be
// made without it (spendCollateralAvailability), so that a spend infeasible
// for collateral counts as having none; at a forfeit, whether any UTxO is
// eligible.
// Randomness: the job's one generator (setting rng 'mulberry32'), made from
// the job's seed when the job starts and handed to every build the job makes
// as opts.random, in the order the engine makes them, the burst pass included
// (jobOptions). A job is one (wallet, window, arm, variant, method, change
// policy, collateral rule, seed), so arms compared with each other start from
// the same stream, and the generator lives in the thread that runs the job, so
// a worker's earlier jobs leave it untouched.
//
// The engine runs the kit's checks and applies each transaction; a method
// never sees the verdict before it returns. CSL objects the treatment leaves
// to finalization are released by settling the heap (kit/heap.mjs) after each
// every `settleEvery` spends.

import { makeState, spendable, addUtxos, removeHeld, withChangeAddress, changeAddressGap, heldOutputRefs, heldInputsFromState } from '../state/state.mjs';
import { utxoFromOutput } from '../state/utxo.mjs';
import { checkAndApply } from '../kit/apply.mjs';
import { newValidity, summarize, mergeValidity } from '../kit/validity.mjs';
import { inspectTx } from '../kit/inspect.mjs';
import { CLASSES } from '../kit/check.mjs';
import { walletControlledFee, minFee } from '../kit/fee.mjs';
import { outputMinimum } from '../kit/check.mjs';
import { changeOutputBytes, fixedInputValues, carriesCollateral, replayedIntent, missingRedeemers, requiredSigners, neededWalletKeys } from '../kit/replay.mjs';
import { checkResult, checkOptions, choosesOwnCollateral, NOT_REPLAYABLE, RunError } from '../methods/contract.mjs';
import { planOnly, StopPoint } from '../treatment/run.mjs';
import { checkArm } from '../arms/arms.mjs';
import { replaySuffices } from './feasible.mjs';
import { eligibleCollateral, collateralAvailability, checkRule, totalCollateralFor, COLLATERAL_RULES } from './collateral.mjs';
import { spendMeasures, stateMeasures, requestedIndexes, chainView } from './measure.mjs';
import { conformingShare } from './conform.mjs';
import { blake2b224 } from '../history/blake2b.mjs';
import { decode, raw } from '../history/cbor.mjs';
import { settle } from '../kit/heap.mjs';
import { makeRng } from '../shapes/rng.mjs';
import { passMachineErrors } from '../kit/machine.mjs';
import { warmedOnce } from './warmup.mjs';

const sum = (xs) => xs.reduce((a, b) => a + b, 0n);

// The outcome of a script spend that has no collateral to set aside, or
// cannot be paid without it.
export const INFEASIBLE_COLLATERAL = 'infeasible-collateral';

// The UTxO a script spend sets aside as its collateral under `rule` (setting
// collateralChoice 'smallest'), or null: the smallest UTxO eligible under the
// rule (replay/collateral.mjs), the spend's fixed inputs excluded, ties by
// txid#index, that can carry the total collateral of the largest fee the
// spend can have (one transaction of maxTxSize, with the intent's script fee)
// with a return output at its minimum, so that it serves every fee a
// transaction within the size limit reaches.
export function collateralToSetAside(params, state, intent, rule) {
  const fixedRefs = new Set(intent.fixed ? intent.fixed.inputs.map((x) => x.ref) : []);
  const eligible = eligibleCollateral(state, params, rule, { exclude: fixedRefs, observedFee: intent.observed ? intent.observed.fee : null });
  const scriptFee = intent.fixed ? intent.fixed.scriptFee || 0n : 0n;
  const total = totalCollateralFor(params, minFee(params, params.maxTxSize, scriptFee));
  return eligible.find((u) => carriesCollateral(params, u, state.changeAddress, total, { exactZero: false })) || null;
}

// The set-aside, applied before any method selects: for a script spend, the
// collateral under the arm's rule leaves the pool the method selects from, as
// a wallet keeps a dedicated collateral UTxO, and the method assembles every
// transaction with it (opts.collateral). Returns { ok: true, pool, collateral }
// (the state itself and null for a spend that runs no script), or { ok: false,
// reason }: 'none-eligible', no UTxO to set aside, or 'payment', the balance
// does not suffice without it (replay/feasible.mjs).
export function setAside(T, params, state, intent, rule) {
  if (!intent.collateral.required) return { ok: true, pool: state, collateral: null };
  const u = collateralToSetAside(params, state, intent, rule);
  if (!u) return { ok: false, reason: 'none-eligible' };
  if (!replaySuffices(T, state, params, intent, { aside: u.ref }).suffices) return { ok: false, reason: 'payment' };
  return { ok: true, pool: removeSpent(state, [u.ref]), collateral: u };
}

// A spend's collateral for `method`: the set-aside, or for a method whose
// library chooses its own collateral, the whole pool with no UTxO set aside
// ({ ok: true, pool, collateral: null, library: true }), or 'none-eligible'
// when the rule would set no UTxO aside.
function collateralFor(T, params, state, intent, rule, method) {
  if (!intent.collateral.required || !choosesOwnCollateral(method)) return setAside(T, params, state, intent, rule);
  if (!collateralToSetAside(params, state, intent, rule)) return { ok: false, reason: 'none-eligible' };
  return { ok: true, pool: state, collateral: null, library: true };
}

// Whether collateral is available under each rule at a script spend: the
// rule would set a UTxO aside and the payment can be made without it, as
// setAside decides. When the balance does not suffice even with it
// (`suffices` false, infeasible by balance), a UTxO to set aside is enough. null under the ledger-minimum rule when the intent has no observed
// fee.
export function spendCollateralAvailability(T, params, state, intent, suffices) {
  const observedFee = intent.observed ? intent.observed.fee : null;
  const out = {};
  const without = new Map();
  for (const rule of COLLATERAL_RULES) {
    if (rule === 'ledger-minimum' && observedFee === null) {
      out[rule] = null;
      continue;
    }
    const u = collateralToSetAside(params, state, intent, rule);
    if (!u) out[rule] = false;
    else if (!suffices) out[rule] = true;
    else {
      if (!without.has(u.ref)) without.set(u.ref, replaySuffices(T, state, params, intent, { aside: u.ref }).suffices);
      out[rule] = without.get(u.ref);
    }
  }
  return out;
}

// The keys (hex) the kit requires a witness for beside the keys it reads from
// the transaction (its inputs' and collateral inputs' key payment
// credentials and its required signers, kit/check.mjs), as a Set: the keys
// of the intent's fixed vkey witnesses that neither a fixed input's key nor
// one of the intent's required signers accounts for (stake keys, voters,
// native scripts' keys), and the intent's needed wallet keys (kit/replay.mjs
// neededWalletKeys), whose witnesses every arm writes. With the keys read
// from the transaction, each distinct key is needed once, so a key a library
// also writes as a required signer (a stake key, for one) is needed once.
export function fixedExtraWitnesses(intent) {
  const f = intent.fixed;
  const extra = new Set(neededWalletKeys(f));
  if (!f || f.witnesses[0] === undefined) return extra;
  const b = Buffer.from(f.witnesses[0], 'hex');
  const n = decode(b);
  const arr = n.mt === 6 ? n.item : n;
  const inputKeys = new Set(fixedInputValues(intent).filter((x) => x.addr.paymentKind === 'key' && !x.walletKey).map((x) => x.addr.payment));
  const signers = new Set(requiredSigners(f));
  for (const w of arr.items) {
    const h = blake2b224(Buffer.from(raw(b, w.items[0])).subarray(2)).toString('hex');
    if (!inputKeys.has(h) && !signers.has(h)) extra.add(h);
  }
  return extra;
}

// An event as the replay takes it: an intent's in Conway's form and with its
// builder leftovers left out (kit/replay.mjs replayedIntent), any other
// unchanged.
const REPLAYED = new WeakMap();
function replayedEvent(e) {
  if (e.kind !== 'intent') return e;
  if (!REPLAYED.has(e)) {
    const intent = replayedIntent(e.intent);
    REPLAYED.set(e, intent === e.intent ? e : { ...e, intent });
  }
  return REPLAYED.get(e);
}

// The options every build of a job receives: the job's options with its one
// random source, a mulberry32 generator seeded with opts.seed. A caller's own
// opts.random is refused, so that the engine is a replay's only source of
// draws.
export function jobOptions(opts) {
  if (opts.random !== undefined) throw new Error('replay: opts.random is the engine\'s own, made from opts.seed; a caller cannot give one');
  if (!Number.isSafeInteger(opts.seed)) throw new Error(`replay: the seed must be an integer, not ${opts.seed}`);
  const rng = makeRng(opts.seed);
  return { ...opts, random: () => rng.next() };
}

// source: { wallet, window, network, stakeCred, changeAddress,
// changeAddressEnd, franken, start [UTxO], events (each with the
// changeAddress in effect at it), windowStart (block time) }.
// job: { key, arm, variant, repetition, method, opts, settleEvery };
// opts.seed is the repetition; validity (true) adds the validity checks of
// kit/validity.mjs on every transaction the kit passes, and the summary's
// validity field. Three optional fields serve a worker under a time limit
// (pre-registration, "Run logistics after the cost probes"): onSpend(rec,
// checks, times), told each spend record as it is made, with the validity
// summary of the checks made for that spend (null with validity off or when
// none was built) and the times kept beside the record's own (null, or
// { warmUpMs } with the first spend that has a time after a warm-up build,
// replay/warmup.mjs, which also reaches onBuild like a build); onBuild(on), told when a method's build starts (true) and ends
// (false); stopAt, a time on performance.now() at or after which the replay
// stops before its next intent: it returns what it has, with `stopped` set to
// { spends, last } (the spend records made and the last one's intent and t, or
// null), no summary, and `validity` the summary of the kept spends' checks. A build already running
// at stopAt is not interrupted: only killing the process ends it.
export async function replay(T, params, source, job) {
  const t0 = performance.now();
  const { arm, variant, repetition, method } = job;
  checkOptions(job.opts);
  checkRule(job.opts.collateralRule);
  const opts = jobOptions(job.opts);
  const out = { spends: [], bursts: [], summary: null };
  // A spend's record: kept, and handed to job.onSpend as it is made, so that a
  // caller can write it before the job ends.
  // checks: the validity summary of the checks made for this spend, or null.
  // A warm-up the process made before a build (replay/warmup.mjs) has its
  // time beside the first spend record that carries a time of its own, as a
  // third argument to onSpend ({ warmUpMs }), never in a record.
  const warm = { ms: null };
  const spend = (rec, checks = null) => {
    out.spends.push(rec);
    let times = null;
    if (warm.ms !== null && typeof rec.ms === 'number') {
      times = { warmUpMs: warm.ms };
      warm.ms = null;
    }
    if (job.onSpend) job.onSpend(rec, checks, times);
  };
  const gap = changeAddressGap(source);
  if (gap) {
    out.refused = gap;
    return out;
  }
  checkArm(arm, variant, repetition);
  let state = makeState({ network: source.network, stakeCred: source.stakeCred, changeAddress: source.changeAddress ?? null, utxos: source.start, at: { slot: null, time: source.windowStart }, franken: source.franken });
  const counts = { intents: 0, built: 0, failed: 0, infeasible: 0, infeasibleCollateral: 0, notReplayable: 0, forfeits: 0, selfReorganizations: 0, selfReorganizationsWithValue: 0, withdrawalDeposits: 0, deposits: 0, heldConsumed: 0, heldMissing: 0, heldUnmatched: 0, marks: 0, changeAddressMoves: 0, byClass: {} };
  // The change address the source names at a point of the replay.
  const follow = (address) => {
    if (address === undefined || address === state.changeAddress) return;
    if (state.changeAddress !== null) counts.changeAddressMoves++;
    state = withChangeAddress(state, address);
  };
  const fees = { spends: 0n, walletControlled: 0n, plans: 0n, forfeits: 0n };
  let withdrawn = 0n;
  const trajectory = [];
  let lastTime = source.windowStart;
  const advance = (time) => {
    if (time === null || time === undefined) return;
    if (time > lastTime) lastTime = time;
  };
  const rel = (time) => (time === null || time === undefined ? null : time - source.windowStart);

  // The validity mode (job.validity): one accumulator for the replay.
  const validity = job.validity ? newValidity(T.CSL) : null;
  // The checks of the spends alone, which a stopped job reports (the burst
  // passes' are in `validity` only, and no burst record is written for a
  // stopped job).
  const spendValidity = validity ? newValidity(T.CSL) : null;
  const start = stateMeasures(state, params);
  trajectory.push(start.largestValueBytes);
  // The five state measures a record carries after it, under the same names
  // for a forfeit and a built spend.
  const after = (st) => ({ utxosAfter: st.utxos, largestValueBytesAfter: st.largestValueBytes, lockedAdaAfter: st.lockedAda, lockedAdaPerTokenAfter: st.lockedAdaPerToken, tokensAfter: st.tokens });

  // The events with every intent as the replay takes it.
  const events = source.events.map(replayedEvent);

  // The intents of each parallel burst, in order, for its separate pass.
  const bursts = new Map();
  for (const e of events) if (e.kind === 'intent' && e.intent.burst && e.intent.burst.parallel) {
    if (!bursts.has(e.intent.burst.id)) bursts.set(e.intent.burst.id, []);
    bursts.get(e.intent.burst.id).push(e);
  }
  const passed = new Set();
  let ordinal = 0;
  let sinceSettle = 0;

  for (const e of events) {
    follow(e.changeAddress);
    if (e.kind === 'deposit') {
      advance(e.time && e.time.blockTime);
      state = addUtxos(state, e.utxos);
      counts.deposits++;
      continue;
    }
    if (e.kind === 'held-consumed') {
      advance(e.time && e.time.blockTime);
      const present = e.refs.filter((r) => state.utxos.has(r));
      counts.heldMissing += e.refs.length - present.length;
      state = removeHeld(state, present);
      counts.heldConsumed += present.length;
      continue;
    }
    if (e.kind === 'self-reorganization') {
      advance(e.time && e.time.blockTime);
      counts.selfReorganizations++;
      if (e.valueChange && (e.valueChange.coin !== 0n || e.valueChange.assets.length)) counts.selfReorganizationsWithValue++;
      const present = (e.heldConsumed || []).filter((r) => state.utxos.has(r));
      if (present.length) state = removeHeld(state, present);
      if (e.withdrawal) {
        state = addUtxos(state, [withdrawalDeposit(state, e)]);
        counts.withdrawalDeposits++;
        withdrawn += e.withdrawal;
      }
      continue;
    }
    if (e.kind === 'mark') {
      advance(e.blockTime);
      counts.marks++;
      continue;
    }
    if (job.stopAt !== undefined && performance.now() >= job.stopAt) {
      const l = out.spends[out.spends.length - 1];
      out.stopped = { spends: out.spends.length, last: l ? { intent: l.intent, t: l.t } : null };
      out.validity = spendValidity ? summarize(spendValidity) : null;
      return out;
    }
    // An intent, its held fixed inputs as the arm holds them.
    const intent = heldInputsFromState(state, e.intent);
    advance(intent.time.blockTime);
    const n = ordinal++;
    counts.intents++;
    // spendableUtxos: the wallet UTxOs in the state before the spend that a planner or selector may consume (not held ones).
    const rec = { intent: n, type: intent.type, t: rel(intent.time.blockTime), spendableUtxos: spendable(state).length, burst: intent.burst ? { id: intent.burst.id, parallel: intent.burst.parallel, index: intent.burst.index } : null };

    if (intent.burst && intent.burst.parallel && !passed.has(intent.burst.id)) {
      passed.add(intent.burst.id);
      out.bursts.push({ id: intent.burst.id, t: rel(intent.time.blockTime), ...(await burstPass(T, params, state, bursts.get(intent.burst.id), method, opts, validity ? { acc: validity, at: `burst ${intent.burst.id}` } : null, job.onBuild, warm)) });
    }

    if (intent.invalid) {
      if (intent.collateral.required) rec.collateralAvailable = collateralAvailability(state, params, { observedFee: intent.observed ? intent.observed.fee : null });
      const f = forfeit(params, state, intent, opts.collateralRule);
      if (!f.ok) {
        counts.infeasibleCollateral++;
        spend({ ...rec, outcome: INFEASIBLE_COLLATERAL, reason: 'none-eligible', detail: f.detail });
      } else {
        state = f.state;
        counts.forfeits++;
        fees.forfeits += f.forfeit;
        const st = stateMeasures(state, params);
        trajectory.push(st.largestValueBytes);
        spend({ ...rec, outcome: 'forfeit', forfeit: f.forfeit, collateralUsed: { coin: f.coin, returned: f.returned }, ...after(st) });
        continue;
      }
      trajectory.push(stateMeasures(state, params).largestValueBytes);
      continue;
    }

    const feas = replaySuffices(T, state, params, intent);
    if (intent.collateral.required) rec.collateralAvailable = spendCollateralAvailability(T, params, state, intent, feas.suffices);
    if (!feas.suffices) {
      counts.infeasible++;
      spend({ ...rec, outcome: 'infeasible', reason: !feas.assets ? 'assets' : !feas.coin ? 'coin' : 'one-transaction' });
      continue;
    }

    const aside = collateralFor(T, params, state, intent, opts.collateralRule, method);
    if (!aside.ok) {
      counts.infeasibleCollateral++;
      spend({ ...rec, outcome: INFEASIBLE_COLLATERAL, reason: aside.reason });
      continue;
    }

    // This spend's checks in an accumulator of their own, then added to the
    // run's and to the spends'.
    const sv = validity ? newValidity(T.CSL) : null;
    const r = await buildOne(T, params, state, intent, method, opts, aside, sv ? { acc: sv, at: `spend ${n}` } : null, job.onBuild, warm);
    if (sv) {
      mergeValidity(validity, sv);
      mergeValidity(spendValidity, sv);
    }
    const checks = sv ? summarize(sv) : null;
    if (!r.ok) {
      if (r.class === NOT_REPLAYABLE) counts.notReplayable++;
      else {
        counts.failed++;
        counts.byClass[r.class] = (counts.byClass[r.class] || 0) + 1;
      }
      spend({ ...rec, outcome: r.class === NOT_REPLAYABLE ? 'not-replayable' : 'failed', class: r.class, detail: r.detail, ms: r.ms }, checks);
    } else {
      const before = state;
      state = r.state;
      counts.built++;
      counts.heldUnmatched += r.heldUnmatched;
      const fee = sum(r.txs.map((t) => t.fee));
      const last = r.txs[r.txs.length - 1];
      const wcf = walletControlledFee(params, last.fee, { scriptFee: intent.fixed ? intent.fixed.scriptFee : 0n, fixedBytes: intent.fixed ? intent.fixed.fixedBytes : 0 });
      fees.spends += fee;
      fees.walletControlled += wcf;
      // A chain is one spend: its consumed UTxOs and its change, not the last transaction's alone.
      const view = r.txs.length > 1 ? chainView(before, state, r.txs, r.txs.map((t) => (t === last ? r.inspected : inspectTx(t.bytes))), r.requested) : null;
      const m = view ? spendMeasures(before, intent, r.inspected, view.walletInputs, params, r.requested, view.change) : spendMeasures(before, intent, r.inspected, last.walletInputs, params, r.requested);
      const st = stateMeasures(state, params);
      trajectory.push(st.largestValueBytes);
      spend({
        ...rec,
        outcome: 'built',
        txs: r.txs.length,
        fee,
        walletFee: wcf,
        size: r.size,
        ...m,
        collateralUsed: r.inspected.collateralInputs.length ? { inputs: r.inspected.collateralInputs.length, total: r.inspected.totalCollateral, returned: !!r.inspected.collateralReturn, chosen: aside.library ? 'library' : 'set-aside' } : null,
        ms: r.ms,
        ...after(st),
        // Tests only: the transactions and the state they were built from.
        ...(job.keepTx ? { built: { txs: r.txs, before } } : {})
      }, checks);
    }
    if (job.settleEvery && ++sinceSettle >= job.settleEvery) {
      sinceSettle = 0;
      await settle();
    }
  }
  advance(source.windowEnd ?? lastTime);
  follow(source.changeAddressEnd);

  const end = stateMeasures(state, params);
  // Conformity of the end state to the treatment's layout. The share
  // (replay/conform.mjs) is the token UTxOs that break none of the
  // treatment's output rules at the planner's default settings, with and
  // without the coin rule; it does not depend on the planner accepting the
  // state. Beside it, whether the planner would propose a plan for the state.
  const share = conformingShare(T, state, params, {});
  // A state with no change address yet holds no spendable UTxO: no plan.
  let conformity;
  if (state.changeAddress === null) conformity = { proposes: false, txs: 0, fee: 0n, noChangeAddress: true, ...share };
  else {
    try {
      const p = planOnly(T, state, params, {});
      conformity = { proposes: p.txs.length > 0, txs: p.txs.length, fee: sum(p.txs.map((t) => BigInt(t.fee))), ...share };
    } catch (e) {
      passMachineErrors(e);
      conformity = { refused: e.message, ...share };
    }
  }
  const attempted = counts.built + counts.failed;
  out.summary = {
    counts,
    fees,
    withdrawn,
    failuresPer100: attempted ? (100 * counts.failed) / attempted : null,
    bursts: { parallel: out.bursts.length, feasible: out.bursts.filter((b) => b.feasible).length },
    triggers: 0,
    start: { t: 0, ...start },
    end,
    // The end state is the state after the wallet's 1,000th window
    // transaction, not the window's end (pre-registration section 5.4).
    capped: !!source.capped,
    trajectory,
    conformity,
    policies: null,
    ...(validity ? { validity: summarize(validity) } : {}),
    ms: performance.now() - t0
  };
  return out;
}

// The parts of the intent the method's transaction carries unpriced or lacks,
// by name, for a failure's detail: the parts its library's adapter wrote
// after the library priced the transaction (the result's library.unpriced),
// then "redeemers" when it lacks one the intent carries; empty when there are
// none. Names only, so the record guard passes them.
const unpricedText = (r, dropped) => {
  const names = [...(r.library && r.library.unpriced ? r.library.unpriced : []), ...(dropped ? ['redeemers'] : [])];
  return names.length ? `; parts the library did not price: ${names.join(', ')}` : '';
};

// One intent by the method from the pool the set-aside leaves (setAside, or
// the whole pool for a library that chooses its own collateral), checked by
// the kit against the whole state and applied.
async function buildOne(T, params, state, intent, method, opts, aside, validity = null, onBuild = null, warm = null) {
  // The method's first build in this process is preceded by one throwaway
  // build (replay/warmup.mjs), outside the timed span below.
  const w = await warmedOnce(method, params, opts, { time: intent.time, onBuild });
  if (w && warm) warm.ms = w.ms;
  const t0 = performance.now();
  let r;
  if (onBuild) onBuild(true);
  try {
    r = checkResult(method, await method.build(aside.pool, intent, params, aside.collateral ? { ...opts, collateral: aside.collateral } : opts));
  } catch (e) {
    if (e instanceof StopPoint || e instanceof RunError) throw e;
    passMachineErrors(e);
    r = { ok: false, class: CLASSES.other, detail: String(e && (e.message || e)) };
  } finally {
    if (onBuild) onBuild(false);
  }
  const ms = performance.now() - t0;
  if (!r.ok) return { ok: false, class: r.class, detail: r.detail, ms };
  const last = r.txs[r.txs.length - 1];
  const inspected = inspectTx(last.bytes);
  // The collateral of a script spend is the UTxO set aside, and no other,
  // unless the method's library chooses its own (aside.library), which the
  // kit's check alone judges. It is the collateral of the transaction that
  // runs the scripts, the last; a chain's earlier transactions (the H-12
  // rule's consolidation, the planner's) run none and carry no collateral.
  if (aside.collateral) {
    for (const t of r.txs) {
      const c = t === last ? inspected.collateralInputs : inspectTx(t.bytes).collateralInputs;
      if (t === last ? c.length !== 1 || c[0].ref !== aside.collateral.ref : c.length !== 0) return { ok: false, class: CLASSES.other, detail: `${method.name}: a transaction's collateral is not the UTxO set aside`, ms };
    }
  }
  // The intent's redeemers the transaction lacks (the intent's parts belong
  // to the last transaction).
  const dropped = missingRedeemers(intent, inspected.tx);
  const requested = requestedIndexes(intent, inspected);
  const fixedIns = fixedInputValues(intent);
  const heldInputs = fixedIns.filter((x) => x.held && state.utxos.has(x.ref)).map((x) => x.ref);
  const names = heldOutputRefs(intent);
  const applied = checkAndApply(state, params, r.txs, {
    implicit: intent.implicit,
    fixed: intent.fixed,
    extraWitnesses: fixedExtraWitnesses(intent),
    requested,
    heldInputs,
    heldRef: names.ref,
    validity
  });
  if (!applied.ok) return { ok: false, class: applied.failure.cls, detail: `kit: ${applied.failure.check}: ${applied.failure.detail}${unpricedText(r, dropped)}`, ms };
  if (dropped) return { ok: false, class: CLASSES.other, detail: `kit: redeemers: the transaction lacks ${dropped} of the intent's ${intent.fixed.redeemers.length} redeemers${unpricedText(r, dropped)}`, ms };
  return { ok: true, txs: r.txs, state: applied.state, inspected, requested, size: applied.checks[applied.checks.length - 1].facts.size, heldUnmatched: names.unmatched, ms };
}

// A parallel burst's separate pass: every intent built in order from the
// state at the burst's start, each later one without the outputs of the
// earlier ones (their wallet inputs are gone, their outputs never arrive),
// each at the change address the source names at it.
async function burstPass(T, params, start, events, method, opts, validity = null, onBuild = null, warm = null) {
  let s = start;
  let built = 0;
  for (const { intent: given, changeAddress } of events) {
    if (changeAddress !== undefined) s = withChangeAddress(s, changeAddress);
    const intent = heldInputsFromState(s, given);
    if (intent.invalid) {
      const f = forfeit(params, s, intent, opts.collateralRule);
      if (!f.ok) break;
      s = removeSpent(s, [f.ref]);
      built++;
      continue;
    }
    if (!replaySuffices(T, s, params, intent).suffices) break;
    const aside = collateralFor(T, params, s, intent, opts.collateralRule, method);
    if (!aside.ok) break;
    const r = await buildOne(T, params, s, intent, method, opts, aside, validity && { ...validity, at: `${validity.at} step ${built}` }, onBuild, warm);
    if (!r.ok) break;
    const heldIns = fixedInputValues(intent).filter((x) => x.held && s.utxos.has(x.ref)).map((x) => x.ref);
    s = removeSpent(s, [...r.txs.flatMap((t) => t.walletInputs), ...heldIns]);
    built++;
  }
  return { spends: events.length, built, feasible: built === events.length };
}

// A self-reorganization's withdrawals as the UTxO every arm receives: the
// withdrawn ADA at the change address in effect, under the transaction's id
// and the index after its last output, a reference no output of the chain
// has, so it can never meet an observed UTxO in any arm.
export function withdrawalDeposit(state, e) {
  const bytes = changeOutputBytes({ address: state.changeAddress, coin: e.withdrawal, assets: [] });
  return utxoFromOutput(e.tx, (e.walletOutputs || []).length, bytes, { franken: state.franken, origin: 'deposit' });
}

function removeSpent(s, refs) {
  const gone = new Set(refs);
  const keep = [...s.utxos.values()].filter((u) => !gone.has(u.ref));
  return makeState({ network: s.network, stakeCred: s.stakeCred, changeAddress: s.changeAddress, utxos: keep, at: s.at, franken: s.franken });
}

// A phase-2-invalid intent's forfeit under the arm's collateral rule.
export function forfeit(params, state, intent, rule) {
  const loss = intent.invalid.forfeit;
  const eligible = eligibleCollateral(state, params, rule, { observedFee: intent.observed ? intent.observed.fee : null });
  for (const u of eligible) {
    if (u.coin < loss) continue;
    const retCoin = u.coin - loss;
    let ret = null;
    if (retCoin > 0n || u.assets.length) {
      const b = changeOutputBytes({ address: state.changeAddress, coin: retCoin, assets: u.assets });
      if (retCoin < outputMinimum(params, b.length)) continue;
      ret = b;
    }
    let s = removeSpent(state, [u.ref]);
    const held = intent.invalid.heldConsumed.filter((r) => s.utxos.has(r));
    if (held.length) s = removeHeld(s, held);
    if (ret) {
      const idx = intent.observed && intent.observed.walletOutputs.length ? intent.observed.walletOutputs[0].index : 0;
      s = addUtxos(s, [utxoFromOutput(intent.id, idx, ret, { franken: s.franken, origin: 'built' })]);
    }
    return { ok: true, state: s, forfeit: loss, coin: u.coin, returned: !!ret, ref: u.ref };
  }
  return { ok: false, detail: `no UTxO eligible under the ${rule} rule carries the forfeit of ${loss} lovelace` };
}
