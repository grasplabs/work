import { agentErrors } from "@grasp-os/shared/agent";
import { isExpectedError } from "@grasp-os/shared/errors";
import { appIdSchema, chatKeyOf } from "@grasp-os/shared/ids";
import type { AppId, ChatRef, WorkspaceId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Subject } from "@grasp-os/shared/subject";

import { isChannelWorkspace } from "./personal-workspace.ts";

/**
 * Durable Objects keep their data in the EU. workerd doesn't implement
 * jurisdictions (tests, local dev) and on-prem has no Cloudflare jurisdiction,
 * so those pass `DURABLE_OBJECT_JURISDICTION=none` with `--var` or as a
 * binding; it is never set in wrangler.jsonc. Unset or any other value means
 * the EU, so a deployment can't leave it by mistake.
 */
/** The namespace to get an object from, in the EU unless turned off. */
export const inJurisdiction = <T extends Rpc.DurableObjectBranded | undefined>(
  env: Pick<Env, "DURABLE_OBJECT_JURISDICTION">,
  namespace: DurableObjectNamespace<T>
): DurableObjectNamespace<T> =>
  env.DURABLE_OBJECT_JURISDICTION === "none"
    ? namespace
    : namespace.jurisdiction("eu");

/** The object that hosts an App's server code (app.ts), named by the App's ID. */
export const appHost = (
  env: Pick<Env, "APPS" | "DURABLE_OBJECT_JURISDICTION">,
  app: AppId
) => inJurisdiction(env, env.APPS).getByName(app);

/**
 * An App's preview of its draft (app-preview.ts), named by the App's ID:
 * one per App, shared by everyone who builds it.
 */
export const appPreview = (
  env: Pick<Env, "APP_PREVIEWS" | "DURABLE_OBJECT_JURISDICTION">,
  app: AppId
) => inJurisdiction(env, env.APP_PREVIEWS).getByName(app);

/**
 * A workflow's draft object (draft-watch.ts), named by its subject: its
 * draft and the pages that follow it. One named for an App holds neither.
 */
export const draftWatch = (
  env: Pick<Env, "DRAFT_WATCHES" | "DURABLE_OBJECT_JURISDICTION">,
  { kind, id }: Subject
) => inJurisdiction(env, env.DRAFT_WATCHES).getByName(`${kind}:${id}`);

/**
 * The object whose pages follow `subject`'s draft (draft-followers.ts):
 * an App's own (`appPreview`), a workflow's draft object.
 */
export const draftFollowed = (
  env: Pick<
    Env,
    "APP_PREVIEWS" | "DRAFT_WATCHES" | "DURABLE_OBJECT_JURISDICTION"
  >,
  subject: Subject
): { fetch: (url: string, init: RequestInit) => Promise<Response> } =>
  subject.kind === "app"
    ? appPreview(env, appIdSchema.parse(subject.id))
    : draftWatch(env, subject);

/** A stub of a chat's own object, as `chatSession` answers it. */
type ChatSessionStub = ReturnType<Env["CHAT_SESSIONS"]["getByName"]>;

/** A stub of a chat app conversation's object, as `channelConversation` answers it. */
type ChannelConversationStub = ReturnType<
  Env["CHANNEL_CONVERSATIONS"]["getByName"]
>;

/** Where an env made by `withOwnChat` keeps its chat's object. */
const ownChatKey = Symbol("ownChat");

/** The namespaces of the objects that hold a conversation, each refusing a stub of its own (`withOwnChat`). */
const conversationNamespaces = [
  "CHAT_SESSIONS",
  "CHANNEL_CONVERSATIONS",
] as const;

/**
 * `namespace`, refusing a stub of the object named `name`: the chat's own,
 * which its own work reaches in process (`withOwnChat`), never through a
 * stub. One asked for anyway came through an env made anew from the
 * object's, which lost what answers in process: refused at once, with
 * where, rather than let the turn's calls go deeper with each one.
 */
