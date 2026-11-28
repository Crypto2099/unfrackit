// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// A replayed intent's transaction assembled by the ledger kit: the method's
// wallet inputs and change, the intent's requested outputs and fixed parts,
// and the arm's collateral. Every fixed part keeps its original bytes; only
// what the arm decides is new. The layout is the Conway CDDL's
// (IntersectMBO/cardano-ledger at 391db20866113f08bc6317cb5c341304365986c6,
// eras/conway/impl/cddl/data/conway.cddl: transaction 16-17, body 107-128,
// witness set 760-771, redeemers 785-805).
//
// The intent is the one every method receives (replayedIntent below): the
// network id and an auxiliary data holding no metadata and no script are left
// out of it, and every part is in a form Conway's decoder accepts.
//
// The module also holds the replay helpers every adapter shares: an intent's
// list items (listItems), its required signers (requiredSigners), the keys of
// its fixed vkey witnesses (fixedWitnessKeys), its needed wallet keys
// (neededWalletKeys) and those none of an arm's inputs pays
// (neededKeysBeyondInputs), the keys of its fixed inputs (fixedInputKeys),
// the wallet keys a replayed
// transaction is witnessed for (replayWitnessKeys), the scripts it holds
// (intentScripts) and a redeemer's target as a key (redeemerKey, targetKey);
// and the comparison the engine makes of every built transaction's redeemers
// with the intent's (missingRedeemers).
//
// Body:
//   0   inputs: the wallet inputs and the intent's fixed inputs, sorted by
//       transaction id then index, as a tagged set (tag 258), as CSL 17.0.0
//       encodes it
//   1   outputs: the requested outputs as their own bytes (raised where the
//       history reader raised them), then the change, each change output in
//       the array form CSL writes for an output with no datum
//   2   fee
//   3, 4, 5, 8, 9, 14, 15, 19, 20, 21, 22   the intent's fixed fields as
//       their original bytes (validity, certificates, withdrawals, mint,
//       required signers, network id, votes, proposals, treasury, donation);
//       a replayed intent carries no network id
//   7   the auxiliary-data hash, BLAKE2b-256 of the fixed auxiliary data
//   11  the script-data hash, when the witness set carries redeemers or
//       datums: 32 bytes, as the ledger's is. The ledger hashes the
//       redeemers, the datums and the language views of the cost models
//       (eras/alonzo/impl/src/Cardano/Ledger/Alonzo/Tx.hs, hashScriptIntegrity);
//       a history file carries no cost models, so this is BLAKE2b-256 over the
//       redeemers and datums alone. Its size is exact, and no check reads it.
//   13, 16, 17  the arm's collateral input, its return output and the total
//       collateral
//   18  reference inputs, the intent's, sorted, as a tagged set
// Body field 6 (protocol parameter updates), a certificate of kind 5 or 6 and
// a certificate listed twice cannot appear in a Conway transaction, so an
// intent carrying one is not replayable (replayRefusal).
//
// Witness set:
//   0   synthetic vkey witnesses, one per distinct payment key among the wallet
//       inputs, the wallet's held fixed inputs, the collateral input and the
//       intent's needed wallet keys, and one per required signer (body field
//       14) the intent's fixed witnesses hold no witness for
//       (replayWitnessKeys)
//       (state/utxo.mjs: real public keys from fixed seeds and fixed
//       signatures, 101 bytes each as real ones, the treatment's
//       build.mjs makeWitnessSet), then the intent's other vkey witnesses as
//       observed, as a tagged set
//   1, 2, 3, 4, 6, 7   the intent's fixed witnesses as their original bytes
//   5   the redeemers as observed, each spend redeemer's index recomputed from
//       its target input's place among the sorted inputs (the other targets do
//       not move, since their lists are fixed parts)
// The transaction is [body, witness set, true, auxiliary data or null].

import { blake2b256, blake2b224 } from '../history/blake2b.mjs';
import { decode, raw, head, headSize, encUint, encBytes, encArray, encTag, asBytes, valueBytes, setItems, TRUE, NULL } from '../history/cbor.mjs';
import { encodeOutput } from '../history/output.mjs';
import { addressBytes, conwayAddress } from '../history/address.mjs';
import { redeemerTargets, redeemers as txRedeemers, certificates as txCertificates, distinct, lastOfEach } from '../history/tx.mjs';
import { unspentOutputParts, inspectTx } from './inspect.mjs';
import { minFee } from './fee.mjs';
import { leastSelfCoveringFee } from './assemble.mjs';
import { outputMinimum, CLASSES } from './check.mjs';
import { poolOwners, certificateKey } from './conway.mjs';
import { totalCollateralFor } from '../replay/collateral.mjs';
import { cmpRef } from '../state/state.mjs';
import { NOT_REPLAYABLE } from '../methods/contract.mjs';

export class NotReplayable extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotReplayable';
    this.class = NOT_REPLAYABLE;
  }
}

const FIXED_BODY = [3, 4, 5, 8, 9, 14, 15, 19, 20, 21, 22];
const FIXED_WITNESS = [1, 2, 3, 4, 6, 7];
const SET = (items) => encTag(258, encArray(items));

const inputBytes = (ref) => {
  const i = ref.indexOf('#');
  return encArray([encBytes(Buffer.from(ref.slice(0, i), 'hex')), encUint(Number(ref.slice(i + 1)))]);
};

