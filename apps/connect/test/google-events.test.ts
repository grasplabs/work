import type { EventListener } from "@grasp-os/shared/connector-events";
import { connectionIdSchema } from "@grasp-os/shared/ids";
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

import { accessTokenFor } from "../src/credentials/tokens.ts";
import { SourceError, requestBudget } from "../src/events/event-kinds.ts";
import { outboxMax } from "../src/events/event-outbox.ts";
import {
  pollIntervalMs,
  requestsPerSync,
} from "../src/events/event-polling.ts";
import { failedLimit } from "../src/events/event-sources.ts";
import {
  auditEvents,
  classesNow,
  connectAccount,
  outcome,
  ownAccount,
  someone,
} from "./connect.ts";
import {
  driveFile,
  driveFileId,
  driveFolder,
  driveShortcut,
  driveTrashed,
  gmailId,
  gmailInvoice,
  gmailSent,
} from "./fixtures/google-events.ts";
import { googleEventsFake } from "./google-events-fake.ts";
import type { GoogleEventsFake } from "./google-events-fake.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";
import { callTool } from "./tool-calls.ts";

// Google Workspace's connector events: Gmail's history of messages added
// to the inbox, and a shared drive's changes, read from their recorded
// answers with the connection's token, into connect's outbox, as the
// Microsoft 365 events are (events.test.ts covers what they share:
// listening, the outbox, floods, failures).

const providers = fakeProviders();
let google: GoogleEventsFake = googleEventsFake();
/** Whether Google fails every request for where a mailbox or drive stands. */
let positionsFail = false;
/** Google's refusal of a request, if it refuses that one. */
let refusalOf: ((url: URL) => Response | undefined) | undefined;
const internet = fakeInternet(async (request, url) => {
  const refusal = refusalOf?.(url);
  if (refusal !== undefined) {
    return refusal;
  }
  return positionsFail &&
    (url.pathname.endsWith("/profile") ||
      url.pathname.endsWith("/changes/startPageToken"))
    ? Response.json({ error: { code: 503 } }, { status: 500 })
    : await google.answer(request, url);
});
const audit = auditEvents();

/** Where Google's refusal puts its reason: the newer APIs in an ErrorInfo alone. */
const reasonOf = (reason: string) =>
  reason === "SERVICE_DISABLED"
    ? {
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason,
          },
        ],
      }
    : { errors: [{ reason }] };

/** Google's 403 for `reason`. */
const forbiddenFor =
  (reason: string, headers: Record<string, string> = {}) =>
  () =>
    Response.json(
      {
        error: { code: 403, status: "PERMISSION_DENIED", ...reasonOf(reason) },
      },
      { status: 403, headers }
    );

/** Finance's shared drive. */
const financeDrive = "0AFk3nRq9GkTnUk9PVA";

const later = (ms = pollIntervalMs): void => {
  vi.setSystemTime(Date.now() + ms);
};

/** Someone's Google Workspace connection: its ID, its owner and address. */
const connected = async () => {
  const person = someone();
  const account = ownAccount(person, "google");
  const id = connectionIdSchema.parse(
    await connectAccount(providers, person, account)
  );
  return { id, person, address: account.email };
};

type Connected = Awaited<ReturnType<typeof connected>>;

const listener = (
  { id, person }: Connected,
  changes: Partial<EventListener> = {}
): EventListener => ({
  type: "google.mail.received",
  connection: id,
  resource: null,
  owner: person.userId,
  action:
    changes.type === "google.file.created"
      ? "drive.files.list"
      : "gmail.users.messages.list",
  ...changes,
});

const sync = async (listeners: EventListener[]): Promise<void> => {
  await exports.default.syncEventSources({
    listeners,
    classesOn: classesNow.classes,
  });
};

/**
 * Syncs `listeners` `failedLimit + 1` times, each once every source is due
 * again; when the last sync started.
 */
const failRepeatedly = async (listeners: EventListener[]): Promise<number> => {
  let failedAt = 0;
  for (let attempt = 1; attempt <= failedLimit + 1; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each read after the last one's wait
    const { results: due } = await env.DB.prepare(
      "SELECT poll_at FROM event_sources"
    ).all<{ poll_at: number }>();
    vi.setSystemTime(Math.max(Date.now(), ...due.map(({ poll_at: at }) => at)));
    failedAt = Date.now();
    // oxlint-disable-next-line no-await-in-loop -- each read after the last one's wait
    await sync(listeners);
  }
  return failedAt;
};

