import type { CompanyToolClass } from "@grasp-os/shared/company-tool-classes";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { accessTokenFor, grantedScopesOf } from "../src/credentials/tokens.ts";
import { connectionTokens } from "../src/db/schema.ts";
import { attach, bytesOf } from "./attachments.ts";
import {
  agentFor,
  appFor,
  callAs,
  classesNow,
  connectAccount,
  outcome,
  ownAccount,
  someone,
  trackRunners,
} from "./connect.ts";
import { planIds } from "./fixtures/graph-apps.ts";
import {
  archiveFolderId,
  folderIds,
  categoriesSkipToken,
  endlessAttachments,
  foreignFolderId,
  bigAttachmentId,
  ceo,
  financeDrive,
  financeSite,
  hrSite,
  flaggedMessage,
  invoicePdf,
  longBody,
  longConversationId,
  longFolderId,
  longThreadLength,
  threadConversationId,
  invoices,
  itemAttachmentId,
  messageId,
  movedId,
  pdfAttachmentId,
  pdfBase64,
  personalDrive,
  replyDraft,
  workbookIds,
} from "./fixtures/graph.ts";
import {
  audit,
  connected,
  connectedOwn,
  draftReply,
  driveInputs,
  expire,
  graph,
  graphPaths,
  headersOf,
  invoiceSubject,
  mailboxInputs,
  mailboxPath,
  manifest,
  planInputs,
  providers,
  recipientsOf,
  requests,
  shownEmail,
  siteInputs,
  standingOf,
  workbookInputs,
  writes,
  writesOf,
} from "./microsoft-365-harness.ts";
import {
  callTool as call,
  claimedAgo,
  outputOf,
  refusalsFor,
  resultOf,
  toolError,
} from "./tool-calls.ts";
import type { Connection, Input } from "./tool-calls.ts";

// The Microsoft 365 connector against Graph's recorded answers, through
// connect's real call path: capability, policy, the connector isolate, the
// egress (which adds the token and holds each call to its routes), and
// back. Scoping comes first: a call for one mailbox or drive reaches only
// that one, by construction.

/**
 * A move's requests with the three well-known folder reads, which it makes
 * at once after the destination's, in order of their paths: they reach
 * Graph in any order.
 */
const wellKnownSorted = <Sent extends { path: string }>(
  sent: readonly Sent[]
): Sent[] => [
  ...sent.slice(0, 1),
  ...sent.slice(1, 4).toSorted((a, b) => a.path.localeCompare(b.path)),
  ...sent.slice(4),
];

/**
 * Where the tools that name no resource reach under /me: me.drive.root.content.upload
 * the person's own OneDrive, and the To Do and OneNote tools their own To
 * Do and notebooks.
 */
const underMe = [
  ["me.drive.root.content.upload", "/v1.0/me/drive/root:/{folder}/{name}"],
  ["me.drive.items.content.download", "/v1.0/me/drive/items/{item}"],
  ["me.todo.", "/v1.0/me/todo/lists"],
  ["me.onenote.", "/v1.0/me/onenote/"],
  ["me.calendarView.", "/v1.0/me/calendarView"],
  ["me.chats.", "/v1.0/me/chats"],
  ["me.onlineMeetings.", "/v1.0/me/onlineMeetings"],
  ["me.onlineMeetings.", "/v1.0/me/events/"],
] as const;

/** Routes one tool sends outside its resource, each exactly as it is. */
const exactRoutes = [
  // Planner names a new task's plan in its body: the tool puts its bound
  // plan there, after reading that plan.
  ["planner.tasks.create", "POST", "/v1.0/planner/tasks"],
  // A file of the person's own OneDrive is read only once the drive's ID
  // says the item is in it.
  ["me.drive.items.content.download", "GET", "/v1.0/me/drive"],
  // The declared mail sync's read: one folder of the person's own mailbox,
  // its folder bound (mail-items.ts).
  [
    "me.mailFolders.messages.list",
    "GET",
    "/v1.0/me/mailFolders/{folder}/messages",
  ],
] as const;

describe("the Microsoft 365 connector's scoping", () => {
  it("binds every route of every tool to its mailbox, drive, site, plan or workbook's named table, reads /me only to know whose a mailbox is, and reaches under /me only for drafts in the person's own OneDrive and their own To Do", () => {
    const unbound = Object.entries(manifest.actions).flatMap(
      ([name, { resource, routes }]) =>
        routes
          .filter(
            ({ method, path }) =>
              !(
                (resource === "mailbox" &&
                  path.startsWith("/v1.0/users/{mailbox}/")) ||
                (resource === "drive" &&
                  path.startsWith("/v1.0/drives/{drive}/")) ||
                (resource === "site" &&
                  path.startsWith("/v1.0/sites/{site}/")) ||
                (resource === "plan" &&
                  (path === "/v1.0/planner/plans/{plan}" ||
                    path.startsWith("/v1.0/planner/plans/{plan}/"))) ||
                exactRoutes.some(
                  ([tool, exactMethod, exactPath]) =>
                    name === tool &&
                    method === exactMethod &&
                    path === exactPath
                ) ||
                (resource === "workbook" &&
                  path.startsWith(
                    "/v1.0/drives/{drive}/items/{workbook}/workbook/tables/{table}/"
                  )) ||
                (method === "GET" && path === "/v1.0/me") ||
                (resource === null &&
                  underMe.some(
                    ([tool, under]) =>
                      name.startsWith(tool) && path.startsWith(under)
                  ))
              )
          )
          .map(({ path }) => `${name} ${path}`)
    );
    expect(unbound).toStrictEqual([]);
    // Only the tools that work in the person's own mailbox, OneDrive or To
    // Do go to /me: the person's own calendar view, chats (whose messages
    // also ask whose the token is) and meetings, me.drive.root.content.upload
    // to write its draft, me.drive.items.content.download to read a file of
    // their own OneDrive, the To Do tools for the person's own lists, and
    // me.mailFolders.messages.list for one folder of their own mailbox.
    // users.messages.update asks whose the token is, as it categorises only
    // in the person's own mailbox.
    const askWho = Object.entries(manifest.actions)
      .filter(([, { routes }]) =>
        routes.some(({ path }) => path.startsWith("/v1.0/me"))
      )
      .map(([name, { reach }]) => `${name} ${reach}`);
    expect(askWho.toSorted()).toStrictEqual([
      "me.calendarView.list own",
      "me.chats.list conversations",
      "me.chats.messages.list conversations",
      "me.drive.items.content.download own",
      "me.drive.root.content.upload own",
      "me.mailFolders.messages.list own",
      "me.onenote.pages.get own",
      "me.onenote.sections.list own",
      "me.onenote.sections.pages.create own",
      "me.onenote.sections.pages.list own",
      "me.onlineMeetings.transcripts.content.getContent conversations",
      "me.todo.lists.list own",
      "me.todo.lists.tasks.create own",
      "me.todo.lists.tasks.list own",
      "me.todo.lists.tasks.update own",
      "users.messages.update own",
    ]);
    expect(
      Object.keys(manifest.actions).toSorted(),
      "every tool is tested for scoping below"
    ).toStrictEqual(
      [
        ...Object.keys(mailboxInputs),
        ...Object.keys(driveInputs),
        ...Object.keys(siteInputs),
        ...Object.keys(planInputs),
        ...Object.keys(workbookInputs),
        "me.calendarView.list",
        "me.chats.list",
        "me.chats.messages.list",
        // Its scoping, the person's own drive alone, is tested with the
        // sync it carries (onedrive-declared-sync.test.ts).
        "me.drive.items.content.download",
        "me.drive.root.content.upload",
        // Scoped to its folder in outlook-mail-declared-sync.test.ts.
        "me.mailFolders.messages.list",
        "me.onenote.pages.get",
        "me.onenote.sections.list",
        "me.onenote.sections.pages.create",
        "me.onenote.sections.pages.list",
        "me.todo.lists.list",
        "me.todo.lists.tasks.create",
        "me.todo.lists.tasks.list",
        "me.onlineMeetings.transcripts.content.getContent",
        "me.todo.lists.tasks.update",
      ].toSorted()
    );
    expect(manifest.hosts).toStrictEqual(["graph.microsoft.com"]);
  });

  it("keeps a call for one mailbox out of every other, for every mail and calendar tool", async () => {
    const connection = await connected();
    // The capability is for invoices@; each call names ceo@, or a spelling
    // Graph would take for invoices@ but that isn't exactly it.
    await expect(
      refusalsFor(connection, mailboxInputs, "mailbox", invoices, [
        ceo,
        "Invoices@example.com",
        `${invoices} `,
      ])
    ).resolves.toStrictEqual(new Set(["connect.resource_out_of_scope"]));
    expect(graph.sent).toStrictEqual([]);
    // The same capability reads its own mailbox, and only its paths.
    await call(
      connection,
      "users.messages.list",
      { mailbox: invoices },
      { resource: invoices }
    );
    expect(graphPaths()).toStrictEqual([`${mailboxPath}/messages`]);
  });

  it("keeps a call for one drive out of every other", async () => {
    const connection = await connected();
    await expect(
      refusalsFor(connection, driveInputs, "drive", financeDrive, [
        personalDrive,
      ])
    ).resolves.toStrictEqual(new Set(["connect.resource_out_of_scope"]));
    expect(graph.sent).toStrictEqual([]);
  });

  it("keeps a call for one site out of every other", async () => {
    const connection = await connected();
    await expect(
      refusalsFor(connection, siteInputs, "site", financeSite, [
        hrSite,
        financeSite.toUpperCase(),
      ])
    ).resolves.toStrictEqual(new Set(["connect.resource_out_of_scope"]));
    expect(graph.sent).toStrictEqual([]);
  });

  it("keeps a call for one plan out of every other", async () => {
    const connection = await connected();
    await expect(
      refusalsFor(connection, planInputs, "plan", planIds.finance, [planIds.hr])
    ).resolves.toStrictEqual(new Set(["connect.resource_out_of_scope"]));
    expect(graph.sent).toStrictEqual([]);
  });

  it("keeps a call for one workbook out of every other", async () => {
    const connection = await connected();
    await expect(
      refusalsFor(
        connection,
        workbookInputs,
        "workbook",
        workbookIds.register,
        [workbookIds.other]
      )
    ).resolves.toStrictEqual(new Set(["connect.resource_out_of_scope"]));
    expect(graph.sent).toStrictEqual([]);
  });
});

