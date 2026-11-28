// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// Synthetic transactions carrying each shape an era before Conway allows and
// Conway's decoder forbids, or that the ledger normalizes when it decodes:
// present-and-empty fields, zero and empty multi-asset entries, duplicate set
// elements, repeated map keys, certificates Conway cannot hold, addresses the
// ledger crops or normalizes, duplicate redeemer pointers and deep nesting.
// Each case is one wallet spend with the db-sync rows the indexer writes for
// it: rows of the value the ledger decoded (duplicates collapsed, zeros
// pruned, the last value of a repeated key), never of the bytes. Made-up
// keys, hashes and addresses only.
//
// The cases import only the CBOR encoders and the transaction assembler,
// whose behavior the fix does not change, so the same cases run against the
// code before the fix (scripts outside the repository import this file with
// that code's modules) and after it (test/unit/history/pre-conway-shapes.test.mjs).

import { encUint, encInt, encBytes, encArray, encMap, encTag, encText, head } from '../../src/history/cbor.mjs';
import { assembleTx } from '../../src/history/tx.mjs';
import { blake2b224, blake2b256 } from '../../src/history/blake2b.mjs';
import { encode as bech32encode } from '../../src/history/bech32.mjs';

export const ADA = 1000000n;
const hexOf = (b) => Buffer.from(b).toString('hex');
const H = (byte, n) => Buffer.alloc(n, byte);

export const VK = H(0x41, 32);
export const K = hexOf(blake2b224(VK));
const VK_OTHER = H(0x43, 32);
const STAKE = H(0x51, 28);
const OTHER_STAKE = H(0x61, 28);
const OTHER_PAY = '77'.repeat(28);
export const base = (pay, stake) => Buffer.concat([Buffer.from([0x00]), Buffer.from(pay, 'hex'), stake]);
export const WALLET_ADDR = base(K, STAKE);
export const OTHER_ADDR = base(OTHER_PAY, OTHER_STAKE);
export const REWARD = Buffer.concat([Buffer.from([0xe0]), STAKE]);
export const POLICY = '99'.repeat(28);
export const POLICY2 = '98'.repeat(28);
export const TXA = 'aa'.repeat(32);
export const TXB = 'bb'.repeat(32);
export const TXC = 'cc'.repeat(32);
export const TXR = 'dd'.repeat(32);
export const FEE = 200000n;

const text = (addr) => bech32encode('addr_test', addr);
export const input = (h, i) => encArray([encBytes(Buffer.from(h, 'hex')), encUint(i)]);
export const vkeyWitness = (vk, sig = 7) => encArray([encBytes(vk), encBytes(H(sig, 64))]);
// A multi-asset written as given: [[policy hex, [[name hex, qty], ...]], ...],
// repeats and zeros included.
export const multiAsset = (pairs) => encMap(pairs.map(([p, names]) => [encBytes(Buffer.from(p, 'hex')), encMap(names.map(([n, q]) => [encBytes(Buffer.from(n, 'hex')), encInt(q)]))]));
export const arrayOut = (address, value) => encArray([encBytes(address), value]);
export const coinOut = (address, coin) => arrayOut(address, encUint(coin));

// The resolved outputs the cases spend, as the history reader's rows hold
// them (history/wallet.mjs lifeRow).
export const row = (o) => ({ txOutId: 0, createdTx: 1, consumedTx: null, scriptPay: false, dataHash: null, inlineDatumId: null, refScriptId: null, assets: [], ...o, ref: `${o.txHash}#${o.index}` });
export const RESOLVED = {
  A: row({ txHash: TXA, index: 0, coin: 10n * ADA, address: text(WALLET_ADDR), paymentCred: K, stakeAddressId: 1 }),
  B: row({ txHash: TXB, index: 3, coin: 1500000n, address: text(OTHER_ADDR), paymentCred: OTHER_PAY, stakeAddressId: 2 }),
  C: row({ txHash: TXC, index: 1, coin: 5n * ADA, address: text(WALLET_ADDR), paymentCred: K, stakeAddressId: 1 }),
  R: row({ txHash: TXR, index: 0, coin: 3n * ADA, address: text(OTHER_ADDR), paymentCred: OTHER_PAY, stakeAddressId: 2 })
};
const outRow = (index, coin, addr, assets = []) => row({ txHash: 'x', index, coin, address: text(addr), paymentCred: addr === WALLET_ADDR ? K : OTHER_PAY, stakeAddressId: addr === WALLET_ADDR ? 1 : 2, assets });

