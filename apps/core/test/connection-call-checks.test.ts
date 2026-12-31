import { verifyCapability } from "@grasp-os/shared/capability";
import { connectErrors } from "@grasp-os/shared/connect";
import {
  chatIdSchema,
  connectionIdSchema,
  permissionIdSchema,
} from "@grasp-os/shared/ids";
import {
  authoritySchema,
  permissionErrors,
} from "@grasp-os/shared/permissions";
import type { WorkContext } from "@grasp-os/shared/permissions";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { signedCall, signedUngrantedCall } from "../src/bindings/bindings.ts";
import { heldReadOf } from "../src/chat/assistant/connections.ts";
import { chatAgentId } from "../src/chat/assistant/scope.ts";
import type { AgentScope } from "../src/chat/assistant/scope.ts";
import { chatOf, codeResults, codeStep, says } from "./agent-chat.ts";
import { revokedUntold } from "./apps.ts";
import { answering, withEnv, withListing } from "./chat-env-faults.ts";
import { mockIdp } from "./idp.ts";
import {
  appConnection,
  mailWithSearch,
  toolsChosen,
} from "./mail-connection.ts";
import { fakeProvider } from "./model-provider.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { storedGrant } from "./stored-grants.ts";
import { conversationTurn, teamsConversationOf } from "./teams-webhook.ts";
import { connectDb } from "./test-env.ts";

// What core checks before a connection's call goes to connect, some of it at
// once. The ways that can fail, which these tests start from: a later check
// that answers first, or fails, changes which refusal is said; a connector's
// server is asked anything for a call a check refuses; what an admin or owner
// took back while a check still ran lets the call through; and a check made
// once instead of twice lets through whom the other one refused.

const idp = mockIdp();

/** Signing people in and connecting an app can be slow on CI. */
const setUpTime = { timeout: 60_000 };

const notFound = connectErrors.create("connect.connection_not_found").message;

type Hook = (own: () => Promise<unknown>) => Promise<unknown>;

const failing: Hook = async () => {
  await Promise.resolve();
  throw new Error("unavailable");
};

/** `statement`, bound or not, each of its reads made by `hook`. */
const hookedStatement = (
  statement: D1PreparedStatement,
  hook: Hook
): D1PreparedStatement =>
  new Proxy(statement, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (typeof value !== "function") {
        return value;
      }
      if (name === "bind") {
        return (...values: unknown[]) =>
          hookedStatement(target.bind(...values), hook);
      }
      return async (...args: unknown[]) =>
        await hook(async (): Promise<unknown> => {
          const read: unknown = await Reflect.apply(value, target, args);
          return read;
        });
    },
  });

/**
 * Core's env with each read of `tables`, call of `connect` and look at
 * whether the chat is there (`chat`) made by its hook.
 */
const hooked = ({
  tables = {},
  connect = {},
  chat,
}: {
  tables?: Record<string, Hook>;
  connect?: Record<string, Hook>;
  chat?: Hook;
}): Env => ({
  ...env,
  DB: new Proxy(env.DB, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (name === "prepare") {
        return (query: string) => {
          const hook = Object.entries(tables).find(([table]) =>
            query.includes(`from "${table}"`)
          )?.[1];
          const statement = target.prepare(query);
          return hook === undefined
            ? statement
            : hookedStatement(statement, hook);
        };
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  }),
  CONNECT: new Proxy(env.CONNECT, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (typeof value !== "function") {
        return value;
      }
      const hook = Object.hasOwn(connect, name) ? connect[String(name)] : null;
      return async (...args: unknown[]): Promise<unknown> => {
        const own = async (): Promise<unknown> =>
          await Reflect.apply(value, target, args);
        return await (hook ? hook(own) : own());
      };
    },
  }),
  ...(chat === undefined
    ? {}
    : {
        CHAT_SESSIONS: answering(
          env.CHAT_SESSIONS,
          "holdsChat",
          async (own) => await chat(own)
        ),
      }),
});

/**
 * Two steps, `first` answering only once `later` was asked too: `met` says
 * whether it was, which steps made one after another never do.
 */
const beside = () => {
  const asked = Promise.withResolvers<boolean>();
  const alone = setTimeout(() => {
    asked.resolve(false);
  }, 5000);
  onTestFinished(() => {
    clearTimeout(alone);
  });
  const first: Hook = async (own) => {
    await asked.promise;
    return await own();
  };
  const later: Hook = async (own) => {
    asked.resolve(true);
    return await own();
  };
  return { first, later, met: async () => await asked.promise };
};

