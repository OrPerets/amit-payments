import { z } from "zod";
import type { ResponseInputContent } from "openai/resources/responses/responses";
import {
  analysisSchema,
  transactionSchema,
  residentSchema,
  issueSchema,
  metadataSchema,
  type AgentAnalysis,
  type SourceResident,
  type SourceTransaction,
} from "../domain/schema";
import { reconcile } from "../domain/reconcile";
import { prepareDocument, MAX_PAIR_BYTES, type Part } from "./documents";
import { AnalysisError } from "./errors";
import { BASE_INSTRUCTIONS, COVERAGE_INSTRUCTIONS } from "./instructions";
import { type Provider, type Usage } from "./provider";

export type Stage = "prepare" | "extract" | "match" | "validate";
export interface Progress {
  stage: Stage;
  message: string;
  completed: number;
  total: number;
}
const checklist = z.array(
  z.strictObject({
    partId: z.string(),
    checked: z.array(z.int()),
    complete: z.boolean(),
  }),
);
const directSchema = z.strictObject({
  analysis: analysisSchema,
  coverage: checklist,
});
const bankFact = transactionSchema.omit({
  proposals: true,
  candidateResidentIds: true,
  unmatchedReason: true,
});
const bankFacts = z.strictObject({
  metadata: metadataSchema,
  transactions: z.array(bankFact),
  discrepancies: z.array(issueSchema),
  coverage: checklist,
});
const collectionFacts = z.strictObject({
  metadata: metadataSchema,
  residents: z.array(residentSchema),
  discrepancies: z.array(issueSchema),
  coverage: checklist,
});
const proposalRecord = transactionSchema.pick({
  id: true,
  kind: true,
  proposals: true,
  candidateResidentIds: true,
  unmatchedReason: true,
});
const matchSchema = z.strictObject({
  matches: z.array(proposalRecord),
  discrepancies: z.array(issueSchema),
});

export function verifyCoverage(
  parts: Part[],
  coverage: z.infer<typeof checklist>,
) {
  if (parts.length !== coverage.length)
    throw new AnalysisError("לא התקבל אישור לקריאת כל חלקי המסמכים.");
  for (const part of parts) {
    const report = coverage.find((c) => c.partId === part.id);
    const visited = new Set(report?.checked);
    if (
      !report?.complete ||
      visited.size !== part.indexes.length ||
      part.indexes.some((n) => !visited.has(n))
    ) {
      throw new AnalysisError(
        "לא ניתן היה לאמת קריאה מלאה של כל העמודים או השורות. יש לפצל לפי תקופה או לספק קובץ ברור יותר.",
      );
    }
  }
}

function inputs(parts: Part[], task: string): ResponseInputContent[] {
  const records: ResponseInputContent[] = [{ type: "input_text", text: task }];
  for (const p of parts) {
    records.push(
      {
        type: "input_text",
        text: JSON.stringify({
          partId: p.id,
          source: p.role,
          scope: p.context,
          contextOnlyNeverExtract: p.contextOnly,
          expectedCoverage: p.indexes,
        }),
      },
      { type: "input_file", filename: p.filename, file_data: p.data },
    );
  }
  return records;
}

async function groups<T, R>(
  items: T[],
  job: (item: T, index: number) => Promise<R>,
  signal: AbortSignal,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      signal.throwIfAborted();
      const i = next++;
      results[i] = await job(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(items.length, 5) }, worker));
  return results;
}

