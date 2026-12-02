// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The ADA-only sample in the analysis (pre-registration sections 5.4, 7.1 and
// 7.3, "ADA-only sample"), on studies written by
// test/lib/analysis-fixtures.mjs: the reader takes a wallet of the kinds
// ada_only (confirmation) and ada_only_pilot (exploration) in the recent
// window at weight 1, with whether it held a token in some replayed state; the
// analyze command reports those wallets apart from the token-holding sample,
// at 95% with no decision, with only the quantities section 7.3 lists for
// them, again over the wallets that held no token, and leaves every output of
// the token-holding sample as 0e9fd65 wrote it, but for the census, whose
// ADA-only group replaces 0e9fd65's pooled one (census.test.mjs). Synthetic
// ids and numbers only.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { cmdAnalyze } from '../../../src/analysis/command.mjs';
import { AnalysisRefusal, readStudy, openStudy } from '../../../src/analysis/read.mjs';
import { writeStudy, optionsFor, fullJobs, built, failed, TX, DEFAULT_DRAW } from '../../lib/analysis-fixtures.mjs';

const dirs = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'analysis-ada-'));
  dirs.push(d);
  return d;
};
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const refusal = (re) => (e) => e instanceof AnalysisRefusal && re.test(e.message);
const SMALL = { resamples: 60, sizingSamples: 4, sizingResamples: 20, quiet: true };
const read = (dir, f) => readFileSync(join(dir, f), 'utf8');

// The token-holding wallets of test/unit/analysis/command.test.mjs: eight
// intents, each arm a different fee, the L/own arm fails intent 7.
const make = (i) => (m, arm, rep) => {
  const base = 200000 + 1000 * (i % 7);
  const fee = arm === 'own' ? base : arm === 'layout' ? base - 20000 : arm === 'on' ? base - 40000 : base - 30000;
  const out = [];
  for (let k = 0; k < 8; k++) {
    if (k === 7 && arm === 'own') out.push(failed(k, 'change-minimum', 'kit: change-minimum: low'));
    else out.push(built(k, { fee: fee + rep, ms: 5 + k, spendable: 3 + k, type: k % 2 ? 'T1' : 'T2' }));
  }
  return out;
};
function tokenWallets(split, base, n) {
  const groups = ['B1', 'B1', 'B1', 'B2', 'B2', 'B3', 'B0', 'B0', 'B0', 'B0'];
  return Array.from({ length: n }, (_, i) => ({ id: base + i, split, group: groups[i % groups.length], capped: i === 1, flags: { fragmented: i % 2 === 0, franken_any: i === 2, franken_no_cospend: i === 3, prior_treated: i % 5 === 0 }, intents: Array.from({ length: 8 }, () => ({})), jobs: fullJobs(make(i), { reps: 2 }) }));
}

// ADA-only wallets: six intents, the layout arm one more UTxO at the end than
// L/own, the rule's off arm a higher fee. Wallet 0 holds a token in its start
// state (a held UTxO among them), wallet 1 receives one in a deposit, wallet 2
// holds one after a built spend of the rule (the record's tokensAfter); the
// others never hold a token. Groups: ten B1 wallets, the rest B0.
const ASSET = [{ policy: 'ab'.repeat(28), name: '', qty: '1' }];
const makeAda = (i) => (m, arm, rep) => {
  const fee = 180000 + 500 * (i % 5) + (arm === 'own' ? 0 : arm === 'layout' ? -5000 : arm === 'on' ? -9000 : -4000);
  const out = [];
  for (let k = 0; k < 6; k++) {
    if (k === 5 && arm === 'own' && i % 3 === 0) out.push(failed(k, 'fee-minimum', 'kit: fee-minimum; parts the library did not price: vkeyWitnesses'));
    else out.push(built(k, { fee: fee + rep, ms: 4 + k, type: k % 3 ? 'T1' : 'T3', utxos: arm === 'layout' ? 3 + k : 2 + k, tokens: i === 2 && arm === 'on' && k === 1 ? 1 : 0 }));
  }
  return out;
};
function adaWallets(kind, base, n) {
  const split = kind === 'ada_only' ? 'confirmation' : 'exploration';
  return Array.from({ length: n }, (_, i) => ({
    id: base + i,
    split,
    kind,
    group: i < 10 ? 'B1' : 'B0',
    state: i === 0 ? [{ ref: `${'01'.repeat(32)}#0`, coin: '2000000', assets: ASSET, held: 'script' }] : [],
    events: i === 1 ? [{ kind: 'deposit', tx: '02'.repeat(32), txId: 7, time: 1, utxos: [{ ref: `${'02'.repeat(32)}#0`, coin: '1500000', assets: ASSET }] }] : [],
    intents: Array.from({ length: 6 }, (_, k) => ({ type: k % 3 ? 'T1' : 'T3' })),
    jobs: fullJobs(makeAda(i), { reps: 2 })
  }));
}