// A pointer address's variable-length integer (seven bits a byte, the high
// bit on every byte but the last), as long as `bytes` asks when it is given.
export function varint(v, bytes = 0) {
  const out = [Number(v & 0x7fn)];
  for (let x = v >> 7n; x > 0n || out.length < bytes; x >>= 7n) out.unshift(Number(x & 0x7fn) | 0x80);
  return Buffer.from(out);
}

// Metadata whose one label holds a list nested `levels` deep around a 0.
export function nestedMetadata(levels) {
  return Buffer.concat([Buffer.from([0xa1]), encUint(674), Buffer.alloc(levels, 0x81), Buffer.from([0x00])]);
}

// Native scripts nested as [1, [script]] (all-of one script) `levels` deep
// around one key-hash script.
export function nestedNativeScript(levels) {
  const open = Buffer.from([0x82, 0x01, 0x81]);
  const leaf = encArray([encUint(0), encBytes(H(0x33, 28))]);
  return Buffer.concat([...Array(levels).fill(open), leaf]);
}

// One case: the transaction's parts and the db-sync rows. `pay` is the
// requested output's bytes (2 ADA to the other party unless a case sets it),
// `payRow` its db-sync row, `inputs` the body inputs (A unless set), `extra`
// raw body fields by number, `wits` the witness-set entries after key 0,
// `vkeys` key 0's items, `changeIn` the coin the change receives beyond the
// wallet input less the payment and fee.
function spend({ inputs = [input(TXA, 0)], consumed = [`${TXA}#0`], pay = coinOut(OTHER_ADDR, 2n * ADA), payRow = outRow(0, 2n * ADA, OTHER_ADDR), extra = {}, wits = [], vkeys = [vkeyWitness(VK)], changeIn = 0n, fee = FEE, aux = null, withdrawals = [], mints = [], deposit = 0, isValid = true, changeAssets = [], changeValue = null, rawFields = null, witnessMap = null }) {
  const changeCoin = 10n * ADA - 2n * ADA - fee + changeIn;
  const change = changeValue ? arrayOut(WALLET_ADDR, changeValue) : coinOut(WALLET_ADDR, changeCoin);
  const pairs = rawFields || [
    [encUint(0), encArray(inputs)],
    [encUint(1), encArray([pay, change])],
    [encUint(2), encUint(fee)]
  ];
  if (aux) pairs.push([encUint(7), encBytes(blake2b256(aux))]);
  for (const k of Object.keys(extra).map(Number).sort((a, b) => a - b)) pairs.push([encUint(k), extra[k]]);
  pairs.sort((a, b) => a[0][0] - b[0][0]);
  const wpairs = witnessMap || [...(vkeys === null ? [] : [[encUint(0), encArray(vkeys)]]), ...wits.map(([k, v]) => [encUint(k), v])];
  const tx = assembleTx({ body: encMap(pairs), wits: encMap(wpairs), aux, isValid, alonzo: true });
  const outputs = isValid ? new Map([[0, payRow], [1, outRow(1, changeCoin, WALLET_ADDR, changeAssets)]]) : new Map();
  return { tx, consumed, outputs, withdrawals, mints, deposit, fee };
}

