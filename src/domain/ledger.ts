import type {
  AgentAnalysis,
  Discrepancy,
  Evidence,
  SourceCharge,
  SourceResident,
  SourceTransaction,
} from "./schema";

// Only authored, source-free diagnostics may cross the API boundary.
export class LedgerConsistencyError extends Error {}

export function total(values: Iterable<number>): number {
  let sum = 0;
  for (const value of values) {
    sum += value;
    if (!Number.isSafeInteger(sum))
      throw new LedgerConsistencyError(
        "סכומי המקור חורגים מטווח החישוב הבטוח.",
      );
  }
  return sum;
}

export function normalize(value: string | null) {
  return (value ?? "")
    .normalize("NFKC")
    .replace(/[\u200e\u200f\u202a-\u202e]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function isoDate(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return (
    Number.isFinite(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function period(value: AgentAnalysis["metadata"]["bankPeriod"]) {
  return {
    start: isoDate(value.start) ? value.start : null,
    end: isoDate(value.end) ? value.end : null,
    cutoff: isoDate(value.cutoff) ? value.cutoff : null,
  };
}

export function prepareMetadata(input: AgentAnalysis["metadata"]) {
  const bankPeriod = period(input.bankPeriod);
  const collectionPeriod = period(input.collectionPeriod);
  const warnings = new Set(input.warnings.filter(Boolean));
  for (const p of [bankPeriod, collectionPeriod]) {
    if (p.start && p.end && p.start > p.end)
      throw new LedgerConsistencyError(
        "במסמך זוהתה תקופה שמועד הסיום שלה קודם למועד ההתחלה.",
      );
  }
  const knownCutoffs = [
    input.asOf,
    bankPeriod.end,
    bankPeriod.cutoff,
    collectionPeriod.cutoff ?? collectionPeriod.end,
  ]
    .filter(isoDate)
    .sort();
  const asOf = knownCutoffs[0] ?? null;
  const currency = input.currency?.trim().toUpperCase() || null;
  const validCurrency =
    currency && Intl.supportedValuesOf("currency").includes(currency);
  if (!validCurrency)
    warnings.add("מטבע הדוח אינו ידוע. נדרשת בדיקה לפני סיכום כספי.");
  if (!asOf)
    warnings.add(
      "תאריך החתך אינו ידוע. לא ניתן לקבוע אילו חיובים כבר הגיעו לפירעון.",
    );
  if (
    !bankPeriod.start ||
    !bankPeriod.end ||
    !collectionPeriod.start ||
    !collectionPeriod.end
  ) {
    warnings.add(
      "גבולות התקופה חסרים באחד המסמכים. ייתכנו תשלומים מחוץ לכיסוי התדפיס.",
    );
  }
  const comparable = !!(
    validCurrency &&
    bankPeriod.start &&
    bankPeriod.end &&
    bankPeriod.start === collectionPeriod.start &&
    bankPeriod.end === collectionPeriod.end &&
    asOf === bankPeriod.end
  );
  if (
    (bankPeriod.start &&
      collectionPeriod.start &&
      bankPeriod.start !== collectionPeriod.start) ||
    (bankPeriod.end &&
      collectionPeriod.end &&
      bankPeriod.end !== collectionPeriod.end) ||
    (bankPeriod.cutoff &&
      collectionPeriod.cutoff &&
      bankPeriod.cutoff !== collectionPeriod.cutoff)
  ) {
    warnings.add(
      "תקופות המסמכים שונות. סכומי הבנק מבוססים על התדפיס עד החתך המשותף. יתרות עשויות לכלול תשלומים מתקופה שאינה מכוסה.",
    );
  }
  return {
    metadata: {
      bankPeriod,
      collectionPeriod,
      asOf,
      currency: validCurrency ? currency : null,
      warnings: [...warnings],
    },
    comparable,
  };
}

export function sourceEvidence(
  evidence: Evidence[],
  source: Evidence["source"],
) {
  return evidence.filter(
    (item) =>
      item.source === source &&
      normalize(item.locator) &&
      normalize(item.excerpt),
  );
}

export function issue(
  type: Discrepancy["type"],
  description: string,
  residentId: string | null = null,
  transactionId: string | null = null,
  evidence: Evidence[] = [],
): Discrepancy {
  return { type, description, residentId, transactionId, evidence };
}

function reportedMonthRows(resident: SourceResident, issues: Discrepancy[]) {
  const rows = new Map<string, SourceResident["reportedMonths"][number]>();
  const conflicts = new Set<string>();
  for (const input of resident.reportedMonths) {
    if (!/^\d{4}-(0[1-9]|1[012])$/.test(input.month) || !input.locator.trim()) {
      issues.push(
        issue(
          "missing_data",
          "נתון חודשי מדווח ללא חודש או שורת מקור תקינים הושמט מההשוואה.",
          resident.id,
        ),
      );
      continue;
    }
    const existing = rows.get(input.month);
    if (!existing) {
      rows.set(input.month, { ...input });
      continue;
    }
    for (const field of ["paymentsMinor", "balanceMinor"] as const) {
      const key = input.month + field;
      if (input[field] === null || conflicts.has(key)) continue;
      if (existing[field] !== null && existing[field] !== input[field]) {
        existing[field] = null;
        conflicts.add(key);
        issues.push(
          issue(
            "report_difference",
            "נמצאו ערכים מדווחים סותרים לחודש " +
              input.month +
              ". הפניות לדוח: " +
              existing.locator +
              " / " +
              input.locator,
            resident.id,
            null,
            resident.evidence,
          ),
        );
      } else existing[field] = input[field];
    }
  }
  return [...rows.values()];
}

export interface PreparedResident {
  resident: SourceResident;
  incomplete: boolean;
}

export function prepareResidents(
  items: SourceResident[],
  currency: string | null,
  issues: Discrepancy[],
) {
  const seen = new Map<string, SourceResident>();
  const units = new Set<string>();
  const result: PreparedResident[] = [];
  for (const r of items) {
    const existing = seen.get(r.id);
    if (existing && JSON.stringify(existing) === JSON.stringify(r)) {
      issues.push(
        issue(
          "possible_duplicate",
          "רשומת דירה זהה הופיעה פעמיים ונכללה פעם אחת.",
          r.id,
          null,
          r.evidence,
        ),
      );
      continue;
    }
    if (
      !r.id.trim() ||
      !r.unit.trim() ||
      existing ||
      units.has(normalize(r.unit))
    ) {
      throw new LedgerConsistencyError(
        "זוהו רשומות דירה חופפות או חסרות מזהה. יש לבדוק את דוח הגבייה ולעבד מחדש.",
      );
    }
    seen.set(r.id, r);
    units.add(normalize(r.unit));
    const charges: SourceCharge[] = [];
    const ids = new Map<string, string>();
    const rows = new Set<string>();
    let incomplete = !sourceEvidence(r.evidence, "collection").length;
    for (const c of r.charges) {
      const proof = sourceEvidence(c.evidence, "collection");
      if (
        !c.id.trim() ||
        !currency ||
        c.currency?.toUpperCase() !== currency ||
        c.amountMinor < 0 ||
        !proof.length
      ) {
        incomplete = true;
        issues.push(
          issue(
            "missing_data",
            "חיוב ללא מטבע תואם, מזהה, סכום תקין או ראיית מקור הוצא מהסיכום.",
            r.id,
            null,
            c.evidence,
          ),
        );
        continue;
      }
      const key = JSON.stringify([
        c.month,
        c.dueDate,
        c.amountMinor,
        normalize(proof[0].locator),
        normalize(proof[0].excerpt),
      ]);
      const previous = ids.get(c.id);
      if (previous && previous !== key)
        throw new LedgerConsistencyError(
          "מזהה חיוב מפנה לשתי רשומות שונות. יש לבדוק את מסמך הגבייה.",
        );
      if (previous || rows.has(key)) {
        issues.push(
          issue(
            "possible_duplicate",
            "שורת חיוב חוזרת נכללה פעם אחת בלבד.",
            r.id,
            null,
            c.evidence,
          ),
        );
        continue;
      }
      ids.set(c.id, key);
      rows.add(key);
      const month =
        c.month && /^\d{4}-(0[1-9]|1[012])$/.test(c.month) ? c.month : null;
      const dueDate = isoDate(c.dueDate) ? c.dueDate : null;
      if (!month || !dueDate)
        issues.push(
          issue(
            "missing_data",
            "חודש החיוב או מועד הפירעון אינו מפורש במקור.",
            r.id,
            null,
            c.evidence,
          ),
        );
      charges.push({ ...c, month, dueDate });
    }
    if (!charges.length) {
      incomplete = true;
      issues.push(
        issue(
          "missing_data",
          "חסרים חיובים מזוהים לדירה לחישוב יתרה.",
          r.id,
          null,
          r.evidence,
        ),
      );
    }
    if (r.reportedPaymentsMinor !== null && r.reportedPaymentsMinor < 0) {
      issues.push(
        issue(
          "missing_data",
          "סך התשלומים המדווחים שלילי. יש לבדוק את סימן הסכום במקור.",
          r.id,
          null,
          r.evidence,
        ),
      );
    }
    result.push({
      resident: { ...r, charges, reportedMonths: reportedMonthRows(r, issues) },
      incomplete,
    });
  }
  return result;
}

export interface PreparedTransaction {
  item: SourceTransaction;
  possibleDuplicate: boolean;
}

export function prepareTransactions(
  items: SourceTransaction[],
  issues: Discrepancy[],
): PreparedTransaction[] {
  const ids = new Map<string, string>();
  const sourceRows = new Map<string, { signature: string; id: string }>();
  const candidates = new Map<string, number>();
  const kept: { item: SourceTransaction; fingerprint: string }[] = [];
  for (const item of items) {
    if (!item.id.trim())
      throw new LedgerConsistencyError("לתנועת בנק חסר מזהה.");
    const proof = sourceEvidence(item.evidence, "bank")[0];
    const locator = proof ? normalize(proof.locator) : "";
    const isPrecise =
      /(?:row|line|שורה|שורת|ש׳|ש\x27)\s*[#.:־-]?\s*\d+|(?:^|[! ])\$?[a-z]{1,3}\$?[1-9]\d*\b/i.test(
        locator,
      );
    const row = proof
      ? JSON.stringify([locator, isPrecise ? "" : normalize(proof.excerpt)])
      : "";
    const signature = JSON.stringify([
      item.date,
      item.amountMinor,
      item.currency,
      normalize(item.reference),
      normalize(item.description),
    ]);
    const idSignature = JSON.stringify([row, signature]);
    if (ids.has(item.id) && ids.get(item.id) !== idSignature)
      throw new LedgerConsistencyError(
        "מזהה תנועת בנק משותף לשורות שונות. נדרש עיבוד מחדש.",
      );
    if (!row && ids.has(item.id)) {
      issues.push(
        issue(
          "possible_duplicate",
          "תנועה חוזרת ללא ראיית מקור הועברה לבדיקה פעם אחת.",
          null,
          item.id,
          item.evidence,
        ),
      );
      continue;
    }
    ids.set(item.id, idSignature);
    const previous = sourceRows.get(row);
    if (row && previous) {
      if (previous.signature !== signature)
        throw new LedgerConsistencyError(
          "אותה שורת בנק חולצה עם נתוני עסקה סותרים. נדרשת בדיקת המקור.",
        );
      issues.push(
        issue(
          "possible_duplicate",
          "תנועת בנק חוזרת מאותה שורת מקור נכללה פעם אחת.",
          null,
          previous.id,
          item.evidence,
        ),
      );
      continue;
    }
    if (row) sourceRows.set(row, { signature, id: item.id });
    // Similar transactions on distinct rows can be real. Cover them only after human review.
    const identity = normalize(item.reference) || normalize(item.description);
    const fingerprint = JSON.stringify([
      item.date,
      item.amountMinor,
      item.currency,
      identity,
    ]);
    candidates.set(fingerprint, (candidates.get(fingerprint) ?? 0) + 1);
    kept.push({ item, fingerprint });
  }
  return kept.map(({ item, fingerprint }) => ({
    item,
    possibleDuplicate: candidates.get(fingerprint)! > 1,
  }));
}