// One change output's bytes: { address (bech32), coin, assets }.
export const changeOutputBytes = ({ address, coin, assets }) => encodeOutput({ address: addressBytes(address), coin, assets }, 'array');

// The synthetic vkey witnesses for k keys, as CSL encodes the treatment's.
const VKEYS = new Map();
export function syntheticVkeys(T, k) {
  if (VKEYS.has(k)) return VKEYS.get(k);
  const ws = T.build.makeWitnessSet(k);
  const b = Buffer.from(ws.to_bytes());
  ws.free();
  const n = decode(b);
  let items = [];
  if (k > 0) {
    const [, v] = n.entries.find(([key]) => Number(key.value) === 0);
    const arr = v.mt === 6 ? v.item : v;
    items = arr.items.map((x) => Buffer.from(raw(b, x)));
  }
  VKEYS.set(k, items);
  return items;
}

// The items of a list or a tag-258 set (hex or a Buffer), each as its bytes.
export function listItems(hexOrBuf) {
  const b = Buffer.isBuffer(hexOrBuf) ? hexOrBuf : Buffer.from(hexOrBuf, 'hex');
  const n = decode(b);
  const arr = n.mt === 6 ? n.item : n;
  if (arr.mt !== 4) throw new Error('expected a list');
  return arr.items.map((x) => Buffer.from(raw(b, x)));
}

// The redeemers' bytes with each spend redeemer's index recomputed. The
// intent holds one redeemer per pointer, the one the ledger's decoder keeps
// (the last on the wire, history/tx.mjs redeemers); the bytes may repeat a
// pointer, which Conway's decoder accepts, and each repeat takes the index of
// the redeemer it repeats.
function redeemerBytes(fixed, sortedInputs) {
  const original = Buffer.from(fixed.witnesses[5], 'hex');
  const n = decode(original);
  const place = new Map(sortedInputs.map((r, i) => [r, i]));
  const pointers = n.mt === 4 ? n.items.map((it) => `${it.items[0].value}:${it.items[1].value}`) : n.mt === 5 ? n.entries.map(([k]) => `${k.items[0].value}:${k.items[1].value}`) : [];
  const kept = lastOfEach(pointers.map((p, i) => ({ p, i })), (x) => x.p);
  if (kept.length !== fixed.redeemers.length && pointers.length !== fixed.redeemers.length) throw new Error('the redeemers differ from their parsed list');
  const intentOf = new Map(kept.map((x, j) => [x.p, fixed.redeemers[j]]));
  const redeemerAt = (i) => (pointers.length === fixed.redeemers.length ? fixed.redeemers[i] : intentOf.get(pointers[i]));
  const newIndex = (i, oldIndex) => {
    const r = redeemerAt(i);
    if (r.tag !== 0) return oldIndex;
    const p = place.get(r.target.ref);
    if (p === undefined) throw new Error(`a spend redeemer's target ${r.target.ref} is not an input`);
    return p;
  };
  if (n.mt === 4) {
    const items = n.items.map((it, i) => {
      const [tag, idx, data, exu] = it.items;
      return encArray([raw(original, tag), encUint(newIndex(i, Number(idx.value))), raw(original, data), raw(original, exu)]);
    });
    const close = n.indefinite ? Buffer.from([0xff]) : Buffer.alloc(0);
    return Buffer.concat([original.subarray(n.s, n.items.length ? n.items[0].s : n.e - close.length), ...items, close]);
  }
  if (n.mt === 5) {
    const pairs = n.entries.map(([k, v], i) => [encArray([raw(original, k.items[0]), encUint(newIndex(i, Number(k.items[1].value)))]), raw(original, v)]);
    const close = n.indefinite ? Buffer.from([0xff]) : Buffer.alloc(0);
    const first = n.entries.length ? n.entries[0][0].s : n.e - close.length;
    return Buffer.concat([original.subarray(n.s, first), ...pairs.flat(), close]);
  }
  throw new Error('redeemers: expected an array or a map');
}

// The fixed inputs' resolved values: { coin, assets, cred, walletKey, held }.
export function fixedInputValues(intent) {
  if (!intent.fixed) return [];
  return intent.fixed.inputs.map((x) => {
    const p = unspentOutputParts(x.cbor);
    return { ref: x.ref, coin: p.coin, assets: p.assets, addr: p.addr, walletKey: x.walletKey || null, held: x.held || null };
  });
}

// The key hashes body field 14 lists (required signers), as hex.
export function requiredSigners(fixed) {
  if (!fixed || fixed.body[14] === undefined) return [];
  return listItems(fixed.body[14]).map((b) => {
    const n = decode(b);
    return Buffer.from(raw(b, n)).subarray(b.length - 28).toString('hex');
  });
}

// The key hashes (hex) of the intent's fixed vkey witnesses (witness-set key
// 0, [vkey, signature] each), as a Set.
export function fixedWitnessKeys(fixed) {
  if (!fixed || fixed.witnesses[0] === undefined) return new Set();
  return new Set(listItems(fixed.witnesses[0]).map((b) => {
    const n = decode(b);
    if (n.mt !== 4 || n.items.length !== 2) throw new Error('vkey witness: expected [vkey, signature]');
    return blake2b224(asBytes(n.items[0], 'vkey')).toString('hex');
  }));
}

// The wallet's payment keys the observed transaction needed a witness for
// whatever its wallet inputs (history/intent.mjs), which every arm
// witnesses: an array of key hashes (hex), empty for an intent with none.
export const neededWalletKeys = (fixed) => (fixed && fixed.neededWalletKeys) || [];

