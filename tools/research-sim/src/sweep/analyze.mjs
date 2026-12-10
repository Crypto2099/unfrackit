// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The `rule-sweep-analyze` command: every arm of the sweep's grid
// (combinations.mjs) compared, on one study's split, with the recorded
// default rule arm and with every library's recorded arms, in both windows,
// at 95% and with no decision. Exploratory: nothing here enters a verdict.
//
//   rule-sweep-analyze --network <name> --study <run id> [--study-root <dir>]
//                      [--split exploration|confirmation] [--analysis-freeze-tx <hash>]
//                      --sweep-root <dir> --sweep-prefix <prefix>
//                      [--reference <results.json>] [--choice <choice.json>]
//                      [--workers <n>] [--resamples <n>] --out <dir>
//
// The study's run is read under --study-root (RESEARCH_SIM_HOME by default)
// and never written; the sweep's stages are
// <sweep root>/<network>/<prefix>-<combination>/replay-<window>, one per
// combination, each listing the study stage's wallets (wallets.json equal
// byte for byte). The values come from values.mjs, which splices each
// combination's rule records into the study's records of each wallet and
// reduces them with the frozen reader. The cells use the frozen statistics
// (analysis/stats.mjs bootstrap at its 10,000 resamples, 95% intervals).
//
// Per arm c (the default arm d is the recorded absorption-on rule arm), per
// window, over the token-holding wallets with the study's weights, and over
// the ADA-only wallets of the recent window at weight 1 in one bootstrap group
// (as analysis/ada-only.mjs reads them):
//   vsDefault   failures (weighted mean) and fees (weighted median) against d,
//               cells sweep/default/<outcome>
//   layout      question 2's cells with c in the rule's absorption-on arm,
//               under their study names (q2/<outcome>/<library>/on-vs-layout),
//               so each draws the study's resamples
//   own         c against each library's L/own, c's one run against every
//               repetition, cells sweep/own/<outcome>/<library>
//   end         the end state's six measures (two for the ADA-only wallets),
//               weighted mean and median, cells sweep/end/<metric>/<statistic>
//   endVsDefault  the end state minus d's, cells sweep/end-vs-default/...
//   endVsLayout, endVsOwn  the end state minus each library's L/layout and
//               L/own, weighted mean and median without intervals; d's
//               difference from each library is the study's own end-state item
//   breakdown   (token-holding) failures and fees against d within each size
//               group, merged from B3 down while a group holds under 10
//               wallets, and within each value of the fragmentation flag,
//               cells sweep/default/<outcome>/size/<groups> and .../frag/<yes|no>
// Each window's suffix follows the study's: none for the recent window,
// `peak`, and `ada-only`. A cell's name carries no combination, so every
// combination draws the same resamples for one comparison. A cell of fewer
// than 10 wallets is written with its count and no estimate.
//
// The criterion's figures (choice.mjs) are written for every arm of the
// pilot's recent window, and for each breakdown cell of either split the
// arm the criterion ranks first among them there; the choice itself is made
// by rule-sweep-choose from the pilot's results. --choice marks the pilot's
// choice in the confirmation's results.
//
// The control (--reference, the study's own analysis results.json): the
// default arm's question 2 cells must equal the study's, name, count,
// estimate, 95% interval, resamples and dropped, in every window and
// population; and every wallet's figures against d of the default arm must be
// 0. A failed control is written and the command exits non-zero.
//
// Outputs (directory 0700, files 0600): results.json, results.md and
// inputs.json. No wallet id, no per-wallet table.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import { openStudy } from '../analysis/read.mjs';
import { bootstrap, weightedMean, weightedMedian, LEVEL_REPORT, MIN_CELL_WALLETS, RESAMPLES } from '../analysis/stats.mjs';
import { cellName } from '../analysis/questions.mjs';
import { END_METRICS } from '../analysis/items.mjs';
import { canonicalJson } from '../analysis/command.mjs';
import { formatHashList } from '../hash.mjs';
import { ensureDir, writePrivate, homeDir } from '../history/paths.mjs';
import { GRID_A, armsOf, combinationSha256, gridSha256 } from './combinations.mjs';
import { readValues, LIBRARIES, OUTCOMES, Q, QINDEX } from './values.mjs';
import { rankArms, DEFAULT_ARM, CRITERION } from './choice.mjs';

