import type { CompanyToolClass } from "@grasp-os/shared/company-tool-classes";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { env, exports } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import {
  releaseManifests,
  suiteRecord,
} from "../src/connectors/bundled-connectors.ts";
import { erasedPeople } from "../src/db/schema.ts";
import { connectApp, fakeApps } from "./app-provider.ts";
import {
  agentFor,
  callAsIs,
  classesNow,
  connectAccount,
  connectWith,
  outcome,
  ownAccount,
  someone,
  startAs,
  stateOf,
} from "./connect.ts";
import { invoices } from "./fixtures/graph.ts";
import { audit, connected, providers } from "./microsoft-365-harness.ts";
import { acmeTenant, clients } from "./provider-config.ts";
import { racingBatch, racingDb } from "./racing-db.ts";

// What a new connection to a native suite or app starts with: Read for
// each tool its manifest declares that only reads and whose class is on
// for anyone, written in the batch that stores it, and counted in its one
// `connection.connect`. The threat model is in src/calls/tool-choices.ts: a
// tool runs that nobody allowed and connecting didn't start allowed; connecting
// again, in any of its ways, writes a choice; a block landing as it is
// written is overridden; a flow that no longer stands leaves a trace.

const apps = fakeApps();

/** The choices stored for `connectionId`'s tools, by tool. */
const stored = async (
  connectionId: string
): Promise<Record<string, string>> => {
  const choices = await exports.default.toolChoices([connectionId]);
  return choices[connectionId] ?? {};
};

/** The tools of `choices` stored as `choice`, sorted. */
const toolsAs = (choices: Record<string, string>, choice: string): string[] =>
  Object.entries(choices)
    .filter(([, each]) => each === choice)
    .map(([tool]) => tool)
    .toSorted();

/** What the one successful `connection.connect` of `connectionId` says. */
const connectEvent = async (connectionId: string) => {
  const events = await audit.events();
  return events
    .filter(
      ({ action, target, detail }) =>
        action === "connection.connect" &&
        target?.id === connectionId &&
        detail.outcome === "ok"
    )
    .map(({ detail }) => detail.readsAllowed);
};

/** Blocks `tools` of the suite `provider` until the test ends. */
const blockedDuringTest = async (
  provider: "google" | "microsoft",
  tools: readonly string[]
): Promise<void> => {
  const anAdmin = someone("admin");
  const block = async (blocked: boolean): Promise<void> => {
    await exports.default.blockSuiteTools({
      person: anAdmin,
      provider,
      changes: tools.map((tool) => ({ tool, blocked })),
    });
  };
  await block(true);
  onTestFinished(async () => {
    await block(false);
  });
};

/** Has Microsoft 365 declare `count` more reads of its person's own until the test ends. */
const withMoreReads = (count: number): void => {
  const actions = releaseManifests().find(
    ({ name }) => name === suiteRecord("microsoft")?.server
  )?.actions;
  const read = actions?.["me.todo.lists.list"];
  if (actions === undefined || read === undefined) {
    throw new TypeError("Microsoft 365 has no such read");
  }
  const added = Array.from({ length: count }, (_, at) => `me.more${at}.list`);
  Object.assign(actions, Object.fromEntries(added.map((name) => [name, read])));
  onTestFinished(() => {
    for (const name of added) {
      Reflect.deleteProperty(actions, name);
    }
  });
};

/** Connects with a key, with `request` as a caller that skips the types would send it. */
const connectUntyped = async (request: unknown): Promise<unknown> =>
  await Reflect.apply(exports.default.connectWithKey, exports.default, [
    request,
  ]);

/** `person`'s own Google Workspace connection. */
const connectedToGoogle = async (person: ConnectionPerson): Promise<string> =>
  await connectAccount(providers, person, ownAccount(person, "google"));

/** What connect answers as someone's own Google Workspace connects. */
const finishedGoogle = async () => {
  const person = someone();
  const url = await startAs(person, { provider: "google" });
  return await exports.default.finishConnection({
    ...classesNow,
    person,
    state: stateOf(url),
    code: providers.authorize(url.href, ownAccount(person, "google")),
  });
};

