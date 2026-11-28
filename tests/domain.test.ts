import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { demoAnalysis } from "../src/domain/demo";
import { analysisSchema, type AgentAnalysis } from "../src/domain/schema";
import {
  reconcile,
  validateDecision,
  type ManualDecision,
} from "../src/domain/reconcile";

const fixture = (): AgentAnalysis => structuredClone(demoAnalysis);
function action(
  allocations: ManualDecision["allocations"],
  transactionId = "demo-tx-10",
): ManualDecision {
  return {
    transactionId,
    action: "assign",
    note: "הפרטים אומתו מול הרשומה",
    at: "2026-07-01T07:00:00Z",
    allocations,
  };
}
test("source schema exports a closed, required-property JSON Schema for strict Structured Outputs", () => {
  const json = z.toJSONSchema(analysisSchema);
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.type === "object") {
      assert.equal(node.additionalProperties, false);
      assert.deepEqual(
        new Set(node.required as string[]),
        new Set(Object.keys(node.properties ?? {})),
      );
    }
    Object.values(node).forEach(visit);
  }
  visit(json);
  assert.equal(
    analysisSchema.safeParse({ ...fixture(), unexpected: true }).success,
    false,
  );
});
test("demo ledger conserves deposits less refunds, due versus future, credit, and reported figures", () => {
  const result = reconcile(fixture());
  assert.deepEqual(result.summary, {
    residentCount: 6,
    transactionCount: 11,
    chargedMinor: 665000,
    dueMinor: 630000,
    futureMinor: 35000,
    actualMinor: 485000,
    receivedMinor: 500000,
    refundedMinor: 15000,
    balanceMinor: 155000,
    creditMinor: 10000,
    reviewCount: 2,
    matchedCount: 8,
    paidCount: 3,
  });
  assert.equal(result.residents[1].balanceMinor, 35000);
  assert.equal(result.residents[1].differenceMinor, -35000);
  assert.equal(result.residents[4].months[2].remainingMinor, 15000);
  assert.equal(
    result.transactions.find((t) => t.kind === "expense")?.status,
    "ignored",
  );
});
test("unknown due date keeps the nominal gap by month and makes debt unknown", () => {
  const raw = fixture();
  raw.residents[3].charges[0].dueDate = null;
  const report = reconcile(raw);
  assert.equal(report.residents[3].balanceMinor, null);
  assert.equal(report.residents[3].unknownDueMinor, 35000);
  assert.equal(report.residents[3].months[0].remainingMinor, 35000);
  assert.equal(report.residents[3].months[0].status, "unknown");
  assert.ok(report.metadata.warnings.some((w) => w.includes("רק דירות")));
});
test("advance reserved for a future month cannot settle a past due month simultaneously", () => {
  const raw = fixture();
  const t = raw.transactions.find((t) => t.id === "demo-tx-8")!;
  t.proposals[0].chargeId = raw.residents[5].charges[3].id;
  const r = reconcile(raw).residents[5];
  assert.equal(r.actualMinor, 105000);
  assert.equal(r.balanceMinor, 35000);
  assert.deepEqual(
    r.months.map((m) => m.status),
    ["unpaid", "paid", "paid", "paid"],
  );
});
test("known apartment with unknown payment month affects its balance and keeps uncovered months unconfirmed", () => {
  const raw = fixture();
  raw.transactions[0].proposals[0].chargeId = null;
  const r = reconcile(raw).residents[0];
  assert.equal(r.balanceMinor, 0);
  assert.equal(r.unallocatedMonthMinor, 35000);
  assert.equal(r.months[0].status, "unknown");
});
test("agent proposals with weak signals, missing corroboration, or inflated amounts are quarantined", () => {
  const raw = fixture();
  raw.transactions[0].proposals[0].signals = ["date", "amount"];
  raw.transactions[1].proposals[0].evidence = raw.transactions[1].evidence;
  raw.transactions[2].proposals[0].amountMinor += 1;
  assert.equal(reconcile(raw).residents[0].receivedMinor, 0);
});
test("exact bank row across chunks is included once; changed identity or source amount cannot be counted twice", () => {
  const raw = fixture();
  const repeat = structuredClone(raw.transactions[0]);
  repeat.id = "another-chunk";
  raw.transactions.push(repeat);
  assert.equal(reconcile(raw).summary.receivedMinor, 500000);
  repeat.description = "תיאור שונה לאותה שורה";
  assert.throws(() => reconcile(raw), /סותרים/);
  repeat.amountMinor += 100;
  repeat.evidence[0].excerpt += " ?";
  assert.throws(() => reconcile(raw), /סותרים/);
});
test("possible duplicate at a distinct source row requires manual approval before either counts", () => {
  const raw = fixture();
  const repeat = structuredClone(raw.transactions[0]);
  repeat.id = "different-row";
  repeat.evidence[0].locator += " (המשך)";
  raw.transactions.push(repeat);
  const report = reconcile(raw);
  assert.equal(report.transactions[0].status, "review");
  assert.equal(report.transactions.at(-1)?.status, "review");
  assert.equal(report.summary.actualMinor, 450000);
});
test("same physical charge record with altered ID and description is counted once", () => {
  const raw = fixture();
  const repeated = structuredClone(raw.residents[0].charges[0]);
  repeated.id += "-again";
  repeated.description = "שורת חיוב חוזרת";
  raw.residents[0].charges.push(repeated);
  assert.equal(reconcile(raw).residents[0].chargedMinor, 105000);
});
test("manual split assigns only the approved amount; replacement, exclusion and reset keep an audit trail", () => {
  const raw = fixture();
  const a = action([
    {
      residentId: raw.residents[3].id,
      chargeId: raw.residents[3].charges[1].id,
      amountMinor: 20000,
    },
    { residentId: raw.residents[1].id, chargeId: null, amountMinor: 10000 },
  ]);
  validateDecision(raw, [], a);
  const report = reconcile(raw, [a]);
  assert.equal(
    report.transactions.find((t) => t.id === a.transactionId)?.remainingMinor,
    5000,
  );
  assert.equal(report.summary.actualMinor, 515000);
  const b = { ...a, action: "exclude" as const, allocations: [] };
  const c = { ...b, action: "reset" as const };
  assert.equal(
    reconcile(raw, [a, b]).transactions.find((t) => t.id === a.transactionId)
      ?.status,
    "excluded",
  );
  assert.equal(reconcile(raw, [a, b, c]).summary.actualMinor, 485000);
  assert.equal(reconcile(raw, [a, b, c]).decisions.length, 3);
});
test("invalid human allocations fail on overage, foreign charge, ambiguous repeated allocation or missing reason", () => {
  const raw = fixture();
  const good = {
    residentId: raw.residents[0].id,
    chargeId: null,
    amountMinor: 1000,
  };
  assert.throws(
    () => validateDecision(raw, [], action([{ ...good, amountMinor: 35001 }])),
    /עולה/,
  );
  assert.throws(
    () =>
      validateDecision(
        raw,
        [],
        action([{ ...good, chargeId: raw.residents[1].charges[0].id }]),
      ),
    /שייך/,
  );
  assert.throws(
    () => validateDecision(raw, [], action([good, good])),
    /פעמיים/,
  );
  assert.throws(
    () => validateDecision(raw, [], { ...action([good]), note: " " }),
    /נימוק/,
  );
});
test("unknown or mixed currencies cannot silently enter reported sums or be manually overridden", () => {
  const raw = fixture();
  raw.transactions[0].currency = "USD";
  raw.residents[3].charges[0].currency = "EUR";
  const report = reconcile(raw);
  assert.equal(report.transactions[0].blocked, true);
  assert.equal(report.residents[0].actualMinor, 70000);
  assert.equal(report.residents[3].balanceMinor, null);
  assert.throws(
    () =>
      validateDecision(
        raw,
        [],
        action(
          [
            {
              residentId: raw.residents[0].id,
              chargeId: null,
              amountMinor: 20,
            },
          ],
          raw.transactions[0].id,
        ),
      ),
    /מטבע/,
  );
  raw.metadata.currency = "n/a";
  assert.equal(reconcile(raw).summary.actualMinor, 0);
});
test("distinct coverage and explicit document cutoffs limit comparisons and eligibility", () => {
  const raw = fixture();
  raw.metadata.bankPeriod.start = "2026-05-01";
  raw.metadata.collectionPeriod.cutoff = "2026-05-31";
  const report = reconcile(raw);
  assert.equal(report.metadata.asOf, "2026-05-31");
  assert.ok(
    report.metadata.warnings.some((x) => x.includes("תקופות המסמכים שונות")),
  );
  assert.equal(report.residents[1].differenceMinor, null);
  assert.equal(
    report.transactions.find((t) => t.date === "2026-06-08")?.blocked,
    true,
  );
});
test("null reported totals are treated as missing, never subtracted as an additional payment", () => {
  const raw = fixture();
  raw.residents[1].reportedPaymentsMinor = null;
  raw.residents[1].reportedBalanceMinor = 13000;
  const r = reconcile(raw).residents[1];
  assert.equal(r.differenceMinor, null);
  assert.equal(r.balanceMinor, 35000);
});
test("bad dates, ambiguous resident keys and unsafe integer sums fail closed", () => {
  const raw = fixture();
  raw.transactions[0].date = "2026-02-31";
  assert.equal(reconcile(raw).transactions[0].blocked, true);
  raw.residents[1].unit = raw.residents[0].unit;
  assert.throws(() => reconcile(raw), /דירה/);
  const huge = fixture();
  huge.residents[0].charges[0].amountMinor = Number.MAX_SAFE_INTEGER;
  assert.throws(() => reconcile(huge), /הבטוח/);
});
test("monthly reported payments and balances compare independently without changing receipts", () => {
  const raw = fixture();
  const ref = reconcile(raw);
  assert.equal(ref.residents[1].months[2].differenceMinor, -35000);
  const original = raw.residents[1].reportedMonths[2];
  raw.residents[1].reportedMonths.push(
    { ...original, paymentsMinor: 12000, balanceMinor: 23000 },
    original,
  );
  const r = reconcile(raw).residents[1];
  assert.equal(r.months[2].reportedPaymentsMinor, null);
  assert.equal(r.months[2].reportedBalanceMinor, null);
  assert.equal(r.months[2].differenceMinor, null);
  assert.equal(r.actualMinor, ref.residents[1].actualMinor);
});
test("bank coverage beginning after outstanding charges prevents definitive arrears", () => {
  const raw = fixture();
  raw.metadata.bankPeriod.start = "2026-05-01";
  const r = reconcile(raw).residents[3];
  assert.equal(r.balanceMinor, null);
  assert.equal(r.months[0].status, "unknown");
  assert.equal(r.months[0].remainingMinor, 35000);
});
test("a purported high-confidence proposal pointing at a different bank row cannot auto-match", () => {
  const raw = fixture();
  const t = raw.transactions[0];
  t.proposals[0].evidence = [
    { ...t.evidence[0], locator: "unrelated row 999" },
    ...raw.residents[0].evidence,
  ];
  assert.equal(reconcile(raw).transactions[0].status, "review");
});
test("a refund explicitly belonging to a future charge does not enlarge currently matured debt", () => {
  const raw = fixture();
  const payment = raw.transactions.find((t) => t.id === "demo-tx-8")!;
  payment.kind = "refund";
  payment.amountMinor = -15000;
  payment.proposals = [
    {
      ...payment.proposals[0],
      chargeId: raw.residents[5].charges[3].id,
      amountMinor: 15000,
    },
  ];
  const r = reconcile(raw).residents[5];
  assert.equal(r.balanceMinor, 105000);
  assert.equal(r.refundedMinor, 15000);
});
