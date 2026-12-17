import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { egressHeader, egressKind } from "../../src/connector/protocol.ts";
import { providerFetch } from "../../src/connector/provider.ts";
import { ToolError } from "../../src/connector/server.ts";

// How every connector turns its provider's failed answers into errors a
// caller can act on: once here, for all of them. What sets one provider
// apart (how it names an error, which answers are rate limits) is tested
// with its connector, in connect.

const provider = providerFetch({
  name: "Example",
  errorCodeOf: (body) =>
    z.object({ code: z.string() }).safeParse(body).data?.code,
  isThrottled: (status, code) => status === 403 && code === "slowDown",
  isServiceOff: (status, code) => status === 403 && code === "apiOff",
  isOrgBlocked: (status, code) => status === 403 && code === "companyOff",
  invalidStatuses: [400, 409],
});

const url = new URL("https://api.example.test/v1/items");

/** The provider answers the next request with `response`. */
const answers = (response: Response) => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
};

const errorBody = (code: unknown, status: number, headers: HeadersInit = {}) =>
  Response.json({ code }, { status, headers });

/** What a caller learns of the failure: the ToolError's parts. */
const failureOf = async (method = "GET", from = provider) => {
  try {
    await from.fetch(url, { method });
  } catch (error) {
    if (error instanceof ToolError) {
      return {
        message: error.message,
        ...error.details,
        notPerformed: error.notPerformed,
        outcomeUnknown: error.outcomeUnknown,
      };
    }
    throw error;
  }
  throw new Error("The request didn't fail");
};

