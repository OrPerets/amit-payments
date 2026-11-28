import { NextResponse } from "next/server";
import { sameOrigin, SESSION_COOKIE } from "@/server/auth";
export async function POST(req: Request) {
  if (!sameOrigin(req))
    return NextResponse.json(
      { error: "מקור הבקשה אינו מאושר." },
      { status: 403 },
    );
  const res = NextResponse.json(
    { ok: true },
    { headers: { "Cache-Control": "no-store" } },
  );
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
