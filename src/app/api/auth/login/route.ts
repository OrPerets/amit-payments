import { NextResponse } from "next/server";
import {
  allowLoginAttempt,
  authConfigured,
  correctPassword,
  createSession,
  readLoginCredentials,
  sameOrigin,
  SESSION_COOKIE,
  SESSION_SECONDS,
} from "@/server/auth";
export const runtime = "nodejs";
const error = (message: string, status: number) =>
  NextResponse.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
export async function POST(request: Request) {
  if (!sameOrigin(request)) return error("מקור הבקשה אינו מאושר.", 403);
  if (!authConfigured()) return error("הגישה הפרטית טרם הוגדרה בשרת.", 503);
  if (!allowLoginAttempt(request))
    return error("בוצעו ניסיונות כניסה רבים מדי. נסו שוב מאוחר יותר.", 429);
  const credentials = await readLoginCredentials(request);
  if (credentials === null) return error("לא ניתן לקרוא את בקשת הכניסה.", 400);
  if (!(await correctPassword(credentials.username, credentials.password)))
    return error("שם המשתמש או הסיסמה שגויים.", 401);
  const response = NextResponse.json(
    { ok: true, username: credentials.username },
    { headers: { "Cache-Control": "no-store" } },
  );
  response.cookies.set(SESSION_COOKIE, createSession(credentials.username), {
    httpOnly: true,
    secure:
      Boolean(process.env.VERCEL) ||
      new URL(process.env.APP_ORIGIN || request.url).protocol === "https:",
    sameSite: "strict",
    path: "/",
    maxAge: SESSION_SECONDS,
  });
  return response;
}
