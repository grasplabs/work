import { signCapability } from "@grasp-os/shared/capability";
import { env, exports } from "cloudflare:workers";
import {
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import {
  agentFor,
  callAs,
  chatOrigin,
  choose,
  classesNow,
  connectAccount,
  mailboxAccount,
  outcome,
  someone,
} from "./connect.ts";
import { planIds } from "./fixtures/graph-apps.ts";
import {
  ceo,
  invoices,
  messageId,
  spoofedId,
  todoListIds,
} from "./fixtures/graph.ts";
import {
  audit,
  connected,
  connectedOwn,
  graph,
  graphPaths,
  listAs,
  mailboxPath,
  providers,
  requests,
  taskIdOf,
} from "./microsoft-365-harness.ts";
import {
  callTool as call,
  callToolAsApp,
  claimedAgo,
  outputOf,
  toolError,
} from "./tool-calls.ts";
import type { Connection, Input } from "./tool-calls.ts";

const tasksRead = () =>
  graphPaths().filter((path) => path.endsWith("/tasks")).length;

/** Calls `action` on the person's own To Do. */
const todo = async (
  connection: Connection,
  action: string,
  input: Input,
  idempotencyKey?: string
) =>
  await outputOf(
    call(
      connection,
      action,
      input,
      idempotencyKey === undefined ? {} : { idempotencyKey }
    )
  );

// The Microsoft 365 connector against Graph's recorded answers, through
// connect's real call path: capability, policy, a fresh isolate, the
// egress (which adds the token and holds each call to its routes), and
// back. Scoping comes first: a call for one mailbox or drive reaches only
// that one, by construction.

describe("the Microsoft 365 connector's To Do tools", () => {
  const followUp = {
    list: todoListIds.tasks,
    title: "Send Northwind the signed contract",
    body: { content: "Promised in Tuesday's call." },
    dueDateTime: { dateTime: "2026-10-30T12:00:00", timeZone: "UTC" },
  };

  it("list only the person's own To Do lists", async () => {
    const connection = await connected();
    // Only the list that is theirs alone: neither the one they shared nor
    // the one shared with them.
    await expect(
      todo(connection, "me.todo.lists.list", {})
    ).resolves.toStrictEqual({
      items: [
        {
          id: todoListIds.tasks,
          displayName: "Tasks",
          isOwner: true,
          isShared: false,
          wellknownListName: "defaultList",
        },
      ],
      next: null,
    });
  });

  it("make a task in the person's own list with its due day, and complete it", async () => {
    const connection = await connected();
    const created = await todo(
      connection,
      "me.todo.lists.tasks.create",
      followUp,
      "run-3:follow-up"
    );
    expect(created).toMatchObject({
      title: followUp.title,
      status: "notStarted",
      dueDateTime: { dateTime: "2026-10-30T12:00:00", timeZone: "UTC" },
    });
    // Not completed: Graph leaves completedDateTime out.
    expect(created).not.toHaveProperty("completedDateTime");
    const id = taskIdOf(created);
    const open = { list: todoListIds.tasks, status: "notStarted" };
    await expect(
      todo(connection, "me.todo.lists.tasks.list", open)
    ).resolves.toMatchObject({ items: [{ id, title: followUp.title }] });
    await expect(
      todo(
        connection,
        "me.todo.lists.tasks.update",
        { list: todoListIds.tasks, task: id, status: "completed" },
        "run-3:done"
      )
    ).resolves.toMatchObject({
      id,
      status: "completed",
      completedDateTime: { timeZone: "UTC" },
    });
    // No longer open, and among the list's tasks as completed.
    await expect(
      Promise.all([
        todo(connection, "me.todo.lists.tasks.list", open),
        todo(connection, "me.todo.lists.tasks.list", {
          list: todoListIds.tasks,
        }),
      ])
    ).resolves.toMatchObject([
      { items: [] },
      { items: [{ id, status: "completed" }] },
    ]);
  });

  it("refuse another person's To Do, and lists shared with or by the person", async () => {
    const connection = await connected();
    // The tools reach the token's own To Do under /me: a call that names a
    // colleague's mailbox is refused before anything goes out.
    await expect(
      toolError(call(connection, "me.todo.lists.list", { mailbox: ceo }))
    ).resolves.toMatch(/^Invalid input/u);
    await expect(
      toolError(
        call(
          connection,
          "me.todo.lists.tasks.create",
          { ...followUp, mailbox: ceo },
          { idempotencyKey: "run-4:theirs" }
        )
      )
    ).resolves.toMatch(/^Invalid input/u);
    expect(graph.sent).toStrictEqual([]);
    // A list shared either way reaches someone else: nothing is read,
    // made or completed in it.
    const calls: [string, Input][] = [
      todoListIds.sharedWithThem,
      todoListIds.sharedByThem,
    ].flatMap((list): [string, Input][] => [
      ["me.todo.lists.tasks.list", { list }],
      ["me.todo.lists.tasks.create", { ...followUp, list }],
      [
        "me.todo.lists.tasks.update",
        { list, task: "AAkALgAAAAAAHYQDEapmEc2b=", status: "completed" },
      ],
    ]);
    const refusals = await Promise.all(
      calls.map(
        async ([action, input]) =>
          await toolError(
            call(connection, action, input, {
              idempotencyKey: crypto.randomUUID(),
            })
          )
      )
    );
    expect(refusals).toMatchObject(
      calls.map(() => ({ error: { code: "access_denied" } }))
    );
    expect(graph.writesDone()).toBe(0);
  });

  it("find a task whose answer was lost by the tag it carries, and never make it twice", async () => {
    const connection = await connected();
    // Older tasks fill Graph's first page, so the lost one is on a later
    // page.
    await Promise.all(
      ["one", "two", "three"].map(
        async (n) =>
          await todo(
            connection,
            "me.todo.lists.tasks.create",
            { ...followUp, title: `Earlier follow-up ${n}` },
            `run-5:earlier-${n}`
          )
      )
    );
    graph.loseWriteAnswer();
    await expect(
      outcome(
        call(connection, "me.todo.lists.tasks.create", followUp, {
          idempotencyKey: "run-5:follow-up",
        })
      )
    ).resolves.toBe("connect.outcome_unknown");
    await claimedAgo(connection);
    const found = await todo(
      connection,
      "me.todo.lists.tasks.create",
      followUp,
      "run-5:follow-up"
    );
    await expect(
      todo(
        connection,
        "me.todo.lists.tasks.create",
        followUp,
        "run-5:follow-up"
      )
    ).resolves.toStrictEqual(found);
    expect(found).toMatchObject({ title: followUp.title });
    // The three earlier tasks and the lost one, each made once.
    expect(graph.writesDone()).toBe(4);
    const { items } = z
      .object({
        items: z.array(z.object({ id: z.string(), title: z.string() })),
      })
      .parse(
        await todo(connection, "me.todo.lists.tasks.list", {
          list: todoListIds.tasks,
        })
      );
    expect(
      items.filter(({ title }) => title === followUp.title).map(({ id }) => id)
    ).toStrictEqual([taskIdOf(found)]);
  });

  it("refuse a due day that doesn't exist before anything goes out", async () => {
    const connection = await connected();
    const sent = graph.sent.length;
    await expect(
      toolError(
        call(
          connection,
          "me.todo.lists.tasks.create",
          {
            ...followUp,
            dueDateTime: { dateTime: "2026-02-30T12:00:00", timeZone: "UTC" },
          },
          { idempotencyKey: "run-7:follow-up" }
        )
      )
    ).resolves.toMatchObject({ error: { code: "invalid" } });
    expect(graph.sent).toHaveLength(sent);
  });

  it("read no task of a list the person shared after its answer was lost", async () => {
    const connection = await connected();
    graph.loseWriteAnswer();
    const create = async () =>
      await outcome(
        call(connection, "me.todo.lists.tasks.create", followUp, {
          idempotencyKey: "run-6:follow-up",
        })
      );
    await expect(create()).resolves.toBe("connect.outcome_unknown");
    await claimedAgo(connection);
    graph.shareList(todoListIds.tasks);
    const before = tasksRead();
    await expect(create()).resolves.toBe("connect.outcome_unknown");
    // The list is no longer the person's alone: the task isn't looked for
    // in it, so the outcome stays unknown. Only the POST that made the task
    // went to its tasks, before the list was shared.
    expect(tasksRead()).toBe(before);
  });
});

describe("the Microsoft 365 connector's answers", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
  });

  it("free a move's key when a lookup before it is throttled, so a retry moves once", async () => {
    const { connection, own } = await connectedOwn();
    const move = async () =>
      await outcome(
        call(
          connection,
          "users.messages.move",
          {
            mailbox: own,
            message: messageId(own, 1),
            destinationId: "archive",
          },
          { resource: own, idempotencyKey: "run-8:move-lookup" }
        )
      );
    // The first request, the lookup, is throttled: nothing is moved, and
    // the connection waits the 7 seconds Graph asked for.
    graph.throttle();
    const throttled = await move();
    vi.setSystemTime(Date.now() + 7000);
    const outcomes = [throttled, await move(), await move()];
    expect(outcomes).toStrictEqual(["connect.server_unavailable", "ok", "ok"]);
    expect(graph.writesDone()).toBe(1);
  });

  it("never take a provider's answer for connect's egress's own", async () => {
    const connection = await connected();
    // Graph's 404 carries `grasp-egress: refused`: the egress drops it,
    // and the connector reports Graph's answer.
    await expect(
      toolError(
        call(connection, "users.messages.get", {
          mailbox: invoices,
          message: spoofedId,
        })
      )
    ).resolves.toMatchObject({ error: { code: "not_found" } });
  });

  it("free a throttled move's key after the lookups before it, reads", async () => {
    const { connection, own } = await connectedOwn();
    const move = async () =>
      await outcome(
        call(
          connection,
          "users.messages.move",
          {
            mailbox: own,
            message: messageId(own, 1),
            destinationId: "archive",
          },
          { resource: own, idempotencyKey: "run-8:move" }
        )
      );
    graph.throttleWrite();
    const throttled = await move();
    vi.setSystemTime(Date.now() + 7000);
    const outcomes = [throttled, await move(), await move()];
    expect(outcomes).toStrictEqual(["connect.server_unavailable", "ok", "ok"]);
    expect(graph.writesDone()).toBe(1);
  });

  it("refuse a mailbox that is a dot segment before anything goes out", async () => {
    const connection = await connected();
    const outcomes = await Promise.all(
      [".", ".."].map(
        async (mailbox) =>
          await toolError(
            callToolAsApp(
              connection,
              "users.messages.list",
              { mailbox },
              { resource: mailbox }
            )
          )
      )
    );

    // Refused as input, naming the mailbox.
    expect(
      outcomes.map((refusal) => JSON.stringify(refusal).includes("mailbox"))
    ).toStrictEqual([true, true]);
    expect(graph.sent).toStrictEqual([]);
  });

  it("refuse an ID that is a dot segment at its arguments, before anything goes out", async () => {
    const connection = await connected();
    // `..` is a Graph ID's alphabet, but a dot segment in a path: no
    // request with it could be one of the tool's routes.
    await expect(
      toolError(
        call(connection, "users.messages.get", {
          mailbox: invoices,
          message: "..",
        })
      )
    ).resolves.toBe("Invalid input: value.invalid_segment at message");
    expect(graph.sent).toStrictEqual([]);
  });
});

