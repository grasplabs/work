import { errorFields, log } from "@grasp-os/shared/log";
import { z } from "zod";

import { dailyLimited, neverLeft, recipientSuppressed } from "./mail.ts";
import type { OutgoingMail, SendOutcome } from "./mail.ts";

// Mail a Durable Object means to send, exactly once each: queued in its
// SQLite (a `mail_outbox` table) by a key of its own, in the same
// transaction as what it is about, and sent from there by `deliverMail`,
// which the object runs right after and from its alarm. Its audit outbox
// works the same way (audit/outbox.ts). What it guards against:
//
// - A mail going twice: a key is queued once, and queuing it again sends
//   nothing; a mail is claimed for `claimMs` before it is sent, so a second
//   delivery running at once passes it by. Only a delivery cut off between
//   Email Sending's answer and the row's update can send one again, once
//   the claim runs out; and hosted, a reply the gateway sent that never
//   came back reads as unreachable and is tried again: at least once,
//   never lost.
// - A quota or a passing failure losing it: tried again with a backoff,
//   `mailAttemptsMax` times over a day, then ended failed.
// - A burst running into a rate limit: a delivery sends at most
//   `deliveryMax` mails, and the rest wait `paceMs`: about 100 a minute,
//   half what the gateway lets one organization send
//   (apps/gateway/wrangler.jsonc). A roster of 2,000 goes out in about 20
//   minutes with none refused, and a mail sent at once beside it (a
//   guest's sign-in code) still goes. Once a rate limit refuses one all
//   the same, it and the rest wait `busyMs`, and that isn't counted as a
//   try.
// - A day's limit, the organization's at the gateway or the mail
//   service's own, dropping what is over it: the mail it refused, and the
//   rest, wait for the next day (UTC), not counted as a try and marked as
//   waiting for it (its reason), or until staff change the limit
//   (`releaseHeld`). So what is over it goes out on the following days, as
//   many as it takes at the limit a day; the company's admin is told
//   meanwhile (`mailHeld`).
// - A mail going out late, or held back for ever: one queued longer than
//   `mailMaxAgeMs` ago ends failed (`mail.expired`) instead of going,
//   whatever held it back, unless a day's limit ever did: that only lets
//   it go later, its tries still counted.
// - A mail that can never go (a suppressed recipient, a sender not
//   verified, no sender at all) retried for nothing: ended failed at once,
//   with the reason, for the object to log and staff to send again.
// - A link going to someone no longer on the list: a mail that carries one
//   holds a slot, `{{link}}`, filled in by the object as it is sent
//   (`fill`), or not sent. Logs name a mail by its key and its reason,
//   never its recipient or words.

/** How long a delivery holds a mail it is sending: others leave it alone. */
const claimMs = 10 * 60 * 1000;

/** How long before a mail is tried again: first, and at most. */
const retryMs = { first: 5 * 60 * 1000, most: 4 * 60 * 60 * 1000 };

/** Tries before a mail ends failed: over a day, for a passing failure. */
export const mailAttemptsMax = 12;

/** How long a mail may wait queued before it ends failed: a day. */
const mailMaxAgeMs = 24 * 60 * 60 * 1000;

/** Most mails one delivery sends; the next delivery sends the rest. */
const deliveryMax = 50;

/** How long the rest of a full delivery wait: about 100 mails a minute. */
const paceMs = 30 * 1000;

/** How long a mail held back by a rate limit waits: the limit's window. */
const busyMs = 60 * 1000;

const dayMs = 24 * 60 * 60 * 1000;

/** The start of the UTC day after `now`'s, when a day's limit counts again. */
const nextDayOf = (now: number): number =>
  (Math.floor(now / dayMs) + 1) * dayMs;

/**
 * When a mail `sent` held back may be tried again: a minute on after a
 * rate limit, the next day after a day's limit; null for one not held.
 */
const heldUntil = (sent: SendOutcome, now: number): number | null => {
  if (sent.outcome === "busy") {
    return now + busyMs;
  }
  return sent.outcome === "capped" ? nextDayOf(now) : null;
};

/** A mail as queued: its words, with slots for what `fill` gives. */
export const queuedMailSchema = z.strictObject({
  subject: z.string(),
  text: z.string(),
  html: z.string(),
  replyTo: z.string().optional(),
  unsubscribe: z.string().optional(),
  language: z.string().optional(),
});
export type QueuedMail = z.infer<typeof queuedMailSchema>;

