import type { CSSProperties } from "react";
import {
  ArrowLeft,
  ClipboardList,
  Landmark,
  ListFilter,
  Wallet,
} from "lucide-react";
import type { Reconciliation } from "@/domain/types";
import { amount } from "./common";
import styles from "./report-summary.module.css";

export function ReportAmount({
  value,
  currency,
  headline = false,
}: {
  value: number | null;
  currency: string | null;
  headline?: boolean;
}) {
  const formatted = amount(value, currency);
  // Separate the unit for typography after the shared formatter handles currency precision.
  const visible = formatted.replace(/[\u200e\u200f]/g, "");
  const parts = /^([-+\d.,]+)\s+(.+)$/.exec(visible);
  const number = parts?.[1] ?? visible;
  const unit = parts?.[2];
  const length = number.length + (unit?.length ?? 0) * 0.5;
  const sizing = headline
    ? ({ "--fit": `${155 / length}cqi` } as CSSProperties)
    : undefined;
  return (
    <bdi
      className={headline ? styles.total : styles.amount}
      dir={parts ? "ltr" : "auto"}
      style={sizing}
    >
      {number}
      {unit && (
        <>
          {" "}
          <span className={styles.unit} dir="auto">
            {unit}
          </span>
        </>
      )}
    </bdi>
  );
}

function DebtChart({ report }: { report: Reconciliation }) {
  const known = report.residents.flatMap(({ id, unit, balanceMinor }) =>
    balanceMinor === null
      ? []
      : [
          {
            id,
            unit,
            label: unit.replace(/^דירה\s+(?=\S)/, ""),
            balance: balanceMinor,
          },
        ],
  );
  if (!known.length) return null;
  // Reserve more space for long source identifiers. If a subset is shown,
  // prioritize the apartments that contribute most to the outstanding debt.
  const largest = [...known].sort((a, b) => b.balance - a.balance).slice(0, 6);
  const longestLabel = Math.max(...largest.map(({ label }) => label.length));
  const limit = longestLabel <= 2 ? 6 : longestLabel <= 4 ? 3 : 2;
  const ranked = known.length > limit;
  const shown = ranked ? largest.slice(0, limit) : known;
  const highest = Math.max(...shown.map(({ balance }) => balance));
  const caption = ranked
    ? `חוב לפי דירה · ${shown.length} היתרות הגבוהות`
    : shown.length === report.residents.length
      ? "חוב לפי דירה"
      : `חוב לפי דירה · ${shown.length} מתוך ${report.residents.length}`;
  const columns = shown.map(({ id, unit, label, balance }) => ({
    id,
    label,
    height: highest > 0 ? (balance / highest) * 100 : 0,
    description: `${unit.startsWith("דירה ") ? unit : "דירה " + unit} · ${amount(balance, report.metadata.currency)}`,
  }));
  return (
    <figure
      className={styles.chart}
      role="img"
      aria-label={`${caption}. ${columns.map(({ description }) => description).join(". ")}`}
    >
      <figcaption>{caption}</figcaption>
      <div className={styles.bars} aria-hidden="true">
        {columns.map(({ id, label, height, description }) => (
          <div key={id} className={styles.column} title={description}>
            <div className={styles.track}>
              <i style={{ height: `${height}%` }} />
            </div>
            <bdi className={styles.chartLabel}>{label}</bdi>
          </div>
        ))}
      </div>
    </figure>
  );
}

export function ReportSummary({
  report,
  onReview,
}: {
  report: Reconciliation;
  onReview: () => void;
}) {
  const {
    summary,
    metadata: { currency },
  } = report;
  return (
    <section className={styles.grid} aria-label="סיכומי התאמה">
      <div className={styles.focus}>
        <div className={styles.focusCopy}>
          <div className={styles.label}>
            <Wallet aria-hidden="true" />
            יתרת חוב ידועה
          </div>
          <ReportAmount
            headline
            value={summary.balanceMinor}
            currency={currency}
          />
          <small className={styles.note}>
            יתרות זכות <bdi>{amount(summary.creditMinor, currency)}</bdi>
          </small>
        </div>
        <DebtChart report={report} />
      </div>
      <div className={styles.pair}>
        <div className={styles.metric}>
          <div className={styles.label}>
            <ClipboardList aria-hidden="true" />
            חיובים שהגיע מועד תשלומם
          </div>
          <ReportAmount headline value={summary.dueMinor} currency={currency} />
          <small className={styles.note}>
            חיובים עתידיים <bdi>{amount(summary.futureMinor, currency)}</bdi>
          </small>
        </div>
        <div className={styles.metric}>
          <div className={styles.label}>
            <Landmark aria-hidden="true" />
            תשלומים בפועל בבנק
          </div>
          <ReportAmount
            headline
            value={summary.actualMinor}
            currency={currency}
          />
          <small className={styles.note}>
            לאחר החזרים של <bdi>{amount(summary.refundedMinor, currency)}</bdi>
          </small>
        </div>
      </div>
      <button type="button" className={styles.review} onClick={onReview}>
        <span className={styles.label}>
          <ListFilter aria-hidden="true" />
          תנועות לבדיקה
        </span>
        <strong>{summary.reviewCount}</strong>
        <span className={styles.reviewLink}>
          פתיחת רשימת התנועות <ArrowLeft aria-hidden="true" />
        </span>
      </button>
    </section>
  );
}
