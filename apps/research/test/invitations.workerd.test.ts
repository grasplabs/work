import { mailError } from "@grasp-os/mail/sender";
import { platformMailSender } from "@grasp-os/shared/names";
import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import {
  emailLimitKeys,
  enrollmentConfig,
  nextRateLimitExpiry,
  pruneRateLimits,
  reserveEmail,
  sendInvitation,
  verifyEnrollment,
} from "../src/invitations.ts";

const reserveSend = async (
  storage: DurableObjectStorage,
  recipient: string,
  address: string | null,
  dailyLimit: number
) =>
  reserveEmail(
    drizzle(storage),
    await emailLimitKeys(recipient, address),
    dailyLimit,
    Date.now()
  );

/** Forgets the limits that ran out, then says when the next one does. */
const pruneEmailLimits = (storage: DurableObjectStorage) => {
  const db = drizzle(storage);
  pruneRateLimits(db, Date.now());
  return nextRateLimitExpiry(db);
};

const ip = "192.0.2.1";
const email = "person@example.com";
const settings = {
  LAB_ORIGIN: "https://research.test",
  LAB_TURNSTILE_SITE_KEY: "public",
  LAB_TURNSTILE_SECRET: "private",
  RESEARCH_MAIL: {
    send: vi.fn<(message: EmailMessageBuilder) => Promise<EmailSendResult>>(),
  },
};

