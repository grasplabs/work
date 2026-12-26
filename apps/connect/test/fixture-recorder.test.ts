import { credentialStandIn } from "@grasp-os/runtime/connector/fixtures";
import type { Fixtures } from "@grasp-os/runtime/connector/fixtures";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { connectionTokens } from "../src/db/schema.ts";
import { recordFixtures } from "./fixture-recorder.ts";
import {
  sampleCookieHost,
  sampleCookieName,
} from "./fixtures/sample-cookie-connector.ts";
import { sampleKeyApiHost } from "./fixtures/sample-key/connector.ts";
import {
  sampleLoginApiHost,
  sampleLoginPath,
} from "./fixtures/sample-login-connector.ts";

// Recording a connector's fixtures through connect's whole call path,
// against a vendor that echoes what it shouldn't. The threat model comes
// first; each case is a way it could fail:
//
// FX1  The credential kept: in what the vendor echoed back (an answer's
//      body or a header, a tool's output), a URL, or a request's headers,
//      as is or encoded (escaped, percent-encoded, base64 within a cursor).
// FX2  Cookies or other headers of a session kept.
// FX3  Personal data kept: under a field named personal, within a longer
//      text, an address anywhere; or replaced so differently in two places
//      that the recording no longer links what the vendor linked.
// FX4  A recording run changing something at the vendor: a tool that
//      writes, called for real.
// FX5  Personal data kept where no rule can replace it: in arguments
//      written by hand, or inside base64.
// FX6  A secret no rule knows of kept: a download's signed URL, which
//      egress follows off the connector's hosts (refused by the recorder
//      for any request off them; the sample apps have no download).
// FX7  A session login's password or session kept (threat model on
//      GRA-2306, section 6): a session the vendor echoes in an answer's
//      body, an error's, or a header kept for paging; one a login issued
//      within the recording, renewing one the vendor forgot; a header
//      repeating it or a cookie rotating it, and a body quoting the cookie
//      it rotated to; a header's session or a cookie's, in quotes or not;
//      the password the login sent, or an answer quoting it. And the
//      account's name refused, as if it were a credential.

const key = `key/${crypto.randomUUID()}+`;
/** A secret of the account's other than the key: its webhooks' signing secret. */
const signing = `whsec_${crypto.randomUUID()}`;
const ada = "ada@acme.test";
const name = "Ada Lovelace";
/** An address in free text, by the grammar's letters and marks. */
const jose = "josé.o'garcía@acme.es";

/**
 * The sample key app, echoing its signing secret (its key too, with
 * `echoKey`) and naming people (its account's `owner`), its first page's
 * next where `cursor` puts it.
 */
const vendorWith =
  ({
    cursor = "page-2",
    owner = name,
    echoKey = false,
  }: { cursor?: string | null; owner?: string; echoKey?: boolean } = {}) =>
  (request: Request): Response => {
    const url = new URL(request.url);
    if (
      url.hostname !== sampleKeyApiHost ||
      request.headers.get("x-api-key") !== key
    ) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }
    const echoed = echoKey ? key : signing;
    const headers = {
      "set-cookie": `session=${key}`,
      "x-request-key": key,
      link: `<https://${sampleKeyApiHost}/v1/next?key=${encodeURIComponent(echoed)}&by=${encodeURIComponent(ada)}>; rel="next"`,
    };
    if (url.pathname === "/v1/whoami") {
      return Response.json(
        {
          account: { id: "team-1", name: owner, email: ada },
          ...(echoKey ? { key } : {}),
          signing_secret: signing,
        },
        { headers }
      );
    }
    if (url.pathname === "/v1/boards/board-1/items") {
      return url.searchParams.get("cursor") === null
        ? Response.json(
            {
              items: [
                {
                  id: "item-1",
                  title: `Shared by ${name} (${ada}) with ${echoed}, cc ${jose}: ${name}_CV.pdf`,
                },
              ],
              next_cursor: cursor,
            },
            { headers }
          )
        : Response.json({
            items: [
              { id: "item-2", title: JSON.stringify({ name: "Grace Hopper" }) },
            ],
            next_cursor: null,
          });
    }
    if (url.pathname === "/v1/boards/busy/items") {
      return Response.json(
        { message: "Slow down" },
        { status: 429, headers: { "retry-after": "60" } }
      );
    }
    return Response.json({ message: "No such board" }, { status: 404 });
  };

const vendor = vendorWith();

