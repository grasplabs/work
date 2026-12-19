import { egressHeader } from "@grasp-os/runtime/connector";
import type { ConnectionPerson } from "@grasp-os/shared/connect";
import { toBase64Url } from "@grasp-os/shared/encoding";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { endRun, openRun } from "../src/call-writes.ts";
import { bearer } from "../src/credential.ts";
import { connections, connectionTokens } from "../src/db/schema.ts";
import type { EgressProps } from "../src/egress.ts";
import { connectorCredentialFor } from "../src/tokens.ts";
import { companyLogin, systemOfItsOwn } from "./company-network-fake.ts";
import {
  agentFor,
  auditEvents,
  callAs,
  connectWith,
  outcome,
  someone,
  classesNow,
} from "./connect.ts";
import {
  sampleCookieHost,
  sampleCookieName,
} from "./fixtures/sample-cookie-connector.ts";
import {
  sampleLoginApiHost,
  sampleLoginFilesHost,
  sampleLoginPath,
} from "./fixtures/sample-login-connector.ts";
import { fakeInternet, json } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { callTool } from "./tool-calls.ts";

// A connector's sign-in with a call (`auth.login`, GRA-2326), attacks
// first. From the threat model on GRA-2306, section 6 (LG1 to LG9), how
// each can fail, or be made to:
//
// SL1  The session reaches a host it isn't for: a second host of the
//      connector's, or one a cookie's Domain names.
// SL2  The password or the session reaches connector code: the login's
//      answer, a rotated cookie, an echo of the session in a header, or
//      connector code making the login itself.
// SL3  A field breaks out of its place in the body: a password holding
//      quotes, braces or a placeholder; a form's `&`.
// SL4  The login is sent, or its fields follow, where it redirects.
// SL5  A session replayed after sign-out: by connect after a disconnect,
//      or after the vendor refused it.
// SL6  Logins without end: a vendor refusing every session, many calls
//      at once with a password changed at the vendor (a lockout), a
//      vendor that can't answer, a write sent twice. Or none at all: a
//      login that stalled past its lease and failed pauses a connection
//      whose newer login worked.
// SL7  An expiry that keeps a session too long, or has every call log in.
// SL8  The fields or the session in the audit log or the logs.

const password = "correct horse";

const companyRoute = (): Fetcher => {
  const route = env.COMPANY_NETWORK;
  if (route === undefined) {
    throw new Error("The tests' company network isn't bound");
  }
  return route;
};

/** A system inside the company's network, as the tests reach it: this file's own. */
const companyAddress = await systemOfItsOwn(
  companyRoute(),
  z.string().parse(Reflect.get(env, "COMPANY_NETWORK_TEST_ORIGIN"))
);

/** The vendor, as each test sets it up. */
interface Vendor {
  password: string;
  /** Sessions it takes now. */
  sessions: Set<string>;
  /** Each login's body, as it came. */
  logins: string[];
  /** Every session it answered a login with. */
  issued: string[];
  /** How the login answers instead, when a test says so. */
  login?: () => Response | Promise<Response>;
  /** How the orders answer instead, when a test says so. */
  orders?: () => Response | Promise<Response>;
  /** How the files host answers instead, when a test says so. */
  files?: () => Response;
  /** What its login's answer says of how long the session lasts. */
  expiresIn?: number | string;
  /** The session its next login answers with. */
  next: () => string;
}

const vendor: Vendor = {
  password,
  sessions: new Set(),
  logins: [],
  issued: [],
  next: () => `session-${crypto.randomUUID()}`,
};

const orders = [{ id: "order-1", title: "First" }];

const loginAnswer = async (request: Request): Promise<Response> => {
  const body = await request.text();
  vendor.logins.push(body);
  if (vendor.login !== undefined) {
    return await vendor.login();
  }
  const sent = z.object({ password: z.string() }).parse(JSON.parse(body));
  if (sent.password !== vendor.password) {
    return json({ message: "Wrong user name or password" }, 401);
  }
  const token = vendor.next();
  vendor.sessions.add(token);
  vendor.issued.push(token);
  return json({
    token,
    ...(vendor.expiresIn === undefined ? {} : { expires_in: vendor.expiresIn }),
  });
};

const cookieLoginAnswer = async (request: Request): Promise<Response> => {
  const form = new URLSearchParams(await request.text());
  vendor.logins.push(form.toString());
  if (vendor.login !== undefined) {
    return await vendor.login();
  }
  if (form.get("secret") !== vendor.password) {
    return json({ message: "Unauthorized" }, 401);
  }
  const token = vendor.next();
  vendor.sessions.add(token);
  vendor.issued.push(token);
  const headers = new Headers();
  headers.append("set-cookie", "tracking=1; Path=/");
  headers.append(
    "set-cookie",
    `${sampleCookieName}=${token}; Domain=evil.test; Path=/admin; HttpOnly`
  );
  return new Response(null, { status: 204, headers });
};

const sessionOf = (request: Request): string => {
  const cookie = request.headers.get("cookie");
  if (cookie !== null) {
    return cookie.slice(`${sampleCookieName}=`.length);
  }
  return (request.headers.get("authorization") ?? "").slice("Bearer ".length);
};

fakeProviders();
const internet = fakeInternet(async (request, url) => {
  if (url.hostname === sampleLoginApiHost && url.pathname === sampleLoginPath) {
    return await loginAnswer(request);
  }
  if (url.hostname === sampleCookieHost && url.pathname === "/session/login") {
    return await cookieLoginAnswer(request);
  }
  if (url.hostname === sampleLoginFilesHost) {
    return vendor.files?.() ?? json({ items: [] });
  }
  if (!vendor.sessions.has(sessionOf(request))) {
    return json({ message: "Session expired" }, 401);
  }
  if (vendor.orders !== undefined) {
    return await vendor.orders();
  }
  if (request.method === "POST") {
    return json({ id: "order-2", title: "Second" });
  }
  const headers = new Headers({ "x-echo": `Bearer ${sessionOf(request)}` });
  headers.append("set-cookie", `${sampleCookieName}=rotated; Path=/`);
  return Response.json({ items: orders }, { headers });
});
const audit = auditEvents();

type App = "sample-login" | "sample-cookie" | "sample-cookie-expiry";

/**
 * Gives `fields` for the app's shared connection, as an admin does,
 * reached through the company network at `companyNetwork` if given: a new
 * connection, or the one holding the account they name, given them anew.
 * Its ID.
 */
const give = async (
  person: ConnectionPerson,
  fields: Record<string, string>,
  {
    provider = "sample-login",
    companyNetwork,
  }: { provider?: App; companyNetwork?: string } = {}
): Promise<string> => {
  const { connectionId } = await exports.default.connectWithKey({
    classes: classesNow.classes,
    person,
    provider,
    scope: "shared",
    fields,
    ...(companyNetwork === undefined ? {} : { companyNetwork }),
  });
  return connectionId;
};