const refusingOwn = (namespace: object, name: string): object =>
  new Proxy(namespace, {
    get: (target, property): unknown => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      return (...args: unknown[]): unknown => {
        if (property === "getByName" && args[0] === name) {
          const error = new Error(
            "A chat's own work reached its object through a stub."
          );
          log.error("chat.own_stub", {
            chatSession: name,
            ...errorFields(error),
          });
          throw error;
        }
        const made: unknown = Reflect.apply(value, target, args);
        return property === "jurisdiction" &&
          typeof made === "object" &&
          made !== null
          ? refusingOwn(made, name)
          : made;
      };
    },
  });

/**
 * `env` for the work a conversation's object does for its own
 * conversation, a chat's or a chat app's (conversation-object.ts
 * `ownEnv`): its turns, the tools and code runs they make, its surface.
 * In it, `chatSession`, `channelConversation` and `conversation` answer
 * that conversation with `own`, the object itself, in process: work done for a
 * turn never calls into the object that runs it through a stub. On
 * Cloudflare such a call is a request of its own, into the object, and
 * becomes the object's newest: every call the turn makes after it is
 * counted one deeper, until the runtime's limit on how deep a request may
 * go (32 Worker invocations, https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/#limits)
 * refuses them all. Its namespaces refuse a stub of the object
 * itself (`refusingOwn`), so an env made anew from this one fails loudly
 * instead of calling back in. Read through to `env`, so what a test sets
 * in the object's env holds here too.
 */
export const withOwnChat = <E extends object>(
  env: E,
  name: string,
  own: object
): E =>
  // SAFETY: an object made from `env` reads every binding of it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  Object.create(env, {
    [ownChatKey]: { value: { name, own } },
    ...Object.fromEntries(
      conversationNamespaces.map((binding) => [
        binding,
        {
          get: (): unknown => {
            const namespace: unknown = Reflect.get(env, binding);
            return typeof namespace === "object" && namespace !== null
              ? refusingOwn(namespace, name)
              : namespace;
          },
        },
      ])
    ),
  }) as E;

/** The conversation's object `env` answers in process (`withOwnChat`), if `name` is its. */
const ownChatOf = <Binding extends (typeof conversationNamespaces)[number]>(
  env: object,
  name: string,
  _binding: Binding
): ReturnType<Env[Binding]["getByName"]> | undefined => {
  const own: unknown = Reflect.get(env, ownChatKey);
  if (
    typeof own !== "object" ||
    own === null ||
    Reflect.get(own, "name") !== name
  ) {
    return undefined;
  }
  // SAFETY: `withOwnChat` keeps the object itself, whose methods its
  // callers call and await as they would its stub's: every answer is plain
  // data either way.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return Reflect.get(own, "own") as ReturnType<Env[Binding]["getByName"]>;
};

/**
 * Refuses a chat app conversation's workspace (`channel:<person>`) where
 * a person's Workspace or a chat in Grasp is meant: never an object made
 * for it, as no such chat.
 */
const requireNoChannel = (workspaceId: string): void => {
  if (isChannelWorkspace(workspaceId)) {
    throw agentErrors.create("agent.chat_not_found");
  }
};

/**
 * A chat's own object (chat-session.ts): its agent's turns, named by the
 * chat's ref (`chatKeyOf`), never its ID alone. Within that object's own
 * work (`withOwnChat`), the object itself. A chat app conversation's ref
 * is refused (`conversation`).
 */
export const chatSession = (
  env: Pick<Env, "CHAT_SESSIONS" | "DURABLE_OBJECT_JURISDICTION">,
  chat: ChatRef
): ChatSessionStub => {
  requireNoChannel(chat.workspaceId);
  const name = chatKeyOf(chat);
  return (
    ownChatOf(env, name, "CHAT_SESSIONS") ??
    inJurisdiction(env, env.CHAT_SESSIONS).getByName(name)
  );
};

