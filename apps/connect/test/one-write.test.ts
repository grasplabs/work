// One write per call, as its last request, held at connect's egress for
// any connector code, `fetch` around the kit's `api` too (network/egress.ts,
// calls/call-writes.ts). Threat model, each way it can fail and its test here:
// - a second write (a retry inside the isolate, or on purpose) goes out,
//   and the call's "nothing was done" frees its key for a third: refused,
//   the call of unknown outcome ("sends nothing after its write");
// - a read after the write answers 429 or 503 and the call says it did
//   nothing: refused, unknown (same);
// - a call that broke the rule says it succeeded: unknown all the same;
// - a call says it did nothing after a write that went out and was
//   answered (it lies, or a request after it was held back): unknown,
//   unless its vendor refused the write with a 429 or a 403, which its
//   code can't choose ("says it did nothing after a write that was
//   answered", "did nothing when its write was rate limited", "did
//   nothing when its vendor refused its write with a 403", "is of unknown
//   outcome when its vendor carried out its write and answered", "is of
//   unknown outcome when a read after its answered write is held back");
//   a vendor that acts and still answers 429 or 403 is believed;
// - a call says its provider refused it access after a write that went
//   out and was answered, which frees its key where the connection's
//   grant lacks a right: unknown all the same, and the connection isn't
//   marked ("says it was refused access after a write that was
//   answered");
// - a write let out is never sent (its window passed, or its connection
//   changed meanwhile): its run ends with no write, and the call's answer
//   stands ("did nothing when its write's window passed before it was
//   sent"; session-login.test.ts);
// - a call says it did nothing before its write is back (it never waited
//   for it), its key is freed, and the write lands after: unknown ("is of
//   unknown outcome when it answers before its write is back", "ends a
//   run whose write is still out as unknown");
// - its object can't be reached for a moment, and the call's "nothing
//   was sent" is kept as the answer to every repeat: the request is held
//   back with a plain word, nothing sent, and the call did nothing, its
//   key free ("did nothing when its run's object can't be reached before
//   its write", "holds back, plainly, a write its run's object can't be
//   reached to count"); but once its write went out, unknown all the same
//   ("is of unknown outcome when its run's object can't be told its
//   write's answer");
// - a call to the object fails, retryably, after it ran there: tried
//   once more, it takes the run it opened, lets out the request it
//   counted, never a second write, keeps the answer it was told, and
//   reads the ending it stored ("opens its run once when the object's
//   answer to opening it is lost", "lets its write out once when the
//   object's answer to counting it is lost", "keeps its write's answer
//   when telling the object fails retryably after the object kept it",
//   "reads its ending again when the object's answer to ending it is
//   lost"); and before it reached the object, tried once more, the write's
//   answer is told after all ("keeps its write's answer when telling the
//   object fails retryably before it reached the object"); an overloaded
//   object isn't asked again ("doesn't ask an overloaded object again");
// - a write goes out while a read is out, whose answer may yet say the
//   call did nothing; a read that never answers holds the write back
//   ("refuses a write while a read of its run is out");
// - "out" lasting until a body nobody reads ends would refuse a write
//   forever ("sends its write once a read's headers are back");
// - two writes arriving together both pass a check made before either
//   is counted ("lets one of two writes arriving together out");
// - a run's requests reach different isolates of connect, or its object
//   is evicted mid-call, and what one request counted is lost: the count
//   is in one object's storage ("counts across its object's eviction");
// - a run egress doesn't know (never opened, ended, cleared) goes out
//   uncounted: refused instead ("refuses a request of a run it doesn't
//   know");
// - reads pay a round trip they don't need: a run that can't write is
//   never counted ("lets a run that only reads out uncounted").
import { egressHeader, egressKind } from "@grasp-os/runtime/connector";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { endRun, openRun } from "../src/calls/call-writes.ts";
import type { Back } from "../src/calls/call-writes.ts";
import { connections, connectionTokens } from "../src/db/schema.ts";
import { callTimeoutMs } from "../src/mcp/mcp.ts";
import type { EgressProps } from "../src/network/egress.ts";
import { outcome } from "./connect.ts";
import {
  api,
  connectionOf,
  connectionTo,
  egressProps,
} from "./connectors-harness.ts";
import { sampleHost } from "./fixtures/sample-connector.ts";
import { callTool as call } from "./tool-calls.ts";