const ADA_LEVEL = (sampleN, stoppingPoint, b1) => ({ quotaScale: '1', sampleN, historyCap: 1000, stoppingPoint, groups: { B0: { quota: null, nDrawn: 4, nTaken: 4 }, B1: { quota: null, nDrawn: b1, nTaken: b1 }, B2: { quota: null, nDrawn: 0, nTaken: 0 }, B3: { quota: null, nDrawn: 0, nTaken: 0 } } });
const ADA_DRAW = { ...DEFAULT_DRAW, adaOnly: ADA_LEVEL(1000, 4321, 10), adaOnlyPilot: ADA_LEVEL(100, 8765, 10) };
const census = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((i) => ({ wallet: 9000 + i, utxos: i, tokenUtxos: i % 3, largestValueBytes: 100 * i, nearCap50: false, nearCap80: i === 12, nearCap90: false, lockedAda: String(i * 1000000), excessAda: String(i * 10), coin: String(i * 5000000) }));
const MACHINES = [{ label: 'rig-a', invocations: [{ start: '2026-11-01T00:00:00Z', end: '2026-11-01T01:00:00Z', workers: 4, cpuModel: 'Test CPU', logicalCores: 8, totalMemoryBytes: 1000, completed: [0, 1, 2] }], log: [{ event: 'watchdog stop' }] }];
const TOKEN = [...tokenWallets('exploration', 7000100, 12), ...tokenWallets('confirmation', 7000300, 14)];
const ADA = [...adaWallets('ada_only', 7000500, 14), ...adaWallets('ada_only_pilot', 7000700, 14)];

// A corpus study of both windows: the token-holding wallets in both, and with
// `ada` the ADA-only wallets in the recent window (the recent frame's only)
// after them. The peak frame's draw has no ADA-only kind. With `runs`,
// history-run.json lists each history file with its draw kind.
function study({ ada = false, draw = ada ? ADA_DRAW : DEFAULT_DRAW, adaInPeak = false, runs = false } = {}) {
  const root = tmp();
  for (const window of ['recent', 'peak']) {
    const wallets = ada && (window === 'recent' || adaInPeak) ? [...TOKEN, ...ADA] : TOKEN;
    writeStudy(root, { window, draw: window === 'recent' || adaInPeak ? draw : DEFAULT_DRAW, analysisFreezeTx: TX, wallets, census: window === 'recent' ? census : undefined, carried: window === 'recent' ? true : undefined, machines: MACHINES, runs });
  }
  return root;
}
const opts = (root, over = {}) => ({ network: 'preprod', study: 'st', split: 'exploration', analysisFreezeTx: TX, root, out: join(tmp(), 'out'), ...SMALL, ...over });

