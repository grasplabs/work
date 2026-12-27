import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { ConnectorBuildApi } from "../src/chat/assistant/connector-build.ts";
import { connectorDraft } from "../src/platform/durable-objects.ts";
import {
  buildingApisIn,
  chatObjectOf,
  chatOf,
  steeredObjects,
} from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";

// The `connectorBuild` API in a chat's code: the chat's agent making the
// company's own connectors for its person. From the ways it can fail: it
// acts for someone who doesn't build, or keeps acting once they stop; it
// acts from a code run that ended or a revocation closed; it reads a spec
// from a file of another chat than its own; what it changes isn't
// recorded as its own. That a chat which doesn't build is never offered
// it is the platform assistant's tests' (chat-platform-assistant.test.ts)
// and a group chat's (channels-group.test.ts).

const idp = mockIdp();

/** Reading specs and checking code in the sandbox can be slow on CI. */
const sandboxTime = { timeout: 120_000 };

/** A vendor's spec of one deal's route, as JSON text. */
const dealsSpec = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Deals", version: "1" },
  servers: [{ url: "https://api.example.test/v1" }],
  paths: {
    "/deals/{id}": {
      get: {
        operationId: "getDeal",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "integer" },
          },
        ],
        responses: { "200": { description: "The deal." } },
      },
    },
  },
});

const dealsUrl = "https://api.example.test/openapi.json";

/** How many rows `table` of connector `id`'s draft object holds. */
const rowsOf = async (
  id: string,
  table: "draft" | "checkpoints" | "blobs"
): Promise<number> =>
  await runInDurableObject(connectorDraft(env, id), (_object, state) => {
    const [row] = state.storage.sql
      .exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)
      .toArray();
    return row?.n ?? 0;
  });

/**
 * The connectors' draft objects, each call of `method` on one followed by
 * `after`, handed its connector's ID, before it answers.
 */