/** A person's own chat, and an app everyone in the company may use in it. */
const setUp = async (...replies: Parameters<typeof chatOf>[1][]) => {
  const person = await signedInApi(idp, "user");
  const mail = await appConnection([], mailWithSearch, {
    audience: "everyone",
  });
  const chat = await chatOf(person.userId, ...replies);
  const context: WorkContext = {
    type: "chat",
    workspaceId: chat.id,
    chatId: chat.chat.id,
  };
  const scope: Omit<AgentScope, "runId"> = {
    workspaceId: chat.id,
    chatId: chat.chat.id,
    agentId: chatAgentId,
    personId: person.userId,
    ownChat: true,
  };
  const call = {
    authority: authoritySchema.parse({
      subject: chat.agent,
      onBehalfOf: person.userId,
      mode: "interactive",
    }),
    context,
    connection: {
      type: "connection" as const,
      connectionId: connectionIdSchema.parse(mail.id),
    },
  };
  return { person, mail, chat, scope, call };
};

/** `call` granted to the chat's agent, by a permission of its own. */
const granted = async (connectionId: string) =>
  permissionIdSchema.parse(
    await storedGrant(
      { type: "agent", id: chatAgentId },
      { type: "connection", id: connectionId },
      ["mail.search"],
      `MAIL_${crypto.randomUUID().slice(0, 8).toUpperCase()}`
    )
  );

const search = { action: "mail.search" };

/** Code that searches `connection`'s mail with `input`, or says why it couldn't. */
const calling = (connection: string, input: unknown) =>
  codeStep(
    `try { return (await tools.connectionsCall({ connection: ${JSON.stringify(connection)}, action: "mail.search", input: ${JSON.stringify(input)} })).output; } catch (error) { return error.message; }`
  );

/**
 * Reads how a held search of `connectionId` ended in a turn of `where`, which
 * connect doesn't know: `connect.pending_not_found` once core let it through.
 */
const heldRead = async (
  at: Env,
  connectionId: string,
  where: Omit<AgentScope, "runId">
): Promise<string> =>
  await outcome(
    heldReadOf(at, where, {
      connectionId,
      connectionName: null,
      resource: null,
      ...search,
      idempotencyKey: `held:${crypto.randomUUID()}`,
      state: "done",
    })
  );

/** Nobody may use the shared connection `connectionId` any more. */
const closed = async (connectionId: string): Promise<void> => {
  await env.DB.prepare(
    "DELETE FROM connection_brain_audiences WHERE connection_id = ?"
  )
    .bind(connectionId)
    .run();
};

/** An admin turned the connector `connector` off, until the test ends. */
const turnedOff = async (connector: string): Promise<void> => {
  await env.DB.prepare(
    "INSERT INTO hidden_connectors (source, connector_id, hidden_by, hidden_at) VALUES ('connector', ?, 'test-admin', 0)"
  )
    .bind(connector)
    .run();
  onTestFinished(async () => {
    await env.DB.prepare("DELETE FROM hidden_connectors WHERE connector_id = ?")
      .bind(connector)
      .run();
  });
};

/** Its own answer, and only then `change`, which it is that much slower for. */
const changing =
  (change: () => Promise<void>): Hook =>
  async (own) => {
    const read = await own();
    // Time for anything asked beside it to be answered first.
    await scheduler.wait(200);
    await change();
    return read;
  };

/** `change`, for certain after core has read both a connector's list and its tool's choice. */
const onceRead = (change: () => Promise<void>): Record<string, Hook> => {
  const listed = Promise.withResolvers<null>();
  return {
    connectorToolClasses: async (own) => {
      try {
        return await own();
      } finally {
        listed.resolve(null);
      }
    },
    toolChoices: async (own) => {
      const read = await own();
      await listed.promise;
      await change();
      return read;
    },
  };
};

/** What connect makes of the search `signed` in core, once it is sent: `held` where it waits for its person. */
const sent = async (
  signed: ReturnType<typeof signedUngrantedCall>
): Promise<string> => {
  const { capability, scope } = await signed;
  const answer = env.CONNECT.call({
    capability,
    ...scope,
    input: { query: "q" },
  });
  const ended = await outcome(answer);
  if (ended !== "ok") {
    return ended;
  }
  const { pending } = await answer;
  return pending === undefined ? ended : "held";
};

