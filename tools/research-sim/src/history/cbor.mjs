// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// A CBOR decoder (RFC 8949) that keeps the byte span of every item, and the
// few encoders the history reader needs.
//
// Transactions are read as they sit on chain, so the decoder is lenient: it
// accepts indefinite lengths, non-shortest heads, tags and every simple value,
// and records where each item starts and ends. It keeps its own stack of open
// items instead of recursing, so no nesting a transaction can hold exhausts
// Node's call stack. Every part of a transaction the
// simulator holds constant (an input set, a certificate, a redeemer, a
// witness) is then sliced from the original bytes rather than re-encoded.
//
// A node is { mt, s, e, ... }: the major type, the offset of its first byte
// and the offset after its last byte. Integers carry `value` as a BigInt;
// byte and text strings carry `value` (a Buffer or a string); arrays carry
// `items`; maps carry `entries` as [key, value] pairs in their order on the
// wire; tags carry `tag` (a BigInt) and `item`; simple values carry `simple`;
// floats carry `float`. `indefinite` is true for an indefinite-length item.

export class CborError extends Error {}

function fail(pos, msg) {
  throw new CborError(`CBOR at byte ${pos}: ${msg}`);
}

function readArg(buf, pos, ai) {
  if (ai < 24) return { v: BigInt(ai), p: pos };
  if (ai === 24) {
    if (pos + 1 > buf.length) fail(pos, 'unexpected end');
    return { v: BigInt(buf[pos]), p: pos + 1 };
  }
  if (ai === 25) {
    if (pos + 2 > buf.length) fail(pos, 'unexpected end');
    return { v: BigInt(buf.readUInt16BE(pos)), p: pos + 2 };
  }
  if (ai === 26) {
    if (pos + 4 > buf.length) fail(pos, 'unexpected end');
    return { v: BigInt(buf.readUInt32BE(pos)), p: pos + 4 };
  }
  if (ai === 27) {
    if (pos + 8 > buf.length) fail(pos, 'unexpected end');
    return { v: buf.readBigUInt64BE(pos), p: pos + 8 };
  }
  if (ai === 31) return { v: null, p: pos };
  return fail(pos, `reserved additional information ${ai}`);
}