/** Moves an email in the shared mailbox Invoices, as `connection`. */
const sharedMove = async (connection: Connection) =>
  await outcome(
    call(
      connection,
      "users.messages.move",
      {
        mailbox: invoices,
        message: messageId(invoices, 1),
        destinationId: "archive",
      },
      { resource: invoices, idempotencyKey: crypto.randomUUID() }
    )
  );

/**
 * How an App's read of the invoices mailbox ends when Graph refuses it,
 * the company having `classesOn` on.
 */
const refusedRead = async (
  connection: Connection,
  classesOn: readonly CompanyToolClass[]
) => {
  graph.failNext(403);
  return await outcome(
    callAs(
      appFor(connection.person.userId),
      {
        connectionId: connection.id,
        action: "users.messages.list",
        input: { mailbox: invoices },
        resource: invoices,
      },
      { classesOn }
    )
  );
};

describe("the Microsoft 365 connector's mail tools", () => {
  it("serves another account while Graph holds a send, without repeating the send on a 503", async () => {
    const sender = await connected();
    const reader = await connected();
    const { via, loads } = trackRunners();
    const mail = async (
      connection: Connection,
      action: "users.messages.list" | "users.sendMail"
    ) =>
      await callAs(
        agentFor(connection.person.userId),
        {
          connectionId: connection.id,
          action,
          input: { mailbox: invoices, ...mailboxInputs[action] },
          resource: invoices,
          ...(action === "users.sendMail"
            ? { idempotencyKey: "run-7:send" }
            : {}),
        },
        { mailboxes: [invoices] },
        via
      );
    let overlapping: unknown;
    graph.failWrite(503, undefined, async () => {
      overlapping = await outputOf(mail(reader, "users.messages.list"));
    });
    await expect(outcome(mail(sender, "users.sendMail"))).resolves.toBe(
      "connect.outcome_unknown"
    );
    const messages = {
      items: [{ id: messageId(invoices, 1) }, { id: messageId(invoices, 2) }],
    };
    expect(overlapping).toMatchObject(messages);
    await expect(
      outputOf(mail(sender, "users.messages.list"))
    ).resolves.toMatchObject(messages);
    const first = `Bearer ${await accessTokenFor(env, sender.id)}`;
    const second = `Bearer ${await accessTokenFor(env, reader.id)}`;
    expect(
      requests().map(({ method, path, headers }) => [
        method,
        path,
        headers.authorization,
      ])
    ).toStrictEqual([
      ["POST", `${mailboxPath}/sendMail`, first],
      ["GET", `${mailboxPath}/messages`, second],
      ["GET", `${mailboxPath}/messages`, first],
    ]);
    expect(loads()).toStrictEqual({ kept: 1, fresh: 1 });
  });

  it("list a mailbox's messages, newest first, with the IDs they came from", async () => {
    const connection = await connected();
    const token = await accessTokenFor(env, connection.id);
    const result = await resultOf(
      call(connection, "users.messages.list", { mailbox: invoices })
    );
    expect(result).toMatchObject({
      output: {
        items: [
          {
            id: messageId(invoices, 1),
            subject: "Invoice 2026-0041 from Northwind Supplies",
            from: {
              emailAddress: {
                name: "Northwind Billing",
                address: "billing@northwind.example.org",
              },
            },
            toRecipients: [
              { emailAddress: { name: "Invoices", address: invoices } },
            ],
            isRead: false,
            hasAttachments: true,
          },
          { id: messageId(invoices, 2) },
        ],
      },
      provenance: [messageId(invoices, 1), messageId(invoices, 2)],
    });
    expect(requests()).toMatchObject([
      {
        method: "GET",
        path: `${mailboxPath}/messages`,
        query: { $top: "25", $orderby: "receivedDateTime desc" },
        headers: { authorization: `Bearer ${token}` },
      },
    ]);
  });

  it("page through Graph's next link on their own route, never following it", async () => {
    const connection = await connected();
    const first = await outputOf(
      call(connection, "users.messages.list", { mailbox: invoices, top: 2 })
    );
    expect(first).toMatchObject({ next: "%24skip=2" });
    const { next } = z.object({ next: z.string() }).parse(first);
    await expect(
      outputOf(
        call(connection, "users.messages.list", {
          mailbox: invoices,
          top: 2,
          next,
        })
      )
    ).resolves.toMatchObject({
      items: [{ id: messageId(invoices, 3) }],
      next: null,
    });
    // Graph's link names `users('invoices%40example.com')`: not followed.
    expect(requests()[1]).toMatchObject({
      path: `${mailboxPath}/messages`,
      query: { $top: "2", $skip: "2" },
    });
    // A page is only a position: anything else in one is ignored, and one
    // without a position is refused.
    await call(connection, "users.messages.list", {
      mailbox: invoices,
      next: "%24skip=2&%24select=body",
    });
    expect(requests()[2]?.query.$select).not.toBe("body");
    await expect(
      toolError(
        call(connection, "users.messages.list", {
          mailbox: invoices,
          next: "$select=body",
        })
      )
    ).resolves.toMatchObject({ error: { code: "invalid" } });
  });

  it("search a folder, filter, but not both at once", async () => {
    const connection = await connected();
    await call(connection, "users.mailFolders.messages.list", {
      mailbox: invoices,
      folder: "inbox",
      search: "invoice 2026",
    });
    await call(connection, "users.messages.list", {
      mailbox: invoices,
      isRead: false,
    });
    const [searched, filtered] = requests();
    expect({ searched, filtered }).toMatchObject({
      searched: {
        path: `${mailboxPath}/mailFolders/inbox/messages`,
        query: { $search: '"invoice 2026"' },
      },
      filtered: {
        query: {
          $filter:
            "receivedDateTime ge 1900-01-01T00:00:00Z and isRead eq false",
          $orderby: "receivedDateTime desc",
        },
      },
    });
    // Search results come by relevance: no order is asked for.
    expect(searched?.query).not.toHaveProperty("$orderby");
    await expect(
      toolError(
        call(connection, "users.messages.list", {
          mailbox: invoices,
          search: "invoice",
          isRead: false,
        })
      )
    ).resolves.toMatchObject({ error: { code: "invalid" } });
    expect(graph.sent).toHaveLength(2);
  });

  it.each([
    [
      "a phrase and KQL",
      'from:billing received>=2026-09-01 ("14 January" OR "14/1")',
      String.raw`"from:billing received>=2026-09-01 (\"14 January\" OR \"14/1\")"`,
    ],
    [
      "a quote that would end the search and start another option",
      'x"&$filter=isRead eq true&$top=999&y="',
      String.raw`"x\"&$filter=isRead eq true&$top=999&y=\""`,
    ],
    [
      "a backslash that would undo a quote's escape",
      String.raw`x\" OR y\\`,
      String.raw`"x\\\" OR y\\\\"`,
    ],
  ])("search with %s, held inside its own quotes", async (_, search, sent) => {
    const connection = await connected();
    await call(connection, "users.messages.list", {
      mailbox: invoices,
      search,
      top: 5,
    });
    const [request] = requests();
    expect(request?.query).toMatchObject({ $search: sent, $top: "5" });
    expect(request?.query).not.toHaveProperty("$filter");
    expect(graph.sent).toHaveLength(1);
  });

  it("list the flagged messages only, each with its flag and conversation", async () => {
    const connection = await connected();
    await expect(
      outputOf(
        call(connection, "users.messages.list", {
          mailbox: invoices,
          flag: { flagStatus: "flagged" },
        })
      )
    ).resolves.toMatchObject({
      items: [
        {
          id: messageId(invoices, flaggedMessage),
          flag: { flagStatus: "flagged" },
          conversationId:
            "AAQkAGE1M2IyNGNmLTI5MTktNDUyZi1iOTVjLTc2ZjI5ZmNmZmQ2MwAQAC3Ym9A=",
        },
      ],
      next: null,
    });
    expect(requests()).toMatchObject([
      {
        path: `${mailboxPath}/messages`,
        query: {
          $filter:
            "receivedDateTime ge 1900-01-01T00:00:00Z and flag/flagStatus eq 'flagged'",
          $orderby: "receivedDateTime desc",
        },
      },
    ]);
    await expect(
      toolError(
        call(connection, "users.messages.list", {
          mailbox: invoices,
          search: "invoice",
          flag: { flagStatus: "flagged" },
        })
      )
    ).resolves.toMatchObject({ error: { code: "invalid" } });
    expect(graph.sent).toHaveLength(1);
  });

  it("read a conversation newest first, Sent Items included, so the last word shows who waits", async () => {
    const connection = await connected();
    const result = await resultOf(
      call(connection, "users.messages.list", {
        mailbox: invoices,
        conversationId: threadConversationId,
      })
    );
    const billing = {
      emailAddress: {
        name: "Northwind Billing",
        address: "billing@northwind.example.org",
      },
    };
    expect(result).toMatchObject({
      output: {
        items: [
          {
            id: messageId(invoices, 103),
            conversationId: threadConversationId,
            from: billing,
            isRead: false,
            uniqueBody: {
              contentType: "text",
              content: "Message 3 of the conversation about invoice 2026-0041.",
            },
          },
          {
            id: messageId(invoices, 102),
            from: { emailAddress: { address: invoices } },
            toRecipients: [billing],
          },
          { id: messageId(invoices, 101), from: billing },
        ],
        next: null,
      },
      provenance: [103, 102, 101].map((n) => messageId(invoices, n)),
    });
    // The whole mailbox, not a folder, so the person's own replies count;
    // each message's own text only, as text.
    expect(requests()).toMatchObject([
      {
        path: `${mailboxPath}/messages`,
        query: {
          $filter: `receivedDateTime ge 1900-01-01T00:00:00Z and conversationId eq '${threadConversationId}'`,
          $orderby: "receivedDateTime desc",
        },
        headers: { prefer: 'outlook.body-content-type="text"' },
      },
    ]);
    expect(requests()[0]?.query.$select?.split(",")).toContain("uniqueBody");
    // A conversation ID can't end the filter's string literal: refused
    // before anything goes out.
    await expect(
      toolError(
        call(connection, "users.messages.list", {
          mailbox: invoices,
          conversationId: "x' or isRead eq false or id eq 'y",
        })
      )
    ).resolves.toMatchObject({ error: { code: "invalid" } });
    expect(graph.sent).toHaveLength(1);
  });

  it("cut a long conversation to a page of its newest messages, and a long body to its bound", async () => {
    const connection = await connected();
    const output = z
      .object({
        items: z.array(
          z.object({
            id: z.string(),
            uniqueBody: z.object({ content: z.string() }),
          })
        ),
        next: z.string().nullable(),
      })
      .parse(
        await outputOf(
          call(connection, "users.messages.list", {
            mailbox: invoices,
            conversationId: longConversationId,
          })
        )
      );
    const bound = 25;
    expect(output.next).not.toBeNull();
    expect(output.items.map(({ id }) => id)).toStrictEqual(
      Array.from({ length: bound }, (_, at) =>
        messageId(invoices, 100 + longThreadLength - at)
      )
    );
    const [newest, ...rest] = output.items;
    // Cut before the emoji whose halves straddle the bound, never between them.
    expect({
      straddling: String.fromCodePoint(longBody.codePointAt(7999) ?? 0),
      body: newest?.uniqueBody.content,
    }).toStrictEqual({ straddling: "🧾", body: longBody.slice(0, 7999) });
    expect(
      rest.filter(({ uniqueBody }) => uniqueBody.content.length >= 7999)
    ).toStrictEqual([]);
  });

  it("get a message with its body as text, and its attachments' metadata", async () => {
    const connection = await connected();
    const result = await resultOf(
      call(connection, "users.messages.get", {
        mailbox: invoices,
        message: messageId(invoices, 1),
      })
    );
    expect(result).toMatchObject({
      output: {
        id: messageId(invoices, 1),
        body: {
          contentType: "text",
          content:
            "Dear customer,\r\n\r\nPlease find attached invoice 2026-0041 for EUR 1,250.00.\r\n",
        },
        attachments: [
          {
            "@odata.type": "#microsoft.graph.fileAttachment",
            id: pdfAttachmentId,
            name: "Invoice-2026-0041.pdf",
            contentType: "application/pdf",
            size: invoicePdf.byteLength,
          },
          {
            "@odata.type": "#microsoft.graph.itemAttachment",
            id: itemAttachmentId,
          },
        ],
      },
      provenance: [messageId(invoices, 1)],
    });
    // Its attachments come with it, without their content, in the one
    // request: no page of them is followed.
    expect(requests()).toMatchObject([
      {
        path: `${mailboxPath}/messages/${encodeURIComponent(messageId(invoices, 1))}`,
        query: {
          $expand: "attachments($select=id,name,contentType,size,isInline)",
        },
        headers: { prefer: 'outlook.body-content-type="text"' },
      },
    ]);
    expect(graph.sent).toHaveLength(1);
    await expect(
      toolError(
        call(connection, "users.messages.get", {
          mailbox: invoices,
          message: "AAMkUnknown=",
        })
      )
    ).resolves.toStrictEqual({
      error: {
        code: "not_found",
        message: "Microsoft 365 has no such item (ErrorItemNotFound)",
      },
    });
  });

  it("read a message's attachments with it, never paging through them", async () => {
    const connection = await connected();
    await outputOf(
      call(connection, "users.messages.get", {
        mailbox: invoices,
        message: messageId(invoices, endlessAttachments),
      })
    );
    expect(graphPaths()).toStrictEqual([
      `${mailboxPath}/messages/${encodeURIComponent(messageId(invoices, endlessAttachments))}`,
    ]);
  });

  it("read a file attachment as base64, and only a file", async () => {
    const connection = await connected();
    const input = {
      mailbox: invoices,
      message: messageId(invoices, 1),
      attachment: pdfAttachmentId,
    };
    await expect(
      resultOf(call(connection, "users.messages.attachments.get", input))
    ).resolves.toStrictEqual({
      output: {
        id: pdfAttachmentId,
        name: "Invoice-2026-0041.pdf",
        contentType: "application/pdf",
        size: invoicePdf.byteLength,
        encoding: "base64",
        content: pdfBase64,
      },
      provenance: [pdfAttachmentId],
    });
    const refusals = await Promise.all(
      [
        { ...input, as: "text" },
        { ...input, attachment: itemAttachmentId },
        { ...input, attachment: bigAttachmentId },
      ].map(
        async (each) =>
          await toolError(
            call(connection, "users.messages.attachments.get", each)
          )
      )
    );
    expect(refusals).toMatchObject([
      { error: { code: "not_text" } },
      { error: { code: "not_a_file" } },
      { error: { code: "too_large" } },
    ]);
    // Too large: refused on its size, before its content was fetched.
    const big = requests().filter(({ path }) =>
      path.endsWith(encodeURIComponent(bigAttachmentId))
    );
    expect(big).toMatchObject([
      { query: { $select: "id,name,contentType,size,isInline" } },
    ]);
  });

  it("move an email once for its idempotency key, to a folder of the person's own mailbox", async () => {
    const { connection, own, ownPath } = await connectedOwn();
    const move = async (destinationId: string, idempotencyKey: string) =>
      await outputOf(
        call(
          connection,
          "users.messages.move",
          { mailbox: own, message: messageId(own, 1), destinationId },
          { resource: own, idempotencyKey }
        )
      );
    const first = await move("archive", "run-7:move-invoice");
    expect(first).toStrictEqual({
      id: movedId(own, 1),
      parentFolderId: archiveFolderId,
    });
    await expect(move("archive", "run-7:move-invoice")).resolves.toStrictEqual(
      first
    );
    // The destination is looked up in the person's own mailbox, then the
    // root of its mail folders and the folders that delete what is moved
    // there, at once; the Archive is right under the root, so no more is
    // read, and the message is moved to the folder it names. The three are
    // compared by ID and name alone.
    const folder = { query: { $select: "id,displayName,parentFolderId" } };
    const known = { query: { $select: "id,displayName" } };
    expect(wellKnownSorted(requests())).toMatchObject([
      { method: "GET", path: `${ownPath}/mailFolders/archive`, ...folder },
      { method: "GET", path: `${ownPath}/mailFolders/deleteditems`, ...known },
      { method: "GET", path: `${ownPath}/mailFolders/junkemail`, ...known },
      {
        method: "GET",
        path: `${ownPath}/mailFolders/msgfolderroot`,
        ...known,
      },
      {
        method: "POST",
        path: `${ownPath}/messages/${encodeURIComponent(messageId(own, 1))}/move`,
        body: { destinationId: archiveFolderId },
      },
    ]);
    // Another mailbox's folder isn't one of this mailbox's: nothing moves.
    await expect(
      toolError(move(foreignFolderId, "run-7:move-away"))
    ).resolves.toMatchObject({ error: { code: "not_found" } });
    expect(writesOf("POST")).toHaveLength(1);
  });

  it("never move an email to a folder that deletes it, by its well-known name or its ID, or a folder in one", async () => {
    const { connection, own } = await connectedOwn();
    const move = async (destinationId: string) =>
      await toolError(
        call(
          connection,
          "users.messages.move",
          { mailbox: own, message: messageId(own, 1), destinationId },
          { resource: own, idempotencyKey: crypto.randomUUID() }
        )
      );
    const long = longFolderId;
    const destinations = [
      "deleteditems",
      "DeletedItems",
      // Graph reads a well-known name with spaces around it.
      " junkemail",
      folderIds.deletedItems,
      folderIds.junkEmail,
      // By the other form of their IDs, as a message's parentFolderId may
      // hold it: Graph answers in the form asked by, so only their name
      // right under the root tells them.
      long(folderIds.deletedItems),
      long(folderIds.junkEmail),
      // A folder deleted in Outlook, and one in Junk Email, in either form.
      folderIds.inDeletedItems,
      long(folderIds.inDeletedItems),
      folderIds.inJunkEmail,
      long(folderIds.inJunkEmail),
      // One whose parent is Deleted Items in the long form.
      folderIds.inDeletedItemsByLongId,
      // Outside the mailbox's mail folders: the recoverable items.
      "recoverableitemsdeletions",
      folderIds.deletions,
      folderIds.recoverableItems,
      folderIds.mailbox,
      // Right under the root, answered without a name: it can't be told
      // from Deleted Items or Junk Email.
      folderIds.unnamed,
      // The root itself, where an email is hidden from the person.
      "msgfolderroot",
      folderIds.root,
      // Too deep under the Inbox to be placed within the walk's limit.
      folderIds.deepest,
    ];
    const refusals = await Promise.all(destinations.map(move));
    const keepsNothing = {
      error: {
        code: "invalid",
        message:
          "An email is moved only to a folder that keeps it: never to Deleted Items, Junk Email or a folder in them, nor to one that can't be found among the mailbox's mail folders",
      },
    };
    expect(refusals).toStrictEqual(destinations.map(() => keepsNothing));
    expect(writesOf("POST")).toStrictEqual([]);
  });

  it("move no email when a folder the move checks against can't be read", async () => {
    const { connection, own } = await connectedOwn();
    // As a shared mailbox may refuse its well-known folders.
    graph.refuseFolder("msgfolderroot");
    await expect(
      toolError(
        call(
          connection,
          "users.messages.move",
          {
            mailbox: own,
            message: messageId(own, 1),
            destinationId: "archive",
          },
          { resource: own, idempotencyKey: crypto.randomUUID() }
        )
      )
    ).resolves.toMatchObject({ error: { code: "access_denied" } });
    expect(writesOf("POST")).toStrictEqual([]);
  });

  it("keeps a connection whose App's mail read was refused, unless its grant lacks a right of a class on", async () => {
    // A mail read is of Read company, off by default: connecting again
    // would give the same grant, so a 403 there is Graph's answer. Apps
    // and workflows aren't held to the classes, so they reach it.
    const byDefault = await connected();
    const readCompanyOn = await connected();
    expect({
      byDefault: await refusedRead(byDefault, classesNow.classes),
      againByDefault: await refusedRead(byDefault, classesNow.classes),
      readCompanyOn: await refusedRead(readCompanyOn, [
        ...classesNow.classes,
        "read-company",
      ]),
      standing: {
        byDefault: await standingOf(byDefault),
        readCompanyOn: await standingOf(readCompanyOn),
      },
    }).toStrictEqual({
      byDefault: "connect.action_failed",
      againByDefault: "connect.action_failed",
      readCompanyOn: "connect.connection_inactive",
      standing: {
        byDefault: { status: "active", tokens: true },
        readCompanyOn: { status: "needs_reauth", tokens: false },
      },
    });
  });

  it("answers a refusal on a shared mailbox as Graph's, keeping a connection whose grant lacks a shared mailbox's rights", async () => {
    // Consented while no mailbox was pointed at: its grant holds a move's
    // class, Change own, but not Mail.ReadWrite.Shared, and connecting
    // again would give the same grant. Pointing at a mailbox is what asks
    // for those rights (class-rights.test.ts).
    graph.refuseFolder("msgfolderroot");
    const connection = await connected();
    expect({
      refused: await sharedMove(connection),
      again: await sharedMove(connection),
      standing: await standingOf(connection),
    }).toStrictEqual({
      refused: "connect.action_failed",
      again: "connect.action_failed",
      standing: { status: "active", tokens: true },
    });
  });

  it("move an email to a folder nested in the mail folders, or one named by its well-known name", async () => {
    const { connection, own, ownPath } = await connectedOwn();
    const move = async (destinationId: string) =>
      await outcome(
        call(
          connection,
          "users.messages.move",
          { mailbox: own, message: messageId(own, 1), destinationId },
          { resource: own, idempotencyKey: crypto.randomUUID() }
        )
      );
    await expect(move(folderIds.invoices2026)).resolves.toBe("ok");
    // Inbox, then Invoices, then 2026: the folders above it are read one by
    // one, up to the Inbox, which is right under the root.
    const folder = (id: string) =>
      `${ownPath}/mailFolders/${encodeURIComponent(id)}`;
    expect(wellKnownSorted(requests()).map(({ path }) => path)).toStrictEqual([
      folder(folderIds.invoices2026),
      folder("deleteditems"),
      folder("junkemail"),
      folder("msgfolderroot"),
      folder(folderIds.invoices),
      folder(folderIds.inbox),
      `${ownPath}/messages/${encodeURIComponent(messageId(own, 1))}/move`,
    ]);
    const allowed = [
      "inbox",
      "Archive",
      // One of the person's own, right under the root.
      folderIds.projects,
      // Named "Deleted Items", but in the Inbox: not the one Outlook empties.
      folderIds.deletedItemsInInbox,
      // The deepest the walk places, eight under the Inbox.
      folderIds.deep,
    ];
    await expect(Promise.all(allowed.map(move))).resolves.toStrictEqual(
      allowed.map(() => "ok")
    );
    expect(writesOf("POST")).toHaveLength(allowed.length + 1);
  });

  it("move an email only when it and its folder are the ones the card shows", async () => {
    const { connection, own } = await connectedOwn();
    const move = async (shown: Input, idempotencyKey: string) =>
      await outcome(
        call(
          connection,
          "users.messages.move",
          {
            mailbox: own,
            message: messageId(own, 1),
            destinationId: "archive",
            ...shown,
          },
          { resource: own, idempotencyKey }
        )
      );
    const outcomes = [
      await move({ from: "someone@example.org" }, "run-7:move-from"),
      await move({ subject: "Invoice 2026-0042" }, "run-7:move-subject"),
      await move({ folderName: "Deleted Items" }, "run-7:move-folder"),
      // As Graph has them, the sender in any case: it moves.
      await move(
        {
          from: "Billing@Northwind.example.org",
          subject: invoiceSubject,
          folderName: "Archive",
        },
        "run-7:move-shown"
      ),
    ];
    expect(outcomes).toStrictEqual([
      "connect.action_failed",
      "connect.action_failed",
      "connect.action_failed",
      "ok",
    ]);
    expect(writesOf("POST")).toHaveLength(1);
  });

  it("flag an email in the person's own mailbox, checked against the card first", async () => {
    const { connection, own, ownPath } = await connectedOwn();
    await expect(
      outputOf(
        call(
          connection,
          "users.messages.update",
          { mailbox: own, ...shownEmail(own), flag: { flagStatus: "flagged" } },
          { resource: own, idempotencyKey: "run-3:flag" }
        )
      )
    ).resolves.toStrictEqual({
      id: messageId(own, 1),
      flag: { flagStatus: "flagged" },
      categories: [],
    });
    const path = `${ownPath}/messages/${encodeURIComponent(messageId(own, 1))}`;
    expect(requests()).toMatchObject([
      { method: "GET", path, query: { $select: "id,from,subject" } },
      {
        method: "PATCH",
        path,
        body: { flag: { flagStatus: "flagged" } },
      },
    ]);
  });

  it("set a flag of unknown outcome again once its call can no longer be out: it sets the same flag", async () => {
    const { connection, own } = await connectedOwn();
    const complete = async () =>
      await outcome(
        call(
          connection,
          "users.messages.update",
          {
            mailbox: own,
            ...shownEmail(own),
            flag: { flagStatus: "complete" },
          },
          { resource: own, idempotencyKey: "run-3:complete" }
        )
      );
    graph.loseWriteAnswer();
    const lost = await complete();
    const early = await complete();
    await claimedAgo(connection);
    const recovered = await complete();
    const patches = writesOf("PATCH").map(({ body }) => JSON.stringify(body));
    expect({ lost, early, recovered, patches }).toStrictEqual({
      lost: "connect.outcome_unknown",
      early: "connect.outcome_unknown",
      recovered: "ok",
      patches: Array.from({ length: 2 }, () =>
        JSON.stringify({ flag: { flagStatus: "complete" } })
      ),
    });
  });

  // "Waiting on others" is on the second page of the person's categories.
  it("set an email's categories to exactly those asked, and the same again when its answer was lost", async () => {
    const { connection, own } = await connectedOwn();
    const categorise = async (idempotencyKey: string) =>
      await outcome(
        call(
          connection,
          "users.messages.update",
          {
            mailbox: own,
            ...shownEmail(own),
            categories: ["Finance", "Waiting on others", "Finance"],
          },
          { resource: own, idempotencyKey }
        )
      );
    await expect(categorise("run-3:categorise")).resolves.toBe("ok");
    graph.loseWriteAnswer();
    const lost = await categorise("run-3:categorise-again");
    await claimedAgo(connection);
    const recovered = await categorise("run-3:categorise-again");
    const patches = writesOf("PATCH").map(({ body }) => JSON.stringify(body));
    expect({ lost, recovered, patches }).toStrictEqual({
      lost: "connect.outcome_unknown",
      recovered: "ok",
      patches: Array.from({ length: 3 }, () =>
        JSON.stringify({ categories: ["Finance", "Waiting on others"] })
      ),
    });
  });

  it("refuse a category the person doesn't have, before anything changes", async () => {
    const { connection, own, ownPath } = await connectedOwn();
    await expect(
      toolError(
        call(
          connection,
          "users.messages.update",
          {
            mailbox: own,
            ...shownEmail(own),
            categories: ["Finance", "Board only"],
          },
          { resource: own, idempotencyKey: "run-3:new-category" }
        )
      )
    ).resolves.toMatchObject({ error: { code: "invalid" } });
    // Every page of their categories was read, the next on the tool's own
    // route, before it was refused.
    const categories = `${ownPath}/outlook/masterCategories`;
    expect(requests()).toMatchObject([
      { method: "GET", path: categories },
      {
        method: "GET",
        path: categories,
        query: { $skiptoken: categoriesSkipToken },
      },
    ]);
    expect(graph.writesDone()).toBe(0);
  });

  it("categorise no email of a shared mailbox, whose categories Graph can't read for the person", async () => {
    const connection = await connected();
    const update = async (change: Input) =>
      await toolError(
        call(
          connection,
          "users.messages.update",
          { mailbox: invoices, ...shownEmail(invoices), ...change },
          { resource: invoices, idempotencyKey: crypto.randomUUID() }
        )
      );
    await expect(update({ categories: ["Finance"] })).resolves.toStrictEqual({
      error: {
        code: "invalid",
        message:
          "Categories can be set only in the connection's own mailbox: Microsoft doesn't let Grasp read a shared mailbox's categories. A flag, or clearing its categories, works",
      },
    });
    // Neither its categories read nor the email changed.
    expect(
      requests().filter(({ path }) => path.includes("/outlook/"))
    ).toStrictEqual([]);
    expect(graph.writesDone()).toBe(0);
  });

  it("flag or categorise only an email that is the one the card shows", async () => {
    const { connection, own } = await connectedOwn();
    const shown = [
      { from: "someone@example.org" },
      { subject: "Invoice 2026-0042 from Northwind Supplies" },
      { subject: "invoice 2026-0041 from northwind supplies" },
    ];
    const outcomes = await Promise.all(
      shown.flatMap((differs) => [
        outcome(
          call(
            connection,
            "users.messages.update",
            {
              mailbox: own,
              ...shownEmail(own),
              ...differs,
              flag: { flagStatus: "flagged" },
            },
            { resource: own, idempotencyKey: crypto.randomUUID() }
          )
        ),
        outcome(
          call(
            connection,
            "users.messages.update",
            {
              mailbox: own,
              ...shownEmail(own),
              ...differs,
              categories: ["Finance"],
            },
            { resource: own, idempotencyKey: crypto.randomUUID() }
          )
        ),
      ])
    );
    expect(new Set(outcomes)).toStrictEqual(new Set(["connect.action_failed"]));
    expect(graph.writesDone()).toBe(0);
  });

  it("send mail from a shared mailbox", async () => {
    const connection = await connected();
    const token = await accessTokenFor(env, connection.id);
    await expect(
      outputOf(
        call(
          connection,
          "users.sendMail",
          {
            mailbox: invoices,
            message: {
              subject: "Payment of invoice 2026-0041",
              body: { content: "Paid today." },
              toRecipients: recipientsOf("billing@northwind.example.org"),
              ccRecipients: recipientsOf("controller@example.com"),
            },
          },
          { resource: invoices, idempotencyKey: "run-7:send-receipt" }
        )
      )
    ).resolves.toStrictEqual({});
    expect(requests()).toMatchObject([
      {
        method: "POST",
        path: `${mailboxPath}/sendMail`,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: {
          message: {
            subject: "Payment of invoice 2026-0041",
            body: { contentType: "text", content: "Paid today." },
            toRecipients: [
              { emailAddress: { address: "billing@northwind.example.org" } },
            ],
            ccRecipients: [
              { emailAddress: { address: "controller@example.com" } },
            ],
            bccRecipients: [],
            replyTo: [],
          },
          saveToSentItems: true,
        },
      },
    ]);
  });

  it("send and draft a workflow run's mail with its stamp as a header, which no call without one carries", async () => {
    const connection = await connected();
    const stamp = "5a".repeat(16);
    const mail = {
      mailbox: invoices,
      subject: "Payment of invoice 2026-0041",
      body: { content: "Paid today." },
      toRecipients: recipientsOf("billing@northwind.example.org"),
    };
    const { mailbox, ...message } = mail;
    const sent = { mailbox, message };
    await call(connection, "users.sendMail", sent, {
      resource: invoices,
      idempotencyKey: "run-7:send-stamped",
      stamp,
    });
    await call(connection, "users.messages.create", mail, {
      resource: invoices,
      idempotencyKey: "run-7:draft-stamped",
      stamp,
    });
    await call(connection, "users.sendMail", sent, {
      resource: invoices,
      idempotencyKey: "run-7:send-plain",
    });

    expect(
      requests()
        .filter(({ method }) => method === "POST")
        .map(({ body }) => headersOf(body))
    ).toStrictEqual([
      [{ name: "X-Grasp-Stamp", value: stamp }],
      [{ name: "X-Grasp-Stamp", value: stamp }],
      null,
    ]);
  });

  it("create a draft", async () => {
    const connection = await connected();
    await expect(
      outputOf(
        call(
          connection,
          "users.messages.create",
          {
            mailbox: invoices,
            subject: "Question about invoice 2026-0041",
            body: {
              contentType: "html",
              content: "<p>Could you send the order number?</p>",
            },
            toRecipients: recipientsOf("billing@northwind.example.org"),
          },
          { idempotencyKey: "run-7:draft" }
        )
      )
    ).resolves.toMatchObject({ id: messageId(invoices, 9) });
    expect(requests()).toMatchObject([
      {
        method: "POST",
        path: `${mailboxPath}/messages`,
        body: {
          subject: "Question about invoice 2026-0041",
          body: { contentType: "html" },
        },
      },
    ]);
  });
});

