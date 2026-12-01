// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// Synthetic spends whose observed transaction carries a vkey witness by one
// of the wallet's payment keys that pays no input the transaction spent, and
// the wallet state a replay of each starts from, in which an arm's inputs or
// collateral use that key. Made-up keys, hashes and addresses only. The
// wallet holds two payment keys under one stake key: K (WALLET_ADDR), which
// pays the spent input, and K2 (WALLET_ADDR2), which pays nothing the
// transaction spends.
//
//   a   a Plutus spend whose collateral is the wallet's UTxO at K2
//   b   K2 signs for no ledger reason
//   c   K2 is a required signer (body field 14)
//   d   K2 signs a native-script minting policy
//
// Beside them, the needed key cases the fix names: K2 as a withdrawal's
// reward account, a certificate's credential and a voter, a non-wallet input
// at K2 (the key's enterprise address), and a native script by reference.
// And dK: the observed spend at K mints under the native policy [0, K], so K
// is needed whatever the inputs although it pays the spent input; a replay
// that holds no UTxO at K must still write K's witness.
//
// The cases import only the CBOR encoders and the transaction assembler, and
// the pre-Conway shapes' builders, whose behavior the fix does not change, so
// the same cases run against the code before the fix.

import { encUint, encInt, encBytes, encArray, encMap } from '../../src/history/cbor.mjs';
import { blake2b224, blake2b256 } from '../../src/history/blake2b.mjs';
import { encode as bech32encode } from '../../src/history/bech32.mjs';
import * as S from './pre-conway-shapes.mjs';

const ADA = S.ADA;
const H = (byte, n) => Buffer.alloc(n, byte);
const hex = (b) => Buffer.from(b).toString('hex');
export const text = (addr) => bech32encode('addr_test', addr);

export const STAKE = S.REWARD.subarray(1);
export const VK2 = H(0x42, 32);
export const K2 = hex(blake2b224(VK2));
export const WALLET_ADDR2 = S.base(K2, STAKE);
// K2's enterprise address: the wallet's key under no stake credential, so
// not the wallet's output by its stake key.
export const ENTERPRISE2 = Buffer.concat([Buffer.from([0x60]), Buffer.from(K2, 'hex')]);
export const PAYMENT_KEYS = Object.freeze([S.K, K2]);

const PLUTUS = H(0x4d, 40);
const SCRIPT_HASH = hex(blake2b224(Buffer.concat([Buffer.from([0x01]), PLUTUS])));
const SCRIPT_ADDR = Buffer.concat([Buffer.from([0x10]), Buffer.from(SCRIPT_HASH, 'hex'), H(0x62, 28)]);
export const NATIVE = encArray([encUint(0), encBytes(Buffer.from(K2, 'hex'))]);
export const NATIVE_POLICY = hex(blake2b224(Buffer.concat([Buffer.from([0x00]), NATIVE])));

export const TXD = 'e1'.repeat(32);
export const TXS = 'f1'.repeat(32);
export const TXE = 'e2'.repeat(32);
export const TXN = 'e3'.repeat(32);
export const ROWS = {
  // The wallet's UTxO at K2, the observed collateral of case a.
  D: S.row({ txHash: TXD, index: 0, coin: 5n * ADA, address: text(WALLET_ADDR2), paymentCred: K2, stakeAddressId: 1 }),
  // A script input of another party.
  S: S.row({ txHash: TXS, index: 0, coin: 3n * ADA, address: text(SCRIPT_ADDR), paymentCred: SCRIPT_HASH, scriptPay: true, stakeAddressId: 2 }),
  // An output at K2's enterprise address: not the wallet's by its stake key.
  E: S.row({ txHash: TXE, index: 0, coin: 3n * ADA, address: text(ENTERPRISE2), paymentCred: K2, stakeAddressId: null }),
  // A reference input of another party carrying K2's native script.
  N: S.row({ txHash: TXN, index: 0, coin: 3n * ADA, address: text(S.OTHER_ADDR), paymentCred: '77'.repeat(28), stakeAddressId: 2, refScriptId: 9 })
};