const mailbox = "invoices@acme.test";
const itemsPath = "/v1/mailboxes/invoices%40acme.test/items";
const items = `https://${sampleHost}${itemsPath}`;
const itemsRoute = "/v1/mailboxes/{mailbox}/items";

/** Each request the sample provider got: its method and path. */
const sent = () => api.sent.map(({ method, path }) => `${method} ${path}`);

/**
 * Props for one run of a call that reads and writes the mailbox's items,
 * its run opened as connect opens it.
 */
const itemsRun = async (): Promise<EgressProps> => {
  const props = egressProps({
    routes: [
      { method: "GET", host: sampleHost, path: itemsRoute },
      { method: "POST", host: sampleHost, path: itemsRoute },
    ],
    values: { mailbox },
  });
  await openRun(env, props.run, props.expiresAt);
  return props;
};

/** Sends `init` to the mailbox's items through the egress of `props`. */
const through = async (
  props: EgressProps,
  init: RequestInit = {}
): Promise<Response> =>
  await exports.ConnectorEgress({ props }).fetch(items, init);

/** The status `through` gets. */
const statusOf = async (
  props: EgressProps,
  init: RequestInit = {}
): Promise<number> => {
  const response = await through(props, init);
  return response.status;
};

const write: RequestInit = { method: "POST", body: '{"subject":"Paid"}' };

/** The object that counts run `run`'s writes (workerd has no jurisdiction). */
const writesOf = (run: string) => env.CALL_WRITES.getByName(run);

/** An error of a call to an object, marked as Cloudflare marks its own. */
const objectError = (
  marks: { retryable?: true; overloaded?: true } = {}
): Error => Object.assign(new Error("The object can't be reached"), marks);

/**
 * The call to `operation` of a run's object after the first `skip` of
 * them fails with `error`, once: before it reaches the object, or, with
 * `ran`, after it ran there, its answer lost. Says how many calls to
 * `operation` there were.
 */
const failing = (
  operation: "open" | "admit" | "back" | "end",
  error: Error,
  { skip = 0, ran = false } = {}
): { asked: number } => {
  const namespace = env.CALL_WRITES;
  const reach = namespace.getByName.bind(namespace);
  const counted = { asked: 0 };
  const failAfter = async (there: () => Promise<void>): Promise<never> => {
    if (ran) {
      await there();
    }
    throw error;
  };
  vi.spyOn(namespace, "getByName").mockImplementation(
    (name) =>
      new Proxy(reach(name), {
        get: (stub, property) => {
          const real: unknown = Reflect.get(stub, property);
          if (property !== operation) {
            return real;
          }
          counted.asked += 1;
          if (counted.asked !== skip + 1) {
            return real;
          }
          const failed = {
            open: async (expiresAt: number) =>
              await failAfter(async () => {
                await stub.open(expiresAt);
              }),
            admit: async (ticket: string, writes: boolean) =>
              await failAfter(async () => {
                await stub.admit(ticket, writes);
              }),
            back: async (ticket: string, back: Back) =>
              await failAfter(async () => {
                await stub.back(ticket, back);
              }),
            end: async () =>
              await failAfter(async () => {
                await stub.end();
              }),
          };
          return failed[operation];
        },
      })
  );
  return counted;
};

/**
 * Runs `then` each time a run's object has counted a request, before
 * egress goes on to send it.
 */
const afterAdmitting = (then: () => void) => {
  const namespace = env.CALL_WRITES;
  const reach = namespace.getByName.bind(namespace);
  return vi.spyOn(namespace, "getByName").mockImplementation(
    (name) =>
      new Proxy(reach(name), {
        get: (stub, property) => {
          const real: unknown = Reflect.get(stub, property);
          if (property !== "admit") {
            return real;
          }
          return async (ticket: string, writes: boolean) => {
            const admitted = await stub.admit(ticket, writes);
            then();
            return admitted;
          };
        },
      })
  );
};

/**
 * Waits end at once: a retry's jittered wait (calls/call-writes.ts) takes no
 * time in a test. Says how often something waited.
 */
const noWaits = () => vi.spyOn(scheduler, "wait").mockResolvedValue();

/** A call of the sample deals app's `deals.update`, which reads, then writes. */
const updateDeal = async (): Promise<() => Promise<string>> => {
  const connection = await connectionOf("sample-deals", "sample-deals");
  return async () =>
    await outcome(
      call(
        connection,
        "deals.update",
        { id: "7", title: "Won" },
        { idempotencyKey: "run-1:update" }
      )
    );
};

