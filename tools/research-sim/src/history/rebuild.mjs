// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// Two computations over a transaction split into an intent's parts.
//
// rebuildCheck: the transaction rebuilt from the intent's fixed parts, its
// requested outputs, the observed wallet inputs, change and witnesses, each
// part's original bytes placed where the transaction has it, must have the
// transaction's exact body hash and size. Every input, output, body field and
// witness must come from exactly one part, so the check shows that the
// intent and the observed wallet parts together are the whole transaction.
// The parts hold the ledger's value (tx.mjs): an input, a reference input, a
// collateral input or a vkey witness the bytes repeat is in its part once,
// and the repeat is placed from the transaction's own bytes; a field present
// and empty belongs to no part and is placed from its own bytes, as an absent
// field belongs to none.
//
// withoutFixedSize: the size of the same transaction with its fixed parts
// removed, keeping only the selector's wallet inputs, every output, the fee,
// the collateral fields, the fields present and empty and the wallet's own
// payment-key witnesses. The bytes of the fixed parts are the observed size
// less this and less the repeats (repeatBytes), computed once per intent
// (cardano-ledger's size rule, tx.mjs).

import { headSize, raw } from './cbor.mjs';
import { blake2b256 } from './blake2b.mjs';
import { inputs, inputItems, collateralInputs, referenceInputs, outputs, fee, totalCollateral, vkeyWitnesses, isEmptyField } from './tx.mjs';

export class IntentCheck extends Error {}

// Body fields that are not fixed parts: inputs, outputs and fee (the arm's),
// the auxiliary-data and script-data hashes (recomputed by the builder from
// the fixed parts), collateral (the arm's), and reference inputs (a fixed
// part of their own).
export const NOT_FIXED_BODY = new Set([0, 1, 2, 7, 11, 13, 16, 17, 18]);

const hex = (b) => Buffer.from(b).toString('hex');

function fail(tx, msg) {
  throw new IntentCheck(`transaction ${tx.hash}: rebuild: ${msg}`);
}

