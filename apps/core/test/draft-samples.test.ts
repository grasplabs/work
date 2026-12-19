import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import { lazyPromise } from "@grasp-os/shared/lazy";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { callAppFunction } from "../src/app-functions.ts";
import { callDraftOn } from "../src/draft-runs.ts";
import {
  askIn,
  codeResults,
  codeStep,
  model,
  personalChatsOf,
  returnedOf,
  says,
} from "./agent-chat.ts";
import { testApp } from "./app-definitions.ts";
import { release } from "./apps.ts";
import { logHead } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { chatWithDraft, outcome, pushedBuild, refreshed } from "./previews.ts";
import { connectionTo } from "./resource-connectors-harness.ts";
import { signedInApi } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

type Builder = Awaited<ReturnType<typeof signedInApi>>;

// What a draft App's connections answer (sample-resources.ts), called as its
// page and its agent call it, checked by the contracts this release's
// connectors serve. From the ways it can fail: an answer that isn't what was
// asked for (a search that finds everything, a page that never ends, a
// message nobody wrote), one the live App's contract refuses, a write that
// seems to have happened, a real mailbox reached, or a sample taken for the
// real thing by the live App, the audit log or the agent.

const idp = mockIdp();

/** The App's connections: each alias, its contract and the actions called. */
const connections = {
  gmail: ["google-workspace.gmail.users.messages@1", ["list", "get", "send"]],
  ownGmail: ["google-workspace.gmail.users.me.messages@1", ["list"]],
  gmailFiles: ["google-workspace.gmail.users.messages.attachments@1", ["get"]],
  threads: ["google-workspace.gmail.users.threads@1", ["get"]],
  labels: ["google-workspace.gmail.users.labels@1", ["list"]],
  calendar: ["google-workspace.calendar.calendars.events@1", ["list", "get"]],
  ownCalendar: [
    "google-workspace.calendar.calendars.primary.events@1",
    ["list"],
  ],
  drives: ["google-workspace.drive.drives@1", ["list"]],
  outlook: ["microsoft-365.users.messages@1", ["list", "get", "create"]],
  outlookFiles: ["microsoft-365.users.messages.attachments@1", ["get"]],
  folders: ["microsoft-365.users.mailFolders.messages@1", ["list"]],
  ownFolders: ["microsoft-365.me.mailFolders.messages@1", ["list"]],
  view: ["microsoft-365.users.calendarView@1", ["list"]],
  events: ["microsoft-365.users.events@1", ["get"]],
  ownView: ["microsoft-365.me.calendarView@1", ["list"]],
} as const;

type Alias = keyof typeof connections;

/** The path of the App's action that passes its input on to `action` of `alias`. */
const pathOf = (alias: Alias, action: string): string =>
  `reads.${alias}${action[0]?.toUpperCase() ?? ""}${action.slice(1)}`;

