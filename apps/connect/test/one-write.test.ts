// One write per call, as its last request, held at connect's egress for
// any connector code, `fetch` around the kit's `api` too (egress.ts,
// call-writes.ts). Threat model, each way it can fail and its test here:
// - a second write (a retry inside the isolate, or on purpose) goes out,
//   and the call's "nothing was done" frees its key for a third: refused,
//   the call of unknown outcome ("sends nothing after its write");
// - a read after the write answers 429 or 503 and the call says it did
//   nothing: refused, unknown (same);
// - a call that broke the rule says it succeeded: unknown all the same;
// - a call says it did nothing before its write is back (it never waited
//   for it), its key is freed, and the write lands after: unknown ("is of
//   unknown outcome when it answers before its write is back", "ends a
//   run whose write is out as unknown");
// - its object can't be reached for a moment, and the call's "nothing
//   was sent" is kept as the answer to every repeat: the request is held
//   back with a plain word, nothing sent, and the call did nothing, its
//   key free ("did nothing when its run's object can't be reached before
//   its write", "holds back, plainly, a write its run's object can't be
//   reached to count"); but once its write went out, unknown all the same
//   ("is of unknown outcome when its run's object can't be reached once
//   its write went out");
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
import { describe, expect, it, vi } from "vite-plus/test";

import { endRun, openRun } from "../src/call-writes.ts";
import type { EgressProps } from "../src/egress.ts";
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

/**
 * Cloudflare can't reach a run's object the `nth` time anything of
 * connect's asks for one in this test, as in an outage of a moment; every
 * other time it can.
 */
const unreachable = (nth: number) => {
  const namespace = env.CALL_WRITES;
  const reach = namespace.getByName.bind(namespace);
  let asked = 0;
  vi.spyOn(namespace, "getByName").mockImplementation((name) => {
    asked += 1;
    if (asked === nth) {
      throw new Error("The object can't be reached");
    }
    return reach(name);
  });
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
      const connection = await connectionTo("sample");
      const send = async () =>
        await outcome(
          call(
            connection,
            "items.send-twice",
            { mailbox, subject: "Paid", ...input },
            { resource: mailbox, idempotencyKey: "run-1:send" }
          )
        );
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

  it("is of unknown outcome when it answers before its write is back, and a repeat under its key sends nothing", async () => {
    const connection = await connectionTo("sample");
    const send = async () =>
      await outcome(
        call(
          connection,
          "items.send-unawaited",
          { mailbox, subject: "Paid" },
          { resource: mailbox, idempotencyKey: "run-1:send" }
        )
      );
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
    const connection = await connectionOf("sample-deals", "sample-deals");
    const update = async () =>
      await outcome(
        call(
          connection,
          "deals.update",
          { id: "7", title: "Won" },
          { idempotencyKey: "run-1:update" }
        )
      );
    // Opening the run is the first reach of its object, its read's count
    // the second.
    unreachable(2);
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

  it("is of unknown outcome when its run's object can't be reached once its write went out, and a repeat under its key writes nothing", async () => {
    const connection = await connectionOf("sample-deals", "sample-deals");
    const update = async () =>
      await outcome(
        call(
          connection,
          "deals.update",
          { id: "7", title: "Won" },
          { idempotencyKey: "run-1:update" }
        )
      );
    // Open, the read counted and back, the write counted: then the write's
    // answer can't be told to the object.
    unreachable(5);
    const first = await update();
    const repeat = await update();
    expect({ first, repeat, written: api.dealsWritten }).toStrictEqual({
      first: "connect.outcome_unknown",
      repeat: "connect.outcome_unknown",
      written: 1,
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

  it("ends a run whose write is still out as unknown, and one whose write was answered as known", async ({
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
      wrote,
      afterAnswer: await endRun(env, answered.run),
      written: api.written,
    }).toStrictEqual({
      whileOut: true,
      wrote: 200,
      afterAnswer: false,
      written: 2,
    });
  });

  it("holds back, plainly, a write its run's object can't be reached to count: nothing is sent, and the run ends known", async () => {
    const props = await itemsRun();
    unreachable(1);
    const held = await through(props, write);
    expect({
      status: held.status,
      kind: held.headers.get(egressHeader),
      said: await held.text(),
      sent: sent(),
      unknown: await endRun(env, props.run),
    }).toStrictEqual({
      status: 503,
      kind: egressKind.held,
      said: "Connect couldn't check this request against the call's one write just now: nothing was sent. Try again in a moment.",
      sent: [],
      unknown: false,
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
      broke: await endRun(env, props.run),
    }).toStrictEqual({
      statuses: [200, 200, 403],
      written: 1,
      broke: true,
    });
  });

  it("refuses a request of a run it doesn't know: never opened, ended, or cleared a minute past its window", async () => {
    const unopened = { ...(await itemsRun()), run: crypto.randomUUID() };
    const ended = await itemsRun();
    const endedClean = await endRun(env, ended.run);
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
      endedClean,
      alarmAt,
      statuses,
      sent: sent(),
    }).toStrictEqual({
      endedClean: false,
      alarmAt: cleared.expiresAt + 60_000,
      statuses: [403, 403, 403],
      sent: [],
    });
  });

  it("lets a run that only reads out uncounted: no object opened for it, any number of reads", async () => {
    const props = egressProps({
      routes: [{ method: "GET", host: sampleHost, path: itemsRoute }],
      values: { mailbox },
    });
    const statuses = await Promise.all(
      [1, 2].map(async () => await statusOf(props))
    );
    const kept = await runInDurableObject(
      writesOf(props.run),
      (_instance, state) => [...state.storage.kv.list()].length
    );
    expect({ statuses, kept, sent: sent() }).toStrictEqual({
      statuses: [200, 200],
      kept: 0,
      sent: [`GET ${itemsPath}`, `GET ${itemsPath}`],
    });
  });
});
