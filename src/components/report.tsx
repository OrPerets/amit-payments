"use client";
import { useMemo, useState } from "react";
import {
  ArrowDownToLine,
  ArrowLeftRight,
  CalendarDays,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileClock,
  FileWarning,
  House,
  ListChecks,
  LoaderCircle,
  Plus,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import type {
  ManualDecision,
  Reconciliation,
  ResidentResult,
  TransactionResult,
} from "@/domain/types";
import {
  amount,
  EvidenceList,
  localDate,
  Message,
  Modal,
  type RunInfo,
  UsageLine,
} from "./common";
import {
  actionLabel,
  Pill,
  ResidentView,
  residentLabel,
  TransactionView,
  transactionLabel,
} from "./report-details";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { ReportAmount, ReportSummary } from "./report-summary";
import results from "./report-results.module.css";
type Tab = "rooms" | "bank" | "issues" | "history";
const tabs = [
  ["rooms", "דירות", House],
  ["bank", "תנועות בנק", ArrowLeftRight],
  ["issues", "חריגים ופערים", FileWarning],
  ["history", "החלטות ידניות", FileClock],
] as const;
const issueLabel = {
  report_difference: "פער בדיווח",
  possible_duplicate: "חשד לכפילות",
  missing_data: "מידע חסר",
  manual_review: "בדיקה ידנית",
  period: "תקופות השוואה",
  other: "חריגה אחרת",
};
const perPage = 20;
const reportMonths = new Intl.DateTimeFormat("he-IL", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

function commonPeriod({
  bankPeriod,
  collectionPeriod,
}: Reconciliation["metadata"]) {
  const { start, end } = bankPeriod;
  if (
    !start ||
    !end ||
    start !== collectionPeriod.start ||
    end !== collectionPeriod.end
  )
    return null;
  return reportMonths.formatRange(new Date(start), new Date(end));
}
function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p className="empty">
      <ListChecks />
      {children}
    </p>
  );
}
export function Report({
  report,
  info,
  demo,
  onNew,
  onDecision,
}: {
  report: Reconciliation;
  info: RunInfo;
  demo: boolean;
  onNew: () => void;
  onDecision: (d: ManualDecision) => void;
}) {
  const [tab, setTab] = useState<Tab>("rooms");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<{
    kind: "room" | "bank";
    id: string;
  } | null>(null);
  const [exporting, setExporting] = useState<"pdf" | "excel" | null>(null);
  const [pdfOpen, setPdfOpen] = useState(false);
  const [building, setBuilding] = useState("");
  const [error, setError] = useState("");
  const s = report.summary,
    m = report.metadata;
  const money = (x: number | null) => amount(x, m.currency);
  function switchTab(t: Tab, f = "all") {
    setTab(t);
    setFilter(f);
    setQuery("");
    setPage(0);
  }
  const norm = (value: string) => value.normalize("NFKC").toLowerCase();
  const needle = norm(query.trim());
  const unitById = useMemo(
    () =>
      new Map(report.residents.map((resident) => [resident.id, resident.unit])),
    [report.residents],
  );
  const rooms = useMemo(
    () =>
      report.residents.filter(
        (r) =>
          (filter === "all" || r.status === filter) &&
          (!needle ||
            norm([r.unit, r.owner, r.tenant, ...r.aliases].join(" ")).includes(
              needle,
            )),
      ),
    [report, filter, needle],
  );
  const movements = useMemo(
    () =>
      report.transactions.filter(
        (t) =>
          (filter === "all" ||
            (filter === "pending"
              ? ["review", "partial"].includes(t.status)
              : t.status === filter)) &&
          (!needle ||
            norm(
              [
                t.date,
                t.reference,
                t.description,
                ...t.applied.map((a) => unitById.get(a.residentId)),
              ].join(" "),
            ).includes(needle)),
      ),
    [report, filter, needle, unitById],
  );
  const issues = report.discrepancies;
  const history = useMemo(
    () => report.decisions.slice().reverse(),
    [report.decisions],
  );
  const count =
    tab === "rooms"
      ? rooms.length
      : tab === "bank"
        ? movements.length
        : tab === "issues"
          ? issues.length
          : history.length;
  const lastPage = Math.max(0, Math.ceil(count / perPage) - 1);
  const currentPage = Math.min(page, lastPage);
  const offset = currentPage * perPage;
  const range = <T,>(arr: T[]) => arr.slice(offset, offset + perPage);
  const room =
    selected?.kind === "room"
      ? report.residents.find((r) => r.id === selected.id)
      : undefined;
  const tx =
    selected?.kind === "bank"
      ? report.transactions.find((t) => t.id === selected.id)
      : undefined;
  async function exportData(format: "excel" | "pdf") {
    if (exporting) return;
    setError("");
    setExporting(format);
    try {
      if (format === "pdf") {
        const { downloadCollectionPdf } =
          await import("@/lib/export-collection-pdf");
        await downloadCollectionPdf(report, building.trim());
        return;
      }
      const { downloadWorkbook } = await import("@/lib/export-excel");
      await downloadWorkbook(report, info.usage, info.elapsedMs);
    } catch {
      setError("הפקת הדוח נכשלה. אפשר לנסות להוריד אותו שוב.");
    } finally {
      setExporting(null);
    }
  }
  return (
    <main id="main" className="report-main">
      <div className="report-heading">
        <div>
          <div className="report-title">
            <h1>סיכום הגבייה</h1>
            {demo && (
              <span className="report-sample" title="כל הנתונים בדויים">
                דוח לדוגמה
              </span>
            )}
          </div>
          <p>
            <CalendarDays size={16} />
            {m.asOf ? "נכון ל־" + localDate(m.asOf) : "תאריך חתך לא ידוע"}
            <span className="tiny-dot" /> {s.residentCount} דירות{" "}
            <span className="tiny-dot" /> {s.transactionCount} תנועות בנק
          </p>
        </div>
        <div className="report-actions">
          <Button variant="outline" onClick={onNew}>
            <Plus />
            {demo ? "סיום ההדגמה" : "התאמה חדשה"}
          </Button>
          <Button
            variant="outline"
            onClick={() => setPdfOpen(true)}
            aria-label="הורדת PDF"
            disabled={!!exporting}
          >
            {exporting === "pdf" ? (
              <LoaderCircle className="spin" />
            ) : (
              <ArrowDownToLine />
            )}{" "}
            <span className="download-label">הורדת</span> PDF
          </Button>
          <Button
            onClick={() => exportData("excel")}
            disabled={!!exporting}
            aria-label="הורדת Excel"
          >
            {exporting === "excel" ? (
              <LoaderCircle className="spin" />
            ) : (
              <ArrowDownToLine />
            )}
            <span className="download-label">הורדת</span> Excel
          </Button>
        </div>
      </div>
      {pdfOpen && (
        <Modal title="הפקת דוח גבייה" onClose={() => setPdfOpen(false)}>
          <form
            className="decision-form"
            onSubmit={(event) => {
              event.preventDefault();
              setPdfOpen(false);
              void exportData("pdf");
            }}
          >
            <label htmlFor="pdf-building">שם הבניין או כתובת (רשות)</label>
            <Input
              id="pdf-building"
              maxLength={120}
              value={building}
              onChange={(e) => setBuilding(e.target.value)}
            />
            <Button type="submit">הורדת דוח הגבייה</Button>
          </form>
        </Modal>
      )}
      {error && <Message>{error}</Message>}
      <ReportSummary
        report={report}
        onReview={() => switchTab("bank", "pending")}
      />
      <details className="coverage" open={m.warnings.length > 0}>
        <summary>
          <CalendarDays />
          {m.warnings.length
            ? "תקופות המסמכים ומגבלות ההשוואה"
            : "תקופות המסמכים ונתוני העיבוד"}
          <span className="coverage-period">{commonPeriod(m)}</span>
          <ChevronDown className="coverage-toggle" />
        </summary>
        <div className="coverage-inner">
          <div>
            <strong>תדפיס הבנק</strong>{" "}
            <bdi>
              {localDate(m.bankPeriod.start)} – {localDate(m.bankPeriod.end)}
            </bdi>
            <small className="cell-sub">
              תאריך חתך במסמך · {localDate(m.bankPeriod.cutoff)}
            </small>
          </div>
          <div>
            <strong>דוח הגבייה</strong>{" "}
            <bdi>
              {localDate(m.collectionPeriod.start)} –{" "}
              {localDate(m.collectionPeriod.end)}
            </bdi>
            <small className="cell-sub">
              תאריך חתך במסמך · {localDate(m.collectionPeriod.cutoff)}
            </small>
          </div>
        </div>
        {m.warnings.length > 0 && (
          <ul>
            {m.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        )}
        {!demo && <UsageLine {...info} />}
      </details>
      <section className={results.panel}>
        <div className={results.toolbar}>
          <nav className={results.tabs} aria-label="תצוגת תוצאות">
            {tabs.map(([id, label, Icon]) => (
              <button
                key={id}
                aria-current={tab === id ? "page" : undefined}
                onClick={() => switchTab(id)}
              >
                <Icon aria-hidden="true" />
                {label}
                {id === "rooms" && tab === id && (
                  <span className={results.badge} aria-hidden="true">
                    {s.residentCount}
                  </span>
                )}
              </button>
            ))}
          </nav>
          {(tab === "rooms" || tab === "bank") && (
            <div className={results.filters}>
              <div className={results.search}>
                <Search aria-hidden="true" />
                <Input
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setPage(0);
                  }}
                  placeholder={
                    tab === "rooms"
                      ? "חיפוש דירה או דייר"
                      : "חיפוש תיאור, תאריך או אסמכתה"
                  }
                  aria-label={
                    tab === "rooms" ? "חיפוש דירה או דייר" : "חיפוש תנועה"
                  }
                />
              </div>
              <div className={results.filter}>
                <SlidersHorizontal aria-hidden="true" />
                <select
                  aria-label="סינון לפי מצב"
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value);
                    setPage(0);
                  }}
                >
                  <option value="all">כל המצבים</option>
                  {tab === "rooms" ? (
                    Object.entries(residentLabel).map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))
                  ) : (
                    <>
                      <option value="pending">כל התנועות לבדיקה</option>
                      {Object.entries(transactionLabel).map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </>
                  )}
                </select>
              </div>
            </div>
          )}
        </div>
        {tab === "rooms" &&
          (count ? (
            <div
              className="table-scroll"
              tabIndex={0}
              aria-label="סטטוס תשלומים לפי דירה"
            >
              <table className={results.rooms}>
                <thead>
                  <tr>
                    <th scope="col">
                      <span className={results.desktopOnly}>דירה</span>
                      <span className={results.mobileOnly}>דירה ודייר</span>
                    </th>
                    {[
                      "בעלים / דייר",
                      "סך חיובים",
                      "שולם בפועל",
                      "יתרה לתשלום",
                      "מצב",
                      "",
                    ].map((h, i) => (
                      <th scope="col" key={i}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {range(rooms).map((r: ResidentResult) => (
                    <tr key={r.id}>
                      <td>
                        <div className={results.identity}>
                          <bdi className={results.unit}>{r.unit}</bdi>
                          <span className={results.mobileOnly}>
                            {r.owner || r.tenant || "שם לא ידוע"}
                          </span>
                        </div>
                      </td>
                      <td>
                        {r.owner || r.tenant || "לא ידוע"}
                        {r.owner && r.tenant && (
                          <small className="cell-sub">{r.tenant}</small>
                        )}
                      </td>
                      <td>
                        <ReportAmount
                          value={r.chargedMinor}
                          currency={m.currency}
                        />
                      </td>
                      <td>
                        <ReportAmount
                          value={r.actualMinor}
                          currency={m.currency}
                        />
                      </td>
                      <td>
                        <ReportAmount
                          value={r.balanceMinor}
                          currency={m.currency}
                        />
                      </td>
                      <td>
                        <Pill value={r.status}>{residentLabel[r.status]}</Pill>
                      </td>
                      <td>
                        <button
                          className={results.detail}
                          aria-label={"פירוט דירה " + r.unit}
                          onClick={() =>
                            setSelected({ kind: "room", id: r.id })
                          }
                        >
                          <span>פירוט</span> <ChevronLeft aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty>לא נמצאו דירות התואמות לבחירה.</Empty>
          ))}
        {tab === "bank" &&
          (count ? (
            <div className="table-scroll" tabIndex={0} aria-label="תנועות בנק">
              <table className={results.bank}>
                <thead>
                  <tr>
                    {["תאריך", "תיאור", "סכום", "דירות ששויכו", "מצב", ""].map(
                      (h, i) => (
                        <th scope="col" key={i}>
                          {h}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {range(movements).map((t: TransactionResult) => (
                    <tr key={t.id}>
                      <td>
                        <bdi>{localDate(t.date)}</bdi>
                      </td>
                      <td className={results.description}>
                        {t.description || "ללא תיאור"}
                        <small className={results.mobileOnly}>
                          <bdi>{localDate(t.date)}</bdi>
                        </small>
                        {t.reference && (
                          <small className={results.desktopOnly}>
                            אסמכתה <bdi>{t.reference}</bdi>
                          </small>
                        )}
                      </td>
                      <td>
                        <ReportAmount
                          value={t.amountMinor}
                          currency={t.currency}
                        />
                      </td>
                      <td>
                        {Array.from(
                          new Set(
                            t.applied.map((a) => unitById.get(a.residentId)),
                          ),
                        ).join(", ") || "—"}
                      </td>
                      <td>
                        <Pill value={t.status}>
                          {transactionLabel[t.status]}
                        </Pill>
                      </td>
                      <td>
                        <button
                          className={results.detail}
                          onClick={() =>
                            setSelected({ kind: "bank", id: t.id })
                          }
                          aria-label={"בדיקת תנועה " + (t.reference ?? t.id)}
                        >
                          <span>בדיקה</span> <ChevronLeft aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty>לא נמצאו תנועות התואמות לבחירה.</Empty>
          ))}
        {tab === "issues" &&
          (count ? (
            <div className="timeline-list">
              {range(issues).map((i, idx) => (
                <div key={idx} className="timeline-row">
                  <span className="timeline-icon">
                    <FileWarning />
                  </span>
                  <div>
                    <strong>{issueLabel[i.type]}</strong>
                    <p>{i.description}</p>
                    {i.evidence.length > 0 && (
                      <details>
                        <summary>ראיות ממסמכי המקור</summary>
                        <EvidenceList items={i.evidence} />
                      </details>
                    )}
                    <div className="row-actions">
                      {i.residentId &&
                        report.residents.some((r) => r.id === i.residentId) && (
                          <button
                            onClick={() =>
                              setSelected({ kind: "room", id: i.residentId! })
                            }
                          >
                            פירוט הדירה <ExternalLink size={13} />
                          </button>
                        )}
                      {i.transactionId &&
                        report.transactions.some(
                          (t) => t.id === i.transactionId,
                        ) && (
                          <button
                            onClick={() =>
                              setSelected({
                                kind: "bank",
                                id: i.transactionId!,
                              })
                            }
                          >
                            פתיחת התנועה <ExternalLink size={13} />
                          </button>
                        )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <Empty>לא זוהו חריגים ופערים.</Empty>
          ))}
        {tab === "history" &&
          (count ? (
            <div className="timeline-list">
              {range(history).map((d, i) => (
                <div key={i} className="timeline-row">
                  <span className="timeline-icon">
                    <CheckCheck />
                  </span>
                  <div>
                    <strong>{actionLabel[d.action]}</strong>
                    <small className="cell-sub">
                      <bdi>{new Date(d.at).toLocaleString("he-IL")}</bdi>
                    </small>
                    <p>{d.note}</p>
                    <p>
                      {d.allocations
                        .map(
                          (a) =>
                            "דירה " +
                            (report.residents.find((r) => r.id === a.residentId)
                              ?.unit ?? a.residentId) +
                            " · " +
                            money(a.amountMinor),
                        )
                        .join(" / ")}
                    </p>
                    <div className="row-actions">
                      <button
                        onClick={() =>
                          setSelected({ kind: "bank", id: d.transactionId })
                        }
                      >
                        פתיחת התנועה <ChevronLeft size={14} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <Empty>טרם נרשמו החלטות ידניות בדוח זה.</Empty>
          ))}
        <div className={results.pagination}>
          <span>
            {count
              ? offset +
                1 +
                "–" +
                Math.min(offset + perPage, count) +
                " מתוך " +
                count
              : "0 רשומות"}
          </span>
          {lastPage > 0 && (
            <div>
              <Button
                variant="outline"
                size="sm"
                disabled={!currentPage}
                onClick={() => setPage(currentPage - 1)}
              >
                <ChevronRight />
                הקודם
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={currentPage === lastPage}
                onClick={() => setPage(currentPage + 1)}
              >
                הבא
                <ChevronLeft />
              </Button>
            </div>
          )}
        </div>
      </section>
      {room && (
        <ResidentView
          resident={room}
          report={report}
          onClose={() => setSelected(null)}
          onTransaction={(id) => setSelected({ kind: "bank", id })}
        />
      )}
      {tx && (
        <TransactionView
          key={tx.id}
          transaction={tx}
          report={report}
          onClose={() => setSelected(null)}
          save={onDecision}
        />
      )}
    </main>
  );
}
