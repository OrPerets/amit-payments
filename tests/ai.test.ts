import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { z } from "zod";
import { PDFDocument } from "pdf-lib";
import { prepareDocument } from "../src/ai/documents";
import { verifyCoverage, combineParts, analyze } from "../src/ai/workflow";
import { createProvider, type Provider } from "../src/ai/provider";
import { analysisSchema, type AgentAnalysis } from "../src/domain/schema";
import { reconcile } from "../src/domain/reconcile";

const metadata = {
  bankPeriod: { start: "2026-01-01", end: "2026-01-31", cutoff: "2026-01-31" },
  collectionPeriod: {
    start: "2026-01-01",
    end: "2026-01-31",
    cutoff: "2026-01-31",
  },
  asOf: "2026-01-31",
  currency: "ILS",
  warnings: [],
};
const empty: AgentAnalysis = {
  metadata,
  residents: [],
  transactions: [],
  discrepancies: [],
};
const resident: AgentAnalysis["residents"][number] = {
  id: "u",
  unit: "1",
  owner: "Example",
  tenant: null,
  aliases: [],
  evidence: [
    { source: "collection", locator: "January R2", excerpt: "Unit 1, Example" },
  ],
  charges: [
    {
      id: "jan",
      month: "2026-01",
      dueDate: "2026-01-01",
      amountMinor: 9500,
      currency: "ILS",
      description: "January",
      evidence: [
        {
          source: "collection",
          locator: "January R2C2",
          excerpt: "Jan ILS 95",
        },
      ],
    },
  ],
  reportedBalanceMinor: 9500,
  reportedMonths: [],
  reportedPaymentsMinor: null,
};
const transaction: AgentAnalysis["transactions"][number] = {
  id: "t",
  date: "2026-01-10",
  amountMinor: 9500,
  currency: "ILS",
  description: "Unit 1 Example",
  reference: "SYN001",
  kind: "payment",
  proposals: [],
  candidateResidentIds: [],
  unmatchedReason: null,
  evidence: [
    { source: "bank", locator: "row 2", excerpt: "Unit 1 Example ILS 95" },
  ],
};

