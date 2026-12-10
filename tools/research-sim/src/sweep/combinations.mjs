// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The rule-settings sweep's combinations: other settings of UnFrack.It's
// H-12 rule (select2.mjs with planner2.mjs behind it), replayed on the rule
// arms alone. A combination is { id, settings, absorb }: `settings` the
// planner settings the rule runs with, written as the keys that differ from
// the planner's defaults (the default combination's are {}), and `absorb` the
// absorption settings it runs, [true, false] or [true]. One combination and
// one absorption setting make an arm, `<id>/on` or `<id>/off`.
//
// The treatment merges a combination's settings over its defaults
// (planner2.mjs mergeSettings) and ignores a key it does not know, so a
// misspelled key would run the defaults unseen. checkSettings refuses, before
// anything runs, a key the defaults lack, a value of the wrong type or outside
// its set, and a research setting off its default (the rule fails every
// payment with settings-not-supported then). The defaults are written out
// here (DEFAULTS), so the check needs no treatment; checkDefaults refuses a
// treatment whose DEFAULT_SETTINGS2 differs from them.
//
// Grid A, in grid order: each of 25 layouts (the count cap bundleSize 10, 20,
// 30 or 60, fungible isolation off, per asset or per policy, non-fungible
// isolation off or on, and maxUnlock), each with the dust threshold 2 ADA and
// absorption on and off, then with absorption on at a dust threshold of 1 ADA
// and of 5 ADA; then roll-up off on the default layout, absorption on and off.
// 76 combinations, 102 arms. The default combination comes first, so a tie
// in the choice (choice.mjs) goes to the default.

import { createHash } from 'node:crypto';

// planner2.mjs DEFAULT_SETTINGS2 as the pinned treatment defines it.
export const DEFAULTS = Object.freeze({
  bundleSize: 30,
  isolateFungible: false,
  isolateNonfungible: false,
  rollupLovelace: true,
  reserve: Object.freeze({ count: 8, collateralAda: 5, rule: 'ladder' }),
  maxUnlock: false,
  fungibleIsolation: 'asset',
  maxUnlockMixClasses: false,
  txOrder: 'freed',
  dustAda: 2,
  collateralBandAda: null,
  offerPartialSplit: true,
  chainChange: true,
  mergeComponents: true,
  ladderFloor: 'dust',
  collateralTarget: 'reachable',
  grouping: 'policy',
  groupingSeed: null,
  pureAdaOnly: 'rules',
  control: null
});

// The research settings: any value off its default fails every payment.
export const RESEARCH_SETTINGS = Object.freeze(['grouping', 'groupingSeed', 'pureAdaOnly', 'control', 'reserve.rule']);

const positiveInteger = (v) => Number.isSafeInteger(v) && v > 0;
const wholeNumber = (v) => Number.isSafeInteger(v) && v >= 0;
const positiveAda = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const bool = (v) => typeof v === 'boolean';
const oneOf = (...xs) => (v) => xs.includes(v);
const band = (v) => v === null || (Array.isArray(v) && v.length === 2 && v.every(positiveAda) && v[0] < v[1]);

// What each settable key accepts, with the words a refusal uses.
const ACCEPTS = Object.freeze({
  bundleSize: [positiveInteger, 'a positive whole number'],
  isolateFungible: [bool, 'true or false'],
  isolateNonfungible: [bool, 'true or false'],
  rollupLovelace: [bool, 'true or false'],
  maxUnlock: [bool, 'true or false'],
  fungibleIsolation: [oneOf('asset', 'policy'), "'asset' or 'policy'"],
  maxUnlockMixClasses: [bool, 'true or false'],
  txOrder: [oneOf('freed', 'component'), "'freed' or 'component'"],
  dustAda: [positiveAda, 'a positive number of ADA'],
  collateralBandAda: [band, 'null or [low, high] in ADA'],
  offerPartialSplit: [bool, 'true or false'],
  chainChange: [bool, 'true or false'],
  mergeComponents: [bool, 'true or false'],
  ladderFloor: [oneOf('dust', 'minUtxo'), "'dust' or 'minUtxo'"],
  collateralTarget: [oneOf('reachable', 'fixed'), "'reachable' or 'fixed'"],
  'reserve.count': [wholeNumber, 'a whole number'],
  'reserve.collateralAda': [positiveAda, 'a positive number of ADA']
});

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Refuses settings the sweep cannot run as given; returns them.
export function checkSettings(settings) {
  if (!isObject(settings)) throw new TypeError('a combination\'s settings are an object');
  const check = (path, v, d) => {
    if (RESEARCH_SETTINGS.includes(path)) {
      if (!same(v, d)) throw new TypeError(`settings: ${path} is a research setting, and the rule runs only at its default ${JSON.stringify(d)}`);
      return;
    }
    const a = ACCEPTS[path];
    if (!a[0](v)) throw new TypeError(`settings: ${path} takes ${a[1]}, not ${JSON.stringify(v)}`);
  };
  for (const [k, v] of Object.entries(settings)) {
    if (!Object.hasOwn(DEFAULTS, k)) throw new TypeError(`settings: unknown key ${k}; the planner's defaults have no such setting, so it would be ignored`);
    if (k === 'reserve') {
      if (!isObject(v)) throw new TypeError('settings: reserve is an object of count, collateralAda and rule');
      for (const [r, x] of Object.entries(v)) {
        if (!Object.hasOwn(DEFAULTS.reserve, r)) throw new TypeError(`settings: unknown key reserve.${r}; the planner's defaults have no such setting, so it would be ignored`);
        check(`reserve.${r}`, x, DEFAULTS.reserve[r]);
      }
      continue;
    }
    check(k, v, DEFAULTS[k]);
  }
  return settings;
}

