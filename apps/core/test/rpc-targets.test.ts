import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import type { RpcTarget } from "capnweb";
import { RpcPromise, RpcStub } from "capnweb";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import type { PageFrameRpc } from "../src/app-frame-rpc.ts";
import type { Acting } from "../src/auth/identity.ts";
import { connectionSession } from "../src/guest-access.ts";
import { CoreRpcTarget } from "../src/rpc-target.ts";
import { browserApi } from "../src/rpc.ts";
import type { CoreRpc } from "../src/rpc.ts";
import {
  sessionAreaNames,
  sessionAreas,
  SessionRpc,
} from "../src/session-rpc.ts";
import type { SessionArea, SessionAreaName } from "../src/session-rpc.ts";
import { workflowDraft } from "../src/workflow-editor.ts";
import { createWorkflowResource } from "../src/workflow-resources.ts";
import { startWorkflow } from "../src/workflow-starts.ts";
import { startCandidateRun } from "../src/workflows/candidate-runs.ts";
import { release } from "./apps.ts";
import { objectSchema } from "./json-workflow-apps.ts";
import { mockSessionIdp, openedApp } from "./page-client.ts";
import { heldFrame } from "./page-frames.ts";
import { endedCandidateRun, endedRun } from "./run-follows.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { startedThrough } from "./started-chats.ts";
import { setup } from "./teammate-review.ts";
import { idleStep, publishDefinition } from "./workflow-publishing.ts";

// Every object a browser can call over core's connection, held to the
// bounds every argument of a call gets (rpc-target.ts). How that could
// fail, each tried below or by the type check of `calls`:
// - A getter hands out a target that derives from RpcTarget some other
//   way: through another module (workerflow's `Subscription`), which the
//   lint rule can't follow. Its methods would take arguments as deep and
//   as big as pushes and pipelines build them.
// - A method answers a workerd stub (a Durable Object's, a service's, a
//   Subscription's): Cap'n Web forwards the browser's calls straight to
//   it, past any bounded base, to code that trusts its caller.
// - A method answers a function, or data holding a target, a stub or a
//   function: each is as callable by the browser as a target is.
// - A target only a call hands out (`chats.watch`, a frame's
//   `watchQuery`) is never looked at, because nothing gets to it without
//   arguments.
// - A getter hands out a promise of a target (a session's area, which
//   loads at its first call): what it resolves to is never looked at,
//   or an area is added that no getter hands out.
//
// So the objects are built as rpc.ts builds them for a connection
// (`browserApi`), signed out and signed in, and as app-frame-rpc.ts
// builds a frame's socket's (`PageFrameRpc`), and walked: every getter of
// every target reached, read; each area of the session, built from the one
// list of them its getters build from (`sessionAreas`), the check through
// its class from there; every method that may answer something callable,
// called (`calls`, which the type check makes list each one); whatever
// comes back, looked through. Everything callable it finds must be a
// CoreRpcTarget, and every promise one the walk resolved. A getter or
// method added later is walked without a change here, or the type check
// asks for its call.

const idp = mockSessionIdp();

// What the type check counts as a method that may answer something
// callable, read from what the method is declared to answer. One that
// answers `any` may answer anything; one typed `unknown` is taken to
// answer data, as plain values passed on are typed. A stub hidden behind
// a cast to data isn't asked for: a review catches that, not this.

/** Whether `T` is `any`. */
type IsAny<T> = 0 extends 1 & T ? true : false;

/** What holds nothing callable: the data a call answers. */
type Leaf =
  | string
  | number
  | bigint
  | boolean
  | symbol
  | null
  | undefined
  | Date
  | ArrayBuffer
  | ArrayBufferView
  | Blob
  // A download (`audit.export`): read, not called.
  | ReadableStream;

/** How deep the check looks: past any data a call answers. */
type Deep = [0, 0, 0, 0, 0, 0, 0, 0];

/**
 * `true` if `T` may hold something a browser could call: a function, a
 * target or a stub (an object with a method), at any depth up to
 * {@link Deep}.
 */
