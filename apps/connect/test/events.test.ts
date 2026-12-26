import type { EventListener } from "@grasp-os/shared/connect";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { connectorEventSchema } from "@grasp-os/shared/workflows";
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

import {
  failedLimit,
  maxDeliveryAttempts,
  outboxMax,
  pollIntervalMs,
} from "../src/events.ts";
import { accessTokenFor } from "../src/tokens.ts";
import {
  addConnection,
  auditEvents,
  classesNow,
  connectAccount,
  outcome,
  ownAccount,
  someone,
} from "./connect.ts";
import {
  createdFile,
  createdFolder,
  deletedItem,
  invoiceMail,
  itemId,
  removedMail,
} from "./fixtures/graph-events.ts";
import { financeDrive, invoices, messageId } from "./fixtures/graph.ts";
import { graphEventsFake } from "./graph-events-fake.ts";
import type { GraphEventsFake } from "./graph-events-fake.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { callTool } from "./tool-calls.ts";

// Connector events, as core's clock drives them: it sends who
// listens where, connect listens exactly there, reads what changed from
// Graph's recorded delta answers with the connection's token, and keeps
// the events in its outbox until core settles them. Where it listens is
// only ever what a listener's permission covers.

const providers = fakeProviders();
let graph: GraphEventsFake = graphEventsFake();
/** Answers the next Graph request instead of the fake, when set. */
let instead:
  | ((request: Request, url: URL) => Response | Promise<Response>)
  | undefined;
/** Drives Graph fails every request for. */
const failingDrives = new Set<string>();
/** Holds each request for where a drive stands until it resolves, when set. */
let primeGate: Promise<null> | undefined;
const internet = fakeInternet(async (request, url) => {
  if (primeGate !== undefined && url.searchParams.get("token") === "latest") {
    await primeGate;
  }
  const answer = instead;
  if (answer !== undefined) {
    instead = undefined;
    return await answer(request, url);
  }
  if (
    [...failingDrives].some((drive) =>
      decodeURIComponent(url.pathname).includes(`/drives/${drive}/`)
    )
  ) {
    return Response.json(
      { error: { code: "ServiceNotAvailable" } },
      { status: 500 }
    );
  }
  return url.hostname === "graph.microsoft.com"
    ? graph.answer(request, url)
    : new Response("Taken");
});
const audit = auditEvents();

/** Graph's rate limit, naming no wait. */
const unnamedWait = (): Response =>
  Response.json({ error: { code: "TooManyRequests" } }, { status: 429 });

/** A minute (or `ms`) passes. */
const later = (ms = pollIntervalMs): void => {
  vi.setSystemTime(Date.now() + ms);
};

/** Someone's Microsoft 365 connection: its ID, its owner and their account. */
const connected = async () => {
  const person = someone();
  const account = ownAccount(person);
  const id = connectionIdSchema.parse(
    await connectAccount(providers, person, account)
  );
  return { id, person, oid: account.subject };
};

type Connected = Awaited<ReturnType<typeof connected>>;

/** The read action of each of Microsoft 365's event types. */
const readActions: Readonly<Record<string, string>> = {
  "m365.mail.received": "users.messages.list",
  "m365.file.created": "drives.items.children.list",
};

/**
 * A trigger of `connection`'s owner listening for new mail on all of it
 * (or as `changes` say), by its type's read action.
 */
const listener = (
  { id, person }: Connected,
  changes: Partial<EventListener> = {}
): EventListener => {
  const type = changes.type ?? "m365.mail.received";
  return {
    type,
    connection: id,
    resource: null,
    owner: person.userId,
    action: readActions[type] ?? "users.messages.list",
    ...changes,
  };
};

const sync = async (listeners: EventListener[]): Promise<void> => {
  await exports.default.syncEventSources({
    listeners,
    classesOn: classesNow.classes,
  });
};

const sourcesSchema = z.array(
  z.object({
    type: z.string(),
    resource: z.string(),
    cursor: z.string().nullable(),
    failures: z.number(),
    poll_at: z.number(),
  })
);

/** Where connect listens. */
const sources = async () => {
  const { results } = await env.DB.prepare(
    "SELECT type, resource, cursor, failures, poll_at FROM event_sources ORDER BY rowid"
  ).all();
  return sourcesSchema.parse(results);
};

/** The events waiting in the outbox, oldest first. */
const outboxed = async (): Promise<Record<string, unknown>[]> => {
  const { results } = await env.DB.prepare(
    "SELECT event FROM connector_events ORDER BY rowid"
  ).all<{ event: string }>();
  return results.map(({ event }) =>
    z.record(z.string(), z.unknown()).parse(JSON.parse(event))
  );
};

/** The paths Graph was asked for. */
const graphPaths = (): string[] =>
  internet.sent
    .filter(({ host }) => host === "graph.microsoft.com")
    .map(({ path }) => decodeURIComponent(path));

const now = (): string => new Date().toISOString();

/** The audit events of listening and reading, in the order recorded. */
const listening = async () => {
  const events = await audit.events();
  return events
    .filter(({ action }) => action.startsWith("connection.events."))
    .map(({ action, actor, target, detail, provenance }) => ({
      action,
      actor: actor.type,
      target: target?.id,
      detail,
      provenance,
    }));
};

/** `count` events of `connection` in the outbox, waiting for core. */
const fillOutbox = async (connection: string, count: number) => {
  await env.DB.prepare(
    "INSERT INTO connector_events (id, key, connection_id, event, retry_at, created_at) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) SELECT 'filler-' || i, json_array('filler', i), ?, '{}', 0, 0 FROM n"
  )
    .bind(count, connection)
    .run();
};

/**
 * Events in the outbox, due now in the order given, each of `connection`
 * and put off by core already when `triggered`: their IDs.
 */
const outboxRows = async (
  rows: readonly {
    connection: string;
    triggered: boolean;
    /** When connect first read it: long ago unless given. */
    createdAt?: number;
  }[]
): Promise<string[]> => {
  const ids = rows.map(() => crypto.randomUUID());
  await env.DB.batch(
    rows.map(({ connection, triggered, createdAt = 0 }, at) =>
      env.DB.prepare(
        "INSERT INTO connector_events (id, key, connection_id, event, retry_at, created_at, triggered_at) VALUES (?, ?, ?, '{}', ?, ?, ?)"
      ).bind(
        ids[at],
        // Its key as connect writes it: its source, and its own ID.
        JSON.stringify([`source-${connection}`, ids[at]]),
        connection,
        at,
        createdAt,
        triggered ? Date.now() : null
      )
    )
  );
  return ids;
};