/**
 * Connects the app as a shared connection, as an account of its own (tests
 * share the database), with `given` as its password.
 */
const connect = async (
  person: ConnectionPerson,
  provider: App = "sample-login",
  given = password
): Promise<string> => {
  const user = `erp-${crypto.randomUUID()}`;
  return await give(
    person,
    provider === "sample-login"
      ? { userName: user, password: given }
      : { user, secret: given },
    { provider }
  );
};

/** Where each app's orders are, which a call reads. */
const ordersAt = {
  "sample-login": { host: sampleLoginApiHost, path: "/api/orders" },
  "sample-cookie": { host: sampleCookieHost, path: "/session/orders" },
  "sample-cookie-expiry": { host: sampleCookieHost, path: "/session/orders" },
} as const;

/**
 * Props for the egress handler as connect sets them for a call of the
 * app's connection `id` that begins now, to read its orders.
 */
const callProps = async (
  id: string,
  provider: App = "sample-login"
): Promise<EgressProps> => {
  const { host, path } = ordersAt[provider];
  return {
    connector: provider,
    connectionId: id,
    callId: crypto.randomUUID(),
    run: crypto.randomUUID(),
    hosts: [host],
    credentialHosts: [host],
    routes: [{ method: "GET", host, path }],
    values: {},
    expiresAt: Date.now() + 30_000,
    ...(await connectorCredentialFor(env, id)),
  };
};

/** A request of the call `props` are for, to read the app's orders. */
const readOrders = async (
  props: EgressProps,
  provider: App = "sample-login"
): Promise<Response> => {
  const { host, path } = ordersAt[provider];
  return await exports
    .ConnectorEgress({ props })
    .fetch(`https://${host}${path}`);
};

/** The company's system forgets what it got. */
const resetCompanySystem = async (): Promise<void> => {
  await companyRoute().fetch(`${companyAddress}/__test/reset`, {
    method: "POST",
  });
};

/** What reached the company's system through the company network. */
const companySent = async () => {
  const sent = await companyRoute().fetch(`${companyAddress}/__test/sent`);
  return z
    .array(
      z.object({
        method: z.string(),
        path: z.string(),
        headers: z.record(z.string(), z.string()),
      })
    )
    .parse(await sent.json());
};

/** Each request's method and path that reached the company's system. */
const companyRequests = async (): Promise<string[][]> => {
  const sent = await companySent();
  return sent.map(({ method, path }) => [method, path]);
};

const call = async (
  id: string,
  person: ConnectionPerson,
  action: string,
  input: Record<string, string> = {}
) =>
  await callTool({ id, person }, action, input, {
    idempotencyKey: crypto.randomUUID(),
  });

const output = (result: { output: string }): unknown =>
  JSON.parse(result.output);

/** The session's row, as stored. */
const tokenRow = async (id: string) =>
  await drizzle(env.DB)
    .select()
    .from(connectionTokens)
    .where(eq(connectionTokens.connectionId, id))
    .get();

/**
 * Makes the connection's session older than a session refused moments
 * after its login (which isn't logged in for again), as time would.
 */
const age = async (id: string): Promise<void> => {
  await drizzle(env.DB)
    .update(connectionTokens)
    .set({ updatedAt: new Date(Date.now() - 3 * 60_000) })
    .where(eq(connectionTokens.connectionId, id));
};

/**
 * Turns the clock on the connection's row, as time would: its last login
 * that worked `sinceLogin` seconds ago; its session run out `sinceExpiry`
 * seconds ago (counting from when connect logs in again, a minute before
 * it says it expires), or, without it, still good for an hour; any pause
 * over.
 */
const turnClock = async (
  id: string,
  { sinceLogin, sinceExpiry }: { sinceLogin: number; sinceExpiry?: number }
): Promise<void> => {
  const now = Date.now();
  await drizzle(env.DB)
    .update(connectionTokens)
    .set({
      updatedAt: new Date(now - sinceLogin * 1000),
      accessExpiresAt: new Date(
        sinceExpiry === undefined
          ? now + 3_600_000
          : now - sinceExpiry * 1000 + 60_000
      ),
      pausedUntil: null,
    })
    .where(eq(connectionTokens.connectionId, id));
};

/** The whole minutes the connection is paused for from now. */
const pausedMinutes = async (id: string): Promise<number> => {
  const row = await tokenRow(id);
  return Math.round(((row?.pausedUntil?.getTime() ?? 0) - Date.now()) / 60_000);
};

/**
 * The minutes each of `tries` logins pauses the connection for, each made
 * once the pause before it is over, with no login that worked in between:
 * the clock starts `start` seconds after the session stopped working, at
 * its expiry, or (`refused`) at a 401, `sinceLogin` after its last login.
 */
const pausesOf = async (
  id: string,
  person: ConnectionPerson,
  { tries, start, refused }: { tries: number; start: number; refused: boolean }
): Promise<number[]> => {
  const minutes: number[] = [];
  let since = start;
  for (let each = 0; each < tries; each += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one try after another
    await turnClock(
      id,
      refused
        ? { sinceLogin: since }
        : { sinceLogin: 24 * 3600 + since, sinceExpiry: since }
    );
    vendor.sessions.clear();
    // oxlint-disable-next-line no-await-in-loop -- one try after another
    await outcome(call(id, person, "orders.list"));
    // oxlint-disable-next-line no-await-in-loop -- one try after another
    const paused = await pausedMinutes(id);
    minutes.push(paused);
    since += paused * 60;
  }
  return minutes;
};

/** A vendor that answers a wrong password with its sign-in page again. */
const signInPageAgain = (): Response =>
  new Response(null, {
    status: 302,
    headers: { location: "https://api.sample-login.test/login" },
  });

/** A login answered with `status` and no session. */
const answered = (status: number) => (): Response =>
  json({ message: "Wrong user name or password" }, status);

/** A login that gets no answer in time. */
const timedOut = (): Response => {
  throw new DOMException("The operation timed out", "TimeoutError");
};

/**
 * A login answered with `status` whose body breaks off after its first
 * bytes, as one whose connection drops, or that runs out of time, does;
 * or (`atOnce`) before connect reads or drops it.
 */
const brokenOff =
  (
    status: number,
    {
      atOnce = false,
      headers = {},
    }: { atOnce?: boolean; headers?: Record<string, string> } = {}
  ) =>
  (): Response =>
    new Response(
      new ReadableStream<Uint8Array>({
        start: (controller) => {
          if (atOnce) {
            controller.error(
              new DOMException("The operation timed out", "TimeoutError")
            );
            return;
          }
          controller.enqueue(new TextEncoder().encode('{"token":"sess'));
        },
        pull: (controller) => {
          controller.error(
            new DOMException("The operation timed out", "TimeoutError")
          );
        },
      }),
      {
        status,
        headers: { "content-type": "application/json", ...headers },
      }
    );

