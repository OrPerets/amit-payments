import type {
  AgentAnalysis,
  Confidence,
  Evidence,
  Proposal,
  SourceResident,
  SourceTransaction,
} from "./schema";

// Authored for this demo. Every name, unit, amount, source line and reference is fictional.
const months = ["2026-04", "2026-05", "2026-06"];
const dateRange = {
  start: "2026-04-01",
  end: "2026-06-30",
  cutoff: "2026-06-30",
};
function evidence(
  source: Evidence["source"],
  row: string,
  excerpt: string,
): Evidence {
  return { source, locator: "דוגמה · " + row, excerpt };
}
function resident(
  unit: string,
  owner: string,
  tenant: string | null,
  fee: number,
  reported: number,
  future = false,
): SourceResident {
  const id = "demo-unit-" + unit;
  const source = [
    evidence(
      "collection",
      "גיליון דירות, שורה " + unit,
      "דירה " + unit + " · " + owner + " · ועד חודשי " + fee + " ₪",
    ),
  ];
  const charges = (future ? [...months, "2026-07"] : months).map(
    (month, i) => ({
      id: id + "-" + month,
      month,
      dueDate: month + "-10",
      amountMinor: fee * 100,
      currency: "ILS",
      description: "דמי ועד חודשיים",
      evidence: [
        evidence(
          "collection",
          "דירה " + unit + ", עמודת חודש " + (i + 1),
          "דמי ועד בגין " + month + " בסך " + fee + " ₪, לפירעון ב־10 בחודש",
        ),
      ],
    }),
  );
  const reportedMonths = charges.map((charge, i) => {
    const paymentsMinor = Math.max(0, Math.min(fee, reported - i * fee)) * 100;
    return {
      month: charge.month,
      paymentsMinor,
      balanceMinor: charge.amountMinor - paymentsMinor,
      locator: "דוגמה · דירה " + unit + " · שורות שולם ויתרה · " + charge.month,
    };
  });
  return {
    id,
    unit,
    owner,
    tenant,
    aliases: [],
    charges,
    reportedMonths,
    reportedPaymentsMinor: reported * 100,
    reportedBalanceMinor: (fee * charges.length - reported) * 100,
    evidence: source,
  };
}
const residents = [
  resident("1", "נועה שקד", null, 350, 1050),
  resident("2", "אורי פלג", "סיון גפן", 350, 1050),
  resident("3", "דנה צור", null, 400, 1200),
  resident("4", "רועי שלו", null, 350, 350),
  resident("5", "שירה ברק", null, 300, 900),
  resident("6", "אלון ארז", null, 350, 1050, true),
];
function bank(
  id: number,
  date: string,
  amount: number,
  description: string,
  kind: SourceTransaction["kind"] = "payment",
): SourceTransaction {
  return {
    id: "demo-tx-" + id,
    date,
    amountMinor: amount * 100,
    currency: "ILS",
    description,
    reference: "DEMO-" + String(id).padStart(3, "0"),
    kind,
    proposals: [],
    candidateResidentIds: [],
    unmatchedReason: null,
    evidence: [
      evidence(
        "bank",
        "גיליון בנק, שורה " + id,
        date + " · " + description + " · " + amount + " ₪",
      ),
    ],
  };
}
function allocation(
  t: SourceTransaction,
  r: SourceResident,
  monthIndex: number | null,
  amount: number,
  confidence: Confidence = "High",
): Proposal {
  return {
    residentId: r.id,
    chargeId: monthIndex === null ? null : r.charges[monthIndex].id,
    amountMinor: amount * 100,
    confidence,
    reason: "מספר הדירה ושם המשלם בתיאור תואמים לרשומה בדוח הגבייה.",
    signals: ["unit", "name", "description"],
    evidence: [...t.evidence, ...r.evidence],
  };
}
function assigned(
  id: number,
  date: string,
  r: SourceResident,
  splits: [number | null, number][],
  refund = false,
) {
  const amount = splits.reduce((sum, [, x]) => sum + x, 0);
  const description =
    (refund ? "החזר ועד" : "העברת ועד") +
    " · " +
    (r.tenant || r.owner) +
    " · דירה " +
    r.unit +
    " · " +
    splits
      .map(([idx]) => (idx === null ? "יתרת זכות" : r.charges[idx].month))
      .join(", ");
  const t = bank(
    id,
    date,
    refund ? -amount : amount,
    description,
    refund ? "refund" : "payment",
  );
  t.proposals = splits.map(([month, value]) => allocation(t, r, month, value));
  return t;
}
const ambiguous = bank(10, "2026-06-09", 350, "העברה · ר׳ · ועד");
ambiguous.candidateResidentIds = [residents[3].id, residents[5].id];
ambiguous.unmatchedReason =
  "שם המשלם מקוצר ומספר הדירה חסר. סכום זה משותף למספר דירות.";
ambiguous.proposals = [
  {
    ...allocation(ambiguous, residents[3], null, 350, "Low"),
    signals: ["amount"],
    reason: "הסכום מתאים לחיוב, אך אין ראיה מזהה נוספת.",
  },
];
const unidentified = bank(
  11,
  "2026-06-16",
  500,
  "הפקדה במזומן ללא פרטי מפקיד",
  "unknown",
);
unidentified.unmatchedReason = "אין פרטי משלם או מספר דירה בתיאור ההפקדה.";

export const demoAnalysis: AgentAnalysis = {
  metadata: {
    bankPeriod: { ...dateRange },
    collectionPeriod: { ...dateRange },
    asOf: "2026-06-30",
    currency: "ILS",
    warnings: [],
  },
  residents,
  transactions: [
    ...months.map((month, i) =>
      assigned(i + 1, month + "-08", residents[0], [[i, 350]]),
    ),
    assigned(4, "2026-05-13", residents[1], [
      [0, 350],
      [1, 350],
    ]),
    assigned(5, "2026-04-07", residents[2], [
      [0, 400],
      [1, 400],
      [2, 400],
      [null, 100],
    ]),
    assigned(6, "2026-04-05", residents[4], [
      [0, 300],
      [1, 300],
      [2, 300],
    ]),
    assigned(7, "2026-06-26", residents[4], [[2, 150]], true),
    assigned(8, "2026-04-12", residents[5], [
      [0, 350],
      [1, 350],
      [2, 350],
    ]),
    bank(9, "2026-06-05", -215, "תשלום לספק ניקיון", "expense"),
    ambiguous,
    unidentified,
  ],
  discrepancies: [],
};
