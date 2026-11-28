// Opt-in live check. These fictional fixtures are generated entirely in memory.
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { analyze } from "../src/ai/workflow";
import { createProvider, settings } from "../src/ai/provider";
import { reconcile } from "../src/domain/reconcile";
async function main() {
  if (process.env.RUN_SYNTHETIC_OPENAI_TEST !== "1")
    throw new Error("Synthetic live tests require explicit opt-in.");
  const pdf = await PDFDocument.create(),
    font = await pdf.embedFont(StandardFonts.Courier);
  const blocks = [
    [
      "Building dues in ILS - period 2026-01-01 to 2026-02-28. As of 2026-02-28.",
      "Each monthly charge is due on the 10th of its service month.",
      "UNIT A1 - Owner: Mira Example",
      "Item                   2026-01   2026-02   OTHER    TOTAL",
      "Charge                  120.00    120.00    0.00   240.00",
      "Paid (reported)         120.00      0.00    0.00   120.00",
      "Balance                   0.00    120.00    0.00   120.00",
      "UNIT A2 - Owner: Ari Example",
      "Item                   2026-01   2026-02   OTHER    TOTAL",
      "Charge                  120.00    120.00    0.00   240.00",
      "Continued on next page.",
    ],
    [
      "Continued from prior page:",
      "Item                   2026-01   2026-02   OTHER    TOTAL",
      "Paid (reported)           0.00      0.00    0.00     0.00",
      "Balance                 120.00    120.00    0.00   240.00",
      "BUILDING TOTALS (all units)",
      "Charge                  240.00    240.00    0.00   480.00",
      "Paid (reported)         120.00      0.00    0.00   120.00",
      "Balance                 120.00    240.00    0.00   360.00",
    ],
  ];
  for (const lines of blocks) {
    const page = pdf.addPage();
    lines.forEach((line, i) =>
      page.drawText(line, { x: 25, y: 790 - i * 30, size: 10, font }),
    );
  }
  const collection = new File([Buffer.from(await pdf.save())], "matrix.pdf");
  const bank = new File(
    [
      [
        "Bank statement in ILS covering 2026-01-01 through 2026-02-28; as of 2026-02-28",
        "Date,Credit ILS,Debit ILS,Reference,Description",
        "2026-02-15,240,,SYN-41,Mira Example Unit A1 dues 120 for January 2026 and 120 for February 2026",
        "2026-01-25,30,,SYN-48,Ari Example Unit A2 January 2026 dues partial payment",
        "2026-02-26,,12,SYN-51,Bank maintenance fee",
      ].join("\n"),
    ],
    "bank.csv",
  );
  const signal = AbortSignal.timeout(150000);
  const provider = createProvider(
    { ...settings(), maxCost: 0.32, maxCalls: 5, maxOutput: 6500 },
    signal,
  );
  const start = Date.now();
  const out = await analyze(bank, collection, provider, signal, () => {});
  const result = reconcile(out);
  assert.equal(result.summary.residentCount, 2);
  assert.equal(result.summary.transactionCount, 3);
  assert.equal(result.summary.chargedMinor, 48000);
  assert.equal(result.summary.actualMinor, 27000);
  assert.equal(result.summary.balanceMinor, 21000);
  // The bank over the same period shows more than the reported collection.
  const a1 = result.residents.find((r) => r.unit.includes("A1"))!;
  const a2 = result.residents.find((r) => r.unit.includes("A2"))!;
  assert.ok(a1 && a2);
  assert.equal(a1.reportedPaymentsMinor, 12000);
  assert.equal(a1.differenceMinor, 12000);
  assert.equal(a2.reportedBalanceMinor, 24000);
  assert.equal(
    a1.months.find((m) => m.month === "2026-02")?.reportedPaymentsMinor,
    0,
  );
  assert.equal(
    a2.months.find((m) => m.month === "2026-02")?.reportedBalanceMinor,
    12000,
  );
  console.log(
    JSON.stringify({
      synthetic: true,
      scenario: "monthly grid, continuation, summary, bank variance",
      ...provider.usage,
      elapsedMs: Date.now() - start,
      residents: 2,
      transactions: 3,
      chargedMinor: 48000,
      actualMinor: 27000,
      balanceMinor: 21000,
      reportedBankGapA1Minor: 12000,
    }),
  );
}
main().catch((e) => {
  console.error({
    name: e.name,
    code: e.code,
    status: e.status,
    message:
      e.name === "Error" || e.name === "AssertionError" ? e.message : undefined,
  });
  process.exitCode = 1;
});
