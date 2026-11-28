import type { AnalysisEvent } from "@/ai/workflow";

type AnalysisProgress = Extract<AnalysisEvent, { type: "progress" }>;
type AnalysisResult = Extract<AnalysisEvent, { type: "result" }>;
type Failure = {
  message: string;
  usage?: AnalysisProgress["usage"];
  elapsedMs?: number;
  sessionExpired?: boolean;
};
type Handle = { id: string; startedAt: number; cancelRequested?: boolean };
type ActiveRun = Handle & {
  submitting: boolean;
  cancelRequested: boolean;
  observed?: boolean;
  missingSince?: number;
};

const endpoint = "/api/analyze";
const storageKey = "amit.pending-analysis.v1";
const lifetime = 30 * 60_000;
const missingGrace = 75_000;
const baseDelay = 2_000;
const maxDelay = 15_000;
const runningMessage =
  "העיבוד מתבצע בשרת. אפשר לעבור ללשונית או לאפליקציה אחרת ולחזור לכאן.";
const loginMessage =
  "פג תוקף ההתחברות של העיבוד הזה. יש להיכנס מחדש כדי לפתוח התאמה חדשה.";
class SessionExpired extends Error {}

function restore(): Handle | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || "null");
    if (
      !saved ||
      !/^[a-f0-9]{64}$/.test(saved.id) ||
      !Number.isSafeInteger(saved.startedAt) ||
      saved.startedAt > Date.now()
    ) {
      sessionStorage.removeItem(storageKey);
      return null;
    }
    return {
      id: saved.id,
      startedAt: saved.startedAt,
      cancelRequested: saved.cancelRequested === true,
    };
  } catch {
    return null;
  }
}

function persist(handle: Handle | null): boolean {
  try {
    if (handle) {
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({
          id: handle.id,
          startedAt: handle.startedAt,
          ...(handle.cancelRequested && { cancelRequested: true }),
        }),
      );
    } else {
      sessionStorage.removeItem(storageKey);
    }
    return true;
  } catch {
    return false;
  }
}

function runRequest(handle: Handle, method: string, init: RequestInit = {}) {
  return fetch(endpoint, {
    ...init,
    method,
    headers: { "X-Analysis-Run": handle.id },
    cache: "no-store",
    credentials: "same-origin",
  });
}