describe("the Microsoft 365 connector's reply drafts", () => {
  const sender = "billing@northwind.example.org";
  const reply = {
    mailbox: invoices,
    message: messageId(invoices, 1),
    subject: "RE: Invoice 2026-0041 from Northwind Supplies",
    comment: "Hi Ann & Bo,\n\nWe'll pay:\n  - <2026-0041> this week.",
    toRecipients: recipientsOf(sender),
  };
  const replyPath = `${mailboxPath}/messages/${encodeURIComponent(messageId(invoices, 1))}`;
  const made = replyDraft(invoices, 1, reply.subject);
  const drafted = {
    id: made.id,
    conversationId: made.conversationId,
    webLink: made.webLink,
  };

  it("draft a reply to a message's sender in its conversation, and never send it", async () => {
    const connection = await connected();
    await expect(
      outputOf(draftReply(connection, reply, "run-8:reply"))
    ).resolves.toStrictEqual(drafted);
    // The message replied to is read in the bound mailbox, then the draft
    // made with the recipients and subject the call holds, the person's
    // text above the quoted message, as HTML, which is how Graph takes it.
    expect(requests()).toMatchObject([
      { method: "GET", path: replyPath },
      {
        method: "POST",
        path: `${replyPath}/createReply`,
        body: {
          comment:
            "Hi Ann &amp; Bo,<br><br>We'll pay:<br>&nbsp; - &lt;2026-0041&gt; this week.",
          message: {
            subject: reply.subject,
            toRecipients: [{ emailAddress: { address: sender } }],
            ccRecipients: [],
          },
        },
      },
    ]);
    // Its only write makes a draft: no call of it can send.
    expect(
      manifest.actions["users.messages.createReply"]?.routes
        .filter(({ method }) => method !== "GET")
        .map(({ path }) => path)
    ).toStrictEqual(["/v1.0/users/{mailbox}/messages/{message}/createReply"]);
  });

  it("reply to the message's other recipients only when replying to all, and to no one else", async () => {
    const connection = await connected();
    const refusals = await Promise.all(
      [
        {
          ...reply,
          toRecipients: recipientsOf("someone@elsewhere.example.com"),
        },
        { ...reply, toRecipients: recipientsOf(sender, invoices) },
        { ...reply, ccRecipients: recipientsOf(invoices) },
        {
          ...reply,
          replyAll: true,
          ccRecipients: recipientsOf("someone@elsewhere.example.com"),
        },
      ].map(
        async (input, index) =>
          await toolError(
            draftReply(connection, input, `run-8:refused-${index}`)
          )
      )
    );
    expect(refusals).toMatchObject(
      Array.from({ length: 4 }, () => ({ error: { code: "invalid" } }))
    );
    expect(writes()).toStrictEqual([]);
    // Replying to all, the message's To may be on it, in any case.
    await outputOf(
      draftReply(
        connection,
        {
          ...reply,
          replyAll: true,
          toRecipients: recipientsOf("Billing@Northwind.example.org"),
          ccRecipients: recipientsOf(invoices),
        },
        "run-8:reply-all"
      )
    );
    expect(writes()).toMatchObject([
      {
        path: `${replyPath}/createReply`,
        body: {
          message: {
            toRecipients: [
              { emailAddress: { address: "Billing@Northwind.example.org" } },
            ],
            ccRecipients: [{ emailAddress: { address: invoices } }],
          },
        },
      },
    ]);
  });

  it("reply to the address a message asks replies to go to, and to all with its Cc", async () => {
    const connection = await connected();
    const second = {
      ...reply,
      message: messageId(invoices, 2),
      toRecipients: recipientsOf("accounts@northwind.example.org"),
    };
    // Its Cc is someone the message was only copied to: not a reply's.
    await expect(
      toolError(
        draftReply(
          connection,
          { ...second, toRecipients: recipientsOf("controller@example.com") },
          "run-8:cc-only"
        )
      )
    ).resolves.toMatchObject({ error: { code: "invalid" } });
    await outputOf(draftReply(connection, second, "run-8:reply-to"));
    await outputOf(
      draftReply(
        connection,
        {
          ...second,
          replyAll: true,
          ccRecipients: recipientsOf("controller@example.com"),
        },
        "run-8:reply-all-cc"
      )
    );
    const secondPath = `${mailboxPath}/messages/${encodeURIComponent(messageId(invoices, 2))}`;
    expect(writes()).toMatchObject([
      {
        path: `${secondPath}/createReply`,
        body: {
          message: {
            toRecipients: [
              { emailAddress: { address: "accounts@northwind.example.org" } },
            ],
            ccRecipients: [],
          },
        },
      },
      {
        path: `${secondPath}/createReply`,
        body: {
          message: {
            toRecipients: [
              { emailAddress: { address: "accounts@northwind.example.org" } },
            ],
            ccRecipients: [
              { emailAddress: { address: "controller@example.com" } },
            ],
          },
        },
      },
    ]);
  });

  it("send a reply in its conversation to people on the message it answers alone, holding what was written and nothing else", async () => {
    const connection = await connected();
    const sent = {
      mailbox: invoices,
      message: messageId(invoices, 1),
      body: "Paid today.\n\nKind regards",
      toRecipients: recipientsOf(sender),
    };
    const sendReply = async (input: Parameters<typeof call>[2], key: string) =>
      await outcome(
        call(connection, "users.messages.reply", input, {
          resource: invoices,
          idempotencyKey: key,
        })
      );
    await expect(
      toolError(
        call(
          connection,
          "users.messages.reply",
          {
            ...sent,
            bccRecipients: recipientsOf("someone@elsewhere.example.com"),
          },
          { resource: invoices, idempotencyKey: "run-8:sent-stranger" }
        )
      )
    ).resolves.toMatchObject({ error: { code: "invalid" } });
    expect(writes()).toStrictEqual([]);

    await expect(sendReply(sent, "run-8:sent")).resolves.toBe("ok");
    // Pressed twice: the same call, under its key, goes out once.
    await expect(sendReply(sent, "run-8:sent")).resolves.toBe("ok");

    expect(writes()).toMatchObject([
      {
        path: `${replyPath}/reply`,
        headers: { "content-type": "application/json" },
        body: {
          message: {
            body: { contentType: "text", content: sent.body },
            toRecipients: [{ emailAddress: { address: sender } }],
            ccRecipients: [],
            bccRecipients: [],
          },
        },
      },
    ]);
  });

  it("validates every file before sending a single threaded reply with its attachments", async () => {
    const connection = await connected();
    const files = [
      await attach('Résumé "mars".txt', "text/plain", "Payé"),
      await attach(
        "invoice.pdf",
        "application/pdf",
        Uint8Array.from({ length: 256 }, (_, index) => index)
      ),
    ];
    const input = {
      mailbox: invoices,
      message: messageId(invoices, 1),
      body: "Attached.",
      toRecipients: recipientsOf(sender),
      replyAll: true,
      ccRecipients: recipientsOf(invoices),
      attachments: files.map(({ entry }) => entry),
    };
    await expect(
      outcome(
        call(connection, "users.messages.reply", input, {
          resource: invoices,
          idempotencyKey: "missing-file",
        })
      )
    ).resolves.toBe("connect.invalid");
    expect(writes()).toStrictEqual([]);
    await outputOf(
      call(connection, "users.messages.reply", input, {
        resource: invoices,
        idempotencyKey: "reply-file",
        attachments: bytesOf(files),
      })
    );
    expect(writes()).toMatchObject([
      { path: `${replyPath}/reply`, headers: { "content-type": "text/plain" } },
    ]);
    const [mail] = graph.mimeReplies;
    expect({ ...mail, text: mail?.text?.trimEnd() }).toMatchObject({
      text: input.body,
      from: { address: invoices },
      to: [{ address: sender }],
      cc: [{ address: invoices }],
      subject: `Re: ${invoiceSubject}`,
      inReplyTo: "<AM0PR07MB4411@eurprd07.prod.outlook.com>",
    });
    expect(
      mail?.attachments.map(({ filename, mimeType, content }) => ({
        filename,
        mimeType,
        content,
      }))
    ).toStrictEqual(
      files.map(({ entry, bytes }) => ({
        filename: entry.name,
        mimeType: entry.type,
        content: bytes.buffer,
      }))
    );
  });

  it("keeps a Unicode subject in one header and refuses an unsafe parent ID or unconfirmed sender", async () => {
    const connection = await connected();
    const file = await attach("notes.txt", "text/plain", "Paid");
    const send = async (n: number, to = sender) =>
      await call(
        connection,
        "users.messages.reply",
        {
          mailbox: invoices,
          message: messageId(invoices, n),
          body: "Attached.",
          toRecipients: recipientsOf(to),
          attachments: [file.entry],
        },
        {
          resource: invoices,
          idempotencyKey: `mime-${n}`,
          attachments: bytesOf([file]),
        }
      );
    await expect(toolError(send(8))).resolves.toMatchObject({
      error: { code: "invalid" },
    });
    await expect(
      toolError(send(2, "accounts@northwind.example.org"))
    ).resolves.toMatchObject({ error: { code: "invalid" } });
    await outputOf(send(7));
    expect(writes()).toHaveLength(1);
    expect(graph.mimeReplies[0]?.subject).toBe(
      "RE: Résumé Bcc: other@example.org"
    );
    expect(graph.mimeReplies[0]?.bcc).toBeUndefined();
  });

  it("find a reply draft whose answer was lost, and never make it twice", async () => {
    const connection = await connected();
    graph.loseWriteAnswer();
    await expect(
      outcome(draftReply(connection, reply, "run-8:reply-lost"))
    ).resolves.toBe("connect.outcome_unknown");
    await claimedAgo(connection);
    const found = await outputOf(
      draftReply(connection, reply, "run-8:reply-lost")
    );
    const repeat = await outputOf(
      draftReply(connection, reply, "run-8:reply-lost")
    );
    // The draft found by its key is the one the lost answer made.
    expect(found).toMatchObject({ id: drafted.id });
    expect({
      repeat,
      writesDone: graph.writesDone(),
      writes: writes().length,
    }).toStrictEqual({ repeat: found, writesDone: 1, writes: 1 });
  });
});

