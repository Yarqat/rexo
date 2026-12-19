import { HttpError } from "./errors";

/**
 * Checks what the "Move my mail here" screen sends before it goes on to the
 * API (/api/v1/internal/migrations), which checks everything again. Only the
 * fields the API knows are passed on.
 */

export const MIGRATION_ACTIONS = ["run", "cancel", "finish", "delete", "password"] as const;
export type MigrationAction = (typeof MIGRATION_ACTIONS)[number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface MigrationSourceInput {
  provider: string;
  host: string;
  port: number;
  tls: "imaps" | "starttls";
  username: string;
  password: string;
  listPrefix?: string;
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw new HttpError(400, "invalid_request", "Some details are missing.", { [`source.${field}`]: "This is required." });
  }
  return value;
}

export function pickSource(raw: unknown): MigrationSourceInput {
  if (typeof raw !== "object" || raw === null) throw new HttpError(400, "invalid_request", "The old provider's details are missing.");
  const s = raw as Record<string, unknown>;
  const port = typeof s.port === "number" ? s.port : Number(s.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new HttpError(400, "invalid_request", "Enter a port number.", { "source.port": "Enter a port number." });
  }
  if (s.tls !== "imaps" && s.tls !== "starttls") {
    throw new HttpError(400, "invalid_request", "Choose the encryption.", { "source.tls": "Choose the encryption." });
  }
  const listPrefix = typeof s.listPrefix === "string" && s.listPrefix.trim() ? s.listPrefix.trim().slice(0, 100) : undefined;
  return {
    provider: text(s.provider, "provider", 20),
    host: text(s.host, "host", 253).trim(),
    port,
    tls: s.tls,
    username: text(s.username, "username", 320).trim(),
    password: text(s.password, "password", 1024),
    ...(listPrefix ? { listPrefix } : {}),
  };
}

export function pickAction(raw: unknown): { id: string; action: MigrationAction; password?: string } {
  const body = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (typeof body.id !== "string" || !UUID_RE.test(body.id)) throw new HttpError(404, "not_found", "That move was not found. It may have been deleted.");
  if (!MIGRATION_ACTIONS.includes(body.action as MigrationAction)) throw new HttpError(400, "invalid_request", "That is not something a move can do.");
  const action = body.action as MigrationAction;
  if (action === "password") {
    if (typeof body.password !== "string" || !body.password || body.password.length > 1024) {
      throw new HttpError(400, "invalid_request", "Enter the new password.", { password: "Enter the new password." });
    }
    return { id: body.id, action, password: body.password };
  }
  return { id: body.id, action };
}
