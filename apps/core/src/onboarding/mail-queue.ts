import { errorFields, log } from "@grasp-os/shared/log";
import type {
  FailedMail,
  InterviewLocale,
  MailHeld,
  Plan,
  Roster,
} from "@grasp-os/shared/onboarding";
import { and, eq, isNull } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { signInConfig } from "../auth/config.ts";
import { events, links } from "../db/onboarding/schema.ts";
import { organizationName } from "../organization/company-name.ts";
import {
  deliverMail,
  mailsByAbout,
  mailWaitsForLimit,
  queueMail,
  releaseHeld,
} from "../platform/mail-outbox.ts";
import type { MailState } from "../platform/mail-outbox.ts";
import {
  mailFlowOf,
  mailFrom,
  mailSends,
  neverLeft,
  noFrom,
  sendMail,
} from "../platform/mail.ts";
import type { SendOutcome } from "../platform/mail.ts";
import { linkMail, reminderMail } from "./mail-text.ts";
import { closesOn, firstName, leads, whoIs } from "./rules.ts";

// The onboarding's mail, in its object's SQLite (store.ts): people's link
// mails and reminders as they are written and queued, the queue as it is
// sent (platform/mail-outbox.ts), and what became of each.

/**
 * The day's mail limit the gateway last said it held the outbox's mail to
 * (platform/mail.ts, `capped`), for the admin's notice; absent while it said
 * none.
 */
const mailLimitKey = "mail_limit";

/**
 * Set while the last send, of the outbox's or a guest's code, was refused
 * because staff stopped the organization's mail; gone once one is sent
 * (`noteFlow`): the admin's paused notice.
 */
const mailStoppedKey = "mail_stopped";

/**
 * Waits for `promise`, and logs it failing instead of throwing: for the
 * delivery of mail after it, which runs all the same.
 */
const quietly = async (promise: Promise<unknown>): Promise<void> => {
  try {
    await promise;
  } catch (error) {
    log.error("mail.delivery_failed", errorFields(error));
  }
};

/**
 * Someone's latest mail, when it failed for good, for staff: which, why
 * and when, from their mails, the newest first. A mail sent or still
 * queued since means it isn't, unless it is their link that failed: the
 * company's admin is told of that (`linkFailed`) until it goes, so
 * staff see it too, to send it again, though a reminder reached them since.
 */
const failedMailIn = (mails: readonly MailState[]): FailedMail | null => {
  const [latest] = mails;
  const link = mails.find(({ key }) => key.startsWith("link/"));
  let failed: MailState | undefined;
  if (latest?.state === "failed") {
    failed = latest;
  } else if (link?.state === "failed") {
    failed = link;
  }
  if (failed === undefined) {
    return null;
  }
  const [kind] = failed.key.split("/");
  return {
    kind: kind === "reminder" ? "reminder" : "link",
    reason: failed.reason,
    at: failed.settledAt ?? failed.queuedAt,
  };
};

/** What every onboarding mail is written with (`context`). */
export interface MailContext {
  company: string;
  locale: InterviewLocale;
  /** The company's onboarding admin, whom replies reach. */
  replyTo: string | undefined;
  /** The deployment's address, where the mails' pictures are. */
  origin: string | undefined;
}

/** A link mail that never left: when it failed, and when its link went out. */
export interface NeverLeft {
  failedAt: string;
  sentAt: string;
}

/** What the mail takes from the store it is part of (store.ts). */
export interface MailHost {
  env: () => Env;
  /** The language Stephen interviews in first. */
  locale: () => InterviewLocale;
  /** Whether a mail is still to go, as it is about to. */
  wanted: (mail: { key: string; about: string | null }) => boolean;
  /** Whether a mail must not go, which nobody who reads what became of it may learn. */
  withheld: (mail: { key: string; about: string | null }) => boolean;
  /** The path of `person`'s link, if it can be opened. */
  linkOf: (person: string) => string | null;
  /** Notes, in the caller's transaction, that `person`'s link went to `email`. */
  linkWentTo: (person: string, email: string) => void;
  /** Sets the alarm for `time` at the latest. */
  alarmBy: (time: number) => Promise<void>;
  /** Keeps the object running until `work` is done. */
  waitUntil: (work: Promise<unknown>) => void;
}

/** The onboarding's mail, in its object's storage. */
export class OnboardingMail {
  readonly #storage: DurableObjectStorage;
  readonly #db: DrizzleSqliteDODatabase;
  readonly #host: MailHost;
  /** The delivery running now: the next waits for it. */
  #running: Promise<unknown> = Promise.resolve();