const cert = (kind, ...items) => encArray([encUint(kind), ...items]);
const stakeCred = encArray([encUint(0), encBytes(STAKE)]);
const DELEGATION = cert(2, stakeCred, encBytes(H(0x71, 28)));
// A pool registration (kind 3) with the given owners (key hashes as bytes
// items), no relay and no metadata.
export const OWNER1 = encBytes(H(0x83, 28));
export const OWNER2 = encBytes(H(0x84, 28));
export const poolRegistration = (owners, margin = encTag(30, encArray([encUint(1), encUint(100)]))) => cert(3, encBytes(H(0x81, 28)), encBytes(H(0x82, 32)), encUint(500n * ADA), encUint(340n * ADA), margin, encBytes(REWARD), encArray(owners), encArray([]), Buffer.from([0xf6]));
const OVERLONG_POINTER = Buffer.concat([Buffer.from([0x40]), Buffer.from(OTHER_PAY, 'hex'), varint((1n << 70n) + 5n), Buffer.from([0x02, 0x03, 0xde, 0xad])]);
export const NORMALIZED_POINTER = Buffer.concat([Buffer.from([0x40]), Buffer.from(OTHER_PAY, 'hex'), Buffer.from([0x05, 0x02, 0x03])]);
const PLUTUS_V1 = encBytes(H(0x4d, 40));
const DATUM = encInt(42);
const BOOTSTRAP = encArray([encBytes(VK_OTHER), encBytes(H(0x08, 64)), encBytes(H(0x09, 32)), encBytes(Buffer.from([0xa0]))]);
const NATIVE = encArray([encUint(0), encBytes(H(0x33, 28))]);
const metadata = (pairs) => encMap(pairs.map(([label, v]) => [encUint(label), encText(v)]));
const redeemer = (tag, index, mem, steps) => encArray([encUint(tag), encUint(index), encInt(1), encArray([encUint(mem), encUint(steps)])]);