describe("a new connection to a native suite", () => {
  it("starts a person's own Microsoft 365 Read only: each read whose class is on, counted in its one event; an agent's read runs, and a change waits for a choice", async () => {
    await blockedDuringTest("microsoft", ["users.messages.get"]);
    const connection = await connected();
    const { person } = connection;
    const agent = agentFor(person.userId);
    const choices = await stored(connection.id);

    const read = await outcome(
      callAsIs(
        agent,
        {
          connectionId: connection.id,
          action: "users.messages.list",
          input: { mailbox: invoices },
          resource: invoices,
        },
        { mailboxes: [invoices] }
      )
    );
    const change = await outcome(
      callAsIs(agent, {
        connectionId: connection.id,
        action: "users.events.create",
        input: {
          mailbox: person.email,
          subject: "Focus time",
          start: { dateTime: "2026-12-16T09:00:00", timeZone: "UTC" },
          end: { dateTime: "2026-12-16T10:00:00", timeZone: "UTC" },
        },
        resource: person.email,
        idempotencyKey: crypto.randomUUID(),
      })
    );

    expect({
      reads: toolsAs(choices, "read"),
      blocked: toolsAs(choices, "blocked"),
      others: Object.values(choices).filter(
        (choice) => choice !== "read" && choice !== "blocked"
      ),
      counted: await connectEvent(connection.id),
      read,
      change,
    }).toStrictEqual({
      // Reading the person's own calendar, files, notes and tasks, and
      // mail: a mailbox read counts as their own (`inOwnMailbox`). The
      // blocked read is left out.
      reads: [
        "me.calendarView.list",
        "me.drive.items.content.download",
        "me.mailFolders.messages.list",
        "me.onenote.pages.get",
        "me.onenote.sections.list",
        "me.onenote.sections.pages.list",
        "me.todo.lists.list",
        "me.todo.lists.tasks.list",
        "users.mailFolders.messages.list",
        "users.messages.attachments.get",
        "users.messages.list",
      ],
      blocked: ["users.messages.get"],
      others: [],
      counted: [11],
      read: "ok",
      change: "connect.tool_off",
    });
  });

  it("starts with the reads of a class only while it is on for anyone, as core sent them", async () => {
    const classes: CompanyToolClass[] = [...classesNow.classes, "read-company"];
    const withCompany = await connected(classes);
    const byDefault = await connected();

    const reads = {
      withCompany: toolsAs(await stored(withCompany.id), "read"),
      byDefault: toolsAs(await stored(byDefault.id), "read"),
    };

    expect({
      added: reads.withCompany.filter(
        (tool) => !reads.byDefault.includes(tool)
      ),
      counted: await connectEvent(withCompany.id),
    }).toStrictEqual({
      added: [
        "drives.items.children.list",
        "drives.items.content.download",
        "drives.items.versions.content.download",
        "drives.items.versions.list",
        "drives.items.workbook.tables.dataBodyRange.list",
        "drives.root.children.list",
        "drives.root.search",
        "planner.plans.tasks.list",
        "sites.lists.items.list",
        "users.calendarView.list",
        "users.events.get",
      ],
      counted: [reads.withCompany.length],
    });
  });

  it("starts with Read others' reads only while it is on for anyone", async () => {
    const withOthers = await connected([...classesNow.classes, "read-others"]);
    const byDefault = await connected();
    const reads = {
      withOthers: toolsAs(await stored(withOthers.id), "read"),
      byDefault: toolsAs(await stored(byDefault.id), "read"),
    };

    expect({
      added: reads.withOthers.filter((tool) => !reads.byDefault.includes(tool)),
      counted: {
        withOthers: await connectEvent(withOthers.id),
        byDefault: await connectEvent(byDefault.id),
      },
    }).toStrictEqual({
      // Teams chats and meeting transcripts: what others wrote and said.
      added: [
        "me.chats.list",
        "me.chats.messages.list",
        "me.onlineMeetings.transcripts.content.getContent",
      ],
      counted: {
        withOthers: [reads.withOthers.length],
        byDefault: [reads.byDefault.length],
      },
    });
  });

  it("refuses a key's connection whose classes core didn't send, and starts an app that is no suite with its reads whatever classes are on, counting them", async () => {
    const person = someone();
    const account = apps.account("sample-key", person.email);
    const request = {
      person,
      provider: account.provider,
      scope: "personal" as const,
      key: apps.keyFor(account),
    };

    const unsent = await outcome(connectUntyped(request));
    const { connectionId } = await exports.default.connectWithKey({
      ...request,
      classes: [],
    });

    expect({
      unsent,
      choices: await stored(connectionId),
      counted: await connectEvent(connectionId),
    }).toStrictEqual({
      unsent: "connection.invalid",
      choices: {
        "boards.files.list": "read",
        "boards.items.forge": "read",
        "boards.items.headers": "read",
        "boards.items.list": "read",
      },
      counted: [4],
    });
  });

  it("starts a person's own Google Workspace Read only, counted in its one event", async () => {
    const connectionId = await connectedToGoogle(someone());

    const reads = toolsAs(await stored(connectionId), "read");

    expect({ reads, counted: await connectEvent(connectionId) }).toStrictEqual({
      reads: [
        "calendar.calendars.primary.events.get",
        "calendar.calendars.primary.events.list",
        "drive.changes.list",
        "drive.files.own.list",
        "gmail.users.labels.list",
        "gmail.users.me.messages.list",
        "gmail.users.messages.attachments.get",
        "gmail.users.messages.get",
        "gmail.users.messages.list",
        "gmail.users.threads.get",
      ],
      counted: [10],
    });
  });

  it("says it started Reads only when it wrote one: none where an admin blocked them all", async () => {
    const open = await finishedGoogle();
    await blockedDuringTest(
      "google",
      toolsAs(await stored(open.connectionId), "read")
    );
    const blocked = await finishedGoogle();

    expect({
      open: open.startedReads,
      blocked: blocked.startedReads,
      reads: toolsAs(await stored(blocked.connectionId), "read"),
      counted: await connectEvent(blocked.connectionId),
    }).toStrictEqual({ open: true, blocked: false, reads: [], counted: [0] });
  });

  it("leaves out a read an admin blocks as connecting writes, and counts what it wrote", async () => {
    const anAdmin = someone("admin");
    onTestFinished(async () => {
      await exports.default.blockSuiteTools({
        person: anAdmin,
        provider: "microsoft",
        changes: [{ tool: "users.messages.list", blocked: false }],
      });
    });
    const racing = connectWith({
      DB: racingDb(async (db) => {
        await db
          .prepare(
            "INSERT OR IGNORE INTO suite_blocked_tools (provider, name, blocked_by, blocked_at) VALUES ('microsoft', 'users.messages.list', ?, ?)"
          )
          .bind(anAdmin.userId, Date.now())
          .run();
      }),
    });
    const person = someone();
    const url = await startAs(person);

    const { connectionId } = await racing.finishConnection({
      ...classesNow,
      person,
      state: stateOf(url),
      code: providers.authorize(url.href, ownAccount(person)),
    });
    const choices = await stored(connectionId);

    expect({
      list: choices["users.messages.list"],
      counted: await connectEvent(connectionId),
    }).toStrictEqual({
      list: "blocked",
      counted: [toolsAs(choices, "read").length],
    });
  });

  it("leaves no choice or event of a flow that loses to another connecting the same account at once", async () => {
    const person = someone();
    const first = await startAs(person);
    const second = await startAs(person);
    const won: { connectionId?: string } = {};
    // The second flow stores the account as the first's batch lands.
    const racing = connectWith({
      DB: racingBatch(/insert into "connections"/iu, async () => {
        const finished = await exports.default.finishConnection({
          ...classesNow,
          person,
          state: stateOf(second),
          code: providers.authorize(second.href, ownAccount(person)),
        });
        won.connectionId = finished.connectionId;
      }),
    });

    const lost = await outcome(
      racing.finishConnection({
        ...classesNow,
        person,
        state: stateOf(first),
        code: providers.authorize(first.href, ownAccount(person)),
      })
    );
    const left = await env.DB.prepare(
      "SELECT (SELECT count(*) FROM connections WHERE owner_user_id = ?1) AS connections, (SELECT count(*) FROM connection_tool_choices WHERE chosen_by = ?1 AND connection_id IS NOT ?2) AS othersChoices"
    )
      .bind(person.userId, won.connectionId ?? null)
      .first();
    const events = await audit.events();

    expect({
      lost,
      left,
      wonStarted: toolsAs(await stored(won.connectionId ?? ""), "read").length,
      connected: events
        .filter(
          ({ action, detail }) =>
            action === "connection.connect" && detail.outcome === "ok"
        )
        .map(({ target }) => target?.id),
    }).toStrictEqual({
      lost: "connection.already_connected",
      left: { connections: 1, othersChoices: 0 },
      wonStarted: 12,
      connected: [won.connectionId],
    });
  });

  it("takes back, as the system, only the Reads it started of the classes core sends, leaving Never, a Read chosen by hand since and other classes' reads, and counts them", async () => {
    const connection = await connected([...classesNow.classes, "read-company"]);
    const { person } = connection;
    await exports.default.setToolChoices({
      person,
      connectionId: connection.id,
      choices: [
        { tool: "drives.root.search", choice: "never" },
        { tool: "drives.root.children.list", choice: "never" },
      ],
    });
    // Thought better of: a Read of their own, no longer connecting's.
    await exports.default.setToolChoices({
      person,
      connectionId: connection.id,
      choices: [{ tool: "drives.root.children.list", choice: "read" }],
    });
    const before = await stored(connection.id);

    const { withdrawn } = await exports.default.withdrawStartedReads({
      connectionId: connection.id,
      classes: ["read-company"],
    });
    const after = await stored(connection.id);
    const events = await audit.events();

    expect({
      withdrawn,
      gone: Object.keys(before).filter((tool) => !Object.hasOwn(after, tool)),
      left: after,
      recorded: events
        .filter(
          ({ action, target, detail }) =>
            action === "connection.tool.chosen" &&
            target?.id === connection.id &&
            detail.withdrawn !== undefined
        )
        .map(({ actor, detail }) => ({
          actor: actor.type,
          withdrawn: detail.withdrawn,
          classes: detail.classes,
        })),
    }).toStrictEqual({
      withdrawn: 9,
      gone: [
        "drives.items.children.list",
        "drives.items.content.download",
        "drives.items.versions.content.download",
        "drives.items.versions.list",
        "drives.items.workbook.tables.dataBodyRange.list",
        "planner.plans.tasks.list",
        "sites.lists.items.list",
        "users.calendarView.list",
        "users.events.get",
      ],
      // Its own mailbox's and calendar's reads, the Never and the Read
      // chosen by hand stay.
      left: Object.fromEntries(
        Object.entries(before).filter(
          ([tool]) =>
            !(
              tool.startsWith("drives.items.") ||
              tool === "planner.plans.tasks.list" ||
              tool === "sites.lists.items.list" ||
              tool === "users.calendarView.list" ||
              tool === "users.events.get"
            )
        )
      ),
      recorded: [{ actor: "system", withdrawn: 9, classes: "read-company" }],
    });
  });

  it("takes back every Read of a suite with more reads than one statement takes parameters", async () => {
    withMoreReads(120);
    const connection = await connected(["read-own"]);
    const started = toolsAs(await stored(connection.id), "read");

    const { withdrawn } = await exports.default.withdrawStartedReads({
      connectionId: connection.id,
      classes: ["read-own"],
    });

    expect({
      many: started.length > 120,
      withdrawn,
      left: await stored(connection.id),
    }).toStrictEqual({ many: true, withdrawn: started.length, left: {} });
  });

  it("takes back none of the Reads its owner allowed in one press since", async () => {
    const connection = await connected();
    const { allowed } = await exports.default.allowReadTools({
      person: connection.person,
      connectionId: connection.id,
      except: [],
    });
    const before = await stored(connection.id);

    const answer = await exports.default.withdrawStartedReads({
      connectionId: connection.id,
      classes: ["read-company"],
    });

    expect({
      some: allowed > 0,
      answer,
      choices: await stored(connection.id),
    }).toStrictEqual({
      some: true,
      answer: { withdrawn: 0 },
      choices: before,
    });
  });

  it("stores no connection, choice or event of a flow that no longer stands", async () => {
    const person = someone();
    const url = await startAs(person);
    // Their erasure begins as the flow comes back.
    const racing = connectWith({
      DB: racingDb(async () => {
        await drizzle(env.DB)
          .insert(erasedPeople)
          .values({ userId: person.userId, beganAt: new Date() })
          .onConflictDoNothing();
      }),
    });

    const refused = await outcome(
      racing.finishConnection({
        ...classesNow,
        person,
        state: stateOf(url),
        code: providers.authorize(url.href, ownAccount(person)),
      })
    );
    const left = await env.DB.prepare(
      "SELECT (SELECT count(*) FROM connections WHERE owner_user_id = ?1) AS connections, (SELECT count(*) FROM connection_tool_choices WHERE chosen_by = ?1) AS choices"
    )
      .bind(person.userId)
      .first();
    const events = await audit.events();

    expect({
      refused,
      left,
      connected: events.filter(
        ({ action, detail }) =>
          action === "connection.connect" && detail.outcome === "ok"
      ),
    }).toStrictEqual({
      refused: "connection.flow_invalid",
      left: { connections: 0, choices: 0 },
      connected: [],
    });
  });
});

