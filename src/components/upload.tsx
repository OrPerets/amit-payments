"use client";
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type RefObject,
} from "react";
import {
  ArrowLeft,
  BookOpenCheck,
  Check,
  FileSpreadsheet,
  FileUp,
  Landmark,
  Upload,
  X,
} from "lucide-react";
import type { AgentAnalysis } from "@/domain/types";
import { AnalysisRunClient } from "@/lib/analysis-run-client";
import { Button } from "./ui/button";
import { Message, UsageLine, type Usage, type RunInfo } from "./common";

const uploadLimit = 4_000_000;
const stages = {
  prepare: "בדיקת הקבצים",
  extract: "קריאת המסמכים",
  match: "התאמת תשלומים",
  validate: "אימות הסכומים",
};
type Stage = keyof typeof stages;
function FileBox({
  bank,
  file,
  onChange,
}: {
  bank?: boolean;
  file: File | null;
  onChange: (f: File | null) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  function drop(e: DragEvent) {
    e.preventDefault();
    setDrag(false);
    const list = e.dataTransfer.files;
    if (list.length) onChange(list[0]);
  }
  const title = bank ? "תדפיס תנועות הבנק" : "דוח דרישות תשלום / גבייה";
  return (
    <section className="source-card">
      <div className="source-heading">
        <span className={"source-icon " + (bank ? "bank" : "book")}>
          {bank ? <Landmark /> : <BookOpenCheck />}
        </span>
        <div>
          <h3>{title}</h3>
          <p>
            {bank
              ? "התנועות שהתקבלו בפועל בחשבון הבניין"
              : "הדירות, החיובים והתשלומים המדווחים"}
          </p>
        </div>
      </div>
      <input
        ref={ref}
        type="file"
        accept=".csv,.pdf,.xlsx"
        className="sr-only"
        tabIndex={-1}
        aria-label={title}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onChange(f);
          e.target.value = "";
        }}
      />
      {file ? (
        <div className="file-picked">
          <FileSpreadsheet />
          <div>
            <bdi>{file.name}</bdi>
            <small>
              {(file.size / 1000).toLocaleString("he-IL", {
                maximumFractionDigits: 0,
              })}{" "}
              KB
            </small>
          </div>
          <button
            type="button"
            className="plain-icon"
            aria-label={"הסרת " + title}
            onClick={() => onChange(null)}
          >
            <X size={18} />
          </button>
        </div>
      ) : (
        <button
          type="button"
          className={"file-drop" + (drag ? " dragging" : "")}
          onClick={() => ref.current?.click()}
          onDrop={drop}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
        >
          <Upload size={22} />
          <strong>
            בחירת קובץ <span>או גרירה לכאן</span>
          </strong>
          <small dir="ltr">PDF · XLSX · CSV</small>
        </button>
      )}
    </section>
  );
}
export function UploadScreen({
  onResult,
  aiConfigured,
  onBusy,
  cancelRunRef,
}: {
  onResult: (a: AgentAnalysis, info: RunInfo) => void;
  aiConfigured: boolean;
  cancelRunRef?: RefObject<(() => Promise<void>) | null>;
  onBusy: (v: boolean) => void;
}) {
  const [bank, setBank] = useState<File | null>(null);
  const [collection, setCollection] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [stage, setStage] = useState<Stage>("prepare");
  const [usage, setUsage] = useState<Usage>();
  const [elapsed, setElapsed] = useState(0);
  const [notice, setNotice] = useState("");
  const [loginRequired, setLoginRequired] = useState(false);
  const [canRestore, setCanRestore] = useState(true);
  const client = useRef<AnalysisRunClient | null>(null);
  const callbacks = useRef({ onBusy, onResult });
  useEffect(() => {
    callbacks.current = { onBusy, onResult };
  }, [onBusy, onResult]);
  useEffect(() => {
    const observer = new AnalysisRunClient({
      start(savedInTab) {
        setWorking(true);
        setLoginRequired(false);
        setCanRestore(savedInTab);
        setError("");
        setElapsed(0);
        setUsage(undefined);
        setStage("prepare");
        callbacks.current.onBusy(true);
      },
      notice(text) {
        setNotice(text);
      },
      progress(event) {
        setStage(event.stage);
        setElapsed(event.elapsedMs);
        setUsage(event.usage);
      },
      result(event) {
        callbacks.current.onResult(event.analysis, {
          usage: event.usage,
          elapsedMs: event.elapsedMs,
        });
      },
      end(failure) {
        callbacks.current.onBusy(false);
        setWorking(false);
        setLoginRequired(failure?.sessionExpired === true);
        setNotice("");
        if (failure) {
          setError(failure.message);
          if (failure.usage) setUsage(failure.usage);
          if (failure.elapsedMs !== undefined) setElapsed(failure.elapsedMs);
        }
      },
    });
    client.current = observer;
    if (cancelRunRef) cancelRunRef.current = observer.cancel;
    observer.connect();
    return () => {
      observer.disconnect();
      client.current = null;
      if (cancelRunRef) cancelRunRef.current = null;
    };
  }, [cancelRunRef]);
  function choose(role: "bank" | "collection", file: File | null) {
    const setter = role === "bank" ? setBank : setCollection;
    const other = role === "bank" ? collection : bank;
    if (!loginRequired) setError("");
    setUsage(undefined);
    if (file && !/\.(pdf|xlsx|csv)$/i.test(file.name)) {
      setError("יש לבחור קובץ PDF, XLSX או CSV.");
      return;
    }
    if (file && (!file.size || file.size + (other?.size ?? 0) > uploadLimit)) {
      setError("נדרשים קבצים שאינם ריקים ועד 4 MB לשני הקבצים יחד.");
      return;
    }
    setter(file);
  }
  function run(e: FormEvent) {
    e.preventDefault();
    if (
      !bank ||
      !collection ||
      !aiConfigured ||
      loginRequired ||
      !client.current
    )
      return;
    const form = new FormData();
    form.set("bank", bank);
    form.set("collection", collection);
    form.set("consent", "true");
    void client.current.start(form);
  }
  const stageIndex = Object.keys(stages).indexOf(stage);
  if (working) {
    const labels = Object.values(stages);
    const status = `שלב ${stageIndex + 1} מתוך ${labels.length} · ${stages[stage]}`;
    return (
      <main id="main" className="work-main">
        <div className="page-heading">
          <h1>ניתוח המסמכים</h1>
        </div>
        <section className="work-card processing">
          <h2 role="status" aria-atomic="true">
            {status}
          </h2>
          <div
            className="stage-bar"
            role="progressbar"
            aria-label="התקדמות הניתוח"
            aria-valuemin={0}
            aria-valuemax={labels.length}
            aria-valuenow={stageIndex}
            aria-valuetext={status}
          >
            {labels.map((label, index) => (
              <span
                key={label}
                className={
                  index < stageIndex
                    ? "complete"
                    : index === stageIndex
                      ? "active"
                      : undefined
                }
              />
            ))}
          </div>
          <ol className="stages">
            {labels.map((s, i) => (
              <li
                className={
                  i === stageIndex ? "current" : i < stageIndex ? "done" : ""
                }
                aria-current={i === stageIndex ? "step" : undefined}
                key={s}
              >
                {i < stageIndex ? <Check /> : <i />}
                {s}
              </li>
            ))}
          </ol>
          {notice && <p role="status">{notice}</p>}
          {!canRestore && (
            <p>
              הדפדפן לא אפשר לשמור את מזהה העיבוד. השאירו את הלשונית פתוחה כדי
              לקבל את הדוח.
            </p>
          )}
          <Button
            variant="outline"
            onClick={() => void client.current?.cancel().catch(() => {})}
          >
            הפסקת העיבוד
          </Button>
        </section>
      </main>
    );
  }
  return (
    <main id="main" className="work-main">
      <div className="page-heading">
        <h1>התאמה חדשה</h1>
        <p>העלו את שני מסמכי הבניין כדי לבדוק את מצב הגבייה לכל דירה.</p>
      </div>
      <form className="work-card upload-card" onSubmit={run}>
        <div className="section-title">
          <span className="title-icon">
            <FileUp />
          </span>
          <h2>העלאת מסמכים</h2>
        </div>
        <div className="source-grid">
          <FileBox bank file={bank} onChange={(f) => choose("bank", f)} />
          <FileBox
            file={collection}
            onChange={(f) => choose("collection", f)}
          />
        </div>
        {error && <Message>{error}</Message>}
        {loginRequired && (
          <Button type="button" onClick={() => window.location.reload()}>
            כניסה מחדש
          </Button>
        )}
        {usage && error && <UsageLine usage={usage} elapsedMs={elapsed} />}
        {!aiConfigured && (
          <Message kind="info">חיבור OpenAI טרם הוגדר בשרת.</Message>
        )}
        <div className="upload-actions">
          <Button
            type="submit"
            disabled={!bank || !collection || !aiConfigured || loginRequired}
          >
            שליחת המסמכים לניתוח <ArrowLeft />
          </Button>
        </div>
      </form>
    </main>
  );
}