// The wallet's payment keys a replayed transaction carries a synthetic vkey
// witness for, the count every replay assembles with: the credentials of the
// wallet inputs, the wallet keys of the held fixed inputs, the credentials of
// the collateral inputs, the intent's needed wallet keys, and the required
// signers (body field 14) the intent's fixed witnesses hold no witness for.
// The history reader keeps no witness by a wallet payment key as a fixed
// part (history/intent.mjs), so none of these keys has a fixed witness: the
// transaction carries one witness for each, and the ledger needs each one
// (kit/check.mjs, witnesses). A required signer without a fixed witness was
// signed by a wallet key, and the ledger needs its witness whichever inputs
// the arm chooses. The caller names the collateral inputs (the UTxO the
// engine set aside, or the collateral a library chose itself); a collateral
// that is one of the intent's fixed inputs (`fixedInput`) adds none, its key
// being the input's. A Set of key hashes (hex).
export function replayWitnessKeys(fixed, { inputs, collateral = [] }) {
  const keys = new Set(inputs.map((u) => u.cred));
  if (fixed) for (const x of fixed.inputs) if (x.walletKey) keys.add(x.walletKey);
  for (const u of collateral) if (!u.fixedInput) keys.add(u.cred);
  for (const h of neededWalletKeys(fixed)) keys.add(h);
  const signed = fixedWitnessKeys(fixed);
  for (const h of requiredSigners(fixed)) if (!signed.has(h)) keys.add(h);
  return keys;
}

// The intent's needed wallet keys that none of the arm's inputs and
// collateral inputs pays: those an arm's transaction carries a witness for
// because of the fixed parts alone. They are, for a library, the same kind of
// part as the intent's other vkey witnesses (a library counts one only where
// it reads the part that needs it: a required signer, a withdrawal's or
// certificate's credential, a voter, a native script, a fixed input): an
// adapter that tells its library of those tells it of these, and an adapter
// whose library is told of neither names both, as the observed vkey
// witnesses, among the parts the library did not price when the transaction
// carries more vkey witnesses than the library priced. `inputs` and
// `collateral` are the arm's records ({ cred }). An array of key hashes
// (hex), in the intent's order.
export function neededKeysBeyondInputs(fixed, { inputs = [], collateral = [] } = {}) {
  const needed = neededWalletKeys(fixed);
  if (!needed.length) return [];
  const covered = new Set([...inputs, ...collateral].map((u) => u.cred));
  return needed.filter((h) => !covered.has(h));
}

// The payment keys of the intent's fixed inputs, as a Set of key hashes
// (hex): a held wallet input's wallet key, and the key of every other fixed
// input at a key address.
export function fixedInputKeys(fixed) {
  const keys = new Set();
  if (!fixed) return keys;
  for (const x of fixed.inputs) {
    if (x.walletKey) keys.add(x.walletKey);
    const p = unspentOutputParts(x.cbor);
    if (p.addr.paymentKind === 'key') keys.add(p.addr.payment);
  }
  return keys;
}

const hexOf = (b) => Buffer.from(b).toString('hex');
const PLUTUS_KEYS = [[3, 1], [6, 2], [7, 3]];

// The scripts an intent's fixed parts hold, by hash (BLAKE2b-224 of the
// language tag and the script: 0 native, 1 to 3 Plutus V1 to V3): the witness
// set's, then the reference scripts of its fixed and reference inputs. Each:
// { lang, raw (a native script's bytes, a witness-set Plutus script's item
// bytes, or null), ref (null, or { ref, size } for a reference script),
// witness, used }; `used` is the caller's to set.
export function intentScripts(fixed) {
  const m = new Map();
  const put = (hash, e) => {
    if (!m.has(hash)) m.set(hash, e);
  };
  if (fixed.witnesses[1] !== undefined) {
    for (const r of listItems(fixed.witnesses[1])) put(hexOf(blake2b224(Buffer.concat([Buffer.from([0]), r]))), { lang: 0, raw: r, ref: null, witness: true, used: false });
  }
  for (const [key, lang] of PLUTUS_KEYS) {
    if (fixed.witnesses[key] === undefined) continue;
    for (const r of listItems(fixed.witnesses[key])) {
      const content = asBytes(decode(r), 'plutus script');
      put(hexOf(blake2b224(Buffer.concat([Buffer.from([lang]), content]))), { lang, raw: r, ref: null, witness: true, used: false });
    }
  }
  for (const x of [...fixed.inputs, ...fixed.referenceInputs]) {
    const p = unspentOutputParts(x.cbor);
    if (!p.scriptRef) continue;
    const s = Buffer.from(p.scriptRef.script, 'hex');
    put(hexOf(blake2b224(Buffer.concat([Buffer.from([p.scriptRef.lang]), s]))), { lang: p.scriptRef.lang, raw: p.scriptRef.lang === 0 ? s : null, ref: { ref: x.ref, size: p.scriptRef.size }, witness: false, used: false });
  }
  return m;
}

// A redeemer's target as a key, the one definition of which part a redeemer
// serves: the tag's number and the target as the history reader records it
// (history/intent.mjs redeemerTargets): an input's txid#index, a policy, a
// certificate's or proposal's place in its list, a reward account (hex), a
// voter (its observed bytes, hex).
export function targetKey(t) {
  switch (t.kind) {
    case 'input':
      return `0:${t.ref}`;
    case 'policy':
      return `1:${t.policy}`;
    case 'certificate':
      return `2:${t.index}`;
    case 'withdrawal':
      return `3:${t.account}`;
    case 'voter':
      return `4:${t.voter}`;
    case 'proposal':
      return `5:${t.index}`;
    default:
      throw new Error(`unknown redeemer target ${t.kind}`);
  }
}
export const redeemerKey = (r) => targetKey(r.target);