describe("a connection connected again", () => {
  it("keeps its choices as they were when its person signs in again for a class turned on, or reconnects once its grant ran out", async () => {
    const connection = await connected();
    const { person } = connection;
    await exports.default.setToolChoices({
      person,
      connectionId: connection.id,
      choices: [{ tool: "users.messages.list", choice: "never" }],
    });
    const before = await stored(connection.id);
    const withCompany: CompanyToolClass[] = [
      ...classesNow.classes,
      "read-company",
    ];

    // Turned on for the company: its grant lacks the class's rights.
    await exports.default.requireClassRights({ classes: ["read-company"] });
    const signedInAgain = await connectAccount(
      providers,
      person,
      ownAccount(person),
      { classes: withCompany }
    );
    const afterSigningIn = await stored(connection.id);
    // Its renewal failed: it waits to be connected again, its tokens
    // gone, as connect marks it (credentials/tokens.ts `markDead`).
    await env.DB.batch([
      env.DB.prepare(
        "UPDATE connections SET status = 'needs_reauth' WHERE id = ?"
      ).bind(connection.id),
      env.DB.prepare(
        "DELETE FROM connection_tokens WHERE connection_id = ?"
      ).bind(connection.id),
    ]);
    const reconnected = await connectAccount(
      providers,
      person,
      ownAccount(person),
      { classes: withCompany }
    );

    expect({
      signedInAgain,
      reconnected,
      afterSigningIn,
      afterReconnecting: await stored(connection.id),
    }).toStrictEqual({
      signedInAgain: connection.id,
      reconnected: connection.id,
      afterSigningIn: before,
      afterReconnecting: before,
    });
  });

  it("keeps its choices as they were when it takes a new key", async () => {
    const person = someone();
    const account = apps.account("sample-key", person.email);
    const first = await connectApp(apps, person, account);
    await exports.default.setToolChoices({
      person,
      connectionId: first,
      choices: [{ tool: "boards.items.list", choice: "never" }],
    });
    const before = await stored(first);

    const again = await connectApp(apps, person, account);

    expect({
      started: toolsAs(before, "read").length > 0,
      again,
      choices: await stored(first),
    }).toStrictEqual({ started: true, again: first, choices: before });
  });

  it("keeps its choices as they were when the directory's connection renews in place", async () => {
    const admin = someone("admin");
    const directory = async (): Promise<string> =>
      await connectAccount(
        providers,
        admin,
        { ...ownAccount(admin), audience: clients.microsoftDirectory.id },
        { provider: "microsoft-directory", scope: "shared", tenant: acmeTenant }
      );
    const first = await directory();
    await env.DB.prepare(
      "INSERT INTO connection_tool_choices (connection_id, tool, choice, chosen_by, chosen_at) VALUES (?, 'users.list', 'never', ?, ?)"
    )
      .bind(first, admin.userId, Date.now())
      .run();
    const before = await env.DB.prepare(
      "SELECT tool, choice FROM connection_tool_choices WHERE connection_id = ?"
    )
      .bind(first)
      .all();

    const again = await directory();
    const after = await env.DB.prepare(
      "SELECT tool, choice FROM connection_tool_choices WHERE connection_id = ?"
    )
      .bind(first)
      .all();

    expect({ again, choices: after.results }).toStrictEqual({
      again: first,
      choices: before.results,
    });
  });
});
