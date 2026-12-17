import {
  fromBase64Url,
  toBase64Url,
  randomToken,
} from "@grasp-os/shared/encoding";
import { mailCapSchema } from "@grasp-os/shared/mail-limits";
import type { MailLimits } from "@grasp-os/shared/mail-limits";
import { DurableObject } from "cloudflare:workers";
import { z } from "zod";

// How much mail one hosted organization sends, and whether it sends at
// all (@grasp-os/shared/mail-limits): one `MailQuota` object per
// organization, by its id, which the gateway's mail (mail.ts) asks before
// every mail it hands on. One object worldwide, so the count is exact
// wherever a core sends from, unlike the per-minute limit, which
// Cloudflare counts per location. What it guards against: code in a
// compromised core sending far past what a company sends in a day, and a
// bad roster, which staff stop.
//
// - A day is the UTC calendar day: the count starts again at 00:00 UTC.
// - Past the day's limit a mail is refused as Email Sending refuses one
//   past its daily quota (`E_DAILY_LIMIT_EXCEEDED`); core's outbox holds
//   it, and the rest, to the next day.
// - Stopped, every mail is refused as Email Sending refuses an account it
//   paused (`E_ACCOUNT_SUSPENDED`), which core's outbox ends failed.
// - Every mail it admits counts, whatever Email Sending then answers, but
//   a guest's sign-in code, which core marks: never held to the limit nor
//   counted, so a roster that fills the day never locks guests out. Core
//   sends one guest few (its guest-codes.ts); a core that marks every mail
//   a code is held only by the per-minute limit and the stop.
//
// It answers calls alone: no alarm, nothing left running, so it sleeps
// between them, and an organization that sends no mail has none. Staff
// read and set it from the deployer (mail-control.ts).

/**
 * Every organization's daily limit until staff set its own: a roster of a
 * few hundred people's links and reminders and its admin's updates go in
 * a day well within it. A larger roster goes out
 * over more days (core's outbox holds the rest to the next), or staff
 * raise its limit first.
 */
export const mailDailyCap = 1000;

/** What the gateway's mail quota binds. */
export interface QuotaEnv {
  MAIL_QUOTA: DurableObjectNamespace<MailQuota>;
  /**
   * `none` where workerd runs the gateway (its tests): workerd has no
   * jurisdictions. Never set in wrangler.jsonc, so on Cloudflare every
   * object is in the EU.
   */
  DURABLE_OBJECT_JURISDICTION?: string;
}

/** What a stored value of its holds, or undefined for none: never a guess for one it can't read. */
const storedOf = <T>(schema: z.ZodType<T>, stored: unknown): T | undefined => {
  if (stored === undefined) {
    return undefined;
  }
  const parsed = schema.safeParse(stored);
  if (!parsed.success) {
    // Nothing sent, nothing set: the mail is tried again once it is
    // fixed, rather than sent past a limit or a stop it can't read.
    throw new TypeError("Unreadable mail quota");
  }
  return parsed.data;
};

/** What asking to send one mail answers. */
export type Admission =
  | { outcome: "admitted" }
  | { outcome: "stopped" }
  | { outcome: "capped"; cap: number };

/** Where it keeps today's count, and staff's settings. */
const countKey = "count";
const settingsKey = "settings";

const countSchema = z.strictObject({
  day: z.string(),
  sent: z.int().nonnegative(),
});

const settingsSchema = z.strictObject({
  cap: mailCapSchema.optional(),
  stopped: z.boolean(),
});
type Settings = z.infer<typeof settingsSchema>;

/** Today, the UTC calendar day (`YYYY-MM-DD`). */
const today = (): string => new Date().toISOString().slice(0, 10);

/** One organization's mail quota: its count today, its limit, and whether it is stopped. */
export class MailQuota extends DurableObject<QuotaEnv> {
  // Signing keys belong to this gateway object alone. A grant issued for
  // one organization cannot cross another organization's binding.
  async #key() {
    const stored = z
      .string()
      .optional()
      .parse(this.ctx.storage.kv.get("reply-key"));
    const key = stored ?? randomToken();
    if (stored === undefined) {
      this.ctx.storage.kv.put("reply-key", key);
    }
    return await crypto.subtle.importKey(
      "raw",
      fromBase64Url(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"]
    );
  }
  async signReply(digest: string) {
    const expires = Date.now() + 60_000;
    const signature = await crypto.subtle.sign(
      "HMAC",
      await this.#key(),
      new TextEncoder().encode(JSON.stringify([expires, digest]))
    );
    return { expires, signature: toBase64Url(new Uint8Array(signature)) };
  }
  async verifyReply(digest: string, grant: unknown) {
    const token = z
      .strictObject({
        expires: z.int(),
        signature: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
      })
      .safeParse(grant).data;
    return (
      !!token &&
      token.expires > Date.now() &&
      (await crypto.subtle.verify(
        "HMAC",
        await this.#key(),
        fromBase64Url(token.signature),
        new TextEncoder().encode(JSON.stringify([token.expires, digest]))
      ))
    );
  }
  #settings(): Settings {
    return (
      storedOf(settingsSchema, this.ctx.storage.kv.get(settingsKey)) ?? {
        stopped: false,
      }
    );
  }

  #sentOn(day: string): number {
    const count = storedOf(countSchema, this.ctx.storage.kv.get(countKey));
    return count?.day === day ? count.sent : 0;
  }

  #limits(): MailLimits {
    const { cap = mailDailyCap, stopped } = this.#settings();
    return { cap, stopped, sentToday: this.#sentOn(today()) };
  }

  /**
   * Counts one more mail today, unless it is stopped or the day's limit is
   * reached. A guest's sign-in code (`signInCode`) is stopped as any mail,
   * but never held to the limit nor counted: a roster that fills the day
   * never locks guests out, and core sends one guest few (its
   * guest-codes.ts).
   */
  admit(signInCode: boolean): Admission {
    const { cap = mailDailyCap, stopped } = this.#settings();
    if (stopped) {
      return { outcome: "stopped" };
    }
    if (signInCode) {
      return { outcome: "admitted" };
    }
    const day = today();
    const sent = this.#sentOn(day);
    if (sent >= cap) {
      return { outcome: "capped", cap };
    }
    this.ctx.storage.kv.put(countKey, { day, sent: sent + 1 });
    return { outcome: "admitted" };
  }

  /** Its mail as it stands; writes nothing. */
  limits(): MailLimits {
    return this.#limits();
  }

  /** Sets its daily limit. */
  setCap(cap: number): MailLimits {
    this.ctx.storage.kv.put(settingsKey, { ...this.#settings(), cap });
    return this.#limits();
  }

  /** Stops its mail, or starts it again. */
  setStopped(stopped: boolean): MailLimits {
    this.ctx.storage.kv.put(settingsKey, { ...this.#settings(), stopped });
    return this.#limits();
  }
}

/** `organization`'s quota, in the EU. */
export const quotaOf = (env: QuotaEnv, organization: string) =>
  (env.DURABLE_OBJECT_JURISDICTION === "none"
    ? env.MAIL_QUOTA
    : env.MAIL_QUOTA.jurisdiction("eu")
  ).getByName(organization);