// What a redeemer redeems, as a key two transactions' redeemers are compared
// by: its target's key (targetKey), except that a certificate is named by its
// kind and the credential it carries, and a voter by its kind and hash, so
// that neither depends on its place or its encoding. certAt(i) names the
// transaction's certificate i.
const certificateIdentity = (buf, n) => {
  const c = n.items[1];
  const cred = c && c.mt === 4 && c.items.length === 2 && c.items[1].mt === 2 ? `${c.items[0].value}:${asBytes(c.items[1], 'credential').toString('hex')}` : c ? raw(buf, c).toString('hex') : '';
  return `${n.items[0].value}:${cred}`;
};
const voterIdentity = (h) => {
  const n = decode(Buffer.from(h, 'hex'));
  return `${n.items[0].value}:${asBytes(n.items[1], 'voter').toString('hex')}`;
};
function purposeKey(target, certAt) {
  if (target.kind === 'certificate') return `2:${certAt(target.index)}`;
  if (target.kind === 'voter') return `4:${voterIdentity(target.voter)}`;
  return targetKey(target);
}

// The number of the intent's redeemers that the built transaction (the
// history reader's decoding of it, kit/inspect.mjs inspectTx(...).tx) has no
// redeemer for: compared by tag and by the input, policy, reward account,
// certificate, voter or proposal each redeems (purposeKey), the transaction's
// pointers resolved as the reader resolves the observed transaction's
// (history/tx.mjs redeemerTargets). The ledger rejects a transaction that
// lacks a redeemer its Plutus scripts need: hasExactSetOfRedeemers fails with
// MissingRedeemers (eras/alonzo/impl/src/Cardano/Ledger/Alonzo/Rules/
// Utxow.hs:251-274), run by Babbage's UTXOW (eras/babbage/impl/src/Cardano/
// Ledger/Babbage/Rules/Utxow.hs:376), which Conway's runs (eras/conway/impl/
// src/Cardano/Ledger/Conway/Rules/Utxow.hs:209); the intent's redeemers are
// those its observed transaction needed, and a replay keeps every purpose
// they serve (its fixed inputs, mint, certificates, withdrawals, votes and
// proposals). The engine runs it on every method's built transaction
// (replay/engine.mjs buildOne).
export function missingRedeemers(intent, tx) {
  const f = intent.fixed;
  if (!f || !f.redeemers.length) return 0;
  const intentCerts = f.body[4] === undefined ? [] : listItems(f.body[4]).map((b) => certificateIdentity(b, decode(b)));
  const builtCerts = txCertificates(tx).map((c) => certificateIdentity(tx.buf, { items: c.items }));
  const targetOf = redeemerTargets(tx);
  const have = new Map();
  for (const r of txRedeemers(tx)) {
    const t = targetOf(r);
    if (!t) continue;
    const k = purposeKey(t, (i) => builtCerts[i]);
    have.set(k, (have.get(k) || 0) + 1);
  }
  let missing = 0;
  for (const r of f.redeemers) {
    const k = purposeKey(r.target, (i) => intentCerts[i]);
    const n = have.get(k) || 0;
    if (n > 0) have.set(k, n - 1);
    else missing++;
  }
  return missing;
}

// Builder leftovers: parts the observed transaction's builder wrote that the
// spend does not need and the ledger does not require. They are the network id
// (body field 15) and an auxiliary data holding no metadata entry and no
// script, in any of its three encodings (conway.cddl:802-833: a metadata map,
// the array [metadata, native scripts], or the tag-259 map of metadata and
// script lists), with its hash (body field 7). The replay engine leaves them
// out of every intent before any method, feasibility test or check sees it
// (replay/engine.mjs, through replayedIntent), so no method's transaction
// carries them unless its library writes them itself. The history file keeps
// them, and the reader's rebuild check (history/rebuild.mjs) rebuilds the
// observed transaction with them.

// Whether an auxiliary data (hex) holds no metadata entry and no script.
export function emptyAuxiliaryData(hexValue) {
  const n = decode(Buffer.from(hexValue, 'hex'));
  const emptyMap = (x) => x.mt === 5 && x.entries.length === 0;
  const emptyList = (x) => x.mt === 4 && x.items.length === 0;
  if (n.mt === 5) return n.entries.length === 0;
  if (n.mt === 4) return n.items.length === 2 && emptyMap(n.items[0]) && emptyList(n.items[1]);
  if (n.mt === 6 && n.tag === 259n && n.item.mt === 5) return n.item.entries.every(([k, v]) => (Number(k.value) === 0 ? emptyMap(v) : emptyList(v)));
  return false;
}

