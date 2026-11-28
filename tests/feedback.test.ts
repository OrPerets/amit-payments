import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { createSession, SESSION_COOKIE } from "../src/server/auth";
import { GET, POST, PATCH } from "../src/app/api/feedback/route";

test("shared feedback authenticates authors, deduplicates retries and restricts status changes to Or", async () => {
  const cwd = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), "amit-feedback-"));
  process.chdir(dir);
  const credential = "0".repeat(32) + ":" + "a".repeat(128);
  process.env.SESSION_SECRET = "a".repeat(48);
  process.env.APP_USERS_JSON = JSON.stringify({
    or: credential,
    office: credential,
  });
  delete process.env.VERCEL;
  const origin = "http://localhost:3000";
  const call = (
    method: "GET" | "POST" | "PATCH",
    user: string | null,
    body?: object,
  ) =>
    ({ GET, POST, PATCH })[method](
      new Request(origin + "/api/feedback", {
        method,
        headers: {
          origin,
          host: "localhost:3000",
          cookie: user ? SESSION_COOKIE + "=" + createSession(user) : "",
        },
        body: body && JSON.stringify(body),
      }),
    );
  try {
    assert.equal((await call("GET", null)).status, 401);
    const note = { id: randomUUID(), text: "  בדיקת טבלה  " };
    assert.equal(
      (await call("POST", "office", { ...note, author: "or" })).status,
      400,
    );
    const writes = await Promise.all([
      call("POST", "office", note),
      call("POST", "or", { id: randomUUID(), text: "הערה נוספת" }),
    ]);
    assert.ok(writes.every((r) => r.status === 201));
    const rows = (await (await call("POST", "office", note)).json()).notes;
    assert.equal(rows.length, 2);
    assert.deepEqual(
      rows.find((n: { id: string }) => n.id === note.id),
      { id: note.id, text: "בדיקת טבלה", author: "office", status: "חדש" },
    );
    const update = { id: note.id, status: "בטיפול", previous: "חדש" };
    assert.equal((await call("PATCH", "office", update)).status, 403);
    assert.equal((await call("PATCH", "or", update)).status, 200);
    assert.equal(
      (await call("PATCH", "or", { ...update, status: "טופל" })).status,
      409,
    );
    const shared = await (await call("GET", "office")).json();
    assert.equal(shared.canUpdate, false);
    assert.equal(
      shared.notes.find((n: { id: string }) => n.id === note.id).status,
      "בטיפול",
    );
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
});
