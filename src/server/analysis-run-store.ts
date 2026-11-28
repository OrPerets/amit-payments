import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
} from "node:crypto";
import { promisify } from "node:util";
import { deflateRaw, inflateRaw } from "node:zlib";
import { getCache, type RuntimeCache } from "@vercel/functions";
import type { AnalysisEvent } from "@/ai/workflow";

type Cache = Pick<RuntimeCache, "get" | "set" | "delete">;
const compress = promisify(deflateRaw);
const decompress = promisify(inflateRaw);
const ttlSeconds = 30 * 60;
const chunkSize = 1_250_000; // Base64 characters, with headroom below the 2 MB cache limit.
const maxEventBytes = 64 * 1024 * 1024;
const maxChunks = Math.ceil((maxEventBytes * 1.4) / chunkSize);
const unavailable = () =>
  new Error("Temporary analysis storage is unavailable.");

// Retain the local cache across Next.js route bundles and dev reloads.
type LocalEntry = { value: string; expires: number; timer: NodeJS.Timeout };
type LocalState = { entries: Map<string, LocalEntry>; bytes: number };
function localCache(): Cache {
  const shared = globalThis as typeof globalThis & {
    amitLocalRunCache?: LocalState;
  };
  const state = (shared.amitLocalRunCache ??= { entries: new Map(), bytes: 0 });
  function remove(key: string) {
    const old = state.entries.get(key);
    if (!old) return;
    clearTimeout(old.timer);
    state.bytes -= old.value.length;
    state.entries.delete(key);
  }
  return {
    async get(key) {
      const entry = state.entries.get(key);
      if (entry && entry.expires <= Date.now()) remove(key);
      return state.entries.get(key)?.value ?? null;
    },
    async set(key, value, options) {
      if (typeof value !== "string") throw unavailable();
      const oldLength = state.entries.get(key)?.value.length ?? 0;
      if (
        (!state.entries.has(key) && state.entries.size >= 16384) ||
        state.bytes - oldLength + value.length > 96 * 1024 * 1024
      )
        throw unavailable();
      remove(key);
      const ms = (options?.ttl ?? ttlSeconds) * 1000;
      const timer = setTimeout(() => remove(key), ms);
      timer.unref();
      state.entries.set(key, { value, expires: Date.now() + ms, timer });
      state.bytes += value.length;
    },
    async delete(key) {
      remove(key);
    },
  };
}

function cacheForRuntime(): Cache {
  if (!process.env.VERCEL) return localCache();
  const hosted = getCache({
    namespace: "amit-runs-v1",
    // The SDK default is a 32-bit hash. These keys already contain a 256-bit HMAC.
    keyHashFunction: (key) => key,
  });
  // getCache resolves the backing implementation on each operation. Check the
  // current context then too, including inside the route's after() callback.
  function shared() {
    requireSharedCache();
    return hosted;
  }
  return {
    get: (key) => shared().get(key),
    set: (key, value, options) => shared().set(key, value, options),
    delete: (key) => shared().delete(key),
  };
}

function requireSharedCache() {
  // The pinned SDK silently falls back to a per-instance Map if its injected
  // request cache is absent. Only use the shared runtime binding in Functions.
  const requestContext = Symbol.for("@vercel/request-context");
  const globals = globalThis as typeof globalThis & {
    [requestContext]?: { get?: () => { cache?: RuntimeCache } | undefined };
  };
  if (!globals[requestContext]?.get?.()?.cache) {
    // The SDK also supports a remote endpoint. Validate that it can select
    // the hosted backend without dropping through to its local fallback.
    if (
      !process.env.RUNTIME_CACHE_ENDPOINT ||
      !process.env.RUNTIME_CACHE_HEADERS ||
      process.env.RUNTIME_CACHE_DISABLE_BUILD_CACHE === "true"
    )
      throw unavailable();
    try {
      const headers = JSON.parse(process.env.RUNTIME_CACHE_HEADERS);
      if (
        !headers ||
        typeof headers !== "object" ||
        Array.isArray(headers) ||
        !process.env.RUNTIME_CACHE_ENDPOINT.startsWith("https://")
      )
        throw unavailable();
    } catch {
      throw unavailable();
    }
  }
}

type Manifest = { revision: string; count: number; expires: number };

