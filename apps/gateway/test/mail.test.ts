import { mailMaxBytes } from "@grasp-os/mail/sender";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { Mail } from "../src/mail.ts";

// The gateway's mail (src/mail.ts), with Cloudflare's Email Sending stood
// in for: no `send_email` delivers locally. That a Workers for Platforms
// user Worker reaches a named entrypoint with the props its binding sets
// was tried on a real namespace (2026-12-03, a throwaway pair). The ways it
// can fail, tried here:
// 1. A core sends as someone else: another sender, or a binding without
//    props naming an organization.
// 2. A mail reaches more than one person, or carries headers or a size the
//    sender never sends.
// 3. Email Sending's refusal loses its code on the way back to core, which
//    sorts what is tried again by it.
// 4. A log line names an address, a subject or a word of a mail.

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

/** Email Sending as the gateway's `MAIL` binding: what it was given, and how it answers. */
const emailSending = (refusal?: string) => {
  const given: unknown[] = [];
  const binding = {
    send: async (message: unknown) => {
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
const mailFor = (props: unknown, binding: object) => {
  const context = {
    props,
    waitUntil: () => {},
    passThroughOnException: () => {},
  };
  const made: unknown = Reflect.construct(Mail, [
    context,
    { STAGE: "staging", MAIL_TRANSPORT: "cloudflare", MAIL: binding },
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

describe("the gateway's mail", () => {
  afterEach(() => {
    vi.restoreAllMocks();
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

  it("sends to one person alone, with no header and no size it never sends", async () => {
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
      copy: await send({ cc: "ona@acme.test" }),
      blind: await send({ bcc: "ona@acme.test" }),
      header: await send({ headers: { "X-Mailer": "anything" } }),
      large: await send({ html: "x".repeat(mailMaxBytes) }),
      notAMail: await outcome(
        async () =>
          await mailFor({ organization: "acme" }, sending.binding).send(
            "a string"
          )
      ),
      given: sending.given.length,
    }).toStrictEqual({
      two: "E_TOO_MANY_RECIPIENTS",
      copy: "E_TOO_MANY_RECIPIENTS",
      blind: "E_TOO_MANY_RECIPIENTS",
      header: "E_HEADER_NOT_ALLOWED",
      large: "E_CONTENT_TOO_LARGE",
      notAMail: "E_VALIDATION_ERROR",
      given: 0,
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

  it("sends nothing through a transport set up only in part, and says so", async () => {
    const sending = emailSending();
    const send = async (env: Record<string, unknown>) => {
      const context = {
        props: { organization: "acme" },
        waitUntil: () => {},
        passThroughOnException: () => {},
      };
      const made: unknown = Reflect.construct(Mail, [
        context,
        { STAGE: "staging", MAIL: sending.binding, ...env },
      ]);
      if (!(made instanceof Mail)) {
        throw new TypeError("expected the mail entrypoint");
      }
      return await outcome(async () => await made.send(handed()));
    };

    expect({
      smtpWithout: await send({ MAIL_TRANSPORT: "smtp" }),
      noPassword: await send({
        MAIL_TRANSPORT: "smtp",
        SMTP: { host: "smtp.fake.test", port: 465, username: "grasp" },
      }),
      plainPort: await send({
        MAIL_TRANSPORT: "smtp",
        SMTP: { host: "smtp.fake.test", port: 25, username: "grasp" },
        SMTP_PASSWORD: { get: async () => await Promise.resolve("secret") },
      }),
      unknown: await send({ MAIL_TRANSPORT: "carrier-pigeon" }),
      given: sending.given.length,
    }).toStrictEqual({
      smtpWithout: "E_SENDER_DOMAIN_NOT_CONFIGURED",
      noPassword: "E_SENDER_DOMAIN_NOT_CONFIGURED",
      plainPort: "E_SENDER_DOMAIN_NOT_CONFIGURED",
      unknown: "E_SENDER_DOMAIN_NOT_CONFIGURED",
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
        { event: "gateway.mail_sent", organization: "acme" },
        {
          event: "gateway.mail_not_sent",
          organization: "acme",
          code: "E_RECIPIENT_SUPPRESSED",
        },
      ],
      named: false,
    });
  });
});
