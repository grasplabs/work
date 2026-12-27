import { agentErrors } from "@grasp-os/shared/agent";
import { isExpectedError } from "@grasp-os/shared/errors";
import { appIdSchema, chatKeyOf } from "@grasp-os/shared/ids";
import type { AppId, ChatRef, WorkspaceId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { releasedAnswer } from "@grasp-os/shared/rpc-answers";
import type { Subject } from "@grasp-os/shared/subject";
import { DurableObject } from "cloudflare:workers";

import { isChannelWorkspace } from "./personal-workspace.ts";

/**
 * Where an object's env keeps the object it belongs to
 * (`objectEnv`): its ID, and, in the env of the work it does for
 * itself (`withOwnObject`), the object.
 */
const ownKey = Symbol("ownObject");

/** The object an env belongs to: its ID, and the object itself within its own work. */
interface Own {
  readonly id: DurableObjectId;
  readonly object?: object;
}

/** The object `env` belongs to (`objectEnv`), if it is an object's. */
const ownOf = (env: object): Own | undefined => {
  const own: unknown = Reflect.get(env, ownKey);
  // SAFETY: only `objectEnv` and `withOwnObject` set it, as an `Own`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return typeof own === "object" && own !== null ? (own as Own) : undefined;
};

/**
 * `env` belonging to `own` (`ownOf`): every binding read from `env`, and
 * every one set or deleted set or deleted there, so what a test sets in
 * an object's env holds for every object, as the runtime gives them all
 * one env.
 */
const ownedBy = <E extends object>(env: E, own: Own): E =>
  new Proxy(env, {
    get: (target, property): unknown =>
      property === ownKey ? own : Reflect.get(target, property),
  });

/** Whether `value` is an object's ID, as `get` takes one. */
const isObjectId = (value: unknown): value is DurableObjectId =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "equals") === "function";

/**
 * Whether `namespace`'s object named `name` is the one of `id`: by its
 * name first, so a namespace a test stands in with isn't asked for an ID
 * for every other name.
 */
const isNamed = (
  namespace: DurableObjectNamespace,
  name: string,
  id: DurableObjectId
): boolean =>
  (id.name === undefined || id.name === name) &&
  namespace.idFromName(name).equals(id);

/**
 * Refuses a stub of an object made by its own work: through `get` or
 * `getByName`, whichever helper named it. A call into an object from
 * inside itself, through a stub, is a request of its own into the object.
 * workerd crashes the whole process when it resets an object (an abort,
 * a failed storage write) while such a call is still open and a newer
 * request into the object is too: "Promise callback destroyed itself", in
 * its teardown of the object's requests (December 2026, workerd
 * 1.20261113.1 to 1.20261129.1). On Cloudflare each such call also counts
 * one deeper toward the limit on how deep a request may go (32 Worker
 * invocations, https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/#limits).
 * An object's work for itself reaches it in process (`withOwnObject`,
 * `objectNamed`), so one asked for anyway is a mistake: refused at once,
 * with where.
 */
const refusingOwn = <T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  id: DurableObjectId
): DurableObjectNamespace<T> =>
  new Proxy(namespace, {
    get: (target, property): unknown => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      return (...args: unknown[]): unknown => {
        const [first] = args;
        const itself =
          property === "get"
            ? isObjectId(first) && first.equals(id)
            : property === "getByName" && isNamed(target, String(first), id);
        if (itself) {
          const error = new Error(
            "An object's own work reached the object through a stub."
          );
          log.error("object.own_stub", {
            object: id.name ?? id.toString(),
            ...errorFields(error),
          });
          throw error;
        }
        return Reflect.apply(value, target, args);
      };
    },
  });

/**
 * Whether this deployment keeps its data in the EU. Its databases and
 * buckets are created in the same jurisdiction as its Durable Objects
 * (the deployer's hosting/), so this one binding says it for all of them:
 * `DURABLE_OBJECT_JURISDICTION=none` where staff chose none, and where
 * there is none to choose, on workerd (tests, local dev, on-prem). It is
 * never set in wrangler.jsonc. Unset or any other value means the EU, so a
 * deployment can't leave it by mistake.
 */
