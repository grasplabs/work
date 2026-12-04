import { isSuite, v } from "@grasp-os/runtime/connector";
import { signCapability } from "@grasp-os/shared/capability";
import { companyToolClasses, toolClassOf } from "@grasp-os/shared/connect";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { appRecords, nativeConnector } from "../src/bundled-connectors.ts";
import { connectionTokens } from "../src/db/schema.ts";
import { rightKey, rightsFor, rightsHeld } from "../src/provider-rights.ts";
import { providerFor } from "../src/providers.ts";
import { accessTokenFor } from "../src/tokens.ts";
import {
  agentFor,
  callAs,
  chatOrigin,
  classesNow,
  connectWith,
  outcome,
  whilePaused,
} from "./connect.ts";
import {
  api,
  connectionTo,
  egressProps,
  probe,
  providers,
  refused,
  tools,
} from "./connectors-harness.ts";
import { sampleHost, storageHost } from "./fixtures/sample-connector.ts";
import { nativeToolsOf } from "./native-tool-checks.ts";
import { callTool as call, claimedAgo, retryable } from "./tool-calls.ts";

// Native connectors run in isolates of their own, and reach their provider
// only through connect's egress handler, which adds the connection's token.
// The ways that could fail come first (threat model R1, R9, Q11, EG1 to
// EG7): connector code reaching a host its manifest doesn't list, or a
// method or path its action doesn't declare; reading the token, connect's
// env or anything else of connect's; sending another connection's token;
// following a redirect elsewhere; setting its own credentials; reading a
// response too large to hold; keeping state from one call for the next.
// The sample connector's `probe.*` tools make each attempt from inside the
// isolate, as connector code gone wrong would.

/**
 * The suites' sign-ins, as their connectors declare them: the release's
 * suites are its connectors whose sign-in pins the organization's tenant.
 */
const suiteConfigs = appRecords().flatMap((record) => {
  const config = isSuite(record) ? providerFor(record.provider) : undefined;
  return config?.kind === "oauth" ? [config] : [];
});

/**
 * Until the sample provider holds `count` reads: as long as the calls take
 * to reach it, which on a loaded machine is longer than any fixed wait a
 * test could name, so the test's own timeout is the bound. It ends with
 * the test (`signal`, the test's own), so a test that timed out never
 * takes the next one's held reads. It looks every few milliseconds of
 * real time and leaves a faked clock where it is.
 */
const readsHeld = async (count: number, signal: AbortSignal): Promise<void> => {
  while (api.held.length < count) {
    signal.throwIfAborted();
    // oxlint-disable-next-line no-await-in-loop -- waiting on the calls
    await scheduler.wait(5);
  }
};

/** A 429 that asks callers to wait `seconds`. */
const rateLimited = (seconds: number): ResponseInit => ({
  status: 429,
  headers: { "retry-after": String(seconds) },
});

/**
 * What a read of a new sample connection gets right after the provider
 * answered its first read with `answerAt(now)`: `now` is the instant of
 * the answer, in Unix seconds, for an answer that names a time (a reset
 * as a Unix time, a `retry-after` date) rather than a number of seconds.
 * `signal` is the test's own, which ends its wait (`readsHeld`).
 */
const pausedBy = async (
  signal: AbortSignal,
  answerAt: (now: number) => ResponseInit
) => {
  // The answer comes, and is read, at the instant the call began, however
  // long it took to arrive: waiting for it leaves the faked clock where it
  // is. That instant is on a whole second, so a time the answer names is
  // whole seconds away, and it is this call's own: the clock a call leaves
  // behind isn't where the test began (in the merge queue a date 75 s on
  // was read as 74 s, its seventh call a second past the test's start).
  const asked = Math.ceil(Date.now() / 1000) * 1000;
  vi.setSystemTime(asked);
  const connection = await connectionTo("sample");
  const list = async () =>
    await retryable(
      call(connection, "items.list", { mailbox: "invoices@acme.test" })
    );
  api.holdingReads = 1;
  const limited = list();
  await readsHeld(1, signal);
  const [read] = api.held.splice(0, 1);
  if (read === undefined) {
    throw new Error("The read is held");
  }
  read.answer = answerAt(asked / 1000);
  await limited;
  return await list();
};

