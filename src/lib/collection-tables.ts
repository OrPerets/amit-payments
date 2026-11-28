import type { Reconciliation } from "../domain/types";
import { total } from "../domain/ledger";

export const columns = [
  "ינואר",
  "פבר׳",
  "מרץ",
  "אפר׳",
  "מאי",
  "יוני",
  "יולי",
  "אוג׳",
  "ספט׳",
  "אוק׳",
  "נוב׳",
  "דצמ׳",
  "מיוחד",
  "אחר",
  "ללא חודש",
];
interface Cell {
  charged: number;
  paid: number;
}
export interface CollectionTable {
  title: string;
  year: string;
  cells: (Cell | null)[];
}
export function collectionTables(report: Reconciliation) {
  const rows: CollectionTable[] = [];
  const summaries = new Map<string, CollectionTable>();
  const make = (title: string, year: string): CollectionTable => ({
    title,
    year,
    cells: Array.from({ length: columns.length }, () => null),
  });
  function add(
    row: CollectionTable,
    index: number,
    charged: number,
    paid: number,
  ) {
    const prior = row.cells[index];
    row.cells[index] = {
      charged: total([prior?.charged ?? 0, charged]),
      paid: total([prior?.paid ?? 0, paid]),
    };
  }
  for (const r of report.residents) {
    const byYear = new Map<string, CollectionTable>();
    const title = [
      `דירה: ${r.unit}`,
      r.owner && `שם בעלים: ${r.owner}`,
      r.tenant && `שם שוכר: ${r.tenant}`,
    ]
      .filter(Boolean)
      .join("     ");
    function row(year: string) {
      if (!byYear.has(year)) byYear.set(year, make(title, year));
      return byYear.get(year)!;
    }
    const paid = new Map<string, number>();
    for (const a of r.allocations)
      if (a.chargeId !== null) {
        paid.set(a.chargeId, total([paid.get(a.chargeId) ?? 0, a.signedMinor]));
      }
    for (const c of r.charges) {
      const year = c.month?.slice(0, 4) ?? "ללא שנה";
      let index = 14;
      if (c.month) index = Number(c.month.slice(5)) - 1;
      else if (/מיוחד|special/i.test(c.description)) index = 12;
      else if (/אחר|other/i.test(c.description)) index = 13;
      add(row(year), index, c.amountMinor, paid.get(c.id) ?? 0);
    }
    if (r.allocations.some((a) => a.chargeId === null))
      add(row("ללא שנה"), 14, 0, r.unallocatedMonthMinor);
    if (!byYear.size) row("ללא שנה");
    for (const table of [...byYear.values()].sort((a, b) =>
      a.year.localeCompare(b.year),
    )) {
      rows.push(table);
      if (!summaries.has(table.year))
        summaries.set(table.year, make("סה״כ לבניין", table.year));
      table.cells.forEach((cell, i) => {
        if (cell) add(summaries.get(table.year)!, i, cell.charged, cell.paid);
      });
    }
  }
  return [...rows, ...summaries.values()];
}
