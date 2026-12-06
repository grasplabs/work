/**
 * What the chat agent's tests share (agent*.test.ts): chats of their own,
 * the code steps they run, and what those runs leave behind.
 */
import type { ChatRef } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";

import {
  chatObjectOf,
  chatOf,
  codeResults,
  codeStatuses,
  codeStep,
  says,
  transcript,
} from "./agent-chat.ts";
import type { WorkspaceStub } from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import type { Idp } from "./idp.ts";
import { objectIn } from "./loaded-object.ts";
import { mailConnection, mailWithSearch } from "./mail-connection.ts";
import { fakeProviderFor } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import { signedInApi, signedInWithRole } from "./sign-in.ts";

/**
 * The `agent.call` events of chat `chatId` refused for `reason`, once the
 * outboxes are drained: all of them, however many there should be.
 */
export const refusalsIn = async (chatId: string, reason: string) => {
  const events = await allEvents();
  return events
    .filter(
      ({ action, detail }) =>
        action === "agent.call" &&
        detail.chat === chatId &&
        detail.reason === reason
    )
    .map(({ detail }) => ({
      method: detail.method,
      outcome: detail.outcome,
      reason: detail.reason,
    }));
};

/** Points the object's database at `db` (objects may share their env). */
export const setObjectDb = async <O extends Rpc.DurableObjectBranded>(
  stub: DurableObjectStub<O>,
  db: D1Database
) => {
  await runInDurableObject(stub, (instance) => {
    const objectEnv: unknown = Reflect.get(objectIn(instance), "env");
    if (typeof objectEnv === "object" && objectEnv !== null) {
      Reflect.set(objectEnv, "DB", db);
    }
  });
};

/**
 * Runs `during` with each read of a person's membership the object makes
 * on its own (auth/identity.ts `memberRole`: a turn's checks of its
 * person, never the batches its context reads theirs in) first going
 * through `before`, told how many there were from the first: a hold, or a
 * throw, as D1 out of reach does. The rest of its database is untouched.
 * Set back however it ends.
 */