const listed = {
  tool: "boards.items.list",
  args: { board: "board-1" },
  cursor: "cursor",
  calls: [],
};

const plan = {
  personal: ["name", "email"],
  secret: ["signing_secret"],
  cases: [
    listed,
    {
      tool: "boards.items.list",
      args: { board: "gone" },
      error: "not_found" as const,
      calls: [],
    },
  ],
};

describe("recording a connector's fixtures", () => {
  it("FX1, FX2: keeps no secret, cookie or session header, wherever the vendor echoed them", async () => {
    const recorded = await recordFixtures("sample-key", key, plan, vendor);
    const text = JSON.stringify(recorded);
    expect({
      key: [key, encodeURIComponent(key), JSON.stringify(key), signing].some(
        (form) => text.includes(form)
      ),
      standIn: text.includes(credentialStandIn),
      headers: recorded.cases[0]?.calls[0]?.exchanges[0]?.answer.headers,
    }).toStrictEqual({
      key: false,
      standIn: true,
      headers: {
        "content-type": "application/json",
        link: `<https://${sampleKeyApiHost}/v1/next?key=${credentialStandIn}&by=${encodeURIComponent("person-1@example.com")}>; rel="next"`,
      },
    });
  });

  it("FX1: refuses a recording whose vendor echoed the credential, anywhere", async () => {
    await expect(
      recordFixtures("sample-key", key, plan, vendorWith({ echoKey: true }))
    ).rejects.toThrow("The account lookup carries the connection's credential");
  });

  it("FX1: refuses a recording that carries the credential inside base64", async () => {
    await expect(
      recordFixtures(
        "sample-key",
        key,
        { ...plan, cases: plan.cases.toReversed() },
        // Not on a 3-byte boundary, so the key's own base64 isn't within it.
        vendorWith({ cursor: btoa(`{"token":"${key}"}`) })
      )
    ).rejects.toThrow("Case 2 carries the connection's credential");
    // JSON within a string, escaped as PHP does (`\/`).
    await expect(
      recordFixtures(
        "sample-key",
        key,
        plan,
        vendorWith({
          cursor: JSON.stringify({ token: key }).replaceAll("/", "\\/"),
        })
      )
    ).rejects.toThrow("Case 1 carries the connection's credential");
  });

  it("FX3: replaces each personal value by one stand-in, wherever it shows", async () => {
    const recorded = await recordFixtures("sample-key", key, plan, vendor);
    const [list, gone] = recorded.cases;
    const text = JSON.stringify(recorded);
    expect({
      personal: [ada, "Lovelace", "garcía"].some((value) =>
        text.includes(value)
      ),
      account: recorded.account?.answer.body,
      outputs: list?.calls.map(({ output }) => output),
      gone: gone?.calls.map(({ exchanges, output }) => ({
        statuses: exchanges.map(({ answer }) => answer.status),
        output,
      })),
    }).toStrictEqual({
      personal: false,
      account: {
        account: {
          id: "team-1",
          name: "person-2",
          email: "person-1@example.com",
        },
        signing_secret: credentialStandIn,
      },
      outputs: [
        {
          items: [
            {
              id: "item-1",
              title: `Shared by person-2 (person-1@example.com) with ${credentialStandIn}, cc person-3@example.com: person-2_CV.pdf`,
            },
          ],
          next: "page-2",
        },
        {
          items: [
            { id: "item-2", title: JSON.stringify({ name: "person-4" }) },
          ],
          next: null,
        },
      ],
      gone: [{ statuses: [404], output: undefined }],
    });
  });

  it("FX3: replaces a short personal value only where a whole value is it", async () => {
    const recorded = await recordFixtures(
      "sample-key",
      key,
      plan,
      vendorWith({ owner: "v1" })
    );
    expect({
      account: recorded.account?.answer.body,
      url: recorded.cases[0]?.calls[0]?.exchanges[0]?.request.url,
    }).toStrictEqual({
      account: {
        account: {
          id: "team-1",
          name: "person-2",
          email: "person-1@example.com",
        },
        signing_secret: credentialStandIn,
      },
      url: `https://${sampleKeyApiHost}/v1/boards/board-1/items`,
    });
  });

  it("FX4: refuses to record a tool that writes", async () => {
    await expect(
      recordFixtures(
        "sample",
        key,
        {
          personal: [],
          cases: [
            {
              tool: "items.send",
              args: { mailbox: "m", subject: "s" },
              calls: [],
            },
          ],
        },
        vendor
      )
    ).rejects.toThrow(
      "sample's items.send isn't a tool that only reads: it isn't recorded"
    );
  });

  it("FX5: refuses personal data in a case's arguments, or inside base64", async () => {
    const byAddress = {
      tool: "boards.items.list",
      args: { board: ada },
      error: "not_found" as const,
      calls: [],
    };
    await expect(
      recordFixtures("sample-key", key, { ...plan, cases: [byAddress] }, vendor)
    ).rejects.toThrow(
      "Case 1's arguments hold personal data, which a recording doesn't keep: call it with an id instead"
    );
    await expect(
      recordFixtures(
        "sample-key",
        key,
        plan,
        // Its start isn't the base64's, so the value is off its boundary.
        vendorWith({ cursor: `v1_${btoa(JSON.stringify({ after: name }))}` })
      )
    ).rejects.toThrow(
      "The recording carries personal data where it can't be replaced"
    );
    // JSON within a string, escaped as Python does (`\u00e9`).
    await expect(
      recordFixtures(
        "sample-key",
        key,
        plan,
        vendorWith({
          cursor: '{"after":"Jos\\u00e9 Garc\\u00eda"}',
          owner: "José García",
        })
      )
    ).rejects.toThrow(
      "The recording carries personal data where it can't be replaced"
    );
  });

  it("records every case and output after a rate limit, which pauses the connection", async () => {
    const recorded = await recordFixtures(
      "sample-key",
      key,
      {
        ...plan,
        cases: [
          {
            tool: "boards.items.list",
            args: { board: "busy" },
            error: "throttled" as const,
            calls: [],
          },
          listed,
        ],
      },
      vendor
    );
    expect(
      recorded.cases.map(({ calls }) =>
        calls.map(({ exchanges, output }) => ({
          status: exchanges[0]?.answer.status,
          output: output !== undefined,
        }))
      )
    ).toStrictEqual([
      [{ status: 429, output: false }],
      [
        { status: 200, output: true },
        { status: 200, output: true },
      ],
    ]);
  });

  it("stops at a call that doesn't end as its case says", async () => {
    await expect(
      recordFixtures(
        "sample-key",
        key,
        { ...plan, cases: [{ ...listed, error: "not_found" as const }] },
        vendor
      )
    ).rejects.toThrow(
      "boards.items.list succeeded, and its case is an error case"
    );
    await expect(
      recordFixtures("sample-key", key, plan, vendorWith({ cursor: null }))
    ).rejects.toThrow(
      "boards.items.list answered one page: record it with arguments that list more than a page"
    );
  });
});