const outboxed = async (): Promise<Record<string, unknown>[]> => {
  const { results } = await env.DB.prepare(
    "SELECT event FROM connector_events ORDER BY rowid"
  ).all<{ event: string }>();
  return results.map(({ event }) =>
    z.record(z.string(), z.unknown()).parse(JSON.parse(event))
  );
};

const sources = async () => {
  const { results } = await env.DB.prepare(
    "SELECT resource, cursor, failures FROM event_sources ORDER BY rowid"
  ).all();
  return z
    .array(
      z.object({
        resource: z.string(),
        cursor: z.string().nullable(),
        failures: z.number(),
      })
    )
    .parse(results);
};

/** Each source: its type, its cursor, its failures and when it's due. */
const stateOf = async () => {
  const { results } = await env.DB.prepare(
    "SELECT type, cursor, failures, poll_at FROM event_sources ORDER BY rowid"
  ).all<{
    type: string;
    cursor: string | null;
    failures: number;
    poll_at: number;
  }>();
  return results;
};

/** `count` events of `connection` in the outbox, waiting for core. */
const fillOutbox = async (connection: string, count: number) => {
  await env.DB.prepare(
    "INSERT INTO connector_events (id, key, connection_id, event, retry_at, created_at) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) SELECT 'filler-' || i, json_array('filler', i), ?, '{}', 0, 0 FROM n"
  )
    .bind(count, connection)
    .run();
};

const emptyOutbox = async () => {
  await env.DB.prepare(
    "DELETE FROM connector_events WHERE id LIKE 'filler-%'"
  ).run();
};

/** Invoice `n`, received now, with `headers` added to its own. */
const withHeaders = (n: number, headers: { name: string; value: string }[]) => {
  const message = gmailInvoice(n, Date.now());
  return {
    ...message,
    payload: {
      ...message.payload,
      headers: [...message.payload.headers, ...headers],
    },
  };
};

const gmailAsked = (): number =>
  internet.sent.filter(({ host }) => host === "gmail.googleapis.com").length;

