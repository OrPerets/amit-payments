import "server-only";
import {
  requireSession,
  sameOrigin,
  consumeAnalysisQuota,
} from "@/server/auth";
import { createProvider, settings } from "@/ai/provider";
import { analyze, type AnalysisEvent } from "@/ai/workflow";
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

export async function POST(request: Request) {
  if (!(await requireSession(request)))
    return fail("פג תוקף ההתחברות. יש להתחבר מחדש.", 401);
  if (!sameOrigin(request)) return fail("מקור הבקשה אינו מורשה.", 403);
  const start = Date.now();
  const stop = new AbortController();
  const deadline = AbortSignal.timeout(285000);
  const signal = AbortSignal.any([request.signal, deadline, stop.signal]);
  try {
    const { bank, collection } = await readFiles(request);
    const provider = createProvider(settings(), signal);
    if (!(await consumeAnalysisQuota(request)))
      return fail("מכסת הניתוחים השעתית מוצתה. יש לנסות שוב מאוחר יותר.", 429);
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const write = (event: AnalysisEvent) => {
          if (!request.signal.aborted && !stop.signal.aborted)
            controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        };
        const snapshot = () => ({
          elapsedMs: Date.now() - start,
          usage: { ...provider.usage },
        });
        void (async () => {
          try {
            const analysis = await analyze(
              bank,
              collection,
              provider,
              signal,
              (progress) =>
                write({ type: "progress", ...progress, ...snapshot() }),
            );
            write({ type: "result", analysis, ...snapshot() });
          } catch (error) {
            write({
              type: "error",
              message: deadline.aborted
                ? "משך העיבוד חרג מהמגבלה. יש לבחור תקופה קצרה יותר ולנסות שוב."
                : publicError(error),
              ...snapshot(),
            });
          } finally {
            stop.abort();
            try {
              controller.close();
            } catch {
              /* reader has already disconnected */
            }
          }
        })();
      },
      cancel() {
        stop.abort();
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        "X-Content-Type-Options": "nosniff",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    stop.abort();
    return fail(
      publicError(error),
      error instanceof AnalysisError ? error.status : 503,
    );
  }
}
