import { z } from "zod";
import {
  analysisSchema,
  type AgentAnalysis,
  type Discrepancy,
  type SourceResident,
  type SourceTransaction,
} from "./schema";
import type {
  AppliedAllocation,
  DecisionAllocation,
  ManualDecision,
  MonthRow,
  Reconciliation,
  ResidentResult,
  TransactionResult,
} from "./types";
import {
  isoDate,
  issue,
  normalize,
  prepareMetadata,
  prepareResidents,
  prepareTransactions,
  sourceEvidence,
  total,
  type PreparedResident,
} from "./ledger";

export type { Reconciliation, ManualDecision } from "./types";

export const manualDecisionSchema = z.strictObject({
  transactionId: z.string().min(1),
  action: z.enum(["assign", "exclude", "reset"]),
  allocations: z
    .array(
      z.strictObject({
        residentId: z.string().min(1),
        chargeId: z.string().nullable(),
        amountMinor: z.int().positive(),
      }),
    )
    .max(1000),
  note: z.string().trim().min(1).max(1000),
  at: z.iso.datetime({ offset: true }),
});

function blockedReason(t: SourceTransaction, meta: AgentAnalysis["metadata"]) {
  if (!meta.currency || t.currency?.toUpperCase() !== meta.currency)
    return "המטבע אינו מזוהה או שונה ממטבע הדוח.";
  if (!t.amountMinor) return "סכום התנועה הוא אפס.";
  if (!sourceEvidence(t.evidence, "bank").length)
    return "חסרה הפניה לשורת המקור בבנק.";
  if (!isoDate(t.date)) return "מועד התנועה חסר או אינו תקין.";
  if (meta.asOf && t.date > meta.asOf)
    return "התנועה מאוחרת מתאריך החתך של ההתאמה.";
  if (meta.bankPeriod.start && t.date < meta.bankPeriod.start)
    return "התנועה קודמת לתקופה המזוהה של תדפיס הבנק.";
  return null;
}

function allocationProblem(
  t: SourceTransaction,
  allocations: DecisionAllocation[],
  residents: Map<string, SourceResident>,
) {
  const keys = new Set<string>();
  let allocated = 0;
  for (const a of allocations) {
    const resident = residents.get(a.residentId);
    if (!resident) return "השיוך מפנה לדירה שאינה בדוח.";
    if (
      a.chargeId !== null &&
      !resident.charges.some((c) => c.id === a.chargeId)
    )
      return "החיוב שנבחר אינו שייך לדירה.";
    if (!Number.isSafeInteger(a.amountMinor) || a.amountMinor <= 0)
      return "סכום ההקצאה חייב להיות חיובי וביחידות המטבע הקטנות.";
    const key = JSON.stringify([a.residentId, a.chargeId]);
    if (keys.has(key)) return "אותו חלק של התנועה הוקצה פעמיים לאותו חיוב.";
    keys.add(key);
    allocated = total([allocated, a.amountMinor]);
  }
  return allocated > Math.abs(t.amountMinor)
    ? "סכום ההקצאות עולה על סכום התנועה בבנק."
    : null;
}