export function runStore(session: string, token: string) {
  if (!session || !/^[a-f\d]{64}$/i.test(token))
    throw new Error("Invalid analysis handle.");
  const root = createHmac("sha256", Buffer.from(token, "hex"))
    .update("amit-analysis-v1\0")
    .update(session)
    .digest();
  const prefix = createHmac("sha256", root).update("namespace").digest("hex");
  const key = createHmac("sha256", root).update("aes-key").digest();
  const head = prefix + "-head";
  const cancelled = prefix + "-cancelled";
  const cache = cacheForRuntime();
  const partKey = (revision: string, i: number) => `${prefix}-${revision}-${i}`;

  function seal(data: Buffer, purpose: string) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(purpose));
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString(
      "base64",
    );
  }
  function open(value: string, purpose: string) {
    const data = Buffer.from(value, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAAD(Buffer.from(purpose));
    cipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
  }
  async function verifiedSet(cacheKey: string, value: string, expires: number) {
    const ttl = Math.ceil((expires - Date.now()) / 1000);
    if (ttl <= 0) throw unavailable();
    await cache.set(cacheKey, value, { ttl, name: "" });
    if ((await cache.get(cacheKey)) === value) return;
    // A backend write can resolve even on failure. Allow a brief visibility delay.
    await new Promise((resolve) => setTimeout(resolve, 60));
    if ((await cache.get(cacheKey)) !== value) throw unavailable();
  }
  function manifest(value: string): Manifest {
    const m: Manifest = JSON.parse(open(value.slice(1), "manifest").toString());
    if (
      !/^[a-f\d]{32}$/.test(m.revision) ||
      !Number.isInteger(m.count) ||
      m.count < 1 ||
      m.count > maxChunks ||
      !Number.isSafeInteger(m.expires)
    )
      throw unavailable();
    return m;
  }
  async function removeParts(m: Manifest) {
    await Promise.all(
      Array.from({ length: m.count }, (_, i) =>
        cache.delete(partKey(m.revision, i)),
      ),
    );
  }
  async function isCancelled() {
    const value = await cache.get(cancelled);
    return typeof value === "string" && Number(value) > Date.now();
  }
  async function cancel() {
    const expires = Date.now() + ttlSeconds * 1000;
    await verifiedSet(cancelled, String(expires), expires);
    const old = await cache.get(head);
    await cache.delete(head);
    if (typeof old === "string" && old.startsWith("C"))
      await removeParts(manifest(old));
    if ((await cache.get(head)) != null) {
      await cache.delete(head);
      if ((await cache.get(head)) != null) throw unavailable();
    }
  }
  async function read(): Promise<AnalysisEvent | null> {
    if (await isCancelled()) return null;
    const stored = await cache.get(head);
    if (stored == null) return null;
    if (typeof stored !== "string") throw unavailable();
    let payload: string;
    if (stored.startsWith("D")) {
      payload = stored.slice(1);
    } else if (stored.startsWith("C")) {
      const m = manifest(stored);
      if (m.expires <= Date.now()) return null;
      const parts = await Promise.all(
        Array.from({ length: m.count }, (_, i) =>
          cache.get(partKey(m.revision, i)),
        ),
      );
      if (parts.some((p) => typeof p !== "string")) {
        if (await isCancelled()) return null;
        throw unavailable(); // Partial eviction must not masquerade as completion.
      }
      payload = parts.join("");
    } else throw unavailable();
    const json = await decompress(open(payload, "event"), {
      maxOutputLength: maxEventBytes,
    });
    const decoded: { expires: number; event: AnalysisEvent } = JSON.parse(
      json.toString(),
    );
    return decoded.expires > Date.now() && !(await isCancelled())
      ? decoded.event
      : null;
  }
  async function write(event: AnalysisEvent) {
    if (await isCancelled()) return;
    const expires = Date.now() + ttlSeconds * 1000;
    const data = Buffer.from(JSON.stringify({ expires, event }));
    if (data.length > maxEventBytes) throw unavailable();
    const payload = seal(await compress(data), "event");
    let next = "D" + payload;
    let retainParts = false;
    let parts: Manifest | null = null;
    try {
      if (payload.length > chunkSize) {
        parts = {
          revision: randomBytes(16).toString("hex"),
          count: Math.ceil(payload.length / chunkSize),
          expires,
        };
        for (let i = 0; i < parts.count; i++) {
          if (await isCancelled()) return;
          await verifiedSet(
            partKey(parts.revision, i),
            payload.slice(i * chunkSize, (i + 1) * chunkSize),
            expires,
          );
        }
        next = "C" + seal(Buffer.from(JSON.stringify(parts)), "manifest");
      }
      if (await isCancelled()) return;
      // From this point the new pointer may be visible even if its readback
      // fails. Keep those parts until expiry so readers can still finish.
      retainParts = true;
      await verifiedSet(head, next, expires);
      if (await isCancelled()) {
        retainParts = false;
        await cache.delete(head);
      }
    } finally {
      if (parts && !retainParts) await removeParts(parts);
    }
  }
  return { read, write, isCancelled, cancel };
}