/** A call of the sample connector's `action`, sending to the mailbox. */
const sendWith = async (
  action: string,
  input: Record<string, string> = {}
): Promise<() => Promise<string>> => {
  const connection = await connectionTo("sample");
  return async () =>
    await outcome(
      call(
        connection,
        action,
        { mailbox, subject: "Paid", ...input },
        { resource: mailbox, idempotencyKey: "run-1:send" }
      )
    );
};

/**
 * A call of the sample connector's `items.file-said-denied`, which always
 * says its provider refused it access, on a connection whose grant lacks
 * the rights of the tool's class; and the connection's status.
 */
const deniedOnLackingGrant = async () => {
  const connection = await connectionTo("sample");
  const db = drizzle(env.DB);
  // Renewed with less than the class asks for.
  await db
    .update(connectionTokens)
    .set({ grantedScopes: "openid" })
    .where(eq(connectionTokens.connectionId, connection.id));
  return {
    send: async () =>
      await outcome(
        call(
          connection,
          "items.file-said-denied",
          { mailbox, subject: "Paid" },
          { resource: mailbox, idempotencyKey: "run-1:send" }
        )
      ),
    status: async () => {
      const row = await db
        .select({ status: connections.status })
        .from(connections)
        .where(eq(connections.id, connection.id))
        .get();
      return row?.status;
    },
  };
};