// The intent with its builder leftovers left out, the same object when it has
// none. The fixed bytes (the observed bytes of the fixed parts) lose theirs:
// field 15's key and value, field 7's key and 34-byte value, and the auxiliary
// data less the one byte of the null that replaces it. The body map's head
// does not change: a Conway body has at most 21 keys, so a definite head is
// one byte with or without them, and an indefinite one has no count.
const LEFTOVERS = new WeakMap();
export function withoutLeftovers(intent) {
  const f = intent.fixed;
  if (!f) return intent;
  if (LEFTOVERS.has(intent)) return LEFTOVERS.get(intent);
  const network = f.body[15] !== undefined;
  const aux = !!f.auxiliaryData && emptyAuxiliaryData(f.auxiliaryData);
  let out = intent;
  if (network || aux) {
    const body = { ...f.body };
    let gone = 0;
    if (network) {
      gone += 1 + f.body[15].length / 2;
      delete body[15];
    }
    if (aux) gone += 1 + 34 + f.auxiliaryData.length / 2 - 1;
    const fixed = Object.freeze({ ...f, body: Object.freeze(body), auxiliaryData: aux ? null : f.auxiliaryData, fixedBytes: f.fixedBytes - gone });
    out = Object.freeze({ ...intent, fixed });
  }
  LEFTOVERS.set(intent, out);
  return out;
}

// The intent in the form Conway's decoder accepts (kit/conway.mjs), the same
// object when it is already. A history file holds each fixed part and
// requested output as the observed transaction's bytes, and an era before
// Conway allows shapes its decoder silently normalizes and Conway's rejects.
// Every part Conway accepts keeps its bytes; only what it rejects is
// rewritten, to the closest encoding of the value the earlier era decoded:
//   body 4, 5, 9, 14, 19, 20   omitted when present and empty
//   body 4                     a pool registration's repeated owner written
//                              once (kit/conway.mjs poolOwners)
//   body 5                     a repeated reward account written once, with
//                              its last amount (a zero amount is kept)
//   body 9                     zero quantities and policies with no asset
//                              dropped, a repeated policy or asset name
//                              written once with its last value, and the
//                              field omitted when nothing is left
//   body 14                    a repeated required signer written once
//   witness keys 1 to 7        omitted when present and empty; a repeated
//                              Plutus script (keys 3, 6, 7) written once
//   auxiliary data             a repeated metadata label written once, with
//                              its last value
//   reference inputs           a repeated one listed once (a file written
//                              before the history reader collapsed them)
//   requested outputs          a multi-asset rewritten as the mint is (the
//                              outer map kept when it is left empty, as
//                              Conway accepts [coin, {}]), and the address as
//                              the ledger stores it (history/address.mjs
//                              conwayAddress)
// A kept element keeps its bytes and its place; a dropped one is the earlier
// of two equal set elements or the earlier entry of a repeated key, so a
// repeated key's entry stands where its last value stood. A definite list or
// map takes the shortest head for its new length, an indefinite one stays
// indefinite. A repeated native script, bootstrap witness, datum or redeemer
// pointer, which Conway's decoder collapses itself, keeps its bytes in its
// part. The history reader holds each vkey witness once (history/tx.mjs
// vkeyWitnesses), so a replay writes no repeated one; only a file written
// before that reader can carry one in its fixed witnesses, and Conway's form
// keeps it there.
// The fixed bytes follow the bytes written: each rewritten part changes them
// by its change in length, and an omitted field by its key and value.
// Certificates Conway cannot hold make the intent not replayable instead
// (replayRefusal).
const keyBytes = (b, n) => hexOf(valueBytes(b, n));

function relist(b, node, items) {
  const pre = node.mt === 6 ? b.subarray(node.s, node.item.s) : Buffer.alloc(0);
  const arr = node.mt === 6 ? node.item : node;
  if (arr.indefinite) return Buffer.concat([pre, Buffer.from([0x9f]), ...items, Buffer.from([0xff])]);
  return Buffer.concat([pre, head(4, items.length), ...items]);
}

function remap(node, pairs) {
  if (node.indefinite) return Buffer.concat([Buffer.from([0xbf]), ...pairs.flat(), Buffer.from([0xff])]);
  return Buffer.concat([head(5, pairs.length), ...pairs.flat()]);
}

const emptyNode = (node) => {
  const n = node.mt === 6 && node.tag === 258n ? node.item : node;
  return (n.mt === 4 && n.items.length === 0) || (n.mt === 5 && n.entries.length === 0);
};

// `b` with each edit's bytes in place of b[s, e) (edits do not overlap).
function splice(b, edits) {
  const parts = [];
  let at = 0;
  for (const x of edits.slice().sort((p, q) => p.s - q.s)) {
    parts.push(b.subarray(at, x.s), x.bytes);
    at = x.e;
  }
  parts.push(b.subarray(at));
  return Buffer.concat(parts);
}

// Body field 4's bytes with each pool registration's owners written once,
// the first of each, or undefined when no registration repeats one. Every
// other byte stays: the list and each certificate keep their heads.
function conwayCertificates(b, n) {
  const edits = [];
  for (const c of setItems(n)) {
    const owners = poolOwners(c);
    if (!owners) continue;
    const items = setItems(owners);
    const kept = distinct(items, (x) => keyBytes(b, x));
    if (kept.length !== items.length) edits.push({ s: owners.s, e: owners.e, bytes: relist(b, owners, kept.map((x) => raw(b, x))) });
  }
  return edits.length ? splice(b, edits) : undefined;
}