type HoldsCallable<T, Depth extends unknown[] = []> =
  IsAny<T> extends true
    ? true
    : Depth["length"] extends Deep["length"]
      ? false
      : T extends Leaf
        ? false
        : T extends (...args: never) => unknown
          ? true
          : T extends readonly (infer Item)[]
            ? HoldsCallable<Item, [...Depth, 0]>
            : T extends ReadonlyMap<infer K, infer V>
              ? HoldsCallable<K | V, [...Depth, 0]>
              : T extends ReadonlySet<infer Item>
                ? HoldsCallable<Item, [...Depth, 0]>
                : T extends object
                  ? true extends {
                      [K in keyof T]-?: HoldsCallable<T[K], [...Depth, 0]>;
                    }[keyof T]
                    ? true
                    : false
                  : false;

/** What a browser calls on a target: its members but Cap'n Web's brand. */
type Member<T> = Exclude<keyof T, keyof RpcTarget> & string;

/**
 * What `T`'s member `K` hands out, as the check follows it: a session's
 * area as its class, as the one list of them builds it (`sessionAreas`),
 * whose getter hands out Cap'n Web's promise of it; anything else as it is
 * declared: the getter's own declared type must be Cap'n Web's promise of
 * its area, or it stays as it is declared. A getter of a promise no area
 * is named after stays a promise, which the check can't look into
 * ({@link Unfollowable}).
 */
type Handed<T, K extends keyof T> = T extends SessionRpc
  ? K extends SessionAreaName
    ? [T[K]] extends [RpcPromise<SessionArea<K>>]
      ? SessionArea<K>
      : T[K]
    : T[K]
  : T[K];

/** A bounded target, as its type says: what the type check looks into. */
type Bounded = InstanceType<typeof CoreRpcTarget>;

/**
 * The bounded targets a getter or an answer of type `T` may hand out:
 * each of a union's (`Holder | undefined`), so none hides behind another.
 */
type BoundedIn<T> = Extract<NonNullable<T>, Bounded>;

/**
 * Whether `T` may hand out something callable other than a target typed
 * as its CoreRpcTarget class: an interface (`ChatsApi`), a stub, a
 * function. The check can't look into it, so it can't ask for the calls
 * of its methods: such a getter or answer fails the check instead
 * (`Unfollowable`), until it is typed as its class.
 */
type HidesCallable<T> =
  true extends HoldsCallable<Exclude<NonNullable<T>, Bounded>> ? true : false;

/**
 * What the check asks `calls` for at `Path` when it can't look into what's
 * there: no call can be named so, so the check stays failed.
 */
type Unfollowable<Path extends string> =
  `${Path}: type it as its CoreRpcTarget class`;

/**
 * Everything the check asks for past `Path`, where `V` is handed out: the
 * calls of each bounded target's own, and a failure for anything callable
 * it can't look into.
 */
type Past<V, Path extends string, Depth extends unknown[]> =
  | EachTarget<BoundedIn<V>, `${Path}.`, Depth>
  | (HidesCallable<V> extends true ? Unfollowable<Path> : never);

/** {@link CallableAnswers} of each target of a union, none if there's none. */
type EachTarget<T, Prefix extends string, Depth extends unknown[]> = [
  T,
] extends [never]
  ? never
  : T extends unknown
    ? CallableAnswers<T, Prefix, [...Depth, 0]>
    : never;

/**
 * The path, from `T`, of every method that may answer something
 * callable, through every getter and every answer that is a bounded
 * target: as `walk` names them (`authenticate.chats.watch`). Anything
 * else callable a getter or an answer may hand out, the check can't look
 * into, and asks for what no call can satisfy ({@link Unfollowable}).
 */
type CallableAnswers<
  T,
  Prefix extends string = "",
  Depth extends unknown[] = [],
> = Depth["length"] extends Deep["length"]
  ? never
  : {
      [K in Member<T>]: Handed<T, K> extends (...args: never) => infer Answer
        ? true extends HoldsCallable<Awaited<Answer>>
          ? `${Prefix}${K}` | Past<Awaited<Answer>, `${Prefix}${K}`, Depth>
          : never
        : Past<Handed<T, K>, `${Prefix}${K}`, Depth>;
    }[Member<T>];

/** What `T`'s member `K` hands out that is followed: its bounded targets. */
type Next<T, K extends string> = K extends keyof T
  ? Handed<T, K> extends (...args: never) => infer Answer
    ? BoundedIn<Awaited<Answer>>
    : BoundedIn<Handed<T, K>>
  : never;