describe("a native connector's call", () => {
  it.each([
    { next: "send", claims: "nothing" },
    { next: "read", claims: "nothing" },
    { next: "send", claims: "done" },
    { next: "read", claims: "done" },
  ])(
    "sends nothing after its write: a $next after it is refused at egress, and the call, which says $claims, is of unknown outcome, never sent again under its key",
    async (input) => {
      const send = await sendWith("items.send-twice", input);
      const first = await send();
      const repeat = await send();
      expect({
        first,
        repeat,
        written: api.written,
        sent: sent(),
      }).toStrictEqual({
        first: "connect.outcome_unknown",
        repeat: "connect.outcome_unknown",
        written: 1,
        sent: [`POST ${itemsPath}`],
      });
    }
  );

  it("says it did nothing after a write that was answered: of unknown outcome all the same, and a repeat under its key writes nothing", async () => {
    const send = await sendWith("items.send-said-undone");
    const first = await send();
    const repeat = await send();
    expect({ first, repeat, written: api.written }).toStrictEqual({
      first: "connect.outcome_unknown",
      repeat: "connect.outcome_unknown",
      written: 1,
    });
  });

  it("did nothing when its write was rate limited: its key is free, and a repeat under it writes once", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const send = await sendWith("items.send");
    api.rateLimited = 1;
    const throttled = await send();
    // The 429 named no wait: the connection is paused for a minute.
    vi.setSystemTime(Date.now() + 60_000);
    const repeat = await send();
    expect({ throttled, repeat, written: api.written }).toStrictEqual({
      throttled: "connect.server_unavailable",
      repeat: "ok",
      written: 1,
    });
  });

  it("did nothing when its vendor refused its write with a 403, a rate limit named only in the body: its key is free, and a repeat under it writes once", async () => {
    const send = await sendWith("items.send-said-undone");
    api.refusingWrites = 1;
    const refused = await send();
    const writtenRefused = api.written;
    // The repeat's write is carried out, and the call still says it did
    // nothing: not believed.
    const repeat = await send();
    expect({
      refused,
      writtenRefused,
      repeat,
      written: api.written,
    }).toStrictEqual({
      refused: "connect.server_unavailable",
      writtenRefused: 0,
      repeat: "connect.outcome_unknown",
      written: 1,
    });
  });

  it.each([400, 404, 503])(
    "is of unknown outcome when its vendor carried out its write and answered %i, and it says it did nothing: a repeat under its key writes nothing",
    async (status) => {
      const send = await sendWith("items.send-said-undone");
      api.actingRefusals = [status];
      const first = await send();
      const repeat = await send();
      expect({ first, repeat, written: api.written }).toStrictEqual({
        first: "connect.outcome_unknown",
        repeat: "connect.outcome_unknown",
        written: 1,
      });
    }
  );

  it("was refused access when its vendor refused its write with a 403, on a connection whose grant lacks a right: the connection is asked to connect again, and nothing was written", async () => {
    const denied = await deniedOnLackingGrant();
    api.refusingWrites = 1;
    const first = await denied.send();
    expect({
      first,
      written: api.written,
      status: await denied.status(),
    }).toStrictEqual({
      first: "connect.connection_inactive",
      written: 0,
      status: "needs_reauth",
    });
  });

  it("says it was refused access after a write that was answered, on a connection whose grant lacks a right: of unknown outcome all the same, the connection left as it is, and a repeat under its key writes nothing", async () => {
    const denied = await deniedOnLackingGrant();
    const first = await denied.send();
    const repeat = await denied.send();
    expect({
      first,
      repeat,
      written: api.written,
      status: await denied.status(),
    }).toStrictEqual({
      first: "connect.outcome_unknown",
      repeat: "connect.outcome_unknown",
      written: 1,
      status: "active",
    });
  });

  it("did nothing when its write's window passed before it was sent: its run ends with no write, the call's answer stands, and a repeat under its key writes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const send = await sendWith("items.send-said-undone");
    // Counted, and its window closes before egress sends it.
    const late = afterAdmitting(() => {
      vi.setSystemTime(Date.now() + callTimeoutMs);
    });
    const first = await send();
    const writtenFirst = api.written;
    late.mockRestore();
    // Its write is sent and answered, and the call says it did nothing:
    // not believed.
    const repeat = await send();
    expect({
      first,
      writtenFirst,
      repeat,
      written: api.written,
    }).toStrictEqual({
      first: "connect.server_unavailable",
      writtenFirst: 0,
      repeat: "connect.outcome_unknown",
      written: 1,
    });
  });

  it("is of unknown outcome when a read after its answered write is held back and it says it did nothing", async () => {
    const send = await sendWith("items.send-twice", {
      next: "read",
      claims: "nothing",
    });
    // Its write is counted; the read after it can't be.
    failing("admit", objectError(), { skip: 1 });
    const first = await send();
    const repeat = await send();
    expect({ first, repeat, written: api.written }).toStrictEqual({
      first: "connect.outcome_unknown",
      repeat: "connect.outcome_unknown",
      written: 1,
    });
  });

  it("is of unknown outcome when it answers before its write is back, and a repeat under its key sends nothing", async () => {
    const send = await sendWith("items.send-unawaited");
    // A write that reaches the provider is held there unanswered. One its
    // isolate cut off, answering, may reach it or not: either way, when
    // the call answers, its write is out or came back with no answer.
    api.holdingWrites = 2;
    const first = await send();
    for (const each of api.held) {
      each.answer = { status: 200 };
    }
    const repeat = await send();
    expect({ first, repeat }).toStrictEqual({
      first: "connect.outcome_unknown",
      repeat: "connect.outcome_unknown",
    });
    // The repeat sent nothing: the provider has the first write at most.
    expect(api.written).toBeLessThanOrEqual(1);
  });

  it("did nothing when its run's object can't be reached before its write: the call fails as unavailable, and a repeat under its key writes", async () => {
    const update = await updateDeal();
    // Its read can't be counted.
    failing("admit", objectError());
    const first = await update();
    const writtenFirst = api.dealsWritten;
    const repeat = await update();
    expect({
      first,
      writtenFirst,
      repeat,
      written: api.dealsWritten,
    }).toStrictEqual({
      first: "connect.server_unavailable",
      writtenFirst: 0,
      repeat: "ok",
      written: 1,
    });
  });

  it("is of unknown outcome when its run's object can't be told its write's answer, and a repeat under its key writes nothing", async () => {
    const update = await updateDeal();
    // Its read is back; its write's answer can't be told.
    failing("back", objectError(), { skip: 1 });
    const first = await update();
    const repeat = await update();
    expect({ first, repeat, written: api.dealsWritten }).toStrictEqual({
      first: "connect.outcome_unknown",
      repeat: "connect.outcome_unknown",
      written: 1,
    });
  });

  it("opens its run once when the object's answer to opening it is lost: asked again, the object takes the run it opened", async () => {
    const update = await updateDeal();
    const waits = noWaits();
    // The object opened the run, and its answer was lost.
    const opens = failing("open", objectError({ retryable: true }), {
      ran: true,
    });
    const first = await update();
    expect({
      first,
      asked: opens.asked,
      waited: waits.mock.calls.length,
      written: api.dealsWritten,
    }).toStrictEqual({ first: "ok", asked: 2, waited: 1, written: 1 });
  });

  it.each([
    { lost: "before it reached the object", ran: false },
    { lost: "after the object kept it", ran: true },
  ])(
    "keeps its write's answer when telling the object fails retryably $lost: the call ends as its write was answered",
    async ({ ran }) => {
      const update = await updateDeal();
      const waits = noWaits();
      // The read's answer is told; telling the write's fails once.
      const backs = failing("back", objectError({ retryable: true }), {
        skip: 1,
        ran,
      });
      const first = await update();
      expect({
        first,
        asked: backs.asked,
        waited: waits.mock.calls.length,
        written: api.dealsWritten,
      }).toStrictEqual({ first: "ok", asked: 3, waited: 1, written: 1 });
    }
  );

  it("lets its write out once when the object's answer to counting it is lost: asked again, the object lets out the write it counted", async () => {
    const update = await updateDeal();
    const waits = noWaits();
    // The object counted the write, and its answer was lost.
    const admits = failing("admit", objectError({ retryable: true }), {
      skip: 1,
      ran: true,
    });
    const first = await update();
    expect({
      first,
      asked: admits.asked,
      waited: waits.mock.calls.length,
      written: api.dealsWritten,
    }).toStrictEqual({ first: "ok", asked: 3, waited: 1, written: 1 });
  });

  it("reads its ending again when the object's answer to ending it is lost", async () => {
    const update = await updateDeal();
    const waits = noWaits();
    // The object ended the run, and its answer was lost.
    const ends = failing("end", objectError({ retryable: true }), {
      ran: true,
    });
    const first = await update();
    expect({
      first,
      asked: ends.asked,
      waited: waits.mock.calls.length,
      written: api.dealsWritten,
    }).toStrictEqual({ first: "ok", asked: 2, waited: 1, written: 1 });
  });

  it("doesn't ask an overloaded object again: its request is held back, and the call did nothing", async () => {
    const update = await updateDeal();
    const admits = failing(
      "admit",
      objectError({ retryable: true, overloaded: true })
    );
    const first = await update();
    expect({
      first,
      asked: admits.asked,
      written: api.dealsWritten,
    }).toStrictEqual({
      first: "connect.server_unavailable",
      asked: 1,
      written: 0,
    });
  });

  it("sends its write once a read's headers are back, though it never reads the read's body", async () => {
    const connection = await connectionTo("sample");
    const { output } = await call(
      connection,
      "items.read-then-send",
      { mailbox, subject: "Paid" },
      { resource: mailbox, idempotencyKey: "run-1:send" }
    );
    const parsed: unknown = JSON.parse(output);
    expect({
      output: parsed,
      written: api.written,
      sent: sent(),
    }).toStrictEqual({
      output: { read: 200, sent: 200 },
      written: 1,
      sent: [`GET ${itemsPath}`, `POST ${itemsPath}`],
    });
  });
});

