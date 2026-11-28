import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { buildWorkbook, safeCell } from "../src/lib/export-excel";
import { reconcile } from "../src/domain/reconcile";
import { demoAnalysis } from "../src/domain/demo";
test("export has seven RTL worksheets, numeric amounts, safe literal text and the full manual audit", async () => {
  const source = structuredClone(demoAnalysis);
  source.residents[0].owner = "  =SUM(A1:A2)";
  const report = reconcile(source);
  const auditTx = report.transactions.find(
    (t) => !t.blocked && t.remainingMinor > 0 && t.status === "review",
  );
  assert.ok(auditTx);
  const tested = reconcile(source, [
    {
      transactionId: auditTx.id,
      action: "exclude",
      allocations: [],
      note: "@בדיקה",
      at: "2026-01-01T00:00:00.000Z",
    },
  ]);
  const buffer = await buildWorkbook(tested);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(buffer);
  assert.deepEqual(
    book.worksheets.map((w) => w.name),
    [
      "סיכום גבייה",
      "סטטוס תשלומים לפי דירה",
      "פירוט חודשי",
      "פירוט תנועות ששויכו",
      "תנועות ללא שיוך",
      "חריגים ופערים",
      "החלטות ותיקונים ידניים",
    ],
  );
  for (const sheet of book.worksheets) {
    assert.ok(sheet.views[0].rightToLeft);
    sheet.eachRow((row) =>
      row.eachCell((cell) =>
        assert.notEqual(cell.type, ExcelJS.ValueType.Formula),
      ),
    );
  }
  const residents = book.worksheets[1];
  assert.ok(residents.getColumn(2).values.includes("'  =SUM(A1:A2)"));
  assert.equal(typeof residents.getCell("G2").value, "number");
  assert.equal(book.worksheets[6].getCell("E2").value, "'@בדיקה");
});
test("literal text stays readable and formula prefixes are escaped", () => {
  for (const s of ["=1+2", "\t+123", "  -3+2", "\r@HYPERLINK", "\u200f＝3"])
    assert.equal(safeCell(s)[0], "'");
  assert.equal(safeCell("דירה 12"), "דירה 12");
});

test("PDF tables conserve signed payments, separate years and keep unassigned months explicit", async () => {
  const { collectionTables } = await import("../src/lib/collection-tables");
  const input = structuredClone(demoAnalysis);
  input.residents[0].charges[0].month = "2025-04";
  const report = reconcile(input);
  const rows = collectionTables(report);
  const building = rows.filter((r) => r.title === "סה״כ לבניין");
  assert.ok(building.some((r) => r.year === "2025"));
  const cells = building.flatMap((r) => r.cells).filter((c) => c !== null);
  assert.equal(
    cells.reduce((n, c) => n + c.charged, 0),
    report.summary.chargedMinor,
  );
  assert.equal(
    cells.reduce((n, c) => n + c.paid, 0),
    report.summary.actualMinor,
  );
  assert.equal(building.find((r) => r.year === "2025")!.cells[0], null);
});