/** One mail to queue. */
export interface MailToQueue {
  /** Its key: the same key is sent once. Never a secret: logs name it. */
  key: string;
  to: string;
  /** Whom it is about, by person, for the object's log. */
  about: string | null;
  /** What `fill` fills its slots from as it is sent, or null for none. */
  fill: string | null;
  mail: QueuedMail;
}

/** What became of a mail, as the object tells it. */
export interface MailState {
  key: string;
  about: string | null;
  state: "queued" | "sent" | "failed";
  attempts: number;
  /** Why its last try didn't send it. */
  reason: string | null;
  queuedAt: string;
  settledAt: string | null;
}

/** A mail as its row holds it. */
interface MailRow {
  key: string;
  about: string | null;
  to: string;
  mail: string;
  fill: string | null;
  attempts: number;
  /** When it was queued, or queued again (ISO). */
  queuedAt: string;
  /** Why its last try didn't send it, or a day's limit holds it. */
  reason: string | null;
}

/** What one delivery needs from the object it runs in. */
export interface Delivery {
  send: (mail: OutgoingMail) => Promise<SendOutcome>;
  /**
   * The values of a mail's slots, by name, from its `fill`; null when it
   * can't be filled any more (whose link it was has none now): it ends
   * failed.
   */
  fill: (fill: string) => Record<string, string> | null;
  /**
   * Whether a mail is still to go, read as it is about to: one that isn't
   * (a reminder to someone who has finished since) is dropped from the
   * outbox, never sent. Every mail goes when it isn't given.
   */
  wanted?: (mail: { key: string; about: string | null }) => boolean;
  /**
   * For a mail that must not go though whoever reads what became of it may
   * not learn so (an invitation to someone who withdrew): what it settles
   * as where nothing else of this delivery says how the sender does. Null
   * for a mail that goes. Read as it is about to go; never sent, it
   * settles as the other mails of its delivery do (`settleWithheld`).
   */
  withheld?: (mail: {
    key: string;
    about: string | null;
  }) => SendOutcome | null;
  /** Called once a mail is sent or ended failed, to log it. */
  settled: (mail: MailState) => void;
  now: number;
}

/** Queues a mail, unless its key is queued already: true when it is new. */
export const queueMail = (
  storage: SqlStorage,
  { key, to, about, fill, mail }: MailToQueue,
  now: number = Date.now()
): boolean =>
  storage
    .exec(
      "INSERT INTO mail_outbox (key, about, to_address, mail, fill, state, attempts, next_at, queued_at) VALUES (?, ?, ?, ?, ?, 'queued', 0, ?, ?) ON CONFLICT (key) DO NOTHING RETURNING key",
      key,
      about,
      to,
      JSON.stringify(mail),
      fill,
      now,
      new Date(now).toISOString()
    )
    .toArray().length > 0;

const stateColumns =
  "key, about, state, attempts, reason, queued_at AS queuedAt, settled_at AS settledAt";

/** A column's text, or null for none. */
const textOf = (value: SqlStorageValue): string | null =>
  typeof value === "string" ? value : null;

/** A row's state, as read with `stateColumns`. */
const stateOf = (row: Record<keyof MailState, SqlStorageValue>): MailState => {
  const state = textOf(row.state);
  return {
    key: textOf(row.key) ?? "",
    about: textOf(row.about),
    state: state === "sent" || state === "failed" ? state : "queued",
    attempts: typeof row.attempts === "number" ? row.attempts : 0,
    reason: textOf(row.reason),
    queuedAt: textOf(row.queuedAt) ?? "",
    settledAt: textOf(row.settledAt),
  };
};

/** What became of the mail `key`; null for none queued. */
export const mailState = (storage: SqlStorage, key: string): MailState | null =>
  storage
    .exec<Record<keyof MailState, SqlStorageValue>>(
      `SELECT ${stateColumns} FROM mail_outbox WHERE key = ?`,
      key
    )
    .toArray()
    .map(stateOf)[0] ?? null;

