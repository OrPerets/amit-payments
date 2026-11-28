import ExcelJS from "exceljs";
import type { Discrepancy, Evidence, Reconciliation } from "@/domain/types";

export type ExportUsage = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  calls: number;
  estimatedCostUsd: number | null;
};
type Value = string | number | null;
type Column = readonly [label: string, width: number];
const status = {
  paid: "שולם",
  partial: "שולם חלקית",
  unpaid: "לא שולם",
  credit: "יתרת זכות",
  future: "חיוב עתידי",
  review: "לבדיקה",
  unknown: "לא ידוע",
  matched: "שויך",
  excluded: "הוחרג ידנית",
  ignored: "אינו תשלום דייר",
};
const issues: Record<Discrepancy["type"], string> = {
  report_difference: "פער בין מקורות",
  possible_duplicate: "כפילות אפשרית",
  missing_data: "מידע חסר",
  manual_review: "נדרשת בדיקה",
  period: "תקופות הדיווח",
  other: "ממצא נוסף",
};
const levels = { High: "גבוהה", Medium: "בינונית", Low: "נמוכה" };
const decisions = {
  assign: "שיוך ידני",
  exclude: "החרגה ידנית",
  reset: "שחזור הצעת המערכת",
};

// Inputs are always written as literal Excel strings. Prefix formula-like text for downstream CSV conversion too.
export function safeCell(text: string): string {
  const clean = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
  return (
    /^[\s\u200b-\u200f\ufeff]*[=+@\-＝＋＠－]/u.test(clean)
      ? "'" + clean
      : clean
  ).slice(0, 32767);
}
const refs = (items: Evidence[]) =>
  items
    .map(
      (x) =>
        `${x.source === "bank" ? "בנק" : "גבייה"} · ${x.locator} · ${x.excerpt}`,
    )
    .join("\n");
