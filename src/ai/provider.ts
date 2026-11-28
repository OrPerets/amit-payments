import OpenAI from "openai";
import type { ResponseInputContent } from "openai/resources/responses/responses";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { AnalysisError } from "./errors";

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

export function settings(): Settings {
  const model = process.env.OPENAI_MODEL?.trim() || "gpt-5.4-mini";
  const mini = /^gpt-5\.4-mini(?:-\d{4}-\d\d-\d\d)?$/.test(model);
  if (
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
      18000,
      1000,
      64000,
      true,
    ),
    inputPrice: numberSetting(
      "OPENAI_INPUT_USD_PER_MILLION",
      0.75,
      0.0001,
      2000,
    ),
    outputPrice: numberSetting(
      "OPENAI_OUTPUT_USD_PER_MILLION",
      4.5,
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
    const upper =
      (inputBound * config.inputPrice + config.maxOutput * config.outputPrice) /
      1e6;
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
    usage.estimatedCostUsd +=
      (tokens.input_tokens * config.inputPrice +
        tokens.output_tokens * config.outputPrice) /
      1e6;
    reservedCost -= upper;
    if (response.status !== "completed" || !response.output_text) {
      throw new AnalysisError(
        "השירות החזיר תשובה חלקית או סירב לנתח את המסמך. יש לבחור טווח קצר או להעלות קובץ קריא יותר.",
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
