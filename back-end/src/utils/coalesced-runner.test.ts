import { test } from "node:test";
import assert from "node:assert/strict";

import { createCoalescedRunner } from "./coalesced-runner.js";

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((r) => setImmediate(r));

test("coalesced runner: sem execução em andamento, roda imediatamente", async () => {
  const runCoalesced = createCoalescedRunner();
  let runs = 0;
  await runCoalesced("s1", async () => {
    runs += 1;
  });
  assert.equal(runs, 1);
});

test("coalesced runner: N chamadas durante uma execução viram UMA execução seguinte, iniciada depois dela", async () => {
  const runCoalesced = createCoalescedRunner();
  const events: string[] = [];
  const first = deferred();
  let started = 0;

  const run = () => {
    started += 1;
    const n = started;
    events.push(`start ${n}`);
    return (n === 1 ? first.promise : Promise.resolve()).then(() => {
      events.push(`end ${n}`);
    });
  };

  const a = runCoalesced("s1", run);
  const b = runCoalesced("s1", run);
  const c = runCoalesced("s1", run);
  const d = runCoalesced("s1", run);
  await tick();
  assert.equal(started, 1, "as chamadas concorrentes não disparam execuções paralelas");

  first.resolve();
  await Promise.all([a, b, c, d]);
  assert.equal(started, 2, "4 chamadas → 2 execuções");
  assert.deepEqual(events, ["start 1", "end 1", "start 2", "end 2"]);
});

test("coalesced runner: quem chegou durante a execução só resolve após a execução seguinte (não lê estado anterior ao pedido)", async () => {
  const runCoalesced = createCoalescedRunner();
  const first = deferred();
  let finished = 0;
  let calls = 0;
  const run = () => {
    calls += 1;
    return (calls === 1 ? first.promise : Promise.resolve()).then(() => {
      finished += 1;
    });
  };

  const early = runCoalesced("s1", run);
  const late = runCoalesced("s1", run);
  first.resolve();
  await early;
  assert.equal(finished, 1);
  await late;
  assert.equal(finished, 2);
});

test("coalesced runner: chaves diferentes rodam em paralelo; após terminar, uma nova chamada roda de novo", async () => {
  const runCoalesced = createCoalescedRunner();
  let runs = 0;
  const run = async () => {
    runs += 1;
  };
  await Promise.all([runCoalesced("s1", run), runCoalesced("s2", run)]);
  assert.equal(runs, 2);
  await runCoalesced("s1", run);
  assert.equal(runs, 3);
});

test("coalesced runner: erro da execução vai para quem a aguardava; a seguinte ainda roda", async () => {
  const runCoalesced = createCoalescedRunner();
  const first = deferred();
  let calls = 0;
  const run = () => {
    calls += 1;
    return calls === 1 ? first.promise : Promise.resolve();
  };
  const failing = runCoalesced("s1", run);
  const next = runCoalesced("s1", run);
  first.reject(new Error("falhou"));
  await assert.rejects(failing, /falhou/);
  await next;
  assert.equal(calls, 2);
});
