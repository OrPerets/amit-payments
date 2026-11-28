import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, scryptSync } from "node:crypto";
import {
  createSession,
  validSession,
  SESSION_SECONDS,
  sameOrigin,
  requireSession,
  correctPassword,
  readLoginCredentials,
  sessionUsername,
  consumeAnalysisQuota,
  authConfigured,
  configuredUsernames,
} from "../src/server/auth";

function verifier(password: string) {
  const salt = randomBytes(16);
  return (
    salt.toString("hex") + ":" + scryptSync(password, salt, 64).toString("hex")
  );
}
const fixture = {
  amber: verifier("test-only-first"),
  teal: verifier("test-only-second"),
};
const cookieRequest = (token: string) =>
  new Request("http://localhost", {
    headers: { cookie: "amit_session=" + token },
  });

async function withFixture(run: () => Promise<void>) {
  const previous = [process.env.APP_USERS_JSON, process.env.SESSION_SECRET];
  process.env.APP_USERS_JSON = JSON.stringify(fixture);
  process.env.SESSION_SECRET = "test-session-key-".repeat(3);
  try {
    await run();
  } finally {
    ["APP_USERS_JSON", "SESSION_SECRET"].forEach((name, i) => {
      if (previous[i] === undefined) delete process.env[name];
      else process.env[name] = previous[i];
    });
  }
}
test("named accounts verify independent salted passwords and reject incomplete configuration", () =>
  withFixture(async () => {
    assert.ok(authConfigured());
    assert.deepEqual(configuredUsernames(), ["amber", "teal"]);
    assert.ok(await correctPassword("amber", "test-only-first"));
    assert.ok(await correctPassword("teal", "test-only-second"));
    assert.equal(await correctPassword("amber", "test-only-second"), false);
    assert.equal(await correctPassword("absent", "test-only-first"), false);
    process.env.APP_USERS_JSON = JSON.stringify({ amber: "invalid" });
    assert.equal(authConfigured(), false);
    assert.deepEqual(configuredUsernames(), []);
  }));
test("cookie binds account identity, password version and expiration", () =>
  withFixture(async () => {
    const now = Date.now();
    const token = createSession("amber", now);
    const other = createSession("teal", now);
    assert.equal(sessionUsername(token, now), "amber");
    assert.ok(await requireSession(cookieRequest(token)));
    assert.equal(validSession(token, now + SESSION_SECONDS * 1000), false);
    assert.equal(validSession(token.replace(/^amber/, "teal"), now), false);
    assert.equal(
      validSession(token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"), now),
      false,
    );
    process.env.APP_USERS_JSON = JSON.stringify({
      ...fixture,
      amber: verifier("rotated-test-only"),
    });
    assert.equal(validSession(token, now), false);
    assert.ok(validSession(other, now));
    process.env.APP_USERS_JSON = JSON.stringify({ amber: fixture.amber });
    assert.equal(validSession(other, now), false);
  }));
test("analysis quota is shared by sessions of the same account", () =>
  withFixture(async () => {
    for (let i = 0; i < 4; i++)
      assert.ok(
        await consumeAnalysisQuota(cookieRequest(createSession("amber"))),
      );
    assert.equal(
      await consumeAnalysisQuota(cookieRequest(createSession("amber"))),
      false,
    );
    assert.ok(await consumeAnalysisQuota(cookieRequest(createSession("teal"))));
  }));
test("origin and body limits protect login", async () => {
  const url = process.env.APP_ORIGIN || "http://localhost";
  assert.ok(
    sameOrigin(new Request(url, { headers: { origin: new URL(url).origin } })),
  );
  assert.equal(
    sameOrigin(
      new Request(url, { headers: { origin: "https://example.invalid" } }),
    ),
    false,
  );
  assert.equal(sameOrigin(new Request(url)), false);
  if (!process.env.APP_ORIGIN)
    assert.ok(
      sameOrigin(
        new Request("http://localhost:3794", {
          headers: { host: "127.0.0.1:3794", origin: "http://127.0.0.1:3794" },
        }),
      ),
    );
  const jsonRequest = (data: object) =>
    new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    });
  assert.deepEqual(
    await readLoginCredentials(
      jsonRequest({ username: " AMBER ", password: "keep case" }),
    ),
    { username: "amber", password: "keep case" },
  );
  assert.equal(
    await readLoginCredentials(jsonRequest({ password: "only" })),
    null,
  );
  const req = new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "a".repeat(3000) }),
  });
  assert.equal(await readLoginCredentials(req), null);
});
