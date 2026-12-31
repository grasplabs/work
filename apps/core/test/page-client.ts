import type { FunctionReference, ReferenceKind } from "@grasp-os/runtime/app";
import { clientInternals, GraspClient } from "@grasp-os/runtime/host";
import type { ClientTransport } from "@grasp-os/runtime/host";
import type { GraspError } from "@grasp-os/runtime/page";
import { frameSocketCloseCodes } from "@grasp-os/shared/page-limits";
import type { Role } from "@grasp-os/shared/roles";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, vi } from "vite-plus/test";
import { z } from "zod";

import { loadRelease } from "../src/apps/versions/releases.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";
import { definedWith, withFiles } from "./app-definitions.ts";
import type { TestApp, TestSource } from "./app-definitions.ts";
import { commitApp } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import type { Idp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import type { apiOf } from "./notes-client-app.ts";
import { notesFiles as files } from "./notes-client-app.ts";
import { enteredFrame, frameSocket } from "./page-frames.ts";
import type { AppFrame } from "./page-frames.ts";
import { signedInApi } from "./sign-in.ts";

// What the session client's tests share (page-client*.test.ts): a Notes
// App's page opened, its frame's transport to its App over its real
// socket at the App's address, and how a test reads what a live query shows or what a raw
// subscription was pushed.

/**
 * The IdP the running file signs its people in through. A worker
 * evaluates this module once for every file it runs, so each file mocks
 * its own (`mockSessionIdp`) and its tests use that one.
 */
let currentIdp: Idp | undefined;

/** Mocks the IdP for each test in the calling file, and signs people in through it. */
export const mockSessionIdp = (): Idp => {
  const idp = mockIdp();
  beforeAll(() => {
    currentIdp = idp;
  });
  return idp;
};

export const personApi = async (role: Role) => {
  if (currentIdp === undefined) {
    throw new Error("The test file calls mockSessionIdp()");
  }
  return await signedInApi(currentIdp, role);
};

/**
 * A builder's Notes App, made current, its page opened by its builder
 * and an admin: the release, each one's frame at the App's address, and
 * the builder's session.
 */
export const openedApp = async (appFiles: TestSource = files) => {
  const builder = await personApi("builder");
  const admin = await personApi("admin");
  const { id } = await builder.api.apps.create({ name: "Notes" });
  const { version } = await commitApp(builder.api, id, appFiles);
  await makeLive(env, await builder.api.whoami(), id, version);
  const frame = await enteredFrame(await builder.api.pages.open(id));
  const adminFrame = await enteredFrame(await admin.api.pages.open(id));
  const release = await loadRelease(env, id, version);
  return {
    app: id,
    frame,
    cookie: builder.session,
    userId: builder.userId,
    release,
    builder,
    pages: builder.api.pages,
    builderId: builder.userId,
    admin: { ...admin, frame: adminFrame, cookie: admin.session },
  };
};

export type Opened = Awaited<ReturnType<typeof openedApp>>;

/** Where a page's own calls go: one connection's `pages`. */
export type Pages = Opened["pages"];

/** A frame's socket to its App (`frameSocket`). */
export type FrameSocket = Awaited<ReturnType<typeof frameSocket>>;

/**
 * What the frame's runtime does with a call or a live query of its
 * client: sends it over its socket to its App at its own address, opened
 * with its cookie and its build's mark, and rejects a refusal with its
 * code; the callback's disposal telling the client core let go of a
 * query. A call whose socket broke under it rejects with no code, as an
 * answer lost; the next call goes over a socket opened again, as the
 * runtime connects again, and so does every query followed from then on.
 * A socket closed as the session ended (`frameSocketCloseCodes.sessionEnded`)
 * has the runtime renew its cookie through Grasp's page first, which in
 * these tests ends only with the person's session or access at Grasp, so
 * the renewal is refused: the next call is refused as signed out. Each
 * socket is opened by `connect`: as the frame opens it, unless a test
 * opens it otherwise.
 */
export const pageTransport = (
  frame: AppFrame,
  connect: () => Promise<FrameSocket> = async () => await frameSocket(frame)
): ClientTransport => {
  let socket: Promise<FrameSocket> | undefined;
  let broken = false;
  let ended = false;
  const open = async (): Promise<FrameSocket> => {
    const opened = await connect();
    void (async () => {
      ended ||= (await opened.closed) === frameSocketCloseCodes.sessionEnded;
    })();
    return opened;
  };
  return {
    watch: async (request, onSnapshot, onLost) => {
      // What the frame answers core with: a test's network may answer
      // only once it delivered the push (`slowNetwork`), as a frame does.
      const callback = Object.assign(
        (push: unknown): unknown => onSnapshot(push),
        { [Symbol.dispose]: onLost }
      );
      socket ??= open();
      const { api } = await socket;
      const subscription = await api.watchQuery(request, callback);
      return {
        release: () => {
          // oxlint-disable-next-line promise/prefer-await-to-then -- not awaited here
          void subscription.release().catch(() => {
            // Gone with the connection.
          });
        },
      };
    },
    call: async (request) => {
      if (broken) {
        broken = false;
        socket = undefined;
        if (ended) {
          throw Object.assign(new Error("Signed out."), {
            code: "auth.unauthenticated",
          });
        }
      }
      socket ??= open();
      const { api } = await socket;
      try {
        return await api.call(request);
      } catch (error) {
        // Cap'n Web fails a call whose connection broke with no code.
        const code: unknown =
          typeof error === "object" && error !== null
            ? Reflect.get(error, "code")
            : undefined;
        broken ||= typeof code !== "string";
        throw error;
      }
    },
  };
};

/**
 * The page's network, which holds core's pushes or answers while asked
 * to, and delivers them when told; and lets go of a subscription as a
 * lost connection does. A held push is taken, as core hears, only once
 * it is delivered, as the frame takes it.
 */
export const slowNetwork = (transport: ClientTransport) => {
  const pushes: { deliver: () => void; lose: () => void }[] = [];
  const answers: (() => void)[] = [];
  const requests: (() => void)[] = [];
  const losses: (() => void)[] = [];
  const holding = { pushes: false, answers: false, requests: false };
  let calls = 0;
  return {
    transport: {
      call: async (request: string) => {
        calls += 1;
        if (holding.requests) {
          const { promise, resolve } = Promise.withResolvers<null>();
          requests.push(() => {
            resolve(null);
          });
          await promise;
        }
        const answer = await transport.call(request);
        if (holding.answers) {
          const { promise, resolve } = Promise.withResolvers<null>();
          answers.push(() => {
            resolve(null);
          });
          await promise;
        }
        return answer;
      },
      watch: async (request, onSnapshot, onLost) => {
        const handle = await transport.watch(
          request,
          async (push) => {
            if (!holding.pushes) {
              onSnapshot(push);
              return;
            }
            const taken = Promise.withResolvers<null>();
            pushes.push({
              deliver: () => {
                onSnapshot(push);
                taken.resolve(null);
              },
              lose: () => {
                taken.reject(new Error("The connection was reset."));
              },
            });
            await taken.promise;
          },
          onLost
        );
        losses.push(onLost);
        return handle;
      },
    } satisfies ClientTransport,
    holdPushes: () => {
      holding.pushes = true;
    },
    heldPushes: () => pushes.length,
    releasePushes: () => {
      holding.pushes = false;
      for (const { deliver } of pushes.splice(0)) {
        deliver();
      }
    },
    /** Delivers the oldest push held, and goes on holding the rest. */
    releaseOldestPush: () => {
      pushes.shift()?.deliver();
    },
    /** Drops what it holds and lets go of every subscription. */
    loseConnection: () => {
      holding.pushes = false;
      for (const { lose } of pushes.splice(0)) {
        lose();
      }
      for (const lost of losses.splice(0)) {
        lost();
      }
    },
    holdAnswers: () => {
      holding.answers = true;
    },
    /** Holds each call on its way to core, until let go. */
    holdRequests: () => {
      holding.requests = true;
    },
    heldRequests: () => requests.length,
    /** How many calls the page made. */
    calls: () => calls,
    /** Lets the newest held call go on to core. */
    releaseNewestRequest: () => {
      requests.pop()?.();
    },
    heldAnswers: () => answers.length,
    /** Delivers the held answer at `index`, in the order they came. */
    releaseAnswer: (index: number) => {
      const [deliver] = answers.splice(index, 1);
      deliver?.();
    },
  };
};

/** The network between page and core, which can drop answers on the way back. */
const network = (transport: ClientTransport) => {
  let dropping = 0;
  let meanwhile: (() => Promise<unknown>) | undefined;
  let sent = 0;
  return {
    transport: {
      watch: transport.watch,
      call: async (request: string) => {
        sent += 1;
        const answer = await transport.call(request);
        if (dropping > 0) {
          dropping -= 1;
          await meanwhile?.();
          // The request reached core; its answer didn't come back.
          throw new Error("The connection was reset.");
        }
        return answer;
      },
    } satisfies ClientTransport,
    /** Drops the next `count` answers, doing `then` before each is lost. */
    drop: (count: number, then?: () => Promise<unknown>) => {
      dropping = count;
      meanwhile = then;
    },
    /** How many requests reached core so far. */
    sent: () => sent,
  };
};

/** A client over `frame`'s transport, as the frame's runtime mounts it. */
export const clientFor = (frame: AppFrame) => {
  const net = network(pageTransport(frame));
  return { client: new GraspClient(net.transport), net };
};

/** The titles of the notes the App holds, newest first. */
export const titles = async (
  client: GraspClient,
  api: ReturnType<typeof apiOf>
) => {
  const page = await client.query(api.list, { pagination: {} });
  return page.items.map((note) => note.title);
};

/**
 * What a component reading a query sees, as `useQuery` subscribes:
 * the shared entry's view (core's result, with any optimistic update on
 * top), as it is now, and every view it was told of (`seen`).
 */
export const reading = (
  client: GraspClient,
  reference: unknown,
  args: unknown
) => {
  const internals = clientInternals(client);
  const entry = internals.entry(reference, args);
  // Every failure it showed, however briefly.
  const failures: GraspError[] = [];
  const seen: unknown[] = [];
  const stop = internals.subscribe(entry, () => {
    // `useSyncExternalStore` reads the snapshot again; the test reads it
    // when it looks.
    const { error } = entry.view;
    if (error !== undefined) {
      failures.push(error);
    }
    seen.push(entry.view.value);
  });
  return {
    stop,
    now: () => entry.view,
    failures: () => failures,
    seen: () => seen,
  };
};

/**
 * Once `done` holds, looked at on the runtime's own clock, which a test's
 * fake timers leave running: `vi.waitFor` would move a fake clock on.
 */
export const until = async (done: () => boolean): Promise<void> => {
  for (let look = 0; !done(); look += 1) {
    if (look > 1000) {
      throw new Error("It never came");
    }
    // oxlint-disable-next-line no-await-in-loop -- one look after the other
    await scheduler.wait(10);
  }
};

/**
 * A transport that counts what it follows and holds the answers of
 * calls while `held` is set, to deliver them late.
 */
export const countingTransport = (transport: ClientTransport) => {
  let follows = 0;
  let losses = 0;
  let answers = 0;
  let gate: Promise<unknown> | undefined;
  return {
    transport: {
      call: async (request: string) => {
        const answer = await transport.call(request);
        answers += 1;
        await gate;
        return answer;
      },
      watch: async (
        request: Parameters<ClientTransport["watch"]>[0],
        onSnapshot: Parameters<ClientTransport["watch"]>[1],
        onLost: Parameters<ClientTransport["watch"]>[2]
      ) => {
        follows += 1;
        return await transport.watch(request, onSnapshot, () => {
          losses += 1;
          onLost();
        });
      },
    } satisfies ClientTransport,
    follows: () => follows,
    /** How many calls were answered, those still held too. */
    answers: () => answers,
    /** How often a follow was lost: as the page heard it. */
    losses: () => losses,
    /** Holds every answer until the function it answers is called. */
    hold: () => {
      const { promise, resolve } = Promise.withResolvers<null>();
      gate = promise;
      return () => {
        gate = undefined;
        resolve(null);
      };
    },
  };
};

/** How long a push may take to arrive, and how often to look. */
const pushWait = { timeout: 20_000, interval: 50 };

/** Once `look` passes. */
export const eventually = async (look: () => void): Promise<void> => {
  await vi.waitFor(look, pushWait);
};

/** The titles a list snapshot shows, or what it failed with. */
export const shown = (snapshot: {
  value: unknown;
  error: GraspError | undefined;
}) => {
  if (snapshot.error !== undefined) {
    return snapshot.error.code;
  }
  const page = z
    .object({ items: z.array(z.object({ title: z.string() })) })
    .safeParse(snapshot.value);
  return page.success ? page.data.items.map(({ title }) => title) : undefined;
};

/** A query's call as the client sends it, for a raw subscription. */
export const requestOf = (
  reference: FunctionReference<ReferenceKind>,
  input: unknown,
  kind: ReferenceKind = "query"
): string =>
  JSON.stringify({
    reference: { name: reference.name, kind },
    args: input,
  });

/**
 * Runs `run` as if `minutes` had passed: following counts as a request,
 * and a person asks an App's pages twenty things at once at most.
 */
export const later = async <T>(
  minutes: number,
  run: () => Promise<T>
): Promise<T> => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + minutes * 60_000 });
  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
};