describe("checks of a connection's call made at once", setUpTime, () => {
  it("are whether its chat is there and what it is a connection to", async () => {
    const { call } = await setUp();
    const { first, later, met } = beside();

    await signedUngrantedCall(
      hooked({ chat: first, connect: { connectionAccess: later } }),
      call,
      search
    );

    await expect(met()).resolves.toBeTruthy();
  });

  it("are its connector's list and its tool's choice, for a call connect asks the choice of again", async () => {
    const { call } = await setUp();
    const { first, later, met } = beside();

    await signedUngrantedCall(
      hooked({ connect: { connectorToolClasses: first, toolChoices: later } }),
      call,
      search
    );

    await expect(met()).resolves.toBeTruthy();
  });
});

describe("the first refusal in order", setUpTime, () => {
  it("is the permission's, whatever becomes of the audience, and the audience's once it holds", async () => {
    const { mail, call } = await setUp();
    const permissionId = await granted(mail.id);
    const denied = permissionErrors.create("permission.denied", search);
    const signed = async (at: Env) =>
      await signedCall(at, { ...call, permissionId }, search);

    await closed(mail.id);
    await expect(signed(env)).rejects.toThrow(denied);
    await revokedUntold(permissionId);
    await expect(
      signed(hooked({ tables: { connection_brain_audiences: failing } }))
    ).rejects.toThrow(denied);
  });

  it("is that there is no such chat, then that its connector is off, then its tool's, and a refused call asks its connector's server nothing", async () => {
    const { mail, call } = await setUp();
    await toolsChosen(mail.id, { "mail.search": "never" });
    let listed = 0;
    const refusal = async (
      context: WorkContext,
      tables: Record<string, Hook> = {},
      connect: Record<string, Hook> = {}
    ) =>
      await outcome(
        signedUngrantedCall(
          hooked({
            tables,
            connect: {
              ...connect,
              connectorToolClasses: async (own) => {
                listed += 1;
                return await own();
              },
            },
          }),
          { ...call, context },
          search
        )
      );
    const nowhere = {
      ...call.context,
      chatId: chatIdSchema.parse(crypto.randomUUID()),
    };

    const noChatAndUnread = await refusal(
      nowhere,
      { hidden_connectors: failing },
      { connectionAccess: failing }
    );
    await turnedOff(mail.connector);
    const noChat = await refusal(nowhere);
    const off = await refusal(call.context);
    const askedServer = listed;
    await env.DB.prepare("DELETE FROM hidden_connectors WHERE connector_id = ?")
      .bind(mail.connector)
      .run();

    expect({
      noChatAndUnread,
      noChat,
      off,
      askedServer,
      never: await refusal(call.context),
    }).toStrictEqual({
      noChatAndUnread: "permission.context_invalid",
      noChat: "permission.context_invalid",
      off: "connect.not_offered",
      askedServer: 0,
      never: "connect.tool_off",
    });
  });

  it("is that its connector's list can't be read, though its choices can't either", async () => {
    const { call } = await setUp();
    const { first, later, met } = beside();

    await expect(
      outcome(
        signedUngrantedCall(
          hooked({
            connect: {
              connectorToolClasses: async (own) => {
                await first(own);
                throw connectErrors.create("connect.server_unavailable");
              },
              toolChoices: async (own) =>
                await later(async () => await failing(own)),
            },
          }),
          call,
          search
        )
      )
    ).resolves.toBe("connect.server_unavailable");
    await expect(met()).resolves.toBeTruthy();
  });
});

