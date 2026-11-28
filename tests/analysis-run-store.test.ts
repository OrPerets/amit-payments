import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { RuntimeCache } from "@vercel/functions";
import type { AnalysisEvent } from "../src/ai/workflow";
import { demoAnalysis } from "../src/domain/demo";
import { runStore } from "../src/server/analysis-run-store";

const token = () => randomBytes(32).toString("hex");
const progress: AnalysisEvent = {
  type: "progress",
  stage: "prepare",
  message: "Private financial progress",
  completed: 0,
  total: 1,
  elapsedMs: 1,
  usage: {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    estimatedCostUsd: 0,
    model: "test",
  },
};
function largeResult(): AnalysisEvent {
  return {
    type: "result",
    analysis: {
      ...demoAnalysis,
      metadata: {
        ...demoAnalysis.metadata,
        warnings: [
          "Private financial detail " +
            randomBytes(1_950_000).toString("base64"),
        ],
      },
    },
    elapsedMs: 950,
    usage: progress.usage,
  };
}

async function withRuntime(
  run: (cache: RuntimeCache, values: Map<string, unknown>) => Promise<void>,
) {
  const values = new Map<string, unknown>();
  const cache: RuntimeCache = {
    async get(key) {
      return values.get(key) ?? null;
    },
    async set(key, value, options) {
      assert.equal(options?.name, "");
      assert.ok(options?.ttl && options.ttl <= 1800);
      assert.ok(Buffer.byteLength(JSON.stringify(value)) < 2_000_000);
      values.set(key, value);
    },
    async delete(key) {
      values.delete(key);
    },
    async expireTag() {
      throw new Error("Unexpected tag invalidation");
    },
  };
  const symbol = Symbol.for("@vercel/request-context");
  const globals = globalThis as Record<symbol, unknown>;
  const former = globals[symbol];
  const env = process.env.VERCEL;
  process.env.VERCEL = "1";
  globals[symbol] = { get: () => ({ cache }) };
  try {
    await run(cache, values);
  } finally {
    if (former === undefined) delete globals[symbol];
    else globals[symbol] = former;
    if (env === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = env;
  }
}

test("independent handles are bound to the full authenticated cookie and per-tab token", async () => {
  const id = token();
  assert.throws(() => runStore("cookie", "short"), /Invalid analysis handle/);
  assert.throws(() => runStore("", id), /Invalid analysis handle/);
  const writer = runStore("same-user.session-one", id);
  await writer.write(progress);
  assert.deepEqual(
    await runStore("same-user.session-one", id).read(),
    progress,
  );
  assert.equal(await runStore("same-user.session-two", id).read(), null);
  assert.equal(await runStore("same-user.session-one", token()).read(), null);
  await writer.cancel();
  assert.ok(await writer.isCancelled());
  await writer.write(progress);
  assert.equal(await writer.read(), null);
});

test("even an over-retaining backend cannot serve records after their 30-minute deadline", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100000 });
  await withRuntime(async () => {
    const store = runStore("privatesession", token());
    await store.write(progress);
    t.mock.timers.tick(1800_001);
    assert.equal(await store.read(), null);
    await store.cancel();
    t.mock.timers.tick(1800_001);
    assert.equal(await store.isCancelled(), false);
  });
});

test("encrypted large results are chunked, readable across handles, and purged on cancellation", async () => {
  await withRuntime(async (_cache, values) => {
    const id = token(),
      session = "sensitive-session";
    const writer = runStore(session, id),
      reader = runStore(session, id);
    const result = largeResult();
    await writer.write(result);
    assert.ok(values.size >= 3);
    assert.ok(
      [...values.keys()].every((k) => !k.includes(session) && !k.includes(id)),
    );
    assert.ok(
      [...values.values()].every(
        (v) =>
          typeof v === "string" &&
          !v.includes("Private financial") &&
          !v.includes("demo-unit-"),
      ),
    );
    assert.deepEqual(await reader.read(), result);
    const part = [...values.keys()].find((k) => k.endsWith("-0"))!;
    const original = values.get(part) as string;
    values.delete(part);
    await assert.rejects(reader.read(), /unavailable/);
    values.set(part, original);
    await reader.cancel();
    assert.equal(await writer.read(), null);
    assert.equal(values.size, 1);
  });
});

test("a partial chunk write leaves the last complete event visible; a failed initial write rejects", async () => {
  await withRuntime(async (cache, values) => {
    const store = runStore("session", token());
    await store.write(progress);
    const set = cache.set;
    cache.set = async (key, value, options) => {
      if (!key.endsWith("-1")) await set(key, value, options);
    };
    await assert.rejects(store.write(largeResult()), /unavailable/);
    assert.deepEqual(await store.read(), progress);
    assert.equal(values.size, 1);
    cache.set = async () => {};
    await assert.rejects(
      runStore("session", token()).write(progress),
      /unavailable/,
    );
  });
});

test("a concurrent cancellation beats final publication", async () => {
  await withRuntime(async (cache, values) => {
    const id = token(),
      writer = runStore("session", id),
      reader = runStore("session", id);
    await writer.write(progress);
    let reached!: () => void, release!: () => void;
    const entered = new Promise<void>((r) => {
      reached = r;
    });
    const released = new Promise<void>((r) => {
      release = r;
    });
    const set = cache.set;
    cache.set = async (key, value, options) => {
      if (key.endsWith("-head")) {
        reached();
        await released;
      }
      await set(key, value, options);
    };
    const writing = writer.write({
      ...progress,
      type: "error",
      message: "Finished with an error",
    });
    await entered;
    await reader.cancel();
    release();
    await writing;
    assert.equal(await reader.read(), null);
    assert.ok(await writer.isCancelled());
    assert.equal(values.size, 1);
  });
});

test("a failed head readback retains already-published chunks for retry", async () => {
  await withRuntime(async (cache) => {
    const id = token();
    const store = runStore("session", id);
    const result = largeResult();
    const get = cache.get;
    cache.get = async (key) => (key.endsWith("-head") ? null : get(key));
    await assert.rejects(store.write(result), /unavailable/);
    cache.get = get;
    assert.deepEqual(await runStore("session", id).read(), result);
  });
});

test("hosted work cannot downgrade to local storage if a request loses its platform cache", async () => {
  await withRuntime(async () => {
    const store = runStore("session", token());
    await store.write(progress);
    const globals = globalThis as Record<symbol, unknown>;
    const context = Symbol.for("@vercel/request-context");
    delete globals[context];
    const previous = process.env.RUNTIME_CACHE_DISABLE_BUILD_CACHE;
    process.env.RUNTIME_CACHE_DISABLE_BUILD_CACHE = "true";
    try {
      await assert.rejects(store.read(), /unavailable/);
    } finally {
      if (previous === undefined)
        delete process.env.RUNTIME_CACHE_DISABLE_BUILD_CACHE;
      else process.env.RUNTIME_CACHE_DISABLE_BUILD_CACHE = previous;
    }
  });
});
