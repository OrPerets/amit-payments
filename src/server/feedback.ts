import { get, put, BlobPreconditionFailedError } from "@vercel/blob";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FeedbackNote, FeedbackStatus } from "../lib/feedback";

const pathname = "feedback/board-v1.json";
type Snapshot = { notes: FeedbackNote[]; version: string | null };
function localDb() {
  const dir = join(process.cwd(), "private");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, "feedback.sqlite"));
  db.exec(
    "PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS board (id INTEGER PRIMARY KEY, version INTEGER, notes TEXT)",
  );
  return db;
}
async function read(): Promise<Snapshot> {
  if (process.env.VERCEL) {
    const data = await get(pathname, { access: "private", useCache: false });
    if (!data) return { notes: [], version: null };
    if (data.statusCode !== 200) throw new Error("Unexpected storage response");
    return {
      notes: await new Response(data.stream).json(),
      version: data.blob.etag,
    };
  }
  const db = localDb();
  try {
    const row = db.prepare("SELECT version, notes FROM board WHERE id=1").get();
    return row
      ? { notes: JSON.parse(String(row.notes)), version: String(row.version) }
      : { notes: [], version: null };
  } finally {
    db.close();
  }
}
async function save(notes: FeedbackNote[], version: string | null) {
  const json = JSON.stringify(notes);
  if (process.env.VERCEL) {
    try {
      await put(pathname, json, {
        access: "private",
        addRandomSuffix: false,
        contentType: "application/json",
        ...(version ? { ifMatch: version } : { allowOverwrite: false }),
      });
      return true;
    } catch (error) {
      if (
        error instanceof BlobPreconditionFailedError ||
        (!version && (await read()).version)
      )
        return false;
      throw error;
    }
  }
  const db = localDb();
  try {
    const result = version
      ? db
          .prepare(
            "UPDATE board SET version=version+1, notes=? WHERE id=1 AND version=?",
          )
          .run(json, Number(version))
      : db.prepare("INSERT OR IGNORE INTO board VALUES (1,1,?)").run(json);
    return result.changes === 1;
  } finally {
    db.close();
  }
}
export async function listFeedback() {
  return (await read()).notes;
}
export class FeedbackConflict extends Error {}
export async function changeFeedback(
  change:
    | { note: FeedbackNote }
    | { id: string; previous: FeedbackStatus; status: FeedbackStatus },
) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { notes, version } = await read();
    if ("note" in change) {
      const prior = notes.find((row) => row.id === change.note.id);
      if (prior) {
        if (
          prior.author === change.note.author &&
          prior.text === change.note.text
        )
          return notes;
        throw new FeedbackConflict(
          "הערה אחרת כבר נשמרה. יש לפתוח מחדש את הטבלה.",
        );
      }
      notes.unshift(change.note);
    } else {
      const row = notes.find((n) => n.id === change.id);
      if (!row) throw new FeedbackConflict("ההערה לא נמצאה.");
      if (row.status === change.status) return notes;
      if (row.status !== change.previous)
        throw new FeedbackConflict("הסטטוס השתנה בינתיים. יש לרענן את הטבלה.");
      row.status = change.status;
    }
    if (await save(notes, version)) return notes;
  }
  throw new FeedbackConflict("הטבלה עודכנה במקביל. נסו שוב.");
}