// One item from `start`, decoded with an explicit stack rather than by
// recursion, so that nesting as deep as the input allows (a 16,384-byte
// transaction can nest about 16,000 arrays) decodes at Node's default stack
// size. A frame is an open array (kind 4), map (5) or tag (6): its node, the
// items it still expects (-1 for an indefinite length) and, for a map, the key
// read before its value.
function item(buf, start) {
  let pos = start;
  const stack = [];
  for (;;) {
    let node;
    const top = stack.length ? stack[stack.length - 1] : null;
    if (top !== null && top.left === -1) {
      if (pos >= buf.length) fail(pos, 'unexpected end');
      if (buf[pos] === 0xff && top.key === null) {
        pos++;
        top.node.e = pos;
        stack.pop();
        node = top.node;
      }
    }
    if (node === undefined) {
      const s = pos;
      if (pos >= buf.length) fail(pos, 'unexpected end');
      const ib = buf[pos++];
      const mt = ib >> 5;
      const ai = ib & 31;
      const { v, p } = readArg(buf, pos, ai);
      pos = p;
      switch (mt) {
        case 0:
        case 1: {
          if (v === null) fail(s, 'indefinite integer');
          node = { mt, s, e: pos, value: mt === 0 ? v : -1n - v };
          break;
        }
        case 2:
        case 3: {
          let bytes;
          let indefinite = false;
          if (v === null) {
            indefinite = true;
            const parts = [];
            for (;;) {
              if (pos >= buf.length) fail(pos, 'unexpected end');
              if (buf[pos] === 0xff) {
                pos++;
                break;
              }
              const cs = pos;
              const cb = buf[pos++];
              const ca = readArg(buf, pos, cb & 31);
              if (cb >> 5 !== mt || ca.v === null) fail(cs, 'bad chunk in an indefinite string');
              pos = ca.p;
              if (ca.v > BigInt(buf.length - pos)) fail(pos, 'length beyond input');
              const n = Number(ca.v);
              parts.push(buf.subarray(pos, pos + n));
              pos += n;
            }
            bytes = Buffer.concat(parts);
          } else {
            const n = Number(v);
            if (v > BigInt(buf.length - pos)) fail(pos, 'length beyond input');
            bytes = buf.subarray(pos, pos + n);
            pos += n;
          }
          node = { mt, s, e: pos, value: mt === 2 ? bytes : bytes.toString('utf8'), indefinite };
          break;
        }
        case 4: {
          if (v === null) {
            stack.push({ kind: 4, node: { mt, s, e: -1, items: [], indefinite: true }, left: -1, key: null });
            continue;
          }
          if (v > BigInt(buf.length - pos)) fail(pos, 'array length beyond input');
          node = { mt, s, e: pos, items: [], indefinite: false };
          if (v > 0n) {
            stack.push({ kind: 4, node, left: Number(v), key: null });
            continue;
          }
          break;
        }
        case 5: {
          if (v === null) {
            stack.push({ kind: 5, node: { mt, s, e: -1, entries: [], indefinite: true }, left: -1, key: null });
            continue;
          }
          if (v > BigInt(buf.length - pos)) fail(pos, 'map length beyond input');
          node = { mt, s, e: pos, entries: [], indefinite: false };
          if (v > 0n) {
            stack.push({ kind: 5, node, left: Number(v), key: null });
            continue;
          }
          break;
        }
        case 6: {
          if (v === null) fail(s, 'indefinite tag');
          stack.push({ kind: 6, node: { mt, s, e: -1, tag: v, item: null }, left: 1, key: null });
          continue;
        }
        case 7: {
          if (ai < 24) node = { mt, s, e: pos, simple: ai };
          else if (ai === 24) node = { mt, s, e: pos, simple: Number(v) };
          else if (ai === 25 || ai === 26 || ai === 27) node = { mt, s, e: pos, float: v };
          else fail(s, 'unexpected break');
          break;
        }
        default:
          fail(s, 'unreachable');
      }
    }
    // Hand the finished node to the frames it completes.
    for (;;) {
      if (!stack.length) return node;
      const f = stack[stack.length - 1];
      if (f.kind === 4) {
        f.node.items.push(node);
        if (f.left > 0 && --f.left === 0) {
          f.node.e = pos;
          stack.pop();
          node = f.node;
          continue;
        }
      } else if (f.kind === 5) {
        if (f.key === null) {
          f.key = node;
        } else {
          f.node.entries.push([f.key, node]);
          f.key = null;
          if (f.left > 0 && --f.left === 0) {
            f.node.e = pos;
            stack.pop();
            node = f.node;
            continue;
          }
        }
      } else {
        f.node.item = node;
        f.node.e = node.e;
        stack.pop();
        node = f.node;
        continue;
      }
      break;
    }
  }
}

// Decodes the item at `pos`; returns the node, whose `e` is where the next
// item would start.
export function decodeAt(buf, pos = 0) {
  return item(Buffer.isBuffer(buf) ? buf : Buffer.from(buf), pos);
}

// Decodes exactly one item filling `buf`.
export function decode(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const n = item(b, 0);
  if (n.e !== b.length) throw new CborError(`CBOR: ${b.length - n.e} trailing bytes`);
  return n;
}

export const raw = (buf, node) => buf.subarray(node.s, node.e);

// A tag-258 set (or a plain array, as the Conway CDDL allows for set<a>,
// nonempty_set<a>, nonempty_oset<a> and nonempty_list<a>): the array node.
export function setItems(node) {
  if (node.mt === 6 && node.tag === 258n) node = node.item;
  if (node.mt !== 4) throw new CborError(`expected an array or a tag-258 set at byte ${node.s}`);
  return node.items;
}