export const FORMAT = 1;
const LEVELS = [LEVEL_REPORT];
const LEVEL = String(LEVEL_REPORT);
const STAT = Object.freeze({ failures: 'mean', fees: 'median' });
const ADA_ONLY_METRICS = Object.freeze(['utxos', 'planFee']);
const SIZE_ORDER = Object.freeze(['B3', 'B2', 'B1', 'B0']);

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const fileSha = (p) => sha256(readFileSync(p));
const refuse = (m) => {
  throw new Error(`refusing: ${m}`);
};
const withSuffix = (name, suffix) => (suffix ? `${name}/${suffix}` : name);

// The options, checked.
export function analyzeOptions(o) {
  const need = (k) => {
    if (o[k] === undefined || o[k] === null || o[k] === '' || o[k] === true) refuse(`--${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)} is required`);
    return o[k];
  };
  const out = resolve(need('out'));
  if (existsSync(out) && readdirSync(out).length) refuse(`--out ${out} is not empty`);
  const workers = o.workers === undefined ? 1 : Number(o.workers);
  if (!Number.isSafeInteger(workers) || workers < 1) refuse('--workers takes a positive whole number');
  const resamples = o.resamples === undefined ? RESAMPLES : Number(o.resamples);
  if (!Number.isSafeInteger(resamples) || resamples < 1) refuse('--resamples takes a positive whole number');
  const prefix = need('sweepPrefix');
  if (!/^[A-Za-z0-9._-]+$/.test(prefix)) refuse('--sweep-prefix is letters, digits, dot, dash and underscore');
  return {
    network: need('network'),
    study: need('study'),
    studyRoot: o.studyRoot ? resolve(o.studyRoot) : homeDir(),
    split: o.split === undefined ? null : o.split,
    analysisFreezeTx: o.analysisFreezeTx === undefined ? null : o.analysisFreezeTx,
    sweepRoot: resolve(need('sweepRoot')),
    prefix,
    reference: o.reference ? resolve(o.reference) : null,
    choice: o.choice ? resolve(o.choice) : null,
    out,
    workers,
    resamples,
    quiet: !!o.quiet
  };
}

const readJson = (p, what) => {
  if (!existsSync(p)) refuse(`${what} is missing (${p})`);
  return JSON.parse(readFileSync(p, 'utf8'));
};

// The sweep's stages of a window, checked against the study stage.
function sweepStages(o, ctx, window, grid) {
  return grid.map((c) => {
    const dir = join(o.sweepRoot, o.network, `${o.prefix}-${c.id}`, `replay-${window}`);
    const done = readJson(join(dir, 'done.json'), `the stage of ${c.id} (${window}) done.json`);
    if (fileSha(join(dir, 'run.json')) !== done.runSha256) refuse(`the stage of ${c.id} (${window}): done.json belongs to another run.json`);
    const run = readJson(join(dir, 'run.json'), `the stage of ${c.id} run.json`);
    if (run.command !== 'rule-sweep' || !run.combination || run.combination.id !== c.id || run.combinationSha256 !== combinationSha256(c)) refuse(`the stage of ${c.id} (${window}) was run for another combination`);
    if (run.plan !== window) refuse(`the stage of ${c.id} (${window}) is of the plan ${run.plan}`);
    if (fileSha(join(dir, 'wallets.json')) !== ctx.walletsSha256) refuse(`the stage of ${c.id} (${window}) lists other wallets than the study stage`);
    return { combination: { id: c.id, absorb: [...c.absorb] }, dir, done, doneSha256: fileSha(join(dir, 'done.json')) };
  });
}