/** A token answer's `scope` without `rights`, as a renewal may list it. */
const without = (scope: string, ...rights: string[]): string =>
  scope
    .split(" ")
    .filter((right) => !rights.includes(right))
    .join(" ");

/** A token answer's `scope` with each right `from` named `to` instead. */
const renamed = (scope: string, from: string, to: string): string =>
  scope
    .split(" ")
    .map((right) => (right === from ? to : right))
    .join(" ");

/** The sign-in's rights, which a token answer may leave out. */
const signInRights = ["openid", "profile", "email", "offline_access"];

/** `scope` with each right but the OpenID ones named by Graph's URI. */
const prefixed = (scope: string): string =>
  scope
    .split(" ")
    .map((right) =>
      signInRights.includes(right)
        ? right
        : `https://graph.microsoft.com/${right}`
    )
    .join(" ");

/** The details of the events that marked `connectionId` for connecting again. */
const marksOf = async (connectionId: string) => {
  const events = await audit.events();
  return events
    .filter(
      ({ action, target }) =>
        action === "connection.needs_reauth" && target?.id === connectionId
    )
    .map(({ detail }) => detail);
};

/**
 * Someone's connection with the company having `classes` on, with
 * shared mailboxes' rights where `sharedMailbox`, and their own mailbox.
 */