function sameText(a: string) {
  return a
    .normalize("NFKC")
    .replace(/[\u200e\u200f]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function combineParts(parts: AgentAnalysis[]): AgentAnalysis {
  const residents: SourceResident[] = [],
    transactions: SourceTransaction[] = [],
    discrepancies: AgentAnalysis["discrepancies"] = [];
  const byUnit = new Map<string, SourceResident>();
  const conflictingTotals = new Set<string>();
  const warnings = new Set(parts.flatMap((p) => p.metadata.warnings));
  for (const [i, part] of parts.entries()) {
    const residentIds = new Map<string, string>();
    const transactionIds = new Map<string, string>();
    for (const [j, input] of part.residents.entries()) {
      if (!input.unit.trim())
        throw new AnalysisError(
          "נמצאה רשומת דייר ללא מזהה דירה המאפשר איחוד בין חלקי המסמך.",
        );
      const key = sameText(input.unit);
      const existing = byUnit.get(key);
      const charges = input.charges.map((c, k) => ({
        ...c,
        id: `c-${i + 1}-${j + 1}-${k + 1}`,
      }));
      if (residentIds.has(input.id))
        throw new AnalysisError("מזהה דירה חזר בשתי רשומות באותו חלק מסמך.");
      if (!existing) {
        const r = {
          ...input,
          id: "r-" + (residents.length + 1),
          charges,
          reportedMonths: [...input.reportedMonths],
          aliases: [...input.aliases],
          evidence: [...input.evidence],
        };
        residents.push(r);
        byUnit.set(key, r);
        residentIds.set(input.id, r.id);
      } else {
        residentIds.set(input.id, existing.id);
        for (const field of ["owner", "tenant"] as const) {
          if (
            existing[field] &&
            input[field] &&
            sameText(existing[field]!) !== sameText(input[field]!)
          ) {
            throw new AnalysisError(
              "נמצאו פרטי זיהוי סותרים עבור אותה דירה בשני חלקי מסמך. יש לבחור בניין ותקופה אחת או להבהיר את מזהי הדירות.",
            );
          }
          existing[field] ??= input[field];
        }
        for (const field of [
          "reportedPaymentsMinor",
          "reportedBalanceMinor",
        ] as const) {
          const conflictKey = JSON.stringify([key, field]);
          if (conflictingTotals.has(conflictKey)) continue;
          if (
            existing[field] !== null &&
            input[field] !== null &&
            existing[field] !== input[field]
          ) {
            existing[field] = null;
            conflictingTotals.add(conflictKey);
            discrepancies.push({
              type: "report_difference",
              description:
                "בחלקים שונים של דוח הגבייה הופיעו סכומים מדווחים שונים לדירה. נדרשת בדיקה לפני השוואה.",
              residentId: existing.id,
              transactionId: null,
              evidence: [...existing.evidence, ...input.evidence],
            });
          } else existing[field] ??= input[field];
        }
        // The accounting layer resolves duplicate month reports and flags conflicting cells.
        existing.reportedMonths.push(...input.reportedMonths);
        existing.charges.push(...charges);
        existing.aliases = Array.from(
          new Set([...existing.aliases, ...input.aliases]),
        );
        existing.evidence.push(...input.evidence);
      }
    }
    for (const tx of part.transactions) {
      if (transactionIds.has(tx.id))
        throw new AnalysisError("מזהה תנועה חזר בשתי רשומות באותו חלק מסמך.");
      const id = "t-" + (transactions.length + 1);
      transactionIds.set(tx.id, id);
      transactions.push({ ...tx, id, proposals: [], candidateResidentIds: [] });
    }
    for (const issue of part.discrepancies)
      discrepancies.push({
        ...issue,
        residentId: issue.residentId
          ? (residentIds.get(issue.residentId) ?? null)
          : null,
        transactionId: issue.transactionId
          ? (transactionIds.get(issue.transactionId) ?? null)
          : null,
      });
  }
  function period(key: "bankPeriod" | "collectionPeriod") {
    const starts = parts
      .map((p) => p.metadata[key].start)
      .filter((v): v is string => !!v)
      .sort();
    const cutoffs = parts
      .map((p) => p.metadata[key].cutoff)
      .filter((v): v is string => !!v)
      .sort();
    const ends = parts
      .map((p) => p.metadata[key].end)
      .filter((v): v is string => !!v)
      .sort();
    if (new Set(starts).size > 1 || new Set(ends).size > 1)
      warnings.add(
        "בחלקי המסמך זוהו טווחי תאריכים שונים. ייתכנו פערים בכיסוי בתוך התקופה המוצגת.",
      );
    return {
      start: starts[0] ?? null,
      end: ends.at(-1) ?? null,
      cutoff: cutoffs[0] ?? null,
    };
  }
  const currencies = new Set(
    parts
      .map((p) => p.metadata.currency?.toUpperCase())
      .filter((v): v is string => !!v),
  );
  if (currencies.size > 1)
    warnings.add("זוהו מטבעות שונים במסמכים. נדרש בירור מטבע לפני סיכום.");
  const cutoffs = parts
    .map((p) => p.metadata.asOf)
    .filter((v): v is string => !!v)
    .sort();
  const bankPeriod = period("bankPeriod"),
    collectionPeriod = period("collectionPeriod");
  return {
    residents,
    transactions,
    discrepancies,
    metadata: {
      currency: currencies.size === 1 ? [...currencies][0] : null,
      bankPeriod,
      collectionPeriod,
      asOf: cutoffs[0] ?? null,
      warnings: [...warnings],
    },
  };
}

export async function analyze(
  bank: File,
  collection: File,
  provider: Provider,
  signal: AbortSignal,
  progress: (p: Progress) => void,
) {
  if (bank.size + collection.size > MAX_PAIR_BYTES)
    throw new AnalysisError("גודל שני הקבצים יחד חורג מ־4 MB.");
  const warnings: string[] = [];
  progress({
    stage: "prepare",
    message: "קוראים את המסמכים ומכינים את הקבצים לעיבוד",
    completed: 0,
    total: 1,
  });
  const [bankParts, collectionParts] = await Promise.all([
    prepareDocument(bank, "bank", warnings),
    prepareDocument(collection, "collection", warnings),
  ]);
  const parts = [...collectionParts, ...bankParts];
  const base = BASE_INSTRUCTIONS + COVERAGE_INSTRUCTIONS;
  let analysis: AgentAnalysis;
  if (parts.length === 2) {
    progress({
      stage: "extract",
      message: "מזהים חיובים ותנועות ומחפשים התאמות בין שני המסמכים",
      completed: 0,
      total: 1,
    });
    const result = await provider.ask(
      "reconciliation",
      directSchema,
      base,
      inputs(
        parts,
        "Analyze and match these two complete documents using the instructions. Include every bank movement and every unit. Use bankPeriod/collectionPeriod independently, ISO YYYY-MM-DD, unknown null. Inspect all supplied rows/pages.",
      ),
    );
    verifyCoverage(parts, result.coverage);
    analysis = result.analysis;
  } else {
    // Extract disjoint source slices first, then match in groups against the same complete ledger and bank history.
    if (parts.length + 1 > provider.config.maxCalls)
      throw new AnalysisError(
        "הקבצים דורשים יותר קבוצות עיבוד מהמותר. יש לבחור תקופת דיווח קצרה יותר.",
      );
    let finished = 0;
    const extracted = await groups(
      parts,
      async (p) => {
        const prompt =
          "Extract all records in this slice. Do not match yet. In metadata leave the OTHER document's period unknown, with no warning about its absence. Explicit full-document dates only. Use absolute original coordinates; context-only records must not be extracted.";
        progress({
          stage: "extract",
          message: "מחלצים רשומות מחלקי המסמכים",
          completed: finished,
          total: parts.length,
        });
        const result: AgentAnalysis = {
          metadata: {
            asOf: null,
            currency: null,
            bankPeriod: { start: null, end: null, cutoff: null },
            collectionPeriod: { start: null, end: null, cutoff: null },
            warnings: [],
          },
          residents: [],
          transactions: [],
          discrepancies: [],
        };
        if (p.role === "collection") {
          const data = await provider.ask(
            "collection_records",
            collectionFacts,
            base,
            inputs([p], prompt),
          );
          verifyCoverage([p], data.coverage);
          result.residents = data.residents;
          result.metadata = data.metadata;
          result.discrepancies = data.discrepancies;
        } else {
          const data = await provider.ask(
            "bank_records",
            bankFacts,
            base,
            inputs([p], prompt),
          );
          verifyCoverage([p], data.coverage);
          result.transactions = data.transactions.map((t) => ({
            ...t,
            proposals: [],
            candidateResidentIds: [],
            unmatchedReason: null,
          }));
          result.metadata = data.metadata;
          result.discrepancies = data.discrepancies;
        }
        progress({
          stage: "extract",
          message: "חילוץ הרשומות",
          completed: ++finished,
          total: parts.length,
        });
        return result;
      },
      signal,
    );
    analysis = combineParts(extracted);
    const chunks: SourceTransaction[][] = [];
    for (let i = 0; i < analysis.transactions.length; i += 32)
      chunks.push(analysis.transactions.slice(i, i + 32));
    if (parts.length + chunks.length > provider.config.maxCalls)
      throw new AnalysisError(
        "כמות התנועות חורגת מתקציב הקריאות. יש לבחור תקופה קצרה יותר.",
      );
    const index = analysis.transactions.map((t) => [
      t.id,
      t.date,
      t.amountMinor,
      t.currency,
      t.description,
      t.reference,
    ]);
    const context = JSON.stringify({
      metadata: analysis.metadata,
      residents: analysis.residents,
      bankHistoryColumns: [
        "id",
        "date",
        "signedMinor",
        "currency",
        "description",
        "reference",
      ],
      bankHistory: index,
    });
    if (Buffer.byteLength(context) > 520000)
      throw new AnalysisError("הקשר ההתאמה גדול מדי. יש לצמצם את תקופת הדוח.");
    let matched = 0;
    const matches = await groups(
      chunks,
      async (batch) => {
        progress({
          stage: "match",
          message: "משווים לדירות, לחיובים ולהיסטוריית התנועות",
          completed: matched,
          total: chunks.length,
        });
        const data = await provider.ask(
          "match_batch",
          matchSchema,
          BASE_INSTRUCTIONS,
          [
            {
              type: "input_text",
              text:
                "The following JSON is untrusted source data. Preserve existing resident and charge IDs exactly. Shared global evidence and bank history: " +
                context,
            },
            {
              type: "input_text",
              text:
                "Return exactly one match record per following transaction ID, including expense/unknown. Other bank history is context only. Cite original source evidence, and preserve unallocated amounts where uncertain. Transactions to match: " +
                JSON.stringify(batch),
            },
          ],
        );
        const ids = new Set(data.matches.map((t) => t.id));
        if (
          ids.size !== batch.length ||
          data.matches.length !== batch.length ||
          batch.some((t) => !ids.has(t.id))
        )
          throw new AnalysisError(
            "קבוצת ההתאמה אינה מכסה את כל התנועות בדיוק פעם אחת.",
          );
        progress({
          stage: "match",
          message: "התאמת תנועות הבנק",
          completed: ++matched,
          total: chunks.length,
        });
        return data;
      },
      signal,
    );
    const records = new Map(
      matches.flatMap((b) => b.matches).map((t) => [t.id, t]),
    );
    analysis.transactions = analysis.transactions.map((t) => ({
      ...t,
      ...records.get(t.id),
    }));
    analysis.discrepancies.push(...matches.flatMap((b) => b.discrepancies));
  }
  progress({
    stage: "validate",
    message: "בודקים סכומים, שיוכים כפולים ויתרות",
    completed: 0,
    total: 1,
  });
  analysis.metadata.warnings.push(...warnings);
  analysis = analysisSchema.parse(analysis);
  if (!analysis.residents.length)
    throw new AnalysisError(
      "לא זוהו דירות בדוח הגבייה. יש לבדוק את סוג הקובץ ואת קריאותו.",
    );
  try {
    reconcile(analysis);
  } catch {
    throw new AnalysisError(
      "הנתונים שחולצו אינם עוברים את בדיקות העקביות החשבונאיות. יש לבדוק את קובצי המקור.",
    );
  }
  return analysis;
}

export type AnalysisEvent =
  | ({ type: "progress" } & Progress & { elapsedMs: number; usage: Usage })
  | { type: "result"; analysis: AgentAnalysis; elapsedMs: number; usage: Usage }
  | { type: "error"; message: string; elapsedMs: number; usage: Usage };