  constructor(
    storage: DurableObjectStorage,
    db: DrizzleSqliteDODatabase,
    host: MailHost
  ) {
    this.#storage = storage;
    this.#db = db;
    this.#host = host;
  }

  /**
   * What holds the deployment's mail back: staff stopped it, before all
   * else; or a day's limit, with the limit when the gateway said it.
   */
  held(now: number): MailHeld | null {
    if (this.#storage.kv.get(mailStoppedKey) === true) {
      return { kind: "stopped" };
    }
    if (!mailWaitsForLimit(this.#storage.sql, now)) {
      return null;
    }
    const limit: unknown = this.#storage.kv.get(mailLimitKey);
    return { kind: "limit", limit: typeof limit === "number" ? limit : null };
  }

  /**
   * Notes whether the deployment's mail goes out, as a send just said
   * (platform/mail.ts, `mailFlowOf`): the outbox's, and a guest's sign-in code,
   * which core sends at once.
   */
  noteFlow(flowing: boolean): void {
    if (flowing) {
      this.#storage.kv.delete(mailStoppedKey);
    } else {
      this.#storage.kv.put(mailStoppedKey, true);
    }
  }

  /**
   * Everyone of `whom` whose latest mail failed for good, by id: for
   * Grasp's admin snapshot (staff), never the company's admin, as it says
   * which mail.
   */
  failed(whom: readonly { id: string }[]): Map<string, FailedMail> {
    const failed = new Map<string, FailedMail>();
    const mails = mailsByAbout(this.#storage.sql);
    for (const { id } of whom) {
      const mail = failedMailIn(mails.get(id) ?? []);
      if (mail !== null) {
        failed.set(id, mail);
      }
    }
    return failed;
  }

  /**
   * Whether someone's latest link mail failed for good, and wasn't sent
   * since: what the company's admin is told, to put their address right
   * or hand them their link. Only the link, which everyone taking part
   * gets on their day whatever they do after: a reminder goes only to
   * whoever hasn't finished, so its failing, its kind, its date, or a
   * notice that appears once it fails, would tell the admin that of
   * someone they can name.
   */
  linkFailed(person: string): boolean {
    return this.linkStates(person).get(person) === "failed";
  }

  /**
   * Each person's link mail's state, by person, read in one statement:
   * `person`'s alone, or everyone's for a list. Only the mail of the link
   * they have now, keyed by when it went out (`link/<person>/<sentAt>`):
   * one of a link they had before they left the list is none of it.
   */
  linkStates(person?: string): Map<string, MailState["state"]> {
    const current = `SELECT mail_outbox.about AS about, mail_outbox.state AS state FROM mail_outbox JOIN links ON mail_outbox.key = 'link/' || links.person || '/' || links.sent_at`;
    const rows = this.#storage.sql
      .exec<{ about: string; state: string }>(
        person === undefined
          ? `${current} ORDER BY mail_outbox.rowid DESC`
          : `${current} WHERE links.person = ? ORDER BY mail_outbox.rowid DESC`,
        ...(person === undefined ? [] : [person])
      )
      .toArray();
    const states = new Map<string, MailState["state"]>();
    for (const { about, state } of rows) {
      if (!states.has(about)) {
        states.set(
          about,
          state === "sent" || state === "failed" ? state : "queued"
        );
      }
    }
    return states;
  }

  /**
   * Whose mail of the link they have now never left, for want of a sender
   * (`neverLeft`), with when it failed and when their link went out: not
   * one refused over their address, nor a link the admin sent themselves
   * or that was erased.
   */
  linksNeverLeft(): Map<string, NeverLeft> {
    return new Map(
      this.#storage.sql
        .exec<{ about: string; failedAt: string; sentAt: string }>(
          `SELECT mail_outbox.about AS about, mail_outbox.settled_at AS failedAt, links.sent_at AS sentAt FROM mail_outbox JOIN links ON mail_outbox.key = 'link/' || links.person || '/' || links.sent_at WHERE links.taken_at IS NULL AND links.erased_at IS NULL AND mail_outbox.state = 'failed' AND mail_outbox.settled_at IS NOT NULL AND mail_outbox.reason IN (${neverLeft.map(() => "?").join(", ")})`,
          ...neverLeft
        )
        .toArray()
        .map(({ about, failedAt, sentAt }) => [about, { failedAt, sentAt }])
    );
  }

  /** When the mail of the link each person has now last went on its way, where that was after the link itself: sent again since. */
  linksMailed(): Map<string, string> {
    return new Map(
      this.#storage.sql
        .exec<{ about: string; at: string }>(
          "SELECT mail_outbox.about AS about, mail_outbox.queued_at AS at FROM mail_outbox JOIN links ON mail_outbox.key = 'link/' || links.person || '/' || links.sent_at WHERE mail_outbox.state = 'sent' AND mail_outbox.queued_at > links.sent_at"
        )
        .toArray()
        .map(({ about, at }) => [about, at])
    );
  }

  /**
   * Sends now the mail a day's limit holds, as the admin asks once staff
   * changed the organization's limit or started its mail again.
   */
  async deliverHeld(now: number = Date.now()): Promise<void> {
    releaseHeld(this.#storage.sql, now);
    await this.deliver(now);
  }

  /**
   * Sends the mail due by `now`, after any delivery already running, and
   * sets the alarm for the next mail due. Returns when that is, or null.
   * Where the deployment has no sender (any more), nothing stays queued
   * (`#dropQueued`): none goes once a sender comes back, however late.
   */
  async deliver(now: number = Date.now()): Promise<number | null> {
    const before = this.#running;
    const run = (async () => {
      // After any delivery already running, the drop too.
      await before;
      if (!mailSends(this.#host.env())) {
        this.#storage.transactionSync(() => {
          this.#dropQueued();
        });
        return null;
      }
      return await deliverMail(this.#storage.sql, {
        send: async (mail) => {
          const sent = await sendMail(this.#host.env(), mail);
          const flowing = mailFlowOf(sent);
          if (flowing !== undefined) {
            this.noteFlow(flowing);
          }
          if (sent.outcome === "capped") {
            if (sent.limit === null) {
              this.#storage.kv.delete(mailLimitKey);
            } else {
              this.#storage.kv.put(mailLimitKey, sent.limit);
            }
          }
          return sent;
        },
        fill: (person) => this.#fill(person),
        wanted: (mail) => this.#host.wanted(mail),
        withheld: (mail) =>
          this.#host.withheld(mail) ? this.#senderNow() : null,
        settled: (state) => {
          this.#settled(state, now);
        },
        now,
      });
    })();
    this.#running = quietly(run);
    const next = await run;
    if (next !== null) {
      await this.#host.alarmBy(next);
    }
    return next;
  }

  /**
   * What a mail would come to by local sender config alone, when no send in
   * this delivery spoke for the sender. Never reuses an old `mail_stopped`
   * result: staff may have resumed mail since, and core cannot probe the
   * gateway without sending.
   */
  #senderNow(): SendOutcome {
    if (mailFrom(this.#host.env()) === undefined) {
      return { outcome: "failed", reason: noFrom };
    }
    return { outcome: "sent", messageId: "" };
  }

  /**
   * What every onboarding mail is written with: the company's name (its
   * sign-in domain while it has none), the language Stephen interviews in
   * first, and the company's onboarding admin, the first admin its
   * sign-in names. The roster has no language of each person's own: they
   * choose theirs once their link opens.
   */
  async context(): Promise<MailContext> {
    const config = signInConfig(this.#host.env());
    return {
      company:
        (await organizationName(this.#host.env())) ||
        (config?.domains[0] ?? ""),
      locale: this.#host.locale(),
      replyTo: config?.admins[0],
      origin: config?.origin,
    };
  }

  /**
   * Queues someone's link mail or reminder, keyed by when their link went
   * out, in the transaction that sends it; none for someone without an
   * address, and none where the deployment sends no mail (`mailSends`):
   * the admin hands each link over, and nothing reads as a mail that
   * failed. Their link fills in as it is sent.
   */
  queuePerson(
    {
      roster,
      plan,
      said,
      person: id,
      sentAt,
    }: {
      roster: Roster;
      plan: Plan;
      said: MailContext;
      person: string;
      sentAt: string;
    },
    kind: "link" | "reminder",
    now: string = sentAt,
    /**
     * What tells this mail from another of its kind to the same person:
     * when their link went out, for the one link mail and the one reminder
     * Grasp sends by itself.
     */
    mark: string = sentAt
  ): void {
    const person = roster.people.find((each) => each.id === id);
    if (person === undefined || person.email === "") {
      return;
    }
    const words = {
      ...said,
      name: firstName(person.name),
      closes: closesOn(plan),
    };
    // Handed over by the admin where the deployment sends no mail: it
    // went to no address, so it opens for the list's address as it is
    // now (store.ts `#heldAt`), one the admin corrects by saving the list.
    if (!mailSends(this.#host.env())) {
      return;
    }
    // A link and a reminder both carry the link: until an account opened
    // it, the one whose address this is opens it (store.ts `#holds`).
    this.#host.linkWentTo(person.id, person.email);
    queueMail(
      this.#storage.sql,
      {
        key: `${kind}/${person.id}/${mark}`,
        to: person.email,
        about: person.id,
        fill: person.id,
        mail:
          kind === "link"
            ? linkMail({
                ...words,
                kind: leads(roster, person.id) ? "lead" : "own",
              })
            : reminderMail(words),
      },
      Date.parse(now)
    );
  }

  /**
   * Queues the mail of someone's link that failed again, in the caller's
   * transaction: that one alone, written anew from the list, the plan and
   * the language as they are now. The link stays the one it was.
   */
  queueLinkAnew(
    letter: {
      roster: Roster;
      plan: Plan;
      said: MailContext;
      person: string;
      sentAt: string;
    },
    now: string
  ): void {
    this.#storage.sql.exec(
      "DELETE FROM mail_outbox WHERE key = ? AND state = 'failed'",
      `link/${letter.person}/${letter.sentAt}`
    );
    this.queuePerson(letter, "link", now);
  }

  /**
   * Drops every mail still queued, where the deployment has no sender, in
   * the caller's transaction, and undoes what each marked: a link mail's
   * address, and a reminder's, so the link follows the list's address
   * unless a mail carried it (`unsent`); Grasp's own reminder's mark, so
   * it, or one by hand, can go later; an update goes with nothing to
   * undo.
   */
  #dropQueued(): void {
    const queued = this.#storage.sql
      .exec<{ key: string; about: string | null }>(
        "DELETE FROM mail_outbox WHERE state = 'queued' RETURNING key, about"
      )
      .toArray();
    for (const { key, about } of queued) {
      const [kind = "", person = "", mark = ""] = key.split("/");
      if (about === null || person !== about) {
        continue;
      }
      if (kind === "link" || kind === "reminder") {
        this.unsent(person);
      }
      if (kind === "reminder") {
        // Grasp's own reminder is keyed by when the link went out.
        this.#db
          .update(links)
          .set({ remindedAt: null })
          .where(and(eq(links.person, person), eq(links.sentAt, mark)))
          .run();
      }
    }
  }

  /**
   * `person`'s link follows the list's address while no account opened it
   * (store.ts `#heldAt`), unless a mail of Grasp's carried this link (its
   * link mail or a reminder that went): the address a mail that never went
   * would have reached is no longer its own.
   */
  unsent(person: string): void {
    // A mail of the link they have now: its link mail, keyed by when it
    // went out, or a reminder queued since; never one of a link they had
    // before they left the list.
    const [carried] = this.#storage.sql
      .exec(
        "SELECT 1 FROM mail_outbox JOIN links ON links.person = mail_outbox.about WHERE links.person = ? AND mail_outbox.state = 'sent' AND (mail_outbox.key = 'link/' || links.person || '/' || links.sent_at OR (mail_outbox.key LIKE 'reminder/%' AND mail_outbox.queued_at >= links.sent_at)) LIMIT 1",
        person
      )
      .toArray();
    if (carried !== undefined) {
      return;
    }
    this.#db
      .update(links)
      .set({ sentToEmail: null })
      .where(and(eq(links.person, person), isNull(links.userId)))
      .run();
  }

  /** Sends the mail due now in the background; the alarm retries what is left. */
  deliverSoon(): void {
    this.#host.waitUntil(this.deliver());
  }

  /**
   * What fills the `{{link}}` slot of a mail with someone's link: the
   * link, read as the mail goes. Null once it can't be: they are off the
   * roster, or their link isn't out; or the deployment has no address.
   */
  #fill(person: string): Record<string, string> | null {
    const origin = signInConfig(this.#host.env())?.origin;
    const [sent] = this.#db
      .select({ person: links.person })
      .from(links)
      .where(eq(links.person, person))
      .all();
    if (origin === undefined || sent === undefined) {
      return null;
    }
    const path = this.#host.linkOf(person);
    return path === null ? null : { link: `${origin}${path}` };
  }

  /**
   * Records in the log that a mail was sent or ended failed, and why, by
   * its kind: `mail.link.sent`, `mail.link.failed.recipient_suppressed`.
   * Never its words or its address.
   */
  #settled(state: MailState, now: number): void {
    const [kind = "mail"] = state.key.split("/");
    const reason = (state.reason ?? "unknown")
      .replace(/^E_|^mail\./u, "")
      .toLowerCase();
    const what =
      state.state === "sent"
        ? `mail.${kind}.sent`
        : `mail.${kind}.failed.${reason}`;
    this.#db
      .insert(events)
      .values({
        at: new Date(now).toISOString(),
        by: whoIs({ type: "system" }),
        what,
        about: state.about,
      })
      .run();
  }
}