describe("Google Workspace connector events", () => {
  beforeEach(async () => {
    google = googleEventsFake();
    positionsFail = false;
    refusalOf = undefined;
    vi.useFakeTimers({ toFake: ["Date"] });
    await env.DB.batch([
      env.DB.prepare("DELETE FROM event_sources"),
      env.DB.prepare("DELETE FROM connector_events"),
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("report mail that reached the inbox after they started, once", async () => {
    const gmail = await connected();
    google.receive(gmail.address, gmailInvoice(1, Date.now() - 1000));
    await sync([listener(gmail)]);
    later();
    // Mail the owner sent, one deleted since, then a new invoice.
    google.receive(gmail.address, gmailSent(2, Date.now()));
    google.receive(gmail.address, gmailInvoice(3, Date.now()));
    google.remove(gmailId(3));
    google.receive(gmail.address, gmailInvoice(4, Date.now()));
    await sync([listener(gmail)]);
    later();
    await sync([listener(gmail)]);
    const token = `Bearer ${await accessTokenFor(env, gmail.id)}`;

    // Only Gmail, with the connection's token, and the own mailbox by its
    // address, never `me`: in the paths and in each batched request.
    expect({
      hosts: [...new Set(internet.sent.map(({ host }) => host))],
      tokens: [
        ...new Set(internet.sent.map(({ headers }) => headers.authorization)),
      ],
      mailbox: internet.sent.every(
        ({ path, body }) =>
          !`${path}${body}`.includes("/users/me/") &&
          (path.startsWith("/batch/") ||
            path.includes(`/users/${encodeURIComponent(gmail.address)}/`))
      ),
    }).toStrictEqual({
      hosts: ["gmail.googleapis.com"],
      tokens: [token],
      mailbox: true,
    });
    await expect(outboxed()).resolves.toStrictEqual([
      {
        id: gmailId(4),
        connection: gmail.id,
        owner: gmail.person.userId,
        action: "gmail.users.messages.list",
        type: "google.mail.received",
        payload: {
          mailbox: gmail.address,
          id: gmailId(4),
          threadId: gmailId(4),
          folder: "inbox",
          subject: "Invoice INV-4",
          from: {
            name: "Northwind Billing",
            address: "billing@northwind.example.com",
          },
          receivedAt: new Date(Date.now() - pollIntervalMs).toISOString(),
        },
      },
    ]);
    const events = await audit.events();

    expect(
      events
        .filter(({ action }) => action.startsWith("connection.events."))
        .map(({ action, provenance }) => [action, provenance])
    ).toStrictEqual([
      ["connection.events.started", []],
      ["connection.events.read", [gmailId(4)]],
    ]);
  });

  it("carry the stamp a message's header names, and no header that isn't one", async () => {
    const gmail = await connected();
    await sync([listener(gmail)]);
    later();
    const stamp = "c3".repeat(16);
    google.receive(
      gmail.address,
      withHeaders(1, [{ name: "X-Grasp-Stamp", value: stamp }]),
      withHeaders(2, [{ name: "x-grasp-stamp", value: `${stamp}\r\nBcc: x` }]),
      withHeaders(3, [])
    );
    await sync([listener(gmail)]);
    const outboxedEvents = await outboxed();

    expect(
      outboxedEvents.map((event) => [event.id, event.stamp ?? null])
    ).toStrictEqual([
      [gmailId(1), stamp],
      [gmailId(2), null],
      [gmailId(3), null],
    ]);
  });

  it("take a hundred messages a read, going on inside a history record where it stopped", async () => {
    const gmail = await connected();
    await sync([listener(gmail)]);
    // Forty history records of three messages each.
    for (let record = 0; record < 40; record += 1) {
      google.receive(
        gmail.address,
        ...[1, 2, 3].map((n) => gmailInvoice(record * 3 + n, Date.now()))
      );
    }
    later();
    await sync([listener(gmail)]);
    const first = await outboxed();
    const [split] = await sources();
    await sync([listener(gmail)]);
    const all = await outboxed();
    const events = await audit.events();

    // The 34th record's first message is the hundredth: the read goes on
    // from the 33rd record's history ID, one Gmail issued, skipping that
    // message, so its other two come with the rest, each message once.
    expect({
      first: first.length,
      resumeAfter: split?.cursor?.split("#")[1],
      reads: events
        .filter(({ action }) => action === "connection.events.read")
        .map(({ provenance }) => provenance.length),
      all: all.length,
      once: new Set(all.map(({ id }) => id)).size,
    }).toStrictEqual({
      first: 100,
      resumeAfter: "skip=1",
      reads: [100, 20],
      all: 120,
      once: 120,
    });
  });

  it("read a record of 600 messages a hundred at a time near a full outbox, never twice, and the others in between", async () => {
    const [big, small] = await Promise.all([connected(), connected()]);
    const listeners = [listener(big), listener(small)];
    await sync(listeners);
    // Room for one read at a time, as core takes what's read.
    await fillOutbox(big.id, outboxMax - 150);
    google.receive(
      big.address,
      ...Array.from({ length: 600 }, (_, n) => gmailInvoice(n + 1, Date.now()))
    );
    google.receive(small.address, gmailInvoice(1000, Date.now()));
    later();
    const delivered: string[] = [];
    for (let run = 0; run < 8; run += 1) {
      // A moment between syncs: a source due longer is read first.
      later(1000);
      // oxlint-disable-next-line no-await-in-loop -- one sync after another
      await sync(listeners);
      // oxlint-disable-next-line no-await-in-loop -- core takes what's read
      const read = await env.DB.prepare(
        "DELETE FROM connector_events WHERE id NOT LIKE 'filler-%' RETURNING event"
      ).all<{ event: string }>();
      delivered.push(
        ...read.results.map(
          ({ event }) =>
            z.object({ id: z.string() }).parse(JSON.parse(event)).id
        )
      );
    }
    const bigBatches = internet.sent.filter(
      ({ path, body }) =>
        path.startsWith("/batch/") &&
        body.includes(`/users/${encodeURIComponent(big.address)}/`)
    );
    const left = await sources();

    // Gmail's fake issues history IDs seven apart and refuses any other:
    // each resume names one it issued, so nothing is reset or lost.
    expect({
      delivered: delivered.length,
      once: new Set(delivered).size,
      // Each of the big record's messages' metadata read once: 600 / 50.
      bigBatches: bigBatches.length,
      smallBeforeBigDone: delivered.indexOf(gmailId(1000)) < 600,
      failures: left.map(({ failures }) => failures),
    }).toStrictEqual({
      delivered: 601,
      once: 601,
      bigBatches: 12,
      smallBeforeBigDone: true,
      failures: [0, 0],
    });
  });

  it("report a message a history entry names without its labels, as it asked for the inbox's", async () => {
    const gmail = await connected();
    await sync([listener(gmail)]);
    const { labelIds: _labels, ...unlabelled } = gmailInvoice(1, Date.now());
    google.receive(gmail.address, unlabelled);
    google.receive(gmail.address, gmailSent(2, Date.now()));
    later();
    await sync([listener(gmail)]);
    const events = await outboxed();

    expect(events.map(({ id }) => id)).toStrictEqual([gmailId(1)]);
  });

  it("keep every sync within its request budget through a flood of many-message records, and move on", async () => {
    const [big, busy] = await Promise.all([connected(), connected()]);
    const listeners = [listener(big), listener(busy)];
    await sync(listeners);
    // One record of 600 messages, and sixty of five.
    google.receive(
      big.address,
      ...Array.from({ length: 600 }, (_, n) => gmailInvoice(n + 1, Date.now()))
    );
    for (let record = 0; record < 60; record += 1) {
      google.receive(
        busy.address,
        ...Array.from({ length: 5 }, (_, n) =>
          gmailInvoice(1000 + record * 5 + n, Date.now())
        )
      );
    }
    later();
    const perSync: number[] = [];
    for (let run = 0; run < 8; run += 1) {
      const before = internet.sent.length;
      // oxlint-disable-next-line no-await-in-loop -- one sync after another
      await sync(listeners);
      perSync.push(internet.sent.length - before);
    }
    const events = await outboxed();

    expect({
      withinBudget: perSync.every((requests) => requests <= requestsPerSync),
      events: events.length,
    }).toStrictEqual({ withinBudget: true, events: 900 });
  });

  it("hold a sync to its request budget: a request past it stops the read, as spent, not failed", () => {
    const budget = requestBudget(2);
    budget.spend();
    budget.spend();
    let thrown: unknown;
    try {
      budget.spend();
    } catch (error) {
      thrown = error;
    }

    expect({
      left: budget.left,
      spent: thrown instanceof SourceError && thrown.spent,
      resync: thrown instanceof SourceError && thrown.resync,
    }).toStrictEqual({ left: 0, spent: true, resync: false });
  });

  it("take where a mailbox's history stands as soon as they start, so a first read that comes late misses nothing", async () => {
    const gmail = await connected();
    // No room to read: the first read has to wait.
    await fillOutbox(gmail.id, outboxMax);
    await sync([listener(gmail)]);
    google.receive(gmail.address, gmailInvoice(1, Date.now()));
    await emptyOutbox();
    later();
    await sync([listener(gmail)]);
    const events = await outboxed();

    expect(events.map(({ id }) => id)).toStrictEqual([gmailId(1)]);
  });

  it("read near a full outbox only as far as fits, and the rest once there's room", async () => {
    const gmail = await connected();
    await sync([listener(gmail)]);
    // Room for one read of up to 150 events; forty records of four.
    await fillOutbox(gmail.id, outboxMax - 150);
    for (let record = 0; record < 40; record += 1) {
      google.receive(
        gmail.address,
        ...[1, 2, 3, 4].map((n) => gmailInvoice(record * 4 + n, Date.now()))
      );
    }
    later();
    await sync([listener(gmail)]);
    const nearFull = await outboxed();
    // No room for another read.
    await sync([listener(gmail)]);
    const stillNearFull = await outboxed();
    await emptyOutbox();
    await sync([listener(gmail)]);
    const afterwards = await outboxed();

    expect({
      read: nearFull.length - (outboxMax - 150),
      waited: stillNearFull.length === nearFull.length,
      all: afterwards.length,
    }).toStrictEqual({ read: 100, waited: true, all: 160 });
  });

  it("read a sender's From header in time however it's padded, unescape its name, and read past its comments", async () => {
    const gmail = await connected();
    await sync([listener(gmail)]);
    const padded = gmailInvoice(1, Date.now());
    const escaped = gmailInvoice(2, Date.now());
    const commented = gmailInvoice(3, Date.now());
    const disguised = gmailInvoice(4, Date.now());
    const cut = gmailInvoice(5, Date.now());
    google.receive(gmail.address, {
      ...padded,
      payload: {
        ...padded.payload,
        headers: [
          { name: "From", value: `${"\u00A0".repeat(50_000)}"x" <` },
          { name: "Subject", value: "S".repeat(20_000) },
        ],
      },
    });
    google.receive(gmail.address, {
      ...escaped,
      payload: {
        ...escaped.payload,
        headers: [
          {
            name: "From",
            value: String.raw`"Billing \"Dept\"" <billing@northwind.example.com>`,
          },
        ],
      },
    });
    google.receive(gmail.address, {
      ...commented,
      payload: {
        ...commented.payload,
        headers: [
          {
            name: "From",
            value: "Billing <billing@northwind.example.com> (accounts)",
          },
        ],
      },
    });
    // A comment holding a `<` hides no mailbox: the first is mallory's.
    google.receive(gmail.address, {
      ...disguised,
      payload: {
        ...disguised.payload,
        headers: [
          {
            name: "From",
            value: "(<) mallory@evil.example, <billing@northwind.example.com>",
          },
        ],
      },
    });
    // Cut at the limit, a padded header would end at billing's address:
    // one past it names no sender.
    const billing = "billing@northwind.example.com";
    const padding = `(${"x".repeat(4096 - billing.length - 3)}) `;
    google.receive(gmail.address, {
      ...cut,
      payload: {
        ...cut.payload,
        headers: [{ name: "From", value: `${padding}${billing}.evil.example` }],
      },
    });
    later();
    await sync([listener(gmail)]);
    const events = await outboxed();
    const payloads = events.map(({ payload }) =>
      z
        .object({
          subject: z.string().nullable(),
          from: z
            .object({ name: z.string().nullable(), address: z.string() })
            .nullable(),
        })
        .parse(payload)
    );

    expect(
      payloads.map(({ subject, from }) => [
        subject?.length ?? 0,
        from?.name ?? null,
        from?.address ?? null,
      ])
    ).toStrictEqual([
      [1000, null, null],
      [0, 'Billing "Dept"', "billing@northwind.example.com"],
      [0, "Billing", "billing@northwind.example.com"],
      [0, null, "mallory@evil.example"],
      [0, null, null],
    ]);
  }, 10_000);

  it("back off taking a position that keeps failing, as a failed read does", async () => {
    const gmail = await connected();
    positionsFail = true;
    await sync([
      listener(gmail),
      listener(gmail, { type: "google.file.created", resource: financeDrive }),
    ]);
    const failed = await sources();
    const asked = internet.sent.length;
    // Within the wait, nothing is asked again.
    await sync([
      listener(gmail),
      listener(gmail, { type: "google.file.created", resource: financeDrive }),
    ]);
    const askedAgain = internet.sent.length - asked;
    positionsFail = false;
    later();
    await sync([
      listener(gmail),
      listener(gmail, { type: "google.file.created", resource: financeDrive }),
    ]);
    const events = await audit.events();

    expect({
      failed: failed.map(({ cursor, failures }) => [cursor, failures]),
      askedAgain,
      // Once primed, how long each went without a position.
      primedLate: events
        .filter(({ action }) => action === "connection.events.primed_late")
        .map(({ detail }) => [detail.type, detail.failures, detail.delayMs])
        .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
    }).toStrictEqual({
      failed: [
        [null, 1],
        [null, 1],
      ],
      askedAgain: 0,
      primedLate: [
        ["google.file.created", 1, pollIntervalMs],
        ["google.mail.received", 1, pollIntervalMs],
      ],
    });
  });

  it("go on reading hourly a mailbox and a drive whose API isn't switched on for Grasp, primed or not, never holding it against the connection, and read on once it is", async () => {
    const gmail = await connected();
    const other = await connected();
    const listeners = [
      listener(gmail),
      listener(gmail, { type: "google.file.created", resource: financeDrive }),
      listener(other),
    ];
    await sync(listeners);
    // Gmail not switched on as Gmail and Drive say it (`errors`), Drive as
    // the newer APIs do (an ErrorInfo alone), and the other mailbox
    // refused its connection's access.
    refusalOf = (url) => {
      let reason = "accessNotConfigured";
      if (url.pathname.includes(encodeURIComponent(other.address))) {
        reason = "insufficientPermissions";
      } else if (url.pathname.startsWith("/drive/")) {
        reason = "SERVICE_DISABLED";
      }
      return Response.json(
        {
          error: {
            code: 403,
            status: "PERMISSION_DENIED",
            ...reasonOf(reason),
          },
        },
        { status: 403 }
      );
    };
    // A drive listened to only now: its position can't be taken either.
    const all = [
      ...listeners,
      listener(gmail, { type: "google.file.created", resource: "0AOther" }),
    ];
    const failedAt = await failRepeatedly(all);
    const failed = await stateOf();
    const recorded = await audit.events();
    // Switched on: within the hour, every source not refused reads on.
    refusalOf = undefined;
    vi.setSystemTime(failedAt + 60 * 60_000);
    await sync(all);
    const after = await stateOf();

    expect({
      failed: failed.map(({ type, cursor, failures, poll_at: at }) => [
        type,
        cursor === null ? "unprimed" : "primed",
        failures,
        at - failedAt,
      ]),
      recorded: recorded
        .filter(({ action }) =>
          ["connection.events.refused", "connection.events.failed"].includes(
            action
          )
        )
        .map(({ action, detail }) => [
          action,
          detail.type,
          detail.status,
          detail.serviceOff,
        ])
        .toSorted((a, b) => a.join(",").localeCompare(b.join(","))),
      after: after.map(({ cursor, failures }) => [cursor !== null, failures]),
    }).toStrictEqual({
      // Each failed as often; only the refused one waits a day, and the
      // one never primed waits an hour too, not the five minutes of a
      // prime that failed for another reason.
      failed: [
        ["google.mail.received", "primed", failedLimit + 1, 60 * 60_000],
        ["google.file.created", "primed", failedLimit + 1, 60 * 60_000],
        ["google.mail.received", "primed", failedLimit + 1, 24 * 60 * 60_000],
        ["google.file.created", "unprimed", failedLimit + 1, 60 * 60_000],
      ],
      // Each one not switched on says so, for the inbox to say what to
      // do (core's workflows/connector-source-notices.ts).
      recorded: [
        ["connection.events.failed", "google.file.created", 403, true],
        ["connection.events.failed", "google.file.created", 403, true],
        ["connection.events.failed", "google.mail.received", 403, true],
        ["connection.events.refused", "google.mail.received", 403, undefined],
      ],
      // The refused one still waits out its day.
      after: [
        [true, 0],
        [true, 0],
        [true, failedLimit + 1],
        [true, 0],
      ],
    });
  });

  it("go on reading hourly a drive the company's Workspace settings switched Drive apps off for, primed or not, never holding it against the connection, while its mailbox reads on", async () => {
    const gmail = await connected();
    const listeners = [
      listener(gmail),
      listener(gmail, { type: "google.file.created", resource: financeDrive }),
    ];
    await sync(listeners);
    // Drive refuses every request as the customer's Workspace admins
    // switched Drive apps off; Gmail answers as ever.
    refusalOf = (url) =>
      url.pathname.startsWith("/drive/")
        ? Response.json(
            {
              error: {
                code: 403,
                message: "The domain administrators have disabled Drive apps.",
                errors: [
                  {
                    domain: "global",
                    reason: "domainPolicy",
                    message:
                      "The domain administrators have disabled Drive apps.",
                  },
                ],
              },
            },
            { status: 403 }
          )
        : undefined;
    // A drive listened to only now: its position can't be taken either.
    const all = [
      ...listeners,
      listener(gmail, { type: "google.file.created", resource: "0AOther" }),
    ];
    const failedAt = await failRepeatedly(all);
    const failed = await stateOf();
    const recorded = await audit.events();
    const connection = await env.DB.prepare(
      "SELECT status FROM connections WHERE id = ?"
    )
      .bind(gmail.id)
      .first<{ status: string }>();

    expect({
      failed: failed.map(({ type, cursor, failures, poll_at: at }) => [
        type,
        cursor === null ? "unprimed" : "primed",
        failures,
        at - failedAt,
      ]),
      recorded: recorded
        .filter(({ action }) =>
          ["connection.events.refused", "connection.events.failed"].includes(
            action
          )
        )
        .map(({ action, detail }) => [
          action,
          detail.type,
          detail.status,
          detail.orgBlocked,
        ]),
      status: connection?.status,
    }).toStrictEqual({
      // The mailbox reads on; each drive waits an hour, never the day of a
      // refusal, nor the five minutes of a prime that failed otherwise.
      failed: [
        ["google.mail.received", "primed", 0, pollIntervalMs],
        ["google.file.created", "primed", failedLimit + 1, 60 * 60_000],
        ["google.file.created", "unprimed", failedLimit + 1, 60 * 60_000],
      ],
      // Each says the company's own settings blocked it, for the inbox to
      // say whom to ask (core's workflows/connector-source-notices.ts).
      recorded: [
        ["connection.events.failed", "google.file.created", 403, true],
        ["connection.events.failed", "google.file.created", 403, true],
      ],
      status: "active",
    });
  });

  it("wait an hour for a mailbox whose API isn't switched on for Grasp even when Google asks to wait less, and pause the connection as it asks", async () => {
    const gmail = await connected();
    await sync([listener(gmail)]);
    refusalOf = () =>
      Response.json(
        {
          error: {
            code: 403,
            status: "PERMISSION_DENIED",
            ...reasonOf("accessNotConfigured"),
          },
        },
        { status: 403, headers: { "retry-after": "30" } }
      );
    later();
    const failedAt = Date.now();
    await sync([listener(gmail)]);
    refusalOf = undefined;
    const paused = await outcome(accessTokenFor(env, gmail.id));
    const state = await stateOf();
    expect({
      sources: state.map(({ failures, poll_at: at }) => [
        failures,
        at - failedAt,
      ]),
      paused,
    }).toStrictEqual({
      sources: [[1, 60 * 60_000]],
      paused: "connect.rate_limited",
    });
  });

  it("never hold Google's rate limit or used-up daily cap by its reason alone against the connection, however often it comes, and pause the connection for every caller, so a call on it waits without reaching Google", async () => {
    const gmail = await connected();
    await sync([listener(gmail)]);
    // Google's usual rate limit, and the Cloud project's daily cap, by
    // turns, the cap last: a 403 whose reason says so, and no
    // `retry-after`.
    let reason = "rateLimitExceeded";
    refusalOf = () =>
      Response.json(
        {
          error: {
            code: 403,
            status: "PERMISSION_DENIED",
            ...reasonOf(reason),
          },
        },
        { status: 403 }
      );
    // Each try once the last one's wait, and the connection's pause, are over.
    const tryWhenDue = async (): Promise<number> => {
      const due = await stateOf();
      vi.setSystemTime(
        Math.max(Date.now() + 60_000, ...due.map(({ poll_at: at }) => at))
      );
      const at = Date.now();
      await sync([listener(gmail)]);
      return at;
    };
    let failedAt = 0;
    for (let attempt = 1; attempt <= failedLimit; attempt += 1) {
      reason =
        attempt % 2 === failedLimit % 2
          ? "dailyLimitExceeded"
          : "rateLimitExceeded";
      // oxlint-disable-next-line no-await-in-loop -- each read after the last one's wait
      failedAt = await tryWhenDue();
    }
    refusalOf = undefined;
    const failed = await stateOf();
    const asked = gmailAsked();
    const list = async () =>
      await outcome(
        callTool(gmail, "gmail.users.messages.list", { userId: gmail.address })
      );
    const whilePaused = await list();
    const askedWhilePaused = gmailAsked() - asked;
    // Google named no wait: the connection waits a minute.
    later(60_000);
    await list();
    const events = await audit.events();
    const recorded = events
      .filter(
        ({ action, target }) =>
          target?.id === gmail.id &&
          ["connection.events.refused", "connection.events.failed"].includes(
            action
          )
      )
      .map(({ action }) => action);
    expect({
      sources: failed.map(({ failures, poll_at: at }) => [
        failures,
        at - failedAt,
      ]),
      recorded,
      whilePaused,
      askedWhilePaused,
      askedAfterPause: gmailAsked() - asked,
    }).toStrictEqual({
      // Its back-off, not a refusal's day.
      sources: [[failedLimit, 60 * 60_000]],
      recorded: ["connection.events.failed"],
      whilePaused: "connect.rate_limited",
      askedWhilePaused: 0,
      askedAfterPause: 1,
    });
  });

  it("take a message's read Gmail rate limits inside a batch, by its reason alone, as a rate limit: pause the connection as long as the part asks, keep the mailbox's place, and read on once the pause is over; one it refuses stays a refusal", async () => {
    const gmail = await connected();
    const refused = await connected();
    const listeners = [listener(gmail), listener(refused)];
    await sync(listeners);
    later();
    google.receive(gmail.address, gmailInvoice(1, Date.now()));
    google.receive(refused.address, gmailInvoice(2, Date.now()));
    // Named in the part's own fields: wait five minutes.
    google.refuse(
      gmailId(1),
      forbiddenFor("userRateLimitExceeded", { "retry-after": "300" })
    );
    google.refuse(gmailId(2), forbiddenFor("forbidden"));
    const before = await stateOf();
    // Each try once the last one's wait, and the connection's pause, are
    // over: when it was.
    const syncWhenDue = async (): Promise<number> => {
      const due = await stateOf();
      vi.setSystemTime(
        Math.max(Date.now() + 60_000, ...due.map(({ poll_at: at }) => at))
      );
      const at = Date.now();
      await sync(listeners);
      return at;
    };
    let failedAt = 0;
    for (let attempt = 1; attempt <= failedLimit; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each read after the last one's wait
      failedAt = await syncWhenDue();
    }
    const failed = await stateOf();
    const pausedUntil = await env.DB.prepare(
      "SELECT paused_until AS until FROM connection_tokens WHERE connection_id = ?"
    )
      .bind(gmail.id)
      .first<{ until: number }>();
    const paused = {
      rateLimited: await outcome(accessTokenFor(env, gmail.id)),
      refused: await outcome(accessTokenFor(env, refused.id)),
    };
    const events = await audit.events();
    const recorded = events
      .filter(({ action }) =>
        ["connection.events.refused", "connection.events.failed"].includes(
          action
        )
      )
      .map(({ action, target }) => [target?.id === gmail.id, action])
      .toSorted((one, other) => Number(other[0]) - Number(one[0]));
    google.refuse(gmailId(1));
    await syncWhenDue();
    const mail = await outboxed();
    expect({
      cursorKept: failed.map(({ cursor }, index) => [
        cursor === before[index]?.cursor,
        failed[index]?.failures,
      ]),
      waits: failed.map(({ poll_at: at }) => at - failedAt),
      pausedFor: (pausedUntil?.until ?? 0) - failedAt,
      paused,
      recorded,
      read: mail.map(({ id }) => id),
    }).toStrictEqual({
      cursorKept: [
        [true, failedLimit],
        [true, failedLimit],
      ],
      // The part's own wait; the refusal's day.
      waits: [300_000, 24 * 60 * 60_000],
      pausedFor: 300_000,
      paused: { rateLimited: "connect.rate_limited", refused: "ok" },
      recorded: [
        [true, "connection.events.failed"],
        [false, "connection.events.refused"],
      ],
      read: [gmailId(1)],
    });
  });

  it("start over from now when Gmail no longer keeps the history", async () => {
    const gmail = await connected();
    await sync([listener(gmail)]);
    google.receive(gmail.address, gmailInvoice(1, Date.now()));
    google.forget(gmail.address);
    later();
    await sync([listener(gmail)]);
    const gone = await sources();
    later();
    await sync([listener(gmail)]);

    const [resynced] = await sources();

    expect(gone).toMatchObject([{ cursor: null, failures: 1 }]);
    expect({
      from: new URL(resynced?.cursor ?? "https://x.test").searchParams.get(
        "startHistoryId"
      ),
      failures: resynced?.failures,
    }).toStrictEqual({ from: "1804007", failures: 0 });
  });

  it("start over from now when a mailbox's cursor can't be read on from, reporting nothing of the gap and saying how long it was", async () => {
    const gmail = await connected();
    await sync([listener(gmail)]);
    // Where it stands inside a history record is no position at all.
    await env.DB.prepare(
      "UPDATE event_sources SET cursor = cursor || '#skip=x'"
    ).run();
    google.receive(gmail.address, gmailInvoice(1, Date.now()));
    later();
    await sync([listener(gmail)]);
    const lost = await sources();
    later();
    await sync([listener(gmail)]);
    google.receive(gmail.address, gmailInvoice(2, Date.now()));
    later();
    await sync([listener(gmail)]);
    const events = await outboxed();
    const recorded = await audit.events();

    expect({
      lost: lost.map(({ cursor, failures }) => [cursor, failures]),
      events: events.map(({ id }) => id),
      primedLate: recorded
        .filter(({ action }) => action === "connection.events.primed_late")
        .map(({ detail }) => [detail.failures, detail.delayMs]),
    }).toStrictEqual({
      lost: [[null, 1]],
      events: [gmailId(2)],
      // Taken again a minute after it was lost.
      primedLate: [[1, pollIntervalMs]],
    });
  });

  it("report files created in a shared drive a permission names, not folders, the trash or other drives", async () => {
    const gmail = await connected();
    const files = listener(gmail, { type: "google.file.created" });
    // A permission on the whole connection: My Drive has no drive ID.
    await sync([files, { ...files, resource: financeDrive }]);
    const created = new Date().toISOString();
    google.change(financeDrive, driveFolder(financeDrive, 1, created));
    google.change(financeDrive, driveTrashed(financeDrive, 2, created));
    google.change(financeDrive, driveShortcut(financeDrive, 6, created));
    google.change(financeDrive, driveFile("0AOtherDrive", 3, created));
    google.change(
      financeDrive,
      driveFile(financeDrive, 4, "2026-01-05T09:00:00Z")
    );
    const file = driveFile(financeDrive, 5, created);
    google.change(financeDrive, file);
    later();
    await sync([files, { ...files, resource: financeDrive }]);

    await expect(sources()).resolves.toMatchObject([
      { resource: financeDrive },
    ]);
    // Drive only, each request held to the shared drive.
    expect(
      internet.sent.every(
        ({ host, path }) =>
          host === "www.googleapis.com" &&
          path.startsWith("/drive/v3/changes") &&
          new URL(`https://${host}${path}`).searchParams.get("driveId") ===
            financeDrive
      )
    ).toBeTruthy();
    await expect(outboxed()).resolves.toStrictEqual([
      {
        id: driveFileId(5),
        connection: gmail.id,
        owner: gmail.person.userId,
        resource: financeDrive,
        action: "drive.files.list",
        type: "google.file.created",
        payload: {
          drive: financeDrive,
          id: driveFileId(5),
          name: "Invoice INV-5.pdf",
          mimeType: "application/pdf",
          size: 48_213,
          folderId: financeDrive,
          createdAt: created,
          webUrl: file.file.webViewLink,
        },
      },
    ]);
  });
});