// A multi-asset map node rewritten, { bytes, empty }, or null when it needs
// no change; a map left with no policy is an empty map.
function conwayMultiAsset(b, node) {
  if (node.mt !== 5) return null;
  let changed = false;
  const policies = lastOfEach(node.entries, ([p]) => keyBytes(b, p));
  if (policies.length !== node.entries.length) changed = true;
  const pairs = [];
  for (const [p, inner] of policies) {
    if (inner.mt !== 5) {
      pairs.push([raw(b, p), raw(b, inner)]);
      continue;
    }
    const names = lastOfEach(inner.entries, ([n]) => keyBytes(b, n)).filter(([, q]) => !((q.mt === 0 || q.mt === 1) && q.value === 0n));
    if (names.length !== inner.entries.length || !names.length) changed = true;
    if (!names.length) continue;
    pairs.push([raw(b, p), names.length === inner.entries.length ? raw(b, inner) : remap(inner, names.map(([n, q]) => [raw(b, n), raw(b, q)]))]);
  }
  return changed ? { bytes: remap(node, pairs), empty: pairs.length === 0 } : null;
}

// A body field's or witness key's bytes in Conway's form: undefined when it
// needs no change, null when it is omitted, the new bytes otherwise.
function conwayField(part, k, hexValue) {
  const b = Buffer.from(hexValue, 'hex');
  const n = decode(b);
  if (part === 'body') {
    if ([4, 5, 9, 14, 19, 20].includes(k) && emptyNode(n)) return null;
    if (k === 4) return conwayCertificates(b, n);
    if (k === 5 && n.mt === 5) {
      const kept = lastOfEach(n.entries, ([a]) => keyBytes(b, a));
      return kept.length === n.entries.length ? undefined : remap(n, kept.map(([a, c]) => [raw(b, a), raw(b, c)]));
    }
    if (k === 9) {
      const m = conwayMultiAsset(b, n);
      return m === null ? undefined : m.empty ? null : m.bytes;
    }
    if (k === 14) {
      const items = setItems(n);
      const kept = distinct(items, (x) => keyBytes(b, x));
      return kept.length === items.length ? undefined : relist(b, n, kept.map((x) => raw(b, x)));
    }
    return undefined;
  }
  if (emptyNode(n)) return null;
  if (k === 3 || k === 6 || k === 7) {
    const items = setItems(n);
    const kept = distinct(items, (x) => (x.mt === 2 ? hexOf(x.value) : keyBytes(b, x)));
    return kept.length === items.length ? undefined : relist(b, n, kept.map((x) => raw(b, x)));
  }
  return undefined;
}

// An output's bytes (hex) in Conway's form, or undefined when it needs none.
function conwayOutput(hexValue) {
  const b = Buffer.from(hexValue, 'hex');
  const n = decode(b);
  let addr = null;
  let value = null;
  if (n.mt === 4) [addr, value] = n.items;
  else if (n.mt === 5) for (const [k, v] of n.entries) {
    if (k.mt === 0 && k.value === 0n) addr = v;
    if (k.mt === 0 && k.value === 1n) value = v;
  }
  const edits = [];
  if (addr && addr.mt === 2) {
    const a = conwayAddress(addr.value);
    if (!a.equals(addr.value)) edits.push({ s: addr.s, e: addr.e, bytes: encBytes(a) });
  }
  if (value && value.mt === 4 && value.items.length === 2) {
    const m = conwayMultiAsset(b, value.items[1]);
    if (m) edits.push({ s: value.items[1].s, e: value.items[1].e, bytes: m.bytes });
  }
  if (!edits.length) return undefined;
  return hexOf(splice(b, edits));
}

// An auxiliary data's bytes in Conway's form, or undefined.
function conwayAuxiliaryData(hexValue) {
  const b = Buffer.from(hexValue, 'hex');
  const n = decode(b);
  let md = null;
  if (n.mt === 5) md = n;
  else if (n.mt === 4 && n.items.length === 2) md = n.items[0];
  else if (n.mt === 6 && n.tag === 259n && n.item.mt === 5) {
    const e = n.item.entries.find(([k]) => k.mt === 0 && k.value === 0n);
    md = e ? e[1] : null;
  }
  if (!md || md.mt !== 5) return undefined;
  const kept = lastOfEach(md.entries, ([k]) => keyBytes(b, k));
  if (kept.length === md.entries.length) return undefined;
  const bytes = remap(md, kept.map(([k, v]) => [raw(b, k), raw(b, v)]));
  return hexOf(Buffer.concat([b.subarray(0, md.s), bytes, b.subarray(md.e)]));
}

