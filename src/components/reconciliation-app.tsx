"use client";
import { useEffect, useRef, useState } from "react";
import { demoAnalysis } from "@/domain/demo";
import { reconcile } from "@/domain/reconcile";
import type {
  AgentAnalysis,
  ManualDecision,
  Reconciliation,
} from "@/domain/types";
import { Header, Message, Modal, Privacy, type RunInfo } from "./common";
import { Entry } from "./entry";
import { Report } from "./report";
import { UploadScreen } from "./upload";
import { Button } from "./ui/button";

export function ReconciliationApp({
  authenticated,
  authConfigured = true,
  aiConfigured = true,
}: {
  authenticated: boolean;
  authConfigured?: boolean;
  aiConfigured?: boolean;
}) {
  const [signedIn, setSignedIn] = useState(authenticated);
  const [demo, setDemo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [confirm, setConfirm] = useState<"logout" | "new" | null>(null);
  const [report, setReport] = useState<Reconciliation | null>(null);
  const [info, setInfo] = useState<RunInfo>({});
  const [error, setError] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
  const analysis = useRef<AgentAnalysis | null>(null);
  useEffect(() => {
    if (!busy && (!report || demo)) return;
    const prevent = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [busy, report, demo]);
  function show(a: AgentAnalysis, runInfo: RunInfo) {
    const result = reconcile(a, []);
    analysis.current = a;
    setInfo(runInfo);
    setReport(result);
    setError("");
    window.scrollTo(0, 0);
  }
  function openDemo() {
    show(demoAnalysis, {});
    setDemo(true);
  }
  function clear() {
    analysis.current = null;
    setReport(null);
    setInfo({});
    setError("");
    setBusy(false);
    setDemo(false);
    setConfirm(null);
    window.scrollTo(0, 0);
  }
  async function logout() {
    setLoggingOut(true);
    try {
      const res = await fetch("/api/auth/logout", {
        method: "POST",
        cache: "no-store",
      });
      if (!res.ok) throw new Error();
      clear();
      setSignedIn(false);
    } catch {
      setConfirm(null);
      setError("היציאה לא הושלמה. בדקו את החיבור ונסו שוב.");
    } finally {
      setLoggingOut(false);
    }
  }
  function exit() {
    if (demo) {
      clear();
      return;
    }
    if (report || busy) {
      setConfirm("logout");
      return;
    }
    void logout();
  }
  function decide(d: ManualDecision) {
    if (!analysis.current || !report) throw new Error("אין ניתוח פעיל.");
    setReport(reconcile(analysis.current, [...report.decisions, d]));
  }
  return (
    <div className="app-shell">
      <a href="#main" className="skip-link">
        דלגו לתוכן
      </a>
      <Header
        authenticated={signedIn}
        demo={demo}
        onExit={exit}
        onPrivacy={() => setPrivacy(true)}
      />
      {error && (
        <div className="global-error">
          <Message>{error}</Message>
        </div>
      )}
      {report ? (
        <Report
          report={report}
          info={info}
          demo={demo}
          onDecision={decide}
          onNew={() => (demo ? clear() : setConfirm("new"))}
        />
      ) : signedIn ? (
        <UploadScreen
          onResult={show}
          onDemo={openDemo}
          onBusy={setBusy}
          aiConfigured={aiConfigured}
        />
      ) : (
        <Entry
          configured={authConfigured}
          onLogin={() => {
            setSignedIn(true);
            setError("");
          }}
          onDemo={openDemo}
        />
      )}
      <footer className="site-footer">
        <span>עמית אקסלנס אחזקות בע״מ</span>
        <i />
        <span>מערכת התאמת תשלומי דיירים</span>
      </footer>
      {privacy && <Privacy onClose={() => setPrivacy(false)} />}
      {confirm && (
        <Modal
          title={
            confirm === "logout" ? "יציאה מסביבת העבודה" : "פתיחת התאמה חדשה"
          }
          onClose={() => {
            if (!loggingOut) setConfirm(null);
          }}
        >
          <p>
            {busy
              ? "היציאה תפסיק את העיבוד הפעיל."
              : "הדוח וההחלטות הידניות יימחקו מהלשונית. אפשר להוריד Excel לפני ההמשך."}
          </p>
          <div className="modal-actions">
            <Button
              disabled={loggingOut}
              onClick={() => (confirm === "logout" ? void logout() : clear())}
            >
              {confirm === "logout" ? "יציאה" : "פתיחת התאמה חדשה"}
            </Button>
            <Button
              variant="outline"
              onClick={() => setConfirm(null)}
              disabled={loggingOut}
            >
              חזרה
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