/** The write requests that reached Graph. */
const writesSent = (): number =>
  requests().filter(({ method }) => method !== "GET").length;

describe("the Microsoft 365 connector's writes whose outcome can't be confirmed", () => {
  const email = {
    mailbox: invoices,
    subject: "Payment of invoice 2026-0041",
    body: { content: "Paid today." },
    toRecipients: [
      { emailAddress: { address: "billing@northwind.example.org" } },
    ],
  };

  const { mailbox: from, ...message } = email;
  const sent = { mailbox: from, message };

  const draft = async (connection: Connection, key: string): Promise<string> =>
    await outcome(
      call(connection, "users.messages.create", email, {
        resource: invoices,
        idempotencyKey: key,
      })
    );

  it("say an email Graph sent is of unknown outcome when its answer was lost, and never send it again", async () => {
    const connection = await connected();
    const send = async () =>
      await outcome(
        call(connection, "users.sendMail", sent, {
          resource: invoices,
          idempotencyKey: "run-9:send-receipt",
        })
      );
    // Graph sends it; its answer never arrives.
    graph.loseWriteAnswer();
    const outcomes = [await send(), await send(), await send()];
    expect(outcomes).toStrictEqual([
      "connect.outcome_unknown",
      "connect.outcome_unknown",
      "connect.outcome_unknown",
    ]);
    expect(graph.writesDone()).toBe(1);
    expect(writesSent()).toBe(1);
    // Recorded as of unknown outcome, never as a failure a caller could
    // take for "nothing was sent"; the repeats as repeats, not sends.
    const audited = await audit.events();
    const details = audited
      .filter(({ action }) => action === "connection.call")
      .map(({ detail }) => detail);
    expect(details).toMatchObject([
      { outcome: "unknown", reason: "connect.outcome_unknown" },
      { outcome: "unknown", reason: "connect.outcome_unknown", replayed: true },
      { outcome: "unknown", reason: "connect.outcome_unknown", replayed: true },
    ]);
    expect(details[0]?.replayed).toBeUndefined();
  });

  it("say a write Graph answered with a server error is of unknown outcome, but one it refused failed", async () => {
    const connection = await connected();
    const outcomes: string[] = [];
    for (const status of [500, 502, 503, 504]) {
      graph.failWrite(status);
      // The same key twice: Graph fails the first write only.
      outcomes.push(
        // oxlint-disable-next-line no-await-in-loop -- one write failed at a time
        await draft(connection, `run-9:draft-${status}`),
        // oxlint-disable-next-line no-await-in-loop -- one write failed at a time
        await draft(connection, `run-9:draft-${status}`)
      );
    }
    // A refusal says nothing was made: the action failed, for good.
    graph.failWrite(400, { error: { code: "ErrorInvalidRecipients" } });
    outcomes.push(
      await draft(connection, "run-9:draft-400"),
      await draft(connection, "run-9:draft-400")
    );
    expect(outcomes).toStrictEqual([
      ...Array.from({ length: 8 }, () => "connect.outcome_unknown"),
      "connect.action_failed",
      "connect.action_failed",
    ]);
    // Each key reached Graph once.
    expect(writesSent()).toBe(5);
  });

  it("say a draft Graph made is of unknown outcome when its answer can't be read", async () => {
    const connection = await connected();
    // Graph made it, and its answer isn't a draft the connector can read.
    graph.failWrite(201, { value: "not a message" });
    await expect(draft(connection, "run-9:draft-unreadable")).resolves.toBe(
      "connect.outcome_unknown"
    );
    await expect(draft(connection, "run-9:draft-unreadable")).resolves.toBe(
      "connect.outcome_unknown"
    );
    expect(writesSent()).toBe(1);
  });
});