export function asUint(node, what = 'value') {
  if (node.mt !== 0) throw new CborError(`${what}: expected an unsigned integer at byte ${node.s}`);
  return node.value;
}

export function asInt(node, what = 'value') {
  if (node.mt !== 0 && node.mt !== 1) throw new CborError(`${what}: expected an integer at byte ${node.s}`);
  return node.value;
}

export function asBytes(node, what = 'value') {
  if (node.mt !== 2) throw new CborError(`${what}: expected a byte string at byte ${node.s}`);
  return node.value;
}

// ---- Encoding: definite lengths, shortest heads (RFC 8949 section 4.2.1).

export function head(mt, n) {
  const v = BigInt(n);
  if (v < 0n) throw new CborError('negative head argument');
  const t = mt << 5;
  if (v < 24n) return Buffer.from([t | Number(v)]);
  if (v < 0x100n) return Buffer.from([t | 24, Number(v)]);
  if (v < 0x10000n) {
    const b = Buffer.alloc(3);
    b[0] = t | 25;
    b.writeUInt16BE(Number(v), 1);
    return b;
  }
  if (v < 0x100000000n) {
    const b = Buffer.alloc(5);
    b[0] = t | 26;
    b.writeUInt32BE(Number(v), 1);
    return b;
  }
  if (v < 1n << 64n) {
    const b = Buffer.alloc(9);
    b[0] = t | 27;
    b.writeBigUInt64BE(v, 1);
    return b;
  }
  throw new CborError('head argument beyond 64 bits');
}

// The length in bytes of a shortest head carrying n.
export function headSize(n) {
  const v = BigInt(n);
  if (v < 24n) return 1;
  if (v < 0x100n) return 2;
  if (v < 0x10000n) return 3;
  if (v < 0x100000000n) return 5;
  return 9;
}

export const encUint = (n) => head(0, n);
export function encInt(n) {
  const v = BigInt(n);
  return v >= 0n ? head(0, v) : head(1, -1n - v);
}
export const encBytes = (b) => Buffer.concat([head(2, b.length), Buffer.from(b)]);
export function encText(s) {
  const b = Buffer.from(s, 'utf8');
  return Buffer.concat([head(3, b.length), b]);
}
export const encArray = (items) => Buffer.concat([head(4, items.length), ...items]);
export const encMap = (pairs) => Buffer.concat([head(5, pairs.length), ...pairs.flat()]);
export const encTag = (tag, inner) => Buffer.concat([head(6, tag), inner]);
export const NULL = Buffer.from([0xf6]);

// The value a decoded item holds, as bytes two items can be compared by: the
// item re-encoded with definite lengths and shortest heads, indefinite
// strings joined, map entries in their order on the wire. Two encodings of
// one value give the same bytes. Written with an explicit stack, as the
// decoder is.
export function valueBytes(buf, node) {
  const out = [];
  const work = [node];
  while (work.length) {
    const n = work.pop();
    if (Buffer.isBuffer(n)) {
      out.push(n);
      continue;
    }
    switch (n.mt) {
      case 0:
      case 1:
        out.push(encInt(n.value));
        break;
      case 2:
        out.push(encBytes(n.value));
        break;
      case 3:
        out.push(encText(n.value));
        break;
      case 4:
        out.push(head(4, n.items.length));
        for (let i = n.items.length - 1; i >= 0; i--) work.push(n.items[i]);
        break;
      case 5:
        out.push(head(5, n.entries.length));
        for (let i = n.entries.length - 1; i >= 0; i--) work.push(n.entries[i][1], n.entries[i][0]);
        break;
      case 6:
        out.push(head(6, n.tag));
        work.push(n.item);
        break;
      default:
        out.push(n.simple !== undefined && n.simple < 24 ? Buffer.from([0xe0 | n.simple]) : buf.subarray(n.s, n.e));
    }
  }
  return Buffer.concat(out);
}
export const TRUE = Buffer.from([0xf5]);
export const FALSE = Buffer.from([0xf4]);