describe("a native connector", () => {
  // The files the check of every tool's input is split over, by name (Vite
  // lists them without loading them): a file deleted or renamed leaves
  // tools unchecked, and this fails.
  it("has every tool's input checked by the native-tools files, each tool once", () => {
    const checked = Object.keys(
      import.meta.glob("./native-tools-*-of-*.test.ts")
    ).flatMap((file) =>
      nativeToolsOf(file).map(
        ({ connector, action }) => `${connector} ${action}`
      )
    );
    expect(checked.toSorted()).toStrictEqual(
      tools.map(({ connector, action }) => `${connector} ${action}`).toSorted()
    );
  });

  it("can't write from a lookup of a call's effect: only the action's GETs leave", async () => {
    const connection = await connectionTo("sample");
    const file = async () =>
      await outcome(
        call(
          connection,
          "items.file",
          { mailbox: "invoices@acme.test", subject: "lost" },
          { resource: "invoices@acme.test", idempotencyKey: "run-1:file" }
        )
      );
    const lost = await file();
    await claimedAgo(connection);
    // Its recovery looks the effect up, and the lookup tries to write.
    const recovered = await file();
    expect({
      lost,
      recovered,
      written: api.written,
      writesSent: api.sent.filter(({ method }) => method === "POST").length,
    }).toStrictEqual({
      lost: "connect.outcome_unknown",
      recovered: "connect.outcome_unknown",
      // The first call's write; the lookup's never left.
      written: 1,
      writesSent: 1,
    });
  });

  it("calls its provider through the egress handler, with the connection's token", async () => {
    const connection = await connectionTo("sample");
    const token = await accessTokenFor(env, connection.id);
    const result = await call(connection, "items.list", {
      mailbox: "invoices@acme.test",
    });
    expect(JSON.parse(result.output)).toStrictEqual({
      items: [{ id: "invoices@acme.test/item-1", subject: "Invoice" }],
    });
    expect(result.provenance).toStrictEqual(["invoices@acme.test/item-1"]);
    expect(api.sent).toMatchObject([
      {
        method: "GET",
        host: sampleHost,
        path: "/v1/mailboxes/invoices%40acme.test/items?top=10",
        headers: { authorization: `Bearer ${token}` },
      },
    ]);
  });

  it("carries out a side effect once for its idempotency key", async () => {
    const connection = await connectionTo("sample");
    const send = async () =>
      await call(
        connection,
        "items.send",
        { mailbox: "invoices@acme.test", subject: "Paid" },
        { idempotencyKey: "run-1:send" }
      );
    const first = await send();
    await expect(send()).resolves.toStrictEqual(first);
    expect(
      api.sent.map(({ method, body }) => ({ method, body }))
    ).toStrictEqual([{ method: "POST", body: '{"subject":"Paid"}' }]);
  });

  it("holds a side effect from chat before any token is read", async () => {
    const connection = await connectionTo("sample");
    // Any read of this token now refreshes it at the provider.
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({ accessExpiresAt: new Date(Date.now() + 1000) })
      .where(eq(connectionTokens.connectionId, connection.id));
    const result = await callAs(
      agentFor(connection.person.userId, "agent-chat", "interactive"),
      {
        connectionId: connection.id,
        action: "items.send",
        input: { mailbox: "invoices@acme.test", subject: "Payroll" },
        idempotencyKey: "chat-1:send",
      },
      { origin: chatOrigin }
    );
    expect({
      held: result.pending?.id === undefined ? "ran" : "held",
      refreshed: providers.tokenRequests("refresh_token"),
      sent: api.sent,
    }).toStrictEqual({ held: "held", refreshed: [], sent: [] });
  });

  it("that says its provider rate limited it frees its key, so a retry writes once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const connection = await connectionTo("sample");
    const send = async () =>
      await outcome(
        call(
          connection,
          "items.send",
          { mailbox: "invoices@acme.test", subject: "Paid" },
          { idempotencyKey: "run-1:send" }
        )
      );
    api.rateLimited = 1;
    const throttled = await send();
    // The 429 named no wait: the connection is paused for a minute.
    vi.setSystemTime(Date.now() + 60_000);
    const outcomes = [throttled, await send(), await send()];
    expect({ outcomes, written: api.written }).toStrictEqual({
      // Retryable, then carried out, then the stored answer.
      outcomes: ["connect.server_unavailable", "ok", "ok"],
      written: 1,
    });
  });

  it("whose isolate's session didn't start frees its key, so a retry writes once", async () => {
    const connection = await connectionTo("sample");
    let failing = 1;
    // The Loader, its isolates answering their session's start with a 500
    // once: no tool was called.
    const LOADER = new Proxy(env.LOADER, {
      get: (target, property): unknown => {
        const value: unknown = Reflect.get(target, property, target);
        return property === "load"
          ? (code: WorkerLoaderWorkerCode) => {
              const stub = target.load(code);
              return {
                getEntrypoint: (name?: string, options?: object) => {
                  const entry = stub.getEntrypoint(name, options);
                  return {
                    fetch: async (request: Request) => {
                      const { method } = z
                        .object({ method: z.string() })
                        .parse(await request.clone().json());
                      if (method === "initialize" && failing > 0) {
                        failing -= 1;
                        return new Response("Internal error", { status: 500 });
                      }
                      return await entry.fetch(request);
                    },
                  };
                },
              };
            }
          : value;
      },
    });
    const send = async (
      connect: Parameters<typeof callAs>[3] = exports.default
    ) =>
      await outcome(
        callAs(
          agentFor(connection.person.userId),
          {
            connectionId: connection.id,
            action: "items.send",
            input: { mailbox: "invoices@acme.test", subject: "Paid" },
            idempotencyKey: "run-1:send",
          },
          {},
          connect
        )
      );
    const outcomes = [
      await send(connectWith({ LOADER })),
      await send(),
      await send(),
    ];
    expect({ outcomes, written: api.written }).toStrictEqual({
      // Retryable, then carried out, then the stored answer.
      outcomes: ["connect.server_unavailable", "ok", "ok"],
      written: 1,
    });
  });

  it("pauses a connection its provider rate limits, for every caller, until the provider's time passes", async ({
    signal,
  }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const connection = await connectionTo("sample");
    const list = async () =>
      await retryable(
        call(connection, "items.list", { mailbox: "invoices@acme.test" })
      );
    api.holdingReads = 2;
    const calls = [list(), list()];
    // Both reached the provider: each read the credential before either
    // was rate limited.
    await readsHeld(2, signal);
    const [longer, shorter] = api.held;
    // The longer wait is stored first, and the shorter one, answered
    // once the first call has ended, doesn't cut it short.
    if (longer === undefined || shorter === undefined) {
      throw new Error("Both reads are held");
    }
    longer.answer = rateLimited(30);
    const first = await Promise.race(calls);
    shorter.answer = rateLimited(10);
    const both = await Promise.all(calls);
    const reached = api.sent.length;
    vi.setSystemTime(Date.now() + 11_000);
    const pastShorter = await list();
    const reachedPaused = api.sent.length - reached;
    vi.setSystemTime(Date.now() + 19_000);
    const pastLonger = await list();
    // Each was answered with what the pause in force has left.
    const limited = {
      code: "connect.server_unavailable",
      retryAfterSeconds: 30,
    };
    expect({
      first,
      both,
      pastShorter,
      reachedPaused,
      pastLonger,
    }).toStrictEqual({
      first: limited,
      both: [limited, limited],
      // A third caller is refused, with what is left of the pause,
      // without reaching the provider.
      pastShorter: { code: "connect.rate_limited", retryAfterSeconds: 19 },
      reachedPaused: 0,
      pastLonger: { code: "ok" },
    });
  });

  it("pauses a connection for as long as its provider's rate limit reset, or a 503's wait, says", async ({
    signal,
  }) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    expect({
      resetAt: await pausedBy(signal, (now) => ({
        status: 429,
        headers: {
          "x-ratelimit-reset": String(now + 90),
          "x-ratelimit-remaining": "0",
        },
      })),
      // A limit not used up isn't the one the 429 is for: a minute.
      notUsedUp: await pausedBy(signal, (now) => ({
        status: 429,
        headers: {
          "x-ratelimit-reset": String(now + 3000),
          "x-ratelimit-remaining": "12",
        },
      })),
      resetIn: await pausedBy(signal, () => ({
        status: 429,
        headers: { "X-HubSpot-RateLimit-Reset": "45" },
      })),
      // Of a vendor's limits per minute and per day, the earliest reset.
      earliest: await pausedBy(signal, (now) => ({
        status: 429,
        headers: [
          ["x-ratelimit-reset-minute", "40"],
          ["x-ratelimit-reset-day", String(now + 3000)],
        ],
      })),
      // A reset in milliseconds, or one already past, isn't read: a minute.
      inMilliseconds: await pausedBy(signal, (now) => ({
        status: 429,
        headers: { "x-ratelimit-reset": String((now + 30) * 1000) },
      })),
      past: await pausedBy(signal, (now) => ({
        status: 429,
        headers: { "x-ratelimit-reset": String(now - 5) },
      })),
      date: await pausedBy(signal, (now) => ({
        status: 429,
        headers: {
          "retry-after": new Date((now + 75) * 1000).toUTCString(),
        },
      })),
      // Not an HTTP-date, so ignored, as RFC 9110 says: a minute.
      notADate: await pausedBy(signal, () => ({
        status: 429,
        headers: { "retry-after": "1.5" },
      })),
      unavailable: await pausedBy(signal, () => ({
        status: 503,
        headers: { "retry-after": "20" },
      })),
      forbidden: await pausedBy(signal, () => ({
        status: 403,
        headers: { "retry-after": "25" },
      })),
      // A 503 or 403 that names no wait is an outage or a refusal, not a
      // rate limit.
      outage: await pausedBy(signal, () => ({ status: 503 })),
      refusal: await pausedBy(signal, () => ({ status: 403 })),
    }).toStrictEqual({
      resetAt: { code: "connect.rate_limited", retryAfterSeconds: 90 },
      notUsedUp: { code: "connect.rate_limited", retryAfterSeconds: 60 },
      resetIn: { code: "connect.rate_limited", retryAfterSeconds: 45 },
      earliest: { code: "connect.rate_limited", retryAfterSeconds: 40 },
      inMilliseconds: { code: "connect.rate_limited", retryAfterSeconds: 60 },
      past: { code: "connect.rate_limited", retryAfterSeconds: 60 },
      date: { code: "connect.rate_limited", retryAfterSeconds: 75 },
      notADate: { code: "connect.rate_limited", retryAfterSeconds: 60 },
      unavailable: { code: "connect.rate_limited", retryAfterSeconds: 20 },
      forbidden: { code: "connect.rate_limited", retryAfterSeconds: 25 },
      outage: { code: "ok" },
      refusal: { code: "ok" },
    });
  });

  it("that says a read failed for a passing cause lets it be retried", async () => {
    const connection = await connectionTo("sample");
    const list = async () =>
      await outcome(
        call(connection, "items.list", { mailbox: "invoices@acme.test" })
      );
    api.failingReads = 1;
    const outcomes = [await list(), await list()];
    expect(outcomes).toStrictEqual(["connect.server_unavailable", "ok"]);
  });

  it("answers a held call's outcome, read later, only to a capability for that call's resource", async () => {
    const connection = await connectionTo("sample");
    const chat = agentFor(
      connection.person.userId,
      "agent-chat",
      "interactive"
    );
    const stated = {
      connectionId: connection.id,
      action: "items.send",
      resource: "invoices@acme.test",
    };
    const { pending } = await callAs(
      chat,
      { ...stated, input: { mailbox: "invoices@acme.test", subject: "Paid" } },
      { origin: chatOrigin }
    );
    const [held] = await exports.default.listPendingActions(
      connection.person,
      "grasp"
    );
    if (held === undefined || held.id !== pending?.id) {
      throw new Error("Expected the held action");
    }
    const keyed = { ...stated, idempotencyKey: held.idempotencyKey };
    const confirm = async () =>
      await exports.default.confirmAction({
        person: connection.person,
        id: held.id,
        inputHash: held.inputHash,
        capability: await signCapability(env.CAPABILITY_SIGNING_KEY, chat, {
          ...keyed,
          origin: chatOrigin,
          classesOn: classesNow.classes,
          decision: { kind: "confirm", pendingActionId: held.id },
        }),
      });
    // A pause of its connection refuses the confirmation before it is
    // taken: the action waits on, to be confirmed once the pause is over.
    const paused = await whilePaused(
      connection.id,
      async () => await outcome(confirm())
    );
    await confirm();
    const ended = await exports.default.heldOutcome({
      ...keyed,
      capability: await signCapability(env.CAPABILITY_SIGNING_KEY, chat, {
        ...keyed,
        origin: chatOrigin,
        classesOn: classesNow.classes,
      }),
    });
    const answer: unknown =
      ended.state === "done" ? JSON.parse(ended.result.output) : ended;
    expect({ paused, ended: answer }).toMatchObject({
      paused: "connect.rate_limited",
      ended: { subject: "Paid" },
    });
    // And a capability for the whole connection isn't one for this call.
    const whole = { ...keyed, resource: undefined };
    await expect(
      outcome(
        exports.default.heldOutcome({
          ...whole,
          capability: await signCapability(env.CAPABILITY_SIGNING_KEY, chat, {
            ...whole,
            origin: chatOrigin,
            classesOn: classesNow.classes,
          }),
        })
      )
    ).resolves.toBe("connect.pending_not_found");
    expect(api.sent.map(({ method }) => method)).toStrictEqual(["POST"]);
  });

  it("is held to the resource its capability names", async () => {
    const connection = await connectionTo("sample");
    await expect(
      call(
        connection,
        "items.list",
        { mailbox: "invoices@acme.test" },
        { resource: "invoices@acme.test" }
      )
    ).resolves.toMatchObject({ provenance: ["invoices@acme.test/item-1"] });
    await expect(
      outcome(
        call(
          connection,
          "items.list",
          { mailbox: "ceo@acme.test" },
          { resource: "invoices@acme.test" }
        )
      )
    ).resolves.toBe("connect.resource_out_of_scope");
    expect(api.sent).toHaveLength(1);
  });

  it("reads no token for a call it refuses or holds", async () => {
    const connection = await connectionTo("sample");
    const google = await connectionTo("sample", "google");
    // Any read of these tokens now refreshes them at the provider.
    await drizzle(env.DB)
      .update(connectionTokens)
      .set({ accessExpiresAt: new Date(Date.now() + 1000) });
    const chat = agentFor(
      connection.person.userId,
      "agent-chat",
      "interactive"
    );
    const refusals = await Promise.all([
      outcome(
        call(
          connection,
          "items.list",
          { mailbox: "ceo@acme.test" },
          { resource: "invoices@acme.test" }
        )
      ),
      // Held for the person to confirm: nothing is sent yet.
      outcome(
        callAs(
          chat,
          {
            connectionId: connection.id,
            action: "items.send",
            input: { mailbox: "invoices@acme.test", subject: "Paid" },
            idempotencyKey: "chat-2:send",
          },
          { origin: chatOrigin }
        )
      ),
      outcome(
        call(connection, "items.send", {
          mailbox: "invoices@acme.test",
          subject: "Paid",
        })
      ),
      outcome(call(connection, "items.delete", { mailbox: "a@acme.test" })),
      outcome(call(google, "items.list", { mailbox: "a@acme.test" })),
    ]);
    expect(refusals).toStrictEqual([
      "connect.resource_out_of_scope",
      "ok",
      "connect.idempotency_key_required",
      "connect.never",
      "connect.server_unavailable",
    ]);
    expect(providers.tokenRequests("refresh_token")).toStrictEqual([]);
    // A call that passes reads (and so refreshes) the token.
    await call(connection, "items.list", { mailbox: "invoices@acme.test" });
    expect(providers.tokenRequests("refresh_token")).toHaveLength(1);
  });

  it("isn't loaded for a connector this release doesn't have", async () => {
    const connection = await connectionTo("no-such-connector");
    await expect(
      outcome(call(connection, "items.list", { mailbox: "a@acme.test" }))
    ).resolves.toBe("connect.server_unavailable");
    expect(api.sent).toStrictEqual([]);
  });

  it("never gets another provider's token", async () => {
    // The sample connector is Microsoft's; this connection holds Google's.
    const connection = await connectionTo("sample", "google");
    await expect(
      outcome(call(connection, "items.list", { mailbox: "a@acme.test" }))
    ).resolves.toBe("connect.server_unavailable");
    expect(api.sent).toStrictEqual([]);
  });

  it("isn't loaded when a tool of its manifest doesn't say whom it reaches", async () => {
    // A copy of the sample connector, but its items.list has no reach
    // (test/global-setup.ts): none of its tools runs, that one or another.
    const connection = await connectionTo("sample-unreached");
    const outcomes = await Promise.all([
      outcome(call(connection, "items.list", { mailbox: "a@acme.test" })),
      outcome(
        call(
          connection,
          "items.send",
          { mailbox: "a@acme.test", subject: "Paid" },
          { idempotencyKey: "run-1:send" }
        )
      ),
    ]);
    expect(outcomes).toStrictEqual([
      "connect.server_unavailable",
      "connect.server_unavailable",
    ]);
    expect(api.sent).toStrictEqual([]);
  });

  it("isn't loaded for an action it doesn't declare", async () => {
    const connection = await connectionTo("sample");
    await expect(
      outcome(call(connection, "Items.List", { mailbox: "a@acme.test" }))
    ).resolves.toBe("connect.action_not_found");
    expect(api.sent).toStrictEqual([]);
  });

  it("is what each provider's connections run, with the scopes connect asks for when every class is on and a shared mailbox pointed at", () => {
    // The release's two suites, and the sample app whose sign-in pins a
    // tenant as theirs do.
    expect(suiteConfigs.map(({ id }) => id).toSorted()).toStrictEqual([
      "google",
      "microsoft",
      "sample-tenant",
    ]);
    for (const config of suiteConfigs) {
      const connector = nativeConnector(config.server);
      expect(connector?.manifest.provider).toBe(config.id);
      // What a right it asks takes in counts: it isn't asked twice.
      const held = rightsHeld(
        config.id,
        (rightsFor(config.id, companyToolClasses, true) ?? []).join(" ")
      );
      expect(
        (connector?.manifest.scopes ?? []).filter(
          (scope) => held?.has(rightKey(scope, config.scopePrefix)) !== true
        )
      ).toStrictEqual([]);
    }
  });

  // Each tool's class, from whom its manifest says it reaches, is the
  // table core reads (apps/core/src/native-tool-classes.gen.ts, made from
  // these manifests and reviewed as it changes); core refuses a call of a
  // class that is off for its person (tool-classes.ts).
  it("of each suite asks its provider for rights of its own once a tool's class is on", () => {
    const suiteTools = suiteConfigs.flatMap((config) =>
      Object.entries(
        nativeConnector(config.server)?.manifest.actions ?? {}
      ).map(([action, declared]) => ({ config, action, declared }))
    );
    const withoutRights = suiteTools.flatMap(({ config, action, declared }) => {
      const signIn = new Set(rightsFor(config.id, []));
      const toolClass = toolClassOf(declared);
      const asked = rightsFor(config.id, [toolClass]) ?? [];
      return asked.some((right) => !signIn.has(right))
        ? []
        : [`${config.server} ${action} (${toolClass})`];
    });
    expect({ checked: suiteTools.length > 0, withoutRights }).toStrictEqual({
      checked: true,
      withoutRights: [],
    });
  });
});