// Refuses a treatment whose defaults differ from DEFAULTS.
export function checkDefaults(defaults) {
  if (canonical(defaults) !== canonical(DEFAULTS)) throw new Error('the treatment\'s DEFAULT_SETTINGS2 differ from the defaults the sweep was written for');
}

// A combination checked: its id, settings and absorption settings.
export function checkCombination(c) {
  if (!isObject(c)) throw new TypeError('a combination is { id, settings, absorb }');
  if (typeof c.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(c.id)) throw new TypeError(`a combination id is lowercase letters, digits and -, not ${JSON.stringify(c.id)}`);
  checkSettings(c.settings);
  if (!same(c.absorb, [true, false]) && !same(c.absorb, [true])) throw new TypeError(`combination ${c.id}: absorb is [true, false] or [true]`);
  return c;
}

const FUNGIBLE = Object.freeze({ off: { isolateFungible: false }, asset: { isolateFungible: true, fungibleIsolation: 'asset' }, policy: { isolateFungible: true, fungibleIsolation: 'policy' } });

// The keys of `full` that differ from the defaults.
function minimal(full) {
  const out = {};
  for (const [k, v] of Object.entries(full)) if (!same(v, DEFAULTS[k])) out[k] = v;
  return out;
}

// The 25 layouts: [label, settings].
function layouts() {
  const out = [];
  for (const b of [30, 10, 20, 60]) {
    for (const f of ['off', 'asset', 'policy']) {
      for (const n of [false, true]) out.push([`b${b}-f${f}-n${n ? 'on' : 'off'}`, minimal({ bundleSize: b, ...FUNGIBLE[f], isolateNonfungible: n })]);
    }
  }
  out.push(['max', { maxUnlock: true }]);
  return out;
}

export function gridA() {
  const out = [];
  for (const [label, s] of layouts()) {
    out.push({ id: `${label}-d2-ron`, settings: s, absorb: [true, false] });
    out.push({ id: `${label}-d1-ron`, settings: { ...s, dustAda: 1 }, absorb: [true] });
    out.push({ id: `${label}-d5-ron`, settings: { ...s, dustAda: 5 }, absorb: [true] });
  }
  out.push({ id: 'b30-foff-noff-d2-roff', settings: { rollupLovelace: false }, absorb: [true, false] });
  return out.map((c) => Object.freeze({ ...checkCombination(c), settings: Object.freeze(c.settings), absorb: Object.freeze(c.absorb) }));
}

export const GRID_A = Object.freeze(gridA());
export const DEFAULT_ID = 'b30-foff-noff-d2-ron';

// Canonical JSON: keys sorted.
export const canonical = (v) => JSON.stringify(v, (_k, x) => (isObject(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');

// A combination's SHA-256, over its canonical JSON.
export const combinationSha256 = (c) => sha256(canonical({ id: c.id, settings: c.settings, absorb: c.absorb }));
// The grid's SHA-256, over the canonical JSON of its combinations in order.
export const gridSha256 = (grid = GRID_A) => sha256(canonical(grid.map((c) => ({ id: c.id, settings: c.settings, absorb: c.absorb }))));

export function combinationOf(id, grid = GRID_A) {
  const c = grid.find((x) => x.id === id);
  if (!c) throw new Error(`no combination ${JSON.stringify(id)} in the grid`);
  return c;
}

// The arms of a grid in grid order: { arm, combination, absorb, order }.
export function armsOf(grid = GRID_A) {
  const out = [];
  for (const c of grid) for (const absorb of c.absorb) out.push({ arm: `${c.id}/${absorb ? 'on' : 'off'}`, combination: c.id, absorb, order: out.length });
  return out;
}
