// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The sweep's per-wallet values: a study's replay stage and the sweep's
// stages of the same window read wallet by wallet in step, each
// combination's rule records spliced into the study's records of the wallet,
// the spliced set reduced by the frozen reader (analysis/read.mjs
// reduceWallet, with the study's context from openStudy, unchanged), and the
// values every comparison of an arm reads taken from the tables, computed by
// the frozen functions (analysis/questions.mjs failureValue and feeValue,
// analysis/items.mjs END_VALUE and pairedRuns). Only the numbers leave this
// module: one Float64Array per arm, NaN where a wallet has no value.
//
// Splicing. For a combination run with absorption on and off, both recorded
// rule arms are replaced; for one run with absorption on only, the recorded
// absorption-off arm stays. Every other record of the wallet is the study's.
// A combination's stage holds only rule records of its absorption settings,
// and lists the study stage's wallets in the same order (its wallets.json is
// the study stage's, byte for byte); anything else is refused. Each stream's
// decompressed bytes are checked against its done.json as it ends.
//
// The reference arm d is the recorded absorption-on arm of the rule
// (unfrackit-h12/on in the study's table): the default settings with
// absorption on. An arm whose job was stopped at the time limit leaves the
// wallet's table as the frozen reader takes a stopped method out; its values
// are NaN there and it is counted as stopped.

import { createReadStream } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { join } from 'node:path';
import { openStudy, reduceWallet, isAdaOnly, libraryMethods, RULE_METHOD } from '../analysis/read.mjs';
import { failureValue, feeValue, pairedRuns } from '../analysis/questions.mjs';
import { END_VALUE, END_METRICS } from '../analysis/items.mjs';

export const LIBRARIES = Object.freeze(libraryMethods());
export const OUTCOMES = Object.freeze(['failures', 'fees']);

// The quantities of an arm, in their order in a wallet's row.
//   vsDefault/<outcome>            the arm against d
//   layout/<outcome>/<library>     the arm against L/layout, as question 2
//   own/<outcome>/<library>        the arm against L/own
//   end/<metric>                   the arm's end state
//   endVsDefault/<metric>          the arm's end state minus d's
//   endVsLayout/<metric>/<library> the arm's end state minus L/layout's
//   endVsOwn/<metric>/<library>    the arm's end state minus L/own's
export function quantities() {
  const q = [];
  for (const o of OUTCOMES) q.push(`vsDefault/${o}`);
  for (const lib of LIBRARIES) for (const o of OUTCOMES) q.push(`layout/${o}/${lib}`);
  for (const lib of LIBRARIES) for (const o of OUTCOMES) q.push(`own/${o}/${lib}`);
  for (const m of END_METRICS) q.push(`end/${m}`);
  for (const m of END_METRICS) q.push(`endVsDefault/${m}`);
  for (const lib of LIBRARIES) for (const m of END_METRICS) q.push(`endVsLayout/${m}/${lib}`);
  for (const lib of LIBRARIES) for (const m of END_METRICS) q.push(`endVsOwn/${m}/${lib}`);
  return q;
}
export const QUANTITIES = Object.freeze(quantities());
export const Q = QUANTITIES.length;
export const QINDEX = Object.freeze(Object.fromEntries(QUANTITIES.map((k, i) => [k, i])));

const mean = (xs) => (xs.length === 0 ? null : xs.reduce((s, x) => s + x, 0) / xs.length);
const liveRuns = (a) => (a ? [...a.runs.values()].filter((r) => !r.refused) : []);
// An arm's end-state value: the mean over its runs that have one (as
// analysis/items.mjs armEnd).
const armEnd = (a, metric) => mean(liveRuns(a).map(END_VALUE[metric]).filter((x) => x !== null));
// The mean over paired runs of A's end-state value minus B's (as
// analysis/items.mjs diffEnd).
function diffEnd(armA, armB, broadcast, metric) {
  const ds = [];
  for (const [a, b] of pairedRuns(armA, armB, broadcast)) {
    const x = END_VALUE[metric](a);
    const y = END_VALUE[metric](b);
    if (x !== null && y !== null) ds.push(x - y);
  }
  return mean(ds);
}

// One wallet's row of an arm: `row` (a Float64Array view of Q) filled.
export function fillRow(row, arm, table) {
  const put = (k, v) => {
    row[QINDEX[k]] = v === null || v === undefined ? NaN : v;
  };
  const d = table.arms.get(`${RULE_METHOD}/on`) || null;
  put('vsDefault/failures', failureValue(arm, d));
  put('vsDefault/fees', feeValue(arm, d));
  for (const lib of LIBRARIES) {
    const layout = table.arms.get(`${lib}/layout`) || null;
    const own = table.arms.get(`${lib}/own`) || null;
    put(`layout/failures/${lib}`, failureValue(arm, layout, 'a'));
    put(`layout/fees/${lib}`, feeValue(arm, layout, 'a'));
    put(`own/failures/${lib}`, failureValue(arm, own, 'a'));
    put(`own/fees/${lib}`, feeValue(arm, own, 'a'));
    for (const m of END_METRICS) {
      put(`endVsLayout/${m}/${lib}`, diffEnd(arm, layout, 'a', m));
      put(`endVsOwn/${m}/${lib}`, diffEnd(arm, own, 'a', m));
    }
  }
  for (const m of END_METRICS) {
    put(`end/${m}`, armEnd(arm, m));
    put(`endVsDefault/${m}`, diffEnd(arm, d, null, m));
  }
}