// The cases. `at2261da5` is the outcome the source report's table gives for
// the code before the fix: `history` 'passes' or the error the history stage
// stops with, `replay` what the kit then writes. `conway` is whether Conway's
// decoder accepts the shape as written ('rejects' or 'accepts'). `refusal`
// marks an intent the kit refuses after the fix, with its reason.
export const SHAPES = [
  { id: '1', name: 'body 4, certificates, present and empty', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies body 4' }, build: () => spend({ extra: { 4: encArray([]) } }) },
  { id: '2', name: 'body 5, withdrawals, present and empty', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies body 5' }, build: () => spend({ extra: { 5: encMap([]) } }) },
  { id: '3a', name: 'body 9, mint, present and empty', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies body 9' }, build: () => spend({ extra: { 9: encMap([]) } }) },
  { id: '3b', name: 'body 9 with a mint entry of quantity 0', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies body 9' }, build: () => spend({ extra: { 9: multiAsset([[POLICY, [['01', 0n]]]]) } }) },
  { id: '3c', name: 'body 9 with a policy whose asset map is empty', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies body 9' }, build: () => spend({ extra: { 9: multiAsset([[POLICY, []]]) } }) },
  { id: '4', name: 'body 13, collateral inputs, present and empty', conway: 'rejects', at2261da5: { history: /rebuild: collateral inputs/, replay: null }, build: () => spend({ extra: { 13: encArray([]) } }) },
  { id: '4b', name: 'body 13 present and empty beside a total collateral', conway: 'rejects', at2261da5: { history: 'passes', replay: 'leaves collateral out' }, build: () => spend({ extra: { 13: encArray([]), 17: encUint(0) } }) },
  { id: '5', name: 'body 14, required signers, present and empty', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies body 14' }, build: () => spend({ extra: { 14: encArray([]) } }) },
  { id: '6', name: 'body 18, reference inputs, present and empty, with no other fixed part', conway: 'rejects', at2261da5: { history: /rebuild: reference inputs/, replay: null }, build: () => spend({ extra: { 18: encArray([]) } }) },
  { id: '6b', name: 'body 18 present and empty beside another fixed part', conway: 'rejects', at2261da5: { history: 'passes', replay: 'drops body 18' }, build: () => spend({ extra: { 3: encUint(5000), 18: encArray([]) } }) },
  { id: '7', name: 'witness key 4, Plutus data, present and empty', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies witness 4 and writes field 11' }, build: () => spend({ wits: [[4, encArray([])]] }) },
  { id: '8a', name: 'body 0 with a duplicate input', conway: 'rejects', at2261da5: { history: /consumed inputs differ from the transaction's body inputs/, replay: null }, build: () => spend({ inputs: [input(TXA, 0), input(TXA, 0)] }) },
  {
    id: '8b',
    name: 'body 13 with a duplicate input in a phase-2-invalid transaction',
    conway: 'rejects',
    at2261da5: { history: /consumed inputs differ from the transaction's collateral inputs/, replay: null },
    build: () => {
      const s = spend({ inputs: [input(TXB, 3)], consumed: [`${TXA}#0`], extra: { 13: encArray([input(TXA, 0), input(TXA, 0)]) }, isValid: false });
      return { ...s, fee: 10n * ADA };
    }
  },
  { id: '8c', name: 'body 14 with a duplicate required signer', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies body 14' }, build: () => spend({ extra: { 14: encArray([encBytes(Buffer.from(K, 'hex')), encBytes(Buffer.from(K, 'hex'))]) } }) },
  { id: '8d', name: 'body 18 with a duplicate reference input', conway: 'rejects', at2261da5: { history: 'passes', replay: 'writes body 18 with the duplicate' }, build: () => spend({ extra: { 18: encArray([input(TXR, 0), input(TXR, 0)]) } }) },
  { id: '8e', name: 'witness key 0 with a duplicate vkey witness', conway: 'accepts', at2261da5: { history: 'passes', replay: 'keeps it' }, build: () => spend({ vkeys: [vkeyWitness(VK), vkeyWitness(VK)] }) },
  { id: '8f', name: 'witness key 3 with a duplicate Plutus V1 script', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies witness 3' }, build: () => spend({ wits: [[3, encArray([PLUTUS_V1, PLUTUS_V1])]] }) },
  { id: '8g', name: 'witness key 1 with a duplicate native script', conway: 'accepts', at2261da5: { history: 'passes', replay: 'copies witness 1' }, build: () => spend({ wits: [[1, encArray([NATIVE, NATIVE])]] }) },
  { id: '8h', name: 'witness key 4 with a duplicate datum', conway: 'accepts', at2261da5: { history: 'passes', replay: 'copies witness 4' }, build: () => spend({ wits: [[4, encArray([DATUM, DATUM])]] }) },
  { id: '8i', name: 'witness key 2 with a duplicate bootstrap witness', conway: 'accepts', at2261da5: { history: 'passes', replay: 'copies witness 2' }, build: () => spend({ wits: [[2, encArray([BOOTSTRAP, BOOTSTRAP])]] }) },
  { id: '9a', name: 'a requested output with an asset of quantity 0', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies the output' }, build: () => spend({ pay: arrayOut(OTHER_ADDR, encArray([encUint(2n * ADA), multiAsset([[POLICY, [['01', 0n]]]])])) }) },
  { id: '9b', name: 'a requested output with an empty asset map under a policy', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies the output' }, build: () => spend({ pay: arrayOut(OTHER_ADDR, encArray([encUint(2n * ADA), multiAsset([[POLICY, []]])])) }) },
  { id: '9c', name: 'a requested output whose value is [coin, {}]', conway: 'accepts', at2261da5: { history: 'passes', replay: 'copies the output' }, build: () => spend({ pay: arrayOut(OTHER_ADDR, encArray([encUint(2n * ADA), encMap([])])) }) },
  {
    id: '9d',
    name: 'a collateral return whose value is [coin, {}]',
    conway: 'accepts',
    at2261da5: { history: 'passes', replay: 'leaves collateral out' },
    build: () => spend({ extra: { 13: encArray([input(TXC, 1)]), 16: arrayOut(WALLET_ADDR, encArray([encUint(4500000n), encMap([])])), 17: encUint(500000n) } })
  },
  { id: '10', name: 'a withdrawal of 0 lovelace', conway: 'accepts', at2261da5: { history: 'passes', replay: 'copies body 5' }, build: () => spend({ extra: { 5: encMap([[encBytes(REWARD), encUint(0)]]) }, withdrawals: [{ account: hexOf(REWARD), coin: 0n }] }) },
  { id: 'F1-0', name: 'witness key 0 present and empty', conway: 'rejects', at2261da5: { history: 'passes', replay: 'writes the kit\'s own key 0' }, build: () => spend({ vkeys: [] }) },
  { id: 'F1-1', name: 'witness key 1 present and empty', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies witness 1' }, build: () => spend({ wits: [[1, encArray([])]] }) },
  { id: 'F1-2', name: 'witness key 2 present and empty', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies witness 2' }, build: () => spend({ wits: [[2, encArray([])]] }) },
  { id: 'F1-3', name: 'witness key 3 present and empty', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies witness 3' }, build: () => spend({ wits: [[3, encArray([])]] }) },
  { id: 'F1-5', name: 'witness key 5 present and empty', conway: 'rejects', at2261da5: { history: 'passes', replay: 'writes an empty key 5 and field 11' }, build: () => spend({ wits: [[5, encArray([])]] }) },
  { id: 'F1-6', name: 'witness key 6 present and empty', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies witness 6' }, build: () => spend({ wits: [[6, encArray([])]] }) },
  {
    id: 'F2-w',
    name: 'withdrawals with a repeated reward account',
    conway: 'rejects',
    at2261da5: { history: /withdrawals differ from db-sync's/, replay: null },
    build: () => spend({ extra: { 5: encMap([[encBytes(REWARD), encUint(3n * ADA)], [encBytes(REWARD), encUint(ADA)]]) }, withdrawals: [{ account: hexOf(REWARD), coin: ADA }], changeIn: ADA })
  },
  { id: 'F2-m', name: 'a mint with a repeated policy', conway: 'rejects', at2261da5: { history: /mints differ from db-sync's/, replay: null }, build: () => spend({ extra: { 9: multiAsset([[POLICY, [['01', 5n]]], [POLICY, [['01', 0n]]]]) } }) },
  {
    id: 'F2-o',
    name: 'a requested output whose multi-asset repeats a policy',
    conway: 'rejects',
    at2261da5: { history: /output 0 differs from db-sync's/, replay: null },
    build: () => {
      const s = spend({ pay: arrayOut(OTHER_ADDR, encArray([encUint(2n * ADA), multiAsset([[POLICY, [['01', 1n]]], [POLICY, [['02', 2n]]]])])), payRow: outRow(0, 2n * ADA, OTHER_ADDR, [{ policy: POLICY, name: '02', qty: 2n }]) });
      return { ...s, resolved: { A: { ...RESOLVED.A, assets: [{ policy: POLICY, name: '02', qty: 2n }] } } };
    }
  },
  { id: 'F2-a', name: 'metadata with a repeated label', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies the auxiliary data' }, build: () => spend({ aux: metadata([[674, 'first'], [674, 'last']]) }) },
  { id: 'F3', name: 'a certificate listed twice', conway: 'rejects', refusal: /certificate .*twice|repeat/, at2261da5: { history: 'passes', replay: 'copies body 4' }, build: () => spend({ extra: { 4: encArray([DELEGATION, DELEGATION]) } }) },
  { id: 'F4-5', name: 'a genesis delegation certificate (kind 5)', conway: 'rejects', refusal: /kind 5/, at2261da5: { history: 'passes', replay: 'copies body 4' }, build: () => spend({ extra: { 4: encArray([cert(5, encBytes(H(0x21, 28)), encBytes(H(0x22, 28)), encBytes(H(0x23, 32)))]) } }) },
  { id: 'F4-6', name: 'a MIR certificate (kind 6)', conway: 'rejects', refusal: /kind 6/, at2261da5: { history: 'passes', replay: 'copies body 4' }, build: () => spend({ extra: { 4: encArray([cert(6, encArray([encUint(0), encMap([[stakeCred, encInt(ADA)]])]))]) } }) },
  { id: 'F5', name: 'body 6, a protocol parameter update', conway: 'rejects', refusal: /body field 6/, at2261da5: { history: 'passes', replay: 'refused' }, build: () => spend({ extra: { 6: encArray([encMap([]), encUint(300)]) } }) },
  {
    id: 'F6-t',
    name: 'a requested output at a base address with trailing bytes',
    conway: 'rejects',
    at2261da5: { history: /base address of 59 bytes/, replay: null },
    build: () => spend({ pay: coinOut(Buffer.concat([OTHER_ADDR, Buffer.from([0xde, 0xad])]), 2n * ADA) })
  },
  {
    id: 'F6-p',
    name: 'a requested output at a pointer address whose slot is beyond 32 bits',
    conway: 'rejects',
    at2261da5: { history: 'passes', replay: 'copies the output' },
    build: () => {
      const ptr = Buffer.concat([Buffer.from([0x40]), Buffer.from(OTHER_PAY, 'hex'), Buffer.from([0x90, 0x80, 0x80, 0x80, 0x00, 0x02, 0x03])]);
      return spend({ pay: coinOut(ptr, 2n * ADA), payRow: { ...outRow(0, 2n * ADA, OTHER_ADDR), address: text(Buffer.concat([Buffer.from([0x40]), Buffer.from(OTHER_PAY, 'hex'), Buffer.from([0x00, 0x00, 0x00])])) } });
    }
  },
  {
    id: 'F6-w',
    name: 'a requested output at a pointer address whose slot takes 11 bytes and wraps at 64 bits, then bytes after the pointer',
    conway: 'rejects',
    at2261da5: { history: 'passes', replay: 'copies the output' },
    build: () => spend({ pay: coinOut(OVERLONG_POINTER, 2n * ADA), payRow: { ...outRow(0, 2n * ADA, OTHER_ADDR), address: text(NORMALIZED_POINTER) } })
  },
  { id: 'F8', name: 'a pool registration that lists an owner twice', conway: 'rejects', at2261da5: { history: 'passes', replay: 'copies body 4' }, build: () => spend({ extra: { 4: encArray([poolRegistration([OWNER1, OWNER1])]) } }) },
  {
    id: 'F3-p',
    name: 'two pool registrations whose owner lists differ only in order',
    conway: 'rejects',
    refusal: /certificate listed twice/,
    at2261da5: { history: 'passes', replay: 'copies body 4' },
    build: () => spend({ extra: { 4: encArray([poolRegistration([OWNER1, OWNER2]), poolRegistration([OWNER2, OWNER1])]) } })
  },
  {
    id: 'F7',
    name: 'two redeemers with the same pointer',
    conway: 'accepts',
    at2261da5: { history: 'passes', replay: 'sums both redeemers into the script fee' },
    build: () => spend({ extra: { 13: encArray([input(TXC, 1)]) }, wits: [[5, encArray([redeemer(0, 0, 1000, 2000000), redeemer(0, 0, 3000, 5000000)])]] })
  },
  {
    id: 'deep',
    name: 'a native script nested 5,300 levels deep as [1, [script]]',
    conway: 'accepts',
    at2261da5: { history: /Maximum call stack size exceeded/, replay: null },
    build: () => spend({ wits: [[1, encArray([nestedNativeScript(5300)])]], fee: ADA })
  },
  {
    id: 'deep-md',
    name: 'metadata nested 15,000 levels deep',
    conway: 'accepts',
    at2261da5: { history: /Maximum call stack size exceeded/, replay: null },
    build: () => spend({ aux: nestedMetadata(15000), fee: ADA })
  }
];

// A spend built as the cases are, from the same options: the baseline a
// case's shape is compared against.
export const plainSpend = (o = {}) => spend(o);

export const shape = (id) => {
  const s = SHAPES.find((x) => x.id === id);
  if (!s) throw new Error(`no shape ${id}`);
  return s;
};

// The bundle history/intent.mjs spendEvent reads, for a built case, with the
// decoder of the code under test (`decodeTx`).
export function bundleOf(decodeTx, c) {
  const d = decodeTx(c.tx);
  return {
    id: 10,
    tx: d,
    row: { hash: d.hash, size: d.size, fee: String(c.fee), deposit: String(c.deposit), treasury_donation: '0', slot_no: 100, time: 1000, block_index: 0, epoch_no: 300, block_no: 5 },
    consumed: c.consumed,
    outputs: c.outputs,
    withdrawals: c.withdrawals,
    mints: c.mints,
    ep: { protocol_major: 8, min_fee_a: 44, min_fee_b: 155381, key_deposit: '2000000', pool_deposit: '500000000' }
  };
}

// The history context and wallet for a case.
export function contextOf(CSL, settings, c = {}) {
  const rows = { ...RESOLVED, ...(c.resolved || {}) };
  const resolved = new Map(Object.values(rows).map((r) => [r.ref, r]));
  const ctx = { CSL, settings, params: { coinsPerUtxoByte: '4310', priceMem: ['577', '10000'], priceStep: ['721', '10000000'], minFeeRefScriptCostPerByte: ['15', '1'] }, resolved, datums: new Map(), scripts: new Map(), nativeRefs: new Map() };
  const w = { saId: 1, franken: new Set(), holdStart: new Map(), holdEnd: new Map(), holdBefore: () => new Map() };
  return { ctx, w };
}

export { hexOf, head };
