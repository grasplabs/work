import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { onboardingStore } from "../src/onboarding/store-stub.ts";
import {
  deliverMail,
  mailAbout,
  mailsByAbout,
  queueMail,
} from "../src/platform/mail-outbox.ts";
import type { MailToQueue } from "../src/platform/mail-outbox.ts";
import type { SendOutcome } from "../src/platform/mail.ts";
import { adminCommands } from "./admin-command.ts";
import {
  captureMail,
  dayLimitMail,
  deliverUntil,
  limitMail,
  releaseRoster,
  setStoreEnv,
} from "./mail-capture.ts";
import { onboardingLog } from "./onboarding-log.ts";
import { mailOf, queued } from "./onboarding-state.ts";

// The mail outbox (src/platform/mail-outbox.ts), in the onboarding's store,
// with Email Sending stood in for (test/mail-capture.ts). The ways it can fail,
// tried here:
//
// - A mail going twice: queued twice, or delivered twice.
// - A mail lost to a quota or a passing failure.
// - A burst run into the gateway's limit, or a rate limit's refusals
//   spending a mail's tries until it ends failed.
// - What is over a day's limit lost, ended late, or sent before the next
//   day; mail Grasp's staff stopped tried again; the company's admin not
//   told of either.
// - A mail that can never go retried for nothing, or failing unseen: a
//   suppressed recipient, a sender not verified, no sender at all.
// - A mail withheld told from the others by what became of it.

const minuteMs = 60 * 1000;

/** A store of its own, apart from the deployment's. */
const newStore = () => env.ONBOARDING.getByName(`mail-${crypto.randomUUID()}`);

/** A mail with no link in it. */
const note = (key: string): MailToQueue => ({
  key,
  to: "oli@acme.test",
  about: "oli",
  fill: null,
  mail: {
    subject: "Hello",
    text: "Hello Oli.",
    html: "<p>Hello Oli.</p>",
    replyTo: "ada@acme.test",
    unsubscribe: "mailto:ada@acme.test?subject=Unsubscribe",
    language: "en",
  },
});

/** What the store's log has of mail, oldest first. */
const mailLog = async (store: ReturnType<typeof newStore>) => {
  const entries = await onboardingLog("mail", store);
  return entries.map(({ what, about }) => ({ what, person: about }));
};

