// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The source check's difference test: a line only on the other side must be
// created by a later transaction, a line only in the database must be an input
// a later transaction spends; pointer addresses recognized from CIP-19's test
// vectors (cardano-foundation/CIPs@befcdb75, CIP-0019, "Test vectors"); the
// run-wide progress lines.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { explained, isPointerAddress, sourceCheck } from '../../src/source-check.mjs';

const T1 = 'aa'.repeat(32);
const T2 = 'bb'.repeat(32);
const T3 = 'cc'.repeat(32);

test('explained: both sides must trace to later transactions', () => {
  const later = [{ tx_hash: T2 }];
  // The database still has T1#0, which T2 spends; the other side has T2#0.
  assert.equal(explained({ onlyA: [`${T1}#0:5000000:`], onlyB: [`${T2}#0:4800000:`] }, later, new Set([`${T1}#0`])), true);
  // T1#1 is only in the database, but no later transaction spends it.
  assert.equal(explained({ onlyA: [`${T1}#1:5000000:`], onlyB: [] }, later, new Set([`${T1}#0`])), false);
  // A line only on the other side from a transaction that is not later.
  assert.equal(explained({ onlyA: [], onlyB: [`${T3}#0:1:`] }, later, new Set()), false);
  // No later transaction explains nothing; equal sets are not "explained".
  assert.equal(explained({ onlyA: [`${T1}#0:1:`], onlyB: [] }, [], new Set([`${T1}#0`])), false);
  assert.equal(explained({ onlyA: [], onlyB: [] }, later, new Set()), false);
});

test('pointer addresses are CIP-19 types 4 and 5 on both networks', () => {
  const v = {
    'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x': false,
    'addr1z8phkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gten0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgs9yc0hh': false,
    'addr1gx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer5pnz75xxcrzqf96k': true,
    'addr128phkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gtupnz75xxcrtw79hu': true,
    'addr1vx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzers66hrl8': false,
    'addr_test1gz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer5pnz75xxcrdw5vky': true,
    'addr_test12rphkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gtupnz75xxcryqrvmw': true,
    'addr_test1xrphkx6acpnf78fuvxn0mkew3l0fd058hzquvz7w36x4gt7r0vd4msrxnuwnccdxlhdjar77j6lg0wypcc9uar5d2shs4p04xh': false
  };
  for (const [a, want] of Object.entries(v)) assert.equal(isPointerAddress(a), want, a);
});

// A source check against fakes: SQL blocks whose text names the query, a
// client that answers by that name, a Koios with nothing in it and a node
// runner that counts addresses. Every set is empty, so every credential is
// equal; the tests read the progress lines and the node's batches.
const SHELLEY_A = Array.from({ length: 250 }, (_, i) => `addr_test1q${i.toString(36).padStart(6, '0')}`);
const WALLETS = {
  stake_test1a: { sa_id: 1, addresses: [...SHELLEY_A, 'addr_test1gpointer'] },
  stake_test1b: { sa_id: 2, addresses: ['addr_test1qb1', 'addr_test1qb2', 'addr_test1qb3'] }
};

function fakes() {
  const block = (sql) => ({ kind: 'query', statements: [sql] });
  const blocks = new Map([
    ['tip_block', block('tip_block')],
    ['stake_by_view', block('stake_by_view {{view}}')],
    ['wallet_addresses', block('wallet_addresses {{sa_id}}')],
    ['lines_ref', block('lines_ref {{sa_id}} {{block_id}}')]
  ]);
  const queries = [];
  const client = {
    query: async (sql) => {
      const [name, arg] = sql.split(' ');
      queries.push(name);
      if (name === 'tip_block') return { rows: [{ id: 50, block_no: 40, hash: 'ff'.repeat(32), time: '2026-11-27' }] };
      if (name === 'stake_by_view') {
        const view = arg.slice(1, -1);
        return { rows: WALLETS[view] ? [{ sa_id: WALLETS[view].sa_id, view }] : [] };
      }
      if (name === 'wallet_addresses') return { rows: Object.values(WALLETS).find((w) => w.sa_id === Number(arg)).addresses.map((address) => ({ address })) };
      if (name === 'lines_ref') return { rows: [] };
      throw new Error(`unexpected ${sql}`);
    }
  };
  const koios = { requests: 0, tip: async () => ({ block_no: 40 }), accountUtxos: async () => [], accountTxsAfter: async () => [], txInfo: async () => [] };
  const batches = [];
  const nodeRun = (args) => {
    if (args.includes('tip')) return JSON.stringify({ block: 40 });
    batches.push(args.filter((x) => x === '--address').length);
    return '{}';
  };
  return { blocks, client, koios, nodeRun, batches, queries };
}

const NODE = { container: 'node-c', magic: 1, socket: '/ipc/node.socket' };

test('source check: run-wide progress with the node, repeats counted, no address or stake key printed', async () => {
  const f = fakes();
  const lines = [];
  const out = await sourceCheck({ client: f.client, blocks: f.blocks, network: 'preprod', views: ['stake_test1a', 'stake_test1b', 'stake_test1a'], nodeViews: ['stake_test1a', 'stake_test1b'], node: NODE, progress: (x) => lines.push(x), koios: f.koios, nodeRun: f.nodeRun });
  assert.deepEqual(lines, [
    'progress: 3 credentials to check (3 also against the node), 503 node addresses',
    'progress: 200 of 503 node addresses done',
    'progress: 1 of 3 credentials done, 250 of 503 node addresses done',
    'progress: 2 of 3 credentials done, 253 of 503 node addresses done',
    'progress: 453 of 503 node addresses done',
    'progress: 3 of 3 credentials done, 503 of 503 node addresses done'
  ]);
  for (const l of lines) assert.doesNotMatch(l, /addr_test1|stake_test1/);
  assert.deepEqual(f.batches, [200, 50, 3, 200, 50]);
  assert.equal(out.results.length, 3);
  assert.deepEqual(out.results.map((r) => [r.node.addresses, r.node.pointer_addresses_left_out, r.node.equal, r.koios.equal]), [[250, 1, true, true], [3, 0, true, true], [250, 1, true, true]]);
  assert.deepEqual(out.node_tip, { block: 40 });
  // Each distinct credential's rows are read once, before the comparisons.
  assert.deepEqual(f.queries.slice(0, 5), ['tip_block', 'stake_by_view', 'wallet_addresses', 'stake_by_view', 'wallet_addresses']);
});

test('source check: progress without the node, and a credential not in the database counted as done', async () => {
  const f = fakes();
  const lines = [];
  const out = await sourceCheck({ client: f.client, blocks: f.blocks, network: 'preprod', views: ['stake_test1a', 'stake_test1x'], nodeViews: ['stake_test1a'], progress: (x) => lines.push(x), koios: f.koios, nodeRun: f.nodeRun });
  assert.deepEqual(lines, ['progress: 2 credentials to check', 'progress: 1 of 2 credentials done', 'progress: 2 of 2 credentials done']);
  assert.deepEqual(f.batches, []);
  assert.equal(out.results[0].node, undefined);
  assert.deepEqual(out.results[1], { view: 'stake_test1x', error: 'not in the database' });
  assert.ok(!f.queries.includes('wallet_addresses'));
});
