// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// What Conway's decoder rejects in a transaction that the decoders of the
// earlier eras accept, read from the transaction's bytes (history/tx.mjs
// decodeTx). Every transaction of a Conway block decodes at protocol version
// 9 whatever the chain's version (cardano-ledger: ouroboros-consensus 3.0.1.0
// Shelley/Ledger/Block.hs:309-316, eraDecoder; cardano-ledger-core 1.20.0.0
// Core/Era.hs:262-264), so a replayed transaction carrying one of these
// shapes is one a Conway node would refuse to decode. Paths are cardano-
// ledger's, at the versions db-sync 13.7.3.0 builds against.
//
//   empty fields    body fields 4, 5, 9, 13, 14, 18, 19 and 20 present and
//                   empty, and field 22 zero (eras/conway/impl/src/Cardano/
//                   Ledger/Conway/TxBody.hs:197-258); witness-set keys 0 to 7
//                   present and empty (eras/alonzo/impl/src/Cardano/Ledger/
//                   Alonzo/TxWits.hs: decodeNonEmptyList for 0, 1, 2 and 4,
//                   "Empty list of scripts is not allowed" for 3, 6 and 7,
//                   a non-empty redeemer list or map for 5; :333-340, :562-
//                   575, :612-617, :670-672, :716-721); body field 6, which
//                   Conway's body has no place for (TxBody.hs:259)
//   repeats         a repeated input in body fields 0, 13 or 18 and a
//                   repeated required signer in 14 (sets from version 9,
//                   libs/cardano-ledger-binary/src/Cardano/Ledger/Binary/
//                   Decoding/Decoder.hs:929-941); a repeated owner in a pool
//                   registration (kind 3), whose owners are a Set read with
//                   decCBOR (libs/cardano-ledger-core/src/Cardano/Ledger/
//                   State/StakePool.hs:428, :560), so by the same set decoder
//                   (Decoder.hs:906-941), in Conway too (eras/conway/impl/
//                   src/Cardano/Ledger/Conway/TxCert.hs:650); a repeated
//                   certificate (an ordered set, libs/cardano-data/src/Data/
//                   OSet/Strict.hs:109-116), certificates compared by their
//                   decoded value (certificateKey); a repeated Plutus script
//                   in keys 3, 6 or 7 (scriptDecoderV9, Alonzo TxWits.hs:
//                   712-721); a repeated
//                   key of the withdrawals, of a multi-asset (mint, an output,
//                   the collateral return) at either level, or of the
//                   metadata labels (Decoder.hs:775-821)
//   multi-assets    a zero quantity, and a policy with an empty asset map, in
//                   the mint and in any output's value (eras/mary/impl/src/
//                   Cardano/Ledger/Mary/Value.hs:317-332); an output value of
//                   [coin, {}] is accepted (Value.hs:323)
//   certificates    kinds 5 (genesis delegation) and 6 (moving instantaneous
//                   rewards) (eras/conway/impl/src/Cardano/Ledger/Conway/
//                   TxCert.hs:650-654)
//   addresses       an output address with bytes after its parts, or a
//                   pointer Conway cannot hold (history/address.mjs
//                   conwayAddressProblem)
//
// Conway still collapses a repeated vkey witness, native script, bootstrap
// witness, datum or redeemer pointer silently before protocol version 12
// (Alonzo TxWits.hs:333-340, :562-575, :610-645, :665-673), so those are not
// rejections. The ledger's later rules (the UTXO and UTXOW checks) are
// kit/check.mjs's.

import { setItems, valueBytes } from '../history/cbor.mjs';
import { inputItems } from '../history/tx.mjs';
import { conwayAddressProblem } from '../history/address.mjs';

const EMPTY_BODY = [4, 5, 9, 13, 14, 18, 19, 20];
const hexOf = (b) => Buffer.from(b).toString('hex');

function emptyContainer(node) {
  const n = node.mt === 6 && node.tag === 258n ? node.item : node;
  return (n.mt === 4 && n.items.length === 0) || (n.mt === 5 && n.entries.length === 0);
}

const repeats = (keys) => new Set(keys).size !== keys.length;

// A pool registration's owners node (certificate kind 3: [3, operator, VRF
// key hash, pledge, cost, margin, reward account, owners, relays, metadata],
// conway.cddl pool_registration and pool_params), or null for any other
// certificate. Its relays are a list and its metadata a pair, and no other
// certificate a Conway transaction can carry holds a set.
export function poolOwners(cert) {
  if (cert.mt !== 4 || cert.items.length !== 10 || cert.items[0].mt !== 0 || cert.items[0].value !== 3n) return null;
  return cert.items[7];
}

// A pool registration's margin as the ledger decodes it, `n/d` in lowest
// terms with a positive denominator (cardano-ledger-binary Plain.hs
// decodeRationalWithTag returns n % d), or null when the node is not a
// tag-30 pair of integers with a non-zero denominator.
function marginKey(node) {
  if (node.mt !== 6 || node.tag !== 30n || !node.item || node.item.mt !== 4 || node.item.items.length !== 2) return null;
  const [a, b] = node.item.items;
  if ((a.mt !== 0 && a.mt !== 1) || (b.mt !== 0 && b.mt !== 1) || b.value === 0n) return null;
  let n = a.value, d = b.value;
  if (d < 0n) { n = -n; d = -d; }
  let x = n < 0n ? -n : n, y = d;
  while (y) [x, y] = [y, x % y];
  return `${n / x}/${d / x}`;
}