describe("the egress handler, for one run of a connector", () => {
  it("refuses a write while a read of its run is out, however long the read takes, and lets it out once the read is answered", async ({
    signal,
  }) => {
    const props = await itemsRun();
    api.holdingReads = 1;
    const reading = through(props);
    while (api.held.length === 0) {
      signal.throwIfAborted();
      // oxlint-disable-next-line no-await-in-loop -- waiting on the read
      await scheduler.wait(5);
    }
    const whileOut = await through(props, write);
    const writtenWhileOut = api.written;
    const [read] = api.held;
    if (read === undefined) {
      throw new Error("The read is held");
    }
    read.answer = { status: 200 };
    const answered = await reading;
    const afterRead = await through(props, write);
    expect({
      whileOut: [whileOut.status, whileOut.headers.get(egressHeader)],
      writtenWhileOut,
      answered: answered.status,
      afterRead: afterRead.status,
      written: api.written,
    }).toStrictEqual({
      whileOut: [503, egressKind.held],
      writtenWhileOut: 0,
      answered: 200,
      afterRead: 200,
      written: 1,
    });
  });

  it("lets one of two writes arriving together out, and refuses the other before it is sent", async () => {
    const props = await itemsRun();
    const statuses = await Promise.all([
      statusOf(props, write),
      statusOf(props, write),
    ]);
    expect({
      statuses: statuses.toSorted((a, b) => a - b),
      written: api.written,
      sent: sent(),
    }).toStrictEqual({
      statuses: [200, 403],
      written: 1,
      sent: [`POST ${itemsPath}`],
    });
  });

  it("ends a run whose write is still out as unknown, and one whose write was answered with its answer's status", async ({
    signal,
  }) => {
    const out = await itemsRun();
    api.holdingWrites = 1;
    const writing = through(out, write);
    while (api.held.length === 0) {
      signal.throwIfAborted();
      // oxlint-disable-next-line no-await-in-loop -- waiting on the write
      await scheduler.wait(5);
    }
    const whileOut = await endRun(env, out.run);
    for (const each of api.held) {
      each.answer = { status: 200 };
    }
    await writing;
    const answered = await itemsRun();
    const wrote = await statusOf(answered, write);
    expect({
      whileOut,
      // Ended already: the answer that came after doesn't change it.
      endedAgain: await endRun(env, out.run),
      wrote,
      afterAnswer: await endRun(env, answered.run),
      written: api.written,
    }).toStrictEqual({
      whileOut: "unknown",
      endedAgain: "unknown",
      wrote: 200,
      afterAnswer: { wrote: 200 },
      written: 2,
    });
  });

  it("holds back, plainly, a write its run's object can't be reached to count: nothing is sent, and the run ends with no write", async () => {
    const props = await itemsRun();
    failing("admit", objectError());
    const held = await through(props, write);
    expect({
      status: held.status,
      kind: held.headers.get(egressHeader),
      said: await held.text(),
      sent: sent(),
      ending: await endRun(env, props.run),
    }).toStrictEqual({
      status: 503,
      kind: egressKind.held,
      said: "Connect couldn't check this request against the call's one write just now: nothing was sent. Try again in a moment.",
      sent: [],
      ending: "no_write",
    });
  });

  it("counts across its object's eviction: the run stays open for its write, which still bars any request after it, and the run ends as broken", async () => {
    const props = await itemsRun();
    const evict = async () => {
      await runInDurableObject(writesOf(props.run), (_instance, state) => {
        state.abort("Evicted by the test");
      }).catch(() => {
        // Aborting fails the call that aborted: that is the eviction.
      });
    };
    const read = await through(props);
    await evict();
    const wrote = await through(props, write);
    await evict();
    const readBack = await through(props);
    expect({
      statuses: [read.status, wrote.status, readBack.status],
      written: api.written,
      ending: await endRun(env, props.run),
    }).toStrictEqual({
      statuses: [200, 200, 403],
      written: 1,
      ending: "unknown",
    });
  });

  it("refuses a request of a run it doesn't know: never opened, ended, or cleared a minute past its window", async () => {
    const unopened = { ...(await itemsRun()), run: crypto.randomUUID() };
    const ended = await itemsRun();
    const ending = await endRun(env, ended.run);
    const cleared = await itemsRun();
    const alarmAt = await runInDurableObject(
      writesOf(cleared.run),
      async (_instance, state) => await state.storage.getAlarm()
    );
    await runDurableObjectAlarm(writesOf(cleared.run));
    const statuses = await Promise.all(
      [unopened, ended, cleared].map(async (props) => await statusOf(props))
    );
    expect({
      ending,
      alarmAt,
      statuses,
      sent: sent(),
    }).toStrictEqual({
      ending: "no_write",
      alarmAt: cleared.expiresAt + 60_000,
      statuses: [403, 403, 403],
      sent: [],
    });
  });

  it("opens a run once: opening it again is refused", async () => {
    const props = await itemsRun();
    const reopened = await openRun(env, props.run, props.expiresAt + 1)
      .then(() => "opened")
      .catch(() => "refused");
    expect(reopened).toBe("refused");
  });

  it("lets a run that only reads out uncounted, any number of reads", async () => {
    const props = egressProps({
      routes: [{ method: "GET", host: sampleHost, path: itemsRoute }],
      values: { mailbox },
    });
    const statuses = await Promise.all(
      [1, 2].map(async () => await statusOf(props))
    );
    expect({ statuses, sent: sent() }).toStrictEqual({
      statuses: [200, 200],
      sent: [`GET ${itemsPath}`, `GET ${itemsPath}`],
    });
  });
});