// One window's values, the combinations shared out among threads.
async function windowValues(job, stages, workers) {
  const n = Math.max(1, Math.min(workers, stages.length));
  const shares = Array.from({ length: n }, () => []);
  stages.forEach((s, i) => shares[i % n].push({ combination: s.combination, dir: s.dir, done: s.done }));
  if (n === 1) return [await readValues({ ...job, stages: shares[0] })];
  const url = new URL('./values-worker.mjs', import.meta.url);
  return Promise.all(shares.map((share) => new Promise((res, rej) => {
    const w = new Worker(url, { workerData: { ...job, stages: share } });
    w.once('message', (m) => (m.ok ? res(m.result) : rej(new Error(m.error))));
    w.once('error', rej);
    w.once('exit', (code) => code !== 0 && rej(new Error(`a values thread exited ${code}`)));
  })));
}

// Size-group cells from B3 down to B0: a group under 10 wallets is merged
// with the next smaller one; a remainder at B0 under 10 joins the last cell.
export function sizeCells(counts) {
  const cells = [];
  let groups = [];
  let n = 0;
  for (const g of SIZE_ORDER) {
    groups.push(g);
    n += counts[g] || 0;
    if (n >= MIN_CELL_WALLETS) {
      cells.push({ groups, n });
      groups = [];
      n = 0;
    }
  }
  if (groups.length) {
    if (cells.length) {
      const last = cells[cells.length - 1];
      last.groups = [...last.groups, ...groups];
      last.n += n;
    } else if (n > 0) cells.push({ groups, n });
  }
  return cells.map((c) => ({ ...c, groups: [...c.groups].sort(), label: [...c.groups].sort().join('+') }));
}

// A bootstrap cell's wallets for a quantity over a population.
function cellWallets(pop, values, q, groupOf) {
  const out = [];
  for (const w of pop) {
    const v = values[w.index * Q + q];
    if (!Number.isNaN(v)) out.push({ id: w.id, group: groupOf(w), weight: w.weight, v: [v] });
  }
  return out;
}

const shown = (c) => (c.n >= MIN_CELL_WALLETS ? c : { ...c, estimate: null, intervals: Object.fromEntries(LEVELS.map((l) => [String(l), null])) });

// The point estimates of a quantity over a population: weighted mean and median.
function point(pop, values, q) {
  const v = [];
  const w = [];
  const ids = [];
  for (const x of pop) {
    const y = values[x.index * Q + q];
    if (Number.isNaN(y)) continue;
    v.push(y);
    w.push(x.weight);
    ids.push(x.id);
  }
  if (v.length < MIN_CELL_WALLETS) return { n: v.length, mean: null, median: null };
  return { n: v.length, mean: weightedMean(v, w), median: weightedMedian(v, w, ids) };
}

// W: the libraries for which the arm's question 2 failures estimate (the
// weighted mean over the wallets with a value) is below d's, over `pop`.
function winsOf(pop, values, dValues, libraries) {
  let wins = 0;
  for (const lib of libraries) {
    const q = QINDEX[`layout/failures/${lib}`];
    const est = (vals) => {
      const v = [];
      const w = [];
      for (const x of pop) {
        const y = vals[x.index * Q + q];
        if (Number.isNaN(y)) continue;
        v.push(y);
        w.push(x.weight);
      }
      return weightedMean(v, w);
    };
    const c = est(values);
    const d = est(dValues);
    if (c !== null && d !== null && c < d) wins++;
  }
  return wins;
}