export const keepsDataInEu = (
  env: Pick<Env, "DURABLE_OBJECT_JURISDICTION">
): boolean => env.DURABLE_OBJECT_JURISDICTION !== "none";

/**
 * The namespace to get an object from, in the EU unless turned off. In
 * an object's env, it refuses a stub of that object (`refusingOwn`).
 */
export const inJurisdiction = <T extends Rpc.DurableObjectBranded | undefined>(
  env: Pick<Env, "DURABLE_OBJECT_JURISDICTION">,
  namespace: DurableObjectNamespace<T>
): DurableObjectNamespace<T> => {
  const found = keepsDataInEu(env) ? namespace.jurisdiction("eu") : namespace;
  const own = ownOf(env);
  return own === undefined ? found : refusingOwn(found, own.id);
};

/**
 * `env` for the object `ctx` is the state of, belonging to it (`ownOf`):
 * every namespace `inJurisdiction` gives in it refuses a stub of that
 * object (`refusingOwn`). Every object of core's takes its env through
 * this as it is made: core's own classes extend `CoreObject`, and those of
 * a package's class with core's work in them (the Brain's store, the
 * clock, workflow runs) call it in their constructors. So no object calls
 * itself through a stub.
 */
export const objectEnv = <E extends object>(
  env: E,
  ctx: DurableObjectState
): E => ownedBy(env, { id: ctx.id });

/** A Durable Object of core's, its env its own (`objectEnv`). */
export abstract class CoreObject extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, objectEnv(env, ctx));
  }
}

/**
 * `env` for the work an object does for itself: a chat's turns, the tools
 * and code runs they make (conversation-object.ts `ownEnv`), the
 * onboarding's hooks (onboarding/store.ts). In it, `objectNamed` answers
 * that object with `object`, the object itself, in process: its own work
 * never calls into it through a stub (`refusingOwn`). Read through to
 * `env`, so what a test sets in the object's env holds here too.
 */
export const withOwnObject = <E extends object>(
  env: E,
  ctx: DurableObjectState,
  object: object
): E => ownedBy(env, { id: ctx.id, object });

/**
 * The object named `name` of `namespace` (already in its jurisdiction)
 * when `env` is that object's own work (`withOwnObject`): the object
 * itself, in process. Otherwise nothing, for the caller to reach it
 * through a stub as it does.
 */
export const ownObjectNamed = <T extends Rpc.DurableObjectBranded | undefined>(
  env: object,
  namespace: DurableObjectNamespace<T>,
  name: string
): DurableObjectStub<T> | undefined => {
  const own = ownOf(env);
  if (own?.object === undefined || !isNamed(namespace, name, own.id)) {
    return undefined;
  }
  // SAFETY: the object itself, whose methods its callers call and await
  // as they would its stub's: every answer is plain data either way.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return own.object as DurableObjectStub<T>;
};

/**
 * The object of `namespace` named `name`, as `env` reaches it: within an
 * object's own work (`withOwnObject`) that object itself, in process,
 * otherwise a stub.
 */
export const objectNamed = <T extends Rpc.DurableObjectBranded | undefined>(
  env: Pick<Env, "DURABLE_OBJECT_JURISDICTION">,
  namespace: DurableObjectNamespace<T>,
  name: string
): DurableObjectStub<T> => {
  const found = inJurisdiction(env, namespace);
  return ownObjectNamed(env, found, name) ?? found.getByName(name);
};

/**
 * The object that hosts an App's server code (apps/app.ts), named by the App's
 * ID.
 */
export const appObject = (
  env: Pick<Env, "APPS" | "DURABLE_OBJECT_JURISDICTION">,
  app: AppId
) => inJurisdiction(env, env.APPS).getByName(app);

/**
 * An App's preview of its draft (apps/drafts/preview.ts), named by the App's
 * ID: one per App, shared by everyone who builds it.
 */
export const appPreview = (
  env: Pick<Env, "APP_PREVIEWS" | "DURABLE_OBJECT_JURISDICTION">,
  app: AppId
) => inJurisdiction(env, env.APP_PREVIEWS).getByName(app);

/**
 * Workflow `id`'s draft object (workflows/draft-object.ts), named by its
 * subject: its draft and the pages that follow it.
 */
