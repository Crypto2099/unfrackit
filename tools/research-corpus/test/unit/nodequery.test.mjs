// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The node comparison's query by address: a credential's addresses go to
// cardano-cli in batches of ADDRESSES_PER_QUERY, every batch's answer merged
// into one object, the same object one query per address would give.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADDRESSES_PER_QUERY, nodeUtxoByAddresses } from '../../src/nodequery.mjs';

const NODE = { container: 'node-c', magic: 1, socket: '/ipc/node.socket' };
const addr = (i) => `addr_test1q${i.toString(36).padStart(8, '0')}`;
const utxoOf = (a) => ({ [`${'ab'.repeat(32)}#${a}`]: { address: a, value: { lovelace: 1000000 } } });

// A fake node: answers each call with one UTxO per address it was given.
function fakeNode() {
  const calls = [];
  const run = (args) => {
    calls.push(args);
    const as = args.filter((x, i) => args[i - 1] === '--address');
    return JSON.stringify(Object.assign({}, ...as.map(utxoOf)));
  };
  return { calls, run };
}

test('one call holds every address when they fit, in the order given', () => {
  const f = fakeNode();
  const as = [addr(1), addr(2), addr(3)];
  const out = nodeUtxoByAddresses(NODE, as, f.run);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0], ['exec', 'node-c', 'cardano-cli', 'query', 'utxo', '--address', as[0], '--address', as[1], '--address', as[2], '--socket-path', '/ipc/node.socket', '--output-json', '--testnet-magic', '1']);
  assert.deepEqual(out, Object.assign({}, ...as.map(utxoOf)));
});

test('batches split at ADDRESSES_PER_QUERY and merge to the per-address result', () => {
  for (const n of [ADDRESSES_PER_QUERY, ADDRESSES_PER_QUERY + 1, 2 * ADDRESSES_PER_QUERY + 7]) {
    const f = fakeNode();
    const as = Array.from({ length: n }, (_, i) => addr(i));
    const out = nodeUtxoByAddresses(NODE, as, f.run);
    assert.equal(f.calls.length, Math.ceil(n / ADDRESSES_PER_QUERY), `calls for ${n}`);
    const sent = f.calls.flatMap((c) => c.filter((x, i) => c[i - 1] === '--address'));
    assert.deepEqual(sent, as, `every address sent once, in order, for ${n}`);
    for (const c of f.calls) assert.ok(c.filter((x) => x === '--address').length <= ADDRESSES_PER_QUERY);
    assert.deepEqual(out, Object.assign({}, ...as.map(utxoOf)), `merged result for ${n}`);
  }
});

test('mainnet takes --mainnet; no address makes no call', () => {
  const f = fakeNode();
  nodeUtxoByAddresses({ ...NODE, magic: 'mainnet' }, ['addr1qxyz'], f.run);
  assert.deepEqual(f.calls[0].slice(-2), ['--output-json', '--mainnet']);
  const g = fakeNode();
  assert.deepEqual(nodeUtxoByAddresses(NODE, [], g.run), {});
  assert.equal(g.calls.length, 0);
});

test('a non-Shelley address is refused before any call', () => {
  const f = fakeNode();
  assert.throws(() => nodeUtxoByAddresses(NODE, [addr(1), 'Ae2tdPwUPEZ', addr(2)], f.run), /not a Shelley address/);
  assert.equal(f.calls.length, 0);
});

test('a batch of the longest Shelley addresses fits one argument (128 KiB)', () => {
  // A testnet base address is 108 characters; the shim quotes each argument.
  const long = 'addr_test1' + 'q'.repeat(98);
  const quoted = Array.from({ length: ADDRESSES_PER_QUERY }, () => `'--address' '${long}'`).join(' ');
  assert.ok(quoted.length < 26 * 1024, `${quoted.length} bytes`);
});
