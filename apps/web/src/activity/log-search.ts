import type { AuditActor } from "@grasp-os/shared/audit";
import {
  auditActionPrefixSchema,
  auditEventTypeSchema,
} from "@grasp-os/shared/audit-log";
import type { AuditEventType } from "@grasp-os/shared/audit-log";
import { identifierMaxLength } from "@grasp-os/shared/ids";
import { z } from "zod";

// Apart from audit-log.tsx, which the audit trail page's address reads with
// this before the page loads: the log's filters, its records and its
// export come with the page, not with the app.

/**
 * Who did it, as the trail's filter offers it: a kind of actor, or
 * `run`, a workflow run, which core records as Grasp itself (the system)
 * acting on a run (a `workflow_run` target). The `workflow` actor is an
 * App's own run, from before Apps stopped running workflows: older events.
 */
export type ByChoice = AuditActor["type"] | "run";

export const byChoices = [
  "person",
  "agent",
  "app",
  "run",
  "workflow",
  "staff",
  "system",
] as const satisfies readonly ByChoice[];

/** A stretch up to now, the trail's quick choices of when. */
export const recentPeriods = ["24h", "7d", "30d", "90d"] as const;
export type RecentPeriod = (typeof recentPeriods)[number];

/** How long each recent stretch is, in hours. */
export const recentHours: Record<RecentPeriod, number> = {
  "24h": 24,
  "7d": 7 * 24,
  "30d": 30 * 24,
  "90d": 90 * 24,
};

/** The log's filters, as the page's address holds them. */
export interface LogSearch {
  type?: AuditEventType;
  action?: string;
  /** A person's, agent's, App's or run's ID. */
  actor?: string;
  /** Only what this kind of actor did (`staff`: Grasp's staff; `run`: workflow runs). */
  by?: ByChoice;
  target?: string;
  /** The last stretch up to the moment the page reads, in place of `from` and `to`: both ends fixed as it reads. */
  since?: RecentPeriod;
  /** Days (`yyyy-mm-dd`), in the viewer's time zone, both included. */
  from?: string;
  to?: string;
  /** Search the archive, where retention moved older events, not the log. */
  archive?: true;
}

const daySchema = z.iso.date();
const bySchema = z.enum(byChoices);
const recentSchema = z.enum(recentPeriods);

/** A text filter as typed: trimmed, identifier-sized, and none when empty. */
const textFilter = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const text = value.trim().slice(0, identifierMaxLength);
  return text === "" ? undefined : text;
};

const trailingDots = /\.+$/u;

/**
 * An action filter as typed, as core takes it: lower case, without a
 * trailing dot (`Connection.` finds `connection.call`), and none for text
 * that can't start an action, rather than a search core refuses whole.
 */
const actionFilter = (value: unknown): string | undefined => {
  const text = textFilter(value)?.toLowerCase().replace(trailingDots, "");
  return auditActionPrefixSchema.safeParse(text).data;
};

/**
 * A day as the date inputs give it (`yyyy-mm-dd`), and none for anything
 * else, a day no calendar has (`2024-02-30`) included: a date rolls it on
 * into the next month, which the filter would search while showing the
 * day typed.
 */
const dayFilter = (value: unknown): string | undefined =>
  daySchema.safeParse(value).data;

/**
 * The log's filters in `search`, each one `undefined` where the address
 * has none or one that isn't a filter: every key is there, as the router
 * merges what a route validates over the address's own search, and a key
 * left out would keep the address's value.
 */
export const logSearchOf = (search: Record<string, unknown>): LogSearch => {
  const since = recentSchema.safeParse(search.since).data;
  return {
    type: auditEventTypeSchema.safeParse(search.type).data,
    action: actionFilter(search.action),
    actor: textFilter(search.actor),
    by: bySchema.safeParse(search.by).data,
    target: textFilter(search.target),
    since,
    // A recent stretch is the dates: a range beside it is none.
    from: since === undefined ? dayFilter(search.from) : undefined,
    to: since === undefined ? dayFilter(search.to) : undefined,
    archive: search.archive === true ? true : undefined,
  };
};
