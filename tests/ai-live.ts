// Opt-in only. Generates synthetic documents in memory; does not read files.
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import ExcelJS from "exceljs";
import { analyze } from "../src/ai/workflow";
import { createProvider, settings } from "../src/ai/provider";
import { reconcile } from "../src/domain/reconcile";

async function run() {
  if (process.env.RUN_SYNTHETIC_OPENAI_TEST !== "1")
    throw new Error(
      "Set RUN_SYNTHETIC_OPENAI_TEST=1 to authorize this billable synthetic test.",
    );
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  [
    "SYNTHETIC BANK STATEMENT - January 1 to January 31, 2026 - currency ILS",
    "Date         Inflow   Outflow   Ref       Description",
    "2026-01-15   120.00             SYN-441   Mira Example / unit A1 / Jan 2026 dues",
    "Closing as of 2026-01-31. This document has one transaction.",
  ].forEach((text, i) =>
    page.drawText(text, { x: 25, y: 790 - i * 36, size: 10, font }),
  );
  const bank = new File([Buffer.from(await pdf.save())], "bank.pdf", {
    type: "application/pdf",
  });
  const wb = new ExcelJS.Workbook();
  for (const [unit, name, paid] of [
    ["A1", "Mira Example", 120],
    ["A2", "Oran Example", 0],
  ] as const) {
    const sheet = wb.addWorksheet(unit);
    sheet.addRows([
      [
        "Building dues statement. Period 2026-01-01 through 2026-01-31. As of 2026-01-31. Currency ILS.",
      ],
      [
        "Unit",
        "Owner",
        "Service month",
        "Due date",
        "Charged ILS",
        "Reported payment ILS",
      ],
      [unit, name, "2026-01", "2026-01-10", 120, paid],
    ]);
  }
  const collection = new File(
    [Buffer.from(await wb.xlsx.writeBuffer())],
    "collection.xlsx",
  );
  const config = { ...settings(), maxCost: 0.38, maxOutput: 4500, maxCalls: 5 };
  const signal = AbortSignal.timeout(150000);
  const provider = createProvider(config, signal);
  const start = Date.now();
  const result = await analyze(bank, collection, provider, signal, () => {});
  const report = reconcile(result);
  assert.equal(report.summary.residentCount, 2);
  assert.equal(report.summary.transactionCount, 1);
  assert.equal(report.summary.chargedMinor, 24000);
  assert.equal(report.summary.actualMinor, 12000);
  assert.equal(report.summary.balanceMinor, 12000);
  assert.equal(
    report.residents.find((r) => r.unit === "A1")?.actualMinor,
    12000,
  );
  console.log(
    JSON.stringify({
      synthetic: true,
      formats: ["PDF", "XLSX"],
      staged: true,
      elapsedMs: Date.now() - start,
      ...provider.usage,
      residents: report.summary.residentCount,
      transactions: report.summary.transactionCount,
      chargedMinor: report.summary.chargedMinor,
      actualMinor: report.summary.actualMinor,
      balanceMinor: report.summary.balanceMinor,
    }),
  );
}
run().catch((error: unknown) => {
  // Never print SDK request bodies or keys. Only the status and public diagnostic name.
  const e = error as {
    name?: string;
    status?: number;
    code?: string;
    param?: string;
    actual?: unknown;
    expected?: unknown;
    message?: string;
  };
  console.error({
    name: e.name,
    status: e.status,
    code: e.code,
    param: e.param,
    detail:
      e.name === "Error" || e.name === "AssertionError" ? e.message : undefined,
  });
  process.exitCode = 1;
});