describe("a provider's failed answer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("says a rate limit did nothing, with the wait it asks for, an hour at most", async () => {
    answers(errorBody("tooMany", 429, { "retry-after": "7" }));
    await expect(failureOf("POST")).resolves.toMatchObject({
      code: "throttled",
      retryAfterSeconds: 7,
      notPerformed: true,
    });
    // The three forms of an HTTP-date (RFC 9110): IMF-fixdate, the obsolete
    // RFC 850 form and asctime's.
    const at = new Date(Date.now() + 30_000);
    const fixdate = at.toUTCString();
    const weekday = at.toLocaleDateString("en-US", {
      weekday: "long",
      timeZone: "UTC",
    });
    const [day, month, year, time] = [
      fixdate.slice(5, 7),
      fixdate.slice(8, 11),
      fixdate.slice(12, 16),
      fixdate.slice(17, 25),
    ];
    const waits: number[] = [];
    for (const date of [
      fixdate,
      `${weekday}, ${day}-${month}-${year.slice(2)} ${time} GMT`,
      `${fixdate.slice(0, 3)} ${month} ${String(at.getUTCDate()).padStart(2, " ")} ${time} ${year}`,
    ]) {
      answers(errorBody("tooMany", 429, { "retry-after": date }));
      // oxlint-disable-next-line no-await-in-loop -- one answer after another
      const { retryAfterSeconds } = await failureOf();
      waits.push(retryAfterSeconds ?? 0);
    }
    expect(waits.map((wait) => Math.abs(wait - 30) <= 1)).toStrictEqual([
      true,
      true,
      true,
    ]);
    // Decimal seconds are rounded up; what is no wait at all is ignored, for
    // the minute of a rate limit that names none.
    const read: Record<string, number | undefined> = {};
    for (const value of [
      "86400",
      "3600.5",
      "2.0",
      "1.2",
      "0.0",
      "-2",
      "-1.5",
      "1.",
      ".5",
      "1.2.3",
      "1e3",
      "soon",
    ]) {
      answers(errorBody("tooMany", 429, { "retry-after": value }));
      // oxlint-disable-next-line no-await-in-loop -- one answer after another
      const { retryAfterSeconds } = await failureOf();
      read[value] = retryAfterSeconds;
    }
    expect(read).toStrictEqual({
      "86400": 3600,
      "3600.5": 3600,
      "2.0": 2,
      "1.2": 2,
      "0.0": 0,
      "-2": 60,
      "-1.5": 60,
      "1.": 60,
      ".5": 60,
      "1.2.3": 60,
      "1e3": 60,
      soon: 60,
    });
    answers(errorBody("tooMany", 429));
    await expect(failureOf()).resolves.toMatchObject({
      retryAfterSeconds: 60,
    });
  });

  it("takes what the provider says is a rate limit for one", async () => {
    answers(errorBody("slowDown", 403));
    await expect(failureOf()).resolves.toMatchObject({
      code: "throttled",
      notPerformed: true,
    });
    answers(errorBody("forbidden", 403, { "retry-after": "25" }));
    await expect(failureOf("POST")).resolves.toMatchObject({
      code: "throttled",
      retryAfterSeconds: 25,
      notPerformed: true,
    });
    answers(errorBody("forbidden", 403));
    await expect(failureOf()).resolves.toMatchObject({
      code: "access_denied",
      notPerformed: false,
    });
  });

  it("takes what the provider says refuses the whole service for that, never the connection's access", async () => {
    answers(errorBody("apiOff", 403));
    await expect(failureOf()).resolves.toMatchObject({
      code: "service_off",
    });
    // The same code with another status, or another 403, is a refusal of
    // the connection's access.
    answers(errorBody("apiOff", 401));
    await expect(failureOf()).resolves.toMatchObject({
      code: "access_denied",
    });
    answers(errorBody("forbidden", 403));
    await expect(failureOf()).resolves.toMatchObject({
      code: "access_denied",
    });
  });

  it("takes what the provider says the company's own settings refuse for that, never the connection's access", async () => {
    answers(errorBody("companyOff", 403));
    const { code, message } = await failureOf();
    expect({
      code,
      asksTheCompany: message.includes("Ask whoever manages Example"),
    }).toStrictEqual({ code: "org_blocked", asksTheCompany: true });
    // The same code with another status, or another 403, is a refusal of
    // the connection's access.
    answers(errorBody("companyOff", 401));
    await expect(failureOf()).resolves.toMatchObject({
      code: "access_denied",
    });
    answers(errorBody("forbidden", 403));
    await expect(failureOf()).resolves.toMatchObject({
      code: "access_denied",
    });
  });

  it("says an unavailable read did nothing, but not a write, which may have gone through", async () => {
    answers(errorBody("down", 503, { "retry-after": "5" }));
    await expect(failureOf()).resolves.toMatchObject({
      code: "unavailable",
      retryAfterSeconds: 5,
      notPerformed: true,
      outcomeUnknown: false,
    });
    answers(errorBody("down", 503));
    await expect(failureOf("POST")).resolves.toMatchObject({
      code: "unavailable",
      notPerformed: false,
      outcomeUnknown: true,
    });
  });

  it("says a write a server error answered is of unknown outcome, and one it refused failed", async () => {
    const outcomes = await Promise.all(
      [500, 502, 504, 400, 404, 410, 409].map(async (status) => {
        answers(errorBody("somethingWrong", status));
        const { code, notPerformed, outcomeUnknown } = await failureOf("PATCH");
        return { status, code, notPerformed, outcomeUnknown };
      })
    );
    expect(outcomes).toStrictEqual([
      {
        status: 500,
        code: "failed",
        notPerformed: false,
        outcomeUnknown: true,
      },
      {
        status: 502,
        code: "failed",
        notPerformed: false,
        outcomeUnknown: true,
      },
      {
        status: 504,
        code: "failed",
        notPerformed: false,
        outcomeUnknown: true,
      },
      {
        status: 400,
        code: "invalid",
        notPerformed: false,
        outcomeUnknown: false,
      },
      {
        status: 404,
        code: "not_found",
        notPerformed: false,
        outcomeUnknown: false,
      },
      {
        status: 410,
        code: "gone",
        notPerformed: false,
        outcomeUnknown: false,
      },
      {
        status: 409,
        code: "invalid",
        notPerformed: false,
        outcomeUnknown: false,
      },
    ]);
  });

  it("says a write whose answer was lost on its way back is of unknown outcome", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new TypeError("Network connection lost.")
    );
    await expect(failureOf("POST")).resolves.toMatchObject({
      code: "egress_failed",
      notPerformed: false,
      outcomeUnknown: true,
    });
  });

  it.each([401, 403])(
    "keeps a %i access refusal distinct inside the connector alone",
    async (status) => {
      const error = await provider.failure(
        Response.json({ message: "private details" }, { status })
      );
      expect(error.accessStatus).toBe(status);
      expect(error.details).toStrictEqual({ code: "access_denied" });
      expect(error.message).toBe("Example refused access");
    }
  );

  it("gets a code by its status, naming the provider's code but never its message", async () => {
    const outcomes = await Promise.all(
      [401, 404, 410, 400, 409, 422, 500].map(async (status) => {
        answers(errorBody("somethingWrong", status));
        const { code, message, notPerformed } = await failureOf();
        return { status, code, message, notPerformed };
      })
    );
    expect(outcomes).toStrictEqual([
      {
        status: 401,
        code: "access_denied",
        message: "Example refused access (somethingWrong)",
        notPerformed: false,
      },
      {
        status: 404,
        code: "not_found",
        message: "Example has no such item (somethingWrong)",
        notPerformed: false,
      },
      {
        status: 410,
        code: "gone",
        message: "Example no longer has this item (somethingWrong)",
        notPerformed: false,
      },
      {
        status: 400,
        code: "invalid",
        message: "Example refused the request (somethingWrong)",
        notPerformed: false,
      },
      {
        status: 409,
        code: "invalid",
        message: "Example refused the request (somethingWrong)",
        notPerformed: false,
      },
      {
        status: 422,
        code: "failed",
        message: "Example answered 422 (somethingWrong)",
        notPerformed: false,
      },
      {
        status: 500,
        code: "failed",
        message: "Example answered 500 (somethingWrong)",
        notPerformed: false,
      },
    ]);
  });

  it("leaves a 410 to the connector's own errors where they name it: a rate limit, or a request refused as not valid", async () => {
    const own = providerFetch({
      name: "Example",
      errorCodeOf: (body) =>
        z.object({ code: z.string() }).safeParse(body).data?.code,
      isThrottled: (status, code) => status === 410 && code === "slowDown",
      invalidStatuses: [400, 410],
    });
    const codes: (string | undefined)[] = [];
    for (const code of ["slowDown", "badRequest"]) {
      answers(errorBody(code, 410));
      // oxlint-disable-next-line no-await-in-loop -- one answer after another
      const failure = await failureOf("GET", own);
      codes.push(failure.code);
    }
    answers(errorBody("badRequest", 410));
    const elsewhere = await failureOf();
    expect({ codes, elsewhere: elsewhere.code }).toStrictEqual({
      codes: ["throttled", "invalid"],
      // A connector whose errors don't name it: gone.
      elsewhere: "gone",
    });
  });

  it("names no code that isn't an identifier, nor one of an answer that isn't JSON", async () => {
    const messages = await Promise.all(
      [
        errorBody("<script>", 404),
        errorBody(42, 404),
        new Response("Not found", { status: 404 }),
      ].map(async (response) => {
        answers(response);
        const { message } = await failureOf();
        return message;
      })
    );
    expect(messages).toStrictEqual(
      messages.map(() => "Example has no such item")
    );
  });

  it("is told from connect's egress's own answer, whatever its status", async () => {
    const codes = await Promise.all(
      [
        egressKind.refused,
        egressKind.held,
        egressKind.failed,
        "anything else",
      ].map(async (kind) => {
        answers(
          new Response("Refused", {
            status: 429,
            headers: { [egressHeader]: kind },
          })
        );
        const { code, notPerformed } = await failureOf();
        return { code, notPerformed };
      })
    );
    expect(codes).toStrictEqual([
      { code: "egress_refused", notPerformed: false },
      { code: "egress_held", notPerformed: true },
      { code: "egress_failed", notPerformed: false },
      { code: "egress_failed", notPerformed: false },
    ]);
  });

  it("says a write the egress refused or held back never left, and one it withheld the answer of is of unknown outcome", async () => {
    const outcomes = await Promise.all(
      [egressKind.refused, egressKind.held, egressKind.failed].map(
        async (kind) => {
          answers(
            new Response("Withheld", {
              status: 502,
              headers: { [egressHeader]: kind },
            })
          );
          const { code, outcomeUnknown } = await failureOf("POST");
          return { code, outcomeUnknown };
        }
      )
    );
    expect(outcomes).toStrictEqual([
      { code: "egress_refused", outcomeUnknown: false },
      { code: "egress_held", outcomeUnknown: false },
      { code: "egress_failed", outcomeUnknown: true },
    ]);
  });
});

describe("a provider's JSON answer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is what the tool expects of it, or a failure the caller isn't told about", async () => {
    const itemSchema = z.object({ id: z.string() });
    answers(Response.json({ id: "item-1" }));
    await expect(provider.json(url, itemSchema)).resolves.toStrictEqual({
      id: "item-1",
    });
    answers(Response.json({ name: "item-1" }));
    let failure: unknown;
    try {
      await provider.json(url, itemSchema);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(ToolError);
  });

  it("is, to a write, of unknown outcome when the tool can't read it: the write went through", async () => {
    const itemSchema = z.object({ id: z.string() });
    const unreadable = await Promise.all(
      [
        Response.json({ name: "item-1" }, { status: 201 }),
        new Response("<html>", { status: 200 }),
      ].map(async (response) => {
        answers(response);
        try {
          await provider.json(url, itemSchema, { method: "POST" });
        } catch (error) {
          return error instanceof ToolError ? error.outcomeUnknown : error;
        }
        return "read";
      })
    );
    expect(unreadable).toStrictEqual([true, true]);
  });
});
