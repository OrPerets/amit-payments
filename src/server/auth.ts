import {
  createHash,
  createHmac,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
export const SESSION_COOKIE = "amit_session";
export const SESSION_SECONDS = 8 * 60 * 60;

const usernameFormat = /^[a-z][a-z0-9_-]{0,31}$/;
const credentialFormat = /^[0-9a-f]{32}:[0-9a-f]{128}$/i;
const deriveKey = promisify<string, Buffer, number, Buffer>(scrypt);
const dummyCredential = "0".repeat(32) + ":" + "0".repeat(128);
const digest = (value: string) => createHash("sha256").update(value).digest();

function settings() {
  const secret = process.env.SESSION_SECRET ?? "";
  if (secret.length < 32) return null;
  try {
    const raw: unknown = JSON.parse(process.env.APP_USERS_JSON ?? "");
    if (!raw || Array.isArray(raw) || typeof raw !== "object") return null;
    const users = new Map<string, string>();
    for (const [name, credential] of Object.entries(raw)) {
      if (
        !usernameFormat.test(name) ||
        typeof credential !== "string" ||
        !credentialFormat.test(credential)
      )
        return null;
      users.set(name, credential.toLowerCase());
    }
    return users.size ? { users, secret } : null;
  } catch {
    return null;
  }
}
export const authConfigured = () => Boolean(settings());
export const configuredUsernames = () =>
  Array.from(settings()?.users.keys() ?? []);

export async function correctPassword(username: string, password: string) {
  const credential = settings()?.users.get(username);
  // Unknown names follow the same scrypt and constant-time comparison path.
  const [salt, expected] = (credential ?? dummyCredential).split(":");
  const actual = await deriveKey(password, Buffer.from(salt, "hex"), 64);
  return (
    timingSafeEqual(actual, Buffer.from(expected, "hex")) && Boolean(credential)
  );
}
function signature(payload: string, secret: string, credential: string) {
  return createHmac("sha256", secret)
    .update("named-session-v1\0")
    .update(credential)
    .update("\0")
    .update(payload)
    .digest("base64url");
}
export function createSession(username: string, now = Date.now()) {
  const auth = settings();
  const credential = auth?.users.get(username);
  if (!auth || !credential) throw new Error("החשבון אינו מוגדר");
  const payload = [
    username,
    Math.floor(now / 1000) + SESSION_SECONDS,
    randomBytes(24).toString("base64url"),
  ].join(".");
  return payload + "." + signature(payload, auth.secret, credential);
}
export function sessionUsername(
  value: string | undefined,
  now = Date.now(),
): string | null {
  if (!value || value.length > 130) return null;
  const match =
    /^([a-z][a-z0-9_-]{0,31})\.(\d{10,11})\.([A-Za-z0-9_-]{32})\.([A-Za-z0-9_-]{43})$/.exec(
      value,
    );
  if (!match) return null;
  const [, username, expires, nonce, mac] = match;
  const current = Math.floor(now / 1000);
  if (+expires <= current || +expires > current + SESSION_SECONDS) return null;
  const auth = settings();
  const credential = auth?.users.get(username);
  if (!auth || !credential) return null;
  const expected = signature(
    [username, expires, nonce].join("."),
    auth.secret,
    credential,
  );
  return timingSafeEqual(Buffer.from(mac), Buffer.from(expected))
    ? username
    : null;
}
export function validSession(value: string | undefined, now = Date.now()) {
  return sessionUsername(value, now) !== null;
}
export function requestSessionToken(request: Request) {
  return request.headers
    .get("cookie")
    ?.split(/;\s*/)
    .find((v) => v.startsWith(SESSION_COOKIE + "="))
    ?.slice(SESSION_COOKIE.length + 1);
}
export function authenticatedSession(request: Request) {
  const token = requestSessionToken(request);
  return token && validSession(token) ? token : null;
}
export async function requireSession(request: Request) {
  return authenticatedSession(request) !== null;
}
export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || request.headers.get("sec-fetch-site") === "cross-site")
    return false;
  try {
    if (process.env.APP_ORIGIN)
      return origin === new URL(process.env.APP_ORIGIN).origin;
    const url = new URL(request.url);
    const host = request.headers.get("host") || url.host;
    // Next.js may normalize 127.0.0.1 to localhost in request.url. Browsers set Host to the actual origin.
    if (
      !process.env.VERCEL &&
      !["127.0.0.1", "localhost", "[::1]"].includes(
        new URL("http://" + host).hostname,
      )
    )
      return false;
    return (
      origin === (process.env.VERCEL ? "https:" : url.protocol) + "//" + host
    );
  } catch {
    return false;
  }
}

type WindowCounter = { expires: number; count: number };
const counterStore = globalThis as typeof globalThis & {
  amitQuota?: Map<string, WindowCounter>;
};
const counters = (counterStore.amitQuota ??= new Map());
function take(key: string, max: number, duration: number) {
  const now = Date.now();
  for (const [k, v] of counters) if (v.expires <= now) counters.delete(k);
  const entry = counters.get(key);
  if (entry && entry.count >= max) return false;
  if (entry) entry.count++;
  else counters.set(key, { count: 1, expires: now + duration });
  return true;
}
export function allowLoginAttempt(request: Request) {
  // Vercel sets this header itself. Local mode uses a shared bucket.
  const address = process.env.VERCEL
    ? request.headers.get("x-vercel-forwarded-for")?.split(",")[0]
    : "local";
  const hour = 3_600_000;
  return (
    take("login-global", 150, hour) &&
    take("login-" + digest(address ?? "").toString("hex"), 12, 15 * 60_000)
  );
}
export async function consumeAnalysisQuota(request: Request) {
  const username = sessionUsername(requestSessionToken(request));
  if (!username) return false;
  const hour = 3_600_000;
  return (
    take("analysis-user-" + digest(username).toString("hex"), 4, hour) &&
    take("analysis-site", 16, hour)
  );
}
export async function readLoginCredentials(
  req: Request,
): Promise<{ username: string; password: string } | null> {
  const limit = 2048;
  if (
    !req.headers.get("content-type")?.startsWith("application/json") ||
    !req.body ||
    Number(req.headers.get("content-length")) > limit
  )
    return null;
  const reader = req.body.getReader();
  let count = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      count += value.byteLength;
      if (count > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (
      typeof data?.username !== "string" ||
      typeof data?.password !== "string" ||
      data.password.length > 512
    )
      return null;
    const username = data.username.trim().toLowerCase();
    return usernameFormat.test(username) && data.password.length > 0
      ? { username, password: data.password }
      : null;
  } catch {
    return null;
  }
}