function automaticMatches(
  t: SourceTransaction,
  residents: Map<string, SourceResident>,
) {
  const assigned: AppliedAllocation[] = [];
  const structural = allocationProblem(t, t.proposals, residents);
  if (structural) return { assigned, reason: structural };
  if (t.kind !== "payment" && t.kind !== "refund")
    return { assigned, reason: "סוג התנועה אינו מזוהה כתשלום או כהחזר לדייר." };
  if ((t.kind === "payment") !== t.amountMinor > 0)
    return { assigned, reason: "סימן הסכום אינו תואם לסיווג התנועה." };
  if (!t.proposals.length)
    return {
      assigned,
      reason: t.unmatchedReason || "לא נמצאה ראיה מספקת לשיוך לדירה.",
    };
  if (
    t.candidateResidentIds.some(
      (id) => !t.proposals.some((p) => p.residentId === id),
    )
  ) {
    return {
      assigned,
      reason: "קיימות מספר דירות מועמדות. יש לאשר את זהות המשלם.",
    };
  }
  for (const p of t.proposals) {
    const hasIdentity = p.signals.some((signal) =>
      ["name", "alias", "unit", "reference"].includes(signal),
    );
    const resident = residents.get(p.residentId)!;
    const charge = resident.charges.find((c) => c.id === p.chargeId);
    const bankLocations = new Set(
      t.evidence
        .filter((e) => e.source === "bank")
        .map((e) => normalize(e.locator)),
    );
    const collectionLocations = new Set(
      [...resident.evidence, ...(charge?.evidence ?? [])]
        .filter((e) => e.source === "collection")
        .map((e) => normalize(e.locator)),
    );
    const bankProof = sourceEvidence(p.evidence, "bank").some((e) =>
      bankLocations.has(normalize(e.locator)),
    );
    const collectionProof = sourceEvidence(p.evidence, "collection").some((e) =>
      collectionLocations.has(normalize(e.locator)),
    );
    if (
      p.confidence !== "High" ||
      !hasIdentity ||
      !p.reason.trim() ||
      !bankProof ||
      !collectionProof
    )
      continue;
    assigned.push({
      ...p,
      transactionId: t.id,
      signedMinor: Math.sign(t.amountMinor) * p.amountMinor,
      method: "automatic",
    });
  }
  const fullyMatched =
    total(assigned.map((a) => a.amountMinor)) === Math.abs(t.amountMinor);
  return {
    assigned,
    reason: fullyMatched
      ? null
      : t.unmatchedReason || "לסכום שנותר אין שיוך ודאי ומגובה בשני המקורות.",
  };
}

function assessTransaction(
  t: SourceTransaction,
  duplicate: boolean,
  residents: Map<string, SourceResident>,
  meta: AgentAnalysis["metadata"],
  decision?: ManualDecision,
): TransactionResult {
  const blocked = blockedReason(t, meta);
  const base: TransactionResult = {
    ...t,
    applied: [],
    remainingMinor: Math.abs(t.amountMinor),
    status: "review",
    reviewReason: blocked,
    blocked: !!blocked,
  };
  if (decision?.action === "exclude")
    return { ...base, status: "excluded", reviewReason: decision.note };
  if (blocked) return base;
  if (decision?.action === "assign") {
    const applied = decision.allocations.map<AppliedAllocation>((a) => ({
      ...a,
      transactionId: t.id,
      signedMinor: Math.sign(t.amountMinor) * a.amountMinor,
      method: "manual",
      confidence: "High",
      reason: decision.note,
      evidence: [
        ...t.evidence,
        ...(residents.get(a.residentId)?.evidence ?? []),
      ],
    }));
    const remainingMinor =
      Math.abs(t.amountMinor) - total(applied.map((a) => a.amountMinor));
    return {
      ...base,
      applied,
      remainingMinor,
      status: remainingMinor ? "partial" : "matched",
      reviewReason: remainingMinor
        ? "חלק מהסכום נשאר ללא שיוך לאחר התיקון."
        : null,
    };
  }
  if (
    ((t.kind === "expense" && t.amountMinor < 0) ||
      (t.kind === "other_income" && t.amountMinor > 0)) &&
    !t.proposals.length
  ) {
    return { ...base, status: "ignored", reviewReason: null };
  }
  if (duplicate)
    return {
      ...base,
      reviewReason: "תנועה דומה באותו תאריך ובאותו סכום. נדרשת בדיקת כפילות.",
    };
  const { assigned, reason } = automaticMatches(t, residents);
  const remainingMinor =
    Math.abs(t.amountMinor) - total(assigned.map((a) => a.amountMinor));
  return {
    ...base,
    applied: assigned,
    remainingMinor,
    reviewReason: reason,
    status:
      remainingMinor === 0 ? "matched" : assigned.length ? "partial" : "review",
  };
}

