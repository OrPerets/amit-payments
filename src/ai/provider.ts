import OpenAI from "openai";
import type { ResponseInputContent } from "openai/resources/responses/responses";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { AnalysisError, OutputLimitError } from "./errors";

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  calls: number;
  model: string;
}
export interface Settings {
  model: string;
  effort: "none" | "low" | "medium" | "high";
  maxOutput: number;
  inputPrice: number;
  outputPrice: number;
  maxCost: number;
  maxCalls: number;
}
function numberSetting(
  name: string,
  fallback: number,
  min: number,
  max: number,
  integer = false,
) {
  const raw = process.env[name]?.trim();
  const value = raw ? Number(raw) : fallback;
  if (
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (integer && !Number.isInteger(value))
  ) {
    throw new AnalysisError(
      "הגדרת תקציב או מגבלה בשירות ה־AI אינה תקינה.",
      503,
    );
  }
  return value;
}

// Standard regional-neutral pricing: https://developers.openai.com/api/docs/models/gpt-6-luna
const lunaModel = /^gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/;
function cost(config: Settings, inputTokens: number, outputTokens: number) {
  const longContext = lunaModel.test(config.model) && inputTokens > 272_000;
  return (
    (inputTokens * config.inputPrice * (longContext ? 2 : 1) +
      outputTokens * config.outputPrice * (longContext ? 1.5 : 1)) /
    1e6
  );
}
export function settings(): Settings {
  const model = process.env.OPENAI_MODEL?.trim() || "gpt-6-luna";
  const luna = lunaModel.test(model);
  const mini = /^gpt-5\.4-mini(?:-\d{4}-\d\d-\d\d)?$/.test(model);
  if (
    !luna &&
    !mini &&
    (!process.env.OPENAI_INPUT_USD_PER_MILLION ||
      !process.env.OPENAI_OUTPUT_USD_PER_MILLION)
  ) {
    throw new AnalysisError(
      "למודל שנבחר נדרשת הגדרת תעריפי קלט ופלט לחישוב התקציב.",
      503,
    );
  }
  const effort = process.env.OPENAI_REASONING_EFFORT || "low";
  if (
    effort !== "none" &&
    effort !== "low" &&
    effort !== "medium" &&
    effort !== "high"
  ) {
    throw new AnalysisError("רמת ההסקה שהוגדרה אינה נתמכת.", 503);
  }
  return {
    model,
    effort,
    maxOutput: numberSetting(
      "OPENAI_MAX_OUTPUT_TOKENS",
      32768,
      1000,
      64000,
      true,
    ),
    inputPrice: numberSetting(
      "OPENAI_INPUT_USD_PER_MILLION",
      luna ? 0.1 : 0.75,
      0.0001,
      2000,
    ),
    outputPrice: numberSetting(
      "OPENAI_OUTPUT_USD_PER_MILLION",
      luna ? 0.5 : 4.5,
      0.0001,
      2000,
    ),
    maxCost: numberSetting("ANALYSIS_MAX_COST_USD", 2, 0.001, 25),
    maxCalls: numberSetting("ANALYSIS_MAX_CALLS", 32, 1, 64, true),
  };
}

export function createProvider(config: Settings, signal: AbortSignal) {
  if (!process.env.OPENAI_API_KEY)
    throw new AnalysisError("חסר מפתח OpenAI בהגדרות השרת.", 503);
  // Avoid SDK environment overrides for destination/logging; source files stay inside the consented provider.
  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
    baseURL: "https://api.openai.com/v1",
    maxRetries: 0,
    timeout: 240000,
    logLevel: "off",
  });
  const usage: Usage = {
    model: config.model,
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    estimatedCostUsd: 0,
  };
  let reservedCost = 0;
  let checks = 0;

  async function ask<T extends z.ZodType>(
    name: string,
    schema: T,
    instructions: string,
    content: ResponseInputContent[],
  ): Promise<z.output<T>> {
    signal.throwIfAborted();
    if (++checks > config.maxCalls)
      throw new AnalysisError(
        "מספר קבוצות העיבוד חורג מהמגבלה. יש לבחור תקופה קצרה יותר.",
      );
    const format = zodTextFormat(schema, name);
    const common = {
      model: config.model,
      instructions,
      input: [{ role: "user" as const, content }],
      text: { format },
      reasoning: { effort: config.effort },
      truncation: "disabled" as const,
    };
    const counted = await client.responses.inputTokens.count(common, {
      signal,
    });
    // Reserve concurrently running requests at full output + conservative schema/accounting margin.
    const inputBound =
      counted.input_tokens * 1.1 +
      Buffer.byteLength(JSON.stringify(format.schema)) +
      512;
    const upper = cost(config, inputBound, config.maxOutput);
    if (usage.estimatedCostUsd + reservedCost + upper > config.maxCost) {
      throw new AnalysisError(
        "המשך העיבוד יחרוג מתקציב הניתוח שהוגדר. יש לבחור תקופה קצרה יותר.",
      );
    }
    signal.throwIfAborted();
    reservedCost += upper;
    usage.calls++;
    // No background runs, Files API objects, server-side conversations or previous_response_id.
    const response = await client.responses.create(
      {
        ...common,
        // Explicit-only mode with no breakpoints disables document prompt caching on Luna.
        ...(lunaModel.test(config.model)
          ? { prompt_cache_options: { mode: "explicit" as const } }
          : {}),
        max_output_tokens: config.maxOutput,
        store: false,
        service_tier: "default",
      },
      { signal },
    );
    const tokens = response.usage;
    if (!tokens)
      throw new AnalysisError("לא התקבל דיווח צריכה מהשירות. העיבוד הופסק.");
    usage.inputTokens += tokens.input_tokens;
    usage.outputTokens += tokens.output_tokens;
    usage.estimatedCostUsd += cost(
      config,
      tokens.input_tokens,
      tokens.output_tokens,
    );
    reservedCost -= upper;
    // Inspect refusal signals before considering a smaller retry. Never surface raw refusal content.
    if (
      response.output?.some(
        (item) =>
          item.type === "message" &&
          item.content.some((part) => part.type === "refusal"),
      )
    ) {
      throw new AnalysisError("OpenAI סירבה לנתח את המסמך. העיבוד הופסק.");
    }
    if (response.status === "incomplete") {
      const reason = response.incomplete_details?.reason;
      if (reason === "max_output_tokens") throw new OutputLimitError();
      if (reason === "content_filter") {
        throw new AnalysisError(
          "מסנן התוכן של OpenAI הפסיק את הניתוח. העיבוד הופסק.",
        );
      }
      throw new AnalysisError(
        "OpenAI החזירה תשובה חלקית ללא דוח שלם. ניתן לנסות שוב.",
      );
    }
    if (response.status !== "completed") {
      throw new AnalysisError(
        "העיבוד ב־OpenAI לא הסתיים בהצלחה. ניתן לנסות שוב.",
      );
    }
    if (!response.output_text?.trim()) {
      throw new AnalysisError(
        "OpenAI סיימה את הבקשה ללא פלט לניתוח. ניתן לנסות שוב.",
      );
    }
    try {
      return schema.parse(JSON.parse(response.output_text));
    } catch {
      throw new AnalysisError("הפלט שהתקבל לא עבר את אימות מבנה הנתונים.");
    }
  }
  return { ask, usage, config };
}
export type Provider = ReturnType<typeof createProvider>;
