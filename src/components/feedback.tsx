"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Modal, Message } from "./common";
import { Button } from "./ui/button";
import {
  feedbackStatuses,
  type FeedbackNote,
  type FeedbackStatus,
} from "@/lib/feedback";
import { ACCOUNT_OPTIONS } from "@/lib/account-names";
export function Feedback({ onClose }: { onClose: () => void }) {
  const [notes, setNotes] = useState<FeedbackNote[]>([]);
  const [canUpdate, setCanUpdate] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const draftId = useRef("");
  async function request(method: string, body?: unknown) {
    setBusy(true);
    setError("");
    setAnnouncement("");
    try {
      const res = await fetch("/api/feedback", {
        method,
        cache: "no-store",
        ...(body
          ? {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }
          : {}),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error);
      setNotes(data.notes);
      setCanUpdate(data.canUpdate);
      setLoaded(true);
      return true;
    } catch (e) {
      setError(
        e instanceof TypeError
          ? "החיבור נכשל. נסו שוב."
          : e instanceof Error
            ? e.message
            : "הפעולה נכשלה.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void request("GET");
  }, []);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !text.trim()) return;
    draftId.current ||= crypto.randomUUID();
    if (await request("POST", { id: draftId.current, text: text.trim() })) {
      setText("");
      draftId.current = "";
      setAnnouncement("ההערה נוספה לטבלה.");
    }
  }
  async function update(note: FeedbackNote, status: FeedbackStatus) {
    if (await request("PATCH", { id: note.id, status, previous: note.status }))
      setAnnouncement("הסטטוס עודכן.");
  }
  return (
    <Modal wide title="הערות לשיפור ולתיקון" onClose={onClose}>
      <form className="feedback-form" onSubmit={submit}>
        <label className="field-label" htmlFor="feedback-text">
          מה כדאי לשפר או לתקן?
        </label>
        <textarea
          id="feedback-text"
          rows={3}
          maxLength={2000}
          value={text}
          required
          disabled={busy}
          onChange={(e) => {
            setText(e.target.value);
            draftId.current = "";
          }}
        />
        <Button disabled={busy || !text.trim()}>שליחת הערה</Button>
      </form>
      {error && <Message>{error}</Message>}
      <p role="status">
        {announcement || (!loaded && busy ? "טוענים הערות…" : "")}
      </p>
      <div className="feedback-heading">
        <h3>כל ההערות</h3>
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => void request("GET")}
        >
          רענון
        </Button>
      </div>
      {loaded &&
        (notes.length ? (
          <table className="feedback-table">
            <thead>
              <tr>
                <th>הערה</th>
                <th>מי כתב</th>
                <th>סטטוס</th>
              </tr>
            </thead>
            <tbody>
              {notes.map((n) => (
                <tr key={n.id}>
                  <td>{n.text}</td>
                  <td>
                    {ACCOUNT_OPTIONS.find((a) => a.username === n.author)
                      ?.label ?? n.author}
                  </td>
                  <td>
                    {canUpdate ? (
                      <select
                        aria-label={`סטטוס להערה: ${n.text.slice(0, 50)}`}
                        disabled={busy}
                        value={n.status}
                        onChange={(e) =>
                          void update(n, e.target.value as FeedbackStatus)
                        }
                      >
                        {feedbackStatuses.map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    ) : (
                      n.status
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p>עדיין אין הערות.</p>
        ))}
    </Modal>
  );
}