/** An App with one action for each of `connections`' actions, and one of the model's. */
const reader = testApp(
  {
    bindings: [
      ...Object.entries(connections).map(([alias, [contract, actions]]) =>
        connectionTo(alias, contract, JSON.stringify(actions))
      ),
      "binding.model({ maxOutputTokens: 100 })",
    ],
  },
  {
    "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

const Home = () => <p>Mail</p>;

export const Route = createFileRoute("/")({ component: Home });
`,
    "server/reads.ts": `import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";

${Object.entries(connections)
  .flatMap(([alias, [, actions]]) =>
    actions.map(
      (
        name
      ) => `export const ${alias}${name[0]?.toUpperCase() ?? ""}${name.slice(1)} = action({
  args: { input: v.json() },
  returns: v.json(),
  handler: async (ctx, args) =>
    JSON.parse(JSON.stringify(await ctx.connections.${alias}.${name}(args.input as never))),
});
`
    )
  )
  .join("\n")}
export const think = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => await ctx.ai.generate({ prompt: "Summarize my mail." }),
});
`,
  }
);

/**
 * Core's env whose connect answers a native contract by no connection, and
 * fails the test for anything else asked of it.
 */
const contractsOnly: Env = {
  ...env,
  CONNECT: new Proxy(env.CONNECT, {
    get: (connect, key): unknown => {
      if (key !== "connectorContract") {
        throw new Error(`A draft asked connect for ${String(key)}`);
      }
      return async (request: { contract: string; connectionId?: string }) => {
        if (request.connectionId !== undefined) {
          throw new Error("A draft named a connection");
        }
        return await connect.connectorContract(request);
      };
    },
  }),
};

const you = "you@example.com";

/** The App, live and with a draft, its builder, and its preview's build: made once. */
const drafted = lazyPromise(async () => {
  const builder = await signedInApi(idp, "builder");
  const by = await builder.api.whoami();
  const created = await builder.api.apps.create({ name: "Reader" });
  const app = appIdSchema.parse(created.id);
  await release(builder, app, reader);
  const { revision } = await chatWithDraft(builder, app, {
    "src/lib/note.ts": "export const note = 1;\n",
  });
  return {
    builder,
    by,
    app,
    preview: await pushedBuild(builder, app, revision),
  };
});

/** `request` of the App's draft, as its page or its agent makes it. */
const asked = async (
  name: string,
  args: Json,
  onSample?: () => void
): Promise<unknown> => {
  const { by, app } = await drafted();
  return outcome(
    await callDraftOn(
      contractsOnly,
      by,
      app,
      JSON.stringify({ reference: { name, kind: "action" }, args }),
      {
        deadline: Date.now() + 60_000,
        ...(onSample === undefined
          ? { origin: "page" as const }
          : { origin: "agent" as const, onSample }),
      }
    )
  );
};

/** `action` of `alias` as the App's draft answers it: its value, or its error's code. */
const ask = async (
  alias: Alias,
  action: string,
  input: Json,
  onSample?: () => void
): Promise<unknown> => await asked(pathOf(alias, action), { input }, onSample);

const pageSchema = z.object({
  items: z.array(z.looseObject({ id: z.string() })),
  next: z.string().nullable(),
});

/** The IDs every page of `action` of `alias` lists, with each page's size. */
const paged = async (
  alias: Alias,
  input: Record<string, Json>,
  token: "pageToken" | "next"
) => {
  const ids: string[] = [];
  const sizes: number[] = [];
  let next: string | null = null;
  do {
    const page = pageSchema.parse(
      // oxlint-disable-next-line no-await-in-loop -- one page after the other
      await ask(alias, "list", {
        ...input,
        ...(next === null ? {} : { [token]: next }),
      })
    );
    ids.push(...page.items.map(({ id }) => id));
    sizes.push(page.items.length);
    ({ next } = page);
  } while (next !== null);
  return { ids, sizes };
};

const day = 24 * 60 * 60 * 1000;

/** A range of a fortnight round now, as `from` and `until` name its ends. */
const fortnight = (from: string, until: string): Record<string, string> => ({
  [from]: new Date(Date.now() - 7 * day).toISOString(),
  [until]: new Date(Date.now() + 9 * day).toISOString(),
});

/** What the last step of a chat's code returned. */
const agentsAnswer = async (builder: Builder, app: AppId, code: string) => {
  const { stub } = await personalChatsOf(
    builder.userId,
    codeStep(
      `const app = ${JSON.stringify(app)};