// Each output's SHA-256, inputs.json without the code manifest's digest and
// Node's version (the two fields that name the code and the runtime, not the
// figures), and results.json with the census's token-holding group alone (the
// census's other group is 0e9fd65's pooled `allEligible`, here `adaOnly`, and
// its active secondary, `active`, is new).
function digests(dir) {
  const out = {};
  for (const f of readdirSync(dir).sort()) {
    let text = readFileSync(join(dir, f), 'utf8');
    if (f === 'inputs.json') {
      const j = JSON.parse(text);
      delete j.codeManifestSha256;
      delete j.node;
      text = JSON.stringify(j);
    }
    if (f === 'results.json') {
      const j = JSON.parse(text);
      text = JSON.stringify({ ...j, census: j.census && { ...j.census, populations: { tokenHolding: j.census.populations.tokenHolding }, active: undefined } });
    }
    out[f] = createHash('sha256').update(text).digest('hex');
  }
  return out;
}

// The digests 0e9fd65's analyze command gives on study() (the token-holding
// wallets alone), per split, with the options of SMALL. Its results.json as
// written was 48ae056f... (exploration) and aa5ba161... (confirmation).
const AT_0E9FD65 = {
  exploration: {
    'inputs.json': 'dc33eca33d6a90b7b16596eaf407ab66e90a1bbb35802cca1f0c77de5799f1ee',
    'results.json': 'df8031d48f026e12e2cbe552ed64c245df723ad163e3c7c14a62ec1092716f0d',
    'sizing.json': '19b9704556b1cc3da0223bf4d91fc9ee9ca3950a45be51ccb608362995cde50d',
    'timings.json': 'b0fcd5db0d79f8837f69b78f9e12458827d9cdb41610fcc6959d89ba3f289d33',
    'verdicts.json': 'cc457a8bfd42ad6644bfbeab91da90b80417ce277221e8dfdb294fd1fdcf7790',
    'verdicts.md': '87ce519c40dca39728faddb7bea2048b2bd72efbbd395b23fcc3eeb869e0535a'
  },
  confirmation: {
    'inputs.json': '69902bbed8ee29ab645166a8ec2ddf591ec648eb8886c49a714f12589ef38a0b',
    'results.json': '62ac6a050c0244e50261900703006df064ee076512a2f42afd0ffeef09a46168',
    'timings.json': '115c71f51213e4fd521540c5c1ce57ab11ec3d7b690192bce2b56cee378b9565',
    'verdicts.json': '1e6e9467c78b2fe8516286230780f9c4c38824c4b995278a103bebc702e8b7b2',
    'verdicts.md': 'b7a0cfeb9aedc4f0de3ccfdcae4f7ac91446e5e93eb57c378ad17002b0a43f6d'
  }
};

test('a study of token-holding wallets alone gives the outputs 0e9fd65 gave, byte for byte, the census\'s token-holding group among them', async () => {
  const root = study();
  for (const split of ['exploration', 'confirmation']) {
    const o = opts(root, { split });
    await cmdAnalyze(o);
    assert.deepEqual(digests(o.out), AT_0E9FD65[split], split);
    const census = JSON.parse(readFileSync(join(o.out, 'results.json'), 'utf8')).census;
    assert.deepEqual(Object.keys(census.populations).sort(), ['adaOnly', 'tokenHolding']);
    // These census rows do not say which wallets are active.
    assert.equal(census.active, null);
  }
});