/** The target `Path`'s last method is called on. */
type Owner<T, Path extends string> = Path extends `${infer Head}.${infer Rest}`
  ? Owner<Next<T, Head>, Rest>
  : T;

/** What each call is made with, beyond what it makes itself. */
interface Fixture {
  /** An App with the approval workflow, if the person built it. */
  app: string;
  /**
   * A workflow the person built, with a run of it and a test run of its
   * draft, if they did.
   */
  workflow: { id: string; run: string; candidateRun: string };
  /** The person signed in, if anyone is. */
  userId: string;
  /** What a call handed out that holds something, to let go of after. */
  held: Disposable[];
  /**
   * The session's areas, if anyone is signed in: built from the one list
   * of them its getters build from (`sessionAreas`), as rpc.ts builds the
   * session, for the person the connection reads.
   */
  areas: Readonly<Record<string, () => Promise<unknown>>> | undefined;
}

/**
 * A page's callback, as a stub, as Cap'n Web hands one to core, typed as
 * the callback core's methods take; and once something was pushed to it.
 */
const pageStub = () => {
  const pushed = Promise.withResolvers<true>();
  // Calling a stub answers a promise, which core never waits on.
  // oxlint-disable-next-line typescript/no-misused-promises, typescript/strict-void-return -- see above
  const stub: () => void = new RpcStub(() => {
    pushed.resolve(true);
  });
  return { stub, pushed: pushed.promise };
};

/** What's held, kept to be released once the walk is done. */
const holding = <T extends Disposable>(held: Disposable[], value: T): T => {
  held.push(value);
  return value;
};

/**
 * How to call each method that may answer something callable, as a page
 * calls it. The type check fails while one is missing, or one is listed
 * that isn't one.
 */
const calls = {
  authenticate: (core) => core.authenticate(),
  // Handed out to anyone: its calls read the session again (src/onboarding/interview-rpc.ts).
  interview: async (core) => await core.interview(),
  "authenticate.chats.watch": async (chats, { held }) => {
    const { id } = await startedThrough(chats, "Walked");
    const page = pageStub();
    const subscription = holding(held, await chats.watch(id, null, page.stub));
    // The chat as it is now, pushed at once: let go of after that, as a
    // page does, not while it's on its way.
    await page.pushed;
    return subscription;
  },
  "authenticate.chats.watchList": async (chats, { held }) => {
    const page = pageStub();
    const subscription = holding(held, await chats.watchList(page.stub));
    // The whole list, pushed at once: let go of after that.
    await page.pushed;
    return subscription;
  },
  "authenticate.drafts.watch": async (drafts, { app, held }) => {
    const page = pageStub();
    // Held, and let go of, as a page does: it pushes only after a write.
    return holding(
      held,
      await drafts.watch({ kind: "app", id: app }, page.stub)
    );
  },
  "authenticate.teammates.follow": async (teammates, { held }) => {
    const { teammateId } = await teammates.create({
      ...setup,
      key: crypto.randomUUID(),
    });
    const page = pageStub();
    // Held, and let go of, as a page does: it pushes only after a change.
    return holding(held, await teammates.follow({ teammateId }, page.stub));
  },
  "authenticate.workflowResources.watchRun": async (
    workflowResources,
    { workflow, held }
  ) => {
    const page = pageStub();
    const subscription = holding(
      held,
      await workflowResources.watchRun(workflow.id, workflow.run, page.stub)
    );
    // Told at once as it follows: let go of after that.
    await page.pushed;
    return subscription;
  },
  "authenticate.workflowResources.watchCandidateRun": async (
    workflowResources,
    { workflow, held }
  ) => {
    const page = pageStub();
    const subscription = holding(
      held,
      await workflowResources.watchCandidateRun(
        workflow.id,
        workflow.candidateRun,
        page.stub
      )
    );
    await page.pushed;
    return subscription;
  },
  "authenticate.pages.watchVersion": async (pages, { app, held }) => {
    const page = pageStub();
    const subscription = holding(
      held,
      await pages.watchVersion(app, page.stub)
    );
    await page.pushed;
    return subscription;
  },
} satisfies {
  [Path in CallableAnswers<CoreRpc>]: (
    owner: Owner<CoreRpc, Path>,
    fixture: Fixture
  ) => unknown;
};

/**
 * How to call each method of a frame's socket that may answer something
 * callable, as its runtime calls it; checked as `calls` is.
 */
