import "server-only";
import { after } from "next/server";
import { setTimeout as delay } from "node:timers/promises";
import { runStore } from "@/server/analysis-run-store";
import {
  authenticatedSession,
  sameOrigin,
  consumeAnalysisQuota,
} from "@/server/auth";
import { createProvider, settings } from "@/ai/provider";
import { analyze, type AnalysisEvent, type Progress } from "@/ai/workflow";
import { MAX_PAIR_BYTES, MAX_REQUEST_BYTES } from "@/ai/documents";
import { AnalysisError, publicError } from "@/ai/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function fail(message: string, status: number) {
  return Response.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}
async function readFiles(request: Request) {
  const contentType = request.headers.get("content-type");
  if (!request.body || !contentType?.startsWith("multipart/form-data;"))
    throw new AnalysisError("נדרשת העלאה של שני קבצים.", 400);
  if (Number(request.headers.get("content-length")) > MAX_REQUEST_BYTES)
    throw new AnalysisError("גודל הבקשה חורג מ־4 MB.", 413);
  const reader = request.body.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_REQUEST_BYTES) {
        await reader.cancel();
        throw new AnalysisError("גודל הבקשה חורג מהמגבלה.", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  let data: FormData;
  try {
    data = await new Response(Buffer.concat(chunks), {
      headers: { "content-type": contentType },
    }).formData();
  } catch {
    throw new AnalysisError("לא ניתן לפענח את העלאת הקבצים.", 400);
  }
  if (data.getAll("consent").length !== 1 || data.get("consent") !== "true")
    throw new AnalysisError("נדרש אישור מפורש להעברת הקבצים ל־OpenAI.", 400);
  const bank = data.get("bank"),
    collection = data.get("collection");
  if (
    data.getAll("bank").length !== 1 ||
    data.getAll("collection").length !== 1 ||
    !(bank instanceof File) ||
    !(collection instanceof File)
  ) {
    throw new AnalysisError("יש לבחור תדפיס בנק ודוח גבייה.", 400);
  }
  if (
    !bank.size ||
    !collection.size ||
    bank.size + collection.size > MAX_PAIR_BYTES
  )
    throw new AnalysisError(
      "יש לבחור שני קבצים שאינם ריקים ובגודל כולל של עד 4 MB.",
      413,
    );
  if (![bank, collection].every((f) => /\.(pdf|csv|xlsx)$/i.test(f.name)))
    throw new AnalysisError("הפורמטים הנתמכים הם PDF, XLSX ו־CSV.", 415);
  return { bank, collection };
}

type Files = Awaited<ReturnType<typeof readFiles>>;
type Store = ReturnType<typeof runStore>;
const deadlineMs = 285_000;
const timeoutMessage =
  "משך העיבוד חרג מהמגבלה. יש לבחור תקופה קצרה יותר ולנסות שוב.";
const unavailable = "שירות המעקב אחר הניתוח אינו זמין כרגע.";
const responseHeaders = { "Cache-Control": "private, no-store, no-transform" };

function createRun(
  { bank, collection }: Files,
  startedAt: number,
  connection?: AbortSignal,
) {
  const stop = new AbortController();
  const deadline = AbortSignal.timeout(
    Math.max(1, deadlineMs - (Date.now() - startedAt)),
  );
  const signal = AbortSignal.any(
    connection ? [stop.signal, deadline, connection] : [stop.signal, deadline],
  );
  const provider = createProvider(settings(), signal);
  const snapshot = () => ({
    elapsedMs: Date.now() - startedAt,
    usage: { ...provider.usage },
  });
  const progressEvent = (progress: Progress): AnalysisEvent => ({
    type: "progress",
    ...progress,
    startedAt,
    ...snapshot(),
  });
  return {
    stop,
    signal,
    initial: progressEvent({
      stage: "prepare",
      message: "בדיקת הקבצים",
      completed: 0,
      total: 1,
    }),
    async execute(
      progress: (event: AnalysisEvent) => void,
    ): Promise<AnalysisEvent> {
      try {
        signal.throwIfAborted();
        const analysis = await analyze(
          bank,
          collection,
          provider,
          signal,
          (p) => progress(progressEvent(p)),
        );
        return { type: "result", analysis, ...snapshot() };
      } catch (error) {
        return {
          type: "error",
          message: deadline.aborted ? timeoutMessage : publicError(error),
          ...snapshot(),
        };
      }
    },
  };
}
type Run = ReturnType<typeof createRun>;

// Older clients consume the POST response directly and cancel by closing that stream.
function streamResponse(run: Run) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (event: AnalysisEvent) => {
        if (!run.stop.signal.aborted)
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      try {
        write(await run.execute(write));
      } finally {
        if (!run.stop.signal.aborted) controller.close();
      }
    },
    cancel() {
      run.stop.abort();
    },
  });
  return new Response(stream, {
    headers: {
      ...responseHeaders,
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "X-Accel-Buffering": "no",
    },
  });
}