export const draftWatch = (
  env: Pick<Env, "DRAFT_WATCHES" | "DURABLE_OBJECT_JURISDICTION">,
  id: string
) => inJurisdiction(env, env.DRAFT_WATCHES).getByName(`workflow:${id}`);

/**
 * A client connector's draft object (connections/connector-draft.ts), named by
 * its subject, as a workflow's is: its draft and the pages that follow it.
 */
export const connectorDraft = (
  env: Pick<Env, "CONNECTOR_DRAFTS" | "DURABLE_OBJECT_JURISDICTION">,
  id: string
) => inJurisdiction(env, env.CONNECTOR_DRAFTS).getByName(`connector:${id}`);

/**
 * The object whose pages follow `subject`'s draft (apps/drafts/followers.ts):
 * an App's own (`appPreview`), a workflow's or a connector's draft object.
 */
export const draftFollowed = (
  env: Pick<
    Env,
    | "APP_PREVIEWS"
    | "DRAFT_WATCHES"
    | "CONNECTOR_DRAFTS"
    | "DURABLE_OBJECT_JURISDICTION"
  >,
  subject: Subject
): { fetch: (url: string, init: RequestInit) => Promise<Response> } => {
  if (subject.kind === "app") {
    return appPreview(env, appIdSchema.parse(subject.id));
  }
  return subject.kind === "workflow"
    ? draftWatch(env, subject.id)
    : connectorDraft(env, subject.id);
};

/** A stub of a chat's own object, as `chatSession` answers it. */
type ChatSessionStub = ReturnType<Env["CHAT_SESSIONS"]["getByName"]>;

/** A stub of a chat app conversation's object, as `channelConversation` answers it. */
type ChannelConversationStub = ReturnType<
  Env["CHANNEL_CONVERSATIONS"]["getByName"]
>;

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
 * A chat's own object (chat/session.ts): its agent's turns, named by the
 * chat's ref (`chatKeyOf`), never its ID alone. Within that object's own
 * work (`withOwnObject`), the object itself. A chat app conversation's ref
 * is refused (`conversation`).
 */
export const chatSession = (
  env: Pick<Env, "CHAT_SESSIONS" | "DURABLE_OBJECT_JURISDICTION">,
  chat: ChatRef
): ChatSessionStub => {
  requireNoChannel(chat.workspaceId);
  return objectNamed(env, env.CHAT_SESSIONS, chatKeyOf(chat));
};

/**
 * A person's conversation in a chat app thread (channels/conversation.ts),
 * named by its ref under `channel:<person>` (channels/threads.ts). Within
 * that object's own work (`withOwnObject`), the object itself.
 */
export const channelConversation = (
  env: Pick<Env, "CHANNEL_CONVERSATIONS" | "DURABLE_OBJECT_JURISDICTION">,
  ref: ChatRef
): ChannelConversationStub =>
  objectNamed(env, env.CHANNEL_CONVERSATIONS, chatKeyOf(ref));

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
 * A workspace's object (chat/workspace.ts): its chats and their agent. Within
 * that object's own work (`withOwnObject`), the object itself. Never a
 * chat app conversation's workspace, which no Workspace object is.
 */
export const workspace = (
  env: Pick<Env, "WORKSPACES" | "DURABLE_OBJECT_JURISDICTION">,
  id: WorkspaceId
) => {
  requireNoChannel(id);
  return objectNamed(env, env.WORKSPACES, id);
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
 * every call waiting behind it fails with. Never an expected error (one
 * with a code of ours); but a platform error the object's own code ran
 * into, such as a storage call that broke, counts when the platform marks
 * it `retryable`.
 */
export const brokeOnTheWay = (error: unknown): boolean => {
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
 * that is safe to make twice: one that broke may have run. Its answer
 * comes back as data, the call released (`releasedAnswer`), so an object
 * may return it on from a method of its own without holding that
 * method's call, and its caller's, open: only for a call answered with
 * data.
 */
export const callObject = async <T>(call: () => Promise<T>): Promise<T> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- again only once it broke
      return releasedAnswer(await call());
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

export const teammateObject = (env: Env, id: string) =>
  inJurisdiction(env, env.TEAMMATES).getByName(id);