const CONWAY = new WeakMap();
export function conwayForm(intent) {
  if (intent.source !== 'replay') return intent;
  if (CONWAY.has(intent)) return CONWAY.get(intent);
  const f = intent.fixed;
  let fixed = f;
  if (f) {
    let delta = 0;
    let body = null;
    let witnesses = null;
    for (const [part, from] of [['body', f.body], ['wits', f.witnesses]]) {
      for (const key of Object.keys(from)) {
        const k = Number(key);
        if (part === 'wits' && k === 0) continue;
        const r = conwayField(part, k, from[key]);
        if (r === undefined) continue;
        const to = part === 'body' ? (body = body || { ...f.body }) : (witnesses = witnesses || { ...f.witnesses });
        if (r === null) {
          delta -= headSize(k) + from[key].length / 2;
          delete to[key];
        } else {
          delta += r.length - from[key].length / 2;
          to[key] = hexOf(r);
        }
      }
    }
    let auxiliaryData = f.auxiliaryData;
    if (auxiliaryData) {
      const a = conwayAuxiliaryData(auxiliaryData);
      if (a !== undefined) {
        delta += (a.length - auxiliaryData.length) / 2;
        auxiliaryData = a;
      }
    }
    let referenceInputs = f.referenceInputs;
    const refs = distinct(f.referenceInputs, (x) => x.ref);
    if (refs.length !== f.referenceInputs.length) {
      const len = (xs) => xs.reduce((n, x) => n + inputBytes(x.ref).length, 0);
      delta -= len(f.referenceInputs) - len(refs) + headSize(f.referenceInputs.length) - headSize(refs.length);
      referenceInputs = refs;
    }
    const redeemers = witnesses && witnesses[5] === undefined && f.witnesses[5] !== undefined ? [] : f.redeemers;
    if (body || witnesses || auxiliaryData !== f.auxiliaryData || referenceInputs !== f.referenceInputs) {
      fixed = Object.freeze({ ...f, body: Object.freeze(body || f.body), witnesses: Object.freeze(witnesses || f.witnesses), auxiliaryData, referenceInputs, redeemers, fixedBytes: f.fixedBytes + delta });
    }
  }
  let requested = intent.requested;
  const outs = intent.requested.map((o) => {
    const c = conwayOutput(o.cbor);
    return c === undefined ? o : Object.freeze({ ...o, cbor: c });
  });
  if (outs.some((o, i) => o !== intent.requested[i])) requested = Object.freeze(outs);
  const out = fixed === f && requested === intent.requested ? intent : Object.freeze({ ...intent, fixed, requested });
  CONWAY.set(intent, out);
  return out;
}

// The intent as every method of a replay receives it: in Conway's form
// (conwayForm) and without its builder leftovers (withoutLeftovers). The
// replay engine and the fidelity check take every intent through it.
export const replayedIntent = (intent) => withoutLeftovers(conwayForm(intent));

// Why the kit cannot assemble an intent's transaction, or null when it can:
// body field 6, which Conway's body has no place for (eras/conway/impl/src/
// Cardano/Ledger/Conway/TxBody.hs:259); a genesis delegation (kind 5) or a
// MIR certificate (kind 6), which Conway's certificate decoder refuses
// (Conway/TxCert.hs:650-654); and a certificate listed twice, since Conway's
// certificates are an ordered set that refuses a repeat (libs/cardano-data/
// src/Data/OSet/Strict.hs:109-116), while an earlier era's list keeps both
// and no one of them is the one to drop. Certificates are compared by their
// decoded value, a pool registration's owners as a set (kit/conway.mjs
// certificateKey), so two registrations whose owner lists differ only in
// order or repeats are one certificate listed twice.
const REFUSALS = new WeakMap();
export function replayRefusal(intent) {
  const fixed = intent.fixed;
  if (!fixed) return null;
  if (REFUSALS.has(fixed)) return REFUSALS.get(fixed);
  let why = null;
  if (fixed.body[6] !== undefined) why = 'body field 6 (protocol parameter updates) cannot appear in a Conway transaction';
  else if (fixed.body[4] !== undefined) {
    const certs = listItems(fixed.body[4]).map((b) => ({ b, n: decode(b) }));
    const kinds = certs.map((c) => (c.n.mt === 4 && c.n.items.length ? c.n.items[0].value : null));
    if (kinds.includes(5n)) why = 'a genesis delegation certificate (kind 5) cannot appear in a Conway transaction';
    else if (kinds.includes(6n)) why = 'a MIR certificate (kind 6) cannot appear in a Conway transaction';
    else {
      const ids = certs.map((c) => certificateKey(c.b, c.n));
      if (new Set(ids).size !== ids.length) why = 'a certificate listed twice cannot appear in a Conway transaction, whose certificates are a set';
    }
  }
  if (Object.isFrozen(fixed)) REFUSALS.set(fixed, why);
  return why;
}