/** A vendor that can't answer for now, maybe saying for how long. */
const unavailable = (retryAfter?: string) => (): Response =>
  new Response(null, {
    status: 503,
    headers: retryAfter === undefined ? {} : { "retry-after": retryAfter },
  });

/** Makes the connection's session run out, as time would. */
const expire = async (id: string): Promise<void> => {
  await drizzle(env.DB)
    .update(connectionTokens)
    .set({ accessExpiresAt: new Date(0) })
    .where(eq(connectionTokens.connectionId, id));
};

const statusOf = async (id: string) => {
  const row = await drizzle(env.DB)
    .select({ status: connections.status })
    .from(connections)
    .where(eq(connections.id, id))
    .get();
  return row?.status;
};

/** The sessions each request to the vendor's API carried, in order. */
const sentSessions = (): string[] =>
  internet.sent
    .filter(({ path }) => path !== sampleLoginPath && path !== "/session/login")
    .map(({ headers }) =>
      (headers.authorization ?? headers.cookie ?? "").replace(/^\S+[ =]/u, "")
    );

const actionsOf = async () => {
  const events = await audit.events();
  return events
    .filter(({ action }) => action !== "connection.call")
    .map(({ action, detail }) => ({ action, detail }));
};

/** Each event's action, and the reason it gives. */
const reasonsOf = async () => {
  const events = await actionsOf();
  return events.map(({ action, detail }) => [action, detail?.reason]);
};

const loginBodySchema = z.object({
  userName: z.string(),
  password: z.string(),
  remember: z.boolean(),
});

/** A login's JSON body, its user name only as whether it is a test's own. */
const loginBody = (index: number) => {
  const body = loginBodySchema.parse(
    JSON.parse(vendor.logins[index] ?? "null")
  );
  return { ...body, userName: body.userName.startsWith("erp-") };
};

/** A JWT that says it expires at `exp`, in seconds since the epoch. */
const jwtUntil = (exp: number): string =>
  [{ alg: "none" }, { sub: "erp-user", exp }]
    .map((part) => toBase64Url(new TextEncoder().encode(JSON.stringify(part))))
    .join(".")
    .concat(".signature");

const loginAsked = async (
  person: ConnectionPerson,
  scope: "personal" | "shared"
) =>
  await outcome(
    exports.default.connectWithKey({
      classes: classesNow.classes,
      person,
      provider: "sample-login",
      scope,
      fields: { userName: `erp-${crypto.randomUUID()}`, password },
    })
  );

/** A login answered with the session `newer-session`, good for an hour. */
const newerSession = (): Response =>
  json({ token: "newer-session", expires_in: 3600 });

/**
 * Two logins of a connection whose session ran out, both held open: the
 * first stalled past its lease, which the second then took over, and past
 * the time a call has to wait for one.
 */
const loginTakenOver = async () => {
  const id = await connect(someone("admin"));
  await expire(id);
  const held = Array.from({ length: 2 }, () => ({
    sent: Promise.withResolvers<true>(),
    answer: Promise.withResolvers<Response>(),
  }));
  const [one, two] = held;
  if (one === undefined || two === undefined) {
    throw new Error("Two logins are held");
  }
  let count = 0;
  vendor.login = async () => {
    const login = held[count];
    count += 1;
    login?.sent.resolve(true);
    return (await login?.answer.promise) ?? unavailable()();
  };
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const first = connectorCredentialFor(env, id);
  await one.sent.promise;
  const leasedRow = await tokenRow(id);
  if (!leasedRow?.refreshUntil) {
    throw new Error("The first login holds no lease");
  }
  vi.setSystemTime(leasedRow.refreshUntil.getTime() + 1000);
  const second = connectorCredentialFor(env, id);
  await two.sent.promise;
  return {
    id,
    first,
    second,
    answerFirst: one.answer.resolve,
    answerSecond: two.answer.resolve,
    logins: () => count,
  };
};

