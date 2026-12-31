import test from "node:test";
import assert from "node:assert/strict";
import { createRequestGate, RequestQueueFullError } from "../requestGate.js";

test("provider gate bounds concurrent work and rejects excess queued work", async () => {
  const gate = createRequestGate({ maxConcurrent: 1, maxQueue: 1 });
  let releaseFirst;
  let active = 0;
  let peakActive = 0;
  const runTracked = async () => {
    active += 1;
    peakActive = Math.max(peakActive, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
  };

  const first = gate.run(() => new Promise((resolve) => {
    active += 1;
    peakActive = Math.max(peakActive, active);
    releaseFirst = () => { active -= 1; resolve(); };
  }));
  await Promise.resolve();
  const second = gate.run(runTracked);
  assert.equal(gate.active, 1);
  assert.equal(gate.pending, 1);
  await assert.rejects(gate.run(runTracked), RequestQueueFullError);

  releaseFirst();
  await Promise.all([first, second]);
  assert.equal(peakActive, 1);
  assert.equal(gate.pending, 0);
  assert.equal(gate.active, 0);
});

test("provider gate removes an aborted queued request without running it", async () => {
  const gate = createRequestGate({ maxConcurrent: 1, maxQueue: 2 });
  let release;
  const first = gate.run(() => new Promise((resolve) => { release = resolve; }));
  await Promise.resolve();
  const controller = new AbortController();
  let ran = false;
  const queued = gate.run(() => { ran = true; }, { signal: controller.signal });
  controller.abort();
  await assert.rejects(queued, { name: "AbortError" });
  assert.equal(gate.pending, 0);
  release();
  await first;
  assert.equal(ran, false);
});