// The cells of one population for every arm. pop: the wallets' meta;
// suffix: the window's; metrics: the end-state measures; breakdown: whether
// to break down by size group and fragmentation flag.
async function populationCells(pop, arms, armValues, { suffix, metrics, breakdown, groupOf, workers, resamples, say, label }) {
  const libraries = LIBRARIES.filter((lib) => pop.some((w) => w.both.includes(lib)));
  const sizes = breakdown ? sizeCells(Object.fromEntries(['B0', 'B1', 'B2', 'B3'].map((g) => [g, pop.filter((w) => w.group === g).length]))) : [];
  const frag = breakdown && pop.some((w) => typeof w.fragmented === 'boolean') ? [['yes', true], ['no', false]] : [];
  const scopes = [...sizes.map((s) => ({ kind: 'size', label: s.label, wallets: pop.filter((w) => s.groups.includes(w.group)) })), ...frag.map(([l, v]) => ({ kind: 'frag', label: l, wallets: pop.filter((w) => w.fragmented === v) }))];
  const rows = [];
  const raw = {};
  const dValues = armValues[DEFAULT_ARM].values;
  for (const a of arms) {
    const { values, stopped } = armValues[a.arm];
    const specs = [];
    const add = (key, name, statistic, wallets) => specs.push({ key, name, statistic, wallets });
    for (const o of OUTCOMES) add(`vsDefault/${o}`, withSuffix(`sweep/default/${o}`, suffix), STAT[o], cellWallets(pop, values, QINDEX[`vsDefault/${o}`], groupOf));
    for (const lib of libraries) for (const o of OUTCOMES) add(`layout/${o}/${lib}`, cellName('q2', o, lib, 'on', 'layout', suffix), STAT[o], cellWallets(pop, values, QINDEX[`layout/${o}/${lib}`], groupOf));
    for (const lib of libraries) for (const o of OUTCOMES) add(`own/${o}/${lib}`, withSuffix(`sweep/own/${o}/${lib}`, suffix), STAT[o], cellWallets(pop, values, QINDEX[`own/${o}/${lib}`], groupOf));
    for (const m of metrics) for (const s of ['mean', 'median']) {
      add(`end/${m}/${s}`, withSuffix(`sweep/end/${m}/${s}`, suffix), s, cellWallets(pop, values, QINDEX[`end/${m}`], groupOf));
      add(`endVsDefault/${m}/${s}`, withSuffix(`sweep/end-vs-default/${m}/${s}`, suffix), s, cellWallets(pop, values, QINDEX[`endVsDefault/${m}`], groupOf));
    }
    for (const sc of scopes) for (const o of OUTCOMES) add(`breakdown/${sc.kind}/${sc.label}/${o}`, withSuffix(`sweep/default/${o}/${sc.kind}/${sc.label}`, suffix), STAT[o], cellWallets(sc.wallets, values, QINDEX[`vsDefault/${o}`], groupOf));
    const cells = await bootstrap(specs.map(({ name, statistic, wallets }) => ({ name, statistic, wallets })), { workers, resamples, levels: LEVELS });
    const byKey = Object.fromEntries(specs.map((s, i) => [s.key, cells[i]]));
    raw[a.arm] = byKey;
    const row = { arm: a.arm, combination: a.combination, absorb: a.absorb, order: a.order, settings: a.settings, stopped, vsDefault: {}, layout: { failures: {}, fees: {} }, own: { failures: {}, fees: {} }, end: {}, endVsDefault: {}, endVsLayout: {}, endVsOwn: {}, breakdown: {} };
    for (const o of OUTCOMES) row.vsDefault[o] = shown(byKey[`vsDefault/${o}`]);
    for (const lib of libraries) for (const o of OUTCOMES) {
      row.layout[o][lib] = shown(byKey[`layout/${o}/${lib}`]);
      row.own[o][lib] = shown(byKey[`own/${o}/${lib}`]);
    }
    for (const m of metrics) {
      row.end[m] = { mean: shown(byKey[`end/${m}/mean`]), median: shown(byKey[`end/${m}/median`]) };
      row.endVsDefault[m] = { mean: shown(byKey[`endVsDefault/${m}/mean`]), median: shown(byKey[`endVsDefault/${m}/median`]) };
      row.endVsLayout[m] = Object.fromEntries(libraries.map((lib) => [lib, point(pop, values, QINDEX[`endVsLayout/${m}/${lib}`])]));
      row.endVsOwn[m] = Object.fromEntries(libraries.map((lib) => [lib, point(pop, values, QINDEX[`endVsOwn/${m}/${lib}`])]));
    }
    for (const sc of scopes) row.breakdown[`${sc.kind}/${sc.label}`] = Object.fromEntries(OUTCOMES.map((o) => [o, shown(byKey[`breakdown/${sc.kind}/${sc.label}/${o}`])]));
    row.criterion = { W: a.arm === DEFAULT_ARM ? 0 : winsOf(pop, values, dValues, libraries), dF: row.vsDefault.failures.estimate, R: row.vsDefault.fees.estimate };
    rows.push(row);
    say(`${label}: ${a.arm} (${rows.length} of ${arms.length})`);
  }
  // The arm the criterion ranks first within each breakdown cell.
  const best = scopes.map((sc) => {
    const crit = rows.map((r) => {
      const b = r.breakdown[`${sc.kind}/${sc.label}`];
      return { arm: r.arm, order: r.order, stopped: r.stopped, W: r.arm === DEFAULT_ARM ? 0 : winsOf(sc.wallets, armValues[r.arm].values, dValues, libraries), dF: b.failures.estimate, R: b.fees.estimate };
    });
    const ranked = rankArms(crit);
    const top = crit.find((c) => c.arm === ranked.chosen) || null;
    return { cell: `${sc.kind}/${sc.label}`, wallets: sc.wallets.length, best: ranked.chosen, isDefault: ranked.chosen === DEFAULT_ARM, figures: top ? { W: top.W, dF: top.dF, R: top.R } : null, ranked: ranked.ranking.length, excluded: ranked.excluded.length };
  });
  return { wallets: pop.length, libraries, sizeCells: sizes.map((s) => ({ label: s.label, groups: s.groups, wallets: s.n })), arms: rows, breakdownBest: best, raw };
}