export const withMembershipReads = async <O extends Rpc.DurableObjectBranded>(
  stub: DurableObjectStub<O>,
  before: (read: number) => Promise<void>,
  during: () => Promise<void>
): Promise<void> => {
  const real = env.DB;
  let reads = 0;
  const db = new Proxy(real, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (property === "prepare") {
        return (query: string) => {
          const statement = target.prepare(query);
          if (
            // `memberReads`' first read: the membership's role, or staff's.
            !query.startsWith("select role, staff from (") ||
            (new Error("A read's caller").stack ?? "").includes(".batch")
          ) {
            return statement;
          }
          reads += 1;
          const read = reads;
          return new Proxy(statement, {
            get: (prepared, member) => {
              const got: unknown = Reflect.get(prepared, member);
              if (typeof got !== "function") {
                return got;
              }
              if (member === "bind") {
                return (...args: unknown[]): unknown => {
                  const bound = prepared.bind(...args);
                  return new Proxy(bound, {
                    get: (each, name) => {
                      const run: unknown = Reflect.get(each, name);
                      return typeof run === "function"
                        ? async (...runArgs: unknown[]): Promise<unknown> => {
                            await before(read);
                            return await Reflect.apply(run, each, runArgs);
                          }
                        : run;
                    },
                  });
                };
              }
              return (...args: unknown[]): unknown =>
                Reflect.apply(got, prepared, args);
            },
          });
        };
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  await setObjectDb(stub, db);
  try {
    await during();
  } finally {
    await setObjectDb(stub, real);
  }
};

/**
 * Runs `during` with every read of revocations the object makes (the
 * permissions query `revokedSince` sends) first going through `before`:
 * a wait, or a throw. The rest of its database is untouched. Set back
 * however it ends, through a stub of its own when `object` makes one: one
 * that saw the object restart is broken for good. A chat's code runs read
 * them in its own object.
 */
export const withRevocationReads = async <O extends Rpc.DurableObjectBranded>(
  object: DurableObjectStub<O> | (() => DurableObjectStub<O>),
  before: () => Promise<void>,
  during: () => Promise<void>
): Promise<void> => {
  const real = env.DB;
  const slowed = (statement: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(statement, {
      get: (target, property) => {
        const value: unknown = Reflect.get(target, property);
        if (typeof value !== "function") {
          return value;
        }
        if (property === "bind") {
          return (...args: unknown[]) => slowed(target.bind(...args));
        }
        return async (...args: unknown[]): Promise<unknown> => {
          await before();
          return await Reflect.apply(value, target, args);
        };
      },
    });
  const db = new Proxy(real, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (property === "prepare") {
        return (query: string) => {
          const statement = target.prepare(query);
          // Only `revokedSince`'s read: revocations since a run opened.
          return query.includes('"permissions"."revoked_at" >=')
            ? slowed(statement)
            : statement;
        };
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
  const stubOf = typeof object === "function" ? object : () => object;
  await setObjectDb(stubOf(), db);
  try {
    await during();
  } finally {
    await setObjectDb(stubOf(), real);
  }
};

/**
 * A revoked permission of `agentId` on a connection, stored as a
 * revocation leaves one: granted before, or (`granted: false`) a request
 * declined before anyone granted it; held everywhere, or in one chat.
 */
export const revokedRow = async (
  agentId: string,
  { granted, chat }: { granted: boolean; chat: ChatRef | null }
) => {
  await env.DB.prepare(
    `INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id,
      actions, binding, status, requested_by, requested_at, granted_by, granted_at,
      revoked_by, revoked_at, workspace_id, chat_id)
     VALUES (?, 'agent', ?, 'connection', ?, '["mail.search"]', ?, 'revoked', 'test', 0, ?, ?, 'test', ?, ?, ?)`
  )
    .bind(
      crypto.randomUUID(),
      agentId,
      crypto.randomUUID(),
      `R${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`.toUpperCase(),
      granted ? "test" : null,
      granted ? 0 : null,
      Date.now(),
      chat?.workspaceId ?? null,
      chat?.chatId ?? null
    )
    .run();
};

/** The chat's code run records, oldest first, as its own object keeps them. */
export const runRecords = async (stub: WorkspaceStub, chatId: string) =>
  await runInDurableObject(chatObjectOf(stub, chatId), (_instance, state) =>
    state.storage.sql
      .exec<Record<string, string | number | null>>(
        // Never the recall before a question, which every turn runs as a
        // run of its own (turn-recall.ts names its calls `recall_…`).
        "SELECT id, tool_call_id, source_hash, source_chars, agent, compatibility_date, runtime, cpu_limit, status FROM code_runs WHERE tool_call_id NOT LIKE 'recall\\_%' ESCAPE '\\' ORDER BY started_at"
      )
      .toArray()
  );

/** The call ID of each code step the chat's agent asked for, never a recall's. */
export const toolCallIds = async (stub: WorkspaceStub, chatId: string) => {
  const messages = await transcript(stub, chatId);
  return messages.flatMap((message) =>
    message.role === "assistant"
      ? message.content.flatMap((block) =>
          block.type === "toolCall" && block.name !== "searchBrain"
            ? [block.id]
            : []
        )
      : []
  );
};

/** New chats, and the code steps run in them, for people `idp` signs in. */
/** The binding a held chat's script searches its holding mail by (`heldChat`). */
const heldBinding = "HOLD";

/**
 * Where a held chat's script waits (`heldChat`): a search the mail server
 * answers only once the test releases it.
 */
export const heldCall = `await tools.connectionsCall({ connection: "${heldBinding}", action: "mail.search", input: { query: "hold" } })`;

export const chatsWith = (idp: Idp) => {
  /** A new chat for a person no other test uses, answered by `replies`. */
  const newChat = async (...replies: ProviderReply[]) => {
    // A member of the organization, whom no other test uses.
    const { userId } = await signedInWithRole(idp, "user");
    return await chatOf(userId, ...replies);
  };

  /**
   * {@link newChat}, the organization having chosen `models` (the first its
   * default), which answer with `replies`.
   */
  const newChatOn = async (models: string[], ...replies: ProviderReply[]) => {
    const chat = await newChat();
    const provider = await fakeProviderFor(models, ...replies);
    return { ...chat, provider };
  };

  /** Runs `code` as the chat's only code step, and returns what it gave. */
  const runStep = async (code: string) => {
    const { stub, chat, ask } = await newChat(codeStep(code), says("Done."));
    await ask("Run it.");
    const [result] = await codeResults(stub, chat.id);
    return result;
  };

  /** Runs `code` as the chat's only code step: what it gave, and how it ended. */
  const runEnded = async (code: string) => {
    const { stub, chat, ask } = await newChat(codeStep(code), says("Done."));
    await ask("Run it.");
    const [result] = await codeResults(stub, chat.id);
    const [status] = await codeStatuses(stub, chat.id);
    return { ...result, status };
  };

  /**
   * A chat whose agent an admin granted something, running `code` once,
   * and `revoke`, which revokes it.
   */
  const grantedChat = async (code: string) => {
    const admin = await signedInApi(idp, "admin");
    const { id: app } = await admin.api.apps.create({
      name: `Handbook ${crypto.randomUUID()}`,
    });
    const chat = await newChat(codeStep(code), says("Done."));
    const permission = await requestGranted(idp, admin, {
      subject: chat.agent,
      object: { type: "app", appId: app },
      actions: ["read"],
      binding: "HANDBOOK",
    });
    return {
      ...chat,
      revoke: async () => {
        await admin.api.permissions.revoke(permission);
      },
    };
  };

  /**
   * A chat whose script is held on one of its own calls until the test
   * releases it: `code` (with {@link heldCall} where it waits), run once,
   * by a chat whose agent may search a mail connection that answers a
   * search for `hold` only once released (mail-server.ts). `holding`
   * waits until the script waits there; `release` lets it go on. A script
   * has no timers: this is how it stays under way while a test cancels,
   * revokes or restarts.
   */
  const heldChat = async (
    code: string | ProviderReply,
    ...after: ProviderReply[]
  ) => {
    const admin = await signedInApi(idp, "admin");
    const mail = await mailConnection([], mailWithSearch, {
      audience: "everyone",
    });
    const chat = await newChat(
      typeof code === "string" ? codeStep(code) : code,
      ...(after.length === 0 ? [says("Done.")] : after)
    );
    await requestGranted(idp, admin, {
      subject: chat.agent,
      object: { type: "connection", connectionId: mail.id },
      actions: ["mail.search"],
      binding: heldBinding,
    });
    return {
      ...chat,
      admin,
      holding: async () => {
        await vi.waitFor(
          async () => {
            await expect(mail.holding()).resolves.toBe(true);
          },
          { timeout: 20_000, interval: 20 }
        );
      },
      release: async () => {
        await mail.release();
      },
    };
  };

  return { newChat, newChatOn, runStep, runEnded, grantedChat, heldChat };
};
