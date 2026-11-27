// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// The Koios client's retries: a request that gets no response, or whose body
// is cut off, is sent again on the 5xx schedule; when the retries run out the
// error names undici's network error and no query string.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Koios, RETRIES, noResponseReason } from '../../src/koios.mjs';

const netError = (message, code, causeMessage) => Object.assign(new TypeError(message), { cause: Object.assign(new Error(causeMessage), { code }) });
const reset = () => netError('fetch failed', 'ECONNRESET', 'read ECONNRESET');

// A fake fetch that plays `steps` in order: an Error is thrown, a function is
// called for the response, anything else is a JSON body with status 200.
function fakeFetch(steps) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const s = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (s instanceof Error) throw s;
    if (typeof s === 'function') return s();
    return new Response(JSON.stringify(s), { status: 200 });
  };
  return { calls, fetch };
}

function client(steps) {
  const f = fakeFetch(steps);
  const waits = [];
  const k = new Koios('preprod', { fetch: f.fetch, sleep: async (ms) => waits.push(ms) });
  return { k, calls: f.calls, retryWaits: () => waits.filter((ms) => ms >= 1000) };
}

test('a request with no response is sent again and its answer returned', async () => {
  const c = client([reset(), reset(), [{ block_no: 7 }]]);
  assert.deepEqual(await c.k.request('GET', '/tip'), [{ block_no: 7 }]);
  assert.equal(c.calls.length, 3);
  assert.deepEqual(c.retryWaits(), [1000, 2000]);
  assert.equal(c.k.requests, 3);
});

test('a body cut off is sent again', async () => {
  const cut = () => ({ status: 200, ok: true, headers: new Headers(), text: async () => { throw netError('terminated', 'UND_ERR_SOCKET', 'other side closed'); } });
  const c = client([cut, [1, 2]]);
  assert.deepEqual(await c.k.request('POST', '/account_utxos?offset=0', { _stake_addresses: ['x'] }), [1, 2]);
  assert.equal(c.calls.length, 2);
  assert.equal(c.calls[1].init.body, JSON.stringify({ _stake_addresses: ['x'] }));
});

test('when the retries run out the error names the network error, not the query string', async () => {
  const stake = 'stake_test1uqfu74w3wh4gfzu8m6e7j987h4lq9r3t7ef5gaw497uu85qsqfy27';
  const c = client([reset()]);
  await assert.rejects(c.k.request('GET', `/account_txs?_stake_address=${stake}&offset=0`), (e) => {
    assert.equal(e.message, `Koios GET /account_txs: no response after ${RETRIES + 1} attempts: fetch failed (ECONNRESET read ECONNRESET)`);
    assert.ok(!e.message.includes(stake));
    assert.equal(e.cause.cause.code, 'ECONNRESET');
    return true;
  });
  assert.equal(c.calls.length, RETRIES + 1);
  assert.deepEqual(c.retryWaits(), [1000, 2000, 4000, 8000, 16000, 32000]);
});

test('a 5xx is still retried after Retry-After, and a 4xx is not retried', async () => {
  const unavailable = () => new Response('busy', { status: 503, headers: { 'retry-after': '3' } });
  const c = client([unavailable, [0]]);
  assert.deepEqual(await c.k.request('GET', '/tip'), [0]);
  assert.deepEqual(c.retryWaits(), [3000]);

  const bad = client([() => new Response('no such column', { status: 400 }), [0]]);
  await assert.rejects(bad.k.request('GET', '/tip'), /Koios GET \/tip: 400 no such column/);
  assert.equal(bad.calls.length, 1);
});

test('a 5xx on the last attempt is reported with its status', async () => {
  const c = client([() => new Response('gateway', { status: 502 })]);
  await assert.rejects(c.k.request('GET', '/tip'), /Koios GET \/tip: 502 gateway/);
  assert.equal(c.calls.length, RETRIES + 1);
});

test('a body that is not JSON is not retried', async () => {
  const c = client([() => new Response('<html>', { status: 200 }), [0]]);
  await assert.rejects(c.k.request('GET', '/tip'), SyntaxError);
  assert.equal(c.calls.length, 1);
});

test('noResponseReason', () => {
  assert.equal(noResponseReason(reset()), 'fetch failed (ECONNRESET read ECONNRESET)');
  assert.equal(noResponseReason(new TypeError('fetch failed')), 'fetch failed');
  assert.equal(noResponseReason(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new AggregateError([]), { code: 'ETIMEDOUT' }) })), 'fetch failed (ETIMEDOUT)');
});