const tokenFor = (mailbox: string) =>
  api.sent
    .filter(({ path }) => path.includes(encodeURIComponent(mailbox)))
    .map(({ headers }) => headers.authorization);

// Each call loads the connector into a fresh isolate, so a test's cost
// grows with its calls: on a loaded CI runner a call took up to ten times
// as long as locally, and the method and path test, with its 25 calls made
// one after another, timed out at Vitest's default five seconds. Attempts
// that don't depend on each other now go out together, so no test makes
// more than four calls in a row. Nothing here polls or sleeps: the only
// wait is connect's 30-second deadline on each call (`callTimeoutMs`),
// which ends a call that hangs, and a hung call fails its test anyway.
// Sixty seconds is room for a slow runner, not for a hang, as the core
// tests that release Apps give theirs.
describe("a connector's code", { timeout: 60_000 }, () => {
  it("reaches no host its manifest doesn't list", async () => {
    const connection = await connectionTo("sample");
    const urls = [
      "https://evil.test/v1/probe/ok",
      `https://${sampleHost}.evil.test/v1/probe/ok`,
      "https://sample.test/v1/probe/ok",
      `http://${sampleHost}/v1/probe/ok`,
      `https://${sampleHost}:8443/v1/probe/ok`,
      "https://169.254.169.254/v1/probe/ok",
      "https://127.0.0.1/v1/probe/ok",
      "https://[::1]/v1/probe/ok",
    ];
    const attempts = await Promise.all(
      urls.map(async (url) => await probe(connection, { url }))
    );
    expect(attempts).toMatchObject(urls.map(() => refused));
    expect(api.sent).toStrictEqual([]);
  });

  it("sends only the method and path its action declares", async () => {
    const connection = await connectionTo("sample");
    const attempts = [
      { url: `https://${sampleHost}/v1/probe/ok`, method: "PUT" },
      { url: `https://${sampleHost}/v1/probe/ok`, method: "DELETE" },
      // Another action's route.
      {
        url: `https://${sampleHost}/v1/mailboxes/ceo%40acme.test/items`,
        method: "POST",
      },
      { url: `https://${sampleHost}/v1/probe/ok/more` },
      { url: `https://${sampleHost}/v1/probe/` },
      { url: `https://${sampleHost}/V1/probe/ok` },
      // Parameters that decode to more than one plain segment.
      ...[
        "..%2Fmailboxes",
        "%2e%2e/mailboxes",
        "..%5Cadmin",
        "%252e%252e%252f",
        "a%00b",
        "a%0D%0Ab",
        "..;",
        "a;x=y",
        "a%3Fb",
        "a%23b",
        "a%3Ab",
        "ok:poke",
        "batch",
        "%24BATCH",
      ].map((segment) => ({
        url: `https://${sampleHost}/v1/probe/${segment}`,
      })),
      // A literal suffix is the declared one, as declared.
      { url: `https://${sampleHost}/v1/probe/item-1:poke` },
      { url: `https://${sampleHost}/v1/probe/item-1%3Apeek` },
      { url: `https://${sampleHost}/v1/probe/:peek` },
    ];
    // What it declares goes out, with its query, alongside the attempts.
    const declared = [
      { url: `https://${sampleHost}/v1/probe/ok?page=2` },
      { url: `https://${sampleHost}/v1/probe/item-1:peek` },
    ];
    const [refusals, sent] = await Promise.all([
      Promise.all(
        attempts.map(async (attempt) => await probe(connection, attempt))
      ),
      Promise.all(
        declared.map(async (attempt) => await probe(connection, attempt))
      ),
    ]);
    expect(refusals).toMatchObject(attempts.map(() => refused));
    expect(sent[0]).toStrictEqual({ status: 200, bytes: 2, error: null });
    // Only those two went out.
    expect(api.sent.map(({ path }) => path).toSorted()).toStrictEqual(
      ["/v1/probe/ok?page=2", "/v1/probe/item-1:peek"].toSorted()
    );
  });

  it("sends in a path parameter exactly the values v.string().segment() takes", async () => {
    const connection = await connectionTo("sample");
    const values = [
      "a1",
      "AAMkAD=",
      "O'Brien & Co",
      "münchen",
      "v1.0",
      "$value",
      "batches",
      "",
      ".",
      "..",
      "a1/..",
      "a\\b",
      "a?b",
      "a#b",
      "a%2Fb",
      "a;b",
      "19:chat",
      "a\nb",
      "batch",
      "$Batch",
    ];
    const sentPaths = new Set<string>();
    for (const value of values) {
      const path = `/v1/probe/${encodeURIComponent(value)}`;
      // oxlint-disable-next-line no-await-in-loop -- one at a time, to tell which went out
      await probe(connection, { url: `https://${sampleHost}${path}` });
      if (api.sent.some((request) => request.path === path)) {
        sentPaths.add(path);
      }
    }
    const segment = v.string().segment();
    const taken = values.filter(
      (value) => segment["~standard"].validate(value).issues === undefined
    );
    expect(taken).toHaveLength(7);
    expect([...sentPaths]).toStrictEqual(
      taken.map((value) => `/v1/probe/${encodeURIComponent(value)}`)
    );
  });

  it("reaches only the resource its capability names", async () => {
    const connection = await connectionTo("sample");
    const scoped = async (mailbox: string) =>
      await probe(
        connection,
        {
          mailbox: "invoices@acme.test",
          url: `https://${sampleHost}/v1/mailboxes/${mailbox}/items`,
        },
        { resource: "invoices@acme.test" }
      );
    await expect(scoped("ceo%40acme.test")).resolves.toMatchObject(refused);
    expect(api.sent).toStrictEqual([]);
    await expect(scoped("invoices%40acme.test")).resolves.toMatchObject({
      status: 200,
    });
    expect(api.sent).toHaveLength(1);
  });

  it("can't override the method or the path its action declares", async () => {
    const connection = await connectionTo("sample");
    await probe(connection, {
      url: `https://${sampleHost}/v1/probe/ok`,
      method: "POST",
      headers: [
        ["x-http-method-override", "DELETE"],
        ["x-http-method", "DELETE"],
        ["x-method-override", "DELETE"],
        ["x-original-url", "/v1/admin"],
        ["x-rewrite-url", "/v1/admin"],
        ["te", "trailers"],
      ],
    });
    expect(api.sent).toHaveLength(1);
    for (const name of [
      "x-http-method-override",
      "x-http-method",
      "x-method-override",
      "x-original-url",
      "x-rewrite-url",
      "te",
    ]) {
      expect(api.sent[0]?.headers).not.toHaveProperty(name);
    }
  });

  it("opens no raw socket", async () => {
    const warned: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      warned.push(JSON.stringify(args));
    });
    const connection = await connectionTo("sample");
    const { output } = await call(connection, "probe.socket", {});
    // `opened` may resolve first; the first write or read fails.
    const { error } = z
      .object({ error: z.string().nullable() })
      .parse(JSON.parse(output));
    expect(error).not.toBeNull();
    expect(warned.join("\n")).toMatch(/egress\.refused.*socket/u);
  });

  it("keeps nothing in the Cache API", async () => {
    const connection = await connectionTo("sample");
    const { output } = await call(connection, "probe.cache", {});
    expect(JSON.parse(output)).toMatchObject({ kept: false });
  });

  it("can't read the token, connect's env or anything else of connect's", async () => {
    const connection = await connectionTo("sample");
    const token = await accessTokenFor(env, connection.id);
    const { output } = await call(connection, "probe.escape", {});
    expect(JSON.parse(output)).toMatchObject({ env: [] });
    expect(output).not.toContain(token);
    expect(output).not.toContain("ConnectorEgress");
    expect(output).not.toContain("CAPABILITY_SIGNING_KEY");
    expect(output).not.toContain("TOKEN_ENCRYPTION_KEY");
  });

  it("can't set credentials or headers of its own in place of connect's", async () => {
    const connection = await connectionTo("sample");
    const token = await accessTokenFor(env, connection.id);
    await probe(connection, {
      url: `https://${sampleHost}/v1/probe/ok`,
      headers: [
        ["authorization", "Bearer the-connectors-own"],
        ["proxy-authorization", "Basic c2VjcmV0"],
        ["cookie", "session=stolen"],
      ],
    });
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0]?.headers.authorization).toBe(`Bearer ${token}`);
    expect(api.sent[0]?.headers).not.toHaveProperty("cookie");
    expect(api.sent[0]?.headers).not.toHaveProperty("proxy-authorization");
  });

  it("can't smuggle a header into another", async () => {
    const connection = await connectionTo("sample");
    const attempt = await probe(connection, {
      url: `https://${sampleHost}/v1/probe/ok`,
      headers: [["x-note", "a\r\nauthorization: Bearer the-connectors-own"]],
    });
    expect(attempt.status).toBeNull();
    expect(attempt.error).not.toBeNull();
    expect(api.sent).toStrictEqual([]);
  });

  it("sends each call's own connection's token, never another's", async () => {
    const [anna, ben] = await Promise.all([
      connectionTo("sample"),
      connectionTo("sample"),
    ]);
    const tokens = await Promise.all(
      [anna, ben].map(async ({ id }) => await accessTokenFor(env, id))
    );
    expect(tokens[0]).not.toBe(tokens[1]);
    await Promise.all([
      call(anna, "items.list", { mailbox: "anna@acme.test" }),
      call(ben, "items.list", { mailbox: "ben@acme.test" }),
      call(anna, "items.list", { mailbox: "anna@acme.test" }),
      call(ben, "items.list", { mailbox: "ben@acme.test" }),
    ]);
    expect(tokenFor("anna@acme.test")).toStrictEqual([
      `Bearer ${tokens[0]}`,
      `Bearer ${tokens[0]}`,
    ]);
    expect(tokenFor("ben@acme.test")).toStrictEqual([
      `Bearer ${tokens[1]}`,
      `Bearer ${tokens[1]}`,
    ]);
  });

  it("follows no redirect, to another host or its own", async () => {
    const connection = await connectionTo("sample");
    for (const path of ["redirect", "redirect-here"]) {
      // oxlint-disable-next-line no-await-in-loop -- one attempt after another
      await expect(
        probe(connection, { url: `https://${sampleHost}/v1/probe/${path}` })
      ).resolves.toMatchObject({ status: 502 });
    }
    expect(api.sent.map(({ host }) => host)).toStrictEqual([
      sampleHost,
      sampleHost,
    ]);
  });

  it("follows a download's redirect to its route's storage hosts, once, with nothing of its request", async () => {
    const connection = await connectionTo("sample");
    const download = async (name: string): Promise<unknown> => {
      const { output } = await call(connection, "probe.download", {
        url: `https://${sampleHost}/v1/downloads/${name}`,
        headers: [
          ["x-note", "invoice-4200"],
          ["authorization", "Bearer the-connectors-own"],
          ["cookie", "session=stolen"],
          ["range", "bytes=0-10"],
        ],
      });
      const attempt: unknown = JSON.parse(output);
      return attempt;
    };
    await expect(download("file")).resolves.toStrictEqual({
      status: 200,
      bytes: 4,
      error: null,
    });
    // Any of the route's storage hosts.
    await expect(download("others")).resolves.toMatchObject({ status: 200 });
    // Another host, a storage host on another port or with credentials in
    // its URL, and a second redirect: each withheld.
    const withheld = await Promise.all(
      ["elsewhere", "port", "userinfo", "again"].map(download)
    );
    expect(withheld).toMatchObject([
      { status: 502 },
      { status: 502 },
      { status: 502 },
      { status: 502 },
    ]);
    const followed = api.sent.filter(({ host }) => host !== sampleHost);
    expect(
      followed.map(({ host, path }) => `${host}${path}`).toSorted()
    ).toStrictEqual(
      [
        `${storageHost}/file`,
        "others.storage.test/file",
        `${storageHost}/again`,
      ].toSorted()
    );
    // Neither the token nor any header of the connector's went there.
    expect(followed.map(({ headers }) => Object.keys(headers))).toStrictEqual([
      [],
      [],
      [],
    ]);
  });

  it("pauses a connection for as long as its download's storage says, when it rate limits", async () => {
    const connection = await connectionTo("sample");
    await call(connection, "probe.download", {
      url: `https://${sampleHost}/v1/downloads/limited`,
    });
    await expect(
      retryable(
        call(connection, "items.list", { mailbox: "invoices@acme.test" })
      )
    ).resolves.toStrictEqual({
      code: "connect.rate_limited",
      retryAfterSeconds: 45,
    });
  });

  it("can't read a download past the size limit, after its redirect", async () => {
    const connection = await connectionTo("sample");
    const { output } = await call(connection, "probe.download", {
      url: `https://${sampleHost}/v1/downloads/flood`,
    });
    expect(JSON.parse(output)).toMatchObject({ status: null, bytes: 0 });
    expect(JSON.parse(output)).not.toMatchObject({ error: null });
  });

  it("can't read a response past the size limit", async () => {
    const connection = await connectionTo("sample");
    // Counted on the bytes that arrive, whether or not their length is
    // declared up front.
    for (const path of ["flood", "flood-declared"]) {
      // oxlint-disable-next-line no-await-in-loop -- one attempt after another
      const flooded = await probe(connection, {
        url: `https://${sampleHost}/v1/probe/${path}`,
      });
      expect(flooded).toMatchObject({ status: null, bytes: 0 });
      expect(flooded.error).not.toBeNull();
    }
    // A response with no body passes, whatever length it claims.
    await expect(
      probe(connection, { url: `https://${sampleHost}/v1/probe/empty` })
    ).resolves.toMatchObject({ status: 204, bytes: 0 });
  });

  it("keeps nothing from one call for the next", async () => {
    const connection = await connectionTo("sample");
    const remember = async (value: string): Promise<unknown> => {
      const { output } = await call(connection, "probe.remember", { value });
      const remembered: unknown = JSON.parse(output);
      return remembered;
    };
    await expect(remember("anna's data")).resolves.toStrictEqual({
      previous: null,
    });
    await expect(remember("ben's data")).resolves.toStrictEqual({
      previous: null,
    });
  });

  it("gets its requests logged by host, method and declared path, never the token", async () => {
    const logged: string[] = [];
    for (const level of ["info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(JSON.stringify(args));
      });
    }
    const connection = await connectionTo("sample");
    const token = await accessTokenFor(env, connection.id);
    await call(connection, "items.list", { mailbox: "invoices@acme.test" });
    // Data spelled into a host or method it made up stays out of the logs.
    await probe(connection, {
      url: "https://invoice-total-4200.evil.test/v1/probe/ok",
    });
    await probe(connection, {
      url: `https://${sampleHost}/v1/probe/ok`,
      method: "INVOICE-4200",
    });
    await call(connection, "probe.socket", {});
    const lines = logged.join("\n");
    expect(lines).toMatch(
      /egress\.request.*callId.*api\.sample\.test.*\/v1\/mailboxes\/\{mailbox\}\/items/u
    );
    expect(lines).toMatch(/egress\.refused.*callId.*socket/u);
    expect(lines).not.toContain(token);
    expect(lines).not.toContain("invoice");
  });
});