const connectedWith = async (
  classes: CompanyToolClass[],
  sharedMailbox = false
) => {
  const person = someone();
  const id = await connectAccount(providers, person, ownAccount(person), {
    classes,
    sharedMailbox,
  });
  return { connection: { id, person }, own: person.email };
};

/**
 * How a renewal whose answer lists `granted` (its `scope`; null for none)
 * leaves `connection`: how a read of `mailbox` ends after it, its
 * standing, the grant connect keeps, and the events that marked it.
 */
const renewedWith = async (
  { connection, own }: { connection: Connection; own: string },
  granted: (before: string) => string | null
) => {
  const before = (await grantedScopesOf(env, connection.id)) ?? "";
  const answered = granted(before);
  providers.state.refreshGranted = answered;
  await expire(connection);
  const read = await outcome(
    call(connection, "users.messages.list", { mailbox: own })
  );
  return {
    read,
    ...(await standingOf(connection)),
    kept: await grantedScopesOf(env, connection.id),
    before,
    answered,
    marks: await marksOf(connection.id),
  };
};

/** Each of `renewals`, on its own new connection from `connect`, one after another. */
const eachRenewed = async <Shape>(
  renewals: Record<string, (before: string) => string | null>,
  pick: (renewed: Awaited<ReturnType<typeof renewedWith>>) => Shape,
  connect: () => Promise<{ connection: Connection; own: string }> = connectedOwn
): Promise<Record<string, Shape>> => {
  const outcomes: Record<string, Shape> = {};
  for (const [name, renewal] of Object.entries(renewals)) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time: each sets the fake provider's one answer
    outcomes[name] = pick(await renewedWith(await connect(), renewal));
  }
  return outcomes;
};