describe(
  "what is taken back while a slower check still runs",
  setUpTime,
  () => {
    it("stops a call whose connector an admin turns off while its chat is looked up", async () => {
      const { mail, call } = await setUp();

      await expect(
        outcome(
          signedUngrantedCall(
            hooked({
              chat: changing(async () => {
                await turnedOff(mail.connector);
              }),
            }),
            call,
            search
          )
        )
      ).resolves.toBe("connect.not_offered");
    });

    it("stops a granted call whose connection's audience closes while its permission is read", async () => {
      const { mail, call } = await setUp();
      const permissionId = await granted(mail.id);

      await expect(
        outcome(
          signedCall(
            hooked({
              tables: {
                permissions: changing(async () => {
                  await closed(mail.id);
                }),
              },
            }),
            { ...call, permissionId },
            search
          )
        )
      ).resolves.toBe("permission.denied");
    });

    it("leaves a class turned off while the mailboxes are read out of what is signed", async () => {
      const { mail, call } = await setUp();
      onTestFinished(async () => {
        await env.DB.prepare(
          "DELETE FROM tool_class_settings WHERE tool_class = 'read-own'"
        ).run();
      });
      const { capability } = await signedUngrantedCall(
        hooked({
          tables: {
            shared_mailbox_pointers: changing(async () => {
              await env.DB.prepare(
                "INSERT OR REPLACE INTO tool_class_settings (tool_class, who, teams, changed_by, changed_at) VALUES ('read-own', 'nobody', '[]', 'test-admin', 0)"
              ).run();
            }),
          },
        }),
        call,
        search
      );

      const signed = await verifyCapability(
        [env.CAPABILITY_SIGNING_KEY],
        capability,
        { ...search, connectionId: mail.id }
      );
      expect(signed.classesOn).not.toContain("read-own");
    });

    it.each([
      {
        what: "of a tool set to Never",
        change: async ({ id }: { id: string }) => {
          await toolsChosen(id, { "mail.search": "never" });
        },
        ends: "connect.tool_off",
      },
      {
        what: "of a tool set to ask first",
        change: async ({ id }: { id: string }) => {
          await toolsChosen(id, { "mail.search": "write" });
        },
        ends: "held",
      },
      {
        what: "of a tool blocked by an admin",
        change: async ({ connector }: { connector: string }) => {
          await connectDb()
            .prepare(
              "INSERT INTO connector_blocked_tools (connector_id, name, blocked_by, blocked_at) VALUES (?, 'mail.search', 'test-admin', 0)"
            )
            .bind(connector)
            .run();
        },
        ends: "connect.tool_blocked",
      },
      {
        what: "of a connection disconnected",
        change: async ({ id }: { id: string }) => {
          await connectDb()
            .prepare(
              "UPDATE connections SET status = 'disconnected' WHERE id = ?"
            )
            .bind(id)
            .run();
        },
        ends: "connect.connection_inactive",
      },
    ])(
      "stops at connect a call $what once core has read its choice",
      async ({ change, ends }) => {
        const { mail, call } = await setUp();

        await expect(
          sent(
            signedUngrantedCall(
              hooked({
                connect: onceRead(async () => {
                  await change(mail);
                }),
              }),
              call,
              search
            )
          )
        ).resolves.toBe(ends);
        await expect(mail.searched()).resolves.toStrictEqual([]);
      }
    );

    it("stops the read of how a held call ended, for which connect asks no choice, in core", async () => {
      const { mail, call } = await setUp();

      await expect(
        outcome(
          signedUngrantedCall(
            hooked({
              connect: {
                connectorToolClasses: async (own) => {
                  const read = await own();
                  await toolsChosen(mail.id, { "mail.search": "never" });
                  return read;
                },
              },
            }),
            call,
            { ...search, idempotencyKey: `held:${crypto.randomUUID()}` }
          )
        )
      ).resolves.toBe("connect.tool_off");
    });

    it("leaves a mailbox no longer pointed at its person out of what is signed", async () => {
      const { mail, call } = await setUp();
      const mailbox = `${crypto.randomUUID()}@acme.test`;
      await env.DB.prepare(
        "INSERT INTO shared_mailbox_pointers (mailbox, who, teams, changed_by, changed_at) VALUES (?, 'everyone', '[]', 'test-admin', 0)"
      )
        .bind(mailbox)
        .run();
      const mailboxesSigned = async (at: Env) => {
        const { capability } = await signedUngrantedCall(at, call, search);
        const { mailboxes } = await verifyCapability(
          [env.CAPABILITY_SIGNING_KEY],
          capability,
          { ...search, connectionId: mail.id }
        );
        return mailboxes;
      };

      await expect(mailboxesSigned(env)).resolves.toContain(mailbox);
      await expect(
        mailboxesSigned(
          hooked({
            connect: {
              connectorToolClasses: async (own) => {
                const read = await own();
                await env.DB.prepare(
                  "DELETE FROM shared_mailbox_pointers WHERE mailbox = ?"
                )
                  .bind(mailbox)
                  .run();
                return read;
              },
            },
          })
        )
      ).resolves.not.toContain(mailbox);
    });
  }
);

