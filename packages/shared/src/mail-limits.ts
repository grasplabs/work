import { z } from "zod";

// How much mail one hosted organization may send, and whether it may send
// at all: kept by the gateway, per organization (apps/gateway's
// src/mail-quota.ts), set by Grasp's staff from the admin. The contract
// between the two: the admin reaches the gateway's `MailControl`
// entrypoint through a service binding of its own, and shares no code with
// it but this.

/** The most a daily limit may be set to. */
export const mailCapMax = 100_000;

/**
 * How many guests' sign-in codes an organization still sends in a day
 * once its daily limit is reached, counted in the same total: its most in
 * a day is its limit and these. Fixed, not set per organization.
 */
export const mailCodeReserve = 200;

/** A daily limit staff set: a whole number of mails, at least one. */
export const mailCapSchema = z.int().min(1).max(mailCapMax);

/** One organization's mail, as the gateway keeps it. */
export const mailLimitsSchema = z.strictObject({
  /** The most it sends in a day (UTC). */
  cap: mailCapSchema,
  /** Whether staff stopped its mail: none goes until they start it again. */
  stopped: z.boolean(),
  /** How many it has sent today (UTC), guests' sign-in codes among them. */
  sentToday: z.int().nonnegative(),
});
export type MailLimits = z.infer<typeof mailLimitsSchema>;

/** The gateway's `MailControl` entrypoint, as the admin calls it. */
export interface MailControl {
  /** `organization`'s mail as it stands. */
  limitsOf: (organization: string) => Promise<MailLimits>;
  /** Sets `organization`'s daily limit. */
  setCap: (organization: string, cap: number) => Promise<MailLimits>;
  /** Stops `organization`'s mail, or starts it again. */
  setStopped: (organization: string, stopped: boolean) => Promise<MailLimits>;
}
