import type { ConnectorEventsAck } from "@grasp-os/shared/connector-events";
import { env } from "cloudflare:workers";
import { beforeEach } from "vite-plus/test";

import { pumpConnectorEvents } from "../src/workflows/connector-events.ts";
import { triggeredRunsPerHour } from "../src/workflows/runs.ts";
import { connectDb } from "./test-env.ts";

/** Trigger `id` at its hourly limit: as many places taken in the last hour as it may. */
export const atHourlyLimit = async (id: string): Promise<void> => {
  await env.DB.prepare(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
      INSERT INTO trigger_hour_slots (trigger_id, event_key, taken_at)
      SELECT ?, 'filler-' || i, ? FROM n`
  )
    .bind(triggeredRunsPerHour, id, Date.now())
    .run();
};

/**
 * How core's minute settled an event it took, as its ack to connect says
 * (`ConnectorEventsAck`), or `untaken` when the minute took it not.
 */
export type Settlement = keyof ConnectorEventsAck | "untaken";

/** Each way core's ack settles an event it took. */
const settlements: readonly (keyof ConnectorEventsAck)[] = [
  "done",
  "failed",
  "triggered",
  "expired",
  "rejected",
];

/**
 * Empties connect's outbox before each test of the file that calls it, so
 * each test's minutes take its own events alone: the file's tests share
 * connect's database.
 */
export const ownOutbox = (): void => {
  beforeEach(async () => {
    await connectDb().prepare("DELETE FROM connector_events").run();
  });
};

/** The connection `event` names, if it names one. */
const connectionOf = (event: unknown): string | undefined => {
  if (typeof event !== "object" || event === null) {
    return undefined;
  }
  const connection: unknown = Reflect.get(event, "connection");
  return typeof connection === "string" ? connection : undefined;
};

/** Where and when an event is in connect's outbox (`outboxed`). */
export interface Outboxing {
  /** The connection it was read at: the event's own unless given. */
  connection?: string;
  /** When it is due: at once unless given. */
  retryAt?: number;
  /** When connect first read it: now unless given. */
  createdAt?: number;
  /** When core put its routing off, if it did. */
  triggeredAt?: number | null;
}

/**
 * `events` in connect's outbox, as a read keeps them, each under a key of
 * its own (a source, and an event's own ID), due in the order given:
 * their IDs there.
 */
export const outboxed = async (
  events: readonly unknown[],
  {
    connection,
    retryAt = 0,
    createdAt = Date.now(),
    triggeredAt = null,
  }: Outboxing = {}
): Promise<string[]> => {
  const ids = events.map(() => crypto.randomUUID());
  const db = connectDb();
  await db.batch(
    events.map((event, at) => {
      const connectionId = connection ?? connectionOf(event) ?? "";
      return db
        .prepare(
          "INSERT INTO connector_events (id, key, connection_id, event, attempts, retry_at, created_at, triggered_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)"
        )
        .bind(
          ids[at],
          JSON.stringify([`source-${connectionId}`, ids[at]]),
          connectionId,
          JSON.stringify(event),
          retryAt + at,
          createdAt,
          triggeredAt
        );
    })
  );
  return ids;
};

/** A minute's options: the env it runs on, and its clock. */
export interface MinuteOn {
  /** Core's env, or one a test steers: `env` unless given. */
  on?: Env;
  /** The minute's time: now unless given. */
  at?: Date;
}

/**
 * One minute of core's clock over connect's outbox, as it delivers
 * (`pumpConnectorEvents`), on `on`: connect's own take and ack, the
 * minute's telling connect who listens left out (a test's events are in
 * the outbox already, and connect reads no vendor for them). How it
 * settled each event it took, by its ID there.
 */
export const minute = async ({ on = env, at }: MinuteOn = {}): Promise<
  Map<string, Settlement>
> => {
  const settled = new Map<string, Settlement>();
  const connect = on.CONNECT;
  const told = new Proxy(connect, {
    get: (target, key): unknown => {
      if (key === "syncEventSources") {
        return async (): Promise<void> => {
          await Promise.resolve();
        };
      }
      if (key === "ackConnectorEvents") {
        return async (ack: ConnectorEventsAck): Promise<void> => {
          for (const settlement of settlements) {
            for (const id of ack[settlement]) {
              settled.set(id, settlement);
            }
          }
          await target.ackConnectorEvents(ack);
        };
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  await pumpConnectorEvents(
    new Proxy(on, {
      get: (target, key): unknown =>
        key === "CONNECT" ? told : Reflect.get(target, key),
    }),
    at
  );
  return settled;
};

/**
 * `event`, read by connect, delivered by the next minute (`minute`): how
 * that minute settled it.
 */
export const delivered = async (
  event: unknown,
  options: MinuteOn & Outboxing = {}
): Promise<Settlement> => {
  const [id = ""] = await outboxed([event], options);
  const settled = await minute(options);
  return settled.get(id) ?? "untaken";
};

/**
 * The minute once connect's wait before delivering again is over, for
 * every event in its outbox: each due now, as when its backoff passed.
 * How it settled each it took, in the order it took them.
 */
export const deliveredAgain = async (
  options: MinuteOn = {}
): Promise<Settlement[]> => {
  await connectDb().prepare("UPDATE connector_events SET retry_at = 0").run();
  const settled = await minute(options);
  return [...settled.values()];
};

/** What connect's outbox holds of `connectionId`: its events, those put off, and their attempts. */
export const outboxOf = async (connectionId: string) => {
  const row = await connectDb()
    .prepare(
      "SELECT COUNT(*) AS held, COUNT(triggered_at) AS putOff, COALESCE(SUM(attempts), 0) AS attempts FROM connector_events WHERE connection_id = ?"
    )
    .bind(connectionId)
    .first<{ held: number; putOff: number; attempts: number }>();
  return row ?? { held: 0, putOff: 0, attempts: 0 };
};
