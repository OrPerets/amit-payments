import { cookies } from "next/headers";
import { ReconciliationApp } from "@/components/reconciliation-app";
import { authConfigured, SESSION_COOKIE, validSession } from "@/server/auth";
export const dynamic = "force-dynamic";
export default async function Home() {
  const jar = await cookies();
  return (
    <ReconciliationApp
      authenticated={validSession(jar.get(SESSION_COOKIE)?.value)}
      authConfigured={authConfigured()}
      aiConfigured={Boolean(process.env.OPENAI_API_KEY?.trim())}
    />
  );
}