describe("the mail outbox", () => {
  it("sends a mail once, however often it is queued and delivered", async () => {
    const store = newStore();
    const mail = await captureMail(store);
    const first = await queued(store, note("note/once"));
    const again = await queued(store, note("note/once"));
    await store.deliverMail();
    await store.deliverMail(Date.now() + 60 * minuteMs);
    const once = await mailOf(store, "note/once");
    expect({
      first,
      again,
      sent: mail.sent.length,
      state: once?.state,
    }).toStrictEqual({ first: true, again: false, sent: 1, state: "sent" });
    expect(mail.sent[0]).toMatchObject({
      from: { name: "Stephen at Grasp", email: "onboarding@mail.grasp.test" },
      to: "oli@acme.test",
      replyTo: "ada@acme.test",
      text: "Hello Oli.",
      html: "<p>Hello Oli.</p>",
      headers: {
        "List-Unsubscribe": "<mailto:ada@acme.test?subject=Unsubscribe>",
        "Content-Language": "en",
      },
    });
  });

  it("reads everyone's mail in one pass, the newest first, as each person's own read has it, and finds a person's by index", async () => {
    const store = newStore();
    await queued(store, note("note/first"));
    await queued(store, { ...note("note/ada"), about: "ada" });
    await queued(store, note("note/second"));
    await queued(store, { ...note("note/nobody"), about: null });
    const read = await runInDurableObject(store, (_instance, state) => {
      const { sql } = state.storage;
      const all = mailsByAbout(sql);
      const asked: string[] = [];
      const own = mailAbout(
        new Proxy(sql, {
          get: (target, key): unknown =>
            key === "exec"
              ? (query: string, ...values: unknown[]) => {
                  asked.push(query);
                  return target.exec(query, ...values);
                }
              : Reflect.get(target, key),
        }),
        "oli"
      );
      const plan = sql
        .exec<{ detail: string }>(
          `EXPLAIN QUERY PLAN ${asked.join(",")}`,
          "oli"
        )
        .toArray()
        .map(({ detail }) => detail);
      return {
        whom: [...all.keys()].toSorted(),
        oli: all.get("oli")?.map(({ key }) => key),
        sameAsOwn: JSON.stringify(all.get("oli")) === JSON.stringify(own),
        indexed: plan.some((detail) => detail.includes("mail_outbox_about")),
      };
    });
    expect(read).toStrictEqual({
      whom: ["ada", "oli"],
      oli: ["note/second", "note/first"],
      sameAsOwn: true,
      indexed: true,
    });
  });

  it("tries a mail again after a passing failure, and sends it then", async () => {
    const store = newStore();
    const mail = await captureMail(store, "E_INTERNAL_SERVER_ERROR");
    await queued(store, note("note/quota"));
    await store.deliverMail();
    const waiting = await mailOf(store, "note/quota");
    // Not before its backoff, then once.
    await store.deliverMail(Date.now() + minuteMs);
    const early = mail.tried.length;
    await store.deliverMail(Date.now() + 6 * minuteMs);
    const sent = await mailOf(store, "note/quota");
    expect({
      waiting: { state: waiting?.state, reason: waiting?.reason },
      early,
      tried: mail.tried.length,
      sent: mail.sent.length,
      state: sent?.state,
    }).toStrictEqual({
      waiting: { state: "queued", reason: "E_INTERNAL_SERVER_ERROR" },
      early: 1,
      tried: 2,
      sent: 1,
      state: "sent",
    });
  });

  it("never sends a mail withheld, and settles it as the sender does with the others, never as one refused over its own recipient", async () => {
    const store = newStore();
    const sent: SendOutcome = { outcome: "sent", messageId: "" };
    /** What becomes of a mail withheld, queued first, beside one that came to `other`; and how many were sent. */
    const beside = async (
      other: SendOutcome | null,
      name: string,
      alone: SendOutcome = sent
    ) =>
      await runInDurableObject(store, async (_instance, state) => {
        const { sql } = state.storage;
        const withheld = `withheld/${name}`;
        const now = Date.now();
        queueMail(sql, note(withheld), now);
        if (other !== null) {
          queueMail(sql, note(`other/${name}`), now);
        }
        let tried = 0;
        const audited: string[] = [];
        await deliverMail(sql, {
          send: async () => {
            tried += 1;
            return await Promise.resolve(other ?? sent);
          },
          fill: () => ({}),
          withheld: ({ key }) => (key === withheld ? alone : null),
          settled: ({ key }) => {
            audited.push(key);
          },
          now,
        });
        const mails = mailAbout(sql, "oli");
        const of = (key: string) => {
          const mail = mails.find((each) => each.key === key);
          return [mail?.state, mail?.attempts, mail?.reason];
        };
        const as = {
          withheld: of(withheld),
          other: of(`other/${name}`),
          tried,
          audited,
        };
        sql.exec("DELETE FROM mail_outbox");
        return as;
      });
    expect({
      sent: await beside(sent, "sent"),
      stopped: await beside(
        { outcome: "failed", reason: "E_ACCOUNT_SUSPENDED" },
        "stopped"
      ),
      unverified: await beside(
        { outcome: "failed", reason: "E_SENDER_NOT_VERIFIED" },
        "unverified",
        { outcome: "failed", reason: "E_ACCOUNT_SUSPENDED" }
      ),
      limited: await beside(
        { outcome: "busy", reason: "E_RATE_LIMIT_EXCEEDED" },
        "limited"
      ),
      passing: await beside(
        { outcome: "retry", reason: "mail.unreachable" },
        "passing"
      ),
      refused: await beside(
        { outcome: "failed", reason: "E_RECIPIENT_SUPPRESSED" },
        "refused",
        { outcome: "failed", reason: "E_ACCOUNT_SUSPENDED" }
      ),
      invalid: await beside(
        { outcome: "failed", reason: "E_VALIDATION_ERROR" },
        "invalid"
      ),
      alone: await beside(null, "alone"),
    }).toStrictEqual({
      sent: {
        withheld: ["sent", 1, "mail.withheld"],
        other: ["sent", 1, null],
        tried: 1,
        audited: ["other/sent"],
      },
      stopped: {
        withheld: ["failed", 1, "E_ACCOUNT_SUSPENDED"],
        other: ["failed", 1, "E_ACCOUNT_SUSPENDED"],
        tried: 1,
        audited: ["other/stopped"],
      },
      unverified: {
        withheld: ["failed", 1, "E_SENDER_NOT_VERIFIED"],
        other: ["failed", 1, "E_SENDER_NOT_VERIFIED"],
        tried: 1,
        audited: ["other/unverified"],
      },
      limited: {
        withheld: ["queued", 0, "E_RATE_LIMIT_EXCEEDED"],
        other: ["queued", 0, "E_RATE_LIMIT_EXCEEDED"],
        tried: 1,
        audited: [],
      },
      passing: {
        withheld: ["queued", 1, "mail.unreachable"],
        other: ["queued", 1, "mail.unreachable"],
        tried: 1,
        audited: [],
      },
      refused: {
        withheld: ["sent", 1, "mail.withheld"],
        other: ["failed", 1, "E_RECIPIENT_SUPPRESSED"],
        tried: 1,
        audited: ["other/refused"],
      },
      invalid: {
        withheld: ["sent", 1, "mail.withheld"],
        other: ["failed", 1, "E_VALIDATION_ERROR"],
        tried: 1,
        audited: ["other/invalid"],
      },
      alone: {
        withheld: ["sent", 1, "mail.withheld"],
        other: [undefined, undefined, undefined],
        tried: 0,
        audited: [],
      },
    });
  });

  it("sends a roster larger than one delivery at its pace, none refused under the gateway's limit", async () => {
    const store = newStore();
    const mail = await limitMail(store, 200);
    const released = await releaseRoster(store, 250);
    const from = Date.now();
    const done = await deliverUntil(store, from, from + 60 * minuteMs, mail);
    expect({
      released: released.length,
      done,
      sent: mail.sent.length,
      refused: mail.tried.length - mail.sent.length,
    }).toStrictEqual({ released: 250, done: null, sent: 250, refused: 0 });
  });

  it("tries a mail a rate limit held back again after a minute, without counting it as a try", async () => {
    const store = newStore();
    // Held back more often than a mail is ever tried.
    const mail = await captureMail(
      store,
      ...Array.from({ length: 13 }, () => "E_RATE_LIMIT_EXCEEDED")
    );
    await queued(store, note("note/busy"));
    await store.deliverMail();
    const from = Date.now();
    await store.deliverMail(from + 30 * 1000);
    const early = mail.tried.length;
    for (let minute = 1; minute <= 12; minute += 1) {
      // oxlint-disable-next-line no-await-in-loop
      await store.deliverMail(from + minute * (minuteMs + 1000));
    }
    const waiting = await mailOf(store, "note/busy");
    await store.deliverMail(from + 13 * (minuteMs + 1000));
    const sent = await mailOf(store, "note/busy");
    expect({
      early,
      waiting: [waiting?.state, waiting?.attempts, waiting?.reason],
      tried: mail.tried.length,
      sent: [sent?.state, sent?.attempts],
    }).toStrictEqual({
      early: 1,
      waiting: ["queued", 0, "E_RATE_LIMIT_EXCEEDED"],
      tried: 14,
      sent: ["sent", 1],
    });
  });

  it("ends a mail held back for more than a day failed, rather than sending it late", async () => {
    const store = newStore();
    const mail = await captureMail(
      store,
      ...Array.from({ length: 3 }, () => "E_RATE_LIMIT_EXCEEDED")
    );
    const from = Date.now();
    await queued(store, note("note/late"));
    await store.deliverMail();
    await store.deliverMail(from + 23 * 60 * minuteMs);
    const within = await mailOf(store, "note/late");
    await store.deliverMail(from + 24 * 60 * minuteMs + minuteMs);
    const late = await mailOf(store, "note/late");
    expect({
      within: [within?.state, within?.reason],
      late: [late?.state, late?.reason],
      tried: mail.tried.length,
      sent: mail.sent.length,
      log: await mailLog(store),
    }).toStrictEqual({
      within: ["queued", "E_RATE_LIMIT_EXCEEDED"],
      late: ["failed", "mail.expired"],
      tried: 2,
      sent: 0,
      log: [{ what: "mail.note.failed.expired", person: "oli" }],
    });
  });

  it("sends what is over a day's limit on the next days (UTC), the limit a day, none counted as a try or ended late, a later refusal included, and tells the admin while it waits", async () => {
    // The store's clock held on a Tuesday morning (UTC): its objects run in
    // the tests' isolate, every delivery says its own time, and no alarm of
    // its own comes due meanwhile.
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.parse("2031-10-07T10:00:00.000Z"),
    });
    try {
      const store = newStore();
      const mail = await dayLimitMail(store, 100);
      await releaseRoster(store, 250);
      // Each day's deliveries, from its start (the first from now) to the
      // next day's.
      const days = [
        [Date.now(), Date.parse("2031-10-08T00:00:00.000Z")],
        [
          Date.parse("2031-10-08T00:00:00.000Z"),
          Date.parse("2031-10-09T00:00:00.000Z"),
        ],
        [
          Date.parse("2031-10-09T00:00:00.000Z"),
          Date.parse("2031-10-10T00:00:00.000Z"),
        ],
      ] as const;
      const sentBy: number[] = [];
      const held: unknown[] = [];
      for (const [day, [from, until]] of days.entries()) {
        if (day === 2) {
          // The third day's first try refused by the limit a minute: the
          // mail it held, queued two days ago, still goes.
          mail.plan.push("E_RATE_LIMIT_EXCEEDED");
        }
        // oxlint-disable-next-line no-await-in-loop -- one day after another
        await deliverUntil(store, from, until, mail);
        sentBy.push(mail.sent.length);
        // oxlint-disable-next-line no-await-in-loop -- one day after another
        const { mailHeld } = await store.view(
          new Date(until - 1).toISOString()
        );
        held.push(mailHeld);
      }
      const to = new Set(
        mail.sent.map((message) => JSON.stringify(message.to))
      );
      expect({ sentBy, held, people: to.size }).toStrictEqual({
        sentBy: [100, 200, 250],
        held: [
          { kind: "limit", limit: 100 },
          { kind: "limit", limit: 100 },
          null,
        ],
        people: 250,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells the admin of a day's limit only while mail waits for the next day, not once a mail it held fails for a while", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.parse("2031-10-07T10:00:00.000Z"),
    });
    try {
      const store = newStore();
      const mail = await dayLimitMail(store, 1);
      await queued(store, note("note/first"));
      await queued(store, note("note/held"));
      await store.deliverMail();
      const { mailHeld: waiting } = await store.view();
      // At the next day's start the mail it held meets a passing failure.
      const midnight = Date.parse("2031-10-08T00:00:00.000Z");
      mail.moveTo(midnight);
      mail.plan.push("E_INTERNAL_SERVER_ERROR");
      await store.deliverMail(midnight);
      const held = await mailOf(store, "note/held");
      const { mailHeld: failing } = await store.view(
        new Date(midnight + 1000).toISOString()
      );
      expect({
        waiting,
        held: [held?.state, held?.attempts],
        failing,
      }).toStrictEqual({
        waiting: { kind: "limit", limit: 1 },
        held: ["queued", 1],
        failing: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells the admin their mail is paused once staff stop it, even while mail waits for a day's limit", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.parse("2031-10-07T10:00:00.000Z"),
    });
    try {
      const store = newStore();
      const mail = await dayLimitMail(store, 1);
      await queued(store, note("note/first"));
      await queued(store, note("note/held"));
      await store.deliverMail();
      const { mailHeld: atLimit } = await store.view();
      // Staff stop its mail: the next mail fails so.
      mail.plan.push("E_ACCOUNT_SUSPENDED");
      await queued(store, note("note/stopped"));
      await store.deliverMail();
      const { mailHeld: stopped } = await store.view();
      expect({ atLimit, stopped }).toStrictEqual({
        atLimit: { kind: "limit", limit: 1 },
        stopped: { kind: "stopped" },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends what a day's limit holds at once when staff raise the limit, without waiting for the next day", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.parse("2031-10-07T10:00:00.000Z"),
    });
    try {
      // The deployment's own store, which the admin's command reaches.
      const store = onboardingStore(env);
      const mail = await dayLimitMail(store, 100);
      await releaseRoster(store, 150);
      const midnight = Date.parse("2031-10-08T00:00:00.000Z");
      const held = await deliverUntil(store, Date.now(), midnight, mail);
      const atLimit = mail.sent.length;
      // Staff raise its limit at noon: the admin tells core.
      vi.setSystemTime(Date.parse("2031-10-07T12:00:00.000Z"));
      mail.setLimit(1000);
      mail.moveTo(Date.now());
      await adminCommands().deliverMail();
      const { mailHeld } = await store.view();
      expect({
        held,
        atLimit,
        afterRaise: mail.sent.length,
        mailHeld,
      }).toStrictEqual({
        held: midnight,
        atLimit: 100,
        afterRaise: 150,
        mailHeld: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends a mail failed at once while Grasp's staff stopped the company's mail, and tells its admin until a mail goes again", async () => {
    const store = newStore();
    // Stopped for the first mail, started again before the next.
    const mail = await captureMail(store, "E_ACCOUNT_SUSPENDED");
    await queued(store, note("note/stopped"));
    await store.deliverMail();
    const stopped = await mailOf(store, "note/stopped");
    const { mailHeld: told } = await store.view();
    // However long nothing goes, it says so.
    const later = new Date(Date.now() + 3 * 24 * 60 * minuteMs).toISOString();
    const { mailHeld: toldLater } = await store.view(later);
    await queued(store, note("note/again"));
    await store.deliverMail();
    const { mailHeld: after } = await store.view();
    expect({
      stopped: [stopped?.state, stopped?.reason, stopped?.attempts],
      told,
      toldLater,
      tried: mail.tried.length,
      after,
    }).toStrictEqual({
      stopped: ["failed", "E_ACCOUNT_SUSPENDED", 1],
      told: { kind: "stopped" },
      toldLater: { kind: "stopped" },
      tried: 2,
      after: null,
    });
  });

  it("ends a mail to a suppressed recipient failed, at once, and puts it in the log", async () => {
    const store = newStore();
    const mail = await captureMail(
      store,
      "E_RECIPIENT_SUPPRESSED",
      "E_SENDER_NOT_VERIFIED"
    );
    await queued(store, note("note/suppressed"));
    await queued(store, { ...note("note/unverified"), about: null });
    await store.deliverMail();
    await store.deliverMail(Date.now() + 24 * 60 * minuteMs);
    const suppressed = await mailOf(store, "note/suppressed");
    const unverified = await mailOf(store, "note/unverified");
    expect({
      tried: mail.tried.length,
      sent: mail.sent.length,
      suppressed: [suppressed?.state, suppressed?.reason],
      unverified: [unverified?.state, unverified?.reason],
      log: await mailLog(store),
    }).toStrictEqual({
      tried: 2,
      sent: 0,
      suppressed: ["failed", "E_RECIPIENT_SUPPRESSED"],
      unverified: ["failed", "E_SENDER_NOT_VERIFIED"],
      // Each failure is about whom the mail was about, if anyone.
      log: [
        { what: "mail.note.failed.recipient_suppressed", person: "oli" },
        { what: "mail.note.failed.sender_not_verified", person: null },
      ],
    });
  });

  it("tries nothing with no sender, drops what waited, says why with nobody to send from, and names the sending domain only while a sender is set", async () => {
    const store = newStore();
    // Queued while a sender is bound, and held back by a quota.
    const mail = await captureMail(store, "E_RATE_LIMIT_EXCEEDED");
    const bound = await store.view();
    await queued(store, note("note/waits"));
    await store.deliverMail();
    const tried = mail.tried.length;
    const was = await setStoreEnv(store, {
      EMAIL: undefined,
      MAIL_FROM: env.MAIL_FROM,
    });
    let unbound: Awaited<ReturnType<typeof store.view>> | undefined;
    let unsent: Awaited<ReturnType<typeof store.view>> | undefined;
    let waiting: Awaited<ReturnType<typeof mailOf>> = null;
    try {
      // As where mail isn't available: its admin is told so, nothing is
      // tried, and what waited goes: no mail ends failed for want
      // of a sender, nor goes out late once there is one.
      unbound = await store.view();
      await store.deliverMail(Date.now() + 60 * minuteMs);
      waiting = await mailOf(store, "note/waits");
      await setStoreEnv(store, { MAIL_FROM: undefined });
      await captureMail(store);
      // Bound, with no sender set: it sends where it runs, once set.
      unsent = await store.view();
      await queued(store, note("note/no-from"));
      await store.deliverMail();
    } finally {
      await setStoreEnv(store, was);
    }
    const noFrom = await mailOf(store, "note/no-from");
    const log = await mailLog(store);
    expect({
      sends: bound.mailSends,
      unbound: unbound?.mailSends,
      noSenderSet: unsent?.mailSends,
      // The domain its admin lets through, from MAIL_FROM, never guessed.
      domain: bound.mailDomain,
      noDomain: unsent?.mailDomain,
      waiting: [waiting?.state, waiting?.reason, tried],
      noFrom: noFrom?.reason,
      log: log.map(({ what }) => what),
    }).toStrictEqual({
      sends: true,
      unbound: false,
      noSenderSet: true,
      domain: "mail.grasp.test",
      noDomain: null,
      // Tried once, then dropped.
      waiting: [undefined, undefined, 1],
      noFrom: "mail.no_from",
      log: ["mail.note.failed.no_from"],
    });
  });
});
