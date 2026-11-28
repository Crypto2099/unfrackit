// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// Transactions as they sit on chain: the parts, their original bytes, the
// hash and the size the ledger charges for.
//
// The Conway CDDL (IntersectMBO/cardano-ledger at
// 391db20866113f08bc6317cb5c341304365986c6, eras/conway/impl/cddl/data/
// conway.cddl) gives
//   transaction = [transaction_body, transaction_witness_set, bool, auxiliary_data / nil]   (lines 16-17)
// with the body a map of fields 0 to 22 (lines 107-128) and the witness set a
// map of keys 0 to 7 (lines 760-771). Transactions of the Shelley, Allegra and
// Mary eras have no validity flag: [body, witness_set, auxiliary_data / nil].
//
// The size: the ledger charges for the length of [body, witnesses, auxiliary
// data / null] as a three-element list in every era from Alonzo on, the
// validity flag left out "so that the size of transactions from Mary is
// unchanged" (eras/alonzo/impl/src/Cardano/Ledger/Alonzo/Tx.hs:377-385 and
// :482-496, sizeAlonzoTxF and toCBORForSizeComputation; Conway uses it too,
// eras/conway/impl/src/Cardano/Ledger/Conway/Tx.hs:88). In the eras before
// Alonzo that list is the transaction itself. The transaction id is the
// BLAKE2b-256 of the body's bytes.
//
// The readers below give each field as the ledger decodes it, in every era
// (cardano-ledger: cardano-ledger-binary 1.8 and the era packages db-sync
// 13.7.3.0 builds against): a set collapses a repeated element (body inputs,
// collateral and reference inputs, required signers, vkey witnesses;
// libs/cardano-ledger-binary/src/Cardano/Ledger/Binary/Decoding/Decoder.hs:
// 906-941); a map keeps the last value of a repeated key (withdrawals, and
// redeemers by pointer; Decoder.hs:737-743 and eras/alonzo/impl/src/Cardano/
// Ledger/Alonzo/TxWits.hs:544-575, Map.fromList over the wire order); a
// multi-asset does both and drops zero quantities (value.mjs). A field
// present and empty decodes to the value of an absent one (isEmptyField).
// Before protocol version 9 the decoder does this silently; from 9 it
// rejects each of these shapes in the body, so one rule serves every era
// (kit/conway.mjs lists what Conway's decoder rejects). The list readers
// keep every element (certificates, outputs, proposals), as the ledger's
// sequences do. Each part's bytes are still the original ones (`raw`).

import { decode, decodeAt, raw, setItems, asUint, asInt, asBytes, CborError, TRUE, FALSE, NULL } from './cbor.mjs';
import { blake2b256, blake2b224 } from './blake2b.mjs';
import { decodeMultiAsset } from './value.mjs';

export const BODY_FIELDS = {
  0: 'inputs',
  1: 'outputs',
  2: 'fee',
  3: 'ttl',
  4: 'certificates',
  5: 'withdrawals',
  6: 'update',
  7: 'auxiliary data hash',
  8: 'validity interval start',
  9: 'mint',
  11: 'script data hash',
  13: 'collateral inputs',
  14: 'required signers',
  15: 'network id',
  16: 'collateral return',
  17: 'total collateral',
  18: 'reference inputs',
  19: 'voting procedures',
  20: 'proposal procedures',
  21: 'current treasury value',
  22: 'donation'
};

export const WITNESS_KEYS = {
  0: 'vkey witnesses',
  1: 'native scripts',
  2: 'bootstrap witnesses',
  3: 'plutus v1 scripts',
  4: 'plutus data',
  5: 'redeemers',
  6: 'plutus v2 scripts',
  7: 'plutus v3 scripts'
};

function fieldMap(buf, node, what, known) {
  if (node.mt !== 5) throw new CborError(`${what}: expected a map at byte ${node.s}`);
  const fields = new Map();
  const order = [];
  for (const [k, v] of node.entries) {
    const key = Number(asUint(k, `${what} key`));
    if (fields.has(key)) throw new CborError(`${what}: key ${key} twice`);
    if (!(key in known)) throw new CborError(`${what}: unknown key ${key}`);
    fields.set(key, { key, keyNode: k, node: v, raw: raw(buf, v) });
    order.push(key);
  }
  return { fields, order };
}