/** The App's store's object. */
export const storeObjectOf = (opened: Opened) => {
  const storeId = opened.release.store?.storeId;
  if (storeId === undefined) {
    throw new Error("The Notes App has a store");
  }
  return inJurisdiction(env, env.DATA_STORES).getByName(storeId);
};

/** A push of core's, as a raw subscription gets it. */
export const pushSchema = z.object({
  revision: z.number(),
  result: z.union([
    z.object({ ok: z.literal(true), value: z.unknown() }),
    z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
  ]),
});
export type Push = z.infer<typeof pushSchema>;

/**
 * A page's callback for a raw subscription: what reached it, and whether
 * core let go of it.
 */
export const pageFollower = () => {
  const received: Push[] = [];
  const state = { released: false };
  const callback = Object.assign(
    (push: unknown): void => {
      received.push(pushSchema.parse(push));
    },
    {
      [Symbol.dispose]: (): void => {
        state.released = true;
      },
    }
  );
  return { received, state, callback };
};

/** The titles a push shows, or the code it was refused with. */
export const titlesOf = (push: Push | undefined): string[] | string | null => {
  if (push === undefined) {
    return null;
  }
  if (!push.result.ok) {
    return push.result.error.code;
  }
  return z
    .object({ items: z.array(z.object({ title: z.string() })) })
    .parse(push.result.value)
    .items.map(({ title }) => title);
};