/**
 * A person's conversation in a chat app thread (channel-conversation.ts),
 * named by its ref under `channel:<person>` (channel-threads.ts). Within
 * that object's own work (`withOwnChat`), the object itself.
 */
export const channelConversation = (
  env: Pick<Env, "CHANNEL_CONVERSATIONS" | "DURABLE_OBJECT_JURISDICTION">,
  ref: ChatRef
): ChannelConversationStub => {
  const name = chatKeyOf(ref);
  return (
    ownChatOf(env, name, "CHANNEL_CONVERSATIONS") ??
    inJurisdiction(env, env.CHANNEL_CONVERSATIONS).getByName(name)
  );
};

/**
 * The object of conversation `ref`, whichever kind it is: a chat in Grasp
 * (`chatSession`), or a chat app conversation, which its ref's workspace
 * marks (`channel:`), with no lookup. What reaches a conversation's agent
 * by its ref goes through here: its tool stubs, decisions made outside it.
 */
export const conversation = (
  env: Pick<
    Env,
    "CHAT_SESSIONS" | "CHANNEL_CONVERSATIONS" | "DURABLE_OBJECT_JURISDICTION"
  >,
  ref: ChatRef
) =>
  isChannelWorkspace(ref.workspaceId)
    ? channelConversation(env, ref)
    : chatSession(env, ref);

/**
 * A workspace's object (workspace.ts): its chats and their agent. Never a
 * chat app conversation's workspace, which no Workspace object is.
 */
export const workspace = (
  env: Pick<Env, "WORKSPACES" | "DURABLE_OBJECT_JURISDICTION">,
  id: WorkspaceId
) => {
  requireNoChannel(id);
  return inJurisdiction(env, env.WORKSPACES).getByName(id);
};

/** How many times a call to an object is made, should a restart break it. */
const callAttempts = 3;

/** How long before the second attempt; each later one waits twice as long. */
const retryAfterMs = 100;

/**
 * How the platform's error begins when an object's `blockConcurrencyWhile`
 * ran past its limit (30 s) and the object was reset: marked `overloaded`
 * as well as `durableObjectReset`, though the object that takes the next
 * attempt is a new one.
 */
const blockOverrun =
  "A call to blockConcurrencyWhile() in a Durable Object waited for too long.";

/**
 * Whether `error` is the platform's word that a call to an object broke on
 * its way, so making it again may go through: the object reset under it
 * (`durableObjectReset`, its restart, a deploy, `ctx.abort`), or anything
 * else the platform marks `retryable` (a lost connection). Never an
 * `overloaded` object, as Cloudflare advises for Durable Object calls, but
 * for one reset for a `blockConcurrencyWhile` that ran too long, which
 * every call waiting behind it fails with. Never an error the object
 * threw itself.
 */
const brokeOnTheWay = (error: unknown): boolean => {
  if (!(error instanceof Error) || isExpectedError(error)) {
    return false;
  }
  const reset = Reflect.get(error, "durableObjectReset") === true;
  if (Reflect.get(error, "overloaded") === true) {
    return reset && error.message.startsWith(blockOverrun);
  }
  return reset || Reflect.get(error, "retryable") === true;
};

/**
 * Makes `call` to an object, again when it broke on its way
 * (`brokeOnTheWay`), after a short wait that doubles, at most
 * `callAttempts` times in all. `call` makes a stub of its own each
 * attempt: one to an object that restarted stays broken. Only for a call
 * that is safe to make twice: one that broke may have run.
 */
export const callObject = async <T>(call: () => Promise<T>): Promise<T> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- again only once it broke
      return await call();
    } catch (error) {
      if (attempt >= callAttempts || !brokeOnTheWay(error)) {
        throw error;
      }
      log.warn("object.call_retried", { attempt, ...errorFields(error) });
      // oxlint-disable-next-line no-await-in-loop -- the wait before the next attempt
      await scheduler.wait(retryAfterMs * 2 ** (attempt - 1));
    }
  }
};