describe("a chat agent's Microsoft 365 mail call", () => {
  it("reaches its person's own mailbox, and a shared one only once pointed at for them", async () => {
    const connection = await connected();
    const ends = {
      own: await listAs(connection, connection.person.email.toUpperCase(), []),
      shared: await listAs(connection, invoices, []),
      anotherPointed: await listAs(connection, invoices, [ceo]),
    };
    const reachedShared = graphPaths().some((path) =>
      path.startsWith(mailboxPath)
    );
    expect({ ...ends, reachedShared }).toStrictEqual({
      own: "ok",
      shared: "connect.mailbox_not_pointed",
      anotherPointed: "connect.mailbox_not_pointed",
      reachedShared: false,
    });
    await expect(listAs(connection, invoices, [invoices])).resolves.toBe("ok");
  });

  it("refuses a chat agent's mail call whose capability names no mailboxes, even on its own mailbox, and sends nothing", async () => {
    const connection = await connected();
    const own = connection.person.email;
    const inChat = agentFor(
      connection.person.userId,
      "agent-chat",
      "interactive"
    );
    // Signed as core signs everything else, without the mailboxes it
    // signs into every capability of a chat's agent.
    const unpointed = async (action: string, input: Input) => {
      const attempt = {
        connectionId: connection.id,
        action,
        input,
        idempotencyKey: `chat-1:${crypto.randomUUID()}`,
      };
      return await outcome(
        exports.default.call({
          ...attempt,
          capability: await signCapability(env.CAPABILITY_SIGNING_KEY, inChat, {
            origin: chatOrigin,
            classesOn: classesNow.classes,
            ...attempt,
          }),
        })
      );
    };
    await choose(connection.id, "users.messages.list", "read");
    await choose(connection.id, "users.sendMail", "write");
    const asked = requests().length;
    const ends = {
      read: await unpointed("users.messages.list", { mailbox: own }),
      send: await unpointed("users.sendMail", {
        mailbox: own,
        message: {
          subject: "Payment of invoice 2026-0041",
          body: { content: "Paid today." },
          toRecipients: [
            { emailAddress: { address: "billing@northwind.example.org" } },
          ],
        },
      }),
    };
    expect({ ...ends, sent: requests().length - asked }).toStrictEqual({
      read: "capability.invalid",
      send: "capability.invalid",
      sent: 0,
    });
  });

  it("takes a company connection's own mailbox, at each address it receives at, as open to whom core signs for", async () => {
    const admin = someone("admin");
    const alias = `desk-${crypto.randomUUID()}@acme.test`;
    // An address the provider gave the account that the address grammar
    // connect tells aliases apart by doesn't take: still its own.
    const unusual = `r&d-${crypto.randomUUID()}@acme.test`;
    const kiosk = `kiosk-${crypto.randomUUID()}@acme.test`;
    const kelvin = kiosk.replace("k", "\u212A");
    const account = { ...mailboxAccount(), email: unusual, aliases: [alias] };
    const id = await connectAccount(providers, admin, account, {
      scope: "shared",
    });
    // Another account an admin connects for the company: a connection of
    // its own, whose addresses are never the first one's.
    const other = mailboxAccount();
    await connectAccount(providers, admin, other, { scope: "shared" });
    // A member, whom core signs for only while the connection's audience
    // holds them: connect goes by the capability.
    const connection = { id, person: someone() };
    const ends = {
      own: await listAs(connection, account.email.toUpperCase(), []),
      alias: await listAs(connection, alias, []),
      otherAccount: await listAs(connection, other.email, []),
      further: await listAs(connection, invoices, []),
      me: await listAs(connection, "me", []),
      userId: await listAs(connection, crypto.randomUUID(), []),
      // A Kelvin sign (U+212A) for the k of its own alias, and of a
      // pointed mailbox: a Unicode fold takes it for a k, Graph doesn't.
      kelvinOwn: await listAs(connection, alias.replace("k", "\u212A"), []),
      kelvinPointed: await listAs(connection, kelvin, [kiosk]),
    };
    const reachedShared = graphPaths().some((path) =>
      path.startsWith(mailboxPath)
    );
    expect({ ...ends, reachedShared }).toStrictEqual({
      own: "ok",
      alias: "ok",
      kelvinOwn: "connect.mailbox_not_address",
      kelvinPointed: "connect.mailbox_not_address",
      otherAccount: "connect.mailbox_not_pointed",
      further: "connect.mailbox_not_pointed",
      me: "connect.mailbox_not_address",
      userId: "connect.mailbox_not_address",
      reachedShared: false,
    });
    await expect(listAs(connection, invoices, [invoices])).resolves.toBe("ok");
  });
});