const frameCalls = {
  watchQuery: async (frame, { held }) => {
    const page = pageStub();
    const subscription = holding(held, await frame.watchQuery("{}", page.stub));
    await page.pushed;
    return subscription;
  },
} satisfies {
  [Path in CallableAnswers<PageFrameRpc>]: (
    owner: Owner<PageFrameRpc, Path>,
    fixture: Fixture
  ) => unknown;
};

/** Each of `calls`, by its path, to look up as the walk reaches a method. */
type CallsByPath = ReadonlyMap<
  string,
  (owner: never, fixture: Fixture) => unknown
>;

/** A value that holds nothing callable and isn't looked into. */
const isLeaf = (value: object): boolean =>
  value instanceof Date ||
  value instanceof ArrayBuffer ||
  ArrayBuffer.isView(value) ||
  value instanceof Blob ||
  value instanceof ReadableStream;

/** Plain data's parts: an array's, a map's, a set's, a plain object's. */
const partsOf = (value: object): [string, unknown][] | undefined => {
  if (Array.isArray(value)) {
    return value.map((item: unknown, index) => [String(index), item]);
  }
  if (value instanceof Map) {
    return [...value].flatMap(([key, item]: [unknown, unknown], index) => [
      [`key ${index}`, key],
      [String(key), item],
    ]);
  }
  if (value instanceof Set) {
    return [...value].map((item: unknown, index) => [String(index), item]);
  }
  const prototype: unknown = Reflect.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null
    ? Object.entries(value)
    : undefined;
};

/** What the walk found, from one root. */
interface Walked {
  /** Every target reached, by where: `path: class`. */
  targets: string[];
  /** Every method of `calls` it called, by path. */
  called: string[];
  /** The methods of `calls` that refused, by path. */
  refused: string[];
  /**
   * Everything callable it found that isn't a CoreRpcTarget, and anything
   * it can't look into: a promise it didn't resolve, an area no getter
   * hands out.
   */
  unbounded: string[];
}

/**
 * Walks everything a browser reaches from `root`: each target's getters
 * and the methods in `callsByPath`, down every target they hand out, and
 * the data around them.
 */
