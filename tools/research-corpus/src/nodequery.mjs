// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The node's own UTxO query by address, for the corpus source checks
// (src/source-check.mjs), which does not depend on cardano-db-sync: cardano-cli
// of the node's release, run inside the node's container with `docker exec`,
// `query utxo --address ... --output-json`. It reads the node's ledger state at
// its tip and changes nothing.
//
// One query answers many addresses, and its cost is a fixed part, a pass over
// the node's whole UTxO set, plus a smaller part per address. With the on-disk
// ledger backend (LedgerDB V2LSM) on preprod: one address 25 to 28 s, six
// addresses 32.8 s, 238 addresses 494 s. One query per address paid the fixed
// part for every address, about 57 s each on mainnet, so a credential with
// hundreds of addresses took hours; a credential's addresses therefore go in
// batches of ADDRESSES_PER_QUERY, the fixed part paid once per batch. A batch
// is bounded by the command line: the live-fire scripts' docker shim sends the
// whole command to the box as one string, and Linux caps a single argument at
// 128 KiB (MAX_ARG_STRLEN). ADDRESSES_PER_QUERY Shelley addresses, each at
// most 108 characters of bech32 with its flag and quotes, take under 26 KiB.

import { execFileSync } from 'node:child_process';

export const ADDRESSES_PER_QUERY = 200;

const SHELLEY = /^addr(_test)?1[0-9a-z]+$/;

export function nodeTip({ container, magic, socket }, run = runDocker) {
  const args = ['exec', container, 'cardano-cli', 'query', 'tip', '--socket-path', socket, ...networkArgs(magic)];
  return JSON.parse(run(args));
}

// The UTxO at every address in `addresses`, as one object keyed
// "<tx hash>#<index>" (cardano-cli's --output-json shape). `run` takes the
// docker arguments and returns the command's output; tests replace it.
// `onBatch` is called after each query with the count of addresses answered so
// far, for the source check's progress lines.
export function nodeUtxoByAddresses({ container, magic, socket }, addresses, run = runDocker, onBatch = () => {}) {
  for (const a of addresses) if (!SHELLEY.test(a)) throw new Error(`not a Shelley address: ${a}`);
  const merged = {};
  for (let i = 0; i < addresses.length; i += ADDRESSES_PER_QUERY) {
    const flags = addresses.slice(i, i + ADDRESSES_PER_QUERY).flatMap((a) => ['--address', a]);
    const args = ['exec', container, 'cardano-cli', 'query', 'utxo', ...flags, '--socket-path', socket, '--output-json', ...networkArgs(magic)];
    Object.assign(merged, JSON.parse(run(args)));
    onBatch(Math.min(i + ADDRESSES_PER_QUERY, addresses.length));
  }
  return merged;
}

function runDocker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
}

function networkArgs(magic) {
  return magic === 'mainnet' ? ['--mainnet'] : ['--testnet-magic', String(magic)];
}
