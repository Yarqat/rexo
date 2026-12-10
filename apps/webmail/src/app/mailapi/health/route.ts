import { json } from "@/lib/server/http";
import { redis } from "@/lib/server/redis";

export const dynamic = "force-dynamic";

/** For the container health check. Says nothing about any mailbox. */
export async function GET(): Promise<Response> {
  try {
    await redis().ping();
    return json({ status: "ok" });
  } catch {
    return json({ status: "degraded", detail: "Redis is not reachable." }, 503);
  }
}