const vk = S.vkeyWitness(S.VK);
const vk2 = S.vkeyWitness(VK2, 8);
const redeemer = (tag, index) => encArray([encUint(tag), encUint(index), encInt(1), encArray([encUint(1000), encUint(2000000)])]);
const minted = S.multiAsset([[NATIVE_POLICY, [['01', 1n]]]]);
const mintRow = [{ policy: NATIVE_POLICY, name: '01', qty: 1n }];
const credential = encArray([encUint(0), encBytes(Buffer.from(K2, 'hex'))]);
export const NATIVE_K = encArray([encUint(0), encBytes(Buffer.from(S.K, 'hex'))]);
export const NATIVE_POLICY_K = hex(blake2b224(Buffer.concat([Buffer.from([0x00]), NATIVE_K])));
const mintedK = S.multiAsset([[NATIVE_POLICY_K, [['01', 1n]]]]);
const mintRowK = [{ policy: NATIVE_POLICY_K, name: '01', qty: 1n }];
const REWARD2 = Buffer.concat([Buffer.from([0xe0]), Buffer.from(K2, 'hex')]);

// `needed`: whether every arm needs a witness by the case's key whatever it
// selects; `neededKey`: that key (K2, or K for dK); `witnessed`: the wallet
// keys whose witness the observed transaction carries; `script`: whether the
// spend runs a Plutus script.
export const CASES = [
  {
    id: 'a',
    name: 'a Plutus spend whose collateral is the wallet\'s UTxO at another of its addresses',
    needed: false,
    script: true,
    build: () => ({
      ...S.plainSpend({
        inputs: [S.input(S.TXA, 0), S.input(TXS, 0)],
        consumed: [`${S.TXA}#0`, `${TXS}#0`],
        changeIn: 3n * ADA,
        fee: 400000n,
        extra: { 11: encBytes(H(0x11, 32)), 13: encArray([S.input(TXD, 0)]) },
        wits: [[3, encArray([encBytes(PLUTUS)])], [5, encArray([redeemer(0, 1)])]],
        vkeys: [vk, vk2]
      }),
      resolved: { D: ROWS.D, S: ROWS.S }
    })
  },
  { id: 'b', name: 'a wallet key that signed for no ledger reason', needed: false, script: false, build: () => S.plainSpend({ vkeys: [vk, vk2] }) },
  { id: 'c', name: 'a required signer that is a wallet payment key', needed: true, neededKey: K2, script: false, build: () => S.plainSpend({ extra: { 14: encArray([encBytes(Buffer.from(K2, 'hex'))]) }, vkeys: [vk, vk2] }) },
  {
    id: 'd',
    name: 'a native-script minting policy signed by a wallet payment key',
    needed: true,
    neededKey: K2,
    script: false,
    build: () => ({
      ...S.plainSpend({ extra: { 9: minted }, wits: [[1, encArray([NATIVE])]], vkeys: [vk, vk2], changeValue: encArray([encUint(10n * ADA - 2n * ADA - S.FEE), minted]), changeAssets: mintRow }),
      mints: mintRow
    })
  },
  {
    id: 'w',
    name: 'a withdrawal from a reward account whose key is a wallet payment key',
    needed: true,
    neededKey: K2,
    script: false,
    build: () => S.plainSpend({ extra: { 5: encMap([[encBytes(REWARD2), encUint(ADA)]]) }, withdrawals: [{ account: hex(REWARD2), coin: ADA }], changeIn: ADA, vkeys: [vk, vk2] })
  },
  {
    id: 'cert',
    name: 'a delegation certificate whose credential is a wallet payment key',
    needed: true,
    neededKey: K2,
    script: false,
    build: () => S.plainSpend({ extra: { 4: encArray([encArray([encUint(2), credential, encBytes(H(0x71, 28))])]) }, vkeys: [vk, vk2] })
  },
  {
    id: 'reg',
    name: 'a registration without a deposit, whose credential needs no witness',
    needed: false,
    script: false,
    build: () => S.plainSpend({ extra: { 4: encArray([encArray([encUint(0), credential])]) }, vkeys: [vk, vk2], changeIn: -2000000n, deposit: 2000000 })
  },
  {
    id: 'vote',
    name: 'a vote by a DRep whose key is a wallet payment key',
    needed: true,
    neededKey: K2,
    script: false,
    build: () => S.plainSpend({ extra: { 19: encMap([[encArray([encUint(2), encBytes(Buffer.from(K2, 'hex'))]), encMap([[encArray([encBytes(H(0x91, 32)), encUint(0)]), encArray([encUint(1), Buffer.from([0xf6])])]])]]) }, vkeys: [vk, vk2] })
  },
  {
    id: 'enterprise',
    name: 'a non-wallet input at a wallet payment key\'s enterprise address',
    needed: true,
    neededKey: K2,
    script: false,
    build: () => ({
      ...S.plainSpend({ inputs: [S.input(S.TXA, 0), S.input(TXE, 0)], consumed: [`${S.TXA}#0`, `${TXE}#0`], changeIn: 3n * ADA, vkeys: [vk, vk2] }),
      resolved: { E: ROWS.E }
    })
  },
  {
    id: 'refnative',
    name: 'a native-script minting policy by reference, signed by a wallet payment key',
    needed: true,
    neededKey: K2,
    script: false,
    build: () => ({
      ...S.plainSpend({ extra: { 9: minted, 18: encArray([S.input(TXN, 0)]) }, vkeys: [vk, vk2], changeValue: encArray([encUint(10n * ADA - 2n * ADA - S.FEE), minted]), changeAssets: mintRow }),
      mints: mintRow,
      resolved: { N: ROWS.N },
      scripts: new Map([[9, { type: 'timelock', bytes: NATIVE, hash: NATIVE_POLICY }]]),
      nativeRefs: new Map([[`${TXN}#0`, hex(NATIVE)]])
    })
  },
  {
    id: 'dK',
    name: 'a native-script minting policy signed by the key of the spent input',
    needed: true,
    neededKey: S.K,
    witnessed: [S.K],
    script: false,
    build: () => ({
      ...S.plainSpend({ extra: { 9: mintedK }, wits: [[1, encArray([NATIVE_K])]], vkeys: [vk], changeValue: encArray([encUint(10n * ADA - 2n * ADA - S.FEE), mintedK]), changeAssets: mintRowK }),
      mints: mintRowK
    })
  }
];