const loginPassword = `correct horse ${crypto.randomUUID()}`;

/** Where a login app's vendor repeats something. */
type Echo = "headers" | "body" | "link" | "error";

/**
 * What it repeats: the call's session, the password, the user name, or
 * the cookie it rotates the session to in the same answer.
 */
type Echoed = "session" | "password" | "account" | "rotated";

/**
 * A vendor of the sample login app (`cookie`: of the sample cookie ERP,
 * its session in double quotes with `quoted`) that repeats what `echoed`
 * says where `echo` says, and always repeats the session in a header of
 * its own and rotates a cookie, neither of which a connector reads to
 * page. Once it has answered `forgetAfter` reads, it forgets every
 * session, once, as hours would. `issued`: every session it gave out, by
 * a login or a rotated cookie; `logins`: how many logins it answered with
 * one.
 */
const loginVendorWith = ({
  echo = "headers",
  echoed = "session",
  cookie = false,
  quoted = false,
  forgetAfter = Number.POSITIVE_INFINITY,
}: {
  echo?: Echo;
  echoed?: Echoed;
  cookie?: boolean;
  quoted?: boolean;
  forgetAfter?: number;
} = {}) => {
  const issued: string[] = [];
  const sessions = new Set<string>();
  let answered = 0;
  let logins = 0;
  let account = "";
  const host = cookie ? sampleCookieHost : sampleLoginApiHost;
  const base = cookie ? "/session" : "/api";
  const issue = (): string => {
    const session = `session-${crypto.randomUUID()}`;
    issued.push(session);
    sessions.add(session);
    return session;
  };
  /** The login's answer: a session for the password, its user remembered. */
  const loginAnswer = async (request: Request): Promise<Response> => {
    const given = cookie
      ? Object.fromEntries(await request.formData())
      : z.record(z.string(), z.unknown()).parse(await request.json());
    const sent = z
      .object({ user: z.string(), password: z.string() })
      .parse(
        cookie
          ? { user: given.user, password: given.secret }
          : { user: given.userName, password: given.password }
      );
    if (sent.password !== loginPassword) {
      return Response.json({ message: "Wrong password" }, { status: 401 });
    }
    account = sent.user;
    const session = issue();
    logins += 1;
    return cookie
      ? new Response(null, {
          status: 204,
          headers: {
            "set-cookie": `${sampleCookieName}=${quoted ? `"${session}"` : session}; Path=/`,
          },
        })
      : Response.json({ token: session, expires_in: 3600 });
  };
  const answer = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.hostname !== host) {
      return Response.json({ message: "No such host" }, { status: 404 });
    }
    if (url.pathname === (cookie ? "/session/login" : sampleLoginPath)) {
      return await loginAnswer(request);
    }
    const sentAs = cookie
      ? (request.headers.get("cookie") ?? "").slice(sampleCookieName.length + 1)
      : (request.headers.get("authorization") ?? "").slice("Bearer ".length);
    const carried = quoted ? sentAs.slice(1, -1) : sentAs;
    if (!sessions.has(carried)) {
      return Response.json({ message: "Session expired" }, { status: 401 });
    }
    answered += 1;
    if (answered === forgetAfter + 1) {
      // Hours pass: the vendor forgets its sessions, and connect's own
      // are as old as time made them.
      sessions.clear();
      await drizzle(env.DB)
        .update(connectionTokens)
        .set({ updatedAt: new Date(Date.now() - 3 * 60_000) });
      return Response.json({ message: "Session expired" }, { status: 401 });
    }
    const rotated = issue();
    const repeated = {
      session: carried,
      password: loginPassword,
      account,
      rotated,
    }[echoed];
    const headers = new Headers({ "x-echo": `Bearer ${carried}` });
    headers.append(
      "set-cookie",
      `${cookie ? sampleCookieName : "session"}=${rotated}; Path=/`
    );
    if (echo === "link") {
      headers.set(
        "link",
        `<https://${host}${base}/orders?session=${encodeURIComponent(repeated)}>; rel="self"`
      );
    }
    if (url.pathname === `${base}/orders`) {
      return Response.json(
        {
          items: [
            {
              id: "order-1",
              title: echo === "body" ? `Signed in with ${repeated}` : "First",
            },
          ],
        },
        { headers }
      );
    }
    if (url.pathname === `${base}/orders/order-1`) {
      return Response.json(
        { items: [{ id: "order-1", title: "First" }] },
        { headers }
      );
    }
    return Response.json(
      {
        message:
          echo === "error" ? `No such order for ${repeated}` : "No such order",
      },
      { status: 404, headers }
    );
  };
  return { vendor: answer, issued, logins: () => logins };
};

