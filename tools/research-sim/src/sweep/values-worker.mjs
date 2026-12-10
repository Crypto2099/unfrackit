// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Adam K. Dean

// A thread of the sweep's analysis: one window's values for a share of the
// combinations (values.mjs readValues), the arrays transferred back.

import { parentPort, workerData } from 'node:worker_threads';
import { readValues } from './values.mjs';

try {
  const r = await readValues(workerData);
  parentPort.postMessage({ ok: true, result: r }, Object.values(r.arms).map((a) => a.values.buffer));
} catch (e) {
  parentPort.postMessage({ ok: false, error: String((e && e.message) || e) });
}