// The wallet keys whose witness a case's observed transaction carries.
export const witnessedKeys = (c) => c.witnessed || [S.K, K2];

export const walletCase = (id) => {
  const c = CASES.find((x) => x.id === id);
  if (!c) throw new Error(`no case ${id}`);
  return c;
};

// The history context and wallet for a case: the pre-Conway shapes' context
// with the case's rows, and the wallet's payment keys (history/history.mjs
// gives them from the wallet's outputs).
export function walletContextOf(CSL, settings, c, { paymentKeys = PAYMENT_KEYS } = {}) {
  const { ctx, w } = S.contextOf(CSL, settings, c);
  if (c.scripts) ctx.scripts = c.scripts;
  if (c.nativeRefs) ctx.nativeRefs = c.nativeRefs;
  return { ctx, w: { ...w, paymentKeys: new Set(paymentKeys) } };
}

// The wallet's UTxOs a replay starts from (`hexOf(blake2b256(label))#0`), as
// { label, address, coin }: for a script spend, one at K the arm selects and
// the 5-ADA UTxO at K2 that the ledger rule sets aside as collateral; for
// any other, one at K2 alone, which every arm must select.
export function replayStart(c) {
  return c.script
    ? [{ label: 'wallet utxo at K', address: S.WALLET_ADDR, coin: 20n * ADA }, { label: 'wallet utxo at K2', address: WALLET_ADDR2, coin: 5n * ADA }]
    : [{ label: 'wallet utxo at K2', address: WALLET_ADDR2, coin: 50n * ADA }];
}

// For a case that needs a key whatever the inputs, a start in which the arm
// holds no UTxO at that key: one at the wallet's other key, so that no arm
// can cover the needed key by selecting from it.
export function startWithoutNeededKey(c) {
  if (!c.needed) throw new Error(`case ${c.id} needs no key whatever its inputs`);
  return c.neededKey === K2 ? [{ label: 'wallet utxo at K', address: S.WALLET_ADDR, coin: 50n * ADA }] : [{ label: 'wallet utxo at K2', address: WALLET_ADDR2, coin: 50n * ADA }];
}
export const refOfLabel = (label) => `${hex(blake2b256(Buffer.from(label)))}#0`;
