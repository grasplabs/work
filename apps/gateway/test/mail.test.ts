import { mailMaxBytes } from "@grasp-os/mail/sender";
import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { MailControl } from "../src/mail-control.ts";
import { quotaOf } from "../src/mail-quota.ts";
import { Mail } from "../src/mail.ts";
import { rateLimiter } from "./rate-limiter.ts";

// The gateway's mail (src/mail.ts), with Cloudflare's Email Sending stood
// in for: no `send_email` delivers locally. The last test reaches it as a
// core does, across a service binding with props, on local Email Sending
// and a local limit of one mail a minute (vite.config.ts). That a Workers for Platforms
// user Worker reaches a named entrypoint with the props its binding sets
// was tried on a real namespace (2026-12-03, a throwaway pair). Cloudflare's
// rate limiter is stood in for too, one window at a time. The ways it can
// fail, tried here:
// 1. A core sends as someone else: another sender, or a binding without
//    props naming an organization.
// 2. A mail reaches more than one person, or carries headers or a size the
//    sender never sends: a list or a line break in an address, the subject
//    or a header value adds a recipient or a header.
// 3. One organization floods the sending domain every organization shares,
//    or its burst holds back another's mail; or a mail past the limit is
//    refused for good rather than tried again.
// 4. Email Sending's refusal loses its code on the way back to core, which
//    sorts what is tried again by it; or a failure of the gateway's own
//    (no stage set, a transport error with no code) ends a mail for good.
// 5. A log line names an address, a subject or a word of a mail.
// 6. An organization sends past its day: from several locations at once,
//    which a per-minute limit counts apart, or on after staff stopped it;
//    or its day never ends, or another organization's count holds it back.
//    The day is ended by moving the clock: its objects run in the tests'
//    isolate. Or a roster that fills the day locks guests out of their
//    sign-in codes, or a stop lets codes through; or an unreadable record
//    read as no limit and no stop. A core that marks every mail a code is
//    held by the limit a minute and the stop alone: the owner accepts it.

const staging = {
  name: "Grasp",
  email: "onboarding@mail.staging.joingrasp.app",
};

/** A mail as core hands it over. */
const handed = (more: Record<string, unknown> = {}) => ({
  from: staging,
  to: "oli@acme.test",
  subject: "Your personal link",
  text: "Hello Oli.",
  html: "<p>Hello Oli.</p>",
  replyTo: "ada@acme.test",
  headers: {
    "List-Unsubscribe": "<mailto:ada@acme.test?subject=Unsubscribe>",
    "Content-Language": "en",
  },
  ...more,
});

/** Email Sending as a `send_email` binding: enforces optional `allowedSenderAddresses` just like Cloudflare. */
const emailSending = (
  refusal?: string,
  allowedSenderAddresses?: readonly string[]
) => {
  const given: unknown[] = [];
  const binding = {
    send: async (message: unknown) => {
      if (allowedSenderAddresses !== undefined) {
        const fromField: unknown =
          typeof message === "object" && message !== null
            ? Reflect.get(message, "from")
            : undefined;
        const fromEmail: unknown =
          typeof fromField === "object" && fromField !== null
            ? Reflect.get(fromField, "email")
            : fromField;
        if (
          typeof fromEmail !== "string" ||
          !allowedSenderAddresses.includes(fromEmail)
        ) {
          throw Object.assign(new Error("sender not allowed by binding"), {
            code: "E_SENDER_NOT_VERIFIED",
          });
        }
      }
      given.push(message);
      if (refusal !== undefined) {
        throw Object.assign(new Error("refused"), { code: refusal });
      }
      return await Promise.resolve({ messageId: "<1@mail.test>" });
    },
  };
  return { given, binding };
};

/** The entrypoint as a core's binding with `props` reaches it. */
const mailFor = (
  props: unknown,
  binding: object,
  limiter: object = rateLimiter(100),
  stage = "staging",
  teammateBinding: object = binding
) => {
  const context = {
    props,
    waitUntil: () => {},
    passThroughOnException: () => {},
  };
  const made: unknown = Reflect.construct(Mail, [
    context,
    {
      STAGE: stage,
      MAIL: binding,
      TEAMMATE_MAIL: teammateBinding,
      MAIL_LIMIT: limiter,
      MAIL_QUOTA: env.MAIL_QUOTA,
      DURABLE_OBJECT_JURISDICTION: "none",
    },
  ]);
  if (!(made instanceof Mail)) {
    throw new TypeError("expected the mail entrypoint");
  }
  return made;
};

