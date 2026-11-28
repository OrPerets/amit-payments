import { z } from "zod";
import {
  sessionUsername,
  requestSessionToken,
  sameOrigin,
} from "@/server/auth";
import {
  changeFeedback,
  FeedbackConflict,
  listFeedback,
} from "@/server/feedback";
import { feedbackStatuses } from "@/lib/feedback";
import { ACCOUNT_OPTIONS } from "@/lib/account-names";
export const runtime = "nodejs";
const create = z.strictObject({
  id: z.uuid(),
  text: z.string().trim().min(1).max(2000),
});
const edit = z.strictObject({
  id: z.uuid(),
  previous: z.enum(feedbackStatuses),
  status: z.enum(feedbackStatuses),
});
const reply = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
async function handle(req: Request) {
  const username = sessionUsername(requestSessionToken(req));
  if (!ACCOUNT_OPTIONS.some((a) => a.username === username) || !username)
    return reply({ error: "יש להיכנס מחדש לחשבון." }, 401);
  const canUpdate = username === "or";
  try {
    if (req.method === "GET")
      return reply({ notes: await listFeedback(), canUpdate });
    if (!sameOrigin(req))
      return reply({ error: "מקור הבקשה אינו מאושר." }, 403);
    if (req.method === "PATCH" && !canUpdate)
      return reply({ error: "רק אור יכול לעדכן סטטוס." }, 403);
    const body = await req.json().catch(() => null);
    if (req.method === "POST") {
      const parsed = create.safeParse(body);
      if (!parsed.success)
        return reply({ error: "יש להזין הערה באורך של עד 2,000 תווים." }, 400);
      return reply(
        {
          notes: await changeFeedback({
            note: { ...parsed.data, author: username, status: "חדש" },
          }),
          canUpdate,
        },
        201,
      );
    }
    const parsed = edit.safeParse(body);
    if (!parsed.success) return reply({ error: "סטטוס לא תקין." }, 400);
    return reply({ notes: await changeFeedback(parsed.data), canUpdate });
  } catch (error) {
    if (error instanceof FeedbackConflict)
      return reply({ error: error.message }, 409);
    return reply({ error: "לא ניתן לגשת לטבלת ההערות כרגע. נסו שוב." }, 503);
  }
}
export { handle as GET, handle as POST, handle as PATCH };
