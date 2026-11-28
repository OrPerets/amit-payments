import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { z } from "zod";
import { createProvider, settings } from "../src/ai/provider";
import { AnalysisError, OutputLimitError } from "../src/ai/errors";

const schema = z.strictObject({ ok: z.boolean() });
const message = (content: object[]) => ({
  type: "message",
  role: "assistant",
  content,
});
const output = (text: string) => [message([{ type: "output_text", text }])];
function setup(t: TestContext, results: object[], inputTokens = 100) {
  const env = { ...process.env };
  t.after(() => {
    process.env = env;
  });
  for (const key of [
    "OPENAI_MODEL",
    "OPENAI_REASONING_EFFORT",
    "OPENAI_MAX_OUTPUT_TOKENS",
    "OPENAI_INPUT_USD_PER_MILLION",
    "OPENAI_OUTPUT_USD_PER_MILLION",
    "ANALYSIS_MAX_COST_USD",
    "ANALYSIS_MAX_CALLS",
  ])
    delete process.env[key];
  process.env.OPENAI_API_KEY = "test-only";
  const config = settings();
  assert.equal(config.model, "gpt-6-luna");
  assert.equal(config.maxOutput, 32768);
  const generated: Record<string, unknown>[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (request: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body));
      assert.equal(payload.model, "gpt-6-luna");
      if (String(request).endsWith("/input_tokens"))
        return Response.json({ input_tokens: inputTokens });
      generated.push(payload);
      const result = results.shift();
      assert.ok(result, "Unexpected additional generation call");
      return Response.json({
        id: "resp_fixture",
        object: "response",
        status: "completed",
        model: "gpt-6-luna",
        usage: {
          input_tokens: inputTokens,
          output_tokens: 50,
          input_tokens_details: { cache_write_tokens: 0, cached_tokens: 0 },
        },
        output: [],
        ...result,
      });
    },
  );
  const provider = createProvider(config, new AbortController().signal);
  const ask = () =>
    provider.ask("stub", schema, "Read synthetic sample.", [
      { type: "input_text", text: "Example" },
    ]);
  return { provider, ask, generated };
}
test("Luna charges truncated calls before adaptive retries and requests no prompt or response storage", async (t) => {
  const { provider, ask, generated } = setup(t, [
    {
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: output('{"ok":'),
    },
    { output: output('{"ok":true}') },
  ]);
  await assert.rejects(ask, OutputLimitError);
  assert.deepEqual(await ask(), { ok: true });
  assert.equal(provider.usage.inputTokens, 200);
  assert.equal(provider.usage.outputTokens, 100);
  assert.equal(provider.usage.estimatedCostUsd, (200 * 0.1 + 100 * 0.5) / 1e6);
  for (const request of generated) {
    assert.equal(request.store, false);
    assert.deepEqual(request.prompt_cache_options, { mode: "explicit" });
    assert.equal(request.service_tier, "default");
  }
});
test("refusals, content filters, empty completions and unknown incomplete statuses produce distinct safe failures", async (t) => {
  const refusal = [message([{ type: "refusal", refusal: "PRIVATE_TEXT" }])];
  const { ask } = setup(t, [
    {
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: refusal,
    },
    { status: "incomplete", incomplete_details: { reason: "content_filter" } },
    { status: "incomplete" },
    { status: "completed" },
  ]);
  const texts = new Set<string>();
  for (let i = 0; i < 4; i++)
    await assert.rejects(ask, (e: unknown) => {
      assert.ok(e instanceof AnalysisError);
      assert.ok(!(e instanceof OutputLimitError));
      assert.ok(!e.message.includes("PRIVATE_TEXT"));
      texts.add(e.message);
      return true;
    });
  assert.equal(texts.size, 4);
});
test("Luna long-context pricing applies to the entire request", async (t) => {
  const n = 272001;
  const { ask, provider } = setup(t, [{ output: output('{"ok":true}') }], n);
  await ask();
  assert.equal(
    provider.usage.estimatedCostUsd,
    (n * 0.1 * 2 + 50 * 0.5 * 1.5) / 1e6,
  );
});