const walk = async (
  root: Bounded,
  fixture: Fixture,
  callsByPath: CallsByPath
): Promise<Walked> => {
  const walked: Walked = {
    targets: [],
    called: [],
    refused: [],
    unbounded: [],
  };
  const seen = new WeakSet<object>();
  /** The areas of `fixture.areas` a getter of the session handed out. */
  const reached = new Set<string>();

  const visit = async (path: string, value: unknown): Promise<void> => {
    if (
      value === null ||
      (typeof value !== "object" && typeof value !== "function")
    ) {
      return;
    }
    if (value instanceof CoreRpcTarget) {
      if (!seen.has(value)) {
        seen.add(value);
        walked.targets.push(`${path || "(root)"}: ${value.constructor.name}`);
        // oxlint-disable-next-line no-use-before-define -- the two walk each other
        await members(path, value);
      }
      return;
    }
    // A stub's properties are its remote's: only what can't reach it is
    // read from here on (`typeof`, its tag, its prototype).
    if (value instanceof RpcPromise) {
      walked.unbounded.push(`${path}: a promise the walk didn't resolve`);
      return;
    }
    if (typeof value === "function") {
      walked.unbounded.push(`${path}: a function`);
      return;
    }
    if (isLeaf(value)) {
      return;
    }
    const parts = partsOf(value);
    if (parts === undefined) {
      walked.unbounded.push(
        `${path}: ${Object.prototype.toString.call(value)}, not a CoreRpcTarget`
      );
      return;
    }
    await Promise.all(
      parts.map(async ([key, part]) => {
        await visit(`${path}[${key}]`, part);
      })
    );
  };

  /**
   * The area a getter of the session named `name` hands out Cap'n Web's
   * promise of, as the one list of them builds it (`sessionAreas`); none
   * for a promise no area is named after, or another target's.
   */
  const area = async (
    at: string,
    target: object,
    name: string
  ): Promise<unknown> => {
    const { areas } = fixture;
    const load =
      target instanceof SessionRpc &&
      areas !== undefined &&
      Object.hasOwn(areas, name)
        ? areas[name]
        : undefined;
    if (load === undefined) {
      walked.unbounded.push(
        `${at}: a promise no area of sessionAreas (session-rpc.ts) is named after`
      );
      return undefined;
    }
    reached.add(name);
    const loaded: unknown = await load();
    if (!(loaded instanceof CoreRpcTarget)) {
      walked.unbounded.push(
        `${at}: its area loads ${Object.prototype.toString.call(loaded)}, not a CoreRpcTarget`
      );
      return undefined;
    }
    return loaded;
  };

  /** What one member of a target hands out: a getter's value, a call's answer. */
  const member = async (
    at: string,
    target: object,
    [name, property]: [string, PropertyDescriptor]
  ): Promise<void> => {
    if (property.get !== undefined) {
      // A session's area isn't read through its getter, which is made from
      // the one list of them and hands out nothing else (session-rpc.ts):
      // reading it would start loading the area for nothing. Any other
      // getter is read, and a promise it hands out is one the walk can't
      // look into.
      const isArea =
        target instanceof SessionRpc &&
        sessionAreaNames.some((listed) => listed === name);
      await visit(
        at,
        isArea ? await area(at, target, name) : Reflect.get(target, name)
      );
      return;
    }
    if (typeof property.value !== "function") {
      await visit(at, property.value);
      return;
    }
    const call = callsByPath.get(at);
    if (call === undefined) {
      return;
    }
    let answer: unknown;
    try {
      // SAFETY: `calls` types each by the target its path reaches, which
      // is this one: the path is where the walk found it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      answer = await call(target as never, fixture);
    } catch {
      walked.refused.push(at);
      return;
    }
    walked.called.push(at);
    await visit(at, answer);
  };

  /**
   * Every member a browser may reach on `target`: what its class and the
   * classes between it and CoreRpcTarget declare, the nearest of each name
   * as Cap'n Web finds it.
   */
  const members = async (path: string, target: object): Promise<void> => {
    const declared = new Map<string, PropertyDescriptor>();
    for (
      let prototype: object | null = Reflect.getPrototypeOf(target);
      prototype !== null && prototype !== CoreRpcTarget.prototype;
      prototype = Reflect.getPrototypeOf(prototype)
    ) {
      for (const name of Object.getOwnPropertyNames(prototype)) {
        const property = Reflect.getOwnPropertyDescriptor(prototype, name);
        if (
          name !== "constructor" &&
          property !== undefined &&
          !declared.has(name)
        ) {
          declared.set(name, property);
        }
      }
    }
    await Promise.all(
      [...declared].map(async (named) => {
        const at = path === "" ? named[0] : `${path}.${named[0]}`;
        await member(at, target, named);
      })
    );
  };

  await visit("", root);
  for (const name of Object.keys(fixture.areas ?? {})) {
    if (!reached.has(name)) {
      walked.unbounded.push(
        `${name}: an area of sessionAreas (session-rpc.ts) no getter of the session hands out`
      );
    }
  }
  return walked;
};

/** A definition that ends as it starts. */
const walkedDefinition = JSON.stringify({
  $schema: workflowSchemaUrl,
  args: objectSchema({}),
  returns: objectSchema({}),
  result: {},
  steps: [idleStep],
});

/**
 * A workflow of `by`'s, live, with a run of it and a test run of its
 * draft, each followed to its end over `api`, `by`'s session: nothing of
 * them goes on past the test.
 */
const walkedWorkflow = async (
  by: Acting,
  api: Parameters<typeof endedRun>[0]
): Promise<Fixture["workflow"]> => {
  const workflow = await createWorkflowResource(env, by, `walked-${unique()}`);
  await publishDefinition(env, by, workflow.id, walkedDefinition);
  const { runId: run } = await startWorkflow(
    env,
    { type: "person", person: by },
    workflow.id,
    { expected: 1, args: {}, key: unique() }
  );
  if (run === null) {
    throw new Error("The start made a run");
  }
  const { revision } = await workflowDraft(env, by, workflow.id);
  const { runId: candidateRun } = await startCandidateRun(
    env,
    by,
    workflow.id,
    { revision, args: {}, fixtures: {} }
  );
  await endedRun(api, workflow.id, run);
  await endedCandidateRun(api, workflow.id, candidateRun);
  return { id: workflow.id, run, candidateRun };
};

/** No workflow, for someone who built none. */
const noWorkflow: Fixture["workflow"] = { id: "", run: "", candidateRun: "" };