/**
 * Retitles every note and moves the table on in the store's own
 * database, as a write nobody told the store's watches of would: what a
 * live query only finds by looking again.
 */
export const silentlyRetitle = async (opened: Opened, title: string) => {
  await runInDurableObject(storeObjectOf(opened), (_store, state) => {
    state.storage.sql.exec(
      "UPDATE sdk_records SET value_json = json_set(value_json, '$.title', ?), revision = revision + 1",
      title
    );
    state.storage.sql.exec("UPDATE sdk_tables SET generation = generation + 1");
  });
};

/** A member of `opened`'s App, with their own page's frame and client. */
export const memberOf = async (opened: Opened) => {
  const member = await personApi("builder");
  const them = { type: "person", id: member.userId } as const;
  await opened.builder.api.apps.members.add(opened.app, {
    ...them,
    role: "user",
  });
  const frame = await enteredFrame(await member.api.pages.open(opened.app));
  const { client } = clientFor(frame);
  return { member, them, frame, client };
};

/**
 * The Notes App with a table only its builders read and write
 * (`secrets`), and its query and mutation.
 */
export const withSecrets = (): TestApp => {
  const serverCode = files.files["server/notes.ts"] ?? "";
  return withFiles(
    definedWith(files, {
      op: "addTable",
      name: "secrets",
      fields: { text: "v.string()" },
      access: { read: "appBuilders", write: "appBuilders" },
    }),
    {
      "server/notes.ts": `${serverCode}
export const secrets = query({
  args: {},
  returns: v.array(doc("secrets")),
  handler: async (ctx) => await ctx.db.query("secrets").take(10),
});

export const tell = mutation({
  args: { text: v.string() },
  returns: v.id("secrets"),
  handler: async (ctx, args) => await ctx.db.insert("secrets", args),
});
`,
    }
  );
};