describe("Research invitations", () => {
  beforeEach(reset);
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("only exposes the public key when both verification and mail are configured", async () => {
    await expect(enrollmentConfig(settings)).resolves.toStrictEqual({
      enabled: true,
      verification: true,
      siteKey: "public",
    });
    const closed = { enabled: false, verification: false, siteKey: null };
    await expect(
      enrollmentConfig({ ...settings, RESEARCH_MAIL: undefined })
    ).resolves.toStrictEqual({ ...closed, verification: true });
    await expect(
      enrollmentConfig({
        ...settings,
        LAB_TURNSTILE_SECRET: {
          get: vi
            .fn<() => Promise<string>>()
            .mockRejectedValue(new Error("unavailable")),
        },
      })
    ).resolves.toStrictEqual(closed);
  });

  it("checks the participant's challenge and IP with Turnstile and requires this host", async () => {
    const request = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", request);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const success = {
      success: true,
      action: "enroll",
      hostname: "research.test",
    };
    request
      .mockResolvedValueOnce(Response.json(success))
      .mockResolvedValueOnce(Response.json({ ...success, action: "other" }))
      .mockResolvedValueOnce(
        Response.json({ ...success, hostname: "other.test" })
      )
      .mockResolvedValueOnce(
        Response.json({
          success: false,
          "error-codes": ["timeout-or-duplicate"],
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          success: false,
          "error-codes": ["invalid-input-secret"],
        })
      )
      .mockResolvedValueOnce(Response.json(success, { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({ ...success, extra: "x".repeat(16_384) })
      )
      .mockRejectedValueOnce(new Error("offline"));
    await expect(
      verifyEnrollment(settings, "challenge", ip)
    ).resolves.toBeTruthy();
    expect(request.mock.calls[0]?.[0]).toBe(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify"
    );
    const body = request.mock.calls[0]?.[1]?.body;
    expect(body instanceof URLSearchParams && body.toString()).toBe(
      "secret=private&response=challenge&remoteip=192.0.2.1"
    );
    const rejected = await Promise.all(
      [
        "other-action",
        "other-host",
        "expired",
        "wrong-secret",
        "unavailable",
        "oversize",
        "offline",
      ].map(async (token) => await verifyEnrollment(settings, token, ip))
    );
    expect(rejected).toStrictEqual(rejected.map(() => false));
    // Staff can tell our faults and Turnstile's from a visitor's.
    const whys = ["invalid-input-secret", "status_503", "too_large", "Error"];
    expect(logged).toHaveBeenCalledTimes(whys.length);
    for (const why of whys) {
      expect(logged).toHaveBeenCalledWith("research.turnstile_failed", { why });
    }
  });

  it("shares the recipient cooldown with staff and expires public IP limits", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const noon = Date.UTC(2026, 1, 1, 12);
    vi.setSystemTime(noon);
    await runInDurableObject(
      env.LAB.getByName("research"),
      async (_, { storage }) => {
        const reserve = async (recipient: string, address: string | null) =>
          await reserveSend(storage, recipient, address, 12);
        await expect(reserve(email, ip)).resolves.toBe("reserved");
        await expect(reserve(email.toUpperCase(), null)).resolves.toBe(
          "cooldown"
        );
        const attempts = await Promise.all(
          Array.from(
            { length: 5 },
            async (_item, i) => await reserve(`other${i}@example.com`, ip)
          )
        );
        expect(attempts.filter((status) => status === "reserved")).toHaveLength(
          4
        );
        expect(pruneEmailLimits(storage)).toBe(noon + 900_000);
        vi.setSystemTime(noon + 900_000);
        await expect(reserve(email, ip)).resolves.toBe("reserved");
      }
    );
  });

  it("keeps half of the day's emails for staff, however many addresses sign up", async () => {
    await runInDurableObject(
      env.LAB.getByName("research"),
      async (_, { storage }) => {
        const reserve = async (n: number, address: string | null) =>
          await reserveSend(storage, `${n}@example.com`, address, 4);
        const signUps = [
          await reserve(1, "192.0.2.1"),
          await reserve(2, "192.0.2.2"),
          await reserve(3, "192.0.2.3"),
        ];
        const staff = [
          await reserve(4, null),
          await reserve(5, null),
          await reserve(6, null),
        ];
        expect({ signUps, staff }).toStrictEqual({
          signUps: ["reserved", "reserved", "limited"],
          staff: ["reserved", "reserved", "limited"],
        });
      }
    );
  });

  it("counts every address of one IPv6 network as one", async () => {
    await runInDurableObject(
      env.LAB.getByName("research"),
      async (_, { storage }) => {
        const attempts: string[] = [];
        for (const n of [1, 2, 3, 4, 5, 6]) {
          attempts.push(
            // oxlint-disable-next-line no-await-in-loop -- in order
            await reserveSend(
              storage,
              `${n}@example.com`,
              `2001:db8:1:2::${n}`,
              100
            )
          );
        }
        expect(attempts).toStrictEqual([
          ...Array.from({ length: 5 }, () => "reserved"),
          "limited",
        ]);
      }
    );
  });

  it("resets the global budget at UTC midnight after short-lived counters expire", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const noon = Date.UTC(2026, 1, 1, 12);
    vi.setSystemTime(noon);
    await runInDurableObject(
      env.LAB.getByName("research"),
      async (_, { storage }) => {
        await expect(reserveSend(storage, email, ip, 1)).resolves.toBe(
          "reserved"
        );
        await expect(
          reserveSend(storage, "staff@example.com", null, 1)
        ).resolves.toBe("limited");
        vi.setSystemTime(noon + 1_800_000);
        const midnight = Date.UTC(2026, 1, 2);
        expect(pruneEmailLimits(storage)).toBe(midnight);
        vi.setSystemTime(midnight);
        expect(pruneEmailLimits(storage)).toBeNull();
        await expect(
          reserveSend(storage, "staff@example.com", null, 1)
        ).resolves.toBe("reserved");
      }
    );
  });

  it("charges public repeats equally and preserves the budget on staff cooldown", async () => {
    await runInDurableObject(
      env.LAB.getByName("research"),
      async (_, { storage }) => {
        await expect(reserveSend(storage, email, null, 2)).resolves.toBe(
          "reserved"
        );
        await expect(reserveSend(storage, email, null, 2)).resolves.toBe(
          "cooldown"
        );
        await expect(reserveSend(storage, email, ip, 2)).resolves.toBe(
          "cooldown"
        );
        await expect(reserveSend(storage, email, ip, 2)).resolves.toBe(
          "limited"
        );
        await expect(
          reserveSend(storage, "new@example.com", ip, 2)
        ).resolves.toBe("limited");
      }
    );
  });

  it("reserves the final send once across concurrent requests", async () => {
    await runInDurableObject(
      env.LAB.getByName("research"),
      async (_, { storage }) => {
        const results = await Promise.all([
          reserveSend(storage, email, ip, 1),
          reserveSend(storage, "second@example.com", null, 1),
        ]);
        expect(results.filter((status) => status === "reserved")).toHaveLength(
          1
        );
      }
    );
  });

  it("sends a localized plain text link from the stage sender and tells failures from unconfirmed or unanswered sends", async () => {
    const send = vi
      .fn<(message: EmailMessageBuilder) => Promise<EmailSendResult>>()
      .mockResolvedValueOnce({ messageId: "accepted" })
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce({ messageId: "" })
      .mockRejectedValueOnce(
        mailError("E_DELIVERY_FAILED", "The other server didn't answer")
      )
      .mockRejectedValueOnce(
        mailError("E_RATE_LIMIT_EXCEEDED", "Too many mails")
      );
    const sender = { STAGE: "staging", RESEARCH_MAIL: { send } };
    const mail = {
      email,
      locale: "nl",
      url: "https://research.test/interviews/id#key",
      message: "Welkom <Alex>",
    } as const;
    const accepted = await sendInvitation(sender, mail);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      from: {
        name: "Grasp Research",
        email: platformMailSender("staging").address,
      },
      to: email,
      subject: "Je interview met Grasp Research",
      headers: { "Content-Language": "nl" },
    });
    expect(send.mock.calls[0]?.[0].text).toContain(
      `moet je ermee akkoord gaan dat Grasp beide stemmen opneemt en de audio later mag gebruiken om Stephen, onze AI-interviewer, te trainen en te verbeteren.\n\n${mail.url}`
    );
    expect(send.mock.calls[0]?.[0].text).toMatch(
      /^Open deze link steeds in dezelfde browser: .* mail dan naar info@joingrasp\.com\./mu
    );
    // A send that failed without a refusal, and an answer naming no message,
    // may have gone out; a refused one never did.
    expect([
      accepted,
      await sendInvitation(sender, mail),
      await sendInvitation(sender, mail),
      await sendInvitation(sender, mail),
      await sendInvitation(sender, mail),
      await sendInvitation({}, mail),
      send.mock.calls.length,
    ]).toStrictEqual([
      "sent",
      "unconfirmed",
      "unconfirmed",
      "unconfirmed",
      "failed",
      "failed",
      5,
    ]);
    // So may one that never answers, and staff stop waiting for it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    send.mockReturnValueOnce(Promise.withResolvers<EmailSendResult>().promise);
    const hung = sendInvitation(sender, mail);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(hung).resolves.toBe("unconfirmed");
  });
});