const CONTROL_FIELDS = ['name', 'n', 'estimate', 'resamples', 'dropped'];
const controlView = (c) => ({ ...Object.fromEntries(CONTROL_FIELDS.map((k) => [k, c[k]])), interval: c.intervals ? c.intervals[LEVEL] : null });

// The default arm's question 2 cells against the study's.
function controlCells(refCells, raw, libraries) {
  const want = new Map(refCells.filter((c) => c.question === 'q2').map((c) => [c.name, controlView(c)]));
  let compared = 0;
  const differing = [];
  for (const lib of libraries) for (const o of OUTCOMES) {
    const ours = controlView(raw[`layout/${o}/${lib}`]);
    compared++;
    const ref = want.get(ours.name);
    if (!ref || JSON.stringify(ref) !== JSON.stringify(ours)) differing.push(ours.name);
    want.delete(ours.name);
  }
  for (const name of want.keys()) differing.push(name);
  return { compared, differing };
}

// Every wallet's figures against d of the default arm: 0 or none.
function defaultAgainstItself(pop, values) {
  let bad = 0;
  for (const w of pop) for (const o of OUTCOMES) {
    const v = values[w.index * Q + QINDEX[`vsDefault/${o}`]];
    if (!Number.isNaN(v) && v !== 0) bad++;
  }
  return bad;
}

function renderCell(c) {
  if (!c || c.estimate === null) return c ? `n ${c.n}` : '';
  const i = c.intervals[LEVEL];
  const f = (x) => (Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(4));
  return `${f(c.estimate)} [${i ? `${f(i[0])}, ${f(i[1])}` : 'none'}] (n ${c.n})`;
}