async function remove(handle: Handle) {
  const res = await runRequest(handle, "DELETE", {
    keepalive: true,
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 401) throw new SessionExpired();
  if (res.status !== 204) throw new Error("השרת לא אישר את הפסקת העיבוד.");
}

type Listener = {
  start(savedInTab: boolean): void;
  notice(text: string): void;
  progress(event: AnalysisProgress): void;
  result(event: AnalysisResult): void;
  end(failure?: Failure): void;
};

// One controller per mounted upload screen. Unmounting disconnects the observer
// only. The server receives DELETE solely for explicit cancellation or acknowledgement.
export class AnalysisRunClient {
  private active: ActiveRun | null = null;
  private timer: number | undefined;
  private pollRequest: AbortController | null = null;
  private cancellation: Promise<void> | null = null;
  private delay = baseDelay;

  constructor(private readonly listener: Listener) {}

  connect() {
    document.addEventListener("visibilitychange", this.wake);
    window.addEventListener("online", this.wake);
    window.addEventListener("offline", this.wake);
    window.addEventListener("pageshow", this.wake);
    const saved = restore();
    if (saved) {
      this.active = {
        ...saved,
        submitting: false,
        cancelRequested: !!saved.cancelRequested,
      };
      this.listener.start(true);
      this.listener.notice(
        saved.cancelRequested
          ? "מחדשים את הבקשה להפסקת העיבוד."
          : "מתחברים מחדש לעיבוד הקיים.",
      );
      this.schedule(0);
    }
  }

  disconnect() {
    document.removeEventListener("visibilitychange", this.wake);
    window.removeEventListener("online", this.wake);
    window.removeEventListener("offline", this.wake);
    window.removeEventListener("pageshow", this.wake);
    this.active = null;
    this.stopPolling();
  }

  async start(form: FormData) {
    if (this.active) return;
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const run: ActiveRun = {
      id: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""),
      startedAt: Date.now(),
      submitting: true,
      cancelRequested: false,
    };
    this.active = run;
    this.delay = baseDelay;
    this.listener.start(persist(run));
    this.listener.notice("מעלים את המסמכים וממתינים לאישור מהשרת.");
    this.schedule(baseDelay);
    try {
      const res = await runRequest(run, "POST", { body: form });
      if (this.active !== run || run.cancelRequested || run.observed) return;
      if (res.status >= 400 && res.status < 500 && res.status !== 408) {
        const body = await res.json().catch(() => ({}));
        if (this.active === run && !run.cancelRequested && !run.observed)
          this.finish(run, {
            message:
              body.error || "השרת דחה את הבקשה. בדקו את הקבצים ונסו שוב.",
            sessionExpired: res.status === 401,
          });
        return;
      }
      if (res.status !== 202) throw new Error();
      const event = (await res.json()) as AnalysisProgress;
      if (this.active !== run || run.cancelRequested || run.observed) return;
      if (event.type !== "progress") throw new Error();
      this.listener.progress(event);
      this.listener.notice(runningMessage);
    } catch {
      if (this.active === run && !run.cancelRequested && !run.observed)
        this.listener.notice(
          "אישור ההעלאה טרם התקבל. נבדוק אם העיבוד התחיל בשרת.",
        );
    } finally {
      run.submitting = false;
      if (this.active === run && !run.cancelRequested) this.schedule(0);
    }
  }

  cancel = (): Promise<void> => {
    const run = this.active;
    if (!run) return Promise.resolve();
    if (this.cancellation) return this.cancellation;
    run.cancelRequested = true;
    persist(run);
    this.stopPolling();
    this.listener.notice("שולחים לשרת בקשה להפסקת העיבוד.");
    this.cancellation = remove(run)
      .then(() => {
        if (this.active === run)
          this.finish(run, {
            message: "העיבוד הופסק. ייתכן חיוב עבור עיבוד שכבר בוצע.",
          });
      })
      .catch((error) => {
        if (this.active === run) {
          if (error instanceof SessionExpired) {
            this.finish(run, {
              message: "פג תוקף ההתחברות. לא התקבל אישור להפסקת העיבוד.",
              sessionExpired: true,
            });
            return;
          }
          this.listener.notice(
            "השרת טרם אישר את הפסקת העיבוד. ננסה שוב כשהחיבור יתאפשר.",
          );
          this.retry();
        }
        throw error;
      })
      .finally(() => {
        this.cancellation = null;
      });
    return this.cancellation;
  };

  private stopPolling() {
    window.clearTimeout(this.timer);
    this.pollRequest?.abort();
    this.pollRequest = null;
  }

  private schedule(delay: number) {
    window.clearTimeout(this.timer);
    if (this.active)
      this.timer = window.setTimeout(() => void this.poll(), delay);
  }

  private retry() {
    this.schedule(this.delay);
    this.delay = Math.min(maxDelay, this.delay * 2);
  }

  private wake = () => {
    if (!this.active) return;
    this.active.missingSince = undefined;
    if (document.hidden) return;
    this.delay = baseDelay;
    this.schedule(0);
  };

  private finish(run: ActiveRun, failure?: Failure) {
    if (this.active !== run) return;
    this.stopPolling();
    this.active = null;
    persist(null);
    this.listener.end(failure);
  }

  private async poll() {
    const run = this.active;
    if (!run || document.hidden || this.pollRequest) return;
    if (Date.now() - run.startedAt >= lifetime) {
      this.finish(run, {
        message: "חלפו 30 דקות מהשליחה. פג תוקף הגישה לעיבוד זה.",
      });
      return;
    }
    if (!navigator.onLine) {
      run.missingSince = undefined;
      this.listener.notice(
        run.cancelRequested
          ? "אין חיבור לרשת. הפסקת העיבוד עדיין ממתינה לאישור השרת."
          : "אין חיבור לרשת. נבדוק את מצב העיבוד כשיתחדש החיבור.",
      );
      this.schedule(
        Math.min(maxDelay, lifetime - (Date.now() - run.startedAt)),
      );
      return;
    }
    if (run.cancelRequested) {
      void this.cancel().catch(() => {});
      return;
    }
    const request = new AbortController();
    this.pollRequest = request;
    let timeout = window.setTimeout(() => request.abort(), 15_000);
    const current = () =>
      this.active === run &&
      this.pollRequest === request &&
      !run.cancelRequested;
    try {
      const res = await runRequest(run, "GET", { signal: request.signal });
      if (!current()) return;
      if (res.status === 401) {
        this.finish(run, { message: loginMessage, sessionExpired: true });
        return;
      }
      if (res.status === 404) {
        if (!run.submitting) run.missingSince ??= Date.now();
        if (run.missingSince && Date.now() - run.missingSince >= missingGrace)
          this.finish(run, {
            message: "השרת לא מצא את העיבוד. אפשר לשלוח את המסמכים שוב.",
          });
        else {
          this.listener.notice("ממתינים לאישור שהעיבוד נקלט בשרת.");
          this.retry();
        }
        return;
      }
      if (!res.ok) throw new Error();
      // A completed report can be much larger than a progress update,
      // especially over a mobile connection after resuming the tab.
      if (res.status === 200) {
        window.clearTimeout(timeout);
        timeout = window.setTimeout(() => request.abort(), 120_000);
      }
      const event = (await res.json()) as AnalysisEvent;
      if (!current()) return;
      // Keep the handle and terminal result until a visible tab can deliver it.
      // A backgrounded tab can be discarded before React paints the report.
      if (document.hidden) return;
      run.missingSince = undefined;
      if (event.type === "result") {
        try {
          this.listener.result(event);
        } catch {
          this.listener.notice("פתיחת הדוח נכשלה. ננסה לטעון אותו שוב מהשרת.");
          this.retry();
          return;
        }
        this.finish(run);
        void remove(run).catch(() => {}); // The server also expires unacknowledged results.
      } else if (event.type === "error") {
        this.finish(run, event);
        void remove(run).catch(() => {});
      } else if (event.type === "progress") {
        run.observed = true;
        this.listener.progress(event);
        this.listener.notice(runningMessage);
        this.delay = baseDelay;
        this.schedule(baseDelay);
      } else throw new Error();
    } catch {
      if (current()) {
        run.missingSince = undefined;
        this.listener.notice("לא התקבל עדכון מהשרת. נבדוק שוב את מצב העיבוד.");
        this.retry();
      }
    } finally {
      window.clearTimeout(timeout);
      if (this.pollRequest === request) this.pollRequest = null;
    }
  }
}