/** The code a send failed with, or `sent`. */
const outcome = async (work: () => Promise<unknown>): Promise<string> => {
  try {
    await work();
    return "sent";
  } catch (error) {
    const code: unknown =
      typeof error === "object" && error !== null
        ? Reflect.get(error, "code")
        : undefined;
    return typeof code === "string" ? code : "no code";
  }
};

const across = async (props: object, more = {}): Promise<string> =>
  await outcome(async () => await exports.Mail({ props }).send(handed(more)));

describe("the gateway's mail", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("routes onboarding mail through MAIL and teammate mail through TEAMMATE_MAIL with binding-level sender restriction", async () => {
    // MAIL is locked strictly to the stage onboarding address (matches wrangler.jsonc).
    const onboarding = emailSending(undefined, [staging.email]);
    const teammate = emailSending();
    // Gateway test env runs with STAGE = "staging" -> uses `graspmail-staging.com`.
    const entrypoint = mailFor(
      { organization: "acme" },
      onboarding.binding,
      rateLimiter(100),
      "staging",
      teammate.binding
    );
    await entrypoint.send(handed());
    await entrypoint.send(
      handed({
        from: { name: "Nova", email: "nova.acme-4821@graspmail-staging.com" },
        replyTo: "nova.acme-4821@graspmail-staging.com",
        headers: {
          "Auto-Submitted": "auto-generated",
          "In-Reply-To": "<thread-1@hofstra.test>",
          References: "<thread-1@hofstra.test>",
        },
      })
    );

    // Cross-binding rejection: if TEAMMATE_MAIL were wrongly restricted to onboarding, teammate send fails.
    const misconfigured = mailFor(
      { organization: "acme" },
      onboarding.binding,
      rateLimiter(100),
      "staging",
      emailSending(undefined, [staging.email]).binding
    );
    const crossBindingRejected = await outcome(async () => {
      await misconfigured.send(
        handed({
          from: {
            name: "Nova",
            email: "nova.acme-4821@graspmail-staging.com",
          },
          replyTo: "nova.acme-4821@graspmail-staging.com",
          headers: { "Auto-Submitted": "auto-generated" },
        })
      );
    });

    // Cross-organization spoofing (valid teammate headers, wrong org) -> E_SENDER_NOT_VERIFIED!
    const spoofedOrg = await outcome(async () => {
      await entrypoint.send(
        handed({
          from: {
            name: "Nova",
            email: "nova.globex-9999@graspmail-staging.com",
          },
          replyTo: "nova.globex-9999@graspmail-staging.com",
          headers: { "Auto-Submitted": "auto-generated" },
        })
      );
    });

    // Cross-stage spoofing (staging gateway trying to send as prod graspmail.com) -> E_SENDER_NOT_VERIFIED!
    const spoofedStage = await outcome(async () => {
      await entrypoint.send(
        handed({
          from: { name: "Nova", email: "nova.acme-4821@graspmail.com" },
          replyTo: "nova.acme-4821@graspmail.com",
          headers: { "Auto-Submitted": "auto-generated" },
        })
      );
    });

    // Real workerd binding check across exports.Mail (uses real Miniflare MAIL + TEAMMATE_MAIL).
    const acrossTeammate = await across(
      { organization: "acme-tm" },
      {
        from: {
          name: "Nova",
          email: "nova.acme-tm-4821@graspmail-staging.com",
        },
        replyTo: "nova.acme-tm-4821@graspmail-staging.com",
        headers: { "Auto-Submitted": "auto-generated" },
      }
    );

    expect(teammate.given[0]).toMatchObject({
      headers: { "Auto-Submitted": "auto-generated" },
    });
    expect({
      onboardingCount: onboarding.given.length,
      teammateCount: teammate.given.length,
      crossBindingRejected,
      spoofedOrg,
      spoofedStage,
      acrossTeammate,
    }).toStrictEqual({
      onboardingCount: 1,
      teammateCount: 1,
      crossBindingRejected: "E_SENDER_NOT_VERIFIED",
      spoofedOrg: "E_SENDER_NOT_VERIFIED",
      spoofedStage: "E_SENDER_NOT_VERIFIED",
      acrossTeammate: "sent",
    });
  });

  it("sends an organization's mail from the stage's one sender, to its one recipient, with its reply-to and headers", async () => {
    const sending = emailSending();
    const answer = await mailFor(
      { organization: "acme" },
      sending.binding
    ).send(handed());

    expect({ answer, given: sending.given }).toStrictEqual({
      answer: { messageId: "<1@mail.test>" },
      given: [
        {
          from: staging,
          to: "oli@acme.test",
          subject: "Your personal link",
          text: "Hello Oli.",
          html: "<p>Hello Oli.</p>",
          replyTo: "ada@acme.test",
          headers: {
            "List-Unsubscribe": "<mailto:ada@acme.test?subject=Unsubscribe>",
            "Content-Language": "en",
          },
        },
      ],
    });
  });

  it("sends nothing as anyone else, nor for a binding that names no organization", async () => {
    const sending = emailSending();
    const send = async (props: unknown, more: Record<string, unknown>) =>
      await outcome(
        async () => await mailFor(props, sending.binding).send(handed(more))
      );

    expect({
      production: await send(
        { organization: "acme" },
        { from: { name: "Grasp", email: "onboarding@mail.joingrasp.app" } }
      ),
      ownDomain: await send(
        { organization: "acme" },
        { from: { name: "Ada", email: "ada@acme.test" } }
      ),
      noProps: await send(undefined, {}),
      noOrganization: await send({ script: "grasp-abcdefgh23-connect" }, {}),
      notAnId: await send({ organization: "acme/../other" }, {}),
      given: sending.given.length,
    }).toStrictEqual({
      production: "E_SENDER_NOT_VERIFIED",
      ownDomain: "E_SENDER_NOT_VERIFIED",
      noProps: "E_SENDER_NOT_VERIFIED",
      noOrganization: "E_SENDER_NOT_VERIFIED",
      notAnId: "E_SENDER_NOT_VERIFIED",
      given: 0,
    });
  });

  it("sends to one address alone, with no header, line break or size it never sends, refusing each for good", async () => {
    const sending = emailSending();
    const send = async (more: Record<string, unknown>) =>
      await outcome(
        async () =>
          await mailFor({ organization: "acme" }, sending.binding).send(
            handed(more)
          )
      );

    expect({
      two: await send({ to: ["oli@acme.test", "ona@acme.test"] }),
      list: await send({ to: "oli@acme.test, ona@acme.test" }),
      named: await send({ to: "Oli <oli@acme.test>" }),
      toLine: await send({ to: "oli@acme.test\r\nBcc: ona@acme.test" }),
      replyToList: await send({ replyTo: "ada@acme.test, ona@acme.test" }),
      longAddress: await send({ to: `${"o".repeat(250)}@acme.test` }),
      copy: await send({ cc: "ona@acme.test" }),
      blind: await send({ bcc: "ona@acme.test" }),
      subjectLine: await send({ subject: "Hi\r\nBcc: ona@acme.test" }),
      subjectSeparator: await send({ subject: "Hi\u2028Bcc: ona@acme.test" }),
      longSubject: await send({ subject: "x".repeat(999) }),
      header: await send({ headers: { "X-Mailer": "anything" } }),
      unsubscribeLine: await send({
        headers: {
          "List-Unsubscribe": "<mailto:ada@acme.test>\r\nBcc: ona@acme.test",
        },
      }),
      unsubscribeTwo: await send({
        headers: {
          "List-Unsubscribe": "<mailto:ada@acme.test>, <https://acme.test/u>",
        },
      }),
      unsubscribeOther: await send({
        headers: { "List-Unsubscribe": "<javascript:alert(1)>" },
      }),
      languageLine: await send({
        headers: { "Content-Language": "en\r\nBcc: ona@acme.test" },
      }),
      languageList: await send({ headers: { "Content-Language": "en, de" } }),
      large: await send({ html: "x".repeat(mailMaxBytes) }),
      // Its addresses and headers count too: subject, text and HTML alone
      // are just within it.
      largeAll: await send({
        subject: "",
        text: "x".repeat(mailMaxBytes / 2),
        html: "x".repeat(mailMaxBytes / 2),
      }),
      notAMail: await outcome(
        async () =>
          await mailFor({ organization: "acme" }, sending.binding).send(
            "a string"
          )
      ),
      given: sending.given.length,
    }).toStrictEqual({
      two: "E_VALIDATION_ERROR",
      list: "E_VALIDATION_ERROR",
      named: "E_VALIDATION_ERROR",
      toLine: "E_VALIDATION_ERROR",
      replyToList: "E_VALIDATION_ERROR",
      longAddress: "E_VALIDATION_ERROR",
      copy: "E_VALIDATION_ERROR",
      blind: "E_VALIDATION_ERROR",
      subjectLine: "E_VALIDATION_ERROR",
      subjectSeparator: "E_VALIDATION_ERROR",
      longSubject: "E_VALIDATION_ERROR",
      header: "E_VALIDATION_ERROR",
      unsubscribeLine: "E_VALIDATION_ERROR",
      unsubscribeTwo: "E_VALIDATION_ERROR",
      unsubscribeOther: "E_VALIDATION_ERROR",
      languageLine: "E_VALIDATION_ERROR",
      languageList: "E_VALIDATION_ERROR",
      large: "E_CONTENT_TOO_LARGE",
      largeAll: "E_CONTENT_TOO_LARGE",
      notAMail: "E_VALIDATION_ERROR",
      given: 0,
    });
  });

  it("holds an organization to its mail a minute, to be tried again, and its burst holds back no other organization's", async () => {
    const sending = emailSending();
    const limiter = rateLimiter(2);
    const send = async (organization: string, more = {}) =>
      await outcome(
        async () =>
          await mailFor({ organization }, sending.binding, limiter).send(
            handed(more)
          )
      );

    const burst = [await send("acme"), await send("acme"), await send("acme")];
    const refusedForGood = await send("acme", { to: "oli@acme.test, x@y.z" });
    const other = await send("globex");
    limiter.nextWindow();
    const later = await send("acme");

    expect({
      burst,
      refusedForGood,
      other,
      later,
      given: sending.given.length,
    }).toStrictEqual({
      burst: ["sent", "sent", "E_RATE_LIMIT_EXCEEDED"],
      refusedForGood: "E_VALIDATION_ERROR",
      other: "sent",
      later: "sent",
      given: 4,
    });
  });

  it("answers Email Sending's refusal with its own code", async () => {
    const sending = emailSending("E_DAILY_LIMIT_EXCEEDED");

    await expect(
      outcome(
        async () =>
          await mailFor({ organization: "acme" }, sending.binding).send(
            handed()
          )
      )
    ).resolves.toBe("E_DAILY_LIMIT_EXCEEDED");
  });

  it("answers a failure of its own, no stage set or a transport error with no code, as one core tries again", async () => {
    const sending = emailSending();
    const failing = {
      send: async () => await Promise.reject(new TypeError("no code")),
    };

    expect({
      noStage: await outcome(
        async () =>
          await mailFor(
            { organization: "acme" },
            sending.binding,
            rateLimiter(100),
            "preview"
          ).send(handed())
      ),
      noCode: await outcome(
        async () =>
          await mailFor({ organization: "acme" }, failing).send(handed())
      ),
      given: sending.given.length,
    }).toStrictEqual({
      noStage: "E_INTERNAL_SERVER_ERROR",
      noCode: "E_INTERNAL_SERVER_ERROR",
      given: 0,
    });
  });

  it("logs whose mail it was and what became of it, never an address, a subject or a word of it", async () => {
    const lines: unknown[] = [];
    vi.spyOn(console, "info").mockImplementation((line: unknown) => {
      lines.push(line);
    });
    vi.spyOn(console, "warn").mockImplementation((line: unknown) => {
      lines.push(line);
    });
    await mailFor({ organization: "acme" }, emailSending().binding).send(
      handed()
    );
    await outcome(
      async () =>
        await mailFor(
          { organization: "acme" },
          emailSending("E_RECIPIENT_SUPPRESSED").binding
        ).send(handed())
    );
    const said = JSON.stringify(lines);

    expect({
      lines,
      named: ["oli@acme.test", "ada@acme.test", "personal link", "Hello"].some(
        (word) => said.includes(word)
      ),
    }).toStrictEqual({
      lines: [
        {
          event: "gateway.mail_sent",
          organization: "acme",
          messageId: "<1@mail.test>",
        },
        {
          event: "gateway.mail_not_sent",
          organization: "acme",
          code: "E_RECIPIENT_SUPPRESSED",
        },
      ],
      named: false,
    });
  });

  it("answers a core across its binding with each refusal's code, holding each organization to its own limit", async () => {
    const acme = { organization: crypto.randomUUID() };
    const globex = { organization: crypto.randomUUID() };

    expect({
      first: await across(acme),
      over: await across(acme),
      other: await across(globex),
      malformed: await across(acme, { to: "oli@acme.test, x@y.test" }),
      noOrganization: await across({}),
    }).toStrictEqual({
      first: "sent",
      over: "E_RATE_LIMIT_EXCEEDED",
      other: "sent",
      malformed: "E_VALIDATION_ERROR",
      noOrganization: "E_SENDER_NOT_VERIFIED",
    });
  });
});

