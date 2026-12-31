export class RequestQueueFullError extends Error {
  constructor() {
    super("The AI request queue is full. Wait for a response to finish, then try again.");
    this.name = "RequestQueueFullError";
    this.status = 503;
  }
}

function abortReason(signal) {
  return signal?.reason instanceof Error ? signal.reason : Object.assign(new Error("Request was canceled."), { name: "AbortError" });
}

export function createRequestGate({
  maxConcurrent = 2,
  requestsPerMinute = 0,
  maxQueue = 25,
  now = () => Date.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) {
  const concurrentLimit = Math.max(1, Math.floor(Number(maxConcurrent) || 1));
  const rpm = Math.max(0, Math.floor(Number(requestsPerMinute) || 0));
  const queueLimit = Math.max(1, Math.floor(Number(maxQueue) || 1));
  const waiting = [];
  const started = [];
  let active = 0;
  let timer = null;

  function clearOldStarts(timestamp) {
    while (started.length && timestamp - started[0] >= 60_000) started.shift();
  }

  function pump() {
    if (timer) { clearTimer(timer); timer = null; }
    const timestamp = now();
    clearOldStarts(timestamp);

    while (active < concurrentLimit && waiting.length) {
      if (rpm > 0 && started.length >= rpm) {
        const waitMs = Math.max(1, started[0] + 60_000 - timestamp);
        timer = setTimer(pump, waitMs);
        timer?.unref?.();
        return;
      }

      const item = waiting.shift();
      if (item.signal?.aborted) {
        item.signal.removeEventListener("abort", item.onAbort);
        item.reject(abortReason(item.signal));
        continue;
      }
      if (item.signal) item.signal.removeEventListener("abort", item.onAbort);
      active += 1;
      started.push(timestamp);
      Promise.resolve()
        .then(item.task)
        .then(item.resolve, item.reject)
        .finally(() => {
          active -= 1;
          pump();
        });
    }
  }

  function run(task, { signal } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortReason(signal));
      if (waiting.length >= queueLimit) return reject(new RequestQueueFullError());
      const item = { task, resolve, reject, signal, onAbort: null };
      item.onAbort = () => {
        const index = waiting.indexOf(item);
        if (index < 0) return;
        waiting.splice(index, 1);
        signal.removeEventListener("abort", item.onAbort);
        reject(abortReason(signal));
        pump();
      };
      if (signal) signal.addEventListener("abort", item.onAbort, { once: true });
      waiting.push(item);
      pump();
    });
  }

  return {
    run,
    get pending() { return waiting.length; },
    get active() { return active; },
    get requestsPerMinute() { return rpm || null; },
  };
}
