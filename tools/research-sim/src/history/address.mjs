// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// Address bytes as CIP-19 lays them out ("Binary format"): a header byte whose
// bits 7..4 are the header type and bits 3..0 the network tag, then the
// payload. Types 0 to 3 are base addresses (a 28-byte payment part, then a
// 28-byte delegation part), 4 and 5 pointer addresses (a payment part, then
// three variable-length unsigned integers), 6 and 7 enterprise addresses (a
// payment part only), 8 a Byron address (CBOR, encoded in Base58 as text), 14
// and 15 reward addresses (a 28-byte stake credential). Odd types 1, 3, 5 and
// 7 carry a script payment part ("Payment part"); types 2 and 3 a script
// delegation part.
//
// cardano-db-sync writes an output's address as text: Bech32 for Shelley
// addresses and Base58 for Byron addresses (doc/schema.md, tx_out.address, at
// tag 13.7.3.0, commit 8a2cd5f360523afc3567a0e4774ac269cd1b5516).

import { decode as bech32decode, encode as bech32encode } from './bech32.mjs';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function base58decode(s) {
  let n = 0n;
  for (const ch of s) {
    const d = B58.indexOf(ch);
    if (d < 0) throw new Error('base58: bad character');
    n = n * 58n + BigInt(d);
  }
  const bytes = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  for (const ch of s) {
    if (ch !== '1') break;
    bytes.unshift(0);
  }
  return Buffer.from(bytes);
}

// The bytes of an address given as db-sync text.
export function addressBytes(text) {
  if (/^(addr|addr_test)1/.test(text)) return bech32decode(text).bytes;
  return base58decode(text);
}

export function addressText(bytes, network) {
  const type = bytes[0] >> 4;
  if (type === 8) throw new Error('Byron addresses are written in Base58; take the text from db-sync');
  if (type === 14 || type === 15) return bech32encode(network === 'mainnet' ? 'stake' : 'stake_test', bytes);
  return bech32encode(network === 'mainnet' ? 'addr' : 'addr_test', bytes);
}

// { type, network, paymentKind ('key' | 'script' | null), payment (hex | null),
//   stakeKind ('key' | 'script' | 'pointer' | null), stake (hex | null) }
export function parseAddress(bytes) {
  const b = Buffer.from(bytes);
  if (!b.length) throw new Error('empty address');
  const type = b[0] >> 4;
  const out = { type, network: b[0] & 15, paymentKind: null, payment: null, stakeKind: null, stake: null };
  if (type <= 7) {
    if (b.length < 29) throw new Error(`address type ${type} shorter than its payment part`);
    out.paymentKind = type % 2 === 1 ? 'script' : 'key';
    out.payment = b.subarray(1, 29).toString('hex');
    if (type <= 3) {
      if (b.length !== 57) throw new Error(`base address of ${b.length} bytes`);
      out.stakeKind = type === 2 || type === 3 ? 'script' : 'key';
      out.stake = b.subarray(29, 57).toString('hex');
    } else if (type <= 5) {
      out.stakeKind = 'pointer';
    } else if (b.length !== 29) {
      throw new Error(`enterprise address of ${b.length} bytes`);
    }
  } else if (type === 8) {
    out.network = null;
  } else if (type === 14 || type === 15) {
    if (b.length !== 29) throw new Error(`reward address of ${b.length} bytes`);
    out.stakeKind = type === 15 ? 'script' : 'key';
    out.stake = b.subarray(1, 29).toString('hex');
  } else {
    throw new Error(`unknown address header type ${type}`);
  }
  return out;
}

// A reward address (CIP-19, "Stake Addresses"): header 0xe0 | network for a
// key hash, 0xf0 | network for a script hash, then the 28-byte credential.
export function rewardAddress(kind, hashHex, networkTag) {
  const header = ((kind === 'script' ? 15 : 14) << 4) | networkTag;
  return Buffer.concat([Buffer.from([header]), Buffer.from(hashHex, 'hex')]);
}