/**
 * Builds what a browser's connection reaches with `cookie`, as rpc.ts
 * builds it, walks it, and lets go of the connection.
 */
const walkConnection = async (
  cookie?: string,
  app = "",
  userId = "",
  workflow = noWorkflow
): Promise<Walked> => {
  const { 0: client, 1: server } = new WebSocketPair();
  client.accept();
  server.accept();
  const closed = new AbortController();
  const headers = new Headers(cookie === undefined ? {} : { cookie });
  const signedIn = await connectionSession(env, headers);
  const fixture: Fixture = {
    app,
    workflow,
    userId,
    held: [],
    areas:
      signedIn === undefined
        ? undefined
        : sessionAreas(
            env,
            async () => await Promise.resolve(signedIn.person),
            signedIn.sessionId,
            closed.signal
          ).areas,
  };
  try {
    return await walk(
      await browserApi(env, headers, server),
      fixture,
      new Map(Object.entries(calls))
    );
  } finally {
    closed.abort();
    for (const held of fixture.held) {
      held[Symbol.dispose]();
    }
    // Ends the connection's session check, as a closed page does.
    client.close();
  }
};

describe("what a browser reaches over core's connection", () => {
  it("is bounded signed out: nothing past the sign-in and one's own interview", async () => {
    const walked = await walkConnection();

    expect(walked.unbounded).toStrictEqual([]);
    expect(walked.targets).toStrictEqual([
      "(root): CoreRpc",
      "interview: InterviewRpc",
    ]);
    expect(walked.refused).toStrictEqual(["authenticate"]);
  });

  it("is bounded signed in, every target, through every call that hands one out", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id: app } = await builder.api.apps.create({ name: "Walked" });
    await release(builder, app, { "AGENTS.md": "# Walked\n" });
    const workflow = await walkedWorkflow(
      { userId: builder.userId, role: "builder", teams: [], staff: false },
      builder.api
    );

    const walked = await walkConnection(
      builder.session,
      app,
      builder.userId,
      workflow
    );

    expect(walked.unbounded).toStrictEqual([]);
    expect(walked.refused).toStrictEqual([]);
    expect(walked.called.toSorted()).toStrictEqual(
      Object.keys(calls).toSorted()
    );
    // The getters' targets and those the calls handed out: the walk got
    // past the session.
    expect(walked.targets).toStrictEqual(
      expect.arrayContaining([
        "authenticate: SessionRpc",
        "interview: InterviewRpc",
        "authenticate.drafts: DraftsRpc",
        "authenticate.drafts.watch: Subscription",
        "authenticate.chats.watch: Subscription",
        "authenticate.teammates.follow: Subscription",
        "authenticate.pages.watchVersion: Subscription",
        "authenticate.workflowResources.watchRun: Subscription",
        "authenticate.workflowResources.watchCandidateRun: Subscription",
      ])
    );
  });

  it.each(["admin", "user"] as const)(
    "is bounded for someone with the %s role",
    async (role) => {
      const person = await signedInApi(idp, role);

      const walked = await walkConnection(person.session);

      expect(walked.unbounded).toStrictEqual([]);
      expect(walked.targets).toContain(
        "authenticate.chats.watch: Subscription"
      );
    }
  );
});

describe("what a frame reaches over its socket to its App", () => {
  it("is bounded, every target, through every call that hands one out", async () => {
    const opened = await openedApp();
    const who = await opened.builder.api.whoami();
    const frame = heldFrame(
      opened.frame,
      opened.app,
      async () => await Promise.resolve(who),
      opened.userId
    );
    const fixture: Fixture = {
      app: opened.app,
      workflow: noWorkflow,
      userId: opened.userId,
      held: [],
      areas: undefined,
    };

    try {
      const walked = await walk(
        frame,
        fixture,
        new Map(Object.entries(frameCalls))
      );

      expect(walked.unbounded).toStrictEqual([]);
      expect(walked.refused).toStrictEqual([]);
      expect(walked.called).toStrictEqual(Object.keys(frameCalls));
      expect(walked.targets).toStrictEqual([
        "(root): PageFrameRpc",
        "watchQuery: Subscription",
      ]);
    } finally {
      for (const held of fixture.held) {
        held[Symbol.dispose]();
      }
      frame.close();
    }
  });
});