describe(
  "a call with no grant, asked once whether its person may make it",
  setUpTime,
  () => {
    it("asks connect for one listing in its person's own chat", async () => {
      const { mail, scope } = await setUp();
      let listings = 0;
      const read = await heldRead(
        hooked({
          connect: {
            listConnections: async (own) => {
              listings += 1;
              return await own();
            },
          },
        }),
        mail.id,
        scope
      );

      expect({ read, listings }).toStrictEqual({
        read: "connect.pending_not_found",
        listings: 1,
      });
    });

    it("refuses a person's own connection anywhere but in their own chat, and one of someone else's there", async () => {
      const { person, scope } = await setUp();
      const other = await signedInApi(idp, "user");
      const [own, theirs] = await Promise.all([
        appConnection([], mailWithSearch, { owner: person.userId }),
        appConnection([], mailWithSearch, { owner: other.userId }),
      ]);
      const { ownChat: _own, ...elsewhere } = scope;
      expect({
        own: await heldRead(env, own.id, scope),
        elsewhere: await heldRead(env, own.id, elsewhere),
        shared: await heldRead(env, own.id, { ...scope, shared: true }),
        theirs: await heldRead(env, theirs.id, scope),
      }).toStrictEqual({
        own: "connect.pending_not_found",
        elsewhere: "permission.denied",
        shared: "permission.denied",
        theirs: "permission.denied",
      });
    });

    it("refuses it once its audience no longer holds them, after the chat's grants were read", async () => {
      const { mail, chat } = await setUp();
      const asking = await chatOf(
        chat.personId,
        calling(mail.id, { query: "invoice" }),
        says("Nothing.")
      );
      // The model has answered with its code step: the grants read next are
      // those of the call.
      const { DB } = hooked({
        tables: {
          permissions: async (own) => {
            const read = await own();
            if (asking.provider.requests.length > 0) {
              await closed(mail.id);
            }
            return read;
          },
        },
      });

      await withEnv(asking, { DB }, async () => await asking.ask("Find it."));

      const [result] = await codeResults(asking.stub, asking.chat.id);
      expect({
        refused: result?.text.includes(notFound),
        searched: await mail.searched(),
      }).toStrictEqual({ refused: true, searched: [] });
    });

    it("says of a call no stub takes that there is no such connection first, and calls one that is there with one listing", async () => {
      const { person, mail } = await setUp();
      const other = await signedInApi(idp, "user");
      const theirs = await appConnection([], mailWithSearch, {
        owner: other.userId,
      });
      const answered = async (code: ReturnType<typeof codeStep>) => {
        const chat = await chatOf(person.userId, code, says("Done."));
        const listings = await withListing(chat, "normal", async () => {
          await chat.ask("Find it.");
        });
        const [result] = await codeResults(chat.stub, chat.chat.id);
        return { text: result?.text ?? "", listings };
      };
      const badAction = codeStep(
        `try { return await tools.connectionsCall({ connection: ${JSON.stringify(theirs.id)}, action: "not an action!", input: {} }); } catch (error) { return error.message; }`
      );
      const refused = await answered(badAction);
      const idle = await answered(codeStep(`return "nothing";`));
      const found = await answered(calling(mail.id, { query: "invoice" }));

      expect({
        refused: refused.text.includes(notFound),
        found: found.text.includes("invoice-1"),
        listings: found.listings - idle.listings,
      }).toStrictEqual({ refused: true, found: true, listings: 1 });
    });

    it("refuses an unreachable connection in a chat app direct message before reading when its day ends", async () => {
      const { person, chat } = await setUp();
      const other = await signedInApi(idp, "user");
      const theirs = await appConnection([], mailWithSearch, {
        owner: other.userId,
      });
      const teams = await teamsConversationOf(person.userId);
      const provider = await fakeProvider(
        calling(theirs.id, { query: "invoice" }),
        says("Nothing.")
      );
      // The model has answered with its code step: any read of the
      // organization's day during that step is `heldWritesEnd`.
      const { DB } = hooked({
        tables: {
          organizations: async (own) =>
            provider.requests.length === 1 ? await failing(own) : await own(),
        },
      });

      await withEnv(
        { stub: teams.object },
        { DB },
        async () =>
          await conversationTurn(
            person.userId,
            "Find it.",
            undefined,
            teams.conversation
          )
      );

      const [result] = await codeResults(chat.stub, teams.chatId);
      expect({
        refused: result?.text.includes(notFound),
        searched: await theirs.searched(),
      }).toStrictEqual({ refused: true, searched: [] });
    });
  }
);