/** The mails about `about`, the newest first. */
export const mailAbout = (storage: SqlStorage, about: string): MailState[] =>
  storage
    .exec<Record<keyof MailState, SqlStorageValue>>(
      `SELECT ${stateColumns} FROM mail_outbox WHERE about = ? ORDER BY rowid DESC`,
      about
    )
    .toArray()
    .map(stateOf);

/**
 * Every mail about someone, by whom, the newest first: one read for a
 * page that lists everyone, where `mailAbout` per person would read the
 * table once each (2,000 people, 2,000 reads).
 */
export const mailsByAbout = (storage: SqlStorage): Map<string, MailState[]> => {
  const byAbout = new Map<string, MailState[]>();
  for (const mail of storage
    .exec<Record<keyof MailState, SqlStorageValue>>(
      `SELECT ${stateColumns} FROM mail_outbox WHERE about IS NOT NULL ORDER BY rowid DESC`
    )
    .toArray()
    .map(stateOf)) {
    if (mail.about !== null) {
      const mails = byAbout.get(mail.about);
      if (mails === undefined) {
        byAbout.set(mail.about, [mail]);
      } else {
        mails.push(mail);
      }
    }
  }
  return byAbout;
};

/**
 * Queues the failed mail `key` again, from its first try, to `to`: the
 * address as it is now, which may have been put right since. True when
 * there was one. A mail queued or sent stays as it is.
 */
export const queueAgain = (
  storage: SqlStorage,
  key: string,
  to: string,
  now: number = Date.now()
): boolean =>
  storage
    .exec(
      "UPDATE mail_outbox SET state = 'queued', attempts = 0, next_at = ?, queued_at = ?, settled_at = NULL, reason = NULL, to_address = ? WHERE key = ? AND state = 'failed' RETURNING key",
      now,
      new Date(now).toISOString(),
      to,
      key
    )
    .toArray().length > 0;

/**
 * Drops the mail about `about` still queued: for someone who left, whom
 * it would no longer be right to write to. Sent and failed mail stays.
 */
export const dropMailAbout = (storage: SqlStorage, about: string): void => {
  storage.exec(
    "DELETE FROM mail_outbox WHERE about = ? AND state = 'queued'",
    about
  );
};

/**
 * Whether a mail waits for the next day for a day's limit at `now`: held
 * to a day's start, still to come. One marked so that a later refusal
 * holds for a while doesn't.
 */
export const mailWaitsForLimit = (storage: SqlStorage, now: number): boolean =>
  storage
    .exec(
      "SELECT 1 AS waiting FROM mail_outbox WHERE state = 'queued' AND reason = ? AND next_at > ? AND next_at % ? = 0 LIMIT 1",
      dailyLimited,
      now,
      dayMs
    )
    .toArray().length > 0;

/**
 * Makes every mail a day's limit holds due at `now`: staff changed the
 * limit, or started the organization's mail again (the admin's
 * `onboarding.deliver_mail`). A limit still reached holds them again.
 */
export const releaseHeld = (storage: SqlStorage, now: number): void => {
  storage.exec(
    "UPDATE mail_outbox SET next_at = ? WHERE state = 'queued' AND reason = ? AND next_at > ?",
    now,
    dailyLimited,
    now
  );
};

/** When the next queued mail is due (ms), or null for none. */
export const nextMailAt = (storage: SqlStorage): number | null => {
  const [row] = storage
    .exec<{ at: number | null }>(
      "SELECT min(next_at) AS at FROM mail_outbox WHERE state = 'queued'"
    )
    .toArray();
  return row?.at ?? null;
};