/** What became of a send of `organization`'s, with its daily limit when one refused it. */
const dayOutcome = async (organization: string, more = {}) => {
  try {
    await mailFor({ organization }, emailSending().binding).send(handed(more));
    return "sent";
  } catch (error) {
    const got = (name: string): unknown =>
      typeof error === "object" && error !== null
        ? Reflect.get(error, name)
        : undefined;
    const code = got("code");
    const limit = got("limit");
    return typeof limit === "number" ? `${String(code)} ${limit}` : code;
  }
};

/** Whether the deployer's call `work` was taken or refused. */
const refused = async (work: () => Promise<unknown>) => {
  try {
    await work();
    return "taken";
  } catch {
    return "refused";
  }
};

describe("an organization's day of mail", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // Handed on with Email Sending's disposer, an answer holds the gateway's
  // call open until core lets go of it (packages/shared/src/rpc-answers.ts).
  it("answers a core's mail as Email Sending answered it, holding nothing of the call to Email Sending", async () => {
    const sent: unknown = await mailFor(
      { organization: crypto.randomUUID() },
      env.MAIL
    ).send(handed());
    const answer = typeof sent === "object" && sent !== null ? sent : {};

    expect({
      messageId: typeof Reflect.get(answer, "messageId"),
      held: Reflect.ownKeys(answer).filter(
        (key) => typeof Reflect.get(answer, key) === "function"
      ),
    }).toStrictEqual({ messageId: "string", held: [] });
  });

  // Handed on with the quota object's disposer, an answer holds the
  // deployer's call open until the deployer lets go of it
  // (packages/shared/src/rpc-answers.ts).
  it("answers the deployer with an organization's quota as data alone, holding nothing of the call to its quota's object", async () => {
    const acme = crypto.randomUUID();
    const context = { waitUntil: () => {}, passThroughOnException: () => {} };
    const control: unknown = Reflect.construct(MailControl, [context, env]);
    if (!(control instanceof MailControl)) {
      throw new TypeError("expected the mail control entrypoint");
    }

    const answers = {
      set: await control.setCap(acme, 2),
      stopped: await control.setStopped(acme, true),
      limits: await control.limitsOf(acme),
    };

    expect({
      answers,
      held: Object.values(answers).flatMap((answer) =>
        Reflect.ownKeys(answer).filter(
          (key) => typeof Reflect.get(answer, key) === "function"
        )
      ),
    }).toStrictEqual({
      answers: {
        set: { cap: 2, stopped: false, sentToday: 0 },
        stopped: { cap: 2, stopped: true, sentToday: 0 },
        limits: { cap: 2, stopped: true, sentToday: 0 },
      },
      held: [],
    });
  });

  it("holds an organization to its daily limit, saying the limit, until the next UTC day, and no other organization", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: Date.parse("2026-12-03T23:50:00.000Z"),
    });
    const acme = crypto.randomUUID();
    const globex = crypto.randomUUID();
    const set = await exports.MailControl.setCap(acme, 2);
    const day = [
      await dayOutcome(acme),
      await dayOutcome(acme),
      await dayOutcome(acme),
    ];
    const other = await dayOutcome(globex);
    const counted = await exports.MailControl.limitsOf(acme);
    vi.setSystemTime(Date.parse("2026-12-04T00:00:00.000Z"));
    const nextDay = await dayOutcome(acme);

    expect({ set, day, other, counted, nextDay }).toStrictEqual({
      set: { cap: 2, stopped: false, sentToday: 0 },
      day: ["sent", "sent", "E_DAILY_LIMIT_EXCEEDED 2"],
      other: "sent",
      counted: { cap: 2, stopped: false, sentToday: 2 },
      nextDay: "sent",
    });
  });

  it("refuses every mail of an organization staff stopped, for good, until they start it again", async () => {
    const acme = crypto.randomUUID();
    const before = await exports.MailControl.limitsOf(acme);
    await exports.MailControl.setStopped(acme, true);
    const stopped = [await dayOutcome(acme), await dayOutcome(acme)];
    const other = await dayOutcome(crypto.randomUUID());
    const after = await exports.MailControl.setStopped(acme, false);
    const again = await dayOutcome(acme);

    expect({ before, stopped, other, after, again }).toStrictEqual({
      before: { cap: 1000, stopped: false, sentToday: 0 },
      stopped: ["E_ACCOUNT_SUSPENDED", "E_ACCOUNT_SUSPENDED"],
      other: "sent",
      after: { cap: 1000, stopped: false, sentToday: 0 },
      again: "sent",
    });
  });

  it("takes from the deployer only an organization's id and a limit it may have", async () => {
    expect({
      notAnId: await refused(
        async () => await exports.MailControl.limitsOf("acme/../other")
      ),
      zero: await refused(
        async () => await exports.MailControl.setCap(crypto.randomUUID(), 0)
      ),
      fraction: await refused(
        async () => await exports.MailControl.setCap(crypto.randomUUID(), 1.5)
      ),
    }).toStrictEqual({
      notAnId: "refused",
      zero: "refused",
      fraction: "refused",
    });
  });

  it("sends a guest's sign-in code past the day's limit, uncounted, and none while stopped", async () => {
    const acme = crypto.randomUUID();
    await exports.MailControl.setCap(acme, 2);
    const code = { signInCode: true };
    const roster = [await dayOutcome(acme), await dayOutcome(acme)];
    const atLimit = {
      roster: await dayOutcome(acme),
      code: await dayOutcome(acme, code),
    };
    const counted = await exports.MailControl.limitsOf(acme);
    await exports.MailControl.setStopped(acme, true);
    const stopped = await dayOutcome(acme, code);

    expect({ roster, atLimit, counted, stopped }).toStrictEqual({
      roster: ["sent", "sent"],
      atLimit: { roster: "E_DAILY_LIMIT_EXCEEDED 2", code: "sent" },
      counted: { cap: 2, stopped: false, sentToday: 2 },
      stopped: "E_ACCOUNT_SUSPENDED",
    });
  });

  it("holds a core that marks every mail a sign-in code only to the limit a minute, not the day's", async () => {
    const acme = crypto.randomUUID();
    await exports.MailControl.setCap(acme, 1);
    // The limit a minute, three here, as Cloudflare counts it for one location.
    const minute = rateLimiter(3);
    const outcomes: string[] = [];
    for (let sent = 0; sent < 5; sent += 1) {
      outcomes.push(
        // oxlint-disable-next-line no-await-in-loop -- one mail after another
        await outcome(
          async () =>
            await mailFor(
              { organization: acme },
              emailSending().binding,
              minute
            ).send(handed({ signInCode: true }))
        )
      );
    }

    expect({
      outcomes,
      counted: await exports.MailControl.limitsOf(acme),
    }).toStrictEqual({
      outcomes: [
        "sent",
        "sent",
        "sent",
        "E_RATE_LIMIT_EXCEEDED",
        "E_RATE_LIMIT_EXCEEDED",
      ],
      counted: { cap: 1, stopped: false, sentToday: 0 },
    });
  });

  it("sends nothing, and sets nothing, on a quota record it can't read", async () => {
    const acme = crypto.randomUUID();
    const quota = quotaOf(
      { MAIL_QUOTA: env.MAIL_QUOTA, DURABLE_OBJECT_JURISDICTION: "none" },
      acme
    );
    const stored = async () =>
      await runInDurableObject(quota, (_instance, state) => ({
        settings: state.storage.kv.get("settings"),
        count: state.storage.kv.get("count"),
      }));
    await runInDurableObject(quota, (_instance, state) => {
      state.storage.kv.put("settings", { stopped: "no" });
    });
    const unreadableSettings = {
      send: await dayOutcome(acme),
      setCap: await refused(
        async () => await exports.MailControl.setCap(acme, 5000)
      ),
      setStopped: await refused(
        async () => await exports.MailControl.setStopped(acme, false)
      ),
      stored: await stored(),
    };
    await runInDurableObject(quota, (_instance, state) => {
      state.storage.kv.put("settings", { stopped: false });
      state.storage.kv.put("count", { day: "today", sent: -1 });
    });
    const unreadableCount = await dayOutcome(acme);

    expect({ unreadableSettings, unreadableCount }).toStrictEqual({
      unreadableSettings: {
        send: "E_INTERNAL_SERVER_ERROR",
        setCap: "refused",
        setStopped: "refused",
        stored: { settings: { stopped: "no" }, count: undefined },
      },
      unreadableCount: "E_INTERNAL_SERVER_ERROR",
    });
  });
});