function sameMultiset(a, b) {
  const x = [...a].sort();
  const y = [...b].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

// A set or list node's bytes before its first item and after its last.
function frame(buf, node) {
  let arr = node;
  let pre = Buffer.alloc(0);
  if (node.mt === 6) {
    pre = buf.subarray(node.s, node.item.s);
    arr = node.item;
  }
  const first = arr.items.length ? arr.items[0].s : arr.e - (arr.indefinite ? 1 : 0);
  return { pre, open: buf.subarray(arr.s, first), close: arr.indefinite ? Buffer.from([0xff]) : Buffer.alloc(0), arr, tagged: node.mt === 6 };
}

function rebuildList(tx, node, items) {
  const f = frame(tx.buf, node);
  return Buffer.concat([f.pre, f.open, ...items, f.close]);
}

export function rebuildCheck(tx, { fixedInputs, selectable, requested, walletOutputs, fixed, collateral, walletWitnesses, otherWitnesses }) {
  const fb = fixed ? fixed.body : {};
  const fw = fixed ? fixed.witnesses : {};
  const parts = [];
  const bodyNode = tx.body.node;
  for (const [k, v] of bodyNode.entries) {
    const key = Number(k.value);
    let bytes;
    if (key === 0) {
      const got = [...(fixed ? fixed.inputs.map((x) => x.ref) : []), ...selectable.map((r) => r.ref)];
      if (!sameMultiset(got, inputs(tx).map((x) => x.ref))) fail(tx, 'the fixed and wallet inputs are not the transaction\'s inputs');
      bytes = rebuildList(tx, v, inputItems(tx.buf, v).map((x) => x.raw));
    } else if (key === 1) {
      const byIndex = new Map();
      const put = (i, b) => {
        if (byIndex.has(i) && byIndex.get(i) !== b) fail(tx, `output ${i} from two parts that differ`);
        byIndex.set(i, b);
      };
      for (const r of requested) if (r.index !== null) put(r.index, r.raised ? r.raised.original : r.cbor);
      for (const o of walletOutputs) put(o.index, o.cbor);
      const outs = outputs(tx);
      if (byIndex.size !== outs.length) fail(tx, `${byIndex.size} outputs from the parts, ${outs.length} in the transaction`);
      bytes = rebuildList(tx, v, outs.map((o) => Buffer.from(byIndex.get(o.index), 'hex')));
    } else if (key === 2) {
      bytes = raw(tx.buf, v);
      if (BigInt(v.value) !== fee(tx)) fail(tx, 'fee');
    } else if (key === 7 || key === 11) {
      bytes = raw(tx.buf, v);
    } else if (key === 13) {
      const have = collateral.observed ? collateral.observed.inputs.map((x) => x.ref) : [];
      if (!sameMultiset(have, collateralInputs(tx).map((x) => x.ref))) fail(tx, 'collateral inputs');
      bytes = rebuildList(tx, v, inputItems(tx.buf, v).map((x) => x.raw));
    } else if (key === 16) {
      if (!collateral.observed || !collateral.observed.return) fail(tx, 'collateral return');
      bytes = Buffer.from(collateral.observed.return, 'hex');
    } else if (key === 17) {
      if (!collateral.observed || collateral.observed.total !== totalCollateral(tx)) fail(tx, 'total collateral');
      bytes = raw(tx.buf, v);
    } else if (key === 18) {
      const have = fixed ? fixed.referenceInputs.map((x) => x.ref) : [];
      if (!sameMultiset(have, referenceInputs(tx).map((x) => x.ref))) fail(tx, 'reference inputs');
      bytes = rebuildList(tx, v, inputItems(tx.buf, v).map((x) => x.raw));
    } else if (!(key in fb) && isEmptyField(tx, 'body', key)) {
      bytes = raw(tx.buf, v);
    } else {
      if (NOT_FIXED_BODY.has(key) || !(key in fb)) fail(tx, `body field ${key} is in no part`);
      bytes = Buffer.from(fb[key], 'hex');
    }
    parts.push(raw(tx.buf, k), bytes);
  }
  for (const k of Object.keys(fb)) if (!tx.body.fields.has(Number(k))) fail(tx, `fixed body field ${k} is not in the transaction`);
  const first = bodyNode.entries.length ? bodyNode.entries[0][0].s : bodyNode.e;
  const body = Buffer.concat([tx.buf.subarray(bodyNode.s, first), ...parts, bodyNode.indefinite ? Buffer.from([0xff]) : Buffer.alloc(0)]);
  if (blake2b256(body).toString('hex') !== tx.hash) fail(tx, 'the rebuilt body does not hash to the transaction id');

  const wparts = [];
  const witsNode = tx.wits.node;
  for (const [k, v] of witsNode.entries) {
    const key = Number(k.value);
    let bytes;
    if (key === 0) {
      const got = [...otherWitnesses.map((x) => hex(x.raw)), ...walletWitnesses.map((x) => hex(x.raw))];
      if (!sameMultiset(got, vkeyWitnesses(tx).map((x) => hex(x.raw)))) fail(tx, 'the fixed and wallet vkey witnesses are not the transaction\'s');
      bytes = rebuildList(tx, v, frame(tx.buf, v).arr.items.map((x) => raw(tx.buf, x)));
    } else if (!(key in fw) && isEmptyField(tx, 'wits', key)) {
      bytes = raw(tx.buf, v);
    } else {
      if (!(key in fw)) fail(tx, `witness-set key ${key} is in no part`);
      bytes = Buffer.from(fw[key], 'hex');
    }
    wparts.push(raw(tx.buf, k), bytes);
  }
  const wfirst = witsNode.entries.length ? witsNode.entries[0][0].s : witsNode.e;
  const wits = Buffer.concat([tx.buf.subarray(witsNode.s, wfirst), ...wparts, witsNode.indefinite ? Buffer.from([0xff]) : Buffer.alloc(0)]);
  const aux = fixed && fixed.auxiliaryData ? Buffer.from(fixed.auxiliaryData, 'hex') : null;
  if (!!aux !== !!tx.aux) fail(tx, 'auxiliary data');
  const size = 1 + body.length + wits.length + (aux ? aux.length : 1);
  if (size !== tx.size) fail(tx, `rebuilt size ${size}, transaction size ${tx.size}`);
  if (!wits.equals(tx.wits.raw)) {
    // Same items in the same frame: only an item order could differ, which
    // the witness-set multiset check above rules out.
    fail(tx, 'the rebuilt witness set differs from the transaction\'s');
  }
}

function listSize(tx, node, n, itemBytes) {
  const f = frame(tx.buf, node);
  const open = f.arr.indefinite ? 1 : headSize(n);
  return f.pre.length + open + itemBytes + f.close.length;
}

export function withoutFixedSize(tx, { selectableRefs, walletWitnesses }) {
  const KEEP = new Set([0, 1, 2, 13, 16, 17]);
  const bodyNode = tx.body.node;
  const kept = bodyNode.entries.filter(([k]) => KEEP.has(Number(k.value)) || isEmptyField(tx, 'body', Number(k.value)));
  let body = bodyNode.indefinite ? 2 : headSize(kept.length);
  for (const [k, v] of kept) {
    body += k.e - k.s;
    if (Number(k.value) === 0) {
      const sel = inputs(tx).filter((x) => selectableRefs.has(x.ref));
      body += listSize(tx, v, sel.length, sel.reduce((s, x) => s + x.raw.length, 0));
    } else {
      body += v.e - v.s;
    }
  }
  const keptW = tx.wits.node.entries.filter(([k]) => {
    const key = Number(k.value);
    return key === 0 ? walletWitnesses.length > 0 || isEmptyField(tx, 'wits', 0) : isEmptyField(tx, 'wits', key);
  });
  let wits = 1;
  if (keptW.length) {
    wits = tx.wits.node.indefinite ? 2 : headSize(keptW.length);
    for (const [k, v] of keptW) {
      wits += k.e - k.s;
      wits += Number(k.value) === 0 ? listSize(tx, v, walletWitnesses.length, walletWitnesses.reduce((s, x) => s + x.raw.length, 0)) : v.e - v.s;
    }
  }
  return 1 + body + wits + 1;
}

// The bytes the repeats of the sets the intent holds as parts add to the
// transaction: the inputs (body field 0), the reference inputs (18) and the
// vkey witnesses (witness-set key 0), each list's length with every element
// less its length with each element once. The parts hold each element once
// and a replay writes it once, so these bytes are not the fixed parts'.
export function repeatBytes(tx) {
  let n = 0;
  const saved = (node, all, kept) => {
    if (all.length === kept.length) return;
    const len = (xs) => xs.reduce((s, x) => s + x.length, 0);
    n += listSize(tx, node, all.length, len(all)) - listSize(tx, node, kept.length, len(kept));
  };
  for (const k of [0, 18]) {
    if (!tx.body.fields.has(k)) continue;
    const node = tx.body.fields.get(k).node;
    const all = inputItems(tx.buf, node);
    saved(node, all.map((x) => x.raw), (k === 0 ? inputs(tx) : referenceInputs(tx)).map((x) => x.raw));
  }
  if (tx.wits.fields.has(0)) {
    const node = tx.wits.fields.get(0).node;
    saved(node, frame(tx.buf, node).arr.items.map((x) => raw(tx.buf, x)), vkeyWitnesses(tx).map((x) => x.raw));
  }
  return n;
}

// The bytes of the observed transaction that the ledger's view drops and so
// no part of the intent holds: the repeats (repeatBytes), and each body field
// and witness-set key present and empty, its key and value (tx.mjs
// isEmptyField). The fidelity check adds them back to the rebuild it compares
// like with like (fidelity/fidelity.mjs).
export function droppedBytes(tx) {
  let n = repeatBytes(tx);
  for (const [part, m] of [['body', tx.body], ['wits', tx.wits]]) {
    for (const [k, v] of m.node.entries) if (isEmptyField(tx, part, Number(k.value))) n += k.e - k.s + (v.e - v.s);
  }
  return n;
}

// An input's bytes as the replay writes them, [id, index] with the shortest
// heads (kit/replay.mjs inputBytes).
const inputLength = (ref) => 1 + 34 + headSize(Number(ref.slice(ref.indexOf('#') + 1)));
const span = (n) => n.e - n.s;

// The fixed parts' bytes as the replay writes them (kit/replay.mjs
// assembleReplayOnce) less the same parts' observed bytes, as the observed
// size, withoutFixedSize and repeatBytes count them, so that the fixed bytes
// follow the bytes written. The replay copies every fixed body field, witness
// and auxiliary data as its bytes, and writes these itself:
//   body 18     the reference inputs as a tag-258 set with a definite head,
//               each input with the shortest heads;
//   body 0      each fixed input with the shortest heads (the list's own
//               head and tag are the arm's);
//   body 7, 11  the auxiliary-data hash with auxiliary data, and the
//               script-data hash with redeemers or datums, a 32-byte string
//               each;
//   witness 5   each redeemer's pointer re-encoded, a list item or a map key
//               with a definite head and the index with the shortest head,
//               at the index the observed inputs give it (a spend
//               redeemer's index follows the arm's inputs, the only part of
//               these bytes a fixed part does not settle);
//   keys        each fixed body field's and witness-set key's key, with the
//               shortest head.
// On a transaction whose builder wrote canonical CBOR only the reference
// inputs differ: 3 bytes more for an untagged set.
export function writtenDifference(tx, { fixed, fixedRefs }) {
  if (!fixed) return 0;
  let d = 0;
  const bf = tx.body.fields;
  if (fixed.referenceInputs.length && bf.has(18)) {
    const f = bf.get(18);
    const refs = referenceInputs(tx);
    // The field's observed bytes less its repeats, as the fixed bytes count
    // it (repeatBytes), so a list head longer than the shortest counts as
    // written on the wire.
    const all = inputItems(tx.buf, f.node);
    const sum = (xs) => xs.reduce((s, x) => s + x.raw.length, 0);
    const observed = span(f.keyNode) + span(f.node) - (listSize(tx, f.node, all.length, sum(all)) - listSize(tx, f.node, refs.length, sum(refs)));
    d += headSize(18) + 3 + headSize(refs.length) + refs.reduce((s, x) => s + inputLength(x.ref), 0) - observed;
  }
  for (const x of inputs(tx)) if (fixedRefs.has(x.ref)) d += inputLength(x.ref) - x.raw.length;
  const hashField = (k, written) => {
    const observed = bf.has(k) ? span(bf.get(k).keyNode) + span(bf.get(k).node) : 0;
    d += (written ? headSize(k) + 34 : 0) - observed;
  };
  hashField(7, !!fixed.auxiliaryData);
  hashField(11, fixed.witnesses[4] !== undefined || fixed.witnesses[5] !== undefined);
  for (const k of Object.keys(fixed.body).map(Number)) d += headSize(k) - span(bf.get(k).keyNode);
  for (const k of Object.keys(fixed.witnesses).map(Number)) if (k !== 0) d += headSize(k) - span(tx.wits.fields.get(k).keyNode);
  if (fixed.witnesses[5] !== undefined) {
    const n = tx.wits.fields.get(5).node;
    const pointer = (tag, idx) => 1 + span(tag) + headSize(idx.value);
    if (n.mt === 4) for (const it of n.items) d += pointer(it.items[0], it.items[1]) + span(it.items[2]) + span(it.items[3]) - span(it);
    else if (n.mt === 5) for (const [k] of n.entries) d += pointer(k.items[0], k.items[1]) - span(k);
  }
  return d;
}