const htmlEscapes: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** `text`, safe in HTML text and in a quoted attribute. */
export const escapeHtml = (text: string): string =>
  text.replaceAll(/[&<>"']/gu, (char) => htmlEscapes[char] ?? char);

/** `text` with each `{{name}}` slot filled in: escaped, for HTML. */
const filled = (
  text: string,
  values: Record<string, string>,
  html: boolean
): string => {
  let out = text;
  for (const [name, value] of Object.entries(values)) {
    out = out.replaceAll(`{{${name}}}`, html ? escapeHtml(value) : value);
  }
  return out;
};

/** How long before try `attempts + 1`: doubling from `retryMs.first`. */
const backoffMs = (attempts: number): number =>
  Math.min(retryMs.first * 2 ** Math.max(attempts - 1, 0), retryMs.most);

/** Settles a mail: sent, ended failed, or due again later. */
const settle = (
  storage: SqlStorage,
  row: MailRow,
  sent: SendOutcome,
  { now, settled }: Pick<Delivery, "now" | "settled">
): void => {
  const at = new Date(now).toISOString();
  const held = heldUntil(sent, now);
  if (
    sent.outcome !== "sent" &&
    (held !== null ||
      (sent.outcome === "retry" && row.attempts < mailAttemptsMax))
  ) {
    // Held back by a limit: no try, so the claim's count goes back. A
    // mail a day's limit held keeps that mark through later refusals: the
    // days it waited for the limit never count towards its one-day age.
    const attempts = held === null ? row.attempts : row.attempts - 1;
    const nextAt = held ?? now + backoffMs(attempts);
    storage.exec(
      "UPDATE mail_outbox SET attempts = ?, next_at = ?, reason = ? WHERE key = ?",
      attempts,
      nextAt,
      row.reason === dailyLimited ? dailyLimited : sent.reason,
      row.key
    );
    log.warn("mail.retry", {
      key: row.key,
      reason: sent.reason,
      attempts,
      nextAt: new Date(nextAt).toISOString(),
    });
    return;
  }
  if (sent.outcome === "sent") {
    storage.exec(
      "UPDATE mail_outbox SET state = 'sent', settled_at = ?, reason = NULL, message_id = ? WHERE key = ?",
      at,
      sent.messageId,
      row.key
    );
    log.info("mail.sent", { key: row.key, attempts: row.attempts });
  } else {
    storage.exec(
      "UPDATE mail_outbox SET state = 'failed', settled_at = ?, reason = ? WHERE key = ?",
      at,
      sent.reason,
      row.key
    );
    log.error("mail.failed", {
      key: row.key,
      reason: sent.reason,
      attempts: row.attempts,
    });
  }
  const state = mailState(storage, row.key);
  if (state !== null) {
    settled(state);
  }
};

/** Sends one claimed mail, and what became of it. */
const sendOne = async (
  row: MailRow,
  { send, fill }: Pick<Delivery, "send" | "fill">
): Promise<SendOutcome> => {
  let stored: unknown;
  try {
    stored = JSON.parse(row.mail);
  } catch {
    stored = undefined;
  }
  const parsed = queuedMailSchema.safeParse(stored);
  if (!parsed.success) {
    return { outcome: "failed", reason: "mail.unreadable" };
  }
  let values: Record<string, string> | null = {};
  try {
    values = row.fill === null ? {} : fill(row.fill);
  } catch (error) {
    log.error("mail.fill_failed", { key: row.key, ...errorFields(error) });
    return { outcome: "retry", reason: "mail.fill_failed" };
  }
  if (values === null) {
    return { outcome: "failed", reason: "mail.unfilled" };
  }
  const mail = parsed.data;
  return await send({
    ...mail,
    to: row.to,
    subject: filled(mail.subject, values, false),
    text: filled(mail.text, values, false),
    html: filled(mail.html, values, true),
  });
};

/**
 * What `sent` says of the sender for mails withheld in this delivery:
 * sender-wide outcomes stand as they are; a recipient bounce reached the
 * mail service, so a normal mail would have gone; per-mail refusals and
 * local fill errors say nothing of the sender.
 */
const senderOutcomeOf = (sent: SendOutcome): SendOutcome | undefined => {
  if (sent.outcome === "retry") {
    return sent.reason === "mail.fill_failed" ? undefined : sent;
  }
  if (sent.outcome !== "failed") {
    return sent;
  }
  if (neverLeft.includes(sent.reason)) {
    return sent;
  }
  return sent.reason === recipientSuppressed
    ? { outcome: "sent", messageId: "" }
    : undefined;
};

/** A mail withheld (`Delivery.withheld`), and what it settles as by itself. */
interface Withheld {
  row: MailRow;
  alone: SendOutcome;
}

/**
 * Settles the mails withheld as the last mail of the delivery that said how
 * the sender does (`sent`), or by themselves without one: read beside the
 * others, none tells that it never went. Never actually sent, so none writes
 * a sent or failed audit event; one that would have gone keeps why it didn't
 * as its reason.
 */
const settleWithheld = (
  storage: SqlStorage,
  withheld: readonly Withheld[],
  sent: SendOutcome | undefined,
  delivery: Delivery
): void => {
  const silent: Pick<Delivery, "now" | "settled"> = {
    now: delivery.now,
    settled: () => {
      // Withheld mails were never sent; keep the audit log honest.
    },
  };
  for (const { row, alone } of withheld) {
    const as = sent ?? alone;
    if (as.outcome === "sent") {
      storage.exec(
        "UPDATE mail_outbox SET state = 'sent', settled_at = ?, reason = 'mail.withheld' WHERE key = ?",
        new Date(delivery.now).toISOString(),
        row.key
      );
      const [kind = "mail"] = row.key.split("/");
      log.info("mail.dropped", { kind });
    } else {
      settle(storage, row, as, silent);
    }
  }
};

/**
 * Holds every queued mail due before `until` back to then: the rest of a
 * full delivery, or of one a limit stopped, marked waiting for that limit
 * (`reason`) when one is given. A mail tried again later than that keeps
 * its own time.
 */
const holdQueued = (
  storage: SqlStorage,
  until: number,
  reason: string | null
): void => {
  storage.exec(
    "UPDATE mail_outbox SET next_at = ?1, reason = coalesce(?2, reason) WHERE state = 'queued' AND next_at < ?1",
    until,
    reason
  );
};

/**
 * Sends every queued mail due by `now`, at most `deliveryMax`, one after
 * another, each claimed first, and settles each. The rest then wait: for
 * `paceMs` after a full delivery, for as long as a limit held one back
 * (`heldUntil`). Returns when the next queued mail is due, for the object's alarm;
 * null for none.
 */
export const deliverMail = async (
  storage: SqlStorage,
  delivery: Delivery
): Promise<number | null> => {
  const { now } = delivery;
  const due = storage
    .exec<{ key: string }>(
      "SELECT key FROM mail_outbox WHERE state = 'queued' AND next_at <= ? ORDER BY next_at, rowid LIMIT ?",
      now,
      deliveryMax
    )
    .toArray()
    .map(({ key }) => key);
  const withheld: Withheld[] = [];
  /** What the last mail that says how the sender does came to. */
  let flow: SendOutcome | undefined;
  for (const key of due) {
    // Claimed before it is sent: a delivery running meanwhile, or one
    // after this one is cut off, leaves it until the claim runs out.
    const [claimed] = storage
      .exec<MailRow & Record<string, SqlStorageValue>>(
        "UPDATE mail_outbox SET attempts = attempts + 1, next_at = ? WHERE key = ? AND state = 'queued' AND next_at <= ? RETURNING key, about, to_address AS 'to', mail, fill, attempts, queued_at AS queuedAt, reason",
        now + claimMs,
        key,
        now
      )
      .toArray();
    if (claimed === undefined) {
      continue;
    }
    if (delivery.wanted?.(claimed) === false) {
      storage.exec("DELETE FROM mail_outbox WHERE key = ?", claimed.key);
      // Its kind only: whom it was for would say why it isn't wanted (a
      // reminder dropped: they finished or withdrew).
      const [kind = "mail"] = claimed.key.split("/");
      log.info("mail.dropped", { kind });
      continue;
    }
    if (
      claimed.reason !== dailyLimited &&
      now - Date.parse(claimed.queuedAt) > mailMaxAgeMs
    ) {
      settle(
        storage,
        claimed,
        { outcome: "failed", reason: "mail.expired" },
        delivery
      );
      continue;
    }
    const alone = delivery.withheld?.(claimed) ?? null;
    if (alone !== null) {
      withheld.push({ row: claimed, alone });
      continue;
    }
    // One at a time: a burst would only run into the quota sooner.
    // oxlint-disable-next-line no-await-in-loop
    const sent = await sendOne(claimed, delivery);
    settle(storage, claimed, sent, delivery);
    flow = senderOutcomeOf(sent) ?? flow;
    const held = heldUntil(sent, now);
    if (held !== null) {
      settleWithheld(storage, withheld, flow, delivery);
      holdQueued(storage, held, sent.outcome === "capped" ? sent.reason : null);
      return nextMailAt(storage);
    }
  }
  settleWithheld(storage, withheld, flow, delivery);
  if (due.length === deliveryMax) {
    holdQueued(storage, now + paceMs, null);
  }
  return nextMailAt(storage);
};