export function decodeTx(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const top = decode(buf);
  if (top.mt !== 4 || top.indefinite || (top.items.length !== 3 && top.items.length !== 4)) {
    throw new CborError('transaction: expected a definite array of three or four items');
  }
  const [bodyNode, witsNode] = top.items;
  const alonzo = top.items.length === 4;
  let isValid = true;
  let auxNode;
  if (alonzo) {
    const f = top.items[2];
    if (f.mt !== 7 || (f.simple !== 20 && f.simple !== 21)) throw new CborError('transaction: expected the validity flag');
    isValid = f.simple === 21;
    auxNode = top.items[3];
  } else {
    auxNode = top.items[2];
  }
  const aux = auxNode.mt === 7 && auxNode.simple === 22 ? null : auxNode;
  const body = { node: bodyNode, raw: raw(buf, bodyNode), ...fieldMap(buf, bodyNode, 'body', BODY_FIELDS) };
  const wits = { node: witsNode, raw: raw(buf, witsNode), ...fieldMap(buf, witsNode, 'witness set', WITNESS_KEYS) };
  const auxRaw = aux ? raw(buf, aux) : null;
  return {
    buf,
    alonzo,
    isValid,
    body,
    wits,
    aux: aux ? { node: aux, raw: auxRaw } : null,
    hash: blake2b256(body.raw).toString('hex'),
    size: 1 + body.raw.length + wits.raw.length + (auxRaw ? auxRaw.length : 1)
  };
}

// The transaction from the parts a block stores separately (the Conway CDDL's
// block, lines 8-14: bodies, witness sets, auxiliary data by index, invalid
// indexes). `alonzo` adds the validity flag.
export function assembleTx({ body, wits, aux, isValid, alonzo }) {
  const parts = [Buffer.from([alonzo ? 0x84 : 0x83]), body, wits];
  if (alonzo) parts.push(isValid ? TRUE : FALSE);
  parts.push(aux || NULL);
  return Buffer.concat(parts);
}

export const refOf = (txid, index) => `${txid}#${index}`;

// Every input of a set's bytes, in wire order, a repeated one included.
export function inputItems(buf, node) {
  return setItems(node).map((x) => {
    if (x.mt !== 4 || x.items.length !== 2) throw new CborError(`input: expected [id, index] at byte ${x.s}`);
    const id = asBytes(x.items[0], 'transaction id');
    if (id.length !== 32) throw new CborError('transaction id of the wrong length');
    const txid = id.toString('hex');
    const index = Number(asUint(x.items[1], 'output index'));
    return { txid, index, ref: refOf(txid, index), raw: raw(buf, x) };
  });
}

