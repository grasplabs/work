import type { EventListener } from "@grasp-os/shared/connect";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import {
  deliveredConnectorEventSchema,
  recordsChangedSchema,
} from "@grasp-os/shared/workflows";
import { env, exports } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { pollIntervalMs } from "../src/events.ts";
import { connectWith, someone } from "./connect.ts";
import { sampleDealsHost } from "./fixtures/sample-deals/app.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// A sync's details (declared-syncs.ts `withDetails`): who may open each
// item of a page now, and the items part of it, read by the IDs the page
// lists before anything of it is staged. The sample CRM's files of a
// pipeline (fixtures/sample-deals, `pipeline.files`), read where a
// listener names them, through connect's public path as core drives it.
// The ways it can go wrong first: readers made up for, or read from, an
// item outside the page (past the egress, held to the page's IDs); a
// transient failure taken for "no readers" (it fails the page, which is
// read again from where it was, under the same event IDs); an item the
// details leave unanswered taken for one without readers; items made up
// as part of another item; and readers that change while the vendor's
// version stays, which must reach the Brain as a new version.

/** A file of the sample CRM: who may open it, and its attachments. */
interface CrmFile {
  id: string;
  version: string;
  readers: string[];
  attachments: { id: string; under?: string }[];
}

/** The CRM's files of pipeline 7, in its order. */
let files: CrmFile[] = [];

/** Whether the CRM rate limits every request for a file's permissions. */
let throttled = false;

/** The accounts the CRM has signed in so far: each key is another's. */
let accounts = 0;

const changed = "2026-12-01T09:00:00Z";

const file = (
  id: string,
  readers: string[],
  attachments: CrmFile["attachments"] = []
): CrmFile => ({ id, version: "v1", readers, attachments });

/** The CRM's answer for a file's permissions or attachments. */
const fileAnswer = (pathname: string): Response | undefined => {
  const asked =
    /^\/api\/v2\/files\/(?<id>[^/]+)\/(?<what>permissions|attachments)$/u.exec(
      pathname
    )?.groups;
  if (asked?.id === undefined) {
    return undefined;
  }
  if (asked.what === "permissions" && throttled) {
    return Response.json(
      { error: "Too many requests" },
      { status: 429, headers: { "retry-after": "120" } }
    );
  }
  if (asked.id === "locked") {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }
  // A file of another pipeline, which no page of pipeline 7 lists.
  const found =
    asked.id === "secret"
      ? file("secret", ["intruder"])
      : files.find(({ id }) => id === asked.id);
  if (found === undefined) {
    return Response.json({ error: "No such file" }, { status: 404 });
  }
  return Response.json({
    data:
      asked.what === "permissions"
        ? found.readers.map((user) => ({ user }))
        : found.attachments.map(({ id, under }) => ({
            id,
            name: `Attachment ${id}`,
            version: "v1",
            changed,
            ...(under === undefined ? {} : { under }),
          })),
  });
};

// Registered first: the internet hands sign-in's own requests on to them.
fakeProviders();
const { sent } = fakeInternet((_request, url) => {
  if (url.hostname !== sampleDealsHost) {
    return new Response("Taken");
  }
  if (url.pathname === "/api/v2/users/me") {
    return Response.json({ data: { id: `crm-${(accounts += 1)}` } });
  }
  if (url.pathname === "/api/v2/pipelines/7/files") {
    return Response.json({
      data: files.map(({ id, version }) => ({
        id,
        name: `File ${id}`,
        version,
        changed,
      })),
    });
  }
  return (
    fileAnswer(url.pathname) ??
    Response.json({ error: "No such route" }, { status: 404 })
  );
});

/** An admin's shared connection to the CRM, and a trigger on pipeline 7's files. */
const connected = async () => {
  const person = someone("admin");
  const { connectionId } = await exports.default.connectWithKey({
    person,
    provider: "sample-deals",
    scope: "shared",
    key: "a-deals-key",
  });
  const id = connectionIdSchema.parse(connectionId);
  const listener: EventListener = {
    type: "sample-deals/pipeline.files",
    connection: id,
    resource: "7",
    owner: person.userId,
    action: "pipelines.deals.list",
  };
  return { id, listener };
};

/** Core's clock telling connect who listens, once: one page of each source due. */
const sync = async (listener: EventListener): Promise<void> => {
  await exports.default.syncEventSources([listener]);
};

/** A minute (or `ms`) passes. */
const later = (ms = pollIntervalMs): void => {
  vi.setSystemTime(Date.now() + ms);
};

interface Connect {
  takeConnectorEvents: () => Promise<{ id: string; event: string }[]>;
  ackConnectorEvents: (ack: {
    done: string[];
    failed: string[];
  }) => Promise<void>;
}

/**
 * Core taking one take of the outbox, each event read as core reads it,
 * its payload as `records.changed`, and settling each as delivered.
 */
const delivered = async (connect: Connect = exports.default) => {
  const taken = await connect.takeConnectorEvents();
  if (taken.length > 0) {
    await connect.ackConnectorEvents({
      done: taken.map(({ id }) => id),
      failed: [],
    });
  }
  return taken.map(({ event }) => {
    const read = deliveredConnectorEventSchema.parse(JSON.parse(event));
    return { ...read, payload: recordsChangedSchema.parse(read.payload) };
  });
};

type Delivered = Awaited<ReturnType<typeof delivered>>;

/** Each record core was told of: its ID, version, readers and what it is part of. */
const recordsOf = (events: Delivered) =>
  events.flatMap(({ payload }) =>
    payload.records.map(({ id, version, readers, partOf }) => ({
      id,
      version,
      readers,
      partOf,
    }))
  );

