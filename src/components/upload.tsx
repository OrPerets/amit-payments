"use client";
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from "react";
import {
  ArrowLeft,
  Banknote,
  BookOpenCheck,
  Check,
  CircleCheck,
  FileSpreadsheet,
  FileUp,
  Landmark,
  LoaderCircle,
  LockKeyhole,
  Upload,
  X,
} from "lucide-react";
import type { AgentAnalysis } from "@/domain/types";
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
type StreamEvent =
  | {
      type: "progress";
      stage: Stage;
      message: string;
      completed: number;
      total: number;
      elapsedMs: number;
      usage: Usage;
    }
  | { type: "error"; message: string; usage?: Usage; elapsedMs?: number }
  | {
      type: "result";
      analysis: AgentAnalysis;
      elapsedMs: number;
      usage: Usage;
    };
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
  onDemo,
  aiConfigured,
  onBusy,
}: {
  onResult: (a: AgentAnalysis, info: RunInfo) => void;
  onDemo: () => void;
  aiConfigured: boolean;
  onBusy: (v: boolean) => void;
}) {
  const [bank, setBank] = useState<File | null>(null);
  const [collection, setCollection] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState<{
    stage: Stage;
    message: string;
    completed: number;
    total: number;
  }>({ stage: "prepare", message: "", completed: 0, total: 1 });
  const [usage, setUsage] = useState<Usage>();
  const [elapsed, setElapsed] = useState(0);
  const controller = useRef<AbortController | null>(null);
  const start = useRef(0);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(
      () => setElapsed(Date.now() - start.current),
      1000,
    );
    return () => clearInterval(timer);
  }, [working]);
  function choose(role: "bank" | "collection", file: File | null) {
    const setter = role === "bank" ? setBank : setCollection;
    const other = role === "bank" ? collection : bank;
    setError("");
    setUsage(undefined);
    setConsent(false);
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
  async function run(e: FormEvent) {
    e.preventDefault();
    if (!bank || !collection || !consent || !aiConfigured || controller.current)
      return;
    setError("");
    setWorking(true);
    onBusy(true);
    setElapsed(0);
    setUsage(undefined);
    start.current = Date.now();
    setProgress({
      stage: "prepare",
      message: "שולחים את המסמכים לעיבוד",
      completed: 0,
      total: 1,
    });
    const abort = new AbortController();
    controller.current = abort;
    try {
      const form = new FormData();
      form.set("bank", bank);
      form.set("collection", collection);
      form.set("consent", "true");
      const res = await fetch("/api/analyze", {
        method: "POST",
        body: form,
        signal: abort.signal,
        cache: "no-store",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "הבקשה נכשלה. בדקו את הקבצים ונסו שוב.");
      }
      if (!res.body) throw new Error("לא התקבלה תשובה מהשרת.");
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let gotResult = false;
      async function consume(line: string) {
        if (!line.trim()) return;
        const event = JSON.parse(line) as StreamEvent;
        if (event.type === "progress") {
          setProgress(event);
          setUsage(event.usage);
          setElapsed(event.elapsedMs);
          return;
        }
        if (event.type === "error") {
          if (event.usage) setUsage(event.usage);
          if (event.elapsedMs !== undefined) setElapsed(event.elapsedMs);
          throw new Error(event.message);
        }
        if (event.type === "result") {
          gotResult = true;
          onResult(event.analysis, {
            usage: event.usage,
            elapsedMs: event.elapsedMs,
          });
        }
      }
      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) await consume(line);
        if (done || gotResult) break;
      }
      if (!gotResult && buffer.trim()) await consume(buffer);
      if (!gotResult) throw new Error("החיבור לשרת הסתיים לפני השלמת ההתאמה.");
    } catch (e) {
      if (abort.signal.aborted)
        setError("העיבוד הופסק. ייתכן חיוב עבור עיבוד שכבר בוצע.");
      else if (e instanceof TypeError)
        setError("החיבור לשרת נכשל. בדקו את החיבור ונסו שוב.");
      else
        setError(
          e instanceof SyntaxError
            ? "התקבלה תשובה לא תקינה מהשרת."
            : e instanceof Error
              ? e.message
              : "הניתוח נכשל.",
        );
    } finally {
      controller.current = null;
      setWorking(false);
      onBusy(false);
    }
  }
  const stageIndex = Object.keys(stages).indexOf(progress.stage);
  if (working)
    return (
      <main id="main" className="work-main">
        <div className="page-heading">
          <h1>ניתוח המסמכים</h1>
          <p>מזהים רשומות, בודקים שיוכים ומחשבים את היתרות.</p>
        </div>
        <section className="work-card processing">
          <span className="processing-mark">
            <LoaderCircle className="spin" />
          </span>
          <h2 aria-live="polite">{stages[progress.stage]}</h2>
          <p role="status">{progress.message}</p>
          <ol className="stages">
            {Object.values(stages).map((s, i) => (
              <li
                className={
                  i === stageIndex ? "current" : i < stageIndex ? "done" : ""
                }
                key={s}
              >
                {i < stageIndex ? <Check /> : <i />}
                {s}
              </li>
            ))}
          </ol>
          {progress.total > 1 && (
            <span className="muted">
              יחידות עיבוד {progress.completed} מתוך {progress.total}
            </span>
          )}
          <UsageLine usage={usage} elapsedMs={elapsed} />
          <Button variant="outline" onClick={() => controller.current?.abort()}>
            הפסקת העיבוד
          </Button>
        </section>
      </main>
    );
  return (
    <main id="main" className="work-main">
      <div className="page-heading with-action">
        <div>
          <h1>התאמה חדשה</h1>
          <p>העלו את שני מסמכי הבניין כדי לבדוק את מצב הגבייה לכל דירה.</p>
        </div>
        <Button variant="outline" onClick={onDemo}>
          <Banknote />
          דוח לדוגמה
        </Button>
      </div>
      <form className="work-card upload-card" onSubmit={run}>
        <div className="section-title">
          <span className="title-icon">
            <FileUp />
          </span>
          <div>
            <h2>העלאת מסמכים</h2>
            <p>PDF, Excel או CSV בעברית ובאנגלית · עד 4 MB לשני הקבצים יחד</p>
          </div>
        </div>
        <div className="source-grid">
          <FileBox bank file={bank} onChange={(f) => choose("bank", f)} />
          <FileBox
            file={collection}
            onChange={(f) => choose("collection", f)}
          />
        </div>
        <section className="consent-area">
          <div>
            <LockKeyhole size={19} />
            <h3>אישור עיבוד המסמכים</h3>
          </div>
          <label>
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>
              אני מאשר/ת להעביר את תוכן המסמכים לעיבוד באמצעות OpenAI לצורך
              התאמת התשלומים. ייתכן שספק השירות ישמור מידע בהתאם למדיניותו.
            </span>
          </label>
        </section>
        {error && <Message>{error}</Message>}
        {usage && error && <UsageLine usage={usage} elapsedMs={elapsed} />}
        {!aiConfigured && (
          <Message kind="info">
            חיבור OpenAI טרם הוגדר בשרת. אפשר לעיין בדוח לדוגמה.
          </Message>
        )}
        <div className="upload-actions">
          <Button
            type="submit"
            disabled={!consent || !bank || !collection || !aiConfigured}
          >
            הפעלת ניתוח <ArrowLeft />
          </Button>
          <span>
            <CircleCheck size={16} />
            ניתן לבדוק ולתקן שיוכים לפני הורדת הדוח
          </span>
        </div>
      </form>
    </main>
  );
}