describe("a held Microsoft 365 write", () => {
  it("is shown for the person to confirm as what it makes: an email, a To Do task, a Planner task", async () => {
    const connection = await connected();
    const { person } = connection;
    const inChat = agentFor(person.userId, "agent-chat", "interactive");
    const held = async (action: string, input: Input, resource?: string) => {
      await callAs(inChat, {
        connectionId: connection.id,
        action,
        input,
        ...(resource === undefined ? {} : { resource }),
        idempotencyKey: `chat-1:${crypto.randomUUID()}`,
      });
      const pending = await exports.default.listPendingActions(person, "grasp");
      return pending.find((each) => each.action === action)?.description?.shows;
    };
    expect({
      email: await held(
        "users.sendMail",
        {
          mailbox: person.email,
          message: {
            subject: "Q4 forecast",
            body: { content: "Attached." },
            toRecipients: [
              { emailAddress: { address: "controller@example.com" } },
            ],
          },
        },
        person.email
      ),
      todo: await held("me.todo.lists.tasks.create", {
        list: todoListIds.tasks,
        title: "Send Northwind the signed contract",
        dueDateTime: { dateTime: "2026-10-30T12:00:00", timeZone: "UTC" },
      }),
      planner: await held(
        "planner.tasks.create",
        {
          plan: planIds.finance,
          title: "Reconcile Fabrikam's statement",
          dueDateTime: "2026-10-30T12:00:00Z",
        },
        planIds.finance
      ),
      sent: graph.writesDone(),
    }).toStrictEqual({
      email: {
        kind: "email",
        to: ["message", "toRecipients", "emailAddress", "address"],
        cc: ["message", "ccRecipients", "emailAddress", "address"],
        bcc: ["message", "bccRecipients", "emailAddress", "address"],
        subject: ["message", "subject"],
        body: ["message", "body", "content"],
      },
      todo: {
        kind: "task",
        title: ["title"],
        due: ["dueDateTime", "dateTime"],
        notes: ["body", "content"],
      },
      planner: { kind: "task", title: ["title"], due: ["dueDateTime"] },
      sent: 0,
    });
  });
});