/** What core's start key of each event is made of: its connection and ID. */
const startKeysOf = (events: Delivered) =>
  events.map(({ connection, id }) => [connection, id]);

/**
 * Connect stopping in each of core's acks once it removed the events
 * acked, before the index's commit: the page is read again.
 */
const stoppedBeforeCommit = () =>
  connectWith({
    SYNC_INDEX: new Proxy(env.SYNC_INDEX, {
      get: (namespace, property): unknown =>
        property === "getByName"
          ? (name: string) =>
              new Proxy(namespace.getByName(name), {
                get: (stub, method): unknown =>
                  method === "commit"
                    ? () => {
                        throw new Error("Connect stopped before the commit");
                      }
                    : Reflect.get(stub, method, stub),
              })
          : Reflect.get(namespace, property, namespace),
    }),
  });

const sourceSchema = z.object({
  failures: z.number(),
  poll_at: z.number(),
  cursor: z.string().nullable(),
});

/** The source of connection `id`, as it stands. */
const theSource = async (id: string) =>
  sourceSchema.parse(
    await env.DB.prepare(
      "SELECT failures, poll_at, cursor FROM event_sources WHERE connection_id = ?"
    )
      .bind(id)
      .first()
  );

/** The CRM's file requests that left connect, as sent. */
const fileRequests = (): string[] =>
  sent
    .filter(({ path }) => path.startsWith("/api/v2/files/"))
    .map(({ path }) => path);

const ann = { kind: "account", id: "ann" };
const bob = { kind: "account", id: "bob" };

describe("a sync's details, read for each page before it is staged", () => {
  beforeEach(async () => {
    files = [];
    throttled = false;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-02T09:00:00Z"));
    await env.DB.batch([
      env.DB.prepare("DELETE FROM event_sources"),
      env.DB.prepare("DELETE FROM connector_events"),
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("tells core of an item again when who may open it changed, though the vendor's version stayed", async () => {
    const { listener } = await connected();
    files = [file("f1", ["ann"])];
    await sync(listener);
    const first = await delivered();
    files = [file("f1", ["ann", "bob"])];
    later();
    await sync(listener);
    const again = await delivered();
    later();
    await sync(listener);
    expect({
      first: recordsOf(first),
      again: recordsOf(again),
      unchanged: recordsOf(await delivered()),
    }).toStrictEqual({
      first: [{ id: "f1", version: "v1", readers: [ann], partOf: null }],
      again: [{ id: "f1", version: "v1", readers: [ann, bob], partOf: null }],
      unchanged: [],
    });
  });

  it("fails the page whole while the vendor rate limits the details, then reads it again under the same event IDs", async () => {
    const { id, listener } = await connected();
    files = [file("f1", ["ann"], [{ id: "a1" }]), file("f2", ["bob"])];
    await sync(listener);
    const first = await delivered(stoppedBeforeCommit());
    throttled = true;
    later();
    await sync(listener);
    const waiting = await theSource(id);
    const during = await delivered();
    throttled = false;
    later(120_000);
    await sync(listener);
    const again = await delivered();
    expect({
      wait: waiting.poll_at - (Date.now() - 120_000),
      failures: waiting.failures,
      during,
      records: recordsOf(again),
      sameKeys: startKeysOf(again),
    }).toStrictEqual({
      wait: 120_000,
      failures: 1,
      during: [],
      records: [
        { id: "f1", version: "v1", readers: [ann], partOf: null },
        { id: "f1/a1", version: "v1", readers: null, partOf: "f1" },
        { id: "f2", version: "v1", readers: [bob], partOf: null },
      ],
      sameKeys: startKeysOf(first),
    });
  });

  it("gives an item the vendor refuses no readers, unknown, and keeps the others' readers", async () => {
    const { listener } = await connected();
    files = [file("f1", ["ann"]), file("locked", ["ann"]), file("f2", ["bob"])];
    await sync(listener);
    expect(recordsOf(await delivered())).toStrictEqual([
      { id: "f1", version: "v1", readers: [ann], partOf: null },
      { id: "locked", version: "v1", readers: null, partOf: null },
      { id: "f2", version: "v1", readers: [bob], partOf: null },
    ]);
  });

  it("fails the page when the details leave an item of it unanswered, never taking silence for no readers", async () => {
    const { id, listener } = await connected();
    files = [file("f1", ["ann"]), file("mute", ["ann"])];
    await sync(listener);
    const source = await theSource(id);
    expect({
      told: recordsOf(await delivered()),
      failures: source.failures,
      cursor: source.cursor,
    }).toStrictEqual({ told: [], failures: 1, cursor: null });
  });

  it("keeps only the items part of the item that names them, under its own ID", async () => {
    const { listener } = await connected();
    files = [
      file("f1", ["ann"], [{ id: "a1" }, { id: "stray", under: "f2" }]),
      file("f2", ["bob"]),
    ];
    await sync(listener);
    expect(recordsOf(await delivered())).toStrictEqual([
      { id: "f1", version: "v1", readers: [ann], partOf: null },
      { id: "f1/a1", version: "v1", readers: null, partOf: "f1" },
      { id: "f2", version: "v1", readers: [bob], partOf: null },
    ]);
  });

  it("holds the details to the items of the page, failing it where they reach for another", async () => {
    const { id, listener } = await connected();
    files = [file("f1", ["ann"]), file("peek", ["ann"])];
    await sync(listener);
    const { failures } = await theSource(id);
    expect({
      told: recordsOf(await delivered()),
      failures,
      sent: fileRequests(),
    }).toStrictEqual({
      told: [],
      failures: 1,
      sent: ["/api/v2/files/f1/permissions", "/api/v2/files/f1/attachments"],
    });
  });
});