/** A renewal as kept: how it ends, and whether connect keeps what it answered. */
const asAnswered = ({
  read,
  status,
  tokens,
  kept,
  answered,
  marks,
}: Awaited<ReturnType<typeof renewedWith>>) => ({
  read,
  status,
  tokens,
  keptAsAnswered: kept === answered,
  marks,
});

/** `shape` for each of `names`. */
const each = <Shape>(names: string[], shape: Shape): Record<string, Shape> =>
  Object.fromEntries(names.map((name) => [name, shape]));

describe("a Microsoft 365 connection's renewal", () => {
  it("keeps the connection whatever way its answer names the rights it held: order, case, repeats, Graph's URI, the sign-in's left out, a wider right, more besides, or a right the connector no longer asks for", async () => {
    const renewals = {
      asHeld: (before: string) => before,
      reordered: (before: string) => before.split(" ").toReversed().join(" "),
      upperCase: (before: string) => before.toUpperCase(),
      repeated: (before: string) => `${before} ${before}`,
      uri: prefixed,
      signInLeftOut: (before: string) =>
        without(before, ...signInRights, "User.Read"),
      narrowerToo: (before: string) => `${before} Mail.Read Calendars.Read`,
      gained: (before: string) => `${before} Chat.Read`,
    };
    const outcomes = await eachRenewed(renewals, asAnswered);
    // Read own alone holds Mail.Read; a renewal that names the wider
    // Mail.ReadWrite instead still holds it.
    const wider = await eachRenewed(
      { wider: (before) => renamed(before, "Mail.Read", "Mail.ReadWrite") },
      asAnswered,
      async () => await connectedWith(["read-own"])
    );
    // A right the grant held that the connector no longer asks for, as
    // connect kept it for a connection made when it did: its renewal
    // without it loses nothing a consent would give.
    const undeclared = await eachRenewed(
      { undeclared: (before) => without(before, "Contacts.Read") },
      asAnswered,
      async () => {
        const made = await connectedOwn();
        const granted = (await grantedScopesOf(env, made.connection.id)) ?? "";
        await drizzle(env.DB)
          .update(connectionTokens)
          .set({ grantedScopes: `${granted} Contacts.Read` })
          .where(eq(connectionTokens.connectionId, made.connection.id));
        return made;
      }
    );
    expect({ ...outcomes, ...wider, ...undeclared }).toStrictEqual(
      each([...Object.keys(renewals), "wider", "undeclared"], {
        read: "ok",
        status: "active",
        tokens: true,
        keptAsAnswered: true,
        marks: [],
      })
    );
  });

  it("keeps the connection and the grant it held when its answer names none: no scope, a blank or malformed one, or .default", async () => {
    const renewals = {
      unsaid: () => null,
      blank: () => "",
      spaces: () => "   ",
      // RFC 6749 §3.3 puts one space between rights: connect reads any
      // other answer as none.
      doubleSpaced: (before: string) => before.split(" ").join("  "),
      dotDefault: () => "https://graph.microsoft.com/.default",
      dotDefaultAmongSignIn: () =>
        "openid offline_access https://graph.microsoft.com/.default",
    };
    const outcomes = await eachRenewed(
      renewals,
      ({ read, status, tokens, kept, before, marks }) => ({
        read,
        status,
        tokens,
        keptAsBefore: kept === before,
        marks,
      })
    );
    expect(outcomes).toStrictEqual(
      each(Object.keys(renewals), {
        read: "ok",
        status: "active",
        tokens: true,
        keptAsBefore: true,
        marks: [],
      })
    );
  });

  it("marks the connection, once, when its answer holds less than it held, however it names the rest", async () => {
    const renewals = {
      mailLost: (before: string) => without(before, "Mail.ReadWrite"),
      mailWriteNarrowed: (before: string) =>
        renamed(before, "Mail.ReadWrite", "Mail.Read"),
      calendarLostUnderUri: (before: string) =>
        without(
          prefixed(before),
          "https://graph.microsoft.com/Calendars.ReadWrite"
        ),
      filesLostUpperCase: (before: string) =>
        without(before.toUpperCase(), "FILES.READWRITE.ALL"),
    };
    const outcomes = await eachRenewed(
      renewals,
      ({ read, status, tokens, kept, marks }) => ({
        read,
        status,
        tokens,
        kept,
        marks,
      })
    );
    expect(outcomes).toStrictEqual(
      each(Object.keys(renewals), {
        read: "connect.connection_inactive",
        status: "needs_reauth",
        tokens: false,
        kept: null,
        marks: [{ provider: "microsoft", reason: "scopes_changed" }],
      })
    );
  });

  it("asks a person to connect again, once, when it comes back without their own mail's rights, and connecting again fixes it", async () => {
    const { connection, own } = await connectedOwn();
    const before = (await grantedScopesOf(env, connection.id)) ?? "";
    providers.state.refreshGranted = without(
      before,
      "Mail.Read",
      "Mail.ReadWrite"
    );
    await expire(connection);
    const read = async () =>
      await outcome(call(connection, "users.messages.list", { mailbox: own }));
    const refused = { first: await read(), again: await read() };
    const sentToMail = graphPaths().filter((path) =>
      path.endsWith("/messages")
    );
    const marked = await marksOf(connection.id);
    providers.state.refreshGranted = undefined;
    const reconnected = await connectAccount(
      providers,
      connection.person,
      ownAccount(connection.person)
    );
    const afterwards = await read();
    // A later renewal that holds the same keeps it.
    await expire(connection);
    expect({
      refused,
      sentToMail,
      marked,
      reconnected,
      afterwards,
      renewedAfterwards: await read(),
      standing: await standingOf(connection),
      marks: await marksOf(connection.id),
    }).toStrictEqual({
      refused: {
        first: "connect.connection_inactive",
        again: "connect.connection_inactive",
      },
      sentToMail: [],
      marked: [{ provider: "microsoft", reason: "scopes_changed" }],
      reconnected: connection.id,
      afterwards: "ok",
      renewedAfterwards: "ok",
      standing: { status: "active", tokens: true },
      marks: [{ provider: "microsoft", reason: "scopes_changed" }],
    });
  });

  it("asks a person to connect again, once, when it comes back without a shared mailbox's rights, and connecting again fixes it", async () => {
    const { connection } = await connectedWith(classesNow.classes, true);
    const before = (await grantedScopesOf(env, connection.id)) ?? "";
    providers.state.refreshGranted = without(before, "Mail.ReadWrite.Shared");
    await expire(connection);
    const read = async () =>
      await outcome(
        callAs(appFor(connection.person.userId), {
          connectionId: connection.id,
          action: "users.messages.list",
          input: { mailbox: invoices },
          resource: invoices,
        })
      );
    const refused = { first: await read(), again: await read() };
    const marked = await marksOf(connection.id);
    providers.state.refreshGranted = undefined;
    await connectAccount(
      providers,
      connection.person,
      ownAccount(connection.person),
      { classes: classesNow.classes, sharedMailbox: true }
    );
    expect({
      heldBefore: before.split(" ").includes("Mail.ReadWrite.Shared"),
      refused,
      marked,
      afterwards: await read(),
      standing: await standingOf(connection),
    }).toStrictEqual({
      heldBefore: true,
      refused: {
        first: "connect.connection_inactive",
        again: "connect.connection_inactive",
      },
      marked: [{ provider: "microsoft", reason: "scopes_changed" }],
      afterwards: "ok",
      standing: { status: "active", tokens: true },
    });
  });
});