test('the reader takes the ADA-only kinds in the recent window at weight 1, with whether each held a token', async () => {
  const root = study({ ada: true });
  const conf = await readStudy({ ...opts(root, { split: 'confirmation' }), window: 'recent' });
  const ada = conf.wallets.filter((t) => t.kind === 'ada_only');
  assert.equal(ada.length, 14);
  assert.equal(conf.wallets.filter((t) => t.kind === 'random').length, 14);
  assert.ok(ada.every((t) => t.split === 'confirmation' && t.weight.w === 1 && t.weight.nDrawn === 1 && t.weight.nTaken === 1));
  assert.deepEqual(ada.map((t) => t.group), [...Array(10).fill('B1'), ...Array(4).fill('B0')]);
  // Wallet 0 (a held token UTxO at the start), 1 (a deposit), 2 (after a spend).
  assert.deepEqual(ada.map((t) => t.heldToken), [true, true, true, ...Array(11).fill(false)]);
  assert.ok(conf.wallets.filter((t) => t.kind === 'random').every((t) => !('heldToken' in t)), 'a token-holding wallet\'s table is as it was');
  const exp = await readStudy({ ...opts(root), window: 'recent' });
  assert.equal(exp.wallets.filter((t) => t.kind === 'ada_only_pilot').length, 14);
  assert.equal(exp.wallets.filter((t) => t.kind === 'pilot').length, 12);
});

test('the reader refuses an ADA-only wallet in the peak window, one whose split disagrees with its kind, and a draw without its kind', async () => {
  let root = study({ ada: true, adaInPeak: true });
  await assert.rejects(readStudy({ ...opts(root), window: 'peak' }), refusal(/of the peak window is of the ADA-only kind ada_only, which the recent frame alone has/));
  root = tmp();
  writeStudy(root, { draw: ADA_DRAW, wallets: [{ ...adaWallets('ada_only', 7000500, 1)[0], split: 'exploration' }] });
  await assert.rejects(readStudy(opts(root)), refusal(/split exploration and its draw kind ada_only disagree/));
  root = tmp();
  writeStudy(root, { draw: DEFAULT_DRAW, wallets: adaWallets('ada_only_pilot', 7000700, 2) });
  await assert.rejects(readStudy(opts(root)), refusal(/the draw of frame recent holds no ADA-only pilot/));
  // A wallet of the other split is not read, so the draw needs no level for it.
  root = tmp();
  writeStudy(root, { draw: DEFAULT_DRAW, analysisFreezeTx: TX, wallets: [...tokenWallets('exploration', 7000100, 2), ...adaWallets('ada_only', 7000500, 2)] });
  assert.equal((await readStudy(opts(root))).wallets.length, 2);
  assert.ok(openStudy(opts(root)));
});

test('with ADA-only wallets in the stage, every token-holding output is the same as without them', async () => {
  const without = study({ runs: true });
  const withAda = study({ ada: true, runs: true });
  for (const split of ['exploration', 'confirmation']) {
    const a = opts(without, { split });
    const b = opts(withAda, { split });
    await cmdAnalyze(a);
    await cmdAnalyze(b);
    for (const f of ['verdicts.json', 'verdicts.md', ...(split === 'exploration' ? ['sizing.json'] : [])]) assert.equal(read(b.out, f), read(a.out, f), `${split} ${f}`);
    // The build times: the token-holding wallets' as without the ADA-only
    // wallets, and the split's ADA-only wallets' apart under `adaOnly`, with
    // the same breakdowns, one row per timed spend of theirs.
    const ta = JSON.parse(read(a.out, 'timings.json'));
    const { adaOnly: at, ...tb } = JSON.parse(read(b.out, 'timings.json'));
    assert.deepEqual(tb, ta, `${split} timings.json`);
    assert.equal(ta.adaOnly, undefined);
    const kind = split === 'confirmation' ? 'ada_only' : 'ada_only_pilot';
    const adaRows = ADA.filter((w) => w.kind === kind).reduce((n, w) => n + w.jobs.reduce((k, j) => k + j.spends.filter((x) => x.kind === 'spend' && typeof x.ms === 'number').length, 0), 0);
    assert.equal(at.kind, kind);
    assert.equal(at.window, 'recent');
    assert.equal(at.rows, adaRows, `${split}: the ADA-only wallets' timed spends`);
    assert.deepEqual(Object.keys(at.byMachine), ['unattributed']);
    assert.deepEqual(Object.keys(at.byMachine.unattributed).sort(), Object.keys(ta.windows.recent.byMachine.unattributed).sort());
    const ra = JSON.parse(read(a.out, 'results.json'));
    const rb = JSON.parse(read(b.out, 'results.json'));
    assert.ok(rb.adaOnly && !ra.adaOnly);
    // The recent stage holds the ADA-only wallets: 14 of this split kept, 14 of
    // the other left out as the other split's. The history files count both
    // splits' 28, with that count beside them.
    assert.deepEqual(rb.flow.recent.stage, { ...ra.flow.recent.stage, wallets: ra.flow.recent.stage.wallets + 28, otherSplit: ra.flow.recent.stage.otherSplit + 14, kept: ra.flow.recent.stage.kept + 14, adaOnly: 14 });
    assert.equal(ra.flow.recent.historyFiles, 26);
    assert.equal(ra.flow.recent.historyFilesAdaOnly, undefined);
    assert.equal(rb.flow.recent.historyFiles, 26 + 28);
    assert.equal(rb.flow.recent.historyFilesAdaOnly, 28);
    // The recent frame's draw record holds the ADA-only kinds' levels beside the sample's and the pilot's.
    const { adaOnly: lo, adaOnlyPilot: lp, ...drawB } = rb.flow.recent.draw;
    assert.deepEqual([lo, lp], [ADA_DRAW.adaOnly, ADA_DRAW.adaOnlyPilot]);
    assert.deepEqual(drawB, ra.flow.recent.draw);
    const { adaOnly, ...restB } = rb;
    const strip = (r) => ({ ...r, flow: { ...r.flow, recent: { ...r.flow.recent, stage: null, draw: null, historyFiles: null, historyFilesAdaOnly: null } } });
    assert.deepEqual(strip(restB), strip(ra), split);
  }
});