function renderMd(results) {
  let md = `# Rule settings sweep (exploratory)\n\nComputed on the ${results.split ? `${results.split} split` : 'synthetic study'}, ${results.arms} arms of grid A, 95% intervals, no decision.\n`;
  if (results.control) md += `\nControl: ${results.control.passed ? 'passed' : 'FAILED'} (${results.control.compared} question 2 cells compared).\n`;
  if (results.choice) md += `\nChoice: ${results.choice.arm}${results.choice.isDefault ? ' (the default)' : ''}.\n`;
  for (const [w, pops] of Object.entries(results.windows)) {
    for (const [p, r] of Object.entries(pops)) {
      md += `\n## ${w}, ${p === 'token' ? 'token-holding wallets' : 'ADA-only wallets'} (${r.wallets})\n\n| arm | stopped | failures vs default | fees vs default |${r.arms[0] && r.arms[0].criterion && results.split !== 'confirmation' ? ' W |' : ''}\n|---|---|---|---|${results.split !== 'confirmation' ? '---|' : ''}\n`;
      for (const a of r.arms) md += `| ${a.arm} | ${a.stopped} | ${renderCell(a.vsDefault.failures)} | ${renderCell(a.vsDefault.fees)} |${results.split !== 'confirmation' ? ` ${a.criterion.W} |` : ''}\n`;
      if (r.breakdownBest && r.breakdownBest.length) {
        md += '\nBest arm by the criterion within each cell:\n\n| cell | wallets | best | W | dF | R |\n|---|---|---|---|---|---|\n';
        for (const b of r.breakdownBest) md += `| ${b.cell} | ${b.wallets} | ${b.best ?? 'none'} | ${b.figures ? b.figures.W : ''} | ${b.figures && b.figures.dF !== null ? b.figures.dF.toFixed(4) : ''} | ${b.figures && b.figures.R !== null ? b.figures.R.toFixed(4) : ''} |\n`;
      }
    }
  }
  return md;
}