function statusResponse(event: AnalysisEvent) {
  if (
    event.type === "progress" &&
    event.startedAt &&
    Date.now() > event.startedAt + (maxDuration + 30) * 1000
  ) {
    // A terminated invocation cannot publish another update.
    return Response.json(
      {
        type: "error",
        message: timeoutMessage,
        elapsedMs: event.elapsedMs,
        usage: event.usage,
      },
      { headers: responseHeaders },
    );
  }
  if (event.type === "result") {
    // Stream the private JSON body so larger reports can also be retrieved.
    const body = new Blob([JSON.stringify(event)]).stream();
    return new Response(body, {
      headers: {
        ...responseHeaders,
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  }
  return Response.json(event, {
    status: event.type === "progress" ? 202 : 200,
    headers: responseHeaders,
  });
}

async function watchCancellation(run: Run, store: Store) {
  while (!run.signal.aborted) {
    await delay(3000, undefined, { signal: run.signal }).catch(() => {});
    if (run.signal.aborted) return;
    // An unavailable cache is not evidence that the user cancelled.
    if (await store.isCancelled().catch(() => false)) run.stop.abort();
  }
}

async function finishRun(run: Run, store: Store) {
  const watcher = watchCancellation(run, store);
  let pending = Promise.resolve();
  let lastStage = "prepare";
  try {
    if (await store.isCancelled().catch(() => false)) return;
    const terminal = await run.execute((event) => {
      if (event.type !== "progress" || event.stage === lastStage) return;
      lastStage = event.stage;
      // Keep stage writes ordered, and let a missed progress update heal on completion.
      pending = pending.then(() => store.write(event)).catch(() => {});
    });
    await pending;
    for (let attempt = 0; ; attempt++) {
      try {
        await store.write(terminal);
        break;
      } catch (error) {
        if (attempt === 2) throw error;
        await delay(250 * (attempt + 1));
      }
    }
  } catch {
    // Provider or cache exceptions can contain private data.
    console.error("Unable to publish the reconciliation run status.");
  } finally {
    run.stop.abort();
    await watcher;
  }
}

const admitting = new Map<string, Promise<AnalysisEvent>>();
async function acceptRun(request: Request, store: Store, startedAt: number) {
  const previous = await store.read();
  if (previous) return previous;
  const files = await readFiles(request);
  if (await store.isCancelled()) throw new AnalysisError("הניתוח הופסק.", 410);
  const run = createRun(files, startedAt);
  if (!(await consumeAnalysisQuota(request)))
    throw new AnalysisError(
      "מכסת הניתוחים השעתית מוצתה. יש לנסות שוב מאוחר יותר.",
      429,
    );
  await store.write(run.initial);
  // Next.js registers the worker with the invocation lifetime, independently
  // of the browser connection. All access checks and file reads precede the ACK.
  after(() => finishRun(run, store));
  return run.initial;
}

function tokenFrom(request: Request) {
  const token = request.headers.get("X-Analysis-Run");
  if (!token || !/^[a-f0-9]{64}$/.test(token))
    throw new AnalysisError("מזהה הניתוח אינו תקין.", 400);
  return token;
}
function requestFailure(error: unknown) {
  return error instanceof AnalysisError
    ? fail(error.message, error.status)
    : fail(unavailable, 503);
}

export async function POST(request: Request) {
  const session = authenticatedSession(request);
  if (!session) return fail("פג תוקף ההתחברות. יש להתחבר מחדש.", 401);
  if (!sameOrigin(request)) return fail("מקור הבקשה אינו מורשה.", 403);
  const startedAt = Date.now();
  try {
    if (!request.headers.has("X-Analysis-Run")) {
      const run = createRun(
        await readFiles(request),
        startedAt,
        request.signal,
      );
      if (!(await consumeAnalysisQuota(request)))
        throw new AnalysisError(
          "מכסת הניתוחים השעתית מוצתה. יש לנסות שוב מאוחר יותר.",
          429,
        );
      return streamResponse(run);
    }
    const token = tokenFrom(request);
    const admissionKey = session + ":" + token;
    let admission = admitting.get(admissionKey);
    if (!admission) {
      admission = acceptRun(
        request,
        runStore(session, token),
        startedAt,
      ).finally(() => admitting.delete(admissionKey));
      admitting.set(admissionKey, admission);
    }
    return statusResponse(await admission);
  } catch (error) {
    return requestFailure(error);
  }
}

export async function GET(request: Request) {
  const session = authenticatedSession(request);
  if (!session) return fail("פג תוקף ההתחברות. יש להתחבר מחדש.", 401);
  try {
    const event = await runStore(session, tokenFrom(request)).read();
    return event
      ? statusResponse(event)
      : fail("הניתוח לא נמצא או שפג תוקפו.", 404);
  } catch (error) {
    return requestFailure(error);
  }
}

export async function DELETE(request: Request) {
  const session = authenticatedSession(request);
  if (!session) return fail("פג תוקף ההתחברות. יש להתחבר מחדש.", 401);
  if (!sameOrigin(request)) return fail("מקור הבקשה אינו מורשה.", 403);
  try {
    await runStore(session, tokenFrom(request)).cancel();
    return new Response(null, { status: 204, headers: responseHeaders });
  } catch (error) {
    return requestFailure(error);
  }
}