// parts: { intent, inputs [UTxO records], change [{ address, coin, assets }],
// collateral null | { utxo, returnAddress, total } | { utxos, total,
// returnBytes }, fee }. The second form is a collateral a library chose
// itself: its inputs, its total collateral (null when it wrote none) and its
// return output as the library encoded it (null when it wrote none).
export function assembleReplayOnce(T, parts) {
  const { intent, inputs, change, collateral, fee } = parts;
  const fixed = intent.fixed;
  const refusal = replayRefusal(intent);
  if (refusal) throw new NotReplayable(refusal);
  const allRefs = [...inputs.map((u) => u.ref), ...(fixed ? fixed.inputs.map((x) => x.ref) : [])];
  if (new Set(allRefs).size !== allRefs.length) throw new Error('replay: an input is given twice');
  const sorted = allRefs.slice().sort(cmpRef);
  const keys = replayWitnessKeys(fixed, { inputs, collateral: collateral ? collateral.utxos || [collateral.utxo] : [] });

  const body = [];
  const put = (k, v) => body.push([k, v]);
  put(0, SET(sorted.map(inputBytes)));
  const outs = [...intent.requested.map((o) => Buffer.from(o.cbor, 'hex')), ...change.map(changeOutputBytes)];
  put(1, encArray(outs));
  put(2, encUint(fee));
  let ret = null;
  if (fixed) for (const k of FIXED_BODY) if (fixed.body[k] !== undefined) put(k, Buffer.from(fixed.body[k], 'hex'));
  const aux = fixed && fixed.auxiliaryData ? Buffer.from(fixed.auxiliaryData, 'hex') : null;
  if (aux) put(7, encBytes(blake2b256(aux)));
  const wits = [];
  let reds = null;
  if (fixed && fixed.witnesses[5] !== undefined) reds = redeemerBytes(fixed, sorted);
  const datums = fixed && fixed.witnesses[4] !== undefined ? Buffer.from(fixed.witnesses[4], 'hex') : null;
  if (reds || datums) put(11, encBytes(blake2b256(Buffer.concat([reds || Buffer.alloc(0), datums || Buffer.alloc(0)]))));
  if (collateral && collateral.utxos) {
    put(13, SET(collateral.utxos.map((u) => inputBytes(u.ref))));
    if (collateral.returnBytes) {
      ret = { raw: collateral.returnBytes };
      put(16, collateral.returnBytes);
    }
    if (collateral.total !== null) put(17, encUint(collateral.total));
  } else if (collateral) {
    const u = collateral.utxo;
    put(13, SET([inputBytes(u.ref)]));
    const retCoin = u.coin - collateral.total;
    if (retCoin > 0n || u.assets.length) {
      ret = { address: collateral.returnAddress, coin: retCoin, assets: u.assets };
      put(16, changeOutputBytes(ret));
    }
    put(17, encUint(collateral.total));
  }
  if (fixed && fixed.referenceInputs.length) put(18, SET(fixed.referenceInputs.map((x) => x.ref).sort(cmpRef).map(inputBytes)));
  body.sort((a, b) => a[0] - b[0]);
  const bodyBytes = Buffer.concat([head(5, body.length), ...body.flatMap(([k, v]) => [encUint(k), v])]);

  const others = fixed && fixed.witnesses[0] !== undefined ? listItems(fixed.witnesses[0]) : [];
  const vk = [...syntheticVkeys(T, keys.size), ...others];
  if (vk.length) wits.push([0, SET(vk)]);
  if (fixed) for (const k of FIXED_WITNESS) if (fixed.witnesses[k] !== undefined) wits.push([k, Buffer.from(fixed.witnesses[k], 'hex')]);
  if (reds) wits.push([5, reds]);
  wits.sort((a, b) => a[0] - b[0]);
  const witBytes = Buffer.concat([head(5, wits.length), ...wits.flatMap(([k, v]) => [encUint(k), v])]);
  const bytes = Buffer.concat([Buffer.from([0x84]), bodyBytes, witBytes, TRUE, aux || NULL]).toString('hex');
  return { bytes, k: keys.size, collateralReturn: ret };
}

// The replayed transaction at its minimum fee. `changeFor(fee)` returns
// { ok, change } or a failure; `collateralFor(fee)` returns null (no script),
// { ok: true, collateral } or a failure. The fee rises until it covers the
// size it produces (the fee's and the change coin's encodings are part of the
// size), as kit/assemble.mjs does.
export function assembleReplayAtMinimumFee(T, params, { intent, inputs, changeFor, collateralFor = () => null }) {
  const scriptFee = intent.fixed ? intent.fixed.scriptFee || 0n : 0n;
  const at = (fee) => {
    const ch = changeFor(fee);
    if (!ch.ok) return ch;
    const co = collateralFor(fee);
    if (co && !co.ok) return co;
    const a = assembleReplayOnce(T, { intent, inputs, change: ch.change, collateral: co ? co.collateral : null, fee });
    const t = inspectTx(a.bytes);
    return { ok: true, bytes: a.bytes, fee, size: t.size, serializedSize: t.serializedSize, k: a.k, change: ch.change, collateral: co ? co.collateral : null, hash: t.hash, need: minFee(params, t.size, scriptFee) };
  };
  return leastSelfCoveringFee(at, minFee(params, 0, scriptFee));
}

// Whether UTxO `u` can carry `total` lovelace of collateral: its return
// output, at the return address, meets its minimum, or is exactly zero with
// no tokens (when exactZero).
export function carriesCollateral(params, u, returnAddress, total, { exactZero = true } = {}) {
  if (u.coin < total) return false;
  const retCoin = u.coin - total;
  if (retCoin === 0n && !u.assets.length) return exactZero;
  const b = changeOutputBytes({ address: returnAddress, coin: retCoin, assets: u.assets });
  return retCoin >= outputMinimum(params, b.length);
}

// The collateral for a fee from a list of eligible UTxOs, smallest first: the
// first that can carry it.
export function collateralFrom(params, eligible, returnAddress) {
  return (fee) => {
    const total = totalCollateralFor(params, fee);
    for (const u of eligible) if (carriesCollateral(params, u, returnAddress, total)) return { ok: true, collateral: { utxo: u, returnAddress, total } };
    return { ok: false, class: CLASSES.collateral, detail: `no eligible collateral UTxO covers ${total} lovelace of collateral with its return output` };
  };
}

// A replayed spend's collateral for a fee, as every method's skeletons and
// final transaction take it: null when the intent runs no script, otherwise
// the UTxO the engine set aside before selection (replay/engine.mjs,
// setAside), its return output at the return address. The engine chose it to
// carry the collateral of the largest fee a transaction within the size limit
// can have, so it fails only for a fee above that.
export function setAsideCollateralFor(params, intent, collateral, returnAddress) {
  if (!intent.collateral.required) return () => null;
  if (!collateral) throw new Error('a script spend needs the collateral the engine sets aside');
  return (fee) => {
    const total = totalCollateralFor(params, fee);
    if (carriesCollateral(params, collateral, returnAddress, total)) return { ok: true, collateral: { utxo: collateral, returnAddress, total } };
    return { ok: false, class: CLASSES.collateral, detail: `the collateral set aside does not cover ${total} lovelace of collateral with its return output` };
  };
}