export async function cmdRuleSweepAnalyze(raw) {
  const t0 = performance.now();
  const o = analyzeOptions(raw);
  const say = o.quiet ? () => {} : (m) => process.stderr.write(`[rule-sweep-analyze ${((performance.now() - t0) / 1000).toFixed(0)}s] ${m}\n`);
  const grid = GRID_A;
  const arms = armsOf(grid).map((a) => ({ ...a, settings: grid.find((c) => c.id === a.combination).settings }));
  const synthetic = o.network === 'synthetic';
  const reference = o.reference ? readJson(o.reference, 'the reference results.json') : null;
  const choice = o.choice ? readJson(o.choice, 'choice.json') : null;
  const results = { format: FORMAT, network: o.network, split: o.split, arms: arms.length, gridSha256: gridSha256(grid), criterion: CRITERION, windows: {}, stoppedPairs: {} };
  const files = {};
  const control = { compared: 0, differing: [], defaultNotZero: 0 };
  for (const window of ['recent', 'peak']) {
    const studyOpts = { network: o.network, study: o.study, ...(synthetic ? {} : { split: o.split }), analysisFreezeTx: o.analysisFreezeTx, window, out: o.out, workers: 1, root: o.studyRoot };
    if (synthetic && !existsSync(join(o.studyRoot, o.network, o.study, `replay-${window}`, 'done.json'))) continue;
    const ctx = openStudy(studyOpts);
    const stages = sweepStages(o, ctx, window, grid);
    files[`study/replay-${window}/done.json`] = fileSha(join(ctx.stageDir, 'done.json'));
    files[`study/replay-${window}/wallets.json`] = ctx.walletsSha256;
    for (const s of stages) files[`${s.combination.id}/replay-${window}/done.json`] = s.doneSha256;
    say(`${window}: reading the study stage and ${stages.length} combination stages`);
    const parts = await windowValues({ options: studyOpts }, stages, o.workers);
    const meta = parts[0].wallets;
    for (const p of parts) if (p.wallets.length !== meta.length || p.wallets.some((w, i) => w.id !== meta[i].id || w.skip !== meta[i].skip)) refuse('the values threads read the wallets differently');
    const armValues = Object.assign({}, ...parts.map((p) => p.arms));
    results.stoppedPairs[window] = parts[0].stoppedPairs;
    const kept = meta.filter((w) => !w.skip);
    const token = kept.filter((w) => !w.adaOnly);
    const ada = kept.filter((w) => w.adaOnly);
    const suffix = window === 'peak' ? 'peak' : '';
    const pops = {};
    say(`${window}: ${token.length} token-holding wallets, ${ada.length} ADA-only wallets`);
    const tok = await populationCells(token, arms, armValues, { suffix, metrics: END_METRICS, breakdown: true, groupOf: (w) => w.group, workers: o.workers, resamples: o.resamples, say, label: `${window} token-holding` });
    pops.token = tok;
    control.defaultNotZero += defaultAgainstItself(token, armValues[DEFAULT_ARM].values);
    if (reference) {
      const ref = window === 'recent' ? reference.recent : reference.peak;
      const c = controlCells(ref.questions.cells, tok.raw[DEFAULT_ARM], tok.libraries);
      control.compared += c.compared;
      control.differing.push(...c.differing.map((n) => `${window}: ${n}`));
    }
    if (ada.length && window === 'recent') {
      const a = await populationCells(ada, arms, armValues, { suffix: 'ada-only', metrics: ADA_ONLY_METRICS, breakdown: false, groupOf: () => 'all', workers: o.workers, resamples: o.resamples, say, label: `${window} ADA-only` });
      pops.adaOnly = a;
      control.defaultNotZero += defaultAgainstItself(ada, armValues[DEFAULT_ARM].values);
      if (reference) {
        if (!reference.adaOnly || !reference.adaOnly.all) {
          control.differing.push('the reference holds no ADA-only cells');
        } else {
          const c = controlCells(reference.adaOnly.all.questions.cells, a.raw[DEFAULT_ARM], a.libraries);
          control.compared += c.compared;
          control.differing.push(...c.differing.map((n) => `ada-only: ${n}`));
        }
      }
    }
    for (const p of Object.values(pops)) {
      delete p.raw;
      // The criterion's figures are kept for the pilot alone; no ranking is
      // computed on the confirmation.
      if (o.split === 'confirmation') for (const r of p.arms) delete r.criterion;
    }
    if (pops.token.arms.length && o.split !== 'confirmation') pops.token.criterion = pops.token.arms.map((r) => ({ arm: r.arm, order: r.order, stopped: r.stopped, ...r.criterion }));
    results.windows[window] = pops;
  }
  const passed = control.differing.length === 0 && control.defaultNotZero === 0;
  results.control = reference ? { passed, compared: control.compared, differing: control.differing, defaultNotZero: control.defaultNotZero } : { passed: control.defaultNotZero === 0, compared: 0, differing: [], defaultNotZero: control.defaultNotZero, reference: null };
  if (choice) {
    results.choice = { arm: choice.choice, isDefault: choice.isDefault, sha256: fileSha(o.choice) };
    for (const pops of Object.values(results.windows)) for (const p of Object.values(pops)) for (const r of p.arms) r.pilotChoice = r.arm === choice.choice;
  }
  const inputs = {
    format: FORMAT,
    options: { network: o.network, study: o.study, split: o.split, analysisFreezeTx: o.analysisFreezeTx, sweepPrefix: o.prefix, resamples: o.resamples },
    gridSha256: results.gridSha256,
    reference: o.reference ? fileSha(o.reference) : null,
    choice: o.choice ? fileSha(o.choice) : null,
    files: Object.fromEntries(Object.keys(files).sort().map((k) => [k, files[k]])),
    codeManifestSha256: sha256(formatHashList()),
    node: process.version
  };
  ensureDir(o.out);
  writePrivate(join(o.out, 'results.json'), canonicalJson(results));
  writePrivate(join(o.out, 'results.md'), renderMd(results));
  writePrivate(join(o.out, 'inputs.json'), canonicalJson(inputs));
  say('written');
  return { print: { command: 'rule-sweep-analyze', network: o.network, split: o.split, arms: arms.length, windows: Object.keys(results.windows), control: results.control.passed ? 'passed' : 'FAILED', out: o.out, seconds: Math.round((performance.now() - t0) / 1000) }, failed: !results.control.passed };
}
