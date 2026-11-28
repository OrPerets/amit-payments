"use client";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { X, ShieldCheck, LockKeyhole, Mail, LogOut } from "lucide-react";
import type { Confidence, Evidence } from "@/domain/types";
import { Button } from "./ui/button";

export function amount(minor: number | null, currency: string | null) {
  if (minor === null) return "לא ידוע";
  if (currency) {
    try {
      const formatter = new Intl.NumberFormat("he-IL", {
        style: "currency",
        currency,
      });
      const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
      const value = minor / 10 ** digits;
      return new Intl.NumberFormat("he-IL", {
        style: "currency",
        currency,
        minimumFractionDigits: Number.isInteger(value) ? 0 : digits,
      }).format(value);
    } catch {
      /* Unrecognized code is displayed as supplied below. */
    }
  }
  return new Intl.NumberFormat("he-IL").format(minor) + " (יחידות משנה)";
}
export function fractionDigits(currency: string | null) {
  if (!currency) return 0;
  try {
    return (
      new Intl.NumberFormat("he-IL", {
        style: "currency",
        currency,
      }).resolvedOptions().maximumFractionDigits ?? 2
    );
  } catch {
    return 0;
  }
}
export function localDate(s: string | null) {
  if (!s) return "לא ידוע";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? m[3] + "." + m[2] + "." + m[1] : s;
}
export function localMonth(s: string | null) {
  if (!s) return "ללא חודש מזוהה";
  if (!/^\d{4}-(0[1-9]|1[012])$/.test(s)) return s;
  return new Intl.DateTimeFormat("he-IL", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(s + "-01T00:00:00Z"));
}
export const confidenceLabel: Record<Confidence, string> = {
  High: "גבוהה",
  Medium: "בינונית",
  Low: "נמוכה",
};
export function EvidenceList({ items }: { items: Evidence[] }) {
  const unique = Array.from(
    new Map(items.map((e) => [JSON.stringify(e), e])).values(),
  );
  if (!unique.length) return <p className="muted">אין הפניה מפורטת במקור.</p>;
  return (
    <ul className="evidence-list">
      {unique.map((e, i) => (
        <li key={i}>
          <strong>
            {e.source === "bank" ? "בנק" : "דוח גבייה"} · <bdi>{e.locator}</bdi>
          </strong>
          {e.excerpt && <q dir="auto">{e.excerpt}</q>}
        </li>
      ))}
    </ul>
  );
}
export function Modal({
  title,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const element = ref.current;
    const former = document.activeElement as HTMLElement | null;
    element?.showModal();
    return () => {
      element?.close();
      former?.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? "modal modal-wide" : "modal"}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const b = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < b.left ||
            e.clientX > b.right ||
            e.clientY < b.top ||
            e.clientY > b.bottom
          )
            onClose();
        }
      }}
    >
      <div className="modal-head">
        <h2 id={id}>{title}</h2>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClose}
          aria-label="סגירה"
        >
          <X />
        </Button>
      </div>
      <div className="modal-body">{children}</div>
    </dialog>
  );
}
export function Header({
  authenticated,
  demo,
  showReportTitle,
  onExit,
  onPrivacy,
  onFeedback,
}: {
  authenticated: boolean;
  demo: boolean;
  showReportTitle: boolean;
  onExit: () => void;
  onPrivacy: () => void;
  onFeedback: () => void;
}) {
  return (
    <header className="site-header">
      <div className="header-inner">
        <div className="brand">
          <img src="/brand/amit-mark.webp" alt="" width="45" height="45" />
          <div>
            <strong>עמית אקסלנס</strong>
            <span>אחזקות בע״מ</span>
          </div>
          {showReportTitle && (
            <span className="report-product">התאמת תשלומי דיירים</span>
          )}
        </div>
        <div
          className={
            authenticated || demo
              ? "header-tools header-active"
              : "header-tools"
          }
        >
          {authenticated && (
            <button
              className="head-link feedback-link"
              title="הערות לשיפור ולתיקון"
              aria-label="הערות לשיפור ולתיקון"
              onClick={onFeedback}
            >
              <Mail size={20} />
            </button>
          )}
          {demo && <span className="demo-badge">הדגמה</span>}
          <button
            className="head-link privacy-link"
            aria-label="פרטיות המידע"
            onClick={onPrivacy}
          >
            <LockKeyhole size={16} />
            <span>פרטיות המידע</span>
          </button>
          {authenticated || demo ? (
            <button className="head-link" onClick={onExit}>
              <LogOut size={16} />
              <span>{demo ? "יציאה מהדוגמה" : "יציאה"}</span>
            </button>
          ) : null}
        </div>
      </div>
    </header>
  );
}
export function Privacy({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="פרטיות המידע" onClose={onClose}>
      <div className="privacy-body">
        <ShieldCheck className="privacy-icon" />
        <p>
          לחיצה על „שליחת המסמכים לניתוח” מעבירה את תוכן הקבצים לעיבוד באמצעות
          OpenAI. אפשר להסיר פרטים אישיים שאינם נחוצים להתאמה לפני בחירת הקבצים.
        </p>
        <p>
          לאחר קליטת שני הקבצים, הניתוח ממשיך בשרת גם כשעוברים ללשונית או
          לאפליקציה אחרת. הקבצים מעובדים בזיכרון. כדי לאפשר חיבור מחדש, הלשונית
          שומרת מזהה זמני, והשרת שומר עותק מוצפן של מצב הניתוח והתוצאה למשך עד
          30 דקות לאחר העדכון האחרון. עם קבלת הדוח הלשונית מבקשת למחוק את העותק
          הזמני.
        </p>
        <p>
          הדוח שהתקבל וההחלטות הידניות זמינים בלשונית הנוכחית. לפני רענון, יציאה
          או סגירה אפשר לשמור עותק באמצעות הורדת דוח Excel.
        </p>
        <p>
          בקשות העיבוד נשלחות עם הגדרת אי־שמירה של התגובה. ייתכן שספק השירות
          ישמור מידע בהתאם למדיניותו. בדוח ההדגמה כל הנתונים בדויים ואין שליחה
          ל־OpenAI.
        </p>
        <Button onClick={onClose}>הבנתי</Button>
      </div>
    </Modal>
  );
}
export function Message({
  children,
  kind = "error",
}: {
  children: ReactNode;
  kind?: "error" | "info";
}) {
  return (
    <div
      className={"message " + kind}
      role={kind === "error" ? "alert" : "status"}
    >
      {children}
    </div>
  );
}
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
  calls: number;
  model: string;
}
export interface RunInfo {
  usage?: Usage;
  elapsedMs?: number;
}
export function runtime(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return (
    String(Math.floor(seconds / 60)).padStart(2, "0") +
    ":" +
    String(seconds % 60).padStart(2, "0")
  );
}
export function UsageLine({ usage, elapsedMs = 0 }: RunInfo) {
  return (
    <div className="usage-line">
      <span>
        זמן עיבוד <bdi>{runtime(elapsedMs)}</bdi>
      </span>
      {usage && (
        <>
          <span>
            טוקני קלט <bdi>{usage.inputTokens.toLocaleString("he-IL")}</bdi>
          </span>
          <span>
            טוקני פלט <bdi>{usage.outputTokens.toLocaleString("he-IL")}</bdi>
          </span>
          <span>
            עלות משוערת{" "}
            <bdi>
              {usage.estimatedCostUsd === null
                ? "לא זמינה"
                : "$" + usage.estimatedCostUsd.toFixed(4)}
            </bdi>
          </span>
          <span>קריאות {usage.calls}</span>
          <span>
            מודל <bdi>{usage.model}</bdi>
          </span>
        </>
      )}
    </div>
  );
}