test('the ADA-only sample is reported per section 7.3, at 95%, once over all its wallets and once over those that held no token', async () => {
  const root = study({ ada: true });
  const o = opts(root, { split: 'confirmation' });
  await cmdAnalyze(o);
  const a = JSON.parse(read(o.out, 'results.json')).adaOnly;
  assert.equal(a.kind, 'ada_only');
  assert.equal(a.window, 'recent');
  assert.deepEqual(a.draw, { sampleN: 1000, stoppingPoint: 4321, taken: 14, groups: ADA_DRAW.adaOnly.groups });
  assert.equal(a.wallets, 14);
  assert.equal(a.heldToken, 3);
  assert.deepEqual(a.bySizeGroup, { B0: 4, B1: 10 });
  assert.deepEqual(a.spendTypes, { T1: { spends: 56, wallets: 14 }, T3: { spends: 28, wallets: 14 } });
  assert.deepEqual(a.flow.keptByGroup, { B0: 4, B1: 10 });
  assert.equal(a.all.wallets, 14);
  assert.equal(a.noToken.wallets, 11);

  for (const [pop, suffix] of [['all', 'ada-only'], ['noToken', 'ada-only/no-token']]) {
    const p = a[pop];
    // Questions 1 and 2 and the absorption contrast: 95% only, named apart from the sample's.
    const q1 = p.questions.cells.find((c) => c.name === `q1/failures/csl-lf/layout-vs-own/${suffix}`);
    assert.ok(q1, pop);
    assert.deepEqual(Object.keys(q1.intervals), ['0.95']);
    assert.equal(q1.n, p.wallets);
    assert.ok(p.questions.cells.every((c) => c.name.endsWith(`/${suffix}`) && Object.keys(c.intervals).join() === '0.95'));
    assert.ok(p.questions.absorption.fees.name === `absorption/fees/off-vs-on/${suffix}`);
    assert.equal(p.questions.selection, undefined, 'the input-selection default\'s figures are the token-holding sample\'s');
    // Items: the rule against L/own, the chains, the readings without substituted change and unpriced parts.
    const names = new Set(p.items.cells.map((c) => c.name));
    for (const n of [`rule-vs-own/fees/csl-lf/on-vs-own/${suffix}`, `chains/on/share-of-attempted/${suffix}`, `without-own-other-parts/failures/csl-lf/layout-vs-own/${suffix}`, `without-unpriced/q1/failures/csl-lf/layout-vs-own/${suffix}`, `end-state/csl-lf/own/utxos/mean/all/${suffix}`, `end-state/csl-lf/own/planFee/median/all/${suffix}`]) assert.ok(names.has(n), `${pop}: ${n}`);
    // End states: the UTxO count and the plan fee only.
    const metrics = new Set(p.items.cells.filter((c) => c.metric).map((c) => c.metric));
    assert.deepEqual([...metrics].sort(), ['planFee', 'utxos']);
    // Breakdowns: size group only; no spend type (the sample's spend types are
    // counted instead) and no fragmentation flag.
    const kinds = new Set(p.items.cells.map((c) => c.scope.kind));
    assert.equal(kinds.has('frag'), false);
    assert.equal(kinds.has('type'), false);
    // End states per arm over all the wallets: no difference between arms,
    // no capped or uncapped population.
    assert.ok(p.items.cells.some((c) => c.name.startsWith('end-state/')));
    assert.ok(p.items.cells.every((c) => !c.name.startsWith('end-state-difference/')), pop);
    assert.ok(p.items.cells.filter((c) => c.name.startsWith('end-state/')).every((c) => c.name.includes('/all/')), pop);
    // Drift: the second bad state and the UTxO-count slope only.
    for (const arm of p.h7.arms) {
      assert.deepEqual(Object.keys(arm.shares), ['e2'], arm.arm);
      assert.deepEqual(Object.keys(arm.slopes), ['utxos'], arm.arm);
    }
    assert.ok(p.h7.arms.find((x) => x.arm === 'csl-lf/layout').slopes.utxos.name.endsWith(`/${suffix}`));
    // H-11.
    assert.ok(p.h11.rows.length > 0 && p.h11.rows.every((r) => r.change === null || r.change.name.endsWith(`/${suffix}`)));
    assert.equal(p.h9, undefined, 'the conforming share is not reported');
  }
  // Groups B1 to B3 on their own: the ten B1 wallets make one cell, B1+B2+B3,
  // read from the wallets' size groups (the bootstrap's group is one for all).
  assert.ok(a.all.items.cells.some((c) => c.scope.kind === 'size' && c.scope.label === 'B1+B2+B3' && c.n === 10));
  assert.ok(a.noToken.items.cells.every((c) => c.scope.kind !== 'size' || c.absent), 'seven B1 wallets left: under ten');
  // Every interval of the group is at 95% and none decides: the verdicts hold the token-holding sample alone.
  const v = JSON.parse(read(o.out, 'verdicts.json'));
  assert.equal(JSON.stringify(v).includes('ada-only'), false);
});

test('the ADA-only pilot is the exploration run\'s, with its own stopping point', async () => {
  const root = study({ ada: true });
  const o = opts(root);
  await cmdAnalyze(o);
  const a = JSON.parse(read(o.out, 'results.json')).adaOnly;
  assert.equal(a.kind, 'ada_only_pilot');
  assert.deepEqual(a.draw, { sampleN: 100, stoppingPoint: 8765, taken: 14, groups: ADA_DRAW.adaOnlyPilot.groups });
  assert.equal(a.wallets, 14);
});

test('a draw with the ADA-only levels and no ADA-only wallet in the stage reports the group empty', async () => {
  const root = study({ draw: ADA_DRAW });
  const o = opts(root, { split: 'confirmation' });
  await cmdAnalyze(o);
  const a = JSON.parse(read(o.out, 'results.json')).adaOnly;
  assert.equal(a.wallets, 0);
  assert.equal(a.heldToken, 0);
  assert.equal(a.all.wallets, 0);
  assert.ok(a.all.questions.cells.every((c) => c.n === 0 && c.estimate === null));
});