/** When event `id` was put off by core: null if it wasn't, undefined once it is gone. */
const triggeredAtOf = async (
  id: string
): Promise<number | null | undefined> => {
  const row = await env.DB.prepare(
    "SELECT triggered_at AS at FROM connector_events WHERE id = ?"
  )
    .bind(id)
    .first<{ at: number | null }>();
  return row === null ? undefined : row.at;
};

const heldCount = async (): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT count(*) AS held FROM connector_events"
  ).first<{ held: number }>();
  return row?.held ?? 0;
};

/**
 * The shared invoices mailbox read by `outlook`, Graph answering every
 * read with `status`, each after the last one's wait, once more than it
 * takes for the audit log to say so: the source then, how long it waits,
 * and what the audit log says of it failing.
 */
const failedReads = async (outlook: Connected, status: number) => {
  const listeners = [listener(outlook, { resource: invoices })];
  await sync(listeners);
  let failedAt = 0;
  for (let attempt = 1; attempt <= failedLimit + 1; attempt += 1) {
    instead = () => Response.json({ error: { code: "Failed" } }, { status });
    // oxlint-disable-next-line no-await-in-loop -- each read after the last one's wait
    const [due] = await sources();
    vi.setSystemTime(Math.max(Date.now(), due?.poll_at ?? 0));
    failedAt = Date.now();
    // oxlint-disable-next-line no-await-in-loop -- reads in turn
    await sync(listeners);
  }
  const [source] = await sources();
  const listed = await listening();
  return {
    source,
    wait: (source?.poll_at ?? 0) - failedAt,
    recorded: listed
      .filter(({ action }) =>
        ["connection.events.refused", "connection.events.failed"].includes(
          action
        )
      )
      .map(({ action, detail }) => ({ action, detail })),
  };
};

/** Graph failing a request. */
const failedAnswer = (): Response =>
  Response.json({ error: { code: "Failed" } }, { status: 500 });

/** An ID's hash, as an event is delivered under it. */
const hashedIdPattern = /^sha256:[0-9a-f]{64}$/u;

const eventIdsOf = (taken: { event: string }[]): string[] =>
  taken.map(
    ({ event }) => z.object({ id: z.string() }).parse(JSON.parse(event)).id
  );

const primes = () =>
  graphPaths().filter((path) => path.includes("token=latest")).length;