const draftsSteered = (
  method: string,
  after: (id: string) => Promise<void>
): Env["CONNECTOR_DRAFTS"] => {
  const drafts = env.CONNECTOR_DRAFTS;
  return new Proxy(drafts, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (name === "getByName" && typeof value === "function") {
        return (key: string): unknown =>
          new Proxy(Reflect.apply(value, target, [key]), {
            get: (stub, called): unknown => {
              const own: unknown = Reflect.get(stub, called);
              return called === method && typeof own === "function"
                ? async (...args: unknown[]): Promise<unknown> => {
                    const done: unknown = await Reflect.apply(own, stub, args);
                    await after(key.slice("connector:".length));
                    return done;
                  }
                : own;
            },
          });
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
};

/** A builder (or a member of `role`) in a chat of their own, its code's APIs open. */
const inChat = async (role: "builder" | "user" = "builder") => {
  const person = await signedInApi(idp, role);
  const chat = await chatOf(person.userId);
  return { person, chat, ...(await buildingApisIn(chat)) };
};

/** The company's connectors titled `title`, as a builder lists them: their titles. */
const titled = async (
  builder: Awaited<ReturnType<typeof signedInApi>>,
  title: string
): Promise<string[]> => {
  const listed = await builder.api.clientConnectors.list();
  return listed.flatMap((each) => (each.title === title ? [each.title] : []));
};

describe("the agent building the company's own connectors", () => {
  it("records refused build calls without accepting the chat's guesses as audit targets", async () => {
    const { chat, build, connectorBuild } = await inChat();
    const guessedApp = "Private project title";
    const guessedConnector = "cc_0123456789abcdef0123456789abcdef";
    await expect(outcome(build.call(guessedApp, "count"))).resolves.toBe(
      "app.not_found"
    );
    await expect(outcome(connectorBuild.files(guessedConnector))).resolves.toBe(
      "connector.not_found"
    );
    const events = await allEvents();
    const calls = events.filter(
      ({ action, detail }) =>
        action === "agent.call" && detail.chat === chat.chat.id
    );
    expect(calls.map(({ detail }) => detail.method)).toStrictEqual([
      "build.call",
      "connectorBuild.files",
    ]);
    expect(JSON.stringify(calls)).not.toContain(guessedApp);
    expect(JSON.stringify(calls)).not.toContain(guessedConnector);
  });

  it("creates and writes a connector as its person, each change recorded as the agent acting for them", async () => {
    const { person, chat, connectorBuild } = await inChat();

    const made = await connectorBuild.create(`Stock ${unique()}`);
    const written = await connectorBuild.write(made.id, 0, {
      "connector.ts": "export {};\n",
    });

    const subject = { kind: "connector", id: made.id } as const;
    const events = await vi.waitFor(async () => {
      const all = await allEvents(subject);
      // What it changed: each call's own record (`agent.call`) aside.
      const on = all.filter(
        ({ action, target }) =>
          target?.id === made.id && action !== "agent.call"
      );
      expect(on).toHaveLength(2);
      return on.toSorted((a, b) => a.action.localeCompare(b.action));
    });
    expect({
      createdBy: made.createdBy,
      written,
      events: events.map(({ action, actor }) => ({ action, actor })),
    }).toStrictEqual({
      createdBy: person.userId,
      written: { revision: 1 },
      events: [
        {
          action: "client_connector.created",
          actor: {
            type: "agent",
            agentId: chat.agent.agentId,
            onBehalfOf: person.userId,
          },
        },
        {
          action: "draft.saved",
          actor: {
            type: "agent",
            agentId: chat.agent.agentId,
            onBehalfOf: person.userId,
          },
        },
      ],
    });
  });

  it(
    "reads a spec from a file attached to its own chat, never from another chat's",
    sandboxTime,
    async () => {
      const { person, chat, connectorBuild } = await inChat();
      const other = await chatOf(person.userId);
      const bytes = new TextEncoder().encode(dealsSpec);
      const own = await person.api.chats.attachFile(chat.chat.id, {
        name: "deals.json",
        bytes,
      });
      const theirs = await person.api.chats.attachFile(other.chat.id, {
        name: "deals.json",
        bytes,
      });
      const title = `Deals ${unique()}`;

      const made = await connectorBuild.fromSpec({
        title,
        file: own.id,
        url: dealsUrl,
      });
      const files: Record<string, string> = made.ok
        ? await person.api.drafts.files({
            kind: "connector",
            id: made.connector.id,
          })
        : {};

      expect({
        made: made.ok && made.tools,
        spec: files["openapi.json"],
        otherChats: await outcome(
          connectorBuild.fromSpec({ title, file: theirs.id, url: dealsUrl })
        ),
        both: await outcome(
          connectorBuild.fromSpec({
            title,
            file: own.id,
            spec: dealsSpec,
            url: dealsUrl,
          })
        ),
        badUrl: await outcome(
          connectorBuild.fromSpec({ title, file: theirs.id, url: "http://x" })
        ),
        titles: await titled(person, title),
      }).toStrictEqual({
        made: 1,
        spec: dealsSpec,
        otherChats: "agent.file_not_found",
        both: "connector.invalid",
        // Its other fields are checked first: the other chat's file unread.
        badUrl: "connector.invalid",
        titles: [title],
      });
      // One record each, the file read within the call it is read for.
      const calls = await vi.waitFor(async () => {
        const all = await allEvents();
        const ofChat = all.flatMap(({ action, detail }) =>
          action === "agent.call" && detail.chat === chat.chat.id
            ? [
                {
                  method: detail.method,
                  outcome: detail.outcome,
                  file: detail.file,
                },
              ]
            : []
        );
        expect(ofChat).toHaveLength(4);
        return ofChat;
      });
      expect(calls).toStrictEqual([
        { method: "connectorBuild.fromSpec", outcome: "ok", file: own.id },
        {
          method: "connectorBuild.fromSpec",
          outcome: "refused",
          file: undefined,
        },
        {
          method: "connectorBuild.fromSpec",
          outcome: "refused",
          file: undefined,
        },
        {
          method: "connectorBuild.fromSpec",
          outcome: "refused",
          file: undefined,
        },
      ]);
    }
  );

  it("refuses someone who doesn't build, a spec's file before it is read", async () => {
    const builder = await signedInApi(idp, "builder");
    const theirs = await builder.api.clientConnectors.create(
      `Stock ${unique()}`
    );
    const { person, chat, connectorBuild } = await inChat("user");
    const file = await person.api.chats.attachFile(chat.chat.id, {
      name: "deals.json",
      bytes: new TextEncoder().encode(dealsSpec),
    });

    expect({
      list: await outcome(connectorBuild.list()),
      create: await outcome(connectorBuild.create("Stock")),
      fromSpec: await outcome(
        connectorBuild.fromSpec({
          title: "Deals",
          file: file.id,
          url: dealsUrl,
        })
      ),
      files: await outcome(connectorBuild.files(theirs.id)),
      write: await outcome(
        connectorBuild.write(theirs.id, 0, { "connector.ts": "export {};\n" })
      ),
      check: await outcome(connectorBuild.check(theirs.id)),
    }).toStrictEqual({
      list: "role.forbidden",
      create: "role.forbidden",
      fromSpec: "role.forbidden",
      files: "role.forbidden",
      write: "role.forbidden",
      check: "role.forbidden",
    });
  });

  it(
    "creates and writes nothing from a code run that ended or a revocation closed",
    sandboxTime,
    async () => {
      const { person, chat } = await inChat();
      const made = await person.api.clientConnectors.create(
        `Stock ${unique()}`
      );
      const subject = { kind: "connector", id: made.id } as const;
      const object = chatObjectOf(chat.stub, chat.chat.id);
      const ended = await buildingApisIn(chat);
      await object.endTurnRun(person.userId, ended.scope.runId, "completed");
      const revoked = await buildingApisIn(chat);
      await object.revokeCodeRun(person.userId, revoked.scope.runId);
      const title = `Deals ${unique()}`;
      const tries = async ({ connectorBuild }: typeof ended) => ({
        create: await outcome(connectorBuild.create(title)),
        fromSpec: await outcome(
          connectorBuild.fromSpec({ title, spec: dealsSpec, url: dealsUrl })
        ),
        write: await outcome(
          connectorBuild.write(made.id, 0, { "connector.ts": "export {};\n" })
        ),
      });

      expect({
        ended: await tries(ended),
        revoked: await tries(revoked),
        titles: await titled(person, title),
        draft: await person.api.drafts.files(subject),
      }).toStrictEqual({
        ended: {
          create: "agent.run_ended",
          fromSpec: "agent.run_ended",
          write: "agent.run_ended",
        },
        revoked: {
          create: "agent.run_revoked",
          fromSpec: "agent.run_revoked",
          write: "agent.run_revoked",
        },
        titles: [],
        draft: {},
      });
    }
  );

  it("writes nothing from a code run revoked while the draft it writes over is read", async () => {
    const { person, chat, scope } = await inChat();
    const made = await person.api.clientConnectors.create(`Stock ${unique()}`);
    const subject = { kind: "connector", id: made.id } as const;
    // The run is revoked once it was admitted and the draft read, before
    // its write is sent.
    const read: string[] = [];
    const steered: Env = {
      ...env,
      CONNECTOR_DRAFTS: draftsSteered("files", async (id) => {
        read.push(id);
        await chatObjectOf(chat.stub, chat.chat.id).revokeCodeRun(
          person.userId,
          scope.runId
        );
      }),
    };

    const tried = await outcome(
      new ConnectorBuildApi(steered, scope).write(made.id, 0, {
        "connector.ts": "export {};\n",
      })
    );

    expect({
      read,
      tried,
      draft: await person.api.drafts.files(subject),
      checkpoints: await person.api.drafts.checkpoints(subject),
    }).toStrictEqual({
      read: [made.id],
      tried: "agent.run_revoked",
      draft: {},
      checkpoints: [],
    });
  });

  it(
    "keeps a turn's writes, its first draft from a spec too, as one checkpoint that names its chat and code step",
    sandboxTime,
    async () => {
      const { person, chat, connectorBuild } = await inChat();
      const made = await connectorBuild.fromSpec({
        title: `Deals ${unique()}`,
        spec: dealsSpec,
        url: dealsUrl,
      });
      const id = made.ok ? made.connector.id : "";
      const subject = { kind: "connector", id } as const;
      const { revision } = await connectorBuild.files(id);

      await connectorBuild.write(id, revision, {
        "connector.ts": "export {};\n",
      });

      const checkpoints = await person.api.drafts.checkpoints(subject);
      expect({
        made: made.ok,
        checkpoints: checkpoints.map(({ chatId, callId }) => ({
          chatId,
          step: callId !== null,
        })),
      }).toStrictEqual({
        made: true,
        checkpoints: [{ chatId: chat.chat.id, step: true }],
      });
    }
  );

  it(
    "creates nothing for a person who stops building while its spec's tools are generated",
    sandboxTime,
    async () => {
      const admin = await signedInApi(idp, "admin");
      const { person, scope } = await inChat();
      // The person loses their role once the tools were generated, as the
      // creation is admitted against the chat's run, before it is made.
      let demoted = false;
      const steered: Env = {
        ...env,
        // SAFETY: a namespace steered keeps its namespace's shape.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        CHAT_SESSIONS: steeredObjects(env.CHAT_SESSIONS, {
          admitFromCodeRun:
            (own) =>
            async (...args) => {
              if (!demoted) {
                demoted = true;
                await admin.api.members.setRole(person.userId, "user");
              }
              return await own(...args);
            },
        }) as Env["CHAT_SESSIONS"],
      };
      const title = `Deals ${unique()}`;

      const tried = await outcome(
        new ConnectorBuildApi(steered, scope).fromSpec({
          title,
          spec: dealsSpec,
          url: dealsUrl,
        })
      );

      expect({
        demoted,
        tried,
        titles: await titled(admin, title),
      }).toStrictEqual({
        demoted: true,
        tried: "role.forbidden",
        titles: [],
      });
    }
  );

  it(
    "creates nothing, its draft erased, for a person who stops building as its draft is written",
    sandboxTime,
    async () => {
      const admin = await signedInApi(idp, "admin");
      const { person, scope } = await inChat();
      // The person loses their role once the new connector's draft is
      // written, before its row is inserted.
      const written: string[] = [];
      const steered: Env = {
        ...env,
        CONNECTOR_DRAFTS: draftsSteered("write", async (id) => {
          written.push(id);
          await admin.api.members.setRole(person.userId, "user");
        }),
      };
      const title = `Deals ${unique()}`;

      const tried = await outcome(
        new ConnectorBuildApi(steered, scope).fromSpec({
          title,
          spec: dealsSpec,
          url: dealsUrl,
        })
      );
      const [id = ""] = written;

      expect({
        written: written.length,
        tried,
        titles: await titled(admin, title),
        rows: await Promise.all([
          rowsOf(id, "draft"),
          rowsOf(id, "checkpoints"),
          rowsOf(id, "blobs"),
        ]),
      }).toStrictEqual({
        written: 1,
        tried: "role.forbidden",
        titles: [],
        rows: [0, 0, 0],
      });
    }
  );
});