// The first of each run of equal elements (by keyOf), in wire order: a set.
export function distinct(xs, keyOf) {
  const seen = new Set();
  return xs.filter((x) => {
    const k = keyOf(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// The elements no later element with the same key overrides, in wire order:
// a map, each key with its last value on the wire.
export function lastOfEach(xs, keyOf) {
  const last = new Map();
  xs.forEach((x, i) => last.set(keyOf(x), i));
  return xs.filter((x, i) => last.get(keyOf(x)) === i);
}

const inputSet = (tx, k) => (tx.body.fields.has(k) ? distinct(inputItems(tx.buf, tx.body.fields.get(k).node), (x) => x.ref) : []);
export const inputs = (tx) => inputSet(tx, 0);
export const collateralInputs = (tx) => inputSet(tx, 13);
export const referenceInputs = (tx) => inputSet(tx, 18);

// Whether a body field (`part` 'body') or a witness-set key ('wits') is
// present and decodes to the value of an absent one: an empty list, set or
// map, or a mint whose every quantity is zero.
export function isEmptyField(tx, part, k) {
  const f = (part === 'body' ? tx.body : tx.wits).fields.get(k);
  if (!f) return false;
  let n = f.node;
  if (n.mt === 6 && n.tag === 258n) n = n.item;
  if (part === 'body' && k === 9) return n.mt === 5 && decodeMultiAsset(n, true).length === 0;
  if (n.mt === 4) return n.items.length === 0;
  if (n.mt === 5) return n.entries.length === 0;
  return false;
}

export function outputs(tx) {
  if (!tx.body.fields.has(1)) return [];
  const n = tx.body.fields.get(1).node;
  if (n.mt !== 4) throw new CborError('outputs: expected an array');
  return n.items.map((o, index) => ({ index, node: o, raw: raw(tx.buf, o) }));
}

export const fee = (tx) => asUint(tx.body.fields.get(2).node, 'fee');
export const totalCollateral = (tx) => (tx.body.fields.has(17) ? asUint(tx.body.fields.get(17).node, 'total collateral') : null);
export const donation = (tx) => (tx.body.fields.has(22) ? asUint(tx.body.fields.get(22).node, 'donation') : 0n);

export function collateralReturn(tx) {
  if (!tx.body.fields.has(16)) return null;
  const f = tx.body.fields.get(16);
  return { node: f.node, raw: f.raw };
}

export function mint(tx) {
  if (!tx.body.fields.has(9)) return [];
  return decodeMultiAsset(tx.body.fields.get(9).node, true);
}

// Withdrawals: [{ account (hex reward address), coin, raw }] in wire order,
// a repeated account once, with its last amount; a zero amount is kept, as
// the ledger keeps it.
export function withdrawals(tx) {
  if (!tx.body.fields.has(5)) return [];
  const n = tx.body.fields.get(5).node;
  if (n.mt !== 5) throw new CborError('withdrawals: expected a map');
  return lastOfEach(n.entries.map(([k, v]) => ({ account: asBytes(k, 'reward account').toString('hex'), coin: asUint(v, 'withdrawal'), raw: raw(tx.buf, k) })), (w) => w.account);
}

// The ledger's order of reward accounts (two reward addresses' bytes): by
// network, then credential, a script credential before a key
// (libs/cardano-ledger-core/src/Cardano/Ledger/Credential.hs:98-101), then
// the hash. The order of a transaction's withdrawals, which their redeemer
// pointers index (history/intent.mjs redeemerTargets), and the order the CSL
// adapter adds them in (methods/csl.mjs), which is also the order CSL keeps
// them in and numbers their redeemers by.
export function compareRewardAccounts(a, b) {
  const na = a[0] & 15;
  const nb = b[0] & 15;
  if (na !== nb) return na - nb;
  const sa = a[0] >> 4 === 15 ? 0 : 1;
  const sb = b[0] >> 4 === 15 ? 0 : 1;
  if (sa !== sb) return sa - sb;
  return Buffer.compare(a.subarray(1), b.subarray(1));
}

// Required signers (body field 14), the key hashes as hex in wire order,
// each once.
export function requiredSigners(tx) {
  if (!tx.body.fields.has(14)) return [];
  const all = setItems(tx.body.fields.get(14).node).map((x) => {
    const h = asBytes(x, 'required signer');
    if (h.length !== 28) throw new CborError('required signer of the wrong length');
    return h.toString('hex');
  });
  return distinct(all, (h) => h);
}

// Certificates in order, each { type, items, raw }.
export function certificates(tx) {
  if (!tx.body.fields.has(4)) return [];
  return setItems(tx.body.fields.get(4).node).map((c) => {
    if (c.mt !== 4 || !c.items.length) throw new CborError(`certificate: expected an array at byte ${c.s}`);
    return { type: Number(asUint(c.items[0], 'certificate type')), items: c.items, raw: raw(tx.buf, c) };
  });
}

export function proposals(tx) {
  if (!tx.body.fields.has(20)) return [];
  return setItems(tx.body.fields.get(20).node).map((p) => {
    if (p.mt !== 4 || p.items.length !== 4) throw new CborError('proposal procedure: expected four items');
    return { deposit: asUint(p.items[0], 'proposal deposit'), raw: raw(tx.buf, p) };
  });
}

// Voters of the voting procedures, in wire order: [{ kind, hash, raw }], kind
// being the CDDL's voter tag (0 committee hot key, 1 committee hot script,
// 2 DRep key, 3 DRep script, 4 stake pool).
export function voters(tx) {
  if (!tx.body.fields.has(19)) return [];
  const n = tx.body.fields.get(19).node;
  if (n.mt !== 5) throw new CborError('voting procedures: expected a map');
  return n.entries.map(([k]) => {
    if (k.mt !== 4 || k.items.length !== 2) throw new CborError('voter: expected a pair');
    return { kind: Number(asUint(k.items[0], 'voter kind')), hash: asBytes(k.items[1], 'voter hash').toString('hex'), raw: raw(tx.buf, k) };
  });
}

// VKey witnesses: [{ vkey, keyHash, signature, raw }] in wire order, a
// repeated witness (the same key and signature) once: the witness set holds
// them as a set in every era (eras/alonzo/impl/src/Cardano/Ledger/Alonzo/
// TxWits.hs:610-646), and Conway collapses a repeat silently before protocol
// version 12 as the earlier eras do.
export function vkeyWitnesses(tx) {
  return distinct(wireVkeyWitnesses(tx), (v) => `${v.vkey}:${v.signature}`);
}

// Every vkey witness on the wire, in order, a repeated one included.
export function wireVkeyWitnesses(tx) {
  if (!tx.wits.fields.has(0)) return [];
  return setItems(tx.wits.fields.get(0).node).map((w) => {
    if (w.mt !== 4 || w.items.length !== 2) throw new CborError('vkey witness: expected [vkey, signature]');
    const vkey = asBytes(w.items[0], 'vkey');
    return { vkey: vkey.toString('hex'), keyHash: blake2b224(vkey).toString('hex'), signature: asBytes(w.items[1], 'signature').toString('hex'), raw: raw(tx.buf, w) };
  });
}

// Redeemers in either form the Conway CDDL allows (lines 785-805): an array
// of [tag, index, data, ex_units] or a map of [tag, index] to [data,
// ex_units]. Each: { tag, index, data (hex), exUnits: [mem, steps] }. Two
// redeemers with one pointer (tag and index) are one, the last on the wire:
// the decoder builds a map by pointer with Map.fromList over the wire order
// in either form and every version (eras/alonzo/impl/src/Cardano/Ledger/
// Alonzo/TxWits.hs:544-575), and the ledger's execution units are that map's
// (totExUnits, Alonzo/Tx.hs:379-383).
export function redeemers(tx) {
  return lastOfEach(wireRedeemers(tx), (r) => `${r.tag}:${r.index}`);
}

// Every redeemer on the wire, in order, a repeated pointer included.
export function wireRedeemers(tx) {
  if (!tx.wits.fields.has(5)) return [];
  const n = tx.wits.fields.get(5).node;
  const exu = (x) => {
    if (x.mt !== 4 || x.items.length !== 2) throw new CborError('ex_units: expected [mem, steps]');
    return [asUint(x.items[0], 'mem'), asUint(x.items[1], 'steps')];
  };
  if (n.mt === 4) {
    return n.items.map((r) => {
      if (r.mt !== 4 || r.items.length !== 4) throw new CborError('redeemer: expected four items');
      return { tag: Number(asUint(r.items[0], 'tag')), index: Number(asUint(r.items[1], 'index')), data: raw(tx.buf, r.items[2]).toString('hex'), exUnits: exu(r.items[3]) };
    });
  }
  if (n.mt === 5) {
    return n.entries.map(([k, v]) => {
      if (k.mt !== 4 || k.items.length !== 2 || v.mt !== 4 || v.items.length !== 2) throw new CborError('redeemer map entry: bad shape');
      return { tag: Number(asUint(k.items[0], 'tag')), index: Number(asUint(k.items[1], 'index')), data: raw(tx.buf, v.items[0]).toString('hex'), exUnits: exu(v.items[1]) };
    });
  }
  throw new CborError('redeemers: expected an array or a map');
}

// The item a redeemer pointer ({ tag, index }) of the transaction points at,
// in the ledger's order of each list: inputs as a Set of TxIn (by transaction
// id bytes, then index), policies as Map keys (by bytes), reward accounts by
// network, then credential, then hash (compareRewardAccounts); voters by
// constructor (committee, DRep, pool, eras/conway/impl/src/Cardano/Ledger/
// Conway/Governance/Procedures.hs:351-355) and credential; certificates and
// proposals in their listed order. Each target is { kind: 'input', ref },
// { kind: 'policy', policy }, { kind: 'certificate', index },
// { kind: 'withdrawal', account }, { kind: 'voter', voter (its bytes, hex) }
// or { kind: 'proposal', index }; null for a pointer past its list or an
// unknown tag. The history reader records an intent's redeemers by these
// targets (history/intent.mjs), and the kit reads a built transaction's
// redeemers by them (kit/replay.mjs missingRedeemers).
export function redeemerTargets(tx) {
  const ins = inputs(tx).sort((a, b) => (a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : a.index - b.index));
  const policies = [...new Set(mint(tx).map((a) => a.policy))].sort();
  const wds = withdrawals(tx).sort((a, b) => compareRewardAccounts(Buffer.from(a.account, 'hex'), Buffer.from(b.account, 'hex')));
  const RANK = { 1: 0, 0: 1, 3: 2, 2: 3, 4: 4 };
  const vs = voters(tx).sort((a, b) => RANK[a.kind] - RANK[b.kind] || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
  const nCerts = certificates(tx).length;
  const nProps = proposals(tx).length;
  return (r) => {
    switch (r.tag) {
      case 0:
        return ins[r.index] ? { kind: 'input', ref: ins[r.index].ref } : null;
      case 1:
        return policies[r.index] ? { kind: 'policy', policy: policies[r.index] } : null;
      case 2:
        return r.index < nCerts ? { kind: 'certificate', index: r.index } : null;
      case 3:
        return wds[r.index] ? { kind: 'withdrawal', account: wds[r.index].account } : null;
      case 4:
        return vs[r.index] ? { kind: 'voter', voter: Buffer.from(vs[r.index].raw).toString('hex') } : null;
      case 5:
        return r.index < nProps ? { kind: 'proposal', index: r.index } : null;
      default:
        return null;
    }
  };
}

// The key hashes (hex) the ledger needs a vkey witness for apart from the
// transaction's spending and collateral inputs, as a Set: the required
// signers (body field 14), the key-hash reward accounts of the withdrawals,
// each certificate's key witness, a pool registration's owners and the key
// voters. In Conway (IntersectMBO/cardano-ledger at
// 391db20866113f08bc6317cb5c341304365986c6, eras/conway/impl/src/Cardano/
// Ledger/Conway/UTxO.hs getConwayWitsVKeyNeeded, over eras/shelley/impl/src/
// Cardano/Ledger/Shelley/UTxO.hs getShelleyWitsVKeyNeededNoGov):
//   withdrawals   a reward account whose header's bit 4 is 0, a key hash
//                 (conway.cddl reward_account; the address header 111x)
//   certificates  (Conway/TxCert.hs getVKeyWitnessConwayTxCert, Shelley/
//                 TxCert.hs getVKeyWitnessShelleyTxCert, conway.cddl
//                 certificate): the stake credential of kinds 1, 2 and 7 to
//                 13, never of kind 0 (a registration without a deposit
//                 needs no witness); the pool's key of a registration (3)
//                 and a retirement (4), and a registration's owners; the
//                 committee cold credential of kinds 14 and 15; the DRep
//                 credential of kinds 16 to 18; each only when it is a key
//                 hash ([0, addr_keyhash])
//   voters        a committee hot key (0), a DRep key (2) and a pool (4)
// Proposals need none. A node that is not of the shape the CDDL gives adds
// nothing.
export function keysNeededBesideInputs(tx) {
  const out = new Set();
  const keyOf = (n) => (n && n.mt === 2 && n.value.length === 28 ? n.value.toString('hex') : null);
  const add = (h) => {
    if (h) out.add(h);
  };
  const credential = (n) => (n && n.mt === 4 && n.items.length === 2 && n.items[0].mt === 0 && n.items[0].value === 0n ? keyOf(n.items[1]) : null);
  for (const h of requiredSigners(tx)) out.add(h);
  for (const w of withdrawals(tx)) if (w.account.length === 58 && (parseInt(w.account.slice(0, 2), 16) & 0x10) === 0) out.add(w.account.slice(2));
  for (const c of certificates(tx)) {
    const at = (i) => c.items[i];
    if ([1, 2, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18].includes(c.type)) add(credential(at(1)));
    else if (c.type === 3) {
      add(keyOf(at(1)));
      const owners = at(7);
      if (owners && ((owners.mt === 6 && owners.tag === 258n) || owners.mt === 4)) for (const o of setItems(owners)) add(keyOf(o));
    } else if (c.type === 4) add(keyOf(at(1)));
  }
  for (const v of voters(tx)) if ([0, 2, 4].includes(v.kind) && v.hash.length === 56) out.add(v.hash);
  return out;
}

// The key hashes (hex) of every script_pubkey ([0, addr_keyhash]) in a native
// script's bytes (conway.cddl native_script: script_all [1, [* script]],
// script_any [2, [* script]], script_n_of_k [3, n, [* script]], and the two
// time locks, 4 and 5), as a Set. The walk keeps its own stack, so a script
// nested as deep as a transaction allows is read at Node's default stack
// size; a node of another shape adds nothing.
export function nativeScriptKeys(bytes) {
  const out = new Set();
  const todo = [decode(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'hex'))];
  while (todo.length) {
    const n = todo.pop();
    if (!n || n.mt !== 4 || !n.items.length || n.items[0].mt !== 0) continue;
    const kind = n.items[0].value;
    if (kind === 0n) {
      const k = n.items[1];
      if (k && k.mt === 2 && k.value.length === 28) out.add(k.value.toString('hex'));
    } else if (kind === 1n || kind === 2n || kind === 3n) {
      const list = n.items[kind === 3n ? 2 : 1];
      if (list && list.mt === 4) for (const x of list.items) todo.push(x);
    }
  }
  return out;
}

// The native scripts of the witness set (key 1), each as its bytes.
export function witnessNativeScripts(tx) {
  if (!tx.wits.fields.has(1)) return [];
  return setItems(tx.wits.fields.get(1).node).map((n) => raw(tx.buf, n));
}

export const hasField = (tx, k) => tx.body.fields.has(k);
export const intOf = asInt;
export { decodeAt };
