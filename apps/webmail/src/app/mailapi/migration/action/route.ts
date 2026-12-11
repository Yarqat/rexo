import { authed, json, readJson } from "@/lib/server/http";
import { internalApi } from "@/lib/server/internal-api";
import { pickAction } from "@/lib/server/migration";

/** Copy again, stop, finish, delete, or give a new password, for one of this mailbox's moves. */
export const POST = authed(async ({ request, session }) => {
  const { id, action, password } = pickAction(await readJson<unknown>(request, 5_000));
  const path = `/migrations/${id}`;
  if (action === "delete") return json(await internalApi(session.address, path, { method: "DELETE" }));
  if (action === "password") return json(await internalApi(session.address, path, { method: "PATCH", body: { password } }));
  return json(await internalApi(session.address, `${path}/${action}`, { method: "POST", body: {} }));
});