function scale(currency: string | null) {
  if (!currency || !/^[A-Z]{3}$/.test(currency)) return null;
  return (
    10 **
    (new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2)
  );
}
function addSheet(
  book: ExcelJS.Workbook,
  name: string,
  columns: Column[],
  table: Value[][],
) {
  const sheet = book.addWorksheet(name, {
    views: [{ rightToLeft: true, state: "frozen", ySplit: 1 }],
    pageSetup: {
      paperSize: 9,
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: "1:1",
    },
  });
  sheet.columns = columns.map(([header, width]) => ({ header, width }));
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: columns.length },
  };
  for (const values of table) {
    const row = sheet.addRow(
      values.map((v) => (typeof v === "string" ? safeCell(v) : v)),
    );
    row.eachCell((cell) => {
      cell.font = { name: "Arial", size: 11, color: { argb: "FF25313C" } };
      cell.alignment = {
        vertical: "top",
        horizontal: typeof cell.value === "number" ? "center" : "right",
        wrapText: true,
        readingOrder: "rtl",
      };
      if (typeof cell.value === "number" && !Number.isInteger(cell.value))
        cell.numFmt = "#,##0.00####;[Red](#,##0.00####);0";
      if (row.number % 2 === 0)
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFF3F5F7" },
        };
    });
  }
  const header = sheet.getRow(1);
  header.height = 32;
  header.eachCell((cell) => {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF17324D" },
    };
    cell.font = {
      name: "Arial",
      bold: true,
      color: { argb: "FFFFFFFF" },
      size: 11,
    };
    cell.alignment = {
      horizontal: "right",
      vertical: "middle",
      wrapText: true,
      readingOrder: "rtl",
    };
  });
  return sheet;
}
export async function buildWorkbook(
  report: Reconciliation,
  usage?: ExportUsage,
  elapsedMs?: number,
) {
  const book = new ExcelJS.Workbook();
  book.creator = "עמית אקסלנס";
  const { metadata, summary } = report;
  const amount = (minor: number | null, cur = metadata.currency) => {
    const divisor = scale(cur);
    return minor === null || divisor === null ? null : minor / divisor;
  };
  const units = new Map(report.residents.map((r) => [r.id, r.unit]));
  const unit = (id: string | null) =>
    id === null ? null : (units.get(id) ?? id);
  const chargeLabel = (id: string | null, owner: string) => {
    if (!id) return "ללא שיוך לחיוב";
    const charge = report.residents
      .find((r) => r.id === owner)
      ?.charges.find((c) => c.id === id);
    return charge
      ? [charge.month, charge.description, charge.id]
          .filter(Boolean)
          .join(" · ")
      : id;
  };
  const common: Value[][] = [
    ["מטבע הדוח", metadata.currency],
    ["תאריך חתך לחישוב", metadata.asOf],
    ["תקופת הבנק · מתאריך", metadata.bankPeriod.start],
    ["תקופת הבנק · עד תאריך", metadata.bankPeriod.end],
    ["תאריך החתך בתדפיס הבנק", metadata.bankPeriod.cutoff],
    ["תקופת הגבייה · מתאריך", metadata.collectionPeriod.start],
    ["תקופת הגבייה · עד תאריך", metadata.collectionPeriod.end],
    ["תאריך החתך בדוח הגבייה", metadata.collectionPeriod.cutoff],
    ["מספר דירות", summary.residentCount],
    ["מספר תנועות בנק", summary.transactionCount],
    ["דרישות תשלום", amount(summary.chargedMinor)],
    ["חיובים שמועד תשלומם הגיע", amount(summary.dueMinor)],
    ["חיובים עתידיים", amount(summary.futureMinor)],
    ["תקבולים משויכים", amount(summary.receivedMinor)],
    ["החזרים משויכים", amount(summary.refundedMinor)],
    ["תשלומים נטו בבנק", amount(summary.actualMinor)],
    ["סך יתרות חוב שניתן לחשב", amount(summary.balanceMinor)],
    ["סך יתרות זכות שניתן לחשב", amount(summary.creditMinor)],
    ["דירות שסווגו כשולמו", summary.paidCount],
    ["תנועות לבדיקה", summary.reviewCount],
    [
      "הערת קריאה",
      "תא סכום ריק מציין שהנתון לא זוהה או שלא ניתן לחשבו. פערי תקופות ושיוך חלקי מפורטים בגיליון החריגים.",
    ],
    ...metadata.warnings.map((w) => ["מגבלת נתונים", w]),
  ];
  if (usage)
    common.push(
      ["מודל", usage.model],
      ["קריאות למודל", usage.calls],
      ["טוקני קלט", usage.inputTokens],
      ["טוקני פלט", usage.outputTokens],
      ["עלות עיבוד משוערת (USD)", usage.estimatedCostUsd],
    );
  if (elapsedMs !== undefined)
    common.push(["משך עיבוד בשניות", Math.round(elapsedMs / 1000)]);
  addSheet(
    book,
    "סיכום גבייה",
    [
      ["מדד", 39],
      ["ערך", 76],
    ],
    common,
  );
  addSheet(
    book,
    "סטטוס תשלומים לפי דירה",
    [
      ["דירה", 15],
      ["בעלים", 24],
      ["שוכרים", 24],
      ["סטטוס", 20],
      ["ודאות לשיוכים", 19],
      ["מטבע", 11],
      ["דרישות תשלום", 19],
      ["חיובים שהגיע מועד פירעונם", 22],
      ["חיובים עתידיים", 19],
      ["מועד לא ידוע", 18],
      ["שולם לפי דיווח", 19],
      ["יתרה לפי דיווח", 19],
      ["תקבולים בבנק", 18],
      ["החזרים", 14],
      ["בנק נטו", 16],
      ["יתרת חוב", 16],
      ["יתרת זכות", 16],
      ["פער בנק פחות דיווח", 22],
      ["נטו ללא שיוך לחודש", 22],
      ["רשומות מקור", 60],
    ],
    report.residents.map((r) => [
      r.unit,
      r.owner,
      r.tenant,
      status[r.status],
      r.confidence && levels[r.confidence],
      metadata.currency,
      ...[
        r.chargedMinor,
        r.dueMinor,
        r.futureMinor,
        r.unknownDueMinor,
        r.reportedPaymentsMinor,
        r.reportedBalanceMinor,
        r.receivedMinor,
        r.refundedMinor,
        r.actualMinor,
        r.balanceMinor,
        r.creditMinor,
        r.differenceMinor,
        r.unallocatedMonthMinor,
      ].map((n) => amount(n)),
      refs(r.evidence),
    ]),
  );
  addSheet(
    book,
    "פירוט חודשי",
    [
      ["דירה", 15],
      ["חודש חיוב", 17],
      ["מטבע", 11],
      ["דרישה", 17],
      ["הגיע מועד התשלום", 22],
      ["עתידי", 17],
      ["ללא מועד ידוע", 19],
      ["בנק נטו משויך לחודש", 23],
      ["יתרה לחודש", 17],
      ["סטטוס חודשי", 20],
      ["שולם בחודש לפי הדיווח", 25],
      ["יתרת חודש לפי הדיווח", 24],
      ["פער בנק מול דיווח בחודש", 26],
      ["הפניה לדיווח החודשי", 44],
    ],
    report.residents.flatMap((r) =>
      r.months.map((m) => [
        r.unit,
        m.month ?? "לא ידוע",
        metadata.currency,
        ...[
          m.chargedMinor,
          m.dueMinor,
          m.futureMinor,
          m.unknownDueMinor,
          m.actualMinor,
          m.remainingMinor,
        ].map((n) => amount(n)),
        status[m.status],
        amount(m.reportedPaymentsMinor),
        amount(m.reportedBalanceMinor),
        amount(m.differenceMinor),
        r.reportedMonths
          .filter((record) => record.month === m.month)
          .map((record) => record.locator)
          .join("\n"),
      ]),
    ),
  );
  addSheet(
    book,
    "פירוט תנועות ששויכו",
    [
      ["מזהה תנועה", 20],
      ["תאריך", 16],
      ["תיאור בבנק", 38],
      ["אסמכתה", 21],
      ["סכום מקורי (חתום)", 24],
      ["מטבע", 11],
      ["דירה", 14],
      ["חיוב או חודש", 30],
      ["סכום משויך (חתום)", 22],
      ["שיטת שיוך", 16],
      ["ודאות", 15],
      ["הסבר", 42],
      ["ראיות", 68],
    ],
    report.transactions.flatMap((t) =>
      t.applied.map((a) => [
        t.id,
        t.date,
        t.description,
        t.reference,
        amount(t.amountMinor, t.currency),
        t.currency,
        unit(a.residentId),
        chargeLabel(a.chargeId, a.residentId),
        amount(a.signedMinor, t.currency),
        a.method === "manual" ? "ידנית" : "אוטומטית",
        levels[a.confidence],
        a.reason,
        refs([...t.evidence, ...a.evidence]),
      ]),
    ),
  );
  addSheet(
    book,
    "תנועות ללא שיוך",
    [
      ["מזהה תנועה", 20],
      ["תאריך", 16],
      ["תיאור בבנק", 40],
      ["אסמכתה", 21],
      ["מטבע", 12],
      ["סכום מקורי (חתום)", 22],
      ["נותר לשיוך (ערך מוחלט)", 25],
      ["סטטוס", 18],
      ["דירות מועמדות", 25],
      ["סיבה", 48],
      ["ראיות", 62],
    ],
    report.unmatched.map((t) => [
      t.id,
      t.date,
      t.description,
      t.reference,
      t.currency,
      amount(t.amountMinor, t.currency),
      amount(t.remainingMinor, t.currency),
      status[t.status],
      t.candidateResidentIds.map(unit).join(", "),
      t.reviewReason ?? t.unmatchedReason,
      refs(t.evidence),
    ]),
  );
  addSheet(
    book,
    "חריגים ופערים",
    [
      ["סוג", 24],
      ["דירה", 16],
      ["מזהה תנועה", 20],
      ["פירוט", 60],
      ["ראיות", 70],
    ],
    report.discrepancies.map((d) => [
      issues[d.type],
      unit(d.residentId),
      d.transactionId,
      d.description,
      refs(d.evidence),
    ]),
  );
  addSheet(
    book,
    "החלטות ותיקונים ידניים",
    [
      ["מספר החלטה", 16],
      ["מועד (ISO)", 29],
      ["מזהה תנועה", 20],
      ["פעולה", 23],
      ["הערת בודק", 42],
      ["דירה", 16],
      ["חיוב או חודש", 30],
      ["סכום שיוך (ערך מוחלט)", 26],
      ["מטבע", 12],
    ],
    report.decisions.flatMap((d, i) => {
      const currency =
        report.transactions.find((t) => t.id === d.transactionId)?.currency ??
        null;
      const base = [i + 1, d.at, d.transactionId, decisions[d.action], d.note];
      return d.allocations.length
        ? d.allocations.map((a) => [
            ...base,
            unit(a.residentId),
            chargeLabel(a.chargeId, a.residentId),
            amount(a.amountMinor, currency),
            currency,
          ])
        : [[...base, null, null, null, currency]];
    }),
  );
  return book.xlsx.writeBuffer();
}
export async function downloadWorkbook(
  report: Reconciliation,
  usage?: ExportUsage,
  elapsedMs?: number,
) {
  const data = await buildWorkbook(report, usage, elapsedMs);
  const url = URL.createObjectURL(
    new Blob([new Uint8Array(data)], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `התאמת-גבייה-${report.metadata.asOf?.match(/^\d{4}-\d{2}-\d{2}$/)?.[0] ?? "דוח"}.xlsx`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