function initialMonth(month: string | null): MonthRow {
  return {
    month,
    chargedMinor: 0,
    dueMinor: 0,
    futureMinor: 0,
    unknownDueMinor: 0,
    actualMinor: 0,
    remainingMinor: 0,
    reportedPaymentsMinor: null,
    reportedBalanceMinor: null,
    differenceMinor: null,
    status: "unknown",
  };
}

function summarizeResident(
  prepared: PreparedResident,
  allocations: AppliedAllocation[],
  cutoff: string | null,
  bankStart: string | null,
  comparable: boolean,
): ResidentResult {
  const r = prepared.resident;
  const months = new Map<string | null, MonthRow>();
  const byCharge = new Map<string, number>();
  let unallocatedMonthMinor = 0;
  for (const a of allocations) {
    if (a.chargeId === null)
      unallocatedMonthMinor = total([unallocatedMonthMinor, a.signedMinor]);
    else
      byCharge.set(
        a.chargeId,
        total([byCharge.get(a.chargeId) ?? 0, a.signedMinor]),
      );
  }
  const hasUnassignedMonth = allocations.some((a) => a.chargeId === null);
  const matureGaps = new Map<string | null, number>();
  const coverageGaps = new Set<string | null>();
  let reservedMinor = 0;
  for (const c of r.charges) {
    const m = months.get(c.month) ?? initialMonth(c.month);
    const paid = byCharge.get(c.id) ?? 0;
    const bucket =
      !cutoff || !c.dueDate
        ? "unknownDueMinor"
        : c.dueDate > cutoff
          ? "futureMinor"
          : "dueMinor";
    if (bucket === "dueMinor")
      matureGaps.set(
        c.month,
        total([
          matureGaps.get(c.month) ?? 0,
          Math.max(0, c.amountMinor - paid),
        ]),
      );
    if (
      bucket === "dueMinor" &&
      c.dueDate &&
      bankStart &&
      c.dueDate < bankStart &&
      paid < c.amountMinor
    )
      coverageGaps.add(c.month);
    m[bucket] = total([m[bucket], c.amountMinor]);
    m.chargedMinor = total([m.chargedMinor, c.amountMinor]);
    m.actualMinor = total([m.actualMinor, paid]);
    if (bucket !== "dueMinor") reservedMinor = total([reservedMinor, paid]);
    months.set(c.month, m);
  }
  for (const source of r.reportedMonths) {
    const row = months.get(source.month) ?? initialMonth(source.month);
    row.reportedPaymentsMinor = source.paymentsMinor;
    row.reportedBalanceMinor = source.balanceMinor;
    if (comparable && !hasUnassignedMonth && source.paymentsMinor !== null) {
      row.differenceMinor = total([row.actualMinor, -source.paymentsMinor]);
    }
    months.set(source.month, row);
  }
  const rows = [...months.values()].sort((a, b) =>
    (a.month ?? "z").localeCompare(b.month ?? "z"),
  );
  for (const m of rows) {
    m.remainingMinor = Math.max(0, total([m.chargedMinor, -m.actualMinor]));
    if (!r.charges.some((c) => c.month === m.month)) m.status = "unknown";
    else if (!m.remainingMinor)
      m.status = m.actualMinor > m.chargedMinor ? "credit" : "paid";
    else if (
      !m.month ||
      m.unknownDueMinor ||
      hasUnassignedMonth ||
      coverageGaps.has(m.month)
    )
      m.status = "unknown";
    else if (!matureGaps.get(m.month) && m.futureMinor) m.status = "future";
    else m.status = m.actualMinor > 0 ? "partial" : "unpaid";
  }
  const chargedMinor = total(rows.map((m) => m.chargedMinor));
  const dueMinor = total(rows.map((m) => m.dueMinor));
  const futureMinor = total(rows.map((m) => m.futureMinor));
  const unknownDueMinor = total(rows.map((m) => m.unknownDueMinor));
  const receivedMinor = total(
    allocations.filter((a) => a.signedMinor > 0).map((a) => a.signedMinor),
  );
  const refundedMinor = total(
    allocations.filter((a) => a.signedMinor < 0).map((a) => -a.signedMinor),
  );
  const actualMinor = total([receivedMinor, -refundedMinor]);
  const knownDueGap = Math.max(
    0,
    total([dueMinor, -actualMinor, reservedMinor]),
  );
  const balanceMinor =
    prepared.incomplete ||
    !cutoff ||
    unknownDueMinor > 0 ||
    (coverageGaps.size > 0 && knownDueGap > 0)
      ? null
      : knownDueGap;
  const creditMinor = prepared.incomplete
    ? null
    : Math.max(0, total([actualMinor, -chargedMinor]));
  const differenceMinor =
    !comparable || r.reportedPaymentsMinor === null
      ? null
      : total([actualMinor, -r.reportedPaymentsMinor]);
  const status =
    balanceMinor === null
      ? "review"
      : balanceMinor > 0
        ? actualMinor > 0
          ? "partial"
          : "unpaid"
        : creditMinor
          ? "credit"
          : !dueMinor && futureMinor && actualMinor < chargedMinor
            ? "future"
            : "paid";
  return {
    ...r,
    chargedMinor,
    dueMinor,
    futureMinor,
    unknownDueMinor,
    receivedMinor,
    refundedMinor,
    actualMinor,
    balanceMinor,
    creditMinor,
    differenceMinor,
    unallocatedMonthMinor,
    months: rows,
    allocations,
    status,
    confidence: allocations.length ? "High" : null,
  };
}

