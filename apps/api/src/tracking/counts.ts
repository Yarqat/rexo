import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../infra/prisma.service';

type Db = PrismaService | Prisma.TransactionClient;

export interface TrackingCounts {
  opens: number;
  /** Opens from distinct networks. */
  uniqueOpens: number;
  clicks: number;
  firstOpenAt: Date | null;
  lastEventAt: Date | null;
}

export const NO_COUNTS: TrackingCounts = { opens: 0, uniqueOpens: 0, clicks: 0, firstOpenAt: null, lastEventAt: null };

interface Row {
  id: string;
  opens: number;
  uniqueOpens: number;
  clicks: number;
  firstOpenAt: Date | null;
  lastEventAt: Date | null;
}

/** Counts per tracking message id, in one query. Messages without events are absent from the map. */
export async function countsFor(db: Db, trackingMessageIds: string[]): Promise<Map<string, TrackingCounts>> {
  const out = new Map<string, TrackingCounts>();
  if (trackingMessageIds.length === 0) return out;
  const rows = await db.$queryRaw<Row[]>`
    SELECT "tracking_message_id"::text AS "id",
           (count(*) FILTER (WHERE "kind" = 'open'))::int AS "opens",
           (count(DISTINCT "network_hash") FILTER (WHERE "kind" = 'open'))::int AS "uniqueOpens",
           (count(*) FILTER (WHERE "kind" = 'click'))::int AS "clicks",
           min("at") FILTER (WHERE "kind" = 'open') AS "firstOpenAt",
           max("at") AS "lastEventAt"
    FROM "tracking_events"
    WHERE "tracking_message_id" = ANY(${trackingMessageIds}::uuid[])
    GROUP BY "tracking_message_id"`;
  for (const row of rows) {
    out.set(row.id, {
      opens: Number(row.opens),
      uniqueOpens: Number(row.uniqueOpens),
      clicks: Number(row.clicks),
      firstOpenAt: row.firstOpenAt,
      lastEventAt: row.lastEventAt,
    });
  }
  return out;
}
