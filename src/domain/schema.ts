import { z } from "zod";

// Keep every property required (nullable for unknown values) for strict Structured Outputs.
const text = z.string();
const nullableText = text.nullable();
const money = z.int();
const optionalMoney = money.nullable();
const record = z.strictObject;

export const confidenceSchema = z.enum(["High", "Medium", "Low"]);
export const evidenceSchema = record({
  source: z.enum(["bank", "collection"]),
  locator: text.describe(
    "Original page and line, or original sheet and row, uniquely identifying the source record.",
  ),
  excerpt: text.describe(
    "Minimal relevant source text. Exclude unnecessary personal identifiers.",
  ),
});
const evidence = z.array(evidenceSchema);
export const periodSchema = record({
  start: nullableText.describe("YYYY-MM-DD when known"),
  end: nullableText.describe(
    "YYYY-MM-DD, end of the stated period of coverage (service or bank transactions).",
  ),
  cutoff: nullableText.describe(
    "YYYY-MM-DD, separately stated document as-of date, null if unidentified.",
  ),
});
export const metadataSchema = record({
  bankPeriod: periodSchema,
  collectionPeriod: periodSchema,
  asOf: nullableText.describe(
    "Explicit cutoff for comparing balances, YYYY-MM-DD, otherwise null.",
  ),
  currency: nullableText.describe(
    "ISO 4217 code for the reporting currency, null when unidentified.",
  ),
  warnings: z.array(text),
});
export const chargeSchema = record({
  id: text,
  month: nullableText.describe(
    "YYYY-MM only when the charged service month is evidenced.",
  ),
  dueDate: nullableText.describe(
    "YYYY-MM-DD, only when a due date is evidenced.",
  ),
  amountMinor: money.describe(
    "Nonnegative integer amount in the minor units of the stated currency.",
  ),
  currency: nullableText,
  description: text,
  evidence,
});
export const residentSchema = record({
  id: text,
  unit: text.describe("Unit identifier as written in the source."),
  owner: nullableText,
  tenant: nullableText,
  aliases: z.array(text),
  charges: z.array(chargeSchema),
  reportedMonths: z
    .array(
      record({
        month: text.describe(
          "YYYY-MM, source month for these reported figures.",
        ),
        paymentsMinor: optionalMoney,
        balanceMinor: optionalMoney,
        locator: text.describe(
          "Collection report page/block and row/column for these two figures.",
        ),
      }),
    )
    .describe(
      "Separate reported paid/balance per service month, if explicitly shown, in reporting currency; never an additional charge or bank receipt.",
    ),
  reportedPaymentsMinor: optionalMoney.describe(
    "Source-reported sum of payments, null when absent.",
  ),
  reportedBalanceMinor: optionalMoney.describe(
    "Source-reported balance; positive means debt, negative means credit.",
  ),
  evidence,
});
export const signalSchema = z.enum([
  "name",
  "alias",
  "unit",
  "reference",
  "description",
  "recurrence",
  "amount",
  "date",
]);
export const proposalSchema = record({
  residentId: text,
  chargeId: nullableText.describe(
    "An evidenced charge ID of this resident, null if the month/charge is unknown.",
  ),
  amountMinor: money.describe(
    "Positive magnitude from the transaction, including for a refund.",
  ),
  confidence: confidenceSchema,
  reason: text,
  signals: z.array(signalSchema),
  evidence,
});
export const transactionSchema = record({
  id: text,
  date: nullableText,
  amountMinor: money.describe(
    "Signed bank amount. Inflows positive, outflows negative, in minor currency units.",
  ),
  currency: nullableText,
  description: text,
  reference: nullableText,
  kind: z.enum(["payment", "refund", "expense", "other_income", "unknown"]),
  proposals: z.array(proposalSchema),
  candidateResidentIds: z.array(text),
  unmatchedReason: nullableText,
  evidence,
});
export const issueSchema = record({
  type: z.enum([
    "report_difference",
    "possible_duplicate",
    "missing_data",
    "manual_review",
    "period",
    "other",
  ]),
  description: text,
  residentId: nullableText,
  transactionId: nullableText,
  evidence,
});
export const analysisSchema = record({
  metadata: metadataSchema,
  residents: z.array(residentSchema),
  transactions: z.array(transactionSchema),
  discrepancies: z.array(issueSchema),
});

export type AgentAnalysis = z.infer<typeof analysisSchema>;
export type SourceResident = z.infer<typeof residentSchema>;
export type SourceTransaction = z.infer<typeof transactionSchema>;
export type SourceCharge = z.infer<typeof chargeSchema>;
export type Proposal = z.infer<typeof proposalSchema>;
export type Evidence = z.infer<typeof evidenceSchema>;
export type Confidence = z.infer<typeof confidenceSchema>;
export type Discrepancy = z.infer<typeof issueSchema>;