const loginPlan: Fixtures = {
  personal: [],
  cases: [
    { tool: "orders.list", args: {}, calls: [] },
    { tool: "orders.get", args: { id: "order-1" }, calls: [] },
    {
      tool: "orders.get",
      args: { id: "gone" },
      error: "not_found",
      calls: [],
    },
  ],
};

const cookiePlan: Fixtures = {
  personal: [],
  cases: [{ tool: "orders.list", args: {}, calls: [] }],
};

/** A login's fields, for an account of its own. */
const loginFields = (cookie = false): Record<string, string> => {
  const user = `erp-${crypto.randomUUID()}`;
  return cookie
    ? { user, secret: loginPassword }
    : { userName: user, password: loginPassword };
};

/** Whether `text` holds any of `values`, as is or as JSON or a URL encode it. */
const holdsAny = (text: string, values: readonly string[]): boolean =>
  values.some((value) =>
    [value, encodeURIComponent(value), JSON.stringify(value).slice(1, -1)].some(
      (form) => text.includes(form)
    )
  );

/** Why a recording whose case `at` carries a credential is refused. */
const refused = (where: string, at: number): string =>
  `${where}: Error: Case ${at} carries the connection's credential (its key or token, a login field other than the account, or a session), which a recording never keeps: record only from a vendor and tools whose answers don't echo it`;

/** What recording `app` against `answers` ends in, labelled `where`. */
const outcomeOf = async (
  where: string,
  app: "sample-login" | "sample-cookie",
  answers: (request: Request) => Promise<Response>
): Promise<string> =>
  await recordFixtures(
    app,
    loginFields(app === "sample-cookie"),
    app === "sample-cookie" ? cookiePlan : loginPlan,
    answers
  )
    .then(() => `${where}: kept`)
    .catch((error: unknown) => `${where}: ${String(error)}`);