test("CSV batches preserve every nonempty source row and remove contact data from model input", async () => {
  const rows = Array.from({ length: 91 }, (_, i) =>
    [i + 1, "Unit " + (i + 1), "private@example.test", "0501234567"].join(";"),
  );
  const parts = await prepareDocument(
    new File([["ID;Unit;Email;Phone", ...rows].join("\r\n")], "פרטי.csv"),
    "bank",
  );
  assert.equal(parts.length, 3);
  assert.deepEqual(
    parts.flatMap((p) => p.indexes),
    Array.from({ length: 92 }, (_, i) => i + 1),
  );
  for (const part of parts) {
    const source = Buffer.from(part.data.split(",")[1], "base64").toString(
      "utf8",
    );
    assert.doesNotMatch(source, /0501234567|private@example/);
    assert.match(source, /הושחר/);
    assert.doesNotMatch(part.filename, /פרטי/);
  }
  const coverage = parts.map((p) => ({
    partId: p.id,
    checked: p.indexes,
    complete: true,
  }));
  verifyCoverage(parts, coverage);
  assert.throws(() =>
    verifyCoverage(parts, [
      { ...coverage[0], checked: [] },
      ...coverage.slice(1),
    ]),
  );
});
test("XLSX preserves original row numbers and cached formula values and skips hidden cells", async () => {
  const wb = new ExcelJS.Workbook();
  const s = wb.addWorksheet("ינואר");
  s.getCell("A1").value = "Unit";
  s.getCell("B1").value = "ILS";
  s.getCell("A6").value = "X1";
  s.getCell("B6").value = { formula: "75+25", result: 100 };
  s.getCell("B6").numFmt = '"₪" #,##0.00';
  s.getCell("D1").value = "ignored_private";
  s.getColumn(4).hidden = true;
  const warnings: string[] = [];
  const parts = await prepareDocument(
    new File([Buffer.from(await wb.xlsx.writeBuffer())], "test.xlsx"),
    "collection",
    warnings,
  );
  assert.deepEqual(parts[0].indexes, [1, 6]);
  assert.equal(warnings.length, 1);
  const text = Buffer.from(parts[0].data.split(",")[1], "base64").toString();
  assert.match(text, /100 ₪/);
  assert.doesNotMatch(text, /ignored_private|75\+25/);
});
test("PDFs are sent inline as disjoint slices with absolute original page numbers", async () => {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 7; i++) pdf.addPage();
  const parts = await prepareDocument(
    new File([Buffer.from(await pdf.save())], "test.pdf"),
    "bank",
  );
  assert.deepEqual(
    parts.map((p) => p.indexes),
    [[1, 2, 3], [4, 5, 6], [7]],
  );
  for (const part of parts) {
    assert.match(part.data, /^data:application\/pdf;base64,/);
    assert.equal(
      (
        await PDFDocument.load(Buffer.from(part.data.split(",")[1], "base64"))
      ).getPageCount(),
      part.indexes.length + part.contextOnly.indexes.length,
    );
  }
  await assert.rejects(() =>
    prepareDocument(new File(["wrong"], "bad.pdf"), "bank"),
  );
});
test("merging staged extraction keeps stable IDs, flags conflicting reported totals and retains all source charges", () => {
  const second = {
    ...resident,
    reportedBalanceMinor: 3000,
    charges: resident.charges.map((c) => ({
      ...c,
      id: "jan",
      month: "2026-02",
      dueDate: "2026-02-01",
      evidence: [
        {
          source: "collection" as const,
          locator: "February R2C2",
          excerpt: "Feb ILS 95",
        },
      ],
    })),
  };
  const out = combineParts([
    { ...empty, residents: [resident] },
    { ...empty, residents: [second] },
    { ...empty, transactions: [transaction] },
  ]);
  assert.equal(out.residents.length, 1);
  assert.equal(out.residents[0].reportedBalanceMinor, null);
  assert.equal(new Set(out.residents[0].charges.map((c) => c.id)).size, 2);
  assert.equal(out.discrepancies[0].type, "report_difference");
  assert.equal(out.transactions[0].id, "t-1");
  assert.doesNotThrow(() => analysisSchema.parse(out));
});
test("two small files use one joint structured call and verified output", async () => {
  let calls = 0;
  const analysis = {
    ...empty,
    residents: [resident],
    transactions: [transaction],
  };
  const fake = {
    ask: async (name: string) => {
      calls++;
      assert.equal(name, "reconciliation");
      return {
        analysis,
        coverage: ["collection-1", "bank-1"].map((partId) => ({
          partId,
          checked: [1, 2],
          complete: true,
        })),
      };
    },
    config: { maxCalls: 3 },
  } as unknown as Provider;
  const bank = new File(["ref,amount\nSYN001,95"], "b.csv");
  const collection = new File(["unit,amount\n1,95"], "c.csv");
  const result = await analyze(
    bank,
    collection,
    fake,
    new AbortController().signal,
    () => {},
  );
  assert.equal(reconcile(result).summary.transactionCount, 1);
  assert.equal(calls, 1);
});

test("cost and call ceilings prevent generation before it can incur additional output spend", async (t) => {
  const saved = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "synthetic-unit-test";
  t.after(() => {
    if (saved === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = saved;
  });
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    requests.push(String(input));
    assert.match(String(input), /\/responses\/input_tokens$/);
    return Response.json({
      object: "response.input_tokens",
      input_tokens: 2345,
    });
  });
  const api = createProvider(
    {
      model: "gpt-5.4-mini",
      effort: "low",
      inputPrice: 0.75,
      outputPrice: 4.5,
      maxCost: 0.001,
      maxCalls: 1,
      maxOutput: 2000,
    },
    new AbortController().signal,
  );
  const send = () =>
    api.ask("test", z.strictObject({ ok: z.boolean() }), "test", [
      { type: "input_text", text: "synthetic" },
    ]);
  await assert.rejects(send, /תקציב/);
  await assert.rejects(send, /מספר קבוצות/);
  assert.equal(api.usage.calls, 0);
  assert.equal(requests.length, 1);
});