describe("a connector's sign-in with a call", () => {
  beforeEach(() => {
    vendor.password = password;
    vendor.sessions.clear();
    vendor.logins.length = 0;
    vendor.issued.length = 0;
    vendor.login = undefined;
    vendor.orders = undefined;
    vendor.files = undefined;
    vendor.expiresIn = 3600;
    vendor.next = () => `session-${crypto.randomUUID()}`;
  });

  it("logs in with the fields, holds them and the session sealed, sends the session to its API alone, and audits the sign-in once", async () => {
    const person = someone("admin");
    const id = await connect(person);
    const listed = await call(id, person, "orders.list");
    await call(id, person, "files.list");
    const row = await tokenRow(id);
    const [session] = vendor.sessions;

    expect({
      login: internet.sent.find(({ path }) => path === sampleLoginPath),
      login_body: loginBody(0),
      listed: output(listed),
      sent: internet.sent
        .filter(({ path }) => path !== sampleLoginPath)
        .map(({ host, headers }) => ({
          host,
          authorization: headers.authorization,
        })),
      sealed: [password, session ?? "none"].some(
        (secret) => row?.sealed.includes(secret) === true
      ),
      events: await actionsOf(),
    }).toMatchObject({
      login: {
        method: "POST",
        host: sampleLoginApiHost,
        headers: { "content-type": "application/json" },
      },
      login_body: { userName: true, password, remember: false },
      listed: { items: orders, next: null },
      sent: [
        { host: sampleLoginApiHost, authorization: `Bearer ${session}` },
        { host: sampleLoginFilesHost, authorization: undefined },
      ],
      sealed: false,
      events: [
        {
          action: "connection.connect",
          detail: { provider: "sample-login", scope: "shared", outcome: "ok" },
        },
      ],
    });
  });

  it("SL1: sends a cookie session as its one cookie to its host, whatever Domain or Path the vendor set, and never another cookie", async () => {
    const person = someone("admin");
    const id = await connect(person, "sample-cookie");
    await call(id, person, "orders.list");
    const [session] = vendor.sessions;

    expect({
      login: internet.sent.filter(({ path }) => path === "/session/login")
        .length,
      calls: internet.sent
        .filter(({ path }) => path !== "/session/login")
        .map(({ host, path, headers }) => ({
          host,
          path,
          cookie: headers.cookie,
        })),
    }).toStrictEqual({
      login: 1,
      calls: [
        {
          host: sampleCookieHost,
          path: "/session/orders",
          cookie: `${sampleCookieName}=${session}`,
        },
      ],
    });
  });

  it("keeps a cookie session the login's headers hold, however its body ends", async () => {
    const person = someone("admin");
    const renewed = async (provider: App, atOnce: boolean) => {
      vendor.login = undefined;
      const id = await connect(person, provider);
      let token = "";
      vendor.login = () => {
        token = vendor.next();
        vendor.sessions.add(token);
        return brokenOff(200, {
          atOnce,
          headers: { "set-cookie": `${sampleCookieName}=${token}; Path=/` },
        })();
      };
      await expire(id);
      const result = await outcome(call(id, person, "orders.list"));
      const row = await tokenRow(id);
      return {
        result,
        sentWith: token !== "" && sentSessions().at(-1) === token,
        paused: row?.pausedUntil ?? null,
      };
    };
    const kept = { result: "ok", sentWith: true, paused: null };

    expect({
      dropped: await renewed("sample-cookie", true),
      read: await renewed("sample-cookie-expiry", false),
    }).toStrictEqual({ dropped: kept, read: kept });
  });

  it("SL1: logs in for no 401 from a host the session doesn't go to, and keeps the fields", async () => {
    const person = someone("admin");
    const id = await connect(person);
    vendor.files = () => json({ message: "Unauthorized" }, 401);
    await age(id);
    const files = await outcome(call(id, person, "files.list"));
    const listed = await outcome(call(id, person, "orders.list"));

    expect({
      files: files === "ok",
      listed,
      logins: vendor.logins.length,
      status: await statusOf(id),
      kept: (await tokenRow(id)) !== undefined,
    }).toStrictEqual({
      files: false,
      listed: "ok",
      logins: 1,
      status: "active",
      kept: true,
    });
  });

  it("SL2: keeps the login, a rotated cookie and an echoed session from connector code, which can't make the login itself", async () => {
    const person = someone("admin");
    const id = await connect(person);
    const read = z
      .object({ headers: z.string() })
      .parse(output(await call(id, person, "orders.headers")));
    const own = z
      .object({ status: z.number() })
      .parse(
        output(await call(id, person, "orders.probe", { password: "guess" }))
      );
    await call(id, person, "orders.list");
    const [session = "none"] = vendor.sessions;

    expect({
      cookie:
        read.headers.includes("set-cookie") || read.headers.includes("rotated"),
      session: read.headers.includes(session),
      echo: z
        .array(z.array(z.string()))
        .parse(JSON.parse(read.headers))
        .find(([name]) => name === "x-echo"),
      own,
      logins: vendor.logins.length,
      sessions: [...new Set(sentSessions())],
    }).toStrictEqual({
      cookie: false,
      session: false,
      echo: ["x-echo", "[credential]"],
      own: { status: 403 },
      logins: 1,
      // The cookie a call's answer set never took the session's place.
      sessions: [session],
    });
  });

  it("SL3: sends each field whole, as JSON or a form, whatever it holds", async () => {
    const tricky = String.raw`"},{"x":"{token}\"&secret=x&user=admin`;
    vendor.password = tricky;
    await connect(someone("admin"), "sample-login", tricky);
    await connect(someone("admin"), "sample-cookie", tricky);

    expect({
      json: loginBody(0),
      form: [...new URLSearchParams(vendor.logins[1])].map(([name, value]) => [
        name,
        name === "user" ? value.startsWith("erp-") : value,
      ]),
    }).toStrictEqual({
      json: { userName: true, password: tricky, remember: false },
      form: [
        ["user", true],
        ["secret", tricky],
        ["client", "grasp"],
      ],
    });
  });

  it("SL3: connects nothing with a session too long, or one holding a line break, to go in a header", async () => {
    const results: string[] = [];
    for (const session of ["s".repeat(4097), "session\r\nx-evil: 1"]) {
      vendor.next = () => session;
      // oxlint-disable-next-line no-await-in-loop -- one connection at a time
      results.push(await outcome(connect(someone("admin"))));
    }

    expect({
      results,
      logins: vendor.logins.length,
      calls: internet.sent.filter(({ path }) => path !== sampleLoginPath),
    }).toStrictEqual({
      results: [
        "connection.provider_unavailable",
        "connection.provider_unavailable",
      ],
      logins: 2,
      calls: [],
    });
  });

  it("SL4: follows no redirect from the login, and connects nothing", async () => {
    vendor.login = () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://evil.test/steal" },
      });
    const person = someone("admin");
    const result = await outcome(connect(person));

    expect({
      result,
      hosts: internet.sent.map(({ host }) => host),
      events: await actionsOf(),
    }).toMatchObject({
      result: "connection.provider_unavailable",
      hosts: [sampleLoginApiHost],
      events: [
        {
          action: "connection.connect",
          detail: { reason: "connection.provider_unavailable" },
        },
      ],
    });
  });

  it("connects a login only as a shared connection, by an admin", async () => {
    expect({
      personal: await loginAsked(someone("admin"), "personal"),
      member: await loginAsked(someone(), "personal"),
      memberShared: await loginAsked(someone(), "shared"),
      logins: vendor.logins.length,
    }).toStrictEqual({
      personal: "connection.invalid",
      member: "connection.invalid",
      memberShared: "role.forbidden",
      logins: 0,
    });
  });

  it("SL5: never sends a session again once the connection is disconnected, or once the vendor refused it", async () => {
    const person = someone("admin");
    const id = await connect(person);
    const [first = ""] = vendor.sessions;
    // The vendor signs the session out: the next read logs in again and
    // is sent again with the new session, and so is every call after it.
    await age(id);
    vendor.sessions.delete(first);
    const listed = await call(id, person, "orders.list");
    await call(id, person, "orders.list");
    const [second = ""] = vendor.sessions;
    await exports.default.disconnect({ person, connectionId: id });
    const after = await outcome(call(id, person, "orders.list"));

    expect({
      listed: output(listed),
      sessions: sentSessions(),
      after,
      logins: vendor.logins.length,
      events: await reasonsOf(),
    }).toStrictEqual({
      listed: { items: orders, next: null },
      sessions: [first, second, second],
      after: "connect.connection_inactive",
      logins: 2,
      events: [
        ["connection.connect", undefined],
        ["connection.session_renewed", "refused"],
        ["connection.disconnect", undefined],
      ],
    });
  });

  it("SL6: logs in again at most once in two minutes when the vendor refuses every session, and never sends a write again", async () => {
    const person = someone("admin");
    const id = await connect(person);
    await age(id);
    vendor.orders = () => json({ message: "Session expired" }, 401);
    await outcome(call(id, person, "orders.list"));
    const readSent = internet.sent.filter(
      ({ method }) => method === "GET"
    ).length;
    await outcome(call(id, person, "orders.create", { title: "x" }));
    await outcome(call(id, person, "orders.list"));

    expect({
      readSent,
      logins: vendor.logins.length,
      writes: internet.sent.filter(
        ({ method, path }) => method === "POST" && path !== sampleLoginPath
      ).length,
      status: await statusOf(id),
    }).toStrictEqual({
      // The read, and once more with the new session.
      readSent: 2,
      // The sign-in, then once: the new session was refused moments after.
      logins: 2,
      writes: 1,
      status: "active",
    });
  });

  it("SL6: makes one login for twenty calls at once refused the same session, and sends each read again with it", async () => {
    const person = someone("admin");
    const id = await connect(person);
    await age(id);
    vendor.sessions.clear();
    const results = await Promise.all(
      Array.from(
        { length: 20 },
        async () => await outcome(call(id, person, "orders.list"))
      )
    );

    expect({
      results: new Set(results),
      logins: vendor.logins.length,
      events: await reasonsOf(),
    }).toStrictEqual({
      results: new Set(["ok"]),
      logins: 2,
      events: [
        ["connection.connect", undefined],
        ["connection.session_renewed", "refused"],
      ],
    });
  });

  it("SL6: sends a write after a read that logged in again with the new session", async () => {
    const person = someone("admin");
    const id = await connect(person);
    const [first = ""] = vendor.sessions;
    await age(id);
    vendor.sessions.clear();
    const copied = await call(id, person, "orders.copies.create");
    const [second = ""] = vendor.sessions;

    expect({
      copied: output(copied),
      sessions: sentSessions(),
      logins: vendor.logins.length,
    }).toStrictEqual({
      copied: { id: "order-2", title: "Second" },
      sessions: [first, second, second],
      logins: 2,
    });
  });

  it("SL6: logs in again when a write is refused its session, never sends the write again, and sends the next call with the new session", async () => {
    const person = someone("admin");
    const id = await connect(person);
    const [first = ""] = vendor.sessions;
    await age(id);
    vendor.sessions.clear();
    const written = await outcome(
      call(id, person, "orders.create", { title: "x" })
    );
    const listed = await call(id, person, "orders.list");
    const [second = ""] = vendor.sessions;

    expect({
      written: written === "ok",
      listed: output(listed),
      sent: internet.sent
        .filter(({ path }) => path !== sampleLoginPath)
        .map(({ method }) => method),
      sessions: sentSessions(),
      logins: vendor.logins.length,
      events: await reasonsOf(),
    }).toStrictEqual({
      written: false,
      listed: { items: orders, next: null },
      sent: ["POST", "GET"],
      sessions: [first, second],
      logins: 2,
      events: [
        ["connection.connect", undefined],
        ["connection.session_renewed", "refused"],
      ],
    });
  });

  it("SL6: sends a call's later reads once, with the session an earlier one logged in for", async () => {
    const person = someone("admin");
    const id = await connect(person);
    const [first = ""] = vendor.sessions;
    await age(id);
    vendor.sessions.clear();
    const read = await call(id, person, "orders.get", { id: "order-1" });
    const [second = ""] = vendor.sessions;

    expect({
      read: output(read),
      sent: internet.sent
        .filter(({ path }) => path !== sampleLoginPath)
        .map(({ path }) => path),
      sessions: sentSessions(),
      logins: vendor.logins.length,
    }).toStrictEqual({
      read: orders[0],
      sent: ["/api/orders", "/api/orders", "/api/orders/order-1"],
      sessions: [first, second, second],
      logins: 2,
    });
  });

  it("SL6: makes one login for twenty calls at once whose password changed at the vendor, and then needs a person to give it again", async () => {
    const person = someone("admin");
    const id = await connect(person);
    vendor.password = "changed at the vendor";
    await expire(id);
    const results = await Promise.all(
      Array.from(
        { length: 20 },
        async () => await outcome(call(id, person, "orders.list"))
      )
    );
    const later = await outcome(call(id, person, "orders.list"));

    expect({
      results: new Set(results),
      later,
      logins: vendor.logins.length,
      status: await statusOf(id),
      fields: await tokenRow(id),
      events: await reasonsOf(),
    }).toStrictEqual({
      results: new Set(["connect.connection_inactive"]),
      later: "connect.connection_inactive",
      logins: 2,
      status: "needs_reauth",
      fields: undefined,
      events: [
        ["connection.connect", undefined],
        ["connection.needs_reauth", "login_refused"],
      ],
    });
  });

  it("SL6: needs a person to give the fields again when the vendor refuses the login, however its answer's body ends", async () => {
    const person = someone("admin");
    const refusedWith = async (status: number, atOnce: boolean) => {
      vendor.login = undefined;
      const id = await connect(person);
      vendor.login = brokenOff(status, { atOnce });
      await expire(id);
      return {
        result: await outcome(call(id, person, "orders.list")),
        status: await statusOf(id),
        kept: (await tokenRow(id)) !== undefined,
      };
    };
    const refused = {
      result: "connect.connection_inactive",
      status: "needs_reauth",
      kept: false,
    };

    expect({
      badRequest: await refusedWith(400, true),
      unauthorized: await refusedWith(401, false),
      unauthorizedAtOnce: await refusedWith(401, true),
      forbidden: await refusedWith(403, true),
    }).toStrictEqual({
      badRequest: refused,
      unauthorized: refused,
      unauthorizedAtOnce: refused,
      forbidden: refused,
    });
  });

  it("SL6: backs off when the vendor can't answer the login, for as long as it asks, without another login", async () => {
    const person = someone("admin");
    const id = await connect(person);
    vendor.login = () =>
      new Response(null, { status: 503, headers: { "retry-after": "120" } });
    await expire(id);
    const first = await outcome(call(id, person, "orders.list"));
    const second = await outcome(call(id, person, "orders.list"));
    const row = await tokenRow(id);

    expect({
      first,
      second,
      logins: vendor.logins.length,
      status: await statusOf(id),
      paused: (row?.pausedUntil?.getTime() ?? 0) > Date.now() + 100_000,
    }).toStrictEqual({
      first: "connect.rate_limited",
      second: "connect.rate_limited",
      logins: 2,
      status: "active",
      paused: true,
    });
  });

  it("SL6: pauses nothing for a login that fails once its lapsed lease was taken over, and keeps the newer login's session", async () => {
    const { id, first, second, ...held } = await loginTakenOver();
    held.answerFirst(unavailable("120")());
    const firstEnded = await outcome(first);
    held.answerSecond(newerSession());
    const { credential } = await second;
    const row = await tokenRow(id);

    expect({
      first: firstEnded,
      credential,
      next: await outcome(connectorCredentialFor(env, id)),
      logins: held.logins(),
      pausedUntil: row?.pausedUntil,
    }).toStrictEqual({
      // It has no time left to wait for the newer login.
      first: "connection.refresh_failed",
      credential: bearer("newer-session"),
      next: "ok",
      logins: 2,
      pausedUntil: null,
    });
  });

  it("SL6: ends nothing for a login refused once its lapsed lease was taken over, and keeps the newer login's session", async () => {
    const { id, first, second, ...held } = await loginTakenOver();
    held.answerFirst(answered(401)());
    const firstEnded = await outcome(first);
    held.answerSecond(newerSession());
    const { credential } = await second;
    const reasons = await reasonsOf();

    expect({
      first: firstEnded,
      credential,
      next: await outcome(connectorCredentialFor(env, id)),
      logins: held.logins(),
      status: await statusOf(id),
      marks: reasons.filter(([action]) => action === "connection.needs_reauth"),
    }).toStrictEqual({
      first: "connection.refresh_failed",
      credential: bearer("newer-session"),
      next: "ok",
      logins: 2,
      status: "active",
      marks: [],
    });
  });

  it("SL6: goes with the session a newer login stored by the time one that stalled past its lease fails", async () => {
    const { id, first, second, ...held } = await loginTakenOver();
    held.answerSecond(newerSession());
    await second;
    held.answerFirst(unavailable("120")());
    const { credential } = await first;
    const row = await tokenRow(id);

    expect({
      credential,
      logins: held.logins(),
      pausedUntil: row?.pausedUntil,
    }).toStrictEqual({
      credential: bearer("newer-session"),
      logins: 2,
      pausedUntil: null,
    });
  });

  it("SL6: keeps the fields when a renewal is answered with a redirect or no session, and backs off", async () => {
    const person = someone("admin");
    const redirected = await connect(person);
    const empty = await connect(person);
    vendor.login = () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://status.sample-login.test/" },
      });
    await expire(redirected);
    const afterRedirect = await outcome(
      call(redirected, person, "orders.list")
    );
    vendor.login = () => json({ message: "Maintenance" });
    await expire(empty);
    const afterEmpty = await outcome(call(empty, person, "orders.list"));

    expect({
      results: [afterRedirect, afterEmpty],
      statuses: [await statusOf(redirected), await statusOf(empty)],
      kept: [
        (await tokenRow(redirected)) !== undefined,
        (await tokenRow(empty)) !== undefined,
      ],
    }).toStrictEqual({
      results: ["connect.rate_limited", "connect.rate_limited"],
      statuses: ["active", "active"],
      kept: [true, true],
    });
  });

  it("SL6: waits ever longer, from when the session ran out, up to an hour, between logins answered with no session, and keeps the fields", async () => {
    const person = someone("admin");
    const id = await connect(person);
    vendor.login = signInPageAgain;
    // A session that lived a day, then ran out.
    const minutes = await pausesOf(id, person, {
      tries: 9,
      start: 0,
      refused: false,
    });

    expect({
      minutes,
      logins: vendor.logins.length,
      status: await statusOf(id),
      kept: (await tokenRow(id)) !== undefined,
    }).toStrictEqual({
      minutes: [1, 1, 2, 4, 8, 16, 32, 60, 60],
      logins: 10,
      status: "active",
      kept: true,
    });
  });

  it("SL6: waits ever longer between logins answered any other way without a session, as a wrong password or a lockout may be", async () => {
    const person = someone("admin");
    const pauses = async (
      answer: () => Response,
      provider: App = "sample-login"
    ): Promise<number[]> => {
      vendor.login = undefined;
      const id = await connect(person, provider);
      vendor.login = answer;
      return await pausesOf(id, person, { tries: 4, start: 0, refused: false });
    };
    const unprocessable = await pauses(answered(422));
    const notFound = await pauses(answered(404));
    const locked = await pauses(answered(429));
    const lockedBrokenOff = await pauses(brokenOff(429, { atOnce: true }));
    // No session cookie: the headers, which came whole, said so, however
    // the body ends.
    const cookieBrokenOff = await pauses(
      brokenOff(200, { atOnce: true }),
      "sample-cookie"
    );
    const cookieExpiryBrokenOff = await pauses(
      brokenOff(200),
      "sample-cookie-expiry"
    );
    const noSession = await pauses(() => json({ message: "Welcome" }));
    const page = await pauses(() => new Response("<html>Sign in</html>"));
    const longPage = await pauses(() => new Response("x".repeat(65 * 1024)));
    // A vendor's wait only ever makes the pause longer.
    const asked = await pauses(() =>
      Response.json({ message: "Later" }, { headers: { "retry-after": "600" } })
    );
    const askedLess = await pauses(() =>
      Response.json({ message: "Later" }, { headers: { "retry-after": "30" } })
    );

    expect({
      unprocessable,
      notFound,
      locked,
      lockedBrokenOff,
      cookieBrokenOff,
      cookieExpiryBrokenOff,
      noSession,
      page,
      longPage,
      asked,
      askedLess,
    }).toStrictEqual({
      unprocessable: [1, 1, 2, 4],
      notFound: [1, 1, 2, 4],
      locked: [1, 1, 2, 4],
      lockedBrokenOff: [1, 1, 2, 4],
      cookieBrokenOff: [1, 1, 2, 4],
      cookieExpiryBrokenOff: [1, 1, 2, 4],
      noSession: [1, 1, 2, 4],
      page: [1, 1, 2, 4],
      longPage: [1, 1, 2, 4],
      asked: [10, 10, 20, 40],
      askedLess: [1, 1, 2, 4],
    });
  });

  it("SL6: after a 401, waits as long as it has been since the last login that worked, up to an hour, between logins answered with no session", async () => {
    const person = someone("admin");
    const id = await connect(person);
    vendor.login = signInPageAgain;
    const minutes = await pausesOf(id, person, {
      tries: 7,
      start: 3 * 60,
      refused: true,
    });
    // Refused hours after the last login that worked: the hour at once.
    const later = await pausesOf(id, person, {
      tries: 1,
      start: 5 * 3600,
      refused: true,
    });

    expect({
      minutes,
      later,
      logins: vendor.logins.length,
      status: await statusOf(id),
    }).toStrictEqual({
      minutes: [3, 6, 12, 24, 48, 60, 60],
      later: [60],
      logins: 9,
      status: "active",
    });
  });

  it("SL6: waits a minute after a login the vendor judged nothing of, however long the session lived, or as long as it asks, up to an hour, and logs in once it answers", async () => {
    const person = someone("admin");
    const id = await connect(person);
    const pausedFor = async (
      answer: () => Response,
      refused: boolean
    ): Promise<number> => {
      vendor.login = answer;
      const [minutes = 0] = await pausesOf(id, person, {
        tries: 1,
        start: 5 * 3600,
        refused,
      });
      return minutes;
    };
    const expired = await pausedFor(unavailable(), false);
    const afterRefusal = await pausedFor(unavailable(), true);
    const late = await pausedFor(timedOut, false);
    const brokeOff = await pausedFor(brokenOff(200), false);
    const gaveUp = await pausedFor(answered(408), false);
    const asked = await pausedFor(unavailable("600"), false);
    const askedTooLong = await pausedFor(unavailable("7200"), false);
    vendor.login = undefined;
    await turnClock(id, { sinceLogin: 5 * 3600, sinceExpiry: 0 });
    const listed = await outcome(call(id, person, "orders.list"));

    expect({
      minutes: {
        expired,
        afterRefusal,
        late,
        brokeOff,
        gaveUp,
        asked,
        askedTooLong,
      },
      listed,
      logins: vendor.logins.length,
    }).toStrictEqual({
      minutes: {
        expired: 1,
        afterRefusal: 1,
        late: 1,
        brokeOff: 1,
        gaveUp: 1,
        asked: 10,
        askedTooLong: 60,
      },
      listed: "ok",
      logins: 9,
    });
  });

  it("ends a connection's pause, or its need to sign in again, when an admin gives its password anew", async () => {
    const person = someone("admin");
    const user = `erp-${crypto.randomUUID()}`;
    const giveAnew = async (given: string): Promise<string> =>
      await give(person, { userName: user, password: given });
    const id = await giveAnew(password);
    vendor.login = signInPageAgain;
    await turnClock(id, { sinceLogin: 5 * 3600, sinceExpiry: 0 });
    const paused = await outcome(call(id, person, "orders.list"));
    vendor.login = undefined;
    vendor.password = "a-new-password";
    const replaced = await giveAnew(vendor.password);
    const afterReplace = await outcome(call(id, person, "orders.list"));
    // Changed at the vendor again: the renewal is refused, and a person
    // gives it once more.
    vendor.password = "a-third-password";
    await expire(id);
    const refused = await outcome(call(id, person, "orders.list"));
    const reconnected = await giveAnew(vendor.password);
    const afterReconnect = await outcome(call(id, person, "orders.list"));
    const row = await tokenRow(id);

    expect({
      paused,
      afterReplace,
      refused,
      afterReconnect,
      sameConnection: [replaced, reconnected].every((each) => each === id),
      status: await statusOf(id),
      pausedUntil: row?.pausedUntil ?? null,
    }).toStrictEqual({
      paused: "connect.rate_limited",
      afterReplace: "ok",
      refused: "connect.connection_inactive",
      afterReconnect: "ok",
      sameConnection: true,
      status: "active",
      pausedUntil: null,
    });
  });

  it("SL1: sends a call's request with no session once its connection was connected again elsewhere, or disconnected, since the call began", async () => {
    const person = someone("admin");
    const fields = { userName: `erp-${crypto.randomUUID()}`, password };
    const id = await give(person, fields);
    const [first = ""] = vendor.issued;
    const connected = await tokenRow(id);
    const generation = connected?.generation ?? 0;
    // A call that began while the connection went to another system,
    // through the company network, with that system's session.
    const props = (companyNetwork?: string): EgressProps => ({
      connector: "sample-login",
      connectionId: id,
      callId: "call-1",
      run: crypto.randomUUID(),
      hosts: [sampleLoginApiHost],
      credentialHosts: [sampleLoginApiHost],
      connectionHosts: {},
      routes: [
        { method: "GET", host: sampleLoginApiHost, path: "/api/orders" },
      ],
      values: {},
      credential: bearer(first),
      session: generation,
      expiresAt: Date.now() + 30_000,
      ...(companyNetwork === undefined ? {} : { companyNetwork }),
    });
    await resetCompanySystem();
    // Connected again to this system, on the public internet: a new session.
    await give(person, fields);
    const [, second = ""] = vendor.issued;
    internet.sent.length = 0;
    const moved = await exports
      .ConnectorEgress({ props: props(companyAddress) })
      .fetch(`https://${sampleLoginApiHost}/api/orders`);
    const reachedCompany = JSON.stringify(await companySent());
    // A call that began before its connection was disconnected.
    const reconnected = await tokenRow(id);
    const current = reconnected?.generation ?? 0;
    await exports.default.disconnect({ person, connectionId: id });
    const stopped = await exports
      .ConnectorEgress({
        props: {
          ...props(),
          credential: bearer(second),
          session: current,
        },
      })
      .fetch(`https://${sampleLoginApiHost}/api/orders`);

    expect({
      moved: [moved.status, moved.headers.get(egressHeader)],
      stopped: [stopped.status, stopped.headers.get(egressHeader)],
      company: [first, second].some((session) =>
        reachedCompany.includes(session)
      ),
      internet: internet.sent,
      logins: vendor.logins.length,
    }).toStrictEqual({
      moved: [403, "refused"],
      stopped: [403, "refused"],
      company: false,
      internet: [],
      logins: 2,
    });
  });

  it("SL5: sends nothing of a write its run let out once its connection was disconnected since the call began, and the run ends with no write", async () => {
    const person = someone("admin");
    const id = await give(person, {
      userName: `erp-${crypto.randomUUID()}`,
      password,
    });
    const [session = ""] = vendor.issued;
    const connected = await tokenRow(id);
    const run = crypto.randomUUID();
    const expiresAt = Date.now() + 30_000;
    await openRun(env, run, expiresAt);
    await exports.default.disconnect({ person, connectionId: id });
    internet.sent.length = 0;
    // Its run's object lets the write out; its session is refused after.
    const written = await exports
      .ConnectorEgress({
        props: {
          connector: "sample-login",
          connectionId: id,
          callId: "call-1",
          run,
          hosts: [sampleLoginApiHost],
          credentialHosts: [sampleLoginApiHost],
          connectionHosts: {},
          routes: [
            { method: "POST", host: sampleLoginApiHost, path: "/api/orders" },
          ],
          values: {},
          credential: bearer(session),
          session: connected?.generation ?? 0,
          expiresAt,
        },
      })
      .fetch(`https://${sampleLoginApiHost}/api/orders`, {
        method: "POST",
        body: "{}",
      });

    expect({
      written: [written.status, written.headers.get(egressHeader)],
      internet: internet.sent,
      ending: await endRun(env, run),
    }).toStrictEqual({
      written: [403, "refused"],
      internet: [],
      ending: "no_write",
    });
  });

  it("SL1: sends a session only where it was logged in, when the fields are given anew for elsewhere while a call waits on another's login", async () => {
    const person = someone("admin");
    vendor.password = companyLogin.secret;
    await resetCompanySystem();
    const id = await give(person, companyLogin, {
      provider: "sample-cookie",
      companyNetwork: companyAddress,
    });
    await expire(id);
    // Another call holds the lease, logging in at the company's system.
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({ refreshUntil: new Date(Date.now() + 10_000) })
      .where(eq(connectionTokens.connectionId, id));
    // While this call waits on it, an admin gives the fields anew, for
    // the system on the public internet.
    vi.spyOn(scheduler, "wait").mockImplementationOnce(async () => {
      await give(person, companyLogin, { provider: "sample-cookie" });
    });
    const listed = await outcome(
      callAs(
        agentFor(person.userId),
        {
          connectionId: id,
          action: "orders.list",
          input: {},
          idempotencyKey: crypto.randomUUID(),
        },
        {},
        // In this test's own context, where its spy on the wait runs.
        connectWith({})
      )
    );

    expect({
      listed,
      company: await companyRequests(),
      sessions: sentSessions(),
      issued: vendor.issued.length,
    }).toStrictEqual({
      listed: "ok",
      company: [["POST", "/session/login"]],
      sessions: vendor.issued,
      issued: 1,
    });
  });

  it("keeps nothing of a login made with the fields an admin gave anew meanwhile, and the call goes with the new fields' session", async () => {
    const person = someone("admin");
    const meanwhile = async (oldLogin: () => Response) => {
      vendor.password = password;
      vendor.login = undefined;
      const fields = { userName: `erp-${crypto.randomUUID()}`, password };
      const id = await give(person, fields);
      await expire(id);
      vendor.login = async () => {
        vendor.login = undefined;
        vendor.password = "a-new-password";
        await give(person, { ...fields, password: vendor.password });
        return oldLogin();
      };
      internet.sent.length = 0;
      const listed = await outcome(call(id, person, "orders.list"));
      const row = await tokenRow(id);
      return {
        listed,
        sessions: sentSessions().map((session) =>
          session === vendor.issued.at(-1) ? "new" : session
        ),
        status: await statusOf(id),
        pausedUntil: row?.pausedUntil ?? null,
      };
    };
    const kept = {
      listed: "ok",
      sessions: ["new"],
      status: "active",
      pausedUntil: null,
    };

    expect({
      session: await meanwhile(() =>
        json({ token: "old-fields-session", expires_in: 3600 })
      ),
      noSession: await meanwhile(signInPageAgain),
      refused: await meanwhile(answered(401)),
    }).toStrictEqual({ session: kept, noSession: kept, refused: kept });
  });

  it("SL1: hands a read the vendor's 401, and logs in for it no more, when the fields were given anew for elsewhere while it was out", async () => {
    const person = someone("admin");
    vendor.password = companyLogin.secret;
    await resetCompanySystem();
    const id = await give(person, companyLogin, { provider: "sample-cookie" });
    const props = await callProps(id, "sample-cookie");
    vendor.orders = async () => {
      vendor.orders = undefined;
      await give(person, companyLogin, {
        provider: "sample-cookie",
        companyNetwork: companyAddress,
      });
      return json({ message: "Session expired" }, 401);
    };
    const read = await readOrders(props, "sample-cookie");

    expect({
      read: [read.status, read.headers.get(egressHeader)],
      sessions: sentSessions(),
      company: await companyRequests(),
      logins: vendor.logins.length,
    }).toStrictEqual({
      read: [401, null],
      sessions: vendor.issued,
      company: [["POST", "/session/login"]],
      logins: 1,
    });
  });

  it("SL5: sends a call's request with the session its fields given anew logged in for, its own while the connection is paused, and none once it needs signing in again", async () => {
    const person = someone("admin");
    const fields = { userName: `erp-${crypto.randomUUID()}`, password };
    const id = await give(person, fields);
    const props = await callProps(id);
    const pause = async (until: Date | null): Promise<void> => {
      await drizzle(env.DB)
        .update(connectionTokens)
        .set({ pausedUntil: until })
        .where(eq(connectionTokens.connectionId, id));
    };
    // A vendor's 429 on another call paused the connection.
    await pause(new Date(Date.now() + 60_000));
    const paused = await readOrders(props);
    await pause(null);
    // The password changed at the vendor, which signed the session out,
    // and an admin gave the new one.
    vendor.password = "a-new-password";
    vendor.sessions.clear();
    await give(person, { ...fields, password: vendor.password });
    const replaced = await readOrders(props);
    // Changed again: the next login is refused, and the connection needs
    // a person to give it.
    vendor.password = "a-third-password";
    await expire(id);
    const refused = await outcome(call(id, person, "orders.list"));
    const stopped = await readOrders(props);

    expect({
      paused: paused.status,
      replaced: replaced.status,
      refused,
      stopped: [stopped.status, stopped.headers.get(egressHeader)],
      sessions: sentSessions(),
      issued: vendor.issued.length,
    }).toStrictEqual({
      paused: 200,
      replaced: 200,
      refused: "connect.connection_inactive",
      stopped: [403, "refused"],
      sessions: vendor.issued,
      issued: 2,
    });
  });

  it("SL7: keeps a session as long as the answer says, or its JWT, within two minutes and a day, and logs in again once it runs out", async () => {
    const person = someone("admin");
    const lasts = async (): Promise<number> => {
      const row = await tokenRow(await connect(person));
      return Math.round(
        ((row?.accessExpiresAt.getTime() ?? 0) - Date.now()) / 60_000
      );
    };
    vendor.expiresIn = 600;
    const stated = await lasts();
    vendor.expiresIn = "900";
    const written = await lasts();
    vendor.expiresIn = 5;
    const short = await lasts();
    vendor.expiresIn = 0;
    const none0 = await lasts();
    vendor.expiresIn = undefined;
    vendor.next = () => jwtUntil(Math.floor(Date.now() / 1000) + 3600);
    const hourJwt = await lasts();
    vendor.next = () =>
      jwtUntil(Math.floor(Date.now() / 1000) + 30 * 24 * 3600);
    const farJwt = await lasts();
    vendor.next = () => `plain-${crypto.randomUUID()}`;
    const none = await lasts();

    const id = await connect(person);
    await expire(id);
    await call(id, person, "orders.list");
    await call(id, person, "orders.list");
    const events = await actionsOf();

    expect({
      minutes: { stated, written, short, none0, hourJwt, farJwt, none },
      logins: vendor.logins.length,
      renewed: events
        .filter(({ action }) => action === "connection.session_renewed")
        .map(({ detail }) => detail),
    }).toStrictEqual({
      minutes: {
        stated: 10,
        written: 15,
        // Two minutes used, and the minute before expiry at which connect
        // logs in again.
        short: 3,
        none0: 3,
        hourJwt: 60,
        farJwt: 24 * 60,
        none: 24 * 60,
      },
      logins: 9,
      renewed: [{ provider: "sample-login", reason: "expired" }],
    });
  });

  it("SL8: writes neither the fields nor a session to the audit log or the logs", async () => {
    const logged: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(JSON.stringify(args));
      });
    }
    const person = someone("admin");
    const id = await connect(person);
    await age(id);
    vendor.sessions.clear();
    await call(id, person, "orders.list");
    await expire(id);
    vendor.password = "a-new-password";
    await outcome(call(id, person, "orders.list"));
    const written = JSON.stringify(await audit.events());

    expect({
      logged: logged.length > 0,
      leaked: [password, "a-new-password", ...vendor.issued].filter(
        (secret) =>
          written.includes(secret) ||
          logged.some((line) => line.includes(secret))
      ),
    }).toStrictEqual({ logged: true, leaked: [] });
  });
});
