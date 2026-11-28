"use client";
import { useState, type FormEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import type {
  ManualDecision,
  MonthRow,
  Reconciliation,
  ResidentResult,
  TransactionResult,
} from "@/domain/types";
import {
  amount,
  confidenceLabel,
  EvidenceList,
  fractionDigits,
  localDate,
  localMonth,
  Message,
  Modal,
} from "./common";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export const residentLabel: Record<ResidentResult["status"], string> = {
  paid: "שולם",
  partial: "שולם חלקית",
  unpaid: "טרם שולם",
  credit: "יתרת זכות",
  future: "חיוב עתידי",
  review: "לבדיקה",
};
export const monthLabel: Record<MonthRow["status"], string> = {
  paid: "שולם",
  partial: "שולם חלקית",
  unpaid: "טרם שולם",
  future: "חיוב עתידי",
  unknown: "לבדיקה",
  credit: "יתרת זכות",
};
export const transactionLabel: Record<TransactionResult["status"], string> = {
  matched: "שויך",
  partial: "שיוך חלקי",
  review: "לבדיקה",
  excluded: "הוחרג ידנית",
  ignored: "מחוץ לגבייה",
};
const kindLabel: Record<TransactionResult["kind"], string> = {
  payment: "תשלום",
  refund: "החזר",
  expense: "הוצאה",
  other_income: "הכנסה אחרת",
  unknown: "לא ידוע",
};
export const actionLabel: Record<ManualDecision["action"], string> = {
  assign: "שיוך ידני",
  exclude: "החרגת תנועה",
  reset: "שחזור הצעת המערכת",
};
export function Pill({
  value,
  children,
}: {
  value: string;
  children: React.ReactNode;
}) {
  return (
    <span className={"pill pill-" + value}>
      <i />
      {children}
    </span>
  );
}
export function DetailGrid({
  entries,
}: {
  entries: [string, React.ReactNode][];
}) {
  return (
    <dl className="detail-grid">
      {entries.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
export function ResidentView({
  resident: r,
  report,
  onClose,
  onTransaction,
}: {
  resident: ResidentResult;
  report: Reconciliation;
  onClose: () => void;
  onTransaction: (id: string) => void;
}) {
  const money = (x: number | null) => amount(x, report.metadata.currency);
  return (
    <Modal title={"דירה " + r.unit} onClose={onClose} wide>
      <div className="detail-intro">
        <div>
          <p>
            {[r.owner && "בעלים: " + r.owner, r.tenant && "דייר/ת: " + r.tenant]
              .filter(Boolean)
              .join(" · ") || "שם הדייר אינו ידוע"}
          </p>
          {r.aliases.length > 0 && (
            <small>שמות נוספים במסמכים · {r.aliases.join(", ")}</small>
          )}
        </div>
        <Pill value={r.status}>{residentLabel[r.status]}</Pill>
      </div>
      <DetailGrid
        entries={[
          ["סך החיובים", money(r.chargedMinor)],
          ["חיובים שמועד תשלומם הגיע", money(r.dueMinor)],
          ["חיובים עתידיים", money(r.futureMinor)],
          ["התקבל בבנק", money(r.receivedMinor)],
          ["הוחזר", money(r.refundedMinor)],
          ["תשלום בפועל נטו", money(r.actualMinor)],
          ["יתרה לתשלום", money(r.balanceMinor)],
          ["תשלום עודף", money(r.creditMinor)],
          ["תשלומים בדוח הגבייה", money(r.reportedPaymentsMinor)],
          ["יתרה מדווחת במקור", money(r.reportedBalanceMinor)],
          ["פער בין הבנק לתשלומים המדווחים", money(r.differenceMinor)],
          [
            "ודאות השיוך",
            r.confidence ? confidenceLabel[r.confidence] : "לא ידועה",
          ],
        ]}
      />
      {r.unknownDueMinor !== 0 && (
        <Message kind="info">
          חיובים ללא מועד פירעון ידוע: {money(r.unknownDueMinor)}
        </Message>
      )}
      {r.unallocatedMonthMinor !== 0 && (
        <Message kind="info">
          תשלומים בסך {money(r.unallocatedMonthMinor)} שויכו לדירה ללא זיהוי
          חודש. יש להביא זאת בחשבון בקריאת הפירוט החודשי.
        </Message>
      )}
      <h3 className="detail-title">פירוט חודשי</h3>
      {r.months.length ? (
        <div className="table-scroll">
          <table aria-label="פירוט חודשי">
            <thead>
              <tr>
                {[
                  "חודש",
                  "חיוב",
                  "שולם בבנק",
                  "שולם בדוח",
                  "פער בתשלומים",
                  "יתרה לחודש",
                  "יתרה בדוח",
                  "מצב",
                ].map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {r.months.map((m) => (
                <tr key={m.month ?? "?"}>
                  <td>
                    {localMonth(m.month)}
                    {r.reportedMonths
                      .filter((record) => record.month === m.month)
                      .map((record, idx) => (
                        <small className="cell-sub" key={idx}>
                          {record.locator}
                        </small>
                      ))}
                  </td>
                  <td>{money(m.chargedMinor)}</td>
                  <td>{money(m.actualMinor)}</td>
                  <td>{money(m.reportedPaymentsMinor)}</td>
                  <td>{money(m.differenceMinor)}</td>
                  <td>{money(m.remainingMinor)}</td>
                  <td>{money(m.reportedBalanceMinor)}</td>
                  <td>
                    <Pill value={m.status}>{monthLabel[m.status]}</Pill>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">לא זוהו חיובים חודשיים לדירה.</p>
      )}
      <h3 className="detail-title">תנועות ששויכו לדירה</h3>
      {r.allocations.length ? (
        r.allocations.map((a, i) => {
          const t = report.transactions.find((t) => t.id === a.transactionId);
          return (
            <details className="disclosure" key={i}>
              <summary>
                <strong>{money(a.signedMinor)}</strong> ·{" "}
                {t?.description || a.transactionId} ·{" "}
                {a.method === "manual"
                  ? "אישור ידני"
                  : "ודאות " + confidenceLabel[a.confidence]}
              </summary>
              <p>{a.reason}</p>
              <EvidenceList items={a.evidence} />
              <Button
                variant="outline"
                size="sm"
                onClick={() => onTransaction(a.transactionId)}
              >
                פרטי התנועה
              </Button>
            </details>
          );
        })
      ) : (
        <p className="muted">טרם שויכו תנועות בנק לדירה.</p>
      )}
      <details className="disclosure">
        <summary>חיובים והפניות לדוח הגבייה ({r.charges.length})</summary>
        {r.charges.map((c, i) => (
          <div className="source-item" key={i}>
            <strong>
              {c.description || "חיוב"} · {amount(c.amountMinor, c.currency)}
            </strong>
            <p>
              {localMonth(c.month)} · מועד תשלום {localDate(c.dueDate)}
            </p>
            <EvidenceList items={c.evidence} />
          </div>
        ))}
        <EvidenceList items={r.evidence} />
      </details>
    </Modal>
  );
}
interface AllocationDraft {
  residentId: string;
  chargeId: string;
  text: string;
}
export function TransactionView({
  transaction: t,
  report,
  onClose,
  save,
}: {
  transaction: TransactionResult;
  report: Reconciliation;
  onClose: () => void;
  save: (d: ManualDecision) => void;
}) {
  const currency = t.currency;
  const digits = fractionDigits(currency);
  const factor = 10 ** digits;
  const last = report.decisions.filter((d) => d.transactionId === t.id).at(-1);
  const [action, setAction] = useState<ManualDecision["action"]>("assign");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [alloc, setAlloc] = useState<AllocationDraft[]>(() => {
    const suggested = t.applied.length ? t.applied : t.proposals;
    return suggested.length
      ? suggested.map((a) => ({
          residentId: a.residentId,
          chargeId: a.chargeId ?? "",
          text: String(a.amountMinor / factor),
        }))
      : [
          {
            residentId:
              t.candidateResidentIds.length === 1
                ? t.candidateResidentIds[0]
                : "",
            chargeId: "",
            text: String(Math.abs(t.amountMinor) / factor),
          },
        ];
  });
  function patch(i: number, partial: Partial<AllocationDraft>) {
    setAlloc((rows) =>
      rows.map((r, j) => (j === i ? { ...r, ...partial } : r)),
    );
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const places = new RegExp(
        digits ? "^\\d+(?:[.]\\d{1," + digits + "})?$" : "^\\d+$",
      );
      const allocations =
        action === "assign"
          ? alloc.map((a) => {
              const normalized = a.text.trim().replace(",", ".");
              if (!places.test(normalized))
                throw new Error("יש להזין סכום חיובי ברמת הדיוק של המטבע.");
              return {
                residentId: a.residentId,
                chargeId: a.chargeId || null,
                amountMinor: Math.round(Number(normalized) * factor),
              };
            })
          : [];
      save({
        transactionId: t.id,
        action,
        allocations,
        note: note.trim(),
        at: new Date().toISOString(),
      });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "עדכון השיוך נכשל.");
    }
  }
  const units = (ids: string[]) =>
    ids
      .map((id) => report.residents.find((r) => r.id === id)?.unit ?? id)
      .join(", ");
  return (
    <Modal title="בדיקת תנועת בנק" onClose={onClose} wide>
      <div className="detail-intro">
        <div>
          <h3>{t.description || "ללא תיאור"}</h3>
          <p>
            {localDate(t.date)} · {kindLabel[t.kind]}
          </p>
        </div>
        <Pill value={t.status}>{transactionLabel[t.status]}</Pill>
      </div>
      <DetailGrid
        entries={[
          ["סכום התנועה", amount(t.amountMinor, currency)],
          ["יתרה ללא שיוך", amount(t.remainingMinor, currency)],
          ["אסמכתה", t.reference ?? "לא ידועה"],
        ]}
      />
      {t.reviewReason && <Message kind="info">{t.reviewReason}</Message>}
      {t.candidateResidentIds.length > 0 && (
        <p>דירות מועמדות · {units(t.candidateResidentIds)}</p>
      )}
      <details className="disclosure" open>
        <summary>הפניה לתנועת הבנק</summary>
        <EvidenceList items={t.evidence} />
      </details>
      {t.proposals.length > 0 && (
        <details className="disclosure">
          <summary>הצעות והסברים מהניתוח ({t.proposals.length})</summary>
          {t.proposals.map((p, i) => (
            <div className="source-item" key={i}>
              <strong>
                דירה {units([p.residentId])} · {amount(p.amountMinor, currency)}{" "}
                · ודאות {confidenceLabel[p.confidence]}
              </strong>
              <p>{p.reason}</p>
              <EvidenceList items={p.evidence} />
            </div>
          ))}
        </details>
      )}
      {t.applied.length > 0 && (
        <div className="source-item">
          <h3>שיוך נוכחי</h3>
          {t.applied.map((a, i) => (
            <p key={i}>
              דירה {units([a.residentId])} · {amount(a.signedMinor, currency)} ·{" "}
              {a.method === "manual" ? "ידני" : "אוטומטי"}
            </p>
          ))}
        </div>
      )}
      {t.blocked ? (
        <Message kind="info">
          לא ניתן להקצות תנועה זו עד לתיקון נתוני המקור.
        </Message>
      ) : (
        <form className="decision-form" onSubmit={submit}>
          <h3>החלטה ידנית</h3>
          <label className="field-label">
            פעולה
            <select
              aria-label="פעולה"
              value={action}
              onChange={(e) => {
                setAction(e.target.value as ManualDecision["action"]);
                setError("");
              }}
            >
              <option value="assign">שיוך תשלום או תיקון שיוך</option>
              <option value="exclude">החרגת תנועה מגביית הדיירים</option>
              {last && <option value="reset">שחזור הצעת המערכת</option>}
            </select>
          </label>
          {action === "assign" && (
            <div className="allocation-lines">
              {alloc.map((a, i) => (
                <div className="allocation-line" key={i}>
                  <label className="field-label">
                    דירה
                    <select
                      required
                      value={a.residentId}
                      onChange={(e) =>
                        patch(i, { residentId: e.target.value, chargeId: "" })
                      }
                    >
                      <option value="">בחירת דירה</option>
                      {report.residents.map((r) => (
                        <option key={r.id} value={r.id}>
                          דירה {r.unit}
                          {r.owner ? " · " + r.owner : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field-label">
                    חיוב
                    <select
                      value={a.chargeId}
                      onChange={(e) => patch(i, { chargeId: e.target.value })}
                    >
                      <option value="">ללא שיוך לחיוב מסוים</option>
                      {(
                        report.residents.find((r) => r.id === a.residentId)
                          ?.charges ?? []
                      ).map((c) => (
                        <option key={c.id} value={c.id}>
                          {localMonth(c.month)} · {c.description} ·{" "}
                          {amount(c.amountMinor, c.currency)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field-label">
                    סכום ({currency ?? "יחידות משנה"})
                    <Input
                      required
                      dir="ltr"
                      inputMode="decimal"
                      value={a.text}
                      onChange={(e) => patch(i, { text: e.target.value })}
                    />
                  </label>
                  {alloc.length > 1 && (
                    <button
                      type="button"
                      className="plain-icon"
                      aria-label={"הסרת הקצאה " + (i + 1)}
                      onClick={() =>
                        setAlloc((rows) => rows.filter((_, j) => j !== i))
                      }
                    >
                      <Trash2 size={17} />
                    </button>
                  )}
                </div>
              ))}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  setAlloc((rows) => [
                    ...rows,
                    { residentId: "", chargeId: "", text: "" },
                  ])
                }
              >
                <Plus />
                פיצול להקצאה נוספת
              </Button>
            </div>
          )}
          <label className="field-label">
            נימוק להחלטה
            <textarea
              required
              maxLength={1000}
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="על סמך אילו פרטים התקבלה ההחלטה?"
            />
          </label>
          {error && <Message>{error}</Message>}
          <Button type="submit">שמירת החלטה ועדכון הדוח</Button>
        </form>
      )}
    </Modal>
  );
}