${code}`
    ),
    says("Done.")
  );
  const chat = await startedChat(builder, "App changes");
  await askIn(stub, chat.id, { text: "Try the draft.", model });
  const [result] = await codeResults(stub, chat.id);
  return z.unknown().parse(returnedOf(result?.text));
};

describe("a draft App's connections", { timeout: 180_000 }, () => {
  it("says its preview reads sample data", async () => {
    const { preview } = await drafted();
    expect(refreshed(preview)).toMatchObject({ sampleData: true });
  });

  it("answers every read of mail and calendars in the shape its contract gives the live App", async () => {
    const google = fortnight("timeMin", "timeMax");
    const microsoft = fortnight("startDateTime", "endDateTime");
    const message = { userId: you, id: "sample-invoice" };
    const requests: readonly (readonly [Alias, string, Json])[] = [
      ["gmail", "list", { userId: you, maxResults: 25 }],
      ["gmail", "get", message],
      ["gmail", "get", { ...message, bodyType: "html" }],
      ["gmail", "get", { ...message, id: "sample-scan" }],
      ["gmail", "get", { ...message, id: "sample-newsletter" }],
      ["ownGmail", "list", { labelIds: ["UNREAD"] }],
      [
        "gmailFiles",
        "get",
        { userId: you, messageId: message.id, partId: "2" },
      ],
      [
        "gmailFiles",
        "get",
        { userId: you, messageId: "sample-trip", partId: "2", as: "text" },
      ],
      ["threads", "get", { userId: you, id: "sample-thread-order" }],
      ["labels", "list", { userId: you }],
      ["calendar", "list", { calendarId: you, ...google }],
      ["calendar", "get", { calendarId: you, eventId: "sample-new-york" }],
      ["calendar", "get", { calendarId: you, eventId: "sample-fair" }],
      ["ownCalendar", "list", google],
      ["outlook", "list", { mailbox: you, top: 50 }],
      [
        "outlook",
        "list",
        { mailbox: you, conversationId: "sample-thread-order", top: 50 },
      ],
      ["outlook", "get", { mailbox: you, message: "sample-invoice" }],
      [
        "outlook",
        "get",
        { mailbox: you, message: "sample-scan", bodyType: "html" },
      ],
      [
        "outlookFiles",
        "get",
        { mailbox: you, message: "sample-invoice", attachment: "2" },
      ],
      ["folders", "list", { mailbox: you, folder: "sentitems" }],
      ["ownFolders", "list", { folder: "inbox" }],
      ["view", "list", { mailbox: you, ...microsoft }],
      ["events", "get", { mailbox: you, event: "sample-untitled" }],
      ["events", "get", { mailbox: you, event: "sample-cancelled" }],
      ["ownView", "list", microsoft],
    ];
    const refused: unknown[] = [];
    for (const [alias, action, input] of requests) {
      // oxlint-disable-next-line no-await-in-loop -- one request after the other
      const answered = await ask(alias, action, input);
      if (typeof answered === "string") {
        refused.push([alias, action, input, answered]);
      }
    }
    expect(refused).toStrictEqual([]);
  });

  it("honours the request: pages that end with every message once, a search that finds what it says, and one that finds nothing", async () => {
    const gmail = await paged("gmail", { userId: you }, "pageToken");
    const outlook = await paged("outlook", { mailbox: you, top: 20 }, "next");
    const search = async (q: string) => {
      const { ids } = await paged("gmail", { userId: you, q }, "pageToken");
      return ids;
    };
    const listed = async (
      alias: "outlook" | "folders",
      filter: Record<string, Json>
    ) => {
      const { ids } = await paged(alias, { mailbox: you, ...filter }, "next");
      return ids;
    };
    expect({
      once: new Set(gmail.ids).size === gmail.ids.length,
      full: gmail.sizes.slice(0, -1).every((size) => size === 10),
      pages: gmail.sizes.length > 3,
      same: outlook.ids.toSorted().join(",") === gmail.ids.toSorted().join(","),
      invoices: await search("subject:invoice has:attachment is:unread"),
      nothing: await search("zebra"),
      filtered: await listed("outlook", { flag: { flagStatus: "flagged" } }),
      searched: await listed("outlook", { search: "itinerary" }),
      archived: await listed("folders", { folder: "archive" }),
      noEvents: pageSchema.parse(
        await ask("calendar", "list", {
          calendarId: you,
          timeMin: "2001-01-01T00:00:00Z",
          timeMax: "2001-02-01T00:00:00Z",
        })
      ),
    }).toStrictEqual({
      once: true,
      full: true,
      pages: true,
      same: true,
      invoices: ["sample-invoice"],
      nothing: [],
      filtered: ["sample-invoice"],
      searched: ["sample-trip"],
      archived: ["sample-terms", "sample-party"],
      noEvents: { items: [], next: null },
    });
  });

  it("opens every message and meeting it lists, the awkward ones among them", async () => {
    const { ids } = await paged("gmail", { userId: you }, "pageToken");
    const opened = await Promise.all(
      ids.map(async (id) => await ask("gmail", "get", { userId: you, id }))
    );
    const events = pageSchema.parse(
      await ask("calendar", "list", {
        calendarId: you,
        ...fortnight("timeMin", "timeMax"),
      })
    );
    const meetings = await Promise.all(
      events.items.map(
        async ({ id }) =>
          await ask("calendar", "get", { calendarId: you, eventId: id })
      )
    );
    const thread = z
      .object({ messages: z.array(z.looseObject({ id: z.string() })) })
      .parse(
        await ask("threads", "get", { userId: you, id: "sample-thread-order" })
      );
    expect({
      unopened: [...opened, ...meetings].filter(
        (each) => typeof each === "string"
      ),
      thread: thread.messages.length,
      zoned: events.items
        .filter(({ start }) => JSON.stringify(start).includes("New_York"))
        .map(({ id }) => id),
      allDay: events.items
        .filter(({ start }) => JSON.stringify(start).includes('"date"'))
        .map(({ id }) => id),
      untitled: events.items
        .filter(({ summary }) => summary === undefined)
        .map(({ id }) => id),
    }).toStrictEqual({
      unopened: [],
      thread: 31,
      zoned: ["sample-new-york"],
      allDay: ["sample-leave", "sample-fair"],
      untitled: ["sample-untitled"],
    });
  });

  it("refuses what the real tools refuse, as the live App hears it", async () => {
    const event = { calendarId: you, eventId: "nobody-made-this" };
    const backwards = {
      timeMin: "2026-12-19T00:00:00Z",
      timeMax: "2026-12-18T00:00:00Z",
    };
    expect({
      unknownMail: await ask("gmail", "get", { userId: you, id: "18c2f" }),
      unknownThread: await ask("threads", "get", { userId: you, id: "18c2f" }),
      unknownFile: await ask("gmailFiles", "get", {
        userId: you,
        messageId: "sample-trip",
        partId: "9",
      }),
      unknownEvent: await ask("calendar", "get", event),
      unknownFolder: await ask("ownFolders", "list", { folder: "recipes" }),
      alias: await ask("gmail", "list", { userId: "me" }),
      backwards: await ask("ownCalendar", "list", backwards),
      page: await ask("gmail", "list", { userId: you, pageToken: "elsewhere" }),
      both: await ask("outlook", "list", {
        mailbox: you,
        search: "invoice",
        isRead: false,
      }),
      pdfAsText: await ask("outlookFiles", "get", {
        mailbox: you,
        message: "sample-trip",
        attachment: "1",
        as: "text",
      }),
      // Held to the contract before anything answers, as live.
      tooMany: await ask("gmail", "list", { userId: you, maxResults: 500 }),
      unnamed: await ask("outlook", "list", {}),
    }).toStrictEqual({
      unknownMail: "internal.unexpected",
      unknownThread: "internal.unexpected",
      unknownFile: "internal.unexpected",
      unknownEvent: "internal.unexpected",
      unknownFolder: "internal.unexpected",
      alias: "internal.unexpected",
      backwards: "internal.unexpected",
      page: "internal.unexpected",
      both: "internal.unexpected",
      pdfAsText: "internal.unexpected",
      tooMany: "permission.invalid_args",
      unnamed: "permission.invalid_args",
    });
  });

  it("refuses a write as a write, and what has no sample as that, with nothing recorded as done", async () => {
    const before = await logHead();
    const answered = {
      send: await ask("gmail", "send", {
        userId: you,
        to: ["kim@example.com"],
        subject: "Hello",
        body: "Hello.",
      }),
      draft: await ask("outlook", "create", {
        mailbox: you,
        subject: "Hello",
        body: { content: "Hello." },
        toRecipients: [{ emailAddress: { address: "kim@example.com" } }],
      }),
      drives: await ask("drives", "list", {}),
      model: await asked("reads.think", {}),
      read: typeof (await ask("gmail", "list", { userId: you })),
    };
    expect({ answered, recorded: (await logHead()) - before }).toStrictEqual({
      answered: {
        send: "app.preview_side_effect",
        draft: "app.preview_side_effect",
        drives: "app.preview_no_sample",
        model: "app.preview_no_sample",
        read: "object",
      },
      recorded: 0,
    });
  });

  it("gives the live App none of it: the same code, published, is refused until someone gives it a mailbox", async () => {
    const { by, app } = await drafted();
    const live = await callAppFunction(
      env,
      by,
      app,
      JSON.stringify({
        reference: { name: pathOf("gmail", "list"), kind: "action" },
        args: { input: { userId: you } },
      }),
      "workflow"
    );
    expect(outcome(live)).toBe("permission.unavailable");
  });

  it("tells the agent which of its calls were answered sample data", async () => {
    const sampled: string[] = [];
    const call = async (alias: Alias, action: string, input: Json) => {
      await ask(alias, action, input, () => {
        sampled.push(pathOf(alias, action));
      });
    };
    await call("gmail", "list", { userId: you });
    await call("drives", "list", {});
    await call("gmail", "get", { userId: you, id: "18c2f" });
    expect(sampled).toStrictEqual(["reads.gmailList"]);
  });

  it("says to the App's chat, with what its call of the draft answered, that it was sample data", async () => {
    const { builder, app } = await drafted();
    await expect(
      agentsAnswer(
        builder,
        app,
        `const input = { userId: ${JSON.stringify(you)}, q: "subject:invoice has:attachment" };
const read = await tools.buildCall({ app, method: "reads.gmailList", args: { input } });
const { answer, ...said } = read;
const refused = await tools.buildCall({ app, method: "reads.drivesList", args: { input: {} } });
return { said, found: answer.items.length > 0, refused };`
      )
    ).resolves.toStrictEqual({
      said: { ok: true, sampleData: true },
      found: true,
      refused: {
        ok: false,
        code: "app.preview_no_sample",
        message:
          "The draft has no sample data for this, so nothing was read or sent. Publish the app to use the real thing.",
      },
    });
  });
});