export function reconcile(
  input: AgentAnalysis,
  decisions: ManualDecision[] = [],
): Reconciliation {
  const parsed = analysisSchema.safeParse(input);
  if (!parsed.success)
    throw new Error("מבנה פלט הניתוח אינו תקין. יש לעבד מחדש את המסמכים.");
  const raw = parsed.data;
  const { metadata, comparable } = prepareMetadata(raw.metadata);
  const discrepancies: Discrepancy[] = [...raw.discrepancies];
  const prepared = prepareResidents(
    raw.residents,
    metadata.currency,
    discrepancies,
  );
  const residentsById = new Map(
    prepared.map((p) => [p.resident.id, p.resident]),
  );
  const items = prepareTransactions(raw.transactions, discrepancies);
  const transactionsById = new Map(items.map((p) => [p.item.id, p.item]));
  const latest = new Map<string, ManualDecision>();
  if (decisions.length > 2000)
    throw new Error("מספר התיקונים חורג ממגבלת הדוח.");
  for (const inputDecision of decisions) {
    const checked = manualDecisionSchema.safeParse(inputDecision);
    if (!checked.success) throw new Error("יש למלא החלטה תקינה, נימוק ותאריך.");
    const d = checked.data;
    const t = transactionsById.get(d.transactionId);
    if (!t) throw new Error("ההחלטה מפנה לתנועה שאינה בתדפיס.");
    if (d.action === "assign") {
      const problem =
        blockedReason(t, metadata) ||
        allocationProblem(t, d.allocations, residentsById);
      if (problem) throw new Error(problem);
      if (!d.allocations.length)
        throw new Error("נדרש לבחור לפחות דירה אחת לשיוך.");
    } else if (d.allocations.length)
      throw new Error("רק החלטת שיוך יכולה להכיל הקצאות.");
    latest.set(t.id, d);
  }
  const transactions = items.map(({ item, possibleDuplicate }) => {
    const result = assessTransaction(
      item,
      possibleDuplicate,
      residentsById,
      metadata,
      latest.get(item.id),
    );
    if (possibleDuplicate)
      discrepancies.push(
        issue(
          "possible_duplicate",
          "קיימות תנועות דומות משורות מקור שונות.",
          null,
          item.id,
          item.evidence,
        ),
      );
    if (
      result.reviewReason &&
      (result.status === "review" || result.status === "partial")
    ) {
      discrepancies.push(
        issue(
          "manual_review",
          result.reviewReason,
          null,
          item.id,
          item.evidence,
        ),
      );
    }
    return result;
  });
  const byResident = new Map<string, AppliedAllocation[]>();
  for (const t of transactions)
    for (const a of t.applied) {
      const list = byResident.get(a.residentId) ?? [];
      list.push(a);
      byResident.set(a.residentId, list);
    }
  const residents = prepared.map((p) =>
    summarizeResident(
      p,
      byResident.get(p.resident.id) ?? [],
      metadata.asOf,
      metadata.bankPeriod.start,
      comparable,
    ),
  );
  for (const r of residents) {
    const uncertain = transactions.filter(
      (t) =>
        (t.status === "review" || t.status === "partial") &&
        (t.candidateResidentIds.includes(r.id) ||
          t.proposals.some(
            (p) =>
              p.residentId === r.id &&
              !t.applied.some(
                (a) => a.residentId === r.id && a.chargeId === p.chargeId,
              ),
          )),
    );
    if (uncertain.length) {
      r.confidence = uncertain.every((t) =>
        t.proposals.some(
          (p) => p.residentId === r.id && p.confidence === "Medium",
        ),
      )
        ? "Medium"
        : "Low";
      if (r.balanceMinor !== null && r.balanceMinor > 0) r.status = "review";
    }
    if (r.differenceMinor)
      discrepancies.push(
        issue(
          "report_difference",
          "סך התשלום נטו בבנק שונה מסך התשלומים המדווחים בדוח הגבייה.",
          r.id,
          null,
          r.evidence,
        ),
      );
    if (
      comparable &&
      r.reportedBalanceMinor !== null &&
      r.balanceMinor !== null &&
      !r.futureMinor &&
      total([r.chargedMinor, -r.actualMinor]) !== r.reportedBalanceMinor
    ) {
      discrepancies.push(
        issue(
          "report_difference",
          "היתרה שחושבה מתנועות הבנק שונה מהיתרה המדווחת.",
          r.id,
          null,
          r.evidence,
        ),
      );
    }
    if (r.unallocatedMonthMinor)
      discrepancies.push(
        issue(
          "missing_data",
          "לדירה שויך סכום ללא חודש חיוב מזוהה. נדרשת בדיקה לפירוט החודשי.",
          r.id,
          null,
        ),
      );
  }
  const unmatched = transactions.filter(
    (t) => t.status === "partial" || t.status === "review",
  );
  const sum = (get: (r: ResidentResult) => number | null) =>
    total(residents.map((r) => get(r) ?? 0));
  const summary = {
    residentCount: residents.length,
    transactionCount: transactions.length,
    chargedMinor: sum((r) => r.chargedMinor),
    dueMinor: sum((r) => r.dueMinor),
    futureMinor: sum((r) => r.futureMinor),
    receivedMinor: sum((r) => r.receivedMinor),
    refundedMinor: sum((r) => r.refundedMinor),
    actualMinor: sum((r) => r.actualMinor),
    balanceMinor: sum((r) => r.balanceMinor),
    creditMinor: sum((r) => r.creditMinor),
    reviewCount: unmatched.length,
    matchedCount: transactions.filter((t) => t.status === "matched").length,
    paidCount: residents.filter((r) => ["paid", "credit"].includes(r.status))
      .length,
  };
  if (residents.some((r) => r.balanceMinor === null))
    metadata.warnings.push(
      "סך יתרות החוב כולל רק דירות שלהן חיובים ומועדי פירעון ידועים וכיסוי בנקאי מספק.",
    );
  return {
    metadata,
    residents,
    transactions,
    unmatched,
    discrepancies,
    decisions: [...decisions],
    summary,
  };
}

export function validateDecision(
  analysis: AgentAnalysis,
  existing: ManualDecision[],
  decision: ManualDecision,
): void {
  reconcile(analysis, [...existing, decision]);
}
