// Opt-in only. Exercise the dense-page recovery path with entirely fictional documents.
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { analyze } from "../src/ai/workflow";
import { createProvider, settings } from "../src/ai/provider";
import { reconcile } from "../src/domain/reconcile";

async function main() {
  if (process.env.RUN_SYNTHETIC_OPENAI_TEST !== "1")
    throw Error("Explicit opt-in required");
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([880, 680]);
  const font = await pdf.embedFont(StandardFonts.Courier);
  let y = 648;
  function line(text: string) {
    page.drawText(text, { x: 18, y, size: 11, font });
    y -= 17;
  }
  const unitCount = 5;
  const months = ["01", "02", "03", "04", "05", "06"];
  line(
    "Building dues, ILS. Period: 2026-01-01 through 2026-06-30. As of 2026-06-30.",
  );
  line("Each monthly charge is due on day 10 of its service month.");
  for (let n = 1; n <= unitCount; n++) {
    const fee = 100 + n;
    const settled = n === 1 ? fee : 0;
    line("UNIT S" + n + " | Owner: Synthetic Owner " + n);
    line(
      "Item".padEnd(20) +
        months.map((m) => ("2026-" + m).padStart(10)).join("") +
        "     TOTAL",
    );
    const amounts = (label: string, values: number[]) =>
      line(
        label.padEnd(20) +
          [...values, values.reduce((a, b) => a + b, 0)]
            .map((v) => v.toFixed(2).padStart(10))
            .join(""),
      );
    amounts(
      "Charge ILS",
      months.map(() => fee),
    );
    amounts(
      "Paid (reported)",
      months.map((_, i) => (i === 0 ? settled : 0)),
    );
    amounts(
      "Balance",
      months.map((_, i) => (i === 0 ? fee - settled : fee)),
    );
    y -= 8;
  }
  const collection = new File(
    [Buffer.from(await pdf.save())],
    "synthetic-grid.pdf",
  );
  const bank = new File(
    [
      [
        "Bank statement ILS covering 2026-01-01 through 2026-06-30, cutoff 2026-06-30",
        "Date,Reference,Description,Credit ILS,Debit ILS",
        "2026-01-10,SYN-P1,Synthetic Owner 1 unit S1 dues January 2026,101.00,",
      ].join("\n"),
    ],
    "synthetic-bank.csv",
  );
  const signal = AbortSignal.timeout(270000);
  const provider = createProvider(
    { ...settings(), maxOutput: 2700, maxCost: 0.5, maxCalls: 32 },
    signal,
  );
  const start = Date.now();
  const result = await analyze(bank, collection, provider, signal, () => {});
  const report = reconcile(result);
  assert.equal(report.summary.residentCount, unitCount);
  assert.equal(report.summary.transactionCount, 1);
  assert.equal(
    report.residents.reduce((n, r) => n + r.charges.length, 0),
    unitCount * months.length,
  );
  assert.equal(report.summary.chargedMinor, 309000);
  assert.equal(report.summary.actualMinor, 10100);
  assert.equal(report.summary.balanceMinor, 298900);
  console.log(
    JSON.stringify({
      scenario: "dense single PDF, small output limit",
      ...provider.usage,
      elapsedMs: Date.now() - start,
      residents: unitCount,
      charges: 30,
      due: 2989,
    }),
  );
}
main().catch((e: unknown) => {
  console.error(
    e instanceof Error
      ? e.name + ": " + e.message.slice(0, 220)
      : "Synthetic test failed",
  );
  process.exitCode = 1;
});