class Refusal extends Error {}
const refuse = (m) => {
  throw new Refusal(`refusing: ${m}`);
};

// A stage's records grouped by wallet, in stream order: { wallet, records }.
// The decompressed bytes are checked against done.json's digest at the end.
async function* walletGroups(path, digest, what) {
  const hash = createHash('sha256');
  const dec = new StringDecoder('utf8');
  let bytes = 0;
  let lines = 0;
  let rest = '';
  let current = null;
  let records = [];
  for await (const chunk of createReadStream(path).pipe(createGunzip())) {
    hash.update(chunk);
    bytes += chunk.length;
    rest += dec.write(chunk);
    let at;
    let from = 0;
    while ((at = rest.indexOf('\n', from)) >= 0) {
      const r = JSON.parse(rest.slice(from, at));
      from = at + 1;
      lines++;
      const w = String(r.wallet);
      if (w !== current) {
        if (current !== null) yield { wallet: current, records };
        current = w;
        records = [];
      }
      records.push(r);
    }
    rest = rest.slice(from);
  }
  rest += dec.end();
  if (rest.length) refuse(`${what}: the records do not end with a line break`);
  if (current !== null) yield { wallet: current, records };
  if (!digest || hash.digest('hex') !== digest.sha256 || bytes !== digest.bytes || lines !== digest.lines) refuse(`${what}: the decompressed records do not match done.json`);
}

const absorbOf = (r) => r.variant === 'absorb-on';

// Reads one window. job: { options (openStudy's), stages: [{ combination:
// { id, absorb }, dir, done }] }. Returns { wallets: [meta], arms: { <arm>:
// { values: Float64Array(n * Q), stopped } }, stoppedPairs } where a
// wallet's meta is { index, id, group, weight, fragmented, adaOnly, both
// (the libraries with both arms in the wallet's table) } and `skip` for a
// wallet the frozen reader leaves out (dropped or of the other split).
export async function readValues(job) {
  const ctx = openStudy(job.options);
  const n = ctx.entries.length;
  const study = walletGroups(join(ctx.stageDir, 'records.jsonl.gz'), ctx.done.records, 'the study stage')[Symbol.asyncIterator]();
  const sweeps = job.stages.map((s) => ({ ...s, it: walletGroups(join(s.dir, 'records.jsonl.gz'), s.done.records, `the stage of ${s.combination.id}`)[Symbol.asyncIterator]() }));
  const arms = {};
  for (const s of job.stages) for (const absorb of s.combination.absorb) arms[`${s.combination.id}/${absorb ? 'on' : 'off'}`] = { values: new Float64Array(n * Q).fill(NaN), stopped: 0 };
  const wallets = [];
  const stoppedPairs = {};
  const walletOf = (e) => (e.shape !== undefined ? e.shape : e.file.split('.')[0]);
  for (let i = 0; i < n; i++) {
    const id = walletOf(ctx.entries[i]);
    const a = await study.next();
    if (a.done || a.value.wallet !== id) refuse(`the study stage's wallet ${i} is not the one wallets.json lists`);
    const studyRecords = a.value.records;
    const comboRecords = [];
    for (const s of sweeps) {
      const b = await s.it.next();
      if (b.done || b.value.wallet !== id) refuse(`the stage of ${s.combination.id}: its wallet ${i} is not the study stage's`);
      for (const r of b.value.records) if (r.method !== RULE_METHOD || !s.combination.absorb.includes(absorbOf(r)) || (r.variant !== 'absorb-on' && r.variant !== 'absorb-off')) refuse(`the stage of ${s.combination.id} holds a record that is not of the rule's arms it runs`);
      comboRecords.push(b.value.records);
    }
    const base = reduceWallet(ctx, i, studyRecords);
    if (base.skip) {
      wallets.push({ index: i, skip: base.skip });
      continue;
    }
    for (const s of base.stopped) stoppedPairs[s.library] = (stoppedPairs[s.library] || 0) + 1;
    wallets.push({
      index: i,
      id: base.wallet,
      group: base.group,
      weight: base.weight.w,
      fragmented: typeof base.flags.fragmented === 'boolean' ? base.flags.fragmented : null,
      adaOnly: isAdaOnly(base),
      both: LIBRARIES.filter((m) => base.arms.has(`${m}/own`) && base.arms.has(`${m}/layout`))
    });
    sweeps.forEach((s, k) => {
      const keep = studyRecords.filter((r) => !(r.method === RULE_METHOD && s.combination.absorb.includes(absorbOf(r))));
      const t = reduceWallet(ctx, i, [...keep, ...comboRecords[k]]);
      for (const absorb of s.combination.absorb) {
        const name = `${s.combination.id}/${absorb ? 'on' : 'off'}`;
        const arm = t.arms.get(`${RULE_METHOD}/${absorb ? 'on' : 'off'}`);
        if (!arm) {
          arms[name].stopped++;
          continue;
        }
        fillRow(arms[name].values.subarray(i * Q, (i + 1) * Q), arm, base);
      }
    });
  }
  if (!(await study.next()).done) refuse('the study stage names more wallets than wallets.json lists');
  for (const s of sweeps) if (!(await s.it.next()).done) refuse(`the stage of ${s.combination.id} names more wallets than wallets.json lists`);
  return { wallets, arms, stoppedPairs };
}