describe("connector events", () => {
  beforeEach(async () => {
    graph = graphEventsFake();
    instead = undefined;
    failingDrives.clear();
    primeGate = undefined;
    vi.useFakeTimers({ toFake: ["Date"] });
    await env.DB.batch([
      env.DB.prepare("DELETE FROM event_sources"),
      env.DB.prepare("DELETE FROM connector_events"),
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("listen where a listener's permission covers, and read new mail into the outbox once", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    const token = await accessTokenFor(env, outlook.id);
    const mail = invoiceMail(outlook.oid, 1, now());
    graph.receive(outlook.oid, mail);
    later();
    await sync([listener(outlook)]);
    later();
    await sync([listener(outlook)]);

    // The account's own mailbox, by its object ID, with its token, each
    // read going on from where the last one ended.
    expect({
      paths: graphPaths(),
      tokens: internet.sent.map(({ headers }) => headers.authorization),
    }).toStrictEqual({
      paths: [
        expect.stringMatching(
          new RegExp(
            `^/v1\\.0/users/${outlook.oid}/mailFolders/inbox/messages/delta\\?.*receivedDateTime ge `,
            "u"
          )
        ),
        expect.stringContaining("$deltatoken=0"),
        expect.stringContaining("$deltatoken=1"),
      ],
      tokens: [`Bearer ${token}`, `Bearer ${token}`, `Bearer ${token}`],
    });
    await expect(outboxed()).resolves.toStrictEqual([
      {
        id: mail.id,
        connection: outlook.id,
        owner: outlook.person.userId,
        action: "users.messages.list",
        type: "m365.mail.received",
        payload: {
          mailbox: outlook.oid,
          id: mail.id,
          folder: "inbox",
          subject: "Invoice INV-1",
          from: {
            name: "Northwind Billing",
            address: "billing@northwind.example.com",
          },
          receivedAt: mail.receivedDateTime,
          hasAttachments: true,
          conversationId: mail.conversationId,
          internetMessageId: mail.internetMessageId,
          webLink: mail.webLink,
        },
      },
    ]);
    await expect(listening()).resolves.toStrictEqual([
      {
        action: "connection.events.started",
        actor: "system",
        target: outlook.id,
        detail: { consumer: "workflows", type: "m365.mail.received" },
        provenance: [],
      },
      {
        action: "connection.events.read",
        actor: "system",
        target: outlook.id,
        detail: { consumer: "workflows", type: "m365.mail.received", count: 1 },
        provenance: [mail.id],
      },
    ]);
  });

  it("start listening nowhere for someone whose erasure began after the sync read where to listen", async () => {
    const outlook = await connected();
    // Their erasure began (person-erasure.ts marks it first) as the sync
    // went from reading where connect listens to listening there.
    await env.DB.prepare(
      "INSERT INTO erased_people (user_id, began_at) VALUES (?, ?)"
    )
      .bind(outlook.person.userId, Date.now())
      .run();

    await sync([listener(outlook)]);

    const started = await listening();
    expect({
      sources: await sources(),
      started: started.filter(({ target }) => target === outlook.id),
    }).toStrictEqual({ sources: [], started: [] });
  });

  it("keep nothing a read finds for someone whose erasure began while the read was out", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    const mail = invoiceMail(outlook.oid, 1, now());
    graph.receive(outlook.oid, mail);
    later();
    // Their erasure begins (person-erasure.ts marks it first) while the
    // read is out at Graph: what it brings back is theirs.
    instead = async (request, url) => {
      await env.DB.prepare(
        "INSERT INTO erased_people (user_id, began_at) VALUES (?, ?)"
      )
        .bind(outlook.person.userId, Date.now())
        .run();
      return graph.answer(request, url);
    };
    await sync([listener(outlook)]);

    await expect(outboxed()).resolves.toStrictEqual([]);
  });

  it("report only mail that arrived in the inbox after they started", async () => {
    const outlook = await connected();
    graph.receive(
      outlook.oid,
      invoiceMail(outlook.oid, 1, new Date(Date.now() - 1000).toISOString())
    );
    await sync([listener(outlook)]);
    later();
    const fresh = invoiceMail(outlook.oid, 2, now());
    // An old message moved into the inbox, one removed, then a new one.
    graph.receive(
      outlook.oid,
      invoiceMail(outlook.oid, 3, "2026-01-05T09:00:00Z")
    );
    graph.receive(outlook.oid, removedMail(outlook.oid, 4));
    graph.receive(outlook.oid, fresh);
    await sync([listener(outlook)]);
    const events = await outboxed();

    expect(events.map(({ id }) => id)).toStrictEqual([fresh.id]);
  });

  it("listen on a mailbox a permission names, and only there", async () => {
    const outlook = await connected();
    await sync([listener(outlook, { resource: invoices })]);
    const mail = invoiceMail(invoices, 1, now());
    graph.receive(invoices, mail);
    graph.receive(outlook.oid, invoiceMail(outlook.oid, 2, now()));
    later();
    await sync([listener(outlook, { resource: invoices })]);

    expect(graphPaths()).toStrictEqual([
      expect.stringMatching(
        /^\/v1\.0\/users\/invoices@example\.com\/mailFolders\/inbox\/messages\/delta\?/u
      ),
      expect.stringMatching(
        /^\/v1\.0\/users\/invoices@example\.com\/mailFolders\('inbox'\)\/messages\/delta\?/u
      ),
    ]);
    await expect(outboxed()).resolves.toMatchObject([
      {
        id: mail.id,
        resource: invoices,
        payload: { mailbox: invoices, id: mail.id },
      },
    ]);
  });

  it("listen nowhere a listener's permission doesn't cover", async () => {
    const outlook = await connected();
    const connector = connectionIdSchema.parse(await addConnection());
    const gone = await connected();
    await exports.default.disconnect({
      person: gone.person,
      connectionId: gone.id,
    });
    await sync([
      // Someone else's trigger, on a personal connection.
      listener(outlook, { owner: someone().userId }),
      // No one's, on a personal connection: a wait's listener is no one's.
      listener(outlook, { owner: null }),
      // A permission allowing another action than the type's own read.
      listener(outlook, { action: "users.sendMail" }),
      listener(outlook, {
        type: "m365.file.created",
        action: "users.messages.list",
      }),
      // Not a mailbox.
      listener(outlook, { resource: "a/b" }),
      // A drive's events, on a permission for a mailbox.
      listener(outlook, { type: "m365.file.created", resource: invoices }),
      // A mailbox that is a dot segment.
      listener(outlook, { resource: ".." }),
      // An event type nothing reports.
      listener(outlook, { type: "m365.mail.sent" }),
      // A connection no native Microsoft 365 connector carries.
      listener(outlook, { connection: connector }),
      // A disconnected connection, and one that doesn't exist.
      listener(gone),
      listener(outlook, {
        connection: connectionIdSchema.parse("connection-nowhere"),
      }),
    ]);

    await expect(sources()).resolves.toStrictEqual([]);
    expect(graphPaths()).toStrictEqual([]);
    await expect(listening()).resolves.toStrictEqual([]);
  });

  it("refuse listeners that don't say which read action their permission allows, listening nowhere", async () => {
    const outlook = await connected();
    const { action: _action, ...unsaid } = listener(outlook);

    await expect(
      outcome(
        exports.default.syncEventSources({
          listeners: [listener(outlook), unsaid],
          classesOn: [],
        })
      )
    ).resolves.toBe("connect.invalid");
    await expect(sources()).resolves.toStrictEqual([]);
  });

  it("list the events a connection reports: Microsoft 365's own for its native connection, none for any other", async () => {
    const outlook = await connected();
    const connector = await addConnection();

    expect({
      outlook: await exports.default.connectionEvents(outlook.id),
      connector: await exports.default.connectionEvents(connector),
      unknown: await exports.default.connectionEvents("connection-nowhere"),
    }).toStrictEqual({
      outlook: [
        {
          type: "m365.mail.received",
          description: "New mail arrives in a mailbox",
          action: "users.messages.list",
          resource: "optional",
        },
        {
          type: "m365.file.created",
          description: "A new file is created in a drive",
          action: "drives.items.children.list",
          resource: "optional",
        },
      ],
      connector: [],
      unknown: [],
    });
  });

  it("stop listening where no listener is left, and say so in the audit log", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    graph.receive(outlook.oid, invoiceMail(outlook.oid, 1, now()));
    later();
    await sync([]);

    await expect(sources()).resolves.toStrictEqual([]);
    // Nothing read once it stopped.
    expect(graphPaths()).toHaveLength(1);
    const events = await listening();

    expect(events.map(({ action, detail }) => [action, detail])).toStrictEqual([
      [
        "connection.events.started",
        { consumer: "workflows", type: "m365.mail.received" },
      ],
      [
        "connection.events.stopped",
        { consumer: "workflows", type: "m365.mail.received" },
      ],
    ]);
  });

  it("report files created in a drive after they started, not folders or deletions", async () => {
    const outlook = await connected();
    const own = listener(outlook, { type: "m365.file.created" });
    const finance = { ...own, resource: financeDrive };
    await sync([own, finance]);
    const file = createdFile(financeDrive, 1, now());
    graph.change(financeDrive, createdFolder(financeDrive, 2, now()));
    graph.change(financeDrive, deletedItem(financeDrive, 3));
    graph.change(
      financeDrive,
      createdFile(financeDrive, 4, "2026-01-05T09:00:00Z")
    );
    graph.change(financeDrive, file);
    later();
    await sync([own, finance]);

    // What the drives held is never read: each starts from now.
    expect(graphPaths().slice(0, 2).toSorted()).toStrictEqual([
      expect.stringMatching(
        new RegExp(
          `^/v1\\.0/drives/${financeDrive}/root/delta\\?token=latest&`,
          "u"
        )
      ),
      expect.stringMatching(
        new RegExp(
          `^/v1\\.0/users/${outlook.oid}/drive/root/delta\\?token=latest&`,
          "u"
        )
      ),
    ]);
    await expect(outboxed()).resolves.toStrictEqual([
      {
        id: itemId(1),
        connection: outlook.id,
        owner: outlook.person.userId,
        resource: financeDrive,
        action: "drives.items.children.list",
        type: "m365.file.created",
        payload: {
          drive: financeDrive,
          id: itemId(1),
          name: "Invoice INV-1.pdf",
          mimeType: "application/pdf",
          size: 48_213,
          folderId: file.parentReference.id,
          createdAt: file.createdDateTime,
          webUrl: file.webUrl,
        },
      },
    ]);
  });

  it("report none of the files a drive held as they started, even ones dated that very moment, only what came after", async () => {
    const outlook = await connected();
    const files = listener(outlook, {
      type: "m365.file.created",
      resource: financeDrive,
    });
    // Created the moment they start, so new by their date: only the
    // position the drive was polled from as they started keeps them out.
    for (let n = 1; n <= 3; n += 1) {
      graph.change(financeDrive, createdFile(financeDrive, n, now()));
    }
    await sync([files]);
    const fresh = createdFile(financeDrive, 4, now());
    graph.change(financeDrive, fresh);
    later();
    await sync([files]);
    const events = await outboxed();

    expect(events.map(({ id }) => id)).toStrictEqual([fresh.id]);
  });

  it("poll a drive again at once while it has more, and a minute later once it has caught up", async () => {
    const outlook = await connected();
    const files = listener(outlook, {
      type: "m365.file.created",
      resource: financeDrive,
    });
    await sync([files]);
    for (let n = 1; n <= 120; n += 1) {
      graph.change(financeDrive, createdFile(financeDrive, n, now()));
    }
    later();
    await sync([files]);
    const [more] = await sources();
    const first = await outboxed();
    const moreAt = Date.now();
    await sync([files]);
    const [caughtUp] = await sources();
    const all = await outboxed();

    expect({
      first: first.length,
      more: more?.poll_at,
      all: all.length,
      caughtUp: caughtUp?.poll_at,
    }).toStrictEqual({
      first: 100,
      more: moreAt,
      all: 120,
      caughtUp: moreAt + pollIntervalMs,
    });
  });

  it("read a flood of mail that built up over an unread hour a hundred at a time, the rest at once, each once", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    // An hour without a read, mail arriving all through it.
    const flood = 250;
    const expected: string[] = [];
    for (let n = 1; n <= flood; n += 1) {
      later((60 * 60_000) / flood);
      const mail = invoiceMail(outlook.oid, n, now());
      graph.receive(outlook.oid, mail);
      expected.push(mail.id);
    }
    await sync([listener(outlook)]);
    const first = await outboxed();
    // The rest is due at once, without waiting for the next minute.
    await sync([listener(outlook)]);
    await sync([listener(outlook)]);
    const caughtUp = await outboxed();
    // Nothing of it again once the source has caught up.
    later();
    await sync([listener(outlook)]);
    const all = await outboxed();

    expect({
      first: first.length,
      caughtUp: caughtUp.map(({ id }) => id),
      all: all.length,
    }).toStrictEqual({ first: 100, caughtUp: expected, all: flood });
  });

  it("read nothing while the outbox is full, and keep their place", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    await fillOutbox(outlook.id, outboxMax);
    const mail = invoiceMail(outlook.oid, 1, now());
    graph.receive(outlook.oid, mail);
    later();
    await sync([listener(outlook)]);

    expect(graphPaths()).toHaveLength(1);
    await env.DB.prepare(
      "DELETE FROM connector_events WHERE id LIKE 'filler-%'"
    ).run();
    await sync([listener(outlook)]);
    const events = await outboxed();

    expect(events.map(({ id }) => id)).toStrictEqual([mail.id]);
  });

  it("read on while the outbox holds as many events core put off, their triggers started", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    await fillOutbox(outlook.id, outboxMax);
    await env.DB.prepare(
      "UPDATE connector_events SET triggered_at = 1 WHERE id LIKE 'filler-%'"
    ).run();
    const mail = invoiceMail(outlook.oid, 1, now());
    graph.receive(outlook.oid, mail);
    later();
    await sync([listener(outlook)]);
    const events = await outboxed();

    expect(
      events.filter(({ id }) => id === mail.id).map(({ id }) => id)
    ).toStrictEqual([mail.id]);
  });

  it("read a source only while the outbox has room for all it can find, so it never overflows", async () => {
    const outlook = await connected();
    const own = listener(outlook);
    const shared = listener(outlook, { resource: invoices });
    await sync([own, shared]);
    // Room for one read of up to 150 events, not two.
    await fillOutbox(outlook.id, outboxMax - 150);
    for (let n = 1; n <= 100; n += 1) {
      graph.receive(outlook.oid, invoiceMail(outlook.oid, n, now()));
      graph.receive(invoices, invoiceMail(invoices, n, now()));
    }
    later();
    await sync([own, shared]);
    const held = await heldCount();
    const left = await sources();

    expect({
      held,
      stillDue: left.filter(({ poll_at: pollAt }) => pollAt <= Date.now())
        .length,
    }).toStrictEqual({ held: outboxMax - 50, stillDue: 1 });
  });

  it("take a drive's position as soon as it starts, so a first read that comes late misses nothing", async () => {
    const outlook = await connected();
    const files = listener(outlook, {
      type: "m365.file.created",
      resource: financeDrive,
    });
    // No room to read: the first read has to wait.
    await fillOutbox(outlook.id, outboxMax);
    await sync([files]);
    const primed = await sources();
    const file = createdFile(financeDrive, 1, now());
    graph.change(financeDrive, file);
    await env.DB.prepare(
      "DELETE FROM connector_events WHERE id LIKE 'filler-%'"
    ).run();
    later();
    await sync([files]);
    const events = await outboxed();

    expect({
      primed: primed.map(({ cursor }) => cursor?.includes("token=0")),
      events: events.map(({ id }) => id),
    }).toStrictEqual({ primed: [true], events: [file.id] });
  });

  it("read nothing of a drive until its position is taken", async () => {
    const outlook = await connected();
    const files = listener(outlook, {
      type: "m365.file.created",
      resource: financeDrive,
    });
    instead = () =>
      Response.json(
        { error: { code: "ServiceNotAvailable" } },
        { status: 500 }
      );
    await sync([files]);
    const unprimed = await sources();
    later();
    await sync([files]);
    const primed = await sources();
    later();
    await sync([files]);

    // Asked where the drive stands, and read nothing while it had no
    // position; once it had one, read on from there.
    expect({
      unprimed: unprimed.map(({ cursor }) => cursor),
      primed: primed.map(({ cursor }) => cursor?.includes("token=0")),
      asked: graphPaths().map((path) => path.includes("token=latest")),
    }).toStrictEqual({
      unprimed: [null],
      primed: [true],
      asked: [true, true, false],
    });
  });

  it("never let drives that keep failing to prime hold up another", async () => {
    const outlook = await connected();
    const failing = Array.from({ length: 25 }, (_, n) => `b!failing-${n}`);
    for (const drive of failing) {
      failingDrives.add(drive);
    }
    const listeners = [...failing, financeDrive].map((drive) =>
      listener(outlook, { type: "m365.file.created", resource: drive })
    );
    await sync(listeners);
    await sync(listeners);
    const { results } = await env.DB.prepare(
      "SELECT resource, failures FROM event_sources WHERE cursor IS NOT NULL"
    ).all<{ resource: string; failures: number }>();
    const failed = await sources();

    // The failing ones wait longer each time, as failed reads do.
    expect({
      primed: results.map(({ resource }) => resource),
      failures: [
        ...new Set(
          failed
            .filter(({ cursor }) => cursor === null)
            .map(({ failures }) => failures)
        ),
      ],
    }).toStrictEqual({ primed: [financeDrive], failures: [1] });
  });

  it("prime a drive in one sync at a time, so no other clears the position it saves", async () => {
    const outlook = await connected();
    const files = listener(outlook, {
      type: "m365.file.created",
      resource: financeDrive,
    });
    const gate = Promise.withResolvers<null>();
    primeGate = gate.promise;
    const first = sync([files]);
    await vi.waitFor(() => {
      expect(primes()).toBe(1);
    });
    // Another sync meanwhile: the source is the first one's to prime.
    await sync([files]);
    gate.resolve(null);
    await first;
    const [source] = await sources();

    expect({
      primes: primes(),
      cursor: source?.cursor?.includes("token=0"),
    }).toStrictEqual({ primes: 1, cursor: true });
  });

  it("try priming again within five minutes, and record how long a drive went without a position", async () => {
    const outlook = await connected();
    const files = listener(outlook, {
      type: "m365.file.created",
      resource: financeDrive,
    });
    const started = Date.now();
    failingDrives.add(financeDrive);
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const before = Date.now();
      // oxlint-disable-next-line no-await-in-loop -- each after the last one's wait
      await sync([files]);
      // oxlint-disable-next-line no-await-in-loop -- each after the last one's wait
      const [source] = await sources();
      waits.push((source?.poll_at ?? 0) - before);
      vi.setSystemTime(source?.poll_at ?? Date.now());
    }
    failingDrives.clear();
    await sync([files]);
    const events = await listening();

    expect({
      // A minute, doubling, but never past five.
      waits,
      primedLate: events
        .filter(({ action }) => action === "connection.events.primed_late")
        .map(({ detail }) => detail),
    }).toStrictEqual({
      waits: [60_000, 120_000, 240_000, 300_000, 300_000, 300_000],
      primedLate: [
        {
          type: "m365.file.created",
          resource: financeDrive,
          consumer: "workflows",
          failures: 6,
          delayMs: Date.now() - started,
        },
      ],
    });
  });

  it("wait as long as Graph asks when it throttles priming, however long", async () => {
    const outlook = await connected();
    instead = () =>
      Response.json(
        { error: { code: "TooManyRequests" } },
        { status: 429, headers: { "retry-after": "3600" } }
      );
    const before = Date.now();
    await sync([
      listener(outlook, { type: "m365.file.created", resource: financeDrive }),
    ]);
    const [source] = await sources();

    // An hour, as asked: the five-minute cap is only on the backoff connect
    // works out itself.
    expect((source?.poll_at ?? 0) - before).toBe(60 * 60_000);
  });

  it("record how long a drive went without a position from when it lost its cursor", async () => {
    const outlook = await connected();
    const files = listener(outlook, {
      type: "m365.file.created",
      resource: financeDrive,
    });
    await sync([files]);
    later(10 * 60_000);
    // Graph no longer has the cursor: the drive loses its position.
    instead = () =>
      Response.json({ error: { code: "SyncStateNotFound" } }, { status: 410 });
    await sync([files]);
    const lostAt = Date.now();
    later();
    await sync([files]);
    const events = await listening();

    expect(
      events
        .filter(({ action }) => action === "connection.events.primed_late")
        .map(({ detail }) => detail.delayMs)
    ).toStrictEqual([Date.now() - lostAt]);
  });

  it("never hand core an event of a connection disconnected since, and drop it", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    graph.receive(outlook.oid, invoiceMail(outlook.oid, 1, now()));
    later();
    await sync([listener(outlook)]);
    await exports.default.disconnect({
      person: outlook.person,
      connectionId: outlook.id,
    });
    const taken = await exports.default.takeConnectorEvents();
    await sync([]);
    const held = await heldCount();
    const events = await listening();

    expect({ taken, held }).toStrictEqual({ taken: [], held: 0 });
    expect(
      events.filter(({ action }) => action === "connection.events.dropped")
    ).toStrictEqual([
      {
        action: "connection.events.dropped",
        actor: "system",
        target: outlook.id,
        detail: { reason: "disconnected", count: 1 },
        provenance: [],
      },
    ]);
  });

  it("wait as long as Graph asks when it throttles, and longer after each failure", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    instead = () =>
      Response.json(
        { error: { code: "TooManyRequests" } },
        { status: 429, headers: { "retry-after": "300" } }
      );
    later();
    const throttledAt = Date.now();
    await sync([listener(outlook)]);
    const throttled = await sources();
    later(299_000);
    await sync([listener(outlook)]);
    const asked = graphPaths().length;
    instead = () =>
      Response.json({ error: { code: "ServiceUnavailable" } }, { status: 500 });
    later(1000);
    const failedAt = Date.now();
    await sync([listener(outlook)]);
    const failed = await sources();
    // A rate limit that names no wait waits longer each time, as any
    // failure does; the connection's pause (a minute) holds every other
    // caller back meanwhile.
    instead = unnamedWait;
    later(2 * 60_000);
    const thirdAt = Date.now();
    await sync([listener(outlook)]);
    const third = await sources();
    instead = unnamedWait;
    later(4 * 60_000);
    const fourthAt = Date.now();
    await sync([listener(outlook)]);
    const fourth = await sources();
    later(8 * 60_000);
    await sync([listener(outlook)]);

    expect({
      throttled,
      failed,
      third,
      fourth,
      // Not asked again before the wait was over.
      asked,
    }).toMatchObject({
      throttled: [{ failures: 1, poll_at: throttledAt + 300_000 }],
      // Two failures in a row: two minutes.
      failed: [{ failures: 2, poll_at: failedAt + 2 * 60_000 }],
      third: [{ failures: 3, poll_at: thirdAt + 4 * 60_000 }],
      fourth: [{ failures: 4, poll_at: fourthAt + 8 * 60_000 }],
      asked: 2,
    });
    await expect(sources()).resolves.toMatchObject([{ failures: 0 }]);
  });

  it("never hold a 403 that asks to wait against the connection, however often it comes: wait as long as Graph asks, and record it as failed", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    let failedAt = 0;
    for (let attempt = 1; attempt <= failedLimit; attempt += 1) {
      instead = () =>
        Response.json(
          { error: { code: "TooManyRequests" } },
          { status: 403, headers: { "retry-after": "300" } }
        );
      // Each try once the last one's wait, and the connection's pause, are over.
      later(300_000);
      failedAt = Date.now();
      // oxlint-disable-next-line no-await-in-loop -- each read after the last one's wait
      await sync([listener(outlook)]);
    }
    const events = await audit.events();
    const recorded = events
      .filter(
        ({ action, target }) =>
          target?.id === outlook.id &&
          ["connection.events.refused", "connection.events.failed"].includes(
            action
          )
      )
      .map(({ action }) => action);
    expect({ sources: await sources(), recorded }).toMatchObject({
      sources: [{ failures: failedLimit, poll_at: failedAt + 300_000 }],
      recorded: ["connection.events.failed"],
    });
  });

  it("wait out a pause of the connection without counting a failure", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    // A call on the connection is rate limited: it is paused for everyone.
    instead = () =>
      Response.json(
        { error: { code: "TooManyRequests" } },
        { status: 429, headers: { "retry-after": "600" } }
      );
    const pausedAt = Date.now();
    await outcome(
      callTool(outlook, "users.messages.list", { mailbox: invoices })
    );
    const asked = graphPaths().length;
    later();
    await sync([listener(outlook)]);
    expect({
      sources: await sources(),
      askedWhilePaused: graphPaths().length - asked,
    }).toMatchObject({
      sources: [{ failures: 0, poll_at: pausedAt + 600_000 }],
      askedWhilePaused: 0,
    });
  });

  it("pause the connection for every caller when Graph rate limits a read, so a call on it waits without reaching Graph", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    instead = () =>
      Response.json(
        { error: { code: "TooManyRequests" } },
        { status: 429, headers: { "retry-after": "300" } }
      );
    later();
    await sync([listener(outlook)]);
    const asked = graphPaths().length;
    const whilePaused = await outcome(
      callTool(outlook, "users.messages.list", { mailbox: invoices })
    );
    const askedWhilePaused = graphPaths().length - asked;
    later(300_000);
    await outcome(
      callTool(outlook, "users.messages.list", { mailbox: invoices })
    );
    expect({
      whilePaused,
      askedWhilePaused,
      askedAfterPause: graphPaths().length - asked,
    }).toStrictEqual({
      whilePaused: "connect.rate_limited",
      askedWhilePaused: 0,
      askedAfterPause: 1,
    });
  });

  it("start mail over from the last read when Graph no longer has the cursor, losing nothing", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    const lastRead = new Date().toISOString();
    later();
    const mail = invoiceMail(outlook.oid, 1, now());
    graph.receive(outlook.oid, mail);
    instead = () =>
      Response.json({ error: { code: "SyncStateNotFound" } }, { status: 410 });
    await sync([listener(outlook)]);
    const gone = await sources();
    later();
    await sync([listener(outlook)]);
    const events = await outboxed();

    expect(gone).toMatchObject([{ cursor: null, failures: 1 }]);
    expect({
      fromLastRead: graphPaths()
        .at(-1)
        ?.includes(`receivedDateTime ge ${lastRead}`),
      events: events.map(({ id }) => id),
    }).toStrictEqual({
      fromLastRead: true,
      events: [mail.id],
    });
  });

  it("report a message moved out of the inbox and back once, by its immutable ID", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    const mail = invoiceMail(outlook.oid, 1, now());
    graph.receive(outlook.oid, mail);
    later();
    await sync([listener(outlook)]);
    const [taken] = await exports.default.takeConnectorEvents();
    await exports.default.ackConnectorEvents({
      done: [taken?.id ?? ""],
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    graph.moveBack(outlook.oid, mail, `${mail.id.slice(0, -1)}Mvd=`);
    later();
    await sync([listener(outlook)]);
    const events = await outboxed();

    expect({
      prefer: internet.sent.at(-1)?.headers.prefer,
      again: events.map(({ id }) => id),
    }).toStrictEqual({
      prefer: 'odata.maxpagesize=50, IdType="ImmutableId"',
      // The same ID as before: core starts nothing for it again.
      again: [mail.id],
    });
  });

  it("read mail whose headers make a page too large to read a few at a time", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    // 256 KB of short headers, as a mail carries them ("a:b\r\n").
    const headers = Array.from({ length: (256 * 1024) / 5 }, () => ({
      name: "a",
      value: "b",
    }));
    const mails = Array.from({ length: 10 }, (_, at) => ({
      ...invoiceMail(outlook.oid, at + 1, now()),
      internetMessageHeaders: headers,
    }));
    for (const mail of mails) {
      graph.receive(outlook.oid, mail);
    }
    later();
    await sync([listener(outlook)]);
    const events = await outboxed();

    expect(events.map(({ id }) => id)).toStrictEqual(mails.map(({ id }) => id));
  });

  it("leave out a message shown again long after it arrived, only because it changed", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    const mail = invoiceMail(outlook.oid, 1, now());
    graph.receive(outlook.oid, mail);
    later();
    await sync([listener(outlook)]);
    await env.DB.prepare("DELETE FROM connector_events").run();
    later(15 * 60_000);
    await sync([listener(outlook)]);
    graph.receive(outlook.oid, { ...mail, isRead: true, flag: "flagged" });
    later();
    await sync([listener(outlook)]);

    await expect(outboxed()).resolves.toStrictEqual([]);
  });

  it("put every item of a read with short pages in the audit log", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    graph.shortenPages(30);
    for (let n = 1; n <= 120; n += 1) {
      graph.receive(outlook.oid, invoiceMail(outlook.oid, n, now()));
    }
    later();
    await sync([listener(outlook)]);
    const reads = await listening();
    const events = await outboxed();

    expect({
      named: new Set(
        reads
          .filter(({ action }) => action.startsWith("connection.events.read"))
          .flatMap(({ provenance }) => provenance)
      ).size,
      events: events.length,
    }).toStrictEqual({ named: 120, events: 120 });
    const [source] = await sources();

    expect({
      failures: source?.failures,
      cursorAtEnd: source?.cursor?.includes("$deltatoken=120"),
    }).toStrictEqual({ failures: 0, cursorAtEnd: true });
  });

  it("read a source refused access only daily after ten refusals in a row, and say so once", async () => {
    const outlook = await connected();
    const { source, wait, recorded } = await failedReads(outlook, 403);

    expect({
      failures: source?.failures,
      wait,
      recorded,
    }).toStrictEqual({
      failures: failedLimit + 1,
      wait: 24 * 60 * 60_000,
      recorded: [
        {
          action: "connection.events.refused",
          detail: {
            consumer: "workflows",
            type: "m365.mail.received",
            resource: invoices,
            status: 403,
            failures: failedLimit,
          },
        },
      ],
    });
  });

  it("go on reading a source that fails for another reason hourly, and say so once after ten failures in a row", async () => {
    const outlook = await connected();
    const { source, wait, recorded } = await failedReads(outlook, 500);

    expect({
      failures: source?.failures,
      wait,
      recorded,
    }).toStrictEqual({
      failures: failedLimit + 1,
      wait: 60 * 60_000,
      recorded: [
        {
          action: "connection.events.failed",
          detail: {
            consumer: "workflows",
            type: "m365.mail.received",
            resource: invoices,
            status: 500,
            failures: failedLimit,
          },
        },
      ],
    });
  });

  it("say nothing of a failure a read that outlived its lease didn't count, its source read on since", async () => {
    const outlook = await connected();
    const listeners = [listener(outlook, { resource: invoices })];
    await sync(listeners);
    for (let attempt = 1; attempt < failedLimit; attempt += 1) {
      instead = failedAnswer;
      // oxlint-disable-next-line no-await-in-loop -- each read after the last one's wait
      const [due] = await sources();
      vi.setSystemTime(Math.max(Date.now(), due?.poll_at ?? 0));
      // oxlint-disable-next-line no-await-in-loop -- reads in turn
      await sync(listeners);
    }
    const [due] = await sources();
    vi.setSystemTime(Math.max(Date.now(), due?.poll_at ?? 0));
    // The read that would fail for the tenth time in a row, held at Graph.
    const gate = Promise.withResolvers<null>();
    instead = async () => {
      await gate.promise;
      return failedAnswer();
    };
    const slow = sync(listeners);
    await vi.waitFor(() => {
      expect(instead).toBeUndefined();
    });
    // Its lease runs out, and another sync reads the source on.
    later(3 * 60_000);
    const mail = invoiceMail(invoices, 1, now());
    graph.receive(invoices, mail);
    await sync(listeners);
    gate.resolve(null);
    await slow;
    const [source] = await sources();
    const events = await outboxed();
    const listed = await listening();

    expect({
      failures: source?.failures,
      events: events.map(({ id }) => id),
      failing: listed.filter(({ action }) =>
        ["connection.events.refused", "connection.events.failed"].includes(
          action
        )
      ),
    }).toStrictEqual({ failures: 0, events: [mail.id], failing: [] });
  });

  it("report an item whose ID is longer than an event's may be under the ID's hash, in full in its payload, and once", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    const longId = "A".repeat(201);
    const mail = { ...invoiceMail(outlook.oid, 1, now()), id: longId };
    graph.receive(outlook.oid, mail);
    later();
    await sync([listener(outlook)]);
    // Shown again, changed: the same event, under the same ID.
    graph.receive(outlook.oid, { ...mail, isRead: true });
    later();
    await sync([listener(outlook)]);
    const events = await outboxed();
    const listed = await listening();

    expect({
      events: events.map((event) => ({
        hashed: hashedIdPattern.test(String(event.id)),
        // As core takes an event, and a run gets it as input.
        taken: connectorEventSchema.safeParse(event).success,
        payloadId: z.object({ id: z.string() }).parse(event.payload).id,
      })),
      dropped: listed.filter(
        ({ action }) => action === "connection.events.dropped"
      ),
    }).toStrictEqual({
      events: [
        {
          hashed: true,
          taken: true,
          payloadId: longId,
        },
      ],
      dropped: [],
    });
  });

  it("never send the token anywhere but Graph, whatever link it hands back", async () => {
    const outlook = await connected();
    instead = () =>
      Response.json({
        value: [],
        "@odata.deltaLink":
          "https://graph.example.com/v1.0/users/x/mailFolders('inbox')/messages/delta?$deltatoken=1",
      });
    await sync([listener(outlook)]);

    expect(
      internet.sent.filter(({ host }) => host !== "graph.microsoft.com")
    ).toStrictEqual([]);
    // Never kept: the source starts over instead.
    await expect(sources()).resolves.toMatchObject([
      { cursor: null, failures: 1 },
    ]);
  });

  it("hand core the events due, and have each that failed wait longer", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    graph.receive(outlook.oid, invoiceMail(outlook.oid, 1, now()));
    graph.receive(outlook.oid, invoiceMail(outlook.oid, 2, now()));
    later();
    await sync([listener(outlook)]);
    const taken = await exports.default.takeConnectorEvents();
    const [first = "", second = ""] = taken.map(({ id }) => id);
    await exports.default.ackConnectorEvents({
      done: [first],
      failed: [second],
      triggered: [],
      expired: [],
      rejected: [],
    });
    const takes = [await exports.default.takeConnectorEvents()];
    later();
    takes.push(await exports.default.takeConnectorEvents());
    await exports.default.ackConnectorEvents({
      done: [],
      failed: [second],
      triggered: [],
      expired: [],
      rejected: [],
    });
    // A second failure: two minutes.
    later();
    takes.push(await exports.default.takeConnectorEvents());
    later();
    takes.push(await exports.default.takeConnectorEvents());

    expect(eventIdsOf(taken)).toStrictEqual([
      messageId(outlook.oid, 1),
      messageId(outlook.oid, 2),
    ]);
    expect(takes.map((each) => each.map(({ id }) => id))).toStrictEqual([
      [],
      [second],
      [],
      [second],
    ]);
  });

  it("settle a whole take at once: remove those done, and have each that failed wait", async () => {
    // A full take, more IDs than one statement of D1's 100 bound
    // parameters names one by one.
    const ids = Array.from({ length: 100 }, () => crypto.randomUUID());
    await env.DB.batch(
      ids.map((id, at) =>
        env.DB.prepare(
          "INSERT INTO connector_events (id, key, connection_id, event, attempts, retry_at, created_at) VALUES (?, ?, 'connection', '{}', 0, 0, 0)"
        ).bind(id, JSON.stringify(["source", `settle-${at}`]))
      )
    );
    const done = ids.slice(0, 40);
    const failed = ids.slice(40);

    await exports.default.ackConnectorEvents({
      done,
      failed,
      triggered: [],
      expired: [],
      rejected: [],
    });

    const { results } = await env.DB.prepare(
      "SELECT id, attempts, retry_at > 0 AS waits FROM connector_events WHERE id IN (SELECT value FROM json_each(?))"
    )
      .bind(JSON.stringify(ids))
      .all<{ id: string; attempts: number; waits: number }>();
    expect({
      left: results.map(({ id }) => id).toSorted(),
      waiting: results.every(
        ({ attempts, waits }) => attempts === 1 && waits === 1
      ),
    }).toStrictEqual({ left: failed.toSorted(), waiting: true });
  });

  it("drop an event after its last try, and say so in the audit log", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    graph.receive(outlook.oid, invoiceMail(outlook.oid, 1, now()));
    later();
    await sync([listener(outlook)]);
    await env.DB.prepare("UPDATE connector_events SET attempts = ?")
      .bind(maxDeliveryAttempts - 1)
      .run();
    const [taken] = await exports.default.takeConnectorEvents();
    await exports.default.ackConnectorEvents({
      done: [],
      failed: [taken?.id ?? ""],
      triggered: [],
      expired: [],
      rejected: [],
    });
    later(24 * 60 * 60_000);

    await expect(exports.default.takeConnectorEvents()).resolves.toStrictEqual(
      []
    );
    const events = await listening();

    expect(events.at(-1)).toStrictEqual({
      action: "connection.events.dropped",
      actor: "system",
      target: outlook.id,
      detail: { type: "m365.mail.received", attempts: maxDeliveryAttempts },
      provenance: [],
    });
  });

  it("drop an event core will never take at once, and say so in the audit log", async () => {
    const outlook = await connected();
    await sync([listener(outlook)]);
    graph.receive(outlook.oid, invoiceMail(outlook.oid, 1, now()));
    later();
    await sync([listener(outlook)]);
    const [taken] = await exports.default.takeConnectorEvents();
    await exports.default.ackConnectorEvents({
      done: [],
      failed: [],
      rejected: [taken?.id ?? ""],
      triggered: [],
      expired: [],
    });
    const events = await listening();

    await expect(exports.default.takeConnectorEvents()).resolves.toStrictEqual(
      []
    );
    expect(events.at(-1)).toMatchObject({
      action: "connection.events.dropped",
      target: outlook.id,
      detail: { type: "m365.mail.received", reason: "invalid" },
    });
  });

  it("hand the events whose triggers haven't started first, then those core put off, each connection's oldest before any connection's second", async () => {
    const busy = await connected();
    const quiet = await connected();
    const rows = await outboxRows([
      { connection: busy.id, triggered: true },
      { connection: busy.id, triggered: true },
      { connection: busy.id, triggered: true },
      { connection: quiet.id, triggered: true },
      { connection: quiet.id, triggered: false },
      { connection: busy.id, triggered: false },
    ]);
    const [b1, b2, b3, q1, fresh1, fresh2] = rows;

    const taken = await exports.default.takeConnectorEvents();

    expect(taken.map(({ id, triggered }) => ({ id, triggered }))).toStrictEqual(
      [
        { id: fresh1, triggered: false },
        { id: fresh2, triggered: false },
        { id: b1, triggered: true },
        { id: q1, triggered: true },
        { id: b2, triggered: true },
        { id: b3, triggered: true },
      ]
    );
  });

  it("put an event off only while it waits untriggered: one done or dropped, or put off already, is left as it is", async () => {
    const outlook = await connected();
    const [waiting = "", done = "", putOff = ""] = await outboxRows([
      { connection: outlook.id, triggered: false },
      { connection: outlook.id, triggered: false },
      { connection: outlook.id, triggered: true },
    ]);
    const before = await triggeredAtOf(putOff);
    await exports.default.ackConnectorEvents({
      done: [done],
      failed: [],
      triggered: [],
      expired: [],
      rejected: [],
    });
    later();
    await exports.default.ackConnectorEvents({
      done: [],
      failed: [],
      triggered: [waiting, done, putOff],
      expired: [],
      rejected: [],
    });

    expect({
      waiting: (await triggeredAtOf(waiting)) === Date.now(),
      done: await triggeredAtOf(done),
      putOff: (await triggeredAtOf(putOff)) === before,
      held: await heldCount(),
    }).toStrictEqual({ waiting: true, done: undefined, putOff: true, held: 2 });
  });

  it("drop the events core put off past their day, saying so once a connection with how many, and keep one not put off", async () => {
    const busy = await connected();
    const quiet = await connected();
    const [b1 = "", b2 = "", q1 = "", fresh = ""] = await outboxRows([
      { connection: busy.id, triggered: true },
      { connection: busy.id, triggered: true },
      { connection: quiet.id, triggered: true },
      { connection: busy.id, triggered: false },
    ]);
    await exports.default.ackConnectorEvents({
      done: [],
      failed: [],
      triggered: [],
      expired: [b1, b2, q1, fresh],
      rejected: [],
    });
    const events = await listening();

    expect({
      held: await heldCount(),
      kept: await triggeredAtOf(fresh),
      dropped: events
        .filter(({ action }) => action === "connection.events.dropped")
        .map(({ target, detail }) => ({ target, detail }))
        .toSorted((a, b) => Number(a.detail.count) - Number(b.detail.count)),
    }).toStrictEqual({
      held: 1,
      kept: null,
      dropped: [
        { target: quiet.id, detail: { reason: "expired", count: 1 } },
        { target: busy.id, detail: { reason: "expired", count: 2 } },
      ],
    });
  });

  it("drop the events core put off past their day of a connection core takes none of, whatever its status, saying so once with how many", async () => {
    const stalled = await connected();
    const busy = await connected();
    await env.DB.prepare(
      "UPDATE connections SET status = 'needs_reauth' WHERE id = ?"
    )
      .bind(stalled.id)
      .run();
    const at = Date.now();
    const [old1 = "", old2 = "", recent = "", active = ""] = await outboxRows([
      { connection: stalled.id, triggered: true },
      { connection: stalled.id, triggered: true },
      { connection: stalled.id, triggered: true, createdAt: at },
      { connection: busy.id, triggered: true },
    ]);
    await exports.default.syncEventSources({ listeners: [], classesOn: [] });
    const events = await listening();

    expect({
      old: [await triggeredAtOf(old1), await triggeredAtOf(old2)],
      recent: (await triggeredAtOf(recent)) !== undefined,
      // An active connection's core takes, and drops as it does.
      active: (await triggeredAtOf(active)) !== undefined,
      dropped: events
        .filter(({ action }) => action === "connection.events.dropped")
        .map(({ target, detail }) => ({ target, detail })),
    }).toStrictEqual({
      old: [undefined, undefined],
      recent: true,
      active: true,
      dropped: [
        { target: stalled.id, detail: { reason: "expired", count: 2 } },
      ],
    });
  });

  it("refuse listeners and settlements that aren't valid", async () => {
    await expect(
      outcome(exports.default.ackConnectorEvents({ done: ["x"], failed: [] }))
    ).resolves.toBe("connect.invalid");
    await expect(
      outcome(
        exports.default.syncEventSources({ listeners: [{}], classesOn: [] })
      )
    ).resolves.toBe("connect.invalid");
  });
});