// An output's address as the ledger keeps it, and as Conway's decoder would
// take it (cardano-ledger, libs/cardano-ledger-core/src/Cardano/Ledger/
// Address.hs:459-496, fromCborBothAddr). Before protocol version 7 the
// decoder reads a Shelley address's parts and crops whatever follows them
// from the bytes it stores (fromCborBackwardsBothAddr); at 7 and 8 bytes
// after the parts fail, and from 9 so does a pointer whose slot is not a
// 32-bit value or whose transaction or certificate index is not a 16-bit one
// (decodePtr, :762-768, with the length checks of decodeVariableLengthWord16
// and Word32, :823-860); below 9 such a pointer is normalized to slot 0,
// index 0, certificate 0 (mkPtrNormalized, Credential.hs:263-269). A pointer
// is three variable-length integers, seven bits a byte, the high bit set on
// every byte but the last. Below 9 each is read as the ledger's lenient
// decoder reads it, from any number of bytes into a 64-bit word that wraps
// (decodeVariableLengthWord64, :869-875, shifting a Word64 left by seven bits
// a byte), so an over-long integer still ends where the ledger's ends.
const POINTER_LIMITS = [{ bytes: 5, mask: 0b11110000 }, { bytes: 3, mask: 0b11111100 }, { bytes: 3, mask: 0b11111100 }];
const WORD64 = (1n << 64n) - 1n;

// The three integers of a pointer at byte i, or null when the bytes end
// before the third does.
function readPointer(b, i) {
  const parts = [];
  for (let k = 0; k < 3; k++) {
    const start = i;
    let v = 0n;
    for (;;) {
      if (i >= b.length) return null;
      const x = b[i++];
      v = ((v << 7n) | BigInt(x & 0x7f)) & WORD64;
      if (!(x & 0x80)) break;
    }
    parts.push({ value: v, start, end: i });
  }
  return { parts, end: i };
}

// The bytes the ledger stores for an output's address: a Shelley address
// cropped after its parts (a base address after 57 bytes, an enterprise one
// after 29, a pointer one after its three integers); any other address as it
// is. In the eras that allow trailing bytes this is the ledger's cropping; in
// the later ones such bytes fail to decode, so no address on chain changes.
export function storedAddress(bytes) {
  const b = Buffer.from(bytes);
  const type = b[0] >> 4;
  if (type <= 3 && b.length > 57) return b.subarray(0, 57);
  if ((type === 6 || type === 7) && b.length > 29) return b.subarray(0, 29);
  if ((type === 4 || type === 5) && b.length > 29) {
    const p = readPointer(b, 29);
    if (p && p.end < b.length) return b.subarray(0, p.end);
  }
  return b;
}

// Why Conway's decoder rejects an output's address, or null: bytes after a
// Shelley address's parts, or a pointer it cannot hold.
export function conwayAddressProblem(bytes) {
  const b = Buffer.from(bytes);
  const type = b[0] >> 4;
  if (type <= 3 && b.length !== 57) return `a base address of ${b.length} bytes`;
  if ((type === 6 || type === 7) && b.length !== 29) return `an enterprise address of ${b.length} bytes`;
  if (type === 4 || type === 5) {
    const p = b.length > 29 ? readPointer(b, 29) : null;
    if (!p) return 'a pointer address whose pointer does not decode';
    if (p.end !== b.length) return 'a pointer address with bytes after its pointer';
    for (let k = 0; k < 3; k++) {
      const { start, end } = p.parts[k];
      const lim = POINTER_LIMITS[k];
      if (end - start > lim.bytes || (end - start === lim.bytes && (b[start] & lim.mask) !== 0b10000000)) return 'a pointer address whose pointer is out of range';
    }
  }
  return null;
}

const encVar = (v) => {
  const out = [Number(v & 0x7fn)];
  for (let x = v >> 7n; x > 0n; x >>= 7n) out.unshift(Number(x & 0x7fn) | 0x80);
  return Buffer.from(out);
};

// The closest address Conway's decoder accepts to an output's address as an
// earlier era decoded it: the stored bytes (storedAddress), a pointer out of
// range written as the normalized pointer (slot 0, index 0, certificate 0) in
// the shortest form, every other address as it is.
export function conwayAddress(bytes) {
  const b = storedAddress(bytes);
  const type = b[0] >> 4;
  if ((type === 4 || type === 5) && conwayAddressProblem(b)) {
    const p = readPointer(b, 29);
    if (!p) return b;
    const [slot, tx, cert] = p.parts.map((x) => x.value);
    const fits = slot < 1n << 32n && tx < 1n << 16n && cert < 1n << 16n;
    const vals = fits ? [slot, tx, cert] : [0n, 0n, 0n];
    return Buffer.concat([b.subarray(0, 29), ...vals.map(encVar)]);
  }
  return b;
}