// A certificate's decoded value, as text two certificates can be compared
// by: its value bytes (history/cbor.mjs valueBytes), with a pool
// registration's owners taken as the set the ledger decodes, each owner once
// in byte order, and its margin as the reduced fraction the ledger decodes,
// so two registrations whose owner lists differ only in order or repeats,
// or whose margins differ only in how the fraction is written, are one
// certificate.
export function certificateKey(buf, cert) {
  const owners = poolOwners(cert);
  if (!owners) return hexOf(valueBytes(buf, cert));
  const set = [...new Set(setItems(owners).map((o) => hexOf(valueBytes(buf, o))))].sort();
  return cert.items.map((x, i) => (i === 7 ? `{${set.join(',')}}` : i === 5 && marginKey(x) ? `(${marginKey(x)})` : hexOf(valueBytes(buf, x)))).join('.');
}

// The problems of a multi-asset map node (`what` names it).
function multiAssetProblems(buf, node, what, out) {
  if (node.mt !== 5) return;
  if (repeats(node.entries.map(([p]) => hexOf(valueBytes(buf, p))))) out.push(`${what} repeats a policy`);
  for (const [, inner] of node.entries) {
    if (inner.mt !== 5) continue;
    if (!inner.entries.length) out.push(`${what} holds a policy with no asset`);
    if (repeats(inner.entries.map(([n]) => hexOf(valueBytes(buf, n))))) out.push(`${what} repeats an asset name`);
    if (inner.entries.some(([, q]) => (q.mt === 0 || q.mt === 1) && q.value === 0n)) out.push(`${what} holds a quantity of 0`);
  }
}

function outputProblems(buf, node, what, out) {
  let addr = null;
  let value = null;
  if (node.mt === 4) {
    addr = node.items[0];
    value = node.items[1];
  } else if (node.mt === 5) {
    for (const [k, v] of node.entries) {
      if (k.mt === 0 && k.value === 0n) addr = v;
      if (k.mt === 0 && k.value === 1n) value = v;
    }
  }
  if (addr && addr.mt === 2) {
    const p = conwayAddressProblem(addr.value);
    if (p) out.push(`${what}: ${p}`);
  }
  if (value && value.mt === 4 && value.items.length === 2) multiAssetProblems(buf, value.items[1], `${what}'s value`, out);
}

// The metadata map of an auxiliary data node, in any of its three forms
// (conway.cddl:802-833), or null.
function metadataOf(node) {
  if (node.mt === 5) return node;
  if (node.mt === 4 && node.items.length === 2) return node.items[0];
  if (node.mt === 6 && node.tag === 259n && node.item.mt === 5) {
    const e = node.item.entries.find(([k]) => k.mt === 0 && k.value === 0n);
    return e ? e[1] : null;
  }
  return null;
}

// The problems, as short descriptions; empty when Conway's decoder accepts
// every shape listed above.
export function conwayProblems(tx) {
  const out = [];
  const buf = tx.buf;
  const f = tx.body.fields;
  for (const k of EMPTY_BODY) if (f.has(k) && emptyContainer(f.get(k).node)) out.push(`body field ${k} is present and empty`);
  if (f.has(22)) {
    const n = f.get(22).node;
    if (n.mt === 0 && n.value === 0n) out.push('body field 22 (the donation) is zero');
  }
  if (f.has(6)) out.push('body field 6 (protocol parameter updates) is not a Conway field');
  for (const k of [0, 13, 18]) if (f.has(k) && repeats(inputItems(buf, f.get(k).node).map((x) => x.ref))) out.push(`body field ${k} repeats an input`);
  if (f.has(14) && repeats(setItems(f.get(14).node).map((x) => hexOf(valueBytes(buf, x))))) out.push('body field 14 repeats a required signer');
  if (f.has(4)) {
    const certs = setItems(f.get(4).node);
    if (repeats(certs.map((c) => certificateKey(buf, c)))) out.push('body field 4 repeats a certificate');
    for (const c of certs) {
      const kind = c.mt === 4 && c.items.length && c.items[0].mt === 0 ? c.items[0].value : null;
      if (kind === 5n || kind === 6n) out.push(`body field 4 holds a certificate of kind ${kind}`);
      const owners = poolOwners(c);
      if (owners && repeats(setItems(owners).map((o) => hexOf(valueBytes(buf, o))))) out.push('body field 4 holds a pool registration that repeats an owner');
    }
  }
  if (f.has(5) && f.get(5).node.mt === 5 && repeats(f.get(5).node.entries.map(([k]) => hexOf(valueBytes(buf, k))))) out.push('body field 5 repeats a reward account');
  if (f.has(9)) multiAssetProblems(buf, f.get(9).node, 'the mint', out);
  if (f.has(1) && f.get(1).node.mt === 4) f.get(1).node.items.forEach((o, i) => outputProblems(buf, o, `output ${i}`, out));
  if (f.has(16)) outputProblems(buf, f.get(16).node, 'the collateral return', out);
  for (const [k, w] of tx.wits.fields) {
    if (emptyContainer(w.node)) out.push(`witness-set key ${k} is present and empty`);
    if ((k === 3 || k === 6 || k === 7) && (w.node.mt === 4 || w.node.mt === 6)) {
      const scripts = setItems(w.node).map((x) => (x.mt === 2 ? hexOf(x.value) : hexOf(valueBytes(buf, x))));
      if (repeats(scripts)) out.push(`witness-set key ${k} repeats a script`);
    }
  }
  if (tx.aux) {
    const md = metadataOf(tx.aux.node);
    if (md && md.mt === 5 && repeats(md.entries.map(([k]) => hexOf(valueBytes(buf, k))))) out.push('the metadata repeats a label');
  }
  return out;
}