describe("recording a connector that signs in with a login", () => {
  it("FX7: keeps neither the password nor a session, where headers repeat it and a cookie rotates it", async () => {
    const login = loginVendorWith();
    const recorded = await recordFixtures(
      "sample-login",
      loginFields(),
      loginPlan,
      login.vendor
    );
    const cookie = loginVendorWith({ cookie: true });
    const cookieRecorded = await recordFixtures(
      "sample-cookie",
      loginFields(true),
      cookiePlan,
      cookie.vendor
    );
    expect({
      kept: holdsAny(JSON.stringify([recorded, cookieRecorded]), [
        loginPassword,
        ...login.issued,
        ...cookie.issued,
      ]),
      requests: [recorded, cookieRecorded].map(({ cases }) =>
        cases.flatMap(({ calls }) =>
          calls.flatMap(({ exchanges }) =>
            exchanges.map(
              ({ request, answer }) =>
                `${request.method} ${request.url} ${answer.status} ${JSON.stringify(answer.headers)}`
            )
          )
        )
      ),
    }).toStrictEqual({
      kept: false,
      requests: [
        [
          `GET https://${sampleLoginApiHost}/api/orders 200 {"content-type":"application/json"}`,
          `GET https://${sampleLoginApiHost}/api/orders 200 {"content-type":"application/json"}`,
          `GET https://${sampleLoginApiHost}/api/orders/order-1 200 {"content-type":"application/json"}`,
          `GET https://${sampleLoginApiHost}/api/orders 200 {"content-type":"application/json"}`,
          `GET https://${sampleLoginApiHost}/api/orders/gone 404 {"content-type":"application/json"}`,
        ],
        [
          `GET https://${sampleCookieHost}/session/orders 200 {"content-type":"application/json"}`,
        ],
      ],
    });
  });

  it("FX7: refuses a recording whose vendor echoed a session or the password, in a body, an error or a header kept", async () => {
    const outcomes: string[] = [];
    for (const echo of ["body", "link", "error"] as const) {
      for (const echoed of ["session", "password"] as const) {
        outcomes.push(
          // oxlint-disable-next-line no-await-in-loop -- one recording at a time, each on a connection of its own
          await outcomeOf(
            `${echo}, ${echoed}`,
            "sample-login",
            loginVendorWith({ echo, echoed }).vendor
          )
        );
      }
    }
    // A cookie session; one the vendor rotated to and never got back; and
    // one it set in quotes, repeated without them.
    for (const [where, quoted, echoed] of [
      ["cookie body, session", false, "session"],
      ["cookie body, rotated", false, "rotated"],
      ["quoted cookie body, session", true, "session"],
    ] as const) {
      outcomes.push(
        // oxlint-disable-next-line no-await-in-loop -- one recording at a time, each on a connection of its own
        await outcomeOf(
          where,
          "sample-cookie",
          loginVendorWith({ cookie: true, quoted, echo: "body", echoed }).vendor
        )
      );
    }
    expect(outcomes).toStrictEqual([
      refused("body, session", 1),
      refused("body, password", 1),
      refused("link, session", 1),
      refused("link, password", 1),
      refused("error, session", 3),
      refused("error, password", 3),
      refused("cookie body, session", 1),
      refused("cookie body, rotated", 1),
      refused("quoted cookie body, session", 1),
    ]);
  });

  it("FX7: records a vendor that quotes the account's user name, which is no credential", async () => {
    const fields = loginFields();
    const recorded = await recordFixtures(
      "sample-login",
      fields,
      loginPlan,
      loginVendorWith({ echo: "body", echoed: "account" }).vendor
    );
    expect(
      recorded.cases[0]?.calls[0]?.exchanges[0]?.answer.body
    ).toStrictEqual({
      items: [{ id: "order-1", title: `Signed in with ${fields.userName}` }],
    });
  });

  it("FX7: refuses a recording in which connect logged in again, as the vendor forgot the session, to be recorded again", async () => {
    const login = loginVendorWith({ forgetAfter: 1 });
    await expect(
      recordFixtures("sample-login", loginFields(), loginPlan, login.vendor)
    ).rejects.toThrow(
      "Connect signed in again during the recording, as the session ran out: record again"
    );
    // Connect's own login, then the one within the recording.
    expect(login.logins()).toBe(2);
  });
});