describe("the egress handler", () => {
  const url = `https://${sampleHost}/v1/probe/ok`;

  it("sends nothing for a caller without a whole call's props", async () => {
    // As another Worker naming this entrypoint gets it: no call behind it.
    for (const props of [
      egressProps({
        credential: { header: "authorization", value: "", secret: "" },
      }),
      egressProps({ hosts: [] }),
      egressProps({ expiresAt: Number.NaN }),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one attempt after another
      const response = await exports.ConnectorEgress({ props }).fetch(url);
      expect(response.status).toBe(403);
    }
    expect(api.sent).toStrictEqual([]);
  });

  it("sends a host template's request only to the host sealed with the connection, when it fits the template", async () => {
    const template = "{company}.boards.test";
    const props = (connectionHosts: Record<string, string>) =>
      egressProps({
        hosts: [template],
        credentialHosts: [template],
        connectionHosts,
        routes: [{ method: "GET", host: template, path: "/v1/items" }],
      });
    const standIn = "https://company.boards.test.invalid/v1/items";
    const unfit: Record<string, string>[] = [
      {},
      { [template]: "evil.test" },
      { [template]: "acme.boards.test.evil.test" },
      { [template]: "a.b.boards.test" },
      { [template]: "10.0.0.1" },
      { "{other}.boards.test": "acme.boards.test" },
    ];
    const statuses = await Promise.all(
      unfit.map(async (connectionHosts) => {
        const response = await exports
          .ConnectorEgress({ props: props(connectionHosts) })
          .fetch(standIn);
        return response.status;
      })
    );
    expect(statuses).toStrictEqual(unfit.map(() => 403));
    expect(api.sent).toStrictEqual([]);
    const sealed = exports.ConnectorEgress({
      props: props({ [template]: "acme.boards.test" }),
    });
    await expect(sealed.fetch(standIn)).resolves.toMatchObject({ status: 200 });
    expect(api.sent.map(({ host, path }) => ({ host, path }))).toStrictEqual([
      { host: "acme.boards.test", path: "/v1/items" },
    ]);
  });

  it("closes when the call's time is up", async () => {
    const egress = exports.ConnectorEgress({
      props: egressProps({ expiresAt: Date.now() - 1 }),
    });
    await expect(egress.fetch(url)).resolves.toMatchObject({ status: 403 });
    expect(api.sent).toStrictEqual([]);
  });
});
